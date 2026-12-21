// 개인별장기요양이용계획서를 받는 포털 화면 걸음들.
//
// 가는 길(사람이 하는 일과 같습니다):
//   급여제공계획서 화면(npba410m01)에서 어르신 줄을 고르고 「개인별장기요양이용계획서조회」 단추(btn_post_req)
//   → 팝업 npba410p06(이용계획서 번호·출력일자 목록)에서 「조회」(btn_select → btn_search_onclick)
//   → 서버가 내용을 채움: ds_printPlan(머리: 이름·등급·한도·이용 횟수·유의사항·복지용구), ds_print_grid(영역·욕구·목표·필요내용)
//   → 출력 뷰어(REXPERT PRINT)가 뜸 → PDF 단추
//
// 급여제공계획서 받기(plan-steps.ts)와 같은 방식입니다. 포털이 막아 두는 경우(열람 불가·유효기간 종료 등)는
// 단추를 누르기 전에 같은 조건으로 먼저 가려 사유를 돌려줍니다(막는 창이 뜨면 화면이 멈추기 때문).
//
// 개인정보: ds_printPlan 에는 주민등록번호(RNE)·주소가 들어 있습니다. 읽을 때 그 칸들은 아예 가져오지 않습니다.

import { HELPERS } from "./portal-steps";

function step(body: string): string {
  return (
    "(() => { try {" +
    HELPERS +
    body +
    " } catch (e) { return JSON.stringify({ ok: false, reason: String(e && e.message || e) }); } })()"
  );
}

/** 저장하지 않는 칸(주민등록번호·주소·생년월일 등). 이름만 있으면 어르신을 가릴 수 있습니다. */
export const IY_DROP_COLS = ["RNE", "BIRTH", "POST_NO", "BASE_ADDR", "ADDR_DTL", "JUNG_NO"];

const FIND_HOST = `
  let host = null;
  for (const p of findForms()) {
    const x = resolve(p);
    try { if (x && x.ds_pofPlnppList) host = x; } catch (e) {}
  }
  if (!host) return JSON.stringify({ ok: false, reason: "급여제공계획서 목록 화면(npba410m01)을 찾지 못했습니다. 포털에서 급여제공계획서 내역 화면을 열고 조회해 주십시오.", alerts: takeAlerts() });
`;

/** 이용계획서 조회 팝업(npba410p06)의 안쪽 화면을 찾습니다(출력 뷰어 npb_a_… 는 제외). */
const FIND_POPUP = `
  let pop = null, popPath = "";
  const POP_TAIL = ".npba410p06.form._div_bizFrameMain.form";
  for (const p of findForms()) {
    if (p.length >= POP_TAIL.length && p.slice(p.length - POP_TAIL.length) === POP_TAIL) {
      const x = resolve(p);
      if (x) { pop = x; popPath = p; }
    }
  }
`;

/** 목록의 모든 줄을 읽습니다(이용계획서 조회에 필요한 칸 포함). */
export const STEP_IY_LOCATE = step(`
  ${FIND_HOST}
  const ds = host.ds_pofPlnppList;
  const cols = ["POF_PLNPP_MGMT_NO", "LTC_MGMT_NO", "LTC_MGMT_NO_SEQ", "LTC_MGMT_NO_PAYMT_SEQ", "UTIL_PLNPP_SEQ_NO", "SLUP_FORM_TYPE_CD", "LTCP_CLSFC_CD", "FNM",
    "ADPT_FR_DT", "ADPT_TO_DT", "CTR_TO_DT", "LTC_RCGT_GRADE_NM", "INDI_INFO_COLCT_AGRE_YN", "ADMIN_CHK", "ADMIN_CHK8", "DYPR_CNT3", "TRS_COUNT"];
  const rows = [];
  for (let i = 0; i < ds.getRowCount(); i++) {
    const one = { i: i };
    for (const c of cols) { try { const v = ds.getColumn(i, c); one[c] = v == null ? "" : String(v); } catch (e) { one[c] = ""; } }
    rows.push(one);
  }
  let tab = null;
  try { tab = host.tab_main ? host.tab_main.tabindex : null; } catch (e) {}
  return JSON.stringify({ ok: true, rows: rows, tab: tab, alerts: takeAlerts() });
`);

/**
 * 목록의 index 번째 줄을 고르고 「개인별장기요양이용계획서조회」를 누릅니다.
 * 포털이 막는 경우(방문일정 미등록·휴폐업·유효기간 종료·열람 불가)는 누르지 않고 blocked 로 돌려줍니다.
 */
export function stepIyOpen(index: number, expectPlanNo: string): string {
  return step(`
    ${FIND_HOST}
    const ds = host.ds_pofPlnppList;
    if (host.tab_main && host.tab_main.tabindex !== 0) {
      return JSON.stringify({ ok: false, reason: "「급여제공계획서 내역」 탭이 아닙니다(탭 " + host.tab_main.tabindex + "). 내역 탭에서 시작해 주십시오.", alerts: takeAlerts() });
    }
    ds.set_rowposition(${index});
    const g = (c) => { const v = ds.getColumn(ds.rowposition, c); return v == null ? "" : String(v); };
    if (g("POF_PLNPP_MGMT_NO") !== ${JSON.stringify(expectPlanNo)}) {
      return JSON.stringify({ ok: false, reason: "고른 줄이 다릅니다(" + g("POF_PLNPP_MGMT_NO") + ")", alerts: takeAlerts() });
    }
    const block = (why) => JSON.stringify({ ok: false, blocked: true, reason: why, alerts: takeAlerts() });
    if (g("DYPR_CNT3") === "0" && Number(g("TRS_COUNT")) > 0 && g("INDI_INFO_COLCT_AGRE_YN") === "N" && ["001", "002", "003", "004"].indexOf(g("LTCP_CLSFC_CD")) >= 0) {
      return block("방문일정이 3개월간 등록되지 않아 포털이 열람을 막습니다(방문일정 등록 필요).");
    }
    if (g("ADMIN_CHK") !== "9" || g("ADMIN_CHK8") === "8") return block("휴폐업기관·행정처분 대상기간이라 포털이 열람을 막습니다.");
    if (g("CTR_TO_DT") < String(host.fv_sToday)) return block("인정 유효기간이 끝난 내역이라 포털이 조회를 막습니다.");
    if (g("INDI_INFO_COLCT_AGRE_YN") !== "Y") return block("열람가능여부가 Y 가 아니라 포털이 조회를 막습니다.");
    // 앞 건의 조회 팝업이 남아 있으면 같은 이름의 팝업을 또 열 수 없으므로 먼저 닫습니다.
    ${FIND_POPUP}
    if (pop) {
      const outer0 = resolve(popPath.slice(0, popPath.length - "._div_bizFrameMain.form".length));
      try { if (outer0 && typeof outer0.close === "function") outer0.close(); } catch (e) {}
    }
    // 앞 건의 자료가 남아 있지 않게 비웁니다.
    try { host.ds_printPlan.clearData(); host.ds_print_grid.clearData(); } catch (e) {}
    host.btn_post_req_onclick(null, null);
    return JSON.stringify({ ok: true, ltcNo: g("LTC_MGMT_NO"), alerts: takeAlerts() });
  `);
}

/** 팝업이 떴고 이용계획서 목록이 채워졌는지 봅니다. 어르신이 expectLtc 인지도 확인합니다. */
export function stepIyPopupReady(expectLtc: string): string {
  return step(`
    ${FIND_POPUP}
    if (!pop) return JSON.stringify({ ok: false, waiting: true, reason: "조회 팝업이 아직 뜨지 않았습니다.", alerts: takeAlerts() });
    if (String(pop.fvLtcMgmtNo) !== ${JSON.stringify(expectLtc)}) {
      return JSON.stringify({ ok: false, reason: "팝업의 어르신(" + pop.fvLtcMgmtNo + ")이 고른 어르신과 다릅니다.", alerts: takeAlerts() });
    }
    const ds = pop.ds_tbnpba10Temp;
    if (!ds || ds.getRowCount() < 1) return JSON.stringify({ ok: false, waiting: true, reason: "이용계획서 목록을 불러오는 중입니다.", alerts: takeAlerts() });
    const rows = [];
    for (let i = 0; i < ds.getRowCount(); i++) {
      const one = { i: i };
      for (const c of ["LTC_MGMT_NO", "LTC_MGMT_NO_SEQ", "UTIL_PLNPP_SEQ_NO", "OUTPUT_FR_DT", "SLUP_FORM_TYPE_CD", "IN_DTHMS"]) {
        const v = ds.getColumn(i, c); one[c] = v == null ? "" : String(v);
      }
      rows.push(one);
    }
    return JSON.stringify({ ok: true, rows: rows, alerts: takeAlerts() });
  `);
}

/** 팝업 목록에서 이용계획서 번호가 가장 큰(최신) 줄을 골라 「조회」를 누릅니다. */
export function stepIySearch(expectLtc: string): string {
  return step(`
    ${FIND_POPUP}
    if (!pop) return JSON.stringify({ ok: false, reason: "조회 팝업을 찾지 못했습니다.", alerts: takeAlerts() });
    if (String(pop.fvLtcMgmtNo) !== ${JSON.stringify(expectLtc)}) {
      return JSON.stringify({ ok: false, reason: "팝업의 어르신이 다릅니다(" + pop.fvLtcMgmtNo + ").", alerts: takeAlerts() });
    }
    const ds = pop.ds_tbnpba10Temp;
    let best = 0, bestKey = "";
    for (let i = 0; i < ds.getRowCount(); i++) {
      const key = String(ds.getColumn(i, "UTIL_PLNPP_SEQ_NO")).padStart(4, "0") + "|" + String(ds.getColumn(i, "OUTPUT_FR_DT"));
      if (key > bestKey) { bestKey = key; best = i; }
    }
    ds.set_rowposition(best);
    try { pop.ds_print_grid.clearData(); } catch (e) {}
    pop.btn_search_onclick(null, null);
    const pick = {};
    for (const c of ["LTC_MGMT_NO_SEQ", "UTIL_PLNPP_SEQ_NO", "OUTPUT_FR_DT", "IN_DTHMS"]) { const v = ds.getColumn(best, c); pick[c] = v == null ? "" : String(v); }
    return JSON.stringify({ ok: true, picked: pick, rowCount: ds.getRowCount(), alerts: takeAlerts() });
  `);
}

/** 서버가 채운 ds_printPlan / ds_print_grid 를 읽습니다(주민번호·주소 칸은 뺍니다). 아직 안 채워졌으면 waiting. */
export function stepIyRead(expectLtc: string): string {
  return step(`
    ${FIND_POPUP}
    if (!pop) return JSON.stringify({ ok: false, waiting: true, reason: "조회 팝업이 없습니다.", alerts: takeAlerts() });
    const DROP = ${JSON.stringify(IY_DROP_COLS)};
    const dump = (ds) => {
      const rows = [];
      for (let r = 0; r < ds.getRowCount(); r++) {
        const one = {};
        for (let c = 0; c < ds.getColCount(); c++) {
          const id = ds.getColID(c);
          if (DROP.indexOf(id) >= 0 || /IMG/.test(id)) continue;
          const v = ds.getColumn(r, id);
          if (v != null && String(v) !== "") one[id] = String(v);
        }
        rows.push(one);
      }
      return rows;
    };
    const head = dump(pop.ds_printPlan);
    const grid = dump(pop.ds_print_grid);
    if (!head.length || !head[0].FNM || !head[0].GRADE_NM) return JSON.stringify({ ok: false, waiting: true, reason: "서버가 아직 내용을 채우지 않았습니다.", alerts: takeAlerts() });
    if (head[0].LTC_MGMT_NO !== ${JSON.stringify(expectLtc)}) {
      return JSON.stringify({ ok: false, reason: "채워진 자료의 어르신(" + head[0].LTC_MGMT_NO + ")이 다릅니다.", alerts: takeAlerts() });
    }
    if (!grid.length) return JSON.stringify({ ok: false, waiting: true, reason: "필요내용 표가 아직 비어 있습니다.", alerts: takeAlerts() });
    return JSON.stringify({ ok: true, data: { printPlan: head, grid: grid }, alerts: takeAlerts() });
  `);
}

/** 조회 팝업(npba410p06)을 닫습니다(출력 뷰어는 STEP_CLOSE_PREVIEW 가 닫습니다). 없으면 아무것도 하지 않습니다. */
export const STEP_IY_CLOSE_POPUP = step(`
  ${FIND_POPUP}
  if (!pop) return JSON.stringify({ ok: true, closed: false, alerts: takeAlerts() });
  // 팝업은 안쪽 화면이 아니라 바깥 Form 의 close() 로 닫힙니다(ChildFrame 에는 close 가 없습니다).
  const outer = resolve(popPath.slice(0, popPath.length - "._div_bizFrameMain.form".length));
  if (outer && typeof outer.close === "function") {
    try { outer.close(); return JSON.stringify({ ok: true, closed: true, alerts: takeAlerts() }); } catch (e) {}
  }
  return JSON.stringify({ ok: false, reason: "조회 팝업을 닫지 못했습니다.", alerts: takeAlerts() });
`);
