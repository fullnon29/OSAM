import { readFileSync, writeFileSync } from "node:fs";
const src = readFileSync("desktop/center/center-main.src.js", "utf8").split("\n");
const startIdx = src.findIndex((l) => l.includes("데이터 읽기/쓰기"));
let body = src.slice(startIdx).join("\n");
body = body.replace(/ipcMain\.handle\(/g, "handle(");
body = body.replace(/event\.sender\.send\("([a-z-]*legacy-log)"/g, 'event.sender.send("cr:$1"');
// Claude 키: 설정 파일의 anthropicKey 를 씁니다.
body = body.replace(/return claude\.polishDraft\(data\.center\.claudeApiKey, draftText, contextNote\);/, "void data;\n  return claude.polishDraft(opts.getAnthropicKey(), draftText, contextNote);");
body = body.replace(/handle\("save-api-key", \(_e, key\) => \{[\s\S]*?\n\}\);/, 'handle("save-api-key", () => true); // 키는 서류 정리 도구의 설정 파일(anthropicKey)을 씁니다.');
body = body.replace(/handle\("import-data-backup", async \(\) => \{([\s\S]*?)store\.save\(parsed\);/, 'handle("import-data-backup", async () => {$1store.merge(parsed); // 서버·이 PC 의 기록은 지우지 않고 합칩니다.');
body = body.replace(/handle\("reset-data", \(\) => \{[\s\S]*?\n\}\);/, 'handle("reset-data", () => { throw new Error("서버에서 함께 쓰는 기록이라 이 화면에서 한꺼번에 지울 수 없습니다. 기록은 하나씩 지워 주세요."); });');
const head = `// 센터 기록 도우미 — 서류 정리 도구에 합친 판의 메인 프로세스 쪽.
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

`;
// 닫는 중괄호는 파일 끝에서 처리
const tail = `
}

module.exports = { open, store };
`;
writeFileSync("desktop/center/center-main.js", head + body + tail, "utf8");
console.log("ok", (head + body + tail).split("\n").length);
