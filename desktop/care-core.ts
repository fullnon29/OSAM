// 「사회복지사 업무」(어르신 한 분 화면 · 업무수행일지 보조 · 모니터링 · 급여계획)의 핵심 로직.
//
// 욕구사정 도우미(assess-core)와 같은 방식입니다: 이 프로그램이 Supabase 와 AI 를 직접 부르고, 웹을 거치지 않습니다.
// 원칙
//   - 숫자·횟수·변경 내역은 코드가 모읍니다(일지 PDF 의 체크 표시를 좌표로 읽음). AI 는 그 사실을 문장으로 옮기기만 합니다.
//   - 일지·계획서·모니터링의 공식 등록은 포털입니다. 여기서는 초안·점검·복사·보관만 하고 포털에 쓰지 않습니다.
//   - 새 표(0022)가 아직 없으면 저장만 안 되고, 근거 보기·초안·복사는 그대로 됩니다.

import type { SupabaseClient } from "@supabase/supabase-js";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { extractWorklog, cleanFuturePlan } from "../src/lib/documents/extract-worklog";
import { readWorklogChecks, type WorklogChecks } from "../src/lib/documents/worklog-checks";
import { DOCUMENT_BUCKET } from "../src/lib/documents/import-runner";
import { rewriteRecordWithAI, draftMonitoringFormWithAI, draftPlanSectionWithAI, rewriteMonitoringPartWithAI } from "../src/lib/assessment-ai";
import { readMonitoringPdf, type MonitoringDoc } from "../src/lib/documents/monitoring-parse";
import { parseIyongFile, type ParsedIyong } from "./iyong-parse";
import { monitoringDocx, planDocx } from "./care-docx";
import {
  halfOf, monitoringDue, addDays, diffTime, splitOpinion, iyongVisit, josa, overlap, decisionColumn,
  type TimeItem, type PlanChange, type HalfPeriod, type MonitoringDue, type IyongLite, type MonForm,
} from "./care-rules";

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const todayStr = () => ymd(new Date());
const tidy = (s: unknown) => String(s ?? "").replace(/\s+/g, "");
const ltcKey = (s: unknown) => String(s ?? "").split("-")[0].trim();

/** 새 표·새 칸이 아직 없다는 오류인지(0022 SQL 실행 전) */
const isMissing = (e: { message?: string; code?: string } | null | undefined) =>
  !!e && /PGRST205|PGRST204|42P01|42703|Could not find the (table|column)|does not exist|schema cache/i.test(`${e.code ?? ""} ${e.message ?? ""}`);

export const SQL_HINT = "저장하려면 supabase\\migrations\\0022_care_monitoring_plans.sql 을 Supabase SQL Editor 에서 한 번 실행해야 합니다.";

async function reachable(db: SupabaseClient): Promise<boolean> {
  try {
    const { error } = await db.from("care_recipients").select("id", { head: true, count: "exact" }).limit(1);
    return !(error && /fetch failed|ENOTFOUND|ECONN|EAI_AGAIN|ETIMEDOUT|network|timed out/i.test(String(error.message)));
  } catch {
    return false;
  }
}

/* ── 업무수행일지 읽기 ─────────────────────────────────────── */

type DocRow = { id: string; filename: string; ext: string; storage_path: string; document_date: string | null; raw_text: string | null; created_at: string; worklog_checks?: WorklogChecks | null };

/** worklog_checks 칸이 있는지(0022 실행 여부). 한 번 확인하면 기억합니다. */
let checksColumn: boolean | null = null;
async function hasChecksColumn(db: SupabaseClient): Promise<boolean> {
  if (checksColumn !== null) return checksColumn;
  const { error } = await db.from("care_documents").select("worklog_checks").limit(1);
  if (error && !isMissing(error)) return false; // 연결 문제 등: 다음에 다시 확인
  checksColumn = !error;
  return checksColumn;
}

async function worklogDocs(db: SupabaseClient, recipientId: string, from?: string, to?: string, limit = 40): Promise<DocRow[]> {
  const withChecks = await hasChecksColumn(db);
  let q = db
    .from("care_documents")
    .select(`id, filename, ext, storage_path, document_date, raw_text, created_at${withChecks ? ", worklog_checks" : ""}`)
    .eq("care_recipient_id", recipientId)
    .contains("doc_types", ["업무수행일지"])
    .order("document_date", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(limit);
  if (from) q = q.gte("document_date", from);
  if (to) q = q.lte("document_date", to);
  const { data, error } = await q;
  if (error) throw new Error("업무수행일지를 읽지 못했습니다: " + error.message);
  // 같은 방문(같은 날짜)의 일지를 두 번 받아 올린 경우 가장 나중에 올린 것만 씁니다.
  const seen = new Set<string>();
  const out: DocRow[] = [];
  for (const d of (data ?? []) as unknown as DocRow[]) {
    const k = d.document_date ?? `없음:${d.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(d);
  }
  return out;
}

/** 일지 한 건의 체크 표시. 보관된 값이 없으면 원본 PDF 를 받아 읽고, 칸이 있으면 보관해 둡니다. */
async function ensureChecks(db: SupabaseClient, doc: DocRow): Promise<WorklogChecks | null> {
  if (doc.worklog_checks && doc.worklog_checks.version === 1) return doc.worklog_checks;
  if (doc.ext !== "pdf" || !doc.storage_path) return null;
  try {
    const { data, error } = await db.storage.from(DOCUMENT_BUCKET).download(doc.storage_path);
    if (error || !data) return null;
    const checks = await readWorklogChecks(new Uint8Array(await data.arrayBuffer()));
    if (checks && (await hasChecksColumn(db))) await db.from("care_documents").update({ worklog_checks: checks }).eq("id", doc.id);
    doc.worklog_checks = checks;
    return checks;
  } catch {
    return null;
  }
}

export type WorklogView = {
  docId: string;
  filename: string;
  visitDate: string | null;
  month: string | null;
  visitTime: string | null;
  visitor: string | null;
  /** 3항: 항목별 판단근거 글과 유지/악화/호전 */
  status: { label: string; mark: string | null; text: string }[];
  /** 3항 사. 기타 및 종합의견 */
  overall: string;
  /** 4·5항: 영역별 제공 여부와 확인내용 */
  provided: { area: string; mark: string | null; text: string }[];
  /** 6항 수급자(보호자) 상담 */
  consult: string;
  /** 7항 유의사항 및 세부계획 */
  future: string;
  futureMarks: { needChange: boolean | null; conditionChange: boolean; plan: string | null } | null;
  /** 체크 표시를 읽었는지 */
  checksRead: boolean;
};

function viewOf(doc: DocRow, checks: WorklogChecks | null): WorklogView {
  const raw = doc.raw_text ?? "";
  const wl = extractWorklog(raw);
  const textOf = (label: string) => wl?.items.find((i) => i.label === label)?.text ?? "";
  const labels = ["식사 및 영양상태", "보행", "신체기능", "배뇨·배변기능", "위생관리", "일상생활수행", "인지기능", "행동증상", "가족 및 생활환경"];
  const time = /(\d{4}-\d{2}-\d{2})\s*\(\s*(\d{1,2}:\d{2})\s*~\s*(\d{1,2}:\d{2})\s*\)/.exec(raw);
  const visitor = /방문자\s*성명\s*([가-힣]{2,5})\s*\(서명\)/.exec(raw);
  const date = doc.document_date ?? wl?.visitDate ?? null;
  return {
    docId: doc.id,
    filename: doc.filename,
    visitDate: date,
    month: date ? date.slice(0, 7) : null,
    visitTime: time ? `${time[2]}~${time[3]}` : null,
    visitor: visitor ? visitor[1] : null,
    status: labels.map((label) => ({ label, mark: checks?.status.find((s) => s.label === label)?.mark ?? null, text: textOf(label).replace(/^[-ㆍ·\s]+/, "") })),
    overall: textOf("기타 및 종합의견"),
    provided: (checks?.provided ?? []).filter((p) => p.mark).map((p) => ({ area: p.area, mark: p.mark, text: p.text ?? "" })),
    consult: textOf("수급자(보호자) 상담"),
    future: cleanFuturePlan(textOf("향후계획 및 기타사항")),
    futureMarks: checks ? checks.future : null,
    checksRead: !!checks,
  };
}

async function worklogViews(db: SupabaseClient, recipientId: string, from?: string, to?: string, limit = 12): Promise<WorklogView[]> {
  const docs = await worklogDocs(db, recipientId, from, to, limit);
  const out: WorklogView[] = [];
  // 한꺼번에 너무 많이 받지 않도록 네 건씩
  for (let i = 0; i < docs.length; i += 4) {
    const part = docs.slice(i, i + 4);
    const checks = await Promise.all(part.map((d) => ensureChecks(db, d)));
    part.forEach((d, k) => out.push(viewOf(d, checks[k])));
  }
  return out;
}

/** 일지 보조 화면: 최근 일지 몇 건(전월 참고용). */
export async function worklogAid(db: SupabaseClient, recipientId: string, limit = 4): Promise<{ worklogs: WorklogView[] }> {
  return { worklogs: await worklogViews(db, recipientId, undefined, undefined, limit) };
}

/** 기록 문구 재작성(일지의 판단근거·확인내용, 모니터링·계획서 글). AI 연결이 있어야 합니다. */
export async function rewriteRecord(db: SupabaseClient, p: { text: string; context: string; recipientName: string; previous?: string[]; avoid?: string }): Promise<{ text: string }> {
  const text = String(p.text ?? "").trim();
  if (text.length < 10) throw new Error("다시 쓸 글이 너무 짧습니다. 조금 더 적은 뒤 눌러 주십시오.");
  if (!(await reachable(db))) throw new Error("인터넷 연결이 없어 문구를 다시 쓸 수 없습니다. 연결된 뒤 다시 눌러 주십시오.");
  const out = await rewriteRecordWithAI({ recipientName: p.recipientName, context: p.context, text, previous: p.previous, avoid: p.avoid });
  if (!out.trim()) throw new Error("AI가 문구를 돌려주지 않았습니다. 잠시 뒤 다시 시도해 주십시오.");
  return { text: out.trim() };
}

/* ── 현재 계획서(포털에서 받은 최신본) ─────────────────────────── */

export type CurrentPlan = {
  planNo: string;
  appliedFrom: string | null;
  appliedTo: string | null;
  writtenAt: string | null;
  goals: string;
  opinion: string;
  time: TimeItem[];
  fetchedAt: string | null;
};

async function currentPlanOf(db: SupabaseClient, r: { name: string; ltc_number: string | null }): Promise<CurrentPlan | null> {
  const cols = "plan_no, applied_from, applied_to, written_at, goal_text, opinion_text, time_alloc, fetched_at, ltc_no, elder_name";
  const lk = ltcKey(r.ltc_number);
  let row: Record<string, unknown> | null = null;
  // 인정번호를 먼저 맞추고(동명이인 방지), 없을 때만 이름으로 맞춥니다.
  if (lk) {
    const { data } = await db.from("guide_care_plans").select(cols).like("ltc_no", `${lk}%`).order("applied_from", { ascending: false }).limit(1);
    row = (data?.[0] as Record<string, unknown>) ?? null;
  }
  if (!row) {
    const { data } = await db.from("guide_care_plans").select(cols).eq("elder_key", tidy(r.name)).limit(2);
    const list = (data ?? []) as Record<string, unknown>[];
    // 이름만 같고 인정번호가 다른 계획서는 다른 어르신의 것입니다.
    row = list.find((x) => !lk || !x.ltc_no || ltcKey(x.ltc_no) === lk) ?? null;
  }
  if (!row) return null;
  const time = ((row.time_alloc as { group?: string; label: string; cycle?: string; minutes: number; goal?: string }[]) ?? []).map((t) => ({ group: t.group ?? "", label: t.label, cycle: t.cycle ?? "", minutes: Number(t.minutes) || 0, ...(t.goal ? { goal: t.goal } : {}) }));
  return {
    planNo: String(row.plan_no ?? ""),
    appliedFrom: (row.applied_from as string | null) ?? null,
    appliedTo: (row.applied_to as string | null) ?? null,
    writtenAt: (row.written_at as string | null) ?? null,
    goals: String(row.goal_text ?? ""),
    opinion: String(row.opinion_text ?? ""),
    time,
    fetchedAt: (row.fetched_at as string | null) ?? null,
  };
}

/** 계획서 종합의견에 적힌 「방문요양 주 6회(180분)」을 읽습니다. */
function weeklyFromOpinion(opinion: string): { term: string; count: number; minutes: number } | null {
  const m = /방문요양\s*(주|월)\s*(\d+)\s*회\s*\(?\s*(\d+)\s*분/.exec(opinion.replace(/\*/g, " "));
  return m ? { term: m[1], count: Number(m[2]), minutes: Number(m[3]) } : null;
}

/* ── 위험도·욕구사정 요약 ───────────────────────────────────── */

type RiskLine = { kind: string; total: number; level: string; date: string | null; filename: string };

async function risksOf(db: SupabaseClient, recipientId: string): Promise<RiskLine[]> {
  const { data } = await db.from("care_documents").select("filename, risk_assessments, document_date").eq("care_recipient_id", recipientId).not("risk_assessments", "is", null);
  const out: RiskLine[] = [];
  for (const d of (data ?? []) as { filename: string; document_date: string | null; risk_assessments: Record<string, { total: number; level?: string; date?: string | null } | null> }[]) {
    const ra = d.risk_assessments ?? {};
    for (const [k, name] of [["fall", "낙상"], ["pressureUlcer", "욕창"], ["cognition", "인지"]] as const) {
      const v = ra[k];
      if (v && typeof v.total === "number") out.push({ kind: name, total: v.total, level: v.level ?? "", date: v.date ?? d.document_date ?? null, filename: d.filename });
    }
  }
  return out.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}

async function latestAssessment(db: SupabaseClient, recipientId: string): Promise<{ id: string | null; date: string | null; summary: string; source: string } | null> {
  const { data: a } = await db.from("needs_assessments").select("id, assessed_at, final_summary, status").eq("care_recipient_id", recipientId).order("assessed_at", { ascending: false }).limit(1).maybeSingle();
  const { data: n } = await db.from("narrative_samples").select("body, document_date, section").eq("care_recipient_id", recipientId).ilike("section", "%총평%").order("document_date", { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
  const fromApp = a?.final_summary ? { id: a.id as string, date: a.assessed_at as string, summary: a.final_summary as string, source: "도우미로 작성한 욕구사정" } : null;
  const fromDoc = n?.body ? { id: null, date: (n.document_date as string | null) ?? null, summary: n.body as string, source: "보관 서류의 욕구사정 총평" } : null;
  if (fromApp && fromDoc) return (fromApp.date ?? "") >= (fromDoc.date ?? "") ? fromApp : fromDoc;
  return fromApp ?? fromDoc;
}

/* ── 어르신 한 분 화면(허브) ─────────────────────────────────── */

type MonRow = { id: string; period: string; kind: string; period_from: string; period_to: string; assessed_at: string; status: string; decision: string | null; rewrite_due: string | null; portal_entered_at: string | null; items?: unknown; basis?: unknown; changes?: PlanChange[]; updated_at: string };
type PlanRow = { id: string; version: number; written_at: string; applied_from: string | null; applied_to: string | null; status: string; time_alloc: TimeItem[]; basis: Record<string, unknown> | null; portal_plan_no: string | null; portal_matched_at: string | null; updated_at: string };

async function monitoringsOf(db: SupabaseClient, recipientId: string): Promise<{ rows: MonRow[]; missing: boolean }> {
  const { data, error } = await db.from("care_monitorings").select("id, period, kind, period_from, period_to, assessed_at, status, decision, rewrite_due, portal_entered_at, items, basis, changes, updated_at").eq("care_recipient_id", recipientId).order("period_to", { ascending: false }).order("assessed_at", { ascending: false });
  if (error) { if (isMissing(error)) return { rows: [], missing: true }; throw new Error("모니터링 기록을 읽지 못했습니다: " + error.message); }
  return { rows: (data ?? []) as MonRow[], missing: false };
}

async function servicePlansOf(db: SupabaseClient, recipientId: string): Promise<{ rows: PlanRow[]; missing: boolean }> {
  const { data, error } = await db.from("care_service_plans").select("id, version, written_at, applied_from, applied_to, status, time_alloc, basis, portal_plan_no, portal_matched_at, updated_at").eq("care_recipient_id", recipientId).order("version", { ascending: false });
  if (error) { if (isMissing(error)) return { rows: [], missing: true }; throw new Error("급여계획 초안을 읽지 못했습니다: " + error.message); }
  return { rows: (data ?? []) as PlanRow[], missing: false };
}

/** 이번 반기에 수시 모니터링을 검토할 신호(일지의 체크 표시에서). */
function adhocSignals(views: WorklogView[], since: string): string[] {
  const out: string[] = [];
  for (const v of [...views].reverse()) {
    if (!v.visitDate || v.visitDate <= since) continue;
    const m = `${Number(v.visitDate.slice(5, 7))}월 일지`;
    const bad = v.status.filter((s) => s.mark === "악화").map((s) => s.label);
    const good = v.status.filter((s) => s.mark === "호전").map((s) => s.label);
    if (bad.length) out.push(`${m}: ${bad.join("·")} 악화`);
    if (good.length) out.push(`${m}: ${good.join("·")} 호전`);
    if (v.futureMarks?.needChange) out.push(`${m}: 서비스 욕구 변화 있음`);
    if (v.futureMarks?.conditionChange) out.push(`${m}: 심신상태 변화 있음`);
    if (v.futureMarks?.plan === "재작성") out.push(`${m}: 급여제공계획 재작성에 표시`);
  }
  return out;
}

export async function careHub(db: SupabaseClient, recipientId: string) {
  const { data: recipient, error } = await db.from("care_recipients").select("*").eq("id", recipientId).maybeSingle();
  if (error || !recipient) throw new Error("수급자를 찾지 못했습니다.");
  const today = todayStr();
  const half = halfOf(today);
  const [plan, mons, plans, assess, views, risks] = await Promise.all([
    currentPlanOf(db, recipient),
    monitoringsOf(db, recipientId),
    servicePlansOf(db, recipientId),
    latestAssessment(db, recipientId),
    worklogViews(db, recipientId, addDays(today, -200), undefined, 8),
    risksOf(db, recipientId),
  ]);

  const done = mons.rows.filter((m) => m.status === "completed").map((m) => (m.kind === "regular" ? m.period : halfOf(m.period_to).key));
  const due = monitoringDue(today, done, plan?.appliedFrom ?? null);
  const draftMon = mons.rows.find((m) => m.status === "draft") ?? null;

  // 재작성 기한: 「재작성」으로 끝낸 가장 최근 모니터링 뒤에 새 계획서가 없으면 알립니다.
  // 가장 최근에 끝낸 모니터링이 「계획 변경」일 때만 봅니다(그 뒤 「계속」으로 다시 평가했으면 해당 없음).
  const latestDone = [...mons.rows].filter((m) => m.status === "completed").sort((a, b) => b.assessed_at.localeCompare(a.assessed_at))[0];
  const lastRewrite = latestDone && latestDone.decision === "rewrite" ? latestDone : undefined;
  let rewrite: { due: string; left: number; fromMonitoring: string; done: boolean } | null = null;
  if (lastRewrite) {
    const dueDate = lastRewrite.rewrite_due ?? addDays(lastRewrite.assessed_at, 30);
    const doneByApp = plans.rows.some((p) => p.status === "completed" && p.written_at >= lastRewrite.assessed_at);
    const doneByPortal = !!plan?.writtenAt && plan.writtenAt >= lastRewrite.assessed_at;
    rewrite = { due: dueDate, left: Math.round((new Date(dueDate).getTime() - new Date(today).getTime()) / 86400000), fromMonitoring: lastRewrite.assessed_at, done: doneByApp || doneByPortal };
  }

  // 확정한 계획 초안을 포털에서 받은 계획서와 대조(시간표가 같으면 「포털 등록됨」)
  const planList = [] as (Omit<PlanRow, "time_alloc" | "basis"> & { portal: "matched" | "differs" | "waiting" | null; diffs: PlanChange[] })[];
  for (const p of plans.rows) {
    let portal: "matched" | "differs" | "waiting" | null = null;
    let diffs: PlanChange[] = [];
    if (p.status === "completed") {
      const prevNo = String((p.basis ?? {}).prev_plan_no ?? "");
      if (p.portal_matched_at) portal = "matched";
      else if (plan && plan.planNo && plan.planNo !== prevNo && (plan.writtenAt ?? "") >= p.written_at) {
        diffs = diffTime(p.time_alloc ?? [], plan.time);
        portal = diffs.length ? "differs" : "matched";
        if (!diffs.length) await db.from("care_service_plans").update({ portal_plan_no: plan.planNo, portal_matched_at: new Date().toISOString() }).eq("id", p.id);
      } else portal = "waiting";
    }
    const { time_alloc: _t, basis: _b, ...rest } = p;
    void _t; void _b;
    planList.push({ ...rest, portal, diffs });
  }

  // 최근 여섯 달의 일지 유무
  const months: { month: string; view: WorklogView | null }[] = [];
  const base = new Date(today.slice(0, 7) + "-01T00:00:00");
  for (let i = 0; i < 6; i++) {
    const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    months.push({ month: key, view: views.find((v) => v.month === key) ?? null });
  }

  const lastMonAt = mons.rows.find((m) => m.status === "completed")?.assessed_at ?? half.from;
  const thisYear = today.slice(0, 4);
  return {
    recipient,
    today,
    tablesMissing: mons.missing || plans.missing,
    assessment: assess ? { date: assess.date, source: assess.source } : null,
    plan: plan ? { planNo: plan.planNo, appliedFrom: plan.appliedFrom, appliedTo: plan.appliedTo, writtenAt: plan.writtenAt, items: plan.time.length, weekly: weeklyFromOpinion(plan.opinion), writtenThisYear: (plan.writtenAt ?? "").startsWith(thisYear) } : null,
    months: months.map((m) => ({ month: m.month, has: !!m.view, visitDate: m.view?.visitDate ?? null, bad: m.view?.status.filter((s) => s.mark === "악화").length ?? 0, good: m.view?.status.filter((s) => s.mark === "호전").length ?? 0, plan: m.view?.futureMarks?.plan ?? null, checksRead: m.view?.checksRead ?? false })),
    monitorings: mons.rows.map(({ items: _i, basis: _b, changes: _c, ...m }) => { void _c; const f = (_i as { form?: MonForm } | undefined)?.form; return { ...m, formDecision: f?.decision ?? null, goalCount: f?.goals?.length ?? 0, unmetCount: f?.goals?.filter((g) => g.achieved === false).length ?? 0, author: f?.author ?? "", fromPortal: String((_b as { source?: string } | null)?.source ?? "").startsWith("portal") }; }),
    monitoringDraft: draftMon ? { id: draftMon.id, period: draftMon.period } : null,
    due,
    signals: adhocSignals(views, lastMonAt),
    rewrite,
    servicePlans: planList,
    risks: risks.slice(0, 6),
  };
}

/** 목록에 보일 「할 일」: 이번 반기 모니터링 유무, 재작성 기한. */
export type OverviewRow = {
  /** 이번 반기 모니터링 */
  mon: "done" | "draft" | null;
  /** 계획 변경으로 끝났는데 새 계획서가 아직 없을 때의 재작성 기한 */
  rewriteDue: string | null;
  /** 가장 최근에 끝낸 모니터링: 작성(평가)일과 계획 계속/변경/종료 */
  last: { date: string; decision: "계속" | "변경" | "종료" | null } | null;
};

/** 목록에 보일 「할 일」: 가장 최근 모니터링의 작성일·계획 변경 유무, 이번 반기 유무, 변경 뒤 계획서 반영 기한. */
export async function careOverview(db: SupabaseClient): Promise<{ missing: boolean; period: HalfPeriod; byRecipient: Record<string, OverviewRow> }> {
  const period = halfOf(todayStr());
  const { data, error } = await db.from("care_monitorings").select("care_recipient_id, period_to, status, decision, assessed_at, form_decision:items->form->>decision");
  if (error) { if (isMissing(error)) return { missing: true, period, byRecipient: {} }; throw new Error("모니터링 현황을 읽지 못했습니다: " + error.message); }
  const rows = (data ?? []) as { care_recipient_id: string; period_to: string; status: string; decision: string | null; assessed_at: string; form_decision: string | null }[];

  // 변경 뒤 새 계획서가 있는지(포털에서 받은 계획서의 작성일이 평가일 이후인지)
  const { data: rs } = await db.from("care_recipients").select("id, ltc_number");
  const ltcOf = new Map(((rs ?? []) as { id: string; ltc_number: string | null }[]).map((r) => [r.id, ltcKey(r.ltc_number)]));
  const { data: ps } = await db.from("guide_care_plans").select("ltc_no, written_at");
  const writtenBy = new Map<string, string>();
  for (const p of (ps ?? []) as { ltc_no: string | null; written_at: string | null }[]) {
    const k = ltcKey(p.ltc_no);
    if (k && p.written_at && (writtenBy.get(k) ?? "") < p.written_at) writtenBy.set(k, p.written_at);
  }

  const by: Record<string, OverviewRow> = {};
  for (const m of rows) {
    const cur = by[m.care_recipient_id] ?? { mon: null, rewriteDue: null, last: null };
    if (halfOf(m.period_to).key === period.key) cur.mon = m.status === "completed" ? "done" : cur.mon ?? "draft";
    if (m.status === "completed" && (!cur.last || m.assessed_at > cur.last.date)) {
      const dec = (m.form_decision as "계속" | "변경" | "종료" | null) ?? (m.decision === "rewrite" ? "변경" : m.decision === "keep" ? "계속" : null);
      cur.last = { date: m.assessed_at, decision: dec };
    }
    by[m.care_recipient_id] = cur;
  }
  for (const [id, cur] of Object.entries(by)) {
    if (cur.last?.decision === "변경") {
      const written = writtenBy.get(ltcOf.get(id) ?? "") ?? "";
      if (!(written && written >= cur.last.date)) cur.rewriteDue = addDays(cur.last.date, 30);
    }
  }
  return { missing: false, period, byRecipient: by };
}

/* ── 모니터링 (포털 「급여제공계획서 모니터링」 서식) ───────────────
   표: 목표 | 달성/미달성 | 횟수목표 미달성 원인(분석) | 향후계획 → 종합의견(1. 목표달성상황 / 2. 종합의견) → 계획 계속·변경·종료.
   목표 행은 계획서의 「모니터링 세부목표」(MNTR_DETAIL_GOAL_CONTN)입니다. DB 에는 없어서 작업 폴더\급여제공계획서\*.json 에서 읽습니다. */

export type MonitoringBasis = Awaited<ReturnType<typeof monitoringBasis>>;

const monthLabel = (m: string | null) => (m ? `${Number(m.slice(5, 7))}월` : "날짜 미상");

/** 받아 둔 계획서(.json)에서 모니터링 세부목표를 읽습니다(서식 표의 행, 계획서 항목 순서·중복 제거). */
export function planGoalsLocal(workDir: string | undefined, ltcNo: string | null, planNo?: string | null): string[] {
  const key = ltcKey(ltcNo);
  if (!workDir || !key) return [];
  const dir = path.join(workDir, "급여제공계획서");
  if (!existsSync(dir)) return [];
  try {
    const files = readdirSync(dir).filter((f) => f.endsWith(".json") && f.includes(`_${key}_`)).sort();
    const pick = (planNo ? files.find((f) => f.includes(planNo)) : undefined) ?? files[files.length - 1];
    if (!pick) return [];
    const j = JSON.parse(readFileSync(path.join(dir, pick), "utf8")) as { screenData?: { ds_npba51Prn?: Record<string, string>[] } };
    const rows = [...(j.screenData?.ds_npba51Prn ?? [])].sort((a, b) => Number(a.POF_SEQ_NO ?? 0) - Number(b.POF_SEQ_NO ?? 0));
    const out: string[] = [];
    for (const r of rows) {
      if ((r.PAY_CONTN_CHOICE_YN ?? "Y") === "N") continue;
      const g = String(r.MNTR_DETAIL_GOAL_CONTN ?? "").trim();
      if (g && !out.includes(g)) out.push(g);
    }
    return out;
  } catch {
    return [];
  }
}

/** 목표 문장과 일지 3항 항목의 대응(근거 표시용 — 달성 여부를 대신 정하지는 않습니다) */
const GOAL_AREAS: { re: RegExp; labels: string[] }[] = [
  { re: /청결|위생|목욕|세면/, labels: ["위생관리"] },
  { re: /이동|낙상|보행/, labels: ["보행", "신체기능"] },
  { re: /화장실|배뇨|배변/, labels: ["배뇨·배변기능"] },
  { re: /식사|식단|영양/, labels: ["식사 및 영양상태"] },
  { re: /운동|관절|근력/, labels: ["신체기능"] },
  { re: /정서|우울|말벗/, labels: ["행동증상", "인지기능"] },
  { re: /일상생활|개인활동|가사/, labels: ["일상생활수행"] },
  { re: /인지/, labels: ["인지기능"] },
];

export async function monitoringBasis(db: SupabaseClient, recipientId: string, from: string, to: string, workDir?: string) {
  const { data: recipient } = await db.from("care_recipients").select("id, name, ltc_grade, ltc_number").eq("id", recipientId).maybeSingle();
  if (!recipient) throw new Error("수급자를 찾지 못했습니다.");
  const plan = await currentPlanOf(db, recipient);
  // 평가 시작일을 비워 두면 포털 서식처럼 현재 계획서의 적용 시작일부터 봅니다(없으면 이번 반기 시작).
  if (!from) from = plan?.appliedFrom ?? halfOf(to).from;
  const [viewsDesc, risks, assess, mons] = await Promise.all([
    worklogViews(db, recipientId, from, to, 12),
    risksOf(db, recipientId),
    latestAssessment(db, recipientId),
    monitoringsOf(db, recipientId),
  ]);
  const views = [...viewsDesc].reverse(); // 오래된 달부터
  const labels = ["식사 및 영양상태", "보행", "신체기능", "배뇨·배변기능", "위생관리", "일상생활수행", "인지기능", "행동증상", "가족 및 생활환경"];
  const statusRows = labels.map((label) => {
    const marks = views.map((v) => ({ month: v.month, mark: v.status.find((s) => s.label === label)?.mark ?? null, text: v.status.find((s) => s.label === label)?.text ?? "" }));
    return { label, marks, bad: marks.filter((m) => m.mark === "악화").length, good: marks.filter((m) => m.mark === "호전").length, keep: marks.filter((m) => m.mark === "유지").length };
  });
  const areas = [...new Set(views.flatMap((v) => v.provided.map((p) => p.area)))];
  const providedRows = areas.map((area) => {
    const cells = views.map((v) => ({ month: v.month, mark: v.provided.find((p) => p.area === area)?.mark ?? null, text: v.provided.find((p) => p.area === area)?.text ?? "" }));
    return { area, cells, yes: cells.filter((c) => c.mark === "제공").length, no: cells.filter((c) => c.mark === "미제공").length };
  });
  const futureRows = views.map((v) => ({ month: v.month, ...(v.futureMarks ?? { needChange: null, conditionChange: false, plan: null }), text: v.future }));
  const consults = views.filter((v) => v.consult).map((v) => ({ month: v.month, text: v.consult }));
  const overall = views.filter((v) => v.overall).map((v) => ({ month: v.month, text: v.overall }));
  const checksRead = views.filter((v) => v.checksRead).length;

  // 기간 안에 일지가 없는 달
  const missingMonths: string[] = [];
  for (let d = new Date(from.slice(0, 7) + "-01T00:00:00"); ymd(d) <= to && ymd(d) <= todayStr(); d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    if (!views.some((v) => v.month === k)) missingMonths.push(k);
  }

  // 이전 모니터링(서식의 글 본보기·같은 문장 되풀이 점검): 가장 최근에 끝낸 것
  const prevRow = mons.rows.find((m) => m.status === "completed" && (m.items as { form?: unknown } | undefined)?.form) ?? null;
  const prevForm = (prevRow?.items as { form?: MonForm } | undefined)?.form ?? null;
  const importedOrg = String((mons.rows.find((m) => (m.basis as { org?: string } | null)?.org)?.basis as { org?: string } | undefined)?.org ?? "");

  // 목표 표의 행
  // 목표는 서버에 저장된 계획서(항목마다 목표가 붙어 있음)를 먼저, 없으면 이 PC 에 받아 둔 계획서 .json 에서 읽습니다.
  const dbGoals: string[] = [];
  for (const t of plan?.time ?? []) if (t.goal && !dbGoals.includes(t.goal)) dbGoals.push(t.goal);
  let goals = dbGoals.length ? dbGoals : planGoalsLocal(workDir, recipient.ltc_number, plan?.planNo);
  let goalsSource: "plan" | "previous" | "none" = goals.length ? "plan" : "none";
  if (!goals.length && prevForm?.goals?.length) { goals = prevForm.goals.map((g) => g.goal); goalsSource = "previous"; }
  if (prevForm?.goals?.length && goals.length) {
    const order = prevForm.goals.map((g) => tidy(g.goal));
    const rank = (g: string) => { const i = order.indexOf(tidy(g)); return i < 0 ? 99 : i; };
    goals = [...goals].sort((a, b) => rank(a) - rank(b));
  }
  const goalHints = goals.map((goal) => {
    const rel = GOAL_AREAS.find((a) => a.re.test(goal))?.labels ?? [];
    const rows = statusRows.filter((r) => rel.includes(r.label));
    const bad = rows.flatMap((r) => r.marks.filter((m) => m.mark === "악화").map((m) => `${monthLabel(m.month)} ${r.label} 악화`));
    const keep = rows.reduce((a, r) => a + r.keep, 0);
    const suggest: boolean | null = views.length && checksRead && !bad.length ? true : null;
    return { goal, areas: rel, bad, keep, suggest };
  });

  const riskIn = risks.filter((r) => !r.date || r.date <= to);

  /* 코드가 만드는 집계 문장(숫자는 여기서만 만듭니다) */
  const n = views.length;
  const span = `${from}~${to}`;
  const rule: Record<string, string> = {};
  if (!n) rule.provided = `평가 기간(${span})의 업무수행일지가 없어 제공 여부를 확인하지 못함. [확인 후 기재]`;
  else if (!checksRead) rule.provided = `평가 기간(${span})의 업무수행일지 ${n}건을 확인함. [확인 후 기재] (일지의 제공 표시를 읽지 못했습니다)`;
  else {
    const parts = providedRows.filter((r) => r.yes + r.no > 0).map((r) => `${r.area} ${r.yes + r.no}회 중 ${r.yes}회 제공${r.no ? `(미제공 ${r.no}회: ${r.cells.filter((c) => c.mark === "미제공").map((c) => monthLabel(c.month)).join("·")})` : ""}`);
    rule.provided = `평가 기간(${span})의 업무수행일지 ${n}건(${views.map((v) => monthLabel(v.month)).join("·")})에서 급여제공계획에 따른 제공 여부를 확인한 결과, ${parts.join(", ")}으로 확인됨.` + (providedRows.some((r) => r.no) ? " 미제공 사유: [확인 후 기재]" : "");
  }
  const changed = statusRows.filter((r) => r.bad + r.good > 0);
  if (!n || !checksRead) rule.status = "[확인 후 기재]";
  else if (changed.length)
    rule.status = `업무수행일지 ${n}건의 심신상태 확인에서 ` + changed.map((r) => `${r.label}${josa(r.label, "은/는")} ${r.marks.filter((m) => m.mark === "악화").length ? r.marks.filter((m) => m.mark === "악화").map((m) => monthLabel(m.month)).join("·") + " 악화" : ""}${r.bad && r.good ? ", " : ""}${r.good ? r.marks.filter((m) => m.mark === "호전").map((m) => monthLabel(m.month)).join("·") + " 호전" : ""}`).join(", ") + `으로 표시되었고, 그 밖의 항목은 유지로 확인됨.`;
  else rule.status = `업무수행일지 ${n}건(${views.map((v) => monthLabel(v.month)).join("·")}) 모두 식사·보행·신체기능·배뇨배변·위생관리·일상생활수행·인지기능·행동증상이 유지로 표시됨.`;
  const fall = riskIn.find((r) => r.kind === "낙상"), ulcer = riskIn.find((r) => r.kind === "욕창"), cog = riskIn.find((r) => r.kind === "인지");
  const riskText = [fall && `낙상위험도 ${fall.total}점(${fall.level}${fall.date ? ", " + fall.date : ""})`, ulcer && `욕창위험도 ${ulcer.total}점(${ulcer.level}${ulcer.date ? ", " + ulcer.date : ""})`, cog && `인지기능 ${cog.total}점${cog.date ? "(" + cog.date + ")" : ""}`].filter(Boolean).join(", ");
  rule.risk = riskText ? `${riskText}으로 평가됨.` : "";
  const redo = futureRows.filter((f) => f.plan === "재작성" || f.needChange === true || f.conditionChange);
  rule.future = !n || !checksRead ? ""
    : redo.length ? `${redo.map((f) => monthLabel(f.month)).join("·")} 일지에서 서비스 욕구 변화 또는 급여제공계획 재작성이 필요하다고 표시됨.`
    : `평가 기간의 일지 ${n}건 모두 서비스 욕구 변화 없음, 급여제공계획 유지로 표시됨.`;

  /* 사람이 꼭 봐야 할 점(자료만으로 드러나는 것) */
  const alerts: string[] = [];
  if (!goals.length) alerts.push("목표 표에 넣을 모니터링 세부목표를 찾지 못했습니다(작업 폴더\\급여제공계획서에 이 어르신의 계획서 .json 이 없거나 이전 모니터링이 없습니다). 「포털에서 최신 계획서 받기」를 한 번 해 주시거나 목표를 직접 추가하십시오.");
  else if (goalsSource === "previous") alerts.push("계획서에서 목표를 읽지 못해 이전 모니터링의 목표를 불러왔습니다. 현재 계획서와 같은지 확인하십시오.");
  if (!n) alerts.push(`평가 기간(${span})에 보관된 업무수행일지가 없습니다. 「일지 없는 달 수집하기」로 먼저 받아 주십시오.`);
  if (missingMonths.length && n) alerts.push(`일지가 없는 달: ${missingMonths.map((m) => monthLabel(m)).join("·")} — 방문하지 못한 사유가 있으면 종합의견에 적으십시오.`);
  if (n && checksRead < n) alerts.push(`일지 ${n}건 중 ${n - checksRead}건은 체크 표시(유지/악화/호전)를 읽지 못했습니다. 집계에서 빠져 있습니다.`);
  const badRows = changed.filter((r) => r.bad);
  if (badRows.length && !redo.length) alerts.push(`일지에 「악화」 표시(${badRows.map((r) => r.label).join("·")})가 있는데 7항은 모두 「급여제공계획 유지」입니다. 관련 목표의 달성 여부와 「계획 계속/변경」을 신중히 정하고, 계속이라면 그 판단근거를 종합의견에 적으십시오.`);
  if (redo.length) alerts.push(`${redo.map((f) => monthLabel(f.month)).join("·")} 일지에 욕구 변화 또는 계획 재작성 표시가 있습니다. 변경이 필요하면 「계획 변경」을 고르고 변경 항목 표를 채우십시오.`);
  const stale = (r: RiskLine | undefined, name: string) => { if (!r) alerts.push(`보관된 서류에 ${name} 위험도 평가가 없습니다(평가 지표: 반기별 1회 이상).`); else if (!r.date || r.date < from) alerts.push(`${name} 위험도 평가가 이번 평가 기간에 없습니다(보관 서류 기준 마지막 ${r.date ?? "날짜 미상"}). 평가 지표는 반기별 1회 이상입니다.`); };
  stale(fall, "낙상"); stale(ulcer, "욕창");
  for (let i = 1; i < views.length; i++) {
    const a = views[i - 1].status.map((x) => x.text).join(" "), b = views[i].status.map((x) => x.text).join(" ");
    if (a.length > 60 && overlap(a, b) >= 0.97) { alerts.push(`${monthLabel(views[i - 1].month)}·${monthLabel(views[i].month)} 일지의 판단근거가 거의 같은 문장입니다. 평가에서 형식적 기재로 볼 수 있으니 일지 보조의 문구 재작성을 권합니다.`); break; }
  }

  /* AI 에 넘길 근거 글 */
  const cut = (s: string, len: number) => (s.length > len ? s.slice(0, len) + "…" : s);
  const facts: string[] = [];
  facts.push(`평가 기간: ${span} / 확인한 업무수행일지 ${n}건: ${views.map((v) => `${v.visitDate ?? "날짜 미상"}${v.visitor ? "(" + v.visitor + ")" : ""}`).join(", ") || "없음"}`);
  if (missingMonths.length) facts.push(`일지가 없는 달: ${missingMonths.join(", ")}`);
  if (plan) {
    facts.push(`현재 급여제공계획서(${plan.planNo}, 적용 ${plan.appliedFrom ?? "?"}~${plan.appliedTo ?? "?"})의 목표:\n${plan.goals}`);
    facts.push("시간표: " + plan.time.map((t) => `${t.label} ${t.cycle}(${t.minutes}분)`).join(" / "));
  }
  facts.push("일지 3항(심신상태) 표시와 판단근거:");
  for (const r of statusRows) {
    const marks = r.marks.map((m) => `${monthLabel(m.month)} ${m.mark ?? "표시없음"}`).join(", ");
    const texts = r.marks.filter((m) => m.text).slice(-3).map((m) => `${monthLabel(m.month)}: ${cut(m.text, 160)}`).join(" | ");
    facts.push(`- ${r.label}: ${marks}${texts ? `\n  판단근거 ${texts}` : ""}`);
  }
  if (overall.length) facts.push("일지 3항 기타 및 종합의견:\n" + overall.slice(-3).map((o) => `- ${monthLabel(o.month)}: ${cut(o.text, 300)}`).join("\n"));
  facts.push("일지 4·5항(제공 확인):");
  for (const r of providedRows) facts.push(`- ${r.area}: 제공 ${r.yes}회, 미제공 ${r.no}회${r.cells.filter((c) => c.text).slice(-2).map((c) => `\n  ${monthLabel(c.month)} 확인내용: ${cut(c.text, 200)}`).join("")}`);
  if (consults.length) facts.push("일지 6항(수급자·보호자 상담):\n" + consults.slice(-4).map((c) => `- ${monthLabel(c.month)}: ${cut(c.text, 300)}`).join("\n"));
  facts.push("일지 7항(향후계획) 표시: " + (futureRows.map((f) => `${monthLabel(f.month)} 욕구변화 ${f.needChange === true ? "있음" : f.needChange === false ? "없음" : "표시없음"}·계획 ${f.plan ?? "표시없음"}`).join(", ") || "없음"));
  const futureTexts = futureRows.filter((f) => f.text).slice(-3);
  if (futureTexts.length) facts.push("일지 7항 유의사항·세부계획:\n" + futureTexts.map((f) => `- ${monthLabel(f.month)}: ${cut(f.text, 240)}`).join("\n"));
  if (riskIn.length) facts.push("위험도 평가: " + riskIn.slice(0, 6).map((r) => `${r.kind} ${r.total}점${r.level ? "(" + r.level + ")" : ""} ${r.date ?? ""}`).join(", "));
  if (assess) facts.push(`가장 최근 욕구사정 총평(${assess.date ?? "날짜 미상"}):\n${cut(assess.summary, 1200)}`);

  // 센터에서 자주 쓰는 어조 본보기: 다른 어르신의 가장 최근 완성 모니터링 3건(어르신마다 1건)
  const toneSamples: { s1: string; s2: string; plans: string[] }[] = [];
  try {
    const { data: toneRows } = await db.from("care_monitorings").select("care_recipient_id, assessed_at, items").eq("status", "completed").neq("care_recipient_id", recipientId).order("assessed_at", { ascending: false }).limit(60);
    const seenR = new Set<string>();
    for (const t of (toneRows ?? []) as { care_recipient_id: string; items: { form?: MonForm } | null }[]) {
      const f = t.items?.form;
      if (!f?.s2 || !f.goals?.length || seenR.has(t.care_recipient_id)) continue;
      seenR.add(t.care_recipient_id);
      toneSamples.push({ s1: f.s1 ?? "", s2: f.s2, plans: f.goals.map((g) => g.plan).filter(Boolean).slice(0, 2) });
      if (toneSamples.length >= 3) break;
    }
  } catch { /* 본보기가 없어도 됩니다 */ }

  // 규칙만으로 만든 초안(AI 연결이 없을 때): 계산된 사실을 문장으로 이어 붙임
  const ruleS1 = "- " + rule.provided;
  const ruleS2 = ["- " + rule.status, rule.risk && "- " + rule.risk, rule.future && "- " + rule.future].filter(Boolean).join("\n");

  return {
    recipient,
    from, to,
    worklogs: views,
    statusRows, providedRows, futureRows, consults, overall,
    missingMonths,
    checksRead,
    risks: riskIn.slice(0, 8),
    assessment: assess,
    plan: plan ? { planNo: plan.planNo, appliedFrom: plan.appliedFrom, appliedTo: plan.appliedTo, writtenAt: plan.writtenAt, goals: plan.goals, time: plan.time, weekly: weeklyFromOpinion(plan.opinion) } : null,
    goals, goalsSource, goalHints,
    previous: prevRow && prevForm ? { period: prevRow.period, assessed_at: prevRow.assessed_at, form: prevForm } : null,
    orgCode: importedOrg,
    toneSamples,
    ruleNotes: rule,
    ruleDraft: { s1: ruleS1, s2: ruleS2 },
    alerts,
    facts: facts.join("\n"),
    tablesMissing: mons.missing,
  };
}

/** 서식 글칸 초안: 코드가 만든 근거로 AI 가 목표별 향후계획·종합의견을 씁니다. 연결이 없으면 집계 문장만 돌려줍니다. */
export async function draftMonitoring(db: SupabaseClient, p: { recipientId: string; from: string; to: string; notes?: string; workDir?: string; goals?: string[]; decision?: "계속" | "변경" | "종료" | null; base?: { goals: { goal: string; plan: string; cause: string }[]; s1: string; s2: string } | null }) {
  const basis = await monitoringBasis(db, p.recipientId, p.from, p.to, p.workDir);
  const goals = p.goals?.length ? p.goals : basis.goals;
  let usedAI = false;
  let out: { goals: { plan: string; cause: string }[]; s1: string; s2: string } = { goals: goals.map(() => ({ plan: "", cause: "" })), s1: basis.ruleDraft.s1, s2: basis.ruleDraft.s2 };
  const hasBaseText = !!p.base && (p.base.s1.trim() || p.base.s2.trim() || p.base.goals.some((g) => g.plan.trim()));
  if ((basis.worklogs.length || hasBaseText) && goals.length && (await reachable(db))) {
    const ai = await draftMonitoringFormWithAI({
      recipientName: basis.recipient.name,
      periodLabel: `${p.from}~${p.to}`,
      facts: basis.facts,
      goals,
      ruleNotes: Object.values(basis.ruleNotes).filter(Boolean).join("\n"),
      notes: p.notes,
      previous: basis.previous ? { goals: basis.previous.form.goals.map((g) => ({ goal: g.goal, plan: g.plan })), s1: basis.previous.form.s1, s2: basis.previous.form.s2 } : null,
      decision: p.decision ?? null,
      base: p.base ?? null,
      toneSamples: basis.toneSamples,
    });
    if (ai) { out = ai; usedAI = true; }
  }
  return { ...out, usedAI, ruleDraft: basis.ruleDraft };
}

/** 모니터링의 한 칸(목표 하나의 향후계획·원인, 또는 종합의견)만 센터 어조로 다시 씁니다. */
export async function monitoringPart(p: Parameters<typeof rewriteMonitoringPartWithAI>[0]) {
  const r = await rewriteMonitoringPartWithAI(p);
  if (!r) throw new Error("AI가 글을 돌려주지 않았습니다. 연결을 확인하고 다시 눌러 주십시오.");
  return r;
}

export async function getMonitoring(db: SupabaseClient, id: string) {
  const { data, error } = await db.from("care_monitorings").select("*").eq("id", id).single();
  if (error || !data) throw new Error(isMissing(error) ? SQL_HINT : "모니터링 기록을 찾지 못했습니다.");
  return data;
}

export async function saveMonitoring(
  db: SupabaseClient,
  p: {
    id?: string | null; recipientId: string; authorId: string; kind: "regular" | "adhoc"; from: string; to: string; assessedAt: string;
    form: MonForm; changes: PlanChange[]; planNo: string | null; status: "draft" | "completed"; basis?: unknown;
  }
) {
  const half = halfOf(p.to);
  const row: Record<string, unknown> = {
    care_recipient_id: p.recipientId,
    kind: p.kind,
    period_from: p.from,
    period_to: p.to,
    assessed_at: p.assessedAt || todayStr(),
    author_id: p.authorId || null,
    items: { form: p.form },
    decision: decisionColumn(p.form.decision),
    decision_basis: null,
    changes: p.changes ?? [],
    plan_no: p.planNo,
    rewrite_due: p.form.decision === "변경" ? addDays(p.assessedAt || todayStr(), 30) : null,
    status: p.status,
    updated_at: new Date().toISOString(),
  };
  if (p.basis !== undefined) row.basis = p.basis;
  if (p.id) {
    const { data, error } = await db.from("care_monitorings").update(row).eq("id", p.id).select().single();
    if (error) throw new Error(isMissing(error) ? SQL_HINT : "저장하지 못했습니다: " + error.message);
    return data;
  }
  let period = half.key;
  if (p.kind === "adhoc") {
    const { count } = await db.from("care_monitorings").select("id", { count: "exact", head: true }).eq("care_recipient_id", p.recipientId).eq("kind", "adhoc").like("period", `${half.key}%`);
    period = `${half.key}-수시${(count ?? 0) + 1}`;
  }
  const { data, error } = await db.from("care_monitorings").insert({ ...row, period }).select().single();
  if (error) throw new Error(isMissing(error) ? SQL_HINT : "저장하지 못했습니다: " + error.message);
  return data;
}

type ImportResult = { ok: boolean; status: "new" | "same" | "unmatched" | "unreadable" | "no-table"; name: string; evalDate: string | null; message: string; warnings: string[] };

/** 포털에서 받은 모니터링 PDF 1건을 읽어 보관합니다(이미 있는 평가일이면 건너뜀). 포털에 쓰는 것은 아닙니다. */
export async function importMonitoringDoc(db: SupabaseClient, bytes: Uint8Array, filename = ""): Promise<ImportResult> {
  const doc = await readMonitoringPdf(bytes);
  if (!doc) return { ok: false, status: "unreadable", name: "", evalDate: null, message: `${filename || "파일"}: 모니터링 서식으로 읽히지 않습니다.`, warnings: [] };
  return storeMonitoringDoc(db, doc, filename, "portal-pdf");
}

/** 읽어 낸 모니터링 1건을 어르신에 연결해 보관합니다(같은 평가일이 이미 있으면 건너뜀). */
async function storeMonitoringDoc(db: SupabaseClient, doc: MonitoringDoc, filename: string, source: "portal-pdf" | "portal-data", extra?: Record<string, unknown>): Promise<ImportResult> {
  const lk = ltcKey(doc.recipient.ltcNo);
  const { data: rs } = await db.from("care_recipients").select("id, name, ltc_number").like("ltc_number", `${lk}%`).limit(2);
  const r = (rs ?? [])[0] as { id: string; name: string } | undefined;
  if (!r) return { ok: false, status: "unmatched", name: doc.recipient.name, evalDate: doc.evalDate, message: `${doc.recipient.name}(${doc.recipient.ltcNo}) 어르신을 수급자 표에서 찾지 못했습니다.`, warnings: doc.warnings };
  if (!doc.evalDate || !doc.periodFrom || !doc.periodTo) return { ok: false, status: "unreadable", name: r.name, evalDate: doc.evalDate, message: `${r.name}: 평가기간·평가일을 읽지 못했습니다.`, warnings: doc.warnings };
  const { data: same, error: e1 } = await db.from("care_monitorings").select("id").eq("care_recipient_id", r.id).eq("assessed_at", doc.evalDate).eq("period_to", doc.periodTo).limit(1);
  if (e1) return { ok: false, status: isMissing(e1) ? "no-table" : "unreadable", name: r.name, evalDate: doc.evalDate, message: isMissing(e1) ? SQL_HINT : "확인하지 못했습니다: " + e1.message, warnings: doc.warnings };
  if (same?.length) return { ok: true, status: "same", name: r.name, evalDate: doc.evalDate, message: `${r.name} ${doc.evalDate}: 이미 보관되어 있습니다.`, warnings: doc.warnings };
  const form: MonForm = { goals: doc.goals.map((g) => ({ goal: g.goal, achieved: g.achieved, cause: g.cause, plan: g.plan })), s1: doc.s1, s2: doc.s2, decision: doc.decision, options: doc.options, author: doc.author };
  const row = {
    care_recipient_id: r.id,
    period: halfOf(doc.periodTo).key,
    kind: "regular",
    period_from: doc.periodFrom,
    period_to: doc.periodTo,
    assessed_at: doc.evalDate,
    author_id: null,
    items: { form },
    basis: { source, filename, org: doc.org, planNotice: doc.planNotice, planFrom: doc.planFrom, planTo: doc.planTo, benefit: doc.benefit, ...(extra ?? {}) },
    decision: decisionColumn(doc.decision),
    changes: [],
    rewrite_due: null,
    portal_entered_at: doc.evalDate,
    status: "completed",
  };
  const { error } = await db.from("care_monitorings").insert(row);
  if (error) return { ok: false, status: isMissing(error) ? "no-table" : "unreadable", name: r.name, evalDate: doc.evalDate, message: isMissing(error) ? SQL_HINT : "보관하지 못했습니다: " + error.message, warnings: doc.warnings };
  return { ok: true, status: "new", name: r.name, evalDate: doc.evalDate, message: `${r.name} ${doc.evalDate} 모니터링을 보관했습니다(${doc.goals.length}개 목표 · ${doc.decision ? "계획 " + doc.decision : "결정 표시 없음"}).`, warnings: doc.warnings };
}

/* ── 포털 화면 자료(mon-download 가 읽어 둔 .json)로 보관 ───────────────
   ds_npba42(머리: 평가일·작성자·종합의견·체크)와 ds_npba43(목표 표)를 그대로 옮깁니다. PDF 를 읽는 것보다 정확합니다.
   체크 칸 SSW_OPIN_CFR_YN1~10 의 뜻은 서식 순서로 추정해(1 계속·2 변경·3 종료·4~8 부가 항목) 쓰고, 원래 값은 basis.flags 에 남깁니다. */

const ymd8 = (v: unknown): string | null => {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.length >= 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null;
};
const isYes = (v: unknown) => /^(Y|1|true)$/i.test(String(v ?? "").trim());

function splitOpinionText(text: string): { s1: string; s2: string } {
  const t = String(text ?? "").replace(/\r\n/g, "\n");
  // 소제목은 어르신마다 다릅니다: 「1. 급여제공계획의 목표달성상황」「1. 급여 제공 계획의 목표 달성 상황」「1. 급여계획 목표 달성 현황」
  const a = /1\s*\.\s*급여[^\n]*?(상황|현황)[^\n]*\n?/.exec(t);
  const b = /2\s*\.\s*종합\s*의견[^\n]*\n?/.exec(t);
  if (a && b && b.index > a.index) return { s1: t.slice(a.index + a[0].length, b.index).trim(), s2: t.slice(b.index + b[0].length).trim().replace(/^"|"$/g, "") };
  if (b) return { s1: t.slice(0, b.index).trim(), s2: t.slice(b.index + b[0].length).trim() };
  return { s1: "", s2: t.trim() };
}

export function docFromPortalData(json: { recipient?: string; ltcNo?: string; planNo?: string; listRow?: Record<string, string> }, item: { ds_npba42: Record<string, string>[]; ds_npba43: Record<string, string>[] }): { doc: MonitoringDoc; flags: string } | null {
  const h = item.ds_npba42?.[0];
  if (!h) return null;
  const goals = [...(item.ds_npba43 ?? [])]
    .sort((a, b) => Number(a.POF_SEQ_NO ?? 0) - Number(b.POF_SEQ_NO ?? 0))
    .map((g) => ({
      goal: String(g.DETAIL_GOAL_CONTN ?? "").trim(),
      achieved: g.GOAL_ACHV_YN === undefined || g.GOAL_ACHV_YN === "" ? null : isYes(g.GOAL_ACHV_YN),
      cause: String(g.GOAL_NOT_ACHV_CONTN ?? "").trim(),
      plan: String(g.LATR_PLN_CONTN ?? "").trim(),
    }))
    .filter((g) => g.goal);
  const { s1, s2 } = splitOpinionText(String(h.OVR_OPIN_CONTN ?? ""));
  const flagArr = Array.from({ length: 10 }, (_, i) => isYes(h["SSW_OPIN_CFR_YN" + (i + 1)]));
  // 체크 칸 번호는 서식의 칸 배치(왼쪽·오른쪽 두 줄)를 가로로 센 순서입니다(2026-11-16 실제 자료로 확인):
  //   1 계획 계속 · 2 사례회의 요청 / 3 계획 변경 · 4 재설명 / 5 종료 · 6 지역사회자원 연계 / 7 재발급 안내 / 8 기타
  const DEC_FLAG = [["계속", 0], ["변경", 2], ["종료", 4]] as const;
  const decIdx = DEC_FLAG.filter(([, i]) => flagArr[i]);
  const decision = decIdx.length === 1 ? decIdx[0][0] : null;
  const OPT_FLAG: [string, number][] = [["수급자(보호자) 계획내용 재설명", 3], ["지역사회자원 연계", 5], ["(공단)사례회의 대상자 선정 요청", 1], ["표준장기요양이용계획서 재발급 필요 안내", 6], ["기타", 7]];
  const options = OPT_FLAG.filter(([, i]) => flagArr[i]).map(([n]) => n);
  const lr = json.listRow ?? {};
  const doc: MonitoringDoc = {
    version: 1,
    recipient: { name: String(json.recipient ?? h.PRS_NM ?? ""), grade: String(h.LTC_RCGT_GRADE_NM ?? lr.LTC_RCGT_GRADE_NM ?? ""), birth: ymd8(h.BDAY_YYYYMMDD ?? h.BDAY ?? lr.BDAY) ?? "", ltcNo: String(json.ltcNo ?? "") },
    planNotice: ymd8(h.POF_PLNPP_DATA_TRS_DT ?? lr.PRS_CFR_DT),
    planFrom: ymd8(h.ADPT_FR_DT ?? lr.ADPT_FR_DT),
    planTo: ymd8(h.ADPT_TO_DT ?? lr.ADPT_TO_DT),
    org: String(h.LTC_ADMIN_SYM ?? ""),
    benefit: String(h.LTCP_CLSFC_NM ?? "방문요양"),
    periodFrom: ymd8(h.VLT_TERM_FR_DT) ?? ymd8(h.ADPT_FR_DT),
    periodTo: ymd8(h.VLT_TERM_TO_DT) ?? ymd8(h.VLT_DT),
    evalDate: ymd8(h.VLT_DT),
    author: String(h.WRTR_NM ?? ""),
    goals,
    s1, s2,
    decision,
    options,
    warnings: [
      ...(goals.length ? [] : ["목표 표가 비어 있습니다."]),
      ...(decIdx.length === 1 ? [] : ["계획 계속/변경/종료 체크를 정하지 못했습니다."]),
    ],
  };
  return { doc, flags: flagArr.map((f) => (f ? "Y" : "-")).join("") };
}

/** mon-download 가 남긴 .json 한 개(어르신 1명, 모니터링 여러 회차)를 보관합니다. */
export async function importMonitoringPortal(db: SupabaseClient, json: { recipient?: string; ltcNo?: string; planNo?: string; listRow?: Record<string, string>; monitorings?: { k: number; ds_npba42: Record<string, string>[]; ds_npba43: Record<string, string>[] }[] }): Promise<string> {
  const msgs: string[] = [];
  for (const it of json.monitorings ?? []) {
    const conv = docFromPortalData(json, it);
    if (!conv) { msgs.push(`${it.k + 1}회차: 내용 없음`); continue; }
    const r = await storeMonitoringDoc(db, conv.doc, "(포털 화면)", "portal-data", { flags: conv.flags, planNo: json.planNo });
    msgs.push(`${conv.doc.evalDate ?? "?"} ${r.status === "new" ? "새로 보관" : r.status === "same" ? "이미 있음" : "실패: " + r.message}${conv.doc.decision ? " · 계획 " + conv.doc.decision : ""} (체크 ${conv.flags})`);
    if (r.status === "no-table") return r.message;
  }
  return msgs.join(" / ");
}

/** 폴더들의 PDF 중 모니터링 서식인 것을 모두 읽어 보관합니다. */
export async function importMonitoringFolders(
  db: SupabaseClient, dirs: string[], onLine?: (l: string) => void,
  onProgress?: (done: number, total: number, name: string) => void,
): Promise<{ scanned: number; isMon: number; added: number; same: number; failed: number }> {
  const out = { scanned: 0, isMon: 0, added: 0, same: 0, failed: 0 };
  // 먼저 읽을 파일을 모두 모아 전체 개수를 알려 줍니다(진행 표시용).
  const seen = new Set<string>();
  const list: { full: string; f: string }[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!f.toLowerCase().endsWith(".pdf")) continue;
      const full = path.join(dir, f);
      if (seen.has(full)) continue;
      seen.add(full);
      list.push({ full, f });
    }
  }
  let done = 0;
  onProgress?.(0, list.length, "");
  for (const { full, f } of list) {
    out.scanned++;
    let res: ImportResult | null = null;
    try { res = await importMonitoringDoc(db, new Uint8Array(readFileSync(full)), f); } catch { out.failed++; }
    done++;
    onProgress?.(done, list.length, f);
    if (!res) continue;
    if (res.status === "unreadable" && !res.name) continue; // 모니터링 서식이 아님
    out.isMon++;
    if (res.status === "new") { out.added++; onLine?.(res.message); }
    else if (res.status === "same") out.same++;
    else { out.failed++; onLine?.(res.message); }
  }
  return out;
}

export async function setMonitoringPortal(db: SupabaseClient, id: string, date: string | null) {
  const { error } = await db.from("care_monitorings").update({ portal_entered_at: date }).eq("id", id);
  if (error) throw new Error(isMissing(error) ? SQL_HINT : "표시하지 못했습니다: " + error.message);
  return true;
}

/* ── 이용계획서(공단 권고) ──────────────────────────────────── */

type IyongInfo = { lite: IyongLite; name: string; planSeq: string; issuedAt: string; validFrom: string; validTo: string; areas: ParsedIyong["areas"]; source: "서버" | "이 PC" };

function localIyong(workDir: string | undefined, ltc: string): ParsedIyong | null {
  if (!workDir || !ltc) return null;
  const dir = path.join(workDir, "개인별장기요양이용계획서");
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && f.includes(`_${ltc}_`)).sort();
  for (const f of files.reverse()) {
    try {
      const parsed = parseIyongFile(JSON.parse(readFileSync(path.join(dir, f), "utf8")));
      if (parsed) return parsed;
    } catch { /* 깨진 파일은 건너뜁니다 */ }
  }
  return null;
}

const toInfo = (p: ParsedIyong, source: "서버" | "이 PC"): IyongInfo => ({
  lite: { areas: p.areas.map((a) => ({ area: a.area, items: a.items })), use: p.use.map((u) => ({ type: u.type, term: u.term, count: u.count, minutes: u.minutes })) },
  name: p.name, planSeq: p.planSeq, issuedAt: p.issuedAt, validFrom: p.validFrom, validTo: p.validTo, areas: p.areas, source,
});

/** 이용계획서 권고를 찾습니다. 이 PC 에 더 새 자료가 있으면 서버에도 올려 다른 PC 에서 같은 근거를 쓰게 합니다. */
async function iyongOf(db: SupabaseClient, ltcNumber: string | null, workDir?: string): Promise<IyongInfo | null> {
  const ltc = ltcKey(ltcNumber);
  if (!ltc) return null;
  const local = localIyong(workDir, ltc);
  let server: ParsedIyong | null = null;
  // 표가 아직 없거나(0022 실행 전) 연결이 안 되면 이 PC 의 자료만 씁니다.
  const { data, error } = await db.from("care_iyong_plans").select("parsed").eq("ltc_no", ltc).maybeSingle();
  if (!error) server = (data?.parsed as ParsedIyong | undefined) ?? null;
  const newer = (a: ParsedIyong, b: ParsedIyong) => `${a.validFrom}|${a.issuedAt}|${a.planSeq}` > `${b.validFrom}|${b.issuedAt}|${b.planSeq}`;
  if (local && (!server || newer(local, server))) {
    if (!error) {
      await db.from("care_iyong_plans").upsert({ ltc_no: ltc, name: local.name, plan_seq: local.planSeq || null, issued_at: local.issuedAt || null, valid_from: local.validFrom || null, valid_to: local.validTo || null, parsed: local, updated_at: new Date().toISOString() });
    }
    return toInfo(local, "이 PC");
  }
  return server ? toInfo(server, "서버") : null;
}

/* ── 급여계획 ──────────────────────────────────────────────── */

export async function planBasis(db: SupabaseClient, recipientId: string, workDir?: string) {
  const { data: recipient } = await db.from("care_recipients").select("id, name, ltc_grade, ltc_number").eq("id", recipientId).maybeSingle();
  if (!recipient) throw new Error("수급자를 찾지 못했습니다.");
  const [current, iyong, mons, assess, risks, plans] = await Promise.all([
    currentPlanOf(db, recipient),
    iyongOf(db, recipient.ltc_number, workDir),
    monitoringsOf(db, recipientId),
    latestAssessment(db, recipientId),
    risksOf(db, recipientId),
    servicePlansOf(db, recipientId),
  ]);
  const monitoring = mons.rows.find((m) => m.status === "completed") ?? null;
  const weekly = current ? weeklyFromOpinion(current.opinion) : null;
  const rec = iyongVisit(iyong?.lite ?? null);
  return {
    recipient,
    today: todayStr(),
    current: current ? { ...current, sections: splitOpinion(current.opinion) } : null,
    iyong,
    monitoring: monitoring ? { id: monitoring.id, period: monitoring.period, assessed_at: monitoring.assessed_at, decision: monitoring.decision, changes: monitoring.changes ?? [], items: monitoring.items ?? {}, rewrite_due: monitoring.rewrite_due } : null,
    assessment: assess,
    risks: risks.slice(0, 6),
    weekly: weekly ?? (rec.count ? { term: rec.term || "주", count: rec.count, minutes: rec.minutes } : null),
    family: !!current && /가족\s*(방문\s*)?요양|가족\s*케어/.test(current.opinion),
    drafts: plans.rows.map((p) => ({ id: p.id, version: p.version, written_at: p.written_at, status: p.status, updated_at: p.updated_at })),
    tablesMissing: plans.missing || mons.missing,
  };
}

/** 계획서 글(s1 상태 · s2 제공방향 · goals 목표)의 초안. */
export async function draftPlanSection(db: SupabaseClient, p: { recipientId: string; recipientName: string; section: "s1" | "s2" | "goals"; time: TimeItem[]; previousText?: string; monitoringItems?: { form?: MonForm }; workDir?: string }): Promise<{ text: string }> {
  if (!(await reachable(db))) throw new Error("인터넷 연결이 없어 초안을 만들 수 없습니다. 직전 계획서 글을 고쳐 쓰거나 연결된 뒤 다시 눌러 주십시오.");
  const [assess, risks, views] = await Promise.all([latestAssessment(db, p.recipientId), risksOf(db, p.recipientId), worklogViews(db, p.recipientId, addDays(todayStr(), -120), undefined, 3)]);
  const basis: string[] = [];
  if (assess) basis.push(`가장 최근 욕구사정 총평(${assess.date ?? "날짜 미상"}):\n${assess.summary.slice(0, 1500)}`);
  const mf = p.monitoringItems?.form;
  if (mf && (mf.s1 || mf.s2)) {
    const unmet = mf.goals.filter((g) => g.achieved === false).map((g) => `${g.goal}${g.cause ? " — " + g.cause : ""}`);
    basis.push("최근 모니터링:\n" + [["목표달성상황", mf.s1], ["종합의견", mf.s2], ["미달성 목표", unmet.join(" / ")], ["결정", mf.decision ? "계획 " + mf.decision : ""]].filter(([, v]) => v).map(([k, v]) => `- ${k}: ${v}`).join("\n"));
  }
  if (risks.length) basis.push("위험도 평가: " + risks.slice(0, 4).map((r) => `${r.kind} ${r.total}점${r.level ? "(" + r.level + ")" : ""} ${r.date ?? ""}`).join(", "));
  const notes = views.flatMap((v) => [v.overall && `${monthLabel(v.month)} 일지 종합의견: ${v.overall.slice(0, 260)}`, v.consult && `${monthLabel(v.month)} 상담: ${v.consult.slice(0, 200)}`]).filter(Boolean);
  if (notes.length) basis.push("최근 업무수행일지:\n" + notes.map((n) => `- ${n}`).join("\n"));
  const timeText = p.time.map((t) => `[${t.group}] ${t.label} — ${t.cycle} ${t.minutes}분`).join("\n");
  const text = await draftPlanSectionWithAI({ recipientName: p.recipientName, section: p.section, basis: basis.join("\n\n"), timeText, previousText: p.previousText });
  if (!text.trim()) throw new Error("AI가 글을 돌려주지 않았습니다. 잠시 뒤 다시 시도해 주십시오.");
  return { text: text.trim() };
}

export async function getServicePlan(db: SupabaseClient, id: string) {
  const { data, error } = await db.from("care_service_plans").select("*").eq("id", id).single();
  if (error || !data) throw new Error(isMissing(error) ? SQL_HINT : "급여계획 초안을 찾지 못했습니다.");
  return data;
}

export async function saveServicePlan(
  db: SupabaseClient,
  p: {
    id?: string | null; recipientId: string; authorId: string; writtenAt: string; appliedFrom: string | null; appliedTo: string | null; goals: string;
    opinion: Record<string, string>; time: TimeItem[]; weekly: { term?: string; count: number; minutes: number; family?: boolean } | null; changeReason: string; basis: Record<string, unknown>; status: "draft" | "completed";
  }
) {
  const row: Record<string, unknown> = {
    care_recipient_id: p.recipientId,
    author_id: p.authorId || null,
    written_at: p.writtenAt || todayStr(),
    applied_from: p.appliedFrom || null,
    applied_to: p.appliedTo || null,
    goals: p.goals,
    opinion: p.opinion ?? {},
    time_alloc: p.time ?? [],
    weekly: p.weekly,
    change_reason: p.changeReason || null,
    basis: p.basis ?? {},
    notice_due: p.appliedFrom || null,
    status: p.status,
    updated_at: new Date().toISOString(),
  };
  if (p.id) {
    const { data, error } = await db.from("care_service_plans").update(row).eq("id", p.id).select().single();
    if (error) throw new Error(isMissing(error) ? SQL_HINT : "저장하지 못했습니다: " + error.message);
    return data;
  }
  const { count, error: ce } = await db.from("care_service_plans").select("id", { count: "exact", head: true }).eq("care_recipient_id", p.recipientId);
  if (ce) throw new Error(isMissing(ce) ? SQL_HINT : "저장하지 못했습니다: " + ce.message);
  const { data, error } = await db.from("care_service_plans").insert({ ...row, version: (count ?? 0) + 1 }).select().single();
  if (error) throw new Error(isMissing(error) ? SQL_HINT : "저장하지 못했습니다: " + error.message);
  return data;
}

/* ── 일지 체크 표시 한꺼번에 읽어 두기(선택) ─────────────────────
   모니터링을 열 때마다 PDF 를 받아 읽지 않도록, 보관된 일지 전체의 체크 표시를 미리 읽어 칸에 넣어 둡니다. */
export async function backfillWorklogChecks(db: SupabaseClient, onProgress?: (done: number, total: number) => void): Promise<{ total: number; read: number; failed: number }> {
  if (!(await hasChecksColumn(db))) throw new Error(SQL_HINT);
  const rows: DocRow[] = [];
  for (let from = 0; ; from += 500) {
    const { data, error } = await db.from("care_documents").select("id, filename, ext, storage_path, document_date, created_at").contains("doc_types", ["업무수행일지"]).is("worklog_checks", null).eq("ext", "pdf").range(from, from + 499);
    if (error) throw new Error("일지 목록을 읽지 못했습니다: " + error.message);
    rows.push(...((data ?? []) as unknown as DocRow[]));
    if (!data || data.length < 500) break;
  }
  let read = 0, failed = 0;
  for (let i = 0; i < rows.length; i += 4) {
    const res = await Promise.all(rows.slice(i, i + 4).map((d) => ensureChecks(db, { ...d, raw_text: null })));
    for (const r of res) r ? read++ : failed++;
    onProgress?.(Math.min(i + 4, rows.length), rows.length);
  }
  return { total: rows.length, read, failed };
}

/* ── 서명용 워드 문서 ────────────────────────────────────────
   화면에 적힌 내용 그대로 만듭니다(저장 전이어도, 새 표가 없어도 됩니다). */

async function authorName(db: SupabaseClient, authorId: string): Promise<string> {
  if (!authorId) return "";
  const { data } = await db.from("profiles").select("name").eq("id", authorId).maybeSingle();
  return (data?.name as string | undefined) ?? "";
}

function freeFile(dir: string, base: string, ext: string): string {
  mkdirSync(dir, { recursive: true });
  let file = path.join(dir, `${base}.${ext}`);
  for (let n = 2; existsSync(file); n++) file = path.join(dir, `${base} (${n}).${ext}`);
  return file;
}

export async function exportMonitoring(
  db: SupabaseClient,
  p: { recipientId: string; authorId: string; kind: "regular" | "adhoc"; from: string; to: string; assessedAt: string; planNotice?: string | null; planFrom?: string | null; planTo?: string | null; org?: string; form: MonForm; changes: PlanChange[]; worklogDates: string[] },
  outDir: string
): Promise<string> {
  const { data: recipient } = await db.from("care_recipients").select("name, ltc_grade, ltc_number").eq("id", p.recipientId).maybeSingle();
  if (!recipient) throw new Error("수급자를 찾지 못했습니다.");
  const bytes = await monitoringDocx({ ...p, recipient, authorName: p.form.author || (await authorName(db, p.authorId)) });
  const file = freeFile(outDir, `${recipient.name}_모니터링_${p.assessedAt}${p.kind === "adhoc" ? "_수시" : ""}`, "docx");
  writeFileSync(file, Buffer.from(bytes));
  return file;
}

export async function exportServicePlan(
  db: SupabaseClient,
  p: { recipientId: string; authorId: string; writtenAt: string; appliedFrom: string | null; appliedTo: string | null; goals: string; opinion: Record<string, string>; time: TimeItem[]; weekly: { term?: string; count: number; minutes: number } | null; changeReason: string },
  outDir: string
): Promise<string> {
  const { data: recipient } = await db.from("care_recipients").select("name, ltc_grade, ltc_number").eq("id", p.recipientId).maybeSingle();
  if (!recipient) throw new Error("수급자를 찾지 못했습니다.");
  const bytes = await planDocx({ ...p, recipient, authorName: await authorName(db, p.authorId) });
  const file = freeFile(outDir, `${recipient.name}_급여제공계획_초안_${p.writtenAt}`, "docx");
  writeFileSync(file, Buffer.from(bytes));
  return file;
}

export type { MonitoringDue };
