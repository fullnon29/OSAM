// RFID 전송내역 화면을 한 걸음씩 움직이는 코드.
//
// 가는 길: 포털 상단 [RFID] → [전송내역] → [요양요원-전송내역]
//          급여제공일을 정하고 「조회」 → 줄마다 「확인 수정」 → 항목 고치고 「저장」
//
// 업무수행일지 쪽(portal-steps.ts)과 같은 방식입니다. 한 번에 다 하는 큰
// 스크립트로 만들면 어디서 어긋났는지 알 수 없으므로, 걸음마다 결과를
// 돌려주고 바깥(rfid.ts)에서 기다렸다가 다음 걸음을 시킵니다.
//
// 단추와 항목은 id 가 아니라 적힌 글자로 찾습니다. id 는 화면 개편 때 잘
// 바뀌지만 "조회"·"목욕도움" 같은 글자는 잘 바뀌지 않기 때문입니다.
//
// ── 처음 쓰실 때 ────────────────────────────────────────────
// 이 화면의 실제 구조(자료 묶음 이름·항목 이름)는 아직 눈으로 확인하지
// 못했습니다. 그래서 먼저 「RFID 화면 살펴보기」로 무엇이 있는지 뽑아
// 보시고, 이름이 다르면 rfid-plan.ts 의 ITEM_TARGETS 와 아래 후보 목록만
// 고치면 됩니다. 억지로 맞히려 들지 않고, 못 찾으면 못 찾았다고 말합니다.

import { HELPERS } from "./portal-steps";

/** RFID 화면에서만 쓰는 도우미. 위의 공통 도우미 뒤에 붙습니다. */
const RFID_HELPERS = `
  // 화면에 놓인 구성요소를 종류별로 훑습니다.
  const componentsOfType = (types) => {
    const out = [];
    document.querySelectorAll("[id]").forEach((el) => {
      const id = el.id;
      if (!id || id.indexOf("mainframe") !== 0) return;
      const c = resolve(id);
      if (!c) return;
      const t = c._type_name || "";
      if (types.indexOf(t) < 0) return;
      out.push({ path: id, comp: c, type: t });
    });
    return out;
  };

  // 체크 칸에 붙은 이름. 대개 체크 칸이 스스로 글자를 지니고 있습니다.
  // 없으면 바로 곁의 글자칸에서 가져옵니다.
  const labelOf = (c) => {
    try {
      if (typeof c.text === "string" && c.text.trim()) return c.text.trim();
    } catch (e) {}
    try {
      const box = c.getOffsetBounds ? c.getOffsetBounds() : null;
      if (!box) return "";
      let best = "";
      let bestGap = 200;
      for (const s of componentsOfType(["Static"])) {
        const sb = s.comp.getOffsetBounds ? s.comp.getOffsetBounds() : null;
        if (!sb || typeof s.comp.text !== "string" || !s.comp.text.trim()) continue;
        // 같은 줄에서 왼쪽에 붙어 있는 글자를 이름으로 봅니다.
        if (Math.abs(sb.top - box.top) > 12) continue;
        const gap = box.left - (sb.left + sb.width);
        if (gap < -4 || gap > bestGap) continue;
        bestGap = gap;
        best = s.comp.text.trim();
      }
      return best;
    } catch (e) { return ""; }
  };

  const squash = (s) => String(s == null ? "" : s).replace(/[\\s()·・]/g, "");

  // 화면의 체크 칸을 { 이름: {comp, value} } 로 모읍니다.
  // 같은 이름이 둘이면 나중 것(나중에 열린 창)을 씁니다.
  const checkboxMap = () => {
    const map = {};
    for (const item of componentsOfType(["CheckBox"])) {
      if (item.comp.visible === false) continue;
      const name = labelOf(item.comp);
      if (!name) continue;
      let on = false;
      let raw = undefined;
      let tv = undefined;
      let fv = undefined;
      let bindVal = undefined;
      let domOn = undefined;
      try {
        raw = item.comp.value;
        tv = item.comp.truevalue;
        fv = item.comp.falsevalue;
        const c = item.comp;

        // 1) 데이터셋 바인딩에서 실제 값을 읽습니다
        const bindDs = c.binddataset || (c.parent && c.parent.binddataset) || "";
        if (bindDs) {
          try {
            const be = c.getBindExpression ? c.getBindExpression("value") : null;
            if (be) {
              const colName = String(be).replace(/^bind:/, "");
              const parts = item.path.split(".");
              for (let i = parts.length - 1; i >= 0; i--) {
                const formPath = parts.slice(0, i).join(".");
                const fm = resolve(formPath);
                if (!fm) continue;
                const ds = fm[bindDs];
                if (ds && ds._type_name === "Dataset" && typeof ds.getColumn === "function") {
                  const pos = ds.rowposition >= 0 ? ds.rowposition : 0;
                  bindVal = ds.getColumn(pos, colName);
                  break;
                }
              }
            }
          } catch (e) {}
        }

        // 2) DOM 요소에서 시각적 체크 상태를 탐지합니다
        try {
          const el = document.getElementById(item.path);
          if (el) {
            const allCls = [el.className || ""];
            const kids = el.querySelectorAll("*");
            for (var ci = 0; ci < kids.length; ci++) allCls.push(kids[ci].className || "");
            var joined = allCls.join(" ");
            if (/pushed|_true|_on_|selected|check_Y/i.test(joined)) domOn = true;
            else if (/normal|_false|_off_|check_N/i.test(joined)) domOn = false;
          }
        } catch (e) {}

        // 3) Nexacro 내부 pseudo 속성 확인
        try {
          var pseudo = c._pseudo || c.currentpseudo || "";
          if (/push/i.test(pseudo)) domOn = true;
        } catch (e) {}

        const effectiveVal = bindVal !== undefined ? bindVal : raw;
        if (tv !== undefined && tv !== null) {
          on = (String(effectiveVal) === String(tv));
        } else {
          on = effectiveVal === true || effectiveVal === "1" || effectiveVal === 1 || effectiveVal === "Y";
        }

        // comp.value가 falsevalue인데 DOM에서 체크 상태가 감지되면 DOM을 신뢰합니다
        if (!on && domOn === true) on = true;
      } catch (e) {}
      map[squash(name)] = { path: item.path, comp: item.comp, label: name, on: on, raw: raw, truevalue: tv, falsevalue: fv, bindVal: bindVal, domOn: domOn };
    }
    return map;
  };
`;

/** 걸음 하나를 감싸는 껍데기. 되풀이되는 부분을 줄입니다. */
function step(body: string): string {
  return (
    "(() => { try {" +
    HELPERS +
    RFID_HELPERS +
    body +
    " } catch (e) { return JSON.stringify({ ok: false, reason: String(e && e.message || e) }); } })()"
  );
}

/* ── 살펴보기 ──────────────────────────────────────────────── */

/**
 * 이 화면에 무엇이 있는지 뽑습니다.
 *
 * 자동화를 맞추려면 자료 묶음 이름과 항목 이름을 알아야 하는데, 화면에는
 * 어르신 성함과 인정번호가 함께 떠 있습니다. 값은 남기지 않고 '무엇이
 * 있는지'만 담습니다.
 */
export const STEP_RFID_PROBE = step(`
  const redact = (s) => {
    const t = String(s == null ? "" : s).trim();
    if (!t) return "";
    if (/L?\\d{10,}/.test(t)) return "《번호" + t.length + "》";
    if (/^[가-힣]{2,4}$/.test(t)) return "《이름》";
    if (/^\\d{4}[-.]?\\d{2}[-.]?\\d{2}$/.test(t)) return "《날짜》";
    return t.length > 20 ? "《글자" + t.length + "》" : t;
  };

  const datasets = [];
  for (const path of findForms()) {
    const f = resolve(path);
    if (!f) continue;
    for (const key in f) {
      try {
        const v = f[key];
        if (!v || v._type_name !== "Dataset") continue;
        const cols = [];
        const n = v.getColCount ? v.getColCount() : 0;
        for (let c = 0; c < n; c++) cols.push(v.getColID(c));
        const rows = v.getRowCount ? v.getRowCount() : -1;
        const first = {};
        if (rows > 0) for (const col of cols) first[col] = redact(v.getColumn(0, col));
        datasets.push({ form: path, name: key, rows: rows, cols: cols, firstRow: first });
      } catch (e) {}
    }
  }

  const boxes = [];
  for (const item of componentsOfType(["CheckBox"])) {
    boxes.push({
      path: item.path,
      label: labelOf(item.comp),
      on: item.comp.value === true || item.comp.value === "1",
      hidden: item.comp.visible === false,
    });
  }

  const grids = [];
  for (const g of componentsOfType(["Grid"])) {
    const info = {
      path: g.path, binddataset: g.comp.binddataset || "", hidden: g.comp.visible === false,
      handlers: [], headCells: [], bodyCells: [],
    };
    // 그리드가 속한 폼에서 이벤트 처리기를 찾습니다
    const gName = g.comp.name || "";
    const parts = g.path.split(".");
    const formPath = parts.slice(0, -1).join(".");
    const gForm = resolve(formPath);
    if (gForm) {
      for (const key in gForm) {
        if (key.indexOf(gName) === 0 && typeof gForm[key] === "function" && /click|dblclick|changed/i.test(key)) {
          info.handlers.push(key);
        }
      }
    }
    // 그리드의 셀 구조를 뽑습니다
    try {
      const hCount = g.comp.getCellCount ? g.comp.getCellCount("head") : 0;
      for (let c = 0; c < hCount; c++) {
        try {
          info.headCells.push({
            idx: c,
            text: String(g.comp.getCellProperty("head", c, "text") || ""),
            col: String(g.comp.getCellProperty("head", c, "col") || ""),
          });
        } catch (e2) {}
      }
      const bCount = g.comp.getCellCount ? g.comp.getCellCount("body") : 0;
      for (let c = 0; c < bCount; c++) {
        try {
          const dt = String(g.comp.getCellProperty("body", c, "displaytype") || "");
          const et = String(g.comp.getCellProperty("body", c, "edittype") || "");
          const bt = String(g.comp.getCellProperty("body", c, "text") || "");
          if (dt || et || /확인|수정|특정|PCLR|button/i.test(bt)) {
            info.bodyCells.push({ idx: c, text: bt, displaytype: dt, edittype: et });
          }
        } catch (e2) {}
      }
    } catch (e) {}
    grids.push(info);
  }

  const inputs = componentsOfType(["Calendar", "MaskEdit", "Edit", "Combo", "Spin"]).map((i) => ({
    path: i.path, type: i.type, name: i.comp.name || "", value: redact(i.comp.value),
    hidden: i.comp.visible === false,
  }));

  const labels = [];
  for (const b of componentsOfType(["Button", "Static"])) {
    if (b.comp.visible === false) continue;
    if (typeof b.comp.text !== "string" || !b.comp.text.trim()) continue;
    labels.push({ path: b.path, type: b.type, text: b.comp.text.trim() });
  }

  return JSON.stringify({
    ok: true, url: location.href, forms: findForms(),
    datasets: datasets, checkboxes: boxes, grids: grids, inputs: inputs, labels: labels,
    alerts: takeAlerts(),
  });
`);

/* ── 조회 ──────────────────────────────────────────────────── */

/**
 * 급여제공일을 정하고 「조회」를 누릅니다.
 *
 * 날짜칸은 대개 Calendar 입니다. 시작·종료 두 칸이면 앞뒤로 넣고,
 * 한 칸뿐이면 시작일만 넣습니다(그 화면은 하루씩만 조회되는 것입니다).
 *
 * @param from YYYYMMDD
 * @param to   YYYYMMDD
 */
export function stepSearch(from: string, to: string): string {
  return step(`
    const from = ${JSON.stringify(from)};
    const to = ${JSON.stringify(to)};

    const dates = componentsOfType(["Calendar"]).filter((c) => c.comp.visible !== false);
    if (!dates.length) {
      return JSON.stringify({
        ok: false,
        reason: "급여제공일을 넣을 날짜칸(Calendar)을 찾지 못했습니다. RFID → 전송내역 → 요양요원-전송내역 화면이 열려 있는지 확인해 주십시오.",
        inputs: componentsOfType(["MaskEdit", "Edit"]).map((i) => i.comp.name || i.path),
      });
    }

    const filled = [];
    const put = (c, value) => {
      try {
        if (c.set_value) c.set_value(value); else c.value = value;
        // 화면이 값을 자료 묶음에 옮겨 담도록 알려 줍니다. 이것을 빠뜨리면
        // 눈에는 바뀌어 보여도 조회는 옛 날짜로 나갑니다.
        if (typeof c.updateToDataset === "function") c.updateToDataset();
        filled.push({ path: c.name || "", value: value });
        return true;
      } catch (e) { return false; }
    };

    if (dates.length >= 2) {
      put(dates[0].comp, from);
      put(dates[1].comp, to);
    } else {
      put(dates[0].comp, from);
    }

    if (!filled.length) return JSON.stringify({ ok: false, reason: "날짜칸에 값을 넣지 못했습니다." });

    const clicked = clickByText("조회");
    return JSON.stringify({
      ok: clicked.ok, reason: clicked.reason,
      filled: filled, dateFields: dates.length, alerts: takeAlerts(),
    });
  `);
}

/**
 * 조회 결과 목록을 읽습니다.
 *
 * 자료 묶음 이름을 미리 적어 두지 않았습니다. 대신 '성함·날짜처럼 보이는
 * 열을 지닌, 줄이 가장 많은 묶음'을 목록으로 봅니다. 화면이 조금 바뀌어도
 * 따라갈 수 있고, 못 찾으면 무엇을 보았는지 그대로 돌려줍니다.
 */
export const STEP_RFID_LIST = step(`
  const NAME_HINTS = ["FNM", "RCPER_NM", "RCPR_NM", "SUGUP_NM", "BNF_NM", "USER_NM", "HNM", "NM"];
  const DATE_HINTS = ["LTCP_FR_DT", "RCPRV_YMD", "PAY_YMD", "PROV_YMD", "SVC_YMD", "BNF_PRVD_YMD", "VLT_DT", "RFID_DT", "INPT_DT", "YMD"];
  const WORKER_HINTS = ["RECU_SFF_NM", "CRGVR_NM", "WKER_NM", "EMPL_NM", "EMPLY_NM", "CARE_NM", "CRGVR_FNM"];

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

  const KNOWN = ["ds_rfidServiceList", "ds_autoRfidServiceList"];

  let best = null;
  const seen = [];
  const emptyKnown = [];

  for (const path of findForms()) {
    const f = resolve(path);
    if (!f) continue;
    for (const wantName of KNOWN) {
      try {
        const ds = f[wantName];
        if (!ds || ds._type_name !== "Dataset") continue;
        const rows = ds.getRowCount ? ds.getRowCount() : 0;
        if (rows <= 0) { emptyKnown.push({ name: wantName, form: path }); continue; }
        const cols = [];
        for (let c = 0; c < ds.getColCount(); c++) cols.push(ds.getColID(c));
        const nameCol = pickColumn(cols, NAME_HINTS);
        const dateCol = pickColumn(cols, DATE_HINTS);
        if (!best || rows > best.rows) {
          best = { form: path, ds: ds, key: wantName, rows: rows, cols: cols,
                   nameCol: nameCol, dateCol: dateCol,
                   workerCol: pickColumn(cols, WORKER_HINTS) };
        }
      } catch (e) {}
    }
  }

  if (!best) {
    for (const path of findForms()) {
      const f = resolve(path);
      if (!f) continue;
      for (const key in f) {
        try {
          const ds = f[key];
          if (!ds || ds._type_name !== "Dataset") continue;
          const rows = ds.getRowCount ? ds.getRowCount() : 0;
          if (rows <= 0) continue;
          const cols = [];
          for (let c = 0; c < ds.getColCount(); c++) cols.push(ds.getColID(c));
          const nameCol = pickColumn(cols, NAME_HINTS);
          const dateCol = pickColumn(cols, DATE_HINTS);
          seen.push({ name: key, rows: rows, nameCol: nameCol, dateCol: dateCol });
          if (!nameCol || !dateCol) continue;
          if (/rfid|service/i.test(key) && (!best || rows > best.rows)) {
            best = { form: path, ds: ds, key: key, rows: rows, cols: cols,
                     nameCol: nameCol, dateCol: dateCol,
                     workerCol: pickColumn(cols, WORKER_HINTS) };
          }
        } catch (e) {}
      }
    }
  }

  if (!best) {
    const reason = emptyKnown.length > 0
      ? "데이터셋 " + emptyKnown.map(function(e){return e.name}).join(", ") + " 이(가) 있지만 조회 결과가 0건입니다. 조회 날짜를 확인하고 다시 조회해 주십시오."
      : "전송내역 목록을 찾지 못했습니다. RFID 전송내역 화면을 열고 조회 버튼을 눌러 주십시오.";
    return JSON.stringify({
      ok: false,
      reason: reason,
      candidates: seen,
      emptyKnown: emptyKnown,
    });
  }

  const rows = [];
  for (let i = 0; i < best.rows; i++) {
    const raw = String(best.ds.getColumn(i, best.dateCol) || "");
    const digits = raw.replace(/[^0-9]/g, "");
    const date = digits.length >= 8
      ? digits.slice(0, 4) + "-" + digits.slice(4, 6) + "-" + digits.slice(6, 8)
      : raw;
    // 항목별 제공시간(분). 시간배분 점검에 씁니다. 열이 없거나 비어 있으면 null.
    const num = (col) => {
      if (best.cols.indexOf(col) < 0) return null;
      const v = best.ds.getColumn(i, col);
      if (v === null || v === undefined || String(v).trim() === "") return null;
      const n = Number(String(v).replace(/[^0-9.]/g, ""));
      return isNaN(n) ? null : n;
    };
    const tm = [];
    for (let t = 1; t <= 8; t++) tm.push(num("LTCP_ITEM_OFFR_TM" + t));
    rows.push({
      i: i,
      name: String(best.ds.getColumn(i, best.nameCol) || "").trim(),
      date: date,
      worker: best.workerCol ? String(best.ds.getColumn(i, best.workerCol) || "").trim() : "",
      tm: tm,
      tot: num("LTCP_OFFR_TOT_TMN"),
      grade: best.cols.indexOf("LTC_RCGT_GRADE_CD") >= 0 ? String(best.ds.getColumn(i, "LTC_RCGT_GRADE_CD") || "").trim() : "",
      gradeNm: best.cols.indexOf("LTCP_CLSFC_CD_NM") >= 0 ? String(best.ds.getColumn(i, "LTCP_CLSFC_CD_NM") || "").trim() : "",
      fr: best.cols.indexOf("LTCP_FR_DTHMS") >= 0 ? String(best.ds.getColumn(i, "LTCP_FR_DTHMS") || "") : "",
      to: best.cols.indexOf("LTCP_TO_DTHMS") >= 0 ? String(best.ds.getColumn(i, "LTCP_TO_DTHMS") || "") : "",
    });
  }

  return JSON.stringify({
    ok: true, dataset: best.key, form: best.form, cols: best.cols,
    used: { name: best.nameCol, date: best.dateCol, worker: best.workerCol },
    rows: rows, alerts: takeAlerts(),
  });
`);

/* ── 상세 창 ───────────────────────────────────────────────── */

/** 목록 i 번째 줄의 「확인.수정」 셀을 눌러 상세 팝업을 엽니다. */
export function stepOpenDetail(datasetName: string, index: number): string {
  return step(`
    // 같은 이름의 자료가 화면 여러 곳에 있을 수 있습니다(팝업이 닫히는 중이거나 목록이 다시 불러와지는 중).
    // 첫 번째로 보이는 것을 쓰면 줄 수가 모자란 쪽을 잡아 "목록이 N줄뿐"으로 실패하므로(2026-10-19: 912줄 목록인데
    // 244번에서 멈춤), 목록 표(Grid)가 붙어 있는 것 가운데 줄 수가 가장 많은 것을 고릅니다.
    const wantName = ${JSON.stringify(datasetName)};
    const candidates = [];
    let holder = null;
    for (const path of findForms()) {
      const f = resolve(path);
      if (!f) continue;
      try {
        const d = f[wantName];
        if (!d || d._type_name !== "Dataset") continue;
        const n = d.getRowCount ? d.getRowCount() : 0;
        let hasGrid = false;
        for (const key in f) {
          try {
            const g = f[key];
            if (g && g._type_name === "Grid" && String(g.binddataset || "").replace(/^@/, "") === wantName) { hasGrid = true; break; }
          } catch (e) {}
        }
        candidates.push({ form: path.slice(-48), rows: n, grid: hasGrid });
        if (!holder || (hasGrid && !holder.hasGrid) || (hasGrid === holder.hasGrid && n > holder.rows)) {
          holder = { path: path, form: f, ds: d, rows: n, hasGrid: hasGrid };
        }
      } catch (e) {}
    }
    if (!holder) return JSON.stringify({ ok: false, reason: "목록 자료(${datasetName})를 찾지 못했습니다." });
    const ds = holder.ds;
    if (${index} >= ds.getRowCount()) {
      return JSON.stringify({ ok: false, done: true, rows: ds.getRowCount(), candidates: candidates });
    }

    ds.set_rowposition(${index});

    // 업무수행일지 도구와 같은 방식: 그리드의 셀 클릭 처리기를 직접 부릅니다.
    // "확인.수정"은 그리드 안에 그려진 셀이라 clickByText 로는 잡히지 않고,
    // 독립 "수정" 버튼(btn_mod)을 잘못 누르게 됩니다.
    const form = holder.form;
    let grid = null;
    let gridName = "";
    for (const key in form) {
      try {
        const c = form[key];
        if (c && c._type_name === "Grid" && c.binddataset === ${JSON.stringify(datasetName)}) {
          grid = c;
          gridName = key;
          break;
        }
      } catch (e) {}
    }

    if (grid) {
      // body 셀에서 buttoncontrol 타입의 "확인∙수정" 셀을 찾습니다 (idx 14)
      let targetCell = -1;
      try {
        const bCount = grid.getCellCount ? grid.getCellCount("body") : 0;
        for (let c = 0; c < bCount; c++) {
          try {
            const bt = String(grid.getCellProperty("body", c, "text") || "");
            const dt = String(grid.getCellProperty("body", c, "displaytype") || "");
            if (dt === "buttoncontrol" && /확인|수정/.test(bt)) {
              targetCell = c;
              break;
            }
          } catch (e2) {}
        }
      } catch (e) {}

      // 핸들러 소스에서 확인한 팝업 함수: fn_openSpecDetailModPop (col==14)
      ds.set_rowposition(${index});
      form.fv_preRow = ${index};
      form.setPosition = ${index};

      // 기존 팝업이 열려 있으면 먼저 닫습니다
      try {
        const popIds = ["npfc624p21","npfc624p09","npfc624p10","npfc624p11","npfc624p12"];
        for (const pid of popIds) {
          document.querySelectorAll("[id*='" + pid + "']").forEach(function(el) {
            if (el.id && el.id.endsWith("." + pid)) {
              try { var fr = resolve(el.id); if (fr && typeof fr.close === "function") fr.close(); } catch(e2){}
            }
          });
        }
      } catch (e) {}

      // fn_openSpecDetailModPop 을 직접 호출합니다
      if (typeof form.fn_openSpecDetailModPop === "function") {
        try {
          form.fn_openSpecDetailModPop(grid, {
            row: ${index}, cell: targetCell >= 0 ? targetCell : 14, col: 14,
            celltype: "body", subrow: 0, pivotindex: -1,
          });
          return JSON.stringify({ ok: true, pressed: "fn_openSpecDetailModPop", cell: targetCell, index: ${index}, alerts: takeAlerts() });
        } catch (e) {
          // 소스 코드를 읽어서 왜 실패했는지 파악
          const fnSrc = String(form.fn_openSpecDetailModPop).slice(0, 2000);
          return JSON.stringify({
            ok: false, reason: "fn_openSpecDetailModPop 호출 실패: " + (e && e.message || e),
            fnSrc: fnSrc,
          });
        }
      }

      // fn_openSpecDetailModPop 이 없으면 다른 팝업 함수를 찾습니다
      const popupFuncs = [];
      for (const key in form) {
        if (typeof form[key] === "function" && /open.*pop|popup|detail|spec/i.test(key)) {
          popupFuncs.push(key);
        }
      }
      return JSON.stringify({
        ok: false,
        reason: "fn_openSpecDetailModPop 함수를 찾지 못했습니다.",
        gridName: gridName, popupFuncs: popupFuncs,
      });
    }

    return JSON.stringify({
      ok: false,
      reason: "ds_rfidServiceList 에 연결된 그리드를 찾지 못했습니다.",
    });
  `);
}

/**
 * 상세 창에서 항목과 비고를 읽습니다.
 *
 * 창은 곧바로 뜨지만 내용은 서버에서 따로 받아 옵니다. 채워지기 전에
 * 읽으면 전부 꺼져 있는 것으로 보여, 멀쩡한 기록을 고치려 들게 됩니다.
 * 그래서 '몇 개나 보이는지'를 함께 돌려주어 바깥에서 기다릴 수 있게 합니다.
 */
export function stepReadDetail(expected: string[]): string {
  return step(`
    const want = ${JSON.stringify(expected)};
    const map = checkboxMap();
    const checked = {};
    const found = [];
    const missing = [];
    for (const label of want) {
      const hit = map[squash(label)];
      if (hit) { checked[label] = hit.on; found.push(label); }
      else missing.push(label);
    }

    // 비고칸은 여러 줄 입력칸(TextArea)이거나 한 줄 입력칸(Edit)입니다.
    let note = "";
    let notePath = "";
    for (const item of componentsOfType(["TextArea", "Edit"])) {
      if (item.comp.visible === false) continue;
      const name = String(item.comp.name || "");
      const label = labelOf(item.comp);
      if (!/pclrComtContn|비고|특이|기타/.test(name + " " + label)) continue;
      note = String(item.comp.value == null ? "" : item.comp.value);
      notePath = item.path;
      break;
    }

    // 데이터 로드 여부
    const vals = Object.keys(map).map((k) => map[k].raw);
    const loaded = vals.length > 0 && vals.some((v) => v != null && v !== "");

    // comp.value가 전부 falsevalue(기본값)인지 확인 — 데이터가 아직 안 온 상태일 수 있음
    const allFalse = found.length > 0 && found.every((label) => !checked[label]);

    // 진단: 모든 CheckBox를 숨김/라벨 무관하게 열거합니다
    const allBoxes = [];
    for (const item of componentsOfType(["CheckBox"])) {
      const c = item.comp;
      let bindInfo = null;
      try {
        const bds = c.binddataset || (c.parent && c.parent.binddataset) || "";
        const be = c.getBindExpression ? c.getBindExpression("value") : null;
        bindInfo = { binddataset: bds, bindExpr: be };
      } catch (e) {}
      let domInfo = null;
      try {
        var el = document.getElementById(item.path);
        if (el) {
          var kidCls = [];
          var kids = el.querySelectorAll("*");
          for (var ci = 0; ci < Math.min(kids.length, 5); ci++) kidCls.push(kids[ci].className || "");
          domInfo = { className: el.className || "", childClasses: kidCls, pseudo: c._pseudo || c.currentpseudo || "" };
        }
      } catch (e) {}
      allBoxes.push({
        path: item.path,
        name: c.name || "",
        label: labelOf(c),
        value: c.value,
        truevalue: c.truevalue,
        falsevalue: c.falsevalue,
        visible: c.visible,
        enable: c.enable,
        bind: bindInfo,
        dom: domInfo,
      });
    }

    const rawBoxes = {};
    for (const k in map) rawBoxes[k] = { label: map[k].label, on: map[k].on, raw: map[k].raw, truevalue: map[k].truevalue, bindVal: map[k].bindVal, domOn: map[k].domOn, path: map[k].path };

    // 진단(읽기만): 분 입력칸(신체활동지원·정서지원 등)의 이름과 값.
    // 시간 칸을 고치는 기능을 만들 때 칸 이름을 알아야 해서 남겨 둡니다.
    const leftLabelOf = (c) => {
      try {
        const box = c.getOffsetBounds ? c.getOffsetBounds() : null;
        if (!box) return "";
        let best = "", bestRight = -1e9;
        for (const st of componentsOfType(["Static"])) {
          const sb = st.comp.getOffsetBounds ? st.comp.getOffsetBounds() : null;
          if (!sb || typeof st.comp.text !== "string" || !st.comp.text.trim()) continue;
          if (Math.abs(sb.top - box.top) > 14) continue;
          const right = sb.left + sb.width;
          if (right > box.left + 4) continue;
          if (right > bestRight) { bestRight = right; best = st.comp.text.trim(); }
        }
        return best;
      } catch (e) { return ""; }
    };
    const rawInputs = [];
    for (const item of componentsOfType(["Edit", "MaskEdit", "Spin", "TextArea"])) {
      if (item.path.indexOf("npfc624p") < 0) continue;
      const c = item.comp;
      rawInputs.push({
        path: item.path, name: String(c.name || ""), type: item.type,
        value: c.value == null ? "" : String(c.value),
        label: leftLabelOf(c), visible: c.visible !== false, enable: c.enable !== false,
      });
    }

    // 분 입력칸(msk_ltcItemOffrTm1~6)의 지금 값. 순서: 신체·인지자극·가사·정서·함께하기·인지행동변화.
    // 시간 칸을 고칠 때 점검 뒤에 바뀌지 않았는지 보는 데 씁니다.
    const minutes = [];
    for (let t = 1; t <= 6; t++) {
      let mv = null;
      for (const item of componentsOfType(["Edit", "MaskEdit"])) {
        if (item.path.indexOf("npfc624p") < 0) continue;
        if (String(item.comp.name || "") !== "msk_ltcItemOffrTm" + t) continue;
        const n = Number(String(item.comp.value == null ? "" : item.comp.value).replace(/[^0-9]/g, ""));
        mv = isNaN(n) ? null : n;
      }
      minutes.push(mv);
    }

    // 팝업 위쪽에 "(총시간 : 180분)" 으로 보이는 실제 총시간. 목록의 '총시간'은 항목 합계일 뿐이라 이 값이 기준입니다.
    let popupTotal = null;
    for (const st of componentsOfType(["Static"])) {
      if (st.path.indexOf("npfc624p") < 0) continue;
      const tx = typeof st.comp.text === "string" ? st.comp.text : "";
      const m = /총시간[^0-9]*([0-9]+)/.exec(tx);
      if (m) popupTotal = Number(m[1]);
    }

    return JSON.stringify({
      ok: found.length > 0 && loaded,
      popupTotal: popupTotal,
      minutes: minutes,
      rawInputs: rawInputs,
      allFalse: allFalse,
      reason: found.length
        ? (loaded ? undefined : "항목은 찾았으나 데이터가 아직 로드되지 않았습니다.")
        : "상세 창에서 급여 항목을 하나도 찾지 못했습니다.",
      checked: checked, found: found.length, missing: missing, loaded: loaded,
      totalBoxes: Object.keys(map).length,
      totalRawBoxes: allBoxes.length,
      seen: Object.keys(map).slice(0, 40),
      rawBoxes: rawBoxes,
      allBoxes: allBoxes,
      note: note, notePath: notePath, alerts: takeAlerts(),
    });
  `);
}

/**
 * 상세 창의 항목을 고칩니다. 저장은 하지 않습니다.
 *
 * 저장을 따로 둔 것은, 고치다 하나라도 어긋나면 저장하지 않고 물러나기
 * 위해서입니다. 반쯤 고친 기록을 남기는 것이 가장 나쁩니다.
 */
export function stepApplyDetail(
  sets: { label: string; to: boolean }[],
  noteAppend?: string,
  times?: number[],
  noteReplace?: { from: string; to: string }
): string {
  return step(`
    const sets = ${JSON.stringify(sets)};
    const noteAppend = ${JSON.stringify(noteAppend ?? "")};
    const times = ${JSON.stringify(times ?? null)};
    const noteReplace = ${JSON.stringify(noteReplace ?? null)};
    const map = checkboxMap();

    const done = [];
    const failed = [];
    for (const s of sets) {
      const hit = map[squash(s.label)];
      if (!hit) { failed.push({ label: s.label, reason: "항목을 찾지 못했습니다." }); continue; }
      try {
        const tv = hit.comp.truevalue;
        const fv = hit.comp.falsevalue;
        const setVal = (tv !== undefined && tv !== null)
          ? (s.to ? tv : (fv !== undefined && fv !== null ? fv : ""))
          : s.to;
        if (hit.comp.set_value) hit.comp.set_value(setVal); else hit.comp.value = setVal;
        if (typeof hit.comp.updateToDataset === "function") hit.comp.updateToDataset();
        // 정말 바뀌었는지 되읽습니다.
        const cur = hit.comp.value;
        const now = (tv !== undefined && tv !== null) ? (String(cur) === String(tv)) : (cur === true || cur === "1" || cur === 1);
        if (now !== s.to) { failed.push({ label: s.label, reason: "값이 바뀌지 않았습니다. (설정: " + setVal + ", 현재: " + cur + ")" }); continue; }
        done.push({ label: s.label, to: s.to });
      } catch (e) {
        failed.push({ label: s.label, reason: String(e && e.message || e) });
      }
    }

    let noteWritten = "";
    let noteSkipped = "";
    if (noteAppend) {
      let noteBoxFound = false;
      for (const item of componentsOfType(["TextArea", "Edit"])) {
        if (item.comp.visible === false) continue;
        const name = String(item.comp.name || "");
        const label = labelOf(item.comp);
        if (!/pclrComtContn|비고|특이|기타/.test(name + " " + label)) continue;
        noteBoxFound = true;
        const current = String(item.comp.value == null ? "" : item.comp.value).trim();
        // 포털이 기본으로 채워 두는 '없음.' 같은 글은 빈 것으로 봅니다(그 글 자리에 사유를 적습니다).
        const isPlaceholder = /^(없음|해당없음|특이사항없음|-)[.]?$/.test(current.split(" ").join(""));
        // 이미 적힌 글이 있으면 손대지 않습니다. 사람이 쓴 글을 우리가
        // 밀어내는 일이 없어야 합니다. 다만 그것 때문에 다른 항목(체크·시간)까지
        // 못 고치면 안 되므로 실패로 치지 않고 '그대로 둠'으로 알립니다.
        if (current && !isPlaceholder) { noteSkipped = "이미 적혀 있어 그대로 둠"; break; }
        try {
          if (item.comp.set_value) item.comp.set_value(noteAppend); else item.comp.value = noteAppend;
          if (typeof item.comp.updateToDataset === "function") item.comp.updateToDataset();
          noteWritten = noteAppend;
        } catch (e) {}
        break;
      }
      if (!noteWritten && !noteSkipped) {
        failed.push({ label: "비고", reason: noteBoxFound ? "비고를 적지 못했습니다." : "비고칸을 찾지 못했습니다." });
      }
    }

    // 비고를 통째로 바꿉니다(자동 문구 일괄 삭제·되돌리기). 지금 글이 점검 때와 같을 때만 바꿉니다.
    if (noteReplace) {
      let boxFound = false;
      for (const item of componentsOfType(["TextArea", "Edit"])) {
        if (item.comp.visible === false) continue;
        const name = String(item.comp.name || "");
        const label = labelOf(item.comp);
        if (!/pclrComtContn|비고|특이|기타/.test(name + " " + label)) continue;
        boxFound = true;
        const sq = function (s) { return String(s == null ? "" : s).split(" ").join("").trim(); };
        const current = String(item.comp.value == null ? "" : item.comp.value);
        if (sq(current) !== sq(noteReplace.from)) { noteSkipped = "점검 뒤에 특이사항이 바뀌어 그대로 둠"; break; }
        try {
          if (item.comp.set_value) item.comp.set_value(noteReplace.to); else item.comp.value = noteReplace.to;
          if (typeof item.comp.updateToDataset === "function") item.comp.updateToDataset();
          const back = String(item.comp.value == null ? "" : item.comp.value);
          if (sq(back) !== sq(noteReplace.to)) failed.push({ label: "비고", reason: "값이 바뀌지 않았습니다." });
          else noteWritten = noteReplace.to;
        } catch (e) { failed.push({ label: "비고", reason: String(e && e.message || e) }); }
        break;
      }
      if (!boxFound) failed.push({ label: "비고", reason: "비고칸을 찾지 못했습니다." });
    }

    // 분 입력칸(msk_ltcItemOffrTm1~6). 값은 세 자리 글자('060')로 들어 있습니다.
    // 순서: 신체·인지자극·가사·정서·함께하기·인지행동변화. 합이 총시간과 같게 이미 계산돼 옵니다.
    let timesWritten = null;
    if (times) {
      const boxes = [];
      for (let t = 1; t <= 6; t++) {
        let hit = null;
        for (const item of componentsOfType(["Edit", "MaskEdit"])) {
          if (item.path.indexOf("npfc624p") < 0) continue;
          if (item.comp.visible === false) continue;
          if (String(item.comp.name || "") === "msk_ltcItemOffrTm" + t) hit = item;
        }
        boxes.push(hit);
      }
      if (boxes.some(function (b) { return !b; })) {
        failed.push({ label: "시간", reason: "분 입력칸 6개를 모두 찾지 못했습니다." });
      } else {
        try {
          const pad = function (n) { return ("000" + Math.max(0, Math.round(n))).slice(-3); };
          for (let t = 0; t < 6; t++) {
            const c = boxes[t].comp;
            const before = String(c.value == null ? "" : c.value);
            const val = pad(times[t]);
            if (c.set_value) c.set_value(val); else c.value = val;
            if (typeof c.updateToDataset === "function") c.updateToDataset();
            // 화면의 입력시간·잔여시간이 갱신되도록 변경 처리기를 부릅니다(없으면 넘어갑니다).
            try {
              const owner = c.parent;
              const handler = owner && owner[c.name + "_onchanged"];
              if (typeof handler === "function") handler.call(owner, c, { pretext: before, posttext: val, fromobject: c, fromreferenceobject: c });
            } catch (e2) {}
          }
          const after = boxes.map(function (b) { return Number(String(b.comp.value == null ? "" : b.comp.value).replace(/[^0-9]/g, "")); });
          const same = after.every(function (n, i) { return n === Math.round(times[i]); });
          if (!same) failed.push({ label: "시간", reason: "값이 바뀌지 않았습니다. (설정: " + times.join("/") + ", 현재: " + after.join("/") + ")" });
          else timesWritten = after;
        } catch (e) {
          failed.push({ label: "시간", reason: String(e && e.message || e) });
        }
      }
    }

    // 진단: 화면에 보이는 입력시간·잔여시간 글자
    const shown = [];
    if (times) {
      for (const st of componentsOfType(["Static"])) {
        if (st.path.indexOf("npfc624p") < 0) continue;
        const tx = typeof st.comp.text === "string" ? st.comp.text.replace(/\\s+/g, " ").trim() : "";
        if (/입력시간|잔여시간/.test(tx)) shown.push(tx);
      }
    }

    return JSON.stringify({
      ok: failed.length === 0, done: done, failed: failed,
      noteWritten: noteWritten, noteSkipped: noteSkipped,
      timesWritten: timesWritten, shown: shown, alerts: takeAlerts(),
    });
  `);
}

/** 상세 창의 「저장」을 누릅니다. */
export const STEP_RFID_SAVE = step(`
  for (const label of ["저장", "확인", "적용"]) {
    const r = clickByText(label);
    if (r.ok) return JSON.stringify({ ok: true, pressed: label, alerts: takeAlerts() });
  }
  return JSON.stringify({ ok: false, reason: "「저장」 단추를 찾지 못했습니다.", alerts: takeAlerts() });
`);

/**
 * 상세 창을 닫아 다음 줄로 넘어갑니다.
 *
 * clickByText("닫기"/"취소")는 화면 전체에서 그 글자를 가진 단추를 찾아
 * 누릅니다. 저장이 되면 상세 팝업이 스스로 닫히는 경우가 있는데, 그때 이
 * 걸음이 또 누르려 들면 팝업이 아니라 다른 화면(초기 메뉴로 나가는 단추
 * 등)의 "닫기"/"취소"를 잘못 눌러 화면 전체를 벗어나 버립니다
 * (2026-09-30 확인 — 강용호 처리 뒤 초기 메뉴로 나가 버림). 그래서 먼저
 * 상세 팝업(npfc624p* 계열)이 실제로 남아 있는지 보고, 없으면 아무 것도
 * 누르지 않습니다.
 */
export const STEP_RFID_CLOSE = step(`
  const popIds = ["npfc624p21","npfc624p09","npfc624p10","npfc624p11","npfc624p12"];
  let popupPresent = false;
  for (const pid of popIds) {
    document.querySelectorAll("[id*='" + pid + "']").forEach(function(el) {
      if (el.id && el.id.endsWith("." + pid)) popupPresent = true;
    });
  }
  if (!popupPresent) {
    return JSON.stringify({ ok: true, closed: [], skipped: "팝업이 이미 닫혀 있어 아무 것도 누르지 않음", alerts: takeAlerts() });
  }
  const closed = [];
  for (const text of ["닫기", "취소"]) {
    const r = clickByText(text);
    if (r.ok) closed.push(text);
  }
  return JSON.stringify({ ok: true, closed: closed, alerts: takeAlerts() });
`);

/**
 * 팝업을 반복적으로 열고 닫으면 Nexacro가 내부 참조를 완전히 정리하지 못해
 * 메모리가 쌓입니다. 일정 간격마다 이 걸음을 실행해 찌꺼기를 없앱니다.
 *
 * DOM을 직접 제거하면 Nexacro 레지스트리와 어긋나므로 destroy() API만 씁니다.
 */
export const STEP_RFID_GC = step(`
  var cleaned = 0;
  var popIds = ["npfc624p21","npfc624p09","npfc624p10","npfc624p11","npfc624p12"];

  // 1) form 객체 트리에서 팝업 찾아 destroy
  for (var fp = 0; fp < findForms().length; fp++) {
    var f = resolve(findForms()[fp]);
    if (!f) continue;
    for (var pi = 0; pi < popIds.length; pi++) {
      try {
        var pop = f[popIds[pi]];
        if (pop) {
          if (typeof pop.close === "function") pop.close();
          if (typeof pop.destroy === "function") pop.destroy();
          cleaned++;
        }
      } catch(e) {}
    }
  }

  // 2) DOM에서 남은 팝업 요소를 Nexacro API로 정리
  for (var pi2 = 0; pi2 < popIds.length; pi2++) {
    var pid = popIds[pi2];
    document.querySelectorAll("[id*='" + pid + "']").forEach(function(el) {
      try {
        var fr = resolve(el.id);
        if (fr) {
          if (typeof fr.close === "function") fr.close();
          if (typeof fr.destroy === "function") fr.destroy();
          cleaned++;
        }
      } catch(e) {}
    });
  }

  return JSON.stringify({ ok: true, cleaned: cleaned });
`);
