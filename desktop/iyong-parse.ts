// 포털에서 받은 개인별장기요양이용계획서(화면 자료)를 앱에서 쓰는 표 모양으로 바꿉니다.
//
//   ds_printPlan  머리 한 줄: 이름·등급·인정유효기간(OUTPUT_DT 앞 8자리~뒤 8자리)·월 한도·본인부담률·희망급여
//                 · 이용 횟수와 비용(LTCP_TYPE_NM1.., PAYMT_CYCL_TERM_NM1.., PAY_CNT1.., PAY_COST_NM1.., MCEX_COST1..)
//                 · 유의사항(AMA_MNL_CONTN01..04) · 복지용구(WIM_ITM_DESC01..)
//   ds_print_grid 필요내용 표: COL1 욕구 · COL2 목표 · COL3 필요 영역 · COL4 필요내용(쉼표로 이어 붙임)
//
// 이 서류는 「무엇이 권고되었는가」와 「총 횟수·시간」을 정합니다. 분 단위 배분은 급여제공계획서가 합니다.
// 급여제공계획서의 항목 중 이 서류에 없는 영역·내용은 어르신에게 권고되지 않은 것으로 봅니다.

export type IyongArea = {
  /** 장기요양 욕구 (예: 개인위생관리) */
  need: string;
  /** 장기요양 목표 */
  goal: string;
  /** 필요 영역 (예: 신체활동지원) */
  area: string;
  /** 필요내용 항목들 (예: 몸씻기 도움 · 머리감기 도움 …) */
  items: string[];
};

export type IyongUse = {
  /** 급여 종류 (예: 방문요양) */
  type: string;
  /** 주기 단위 (주·월) */
  term: string;
  /** 횟수 */
  count: number;
  /** 회당 시간 글자 (예: 180분이상(방문당)) */
  costName: string;
  /** 회당 분(글자에서 읽은 값, 없으면 0) */
  minutes: number;
  /** 월 급여비용(원) */
  amount: number;
};

export type ParsedIyong = {
  name: string;
  ltcNo: string;
  ltcSeq: string;
  /** 이용계획서 일련번호 */
  planSeq: string;
  grade: string;
  validFrom: string;
  validTo: string;
  /** 발급(자료 생성) 날짜 */
  issuedAt: string;
  monthlyLimit: number;
  burdenRate: string;
  hope: string;
  cautions: string[];
  welfare: string[];
  use: IyongUse[];
  areas: IyongArea[];
};

type Row = Record<string, string>;

const ymd = (s: string) => {
  const d = String(s ?? "").replace(/\D/g, "");
  return d.length >= 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : "";
};

/** 괄호 밖의 쉼표로만 나눕니다(「생활환경 관리(위생적 환경조성, 위험요인 제거 등)」 같은 항목이 쪼개지지 않게). */
export function splitItems(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of String(text ?? "")) {
    if (ch === "(" || ch === "（") depth++;
    else if (ch === ")" || ch === "）") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** 「■」·줄바꿈으로 이어 붙은 글을 항목 하나씩으로 나눕니다. */
function bulletLines(h: Row, base: string): string[] {
  const numbered: string[] = [];
  for (let i = 1; i <= 12; i++) {
    const v = h[`${base}${String(i).padStart(2, "0")}`];
    if (v) numbered.push(v);
  }
  const src = numbered.length ? numbered : String(h[base] ?? "").split(/\n/);
  return src.map((s) => s.replace(/^[■□▪·•\-\s]+/, "").replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** 받아 둔 .json(iyong-download.ts 가 남긴 것)을 읽어 표 모양으로 바꿉니다. 못 읽으면 null. */
export function parseIyongFile(j: { screenData?: { printPlan?: Row[]; grid?: Row[] } | null }): ParsedIyong | null {
  const h = j.screenData?.printPlan?.[0];
  const grid = j.screenData?.grid ?? [];
  if (!h || !h.FNM || !grid.length) return null;

  const use: IyongUse[] = [];
  for (let i = 1; i <= 6; i++) {
    const type = (h[`LTCP_TYPE_NM${i}`] ?? "").trim();
    if (!type) continue;
    const costName = (h[`PAY_COST_NM${i}`] ?? "").trim();
    const m = /(\d+)\s*분/.exec(costName);
    use.push({
      type,
      term: (h[`PAYMT_CYCL_TERM_NM${i}`] ?? "").trim(),
      count: Number(h[`PAY_CNT${i}`] ?? 0) || 0,
      costName,
      minutes: m ? Number(m[1]) : 0,
      amount: Number(h[`MCEX_COST${i}`] ?? 0) || 0,
    });
  }

  const period = String(h.OUTPUT_DT ?? "").replace(/\D/g, "");
  return {
    name: h.FNM.trim(),
    ltcNo: h.LTC_MGMT_NO ?? "",
    ltcSeq: h.LTC_MGMT_NO_SEQ ?? "",
    planSeq: h.UTIL_PLNPP_SEQ_NO ?? "",
    grade: (h.GRADE_NM ?? "").trim(),
    validFrom: ymd(period.slice(0, 8)),
    validTo: ymd(period.slice(8, 16)),
    issuedAt: ymd(h.MECH_ADPT_DT ?? h.IN_DTHMS ?? ""),
    monthlyLimit: Number(h.APPRV_PAYMT_AMT ?? 0) || 0,
    burdenRate: (h.APPRV_PAYMT_RATE ?? "").trim(),
    hope: (h.HOPE_PAYMT ?? "").trim(),
    cautions: bulletLines(h, "AMA_MNL_CONTN"),
    welfare: bulletLines(h, "WIM_ITM_DESC"),
    use,
    areas: grid.map((g) => ({
      need: (g.COL1 ?? "").replace(/\s+/g, " ").trim(),
      goal: (g.COL2 ?? "").replace(/\s+/g, " ").trim(),
      area: (g.COL3 ?? "").replace(/\s+/g, " ").trim(),
      items: splitItems(g.COL4 ?? ""),
    })),
  };
}
