// 입소·이용신청서(노인장기요양보험법 시행규칙 별지 제10호서식) + 재가서비스 이용내역서.
// 기초생활수급·의료급여(보훈 포함) 어르신은 해마다 관할 구청에 내므로, 갱신 계약서와 함께 만듭니다.
// 이용내역서의 서비스·횟수는 포털에서 받아 둔 「개인별장기요양이용계획서」(JSON)에서 읽고,
// 수가는 규칙의 변경 후 수가표로 계산합니다. 주민번호 뒷자리는 엑셀에 없어 비워 둡니다.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { assemble, esc, need, parse, splitTemplate, won } from "./contract-hml";
import type { Finding, RecipientRow, RecipientRules } from "./contract-types";

const f = (code: string, severity: Finding["severity"], title: string, detail: string): Finding => ({ code, severity, title, detail });

export type PlanItem = { minutes: number; times: number; per: "주" | "월"; cognitive: boolean };
export type PlanRead = {
  /** 이용계획서 JSON 을 찾았는가 */
  found: boolean;
  issued: string;
  /** 방문요양 항목(시간 구간 인식된 것) */
  items: PlanItem[];
  /** 방문요양인데 시간 구간을 못 읽은 항목 수 */
  unreadable: number;
  /** 방문요양 외 항목(방문목욕·방문간호 등) 이름 */
  others: string[];
};

export function listPlans(dir: string): string[] {
  try {
    return existsSync(dir) ? readdirSync(dir).filter((x) => x.toLowerCase().endsWith(".json")) : [];
  } catch {
    return [];
  }
}

/** 어르신의 가장 최근 개인별장기요양이용계획서에서 방문요양 항목을 읽습니다. */
export function readPlan(dir: string, names: string[], row: RecipientRow): PlanRead {
  const none: PlanRead = { found: false, issued: "", items: [], unreadable: 0, others: [] };
  const cands = names.filter((x) => x.startsWith(`${row.name}_`) && (!row.certNo || x.includes(row.certNo.slice(0, 11))));
  let best: { issued: string; pp: Record<string, string> } | null = null;
  for (const n of cands) {
    try {
      const j = JSON.parse(readFileSync(path.join(dir, n), "utf8"));
      const pp = j?.screenData?.printPlan?.[0];
      if (!pp) continue;
      const issued = String(pp.MECH_ADPT_DT ?? j.issuedAt ?? "");
      if (!best || issued > best.issued) best = { issued, pp };
    } catch {
      /* 깨진 파일은 건너뜀 */
    }
  }
  if (!best) return none;
  const items: PlanItem[] = [];
  const others: string[] = [];
  let unreadable = 0;
  for (let i = 1; i <= 8; i++) {
    const type = String(best.pp[`LTCP_TYPE_NM${i}`] ?? "").trim();
    if (!type) continue;
    if (type !== "방문요양") {
      others.push(type);
      continue;
    }
    const cost = String(best.pp[`PAY_COST_NM${i}`] ?? "");
    const min = /(\d+)\s*분/.exec(cost);
    const times = Number(best.pp[`PAY_CNT${i}`]);
    const per = String(best.pp[`PAYMT_CYCL_TERM_NM${i}`] ?? "").trim();
    if (!min || !(times > 0) || (per !== "주" && per !== "월")) {
      unreadable++;
      continue;
    }
    items.push({ minutes: Number(min[1]), times, per, cognitive: cost.includes("인지활동") });
  }
  const y = best.issued;
  return { found: true, issued: y ? `${y.slice(0, 4)}-${y.slice(4, 6)}-${y.slice(6, 8)}` : "", items, unreadable, others };
}

export type ApplyLine = { minutes: number; fee: number; times: number; per: "주" | "월"; amount: number };
export type ApplyCalc = { lines: ApplyLine[]; /** 월 합계 */ total: number; missingFee: number[] };

/** 수가(변경 후)로 금액 계산. 월 합계는 「주」 항목 금액 × 4 + 「월」 항목 금액 (2026 신청서와 같은 방식) */
export function calcApply(plan: PlanRead, rules: RecipientRules): ApplyCalc {
  const lines: ApplyLine[] = [];
  const missingFee: number[] = [];
  for (const it of plan.items) {
    const fee = rules.feeTo[String(it.minutes)];
    if (!(fee > 0)) {
      missingFee.push(it.minutes);
      continue;
    }
    lines.push({ minutes: it.minutes, fee, times: it.times, per: it.per, amount: fee * it.times });
  }
  const total = lines.reduce((a, l) => a + (l.per === "주" ? l.amount * 4 : l.amount), 0);
  return { lines, total, missingFee };
}

/** 신청서 구분: 1 = 제1호(기초생활수급 등) / 2 = 제1호 외(보훈 등) */
export function applyBox(row: RecipientRow, rules: RecipientRules): { box: 1 | 2; note: string } {
  if (rules.veteranNames.includes(row.name)) return { box: 2, note: "보훈 가족(제1호 외)" };
  if (/의료/.test(row.payRatio)) return { box: 2, note: "의료급여(제1호 외)" };
  return { box: 1, note: /기초/.test(row.payRatio) ? "기초생활수급(제1호)" : "제1호" };
}

/** 기본으로 신청서를 만들 대상인가: 기초·의료 급여 또는 보훈 명단(가족요양 어르신도 포함 — 2026에도 신청서를 냈음) */
export function applyDefault(row: RecipientRow, rules: RecipientRules): boolean {
  return /기초|의료/.test(row.payRatio) || rules.veteranNames.includes(row.name);
}

export function periodOf(row: RecipientRow, rules: RecipientRules, year: number): { start: string; end: string } {
  const yearEnd = `${year}-12-31`;
  const end = row.validEnd && row.validEnd < yearEnd ? row.validEnd : yearEnd;
  return { start: rules.changeDate, end };
}

export function checkApply(row: RecipientRow, plan: PlanRead, calc: ApplyCalc, rules: RecipientRules, year: number): Finding[] {
  const out: Finding[] = [];
  if (!plan.found) {
    out.push(f("CA1", "warn", "이용계획서 없음", "받아 둔 개인별장기요양이용계획서를 찾지 못해 이용내역서의 서비스·금액 칸이 비게 됩니다. 한글에서 채우거나, 포털에서 이용계획서를 받은 뒤 다시 만드세요."));
  } else if (!plan.items.length && !plan.unreadable) {
    out.push(f("CA2", "warn", "방문요양 이용 없음", `이용계획서에 방문요양이 없습니다${plan.others.length ? `(${[...new Set(plan.others)].join("·")})` : ""}. 이용내역서가 비게 됩니다. 신청서를 만들지 확인하세요.`));
  }
  if (plan.unreadable) out.push(f("CA3", "warn", "시간 구간을 읽지 못한 항목", `방문요양 ${plan.unreadable}건의 시간(분)·횟수를 읽지 못해 이용내역서에서 뺐습니다.`));
  if (calc.missingFee.length) out.push(f("CA3", "warn", `수가표에 없는 시간 ${[...new Set(calc.missingFee)].join("·")}분`, "규칙의 변경 후 수가표에 없는 시간이라 이용내역서에서 뺐습니다."));
  const lim = rules.limitTo[row.grade.replace(/\D/g, "")];
  if (lim && calc.total > lim) out.push(f("CA4", "warn", "월 한도액 초과", `월 합계 ${won(calc.total)}원이 ${row.grade} 월 한도액 ${won(lim)}원보다 큽니다.`));
  if (plan.items.some((x) => x.cognitive)) out.push(f("CA5", "info", "인지활동형 방문요양", "2026 신청서와 같게 일반 방문요양 수가(해당 시간)로 계산했습니다."));
  if (plan.others.length) out.push(f("CA6", "info", `방문요양 외 서비스(${[...new Set(plan.others)].join("·")})`, "이용내역서에는 방문요양만 적습니다(2026 신청서와 같은 방식)."));
  const p = periodOf(row, rules, year);
  if (p.end < `${year}-12-31`) out.push(f("CA7", "info", `이용기간 끝 ${p.end}`, "인정 유효기간 만료일로 끝을 맞췄습니다."));
  if (!/^\S+\s+\S+[구군시]/.test(row.address)) out.push(f("CA8", "warn", "관할 구청을 알 수 없음", "주소에서 시·구를 읽지 못해 「○○구청장 귀하」 칸이 비게 됩니다."));
  if (!row.certNo) out.push(f("CA12", "warn", "인정번호 없음", "엑셀에 장기요양인증번호가 없어 신청서의 인정번호 칸이 비게 됩니다."));
  if (!row.birth) out.push(f("CA9", "warn", "생년월일 없음", "주민등록번호 앞 6자리를 채우지 못했습니다."));
  return out;
}

/* ───────────── HML 만들기 ───────────── */

/** 이미 XML 로 안전하게 만든 값(<TAB/> 등)을 그대로 넣는 칸 바꾸기 */
function replaceCharsRaw(sec: string, val: Map<number, string>): string {
  let k = -1;
  return sec.replace(/<CHAR>([\s\S]*?)<\/CHAR>/g, (m) => {
    k++;
    if (!val.has(k)) return m;
    const v = val.get(k) as string;
    return v ? `<CHAR>${v}</CHAR>` : "<CHAR/>";
  });
}

export type ApplyEntry = { row: RecipientRow; calc: ApplyCalc; box: 1 | 2 };

const SLOTS = [109, 118, 123, 128]; // 서비스 4줄의 첫 칸(종류·분·수가·횟수·금액 5칸씩)

export function buildApplications(templateFile: string, people: ApplyEntry[], rules: RecipientRules, year: number): { xml: string; count: number } {
  const p = splitTemplate(templateFile, "입소·이용신청서");
  const c = p.chars;
  need(c.length === 155, `신청서 양식의 칸 수가 예상(155)과 다릅니다(${c.length}). 양식이 바뀌었으면 앱 갱신이 필요합니다.`);
  need(c[2].includes("입소·이용신청서") && c[21].includes("{pName}") && c[26].includes("{ltmNo2}") && c[27].includes("{pAddress}") && c[28].includes("{pTelNo}"), "신청서 양식의 수급자 칸 위치가 예상과 다릅니다.");
  need(c[33] === "√" && c[35].includes("제3조제1항제1호 외") && c[38].includes("년") && c[59].includes("*") && c[60].startsWith("청장"), "신청서 양식의 구분·날짜·구청장 칸 위치가 예상과 다릅니다.");
  need(c[79] === "{pName}" && c[85] === "{dLevel}" && c[88].includes("{ltmNo2}") && c[97] === "{ltmNoSeq_term}" && c[133].startsWith("합"), "신청서 양식의 이용내역서 칸 위치가 예상과 다릅니다.");
  need(c[109] === "방문요양" && c[118] === "방문요양" && c[123] === "방문요양" && c[128] === "방문요양" && c[135].includes("원"), "신청서 양식의 서비스 줄 위치가 예상과 다릅니다.");

  const ad = parse(rules.applyDate);
  const out: string[] = [];
  for (const { row: d, calc, box } of people) {
    const v = new Map<number, string>();
    const x = (s: string) => esc(s);
    v.set(21, x(`성명 :  ${d.name}`));
    v.set(23, x(d.birth ? `${d.birth}-` : ""));
    v.set(82, x(d.birth ? `${d.birth}-` : ""));
    v.set(24, x(`장기요양 등급 : ${d.grade}`));
    v.set(26, x(`:${d.certNo}`));
    v.set(27, x(`주소 : ${d.address}`) + "<TAB/>");
    v.set(28, x(`전화번호(또는 휴대전화번호) :  ${d.phone}`) + "<TAB/>");
    if (box === 2) {
      v.set(33, "  ");
      v.set(35, x(c[35].replace("[  ]", "[ √]")));
    }
    v.set(38, x(`${ad.y}년    `));
    v.set(39, x(String(ad.mi)));
    v.set(41, x(String(ad.di)));
    // 관할 구청장(수급자 거주지 기준)
    const tk = d.address.split(/\s+/);
    const gu = tk[1] && /[구군시]$/.test(tk[1]) ? tk[1] : "";
    if (gu) {
      v.set(58, x(`${tk[0]} `));
      v.set(59, x(gu));
      v.set(60, x(gu.endsWith("구") ? "청장 " : gu.endsWith("군") ? "수 " : "장 "));
    } else {
      v.set(58, "");
      v.set(59, x("          "));
    }
    v.set(55, x(`   ${d.name} `));
    v.set(71, x(d.name));
    v.set(79, x(d.name));
    v.set(85, x(d.grade));
    v.set(88, x(` ${d.certNo}`) + "<TAB/>");
    const pr = periodOf(d, rules, year);
    v.set(96, x(`${pr.start} ~ `));
    v.set(97, x(pr.end));
    SLOTS.forEach((b, n) => {
      const l = calc.lines[n];
      v.set(b, l ? x("방문요양") : "");
      v.set(b + 1, l ? x(`${l.minutes}분`) : "");
      v.set(b + 2, l ? x(`${won(l.fee)}원`) : "");
      v.set(b + 3, l ? x(`${l.times}회/${l.per}`) : "");
      v.set(b + 4, l ? x(`${won(l.amount)}/${l.per}`) : "");
    });
    v.set(134, calc.lines.length ? x(`                 ${won(calc.total)}`) : x("                      "));
    out.push(replaceCharsRaw(p.sec, v));
  }
  return { xml: assemble(p, out), count: out.length };
}
