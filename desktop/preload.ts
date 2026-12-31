import { contextBridge, ipcRenderer } from "electron";

// 화면에는 파일 시스템을 직접 열어 주지 않고, 필요한 동작만 통로로 내줍니다.
/** 욕구사정 도우미: 메인에서 {v} 또는 {__err} 로 돌려준 것을 풀어, 오류는 읽기 쉬운 글의 Error 로 던집니다. */
async function asCall(channel: string, ...args: unknown[]): Promise<any> {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (r && typeof r === "object" && "__err" in r) throw new Error(String(r.__err));
  return r?.v;
}

contextBridge.exposeInMainWorld("osam", {
  getPrefs: () => ipcRenderer.invoke("get-prefs"),
  chooseFolder: () => ipcRenderer.invoke("choose-folder"),
  scanFolder: (dir: string) => ipcRenderer.invoke("scan-folder", dir),
  importFolder: (dir: string) => ipcRenderer.invoke("import-folder", dir),
  cancel: () => ipcRenderer.invoke("cancel"),
  onProgress: (cb: (p: unknown) => void) => {
    ipcRenderer.on("import-progress", (_e, payload) => cb(payload));
  },

  // 수급자 기준표(앱 안의 표) · 결과 저장 · 일정 연동
  refOpen: () => ipcRenderer.invoke("ref-open"),
  refMode: () => ipcRenderer.invoke("ref-mode"),
  refUploadLocal: () => ipcRenderer.invoke("ref-upload-local"),
  refCount: () => ipcRenderer.invoke("ref-count"),
  refGet: () => ipcRenderer.invoke("ref-get"),
  refSave: (rows: unknown[], reason?: string) => ipcRenderer.invoke("ref-save", rows, reason),
  refHistoryList: () => ipcRenderer.invoke("ref-history-list"),
  refHistoryRestore: (id: string) => ipcRenderer.invoke("ref-history-restore", id),
  refPlanPreview: (rows: unknown[]) => ipcRenderer.invoke("ref-plan-preview", rows),
  refFileRevert: () => ipcRenderer.invoke("ref-file-revert"),
  refImport: (rows: unknown[], mode: "replace" | "merge") => ipcRenderer.invoke("ref-import", rows, mode),
  refFillSchedule: (rows: unknown[]) => ipcRenderer.invoke("ref-fill-schedule", rows),
  refExport: (rows: unknown[]) => ipcRenderer.invoke("ref-export", rows),
  onRefChanged: (cb: (n: number) => void) => {
    ipcRenderer.on("ref-changed", (_e, n) => cb(n));
  },
  saveResults: (kind: "rfid" | "bangmun") => ipcRenderer.invoke("save-results", kind),
  schedGet: () => ipcRenderer.invoke("sched-get"),
  rosterPick: () => ipcRenderer.invoke("roster-pick"),
  rosterLatest: () => ipcRenderer.invoke("roster-latest"),
  alertDays: () => ipcRenderer.invoke("alert-days"),
  planOpen: () => ipcRenderer.invoke("plan-open"),
  planDlRun: (opts: { onlyOne: boolean; reason: string; names?: string[] }) => ipcRenderer.invoke("plan-dl-run", opts),
  planDlStop: () => ipcRenderer.invoke("plan-dl-stop"),
  monDlRun: (opts: { onlyOne: boolean; allPlans?: boolean; names?: string[] }) => ipcRenderer.invoke("mon-dl-run", opts),
  monDlStop: () => ipcRenderer.invoke("mon-dl-stop"),
  iyongDlRun: (opts: { onlyOne: boolean; reason: string; names?: string[] }) => ipcRenderer.invoke("iyong-dl-run", opts),
  iyongDlStop: () => ipcRenderer.invoke("iyong-dl-stop"),
  asAuthors: () => asCall("as-authors"),
  asGetAuthor: () => asCall("as-get-author"),
  asSetAuthor: (id: string) => asCall("as-set-author", id),
  asRecipients: () => asCall("as-recipients"),
  asCreateRecipient: (f: unknown, opts?: unknown) => asCall("as-create-recipient", f, opts),
  asUnmatched: () => asCall("as-unmatched"),
  asLinkDoc: (docId: string, recipientId: string) => asCall("as-link-doc", docId, recipientId),
  asDetail: (id: string) => asCall("as-detail", id),
  asGet: (id: string) => asCall("as-get", id),
  asSeed: (id: string) => asCall("as-seed", id),
  asWorklogRefs: (id: string) => asCall("as-worklog-refs", id),
  asSummary: (p: unknown) => asCall("as-summary", p),
  asOpinion: (p: unknown) => asCall("as-opinion", p),
  asRewrite: (p: unknown) => asCall("as-rewrite", p),
  asSave: (p: unknown) => asCall("as-save", p),
  asExport: (id: string, fmt: string) => asCall("as-export", id, fmt),
  flowCheckOne: (id: string, responses?: unknown) => asCall("flow-check-one", id, responses),
  flowCheckLink: (id: string, draft?: unknown) => asCall("flow-check-link", id, draft),
  flowCheckAll: () => asCall("flow-check-all"),
  careOverview: () => asCall("care-overview"),
  careHub: (id: string) => asCall("care-hub", id),
  careWorklogAid: (id: string, limit?: number) => asCall("care-worklog-aid", id, limit),
  careRewrite: (p: unknown) => asCall("care-rewrite", p),
  careMonBasis: (id: string, from: string, to: string) => asCall("care-mon-basis", id, from, to),
  careMonDraft: (p: unknown) => asCall("care-mon-draft", p),
  careMonImport: (files?: string[]) => asCall("care-mon-import", files),
  careMonPick: () => ipcRenderer.invoke("care-mon-pick"),
  onCareMonProgress: (cb: (p: { done: number; total: number; name: string }) => void) => {
    ipcRenderer.removeAllListeners("care-mon-progress");
    ipcRenderer.on("care-mon-progress", (_e, payload) => cb(payload));
  },
  careMonPart: (p: unknown) => asCall("care-mon-part", p),
  careMonGet: (id: string) => asCall("care-mon-get", id),
  careMonSave: (p: unknown) => asCall("care-mon-save", p),
  careMonPortal: (id: string, date: string | null) => asCall("care-mon-portal", id, date),
  careMonExport: (p: unknown) => asCall("care-mon-export", p),
  carePlanBasis: (id: string) => asCall("care-plan-basis", id),
  carePlanDraft: (p: unknown) => asCall("care-plan-draft", p),
  carePlanGet: (id: string) => asCall("care-plan-get", id),
  carePlanSave: (p: unknown) => asCall("care-plan-save", p),
  carePlanExport: (p: unknown) => asCall("care-plan-export", p),
  careChecksBackfill: () => asCall("care-checks-backfill"),
  openAssessmentWindow: () => ipcRenderer.invoke("open-assessment-window"),
  assessmentFolderOpen: () => ipcRenderer.invoke("assessment-folder-open"),
  needsPick: () => ipcRenderer.invoke("needs-pick"),
  needsUpload: (files: string[]) => ipcRenderer.invoke("needs-upload", files),
  onNeedsProgress: (cb: (p: { done: number; total: number; filename: string }) => void) => ipcRenderer.on("needs-progress", (_e, payload) => cb(payload)),
  worklogMonthRun: (ym?: string) => ipcRenderer.invoke("worklog-month-run", ym),
  worklogMonthOpen: (file: string) => ipcRenderer.invoke("worklog-month-open", file),
  worklogMissingPreview: (fromYm: string, toYm: string) => ipcRenderer.invoke("worklog-missing-preview", fromYm, toYm),
  worklogCollect: (opts: { fromYm: string; toYm: string; reason: string; saveDir: string }) => ipcRenderer.invoke("worklog-collect", opts),
  worklogMonthDefault: () => ipcRenderer.invoke("worklog-month-default"),
  autoRfidGet: () => ipcRenderer.invoke("auto-rfid-get"),
  autoRfidSet: (enabled: boolean) => ipcRenderer.invoke("auto-rfid-set", enabled),
  autoRfidRun: () => ipcRenderer.invoke("auto-rfid-run"),
  planImportAll: () => ipcRenderer.invoke("plan-import-all"),
  onPlanDlLog: (cb: (l: { kind: string; text: string }) => void) => ipcRenderer.on("plan-dl-log", (_e, payload) => cb(payload)),
  onMonDlLog: (cb: (l: { kind: string; text: string }) => void) => ipcRenderer.on("mon-dl-log", (_e, payload) => cb(payload)),
  planList: () => ipcRenderer.invoke("plan-list"),
  planSave: (p: unknown) => ipcRenderer.invoke("plan-save", p),
  memoList: (showRead: boolean) => ipcRenderer.invoke("memo-list", showRead),
  memoRead: (id: string, read: boolean) => ipcRenderer.invoke("memo-read", id, read),
  memoNotifyGet: () => ipcRenderer.invoke("memo-notify-get"),
  memoNotifySet: (on: boolean) => ipcRenderer.invoke("memo-notify-set", on),
  onMemoChanged: (cb: (n: number) => void) => ipcRenderer.on("memo-changed", (_e, n) => cb(n)),
  noticeKeyGet: () => ipcRenderer.invoke("notice-key-get"),
  noticeKeySet: (key: string) => ipcRenderer.invoke("notice-key-set", key),
  noticeList: () => ipcRenderer.invoke("notice-list"),
  noticePost: (p: { title: string; body: string; linkUrl: string; requiresAck: boolean; push: boolean }) => ipcRenderer.invoke("notice-post", p),
  noticeHide: (id: string) => ipcRenderer.invoke("notice-hide", id),
  staffOpen: () => ipcRenderer.invoke("staff-open"),
  contractOpen: () => ipcRenderer.invoke("contract-open"),
  contractLatest: (kind: "staff" | "recipient") => ipcRenderer.invoke("contract-latest", kind),
  contractPick: (kind: "staff" | "recipient") => ipcRenderer.invoke("contract-pick", kind),
  contractRulesGet: (year: number) => ipcRenderer.invoke("contract-rules-get", year),
  contractRulesSet: (rules: unknown) => ipcRenderer.invoke("contract-rules-set", rules),
  contractPreview: (kind: "staff" | "recipient", file: string, year: number) => ipcRenderer.invoke("contract-preview", kind, file, year),
  contractMake: (kind: "staff" | "recipient", file: string, year: number, includeIds: number[], total: number, extra?: { guardianIds?: number[]; applyIds?: number[] }) =>
    ipcRenderer.invoke("contract-make", kind, file, year, includeIds, total, extra),
  contractReveal: (p: string) => ipcRenderer.invoke("contract-reveal", p),
  contractFiles: (year: number) => ipcRenderer.invoke("contract-files", year),
  contractOpenFile: (p: string, year: number) => ipcRenderer.invoke("contract-open-file", p, year),
  centerOpen: () => ipcRenderer.invoke("center-open"),
  staffList: () => ipcRenderer.invoke("staff-list"),
  staffSave: (items: unknown[]) => ipcRenderer.invoke("staff-save", items),
  caresRun: (apply: boolean) => ipcRenderer.invoke("cares-run", apply),
  rosterRun: (file: string, apply: boolean, deactivateMissing: boolean) => ipcRenderer.invoke("roster-run", file, apply, deactivateMissing),
  onRosterLog: (cb: (l: { kind: string; text: string }) => void) =>
    ipcRenderer.on("roster-log", (_e, payload) => cb(payload)),
  schedSet: (enabled: boolean, time: string, reason?: string) => ipcRenderer.invoke("sched-set", enabled, time, reason),
  schedRun: (mode: "portal" | "file", previewOnly: boolean, reason?: string) => ipcRenderer.invoke("sched-run", mode, previewOnly, reason),
  onSchedLog: (cb: (l: unknown) => void) => {
    ipcRenderer.on("sched-log", (_e, payload) => cb(payload));
  },

  // 기관기호 자동 입력 · 작업 폴더 · 포털 옆 패널
  getOrg: () => ipcRenderer.invoke("org-get"),
  setOrg: (code: string, auto: boolean) => ipcRenderer.invoke("org-set", code, auto),
  openWorkDir: () => ipcRenderer.invoke("work-dir-open"),
  panelHide: () => ipcRenderer.invoke("panel-hide"),
  onPanelState: (cb: (s: { docked: boolean; hidden: boolean }) => void) => {
    ipcRenderer.on("panel-state", (_e, payload) => cb(payload));
  },

  // 컴퓨터를 켤 때 자동 실행
  getAutoStart: () => ipcRenderer.invoke("autostart-get"),
  setAutoStart: (on: boolean) => ipcRenderer.invoke("autostart-set", on),

  // 공단 포털에서 일지 받기
  chooseDownloadFolder: () => ipcRenderer.invoke("choose-download-folder"),
  openPortal: (saveDir: string) => ipcRenderer.invoke("open-portal", saveDir),
  clearPortalSession: () => ipcRenderer.invoke("clear-portal-session"),
  dumpPortal: (saveDir: string) => ipcRenderer.invoke("dump-portal", saveDir),
  recordStart: () => ipcRenderer.invoke("record-start"),
  recordStop: (saveDir: string) => ipcRenderer.invoke("record-stop", saveDir),
  autoFetch: (opts: { onlyOne: boolean; reason: string; saveDir: string; latestOnly?: boolean; dateFrom?: string; dateTo?: string }) =>
    ipcRenderer.invoke("auto-fetch", opts),
  autoStop: () => ipcRenderer.invoke("auto-stop"),
  onAutoLog: (cb: (log: unknown) => void) => {
    ipcRenderer.on("auto-log", (_e, payload) => cb(payload));
  },
  onPortalDownload: (cb: (e: unknown) => void) => {
    ipcRenderer.on("portal-download", (_e, payload) => cb(payload));
  },

  // 월간 급여제공기록지 받기
  recordFetch: (opts: { onlyOne: boolean; reason: string; saveDir: string; signCheck?: boolean }) => ipcRenderer.invoke("record-fetch", opts),
  signCheck: (saveDir: string) => ipcRenderer.invoke("sign-check", saveDir),
  signOpenResult: (saveDir: string) => ipcRenderer.invoke("sign-open-result", saveDir),
  recordStopFetch: () => ipcRenderer.invoke("record-fetch-stop"),
  onRecordLog: (cb: (log: unknown) => void) => {
    ipcRenderer.on("record-log", (_e, payload) => cb(payload));
  },

  // RFID 전송내역을 기준표와 맞추기
  chooseReferenceFile: () => ipcRenderer.invoke("choose-reference-file"),
  rfidProbe: (saveDir: string) => ipcRenderer.invoke("rfid-probe", saveDir),
  rfidSurvey: (opts: {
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
  }) => ipcRenderer.invoke("rfid-survey", opts),
  rfidApply: (saveDir: string) => ipcRenderer.invoke("rfid-apply", saveDir),
  rfidStateInfo: (saveDir: string) => ipcRenderer.invoke("rfid-state-info", saveDir),
  rfidRevert: (saveDir: string) => ipcRenderer.invoke("rfid-revert", saveDir),
  rfidStop: () => ipcRenderer.invoke("rfid-stop"),
  onRfidLog: (cb: (log: unknown) => void) => {
    ipcRenderer.on("rfid-log", (_e, payload) => cb(payload));
  },

  // 방문요양 기록지 만들기
  chooseBangmunDir: () => ipcRenderer.invoke("bangmun-dir"),
  chooseBangmunRefDir: () => ipcRenderer.invoke("bangmun-ref-dir"),
  bangmunScan: (ym: string, workDir: string, refDir?: string) =>
    ipcRenderer.invoke("bangmun-scan", ym, workDir, refDir),
  bangmunHolidays: (year: number, month: number) =>
    ipcRenderer.invoke("bangmun-holidays", year, month),
  bangmunRun: (opts: {
    workDir: string;
    refDir: string;
    year: number;
    month: number;
    holidays: string;
  }) => ipcRenderer.invoke("bangmun-run", opts),
  bangmunSaveHolidays: (key: string, value: string) =>
    ipcRenderer.invoke("bangmun-save-holidays", key, value),
  bangmunOpenDir: (dir: string) => ipcRenderer.invoke("bangmun-open-dir", dir),
  onBangmunLog: (cb: (log: unknown) => void) => {
    ipcRenderer.on("bangmun-log", (_e, payload) => cb(payload));
  },

  // 정기 상태보고서 문구 바꾸기
  openStatusWindow: () => ipcRenderer.invoke("open-status-window"),
  statusRewrite: (opts: {
    original: string;
    additionalStatus?: string;
    avoid?: string[];
    format?: "auto" | "narrative" | "list" | "monitoring";
    apiKeyOverride?: string;
    minLength?: number;
  }) => ipcRenderer.invoke("status-rewrite", opts),
  openExternal: (url: string) => ipcRenderer.invoke("open-external", url),
});
