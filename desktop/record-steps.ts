// 월간 급여제공기록지를 받는 포털 화면 걸음들.
//
// 가는 길: RFID(2018년이후) → 방문요양 → 「급여내용 자료관리」
//          급여제공일을 정하고 「조회」 → 왼쪽 수급자 목록에서 어르신을 고르면
//          그 어르신의 날짜별 급여가 오른쪽에 뜨고, 「급여제공기록지출력」으로 인쇄한다.
//
// 업무수행일지(portal-steps.ts)·RFID(rfid-steps.ts)와 같은 방식입니다. 걸음마다
// 결과를 돌려주고 바깥(record.ts)이 기다렸다가 다음 걸음을 시킵니다.
//
// ── 아직 눈으로 확인하지 못한 것 ─────────────────────────────
// 이 화면의 자료 묶음 이름과 열 이름은 화면 그림으로만 보았습니다. 그래서
// 이름을 적어 두지 않고, 열 이름의 특징(인정관리번호·성명·요양요원·날짜·친족)으로
// 자료 묶음을 찾습니다. 못 찾으면 무엇을 보았는지 그대로 돌려주니,
// 그 내용(또는 「화면 구조 저장」 파일)으로 아래 힌트 목록만 고치면 됩니다.

import { HELPERS } from "./portal-steps";

function step(body: string): string {
  return (
    "(() => { try {" +
    HELPERS +
    body +
    " } catch (e) { return JSON.stringify({ ok: false, reason: String(e && e.message || e) }); } })()"
  );
}

/** 열 이름 힌트. 화면이 다르면 여기만 고칩니다. */
const HINTS = `
  const LTC_HINTS = ["LTC_MGMT_NO", "LTC_MGMT"];
  const NAME_HINTS = ["FNM", "RCPER_NM", "RCPR_NM", "BNF_NM", "USER_NM", "HNM", "NM"];
  const DATE_HINTS = ["LTCP_OFFR_DT", "PROV_YMD", "SVC_YMD", "BNF_PRVD_YMD", "RCPRV_YMD", "PAY_YMD", "PRVD_YMD", "LTCP_FR_DT", "YMD", "_DT"];
  const WORKER_HINTS = ["CHE_NM", "RECU_SFF_NM", "CRGVR_NM", "WKER_NM", "EMPL_NM", "EMPLY_NM", "CARE_NM", "SFF_NM", "CRGVR", "WKER"];
  const KIN_HINTS = ["FMLY", "KIN", "RELT", "FAMILY", "CLAN", "PARNT"];

  const pickColumn = (cols, hints) => {
    for (const hint of hints) {
      const hit = cols.find((c) => c.toUpperCase() === hint);
      if (hit) return hit;
    }
    for (const hint of hints) {
      const hit = cols.find((c) => c.toUpperCase().indexOf(hint) >= 0);
      if (hit) return hit;
    }
    return "";
  };

  const colsOf = (ds) => {
    const out = [];
    for (let c = 0; c < ds.getColCount(); c++) out.push(ds.getColID(c));
    return out;
  };

  // 화면에 있는 모든 자료 묶음.
  const allDatasets = () => {
    const out = [];
    for (const path of findForms()) {
      const f = resolve(path);
      if (!f) continue;
      for (const key in f) {
        try {
          const ds = f[key];
          if (!ds || ds._type_name !== "Dataset") continue;
          out.push({ form: path, name: key, ds: ds, rows: ds.getRowCount ? ds.getRowCount() : 0 });
        } catch (e) {}
      }
    }
    return out;
  };

  const ymd = (raw) => {
    const d = String(raw == null ? "" : raw).replace(/[^0-9]/g, "");
    return d.length >= 8 ? d.slice(0, 4) + "-" + d.slice(4, 6) + "-" + d.slice(6, 8) : String(raw == null ? "" : raw);
  };
`;

/**
 * 수급자 목록 자료와 날짜별 급여 자료를 찾습니다.
 *
 * 수급자 목록: 인정관리번호 열이 있고, 그 값이 줄마다 다른(여러 어르신인) 묶음 중 줄이 가장 많은 것.
 * 날짜별 급여: 날짜 열과 요양요원 열이 있는 묶음 중 줄이 가장 많은 것(조회 전에는 0건일 수 있음).
 */
export const STEP_REC_LOCATE = step(`
  ${HINTS}
  let list = null;
  let detail = null;
  const seen = [];

  for (const it of allDatasets()) {
    const cols = colsOf(it.ds);
    seen.push({ name: it.name, rows: it.rows, cols: cols.slice(0, 40) });
    if (it.rows <= 0) continue;

    const ltcCol = pickColumn(cols, LTC_HINTS);
    const nameCol = pickColumn(cols, NAME_HINTS);
    if (ltcCol && nameCol) {
      const distinct = {};
      for (let i = 0; i < Math.min(it.rows, 400); i++) distinct[String(it.ds.getColumn(i, ltcCol))] = 1;
      const n = Object.keys(distinct).length;
      if (n > 1 && n >= Math.min(it.rows, 400) * 0.9) {
        if (!list || it.rows > list.rows) list = { it: it, ltcCol: ltcCol, nameCol: nameCol };
        continue;
      }
    }
    const dateCol = pickColumn(cols, DATE_HINTS);
    // 요양요원 이름 열: 힌트로 못 찾으면 이름처럼 생긴 열(SFF·WKER·CRGVR·EMPL + NM)을 찾는다.
    // SEC_ 로 시작하는 것은 암호화된 값이라 뺀다.
    const workerCol = pickColumn(cols, WORKER_HINTS)
      || cols.find((c) => /(SFF|WKER|CRGVR|EMPL).*NM|NM.*(SFF|WKER|CRGVR)/i.test(c) && c.indexOf("SEC_") !== 0) || "";
    // 이 화면에서 어르신별 날짜별 급여는 ds_prsSvcList(방문일 LTCP_OFFR_DT · 가족여부 FMLY_YN)이다.
    // 요양요원 열을 못 찾아도 날짜·가족여부는 쓸 수 있으므로 이 자료는 그대로 받아들인다.
    const known = it.name === "ds_prsSvcList";
    if (dateCol && (workerCol || known)) {
      const better = !detail || (known && !detail.known) || (known === detail.known && it.rows > detail.it.rows);
      if (better) detail = { it: it, dateCol: dateCol, workerCol: workerCol, kinCol: pickColumn(cols, KIN_HINTS), ltcCol: pickColumn(cols, LTC_HINTS), known: known, cols: cols };
    }
  }

  if (!list) {
    return JSON.stringify({
      ok: false,
      reason: "수급자 목록 자료를 찾지 못했습니다. 급여내용 자료관리 화면에서 급여제공일을 넣고 「조회」를 눌러 목록이 뜬 상태인지 확인해 주십시오.",
      candidates: seen,
    });
  }
  return JSON.stringify({
    ok: true,
    list: { name: list.it.name, rows: list.it.rows, ltcCol: list.ltcCol, nameCol: list.nameCol },
    detail: detail
      ? { name: detail.it.name, rows: detail.it.rows, dateCol: detail.dateCol, workerCol: detail.workerCol, kinCol: detail.kinCol, ltcCol: detail.ltcCol, cols: detail.cols }
      : null,
    candidates: detail ? undefined : seen,
    alerts: takeAlerts(),
  });
`);

/** 수급자 목록의 i 번째를 고릅니다. 그리드의 셀 클릭 처리기까지 부를지는 고를 수 있습니다. */
export function stepRecPick(listName: string, ltcCol: string, nameCol: string, index: number, viaHandler: boolean): string {
  return step(`
    const holder = formWithDataset(${JSON.stringify(listName)});
    if (!holder) return JSON.stringify({ ok: false, reason: "수급자 목록 자료를 찾지 못했습니다." });
    const ds = holder.ds;
    if (${index} >= ds.getRowCount()) return JSON.stringify({ ok: false, done: true });
    ds.set_rowposition(${index});

    let handler = "";
    if (${viaHandler ? "true" : "false"}) {
      const form = holder.form;
      for (const key in form) {
        try {
          const g = form[key];
          if (!g || g._type_name !== "Grid" || g.binddataset !== ${JSON.stringify(listName)}) continue;
          const fn = form[key + "_oncellclick"];
          if (typeof fn === "function") {
            fn.call(form, g, { row: ${index}, cell: 1, col: 1, celltype: "body", subrow: 0, pivotindex: -1 });
            handler = key + "_oncellclick";
          }
          break;
        } catch (e) {}
      }
    }
    return JSON.stringify({
      ok: true, index: ${index}, total: ds.getRowCount(),
      ltcNo: String(ds.getColumn(${index}, ${JSON.stringify(ltcCol)}) || "").trim(),
      name: String(ds.getColumn(${index}, ${JSON.stringify(nameCol)}) || "").trim(),
      handler: handler, alerts: takeAlerts(),
    });
  `);
}

/** 지금 고른 어르신의 날짜별 급여(날짜·요양요원·친족 여부)를 읽습니다. */
export function stepRecReadDetail(detailName: string, dateCol: string, workerCol: string, kinCol: string, ltcCol: string): string {
  return step(`
    ${HINTS}
    const holder = formWithDataset(${JSON.stringify(detailName)});
    if (!holder) return JSON.stringify({ ok: false, reason: "날짜별 급여 자료를 찾지 못했습니다." });
    const ds = holder.ds;
    const rows = [];
    for (let i = 0; i < ds.getRowCount(); i++) {
      rows.push({
        date: ymd(ds.getColumn(i, ${JSON.stringify(dateCol)})),
        worker: ${workerCol ? `String(ds.getColumn(i, ${JSON.stringify(workerCol)}) || "").trim()` : `""`},
        ltc: ${ltcCol ? `String(ds.getColumn(i, ${JSON.stringify(ltcCol)}) || "").trim()` : `""`},
        kin: ${kinCol ? `String(ds.getColumn(i, ${JSON.stringify(kinCol)}) || "").trim()` : `""`},
      });
    }
    return JSON.stringify({ ok: true, rows: rows, alerts: takeAlerts() });
  `);
}

/** 「급여제공기록지출력」 단추를 누릅니다. */
export const STEP_REC_PRINT = step(`
  for (const label of ["급여제공기록지출력", "급여제공기록지 출력"]) {
    const r = clickByText(label);
    if (r.ok) return JSON.stringify({ ok: true, pressed: label, alerts: takeAlerts() });
  }
  return JSON.stringify({ ok: false, reason: "「급여제공기록지출력」 단추를 찾지 못했습니다.", alerts: takeAlerts() });
`);


/**
 * 수급자 목록의 index 번째 어르신이 화면 어디에 보이는지(창 안 좌표)를 알려 줍니다.
 *
 * 표 안의 칸 id 형식에 기대지 않고, 화면에 글자로 떠 있는 인정관리번호(ltcNo)를 가진 요소를 찾습니다.
 * 인정번호는 어르신마다 다르므로 동명이인이 있어도 헷갈리지 않습니다. 그 요소가 표 밖이거나 안 보이면
 * 표를 스크롤하고 scrolled: true 를 돌려줍니다. 실패하면 무엇을 보았는지(debug)를 함께 돌려줍니다.
 */
export function stepRecCellRect(listName: string, index: number, ltcNo: string): string {
  return step(`
    const holder = formWithDataset(${JSON.stringify(listName)});
    if (!holder) return JSON.stringify({ ok: false, reason: "수급자 목록 자료를 찾지 못했습니다." });
    const ds = holder.ds;
    const want = ${JSON.stringify(ltcNo)};

    // 이 자료를 보여 주는 표(Grid)와 그 화면 위치.
    const norm = (v) => String(v == null ? "" : v).replace(/^@/, "");
    let grid = null;
    let gridPath = "";
    const form = holder.form;
    for (const key in form) {
      // cv_oNowfocus 는 지금 포커스가 있는 표를 가리키는 속성이지 표 이름이 아닙니다. 첫 클릭 뒤에는 이 속성이
      // 먼저 잡혀 표 위치를 못 찾고(gridRect null), 엉뚱한 표의 같은 인정번호를 눌렀습니다(2026-12-03 로그).
      if (key === "cv_oNowfocus") continue;
      try {
        const g = form[key];
        if (g && g._type_name === "Grid" && norm(g.binddataset) === ${JSON.stringify(listName)}) {
          // 화면에 실제 요소가 있는 표만 고릅니다.
          if (!document.getElementById(holder.path + "." + key)) continue;
          grid = g; gridPath = holder.path + "." + key; break;
        }
      } catch (e) {}
    }
    const gridEl = gridPath ? document.getElementById(gridPath) : null;
    const gr = gridEl ? gridEl.getBoundingClientRect() : null;

    // 인정번호 글자를 가진 가장 안쪽 요소들.
    const hits = [];
    document.querySelectorAll("div, span").forEach((el) => {
      try {
        if (el.children.length > 0) return;
        const t = (el.textContent || "").trim();
        if (t !== want) return;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) return;
        hits.push({ el: el, r: r });
      } catch (e) {}
    });

    const vw = window.innerWidth, vh = window.innerHeight;
    const inView = (r) => r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw;
    // 표가 있으면 표 안(머리줄 아래)에 들어와야 실제로 보이는 것입니다.
    const inGrid = (r) => !gr || (r.top >= gr.top + 8 && r.bottom <= gr.bottom + 1 && r.left >= gr.left - 1 && r.right <= gr.right + 1);
    // 표 위치를 못 얻은 때는 같은 인정번호가 다른 표(예: grd_userInfoList)에도 있으므로, 이 목록이 든 화면 안의 것만 봅니다.
    const inHolder = (el) => { let e = el; while (e) { if (e.id && e.id.indexOf(holder.path + ".") === 0) return true; e = e.parentElement; } return false; };
    const good = hits.filter((h) => inView(h.r) && inGrid(h.r) && (gr ? true : inHolder(h.el)));

    const debug = {
      gridFound: !!grid, gridPath: gridPath.slice(-50), gridRect: gr ? [Math.round(gr.left), Math.round(gr.top), Math.round(gr.width), Math.round(gr.height)] : null,
      viewport: [vw, vh], textHits: hits.length,
      hitRects: hits.slice(0, 3).map((h) => [Math.round(h.r.left), Math.round(h.r.top), Math.round(h.r.width), Math.round(h.r.height)]),
      hitIds: hits.slice(0, 2).map((h) => { let e = h.el; while (e && !e.id) e = e.parentElement; return e ? e.id.slice(-60) : ""; }),
      rowsInDom: document.querySelectorAll("[id*='.body.gridrow_']").length,
    };

    if (!good.length) {
      // 화면에 없으면 그 줄이 위쪽에 오도록 스크롤합니다.
      let rowH = 0;
      if (hits.length) rowH = hits[0].r.height;
      if (!rowH) {
        const any = document.querySelector("[id*='.body.gridrow_'][id*='.cell_']");
        if (any) rowH = any.getBoundingClientRect().height;
      }
      if (!rowH) rowH = 30;
      let scrolled = false;
      if (grid) {
        try {
          const vs = grid.vscrollbar;
          if (vs && typeof vs.set_pos === "function") { vs.set_pos(Math.max(0, ${index} * rowH - rowH * 2)); scrolled = true; }
        } catch (e) {}
        if (!scrolled) {
          try { if (typeof grid.set_vscrollpos === "function") { grid.set_vscrollpos(Math.max(0, ${index} * rowH - rowH * 2)); scrolled = true; } } catch (e) {}
        }
      }
      return JSON.stringify({
        ok: false, scrolled: scrolled, debug: debug,
        reason: hits.length
          ? (scrolled ? "인정번호는 있으나 표 밖이라 스크롤했습니다." : "인정번호는 있으나 표 밖이고 스크롤할 수 없습니다.")
          : "화면에서 이 어르신의 인정번호 글자를 찾지 못했습니다.",
      });
    }

    const t = good[0];
    // 프레임 안 좌표를 창 좌표로 바꿉니다(iframe 안에 있을 때).
    let x = t.r.left + t.r.width / 2;
    let y = t.r.top + t.r.height / 2;
    try {
      let w = window;
      while (w !== w.top && w.frameElement) {
        const fr = w.frameElement.getBoundingClientRect();
        x += fr.left; y += fr.top; w = w.parent;
      }
    } catch (e) {}
    return JSON.stringify({ ok: true, x: x, y: y, debug: debug, alerts: takeAlerts() });
  `);
}
