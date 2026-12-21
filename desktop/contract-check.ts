// 계약서 만들기 전 점검(순수 함수). 평가 감점 규칙이 아니라 「만들기 전에 사람이 확인할 것」을 알리는 것입니다.
// 읽을 수 없는 값은 「일치」로 보지 않고 확인 필요로 남깁니다.

import type { Finding, RecipientRow, RecipientRules, StaffRow, StaffRules } from "./contract-types";
import { staffMoney } from "./contract-hml";

const f = (code: string, severity: Finding["severity"], title: string, detail: string): Finding => ({ code, severity, title, detail });

export function checkStaff(r: StaffRow, rules: StaffRules): Finding[] {
  const out: Finding[] = [];
  const money = staffMoney(r, rules);
  if (!money) {
    out.push(
      r.rate === 0
        ? f("CS1", "warn", "시급 0원 — 금액 공란", "엑셀의 시급이 0원(신규 입사 등)이라 금액 칸을 비웠습니다. 시급 확정 후 한글에서 채워 주세요.")
        : f("CS1", "info", `시급 ${r.rate.toLocaleString("en-US")}원 — 금액 공란`, `표준 시급(${rules.standardRate.toLocaleString("en-US")}원)과 달라 금액 칸을 비웠습니다.`),
    );
  } else if (money.total < rules.minWage + rules.juhyu) {
    out.push(f("CS2", "warn", "최저임금 미달", `총시급 ${money.total.toLocaleString("en-US")}원이 최저시급+주휴(${(rules.minWage + rules.juhyu).toLocaleString("en-US")}원)보다 낮습니다.`));
  }
  if (!r.insurance) out.push(f("CS3", "warn", "사회보험 가입 정보 없음", "엑셀의 사회보험가입이 비어 4대보험이 모두 □로 표시됩니다. 신규 입사 신고를 확인하세요."));
  if (!r.bank || !r.account) out.push(f("CS4", "warn", "급여 계좌 정보 없음", "은행 또는 계좌번호가 비어 있어 계좌 칸이 비게 됩니다."));
  const miss = [!r.address && "주소", !r.phone && "연락처", !r.rrn && "주민번호"].filter(Boolean);
  if (miss.length) out.push(f("CS5", "warn", `${miss.join("·")} 없음`, "엑셀에 값이 없어 해당 칸이 비게 됩니다."));
  if (!r.hiredAt) out.push(f("CS8", "warn", "입사일 없음", "근속 기간을 알 수 없어 1년 미만으로 계산했습니다."));
  return out;
}

const addMonths = (ymd: string, n: number): string => {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, d));
  return t.toISOString().slice(0, 10);
};

export function checkRecipient(r: RecipientRow, rules: RecipientRules): Finding[] {
  const out: Finding[] = [];
  if (r.cancelDate) out.push(f("CR1", "warn", `해지일 ${r.cancelDate}`, "해지일이 적혀 있습니다. 계약서를 만들지 말지 확인하세요(체크를 끄면 제외)."));
  if (!r.contractEnd) {
    out.push(f("CR8", "warn", "계약기간 종료일 없음", "엑셀에 계약기간_종료가 없어 종료일 칸이 비게 됩니다."));
  } else if (r.contractEnd < rules.changeDate) {
    out.push(f("CR2", "warn", "계약 종료일이 변경일보다 앞섬", `종료일 ${r.contractEnd}이(가) 변경일 ${rules.changeDate}보다 빠릅니다.`));
  } else if (r.contractEnd <= addMonths(rules.changeDate, 6)) {
    out.push(f("CR3", "info", `계약 종료 임박(${r.contractEnd})`, "계약기간이 6개월 이내에 끝납니다. 재계약 시기를 확인하세요."));
  }
  if (r.validEnd && r.validEnd < rules.changeDate) {
    out.push(f("CR2", "warn", `인정 유효기간 만료(${r.validEnd})`, "장기요양 인정 유효기간이 변경일 전에 끝납니다. 갱신 여부를 확인하세요."));
  } else if (r.validEnd && r.contractEnd && r.contractEnd > r.validEnd) {
    out.push(f("CR2", "warn", "계약 종료일이 인정 유효기간보다 뒤", `계약 종료 ${r.contractEnd} > 인정 만료 ${r.validEnd}.`));
  }
  const miss = [!r.address && "주소", !r.phone && "연락처"].filter(Boolean);
  if (miss.length) out.push(f("CR4", "warn", `${miss.join("·")} 없음`, "엑셀에 값이 없어 해당 칸이 비게 됩니다."));
  if (!/^[1-5]등급$/.test(r.grade)) out.push(f("CR7", "warn", `등급 「${r.grade || "없음"}」`, "별표의 월 한도액은 1~5등급만 있습니다. 인지지원등급 등은 한글에서 확인하세요."));
  return out;
}

/** 보호자(병) 칸을 채우기로 한 어르신의 보호자 정보 점검 */
export function checkGuardian(r: RecipientRow): Finding[] {
  const out: Finding[] = [];
  const titles = /^(딸|아들|따님|작은아들|큰아들|첫째아들|자녀|며느리|사위|자부|배우자|남편|부인|아내|언니|조카|시누|이웃|교인)$/;
  if (!r.guardName) {
    out.push(f("CG1", "warn", "보호자 정보 없음", "서명이 어려운 어르신인데 엑셀 보호자 칸이 비어 있어 보호자(병) 칸이 비게 됩니다. 한글에서 직접 채워 주세요."));
    return out;
  }
  if (titles.test(r.guardName)) out.push(f("CG2", "warn", `보호자 이름이 「${r.guardName}」`, "엑셀 보호자명 칸에 이름이 아니라 호칭만 적혀 있습니다. 한글에서 이름을 고쳐 주세요."));
  const lack = [!r.guardRel && "관계", !r.guardBirth && "생년월일", !r.guardPhone && "연락처"].filter(Boolean);
  out.push(f("CG3", lack.length ? "warn" : "info", lack.length ? `보호자 ${lack.join("·")} 없음` : "보호자 주소는 비어 있음", `보호자 주소는 엑셀에 열이 없어 항상 빈칸입니다.${lack.length ? ` ${lack.join("·")}도 엑셀에 없어 빈칸입니다.` : ""}`));
  return out;
}
