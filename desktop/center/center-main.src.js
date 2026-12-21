// 센터 기록 도우미 (오프라인판) - 메인 프로세스.
// 참고: https://sdot0521.mycafe24.com/center/ 의 UI·기능을 오프라인 데스크톱
// 앱으로 옮긴 것. 데이터는 이 컴퓨터 안(userData\data.json)에만 저장되며
// 서버로 전송되지 않는다. 인터넷이 연결되어 있고 API 키가 설정된 경우에만
// Claude API 로 초안을 다듬는 선택 기능을 쓸 수 있다.

const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { writeFileSync } = require("node:fs");
const { writeFile, readFile } = require("node:fs/promises");
const path = require("node:path");

const store = require("./store.js");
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

const LABOR_TEMPLATE_PATH = path.join(__dirname, "template-labor.hml");
const STEERING_TEMPLATE_PATH = path.join(__dirname, "template-steering.hml");
const CASE_TEMPLATE_PATH = path.join(__dirname, "template-case.hml");

const MEETING_TEMPLATE_PATH = path.join(__dirname, "template-meeting.hml");
const TRAINING_TEMPLATE_PATH = path.join(__dirname, "template-training.hml");
const PLAN_TEMPLATE_PATH = path.join(__dirname, "template-plan.hml");

const TEMPLATE_PATH = path.join(__dirname, "template.hml");

/** 진단 기록: 화면이 멈추거나 조작이 안 될 때 원인을 알 수 있도록 data 폴더의 진단로그.txt 에 남긴다. */
function diagLog(msg) {
  try {
    const fsx = require("node:fs");
    const dir = resolveDataDir();
    fsx.mkdirSync(dir, { recursive: true });
    fsx.appendFileSync(path.join(dir, "진단로그.txt"), new Date().toISOString() + " " + msg + "\n", "utf8");
  } catch (e) {
    // 기록 실패는 무시
  }
}
process.on("uncaughtException", (e) => diagLog("[메인 오류] " + (e && e.stack ? e.stack : e)));
process.on("unhandledRejection", (e) => diagLog("[메인 처리되지 않은 오류] " + (e && e.stack ? e.stack : e)));

function createWindow() {
  const win = new BrowserWindow({
    width: 1180,
    height: 820,
    title: "센터 기록 도우미 (오프라인판)",
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  win.setMenuBarVisibility(false);
  const wc = win.webContents;
  // 화면(렌더러) 오류·무응답·종료를 진단로그.txt 에 남긴다.
  wc.on("console-message", (ev) => {
    // Electron 35+ : 이벤트 객체의 level/message/lineNumber/sourceId 만 사용한다. (낱개 인자는 deprecated)
    if (!ev || ev.message === undefined) return;
    const isErr = ev.level === "error" || (typeof ev.level === "number" && ev.level >= 3);
    if (isErr) diagLog("[화면 오류] " + ev.message + " (" + path.basename(String(ev.sourceId || "")) + ":" + ev.lineNumber + ")");
  });
  wc.on("render-process-gone", (_e, d) => diagLog("[화면 프로세스 종료] " + JSON.stringify(d)));
  wc.on("did-fail-load", (_e, code, desc) => diagLog("[화면 불러오기 실패] " + code + " " + desc));
  win.on("unresponsive", () => diagLog("[응답 없음] 창이 응답하지 않습니다"));
  win.on("responsive", () => diagLog("[응답 회복]"));
  // F12: 개발자 도구 (화면 오류 확인용)
  wc.on("before-input-event", (_e, input) => {
    if (input.type === "keyDown" && input.key === "F12") wc.toggleDevTools();
  });
  diagLog("[시작] pid " + process.pid + " / 실행 파일 " + process.execPath + " / 데이터 폴더 " + resolveDataDir() + " / userData " + app.getPath("userData"));
  win.loadFile(path.join(__dirname, "index.html"));
  return win;
}

/**
 * 데이터 저장 위치를 정한다.
 *
 * portable exe로 실행 중이면(electron-builder가 PORTABLE_EXECUTABLE_DIR 을
 * 자동으로 넣어준다) exe 파일이 실제로 놓인 폴더 옆에 저장한다 — 공유폴더에
 * exe를 올려두면 어느 컴퓨터에서 실행하든 같은 데이터를 보게 하기 위함이다.
 * 개발 모드(electron .)에서는 이 값이 없으므로 평소처럼 사용자 개인 폴더를 쓴다.
 */
function resolveDataDir() {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portableDir) {
    const dir = path.join(portableDir, "data");
    try {
      require("node:fs").mkdirSync(dir, { recursive: true });
    } catch (e) {
      // 무시 - store.save() 에서 다시 시도됨
    }
    return dir;
  }
  return app.getPath("userData");
}

// ── 캐시·세션 폴더 고정 + 중복 실행 방지 ──────────────────────────────
// 윈도우에서 이전 실행이 완전히 종료되지 않고 남아 있으면 Chromium 이 캐시 폴더를 쓰지 못해
// "Unable to move the cache ... (0x5)" 오류가 나고 화면이 제대로 동작하지 않을 수 있다.
// → 캐시·세션 폴더를 이 프로그램 폴더 안(userData)으로 고정하고, 이미 실행 중이면 알리고 종료한다.
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  try { app.setPath("userData", path.join(process.env.PORTABLE_EXECUTABLE_DIR, "userData")); } catch (e) { /* 무시 */ }
}
app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
const gotInstanceLock = app.requestSingleInstanceLock();
diagLog("[잠금] pid " + process.pid + " 결과 " + gotInstanceLock);
if (!gotInstanceLock) {
  diagLog("[중복 실행] 이미 실행 중인 센터기록도우미가 있어 이 실행을 종료합니다");
  app.whenReady().then(() => {
    dialog.showErrorBox(
      "센터 기록 도우미",
      "이미 실행 중이거나 이전 실행이 완전히 종료되지 않았습니다.\n\n작업 관리자(Ctrl+Shift+Esc)에서 '센터기록도우미' 또는 'Electron' 프로세스를 모두 '작업 끝내기' 한 뒤 다시 실행해 주세요."
    );
    app.quit();
  });
} else {
  app.on("second-instance", () => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
  });
}

app.whenReady().then(() => {
  if (!gotInstanceLock) return;
  store.init(resolveDataDir());
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/* ── 데이터 읽기/쓰기 ───────────────────────────────────────── */

ipcMain.handle("data-load", () => store.load());

ipcMain.handle("data-save-center", (_e, center) => {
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

ipcMain.handle("staff-add", (_e, item) => addSimple("staff", item).data);
ipcMain.handle("staff-update", (_e, id, patch) => updateSimple("staff", id, patch));
ipcMain.handle("staff-delete", (_e, id) => deleteSimple("staff", id));

ipcMain.handle("beneficiary-add", (_e, item) => addSimple("beneficiaries", item).data);
ipcMain.handle("beneficiary-update", (_e, id, patch) => updateSimple("beneficiaries", id, patch));
ipcMain.handle("beneficiary-delete", (_e, id) => deleteSimple("beneficiaries", id));

ipcMain.handle("counselor-add", (_e, item) => addSimple("counselors", item).data);
ipcMain.handle("counselor-delete", (_e, id) => deleteSimple("counselors", id));

ipcMain.handle("bulk-add-staff-text", (_e, text) => {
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

ipcMain.handle("bulk-add-beneficiary-text", (_e, text) => {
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

ipcMain.handle("import-staff-excel", async () => {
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

ipcMain.handle("import-beneficiary-excel", async () => {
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

ipcMain.handle("download-staff-template", async () => {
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

ipcMain.handle("download-beneficiary-template", async () => {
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

ipcMain.handle("export-staff-status-xlsx", async (_e, year) => {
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

ipcMain.handle("compose-staff-draft", (_e, opts) => {
  const content = draftEngine.buildStaffContent(
    opts.name, opts.year, opts.quarter, opts.method, opts.answers, opts.topics, opts.seed, opts.actionNeeded
  );
  return content;
});

ipcMain.handle("compose-staff-example-draft", (_e, opts) => {
  const content = draftEngine.buildStaffExampleContent(
    opts.name, opts.year, opts.quarter, opts.method, opts.topics, opts.seed, opts.actionNeeded
  );
  return content;
});

ipcMain.handle("compose-beneficiary-draft", (_e, opts) => {
  const content = draftEngine.buildBeneficiaryContent(
    opts.name, opts.year, opts.month, opts.reason, opts.method, opts.condition, opts.answers
  );
  return content;
});

/* ── 상담 기록 저장 ────────────────────────────────────────── */

ipcMain.handle("staff-consult-save", (_e, record) => {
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
ipcMain.handle("staff-consult-delete", (_e, id) => deleteSimple("staffConsults", id));

ipcMain.handle("beneficiary-consult-save", (_e, record) => {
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
ipcMain.handle("beneficiary-consult-delete", (_e, id) => deleteSimple("beneficiaryConsults", id));

/* ── Claude 다듬기 ─────────────────────────────────────────── */

ipcMain.handle("claude-check-online", () => claude.isOnline());
ipcMain.handle("claude-polish", async (_e, draftText, contextNote) => {
  const data = store.load();
  return claude.polishDraft(data.center.claudeApiKey, draftText, contextNote);
});
ipcMain.handle("save-api-key", (_e, key) => {
  const data = store.load();
  data.center.claudeApiKey = key;
  store.save(data);
  return true;
});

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

ipcMain.handle("export-staff-hml", async (_e, opts) => {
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

ipcMain.handle("export-data-backup", async () => {
  const result = await dialog.showSaveDialog({
    title: "백업 파일 저장", defaultPath: `센터기록도우미_백업_${todayStr()}.json`,
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  if (result.canceled || !result.filePath) return null;
  writeFileSync(result.filePath, JSON.stringify(store.load(), null, 1), "utf8");
  return result.filePath;
});

ipcMain.handle("import-data-backup", async () => {
  const result = await dialog.showOpenDialog({
    title: "백업 파일 불러오기", filters: [{ name: "JSON", extensions: ["json"] }], properties: ["openFile"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const parsed = JSON.parse(await readFile(result.filePaths[0], "utf8"));
  store.save(parsed);
  return store.load();
});

ipcMain.handle("reset-data", () => {
  store.save(JSON.parse(JSON.stringify(store.EMPTY)));
  return store.load();
});

ipcMain.handle("open-path", (_e, p) => shell.showItemInFolder(p));

/* ── 과거 상담기록 가져오기 ─────────────────────────────────── */

ipcMain.handle("choose-legacy-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "과거 상담일지(.hml/.hwp)가 들어있는 폴더 선택 (하위 폴더까지 모두 찾습니다)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

ipcMain.handle("choose-legacy-roster", async () => {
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

ipcMain.handle("import-legacy-records", async (event, opts) => {
  const log = (kind, text) => event.sender.send("legacy-log", { kind, text });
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

ipcMain.handle("compose-meeting-draft", (_e, opts) => orgDraftEngine.buildMeetingDraft(opts.year, opts.month, opts.seed));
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

ipcMain.handle("compose-training-draft", (_e, opts) => {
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
ipcMain.handle("training-check", (_e, opts) => {
  const data = store.load();
  const plan = trainingPlanOf(data, opts.year);
  const monthPlan = plan ? orgPlan.getMonthPlan(plan.items, opts.month) : null;
  return orgDraftEngine.checkTrainingAgainstPlan(opts.content, monthPlan);
});

// 연도의 연간계획 불러오기: 등록된 계획이 있으면 그것, 없으면 전년도와 다르게 자동 구성한 제안
ipcMain.handle("plan-get", (_e, opts) => {
  const data = store.load();
  const rec = trainingPlanOf(data, opts.year);
  const prev = prevConfigOf(data, opts.year);
  const config = rec ? planConfigOf(rec) : orgPlan.composeConfig(opts.year, prev);
  return { registered: !!rec, config: config, diff: orgPlan.configDiff(config, prev), prevYear: opts.year - 1, hasPrev: !!prev };
});

// 자동 구성(저장하지 않고 제안만): 항상 새로 구성한다
ipcMain.handle("plan-compose", (_e, opts) => {
  const data = store.load();
  const prev = prevConfigOf(data, opts.year);
  const config = orgPlan.composeConfig(opts.year, prev);
  return {
    registered: false, hasRegistered: !!trainingPlanOf(data, opts.year), config: config,
    diff: orgPlan.configDiff(config, prev), prevYear: opts.year - 1, hasPrev: !!prev,
  };
});

// 편집표의 주제 선택 목록 (지침 / 법정의무교육(집합) / 행정·제도 안내)
ipcMain.handle("plan-topics", () => ({ topics: orgPlan.PLAN_TOPICS, kinds: orgPlan.PLAN_KIND_LABEL }));

ipcMain.handle("plan-save-config", (_e, opts) => {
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

ipcMain.handle("plan-export-hml", async (_e, opts) => {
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

ipcMain.handle("import-training-plan-hml", async () => {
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

ipcMain.handle("meeting-save", (_e, record) => {
  record.createdAt = new Date().toISOString();
  return addSimple("staffMeetings", record).data;
});
ipcMain.handle("meeting-delete", (_e, id) => deleteSimple("staffMeetings", id));

ipcMain.handle("training-save", (_e, record) => {
  record.createdAt = new Date().toISOString();
  return addSimple("staffTrainings", record).data;
});
ipcMain.handle("training-delete", (_e, id) => deleteSimple("staffTrainings", id));

ipcMain.handle("training-plan-save", (_e, record) => {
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
ipcMain.handle("training-plan-delete", (_e, id) => deleteSimple("trainingPlans", id));

ipcMain.handle("export-meeting-hml", async (_e, opts) => {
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

ipcMain.handle("export-training-hml", async (_e, opts) => {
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

ipcMain.handle("choose-org-legacy-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "직원회의록·직원교육일지(.hwp)가 들어있는 폴더 선택 (하위 폴더까지 모두 찾습니다)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

ipcMain.handle("import-org-legacy", async (event, folder) => {
  const log = (kind, text) => event.sender.send("org-legacy-log", { kind, text });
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

ipcMain.handle("compose-labor-draft", (_e, opts) => councilDraftEngine.buildLaborDraft(opts.year, opts.quarter, opts.seed));
ipcMain.handle("compose-steering-draft", (_e, opts) => councilDraftEngine.buildSteeringDraft(opts.year, opts.half, opts.seed));

ipcMain.handle("labor-save", (_e, record) => {
  record.createdAt = new Date().toISOString();
  return addSimple("laborCouncils", record).data;
});
ipcMain.handle("labor-delete", (_e, id) => deleteSimple("laborCouncils", id));

ipcMain.handle("steering-save", (_e, record) => {
  record.createdAt = new Date().toISOString();
  return addSimple("steeringCommittees", record).data;
});
ipcMain.handle("steering-delete", (_e, id) => deleteSimple("steeringCommittees", id));

ipcMain.handle("export-labor-hml", async (_e, opts) => {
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

ipcMain.handle("export-steering-hml", async (_e, opts) => {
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

ipcMain.handle("choose-council-legacy-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "노사협의회·운영위원회 회의록(.hwp)이 들어있는 폴더 선택 (하위 폴더까지 모두 찾습니다)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

ipcMain.handle("import-council-legacy", async (event, folder) => {
  const log = (kind, text) => event.sender.send("council-legacy-log", { kind, text });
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

ipcMain.handle("compose-case-draft", (_e, opts) => caseDraftEngine.buildCaseDraft(opts.year, opts.period, opts.seed, opts.choices));

ipcMain.handle("case-save", (_e, record) => {
  record.createdAt = new Date().toISOString();
  return addSimple("caseMeetings", record).data;
});
ipcMain.handle("case-delete", (_e, id) => deleteSimple("caseMeetings", id));

ipcMain.handle("export-case-hml", async (_e, opts) => {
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

ipcMain.handle("choose-case-legacy-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "사례회의록(.hwp)이 들어있는 폴더 선택 (하위 폴더까지 모두 찾습니다)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

ipcMain.handle("import-case-legacy", async (event, folder) => {
  const log = (kind, text) => event.sender.send("case-legacy-log", { kind, text });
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
