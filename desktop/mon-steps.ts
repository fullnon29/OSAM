// 포털 「서비스모니터링」 화면(winnp00000000120)에서 모니터링 내용을 읽는 걸음들.
//
// 가는 길: 포털에서 모니터링 목록 화면을 열고 「조회」까지 해 둡니다(화면 구조 저장 덤프로 확인한 구조).
//   ds_mntrList     모니터링 내역 목록(계획서마다 한 줄: POF_PLNPP_MGMT_NO 계획서 번호, PRS_NM 이름, LTC_MGMT_NO 인정번호, ADPT_FR_DT~ADPT_TO_DT, VLT_DT 평가일 …)
//   ds_mntrDtlList  한 계획서의 모니터링 상세 목록(평가 회차마다 한 줄: MNTR_SEQ_NO, VLT_DT, WRTR_NM, OVR_OPIN_CONTN 종합의견, SSW_OPIN_CFR_YN1~10 체크 …)
//   ds_npba42       열어 둔 모니터링 1건의 머리,  ds_npba43  그 목표 표(DETAIL_GOAL_CONTN 목표, GOAL_ACHV_YN 달성, GOAL_NOT_ACHV_CONTN 원인, LATR_PLN_CONTN 향후계획)
//   탭: tpage1 모니터링 내역 → (줄 더블클릭) tpage2 모니터링 상세 → (줄 더블클릭) tpage3 모니터링 등록(내용)
//
// 읽기만 합니다. 저장·삭제·등록 단추(btn_save, btn_delete, btn_send)는 부르지 않습니다.
// 일지(portal-steps.ts)·계획서(plan-steps.ts)와 같은 방식입니다.

import { HELPERS } from "./portal-steps";

function step(body: string): string {
  return (
    "(() => { try {" +
    HELPERS +
    body +
    " } catch (e) { return JSON.stringify({ ok: false, reason: String(e && e.message || e) }); } })()"
  );
}

/** 목록 자료(ds_mntrList)를 가진 화면(form)을 찾습니다. */
const FIND_HOST = `
  let host = null;
  for (const p of findForms()) {
    const x = resolve(p);
    try { if (x && x.ds_mntrList && x.tab_main) host = x; } catch (e) {}
  }
  if (!host) return JSON.stringify({ ok: false, reason: "모니터링 목록 화면을 찾지 못했습니다. 포털에서 모니터링 내역 화면(서비스모니터링)을 열고 「조회」까지 해 주십시오.", alerts: takeAlerts() });
  const readDs = (ds, limit) => {
    const rows = [];
    if (!ds) return rows;
    for (let r = 0; r < ds.getRowCount() && r < (limit || 200); r++) {
      const one = {};
      for (let c = 0; c < ds.getColCount(); c++) {
        const id = ds.getColID(c);
        if (/SIGNG_IMG|_IMG$/.test(id)) continue;
        const v = ds.getColumn(r, id);
        if (v != null && String(v) !== "") one[id] = String(v);
      }
      rows.push(one);
    }
    return rows;
  };
  const tabNo = () => { try { return host.tab_main.tabindex; } catch (e) { return null; } };
`;

/** 목록의 모든 줄을 읽습니다(계획서 번호·이름·평가일 등). */
export const STEP_MON_LOCATE = step(`
  ${FIND_HOST}
  const ds = host.ds_mntrList;
  const rows = [];
  for (let i = 0; i < ds.getRowCount(); i++) {
    const one = { i: i };
    for (const c of ["POF_PLNPP_MGMT_NO", "LTC_MGMT_NO", "PRS_NM", "ADPT_FR_DT", "ADPT_TO_DT", "VLT_DT", "WRTR", "FLAG", "LTC_RCGT_GRADE_NM", "LTCP_CLSFC_NM", "BDAY", "PRS_CFR_DT"]) {
      try { const v = ds.getColumn(i, c); one[c] = v == null ? "" : String(v); } catch (e) { one[c] = ""; }
    }
    rows.push(one);
  }
  return JSON.stringify({ ok: true, rows: rows, tab: tabNo(), alerts: takeAlerts() });
`);

/**
 * 목록의 index 번째 줄을 고르고 더블클릭과 같게 엽니다(「모니터링 상세」 탭의 목록이 채워짐).
 * 고른 줄의 계획서 번호가 expectPlanNo 와 다르면 열지 않습니다.
 */
export function stepMonOpenList(index: number, expectPlanNo: string): string {
  return step(`
    ${FIND_HOST}
    const ds = host.ds_mntrList;
    ds.set_rowposition(${index});
    const got = String(ds.getColumn(ds.rowposition, "POF_PLNPP_MGMT_NO"));
    if (got !== ${JSON.stringify(expectPlanNo)}) return JSON.stringify({ ok: false, reason: "고른 줄이 다릅니다(" + got + ")", alerts: takeAlerts() });
    try { host.ds_mntrDtlList.clearData(); host.ds_npba42.clearData(); host.ds_npba43.clearData(); } catch (e) {}
    try { if (host.tab_main.tabindex !== 0) host.tab_main.set_tabindex(0); } catch (e) {}
    const t1 = host.tab_main.tpage1.form;
    if (typeof t1.grd_mntrList_oncelldblclick !== "function") return JSON.stringify({ ok: false, reason: "목록 더블클릭 처리 함수를 찾지 못했습니다.", alerts: takeAlerts() });
    t1.grd_mntrList_oncelldblclick(t1.grd_mntrList, { row: ${index}, cell: 0, col: 0, fromobject: t1.grd_mntrList });
    return JSON.stringify({ ok: true, planNo: got, tab: tabNo(), alerts: takeAlerts() });
  `);
}

/** 열린 뒤의 상태: 상세 목록(회차)과 내용 자료의 줄 수, 탭. */
export const STEP_MON_STATE = step(`
  ${FIND_HOST}
  const cnt = (d) => { try { return d ? d.getRowCount() : null; } catch (e) { return null; } };
  return JSON.stringify({ ok: true, tab: tabNo(), dtl: readDs(host.ds_mntrDtlList, 30), n42: cnt(host.ds_npba42), n43: cnt(host.ds_npba43), alerts: takeAlerts() });
`);

/** 「모니터링 내역」 탭(목록)으로 돌아갑니다. 탭을 바꾼 직후에는 포털이 화면을 다시 그릴 시간이 필요합니다. */
export const STEP_MON_TO_LIST_TAB = step(`
  ${FIND_HOST}
  try { if (host.tab_main.tabindex !== 0) host.tab_main.set_tabindex(0); } catch (e) {}
  return JSON.stringify({ ok: true, tab: tabNo(), alerts: takeAlerts() });
`);

/** 「모니터링 상세」 탭(목록)으로 돌아갑니다. 내용 탭(등록)에서는 다음 회차를 열어도 채워지지 않습니다. */
export const STEP_MON_TO_DETAIL_TAB = step(`
  ${FIND_HOST}
  try { if (host.tab_main.tabindex !== 1) host.tab_main.set_tabindex(1); } catch (e) {}
  return JSON.stringify({ ok: true, tab: tabNo(), dtlRows: (function () { try { return host.ds_mntrDtlList.getRowCount(); } catch (e) { return null; } })(), alerts: takeAlerts() });
`);

/** 「모니터링 상세」 탭의 목록 k 번째 줄(평가 회차)을 더블클릭과 같게 엽니다(내용 자료가 채워짐). */
export function stepMonOpenDetail(k: number): string {
  return step(`
    ${FIND_HOST}
    const t2 = host.tab_main.tpage2.form;
    const ds = host.ds_mntrDtlList;
    if (!ds || ds.getRowCount() <= ${k}) return JSON.stringify({ ok: false, reason: "상세 목록에 ${k + 1}번째 줄이 없습니다.", alerts: takeAlerts() });
    ds.set_rowposition(${k});
    try { host.ds_npba42.clearData(); host.ds_npba43.clearData(); } catch (e) {}
    if (typeof t2.grd_mntrList_oncelldblclick !== "function") return JSON.stringify({ ok: false, reason: "상세 더블클릭 처리 함수를 찾지 못했습니다.", alerts: takeAlerts() });
    t2.grd_mntrList_oncelldblclick(t2.grd_mntrDtlList, { row: ${k}, cell: 0, col: 0, fromobject: t2.grd_mntrDtlList });
    return JSON.stringify({ ok: true, tab: tabNo(), alerts: takeAlerts() });
  `);
}

/** 열어 둔 모니터링 1건의 내용(머리·목표 표)을 통째로 읽습니다. */
export const STEP_MON_READ = step(`
  ${FIND_HOST}
  return JSON.stringify({ ok: true, tab: tabNo(), ds_npba42: readDs(host.ds_npba42, 5), ds_npba43: readDs(host.ds_npba43, 60), ds_mntrDtlList: readDs(host.ds_mntrDtlList, 30), alerts: takeAlerts() });
`);
