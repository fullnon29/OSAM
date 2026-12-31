// 오샘 서류 정리 도구 (윈도우 프로그램).
//
// 웹으로는 할 수 없는 일만 맡습니다: 내 컴퓨터의 폴더를 통째로 훑어
// 수급자 서류를 읽고 올리는 일입니다(요구사항 11: 로컬 우선).
// 읽고 판별하고 올리는 과정은 웹앱·명령어 스크립트와 같은 코드를 씁니다.

import { app, BrowserWindow, dialog, ipcMain, Notification, shell } from "electron";
import { spawn } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { findDocuments, importDocuments } from "../src/lib/documents/import-runner";
import {
  clearPortalSession,
  closePortal,
  dumpPortalStructure,
  setDownloadPostProcess,
  isPortalOpen,
  isRecording,
  openPortal,
  requestStop,
  setPanelHidden,
  setPanelWindow,
  setPortalOptions,
  runAutomation,
  startRecording,
  stopRecording,
} from "./portal";
import { requestRecordStop, runRecordDownload } from "./record";
import { applyRfid, getLastRevertFile, getLastSurvey, peekSurveyState, probeRfid, requestRfidStop, revertRfid, surveyRfid, type RfidLog } from "./rfid";
import { stamp } from "./rfid-report";
import { findInputFiles, runBangmun, setPortalDir, suggestHolidays, type BmLog } from "./bangmun";
import { packagedResourceDir } from "./runtime-files";
import {
  exportXlsx, fillFromSchedule, importRows, listHistory, loadTable, mergeRows, restoreHistory, saveTable, setRefProvider, type RefRow,
} from "./reftable";
import { listHistoryShared, loadShared, restoreHistoryShared, saveShared, uploadLocalToShared } from "./reftable-db";
import { buildCandidates, type PlanInput } from "./ref-from-plan";
import { readSchedule } from "./schedule-plan";
import {
  downloadScheduleFromPortal, ensureDir, latestScheduleFile, makeLogger, previewSchedule, publishSchedule,
  pruneFiles, pruneScheduleFiles, scheduleLogFile, type SyncLog,
} from "./schedule-sync";
import { readRoster } from "./staff-roster";
import { planContracts, makeContracts, type ContractKind } from "./contract-batch";
import { getRules, saveRules, validateRules } from "./contract-rules";
import type { ContractRules } from "./contract-types";
import { applyStaff, createStaffAccount, loadProfiles, logPlan, planStaff } from "./staff-sync";
import { applyCares, logCarePlan, planCares } from "./care-match";
import { requestPlanStop, runPlanDownload } from "./plan-download";
import { requestIyongStop, runIyongDownload } from "./iyong-download";
import { parseIyongFile } from "./iyong-parse";
import { claimRun, ensureRfidScreen, finishRun, plansFor, runOne, weeklyRecorded, machineName } from "./auto-rfid";
import { portalState } from "./schedule-sync";
import { findMissingMonths, prevMonth, runWorklogMonth, uploadNeeds } from "./needs-tools";
import * as assessCore from "./assess-core";
import * as careCore from "./care-core";
import { runFlowCheck, checkRecipient, checkLink } from "./flow-batch";
import { runMonitoringDownload, requestMonStop } from "./mon-download";
import { sortDownloadedPdf } from "./download-sort";
import { parsePlanFile } from "./plan-parse";
import { importPlan } from "./plan-import";
import { writeWorkbook } from "./xlsx";
import { APP_REFERENCE } from "./rfid";
import { rewriteStatusReport, type ReportFormat } from "./status-report";

let db: SupabaseClient | null = null;
let cancelRequested = false;

/**
 * 접속 정보는 프로그램에 넣지 않고 설정 파일에서 읽습니다.
 * 열쇠가 실행파일에 박혀 배포되면 회수할 수 없기 때문입니다.
 * 설치본은 settings.json 을, 개발 중에는 저장소의 .env.local 을 씁니다.
 */
function loadSettings(): { url: string; key: string } | null {
  const settingsFile = path.join(app.getPath("userData"), "settings.json");
  if (existsSync(settingsFile)) {
    const parsed = JSON.parse(readFileSync(settingsFile, "utf8"));
    if (parsed.url && parsed.key) return { url: parsed.url, key: parsed.key };
  }

  const envFile = path.join(process.cwd(), ".env.local");
  if (existsSync(envFile)) {
    const env = Object.fromEntries(
      readFileSync(envFile, "utf8").split("\n").map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"))
        .map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1)]; })
    );
    if (env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SECRET_KEY) {
      return { url: env.NEXT_PUBLIC_SUPABASE_URL, key: env.SUPABASE_SECRET_KEY };
    }
  }
  return null;
}

/**
 * 자주 쓰는 폴더는 기억해 둡니다.
 *
 * 매번 다시 고르게 하면 번거롭고, 엉뚱한 폴더를 고를 위험도 있습니다.
 * 접속 열쇠가 든 settings.json 과는 따로 둡니다.
 */
type Prefs = {
  /** 새 앱 메모가 오면 컴퓨터 알림을 띄울지(기본 켬) */
  memoNotify?: boolean;
  /** 서류정리 도구에서 올린 공지를 폰에 푸시로 알릴 때 쓰는 암호(GUIDE_CRON_SECRET) */
  noticeKey?: string;
  downloadDir?: string;
  importDir?: string;
  referenceFile?: string;
  /** 기준표 파일 경로를 바꾼 기록(되돌리기용, 최근 것이 끝) */
  referenceFileHistory?: { file: string; at: string; why: string }[];
  bangmunDir?: string;
  bangmunRefDir?: string;
  bangmunHolidays?: Record<string, string>;
  /** 자동 실행을 처음 켜 보았는지(켠 뒤 사용자가 끄면 다시 켜지 않기 위해) */
  autoStartInit?: boolean;
  /** 포털 로그인 화면에 채울 장기요양기관기호(11자리)와 자동 입력 여부 */
  orgCode?: string;
  orgAutofill?: boolean;
  /** 평가 길잡이 앱 일정 연동: 매일 정해진 시각에 포털에서 일정계획을 받아 게시 */
  schedSync?: { enabled: boolean; time: string; lastOk?: string; reason?: string };
  /** RFID 자동 점검(1단계: 점검만). 그날 포털에 로그인해 업무 화면이 열리면 처음 한 번 돕니다. */
  rfidAuto?: { enabled: boolean; lastDay?: string; lastNote?: string; lastAt?: string };
  /** 최신 욕구사정 파일을 고르던 폴더 */
  needsDir?: string;
  /** 욕구사정 도우미에서 고른 작성자(사회복지사) */
  assessAuthorId?: string;
  /** 전월 업무수행일지 확인: 마지막으로 확인한 달, 알림을 이미 띄운 달 */
  worklogCheck?: { month?: string; at?: string; remindedMonth?: string };
};

function prefsFile(): string {
  return path.join(app.getPath("userData"), "prefs.json");
}

function loadPrefs(): Prefs {
  try {
    return JSON.parse(readFileSync(prefsFile(), "utf8")) as Prefs;
  } catch {
    return {};
  }
}

function savePrefs(patch: Prefs): void {
  try {
    writeFileSync(prefsFile(), JSON.stringify({ ...loadPrefs(), ...patch }, null, 1), "utf8");
  } catch {
    // 저장하지 못해도 동작에는 지장이 없습니다.
  }
}

/**
 * Google Gemini API 키를 읽습니다(무료 사용량 안에서 쓰려고 Gemini를 씁니다).
 * 설정 파일을 먼저 보고, 없으면 개발 중 .env.local 을 봅니다.
 * 접속 열쇠와 같은 이유로 실행파일에는 넣지 않습니다.
 */
function loadGeminiKey(): string | null {
  const settingsFile = path.join(app.getPath("userData"), "settings.json");
  if (existsSync(settingsFile)) {
    const parsed = JSON.parse(readFileSync(settingsFile, "utf8"));
    if (parsed.geminiKey) return parsed.geminiKey;
  }

  const envFile = path.join(process.cwd(), ".env.local");
  if (existsSync(envFile)) {
    const env = Object.fromEntries(
      readFileSync(envFile, "utf8").split("\n").map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"))
        .map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1)]; })
    );
    if (env.GEMINI_API_KEY) return env.GEMINI_API_KEY;
  }
  return null;
}

/**
 * 시설 내부 공유용 설치파일은 접속 설정(settings.json)을 resources 폴더에 함께 담습니다.
 * 이 컴퓨터에 설정이 없거나 비어 있으면 첫 실행 때 그 파일에서 가져다 놓습니다(이미 있는 값은 덮어쓰지 않고, 빠진 항목만 채웁니다).
 * 설정이 든 설치파일은 시설 밖으로 내보내지 않습니다.
 */
(function seedSettingsFromInstaller(): void {
  try {
    const src = path.join(process.resourcesPath, "settings.json");
    if (!existsSync(src)) return;
    const bundled = JSON.parse(readFileSync(src, "utf8")) as Record<string, unknown>;
    const dest = path.join(app.getPath("userData"), "settings.json");
    let current: Record<string, unknown> = {};
    if (existsSync(dest)) {
      try { current = JSON.parse(readFileSync(dest, "utf8")) as Record<string, unknown>; } catch { current = {}; }
    }
    let changed = false;
    for (const [k, v] of Object.entries(bundled)) {
      if (v && !current[k]) { current[k] = v; changed = true; }
    }
    if (changed) {
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, JSON.stringify(current, null, 2), "utf8");
    }
  } catch {
    /* 설정을 가져오지 못하면 예전처럼 「접속 설정을 찾을 수 없습니다」 안내가 뜹니다 */
  }
})();

function getDb(): SupabaseClient {
  if (db) return db;
  const settings = loadSettings();
  if (!settings) {
    // 원인을 가를 수 있게 무엇을 보았는지 함께 적습니다(값은 적지 않습니다).
    const file = path.join(app.getPath("userData"), "settings.json");
    let seen = "파일 없음";
    if (existsSync(file)) {
      try {
        const p = JSON.parse(readFileSync(file, "utf8"));
        seen = `파일 있음 · 열쇠 이름 ${Object.keys(p).join(",")} · url ${p.url ? "있음" : "비어 있음"} · key ${p.key ? "있음" : "비어 있음"}`;
      } catch (e) {
        seen = "파일 있음 · 읽다가 오류: " + String(e);
      }
    }
    throw new Error(
      `접속 설정을 찾을 수 없습니다.\n${file} 파일에 ` +
        `{"url": "...", "key": "..."} 형태로 넣어 주세요. (확인한 것: ${seen})`
    );
  }
  db = createClient(settings.url, settings.key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return db;
}

let mainWin: BrowserWindow | null = null;

function createWindow() {
  const win = new BrowserWindow({
    width: 900,
    height: 700,
    title: "오샘 서류 정리 도구",
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, "index.html"));

  // 본 창을 닫으면 포털 창도 함께 닫습니다.
  // 포털 창이 남아 있으면 프로그램이 계속 살아 있어, 닫은 줄 알고 계셔도
  // 실제로는 돌아가고 있게 됩니다.
  win.on("close", () => {
    requestStop();
    requestRfidStop();
    closePortal();
  });
  win.on("closed", () => {
    mainWin = null;
  });
  mainWin = win;
  // 포털을 열면 이 창을 화면 오른쪽 패널로 붙이고, 숨기기·다시 보이기 상태를 화면에 알립니다.
  setPanelWindow(win, (docked, hidden) => {
    if (!win.isDestroyed()) win.webContents.send("panel-state", { docked, hidden });
  });
  return win;
}

/** 작업 폴더 기본값: 문서\오샘서류정리. 처음 한 번 정해 두면 매번 폴더를 고르지 않아도 됩니다. */
function ensureDefaults(): void {
  const p = loadPrefs();
  const patch: Prefs = {};
  if (!p.downloadDir) {
    const dir = path.join(app.getPath("documents"), "오샘서류정리");
    try {
      mkdirSync(dir, { recursive: true });
      patch.downloadDir = dir;
    } catch (e) {
      logCrash("작업 폴더를 만들지 못했습니다: " + String(e));
    }
  }
  if (p.orgAutofill === undefined) patch.orgAutofill = true;
  const workDir = patch.downloadDir ?? p.downloadDir;
  if (!p.bangmunDir && workDir) {
    const dir = path.join(workDir, "방문요양기록지");
    try { mkdirSync(dir, { recursive: true }); patch.bangmunDir = dir; } catch { /* 고르게 둡니다 */ }
  }
  if (!p.schedSync) patch.schedSync = { enabled: false, time: "10:00" };
  if (Object.keys(patch).length) savePrefs(patch);
  const now = loadPrefs();
  setPortalOptions({ orgCode: now.orgCode ?? "", orgAutofill: now.orgAutofill ?? true });
  if (now.downloadDir) setPortalDir(now.downloadDir);
}

/* ── 컴퓨터를 켤 때 자동 실행 ───────────────────────────────────
   설치본·포터블 exe 로 실행 중일 때만 등록합니다(개발 중 electron.exe 를 등록하면 안 됩니다).
   포터블은 실행 때 임시 폴더에 풀려 execPath 가 매번 달라지므로, 원래 exe 경로(PORTABLE_EXECUTABLE_FILE)를 씁니다. */
function startupExe(): string {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}
/**
 * 새 버전을 설치·실행할 때마다 「컴퓨터를 켤 때 자동 실행」 등록이 옛 exe 를 가리키지 않게 바로잡습니다.
 * (등록은 처음 한 번만 하므로, 버전마다 파일 이름이 바뀌면 옛 파일을 지웠을 때 자동 실행이 깨집니다.)
 * 사용자가 끈 경우(등록 자체가 없음)에는 손대지 않습니다.
 */
function refreshAutoStartPath(): void {
  if (!app.isPackaged) return;
  try {
    const items = (app.getLoginItemSettings() as unknown as { launchItems?: { path: string; enabled: boolean }[] }).launchItems ?? [];
    const cur = startupExe().toLowerCase();
    const clean = (p: string) => p.replace(/"/g, "").trim().toLowerCase();
    const enabled = items.filter((i) => i.enabled);
    if (enabled.length && !enabled.some((i) => clean(i.path) === cur)) {
      app.setLoginItemSettings({ openAtLogin: true, path: startupExe() });
    }
  } catch (e) {
    logCrash("자동 실행 경로를 갱신하지 못했습니다: " + String(e));
  }
}

function autoStartEnabled(): boolean {
  if (!app.isPackaged) return false;
  try {
    return app.getLoginItemSettings({ path: startupExe() }).openAtLogin;
  } catch {
    return false;
  }
}
function setAutoStart(on: boolean): boolean {
  if (!app.isPackaged) return false;
  try {
    app.setLoginItemSettings({ openAtLogin: on, path: startupExe() });
  } catch (e) {
    logCrash("setLoginItemSettings 실패: " + String(e));
  }
  return autoStartEnabled();
}

/** 지난번 저장 폴더가 있으면 앱이 뜨자마자 포털 창을 함께 엽니다. 로그인은 직접 하십니다. */
function openPortalOnStart(win: BrowserWindow): void {
  const dir = loadPrefs().downloadDir;
  if (!dir) return; // 저장 폴더를 아직 안 골랐으면 열지 않습니다(받은 파일을 둘 곳이 없음).
  try {
    openPortal(dir, (e) => {
      if (!win.isDestroyed()) win.webContents.send("portal-download", e);
    });
  } catch (e) {
    logCrash("시작 때 포털 열기 실패: " + String(e));
  }
}

/**
 * 상태보고서 문구 도우미는 따로 뜨는 창입니다.
 *
 * 본 창의 카드 중 하나로 눌러서 열지만, 본 창과 독립된 창이라 본 창을 닫아도
 * 같이 닫히지 않습니다. 여러 어르신 서류를 오가며 계속 켜 두고 쓰는 용도라
 * 본 창의 다른 작업(가져오기·RFID 등)과 묶어 둘 이유가 없습니다.
 */
let statusWin: BrowserWindow | null = null;

function createStatusWindow() {
  if (statusWin && !statusWin.isDestroyed()) {
    statusWin.focus();
    return;
  }
  statusWin = new BrowserWindow({
    width: 1040,
    height: 760,
    title: "오샘 상태보고서 문구 도우미",
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  statusWin.setMenuBarVisibility(false);
  statusWin.loadFile(path.join(__dirname, "status-report.html"));
  statusWin.on("closed", () => {
    statusWin = null;
  });
}

// 자동 실행과 손으로 켠 것이 겹쳐도 한 개만 뜨게 합니다. 두 번째로 켜면 떠 있는 창을 앞으로 가져옵니다.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWin && !mainWin.isDestroyed()) {
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.focus();
    }
  });
}

app.whenReady().then(() => {
  if (!gotLock) return;
  ensureDefaults();
  const win = createWindow();
  // 처음 한 번만 자동 실행을 켭니다. 그 뒤로는 사용자가 화면에서 끈 것을 존중합니다.
  if (app.isPackaged && !loadPrefs().autoStartInit) {
    setAutoStart(true);
    savePrefs({ autoStartInit: true });
  }
  win.webContents.once("did-finish-load", () => openPortalOnStart(win));
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

ipcMain.handle("org-get", () => {
  const p = loadPrefs();
  return { orgCode: p.orgCode ?? "", orgAutofill: p.orgAutofill ?? true };
});
ipcMain.handle("org-set", (_e, orgCode: string, orgAutofill: boolean) => {
  const code = String(orgCode ?? "").replace(/\s|-/g, "");
  if (code && !/^\d{11}$/.test(code)) return { error: "기관기호는 숫자 11자리입니다." };
  savePrefs({ orgCode: code, orgAutofill: !!orgAutofill });
  setPortalOptions({ orgCode: code, orgAutofill: !!orgAutofill });
  return { orgCode: code, orgAutofill: !!orgAutofill };
});
ipcMain.handle("work-dir-open", () => {
  const dir = loadPrefs().downloadDir;
  if (dir) void shell.openPath(dir);
  return { dir: dir ?? null };
});
ipcMain.handle("panel-hide", () => {
  setPanelHidden(true);
});
ipcMain.on("panel-show", () => setPanelHidden(false));

ipcMain.handle("autostart-get", () => ({ packaged: app.isPackaged, enabled: autoStartEnabled() }));
ipcMain.handle("autostart-set", (_e, on: boolean) => ({ packaged: app.isPackaged, enabled: setAutoStart(!!on) }));

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// RFID 점검처럼 포털 창을 오래 붙잡고 있는 작업 중 화면(렌더러)이 메모리
// 부족 등으로 죽으면, 전에는 아무 흔적도 없이 프로그램이 통째로 사라졌다
// (2026-09-29). 여기서 잡히는 경우는 최소한 이 파일에 남긴다. 다만 운영체제가
// 프로그램 전체를 강제 종료하는 경우(전체 메모리 고갈 등)는 이 프로세스 자신도
// 함께 죽으므로 여기서도 잡히지 않을 수 있다 — 그 경우를 줄이려면 rfid.ts의
// 배치 크기·쉬는 시간을 조정하거나, 점검 범위를 더 잘게 나누는 수밖에 없다.
function crashLogFile(): string {
  return path.join(app.getPath("userData"), "crash-log.txt");
}
function logCrash(line: string): void {
  const stamped = `[${new Date().toISOString()}] ${line}\n`;
  try {
    appendFileSync(crashLogFile(), stamped, "utf8");
  } catch {
    /* 로그조차 못 남기면 그냥 넘어간다 */
  }
  console.error(stamped);
}
app.on("render-process-gone", (_event, wc, details) => {
  logCrash(
    `render-process-gone url=${wc.getURL()} reason=${details.reason} exitCode=${details.exitCode}`
  );
});
app.on("child-process-gone", (_event, details) => {
  logCrash(
    `child-process-gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`
  );
});

ipcMain.handle("get-prefs", () => loadPrefs());

ipcMain.handle("choose-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "서류가 들어 있는 폴더를 선택하세요",
    defaultPath: loadPrefs().importDir,
    properties: ["openDirectory"],
  });
  if (result.canceled) return null;
  savePrefs({ importDir: result.filePaths[0] });
  return result.filePaths[0];
});

ipcMain.handle("scan-folder", async (_e, dir: string) => {
  const files = await findDocuments(dir);
  return { count: files.length };
});

/* ── 욕구사정 도우미 (앱 안에서 직접) ───────────────────────────
   웹(서버)을 거치지 않고 이 프로그램이 Supabase 와 AI(Anthropic)를 바로 부릅니다. 서버 응답을 기다리지 않아 빠릅니다.
   서식·초안·AI 글투·공단 평가 점검·내보내기는 웹과 같은 코드(src/lib)를 씁니다. 작성자는 창 위쪽에서 고릅니다.
   내보낸 파일(워드·PDF·한글)은 작업 폴더\욕구사정\ 에 저장합니다. */
function loadAnthropicKey(): string | null {
  try {
    const parsed = JSON.parse(readFileSync(path.join(app.getPath("userData"), "settings.json"), "utf8"));
    return parsed.anthropicKey ? String(parsed.anthropicKey) : null;
  } catch {
    return null;
  }
}

/** 욕구사정 도우미가 쓰는 환경(자원 폴더·AI 키)을 맞춥니다. */
function prepareAssessEnv(): void {
  process.env.OSAM_ASSET_ROOT = app.isPackaged ? packagedResourceDir("assets", "fonts") :path.join(app.getAppPath(), "..", "src", "assets");
  const key = loadAnthropicKey();
  if (key) process.env.ANTHROPIC_API_KEY = key;
}

/** 오류는 {__err} 로 돌려줘 화면에서 읽기 쉬운 글로 보이게 합니다(ipc 기본 오류 글은 길고 어렵습니다). */
function asHandle(channel: string, fn: (...args: any[]) => unknown | Promise<unknown>): void {
  ipcMain.handle(channel, async (_e, ...args: unknown[]) => {
    try {
      prepareAssessEnv();
      return { v: await fn(...args) };
    } catch (err) {
      return { __err: err instanceof Error ? err.message : String(err) };
    }
  });
}

/** asHandle 과 같되, 진행 알림을 화면으로 보낼 수 있게 이벤트를 첫 인자로 넘겨 줍니다. */
function asHandleEv(channel: string, fn: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown | Promise<unknown>): void {
  ipcMain.handle(channel, async (e, ...args: unknown[]) => {
    try {
      prepareAssessEnv();
      return { v: await fn(e, ...args) };
    } catch (err) {
      return { __err: err instanceof Error ? err.message : String(err) };
    }
  });
}

ipcMain.handle("assessment-folder-open", () => {
  const work = loadPrefs().downloadDir;
  if (!work) return false;
  const dir = path.join(work, "욕구사정");
  mkdirSync(dir, { recursive: true });
  void shell.openPath(dir);
  return true;
});
asHandle("as-authors", () => assessCore.listAuthors(getDb()));
asHandle("as-get-author", () => loadPrefs().assessAuthorId ?? "");
asHandle("as-set-author", (id: string) => { savePrefs({ assessAuthorId: id }); return true; });
asHandle("as-recipients", () => assessCore.listRecipients(getDb(), loadPrefs().downloadDir));
asHandle("as-create-recipient", (f: Parameters<typeof assessCore.createRecipient>[1], opts?: { reuseExisting?: boolean }) => assessCore.createRecipient(getDb(), f, opts));
asHandle("as-unmatched", () => assessCore.listUnmatchedDocs(getDb()));
asHandle("as-link-doc", (docId: string, recipientId: string) => assessCore.linkDocument(getDb(), docId, recipientId));
asHandle("as-detail", (id: string) => assessCore.recipientDetail(getDb(), id));
asHandle("as-get", (id: string) => assessCore.getAssessment(getDb(), id));
asHandle("as-seed", (id: string) => assessCore.seedForNew(getDb(), id));
asHandle("as-worklog-refs", (id: string) => assessCore.worklogRefsOf(getDb(), id));
asHandle("as-summary", (p: Parameters<typeof assessCore.makeSummary>[1]) => assessCore.makeSummary(getDb(), p));
asHandle("as-opinion", (p: Parameters<typeof assessCore.makeOpinion>[1]) => assessCore.makeOpinion(getDb(), p));
asHandle("as-rewrite", (p: Parameters<typeof assessCore.rewriteOpinion>[1]) => assessCore.rewriteOpinion(getDb(), p));
asHandle("as-save", (p: Parameters<typeof assessCore.saveAssessment>[1]) => assessCore.saveAssessment(getDb(), p));
asHandle("as-export", async (id: string, fmt: "docx" | "pdf" | "hwp") => {
  const work = loadPrefs().downloadDir;
  const dir = work ? path.join(work, "욕구사정") : path.join(app.getPath("documents"), "욕구사정");
  const file = await assessCore.exportAssessment(getDb(), id, fmt, dir);
  shell.showItemInFolder(file);
  return file;
});

/* ── 사회복지사 업무: 어르신 한 분 화면 · 일지 보조 · 모니터링 · 급여계획 ──────────
   욕구사정 도우미와 같은 오버레이 안에서 씁니다. 공식 등록은 포털이고, 여기서는 근거 모으기·초안·점검·복사·서명용 문서만 만듭니다.
   서명용 문서는 작업 폴더\모니터링\ · 작업 폴더\급여계획\ 에 저장합니다. */
// 포털 창에서 사람이 직접 받은 PDF 는 <어르신>_<서류 이름>_<날짜>.pdf 로 이름을 바꿔 종류별 폴더에 두고, 모니터링은 앱에도 보관합니다.
setDownloadPostProcess((file) => sortDownloadedPdf(file, loadPrefs().downloadDir ?? "", () => getDb()));
const careDir = (name: string) => {
  const work = loadPrefs().downloadDir;
  return work ? path.join(work, name) : path.join(app.getPath("documents"), name);
};
// 서류 흐름 검증: 욕구사정·위험도평가·급여제공계획이 서로 맞는지 점검합니다(서버 자료는 읽기만 합니다).
asHandle("flow-check-one", (recipientId: string, responses?: Record<string, unknown> | null) =>
  checkRecipient(getDb(), recipientId, { responses, planDir: path.join(careDir("급여제공계획서")) }));
asHandle("flow-check-link", (recipientId: string, draft?: { draftMon?: any; draftPlan?: any }) =>
  checkLink(getDb(), recipientId, { draftMon: draft?.draftMon ?? null, draftPlan: draft?.draftPlan ?? null, planDir: careDir("급여제공계획서"), iyongDir: careDir("개인별장기요양이용계획서") }));
asHandle("flow-check-all", async () => {
  const dir = careDir("서류검증");
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const file = path.join(dir, `서류흐름검증_${stamp}.xlsx`);
  const r = await runFlowCheck(getDb(), file, { planDir: careDir("급여제공계획서"), iyongDir: careDir("개인별장기요양이용계획서") });
  shell.showItemInFolder(file);
  return r;
});
asHandle("care-overview", () => careCore.careOverview(getDb()));
asHandle("care-hub", (id: string) => careCore.careHub(getDb(), id));
asHandle("care-worklog-aid", (id: string, limit?: number) => careCore.worklogAid(getDb(), id, limit));
asHandle("care-rewrite", (p: Parameters<typeof careCore.rewriteRecord>[1]) => careCore.rewriteRecord(getDb(), p));
asHandle("care-mon-basis", (id: string, from: string, to: string) => careCore.monitoringBasis(getDb(), id, from, to, loadPrefs().downloadDir));
asHandle("care-mon-draft", (p: Parameters<typeof careCore.draftMonitoring>[1]) => careCore.draftMonitoring(getDb(), { ...p, workDir: loadPrefs().downloadDir }));
/** 포털에서 받은 「급여제공계획서 모니터링」 PDF 를 읽어 보관(작업 폴더의 일지 폴더·작업 폴더·다운로드 폴더, 또는 고른 파일). */
asHandleEv("care-mon-import", async (event, files?: string[]) => {
  const work = loadPrefs().downloadDir;
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  const progress = (done: number, total: number, name: string) => {
    try { event.sender.send("care-mon-progress", { done, total, name }); } catch { /* 창이 닫혔으면 무시 */ }
  };
  if (files?.length) {
    const out = { scanned: 0, isMon: 0, added: 0, same: 0, failed: 0 };
    progress(0, files.length, "");
    for (const f of files) {
      out.scanned++;
      let r;
      try { r = await careCore.importMonitoringDoc(getDb(), new Uint8Array(readFileSync(f)), path.basename(f)); }
      catch (e) { out.failed++; lines.push(`${path.basename(f)} — 읽지 못했습니다: ${e instanceof Error ? e.message : String(e)}`); progress(out.scanned, files.length, path.basename(f)); continue; }
      progress(out.scanned, files.length, path.basename(f));
      if (r.status === "unreadable" && !r.name) { lines.push(r.message); continue; }
      out.isMon++;
      if (r.status === "new") out.added++; else if (r.status === "same") out.same++; else out.failed++;
      lines.push(r.message);
    }
    return { ...out, lines };
  }
  const dirs = [work ? path.join(work, "업무수행일지") : "", work ?? "", app.getPath("downloads")].filter(Boolean);
  const out = await careCore.importMonitoringFolders(getDb(), dirs, log, progress);
  return { ...out, lines };
});
/** 모니터링 PDF 를 직접 골라 넣기 위한 파일 선택창(기본 위치: 작업 폴더의 모니터링 폴더, 없으면 다운로드). */
ipcMain.handle("care-mon-pick", async () => {
  const work = loadPrefs().downloadDir;
  const cand = work ? path.join(work, "모니터링") : "";
  const result = await dialog.showOpenDialog({
    title: "넣을 모니터링 PDF 를 고르세요 (여러 개 선택 가능)",
    defaultPath: cand && existsSync(cand) ? cand : app.getPath("downloads"),
    filters: [{ name: "모니터링 서류(PDF)", extensions: ["pdf"] }],
    properties: ["openFile", "multiSelections"],
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths;
});
asHandle("care-mon-part", (p: Parameters<typeof careCore.monitoringPart>[0]) => careCore.monitoringPart(p));
asHandle("care-mon-get", (id: string) => careCore.getMonitoring(getDb(), id));
asHandle("care-mon-save", (p: Parameters<typeof careCore.saveMonitoring>[1]) => careCore.saveMonitoring(getDb(), p));
asHandle("care-mon-portal", (id: string, date: string | null) => careCore.setMonitoringPortal(getDb(), id, date));
asHandle("care-mon-export", async (p: Parameters<typeof careCore.exportMonitoring>[1]) => {
  const file = await careCore.exportMonitoring(getDb(), p, careDir("모니터링"));
  shell.showItemInFolder(file);
  return file;
});
asHandle("care-plan-basis", (id: string) => careCore.planBasis(getDb(), id, loadPrefs().downloadDir));
asHandle("care-plan-draft", (p: Parameters<typeof careCore.draftPlanSection>[1]) => careCore.draftPlanSection(getDb(), p));
asHandle("care-plan-get", (id: string) => careCore.getServicePlan(getDb(), id));
asHandle("care-plan-save", (p: Parameters<typeof careCore.saveServicePlan>[1]) => careCore.saveServicePlan(getDb(), p));
asHandle("care-plan-export", async (p: Parameters<typeof careCore.exportServicePlan>[1]) => {
  const file = await careCore.exportServicePlan(getDb(), p, careDir("급여계획"));
  shell.showItemInFolder(file);
  return file;
});
asHandle("care-checks-backfill", () => careCore.backfillWorklogChecks(getDb()));

/* ── 최신 욕구사정 올리기 ─────────────────────────────────────
   사회복지사가 새로 쓴 욕구사정 파일을 골라 올립니다. 욕구사정 서식으로 읽히는 파일만 올립니다. */
ipcMain.handle("needs-pick", async () => {
  const result = await dialog.showOpenDialog({
    title: "올릴 욕구사정 파일을 고르세요 (여러 개 선택 가능)",
    defaultPath: loadPrefs().needsDir ?? loadPrefs().importDir,
    filters: [{ name: "욕구사정 서류", extensions: ["hwp", "pdf"] }],
    properties: ["openFile", "multiSelections"],
  });
  if (result.canceled || !result.filePaths.length) return null;
  savePrefs({ needsDir: path.dirname(result.filePaths[0]) });
  return result.filePaths;
});

ipcMain.handle("needs-upload", async (event, files: string[]) => {
  cancelRequested = false;
  try {
    const r = await uploadNeeds(getDb(), files, (p) => event.sender.send("needs-progress", p), () => cancelRequested);
    return { ok: true, result: r };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
});

/* ── 전월 업무수행일지 확인 ───────────────────────────────────── */
ipcMain.handle("worklog-month-run", async (_e, ym?: string) => {
  const work = loadPrefs().downloadDir;
  if (!work) return { ok: false, message: "저장 폴더가 정해지지 않았습니다." };
  try {
    const month = ym && /^\d{4}-\d{2}$/.test(ym) ? ym : prevMonth();
    const r = await runWorklogMonth(getDb(), month, work);
    if (r.ok) savePrefs({ worklogCheck: { ...(loadPrefs().worklogCheck ?? {}), month, at: new Date().toISOString() } });
    return r;
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
});
/* ── 일지가 없는 달 수집 ──────────────────────────────────────
   급여제공계획서가 있는 어르신 중 고른 기간에 업무수행일지가 올라와 있지 않은 달만 포털에서 받아 올립니다.
   포털의 업무수행일지 화면이 열려 있어야 하고, 열람 사유는 화면에서 고른 것이 공단에 기록됩니다. */
ipcMain.handle("worklog-missing-preview", async (_e, fromYm: string, toYm: string) => {
  try {
    const m = await findMissingMonths(getDb(), fromYm, toYm);
    const list = Object.entries(m.byLtc).map(([ltc, months]) => `${m.names[ltc]}(${months.map((x) => x.slice(2)).join(",")})`);
    return { ok: true, elders: m.elders, pairs: m.pairs, months: m.months, list };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
});

let collectRunning = false;
ipcMain.handle("worklog-collect", async (event, opts: { fromYm: string; toYm: string; reason: string; saveDir: string }) => {
  if (collectRunning) return { ok: false, message: "이미 수집 중입니다." };
  collectRunning = true;
  const send = (kind: string, text: string) => event.sender.send("auto-log", { kind, text });
  try {
    const db = getDb();
    const before = await findMissingMonths(db, opts.fromYm, opts.toYm);
    if (!before.pairs) return { ok: true, message: "일지가 없는 달이 없습니다.", collected: 0, stillMissing: [] };
    send("info", `[일지 수집] 대상 ${before.elders}명·${before.pairs}건(어르신×달)을 포털에서 받습니다.`);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    mkdirSync(path.join(opts.saveDir, "받기기록"), { recursive: true });
    const logFile = path.join(opts.saveDir, "받기기록", `일지수집-${stamp}.txt`);
    const append = (line: string) => { try { appendFileSync(logFile, line + "\r\n", "utf8"); } catch { /* 기록을 못 남겨도 계속합니다 */ } };
    append(`시작 ${new Date().toLocaleString("ko-KR")} · 열람 사유: ${opts.reason}`);
    const r = await runAutomation(false, opts.reason, (log) => { append(`[${log.kind}] ${log.text}`); event.sender.send("auto-log", log); }, false, undefined, undefined, before.byLtc);
    // 받은 파일을 올려 어르신에 연결합니다.
    const dir = path.join(opts.saveDir, "업무수행일지");
    let uploaded = 0;
    if (existsSync(dir)) {
      send("info", "[일지 수집] 받은 일지를 올립니다…");
      const imp = await importDocuments({ dir, db, shouldCancel: () => false, onMonitoring: monitoringHook(db) });
      uploaded = imp.uploaded;
      send("ok", `[일지 수집] 올림 ${imp.uploaded} · 연결 ${imp.matched} · 이미 있음 ${imp.skipped} · 실패 ${imp.failed}`);
    }
    const after = await findMissingMonths(db, opts.fromYm, opts.toYm);
    const stillMissing = Object.entries(after.byLtc).map(([ltc, months]) => ({ name: after.names[ltc], months }));
    append(`끝 받음 ${r.saved} · 올림 ${uploaded} · 아직 없음 ${stillMissing.length}명`);
    return {
      ok: true,
      collected: r.saved,
      uploaded,
      stillMissing,
      message: `받음 ${r.saved}건 · 올림 ${uploaded}건 · 아직 일지가 없는 어르신 ${stillMissing.length}명(포털에도 없거나 받지 못한 달)${r.stopped ? " · 중지됨" : ""}`,
      logFile,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  } finally {
    collectRunning = false;
  }
});

ipcMain.handle("worklog-month-open", (_e, file: string) => {
  if (file && existsSync(file)) shell.showItemInFolder(file);
  return true;
});
ipcMain.handle("worklog-month-default", () => prevMonth());

// 매달 처음 켤 때, 지난달 일지를 아직 확인하지 않았으면 한 번 알립니다.
app.whenReady().then(() => {
  setTimeout(() => {
    const month = prevMonth();
    const w = loadPrefs().worklogCheck ?? {};
    if (w.month === month || w.remindedMonth === month) return;
    savePrefs({ worklogCheck: { ...w, remindedMonth: month } });
    try {
      const n = new Notification({ title: "전월 업무수행일지 확인 시기입니다", body: `${month} 업무수행일지를 포털에서 받아 올린 뒤, 앱의 「전월 업무수행일지 확인」을 눌러 누락과 특이점을 확인하십시오.` });
      n.on("click", () => { if (mainWin && !mainWin.isDestroyed()) { mainWin.show(); mainWin.focus(); } });
      n.show();
    } catch { /* 알림이 안 떠도 화면의 카드에서 확인할 수 있습니다 */ }
  }, 15000);
});

ipcMain.handle("cancel", () => {
  cancelRequested = true;
});

/** 올린 서류가 「급여제공계획서 모니터링」이면 내용을 읽어 모니터링 기록으로도 보관합니다(저장 표가 없으면 서류만 올라갑니다). */
const monitoringHook = (db: ReturnType<typeof getDb>) => async (bytes: Uint8Array, filename: string) => (await careCore.importMonitoringDoc(db, bytes, filename)).message;

ipcMain.handle("import-folder", async (event, dir: string) => {
  cancelRequested = false;
  return importDocuments({
    dir,
    db: getDb(),
    shouldCancel: () => cancelRequested,
    onMonitoring: monitoringHook(getDb()),
    onProgress: (p) => event.sender.send("import-progress", p),
  });
});

/* ── 공단 포털에서 일지 받기 ──────────────────────────────────
   로그인은 사람이 직접 합니다. 프로그램은 내려받은 파일을 지정한 폴더에
   저장하고, 그 폴더를 그대로 올려 어르신에 연결하는 일까지 맡습니다. */

ipcMain.handle("choose-download-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "받은 일지를 저장할 폴더 (구글 드라이브 동기화 폴더 권장)",
    defaultPath: loadPrefs().downloadDir,
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled) return null;
  savePrefs({ downloadDir: result.filePaths[0] });
  setPortalDir(result.filePaths[0]);
  return result.filePaths[0];
});

ipcMain.handle("open-portal", async (event, saveDir: string) => {
  openPortal(saveDir, (e) => event.sender.send("portal-download", e));
  return { open: true };
});

ipcMain.handle("portal-open?", () => isPortalOpen());

ipcMain.handle("clear-portal-session", async () => {
  await clearPortalSession();
  return { cleared: true };
});

/**
 * 포털 화면의 뼈대를 파일로 남깁니다.
 *
 * 자동화를 만들려면 단추와 표의 실제 이름이 필요한데, 화면에는 어르신
 * 성함과 인정번호가 함께 떠 있습니다. 글자는 길이로만 남기고 뼈대만 담습니다.
 */
ipcMain.handle("dump-portal", async (_e, saveDir: string) => {
  const dumps = await dumpPortalStructure();
  if (!dumps.length) return { saved: null, frames: 0 };

  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const target = path.join(saveDir, `화면구조-${stamp}.json`);
  writeFileSync(
    target,
    JSON.stringify(
      dumps.map((d) => JSON.parse(d.json)),
      null,
      1
    ),
    "utf8"
  );
  return { saved: target, frames: dumps.length };
});

/**
 * 일지 1건을 손으로 받으실 때 오가는 요청을 적어 둡니다.
 *
 * 값은 남기지 않고 이름만 적습니다. 이 기록으로 자동 받기를 만든 뒤에는
 * 쓰지 않습니다.
 */
ipcMain.handle("record-start", () => {
  startRecording();
  return { recording: true };
});

ipcMain.handle("record-stop", (_e, saveDir: string) => {
  const notes = stopRecording();
  if (!notes.length) return { saved: null, count: 0 };

  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const target = path.join(saveDir, `동작기록-${stamp}.json`);
  writeFileSync(target, JSON.stringify(notes, null, 1), "utf8");
  return { saved: target, count: notes.length };
});

ipcMain.handle("record-state", () => isRecording());

/**
 * 일지를 자동으로 받아 옵니다.
 *
 * 로그인은 이미 사람이 해 두신 상태여야 합니다. 열람 사유는 공단에 그대로
 * 기록되므로 화면에서 고른 값을 그대로 넘깁니다.
 */
ipcMain.handle(
  "auto-fetch",
  async (event, opts: { onlyOne: boolean; reason: string; saveDir: string; latestOnly?: boolean; dateFrom?: string; dateTo?: string }) => {
    // 진행 내역을 파일로도 남깁니다. 화면에만 뿌리면 무엇이 어긋났는지
    // 나중에 되짚을 수 없고, 받은 기록을 센터가 확인할 수도 없습니다.
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    mkdirSync(path.join(opts.saveDir, "받기기록"), { recursive: true });
    const logFile = path.join(opts.saveDir, "받기기록", `받기기록-${stamp}.txt`);
    // 한 줄이 생길 때마다 바로 적습니다. 끝에 몰아서 적으면 중간에 프로그램이
    // 멈췄을 때 아무 흔적도 남지 않아, 무엇이 잘못됐는지 알 수 없습니다.
    const append = (line: string) => {
      try {
        appendFileSync(logFile, `${line}\r\n`, "utf8");
      } catch {
        // 기록을 남기지 못해도 받는 일 자체는 계속합니다.
      }
    };

    append(`시작 ${new Date().toLocaleString("ko-KR")}`);
    append(`열람 사유: ${opts.reason}`);
    append("");

    const result = await runAutomation(opts.onlyOne, opts.reason, (log) => {
      append(`[${log.kind}] ${log.text}`);
      event.sender.send("auto-log", log);
    }, opts.latestOnly ?? false, opts.dateFrom, opts.dateTo);

    append("");
    append(`끝 ${new Date().toLocaleString("ko-KR")}`);
    append(`받음 ${result.saved} · 건너뜀 ${result.skipped} · 실패 ${result.failed}`);
    return { ...result, logFile };
  }
);

/* ── 서명 대조(기록지서명확인/check_sign.py) ────────────────────
   받은 월간 기록지의 어르신·선생님 서명을 기준 서명과 대조해 엑셀로 냅니다.
   파이썬으로 만든 도구라 이 프로그램이 대신 실행하고, 진행 줄을 화면에 보여 줍니다. */

function findSignTool(saveDir: string): string | null {
  const candidates = [
    path.join(app.getPath("desktop"), "기록지서명확인"),
    saveDir,
    path.join(saveDir, ".."),
  ];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, "check_sign.py"))) return dir;
  }
  return null;
}

type SignRun = { ok: boolean; out?: string; error?: string };

function runSignCheck(toolDir: string, target: string, label: string, log: (l: { kind: string; text: string }) => void): Promise<SignRun> {
  return new Promise((resolve) => {
    const resultDir = path.join(toolDir, "결과");
    mkdirSync(resultDir, { recursive: true });
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const out = path.join(resultDir, `서명확인결과_${label}_${stamp}.xlsx`);
    const args = ["-u", path.join(toolDir, "check_sign.py"), target, "--out", out];
    const env = { ...process.env, PYTHONIOENCODING: "utf-8" };

    const start = (exe: string, pre: string[], retry: boolean) => {
      const child = spawn(exe, [...pre, ...args], { cwd: toolDir, env, windowsHide: true });
      let buf = "";
      let saved = "";
      let errText = "";
      const feed = (chunk: Buffer, isErr: boolean) => {
        buf = chunk.toString("utf8");
        for (const raw of buf.split(/\r?\n/)) {
          const line = raw.trim();
          if (!line) continue;
          if (isErr) { errText += line + " | "; continue; }
          const hit = line.match(/→\s*(.+\.xlsx)\s*$/);
          if (hit) saved = hit[1];
          log({ kind: "info", text: `  ${line}` });
        }
      };
      child.stdout.on("data", (d: Buffer) => feed(d, false));
      child.stderr.on("data", (d: Buffer) => feed(d, true));
      child.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT" && retry) return start("py", ["-3"], false);
        resolve({ ok: false, error: "파이썬을 실행하지 못했습니다. 이 컴퓨터에 파이썬이 설치되어 있는지 확인해 주십시오." });
      });
      child.on("close", (code) => {
        if (code === 0) resolve({ ok: true, out: saved || out });
        else resolve({ ok: false, error: errText.slice(-400) || `서명 대조가 오류로 끝났습니다(코드 ${code}).` });
      });
    };
    start("python", [], true);
  });
}

/**
 * 월간 급여제공기록지를 어르신마다 받아 옵니다(서명 대조용).
 * 로그인과 화면 이동·조회는 사람이 해 둔 상태여야 합니다.
 */
ipcMain.handle("record-fetch", async (event, opts: { onlyOne: boolean; reason: string; saveDir: string; signCheck?: boolean }) => {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  mkdirSync(path.join(opts.saveDir, "받기기록"), { recursive: true });
  const logFile = path.join(opts.saveDir, "받기기록", `기록지받기기록-${stamp}.txt`);
  const append = (line: string) => {
    try { appendFileSync(logFile, `${line}

`, "utf8"); } catch { /* 기록을 못 남겨도 받는 일은 계속합니다 */ }
  };
  append(`시작 ${new Date().toLocaleString("ko-KR")}`);
  append(`열람 사유: ${opts.reason}`);
  const result = await runRecordDownload(opts, (log) => {
    append(`[${log.kind}] ${log.text}`);
    event.sender.send("record-log", log);
  });
  append(`끝 ${new Date().toLocaleString("ko-KR")} · 받음 ${result.saved} · 건너뜀 ${result.skipped} · 실패 ${result.failed}`);

  // 받기가 끝나면 이번에 다룬 달마다 서명 대조 엑셀까지 이어서 만듭니다.
  const signOut: { month: string; out?: string; error?: string }[] = [];
  if (opts.signCheck && !opts.onlyOne && result.months.length) {
    const say = (log: { kind: string; text: string }) => { append(`[${log.kind}] ${log.text}`); event.sender.send("record-log", log); };
    const toolDir = findSignTool(opts.saveDir);
    if (!toolDir) {
      say({ kind: "error", text: "서명 대조 도구(check_sign.py)를 찾지 못했습니다. 바탕화면의 「기록지서명확인」 폴더가 있는지 확인해 주십시오." });
    } else {
      for (const month of [...result.months].sort()) {
        say({ kind: "info", text: `서명 대조를 시작합니다: ${month} (몇 분 걸립니다)` });
        const r = await runSignCheck(toolDir, path.join(opts.saveDir, month), month, say);
        signOut.push({ month, out: r.out, error: r.error });
        say(r.ok ? { kind: "ok", text: `서명 대조 엑셀을 만들었습니다: ${r.out}` } : { kind: "error", text: `서명 대조 실패: ${r.error}` });
      }
    }
  }
  return { ...result, logFile, signOut };
});

/** 받아 둔 기록지 전체(또는 저장 폴더 안의 모든 달)를 서명 대조해 엑셀을 만듭니다. */
ipcMain.handle("sign-check", async (event, saveDir: string) => {
  const say = (log: { kind: string; text: string }) => event.sender.send("record-log", log);
  const toolDir = findSignTool(saveDir);
  if (!toolDir) {
    say({ kind: "error", text: "서명 대조 도구(check_sign.py)를 찾지 못했습니다. 바탕화면의 「기록지서명확인」 폴더가 있는지 확인해 주십시오." });
    return { ok: false, resultDir: null };
  }
  say({ kind: "info", text: "서명 대조를 시작합니다(받아 둔 모든 달, 몇 분 걸립니다)." });
  const r = await runSignCheck(toolDir, saveDir, "전체", say);
  say(r.ok ? { kind: "ok", text: `서명 대조 엑셀을 만들었습니다: ${r.out}` } : { kind: "error", text: `서명 대조 실패: ${r.error}` });
  return { ok: r.ok, out: r.out, resultDir: path.join(toolDir, "결과") };
});

ipcMain.handle("sign-open-result", async (_e, saveDir: string) => {
  const toolDir = findSignTool(saveDir);
  if (toolDir) await shell.openPath(path.join(toolDir, "결과"));
  return { opened: !!toolDir };
});

ipcMain.handle("record-fetch-stop", () => {
  requestRecordStop();
  return { stopping: true };
});

ipcMain.handle("auto-stop", () => {
  requestStop();
  return { stopping: true };
});

/* ── RFID 전송내역을 기준표와 맞추기 ──────────────────────────
   포털에 쓰는 일이라 점검과 반영을 갈라 놓았습니다. 점검은 읽기만 하고,
   반영은 점검 결과를 보시고 승인하셔야 돕니다. */

ipcMain.handle("choose-reference-file", async () => {
  const result = await dialog.showOpenDialog({
    title: "기준표 엑셀 파일 (시간배분)",
    defaultPath: loadPrefs().referenceFile,
    filters: [{ name: "엑셀 파일", extensions: ["xlsx", "xlsm"] }],
    properties: ["openFile"],
  });
  if (result.canceled) return null;
  setReferenceFile(result.filePaths[0], "직접 고름");
  return result.filePaths[0];
});

/** 기준표 파일 경로를 바꿉니다. 이전 경로는 기록에 남겨 언제든 되돌릴 수 있습니다(최근 10건). */
function setReferenceFile(file: string, why: string): void {
  const prefs = loadPrefs();
  const hist = [...(prefs.referenceFileHistory ?? [])];
  if (prefs.referenceFile && prefs.referenceFile !== file) {
    hist.push({ file: prefs.referenceFile, at: new Date().toISOString(), why });
  }
  savePrefs({ referenceFile: file, referenceFileHistory: hist.slice(-10) });
}

/**
 * 설정된 기준표 파일이 없어졌고(이름이 바뀌는 일이 잦습니다) 같은 폴더에 같은 종류의 새 파일이 있으면
 * 가장 최근에 고친 것으로 바꿉니다. 이전 경로는 기록에 남으므로 「되돌리기」로 원래대로 돌립니다.
 */
function autoRepointReferenceFile(): void {
  try {
    const cur = loadPrefs().referenceFile;
    if (!cur || existsSync(cur)) return;
    const dir = path.dirname(cur);
    if (!existsSync(dir)) return;
    const found = readdirSync(dir)
      .filter((f) => /^!?시간배분.*\.xlsx$/i.test(f) && !f.startsWith("~$"))
      .map((f) => ({ f, t: statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0];
    if (!found) return;
    setReferenceFile(path.join(dir, found.f), "자동: 이전 파일이 없어져 같은 폴더의 가장 최근 파일로 바꿈");
  } catch {
    /* 못 바꿔도 동작에는 지장이 없습니다(사용자가 직접 고르면 됩니다) */
  }
}
app.whenReady().then(autoRepointReferenceFile);

ipcMain.handle("ref-file-revert", () => {
  const prefs = loadPrefs();
  const hist = [...(prefs.referenceFileHistory ?? [])];
  const prev = hist.pop();
  if (!prev) return { ok: false, message: "되돌릴 이전 기준표 파일 경로가 없습니다." };
  savePrefs({ referenceFile: prev.file, referenceFileHistory: hist });
  return { ok: true, file: prev.file, message: "이전 기준표 파일로 되돌렸습니다." };
});

/** 작업 폴더 아래 하위 폴더(없으면 만듭니다). 결과물이 한곳에 쌓이지 않고 갈래별로 모이게 합니다. */
function workSub(saveDir: string, name: string): string {
  const dir = path.join(saveDir, name);
  try { mkdirSync(dir, { recursive: true }); } catch { /* 만들지 못하면 아래에서 오류가 납니다 */ }
  return dir;
}

ipcMain.handle("rfid-probe", async (_e, saveDir: string) => probeRfid(workSub(saveDir, "RFID점검")));
ipcMain.handle("rfid-state-info", async (_e, saveDir: string) => peekSurveyState(workSub(saveDir, "RFID점검")));

/**
 * 진행 내역을 화면과 파일에 함께 남깁니다.
 *
 * 화면에만 뿌리면 프로그램이 중간에 멎었을 때 아무 흔적도 남지 않아
 * 무엇이 잘못됐는지 알 수 없습니다. 한 줄이 생길 때마다 바로 적습니다.
 */
function rfidLogger(event: Electron.IpcMainInvokeEvent, saveDir: string, phase: string) {
  const logFile = path.join(saveDir, `RFID${phase}기록-${stamp()}.txt`);
  const append = (line: string) => {
    try {
      appendFileSync(logFile, `${line}
`, "utf8");
    } catch {
      // 기록을 남기지 못해도 일 자체는 계속합니다.
    }
  };
  append(`${phase} 시작 ${new Date().toLocaleString("ko-KR")}`);
  return {
    logFile,
    onLog: (log: RfidLog) => {
      append(`[${log.kind}] ${log.text}`);
      event.sender.send("rfid-log", log);
    },
    finish: (line: string) => {
      append("");
      append(line);
      append(`끝 ${new Date().toLocaleString("ko-KR")}`);
    },
  };
}

ipcMain.handle(
  "rfid-survey",
  async (
    event,
    opts: {
      referenceFile: string;
      from: string;
      to: string;
      saveDir: string;
      onlyOne: boolean;
      asNeededMin: number;
      asNeededMax: number;
      asNeededNote: string;
      removeExtraBath: boolean;
      clearAutoNote: boolean;
      activityForceOff: boolean;
      fixTimes: boolean;
    }
  ) => {
    const rfidDir = workSub(opts.saveDir, "RFID점검");
    const logger = rfidLogger(event, rfidDir, "점검");
    try {
      const result = await surveyRfid(
        {
          referenceFile: opts.referenceFile,
          from: opts.from,
          to: opts.to,
          saveDir: rfidDir,
          onlyOne: opts.onlyOne,
          planOptions: {
            asNeededPerMonth: [opts.asNeededMin, opts.asNeededMax],
            asNeededNote: opts.asNeededNote,
            removeExtraBath: opts.removeExtraBath,
            clearAutoNote: !!opts.clearAutoNote,
            activityForceOff: !!opts.activityForceOff,
            fixTimes: opts.fixTimes,
          },
        },
        logger.onLog
      );
      logger.finish(
        `읽음 ${result.read} · 못 읽음 ${result.unreadable} · 고칠 줄 ${result.changeRows}`
      );
      return { ...result, logFile: logger.logFile };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.onLog({ kind: "error", text: message });
      logger.finish("오류로 멈췄습니다.");
      return { error: message, logFile: logger.logFile };
    }
  }
);

ipcMain.handle("rfid-apply", async (event, saveDir: string) => {
  const rfidDir = workSub(saveDir, "RFID점검");
  const logger = rfidLogger(event, rfidDir, "반영");
  try {
    const result = await applyRfid(rfidDir, logger.onLog);
    logger.finish(`저장 ${result.saved} · 건너뜀 ${result.skipped} · 실패 ${result.failed}`);
    return { ...result, logFile: logger.logFile };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.onLog({ kind: "error", text: message });
    logger.finish("오류로 멈췄습니다.");
    return { error: message, logFile: logger.logFile };
  }
});

ipcMain.handle("rfid-stop", () => {
  requestRfidStop();
  return { stopping: true };
});

ipcMain.handle("rfid-revert", async (event, saveDir: string) => {
  const revertFile = getLastRevertFile();
  if (!revertFile) {
    return { error: "되돌리기 파일이 없습니다. 반영을 먼저 하셔야 합니다." };
  }
  const logger = rfidLogger(event, workSub(saveDir, "RFID점검"), "되돌리기");
  try {
    const result = await revertRfid(revertFile, logger.onLog);
    logger.finish(`완료 ${result.reverted} · 건너뜀 ${result.skipped} · 실패 ${result.failed}`);
    return { ...result, logFile: logger.logFile };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.onLog({ kind: "error", text: message });
    logger.finish("오류로 멈췄습니다.");
    return { error: message, logFile: logger.logFile };
  }
});

/* ── 방문요양 기록지 만들기 ──────────────────────────────────────
   RFID전송내용 + 일정계획 → 기록지작성 + 시간변경기록지.
   Python 스크립트를 실행합니다. */

ipcMain.handle("bangmun-dir", async () => {
  const result = await dialog.showOpenDialog({
    title: "방문요양 작업 폴더 (시간배분_최종저장.xlsx 가 있는 곳)",
    defaultPath: loadPrefs().bangmunDir,
    properties: ["openDirectory"],
  });
  if (result.canceled) return null;
  savePrefs({ bangmunDir: result.filePaths[0] });
  return result.filePaths[0];
});

ipcMain.handle("bangmun-ref-dir", async () => {
  const result = await dialog.showOpenDialog({
    title: "기준 파일 폴더 (시간배분_최종저장.xlsx)",
    defaultPath: loadPrefs().bangmunRefDir,
    properties: ["openDirectory"],
  });
  if (result.canceled) return null;
  savePrefs({ bangmunRefDir: result.filePaths[0] });
  return result.filePaths[0];
});

ipcMain.handle("bangmun-scan", async (_e, ym: string, workDir: string, refDir?: string) => ({
  ...findInputFiles(ym, workDir, refDir),
  appRows: (await loadRefRows(false)).length,
}));

ipcMain.handle("bangmun-holidays", (_e, year: number, month: number) => {
  const suggestion = suggestHolidays(year, month);
  const key = `${year}-${String(month).padStart(2, "0")}`;
  const remembered = loadPrefs().bangmunHolidays?.[key];
  return { ...suggestion, remembered };
});

ipcMain.handle("bangmun-save-holidays", (_e, key: string, value: string) => {
  const prefs = loadPrefs();
  const holidays = prefs.bangmunHolidays ?? {};
  holidays[key] = value;
  savePrefs({ bangmunHolidays: holidays } as Prefs);
});

ipcMain.handle(
  "bangmun-run",
  async (
    event,
    opts: { workDir: string; refDir: string; year: number; month: number; holidays: string; useAppTable?: boolean },
  ) => {
    const onLog = (log: BmLog) => event.sender.send("bangmun-log", log);
    try {
      const r = await runBangmun(opts, onLog);
      if (r.outDir) lastBangmunOut = r.outDir;
      return r;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onLog({ kind: "error", text: msg });
      return { ok: false, files: [] };
    }
  },
);

let lastBangmunOut = "";

ipcMain.handle("bangmun-open-dir", async (_e, dir: string) => {
  const { shell } = await import("electron");
  shell.openPath(dir);
});

/* ── 정기 상태보고서 문구 바꾸기 ──────────────────────────────────
   같은 어르신에게 상태 변화가 없어도 정기적으로 서류를 내야 해서,
   원문을 넣으면 같은 사실을 담은 다른 문구로 바꾸어 줍니다. */

ipcMain.handle("open-status-window", () => {
  createStatusWindow();
});

// Gemini 무료 키 발급 페이지처럼, 미리 정해 둔 안내 주소만 엽니다.
// 아무 주소나 열게 하면 악성 링크를 열어 주는 통로가 될 수 있어 목록을 고정합니다.
const ALLOWED_EXTERNAL_URLS = new Set(["https://aistudio.google.com/apikey"]);
ipcMain.handle("open-external", async (_e, url: string) => {
  if (!ALLOWED_EXTERNAL_URLS.has(url)) return { opened: false };
  const { shell } = await import("electron");
  await shell.openExternal(url);
  return { opened: true };
});

ipcMain.handle(
  "status-rewrite",
  async (
    _e,
    opts: {
      original: string;
      additionalStatus?: string;
      avoid?: string[];
      format?: ReportFormat;
      apiKeyOverride?: string;
      minLength?: number;
    },
  ) => {
    const apiKey = opts.apiKeyOverride?.trim() || loadGeminiKey();
    if (!apiKey) {
      // 원인을 바로 알 수 있도록, 실제로 읽은 파일 경로와 그 안에 있던 키 이름을 보여줍니다.
      const settingsFile = path.join(app.getPath("userData"), "settings.json");
      let detail: string;
      try {
        if (!existsSync(settingsFile)) {
          detail = "파일이 존재하지 않습니다.";
        } else {
          const parsed = JSON.parse(readFileSync(settingsFile, "utf8"));
          detail = `파일에서 찾은 키: [${Object.keys(parsed).join(", ") || "없음"}]`;
        }
      } catch (e) {
        detail = `파일을 읽는 중 오류: ${e instanceof Error ? e.message : String(e)}`;
      }
      return {
        ok: false,
        error:
          `Gemini API 키를 찾을 수 없습니다. (${settingsFile})\n${detail}\n` +
          `{"geminiKey": "..."} 을 추가하시거나, 화면의 키 입력칸에 직접 붙여넣어 주세요.\n` +
          `무료 키는 https://aistudio.google.com/apikey 에서 발급받을 수 있습니다.`,
      };
    }
    // 붙여넣은 값을 그대로 요청 URL에 실어 보내므로, 가려진 비밀번호 칸을 그대로
    // 복사했을 때 섞여 들어올 수 있는 문자(점 등)를 미리 걸러 알려 줍니다.
    if (/[^\x21-\x7e]/.test(apiKey)) {
      return {
        ok: false,
        error:
          "API 키에 사용할 수 없는 문자가 섞여 있습니다. 화면의 키 입력칸에서 「보기」를 눌러 " +
          "실제 글자를 확인하며 다시 붙여넣어 주세요.",
      };
    }
    return rewriteStatusReport({
      apiKey,
      original: opts.original,
      additionalStatus: opts.additionalStatus,
      avoid: opts.avoid,
      format: opts.format,
      minLength: opts.minLength,
    });
  },
);

/* ── 수급자 기준표(앱 안의 표 하나) ───────────────────────────────
   RFID 점검과 방문요양 기록지 만들기가 같은 표를 씁니다. 엑셀을 가져오면 채워지고, 표에서 직접 고칠 수도 있습니다. */

let refWin: BrowserWindow | null = null;

ipcMain.handle("ref-open", () => {
  if (refWin && !refWin.isDestroyed()) {
    refWin.focus();
    return;
  }
  refWin = new BrowserWindow({
    width: 1500,
    height: 860,
    title: "수급자 기준표",
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  refWin.setMenuBarVisibility(false);
  void refWin.loadFile(path.join(__dirname, "reference.html"));
  // 저장하지 않은 수정이 있으면 창의 beforeunload 가 닫기를 막습니다. Electron 은 이때 아무 말 없이 안 닫히므로 직접 물어봅니다.
  refWin.webContents.on("will-prevent-unload", (event) => {
    const choice = dialog.showMessageBoxSync(refWin!, {
      type: "question",
      buttons: ["저장하지 않고 닫기", "계속 편집"],
      defaultId: 1,
      cancelId: 1,
      title: "수급자 기준표",
      message: "저장하지 않은 수정이 있습니다.",
      detail: "저장하지 않고 닫으면 이번 수정은 사라집니다(저장된 표는 그대로입니다).",
    });
    if (choice === 0) event.preventDefault(); // 닫기를 막지 않고 진행
  });
  refWin.on("closed", () => {
    refWin = null;
    void loadRefRows(false).then((r) => refChanged(r.length));
  });
});

/* ── 수급자 기준표: 서버(오샘케어 Supabase ref_table_rows)에서 직원들이 함께 씁니다 ──────────
   서버 표(마이그레이션 0023)가 아직 없을 때만 이 PC 의 파일 표를 씁니다(공유되지 않음). */
let refMode: "server" | "local" = "local";
const refWho = async (): Promise<string> => {
  try {
    const id = loadPrefs().assessAuthorId;
    if (id) {
      const { data } = await getDb().from("profiles").select("name").eq("id", id).maybeSingle();
      if (data?.name) return String(data.name);
    }
  } catch { /* 이름을 못 읽으면 컴퓨터 이름을 씁니다 */ }
  return process.env.COMPUTERNAME || "이 컴퓨터";
};
/** track 이면 이 모습을 「내가 본 표」로 기억합니다(편집창이 불러올 때). */
async function loadRefRows(track = false): Promise<RefRow[]> {
  try {
    const shared = await loadShared(getDb(), track);
    if (shared) { refMode = "server"; return shared; }
  } catch (e) {
    console.error("서버 기준표를 읽지 못했습니다", e);
  }
  refMode = "local";
  return loadTable();
}
setRefProvider(() => loadRefRows(false));
const refChanged = (n: number) => { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("ref-changed", n); };

ipcMain.handle("ref-mode", async () => {
  await loadRefRows(false);
  return refMode === "server"
    ? { mode: "server", message: "서버 기준표(직원 공유)를 쓰고 있습니다. 저장하면 다른 직원의 화면에도 반영되고, 같은 줄을 동시에 고치면 먼저 저장한 쪽이 남습니다." }
    : { mode: "local", message: "서버 기준표가 아직 없어 이 PC 의 표를 쓰고 있습니다(다른 직원과 공유되지 않음). 마이그레이션 0023 을 실행하면 서버 표로 바뀝니다." };
});
ipcMain.handle("ref-count", async () => (await loadRefRows(false)).length);
ipcMain.handle("ref-get", () => loadRefRows(true));
ipcMain.handle("ref-save", async (_e, rows: RefRow[], reason?: string) => {
  try {
    const rep = await saveShared(getDb(), rows, reason || "저장", await refWho());
    if (rep) {
      refMode = "server";
      refChanged(rep.saved);
      return { saved: rep.saved, report: rep };
    }
  } catch (err) {
    return { saved: 0, error: err instanceof Error ? err.message : String(err) };
  }
  // 서버 표가 없으면 이 PC 파일에 저장
  saveTable(rows, reason || "저장");
  const n = loadTable().length;
  refMode = "local";
  refChanged(n);
  return { saved: n, local: true };
});
/** 이 PC 의 파일 표를 서버 기준표에 올립니다(서버 표가 비어 있을 때 한 번) */
ipcMain.handle("ref-upload-local", async () => uploadLocalToShared(getDb(), loadTable(), await refWho()));

/* ── 기준표 이전 판 되돌리기 ─────────────────────────────────── */
ipcMain.handle("ref-history-list", async () => {
  try {
    const shared = await listHistoryShared(getDb());
    if (shared) return shared;
  } catch (err) {
    console.error("기준표 이력을 읽지 못했습니다", err);
  }
  return listHistory();
});
ipcMain.handle("ref-history-restore", async (_e, id: string) => {
  try {
    const rows = await restoreHistoryShared(getDb(), id, await refWho());
    if (rows) {
      if (!rows.length) return { ok: false, message: "그 판을 찾지 못했습니다." };
      refChanged(rows.length);
      return { ok: true, rows };
    }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
  if (!restoreHistory(id)) return { ok: false, message: "그 판을 찾지 못했습니다." };
  const rows = loadTable();
  refChanged(rows.length);
  return { ok: true, rows };
});

/* ── 급여제공계획서로 기준표 후보 만들기(미리보기만 — 바꾸는 것은 편집창에서 사용자가 고른 뒤 저장할 때) ── */
ipcMain.handle("ref-plan-preview", async (_e, rows: RefRow[]) => {
  if (!rows.some((r) => r.name.trim())) return { error: "표가 비어 있습니다. 먼저 「엑셀 가져오기(바꾸기)」로 시간배분 엑셀을 불러오십시오." };
  try {
    const { data, error } = await getDb().from("guide_care_plans").select("elder_name, plan_no, applied_from, applied_to, cautions, time_alloc, opinion_text");
    if (error) return { error: "급여제공계획서를 읽지 못했습니다: " + error.message };
    const plans: PlanInput[] = (data ?? []).map((r: Record<string, unknown>) => ({
      name: String(r.elder_name ?? ""),
      planNo: String(r.plan_no ?? ""),
      appliedFrom: String(r.applied_from ?? ""),
      appliedTo: String(r.applied_to ?? ""),
      time: (r.time_alloc ?? []) as PlanInput["time"],
      cautions: (r.cautions ?? []) as PlanInput["cautions"],
      opinion: String(r.opinion_text ?? ""),
    }));
    // 받아 둔 개인별장기요양이용계획서가 있으면 함께 대조합니다(어르신마다 가장 최근 것).
    const iyongs: NonNullable<ReturnType<typeof parseIyongFile>>[] = [];
    const work = loadPrefs().downloadDir;
    const iyDir = work ? path.join(work, "개인별장기요양이용계획서") : "";
    if (iyDir && existsSync(iyDir)) {
      const best = new Map<string, { key: string; y: NonNullable<ReturnType<typeof parseIyongFile>> }>();
      for (const f of readdirSync(iyDir).filter((x) => x.toLowerCase().endsWith(".json"))) {
        try {
          const y = parseIyongFile(JSON.parse(readFileSync(path.join(iyDir, f), "utf8")));
          if (!y) continue;
          const k = y.planSeq.padStart(4, "0") + "|" + y.issuedAt;
          const cur = best.get(y.ltcNo || y.name);
          if (!cur || k > cur.key) best.set(y.ltcNo || y.name, { key: k, y });
        } catch { /* 못 읽는 파일은 건너뜁니다 */ }
      }
      for (const b of best.values()) iyongs.push(b.y);
    }
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return buildCandidates(rows, plans, iyongs, today);
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle("ref-import", async (_e, current: RefRow[], mode: "replace" | "merge") => {
  const refFile = loadPrefs().referenceFile;
  const pick = await dialog.showOpenDialog({
    title: "기준표 엑셀 고르기 (RFID 기준표 또는 시간배분 엑셀)",
    defaultPath: refFile ? path.dirname(refFile) : undefined,
    filters: [{ name: "엑셀", extensions: ["xlsx"] }],
    properties: ["openFile"],
  });
  if (pick.canceled) return null;
  try {
    const inc = await importRows(pick.filePaths[0]);
    const merged = mergeRows(current, inc.rows, mode);
    return {
      rows: merged.rows,
      file: pick.filePaths[0],
      added: merged.added,
      updated: merged.updated,
      dupNames: merged.dupNames,
      columns: inc.columns,
      skipped: inc.skipped,
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle("ref-fill-schedule", async (_e, current: RefRow[]) => {
  const dir = loadPrefs().downloadDir;
  let file = dir ? latestScheduleFile([path.join(dir, "일정계획"), dir]) : null;
  if (!file) {
    const pick = await dialog.showOpenDialog({
      title: "일정계획 엑셀 고르기",
      filters: [{ name: "엑셀", extensions: ["xlsx"] }],
      properties: ["openFile"],
    });
    if (pick.canceled) return null;
    file = pick.filePaths[0];
  }
  try {
    const { visits, problems } = await readSchedule(file);
    if (!visits.length) return { error: "일정계획에서 방문 줄을 읽지 못했습니다. " + problems.join(" ") };
    const r = fillFromSchedule(current, visits);
    return { ...r, file };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle("ref-export", async (_e, rows: RefRow[]) => {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const dir = loadPrefs().downloadDir;
  const pick = await dialog.showSaveDialog({
    title: "수급자 기준표를 엑셀로 저장",
    defaultPath: path.join(dir ? path.join(dir, "기준표") : app.getPath("documents"), `수급자기준표_${ymd}.xlsx`),
    filters: [{ name: "엑셀", extensions: ["xlsx"] }],
  });
  if (pick.canceled || !pick.filePath) return null;
  await exportXlsx(pick.filePath, rows);
  return { file: pick.filePath };
});

/** 결과물을 원하는 곳에 저장합니다(받아 가기). kind: rfid(점검 보고서) · bangmun(기록지 결과 폴더의 파일들) */
ipcMain.handle("save-results", async (_e, kind: "rfid" | "bangmun") => {
  const { copyFileSync, readdirSync, statSync } = await import("node:fs");
  if (kind === "rfid") {
    const report = getLastSurvey()?.reportFile;
    if (!report || !existsSync(report)) return { error: "저장할 점검 보고서가 없습니다. 점검을 먼저 하십시오." };
    const pick = await dialog.showSaveDialog({
      title: "점검 보고서 저장",
      defaultPath: path.join(app.getPath("documents"), path.basename(report)),
      filters: [{ name: "엑셀", extensions: ["xlsx"] }],
    });
    if (pick.canceled || !pick.filePath) return null;
    copyFileSync(report, pick.filePath);
    return { saved: [pick.filePath] };
  }
  if (!lastBangmunOut || !existsSync(lastBangmunOut)) return { error: "저장할 기록지 결과가 없습니다. 기록지 만들기를 먼저 실행하십시오." };
  const pick = await dialog.showOpenDialog({ title: "결과를 저장할 폴더", properties: ["openDirectory", "createDirectory"] });
  if (pick.canceled) return null;
  const saved: string[] = [];
  for (const f of readdirSync(lastBangmunOut)) {
    const src = path.join(lastBangmunOut, f);
    if (!statSync(src).isFile()) continue;
    const dest = path.join(pick.filePaths[0], f);
    copyFileSync(src, dest);
    saved.push(dest);
  }
  return { saved };
});

/* ── 평가 길잡이 앱 일정 연동 ─────────────────────────────────────
   매일 정해진 시각(기본 10:00)에 포털 일정계획을 받아 앱 「내 일정」에 게시합니다.
   인증서 로그인은 앱이 대신할 수 없으므로, 그 시각에 로그인이 안 되어 있으면 알림을 띄우고 로그인될 때까지 5분마다 다시 시도합니다. */

let schedRunning = false;
let schedLastTry = 0;
let schedNotifiedDay = "";

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function schedSink(): (l: SyncLog) => void {
  return makeLogger((l) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("sched-log", l);
  });
}

type SchedMode = "portal" | "file";

async function runSchedule(mode: SchedMode, previewOnly: boolean, reasonArg?: string): Promise<{ ok: boolean; needLogin?: boolean; message: string }> {
  if (schedRunning) return { ok: false, message: "이미 진행 중입니다." };
  schedRunning = true;
  const log = schedSink();
  try {
    const workDir = loadPrefs().downloadDir ?? "";
    let file: string | null = null;
    if (mode === "portal") {
      log({ kind: "info", text: "포털에서 일정계획을 받습니다…" });
      const reason = reasonArg || loadPrefs().schedSync?.reason || "내부 업무처리";
      const r = await downloadScheduleFromPortal(log, reason);
      if (!r.file) return { ok: false, needLogin: r.needLogin, message: r.needLogin ? "포털 로그인이 필요합니다." : "포털에서 일정계획을 받지 못했습니다." };
      file = r.file;
    } else {
      const now = new Date();
      const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
      file = latestScheduleFile([path.join(workDir, "일정계획"), workDir], ym) ?? latestScheduleFile([path.join(workDir, "일정계획"), workDir]);
      if (!file) return { ok: false, message: "받아 둔 일정계획 엑셀이 없습니다." };
      log({ kind: "info", text: "받아 둔 일정계획을 씁니다: " + file });
    }
    // 받아 둔 일정계획 파일은 최신 3개만 남깁니다(미리보기만 할 때는 정리하지 않습니다).
    if (!previewOnly && workDir) await pruneScheduleFiles(path.join(workDir, "일정계획"), 3, log, file);
    const db = getDb();
    if (previewOnly) {
      const pv = await previewSchedule(db, file);
      for (const p of pv.problems) log({ kind: "warn", text: p });
      for (const m of pv.months) {
        log({
          kind: "info",
          text: `미리보기 ${m.month}: 방문 ${m.visits}건 · 직원 ${m.staffNames}명 중 연결 ${m.matched}명 · 지금 올라가 있는 일정 ${m.existingVisits}건` +
            (m.unmatched.length ? ` · 직원에 못 맞춘 이름: ${m.unmatched.join(", ")}` : ""),
        });
      }
      return { ok: true, message: "미리보기만 했습니다(게시하지 않음)." };
    }
    const r = await publishSchedule(db, file, log, undefined, {
      receivedAt: new Date(),
      accumFile: workDir ? path.join(workDir, "일정계획", "지난일정_변동누적.xlsx") : undefined,
    });
    if (r.ok) {
      const p = loadPrefs().schedSync ?? { enabled: false, time: "10:00" };
      savePrefs({ schedSync: { ...p, lastOk: todayStr() } });
    }
    const chg = r.ok && r.changed !== undefined ? ` 달라진 방문 ${r.changed}건(지난 일정 ${r.pastChanged ?? 0}건).` : "";
    // 일정이 올라갔으면 이어서 담당 어르신 맞춤·특이점 점검을 합니다(실패해도 일정 연동 결과에는 영향 없음).
    let careMsg = "";
    if (r.ok && !caresRunning && !rosterRunning) {
      caresRunning = true;
      try {
        const c = await runCaresStep(true, true, log, file);
        careMsg = ` 담당 어르신 ${c.added}건 덧붙임 · 특이점 ${c.anomalies}건.`;
      } catch (err) {
        log({ kind: "warn", text: "[담당] 자동 맞춤을 하지 못했습니다: " + (err instanceof Error ? err.message : String(err)) });
        careMsg = " 담당 어르신 자동 맞춤은 하지 못했습니다(기록 확인).";
      } finally {
        caresRunning = false;
      }
    }
    return { ok: r.ok, message: r.ok ? `${r.month} 일정 ${r.saved}건을 게시했습니다.${chg}${careMsg}` : (r.error ?? "게시하지 못했습니다.") };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log({ kind: "error", text: message });
    return { ok: false, message };
  } finally {
    schedRunning = false;
  }
}

ipcMain.handle("sched-get", () => {
  const p = loadPrefs().schedSync ?? { enabled: false, time: "10:00" };
  return { ...p, logFile: scheduleLogFile() };
});
ipcMain.handle("sched-set", (_e, enabled: boolean, time: string, reason?: string) => {
  const t = /^\d{2}:\d{2}$/.test(time) ? time : "10:00";
  const p = loadPrefs().schedSync ?? { enabled: false, time: "10:00" };
  savePrefs({ schedSync: { ...p, enabled: !!enabled, time: t, ...(reason ? { reason } : {}) } });
  return { enabled: !!enabled, time: t };
});
ipcMain.handle("sched-run", (_e, mode: SchedMode, previewOnly: boolean, reason?: string) => {
  if (reason) {
    const p = loadPrefs().schedSync ?? { enabled: false, time: "10:00" };
    savePrefs({ schedSync: { ...p, reason } });
  }
  return runSchedule(mode, !!previewOnly, reason);
});

/** 30초마다 시각을 봅니다. 오늘 아직 못 했고 정해진 시각이 지났으면 시도합니다. */
function startScheduleTimer(): void {
  setInterval(() => {
    const cfg = loadPrefs().schedSync;
    if (!cfg?.enabled || schedRunning) return;
    const today = todayStr();
    if (cfg.lastOk === today) return;
    const [h, m] = cfg.time.split(":").map(Number);
    const due = new Date();
    due.setHours(h, m, 0, 0);
    if (Date.now() < due.getTime()) return;
    if (Date.now() - schedLastTry < 5 * 60 * 1000) return; // 실패하면 5분 뒤 다시
    schedLastTry = Date.now();
    void runSchedule("portal", false).then((r) => {
      if (!r.ok && r.needLogin && schedNotifiedDay !== today) {
        schedNotifiedDay = today;
        try {
          new Notification({
            title: "일정 연동 대기 중",
            body: "포털에 로그인하시면 일정계획을 받아 길잡이 앱에 게시합니다.",
          }).show();
        } catch {
          /* 알림이 안 떠도 화면에는 남습니다 */
        }
      }
    });
  }, 30 * 1000);
}
app.whenReady().then(startScheduleTimer);

/* ── RFID 자동 점검(1단계: 점검만) ───────────────────────────────
   그날 포털에 로그인해 업무 화면이 열린 것을 처음 본 때 한 번 돕니다(시각을 정하지 않습니다).
   여러 사람이 쓰는 프로그램이라, 시작 전에 서버(guide_auto_runs)에 실행 기록을 넣어 보고 이미 있으면 실행하지 않습니다.
   포털에는 아무것도 쓰지 않습니다. 반영은 보고서를 확인하신 뒤 「승인하고 반영」을 눌러야 합니다. */

let autoRfidRunning = false;
let autoRfidLastCheck = 0;
/** 하루에 메뉴 이동을 시도하는 횟수(포털 화면을 자꾸 건드리지 않도록) */
let autoRfidNav = { day: "", tries: 0, notified: false };

function autoRfidSink(): (l: { kind: "info" | "ok" | "warn" | "error"; text: string }) => void {
  const work = loadPrefs().downloadDir;
  const file = work ? path.join(workSub(work, "RFID점검"), "자동점검기록.txt") : "";
  return (l) => {
    if (file) {
      try { appendFileSync(file, `[${new Date().toISOString()}] [${l.kind}] ${l.text}
`, "utf8"); } catch { /* 기록을 못 남겨도 일은 계속합니다 */ }
    }
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("rfid-log", l);
  };
}

function autoRfidNotify(title: string, body: string): void {
  try {
    const n = new Notification({ title, body });
    n.on("click", () => { if (mainWin && !mainWin.isDestroyed()) { mainWin.show(); mainWin.focus(); } });
    n.show();
  } catch { /* 알림이 안 떠도 기록에는 남습니다 */ }
}

async function runAutoRfid(manual: boolean): Promise<{ ok: boolean; message: string }> {
  if (autoRfidRunning) return { ok: false, message: "이미 점검 중입니다." };
  const prefs = loadPrefs();
  const work = prefs.downloadDir;
  if (!work) return { ok: false, message: "저장 폴더가 정해지지 않았습니다." };
  const log = autoRfidSink();
  autoRfidRunning = true;
  const cfg = prefs.rfidAuto ?? { enabled: false };
  const today = todayStr();
  const remember = (note: string, done: boolean) =>
    savePrefs({ rfidAuto: { ...(loadPrefs().rfidAuto ?? { enabled: cfg.enabled }), lastNote: note, lastAt: new Date().toISOString(), ...(done ? { lastDay: today } : {}) } });
  try {
    if ((await portalState()) !== "ready") {
      const msg = "포털에 로그인되어 있지 않습니다. 로그인하시면 그날 처음 한 번 점검합니다.";
      if (manual) log({ kind: "warn", text: "[자동 점검] " + msg });
      return { ok: false, message: msg };
    }
    const db = getDb();
    const done = await weeklyRecorded(db, new Date());
    if (done === null) {
      const msg = "서버 실행 기록 표(guide_auto_runs)를 읽지 못했습니다. 마이그레이션 0021 을 실행하기 전에는 자동 점검을 하지 않습니다(여러 곳에서 겹쳐 도는 것을 막기 위해서).";
      log({ kind: "warn", text: "[자동 점검] " + msg });
      remember(msg, false);
      return { ok: false, message: msg };
    }
    const plans = plansFor(new Date(), done);
    if (!plans.length) {
      const msg = "오늘은 점검할 것이 없습니다(주말이거나 이미 점검됨).";
      log({ kind: "info", text: "[자동 점검] " + msg });
      remember(msg, true);
      return { ok: true, message: msg };
    }
    // RFID 화면을 먼저 열어 봅니다(서버 기록을 넣기 전에). 못 열면 기록을 남기지 않아 다른 곳·다음 접속 때 다시 할 수 있습니다.
    if (autoRfidNav.day !== today) autoRfidNav = { day: today, tries: 0, notified: false };
    const allowNav = manual || autoRfidNav.tries < 2;
    if (allowNav) autoRfidNav.tries++;
    if (!(await ensureRfidScreen((l) => log(l), allowNav))) {
      const msg = "RFID 전송내역 화면을 열지 못했습니다. 포털에서 RFID → 전송내역 → 요양요원-전송내역 화면을 열어 두시면 자동으로 이어서 점검합니다.";
      remember(msg, false);
      if (!autoRfidNav.notified) {
        autoRfidNav.notified = true;
        autoRfidNotify("RFID 자동 점검 대기 중", msg);
      }
      return { ok: false, message: msg };
    }
    const lines: string[] = [];
    for (const p of plans) {
      const c = await claimRun(db, p);
      if (!c.claimed) {
        const why = c.reason === "exists"
          ? `${p.label}: 서버에 실행 기록이 있어 건너뜁니다(${c.by} · ${c.at.slice(0, 16).replace("T", " ")} · ${c.status}).`
          : c.reason === "no-table"
            ? `${p.label}: 서버 실행 기록 표가 없어 건너뜁니다(마이그레이션 0021).`
            : `${p.label}: 실행 기록을 확인하지 못해 건너뜁니다(${c.message}).`;
        log({ kind: "info", text: "[자동 점검] " + why });
        lines.push(why);
        continue;
      }
      log({ kind: "info", text: `[자동 점검] ${p.label} 시작 (이 컴퓨터: ${machineName()})` });
      try {
        const r = await runOne(p, workSub(work, "RFID점검"), (l) => log({ kind: l.kind, text: l.text }));
        await finishRun(db, p.key, r.ok ? "done" : "failed", r.summary);
        log({ kind: r.ok ? "ok" : "error", text: "[자동 점검] " + r.summary });
        lines.push(r.summary);
        if (r.ok && r.result && r.result.rows) {
          autoRfidNotify("RFID 자동 점검 완료", `${r.summary}
보고서는 작업 폴더의 RFID점검에 있습니다. 고칠 줄은 앱에서 확인 후 승인하십시오.`);
        } else if (!r.ok) {
          autoRfidNotify("RFID 자동 점검을 마치지 못했습니다", r.summary);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await finishRun(db, p.key, "failed", msg);
        log({ kind: "error", text: `[자동 점검] ${p.label} 오류: ${msg}` });
        lines.push(`${p.label}: 오류 ${msg}`);
      }
    }
    const note = lines.join(" / ");
    remember(note, true);
    return { ok: true, message: note };
  } finally {
    autoRfidRunning = false;
  }
}

ipcMain.handle("auto-rfid-get", () => ({ ...(loadPrefs().rfidAuto ?? { enabled: false }), machine: machineName() }));
ipcMain.handle("auto-rfid-set", (_e, enabled: boolean) => {
  const cur = loadPrefs().rfidAuto ?? { enabled: false };
  savePrefs({ rfidAuto: { ...cur, enabled: !!enabled } });
  return { enabled: !!enabled };
});
ipcMain.handle("auto-rfid-run", () => runAutoRfid(true));

app.whenReady().then(() => {
  setInterval(() => {
    const cfg = loadPrefs().rfidAuto;
    if (!cfg?.enabled || autoRfidRunning) return;
    if (cfg.lastDay === todayStr()) return; // 이 컴퓨터는 오늘 이미 결정을 마쳤습니다
    if (Date.now() - autoRfidLastCheck < 60 * 1000) return;
    autoRfidLastCheck = Date.now();
    void runAutoRfid(false);
  }, 30 * 1000);
});

/* ── 직원 명단 연동 ───────────────────────────────────────────────
   포털 「직원_다운로드」(.xls)를 앱의 직원 목록에 맞춥니다. 양식은 항상 같고, 다시 올려도 같은 결과(이미 같은 것은 건너뜀)입니다.
   미리보기는 DB 에 아무것도 쓰지 않습니다. */

let rosterRunning = false;

function rosterSink(): (l: SyncLog) => void {
  return makeLogger((l) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("roster-log", l);
  });
}

/** 다운로드 폴더와 작업 폴더에서 가장 최근의 「직원_다운로드」 파일 */
function latestRosterFile(): string | null {
  const dirs = [app.getPath("downloads")];
  const work = loadPrefs().downloadDir;
  if (work) dirs.push(path.join(work, "직원명단"), work);
  const hits: { p: string; mt: number }[] = [];
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) {
      if (f.startsWith("~$") || !/^직원/.test(f) || !/\.xlsx?$/i.test(f)) continue;
      const full = path.join(d, f);
      hits.push({ p: full, mt: statSync(full).mtimeMs });
    }
  }
  hits.sort((a, b) => b.mt - a.mt);
  return hits[0]?.p ?? null;
}

/** 받아 둔 일정계획에서 종사자구분이 사회복지사인 사람 이름 */
async function socialWorkerNames(log: (l: SyncLog) => void): Promise<Set<string>> {
  const out = new Set<string>();
  const work = loadPrefs().downloadDir;
  const f = work ? latestScheduleFile([path.join(work, "일정계획"), work]) : null;
  if (!f) {
    log({ kind: "info", text: "[직원] 받아 둔 일정계획이 없어 사회복지사 구분은 건너뜁니다." });
    return out;
  }
  const { visits } = await readSchedule(f);
  for (const v of visits) if (/사회복지사/.test(v.staffType)) out.add(v.staff.replace(/\s/g, ""));
  return out;
}

ipcMain.handle("roster-pick", async () => {
  const r = await dialog.showOpenDialog(mainWin ?? undefined!, {
    title: "직원 명단 파일 (직원_다운로드)",
    defaultPath: latestRosterFile() ?? app.getPath("downloads"),
    properties: ["openFile"],
    filters: [{ name: "엑셀", extensions: ["xls", "xlsx"] }],
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle("roster-latest", () => latestRosterFile());

ipcMain.handle("roster-run", async (_e, file: string, apply: boolean, deactivateMissing: boolean) => {
  if (rosterRunning) return { ok: false, message: "이미 진행 중입니다." };
  rosterRunning = true;
  const log = rosterSink();
  try {
    if (!file || !existsSync(file)) return { ok: false, message: "파일을 찾을 수 없습니다." };
    log({ kind: "info", text: `[직원] 명단을 읽습니다: ${file}` });
    const { rows, problems } = await readRoster(file);
    for (const p of problems) log({ kind: "warn", text: "[직원] " + p });
    if (!rows.length) return { ok: false, message: "명단에서 직원을 읽지 못했습니다." };
    log({ kind: "info", text: `[직원] 명단 ${rows.length}명` });
    const plan = await planStaff(getDb(), rows, await socialWorkerNames(log));
    logPlan(plan, log, apply);
    if (!apply) {
      return { ok: true, message: `미리보기만 했습니다(올리지 않음): 새로 등록 ${plan.counts.create}명 · 맞춤 ${plan.counts.update}명 · 같음 ${plan.counts.same}명 · 건너뜀 ${plan.counts.skip}명 · 명단에 없음 ${plan.counts.missing}명` };
    }
    const r = await applyStaff(getDb(), plan, { deactivateMissing }, log);
    // 쓴 명단은 작업 폴더 「직원명단」에 날짜를 붙여 보관하고 최신 3개만 남깁니다.
    const work = loadPrefs().downloadDir;
    if (work) {
      try {
        const dir = path.join(work, "직원명단");
        ensureDir(dir);
        const d = new Date();
        const stampText = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;
        const dest = path.join(dir, `직원명단_${stampText}${path.extname(file).toLowerCase()}`);
        copyFileSync(file, dest);
        await pruneFiles(dir, 3, log, { prefix: "직원명단", exts: [".xls", ".xlsx"], protect: dest, label: "직원 명단" });
      } catch (err) {
        log({ kind: "warn", text: "[직원] 명단 파일을 보관하지 못했습니다: " + (err instanceof Error ? err.message : String(err)) });
      }
    }
    return { ok: r.failed === 0, message: `새로 등록 ${r.created}명 · 맞춤 ${r.updated}명 · 퇴사 처리 ${r.deactivated}명` + (r.failed ? ` · 실패 ${r.failed}건(기록 확인)` : "") };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log({ kind: "error", text: "[직원] " + message });
    return { ok: false, message };
  } finally {
    rosterRunning = false;
  }
});

/* ── 담당 어르신 맞춤(일정계획의 어르신↔직원 짝 기준) ───────────────
   선생님이 앱에 직접 적은 어르신·주의점은 그대로 두고 빠진 어르신만 덧붙입니다. 특이점은 기록·알림·엑셀로 알립니다. */

let caresRunning = false;

/** 처리한 담당 짝 기록(선생님이 일부러 뺀 어르신이 매일 다시 들어오지 않게) */
const careSeenFile = () => path.join(app.getPath("userData"), "care-seen.json");
function loadCareSeen(): { pairs: Set<string>; sig: string } {
  try {
    const j = JSON.parse(readFileSync(careSeenFile(), "utf8")) as { pairs?: string[]; sig?: string };
    return { pairs: new Set(j.pairs ?? []), sig: j.sig ?? "" };
  } catch {
    return { pairs: new Set(), sig: "" };
  }
}
function saveCareSeen(pairs: Set<string>, sig: string): void {
  try {
    writeFileSync(careSeenFile(), JSON.stringify({ pairs: [...pairs], sig }), "utf8");
  } catch {
    /* 기록을 못 남기면 다음에 한 번 더 살필 뿐입니다 */
  }
}

/**
 * 받아 둔 일정계획으로 담당 어르신을 맞춥니다.
 *  - apply=false: 미리보기(아무것도 쓰지 않음)
 *  - auto=true: 일정 연동 뒤 자동 실행. 이미 처리한 짝은 건너뛰고(선생님이 뺀 어르신 보존), 특이점이 새로 생겼을 때만 알림을 띕니다.
 *  - auto=false: 직접 누른 실행. 빠진 어르신을 모두 덧붙이고 특이점이 있으면 항상 알립니다.
 */
async function runCaresStep(apply: boolean, auto: boolean, log: (l: SyncLog) => void, scheduleFile?: string): Promise<{ ok: boolean; message: string; added: number; anomalies: number }> {
  const work = loadPrefs().downloadDir ?? "";
  const now = new Date();
  const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
  const dirs = [path.join(work, "일정계획"), work];
  const file = scheduleFile ?? latestScheduleFile(dirs, ym) ?? latestScheduleFile(dirs);
  if (!file) return { ok: false, message: "받아 둔 일정계획 엑셀이 없습니다.", added: 0, anomalies: 0 };
  log({ kind: "info", text: `[담당] 일정계획을 읽습니다: ${file}` });
  const { visits, problems } = await readSchedule(file);
  for (const p of problems) log({ kind: "warn", text: "[담당] " + p });
  if (!visits.length) return { ok: false, message: "일정계획에서 방문을 읽지 못했습니다.", added: 0, anomalies: 0 };

  let roster: Awaited<ReturnType<typeof readRoster>>["rows"] | null = null;
  const rf = latestRosterFile();
  if (rf) {
    try {
      roster = (await readRoster(rf)).rows;
      log({ kind: "info", text: `[담당] 직원 명단과도 견줍니다: ${rf}` });
    } catch {
      log({ kind: "warn", text: "[담당] 직원 명단을 읽지 못해 명단과의 대조는 건너뜁니다." });
    }
  } else {
    log({ kind: "info", text: "[담당] 직원 명단 파일이 없어 명단과의 대조는 건너뜁니다." });
  }

  const seen = loadCareSeen();
  const plan = await planCares(getDb(), visits, roster, auto ? seen.pairs : undefined);
  logCarePlan(plan, log, apply);

  // 특이점은 엑셀로도 남깁니다(작업 폴더\직원명단\담당매칭_특이사항.xlsx).
  const sig = plan.anomalies.map((a) => `${a.kind}|${a.who}|${a.detail}`).sort().join("\n");
  if (plan.anomalies.length && work) {
    try {
      const dir = path.join(work, "직원명단");
      ensureDir(dir);
      const out = path.join(dir, "담당매칭_특이사항.xlsx");
      const stampText = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      await writeWorkbook(out, [
        { name: "특이사항", rows: [["구분", "대상", "내용", "점검 시각", "기준 일정계획"], ...plan.anomalies.map((a) => [a.kind, a.who, a.detail, stampText, path.basename(file)])], widths: [34, 14, 70, 17, 30] },
      ]);
      log({ kind: "info", text: `[담당] 특이사항 ${plan.anomalies.length}건을 엑셀로 저장했습니다: ${out}` });
    } catch (err) {
      log({ kind: "warn", text: "[담당] 특이사항 엑셀을 저장하지 못했습니다: " + (err instanceof Error ? err.message : String(err)) });
    }
  }
  // 자동 실행은 어제와 같은 특이점이면 다시 알리지 않습니다.
  const shouldNotify = plan.anomalies.length > 0 && (!auto || sig !== seen.sig);
  if (shouldNotify) {
    try {
      new Notification({ title: "담당 어르신 맞춤: 특이점 " + plan.anomalies.length + "건", body: "일정계획의 어르신·선생님 짝에서 확인이 필요한 점이 있습니다. 기록(또는 직원명단\\담당매칭_특이사항.xlsx)을 확인해 주십시오." }).show();
    } catch {
      /* 알림이 안 떠도 기록에는 남습니다 */
    }
  } else if (auto && plan.anomalies.length) {
    log({ kind: "info", text: "[담당] 특이점이 이전과 같아 알림은 다시 띄우지 않습니다." });
  }

  const head = `덧붙일 선생님 ${plan.counts.staffWithCares}명(어르신 ${plan.counts.add}건) · 앱에 아직 없는 직원 ${plan.counts.unregistered}명 · 특이점 ${plan.counts.anomalies}건`;
  if (!apply) return { ok: true, message: "미리보기만 했습니다(올리지 않음): " + head, added: 0, anomalies: plan.anomalies.length };
  const r = await applyCares(getDb(), plan, log);
  // 이번에 살핀 짝은 처리한 것으로 기억합니다(실패한 선생님의 짝은 다음에 다시 시도하도록 제외).
  if (r.failed === 0) {
    for (const k of plan.pairKeys) seen.pairs.add(k);
    saveCareSeen(seen.pairs, sig);
  }
  return {
    ok: r.failed === 0,
    message: `어르신 ${r.added}건을 덧붙였습니다. 앱에 아직 없는 직원 ${plan.counts.unregistered}명 · 특이점 ${plan.counts.anomalies}건` + (r.failed ? ` · 실패 ${r.failed}명(기록 확인)` : ""),
    added: r.added,
    anomalies: plan.anomalies.length,
  };
}

ipcMain.handle("cares-run", async (_e, apply: boolean) => {
  if (caresRunning || rosterRunning) return { ok: false, message: "이미 진행 중입니다." };
  caresRunning = true;
  const log = rosterSink();
  try {
    const r = await runCaresStep(apply, false, log);
    return { ok: r.ok, message: r.message };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log({ kind: "error", text: "[담당] " + message });
    return { ok: false, message };
  } finally {
    caresRunning = false;
  }
});

/* ── 직원 목록 수기 수정 창 ───────────────────────────────────────
   앱의 직원 목록(profiles)과 담당 어르신을 별도 창에서 직접 고칩니다. 새 직원 추가도 됩니다.
   삭제는 하지 않고 「재직」을 끄는 퇴사 처리만 합니다(앱 연결도 해제). 관리자 계정은 보이지 않습니다. */

let staffWin: BrowserWindow | null = null;

ipcMain.handle("staff-open", () => {
  if (staffWin && !staffWin.isDestroyed()) {
    staffWin.focus();
    return;
  }
  staffWin = new BrowserWindow({
    width: 1400,
    height: 820,
    title: "직원 목록 (평가 길잡이 앱)",
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  staffWin.setMenuBarVisibility(false);
  void staffWin.loadFile(path.join(__dirname, "staff.html"));
  staffWin.on("closed", () => {
    staffWin = null;
  });
});

/* ── 계약서 갱신(직원 근로계약서 · 어르신 수가 변경계약서) ─────────────────────────────
   설계: desktop/설계_계약서_갱신.md. 엑셀은 이 PC 안에서만 읽고, 주민번호·계좌는 화면으로 보내지 않습니다.
   규칙(금액·날짜)은 userData\contract-rules.json 에 해마다 저장합니다. 양식은 dist\contract-templates\ 에 번들. */
let contractWin: BrowserWindow | null = null;
const contractRulesFile = () => path.join(app.getPath("userData"), "contract-rules.json");

ipcMain.handle("contract-open", () => {
  if (contractWin && !contractWin.isDestroyed()) {
    contractWin.focus();
    return;
  }
  contractWin = new BrowserWindow({
    width: 1280,
    height: 820,
    title: "계약서 갱신 (직원 근로계약서 · 어르신 변경계약서)",
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  contractWin.setMenuBarVisibility(false);
  void contractWin.loadFile(path.join(__dirname, "contract.html"));
  contractWin.on("closed", () => {
    contractWin = null;
  });
});

function latestContractExcel(kind: ContractKind): string | null {
  const prefix = kind === "staff" ? /^직원/ : /^수급자/;
  const dirs = [app.getPath("downloads")];
  const work = loadPrefs().downloadDir;
  if (work) dirs.push(work);
  const hits: { p: string; mt: number }[] = [];
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) {
      if (f.startsWith("~$") || !prefix.test(f) || !/\.xlsx?$/i.test(f)) continue;
      const full = path.join(d, f);
      hits.push({ p: full, mt: statSync(full).mtimeMs });
    }
  }
  hits.sort((a, b) => b.mt - a.mt);
  return hits[0]?.p ?? null;
}

/** 저장 폴더: 직원·어르신 모두 연도별 한 폴더 Desktop\계약서\<연도>년갱신계약서 (해마다 연도 폴더가 새로 생깁니다) */
function contractOutDir(_kind: ContractKind, year: number): string {
  return path.join(app.getPath("desktop"), "계약서", `${year}년갱신계약서`);
}
/** 예전 방식(어르신 수작업 산출물)이 있던 폴더 — 모아보기 목록에만 함께 보여 줍니다 */
const contractLegacyDir = (year: number) => path.join(app.getPath("desktop"), "수급자서류", `${year}-급여변동계약서`);

type ContractFile = { name: string; path: string; size: number; mtime: number; where: string };
function listContractFiles(year: number): ContractFile[] {
  const out: ContractFile[] = [];
  for (const [dir, where] of [[contractOutDir("staff", year), `계약서\\${year}년갱신계약서`], [contractLegacyDir(year), `수급자서류\\${year}-급여변동계약서`]] as const) {
    try {
      for (const n of readdirSync(dir)) {
        if (n.startsWith("_") || n.startsWith(".")) continue;
        const p = path.join(dir, n);
        const st = statSync(p);
        if (st.isFile() && /\.(hml|hwp|hwpx|xlsx|md)$/i.test(n)) out.push({ name: n, path: p, size: st.size, mtime: st.mtimeMs, where });
      }
    } catch {
      /* 폴더가 아직 없으면 건너뜀 */
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

ipcMain.handle("contract-files", (_e, year: number) => listContractFiles(Number(year) || 2027));
ipcMain.handle("contract-open-file", async (_e, p: string, year: number) => {
  // 목록에 있는 파일만 엽니다(화면에서 받은 임의 경로는 열지 않음)
  if (!listContractFiles(Number(year) || 2027).some((f) => f.path === p)) return "목록에 없는 파일입니다.";
  return await shell.openPath(p);
});

ipcMain.handle("contract-latest", (_e, kind: ContractKind) => latestContractExcel(kind));
ipcMain.handle("contract-pick", async (_e, kind: ContractKind) => {
  const r = await dialog.showOpenDialog(contractWin ?? mainWin ?? undefined!, {
    title: kind === "staff" ? "직원 엑셀 (직원_다운로드)" : "수급자 엑셀 (수급자_다운로드)",
    defaultPath: latestContractExcel(kind) ?? app.getPath("downloads"),
    properties: ["openFile"],
    filters: [{ name: "엑셀", extensions: ["xls", "xlsx"] }],
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle("contract-rules-get", (_e, year: number) => ({ rules: getRules(contractRulesFile(), year), outStaff: contractOutDir("staff", year), outRecipient: contractOutDir("recipient", year) }));
ipcMain.handle("contract-rules-set", (_e, rules: ContractRules) => {
  const problems = validateRules(rules);
  if (problems.length) return { ok: false, problems };
  saveRules(contractRulesFile(), rules);
  return { ok: true, problems: [] };
});
ipcMain.handle("contract-preview", async (_e, kind: ContractKind, file: string, year: number) => {
  try {
    return await planContracts(kind, file, getRules(contractRulesFile(), year), careDir("개인별장기요양이용계획서"));
  } catch (e) {
    return { ok: false, message: `엑셀을 읽지 못했습니다: ${(e as Error).message}`, year, kind, lines: [], notices: [] };
  }
});
ipcMain.handle("contract-make", (_e, kind: ContractKind, file: string, year: number, includeIds: number[], total: number, extra?: { guardianIds?: number[]; applyIds?: number[] }) =>
  makeContracts({
    kind,
    file,
    rules: getRules(contractRulesFile(), year),
    includeIds,
    total,
    guardianIds: extra?.guardianIds ?? [],
    applyIds: extra?.applyIds ?? [],
    planDir: careDir("개인별장기요양이용계획서"),
    outDir: contractOutDir(kind, year),
    templatesDir: path.join(__dirname, "contract-templates"),
  }),
);
ipcMain.handle("contract-reveal", (_e, p: string) => {
  if (p && existsSync(p)) shell.showItemInFolder(p);
});

/* ── 센터 기록 도우미(직원상담·직원회의·직원교육·노사협의회·운영위원회·사례회의) ─────────────
   예전 「센터기록도우미」를 이 프로그램에 합쳤습니다. 기록은 서버(center_records, 마이그레이션 0024)에 두고
   이 PC 에는 복사본만 둡니다. 코드는 desktop/center/ 에 있고, 채널 이름은 모두 "cr:" 로 시작합니다. */
let centerWho = "";
ipcMain.handle("center-open", async () => {
  try {
    centerWho = await refWho();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const cm = require("./center/center-main.js");
    await cm.open({
      getDb,
      who: () => centerWho,
      cacheFile: path.join(app.getPath("userData"), "center-cache.json"),
      getAnthropicKey: () => loadAnthropicKey() || "",
      htmlFile: path.join(__dirname, "center", "center.html"),
      preloadFile: path.join(__dirname, "center-preload.js"),
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

type StaffCareEdit = { elder: string; cautions: string };
type StaffRowOut = {
  id: string; name: string; role: string; isActive: boolean; phone: string; birth: string; hiredAt: string;
  kinCare: boolean; healthCheckedAt: string; via: string; devices: number; cares: StaffCareEdit[];
};

ipcMain.handle("staff-list", async () => {
  const db = getDb();
  const { list, hasExtraCols } = await loadProfiles(db);
  const people = list.filter((p) => p.role !== "admin");
  const ids = people.map((p) => p.id);
  const cares = new Map<string, StaffCareEdit[]>();
  const devices = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100);
    const c = await db.from("guide_staff_cares").select("employee_id, elder_name, cautions, sort_order").in("employee_id", part).order("sort_order");
    for (const r of c.data ?? []) cares.set(r.employee_id as string, [...(cares.get(r.employee_id as string) ?? []), { elder: String(r.elder_name), cautions: String(r.cautions ?? "") }]);
    const d = await db.from("guide_devices").select("employee_id").in("employee_id", part).is("revoked_at", null);
    for (const r of d.data ?? []) devices.set(r.employee_id as string, (devices.get(r.employee_id as string) ?? 0) + 1);
  }
  const rows: StaffRowOut[] = people
    .map((p) => ({
      id: p.id, name: p.name, role: p.role, isActive: p.is_active, phone: p.phone ?? "", birth: p.birth_yymmdd ?? "",
      hiredAt: p.hired_at ?? "", kinCare: p.kin_care === true, healthCheckedAt: p.health_checked_at ?? "",
      via: p.registered_via ?? "", devices: devices.get(p.id) ?? 0, cares: cares.get(p.id) ?? [],
    }))
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name, "ko"));
  return { rows, hasExtraCols };
});

type StaffEdit = {
  key: string;
  id: string | null;
  name: string; role: string; isActive: boolean; phone: string; birth: string; hiredAt: string;
  kinCare: boolean; healthCheckedAt: string;
  /** 담당 어르신을 고쳤을 때만 보냅니다(통째로 바꿈) */
  cares?: StaffCareEdit[];
  changed: string[];
};

ipcMain.handle("staff-save", async (_e, items: StaffEdit[]) => {
  const db = getDb();
  const log = rosterSink();
  const { list, hasExtraCols } = await loadProfiles(db);
  const results: { key: string; ok: boolean; id?: string; error?: string }[] = [];
  const digitsOnly = (s: string) => String(s ?? "").replace(/\D/g, "");

  for (const it of items) {
    try {
      const name = String(it.name ?? "").trim().replace(/\s+/g, " ").slice(0, 30);
      const phone = digitsOnly(it.phone);
      const birth = digitsOnly(it.birth);
      const hiredAt = String(it.hiredAt ?? "").trim();
      const health = String(it.healthCheckedAt ?? "").trim();
      const role = it.role === "social_worker" ? "social_worker" : "employee";
      if (!name) throw new Error("이름을 입력해 주세요.");
      if (phone.length < 10 || phone.length > 11) throw new Error("휴대전화를 바르게 입력해 주세요(숫자 10~11자리).");
      if (birth && birth.length !== 6) throw new Error("생년월일은 6자리(예: 650312)로 입력해 주세요.");
      if (hiredAt && !/^\d{4}-\d{2}-\d{2}$/.test(hiredAt)) throw new Error("입사일은 2026-03-01 같은 형식으로 입력해 주세요.");
      if (health && !/^\d{4}-\d{2}-\d{2}$/.test(health)) throw new Error("건강검진일은 2026-03-01 같은 형식으로 입력해 주세요.");
      const dup = list.find((p) => p.id !== it.id && p.phone === phone && p.name.replace(/\s/g, "") === name.replace(/\s/g, ""));
      if (dup) throw new Error("이름·전화번호가 같은 직원이 이미 있습니다.");

      let id = it.id;
      if (id) {
        const cur = list.find((p) => p.id === id);
        if (!cur) throw new Error("직원을 찾을 수 없습니다(다른 곳에서 삭제됨).");
        if (cur.role === "admin") throw new Error("관리자 계정은 여기서 고칠 수 없습니다.");
        const patch: Record<string, unknown> = {
          name, role, phone, is_active: !!it.isActive, birth_yymmdd: birth || null, hired_at: hiredAt || null,
        };
        if (hasExtraCols) { patch.kin_care = !!it.kinCare; patch.health_checked_at = health || null; }
        const up = await db.from("profiles").update(patch).eq("id", id);
        if (up.error) throw new Error(up.error.message);
        if (cur.is_active && !it.isActive) {
          await db.from("guide_devices").update({ revoked_at: new Date().toISOString() }).eq("employee_id", id).is("revoked_at", null);
        }
        log({ kind: "ok", text: `[직원] 수기 수정: ${name} — ${it.changed.join(", ") || "변경"}` });
      } else {
        const c = await createStaffAccount(db, { name, role, phone, birth, hiredAt, kinCare: it.kinCare, healthCheckedAt: health }, hasExtraCols);
        if (c.error || !c.id) throw new Error(c.error ?? "등록하지 못했습니다.");
        id = c.id;
        log({ kind: "ok", text: `[직원] 수기 등록: ${name}` });
      }
      if (it.cares && id) {
        const cares = it.cares.map((c) => ({ elder: String(c.elder ?? "").trim().slice(0, 50), cautions: String(c.cautions ?? "").trim().slice(0, 2000) })).filter((c) => c.elder).slice(0, 30);
        const del = await db.from("guide_staff_cares").delete().eq("employee_id", id);
        if (del.error) throw new Error("담당 어르신을 바꾸지 못했습니다: " + del.error.message);
        if (cares.length) {
          const ins = await db.from("guide_staff_cares").insert(cares.map((c, i) => ({ employee_id: id, elder_name: c.elder, cautions: c.cautions || null, sort_order: i })));
          if (ins.error) throw new Error("담당 어르신을 저장하지 못했습니다: " + ins.error.message);
        }
        log({ kind: "ok", text: `[직원] 담당 어르신 수정: ${name} — ${cares.length}명` });
      }
      results.push({ key: it.key, ok: true, id: id ?? undefined });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log({ kind: "error", text: `[직원] ${it.name} 저장 실패: ${error}` });
      results.push({ key: it.key, ok: false, error });
    }
  }
  return results;
});

/* ── 센터 공지 쓰기(평가 길잡이 앱 「공지」) ───────────────────────
   여기서 올린 공지는 선생님들 앱 「공지」 탭에 뜨고, 앞서 설정한 암호가 있으면 폰에 푸시도 갑니다.
   관리자 웹 「앱 공지」와 같은 표(guide_notices)를 씁니다. 내리기는 기록을 지우지 않고 앱에서만 숨깁니다. */

const SITE = "https://osamcare.com";

ipcMain.handle("notice-key-get", () => !!loadPrefs().noticeKey);
ipcMain.handle("notice-key-set", (_e, key: string) => {
  savePrefs({ noticeKey: String(key ?? "").trim() });
  return !!String(key ?? "").trim();
});

ipcMain.handle("notice-list", async () => {
  const db = getDb();
  const { data: notices, error } = await db
    .from("guide_notices")
    .select("id, title, body, requires_ack, is_active, created_at")
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw new Error("공지를 읽지 못했습니다: " + error.message);
  const { data: people } = await db.from("profiles").select("id").in("role", ["employee", "social_worker"]).eq("is_active", true);
  const active = new Set((people ?? []).map((p) => p.id as string));
  const ids = (notices ?? []).map((n) => n.id as string);
  const reads = new Map<string, number>();
  if (ids.length) {
    const { data: rs } = await db.from("guide_notice_reads").select("notice_id, employee_id").in("notice_id", ids);
    for (const r of rs ?? []) if (active.has(r.employee_id as string)) reads.set(r.notice_id as string, (reads.get(r.notice_id as string) ?? 0) + 1);
  }
  return {
    total: active.size,
    notices: (notices ?? []).map((n) => ({
      id: n.id, title: n.title, body: n.body, requiresAck: n.requires_ack, active: n.is_active,
      createdAt: n.created_at, readCount: reads.get(n.id as string) ?? 0,
    })),
  };
});

ipcMain.handle(
  "notice-post",
  async (_e, p: { title: string; body: string; linkUrl: string; requiresAck: boolean; push: boolean }) => {
    const title = String(p.title ?? "").trim().slice(0, 200);
    const text = String(p.body ?? "").trim().slice(0, 5000);
    const link = String(p.linkUrl ?? "").trim();
    if (!title || !text) return { ok: false, message: "제목과 내용을 입력해 주세요." };
    if (link && !/^https?:\/\//.test(link)) return { ok: false, message: "링크는 http:// 또는 https:// 로 시작해야 합니다." };
    const db = getDb();
    const ins = await db
      .from("guide_notices")
      .insert({ title, body: text, link_url: link || null, requires_ack: p.requiresAck !== false })
      .select("id")
      .single();
    if (ins.error || !ins.data) return { ok: false, message: "공지를 저장하지 못했습니다: " + (ins.error?.message ?? "알 수 없음") };
    const log = makeLogger();
    log({ kind: "ok", text: `[공지] 올림: ${title}` });
    if (!p.push) return { ok: true, message: "공지를 올렸습니다(푸시 알림은 보내지 않음)." };
    const key = loadPrefs().noticeKey;
    if (!key) return { ok: true, message: "공지는 올라갔지만 푸시 암호가 없어 푸시는 보내지 못했습니다(아래 「푸시 암호」를 한 번 넣어 주세요)." };
    try {
      const res = await fetch(`${SITE}/api/guide/notice-push`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ noticeId: ins.data.id }),
      });
      const j = (await res.json().catch(() => ({}))) as { push?: { pushed: number; devices: number; errors: string[] }; error?: string };
      if (!res.ok || !j.push) {
        log({ kind: "warn", text: `[공지] 푸시 실패(${res.status}): ${j.error ?? ""}` });
        return { ok: true, message: `공지는 올라갔지만 푸시를 보내지 못했습니다(${res.status === 401 ? "푸시 암호가 맞지 않습니다" : j.error ?? "서버 오류"}).` };
      }
      log({ kind: "ok", text: `[공지] 푸시 ${j.push.devices}대 중 ${j.push.pushed}대` });
      return {
        ok: true,
        message: j.push.devices === 0
          ? "공지를 올렸습니다. 푸시를 받을 수 있는 폰이 아직 없어 앱 안 공지로만 보입니다."
          : `공지를 올렸습니다. 푸시를 ${j.push.devices}대 중 ${j.push.pushed}대에 보냈습니다.`,
      };
    } catch (err) {
      return { ok: true, message: "공지는 올라갔지만 푸시를 보내지 못했습니다(인터넷 연결 확인): " + (err instanceof Error ? err.message : String(err)) };
    }
  }
);

ipcMain.handle("notice-hide", async (_e, id: string) => {
  const { error } = await getDb().from("guide_notices").update({ is_active: false }).eq("id", id);
  return error ? { ok: false, message: error.message } : { ok: true };
});

/* ── 앱 메모함(선생님이 앱에서 센터에 남긴 메모) ───────────────────────
   관리자 웹 「앱 메모함」과 같은 표(guide_memos)를 봅니다. 앱을 켜 두면 1분마다 살펴 새 메모가 오면 컴퓨터 알림으로 알립니다. */

type MemoRow = { id: string; staff: string; elder: string; body: string; createdAt: string; read: boolean };

async function loadMemos(showRead: boolean): Promise<{ rows: MemoRow[]; unread: number }> {
  const db = getDb();
  let q = db.from("guide_memos").select("id, employee_id, elder_name, body, created_at, read_at").order("created_at", { ascending: false }).limit(100);
  if (!showRead) q = q.is("read_at", null);
  const { data, error } = await q;
  if (error) throw new Error("메모를 읽지 못했습니다: " + error.message);
  const ids = [...new Set((data ?? []).map((m) => m.employee_id as string))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data: ps } = await db.from("profiles").select("id, name").in("id", ids);
    for (const p of ps ?? []) names.set(p.id as string, String(p.name));
  }
  const { count } = await db.from("guide_memos").select("id", { count: "exact", head: true }).is("read_at", null);
  return {
    unread: count ?? 0,
    rows: (data ?? []).map((m) => ({
      id: m.id as string,
      staff: names.get(m.employee_id as string) ?? "(알 수 없음)",
      elder: String(m.elder_name),
      body: String(m.body),
      createdAt: String(m.created_at),
      read: !!m.read_at,
    })),
  };
}

ipcMain.handle("memo-list", (_e, showRead: boolean) => loadMemos(!!showRead));
ipcMain.handle("memo-read", async (_e, id: string, read: boolean) => {
  const { error } = await getDb().from("guide_memos").update(read ? { read_at: new Date().toISOString() } : { read_at: null, read_by: null }).eq("id", id);
  return error ? { ok: false, message: error.message } : { ok: true };
});
ipcMain.handle("memo-notify-get", () => loadPrefs().memoNotify !== false);
ipcMain.handle("memo-notify-set", (_e, on: boolean) => {
  savePrefs({ memoNotify: !!on });
  return !!on;
});

let memoKnown: Set<string> | null = null;
function startMemoWatch(): void {
  const tick = async () => {
    try {
      const { rows } = await loadMemos(false);
      const ids = new Set(rows.map((r) => r.id));
      const fresh = memoKnown ? rows.filter((r) => !memoKnown!.has(r.id)) : [];
      const first = memoKnown === null;
      memoKnown = ids;
      if (loadPrefs().memoNotify === false) return;
      if (first && rows.length) {
        new Notification({ title: `앱 메모함: 읽지 않은 메모 ${rows.length}건`, body: "서류정리 도구의 「앱 메모함」에서 확인해 주세요." }).show();
      } else if (fresh.length) {
        const top = fresh[0];
        new Notification({
          title: `앱 메모 ${fresh.length}건 도착`,
          body: `${top.staff} · ${top.elder}: ${top.body.replace(/\s+/g, " ").slice(0, 80)}`,
        }).show();
      }
      if ((first && rows.length) || fresh.length) {
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("memo-changed", rows.length);
      }
    } catch {
      /* 인터넷이 끊겼거나 접속 설정이 없으면 다음 1분에 다시 봅니다 */
    }
  };
  setTimeout(() => void tick(), 8000);
  setInterval(() => void tick(), 60 * 1000);
}
app.whenReady().then(startMemoWatch);
app.whenReady().then(refreshAutoStartPath);

/* ── 주말·휴일 안내 확인 현황(어느 날 누구에게 안내가 갔고, 누가 앱에서 확인했는지) ───────────────
   관리자 웹 「앱 메모함」 위쪽 표와 같은 자료(guide_alerts)입니다. */

type AlertDay = { date: string; total: number; pushed: number; acked: number; unacked: string[]; noPush: string[]; text: string };

ipcMain.handle("alert-days", async (): Promise<AlertDay[]> => {
  const db = getDb();
  const { data, error } = await db
    .from("guide_alerts")
    .select("employee_id, alert_date, acked_at, push_sent_at, body")
    .eq("kind", "offday")
    .order("alert_date", { ascending: false })
    .limit(2000);
  if (error) throw new Error("안내 기록을 읽지 못했습니다: " + error.message);
  const ids = [...new Set((data ?? []).map((a) => a.employee_id as string))];
  const names = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data: ps } = await db.from("profiles").select("id, name").in("id", ids.slice(i, i + 100));
    for (const p of ps ?? []) names.set(p.id as string, String(p.name));
  }
  const days = new Map<string, AlertDay>();
  for (const a of data ?? []) {
    const k = String(a.alert_date);
    const d = days.get(k) ?? { date: k, total: 0, pushed: 0, acked: 0, unacked: [], noPush: [], text: "" };
    const name = names.get(a.employee_id as string) ?? "(알 수 없음)";
    d.total++;
    if (a.push_sent_at) d.pushed++;
    else d.noPush.push(name);
    if (a.acked_at) d.acked++;
    else d.unacked.push(name);
    days.set(k, d);
  }
  return [...days.values()].slice(0, 12).map((d) => ({ ...d, unacked: d.unacked.sort((a, b) => a.localeCompare(b, "ko")), noPush: d.noPush.sort((a, b) => a.localeCompare(b, "ko")) }));
});

/* ── 급여제공계획(어르신별 유의사항·시간 분배·센터 코멘트) ───────────────
   센터가 「노출」로 지정한 항목만 선생님 앱에 갑니다(서버가 숨긴 내용은 내려보내지 않음).
   1단계는 직접 입력·수정입니다. 포털에서 받기는 다음 단계에서 같은 표에 채웁니다. */

let planWin: BrowserWindow | null = null;

ipcMain.handle("plan-open", () => {
  if (planWin && !planWin.isDestroyed()) {
    planWin.focus();
    return;
  }
  planWin = new BrowserWindow({
    width: 1280,
    height: 840,
    title: "급여제공계획 (선생님 앱에 보일 내용)",
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  planWin.setMenuBarVisibility(false);
  void planWin.loadFile(path.join(__dirname, "care-plan.html"));
  planWin.on("closed", () => {
    planWin = null;
  });
});

type PlanCaution = { text: string; visible: boolean; tag?: string };
type PlanAlloc = { group?: string; label: string; cycle?: string; minutes: number; visible: boolean };
type PlanRow = {
  name: string; planNo: string; appliedFrom: string; appliedTo: string; writtenAt: string;
  cautions: PlanCaution[]; timeAlloc: PlanAlloc[]; comment: string; source: string; fetchedAt: string; updatedAt: string;
  goal?: string; opinion?: string; ltcNo?: string;
};

const planKey = (name: string) => String(name ?? "").replace(/\s/g, "");

function planFromDb(r: Record<string, unknown>): PlanRow {
  return {
    name: String(r.elder_name ?? ""),
    planNo: String(r.plan_no ?? ""),
    appliedFrom: String(r.applied_from ?? ""),
    appliedTo: String(r.applied_to ?? ""),
    writtenAt: String(r.written_at ?? ""),
    cautions: ((r.cautions ?? []) as PlanCaution[]).map((c) => ({ text: String(c.text ?? ""), visible: !!c.visible, tag: String(c.tag ?? "") })),
    timeAlloc: ((r.time_alloc ?? []) as PlanAlloc[]).map((t) => ({ group: String(t.group ?? ""), label: String(t.label ?? ""), cycle: String(t.cycle ?? ""), minutes: Number(t.minutes) || 0, visible: !!t.visible })),
    comment: String(r.center_comment ?? ""),
    source: String(r.source ?? "manual"),
    fetchedAt: String(r.fetched_at ?? ""),
    updatedAt: String(r.updated_at ?? ""),
    goal: String(r.goal_text ?? ""),
    opinion: String(r.opinion_text ?? ""),
    ltcNo: String(r.ltc_no ?? ""),
  };
}

/** 선생님에게 보이는 내용만 뽑아 문자열로(바뀌었는지 비교용) */
const planVisible = (p: { planNo: string; appliedFrom: string; appliedTo: string; cautions: PlanCaution[]; timeAlloc: PlanAlloc[]; comment: string }) =>
  JSON.stringify([
    p.planNo, p.appliedFrom, p.appliedTo,
    p.cautions.filter((c) => c.visible && c.text.trim()).map((c) => c.text.trim()),
    p.timeAlloc.filter((t) => t.visible && t.label.trim()).map((t) => [t.group ?? "", t.label.trim(), t.cycle ?? "", t.minutes]),
    p.comment.trim(),
  ]);

ipcMain.handle("plan-list", async () => {
  const db = getDb();
  const since = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 7);
  const names = new Map<string, string>();
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await db.from("guide_schedule_visits").select("elder_name").gte("month", since).order("id").range(from, from + 999);
    if (error) throw new Error("어르신 목록을 읽지 못했습니다: " + error.message);
    for (const v of data ?? []) names.set(planKey(String(v.elder_name)), String(v.elder_name));
    if (!data || data.length < 1000) break;
  }
  const { data: plans, error } = await db.from("guide_care_plans").select("*");
  if (error) throw new Error("급여제공계획을 읽지 못했습니다: " + error.message);
  return { elders: [...names.values()], plans: (plans ?? []).map((r) => planFromDb(r as Record<string, unknown>)) };
});

ipcMain.handle("plan-save", async (_e, p: Partial<PlanRow> & { name: string }) => {
  const name = String(p.name ?? "").trim();
  if (!name) return { ok: false, message: "어르신 이름이 없습니다." };
  const date = (s: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s ?? "")) ? String(s) : null);
  for (const [label, v] of [["적용기간 시작", p.appliedFrom], ["적용기간 끝", p.appliedTo], ["작성일", p.writtenAt]] as [string, unknown][]) {
    if (v && !date(v)) return { ok: false, message: `${label} 날짜 형식이 맞지 않습니다.` };
  }
  const cautions = (p.cautions ?? []).map((c) => ({ text: String(c.text ?? "").trim().slice(0, 1000), visible: !!c.visible, tag: String(c.tag ?? "").slice(0, 60) })).filter((c) => c.text);
  const timeAlloc = (p.timeAlloc ?? [])
    .map((t) => ({ group: String(t.group ?? "").trim().slice(0, 40), label: String(t.label ?? "").trim().slice(0, 300), cycle: String(t.cycle ?? "").trim().slice(0, 20), minutes: Math.max(0, Math.round(Number(t.minutes) || 0)), visible: !!t.visible }))
    .filter((t) => t.label);
  const next: PlanRow = {
    name, planNo: String(p.planNo ?? "").trim(), appliedFrom: String(p.appliedFrom ?? ""), appliedTo: String(p.appliedTo ?? ""),
    writtenAt: String(p.writtenAt ?? ""), cautions, timeAlloc, comment: String(p.comment ?? "").trim().slice(0, 2000),
    source: p.source === "portal" ? "portal" : "manual", fetchedAt: String(p.fetchedAt ?? ""), updatedAt: "",
  };
  const db = getDb();
  const key = planKey(name);
  const { data: old } = await db.from("guide_care_plans").select("*").eq("elder_key", key).maybeSingle();
  const prev = old ? planFromDb(old as Record<string, unknown>) : null;

  // 계획서 번호가 바뀌면 이전 본을 기록으로 남긴다.
  let versioned = false;
  if (prev && prev.planNo && next.planNo && prev.planNo !== next.planNo) {
    const v = await db.from("guide_care_plan_versions").insert({ elder_key: key, plan_no: prev.planNo, snapshot: prev });
    versioned = !v.error;
  }
  // 선생님에게 보이는 내용이 바뀐 때만 updated_at 을 올린다(앱의 「새 계획서」 표시 기준).
  const changed = !prev || planVisible(prev) !== planVisible(next);
  const row = {
    elder_key: key, elder_name: name, plan_no: next.planNo || null,
    applied_from: date(next.appliedFrom), applied_to: date(next.appliedTo), written_at: date(next.writtenAt),
    cautions, time_alloc: timeAlloc, center_comment: next.comment || null, source: next.source,
    fetched_at: next.fetchedAt || null,
    ...(changed ? { updated_at: new Date().toISOString() } : {}),
  };
  const up = await db.from("guide_care_plans").upsert(row, { onConflict: "elder_key" }).select("*").single();
  if (up.error || !up.data) return { ok: false, message: "저장하지 못했습니다: " + (up.error?.message ?? "알 수 없음") };
  makeLogger()({ kind: "ok", text: `[급여계획] 저장: ${name} (유의사항 ${cautions.length}·시간 분배 ${timeAlloc.length}${changed ? "·선생님 앱 내용 변경" : ""})` });
  return { ok: true, plan: planFromDb(up.data as Record<string, unknown>), versioned };
});

/* ── 포털에서 급여제공계획서 받기 ───────────────────────────────────
   포털 급여제공계획서 내역 화면에서 어르신마다 최신 계획서를 PDF 로 받아 작업 폴더\급여제공계획서\ 에 둡니다. */

let planDlRunning = false;

ipcMain.handle("plan-dl-run", async (_e, opts: { onlyOne: boolean; reason: string; names?: string[] }) => {
  if (planDlRunning) return { ok: false, message: "이미 진행 중입니다." };
  const work = loadPrefs().downloadDir;
  if (!work) return { ok: false, message: "저장 폴더가 정해지지 않았습니다." };
  planDlRunning = true;
  const log = makeLogger((l) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("plan-dl-log", l);
  });
  try {
    log({ kind: "info", text: "[급여계획] 받기를 시작합니다" + (opts.onlyOne ? "(한 명만 시험)" : "") });
    const r = await runPlanDownload(
      {
        saveDir: work, reason: opts.reason, onlyOne: !!opts.onlyOne, names: opts.names,
        onSaved: async (json) => {
          const parsed = parsePlanFile(json as Parameters<typeof parsePlanFile>[0]);
          if (!parsed) return "화면 자료에서 계획서 내용을 읽지 못해 표에는 넣지 않았습니다(PDF 와 .json 은 저장됨).";
          const res = await importPlan(getDb(), parsed, new Date().toISOString());
          return res.message;
        },
      },
      (l) => log({ kind: l.kind, text: "[급여계획] " + l.text })
    );
    const message = `받음 ${r.saved} · 건너뜀 ${r.skipped} · 실패 ${r.failed}${r.stopped ? " · 중지됨" : ""} — 저장 위치: ${r.folder}`;
    log({ kind: r.failed ? "warn" : "ok", text: "[급여계획] " + message });
    return { ok: r.failed === 0, message, folder: r.folder };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log({ kind: "error", text: "[급여계획] " + message });
    return { ok: false, message };
  } finally {
    planDlRunning = false;
  }
});
/* ── 포털에서 모니터링 읽기 ─────────────────────────────────────
   포털 모니터링 내역 화면(서비스모니터링)에서 어르신마다 최신 계획서의 모니터링(머리·목표 표·종합의견·체크)을 읽어
   작업 폴더\모니터링\받은것\*.json 에 두고 앱 모니터링 표에 보관합니다. 읽기만 합니다. */
let monDlRunning = false;
ipcMain.handle("mon-dl-run", async (_e, opts: { onlyOne: boolean; allPlans?: boolean; names?: string[] }) => {
  if (monDlRunning) return { ok: false, message: "이미 진행 중입니다." };
  const work = loadPrefs().downloadDir;
  if (!work) return { ok: false, message: "저장 폴더가 정해지지 않았습니다." };
  monDlRunning = true;
  const log = makeLogger((l) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("mon-dl-log", l);
  });
  try {
    log({ kind: "info", text: "[모니터링] 읽기를 시작합니다" + (opts.onlyOne ? "(한 명만 시험)" : "") });
    const r = await runMonitoringDownload(
      { saveDir: work, onlyOne: !!opts.onlyOne, allPlans: !!opts.allPlans, names: opts.names, onSaved: (json) => careCore.importMonitoringPortal(getDb(), json as Parameters<typeof careCore.importMonitoringPortal>[1]) },
      (l) => log({ kind: l.kind, text: "[모니터링] " + l.text })
    );
    const message = `읽음 ${r.saved} · 건너뜀 ${r.skipped} · 실패 ${r.failed}${r.stopped ? " · 중지됨" : ""} — 저장 위치: ${r.folder}`;
    log({ kind: r.failed ? "warn" : "ok", text: "[모니터링] " + message });
    return { ok: r.failed === 0, message, folder: r.folder };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log({ kind: "error", text: "[모니터링] " + message });
    return { ok: false, message };
  } finally {
    monDlRunning = false;
  }
});
ipcMain.handle("mon-dl-stop", () => {
  requestMonStop();
  return true;
});

ipcMain.handle("plan-dl-stop", () => {
  requestPlanStop();
  return true;
});

/* ── 포털에서 개인별장기요양이용계획서 받기 ─────────────────────────
   급여제공계획서 화면에서 어르신마다 최신 이용계획서를 PDF 로 받아 작업 폴더\개인별장기요양이용계획서\ 에 둡니다.
   이 서류는 「어르신에게 권고된 항목」과 「총 횟수·시간」의 기준입니다(급여제공계획서·기준표를 가릴 때 대조). */

let iyongDlRunning = false;

ipcMain.handle("iyong-dl-run", async (_e, opts: { onlyOne: boolean; reason: string; names?: string[] }) => {
  if (iyongDlRunning) return { ok: false, message: "이미 진행 중입니다." };
  const work = loadPrefs().downloadDir;
  if (!work) return { ok: false, message: "저장 폴더가 정해지지 않았습니다." };
  iyongDlRunning = true;
  const log = makeLogger((l) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("plan-dl-log", l);
  });
  try {
    log({ kind: "info", text: "[이용계획서] 받기를 시작합니다" + (opts.onlyOne ? "(한 명만 시험)" : "") });
    const r = await runIyongDownload(
      {
        saveDir: work, reason: opts.reason, onlyOne: !!opts.onlyOne, names: opts.names,
        onSaved: async (json) => {
          const p = parseIyongFile(json as Parameters<typeof parseIyongFile>[0]);
          if (!p) return "화면 자료에서 이용계획서 내용을 읽지 못했습니다(PDF 와 .json 은 저장됨).";
          const use = p.use.map((u) => `${u.type} ${u.term} ${u.count}회${u.minutes ? " " + u.minutes + "분" : ""}`).join(" · ");
          return `${p.grade} · ${use || "이용 횟수 없음"} · 영역 ${p.areas.length}개 · 필요내용 ${p.areas.reduce((a, x) => a + x.items.length, 0)}항목 · 유의사항 ${p.cautions.length}건`;
        },
      },
      (l) => log({ kind: l.kind, text: "[이용계획서] " + l.text })
    );
    const message = `받음 ${r.saved} · 건너뜀 ${r.skipped} · 포털이 막음 ${r.blocked} · 실패 ${r.failed}${r.stopped ? " · 중지됨" : ""} — 저장 위치: ${r.folder}`;
    log({ kind: r.failed ? "warn" : "ok", text: "[이용계획서] " + message });
    return { ok: r.failed === 0, message, folder: r.folder };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log({ kind: "error", text: "[이용계획서] " + message });
    return { ok: false, message };
  } finally {
    iyongDlRunning = false;
  }
});
ipcMain.handle("iyong-dl-stop", () => {
  requestIyongStop();
  return true;
});

/** 이미 받아 둔 .json 들을 읽어 앱 계획서 표에 반영합니다(어르신마다 가장 늦은 적용기간 한 건만). */
ipcMain.handle("plan-import-all", async () => {
  const work = loadPrefs().downloadDir;
  if (!work) return { ok: false, message: "저장 폴더가 정해지지 않았습니다." };
  const dir = path.join(work, "급여제공계획서");
  if (!existsSync(dir)) return { ok: false, message: "받아 둔 급여제공계획서 폴더가 없습니다: " + dir };
  const log = makeLogger((l) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("plan-dl-log", l);
  });
  const best = new Map<string, { file: string; from: string; parsed: NonNullable<ReturnType<typeof parsePlanFile>> }>();
  let unreadable = 0;
  for (const f of readdirSync(dir).filter((x) => x.toLowerCase().endsWith(".json"))) {
    try {
      const parsed = parsePlanFile(JSON.parse(readFileSync(path.join(dir, f), "utf8")));
      if (!parsed) { unreadable++; continue; }
      const k = parsed.ltcNo || parsed.name;
      const cur = best.get(k);
      if (!cur || parsed.appliedFrom + parsed.planNo > cur.from + cur.parsed.planNo) best.set(k, { file: f, from: parsed.appliedFrom, parsed });
    } catch { unreadable++; }
  }
  const counts: Record<string, number> = {};
  const db = getDb();
  for (const { parsed } of best.values()) {
    const r = await importPlan(db, parsed, new Date().toISOString());
    counts[r.status] = (counts[r.status] ?? 0) + 1;
    log({ kind: r.status === "error" ? "error" : "info", text: `[급여계획] ${parsed.name}: ${r.message}` });
  }
  const message = `어르신 ${best.size}명 반영 — 새로 ${counts["new"] ?? 0} · 같은 계획서 갱신 ${counts["same"] ?? 0} · 새 계획서로 교체 ${counts["newer-plan"] ?? 0} · 건너뜀 ${counts["skipped-old"] ?? 0} · 실패 ${counts["error"] ?? 0}` + (unreadable ? ` · 읽지 못한 파일 ${unreadable}` : "");
  log({ kind: counts["error"] ? "warn" : "ok", text: "[급여계획] " + message });
  return { ok: !counts["error"], message };
});
