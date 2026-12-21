// 센터 기록 도우미 — 서류 정리 도구에 합친 판의 메인 프로세스 쪽.
// 원본(센터기록도우미 오프라인판, center-main.src.js)에서 앱 생명주기·중복 실행 방지·데이터 폴더 처리를 빼고,
// 기록 저장소를 서버(Supabase center_records) 공유형(center-store.js)으로 바꿨습니다.
// IPC 채널은 모두 "cr:" 로 시작합니다. 이 파일은 desktop/_gen_center_main.mjs 가 center-main.src.js 에서 만들어 냅니다.

const { BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { writeFileSync } = require("node:fs");
const { writeFile, readFile } = require("node:fs/promises");
const path = require("node:path");

const store = require("./center-store.js");
const { readWorkbook, writeSimpleWorkbook } = require("./xlsx.js");
const draftEngine = require("./draftEngine.js");
const { buildDraftHml } = require("./hml.js");
const claude = require("./claude.js");
const { scanLegacyRecords, normalizeName } = require("./records.js");
const orgRecords = require("./orgRecords.js");
const orgDraftEngine = require("./orgDraftEngine.js");
const orgHml = require("./orgHml.js");
const orgPlan = require("./orgPlan.js");
const orgPlanHml = require("./orgPlanHml.js");
const councilRecords = require("./councilRecords.js");
const councilDraftEngine = require("./councilDraftEngine.js");
const councilHml = require("./councilHml.js");
const caseRecords = require("./caseRecords.js");
const caseDraftEngine = require("./caseDraftEngine.js");
const caseHml = require("./caseHml.js");

// 서식 파일은 빌드 때 dist/center/ 로 복사됩니다(desktop/build.mjs).
const TPL = path.join(__dirname, "center");
const LABOR_TEMPLATE_PATH = path.join(TPL, "template-labor.hml");
const STEERING_TEMPLATE_PATH = path.join(TPL, "template-steering.hml");
const CASE_TEMPLATE_PATH = path.join(TPL, "template-case.hml");
const MEETING_TEMPLATE_PATH = path.join(TPL, "template-meeting.hml");
const TRAINING_TEMPLATE_PATH = path.join(TPL, "template-training.hml");
const PLAN_TEMPLATE_PATH = path.join(TPL, "template-plan.hml");
const TEMPLATE_PATH = path.join(TPL, "template.hml");

let opts = null;
const handle = (ch, fn) => ipcMain.handle("cr:" + ch, fn);
let win = null;

/**
 * 센터 기록 도우미 창을 엽니다(이미 열려 있으면 앞으로).
 * o: { getDb(), who(), cacheFile, getAnthropicKey(), htmlFile, preloadFile }
 */
async function open(o) {
  if (!opts) {
    opts = o;
    store.init({ getDb: o.getDb, who: o.who, cacheFile: o.cacheFile });
    registerHandlers();
  } else opts = Object.assign(opts, o);
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.focus(); return; }
  win = new BrowserWindow({ width: 1180, height: 820, title: "센터 기록 도우미", webPreferences: { preload: o.preloadFile } });
  win.setMenuBarVisibility(false);
  win.on("closed", () => { win = null; });
  win.webContents.on("before-input-event", (_e, input) => {
    if (input.type === "keyDown" && input.key === "F12") win.webContents.toggleDevTools();
  });
  await store.ready();
  await win.loadFile(o.htmlFile);
}

function registerHandlers() {

require("./changeMain.js").register({ handle, store, getOpts: () => opts });
require("./staffLink.js").register({ handle, store, getOpts: () => opts });

handle("sync-status", () => store.status());
handle("sync-now", async () => { await store.ready(); return store.status(); });

/* ── 데이터 읽기/쓰기 ───────────────────────────────────────── */

handle("data-load", () => store.load());

handle("data-save-center", (_e, center) => {
  const data = store.load();
  data.center = center;
  store.save(data);
  return true;
});

function addSimple(collection, item) {
  const data = store.load();
  item.id = store.newId();
  data[collection].push(item);
  store.save(data);
  return { data, item };
}
function updateSimple(collection, id, patch) {
  const data = store.load();
  const row = data[collection].find((r) => r.id === id);
  if (row) Object.assign(row, patch);
  store.save(data);
  return data;
}
function deleteSimple(collection, id) {
  const data = store.load();
  data[collection] = data[collection].filter((r) => r.id !== id);
  store.save(data);
  return data;
}

handle("staff-add", (_e, item) => addSimple("staff", item).data);
handle("staff-update", (_e, id, patch) => updateSimple("staff", id, patch));
handle("staff-delete", (_e, id) => deleteSimple("staff", id));

handle("beneficiary-add", (_e, item) => addSimple("beneficiaries", item).data);
handle("beneficiary-update", (_e, id, patch) => updateSimple("beneficiaries", id, patch));
handle("beneficiary-delete", (_e, id) => deleteSimple("beneficiaries", id));

handle("counselor-add", (_e, item) => addSimple("counselors", item).data);
handle("counselor-delete", (_e, id) => deleteSimple("counselors", id));

handle("bulk-add-staff-text", (_e, text) => {
  const data = store.load();
  const existing = new Set(data.staff.map((s) => s.name));
  const names = String(text).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  let added = 0;
  for (const name of names) {
    if (existing.has(name)) continue;
    data.staff.push({ id: store.newId(), name, phone: "", beneficiaryName: "", startMonth: "" });
    existing.add(name);
    added++;
  }
  store.save(data);
  return { data, added };
});

handle("bulk-add-beneficiary-text", (_e, text) => {
  const data = store.load();
  const existing = new Set(data.beneficiaries.map((s) => s.name));
  const names = String(text).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  let added = 0;
  for (const name of names) {
    if (existing.has(name)) continue;
    data.beneficiaries.push({
      id: store.newId(), name, grade: "", startMonth: "", fixedWeek: "",
      conditions: "", planSummary: "", guardianName: "", guardianRelation: "",
    });
    existing.add(name);
    added++;
  }
  store.save(data);
  return { data, added };
});

const HEADER_ALIASES = {
  name: ["이름", "성명", "요양보호사", "요양보호사명", "수급자명"],
  phone: ["전화번호", "연락처", "휴대전화", "휴대폰", "전화"],
  beneficiaryName: ["어르신이름", "어르신", "연계어르신", "담당수급자"],
  startMonth: ["시작월", "입사월", "급여시작월", "급여제공시작월"],
  grade: ["등급"],
  fixedWeek: ["주차", "고정상담주차"],
  conditions: ["질환", "주요질환", "특이사항"],
  planSummary: ["계획", "급여제공계획", "계획요약"],
  guardianName: ["보호자", "보호자명", "보호자성명"],
  guardianRelation: ["관계"],
};

function findCol(header, field) {
  const aliases = HEADER_ALIASES[field] || [];
  for (let i = 0; i < header.length; i++) {
    const h = (header[i] || "").replace(/\s/g, "");
    if (aliases.some((a) => h.indexOf(a) !== -1)) return i;
  }
  return -1;
}

async function importExcel(filePath, fields) {
  const sheets = await readWorkbook(filePath);
  if (!sheets.length) return [];
  const rows = sheets[0].rows;
  const header = rows[0] || [];
  const colIdx = {};
  for (const f of fields) colIdx[f] = findCol(header, f);
  if (colIdx.name === -1) throw new Error("이름(성명) 열을 찾지 못했습니다.");

  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const name = (row[colIdx.name] || "").trim();
    if (!name) continue;
    const item = { name };
    for (const f of fields) {
      if (f === "name") continue;
      item[f] = colIdx[f] !== -1 ? (row[colIdx[f]] || "").trim() : "";
    }
    out.push(item);
  }
  return out;
}

handle("import-staff-excel", async () => {
  const result = await dialog.showOpenDialog({
    title: "직원 명단 엑셀 선택", filters: [{ name: "Excel/CSV", extensions: ["xlsx", "csv"] }], properties: ["openFile"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const rows = await importExcel(result.filePaths[0], ["name", "phone", "beneficiaryName", "startMonth"]);
  const data = store.load();
  // 이름만으로는 동명이인을 가려낼 수 없어, 이름+전화번호를 기준으로 중복을 확인한다.
  const existing = new Set(data.staff.map((s) => (s.name || "") + "|" + (s.phone || "")));
  let added = 0;
  for (const r of rows) {
    const key = r.name + "|" + (r.phone || "");
    if (existing.has(key)) continue;
    data.staff.push({
      id: store.newId(), name: r.name, phone: r.phone || "",
      beneficiaryName: r.beneficiaryName || "", startMonth: r.startMonth || "",
    });
    existing.add(key);
    added++;
  }
  store.save(data);
  return { data, added, total: rows.length };
});

handle("import-beneficiary-excel", async () => {
  const result = await dialog.showOpenDialog({
    title: "수급자 명단 엑셀 선택", filters: [{ name: "Excel/CSV", extensions: ["xlsx", "csv"] }], properties: ["openFile"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const fields = ["name", "grade", "startMonth", "fixedWeek", "conditions", "planSummary", "guardianName", "guardianRelation"];
  const rows = await importExcel(result.filePaths[0], fields);
  const data = store.load();
  const existing = new Set(data.beneficiaries.map((s) => s.name));
  let added = 0;
  for (const r of rows) {
    if (existing.has(r.name)) continue;
    data.beneficiaries.push(Object.assign({ id: store.newId() }, r));
    existing.add(r.name);
    added++;
  }
  store.save(data);
  return { data, added, total: rows.length };
});

handle("download-staff-template", async () => {
  const result = await dialog.showSaveDialog({
    title: "직원 명단 업로드용 엑셀 양식 저장",
    defaultPath: "직원명단_업로드양식.xlsx",
    filters: [{ name: "Excel", extensions: ["xlsx"] }],
  });
  if (result.canceled || !result.filePath) return null;
  await writeSimpleWorkbook(
    result.filePath,
    "직원명단",
    [
      ["이름", "전화번호", "어르신이름(선택)", "급여제공시작월(선택, 예: 2026-01)"],
      ["김OO", "010-1234-5678", "박OO", ""],
      ["이OO", "010-2345-6789", "", "2026-03"],
    ],
    [12, 16, 18, 30]
  );
  return result.filePath;
});

handle("download-beneficiary-template", async () => {
  const result = await dialog.showSaveDialog({
    title: "수급자 명단 업로드용 엑셀 양식 저장",
    defaultPath: "수급자명단_업로드양식.xlsx",
    filters: [{ name: "Excel", extensions: ["xlsx"] }],
  });
  if (result.canceled || !result.filePath) return null;
  await writeSimpleWorkbook(
    result.filePath,
    "수급자명단",
    [
      ["성명", "등급", "급여시작월(선택)", "고정상담주차(선택)", "주요질환·특이사항", "급여제공계획요약", "주보호자성명", "관계"],
      ["박OO", "3등급", "2026-01", "2주차", "고혈압, 당뇨", "방문요양 주5회 3시간", "김OO", "딸"],
    ],
    [10, 10, 18, 14, 22, 26, 14, 8]
  );
  return result.filePath;
});

handle("export-staff-status-xlsx", async (_e, year) => {
  const result = await dialog.showSaveDialog({
    title: "분기별 상담 현황표 저장",
    defaultPath: `직원상담_${year}년_분기별현황.xlsx`,
    filters: [{ name: "Excel", extensions: ["xlsx"] }],
  });
  if (result.canceled || !result.filePath) return null;

  const data = store.load();
  const rows = [["이름", "전화번호", "어르신", "시작월", "1분기", "2분기", "3분기", "4분기", "최근 상담일"]];
  for (const s of data.staff) {
    const consults = data.staffConsults.filter((c) => c.staffId === s.id);
    const q = (n) => (consults.some((c) => c.year === year && c.quarter === n) ? "O" : "");
    const last = consults.slice().sort((a, b) => (b.date || "").localeCompare(a.date || ""))[0];
    rows.push([s.name + (s.left ? " (퇴사)" : ""), s.phone || "", s.beneficiaryName || "", s.startMonth || "", q(1), q(2), q(3), q(4), last ? last.date : ""]);
  }
  await writeSimpleWorkbook(result.filePath, String(year) + "년 현황", rows, [12, 16, 12, 12, 8, 8, 8, 8, 14]);
  return result.filePath;
});

/* ── 초안 만들기 ───────────────────────────────────────────── */

handle("compose-staff-draft", (_e, opts) => {
  const content = draftEngine.buildStaffContent(
    opts.name, opts.year, opts.quarter, opts.method, opts.answers, opts.topics, opts.seed, opts.actionNeeded
  );
  return content;
});

handle("compose-staff-example-draft", (_e, opts) => {
  const content = draftEngine.buildStaffExampleContent(
    opts.name, opts.year, opts.quarter, opts.method, opts.topics, opts.seed, opts.actionNeeded
  );
  return content;
});

handle("compose-beneficiary-draft", (_e, opts) => {
  const content = draftEngine.buildBeneficiaryContent(
    opts.name, opts.year, opts.month, opts.reason, opts.method, opts.condition, opts.answers
  );
  return content;
});

/* ── 상담 기록 저장 ────────────────────────────────────────── */

handle("staff-consult-save", (_e, record) => {
  const data = store.load();
  if (record.id) {
    const idx = data.staffConsults.findIndex((r) => r.id === record.id);
    if (idx !== -1) data.staffConsults[idx] = record;
    else data.staffConsults.push(record);
  } else {
    record.id = store.newId();
    record.createdAt = new Date().toISOString();
    data.staffConsults.push(record);
  }
  store.save(data);
  return data;
});
handle("staff-consult-delete", (_e, id) => deleteSimple("staffConsults", id));

handle("beneficiary-consult-save", (_e, record) => {
  const data = store.load();
  if (record.id) {
    const idx = data.beneficiaryConsults.findIndex((r) => r.id === record.id);
    if (idx !== -1) data.beneficiaryConsults[idx] = record;
    else data.beneficiaryConsults.push(record);
  } else {
    record.id = store.newId();
    record.createdAt = new Date().toISOString();
    data.beneficiaryConsults.push(record);
  }
  store.save(data);
  return data;
});
handle("beneficiary-consult-delete", (_e, id) => deleteSimple("beneficiaryConsults", id));

/* ── Claude 다듬기 ─────────────────────────────────────────── */

handle("claude-check-online", () => claude.isOnline());
handle("claude-polish", async (_e, draftText, contextNote) => {
  const data = store.load();
  void data;
  return claude.polishDraft(opts.getAnthropicKey(), draftText, contextNote);
});
handle("save-api-key", () => true); // 키는 서류 정리 도구의 설정 파일(anthropicKey)을 씁니다.

/* ── .hml / 엑셀 내보내기 ──────────────────────────────────── */

// 화면에 보이는 안내문구(초안 다듬으라는 당부 등)는 실제 제출 문서에는
// 남으면 안 되므로, .hml 로 내보낼 때 걸러낸다.
function stripDraftNotes(text) {
  if (!text) return text;
  return String(text)
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      if (!t) return true;
      if (t.startsWith("(※")) return false; // "(※ 위 내용은 ... 고쳐 써 주세요.)" 등
      if (/^\(.*(실제 상담|고쳐 써|보완해|직접 작성)/.test(t)) return false;
      return true;
    })
    .join("\n")
    .trim();
}

handle("export-staff-hml", async (_e, opts) => {
  const result = await dialog.showSaveDialog({
    title: "상담일지(.hml) 저장",
    defaultPath: `직원 상담일지 ${opts.year}.${opts.quarter}분기 ${opts.name}.hml`,
    filters: [{ name: "HWPML", extensions: ["hml"] }],
  });
  if (result.canceled || !result.filePath) return null;
  const xml = await buildDraftHml(
    TEMPLATE_PATH,
    { name: opts.name, dob: opts.dob || "", author: opts.author || "" },
    null,
    { content: stripDraftNotes(opts.content), action: stripDraftNotes(opts.action || "") }
  );
  await writeFile(result.filePath, xml, "utf8");
  return result.filePath;
});

handle("export-data-backup", async () => {
  const result = await dialog.showSaveDialog({
    title: "백업 파일 저장", defaultPath: `센터기록도우미_백업_${todayStr()}.json`,
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  if (result.canceled || !result.filePath) return null;
  writeFileSync(result.filePath, JSON.stringify(store.load(), null, 1), "utf8");
  return result.filePath;
});

handle("import-data-backup", async () => {
  const result = await dialog.showOpenDialog({
    title: "백업 파일 불러오기", filters: [{ name: "JSON", extensions: ["json"] }], properties: ["openFile"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const parsed = JSON.parse(await readFile(result.filePaths[0], "utf8"));
  store.merge(parsed); // 서버·이 PC 의 기록은 지우지 않고 합칩니다.
  return store.load();
});

handle("reset-data", () => { throw new Error("서버에서 함께 쓰는 기록이라 이 화면에서 한꺼번에 지울 수 없습니다. 기록은 하나씩 지워 주세요."); });

handle("open-path", (_e, p) => shell.showItemInFolder(p));

/* ── 과거 상담기록 가져오기 ─────────────────────────────────── */

handle("choose-legacy-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "과거 상담일지(.hml/.hwp)가 들어있는 폴더 선택 (하위 폴더까지 모두 찾습니다)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

handle("choose-legacy-roster", async () => {
  const result = await dialog.showOpenDialog({
    title: "기존 '요양보호사 직원상담 리스트.xlsx' 선택 (없으면 취소해도 됩니다)",
    filters: [{ name: "Excel", extensions: ["xlsx"] }],
    properties: ["openFile"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

const QUARTER_COL_NAMES = { 1: "1분기", 2: "2분기", 3: "3분기", 4: "4분기" };

async function readRosterXMarks(rosterPath) {
  // {정규화된이름: {1:bool,2:bool,3:bool,4:bool}} - 리스트 엑셀의 X 표시.
  const sheets = await readWorkbook(rosterPath);
  if (!sheets.length) return {};
  const rows = sheets[0].rows;
  const header = rows[1] || [];
  const colIdx = {};
  header.forEach((h, i) => { if (h) colIdx[h] = i; });
  if (!("요양선생님" in colIdx)) return {};

  const out = {};
  for (let r = 2; r < rows.length; r++) {
    const row = rows[r] || [];
    const name = normalizeName(row[colIdx["요양선생님"]]);
    if (!name) continue;
    out[name] = {};
    for (const q of [1, 2, 3, 4]) {
      out[name][q] = !!(row[colIdx[QUARTER_COL_NAMES[q]]] || "").trim();
    }
  }
  return out;
}

handle("import-legacy-records", async (event, opts) => {
  const log = (kind, text) => event.sender.send("cr:legacy-log", { kind, text });
  const data = store.load();

  log("info", "폴더를 뒤져 상담일지를 찾는 중...");
  const records = await scanLegacyRecords(opts.folder, [], (done, total) => {
    if (done % 20 === 0 || done === total) log("info", `문서 확인 중... (${done}/${total})`);
  });
  log("ok", `문서 ${records.length}건을 상담일지로 인식했습니다.`);

  const staffByName = new Map(data.staff.map((s) => [normalizeName(s.name), s]));
  const existingKeys = new Set(
    data.staffConsults.map((c) => c.staffId + "|" + (c.date || (c.year + "-" + c.quarter)))
  );

  let newStaff = 0, newConsults = 0, skipped = 0;
  for (const rec of records) {
    let staff = staffByName.get(rec.name);
    if (!staff) {
      staff = { id: store.newId(), name: rec.name, phone: "", beneficiaryName: "", startMonth: "" };
      data.staff.push(staff);
      staffByName.set(rec.name, staff);
      newStaff++;
    }
    const key = staff.id + "|" + (rec.date || (rec.year + "-" + rec.quarter));
    if (existingKeys.has(key)) { skipped++; continue; }
    existingKeys.add(key);

    data.staffConsults.push({
      id: store.newId(),
      staffId: staff.id,
      year: rec.year,
      quarter: rec.quarter,
      date: rec.date,
      method: rec.method,
      author: rec.author,
      items: {},
      topics: [],
      content: rec.content,
      actionNeeded: rec.actionNeeded,
      actionPlan: rec.actionPlan,
      createdAt: new Date().toISOString(),
      importedFrom: rec.sourcePath,
    });
    newConsults++;
  }
  log("ok", `${newConsults}건 새로 가져왔습니다. (신규 직원 자동등록 ${newStaff}명, 중복이라 건너뜀 ${skipped}건)`);

  if (opts.rosterPath) {
    log("info", "리스트 엑셀의 완료(X) 표시를 확인하는 중...");
    const marks = await readRosterXMarks(opts.rosterPath);
    let markAdded = 0, markNewStaff = 0;
    const year = new Date().getFullYear();
    for (const name in marks) {
      let staff = staffByName.get(name);
      if (!staff) {
        staff = { id: store.newId(), name, phone: "", beneficiaryName: "", startMonth: "" };
        data.staff.push(staff);
        staffByName.set(name, staff);
        markNewStaff++;
      }
      for (const q of [1, 2, 3, 4]) {
        if (!marks[name][q]) continue;
        const hasReal = data.staffConsults.some((c) => c.staffId === staff.id && c.year === year && c.quarter === q);
        if (hasReal) continue;
        const key = staff.id + "|" + (year + "-" + q + "-mark");
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        data.staffConsults.push({
          id: store.newId(), staffId: staff.id, year, quarter: q, date: "", method: "",
          author: "", items: {}, topics: [],
          content: "(리스트 엑셀에 완료로 표시되어 있으나 원본 상담일지 문서는 찾지 못했습니다. 실제 상담 시 이 내용을 채워 주세요.)",
          actionNeeded: false, actionPlan: "", createdAt: new Date().toISOString(), fromRosterMark: true,
        });
        markAdded++;
      }
    }
    log("ok", `리스트 표시 기준 ${markAdded}건 보완 등록했습니다. (신규 직원 자동등록 ${markNewStaff}명)`);
  }

  store.save(data);
  log("ok", "가져오기를 완료했습니다.");
  return store.load();
});

/* ── 직원회의 · 직원교육 · 연간 교육계획서 ──────────────────── */

handle("compose-meeting-draft", (_e, opts) => orgDraftEngine.buildMeetingDraft(opts.year, opts.month, opts.seed));
/* 직원교육 흐름: ① 연간 교육계획 작성·저장 → ② 그 달 배정 주제 선정 → ③ 과거 기록 참고해 초안 → ④ 저장·출력 */

// 그 연도의 연간계획(월별 배정이 있는 것 중 가장 최근 것)을 돌려준다.
function trainingPlanOf(data, year) { return orgPlan.pickPlan(data.trainingPlans, year); }

function planConfigOf(rec) { return rec ? (rec.config || orgPlan.itemsToConfig(rec.items)) : null; }

// 비교 기준이 되는 전년도 계획: 등록된 계획이 있으면 그것, 없으면 내장 배치
function prevConfigOf(data, year) {
  const rec = trainingPlanOf(data, year - 1);
  if (rec) return planConfigOf(rec);
  return year - 1 >= 2025 ? orgPlan.composeConfig(year - 1, null) : null;
}

handle("compose-training-draft", (_e, opts) => {
  const data = store.load();
  const plan = trainingPlanOf(data, opts.year);
  // 그 달에 계획서가 배정한 교육 전체(집합교육·온라인 안내·보수교육)를 그대로 따르고,
  // 교육내용 항목은 같은 주제로 이전에 실제 실시한 교육일지를 참고한다.
  const monthPlan = plan ? orgPlan.getMonthPlan(plan.items, opts.month) : null;
  const result = orgDraftEngine.buildTrainingDraft(opts.year, opts.month, opts.seed, null, monthPlan, data.staffTrainings);
  // 등록된 계획이 전년도 계획과 모든 달이 같으면(복사해 둔 계획서 등) 화면에서 경고한다.
  if (plan && result.basis) {
    const prev = prevConfigOf(data, opts.year);
    const d = prev ? orgPlan.configDiff(planConfigOf(plan), prev) : null;
    result.basis.sameAsPrev = !!(d && d.changed === 0);
    result.basis.prevYear = opts.year - 1;
  }
  return result;
});

// 작성한 교육일지가 계획서의 그 달 배정과 맞는지 확인
handle("training-check", (_e, opts) => {
  const data = store.load();
  const plan = trainingPlanOf(data, opts.year);
  const monthPlan = plan ? orgPlan.getMonthPlan(plan.items, opts.month) : null;
  return orgDraftEngine.checkTrainingAgainstPlan(opts.content, monthPlan);
});

// 연도의 연간계획 불러오기: 등록된 계획이 있으면 그것, 없으면 전년도와 다르게 자동 구성한 제안
handle("plan-get", (_e, opts) => {
  const data = store.load();
  const rec = trainingPlanOf(data, opts.year);
  const prev = prevConfigOf(data, opts.year);
  const config = rec ? planConfigOf(rec) : orgPlan.composeConfig(opts.year, prev);
  return { registered: !!rec, config: config, diff: orgPlan.configDiff(config, prev), prevYear: opts.year - 1, hasPrev: !!prev };
});

// 자동 구성(저장하지 않고 제안만): 항상 새로 구성한다
handle("plan-compose", (_e, opts) => {
  const data = store.load();
  const prev = prevConfigOf(data, opts.year);
  const config = orgPlan.composeConfig(opts.year, prev);
  return {
    registered: false, hasRegistered: !!trainingPlanOf(data, opts.year), config: config,
    diff: orgPlan.configDiff(config, prev), prevYear: opts.year - 1, hasPrev: !!prev,
  };
});

// 편집표의 주제 선택 목록 (지침 / 법정의무교육(집합) / 행정·제도 안내)
handle("plan-topics", () => ({ topics: orgPlan.PLAN_TOPICS, kinds: orgPlan.PLAN_KIND_LABEL }));

handle("plan-save-config", (_e, opts) => {
  const cfg = opts.config;
  for (let m = 1; m <= 12; m++) {
    if (!cfg.topics[m] || !cfg.topics[m].length) return { error: m + "월의 교육 주제를 선택해 주세요." };
  }
  const data = store.load();
  const items = orgPlan.configToItems(cfg);
  // 이 프로그램에서 만든 같은 연도의 이전 계획은 새 계획으로 바꾼다 (가져온 계획서는 그대로 둔다)
  data.trainingPlans = data.trainingPlans.filter((p) => !(p.year === opts.year && p.source === "tool"));
  data.trainingPlans.push({
    id: store.newId(), year: opts.year, items: items, config: cfg, source: "tool",
    rawText: orgPlan.summarizePlanItems(items), createdAt: new Date().toISOString(),
  });
  store.save(data);
  return { data: store.load(), count: items.length };
});

handle("plan-export-hml", async (_e, opts) => {
  const result = await dialog.showSaveDialog({
    title: "연간 교육계획서(.hml) 저장",
    defaultPath: `직원교육 연간계획서 ${opts.year}.hml`,
    filters: [{ name: "HWPML", extensions: ["hml"] }],
  });
  if (result.canceled || !result.filePath) return null;
  const xml = await orgPlanHml.buildPlanHml(PLAN_TEMPLATE_PATH, opts.year, opts.config);
  await writeFile(result.filePath, xml, "utf8");
  return result.filePath;
});

handle("import-training-plan-hml", async () => {
  const result = await dialog.showOpenDialog({
    title: "연간 교육계획서(.hml) 선택",
    filters: [{ name: "HWPML", extensions: ["hml"] }],
    properties: ["openFile"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const filePath = result.filePaths[0];
  const { year, items } = await orgPlan.loadAndParsePlan(filePath);
  if (!items.length) return { error: "월별 배정표를 찾지 못했습니다. 연간 교육계획서 .hml 파일이 맞는지 확인해 주세요." };

  const data = store.load();
  data.trainingPlans.push({
    id: store.newId(),
    year,
    items,
    rawText: orgPlan.summarizePlanItems(items),
    importedFrom: filePath,
    createdAt: new Date().toISOString(),
  });
  store.save(data);
  return { data: store.load(), year, count: items.length };
});

handle("meeting-save", (_e, record) => {
  record.createdAt = new Date().toISOString();
  return addSimple("staffMeetings", record).data;
});
handle("meeting-delete", (_e, id) => deleteSimple("staffMeetings", id));

handle("training-save", (_e, record) => {
  record.createdAt = new Date().toISOString();
  return addSimple("staffTrainings", record).data;
});
handle("training-delete", (_e, id) => deleteSimple("staffTrainings", id));

handle("training-plan-save", (_e, record) => {
  const data = store.load();
  if (record.id) {
    const idx = data.trainingPlans.findIndex((r) => r.id === record.id);
    if (idx !== -1) { data.trainingPlans[idx] = record; store.save(data); return data; }
  }
  record.id = store.newId();
  record.createdAt = new Date().toISOString();
  data.trainingPlans.push(record);
  store.save(data);
  return data;
});
handle("training-plan-delete", (_e, id) => deleteSimple("trainingPlans", id));

handle("export-meeting-hml", async (_e, opts) => {
  const result = await dialog.showSaveDialog({
    title: "직원회의록(.hml) 저장",
    defaultPath: `직원회의록 ${opts.year}.${String(opts.month).padStart(2, "0")}.hml`,
    filters: [{ name: "HWPML", extensions: ["hml"] }],
  });
  if (result.canceled || !result.filePath) return null;
  const xml = await orgHml.buildMeetingHml(MEETING_TEMPLATE_PATH, opts);
  await writeFile(result.filePath, xml, "utf8");
  return result.filePath;
});

handle("export-training-hml", async (_e, opts) => {
  const result = await dialog.showSaveDialog({
    title: "직원교육일지(.hml) 저장",
    defaultPath: `직원교육일지 ${opts.year}.${String(opts.month).padStart(2, "0")}.hml`,
    filters: [{ name: "HWPML", extensions: ["hml"] }],
  });
  if (result.canceled || !result.filePath) return null;
  const xml = await orgHml.buildTrainingHml(TRAINING_TEMPLATE_PATH, opts);
  await writeFile(result.filePath, xml, "utf8");
  return result.filePath;
});

handle("choose-org-legacy-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "직원회의록·직원교육일지(.hwp)가 들어있는 폴더 선택 (하위 폴더까지 모두 찾습니다)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

handle("import-org-legacy", async (event, folder) => {
  const log = (kind, text) => event.sender.send("cr:org-legacy-log", { kind, text });
  const data = store.load();

  log("info", "폴더를 뒤져 직원회의록·직원교육일지·연간계획서를 찾는 중...");
  const { meetings, trainings, plans } = await orgRecords.scanOrgLegacy(folder, (done, total) => {
    if (done % 20 === 0 || done === total) log("info", `문서 확인 중... (${done}/${total})`);
  });
  log("ok", `직원회의록 ${meetings.length}건, 직원교육일지 ${trainings.length}건, 연간계획서 ${plans.length}건을 문서로 인식했습니다.`);

  const existingMeetingFiles = new Set(data.staffMeetings.map((r) => r.importedFrom).filter(Boolean));
  const existingTrainingFiles = new Set(data.staffTrainings.map((r) => r.importedFrom).filter(Boolean));
  const existingPlanFiles = new Set(data.trainingPlans.map((r) => r.importedFrom).filter(Boolean));

  let mAdded = 0, tAdded = 0, pAdded = 0;
  for (const m of meetings) {
    if (existingMeetingFiles.has(m.sourceFile)) continue;
    data.staffMeetings.push(Object.assign(
      { id: store.newId(), createdAt: new Date().toISOString(), importedFrom: m.sourceFile }, m
    ));
    existingMeetingFiles.add(m.sourceFile);
    mAdded++;
  }
  for (const t of trainings) {
    if (existingTrainingFiles.has(t.sourceFile)) continue;
    data.staffTrainings.push(Object.assign(
      { id: store.newId(), createdAt: new Date().toISOString(), importedFrom: t.sourceFile }, t
    ));
    existingTrainingFiles.add(t.sourceFile);
    tAdded++;
  }
  for (const p of plans) {
    if (existingPlanFiles.has(p.sourceFile)) continue;
    data.trainingPlans.push(Object.assign(
      { id: store.newId(), createdAt: new Date().toISOString(), importedFrom: p.sourceFile }, p
    ));
    existingPlanFiles.add(p.sourceFile);
    pAdded++;
  }
  store.save(data);
  log("ok", `직원회의 ${mAdded}건, 직원교육 ${tAdded}건, 연간계획서 ${pAdded}건 새로 가져왔습니다. (나머지는 이미 가져온 문서라 건너뜀)`);
  return store.load();
});

/* ── 노사협의회 · 운영위원회 ──────────────────────────────── */

handle("compose-labor-draft", (_e, opts) => councilDraftEngine.buildLaborDraft(opts.year, opts.quarter, opts.seed));
handle("compose-steering-draft", (_e, opts) => councilDraftEngine.buildSteeringDraft(opts.year, opts.half, opts.seed));

handle("labor-save", (_e, record) => {
  record.createdAt = new Date().toISOString();
  return addSimple("laborCouncils", record).data;
});
handle("labor-delete", (_e, id) => deleteSimple("laborCouncils", id));

handle("steering-save", (_e, record) => {
  record.createdAt = new Date().toISOString();
  return addSimple("steeringCommittees", record).data;
});
handle("steering-delete", (_e, id) => deleteSimple("steeringCommittees", id));

handle("export-labor-hml", async (_e, opts) => {
  const result = await dialog.showSaveDialog({
    title: "노사협의회 회의록(.hml) 저장",
    defaultPath: `노사협의회 ${opts.year}.${opts.quarter}분기.hml`,
    filters: [{ name: "HWPML", extensions: ["hml"] }],
  });
  if (result.canceled || !result.filePath) return null;
  const xml = await councilHml.buildLaborHml(LABOR_TEMPLATE_PATH, opts);
  await writeFile(result.filePath, xml, "utf8");
  return result.filePath;
});

handle("export-steering-hml", async (_e, opts) => {
  const half = opts.half === 1 ? "상반기" : "하반기";
  const result = await dialog.showSaveDialog({
    title: "운영위원회 회의록(.hml) 저장",
    defaultPath: `운영위원회 ${opts.year}.${half}.hml`,
    filters: [{ name: "HWPML", extensions: ["hml"] }],
  });
  if (result.canceled || !result.filePath) return null;
  const xml = await councilHml.buildSteeringHml(STEERING_TEMPLATE_PATH, opts);
  await writeFile(result.filePath, xml, "utf8");
  return result.filePath;
});

handle("choose-council-legacy-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "노사협의회·운영위원회 회의록(.hwp)이 들어있는 폴더 선택 (하위 폴더까지 모두 찾습니다)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

handle("import-council-legacy", async (event, folder) => {
  const log = (kind, text) => event.sender.send("cr:council-legacy-log", { kind, text });
  const data = store.load();

  log("info", "폴더를 뒤져 노사협의회·운영위원회 회의록을 찾는 중...");
  const { labor, steering } = await councilRecords.scanCouncilLegacy(folder, (done, total) => {
    if (done % 20 === 0 || done === total) log("info", `문서 확인 중... (${done}/${total})`);
  });
  log("ok", `노사협의회 ${labor.length}건, 운영위원회 ${steering.length}건을 문서로 인식했습니다.`);

  const existingLaborFiles = new Set(data.laborCouncils.map((r) => r.importedFrom).filter(Boolean));
  const existingSteeringFiles = new Set(data.steeringCommittees.map((r) => r.importedFrom).filter(Boolean));

  let lAdded = 0, sAdded = 0;
  for (const l of labor) {
    if (existingLaborFiles.has(l.sourceFile)) continue;
    data.laborCouncils.push(Object.assign(
      { id: store.newId(), createdAt: new Date().toISOString(), importedFrom: l.sourceFile }, l
    ));
    existingLaborFiles.add(l.sourceFile);
    lAdded++;
  }
  for (const s of steering) {
    if (existingSteeringFiles.has(s.sourceFile)) continue;
    data.steeringCommittees.push(Object.assign(
      { id: store.newId(), createdAt: new Date().toISOString(), importedFrom: s.sourceFile }, s
    ));
    existingSteeringFiles.add(s.sourceFile);
    sAdded++;
  }
  store.save(data);
  log("ok", `노사협의회 ${lAdded}건, 운영위원회 ${sAdded}건 새로 가져왔습니다. (나머지는 이미 가져온 문서라 건너뜀)`);
  return store.load();
});

/* ── 사례회의 ──────────────────────────────────────────────── */

handle("compose-case-draft", (_e, opts) => caseDraftEngine.buildCaseDraft(opts.year, opts.period, opts.seed, opts.choices));

handle("case-save", (_e, record) => {
  record.createdAt = new Date().toISOString();
  return addSimple("caseMeetings", record).data;
});
handle("case-delete", (_e, id) => deleteSimple("caseMeetings", id));

handle("export-case-hml", async (_e, opts) => {
  const label = opts.period ? `${opts.year}.${opts.period}` : `${opts.year}`;
  const nameSuffix = opts.beneficiary ? `(${opts.beneficiary})` : "";
  const result = await dialog.showSaveDialog({
    title: "사례회의록(.hml) 저장",
    defaultPath: `사례회의 ${label}${nameSuffix}.hml`,
    filters: [{ name: "HWPML", extensions: ["hml"] }],
  });
  if (result.canceled || !result.filePath) return null;
  const xml = await caseHml.buildCaseHml(CASE_TEMPLATE_PATH, opts);
  await writeFile(result.filePath, xml, "utf8");
  return result.filePath;
});

handle("choose-case-legacy-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "사례회의록(.hwp)이 들어있는 폴더 선택 (하위 폴더까지 모두 찾습니다)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

handle("import-case-legacy", async (event, folder) => {
  const log = (kind, text) => event.sender.send("cr:case-legacy-log", { kind, text });
  const data = store.load();

  log("info", "폴더를 뒤져 사례회의록을 찾는 중...");
  const found = await caseRecords.scanCaseLegacy(folder, (done, total) => {
    if (done % 20 === 0 || done === total) log("info", `문서 확인 중... (${done}/${total})`);
  });
  log("ok", `사례회의록 ${found.length}건을 문서로 인식했습니다.`);

  // 같은 회의록이 여러 백업 폴더에 중복 보관된 경우가 많아, 파일 경로가 아니라
  // (연도·시기·일시) 조합으로 중복을 걸러낸다.
  const existingKeys = new Set(
    data.caseMeetings.map((r) => `${r.year}|${r.period || ""}|${(r.dateText || "").replace(/\s/g, "")}`)
  );
  let added = 0;
  for (const c of found) {
    const key = `${c.year}|${c.period || ""}|${(c.dateText || "").replace(/\s/g, "")}`;
    if (existingKeys.has(key)) continue;
    data.caseMeetings.push(Object.assign(
      { id: store.newId(), createdAt: new Date().toISOString(), importedFrom: c.sourceFile }, c
    ));
    existingKeys.add(key);
    added++;
  }
  store.save(data);
  log("ok", `사례회의록 ${added}건 새로 가져왔습니다. (나머지는 이미 가져온 문서와 같은 회차라 건너뜀)`);
  return store.load();
});

function todayStr() {
  const d = new Date();
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0");
}

}

module.exports = { open, store };
