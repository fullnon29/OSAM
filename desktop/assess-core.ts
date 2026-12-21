// 욕구사정 도우미(앱 안에서 바로 쓰는 방식)의 핵심 로직.
//
// 웹 화면을 거치지 않고, 이 프로그램이 Supabase 와 AI(Anthropic)를 직접 부릅니다. 서버(웹) 응답을 기다리지 않아 빠릅니다.
// 서식 정의·규칙기반 초안·AI 글투·공단 평가 점검·일지 참조·워드/PDF/한글 내보내기는 웹과 같은 코드(src/lib)를 그대로 씁니다.
// 달라지는 것은 화면과 저장 방식뿐입니다(웹은 로그인한 사용자, 여기서는 앱의 접속 설정 + 작성자 선택).

import type { SupabaseClient } from "@supabase/supabase-js";
import { mkdirSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { CURRENT_FORM_VERSION } from "../src/lib/assessment-form";
import { generateDraftSummary, formatFullQA, generateSectionDraft, formatSectionQA } from "../src/lib/assessment-summary";
import { refineSummaryWithAI, draftOpinionWithAI, rewriteOpinionWithAI } from "../src/lib/assessment-ai";
import { formatHouseSamples, formatRecipientHistory, getHouseSamples, getRecipientNarratives, getWorklogNotes } from "../src/lib/narrative-corpus";
import { hasNotableKeyword } from "../src/lib/documents/extract-worklog";
import { generateAssessmentDocx } from "../src/lib/assessment-docx";
import { generateAssessmentPdf } from "../src/lib/assessment-pdf";
import { generateAssessmentHwp, HwpFormVersionMismatchError } from "../src/lib/assessment-hwp";
import { getSections } from "../src/lib/assessment-form";
import type { RecipientInfo } from "../src/lib/assessment-recipient";
import { readWorkbook } from "./xlsx";
import { extractWorklog } from "../src/lib/documents/extract-worklog";
import { extractNarratives } from "../src/lib/documents/extract-narratives";
import { saveNarrativeRows } from "../src/lib/documents/import-runner";

type Responses = Record<string, string | string[] | number | undefined>;

/**
 * 서버에 닿는지 가볍게 확인합니다. Supabase 는 연결이 없어도 예외를 던지지 않고 오류 값을 돌려주므로,
 * 그 오류 글로 연결 문제인지 가립니다. 연결이 없으면 AI 를 부르지 않고 규칙기반 초안만 만듭니다.
 */
async function reachable(db: SupabaseClient): Promise<boolean> {
  try {
    const { error } = await db.from("care_recipients").select("id", { head: true, count: "exact" }).limit(1);
    return !(error && /fetch failed|ENOTFOUND|ECONN|EAI_AGAIN|ETIMEDOUT|network|timed out/i.test(String(error.message)));
  } catch {
    return false;
  }
}

async function fetchAll<T>(db: SupabaseClient, table: string, cols: string, filter?: (q: any) => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    let q: any = db.from(table).select(cols).range(from, from + 999);
    if (filter) q = filter(q);
    const { data, error } = await q;
    if (error) throw new Error(`${table} 을(를) 읽지 못했습니다: ${error.message}`);
    if (!data?.length) break;
    out.push(...(data as T[]));
    if (data.length < 1000) break;
  }
  return out;
}

/* ── 작성자(사회복지사) ─────────────────────────────────────── */

export async function listAuthors(db: SupabaseClient): Promise<{ id: string; name: string; role: string }[]> {
  const { data, error } = await db.from("profiles").select("id, name, role, is_active").in("role", ["social_worker", "admin"]);
  if (error) throw new Error("작성자 목록을 읽지 못했습니다: " + error.message);
  return (data ?? [])
    .filter((p: { is_active?: boolean | null }) => p.is_active !== false)
    .map((p: { id: string; name: string; role: string }) => ({ id: p.id, name: p.name, role: p.role }))
    .sort((a, b) => a.name.localeCompare(b.name, "ko"));
}


/* ── 유효한 어르신 판정 ─────────────────────────────────────────
   기준: 가장 최근에 받은 「장기요양 급여제공계획서 내역」(작업 폴더\급여제공계획서\목록\) 엑셀.
   이 목록은 포털에서 「급여계약 유효」로 조회해 받은 것이고, 줄마다 계약종료일자와 인정유효기간이 적혀 있습니다.
   어르신 한 분(장기요양관리번호)마다 가장 늦은 적용기간의 줄을 보고, 계약종료일자와 인정유효기간 끝이 받은 날 이후이면 유효로 봅니다. */

export type ValidBasis = {
  /** 판정에 쓴 파일(없으면 null — 이때는 전체를 유효로 보여 줍니다) */
  file: string | null;
  /** 파일을 받은 날(파일 수정일) */
  fileDate: string | null;
  /** 파일에 적힌 유효한 어르신 수 */
  validCount: number;
  /** 판정 기준일(오늘) */
  today: string;
  /** 판정 자료가 오늘 받은 것이 아니면 며칠 전인지 */
  daysOld: number;
};

const tidyKey = (s: unknown) => String(s ?? "").replace(/\s+/g, "");

/** 엑셀 날짜 칸(일련번호 "46343.0" 또는 "2026-11-17"·"2026.11.17")을 YYYY-MM-DD 로. 못 읽으면 "". */
function excelDate(v: unknown): string {
  const t = String(v ?? "").trim();
  if (!t) return "";
  if (/^\d{4,5}(\.0+)?$/.test(t)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Number(t) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const m = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(t);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "";
}

export async function loadValidList(workDir: string | undefined): Promise<{ ltc: Set<string>; names: Set<string>; basis: ValidBasis }> {
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const today = ymd(new Date());
  const none = { ltc: new Set<string>(), names: new Set<string>(), basis: { file: null, fileDate: null, validCount: 0, today, daysOld: 0 } as ValidBasis };
  if (!workDir) return none;
  const dir = path.join(workDir, "급여제공계획서", "목록");
  if (!existsSync(dir)) return none;
  const files = readdirSync(dir)
    .filter((f) => /\.xlsx$/i.test(f) && !f.startsWith("~$"))
    .map((f) => ({ f, t: statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  if (!files.length) return none;
  const file = path.join(dir, files[0].f);
  const sheets = await readWorkbook(file);
  const rows = sheets[0]?.rows ?? [];
  const head = rows[0] ?? [];
  const col = (label: string) => head.findIndex((c) => tidyKey(c) === label);
  const iLtc = col("장기요양관리번호"), iName = col("성명"), iEnd = col("계약종료일자"), iIns = col("인정유효기간"), iPeriod = col("적용기간");
  if (iLtc < 0) return none;
  const latest = new Map<string, string[]>();
  for (const r of rows.slice(1)) {
    const k = (r[iLtc] ?? "").trim();
    if (!k) continue;
    const cur = latest.get(k);
    if (!cur || String(r[iPeriod] ?? "") > String(cur[iPeriod] ?? "")) latest.set(k, r);
  }
  const ltc = new Set<string>();
  const names = new Set<string>();
  for (const [k, r] of latest) {
    const end = iEnd >= 0 ? excelDate(r[iEnd]) : "";
    const insEnd = iIns >= 0 ? excelDate(String(r[iIns] ?? "").split("~").pop()) : "";
    if ((end && end < today) || (insEnd && insEnd < today)) continue; // 계약이 끝났거나 인정유효기간이 지남
    ltc.add(k);
    if (iName >= 0) names.add(tidyKey(r[iName]));
  }
  const fileDate = ymd(new Date(files[0].t));
  const daysOld = Math.max(0, Math.round((new Date(today).getTime() - new Date(fileDate).getTime()) / 86400000));
  return { ltc, names, basis: { file, fileDate, validCount: ltc.size, today, daysOld } };
}

/* ── 수급자 목록·상세 ───────────────────────────────────────── */

export type RecipientRow = {
  id: string;
  name: string;
  ltc_grade: string | null;
  ltc_number: string | null;
  birth_date: string | null;
  is_active: boolean;
  /** 오늘 받은 급여제공계획서 내역에 유효로 적힌 어르신인지(판정 자료가 없으면 모두 true) */
  valid: boolean;
  /** 이 도우미로 쓴 욕구사정 회차 수 */
  rounds: number;
  /** 이 도우미(웹 포함)로 쓴 가장 최근 작성일 */
  lastAssessed: string | null;
  /** 보관 서류(hwp·pdf)의 가장 최근 욕구사정 작성일 */
  lastDocument: string | null;
  docs: number;
};

export async function listRecipients(db: SupabaseClient, workDir?: string): Promise<{ rows: RecipientRow[]; basis: ValidBasis; validNotRegistered: string[] }> {
  const vl = await loadValidList(workDir);
  const haveBasis = !!vl.basis.file;
  const recips = await fetchAll<{ id: string; name: string; ltc_grade: string | null; ltc_number: string | null; birth_date: string | null; is_active: boolean | null }>(
    db, "care_recipients", "id, name, ltc_grade, ltc_number, birth_date, is_active"
  );
  const asm = await fetchAll<{ care_recipient_id: string; assessed_at: string }>(db, "needs_assessments", "care_recipient_id, assessed_at");
  const docs = await fetchAll<{ care_recipient_id: string | null; doc_types: string[] | null; document_date: string | null }>(db, "care_documents", "care_recipient_id, doc_types, document_date");
  const aBy = new Map<string, string[]>();
  for (const a of asm) (aBy.get(a.care_recipient_id) ?? aBy.set(a.care_recipient_id, []).get(a.care_recipient_id)!).push(a.assessed_at);
  const dBy = new Map<string, { n: number; last: string }>();
  for (const d of docs) {
    if (!d.care_recipient_id) continue;
    const cur = dBy.get(d.care_recipient_id) ?? { n: 0, last: "" };
    cur.n++;
    if ((d.doc_types ?? []).includes("욕구사정") && d.document_date && d.document_date > cur.last) cur.last = d.document_date;
    dBy.set(d.care_recipient_id, cur);
  }
  const seenLtc = new Set<string>();
  const rows = recips
    .map((r) => {
      const a = (aBy.get(r.id) ?? []).sort();
      const d = dBy.get(r.id);
      // 인정번호 뒤에 순번(-102)이 붙어 저장된 수급자도 있어 「-」 앞부분으로 맞춥니다.
      const ltcKey = (r.ltc_number ?? "").split("-")[0];
      const byLtc = !!ltcKey && vl.ltc.has(ltcKey);
      if (byLtc) seenLtc.add(ltcKey);
      // 인정번호가 없는 수급자는 이름으로 맞춰 봅니다.
      const byName = !r.ltc_number && vl.names.has(r.name.replace(/\s+/g, ""));
      return {
        id: r.id, name: r.name, ltc_grade: r.ltc_grade, ltc_number: r.ltc_number, birth_date: r.birth_date,
        is_active: r.is_active !== false,
        valid: haveBasis ? byLtc || byName : true,
        rounds: a.length, lastAssessed: a[a.length - 1] ?? null, lastDocument: d?.last || null, docs: d?.n ?? 0,
      };
    })
    .sort((x, y) => x.name.localeCompare(y.name, "ko"));
  // 유효한데 수급자 표에 없는 어르신(등록이 필요함)
  const validNotRegistered = [...vl.ltc].filter((k) => !seenLtc.has(k) && !recips.some((r) => (r.ltc_number ?? "").split("-")[0] === k));
  return { rows, basis: vl.basis, validNotRegistered };
}

export async function recipientDetail(db: SupabaseClient, id: string) {
  const { data: recipient, error } = await db.from("care_recipients").select("*").eq("id", id).maybeSingle();
  if (error || !recipient) throw new Error("수급자를 찾지 못했습니다.");
  const { data: assessments } = await db
    .from("needs_assessments")
    .select("id, round_no, assessed_at, status, updated_at")
    .eq("care_recipient_id", id)
    .order("round_no", { ascending: false });
  const { data: documents } = await db
    .from("care_documents")
    .select("id, filename, doc_types, document_date, created_at")
    .eq("care_recipient_id", id)
    .order("document_date", { ascending: false, nullsFirst: false })
    .limit(60);
  const { data: risks } = await db
    .from("care_documents")
    .select("id, filename, risk_assessments")
    .eq("care_recipient_id", id)
    .not("risk_assessments", "is", null);
  return { recipient, assessments: assessments ?? [], documents: documents ?? [], risks: risks ?? [] };
}

export async function getAssessment(db: SupabaseClient, id: string) {
  const { data, error } = await db
    .from("needs_assessments")
    .select("id, care_recipient_id, round_no, assessed_at, responses, draft_summary, ai_summary, final_summary, status, form_version, author_id")
    .eq("id", id)
    .single();
  if (error || !data) throw new Error("욕구조사기록지를 찾지 못했습니다.");
  return data;
}

/** 새 회차의 시작값: 이전 회차 응답, 없으면 보관 서류에서 읽어 낸 추정 응답. */
export async function seedForNew(db: SupabaseClient, recipientId: string) {
  const { data: previous } = await db
    .from("needs_assessments")
    .select("round_no, responses")
    .eq("care_recipient_id", recipientId)
    .order("round_no", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (previous) return { responses: (previous.responses ?? {}) as Responses, previousRoundNo: previous.round_no as number, priorDocument: null as null | { filename: string; date: string | null } };
  const { data: doc } = await db
    .from("care_documents")
    .select("filename, document_date, extracted_responses, created_at")
    .eq("care_recipient_id", recipientId)
    .eq("extraction_status", "done")
    .not("extracted_responses", "is", null)
    .order("document_date", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (doc?.extracted_responses && Object.keys(doc.extracted_responses as object).length) {
    return { responses: doc.extracted_responses as Responses, previousRoundNo: undefined as number | undefined, priorDocument: { filename: doc.filename as string, date: (doc.document_date as string | null) ?? null } };
  }
  return { responses: {} as Responses, previousRoundNo: undefined as number | undefined, priorDocument: null };
}

/* ── 총평·판단근거 (규칙기반 초안 + AI 보완) ─────────────────── */

export async function makeSummary(db: SupabaseClient, p: { responses: Responses; recipientName: string; recipientId: string | null; formVersion?: string | null }) {
  const draftSummary = generateDraftSummary(p.responses, p.recipientName, p.formVersion ?? null);
  const fullQA = formatFullQA(p.responses, p.formVersion ?? null);
  // 인터넷이 없으면 서버 자료(지난 서술·일지)를 읽지 못합니다. 그래도 규칙기반 초안은 항상 돌려줍니다.
  let offline = !(await reachable(db));
  const safe = async <T,>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    if (offline) return fallback;
    try { return await fn(); } catch { offline = true; return fallback; }
  };
  const real = !!p.recipientId && !p.recipientId.startsWith("local:");
  const [houseSamples, history, worklogNotes] = await Promise.all([
    safe(() => getHouseSamples(db), {} as Record<string, string[]>),
    real ? safe(() => getRecipientNarratives(db, p.recipientId!), []) : Promise.resolve([]),
    real ? safe(() => getWorklogNotes(db, p.recipientId!), []) : Promise.resolve([]),
  ]);
  // AI 는 연결이 있을 때만 씁니다(실패하면 규칙기반 초안이 그대로 돌아옵니다).
  const aiSummary = offline
    ? draftSummary
    : await refineSummaryWithAI({
        recipientName: p.recipientName,
        draftSummary,
        fullQA,
        houseSamples: formatHouseSamples(houseSamples),
        recipientHistory: formatRecipientHistory(history),
      });
  const worklogRefs = worklogNotes.map((n) => ({
    section: n.section,
    body: n.body,
    yearMonth: n.document_date ? n.document_date.slice(0, 7) : null,
    notable: hasNotableKeyword(n.body),
  }));
  return { draftSummary, aiSummary, referencedPastRecords: history.length, worklogRefs, offline };
}

/** 일지 참조만 따로 읽습니다(총평을 만들기 전에도 보이도록). */
export async function worklogRefsOf(db: SupabaseClient, recipientId: string) {
  const notes = await getWorklogNotes(db, recipientId);
  return notes.map((n) => ({ section: n.section, body: n.body, yearMonth: n.document_date ? n.document_date.slice(0, 7) : null, notable: hasNotableKeyword(n.body) }));
}

export async function makeOpinion(db: SupabaseClient, p: { responses: Responses; recipientName: string; recipientId: string | null; sectionCode: string; formVersion?: string | null }) {
  const section = getSections(p.formVersion ?? null).find((s) => s.code === p.sectionCode);
  if (!section) throw new Error("알 수 없는 항목입니다.");
  const draft = generateSectionDraft(p.responses, p.sectionCode, p.recipientName, p.formVersion ?? null);
  const sectionQA = formatSectionQA(p.responses, p.sectionCode, p.formVersion ?? null);
  let offline = !(await reachable(db));
  const safe = async <T,>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    if (offline) return fallback;
    try { return await fn(); } catch { offline = true; return fallback; }
  };
  const real = !!p.recipientId && !p.recipientId.startsWith("local:");
  const [houseSamples, history] = await Promise.all([
    safe(() => getHouseSamples(db), {} as Record<string, string[]>),
    real ? safe(() => getRecipientNarratives(db, p.recipientId!), []) : Promise.resolve([]),
  ]);
  let opinion = draft;
  if (!offline) try {
    const note = p.responses[`${p.sectionCode}_opinion`];
    const refined = await draftOpinionWithAI({
      recipientName: p.recipientName,
      sectionTitle: section.title,
      sectionQA,
      observationNotes: typeof note === "string" ? note : undefined,
      houseSamples: formatHouseSamples(houseSamples),
      recipientHistory: formatRecipientHistory(history),
    });
    if (refined) opinion = refined;
  } catch (err) {
    // 연결이 없거나 키가 없으면 규칙기반 초안을 씁니다.
    console.error("판단근거 AI 작성 실패", err);
  }
  return { opinion, draft, referencedPastRecords: history.length, offline };
}

/* ── 저장 ──────────────────────────────────────────────────── */

export async function saveAssessment(
  db: SupabaseClient,
  p: {
    id?: string | null;
    recipientId: string;
    authorId: string;
    assessedAt: string;
    responses: Responses;
    draftSummary: string | null;
    aiSummary: string | null;
    finalSummary: string | null;
    status: "draft" | "completed";
  }
) {
  if (p.id) {
    const { data, error } = await db
      .from("needs_assessments")
      .update({
        assessed_at: p.assessedAt || undefined,
        responses: p.responses ?? {},
        draft_summary: p.draftSummary,
        ai_summary: p.aiSummary,
        final_summary: p.finalSummary,
        status: p.status,
        updated_at: new Date().toISOString(),
      })
      .eq("id", p.id)
      .select()
      .single();
    if (error) throw new Error("저장하지 못했습니다: " + error.message);
    return data;
  }
  const { count } = await db.from("needs_assessments").select("id", { count: "exact", head: true }).eq("care_recipient_id", p.recipientId);
  const { data, error } = await db
    .from("needs_assessments")
    .insert({
      care_recipient_id: p.recipientId,
      round_no: (count ?? 0) + 1,
      author_id: p.authorId,
      assessed_at: p.assessedAt || new Date().toISOString().slice(0, 10),
      responses: p.responses ?? {},
      form_version: CURRENT_FORM_VERSION,
      draft_summary: p.draftSummary,
      ai_summary: p.aiSummary,
      final_summary: p.finalSummary,
      status: p.status,
    })
    .select()
    .single();
  if (error) throw new Error("저장하지 못했습니다: " + error.message);
  return data;
}

/* ── 내보내기 (완료된 기록만) ────────────────────────────────── */

export async function exportAssessment(db: SupabaseClient, id: string, fmt: "docx" | "pdf" | "hwp", outDir: string): Promise<string> {
  const { data: a, error } = await db
    .from("needs_assessments")
    .select("round_no, assessed_at, responses, final_summary, status, form_version, care_recipients(name, birth_date, gender, ltc_grade, ltc_number), profiles(name)")
    .eq("id", id)
    .single();
  if (error || !a) throw new Error("욕구조사기록지를 찾지 못했습니다.");
  if (a.status !== "completed") throw new Error("완료로 저장한 기록만 내보낼 수 있습니다.");
  const recipient = (a.care_recipients as unknown as RecipientInfo | null) ?? { name: "수급자" };
  const author = a.profiles as unknown as { name: string } | null;
  const responses = (a.responses ?? {}) as Responses;
  mkdirSync(outDir, { recursive: true });
  const base = `${recipient.name}_욕구조사기록지_${a.round_no}회차`;
  let file = path.join(outDir, `${base}.${fmt}`);
  for (let n = 2; existsSync(file); n++) file = path.join(outDir, `${base} (${n}).${fmt}`);
  let bytes: Uint8Array;
  if (fmt === "docx") {
    bytes = await generateAssessmentDocx({
      recipient, roundNo: a.round_no, assessedAt: a.assessed_at, authorName: author?.name ?? "미상", responses, finalSummary: a.final_summary ?? "", formVersion: a.form_version,
    });
  } else if (fmt === "pdf") {
    bytes = await generateAssessmentPdf({
      recipient, roundNo: a.round_no, assessedAt: a.assessed_at, authorName: author?.name ?? "미상", responses, finalSummary: a.final_summary ?? "", formVersion: a.form_version,
    });
  } else {
    try {
      bytes = await generateAssessmentHwp(responses, a.form_version);
    } catch (e) {
      if (e instanceof HwpFormVersionMismatchError) throw new Error(e.message);
      throw e;
    }
  }
  writeFileSync(file, Buffer.from(bytes));
  return file;
}

/* ── 수급자 신규 등록 ───────────────────────────────────────── */

export type NewRecipient = {
  name: string;
  birth_date?: string | null;
  gender?: string | null;
  ltc_grade?: string | null;
  ltc_number?: string | null;
  address?: string | null;
  guardian_name?: string | null;
  guardian_phone?: string | null;
  memo?: string | null;
};

/** 수급자를 등록합니다. 같은 인정번호가 이미 있으면 새로 만들지 않습니다(reuseExisting 이면 그 수급자를 돌려줍니다 — 인터넷이 돌아와 대기 건을 보낼 때 중복 등록을 막습니다). */
export async function createRecipient(db: SupabaseClient, f: NewRecipient, opts: { reuseExisting?: boolean } = {}) {
  const name = String(f.name ?? "").trim();
  if (!name) throw new Error("성명은 필수입니다.");
  const ltc = (f.ltc_number ?? "").trim() || null;
  if (ltc) {
    const { data: dup } = await db.from("care_recipients").select("*").eq("ltc_number", ltc).maybeSingle();
    if (dup) {
      if (opts.reuseExisting) return dup;
      throw new Error(`같은 인정번호(${ltc})의 수급자가 이미 있습니다: ${dup.name}`);
    }
  }
  const { data, error } = await db
    .from("care_recipients")
    .insert({
      name,
      birth_date: f.birth_date || null,
      gender: f.gender || null,
      ltc_grade: f.ltc_grade || null,
      ltc_number: ltc,
      address: f.address || null,
      guardian_name: f.guardian_name || null,
      guardian_phone: f.guardian_phone || null,
      memo: f.memo || null,
      is_active: true,
    })
    .select()
    .single();
  if (error) throw new Error("수급자를 등록하지 못했습니다: " + error.message);
  return data;
}

/* ── 미연결 서류 연결 ───────────────────────────────────────── */

export async function listUnmatchedDocs(db: SupabaseClient) {
  return fetchAll<{ id: string; filename: string; doc_types: string[] | null; ext: string; extracted_name: string | null; extracted_ltc_grade: string | null; extracted_ltc_number: string | null; document_date: string | null }>(
    db, "care_documents", "id, filename, doc_types, ext, extracted_name, extracted_ltc_grade, extracted_ltc_number, document_date",
    (q) => q.is("care_recipient_id", null).order("extracted_name", { nullsFirst: false })
  );
}

/**
 * 서류를 수급자에게 붙입니다(사람이 확인해 붙였다는 뜻으로 'manual').
 * 붙인 뒤 그 서류의 서술 문장(욕구사정의 신체상태·총평, 일지의 상담·향후계획)도 그 수급자의 것으로 연결해
 * 총평 초안이 바로 참고하게 합니다.
 */
export async function linkDocument(db: SupabaseClient, docId: string, recipientId: string): Promise<{ narratives: number }> {
  const { data: rec } = await db.from("care_recipients").select("id").eq("id", recipientId).maybeSingle();
  if (!rec) throw new Error("존재하지 않는 수급자입니다.");
  const { data: doc, error: de } = await db.from("care_documents").select("id, doc_types, raw_text, document_date").eq("id", docId).single();
  if (de || !doc) throw new Error("서류를 찾지 못했습니다.");
  const { error } = await db.from("care_documents").update({ care_recipient_id: recipientId, match_status: "manual" }).eq("id", docId);
  if (error) throw new Error("연결하지 못했습니다: " + error.message);
  // 이미 저장돼 있던 서술(수급자 없이 저장된 것)은 이 수급자의 것으로 바꿉니다.
  await db.from("narrative_samples").update({ care_recipient_id: recipientId }).eq("document_id", docId).is("care_recipient_id", null);
  let saved = 0;
  const types: string[] = doc.doc_types ?? [];
  const rows: Record<string, unknown>[] = [];
  if (types.includes("업무수행일지")) {
    const wl = extractWorklog(doc.raw_text ?? "");
    if (wl) {
      if (!doc.document_date && wl.visitDate) await db.from("care_documents").update({ document_date: wl.visitDate }).eq("id", docId);
      for (const it of wl.items.filter((i) => i.code === "s9_opinion" || i.code === "summary")) {
        rows.push({ care_recipient_id: recipientId, document_id: docId, section: it.code === "s9_opinion" ? "상담기록" : "향후계획", heading: it.label, body: it.text, document_date: wl.visitDate });
      }
    }
  }
  if (types.includes("욕구사정")) {
    for (const n of extractNarratives(doc.raw_text ?? "")) rows.push({ care_recipient_id: recipientId, document_id: docId, section: n.section, heading: n.heading, body: n.text, document_date: doc.document_date });
  }
  if (rows.length) saved = await saveNarrativeRows(db, rows);
  return { narratives: saved };
}

/* ── 문구 재작성 ───────────────────────────────────────────── */

/** 「의견 및 판단근거」의 문구를 같은 사실로 다시 씁니다. AI 연결이 있어야 합니다. */
export async function rewriteOpinion(
  db: SupabaseClient,
  p: { text: string; sectionTitle: string; recipientName: string; previous?: string[] }
): Promise<{ text: string }> {
  const text = String(p.text ?? "").trim();
  if (text.length < 10) throw new Error("다시 쓸 글이 너무 짧습니다. 판단근거를 조금 더 적은 뒤 눌러 주십시오.");
  if (!(await reachable(db))) throw new Error("인터넷 연결이 없어 문구를 다시 쓸 수 없습니다. 연결된 뒤 다시 눌러 주십시오.");
  const out = await rewriteOpinionWithAI({ recipientName: p.recipientName, sectionTitle: p.sectionTitle, text, previous: p.previous });
  if (!out.trim()) throw new Error("AI가 문구를 돌려주지 않았습니다. 잠시 뒤 다시 시도해 주십시오.");
  return { text: out.trim() };
}
