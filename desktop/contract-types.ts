// 연간 계약서 갱신(직원 근로계약서 · 어르신 수가 변경계약서) 공용 형식.
// 설계: desktop/설계_계약서_갱신.md

/** 점검 결과. warn=확인이 필요한 것, info=알아 두면 좋은 것 */
export type Finding = { code: string; severity: "warn" | "info"; title: string; detail: string };

/* ── 직원 ───────────────────────────────────────────── */

/** 직원 엑셀 한 줄. 주민번호·계좌가 들어 있으므로 화면(렌더러)으로 보내지 않습니다. */
export type StaffRow = {
  name: string;
  rrn: string;
  phone: string;
  /** 주소 + 상세주소 */
  address: string;
  bank: string;
  account: string;
  /** YYYY-MM-DD */
  hiredAt: string;
  /** 시급 / 서비스건 / 월급제 */
  payMode: string;
  rate: number;
  /** 요양보호사 / 사회복지사 / 시설장(관리책임자) */
  role: string;
  kin: boolean;
  /** 국·건·고·산 글자의 조합(예: 건고산). 비어 있으면 신고 전 */
  insurance: string;
};

export type StaffKind = "hourly" | "family" | "monthly" | "excluded";

export type StaffRules = {
  /** 당해 최저시급 */
  minWage: number;
  juhyu: number;
  /** 기타수당(연차포함): 근속 1년 미만 / 이상. 같은 값을 넣으면 1년 구분 없음 */
  etcUnder1y: number;
  etcOver1y: number;
  /** 이 날짜(포함) 이전에 입사했으면 1년 이상으로 봅니다 */
  tenureRef: string;
  periodStart: string;
  periodEnd: string;
  contractDate: string;
  /** 이 시급이던 사람만 금액을 채우고, 다른 사람은 금액 칸을 비웁니다 */
  standardRate: number;
  /** 이 계약서에서 뺄 이름(예: 대표자 — 별도 제출) */
  excludeNames: string[];
};

/* ── 수급자 ──────────────────────────────────────────── */

export type RecipientRow = {
  name: string;
  grade: string;
  certNo: string;
  /** 6자리 */
  birth: string;
  phone: string;
  address: string;
  contractEnd: string;
  validEnd: string;
  cancelDate: string;
  kin: boolean;
  /** 자부담비율 열 그대로(예: 기초(0%) / 의료(6%) / 감경(6%) / 일반(15%)) */
  payRatio: string;
  /** 보호자(대리인) — 엑셀 보호자 열. 이름 칸에 호칭만 적힌 경우도 그대로 담습니다 */
  guardName: string;
  guardRel: string;
  /** 6자리 */
  guardBirth: string;
  guardPhone: string;
};

export type RecipientRules = {
  /** 변경일자 = 계약기간 시작 (YYYY-MM-DD) */
  changeDate: string;
  contractDate: string;
  /** 변경 전(별표 1) 수가가 시작된 날 */
  feeFromSince: string;
  /** 분 → 1회 수가. 키: 30,60,90,120,150,180,210,240 */
  feeFrom: Record<string, number>;
  feeTo: Record<string, number>;
  /** 등급 → 월 한도액. 키: 1~5 */
  limitFrom: Record<string, number>;
  limitTo: Record<string, number>;
  /** 출처 메모 */
  source: string;
  /** 고시가 확정되었는가. false 이면 만들 때 안내를 붙입니다 */
  confirmed: boolean;
  /** 본인이 서명할 수 없어 계약서에 보호자(병)를 꼭 적어야 하는 어르신 이름(미리보기에서 체크의 기본값) */
  guardianNames: string[];
  /** 국가유공자(보훈) 가족 어르신 이름 — 입소이용신청서 구분을 「제1호 외」로 표시 */
  veteranNames: string[];
  /** 입소·이용신청서 작성일 (YYYY-MM-DD) */
  applyDate: string;
};

export type ContractRules = {
  year: number;
  staff: StaffRules;
  recipient: RecipientRules;
};

/* ── 미리보기(화면으로 보내는 값, 개인정보 제외) ───────────────── */

export type PlanLine = {
  /** 엑셀에서 걸러 낸 뒤의 순번(동명이인 구분용). 만들기 때 같은 파일을 다시 읽어 이 번호로 고릅니다 */
  id: number;
  name: string;
  kind: string;
  /** 만들기 대상인가(기본값) */
  include: boolean;
  /** 제외 사유(가족·월급제·대표자 등) */
  reason: string;
  /** 직원: 근속 구분 · 수급자: 등급 */
  detail: string;
  /** 직원: 계산된 총시급(공란이면 null) */
  total: number | null;
  /** 수급자: 계약 종료일 */
  endDate: string;
  findings: Finding[];
  /** 어르신: 계약서에 보호자(병)를 적을지(기본값) */
  guardian?: boolean;
  /** 어르신: 입소·이용신청서를 만들지(기본값) */
  apply?: boolean;
  /** 어르신: 신청서 구분 설명(기초 / 보훈 등) */
  applyNote?: string;
};

export type PlanResult = {
  ok: boolean;
  message: string;
  year: number;
  kind: "staff" | "recipient";
  lines: PlanLine[];
  /** 파일 전체에 대한 안내(고시 확정 전 등) */
  notices: string[];
};
