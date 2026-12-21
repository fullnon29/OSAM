// 공단 포털에서 업무수행일지를 받아 오는 창.
//
// 로그인은 선생님이 직접 하십니다. 아이디·비밀번호·인증서는 이 프로그램이
// 저장하지도, 대신 입력하지도 않습니다. 간편인증·공동인증서는 애초에 자동화가
// 되지 않고, 되더라도 남의 손에 맡길 일이 아니기 때문입니다.
//
// 프로그램이 맡는 것은 손이 많이 가는 부분입니다.
//   - 내려받은 파일을 지정한 폴더(구글 드라이브 동기화 폴더)에 자동으로 저장
//   - 같은 파일을 두 번 받지 않도록 이름을 정리
//   - 받은 즉시 어르신을 알아내 연결 (본문에 성명과 인정번호가 있습니다)
//
// 로그인 상태는 창을 닫아도 유지됩니다(persist 세션). 매번 로그인하지 않아도
// 되도록 한 것이며, 저장되는 것은 브라우저 쿠키뿐입니다.

import { app, BrowserWindow, screen, session } from "electron";
import { appendFileSync, readFileSync } from "node:fs";
import { extractPdfText } from "../src/lib/documents/extract-text";
import {
  STEP_CLICK_PRINT,
  STEP_CLOSE,
  STEP_CLOSE_PREVIEW,
  stepExportPdf,
  STEP_LIST_LOGS,
  STEP_PROBE,
  stepRecordReady,
  stepConfirmWarning,
  stepOpenLog,
  stepSelectRecipient,
} from "./portal-steps";

import { mkdirSync, existsSync } from "node:fs";
import path from "node:path";

/** 공단 장기요양기관 업무포털 */
export const PORTAL_URL = "https://longtermcare.or.kr";

const PARTITION = "persist:ltc-portal";

let portalWindow: BrowserWindow | null = null;

export type DownloadEvent =
  | { kind: "saved"; file: string; bytes: number }
  | { kind: "failed"; file: string; reason: string }
  /** 사람이 받은 PDF 를 열어 보고 어르신·서류 종류·날짜로 이름을 바꿔 두었을 때 */
  | { kind: "sorted"; file: string; message: string };

/** 파일 이름에 쓸 수 없는 글자를 걷어 냅니다. */
function safeName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_").trim() || "download";
}

/** 같은 이름이 있으면 뒤에 번호를 붙입니다. 덮어쓰지 않습니다. */
function uniquePath(dir: string, name: string): string {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let candidate = path.join(dir, name);
  let n = 2;
  while (existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${n})${ext}`);
    n++;
  }
  return candidate;
}

/**
 * 포털 창을 엽니다.
 *
 * @param saveDir 내려받은 파일을 둘 폴더. 구글 드라이브 동기화 폴더를 지정하면
 *                받는 즉시 드라이브에 올라갑니다.
 * @param onEvent 저장 결과를 화면에 알리는 통로
 */
/**
 * 포털이 새로 여는 창을 어떻게 다룰지 정합니다.
 *
 * 이 포털은 기록창·인쇄 미리보기를 새 창으로 띄우고, 그중에는 주소가
 * about:blank 인 빈 창도 있습니다(열어 놓고 내용을 채워 넣는 방식).
 * 그런 주소를 윈도우에 넘기면 "이 링크를 열려면 새 앱이 필요합니다" 창이
 * 뜹니다. 포털이 여는 창은 모두 우리가 같은 세션으로 열어 줍니다.
 *
 * 바깥 프로그램으로는 아무것도 넘기지 않습니다. 화면이 시키는 대로
 * 운영체제를 여는 것은 위험하기 때문입니다.
 */
function attachWindowBehavior(wc: Electron.WebContents): void {
  wc.setWindowOpenHandler(({ url }) => {
    const isBlank = !url || url === "about:blank" || url.startsWith("about:");
    // blob: 은 화면이 방금 만든 파일 주소입니다. 엑셀 내려받기를 이 방식으로 여는 화면이 있어
    // 막으면 다운로드가 조용히 사라집니다. (같은 세션의 창으로 열어 will-download 로 받습니다.)
    if (isBlank || url.startsWith("http://") || url.startsWith("https://") || url.startsWith("blob:")) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 1100,
          height: 800,
          autoHideMenuBar: true, // 빈 창에 File/Edit/View 메뉴줄이 뜨지 않게
          webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true },
        },
      };
    }
    // javascript:, ms-windows-store: 같은 것은 열지 않습니다.
    dlLog("창 열기 거부: " + String(url).slice(0, 120));
    return { action: "deny" };
  });

  // 그렇게 열린 창이 또 창을 여는 경우가 있어 같은 규칙을 물려줍니다.
  wc.on("did-create-window", (child) => {
    attachWindowBehavior(child.webContents);
    tidyMainPortalWindow(wc, child);
  });
}

/**
 * 로그인 뒤 포털이 '장기요양정보시스템' 창을 새로 띄우면 화면이 두 개가 됩니다(로그인용 포털 창 + 업무 창).
 * 업무는 새 창에서만 하므로, 그 창이 뜨면 처음 포털 창은 숨기고 업무 창을 크게 합니다.
 * 닫지 않고 숨기기만 하는 까닭: 포털이 창을 닫을 때 로그아웃을 시키는 경우가 있어, 닫으면 업무 창의 로그인이
 * 풀릴 수 있기 때문입니다. 업무 창을 닫으면 숨겼던 포털 창이 다시 나타납니다(다시 로그인할 수 있게).
 */
function tidyMainPortalWindow(opener: Electron.WebContents, child: BrowserWindow): void {
  if (!portalWindow || portalWindow.isDestroyed() || opener !== portalWindow.webContents) return;
  let hidden = false;
  child.webContents.on("page-title-updated", (_e, title) => {
    if (hidden || !/장기요양정보시스템/.test(title)) return;
    if (!portalWindow || portalWindow.isDestroyed() || child.isDestroyed()) return;
    hidden = true;
    portalWindow.hide();
    bigWindows.add(child);
    fitPortalWindow(child);
    child.focus();
  });
  child.once("closed", () => {
    bigWindows.delete(child);
    if (hidden && portalWindow && !portalWindow.isDestroyed()) portalWindow.show();
    setTimeout(undockIfNoPortal, 300);
  });
}

/* ── 앱 패널을 포털 오른쪽에 붙이기 ─────────────────────────────
   포털로 일하는 동안 이 프로그램 창을 화면 오른쪽 띠(PANEL_W)로 붙이고, 포털 창은 나머지 왼쪽을 채웁니다.
   '숨기기'를 누르면 패널을 숨기고 포털이 화면 전체를 씁니다. 화면 오른쪽 가운데의 ◀ 탭을 누르면 다시 나옵니다.
   포털 창이 모두 닫히면 패널은 원래 크기·자리로 돌아갑니다. */

const PANEL_W = 520;
let panelWin: BrowserWindow | null = null;
let panelDocked = false;
let panelHidden = false;
let panelPrev: Electron.Rectangle | null = null;
let tabWin: BrowserWindow | null = null;
let panelListener: ((docked: boolean, hidden: boolean) => void) | null = null;
/** 화면 크기로 맞춰 줄 포털 창(로그인 창·업무 창). 공지 같은 작은 팝업은 넣지 않습니다. */
const bigWindows = new Set<BrowserWindow>();

export function setPanelWindow(win: BrowserWindow, listener: (docked: boolean, hidden: boolean) => void): void {
  panelWin = win;
  panelListener = listener;
}

function notifyPanel(): void {
  try {
    panelListener?.(panelDocked, panelHidden);
  } catch {
    /* 화면이 닫혔으면 그만입니다. */
  }
}

function fitPortalWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  if (!panelDocked || !panelWin || panelWin.isDestroyed()) {
    win.maximize();
    return;
  }
  const wa = screen.getDisplayMatching(panelWin.getBounds()).workArea;
  if (win.isMaximized()) win.unmaximize();
  win.setBounds({ x: wa.x, y: wa.y, width: panelHidden ? wa.width : wa.width - PANEL_W, height: wa.height });
}

function refitPortalWindows(): void {
  for (const w of bigWindows) fitPortalWindow(w);
}

function dockPanel(): void {
  if (!panelWin || panelWin.isDestroyed() || panelDocked) return;
  panelPrev = panelWin.getBounds();
  if (panelWin.isMaximized()) panelWin.unmaximize();
  if (panelWin.isMinimized()) panelWin.restore();
  const wa = screen.getDisplayMatching(panelWin.getBounds()).workArea;
  panelDocked = true;
  panelHidden = false;
  panelWin.setBounds({ x: wa.x + wa.width - PANEL_W, y: wa.y, width: PANEL_W, height: wa.height });
  panelWin.show();
  refitPortalWindows();
  notifyPanel();
}

function undockIfNoPortal(): void {
  if (!panelDocked || portalWindows().length) return;
  panelDocked = false;
  panelHidden = false;
  if (tabWin && !tabWin.isDestroyed()) tabWin.destroy();
  tabWin = null;
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.show();
    if (panelPrev) panelWin.setBounds(panelPrev);
  }
  notifyPanel();
}

function showTab(): void {
  if (tabWin && !tabWin.isDestroyed()) {
    tabWin.show();
    return;
  }
  if (!panelWin || panelWin.isDestroyed()) return;
  const wa = screen.getDisplayMatching(panelWin.getBounds()).workArea;
  tabWin = new BrowserWindow({
    width: 30,
    height: 140,
    x: wa.x + wa.width - 30,
    y: wa.y + Math.round(wa.height / 2) - 70,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    // 우리가 만든 고정 화면만 싣는 작은 탭이라 신호를 보내는 데 필요한 만큼만 연결합니다.
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  const html =
    "<body style=\"margin:0;background:#2f6f5e;color:#fff;display:flex;align-items:center;justify-content:center;" +
    "cursor:pointer;font:700 18px sans-serif;user-select:none\" title=\"오샘 패널 열기\" " +
    "onclick=\"require('electron').ipcRenderer.send('panel-show')\">◀</body>";
  void tabWin.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  tabWin.on("closed", () => {
    tabWin = null;
  });
}

/** 패널을 숨기거나 다시 보입니다. 포털에 붙어 있을 때만 동작합니다. */
export function setPanelHidden(hide: boolean): void {
  if (!panelDocked || !panelWin || panelWin.isDestroyed()) return;
  panelHidden = hide;
  if (hide) {
    panelWin.hide();
    showTab();
  } else {
    panelWin.show();
    if (tabWin && !tabWin.isDestroyed()) tabWin.hide();
  }
  refitPortalWindows();
  notifyPanel();
}

/* ── 로그인 화면의 기관기호 자동 입력 ───────────────────────────
   기관기호(11자리)만 채웁니다. 아이디·비밀번호·인증서는 여전히 직접 하시고, 로그인 단추도 누르지 않습니다. */

let orgCode = "";
let orgAutofill = false;

export function setPortalOptions(opts: { orgCode?: string; orgAutofill?: boolean }): void {
  if (opts.orgCode !== undefined) orgCode = /^\d{11}$/.test(opts.orgCode.trim()) ? opts.orgCode.trim() : "";
  if (opts.orgAutofill !== undefined) orgAutofill = !!opts.orgAutofill;
}

function fillOrgCode(wc: Electron.WebContents): void {
  if (!orgAutofill || !orgCode || wc.isDestroyed()) return;
  if (!/\/auth\/login\/loginForm\.web/.test(wc.getURL())) return;
  const script =
    "(async () => {" +
    " const wait = (ms) => new Promise((r) => setTimeout(r, ms));" +
    " for (let i = 0; i < 20; i++) {" +
    "  const tab = [...document.querySelectorAll('button')].find((b) => b.innerText.replace(/\\s/g, '') === '장기요양관련기관로그인');" +
    "  const inp = document.getElementById('userNo');" +
    "  if (tab && inp) {" +
    "   if (inp.offsetParent === null) tab.click();" +
    "   await wait(300);" +
    "   const el = document.getElementById('userNo');" +
    "   if (el && el.offsetParent !== null) {" +
    "    if (!el.value) {" +
    "     el.focus(); el.value = " + JSON.stringify(orgCode) + ";" +
    "     el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));" +
    "    }" +
    "    return 'ok';" +
    "   }" +
    "  }" +
    "  await wait(300);" +
    " }" +
    " return 'no';" +
    "})()";
  wc.executeJavaScript(script, true).then(
    (r) => dlLog("기관기호 자동 입력: " + r),
    (e) => dlLog("기관기호 자동 입력 실패: " + String(e))
  );
}

/** 응답 주소 → 헤더에서 되살린 한글 파일 이름 */
const fixedNames = new Map<string, string>();

/**
 * Content-Disposition 의 filename= 이 UTF-8 바이트를 그대로 담고 있으면(헤더가 Latin-1 로 읽혀 깨짐) 되돌립니다.
 * filename*=UTF-8''… 형식이 있으면 크롬이 이미 바르게 읽으므로 건드리지 않습니다.
 */
export function repairDispositionName(cd: string): string | null {
  if (!cd || /filename\*\s*=/i.test(cd)) return null;
  const m = /filename\s*=\s*"?([^";]+)"?/i.exec(cd);
  if (!m) return null;
  const raw = m[1].trim();
  let candidate = raw;
  if (/%[0-9a-f]{2}/i.test(raw)) {
    try {
      candidate = decodeURIComponent(raw);
    } catch {
      /* 그대로 둡니다 */
    }
  }
  if (/[\u0080-ÿ]/.test(candidate)) {
    const back = Buffer.from(candidate, "latin1").toString("utf8");
    if (!back.includes("�") && /[가-힣]/.test(back)) candidate = back;
  }
  return candidate !== raw || /[가-힣]/.test(candidate) ? candidate : null;
}

/**
 * 내려받기를 시작한 새 창이 내려받기 뒤에도 빈 창(about:blank·blob:·받은 주소 그대로)이면 닫습니다.
 * 포털 창과 업무 창(장기요양정보시스템), 내용이 있는 창은 건드리지 않습니다.
 */
function closeLeftoverDownloadWindow(origin: BrowserWindow | null, itemUrl: string): void {
  // 내려받은 창이 아니라 다른 창에 빈 창이 남는 경우도 있어, 주소가 비어 있고 제목도 없는 창은 함께 정리합니다.
  for (const w of portalWindows()) {
    if (w === portalWindow || w === origin || w.isDestroyed()) continue;
    const u = w.webContents.getURL();
    const t = w.webContents.getTitle().trim();
    if ((!u || u === "about:blank") && (!t || t === "about:blank")) {
      dlLog("내려받기 뒤 빈 주소의 창을 닫음");
      try { w.destroy(); } catch { /* 이미 닫힘 */ }
    }
  }
  const win = origin;
  if (!win || win.isDestroyed() || win === portalWindow) return;
  const wc = win.webContents;
  const url = wc.getURL();
  const title = wc.getTitle();
  const blank = !url || url === "about:blank" || url.startsWith("blob:") || url.startsWith("data:") || url === itemUrl;
  if (!blank || /장기요양정보시스템/.test(title)) {
    dlLog("내려받기 뒤 창을 남겨 둠: url=" + url.slice(0, 80) + " title=" + title.slice(0, 40));
    return;
  }
  dlLog("내려받기 뒤 빈 창을 닫음: url=" + (url || "(빈 주소)"));
  try {
    win.destroy();
  } catch {
    /* 이미 닫혔으면 그만입니다. */
  }
}

/** 내려받기 기록 파일:%APPDATA%\osam-desktop\download-log.txt (개인정보가 될 수 있는 주소 뒤쪽 값은 적지 않습니다) */
function dlLog(line: string): void {
  try {
    appendFileSync(path.join(app.getPath("userData"), "download-log.txt"), `[${new Date().toISOString()}] ${line}\n`, "utf8");
  } catch {
    /* 기록 실패는 무시 */
  }
}

const PORTAL_TITLE = "공단 포털 — 업무수행일지 받기";
let titleTimer: NodeJS.Timeout | null = null;

/** 내려받기 결과를 포털 창 제목에 잠깐 보여 줍니다. 포털 화면에는 아무 표시가 없어 받았는지 알 수 없기 때문입니다. */
function flashPortalTitle(text: string): void {
  if (!portalWindow || portalWindow.isDestroyed()) return;
  portalWindow.setTitle(text);
  if (titleTimer) clearTimeout(titleTimer);
  titleTimer = setTimeout(() => {
    if (portalWindow && !portalWindow.isDestroyed()) portalWindow.setTitle(PORTAL_TITLE);
  }, 15000);
}

export function openPortal(saveDir: string, onEvent: (e: DownloadEvent) => void): BrowserWindow {
  if (portalWindow && !portalWindow.isDestroyed()) {
    // 로그인 창을 숨겨 둔 상태(업무 창만 보이는 중)라면 그 업무 창을 앞으로 가져옵니다.
    if (!portalWindow.isVisible()) {
      const work = portalWindows().find((w) => w !== portalWindow && w.isVisible());
      if (work) {
        if (work.isMinimized()) work.restore();
        work.focus();
        return portalWindow;
      }
      portalWindow.show();
    }
    portalWindow.focus();
    return portalWindow;
  }

  mkdirSync(saveDir, { recursive: true });

  const ses = session.fromPartition(PARTITION);

  // 내려받기가 시작되면 저장 위치를 프로그램이 정합니다.
  // 창이 뜰 때마다 붙지 않도록 한 번만 겁니다.
  ses.removeAllListeners("will-download");

  // 파일처럼 보이는 응답(첨부·엑셀·pdf·zip 등)을 기록해 둡니다. 내려받기가 안 될 때 서버가 파일을 줬는데
  // 앱이 받지 못한 것인지(will-download 없음), 서버가 아예 주지 않은 것인지 가리기 위함입니다.
  ses.webRequest.onHeadersReceived({ urls: ["<all_urls>"] }, (details, callback) => {
    try {
      const h = details.responseHeaders ?? {};
      const get = (k: string) => {
        const key = Object.keys(h).find((x) => x.toLowerCase() === k);
        return key ? String(h[key]) : "";
      };
      const cd = get("content-disposition");
      const ct = get("content-type");
      const fixed = repairDispositionName(cd);
      if (fixed) fixedNames.set(details.url, fixed);
      if (/attachment|filename/i.test(cd) || /excel|spreadsheet|octet-stream|pdf|zip|csv/i.test(ct)) {
        const u = new URL(details.url);
        dlLog("응답 " + details.statusCode + " " + details.method + " " + u.origin + u.pathname + " | " + ct + " | " + cd);
      }
    } catch {
      /* 기록 실패는 무시 */
    }
    callback({});
  });

  ses.on("will-download", (_event, item, originWc) => {
    markDownloadInRecording(item.getURL());
    const originWin = originWc ? BrowserWindow.fromWebContents(originWc) : null;
    dlLog(
      "내려받기를 시작한 창: " +
        (originWin && originWin !== portalWindow ? "새 창" : "포털 창") +
        " url=" + (originWc ? originWc.getURL().slice(0, 80) : "?") +
        " title=" + (originWc ? originWc.getTitle().slice(0, 40) : "?")
    );
    try {
      const u = new URL(item.getURL());
      dlLog("내려받기 시작 " + u.origin + u.pathname + " | " + item.getFilename() + " | " + item.getMimeType());
    } catch {
      dlLog("내려받기 시작 " + item.getFilename());
    }
    // 포털이 첨부 파일 이름을 UTF-8 바이트 그대로 헤더에 실어 보내면 크롬이 한글을 깨뜨린 이름("ì¥ê¸°…")으로 받습니다.
    // 헤더에서 되살린 이름이 있으면 그것을 씁니다.
    let name = safeName(item.getURLChain().map((u) => fixedNames.get(u)).find(Boolean) ?? item.getFilename());
    // 서버가 이름에 확장자를 안 주는 경우(엑셀 내보내기 등)는 형식으로 덧붙입니다.
    if (!path.extname(name)) {
      const mime = (item.getMimeType() || "").toLowerCase();
      if (/spreadsheetml/.test(mime)) name += ".xlsx";
      else if (/ms-excel/.test(mime)) name += ".xls";
      else if (/pdf/.test(mime)) name += ".pdf";
    }
    // 받은 파일은 이름으로 갈래를 나눠 작업 폴더 아래 하위 폴더에 모읍니다(정리하지 않아도 되게).
    // (일정계획·RFID 전송내용·업무수행일지/급여제공 PDF(report…)·급여제공계획서 목록·직원 명단) — 새 갈래는 여기에 한 줄 추가
    const sub = /^일정계획/.test(name)
      ? "일정계획"
      : /^RFID/i.test(name)
        ? "RFID전송내용"
        : /^report(\s*\(\d+\))?\.pdf$/i.test(name)
          ? "업무수행일지"
          : /^장기요양\s*급여제공계획서\s*내역/.test(name)
            ? path.join("급여제공계획서", "목록")
            : /^직원[_ ]?다운로드|^직원\s*현황/.test(name)
              ? "직원명단"
              : "";
    const dir = sub ? path.join(saveDir, sub) : saveDir;
    if (sub) mkdirSync(dir, { recursive: true });
    const target = uniquePath(dir, name);
    item.setSavePath(target);
    flashPortalTitle("내려받는 중… " + name);

    item.once("done", (_e, state) => {
      dlLog("내려받기 끝 " + state + " → " + target + " (" + item.getReceivedBytes() + "바이트)");
      // 엑셀 내려받기는 빈 새 창을 열고 거기서 파일을 받는 방식입니다. 받고 나면 빈 창만 남으므로 닫습니다.
      const itemUrl = item.getURL();
      setTimeout(() => closeLeftoverDownloadWindow(originWin, itemUrl), 700);
      if (state === "completed") {
        onEvent({ kind: "saved", file: target, bytes: item.getReceivedBytes() });
        flashPortalTitle("내려받음 ✔ " + path.basename(target) + "  →  " + saveDir);
        // 자동 받기가 기다리는 파일(또는 방금까지 자동 받기가 돌던 때)은 건드리지 않고, 사람이 직접 받은 PDF 만 이름을 정리합니다.
        const automated = !!pendingDownload || Date.now() - lastWaitAt < 90000;
        if (!automated && postDownload) {
          postDownload(target)
            .then((r) => {
              if (r) {
                onEvent({ kind: "sorted", file: r.file, message: r.message });
                flashPortalTitle("정리함 ✔ " + path.basename(r.file));
              }
            })
            .catch((e) => dlLog("받은 파일 정리 실패: " + String(e)));
        }
        notifyDownload(target);
      } else {
        onEvent({ kind: "failed", file: name, reason: state });
        flashPortalTitle("내려받지 못함 ✘ " + name + " (" + state + ")");
        notifyDownload(null);
      }
    });
  });

  portalWindow = new BrowserWindow({
    width: 1280,
    height: 900,
    title: PORTAL_TITLE,
    webPreferences: {
      partition: PARTITION,
      // 포털 화면에는 우리 프로그램 기능을 일절 열어 주지 않습니다.
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  attachWindowBehavior(portalWindow.webContents);

  // 켜질 때 화면 가득(최대화). 앱 패널이 있으면 패널을 오른쪽에 붙이고 나머지를 채웁니다.
  bigWindows.add(portalWindow);
  dockPanel();
  fitPortalWindow(portalWindow);

  // 로그인 화면이 뜨면 기관기호를 채웁니다(설정이 켜져 있을 때만).
  portalWindow.webContents.on("did-finish-load", () => fillOrgCode(portalWindow!.webContents));
  portalWindow.webContents.on("did-navigate-in-page", () => fillOrgCode(portalWindow!.webContents));

  const thisWindow = portalWindow;
  portalWindow.on("closed", () => {
    bigWindows.delete(thisWindow);
    portalWindow = null;
    setTimeout(undockIfNoPortal, 300);
  });

  void portalWindow.loadURL(PORTAL_URL);
  return portalWindow;
}

/** 포털 창이 열려 있는지 */
export function isPortalOpen(): boolean {
  return !!portalWindow && !portalWindow.isDestroyed();
}

/** 포털 메인 창을 제외한 자식 창(팝업)을 모두 닫습니다. */
export function closePortalChildren(): number {
  let closed = 0;
  const ses = session.fromPartition(PARTITION);
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win === portalWindow) continue;
    if (win.webContents.session !== ses) continue;
    try { win.destroy(); closed++; } catch {}
  }
  return closed;
}

/** 포털 창과 그 창이 띄운 창들을 모두 닫습니다. */
export function closePortal(): void {
  const ses = session.fromPartition(PARTITION);
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    if (win.webContents.session !== ses) continue;
    try {
      win.destroy();
    } catch {
      // 이미 닫혔으면 그만입니다.
    }
  }
  portalWindow = null;
}

/** 로그인 흔적을 지웁니다. 공용 컴퓨터에서 쓰신 뒤를 위한 것입니다. */
export async function clearPortalSession(): Promise<void> {
  const ses = session.fromPartition(PARTITION);
  await ses.clearStorageData();
}

/* ── 화면 구조 살펴보기 ────────────────────────────────────────
   자동화를 만들려면 단추와 표의 실제 이름(id·class)을 알아야 합니다.
   그런데 화면에는 어르신 163분의 성함과 인정번호가 떠 있습니다.
   그래서 뼈대만 뽑고 글자는 길이로만 남깁니다. 개인정보는 나가지 않습니다. */

/**
 * 화면 안에서 실행되어 구조만 추려 내는 코드.
 *
 * 이 포털은 Nexacro 로 만들어져 있습니다. 다행히 화면 요소의 DOM id 에
 * 구성요소 경로가 통째로 들어 있습니다.
 *   mainframe.VFrameSet.HFrameSet.VFrameSetSub.framesetWork.winNPS…form.btn_print
 * 그래서 id 만 모으면 깊이 제한 없이 전체 구조를 얻습니다. 모은 경로로
 * Nexacro 객체를 되짚어 종류(단추·표·입력칸)와 자료 묶음까지 알아냅니다.
 *
 * 값은 가립니다. 필요한 것은 '무엇이 있는지'이지 '무엇이 적혔는지'가 아닙니다.
 */
const DUMP_SCRIPT = `(() => {
 try {
  const redact = (s) => {
    if (typeof s !== "string") return "";
    const t = s.trim();
    if (!t) return "";
    if (/L\d{8,}/.test(t)) return "《인정번호》";
    if (/^[가-힣]{2,4}$/.test(t)) return "《이름》";
    if (/\d{4}[-.]\d{1,2}[-.]\d{1,2}/.test(t)) return "《날짜》";
    if (t.length > 30) return "《글자" + t.length + "》";
    return t;
  };

  // 1) 화면에 있는 구성요소 경로를 모두 모읍니다.
  const paths = [];
  const seen = {};
  document.querySelectorAll("[id]").forEach((el) => {
    const id = el.id;
    if (!id || id.indexOf("mainframe") !== 0) return;
    if (id.indexOf(":") >= 0) return;              // :icontext 같은 내부 조각
    if (/\.(hscrollbar|vscrollbar)(\.|$)/.test(id)) return;  // 스크롤바는 뺍니다
    if (seen[id]) return;
    seen[id] = 1;
    paths.push(id);
  });

  // 2) 경로로 Nexacro 객체를 되짚습니다.
  const app = (typeof nexacro !== "undefined" && nexacro.getApplication) ? nexacro.getApplication() : null;
  const resolve = (path) => {
    if (!app) return null;
    const parts = path.split(".");
    let cur = app;
    for (let i = 0; i < parts.length; i++) {
      if (cur == null) return null;
      cur = cur[parts[i]];
    }
    return cur;
  };

  const components = [];
  const datasets = [];
  const functions = [];

  for (let i = 0; i < paths.length && i < 4000; i++) {
    const path = paths[i];
    const obj = resolve(path);
    const item = { path: path };
    if (obj) {
      item.type = obj._type_name || (obj.constructor && obj.constructor.name) || "?";
      if (typeof obj.text === "string" && obj.text) item.text = redact(obj.text);
      if (obj.visible === false) item.hidden = true;

      // 표(Grid)는 어느 자료 묶음을 보여 주는지가 중요합니다.
      if (item.type === "Grid" && obj.binddataset) item.binddataset = obj.binddataset;

      // 화면(form)이면 그 안의 자료 묶음과 기능 이름을 훑습니다.
      if (item.type === "Form" || /\.form$/.test(path)) {
        for (const key in obj) {
          try {
            const v = obj[key];
            if (!v) continue;
            if (v._type_name === "Dataset") {
              const cols = [];
              const n = v.getColCount ? v.getColCount() : 0;
              for (let c = 0; c < n; c++) cols.push(v.getColID(c));
              datasets.push({ form: path, name: key,
                rows: v.getRowCount ? v.getRowCount() : -1, cols: cols });
            } else if (typeof v === "function" && /^(fn_|f_|btn_|grd_|div_|cbo_|on)/.test(key)) {
              functions.push({ form: path, name: key });
            }
          } catch (e) { /* 읽지 못하는 것은 건너뜁니다 */ }
        }
      }
    }
    components.push(item);
  }

  return JSON.stringify({
    kind: "nexacro",
    url: location.href,
    title: document.title,
    counts: { components: components.length, datasets: datasets.length, functions: functions.length },
    components: components,
    datasets: datasets,
    functions: functions,
  });
 } catch (e) {
  return JSON.stringify({
    kind: "error", url: location.href, title: document.title,
    message: String((e && e.message) || e),
  });
 }
})()`;

export type StructureDump = { url: string; title: string; json: string };

/**
 * 지금 열려 있는 포털 창(그 안의 프레임 포함)의 구조를 뽑습니다.
 * 자동화를 만들 때 한 번만 쓰고, 만든 뒤에는 쓰지 않습니다.
 */
export async function dumpPortalStructure(): Promise<StructureDump[]> {
  if (!portalWindow || portalWindow.isDestroyed()) return [];

  const out: StructureDump[] = [];
  const windows = BrowserWindow.getAllWindows().filter(
    (w) => !w.isDestroyed() && w.webContents.session === session.fromPartition(PARTITION)
  );

  for (const win of windows) {
    const frames = [win.webContents.mainFrame, ...win.webContents.mainFrame.framesInSubtree];
    for (const frame of frames) {
      try {
        const json = (await frame.executeJavaScript(DUMP_SCRIPT, true)) as string;
        const parsed = JSON.parse(json) as { url: string; title: string };
        out.push({ url: parsed.url, title: parsed.title, json });
      } catch (err) {
        // 왜 읽지 못했는지 남겨 둡니다. 빈 파일만 나오면 원인을 알 수 없습니다.
        out.push({
          url: frame.url,
          title: "(읽지 못함)",
          json: JSON.stringify({
            kind: "unreadable",
            url: frame.url,
            message: err instanceof Error ? err.message : String(err),
          }),
        });
      }
    }
  }
  return out;
}

/* ── 동작 기록 ─────────────────────────────────────────────────
   단추를 흉내 내는 방식은 창이 여러 개 겹치는 이 화면에서 잘 깨집니다.
   대신 일지 1건을 손으로 받으실 때 오가는 요청을 적어 두면, 그 요청을
   어르신만 바꿔 되풀이할 수 있습니다.

   값은 남기지 않고 '어떤 이름의 값이 오갔는지'만 적습니다. 어르신 성함이나
   인정번호가 파일에 남지 않도록 하기 위함입니다. */

export type RequestNote = {
  at: string;
  method: string;
  /** 도메인과 경로만. 물음표 뒤 값은 이름만 남깁니다. */
  path: string;
  /** 주소에 붙어 있던 값의 이름들 */
  queryKeys: string[];
  /** 보낸 본문에 있던 값의 이름들 */
  bodyKeys: string[];
  /** 파일 내려받기로 이어진 요청인지 */
  isDownload?: boolean;
};

let recording = false;
let notes: RequestNote[] = [];

/** 값은 버리고 이름만 남깁니다. */
function keysOf(query: string): string[] {
  if (!query) return [];
  return [...new URLSearchParams(query).keys()];
}

function bodyKeys(details: Electron.OnBeforeRequestListenerDetails): string[] {
  const data = details.uploadData;
  if (!data?.length) return [];
  try {
    const text = data
      .map((d) => (d.bytes ? Buffer.from(d.bytes).toString("utf8") : ""))
      .join("")
      .slice(0, 20000);
    if (text.trim().startsWith("{")) return Object.keys(JSON.parse(text) as object);
    return [...new URLSearchParams(text).keys()];
  } catch {
    return ["(읽지 못함)"];
  }
}

/** 요청 기록을 시작합니다. 일지 1건을 손으로 받아 주시면 됩니다. */
export function startRecording(): void {
  const ses = session.fromPartition(PARTITION);
  notes = [];
  recording = true;

  ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    if (recording) {
      try {
        const url = new URL(details.url);
        // 그림·글꼴·스타일은 자동화와 무관하니 적지 않습니다.
        if (!/\.(png|jpe?g|gif|svg|css|woff2?|ico)(\?|$)/i.test(url.pathname)) {
          notes.push({
            at: new Date().toISOString(),
            method: details.method,
            path: `${url.origin}${url.pathname}`,
            queryKeys: keysOf(url.search.replace(/^\?/, "")),
            bodyKeys: bodyKeys(details),
          });
        }
      } catch {
        /* 주소를 읽지 못하면 건너뜁니다. */
      }
    }
    callback({});
  });
}

/** 기록을 멈추고 결과를 돌려줍니다. */
export function stopRecording(): RequestNote[] {
  recording = false;
  const ses = session.fromPartition(PARTITION);
  ses.webRequest.onBeforeRequest(null);
  return notes;
}

export function isRecording(): boolean {
  return recording;
}

/** 파일 내려받기가 일어나면 그 자리에 표시를 남깁니다. */
export function markDownloadInRecording(url: string): void {
  if (!recording) return;
  try {
    const u = new URL(url);
    notes.push({
      at: new Date().toISOString(),
      method: "DOWNLOAD",
      path: `${u.origin}${u.pathname}`,
      queryKeys: keysOf(u.search.replace(/^\?/, "")),
      bodyKeys: [],
      isDownload: true,
    });
  } catch {
    /* 무시 */
  }
}

/* ── 자동 받기 ─────────────────────────────────────────────────
   걸음마다 결과를 확인하며 진행합니다. 어디서 멈췄는지 알 수 있어야
   고칠 수 있기 때문입니다. 한 건이라도 어긋나면 그 어르신은 건너뛰고
   다음으로 넘어가되, 무엇이 안 됐는지 남깁니다. */


export type AutoLog = { kind: "info" | "ok" | "warn" | "error"; text: string };
export type AutoResult = { saved: number; skipped: number; failed: number; stopped: boolean };

let stopRequested = false;
export function requestStop(): void {
  stopRequested = true;
}

/** 내려받기가 끝날 때까지 기다리기 위한 약속. */
let pendingDownload: { resolve: (file: string | null) => void; timer: NodeJS.Timeout } | null = null;

/** 자동 받기가 마지막으로 파일을 기다린 때(그 뒤 잠시는 사람이 받은 파일을 정리하지 않습니다). */
let lastWaitAt = 0;

/** 사람이 받은 파일을 받은 뒤 처리하는 곳(이름 바꾸기·보관). 처리한 결과를 돌려주면 화면에 알립니다. */
let postDownload: ((file: string) => Promise<{ file: string; message: string } | null>) | null = null;
export function setDownloadPostProcess(fn: (file: string) => Promise<{ file: string; message: string } | null>): void {
  postDownload = fn;
}

export function waitForDownload(ms: number): Promise<string | null> {
  lastWaitAt = Date.now();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingDownload = null;
      resolve(null);
    }, ms);
    pendingDownload = { resolve, timer };
  });
}

/** will-download 에서 부릅니다. */
function notifyDownload(file: string | null): void {
  if (!pendingDownload) return;
  clearTimeout(pendingDownload.timer);
  const { resolve } = pendingDownload;
  pendingDownload = null;
  resolve(file);
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 같은 로그인 세션에 속한 창들. */
export function portalWindows(): BrowserWindow[] {
  const ses = session.fromPartition(PARTITION);
  return BrowserWindow.getAllWindows().filter(
    (w) => !w.isDestroyed() && w.webContents.session === ses
  );
}

/**
 * 일지 한 건을 끝낸 뒤, 그 사이에 새로 열린 창만 닫습니다.
 *
 * 기록창과 인쇄 뷰어가 쌓이면 걸음마다 훑을 창이 늘어 점점 느려지다가
 * 결국 멎습니다. 그렇다고 "처음 연 창만 남기고 닫기"로 하면 안 됩니다.
 * 업무포털은 바로가기로 새 창에 열리는 경우가 있어, 정작 화면이 든 창을
 * 없애 버리게 됩니다(실제로 그렇게 되어 첫 건 뒤로 전부 실패했습니다).
 *
 * 그래서 시작할 때 있던 창을 기억해 두고, 그 뒤에 생긴 것만 닫습니다.
 */
export function closeWindowsOpenedAfter(baseline: Set<number>): number {
  let closed = 0;
  for (const win of portalWindows()) {
    if (baseline.has(win.id)) continue;
    try {
      win.destroy();
      closed++;
    } catch {
      // 이미 닫혔으면 그만입니다.
    }
  }
  return closed;
}

/** 지금 훑어야 할 창과 틀이 몇 개인지. 늘어나면 무언가 안 닫히고 있는 것입니다. */
function frameLoad(): { windows: number; frames: number } {
  const wins = portalWindows();
  let frames = 0;
  for (const w of wins) {
    try {
      frames += 1 + w.webContents.mainFrame.framesInSubtree.length;
    } catch {
      /* 무시 */
    }
  }
  return { windows: wins.length, frames };
}

export type StepResult = {
  ok?: boolean;
  reason?: string;
  done?: boolean;
  /** 화면을 가진 틀이 준 대답인지. 빈 틀의 오류가 진짜 원인을 덮지 않게 합니다. */
  hasReal?: boolean;
  /** 그 틀에 포털 화면 자체가 없었다는 표시 */
  noNexacro?: boolean;
  [k: string]: unknown;
};

/**
 * 걸음을 실행합니다.
 *
 * 포털은 기록창·인쇄 미리보기를 새 창이나 iframe 으로 띄웁니다. 첫 창만
 * 들여다보면 그 안에서 벌어지는 일을 놓칩니다. 그래서 같은 로그인 세션에
 * 속한 모든 창과 그 안의 모든 틀을 훑어, 먼저 성공하는 곳의 결과를 씁니다.
 *
 * 자료를 바꾸는 걸음도 안전합니다. 그 자료를 가진 곳에서만 성공하고
 * 나머지는 "찾지 못했습니다"로 그냥 지나가기 때문입니다.
 */
async function run(script: string): Promise<StepResult> {
  const windows = portalWindows();
  if (!windows.length) return { ok: false, reason: "포털 창이 열려 있지 않습니다." };

  let last: StepResult = { ok: false, reason: "실행할 틀을 찾지 못했습니다." };

  // 한 틀이 멎으면 통째로 얼어붙으므로 기다리는 시간을 정해 둡니다.
  const withTimeout = (p: Promise<unknown>, ms: number) =>
    Promise.race([
      p,
      new Promise((_r, reject) => setTimeout(() => reject(new Error("응답이 없어 넘어감")), ms)),
    ]);

  for (const win of windows) {
    if (win.isDestroyed()) continue;
    const frames = [win.webContents.mainFrame, ...win.webContents.mainFrame.framesInSubtree];
    for (const frame of frames) {
      // 빈 창은 볼 것이 없습니다.
      if (!frame.url || frame.url === "about:blank") continue;
      try {
        const json = (await withTimeout(frame.executeJavaScript(script, true), 4000)) as string;
        const parsed = JSON.parse(json) as StepResult;
        if (parsed.ok) return parsed;
        // 화면이 없는 틀의 대답은 진짜 원인이 아닙니다. 남길 것이 없을 때만 씁니다.
        if (parsed.noNexacro) {
          if (!last.hasReal) last = parsed;
          continue;
        }
        // 화면을 가진 틀이 준 대답이라 쓸모가 있습니다. 이것을 남깁니다.
        last = { ...parsed, hasReal: true };
      } catch (err) {
        // nexacro 가 없는 틀(빈 창·인쇄 뷰어 등)입니다. 이런 오류가 진짜 원인을
        // 덮어쓰면 무엇이 잘못됐는지 알 수 없게 되므로, 남길 것이 없을 때만 씁니다.
        const message = err instanceof Error ? err.message : String(err);
        if (!last.hasReal) last = { ok: false, reason: message };
      }
    }
  }
  return last;
}

/**
 * 걸음을 실행하되, 성공한 결과가 어느 창에서 나왔는지도 함께 돌려줍니다.
 * 화면 좌표를 얻어 그 창에 실제 마우스 클릭을 보낼 때 씁니다.
 */
export async function runStepInWindow(script: string): Promise<{ res: StepResult; win: BrowserWindow } | null> {
  let lastReal: { res: StepResult; win: BrowserWindow } | null = null;
  for (const win of portalWindows()) {
    if (win.isDestroyed()) continue;
    const frames = [win.webContents.mainFrame, ...win.webContents.mainFrame.framesInSubtree];
    for (const frame of frames) {
      if (!frame.url || frame.url === "about:blank") continue;
      try {
        const json = (await Promise.race([
          frame.executeJavaScript(script, true),
          new Promise((_r, reject) => setTimeout(() => reject(new Error("응답이 없어 넘어감")), 4000)),
        ])) as string;
        const parsed = JSON.parse(json) as StepResult;
        if (parsed.ok) return { res: parsed, win };
        if (!parsed.noNexacro) lastReal = { res: parsed, win };
      } catch {
        /* 화면이 없는 틀은 넘어갑니다 */
      }
    }
  }
  return lastReal;
}

/**
 * 창 안의 좌표(x, y)에 실제 마우스 왼쪽 클릭을 보냅니다.
 *
 * 포털 화면(Nexacro)은 자료 위치만 바꾸거나 처리기를 직접 부르는 것으로는 오른쪽 화면을
 * 갱신하지 않는 경우가 있어서, 사람이 누르는 것과 같은 입력을 보냅니다.
 */
export async function nativeClick(win: BrowserWindow, x: number, y: number): Promise<void> {
  const wc = win.webContents;
  const at = { x: Math.round(x), y: Math.round(y) };
  wc.focus();
  wc.sendInputEvent({ type: "mouseMove", ...at });
  await wait(60);
  wc.sendInputEvent({ type: "mouseDown", ...at, button: "left", clickCount: 1 });
  await wait(70);
  wc.sendInputEvent({ type: "mouseUp", ...at, button: "left", clickCount: 1 });
}

/**
 * REXPERT PRINT 같은 인쇄 미리보기 창을 닫습니다.
 *
 * JavaScript를 프레임에 주입하면 응답 없는 프레임에서 멎습니다.
 * 대신 Electron 메인 프로세스에서 창 제목을 보고 닫습니다.
 */
export function closePreviewWindows(): string[] {
  const closed: string[] = [];
  for (const win of portalWindows()) {
    if (win === portalWindow) continue;
    try {
      const title = win.getTitle();
      if (/rexpert|print|clipreport|미리보기/i.test(title)) {
        win.destroy();
        closed.push(title.slice(0, 40));
      }
    } catch {
      // 이미 닫힌 창
    }
  }
  return closed;
}

/**
 * 걸음 하나를 포털 창에서 실행합니다.
 *
 * RFID 전송내역 쪽(rfid.ts)도 같은 통로를 씁니다. 창을 찾고 틀을 훑는
 * 규칙을 두 벌로 두면 한쪽만 고쳐 놓고 다른 쪽이 안 되기 때문입니다.
 */
export function runStep(script: string): Promise<StepResult> {
  return run(script);
}

/**
 * 받은 파일이 정말 채워진 일지인지 봅니다.
 *
 * 자료가 채워지기 전에 인쇄하면 빈 서식이 그대로 내려옵니다. 겉보기에는
 * 성공이라 그대로 두면 빈 종이 94장을 받고도 모르게 됩니다. 인정번호가
 * 들어 있는지로 판단합니다.
 */
export async function looksFilled(
  file: string,
  expectedYmds: string[]
): Promise<{ filled: boolean; ltcNo: string | null; rightOne: boolean }> {
  try {
    const { text } = await extractPdfText(readFileSync(file));
    const m = text.match(/L\d{10}/);
    // 받은 것이 정말 그 일지인지 봅니다. 미리보기가 앞 건 것이면 겉보기에는
    // 성공이라 그대로 두면 같은 일지를 몇 백 장 받고도 모르게 됩니다.
    //
    // 적는 모양은 화면마다 다릅니다. 2026-08-12 · 2026.8.12 · 2026년 8월 12일 ·
    // 20260812 를 모두 같은 날로 봅니다.
    // 인쇄물에 작성일자가 찍히는지 방문일자가 찍히는지는 화면마다 다릅니다.
    // 둘 중 하나라도 있으면 그 일지로 봅니다.
    const wants = expectedYmds.map((y) => y.replace(/[^0-9]/g, "")).filter((y) => y.length >= 8);
    const rightOne =
      !wants.length ||
      wants.some((want) =>
        new RegExp(
          want.slice(0, 4) +
            "\\D{0,3}0?" + Number(want.slice(4, 6)) +
            "\\D{0,3}0?" + Number(want.slice(6, 8)) +
            "(?!\\d)"
        ).test(text)
      );
    return { filled: !!m, ltcNo: m ? m[0] : null, rightOne };
  } catch {
    // 읽지 못하면 판단하지 않습니다. 받은 파일은 그대로 둡니다.
    return { filled: true, ltcNo: null, rightOne: true };
  }
}

/**
 * 일지를 받아 옵니다.
 *
 * @param onlyOne    한 건만 받아 보고 멈춥니다. 처음 쓰실 때 확인용입니다.
 * @param reason     개인정보 열람 사유. 공단에 그대로 기록됩니다.
 * @param latestOnly 어르신별 최신 일지 1건만 받습니다.
 * @param dateFrom   이 날짜부터 받습니다 (YYYY-MM-DD). 생략하면 제한 없음.
 * @param dateTo     이 날짜까지 받습니다 (YYYY-MM-DD). 생략하면 제한 없음.
 */
export async function runAutomation(
  onlyOne: boolean,
  reason: string,
  onLog: (log: AutoLog) => void,
  latestOnly = false,
  dateFrom?: string,
  dateTo?: string,
  /** 일지가 없는 달 수집용: 인정번호 → 받을 달("YYYY-MM") 목록. 주면 이 어르신의 이 달 일지만 받습니다. */
  only?: Record<string, string[]>,
): Promise<AutoResult> {
  stopRequested = false;
  const result: AutoResult = { saved: 0, skipped: 0, failed: 0, stopped: false };

  // 시작할 때 열려 있던 창들. 이 뒤에 생긴 창만 정리 대상입니다.
  const baseline = new Set(portalWindows().map((w) => w.id));

  // 같은 이유로 계속 실패하면 멈춥니다. 화면을 잃은 채로 94명을 헛도는 것은
  // 시간만 버리고 기록만 지저분해집니다.
  let consecutiveFailures = 0;
  const giveUpAfter = 3;

  // 엉뚱한 일지가 내려온 횟수. 잇달으면 미리보기가 멎은 것이라 멈춥니다.
  let wrongFile = 0;

  const probe = await run(STEP_PROBE);
  if (!probe.ok) {
    onLog({ kind: "error", text: String(probe.reason) });
    return result;
  }
  const total = Number(probe.recipients ?? 0);
  onLog({ kind: "info", text: `어르신 ${total}명이 목록에 있습니다.` });

  for (let i = 0; i < total; i++) {
    if (stopRequested) {
      result.stopped = true;
      onLog({ kind: "warn", text: "중지했습니다." });
      break;
    }

    const pick = await run(stepSelectRecipient(i));
    if (pick.done) break;
    if (!pick.ok) {
      result.failed++;
      consecutiveFailures++;
      onLog({ kind: "error", text: `${i + 1}번째 어르신을 고르지 못했습니다: ${pick.reason}` });
      if (consecutiveFailures >= giveUpAfter) {
        onLog({
          kind: "error",
          text:
            `같은 이유로 ${giveUpAfter}번 잇달아 실패해 멈춥니다. ` +
            "포털 화면이 닫혔거나 로그인이 풀렸는지 확인해 주십시오.",
        });
        result.stopped = true;
        break;
      }
      continue;
    }
    consecutiveFailures = 0;
    // 수집 대상이 정해져 있으면 그 어르신만 봅니다(나머지는 조용히 넘어갑니다).
    const wantedMonths = only ? only[String(pick.ltcNo ?? "")] : undefined;
    if (only && !wantedMonths) continue;
    await wait(700);

    const logs = await run(STEP_LIST_LOGS);
    const rows = (logs.rows as { i: number; wrtDt: string; visDt: string; status: string }[]) ?? [];
    if (!logs.ok || !rows.length) {
      result.skipped++;
      onLog({ kind: "info", text: `${i + 1}/${total} · 일지가 없어 건너뜁니다.` });
      continue;
    }

    const filtered = rows.filter((row) => {
      if (wantedMonths) {
        // 방문일과 작성일 중 하나라도 그 달이면 받습니다(적는 날과 방문한 날이 달을 넘기는 경우가 있습니다).
        const ym = (v: string) => { const d = String(v ?? "").replace(/[^0-9]/g, ""); return d.length >= 6 ? d.slice(0, 4) + "-" + d.slice(4, 6) : ""; };
        return wantedMonths.includes(ym(row.visDt)) || wantedMonths.includes(ym(row.wrtDt));
      }
      if (!dateFrom && !dateTo) return true;
      const d = (row.wrtDt ?? "").replace(/[^0-9]/g, "").slice(0, 8);
      if (d.length < 8) return true;
      if (dateFrom && d < dateFrom.replace(/[^0-9]/g, "")) return false;
      if (dateTo && d > dateTo.replace(/[^0-9]/g, "")) return false;
      return true;
    });
    if (filtered.length < rows.length) {
      onLog({ kind: "info", text: `${i + 1}/${total} · 일지 ${rows.length}건 중 날짜에 맞는 ${filtered.length}건만 받습니다.` });
    }
    if (!filtered.length) {
      result.skipped++;
      onLog({ kind: "info", text: `${i + 1}/${total} · 날짜 범위에 맞는 일지가 없어 건너뜁니다.` });
      continue;
    }
    const target = latestOnly ? filtered.slice(0, 1) : filtered;
    for (const row of target) {
      if (stopRequested) break;

      // 앞 건의 창이 남아 있으면 그 내용이 그대로 인쇄됩니다. 먼저 닫습니다.
      await run(STEP_CLOSE);
      await wait(400);

      const open = await run(stepOpenLog(row.i));
      if (!open.ok) {
        result.failed++;
        onLog({ kind: "error", text: `${i + 1}/${total} · 일지를 열지 못했습니다: ${open.reason}` });
        if (onlyOne) return result;
        continue;
      }
      // 창은 곧바로 뜨지만 내용은 서버에서 따로 받아 옵니다. 그 전에 인쇄하면
      // 빈 서식이 그대로 나옵니다. 자료가 들어찰 때까지 기다립니다.
      let ready = false;
      let lastCheck: StepResult = {};
      for (let tries = 0; tries < 16; tries++) {
        await wait(500);
        lastCheck = await run(stepRecordReady(String(pick.ltcNo ?? "")));
        if (lastCheck.ok) {
          ready = true;
          break;
        }
      }
      if (!ready) {
        result.failed++;
        onLog({
          kind: "error",
          text:
            `${i + 1}/${total} · ${lastCheck.reason ?? "기록창을 확인하지 못했습니다"} — 건너뜁니다.`,
        });
        // 무엇이 보였는지 남깁니다. 이유 없이 실패만 적히면 또 여쭤봐야 합니다.
        onLog({ kind: "info", text: `  채워진 칸 ${lastCheck.filledCount ?? 0}개` });
        for (const sample of (lastCheck.samples as Record<string, unknown>[]) ?? []) {
          onLog({ kind: "info", text: `  칸 ${JSON.stringify(sample)}` });
        }
        await run(STEP_CLOSE);
        closeWindowsOpenedAfter(baseline);
        if (onlyOne) return result;
        continue;
      }

      const preClean = closePreviewWindows();
      if (preClean.length) {
        onLog({ kind: "info", text: `이전 미리보기 창 닫음: ${preClean.join(", ")}` });
      }
      const print = await run(STEP_CLICK_PRINT);
      if (print.ok) onLog({ kind: "info", text: `「${print.pressed}」를 눌렀습니다.` });
      // 인쇄를 누를 때 포털이 무엇을 물었는지 남깁니다. 물어보는 창은
      // '아니오'로 답하게 되어 있어, 여기서 조용히 막히면 미리보기가 아예
      // 뜨지 않는데도 까닭을 알 수 없습니다.
      for (const alert of (print.alerts as string[]) ?? []) {
        onLog({ kind: "warn", text: `포털 알림 — ${alert}` });
      }
      if (!print.ok) {
        result.failed++;
        onLog({ kind: "error", text: `${i + 1}/${total} · 양식 인쇄를 누르지 못했습니다: ${print.reason}` });
        await run(STEP_CLOSE);
        if (onlyOne) return result;
        continue;
      }
      await wait(900);

      const warn = await run(stepConfirmWarning(reason));
      const alerts = (warn.alerts as string[]) ?? [];
      for (const a of alerts) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
      if (!warn.ok) {
        result.failed++;
        const opts = ((warn.options as string[]) ?? []).filter(Boolean);
        onLog({
          kind: "error",
          text:
            `${i + 1}/${total} · ${warn.reason}` +
            (opts.length ? ` (고를 수 있는 사유: ${opts.join(", ")})` : ""),
        });
        // 왜 못 읽었는지까지 남깁니다. 이유 없이 실패만 적히면 또 여쭤봐야 합니다.
        for (const note of (warn.combos as Record<string, unknown>[]) ?? []) {
          onLog({ kind: "info", text: `  칸 ${JSON.stringify(note)}` });
        }
        await run(STEP_CLOSE);
        closeWindowsOpenedAfter(baseline);
        if (onlyOne) return result;
        continue;
      }
      onLog({ kind: "info", text: `열람 사유 '${warn.recordedAs}' 로 기록됩니다.` });
      await wait(2500);

      // 미리보기가 이 일지로 바뀔 때까지 기다립니다. 앞 건의 미리보기가
      // 남아 있는 동안 누르면 같은 일지를 다시 받게 됩니다.
      //
      // 인쇄물에 작성일자가 찍히는지 방문일자가 찍히는지는 화면마다 다릅니다.
      // 둘 다 넘겨 하나라도 맞으면 넘어가게 합니다.
      const expected = [row.wrtDt, row.visDt].filter(Boolean);
      let exported = await run(stepExportPdf(expected));
      for (let tries = 0; tries < 30 && !exported.ok && exported.waiting; tries++) {
        await wait(500);
        exported = await run(stepExportPdf(expected));
      }
      if (!exported.ok) {
        result.failed++;
        onLog({ kind: "error", text: `${i + 1}/${total} · PDF 를 내려받지 못했습니다: ${exported.reason}` });
        // 무엇을 보았는지 남깁니다. 이것이 없으면 앞 건이 남은 것인지
        // 우리가 엉뚱한 날짜로 견준 것인지 알 수 없어 또 여쭤봐야 합니다.
        const saw = (exported.sawDates as string[]) ?? [];
        onLog({
          kind: "info",
          text:
            `  찾던 날짜 ${[...new Set(expected)].join(" 또는 ")} · 미리보기에 적힌 날짜 ` +
            (saw.length ? saw.join(", ") : "(읽지 못함)") +
            ` · 미리보기 ${exported.viewers ?? 0}개`,
        });
        // 미리보기를 하나도 못 찾았으면 화면에 무엇이 있었는지 남깁니다.
        for (const frame of (exported.frames as string[]) ?? []) {
          onLog({ kind: "info", text: `  틀: ${frame}` });
        }
        closePreviewWindows();
        await run(STEP_CLOSE_PREVIEW);
        await run(STEP_CLOSE);
        closeWindowsOpenedAfter(baseline);
        if (onlyOne) return result;
        continue;
      }

      const file = await waitForDownload(30000);
      if (file) {
        const check = await looksFilled(file, expected);
        if (!check.filled) {
          result.failed++;
          onLog({
            kind: "error",
            text: `${i + 1}/${total} · ${row.wrtDt} 빈 서식이 내려왔습니다. 자료가 채워지기 전에 인쇄된 것입니다.`,
          });
        } else if (!check.rightOne) {
          // 다른 일지가 내려왔습니다. 한 번 어긋나면 다음도 줄줄이 어긋나므로
          // 여기서 멈춥니다. 잘못 받은 것을 몇 백 장 쌓아 두는 것보다 낫습니다.
          result.failed++;
          wrongFile++;
          onLog({
            kind: "error",
            text: `${i + 1}/${total} · ${row.wrtDt} 을 받으려 했는데 다른 일지가 내려왔습니다: ${file}`,
          });
          if (wrongFile >= 2) {
            onLog({
              kind: "error",
              text:
                "다른 일지가 잇달아 내려와 멈춥니다. 앞 건의 인쇄 미리보기가 치워지지 않는 것입니다. " +
                "포털 창을 모두 닫고 다시 여신 뒤 시도해 주십시오. 지금까지 받은 파일 중 " +
                "잘못된 것이 있는지 확인이 필요합니다.",
            });
            result.stopped = true;
            await run(STEP_CLOSE);
            closeWindowsOpenedAfter(baseline);
            return result;
          }
        } else {
          wrongFile = 0;
          result.saved++;
          onLog({ kind: "ok", text: `${i + 1}/${total} · ${row.wrtDt} 받음` });
        }
      } else {
        result.failed++;
        onLog({ kind: "warn", text: `${i + 1}/${total} · ${row.wrtDt} 내려받기를 기다렸지만 오지 않았습니다.` });
      }

      // 미리보기를 먼저 치우고 기록창을 닫습니다. 미리보기가 남으면 다음
      // 일지를 인쇄해도 앞 건이 그대로 보입니다.
      closePreviewWindows();
      const previewResult = await run(STEP_CLOSE_PREVIEW);
      const cleared = (previewResult.cleared as string[]) ?? [];
      if (cleared.length) onLog({ kind: "info", text: `미리보기 정리: ${cleared.join(", ")}` });
      await run(STEP_CLOSE);
      await wait(600);

      // 닫히지 않고 남은 창을 치웁니다. 쌓이면 갈수록 느려집니다.
      const closed = closeWindowsOpenedAfter(baseline);
      const load = frameLoad();
      if (closed) onLog({ kind: "info", text: `남은 창 ${closed}개를 닫았습니다.` });
      if (load.frames > 12) {
        onLog({ kind: "warn", text: `훑을 틀이 ${load.frames}개로 늘었습니다 (창 ${load.windows}개).` });
      }

      if (onlyOne) {
        onLog({ kind: "info", text: "한 건만 시험했습니다. 결과를 확인해 주십시오." });
        return result;
      }
    }
  }

  return result;
}
