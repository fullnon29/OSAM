// 서류 흐름 검증 — 보관된 서류 전체를 어르신별로 묶어 점검하고 엑셀 점검표를 만듭니다.
// 서버 자료는 읽기만 합니다(수정·삭제·쓰기 없음). 규칙은 src/lib/documents/flow-check.ts.
import type { SupabaseClient } from "@supabase/supabase-js";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { writeWorkbook, type OutSheet, type Cell } from "./xlsx";
import { timeFromRows } from "./plan-parse";
import { compareWithIyong, type IyongLite, type TimeItem } from "./care-rules";
import { parseIyongFile } from "./iyong-parse";
import {
  assessFactsFromResponses,
  assessFactsFromText,
  crossCheck,
  medCountFromScore,
  parseRiskDocs,
  planFactsFromPortal,
  planHeadFromDraft,
  crossCheckMonitoring,
  checkOpinion,
  type OpinionCtx,
  type OpinionCells,
  type MonLink,
  type PlanHead,
  type PortalPlan,
  DOMAIN_LABEL,
  type AssessFacts,
  type Finding,
  type RiskDoc,
} from "../src/lib/documents/flow-check";

type Doc = {
  id: string;
  filename: string;
  doc_types: string[] | null;
  document_date: string | null;
  care_recipient_id: string | null;
  extracted_name: string | null;
  raw_text: string | null;
};
type Recipient = { id: string; name: string; ltc_number: string | null; ltc_grade: string | null; is_active: boolean | null };

async function pageAll<T>(db: SupabaseClient, table: string, cols: string, build?: (q: any) => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 200) {
    let q: any = db.from(table).select(cols).order("id");
    if (build) q = build(q);
    const { data, error } = await q.range(from, from + 199);
    if (error) throw new Error(`${table} 읽기 실패: ${error.message}`);
    out.push(...(data as T[]));
    if (!data || data.length < 200) break;
  }
  return out;
}


type MonRow = { id: string; care_recipient_id: string; assessed_at: string; period_from: string | null; items: any; basis: any; decision: string | null };

const localToday = () => new Date().toLocaleDateString("sv-SE");
const halfOfDate = (d: string) => (d.slice(5, 7) <= "06" ? { from: `${d.slice(0, 4)}-01-01`, to: `${d.slice(0, 4)}-06-30`, label: `${d.slice(0, 4)}년 상반기` } : { from: `${d.slice(0, 4)}-07-01`, to: `${d.slice(0, 4)}-12-31`, label: `${d.slice(0, 4)}년 하반기` });

/** care_monitorings 한 줄 → 대조용 모양 */
function monLinkOf(row: MonRow): MonLink {
  const f = row.items?.form ?? {};
  return {
    assessedAt: row.assessed_at,
    decision: f.decision ?? (row.decision === "rewrite" ? "변경" : row.decision === "keep" ? "계속" : null),
    planNo: row.basis?.planNo ?? null,
    goals: Array.isArray(f.goals) ? f.goals : [],
    s1: f.s1 ?? "",
    s2: f.s2 ?? "",
  };
}

/** 어르신 한 분의 모니터링↔계획 대조. 쓰는 중인 모니터링/계획 초안이 있으면 그것을 기준으로 봅니다. */
export function linkFindings(p: { mons: MonRow[]; plan: PlanHead | null; today?: string; draftMon?: MonLink | null; draftPlan?: PlanHead | null }): { findings: Finding[]; mon: MonLink | null } {
  const today = p.today ?? localToday();
  const half = halfOfDate(today);
  const sorted = [...p.mons].sort((a, b) => (a.assessed_at < b.assessed_at ? 1 : -1));
  const halfDone = sorted.some((m) => m.assessed_at >= half.from && m.assessed_at <= half.to) || !!p.draftMon;
  const mon = p.draftMon ?? (sorted[0] ? monLinkOf(sorted[0]) : null);
  const plan = p.draftPlan ?? p.plan;
  return { findings: crossCheckMonitoring({ mon, plan, today, halfDone, halfLabel: half.label, planIsDraft: !!p.draftPlan }), mon };
}

/** 포털에서 받은 개인별장기요양이용계획서 중 어르신별 최신 것(권고 항목과 방문요양 횟수). */
function loadIyong(dir: string | undefined): Map<string, IyongLite> {
  const out = new Map<string, { lite: IyongLite; k: string }>();
  if (!dir) return new Map();
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.toLowerCase().endsWith(".json")); } catch { return new Map(); }
  for (const n of names) {
    try {
      const p = parseIyongFile(JSON.parse(readFileSync(path.join(dir, n), "utf8")));
      if (!p || !p.ltcNo) continue;
      const ltc = String(p.ltcNo).slice(0, 11);
      const k = `${p.validFrom}|${p.issuedAt}|${p.planSeq}`;
      const old = out.get(ltc);
      if (!old || k > old.k) out.set(ltc, { k, lite: { areas: p.areas.map((a) => ({ area: a.area, items: a.items })), use: p.use.map((u) => ({ type: u.type, term: u.term, count: u.count, minutes: u.minutes })) } });
    } catch { /* 깨진 파일은 건너뜀 */ }
  }
  return new Map([...out].map(([k, v]) => [k, v.lite]));
}

/** 모니터링에서 「계획 변경」으로 한 뒤 쓴 계획서이면 true, 판단 근거가 없으면 null */
function isChangePlan(mons: MonRow[], plan: PlanHead | null): boolean | null {
  if (!plan?.writtenAt) return null;
  const hit = mons.some((m) => (m.items?.form?.decision === "변경" || m.decision === "rewrite") && m.assessed_at <= plan.writtenAt!);
  return hit ? true : null;
}

/** 계획서(포털 자료 또는 쓰는 중인 초안)의 종합의견 5요소 점검 */
function opinionFor(plan: PlanHead, time: TimeItem[], iy: IyongLite | undefined, mons: MonRow[]): { cells: OpinionCells; findings: Finding[] } {
  let ctx: OpinionCtx = { isChange: isChangePlan(mons, plan), iyong: null };
  if (iy && time.length) {
    const d = compareWithIyong(time, iy);
    ctx = { ...ctx, iyong: { extra: d.extra.map((t) => t.label), missing: d.missing.map((m) => m.item) } };
  }
  return checkOpinion(plan, ctx);
}

function portalRows(planDir: string | undefined, ltc: string | null): unknown[] | null {
  if (!planDir || !ltc) return null;
  return loadPortalPlans(planDir).get(String(ltc).slice(0, 11))?.plan.ds_npba51Prn ?? null;
}

const dateKey = (d: Doc) => d.document_date ?? "";
function latest(docs: Doc[], type: string, pure?: boolean): Doc | null {
  const c = docs.filter((d) => d.doc_types?.includes(type) && (!pure || !d.doc_types?.includes("욕구사정")));
  if (!c.length) return null;
  return c.reduce((a, b) => (dateKey(b) >= dateKey(a) ? b : a));
}

export type FlowSummary = {
  recipients: number;
  checked: number;
  byCode: Record<string, number>;
  sumMismatchDocs: number;
  unlinkedDocs: number;
  file: string;
};

const SEV_LABEL = { mismatch: "불일치(감점 위험)", doc: "서류 오류", omission: "반영 누락 의심", unknown: "확인 불가" } as const;

/** 작업 폴더\급여제공계획서\*.json (포털에서 받은 계획서) → 인정번호별 가장 최근 계획서 */
function loadPortalPlans(dir: string): Map<string, { plan: PortalPlan; file: string }> {
  const out = new Map<string, { plan: PortalPlan; file: string; from: string }>();
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.toLowerCase().endsWith(".json")); } catch { return new Map(); }
  for (const n of names) {
    try {
      const j = JSON.parse(readFileSync(path.join(dir, n), "utf8"));
      const ltc = String(j.ltcNo ?? "").slice(0, 11);
      if (!ltc || !j.screenData) continue;
      const from = String(j.appliedFrom ?? "");
      const old = out.get(ltc);
      if (!old || from >= old.from) out.set(ltc, { plan: j.screenData as PortalPlan, file: n, from });
    } catch { /* 깨진 파일은 건너뜀 */ }
  }
  return new Map([...out].map(([k, v]) => [k, { plan: v.plan, file: v.file }]));
}

export async function runFlowCheck(db: SupabaseClient, outFile: string, opts: { planDir?: string; iyongDir?: string } = {}): Promise<FlowSummary> {
  const iyongs = loadIyong(opts.iyongDir);
  const plans = opts.planDir ? loadPortalPlans(opts.planDir) : new Map<string, { plan: PortalPlan; file: string }>();
  const recips = await pageAll<Recipient>(db, "care_recipients", "id, name, ltc_number, ltc_grade, is_active");
  const docs = await pageAll<Doc>(
    db,
    "care_documents",
    "id, filename, doc_types, document_date, care_recipient_id, extracted_name, raw_text",
    (q) => q.overlaps("doc_types", ["낙상위험도", "욕창위험도", "인지(CIST)", "욕구사정"]),
  );
  const asm = await pageAll<{ care_recipient_id: string; assessed_at: string; responses: Record<string, unknown> | null; status: string }>(
    db, "needs_assessments", "id, care_recipient_id, assessed_at, responses, status",
  );

  const monRows = await pageAll<MonRow>(db, "care_monitorings", "id, care_recipient_id, assessed_at, period_from, items, basis, decision");
  const monBy = new Map<string, MonRow[]>();
  for (const m of monRows) {
    if (!monBy.has(m.care_recipient_id)) monBy.set(m.care_recipient_id, []);
    monBy.get(m.care_recipient_id)!.push(m);
  }
  const link: Cell[][] = [["어르신", "최근 모니터링", "결정", "평가한 계획서", "현재 계획서 작성일", "새 계획서까지", "이번 반기 모니터링", "판정"]];
  const today = localToday();
  const opRows: Cell[][] = [["어르신", "계획서 작성일", "①작성·변경 사유", "②기능상태", "②유의사항", "③욕구", "④이용계획서와 다른 내용·사유", "⑤서비스 제공 계획", "빠진 요소"]];

  const byRecip = new Map<string, Doc[]>();
  for (const d of docs) {
    if (!d.care_recipient_id) continue;
    if (!byRecip.has(d.care_recipient_id)) byRecip.set(d.care_recipient_id, []);
    byRecip.get(d.care_recipient_id)!.push(d);
  }
  const unlinked = docs.filter((d) => !d.care_recipient_id);

  const rows: Cell[][] = [["어르신", "인정등급", "판정", "코드", "내용", "근거(서류에서 읽은 것)", "고치는 방법"]];
  const status: Cell[][] = [["어르신", "욕구사정(최신)", "복약(욕구사정)", "위험도 약 점수", "낙상 합계", "욕창 합계", "계획 복약 언급", "계획 최신일", "위험도 최신일"]];
  const byCode: Record<string, number> = {};
  let checked = 0;

  for (const r of recips.filter((x) => x.is_active !== false)) {
    const mine = byRecip.get(r.id) ?? [];
    const fallDoc = latest(mine, "낙상위험도");
    const bradenDoc = latest(mine, "욕창위험도");
    const asDoc = latest(mine, "욕구사정");
    if (!mine.length && !asm.some((a) => a.care_recipient_id === r.id) && !monBy.has(r.id)) continue;
    checked++;

    const fallRisk = fallDoc?.raw_text ? parseRiskDocs(fallDoc.raw_text).fall : null;
    const bradenRisk = (bradenDoc ?? fallDoc)?.raw_text ? parseRiskDocs((bradenDoc ?? fallDoc)!.raw_text!).braden : null;
    const cist = mine.map((d) => (d.raw_text ? parseRiskDocs(d.raw_text).cist : null)).filter(Boolean).pop() ?? null;

    // 욕구사정: 앱에서 직접 쓴 것이 한글 서류보다 최신이면 앱 응답을 우선
    let assess: AssessFacts | null = null;
    let assessLabel = "없음";
    const appAs = asm.filter((a) => a.care_recipient_id === r.id && a.responses).sort((a, b) => (a.assessed_at < b.assessed_at ? 1 : -1))[0];
    if (appAs && (!asDoc || (appAs.assessed_at ?? "") >= (asDoc.document_date ?? ""))) {
      assess = assessFactsFromResponses(appAs.responses!);
      assessLabel = `앱 ${appAs.assessed_at}`;
    } else if (asDoc?.raw_text) {
      assess = assessFactsFromText(asDoc.raw_text);
      assessLabel = `한글 ${asDoc.document_date ?? "날짜없음"}`;
    }
    const portal = r.ltc_number ? plans.get(String(r.ltc_number).slice(0, 11)) : undefined;
    const plan = portal ? planFactsFromPortal(portal.plan) : null;

    const lk = linkFindings({ mons: monBy.get(r.id) ?? [], plan: plan ?? null, today });
    const monList = monBy.get(r.id) ?? [];
    const op = plan && portal ? opinionFor(plan, timeFromRows((portal.plan.ds_npba51Prn ?? []) as any) as TimeItem[], iyongs.get(String(r.ltc_number).slice(0, 11)), monList) : null;
    if (op && plan) {
      const lack = op.findings.filter((f) => f.severity !== "unknown").map((f) => f.code).join(",");
      opRows.push([r.name, plan.writtenAt ?? "", op.cells.c1, op.cells.c2, op.cells.c2b, op.cells.c3, op.cells.c4, op.cells.c5, lack || "없음"]);
    }
    const findings: Finding[] = [...crossCheck({ assess, fall: fallRisk, braden: bradenRisk, cist, plan }), ...lk.findings, ...(op?.findings ?? [])];
    if (lk.mon || plan) {
      const gap = lk.mon && plan?.writtenAt ? Math.round((new Date(plan.writtenAt).getTime() - new Date(lk.mon.assessedAt).getTime()) / 86400000) : null;
      const hd = halfOfDate(today);
      link.push([
        r.name, lk.mon?.assessedAt ?? "없음", lk.mon?.decision ?? "", lk.mon?.planNo ?? "", plan?.writtenAt ?? "계획서 없음",
        gap === null ? "" : gap < 0 ? "아직 없음" : `${gap}일`,
        (monBy.get(r.id) ?? []).some((m) => m.assessed_at >= hd.from && m.assessed_at <= hd.to) ? "있음" : "없음",
        lk.findings.length ? lk.findings.map((f) => f.code).join(",") : "이상 없음",
      ]);
    }
    for (const f of findings) {
      byCode[f.code] = (byCode[f.code] ?? 0) + 1;
      rows.push([r.name, r.ltc_grade ?? "", SEV_LABEL[f.severity], f.code, f.title, f.detail, f.fix]);
    }
    const medTxt = !assess ? "자료 없음" : assess.meds.present === true ? `복용(${assess.meds.basis})` : assess.meds.present === false ? `없음(${assess.meds.basis})` : `알 수 없음(${assess.meds.basis})`;
    status.push([
      r.name, assessLabel, medTxt,
      fallRisk?.medScore === null || fallRisk?.medScore === undefined ? "" : `${fallRisk.medScore}점(${medCountFromScore(fallRisk.medScore)})`,
      fallRisk?.total ?? "", bradenRisk?.total ?? "",
      plan ? (plan.has.medication.length ? "있음" : "없음") : "계획 없음",
      plan?.writtenAt ?? "", fallRisk?.date ?? fallDoc?.document_date ?? "",
    ]);
  }

  // 기존 서류 전수: 위험도 서류마다 점수 합계 검산 (어르신 연결 여부와 무관)
  const sumRows: Cell[][] = [["어르신", "서류", "서류 날짜", "종류", "항목 점수", "항목 합", "적힌 합계", "판정"]];
  let sumMismatch = 0;
  const nameOf = new Map(recips.map((x) => [x.id, x.name]));
  for (const d of docs) {
    if (!d.raw_text || !d.doc_types?.some((t) => t === "낙상위험도" || t === "욕창위험도")) continue;
    const rd = parseRiskDocs(d.raw_text);
    for (const x of [rd.fall, rd.braden] as (RiskDoc | null)[]) {
      if (!x) continue;
      const sum = x.items.reduce((a, b) => a + b, 0);
      const verdict = x.sumOk === false ? "합계 불일치" : x.sumOk === null ? "항목 못 읽음(확인 필요)" : "일치";
      if (x.sumOk === false) sumMismatch++;
      if (x.sumOk !== true)
        sumRows.push([
          (d.care_recipient_id ? nameOf.get(d.care_recipient_id) : null) ?? (d.extracted_name ? d.extracted_name + "(미연결)" : "미연결"),
          d.filename, d.document_date ?? x.date ?? "", x.kind === "fall" ? "낙상" : "욕창",
          x.items.join(" + "), sum, x.total ?? "", verdict,
        ]);
    }
  }

  const summary: Cell[][] = [
    ["서류 흐름 검증 요약", ""],
    ["점검한 어르신 수", checked],
    ["위험도 서류 중 항목 합 ≠ 합계(고쳐야 함)", sumMismatch],
    ["어르신에 연결되지 않은 서류(점검 제외)", unlinked.length],
    ["", ""],
    ["코드", "건수 / 뜻"],
    ["S1", `${byCode.S1 ?? 0} / 위험도 항목 합 ≠ 합계 (최신본 기준)`],
    ["S3", `${byCode.S3 ?? 0} / 위험도 점수를 모두 읽지 못함`],
    ["M1", `${byCode.M1 ?? 0} / 위험도는 약 복용, 욕구사정은 약 없음 (감점 사례)`],
    ["M3", `${byCode.M3 ?? 0} / 계획은 복약 도움, 욕구사정은 약 없음`],
    ["M2", `${byCode.M2 ?? 0} / 위험도는 약 복용, 계획에 복약 도움 없음`],
    ["M0", `${byCode.M0 ?? 0} / 욕구사정 복약 선택을 읽지 못해 대조 못함`],
    ["M0b", `${byCode.M0b ?? 0} / 욕구사정 서식(2026 이전)에 복약 항목이 없음`],
    ["MP1", `${byCode.MP1 ?? 0} / 모니터링 「계획 변경」인데 30일 안에 새 계획서 없음(또는 30일 초과)`],
    ["MP2", `${byCode.MP2 ?? 0} / 새 계획서 종합의견에 모니터링 결과 반영 문구 없음`],
    ["MP3", `${byCode.MP3 ?? 0} / 모니터링 목표 표 ≠ 계획서 세부목표`],
    ["MP4", `${byCode.MP4 ?? 0} / 모니터링에서 미달성이던 영역이 새 계획서에 없음`],
    ["MP6", `${byCode.MP6 ?? 0} / 이번 반기 모니터링 기록 없음`],
    ["P1", `${byCode.P1 ?? 0} / 올해 작성한 급여제공계획서 없음`],
    ["OP1", `${byCode.OP1 ?? 0} / 변경한 계획서 종합의견에 변경 사유 없음`],
    ["OP2", `${byCode.OP2 ?? 0} / 종합의견에 기능상태 설명 없음(OP2b ${byCode.OP2b ?? 0}: 유의사항 문구 없음)`],
    ["OP3", `${byCode.OP3 ?? 0} / 종합의견에 수급자·보호자 욕구 없음`],
    ["OP4", `${byCode.OP4 ?? 0} / 이용계획서와 다른 내용의 사유 기록 없음(OP4b ${byCode.OP4b ?? 0}: 사유 불명확)`],
    ["OP5", `${byCode.OP5 ?? 0} / 종합의견에 서비스 제공 계획 없음`],
    ["R0", `${byCode.R0 ?? 0} / 위험도평가가 계획서보다 1년 넘게 오래되어 계획 반영 점검을 건너뜀(최근 위험도평가 필요)`],
    ["R1", `${byCode.R1 ?? 0} / 5등급 인지활동형 계획서라 신체 영역 반영 점검을 건너뜀`],
    ["F1", `${byCode.F1 ?? 0} / 낙상 위험인데 계획에 낙상예방 없음`],
    ["B1", `${byCode.B1 ?? 0} / 욕창 위험인데 계획에 욕창예방 없음`],
    ["C1", `${byCode.C1 ?? 0} / 인지 위험인데 계획에 인지·정서 지원 없음`],
    ["E1", `${byCode.E1 ?? 0} / 배변 점수가 높은데 계획에 배설 도움 없음`],
    ["", ""],
    ["※ 계획서의 반영 여부는 글자 검색(복약·낙상·욕창·인지·배설 관련 낱말)으로 본 대략치입니다. 「반영 누락 의심」은 원문을 보고 확정하세요.", ""],
    ["※ 「확인 불가」는 일치로 처리하지 않았습니다.", ""],
    ["※ 이 파일에는 어르신 건강정보가 들어 있으므로 외부로 보내지 마세요.", ""],
    ["※ 복약 영역 이름:", Object.values(DOMAIN_LABEL).join(", ")],
  ];

  const sheets: OutSheet[] = [
    { name: "요약", rows: summary, widths: [46, 70] },
    { name: "점검표", rows, widths: [10, 8, 16, 6, 58, 70, 60] },
    { name: "위험도 합계 검산", rows: sumRows, widths: [12, 44, 12, 6, 24, 8, 10, 22] },
    { name: "어르신별 현황", rows: status, widths: [10, 16, 18, 14, 9, 9, 14, 12, 12] },
    { name: "종합의견 5요소", rows: opRows, widths: [10, 12, 14, 10, 10, 10, 26, 12, 14] },
    { name: "모니터링↔계획 현황", rows: link, widths: [10, 14, 8, 20, 14, 12, 14, 18] },
  ];
  await writeWorkbook(outFile, sheets);
  return { recipients: recips.length, checked, byCode, sumMismatchDocs: sumMismatch, unlinkedDocs: unlinked.length, file: outFile };
}

/** 어르신 한 분만 점검합니다(욕구사정 작성 화면에서 쓰는 용도). responses 를 주면 지금 쓰는 앱 응답을 기준으로 봅니다. */
export async function checkRecipient(
  db: SupabaseClient,
  recipientId: string,
  opts: { planDir?: string; responses?: Record<string, unknown> | null; skipLink?: boolean } = {},
): Promise<{ findings: Finding[]; used: string[] }> {
  const { data: rec, error: re } = await db.from("care_recipients").select("id, name, ltc_number").eq("id", recipientId).single();
  if (re || !rec) throw new Error("어르신 정보를 읽지 못했습니다.");
  const { data: docsRaw, error: de } = await db
    .from("care_documents")
    .select("id, filename, doc_types, document_date, care_recipient_id, extracted_name, raw_text")
    .eq("care_recipient_id", recipientId)
    .overlaps("doc_types", ["낙상위험도", "욕창위험도", "인지(CIST)", "욕구사정"]);
  if (de) throw new Error("서류를 읽지 못했습니다: " + de.message);
  const docs = (docsRaw ?? []) as Doc[];
  const used: string[] = [];
  const fallDoc = latest(docs, "낙상위험도");
  const bradenDoc = latest(docs, "욕창위험도");
  const asDoc = latest(docs, "욕구사정");
  const fall = fallDoc?.raw_text ? parseRiskDocs(fallDoc.raw_text).fall : null;
  const braden = (bradenDoc ?? fallDoc)?.raw_text ? parseRiskDocs((bradenDoc ?? fallDoc)!.raw_text!).braden : null;
  const cist = docs.map((d) => (d.raw_text ? parseRiskDocs(d.raw_text).cist : null)).filter(Boolean).pop() ?? null;
  if (fall) used.push(`낙상위험도 ${fall.date ?? ""}`.trim());
  if (braden) used.push(`욕창위험도 ${braden.date ?? ""}`.trim());
  let assess: AssessFacts | null = null;
  if (opts.responses && Object.keys(opts.responses).length) {
    assess = assessFactsFromResponses(opts.responses);
    used.push("지금 작성 중인 욕구사정");
  } else if (asDoc?.raw_text) {
    assess = assessFactsFromText(asDoc.raw_text);
    used.push(`욕구사정(한글) ${asDoc.document_date ?? ""}`.trim());
  }
  let plan: ReturnType<typeof planFactsFromPortal> | null = null;
  if (opts.planDir && rec.ltc_number) {
    const hit = loadPortalPlans(opts.planDir).get(String(rec.ltc_number).slice(0, 11));
    if (hit) { plan = planFactsFromPortal(hit.plan); used.push("급여제공계획서(포털)"); }
  }
  return { findings: crossCheck({ assess, fall, braden, cist, plan }), used };
}

/** 모니터링 ↔ 급여제공계획 연결 점검(어르신 한 분). 모니터링 또는 계획서를 쓰는 중이면 그 초안을 기준으로 봅니다. */
export async function checkLink(
  db: SupabaseClient,
  recipientId: string,
  opts: {
    planDir?: string;
    iyongDir?: string;
    draftMon?: { assessedAt: string; decision: string | null; planNo: string | null; goals: MonLink["goals"]; s1: string; s2: string } | null;
    draftPlan?: { writtenAt: string | null; appliedFrom: string | null; opinion: string; goals: string; timeLabels: string[] } | null;
  } = {},
): Promise<{ findings: Finding[]; used: string[] }> {
  const { data: rec, error: re } = await db.from("care_recipients").select("id, ltc_number").eq("id", recipientId).single();
  if (re || !rec) throw new Error("어르신 정보를 읽지 못했습니다.");
  const { data: mons, error: me } = await db.from("care_monitorings").select("id, care_recipient_id, assessed_at, period_from, items, basis, decision").eq("care_recipient_id", recipientId);
  if (me) throw new Error("모니터링을 읽지 못했습니다: " + me.message);
  const used: string[] = [];
  let plan: PlanHead | null = null;
  if (opts.planDir && rec.ltc_number) {
    const hit = loadPortalPlans(opts.planDir).get(String(rec.ltc_number).slice(0, 11));
    if (hit) { plan = planFactsFromPortal(hit.plan); used.push(`급여제공계획서(포털) 작성 ${plan.writtenAt ?? "?"}`); }
  }
  const sorted = [...((mons ?? []) as MonRow[])].sort((a, b) => (a.assessed_at < b.assessed_at ? 1 : -1));
  if (sorted[0]) used.push(`모니터링 ${sorted[0].assessed_at}`);
  const draftMon = opts.draftMon ? ({ ...opts.draftMon, decision: (opts.draftMon.decision as MonLink["decision"]) ?? null } as MonLink) : null;
  if (draftMon) used.push("지금 쓰는 모니터링");
  const draftPlan = opts.draftPlan ? planHeadFromDraft(opts.draftPlan) : null;
  if (draftPlan) used.push("지금 쓰는 급여제공계획서");
  const findings = linkFindings({ mons: sorted, plan, draftMon, draftPlan }).findings;
  // 종합의견 5요소: 쓰는 중인 계획서가 있으면 그 글, 없으면 포털의 현재 계획서
  const target = draftPlan ?? plan;
  if (target) {
    const time: TimeItem[] = draftPlan
      ? (opts.draftPlan?.timeLabels ?? []).filter(Boolean).map((label) => ({ group: "", label, cycle: "", minutes: 0 }))
      : timeFromRows((portalRows(opts.planDir, rec.ltc_number) ?? []) as any) as TimeItem[];
    const iy = loadIyong(opts.iyongDir).get(String(rec.ltc_number ?? "").slice(0, 11));
    findings.push(...opinionFor(target, time, iy, sorted).findings);
    if (iy) used.push("개인별장기요양이용계획서");
  }
  return { findings, used };
}
