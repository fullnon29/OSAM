// 급여제공계획서를 받는 포털 화면 걸음들.
//
// 가는 길: 급여계약 → 급여제공계획서(화면 npba410m01) → 「급여제공계획서 내역」 탭에서 조회.
//   ds_pofPlnppList  계획서 목록(어르신마다 해마다 한 줄: POF_PLNPP_MGMT_NO 계획서 번호, ADPT_FR_DT~ADPT_TO_DT 적용기간)
//   「출력」 단추(btn_plnppPrint) → 서버에서 계획서 내용을 받아 아래 자료에 채움 → 열람 사유 창 → 출력 뷰어(PDF)
//     ds_npba50Prn(계획서 머리) · ds_npba51Prn(급여 내용) · ds_npba55Prn · ds_npba52Prn(필요 내용)
//
// 업무수행일지(portal-steps.ts)·급여제공기록지(record-steps.ts)와 같은 방식입니다.

import { HELPERS } from "./portal-steps";

function step(body: string): string {
  return (
    "(() => { try {" +
    HELPERS +
    body +
    " } catch (e) { return JSON.stringify({ ok: false, reason: String(e && e.message || e) }); } })()"
  );
}

/** 목록 자료(ds_pofPlnppList)를 가진 화면(form)을 찾습니다. */
const FIND_HOST = `
  let host = null;
  for (const p of findForms()) {
    const x = resolve(p);
    try { if (x && x.ds_pofPlnppList) host = x; } catch (e) {}
  }
  if (!host) return JSON.stringify({ ok: false, reason: "급여제공계획서 목록 화면(npba410m01)을 찾지 못했습니다. 포털에서 급여제공계획서 내역 화면을 열고 조회해 주십시오.", alerts: takeAlerts() });
`;

/** 목록의 모든 줄을 읽습니다(번호·적용기간·등급 등. 계획서 내용은 아직 아님). */
export const STEP_PLAN_LOCATE = step(`
  ${FIND_HOST}
  const ds = host.ds_pofPlnppList;
  const cols = ["POF_PLNPP_MGMT_NO", "LTC_MGMT_NO", "LTC_MGMT_NO_SEQ", "LTC_MGMT_NO_PAYMT_SEQ", "UTIL_PLNPP_SEQ_NO", "LTCP_CLSFC_CD", "FNM",
    "ADPT_FR_DT", "ADPT_TO_DT", "PRS_CFR_DT", "LTCO_CFR_DT", "LTC_RCGT_GRADE_NM", "CTR_FR_DT", "CTR_TO_DT", "INDI_INFO_COLCT_AGRE_YN", "INDI_INFO_AGRE_YN", "ADMIN_CHK", "CONN_YN"];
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
 * 목록의 index 번째 줄을 고르고 「출력」 단추를 누릅니다(사람이 줄을 골라 「출력」을 누르는 것과 같음).
 * 고른 줄의 계획서 번호가 expectPlanNo 와 다르면 누르지 않습니다.
 */
export function stepPlanPrint(index: number, expectPlanNo: string): string {
  return step(`
    ${FIND_HOST}
    const ds = host.ds_pofPlnppList;
    if (host.tab_main && host.tab_main.tabindex !== 0) {
      return JSON.stringify({ ok: false, reason: "「급여제공계획서 내역」 탭이 아닙니다(탭 " + host.tab_main.tabindex + "). 내역 탭에서 시작해 주십시오.", alerts: takeAlerts() });
    }
    ds.set_rowposition(${index});
    const got = String(ds.getColumn(ds.rowposition, "POF_PLNPP_MGMT_NO"));
    if (got !== ${JSON.stringify(expectPlanNo)}) {
      return JSON.stringify({ ok: false, reason: "고른 줄이 다릅니다(" + got + ")", alerts: takeAlerts() });
    }
    // 이전 출력 자료를 비워 두어, 새로 채워진 것만 읽도록 합니다.
    try { host.ds_npba50Prn.clearData(); host.ds_npba51Prn.clearData(); } catch (e) {}
    host.btn_plnppPrint_onclick(null, null);
    return JSON.stringify({ ok: true, planNo: got, alerts: takeAlerts() });
  `);
}

/** 출력용으로 채워진 자료를 통째로 읽습니다(서명 그림은 뺍니다). */
export const STEP_PLAN_READ = step(`
  ${FIND_HOST}
  const out = {};
  for (const n of ["ds_npba50Prn", "ds_npba51Prn", "ds_npba55Prn", "ds_npba52Prn", "ds_prnCond"]) {
    const ds = host[n];
    if (!ds) { out[n] = null; continue; }
    const rows = [];
    for (let r = 0; r < ds.getRowCount(); r++) {
      const one = {};
      for (let c = 0; c < ds.getColCount(); c++) {
        const id = ds.getColID(c);
        if (/SIGNG_IMG|_IMG$/.test(id)) continue;
        const v = ds.getColumn(r, id);
        if (v != null && String(v) !== "") one[id] = String(v);
      }
      rows.push(one);
    }
    out[n] = rows;
  }
  return JSON.stringify({ ok: true, data: out, alerts: takeAlerts() });
`);
