// 연도별 계약서 규칙: 기본값(2027) + 화면에서 고친 값 저장.
// 저장 파일은 userData\contract-rules.json — 금액·날짜뿐이고 개인정보는 없습니다.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { ContractRules } from "./contract-types";

/** 2027년 규칙. 직원은 사용자 확정(2026-12-21), 수가는 보건복지부 제5차 장기요양위원회 사전 배포 자료(고시 확정 전). */
export function defaultRules2027(): ContractRules {
  return {
    year: 2027,
    staff: {
      minWage: 10700,
      juhyu: 2140,
      etcUnder1y: 660,
      etcOver1y: 660,
      tenureRef: "2026-01-01",
      periodStart: "2027-01-01",
      periodEnd: "2027-12-31",
      contractDate: "2026-12-31",
      standardRate: 13100,
      excludeNames: ["오경옥"],
    },
    recipient: {
      changeDate: "2027-01-01",
      contractDate: "2026-12-31",
      feeFromSince: "2026-01-01",
      feeFrom: { "30": 17450, "60": 25320, "90": 34120, "120": 43430, "150": 50640, "180": 57020, "210": 63530, "240": 70080 },
      feeTo: { "30": 18110, "60": 26280, "90": 35420, "120": 45080, "150": 52560, "180": 59190, "210": 65940, "240": 72740 },
      limitFrom: { "1": 2512900, "2": 2331200, "3": 1528200, "4": 1409700, "5": 1208900 },
      limitTo: { "1": 2891400, "2": 2682300, "3": 1586300, "4": 1462000, "5": 1254900 },
      source: "보건복지부 보도자료 2026-10-30 제5차 장기요양위원회 붙임2(2027년 수가) — 고시 확정 전 사전 배포 자료",
      confirmed: false,
      guardianNames: ["김채봉", "문정례", "박일수", "이명복", "이영세", "임징자", "주정자", "홍양선"],
      veteranNames: ["김영란", "이경순"],
      applyDate: "2026-12-28",
    },
  };
}

/** 이듬해 규칙의 시작값: 변경 후 수가가 다음 해의 변경 전 수가가 됩니다. 새 금액은 화면에서 입력합니다. */
export function nextYearRules(prev: ContractRules): ContractRules {
  const y = prev.year + 1;
  const r = JSON.parse(JSON.stringify(prev)) as ContractRules;
  r.year = y;
  r.staff.tenureRef = `${prev.year}-01-01`;
  r.staff.periodStart = `${y}-01-01`;
  r.staff.periodEnd = `${y}-12-31`;
  r.staff.contractDate = `${prev.year}-12-31`;
  r.recipient.changeDate = `${y}-01-01`;
  r.recipient.contractDate = `${prev.year}-12-31`;
  r.recipient.feeFromSince = prev.recipient.changeDate;
  r.recipient.feeFrom = { ...prev.recipient.feeTo };
  r.recipient.limitFrom = { ...prev.recipient.limitTo };
  r.recipient.source = "";
  r.recipient.confirmed = false;
  r.recipient.applyDate = `${prev.year}-12-28`;
  return r;
}

type Store = Record<string, ContractRules>;

function readStore(file: string): Store {
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as Store;
  } catch {
    /* 깨졌으면 기본값으로 */
  }
  return {};
}

export function getRules(file: string, year: number): ContractRules {
  const saved = readStore(file)[String(year)];
  if (saved) {
    // 이전 판에서 저장된 규칙에 없는 새 항목은 기본값으로 채웁니다.
    const d = defaultRules2027().recipient;
    saved.recipient = { ...d, ...saved.recipient };
    return saved;
  }
  if (year === 2027) return defaultRules2027();
  const prev = readStore(file)[String(year - 1)] ?? (year - 1 === 2027 ? defaultRules2027() : null);
  if (prev) return nextYearRules(prev);
  return nextYearRules(defaultRules2027());
}

export function saveRules(file: string, rules: ContractRules): void {
  const s = readStore(file);
  s[String(rules.year)] = rules;
  writeFileSync(file, JSON.stringify(s, null, 1), "utf8");
}

const ymd = /^\d{4}-\d{2}-\d{2}$/;

/** 화면에서 받은 규칙의 형식 검사. 문제가 있으면 사용자에게 보일 문장 목록을 돌려줍니다. */
export function validateRules(r: ContractRules): string[] {
  const p: string[] = [];
  const st = r.staff;
  for (const [k, v] of [["급여적용 시작", st.periodStart], ["급여적용 끝", st.periodEnd], ["직원 계약일", st.contractDate], ["근속 기준일", st.tenureRef], ["어르신 변경일자", r.recipient.changeDate], ["어르신 계약일", r.recipient.contractDate], ["변경 전 수가 시작일", r.recipient.feeFromSince], ["입소이용신청서 작성일", r.recipient.applyDate]] as const) {
    if (!ymd.test(v)) p.push(`${k} 날짜 형식이 맞지 않습니다(예: 2027-01-01).`);
  }
  for (const [k, v] of [["최저시급", st.minWage], ["주휴수당", st.juhyu], ["기타수당(1년 미만)", st.etcUnder1y], ["기타수당(1년 이상)", st.etcOver1y], ["표준 시급", st.standardRate]] as const) {
    if (!Number.isFinite(v) || v < 0) p.push(`${k} 금액이 올바르지 않습니다.`);
  }
  for (const key of ["feeFrom", "feeTo"] as const) {
    for (const m of ["30", "60", "90", "120", "150", "180", "210", "240"]) {
      if (!(r.recipient[key][m] > 0)) p.push(`방문요양 수가(${key === "feeFrom" ? "변경 전" : "변경 후"}) ${m}분 금액이 비었습니다.`);
    }
  }
  for (const key of ["limitFrom", "limitTo"] as const) {
    for (const g of ["1", "2", "3", "4", "5"]) {
      if (!(r.recipient[key][g] > 0)) p.push(`월 한도액(${key === "limitFrom" ? "변경 전" : "변경 후"}) ${g}등급 금액이 비었습니다.`);
    }
  }
  return p;
}
