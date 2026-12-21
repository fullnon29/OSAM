// RFID 전송내역을 기준표와 맞춰 보고, 승인하시면 반영합니다.
//
// 두 걸음으로 나눴습니다.
//   1) 점검 — 조회해서 지금 어떻게 되어 있는지 읽고, 무엇을 바꿀지 엑셀로 냅니다.
//              이때 포털에는 아무것도 쓰지 않습니다.
//   2) 반영 — 그 엑셀을 보시고 승인하시면 그대로 고쳐 저장합니다.
//
// 나눈 까닭은 되돌리기 어렵기 때문입니다. 163분 곱하기 한 달치를 한 번에
// 잘못 고치면 손으로 되돌릴 수 없습니다. 먼저 종이로 보시고 결정하십시오.

import path from "node:path";
import { runStep } from "./portal";
import {
  DEFAULT_PLAN_OPTIONS,
  ITEM_TARGETS,
  UNMAPPED_ITEMS,
  plan,
  applyGradeRules,
  readStandards,
  standardsFromRows,
  checkTimes,
  type Change,
  type Observation,
  type PlanOptions,
  type Standard,
  type StandardsResult,
  type TimeCheck,
} from "./rfid-plan";
import { loadTableAsync, toRfidRows } from "./reftable";

/** referenceFile 자리에 이 값을 넘기면 앱 기준표를 씁니다. */
export const APP_REFERENCE = "@app";
import {
  STEP_RFID_CLOSE,
  STEP_RFID_LIST,
  STEP_RFID_PROBE,
  STEP_RFID_SAVE,
  stepApplyDetail,
  stepOpenDetail,
  stepReadDetail,
  stepSearch,
} from "./rfid-steps";
import { stamp, writeReport } from "./rfid-report";

export type RfidLog = { kind: "info" | "ok" | "warn" | "error"; text: string };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 화면에서 찾아야 할 항목 이름 전부. */
const ALL_ITEM_LABELS = [...new Set([...Object.values(ITEM_TARGETS).flat(), ...UNMAPPED_ITEMS])];

let stopRequested = false;
export function requestRfidStop(): void {
  stopRequested = true;
}

/** 날짜를 YYYYMMDD 로. 포털 날짜칸이 쓰는 모양입니다. */
const compact = (isoDate: string) => isoDate.replace(/-/g, "");

/* ── 살펴보기 ──────────────────────────────────────────────── */

/**
 * RFID 화면에 무엇이 있는지 파일로 남깁니다.
 *
 * 자동화가 어긋나면 여기부터 보십시오. 항목 이름이 우리가 아는 것과
 * 다르면 rfid-plan.ts 의 ITEM_TARGETS 만 고치면 됩니다.
 */
export async function probeRfid(saveDir: string): Promise<{ saved: string | null; summary: string }> {
  const result = await runStep(STEP_RFID_PROBE);
  if (!result.ok) return { saved: null, summary: String(result.reason ?? "살펴보지 못했습니다.") };

  const target = path.join(saveDir, "RFID화면구조-" + stamp() + ".json");
  await writeJson(target, result);

  const boxes = (result.checkboxes as { label: string }[]) ?? [];
  const datasets = (result.datasets as { name: string; rows: number }[]) ?? [];
  const known = boxes.filter((b) =>
    ALL_ITEM_LABELS.some((l) => l.replace(/\s/g, "") === String(b.label).replace(/\s/g, ""))
  );
  return {
    saved: target,
    summary:
      "자료 묶음 " + datasets.length + "개 · 체크 칸 " + boxes.length + "개" +
      " (그중 우리가 아는 항목 " + known.length + "/" + ALL_ITEM_LABELS.length + "개)",
  };
}

async function writeJson(file: string, value: unknown): Promise<void> {
  const { writeFile } = await import("node:fs/promises");
  await writeFile(file, JSON.stringify(value, null, 1), "utf8");
}

/**
 * 보고서를 냅니다.
 *
 * 저장하지 못하더라도 하던 일은 계속합니다. 보고서가 없다고 이미 읽은
 * 것을 버릴 까닭은 없기 때문입니다.
 */
async function saveReport(
  survey: Survey,
  phase: "점검" | "반영",
  onLog: (log: RfidLog) => void
): Promise<string | null> {
  try {
    return await writeReport({
      phase,
      from: survey.options.from,
      to: survey.options.to,
      referenceFile: survey.options.referenceFile,
      saveDir: survey.options.saveDir,
      standards: survey.standards,
      observations: survey.observations,
      changes: survey.changes,
      problems: survey.problems,
      planOptions: survey.planOptions,
      timeCheck: survey.timeCheck,
    });
  } catch (err) {
    onLog({
      kind: "error",
      text: "보고서를 저장하지 못했습니다: " + (err instanceof Error ? err.message : String(err)),
    });
    return null;
  }
}

/**
 * 점검 결과를 저장 폴더에 그대로 남겨 둡니다(사람이 보는 엑셀 보고서와는
 * 다른, 프로그램이 다시 읽는 내부 자료입니다).
 *
 * 반영 도중 코드를 고쳐서 프로그램을 다시 켜야 하거나, 컴퓨터를 껐다 켜도
 * 점검을 처음부터 다시 돌리지 않고 이어서 반영할 수 있도록 하기 위해서입니다.
 * 점검은 포털을 오래 붙잡고 있는 무거운 작업이라, 반영을 몇 번 나눠 하더라도
 * 매번 새로 점검하는 일은 피해야 합니다.
 */
function surveyStateFile(saveDir: string): string {
  return path.join(saveDir, "_RFID내부상태.json");
}

async function saveSurveyState(survey: Survey): Promise<void> {
  try {
    const { writeFile } = await import("node:fs/promises");
    // Map은 JSON으로 그대로 못 담으니 일반 객체로 바꿔서 적습니다.
    const json = JSON.stringify(survey, (_k, v) => (v instanceof Map ? Object.fromEntries(v) : v));
    await writeFile(surveyStateFile(survey.options.saveDir), json, "utf8");
  } catch {
    /* 내부 상태를 못 남겨도 지금 하던 일은 막지 않습니다. */
  }
}

async function loadSurveyState(saveDir: string): Promise<Survey | null> {
  try {
    const { readFile } = await import("node:fs/promises");
    const raw = await readFile(surveyStateFile(saveDir), "utf8");
    const parsed = JSON.parse(raw) as Survey;
    const byName = parsed?.standards?.byName as unknown;
    if (byName && !(byName instanceof Map)) {
      parsed.standards.byName = new Map(Object.entries(byName as Record<string, Standard>));
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 저장 폴더에 남아 있는 지난 점검 결과의 요약을 읽습니다(읽기만 합니다).
 * 프로그램을 다시 켠 뒤에도 「승인하고 반영」을 켤 수 있도록 화면이 묻는 데 씁니다.
 * 이미 반영한 줄은 셈에서 뺍니다. 남은 줄이 없으면 null.
 */
export async function peekSurveyState(saveDir: string): Promise<{
  changeRows: number; changeItems: number; generated: number; done: number; from: string; to: string;
} | null> {
  const s = await loadSurveyState(saveDir);
  if (!s || !Array.isArray(s.changes)) return null;
  const all = s.changes.filter(hasWork);
  const todo = all.filter((c) => c.applied !== "반영함");
  if (!todo.length) return null;
  return {
    changeRows: todo.length,
    changeItems: todo.reduce((n, c) => n + c.sets.length + (c.times ? 1 : 0), 0),
    generated: todo.reduce((n, c) => n + c.sets.filter((x) => x.generated).length, 0),
    done: all.length - todo.length,
    from: s.options.from,
    to: s.options.to,
  };
}

/* ── 1) 점검 ───────────────────────────────────────────────── */

export type SurveyOptions = {
  /** 기준표 엑셀 파일 */
  referenceFile: string;
  /** 급여제공일 시작·끝 (YYYY-MM-DD) */
  from: string;
  to: string;
  /** 보고서를 둘 폴더 */
  saveDir: string;
  /** 한 줄만 읽어 보고 멈춥니다. 처음 쓰실 때 확인용입니다. */
  onlyOne: boolean;
  planOptions?: Partial<PlanOptions>;
};

export type Survey = {
  options: SurveyOptions;
  planOptions: PlanOptions;
  standards: StandardsResult;
  observations: Observation[];
  changes: Change[];
  problems: string[];
  /** 목록을 담고 있던 자료 묶음 이름. 반영할 때 같은 것을 씁니다. */
  datasetName: string;
  reportFile: string | null;
  /** 시간배분 점검 결과(읽기만 함, 반영 대상 아님). 옛 저장본에는 없을 수 있습니다. */
  timeCheck?: TimeCheck;
};

/** 고칠 것이 있는 줄인지(체크·비고·시간 칸 중 하나라도). */
const hasWork = (c: Change): boolean => !!(c.sets.length || c.noteAppend || c.noteReplace || c.times);

/**
 * 시간배분이 기준과 다른 줄 가운데 고칠 수 있는 것을 반영 대상에 붙입니다.
 * 체크 변경이 없는 줄이면 새로 만듭니다.
 */
function attachTimeFixes(changes: Change[], timeCheck: TimeCheck, observations: Observation[]): number {
  const byIndex = new Map<number, Change>();
  for (const c of changes) byIndex.set(c.observation.index, c);
  const obsByIndex = new Map<number, Observation>();
  for (const o of observations) obsByIndex.set(o.index, o);
  let n = 0;
  for (const issue of timeCheck.issues) {
    if (!issue.fix) continue;
    const obs = obsByIndex.get(issue.index);
    if (!obs) continue;
    let change = byIndex.get(issue.index);
    if (!change) {
      change = { observation: obs, sets: [], warnings: [] };
      changes.push(change);
      byIndex.set(issue.index, change);
    }
    change.times = { from: issue.fix.from, to: issue.fix.to, why: issue.reasons };
    n++;
  }
  return n;
}

/** 마지막 점검 결과. 반영은 이것을 근거로만 합니다. */
let lastSurvey: Survey | null = null;
export function getLastSurvey(): Survey | null {
  return lastSurvey;
}

let lastRevertFile: string | null = null;
export function getLastRevertFile(): string | null {
  return lastRevertFile;
}

export type SurveyResult = {
  rows: number;
  read: number;
  unreadable: number;
  changeRows: number;
  changeItems: number;
  generated: number;
  reportFile: string | null;
  stopped: boolean;
};

/** 목록 읽기 실패가 서버 지연 때문일 수 있는지(다시 기다리거나 다시 조회할 만한 경우): 0건이거나 목록을 아직 못 찾음 */
function isRetryableList(listed: Record<string, unknown>): boolean {
  if (Array.isArray(listed.emptyKnown) && (listed.emptyKnown as unknown[]).length > 0) return true;
  return /전송내역 목록을 찾지 못했습니다/.test(String(listed.reason ?? ""));
}

/**
 * 조회한 뒤 줄마다 상세를 열어 지금 상태를 읽습니다. 포털에는 쓰지 않습니다.
 */
export async function surveyRfid(
  options: SurveyOptions,
  onLog: (log: RfidLog) => void
): Promise<SurveyResult> {
  stopRequested = false;
  const planOptions: PlanOptions = { ...DEFAULT_PLAN_OPTIONS, ...(options.planOptions ?? {}) };
  const empty: SurveyResult = {
    rows: 0, read: 0, unreadable: 0, changeRows: 0,
    changeItems: 0, generated: 0, reportFile: null, stopped: false,
  };

  // "@app" 이면 앱 안의 수급자 기준표를 씁니다(엑셀 파일을 고르지 않아도 됩니다).
  const useApp = options.referenceFile === APP_REFERENCE;
  onLog({ kind: "info", text: useApp ? "앱 안의 수급자 기준표를 씁니다." : "기준표를 읽습니다: " + options.referenceFile });
  const standards = useApp ? standardsFromRows(toRfidRows(await loadTableAsync())) : await readStandards(options.referenceFile);
  onLog({ kind: "info", text: "기준표 " + standards.list.length + "명 (" + standards.sheetName + ")" });
  for (const problem of standards.problems) onLog({ kind: "warn", text: "기준표 — " + problem });

  // 포털 서버가 느려 조회 결과가 0건으로 돌아오거나 목록이 안 보이는 일이 가끔 있습니다. 한 번 기다려 보고도
  // 안 오면 조회 요청 자체가 실패한 것일 수 있으므로 「조회」를 다시 눌러 최대 3번까지 시도합니다.
  const MAX_SEARCH = 3;
  let listed: Record<string, unknown> = { ok: false, reason: "조회를 시작하지 못했습니다." };
  for (let attempt = 1; attempt <= MAX_SEARCH; attempt++) {
    onLog({
      kind: "info",
      text: "급여제공일 " + options.from + " ~ " + options.to + " 을 조회합니다." + (attempt > 1 ? " (다시 조회 " + attempt + "/" + MAX_SEARCH + ")" : ""),
    });
    const searched = await runStep(stepSearch(compact(options.from), compact(options.to)));
    for (const alert of (searched.alerts as string[]) ?? []) onLog({ kind: "warn", text: "포털 알림 — " + alert });
    if (!searched.ok) {
      onLog({ kind: "error", text: String(searched.reason) });
      return empty;
    }
    if (attempt === 1 && Number(searched.dateFields ?? 0) < 2) {
      onLog({
        kind: "warn",
        text: "화면에 날짜칸이 하나뿐이라 시작일(" + options.from + ")만 넣었습니다. 하루씩만 조회되는 화면입니다.",
      });
    }
    // 조회는 서버를 다녀옵니다. 기간이 길면 응답이 느리므로 넉넉히 기다립니다(첫 시도는 더 길게).
    await wait(3000);
    listed = await runStep(STEP_RFID_LIST);
    const pollMax = attempt === 1 ? 12 : 8;
    for (let retries = 0; retries < pollMax && !listed.ok && !stopRequested && isRetryableList(listed); retries++) {
      onLog({ kind: "info", text: "조회 결과를 기다리는 중입니다… (" + (retries + 1) + "/" + pollMax + ")" });
      await wait(3000);
      listed = await runStep(STEP_RFID_LIST);
    }
    if (listed.ok || stopRequested || !isRetryableList(listed)) break;
    if (attempt < MAX_SEARCH) {
      onLog({ kind: "warn", text: "서버가 응답하지 않아 결과가 0건입니다. 잠시 쉬었다가 「조회」를 다시 누릅니다." });
      await wait(5000 * attempt);
    }
  }
  if (!listed.ok) {
    onLog({
      kind: "error",
      text: String(listed.reason) +
        (isRetryableList(listed) ? " (조회를 " + MAX_SEARCH + "번 시도했으나 서버가 계속 0건을 돌려줬습니다. 포털이 느린 시간대일 수 있으니 잠시 뒤 다시 실행하거나, 해당 기간에 전송내역이 실제로 있는지 포털에서 확인해 주십시오.)" : ""),
    });
    for (const c of (listed.candidates as unknown[]) ?? []) {
      onLog({ kind: "info", text: "  본 자료 묶음: " + JSON.stringify(c) });
    }
    return empty;
  }

  const datasetName = String(listed.dataset);
  const rows = (listed.rows as {
    i: number; name: string; date: string; worker: string;
    tm?: (number | null)[]; tot?: number | null; fr?: string; to?: string;
    grade?: string; gradeNm?: string;
  }[]) ?? [];
  onLog({
    kind: "info",
    text: "전송내역 " + rows.length + "건을 찾았습니다 (자료 묶음 " + datasetName +
      ", 이름열=" + (listed.nameCol || "없음") +
      ", 날짜열=" + (listed.dateCol || "없음") +
      ", 요양원열=" + (listed.workerCol || "없음") + ")",
  });
  if (listed.cols) {
    onLog({ kind: "info", text: "  열 목록: " + (listed.cols as string[]).join(", ") });
  }
  if (rows.length > 0) {
    const r0 = rows[0];
    onLog({ kind: "info", text: "  첫 행: 이름=" + r0.name + " 날짜=" + r0.date + " 요양원=" + r0.worker });
  }
  if (!rows.length) return empty;

  const observations: Observation[] = [];
  let unreadable = 0;
  let consecutiveFailures = 0;

  for (const row of rows) {
    if (stopRequested) {
      onLog({ kind: "warn", text: "중지했습니다." });
      break;
    }

    const observation: Observation = {
      index: row.i, name: row.name, date: row.date, worker: row.worker, checked: {}, note: "",
      times: row.tm ? { tm: row.tm, tot: row.tot ?? null, fr: row.fr ?? "", to: row.to ?? "" } : undefined,
      grade: row.grade, gradeNm: row.gradeNm,
    };

    const opened = await runStep(stepOpenDetail(datasetName, row.i));
    // 첫 행의 진단 정보를 파일로 저장 (핸들러 소스 코드 포함)
    if (row.i === rows[0].i) {
      try {
        const { writeFile } = await import("node:fs/promises");
        await writeFile(
          path.join(options.saveDir, "RFID핸들러진단-" + stamp() + ".json"),
          JSON.stringify(opened, null, 2), "utf8"
        );
      } catch (e) {}
    }
    if (!opened.ok) {
      observation.problem = "상세를 열지 못했습니다: " + opened.reason;
      observations.push(observation);
      unreadable++;
      consecutiveFailures++;
      onLog({ kind: "error", text: row.name + " " + row.date + " — " + observation.problem });
      if (consecutiveFailures >= 3) {
        onLog({
          kind: "error",
          text: "같은 이유로 3번 잇달아 실패해 멈춥니다. 포털 화면이 닫혔거나 로그인이 풀렸는지 확인해 주십시오.",
        });
        break;
      }
      if (options.onlyOne) break;
      continue;
    }

    // 창은 곧바로 뜨지만 내용은 서버에서 따로 받아 옵니다. 채워지기 전에
    // 읽으면 전부 꺼져 있는 것으로 보여, 멀쩡한 기록을 고치려 들게 됩니다.
    await wait(2000);
    let detail = await runStep(stepReadDetail(ALL_ITEM_LABELS));
    for (let tries = 0; tries < 12 && !detail.ok; tries++) {
      await wait(400);
      detail = await runStep(stepReadDetail(ALL_ITEM_LABELS));
    }
    // ok인데 전부 꺼져 있으면 서버 데이터가 아직 안 온 것일 수 있습니다
    for (let tries = 0; tries < 8 && detail.ok && detail.allFalse; tries++) {
      await wait(500);
      detail = await runStep(stepReadDetail(ALL_ITEM_LABELS));
    }

    // 첫 행의 읽기 결과를 진단 파일로 저장
    if (row.i === rows[0].i) {
      try {
        const { writeFile } = await import("node:fs/promises");
        await writeFile(
          path.join(options.saveDir, "RFID읽기진단-" + stamp() + ".json"),
          JSON.stringify(detail, null, 2), "utf8"
        );
      } catch (e) {}
    }

    if (!detail.ok) {
      observation.problem = String(detail.reason ?? "상세를 읽지 못했습니다.");
      unreadable++;
      consecutiveFailures++;
      onLog({ kind: "error", text: row.name + " " + row.date + " — " + observation.problem });
      const seen = (detail.seen as string[]) ?? [];
      if (seen.length) onLog({ kind: "info", text: "  화면에 있던 체크 칸: " + seen.join(", ") });
    } else {
      consecutiveFailures = 0;
      observation.checked = (detail.checked as Record<string, boolean>) ?? {};
      observation.popupTotal = typeof detail.popupTotal === "number" ? (detail.popupTotal as number) : null;
      observation.note = String(detail.note ?? "");
      const missing = (detail.missing as string[]) ?? [];
      if (missing.length) {
        onLog({
          kind: "warn",
          text: row.name + " " + row.date + " — 화면에 없는 항목: " + missing.join(", "),
        });
      }
    }
    observations.push(observation);

    await runStep(STEP_RFID_CLOSE);
    await wait(250);

    if (observations.length % 20 === 0) {
      onLog({ kind: "info", text: observations.length + "/" + rows.length + " 읽었습니다." });
    }

    // 팝업을 계속 열고 닫으면 Nexacro 메모리가 쌓여 어느 지점(전에는 ~680건
    // 근처)에서 화면이 멎거나, 심하면 프로그램 전체가 죽습니다(2026-09-29,
    // 220건 근처에서 통째로 강제 종료 — 로그도 중간에 끊기고 보고서도 못
    // 냄). 재조회나 GC를 호출하면 Nexacro form 상태가 깨지므로, 대신
    // 일정 간격마다 멈춰서 브라우저 가비지 컬렉터가 메모리를 회수할 시간을
    // 주고, 혹시 그래도 죽을 경우를 대비해 그때까지 읽은 것만으로 중간
    // 보고서를 남겨 둡니다(끝까지 못 가도 처음부터 다시 읽지 않아도 됨).
    const BATCH_SIZE = 100;
    if (
      observations.length % BATCH_SIZE === 0 &&
      observations.length < rows.length &&
      !options.onlyOne
    ) {
      try {
        const partialPlanned = plan(standards, observations, planOptions);
        const partial: Survey = {
          options, planOptions, standards, observations,
          changes: partialPlanned.changes, problems: partialPlanned.problems,
          datasetName, reportFile: null,
        };
        const partialFile = await saveReport(partial, "점검", onLog);
        if (partialFile) {
          onLog({ kind: "info", text: "  (중간 저장) " + observations.length + "건까지 → " + partialFile });
        }
      } catch (err) {
        onLog({ kind: "warn", text: "중간 저장에 실패했습니다: " + (err instanceof Error ? err.message : String(err)) });
      }

      onLog({ kind: "info", text: observations.length + "/" + rows.length + " — 45초 쉬면서 메모리를 정리합니다…" });
      await wait(45000);
      onLog({ kind: "info", text: "계속합니다." });
    }

    if (options.onlyOne) {
      onLog({ kind: "info", text: "한 줄만 읽어 보았습니다. 결과를 확인해 주십시오." });
      break;
    }
  }

  const planned = plan(standards, observations, planOptions);
  for (const problem of planned.problems) onLog({ kind: "warn", text: problem });

  const timeCheck = checkTimes(standards, observations);
  // 자동 문구 일괄 삭제 점검이면 문구 지우기만 합니다. 시간 고치기·등급·가족케어 규칙은 섞지 않습니다.
  const noteOnly = !!planOptions.clearAutoNote;
  const timeFixes = !noteOnly && planOptions.fixTimes ? attachTimeFixes(planned.changes, timeCheck, observations) : 0;
  const gradeRules = noteOnly ? { cognitiveOff: 0, familyOff: 0 } : applyGradeRules(planned.changes, observations, standards);
  if (noteOnly) {
    onLog({ kind: "info", text: "자동 문구 일괄 삭제 — 문구가 들어 있는 줄 " + planned.changes.filter((c) => c.noteReplace).length + "건 (다른 항목은 점검하지 않았습니다)" });
  }
  if (gradeRules.cognitiveOff) {
    onLog({ kind: "info", text: "등급 규칙 — 5등급 체크 끄기 " + gradeRules.cognitiveOff + "건" });
  }
  if (gradeRules.familyOff) {
    onLog({ kind: "info", text: "가족케어 규칙 — 가사 및 일상생활지원 체크 끄기 " + gradeRules.familyOff + "건" });
  }

  const changeRows = planned.changes.filter(hasWork);
  const changeItems = changeRows.reduce((n, c) => n + c.sets.length + (c.times ? 1 : 0), 0);
  const generated = changeRows.reduce((n, c) => n + c.sets.filter((s) => s.generated).length, 0);

  const survey: Survey = {
    options, planOptions, standards, observations,
    changes: planned.changes, problems: planned.problems,
    datasetName, reportFile: null, timeCheck,
  };

  survey.reportFile = await saveReport(survey, "점검", onLog);
  lastSurvey = survey;
  await saveSurveyState(survey);

  onLog({
    kind: "ok",
    text:
      "점검 끝 — 읽음 " + (observations.length - unreadable) + "건 · 못 읽음 " + unreadable +
      "건 · 고칠 줄 " + changeRows.length + "건 (항목 " + changeItems + "개, 그중 자동생성 " + generated + "개)",
  });
  if (timeCheck.skippedAll) {
    for (const n of timeCheck.notes) onLog({ kind: "warn", text: "시간배분 — " + n });
  } else {
    onLog({
      kind: timeCheck.issues.length ? "warn" : "ok",
      text:
        "시간배분 — " + timeCheck.compared + "건 비교, 기준과 다른 줄 " + timeCheck.issues.length + "건" +
        (timeCheck.notes.length ? " (" + timeCheck.notes.join(" · ") + ")" : "") +
        (planOptions.fixTimes
          ? " · 그중 반영할 줄 " + timeFixes + "건, 직접 확인할 줄 " + (timeCheck.issues.length - timeFixes) + "건 (보고서 '시간배분' 장)"
          : " · 시간 칸 고치기를 끄셔서 알리기만 합니다."),
    });
  }
  if (survey.reportFile) onLog({ kind: "info", text: "보고서: " + survey.reportFile });

  return {
    rows: rows.length,
    read: observations.length - unreadable,
    unreadable,
    changeRows: changeRows.length,
    changeItems,
    generated,
    reportFile: survey.reportFile,
    stopped: stopRequested,
  };
}

/* ── 2) 반영 ───────────────────────────────────────────────── */

export type ApplyResult = {
  rows: number;
  saved: number;
  failed: number;
  skipped: number;
  reportFile: string | null;
  stopped: boolean;
};

/**
 * 점검에서 나온 목록을 그대로 포털에 반영합니다.
 *
 * 줄 번호만 믿지 않습니다. 그 사이에 다시 조회하셨으면 번호가 밀려 엉뚱한
 * 어르신 기록을 고치게 되기 때문입니다. 성함과 급여제공일이 점검할 때와
 * 같은지 확인하고, 다르면 그 줄은 건너뜁니다.
 */
export async function applyRfid(saveDir: string, onLog: (log: RfidLog) => void): Promise<ApplyResult> {
  stopRequested = false;
  const empty: ApplyResult = { rows: 0, saved: 0, failed: 0, skipped: 0, reportFile: null, stopped: false };

  let survey = lastSurvey;
  if (!survey && saveDir) {
    // 프로그램을 다시 켠 뒤라 기억이 비어 있을 수 있습니다. 저장 폴더에
    // 남겨 둔 지난 점검 결과가 있으면 다시 점검하지 않고 그것을 이어 씁니다.
    survey = await loadSurveyState(saveDir);
    if (survey) {
      lastSurvey = survey;
      onLog({
        kind: "info",
        text:
          "지난 점검 결과(급여제공일 " + survey.options.from + " ~ " + survey.options.to +
          ")를 이어서 씁니다. 다시 점검하지 않았습니다.",
      });
    }
  }

  if (!survey) {
    onLog({ kind: "error", text: "먼저 점검을 해 주십시오. 반영은 점검 결과가 있어야 합니다." });
    return empty;
  }

  // 이미 반영에 성공한 줄은 다시 건드리지 않습니다. 그래야 실패한 줄만
  // 골라 다시 시도할 때 헛되이 다시 열었다 닫지 않고, "점검 뒤에 바뀐
  // 항목이 있습니다"라는 혼란스러운 메시지도 나오지 않습니다.
  const todo = survey.changes.filter((c) => hasWork(c) && c.applied !== "반영함");
  if (!todo.length) {
    onLog({ kind: "info", text: "고칠 것이 없습니다." });
    return empty;
  }

  // 지금 화면의 목록이 점검 때와 같은지 봅니다.
  const listed = await runStep(STEP_RFID_LIST);
  if (!listed.ok) {
    onLog({ kind: "error", text: "목록을 다시 읽지 못했습니다: " + listed.reason });
    return empty;
  }
  // 한 줄을 저장하면 포털이 뒤에서 목록을 새로고침하며 자료 묶음을 새로
  // 만드는 경우가 있습니다(2026-09-30 확인 — 저장 한 건 뒤로 나머지가 전부
  // "목록 자료를 찾지 못했습니다"로 실패). survey 때 자료 묶음 이름을 그대로
  // 못 믿으므로, 여기서부터는 이 이름을 계속 갱신해 가며 씁니다.
  let datasetName = String(listed.dataset ?? survey.datasetName);
  type ListRow = { i: number; name: string; date: string; worker?: string };
  const current = new Map<number, { name: string; date: string; worker: string }>();
  for (const row of (listed.rows as ListRow[]) ?? []) {
    current.set(row.i, { name: row.name, date: row.date, worker: row.worker ?? "" });
  }
  const relist = async (): Promise<boolean> => {
    const r = await runStep(STEP_RFID_LIST);
    if (!r.ok) return false;
    datasetName = String(r.dataset ?? datasetName);
    current.clear();
    for (const row of (r.rows as ListRow[]) ?? []) {
      current.set(row.i, { name: row.name, date: row.date, worker: row.worker ?? "" });
    }
    return true;
  };

  // 이 줄이 지금 목록의 몇 번째에 있는지. 점검 때 번호 그대로이면 그 번호, 아니면(다시 조회해서 순서가
  // 달라졌을 때) 같은 어르신·같은 날·같은 선생님이 딱 한 줄 있을 때만 그 번호를 씁니다.
  const locate = (o: Observation): number | null => {
    const at = current.get(o.index);
    if (at && at.name === o.name && at.date === o.date) return o.index;
    const hits = [...current].filter(
      ([, r]) => r.name === o.name && r.date === o.date && r.worker === (o.worker ?? "")
    );
    return hits.length === 1 ? hits[0][0] : null;
  };

  // 포털 화면이 가끔 초기화돼 목록이 0줄로 비어 버립니다(2026-10-21 — 저장 도중 목록이 사라져 멈춤).
  // 기다려도 돌아오지 않으니, 점검 때와 같은 기간으로 다시 조회합니다(읽기만 합니다).
  const sv = survey;
  const research = async (): Promise<boolean> => {
    await runStep(STEP_RFID_CLOSE); // 열려 있는 팝업이 있으면 먼저 닫습니다(없으면 아무 것도 안 누름)
    const sr = await runStep(stepSearch(compact(sv.options.from), compact(sv.options.to)));
    for (const a of (sr.alerts as string[]) ?? []) onLog({ kind: "warn", text: "포털 알림 — " + a });
    if (!sr.ok) {
      onLog({ kind: "warn", text: "다시 조회하지 못했습니다: " + String(sr.reason ?? "") });
      return false;
    }
    for (let i = 0; i < 10; i++) {
      await wait(3000); // 조회는 서버를 다녀오므로 기간이 길면 느립니다
      if ((await relist()) && current.size > 0) return true;
    }
    return false;
  };
  let researchCount = 0;
  const MAX_RESEARCH = 6;

  onLog({ kind: "info", text: "고칠 줄 " + todo.length + "건을 반영합니다." });

  let saved = 0;
  let failed = 0;
  let skipped = 0;
  let consecutiveOpenFail = 0;
  let popupCount = 0;
  let haltedByPortal = false;
  // 점검 때와 같은 이유로(팝업을 계속 열고 닫으면 Nexacro 메모리가 쌓여 화면이 멎음) 일정 간격마다 쉽니다.
  // 점검은 100건마다였지만 반영은 저장까지 하므로 더 짧게 60건마다 쉬고, 그때까지의 진행 상태도 저장합니다.
  const APPLY_BATCH = 60;

  type RevertItem = {
    name: string; date: string; worker: string; index: number;
    sets: { label: string; from: boolean; to: boolean }[];
    noteOriginal: string; noteAppended?: string;
    /** 되돌릴 때 비고를 바꿀 글: from 이 지금(반영 뒤), to 가 원래 글 */
    noteReplace?: { from: string; to: string };
    /** 되돌릴 때 쓸 시간 칸 값(분 1~6번): from 이 지금(반영 뒤), to 가 원래 값 */
    times?: { from: number[]; to: number[] };
  };
  const revertItems: RevertItem[] = [];

  for (const change of todo) {
    if (stopRequested) {
      onLog({ kind: "warn", text: "중지했습니다." });
      break;
    }

    const obs = change.observation;
    const who = obs.name + " " + obs.date;
    let idx = locate(obs);
    if (idx == null && current.size === 0 && researchCount < MAX_RESEARCH) {
      // 시작부터 목록이 비어 있으면(화면이 초기화된 채 이어서 누르신 경우) 먼저 다시 조회해 봅니다.
      researchCount++;
      onLog({ kind: "info", text: "목록이 비어 있어 같은 기간(" + sv.options.from + " ~ " + sv.options.to + ")으로 다시 조회합니다." });
      if (await research()) idx = locate(obs);
    }
    if (idx == null) {
      change.applied = "건너뜀 — 목록이 점검할 때와 다릅니다. 다시 점검해 주십시오.";
      skipped++;
      onLog({ kind: "warn", text: who + " — " + change.applied });
      continue;
    }

    // 총시간이 비어 있는 줄(시작·종료 태그 문제)은 포털이 어떤 변경도 저장하지 않습니다
    // ("총 서비스 제공시간(-)과 …(NaN분)이 일치하지 않습니다"). 열어 보지 않고 까닭을 알립니다.
    if (obs.times && (obs.times.tot == null || obs.times.tot <= 0)) {
      change.applied = "건너뜀 — 총시간이 비어 있어 포털이 저장하지 않습니다. 태그를 먼저 확인해 주십시오.";
      skipped++;
      onLog({ kind: "warn", text: who + " — " + change.applied });
      continue;
    }

    let opened = await runStep(stepOpenDetail(datasetName, idx));
    let researchedForRow = 0;
    // 열지 못했으면 포털이 목록을 다시 불러오는 중이거나 느려진 것일 수 있습니다(2026-10-12:
    // 반영 도중 이런 때 기다리지 않고 남은 246줄을 몇 초 만에 전부 실패로 처리해 버렸습니다).
    // 목록이 이 줄을 다시 보여 줄 때까지 5초씩 최대 12번(약 1분) 기다리며 다시 읽고 열어 봅니다.
    for (let attempt = 0; !opened.ok && attempt < 24 && !stopRequested; attempt++) {
      if (attempt === 0) {
        onLog({ kind: "info", text: who + " — 상세가 열리지 않아 포털이 목록을 불러올 때까지 기다립니다(최대 1분)." });
      }
      await wait(2500);
      let ok = await relist();
      // 목록이 0줄로 비었으면 기다려도 안 돌아옵니다. 곧바로 다시 조회합니다. 비지는 않았는데 이 줄만
      // 한참(약 15초) 안 보이면 그때 한 번 다시 조회합니다.
      const emptyList = !ok || current.size === 0;
      const stillMissing = ok && current.size > 0 && locate(obs) == null && attempt === 6;
      if ((emptyList || stillMissing) && researchedForRow < 2 && researchCount < MAX_RESEARCH) {
        researchedForRow++;
        researchCount++;
        onLog({
          kind: "info",
          text: who + " — 목록이 " + (emptyList ? "비어 있어" : "보이지 않아") + " 같은 기간(" + sv.options.from + " ~ " + sv.options.to + ")으로 다시 조회합니다.",
        });
        ok = await research();
      }
      const found = ok ? locate(obs) : null;
      if (found != null) {
        idx = found;
        opened = await runStep(stepOpenDetail(datasetName, idx));
      }
    }
    if (!opened.ok) {
      const why =
        opened.reason ??
        (opened.done ? "목록이 " + current.size + "줄뿐이라 줄 번호 " + idx + " 를 열 수 없습니다" : "포털 응답이 없습니다");
      change.applied = "실패 — 상세를 열지 못했습니다: " + why;
      failed++;
      consecutiveOpenFail++;
      onLog({ kind: "error", text: who + " — " + change.applied });
      // 원인을 가리려면 그 순간 화면에 같은 이름의 자료가 어디에 몇 줄로 있었는지가 필요합니다.
      const cands = (opened.candidates as { form: string; rows: number; grid: boolean }[] | undefined) ?? [];
      onLog({
        kind: "info",
        text:
          "  열려 있던 자료 " + datasetName + ": " +
          (cands.length ? cands.map((c) => "[" + c.form + " · " + c.rows + "줄" + (c.grid ? " · 목록표 있음" : "") + "]").join(" ") : "(찾지 못함)"),
      });
      if (consecutiveOpenFail >= 2) {
        // 1분씩 기다려도 두 줄 연속으로 못 열면 포털이 멎은 것입니다. 남은 줄을 헛되이 실패로
        // 만들지 말고 여기서 멈춥니다. 반영된 줄은 그대로이고, 다음에 이어서 남은 줄만 합니다.
        onLog({
          kind: "error",
          text:
            "포털이 계속 응답하지 않아 여기서 멈춥니다. 포털 창을 닫고 다시 열어 RFID 전송내역을 조회한 뒤 " +
            "「승인하고 반영」을 다시 누르시면 남은 줄부터 이어서 합니다(이미 반영된 줄은 건너뜁니다).",
        });
        haltedByPortal = true;
        break;
      }
      continue;
    }
    consecutiveOpenFail = 0;
    popupCount++;

    await wait(2000);
    let detail = await runStep(stepReadDetail(ALL_ITEM_LABELS));
    for (let tries = 0; tries < 12 && !detail.ok; tries++) {
      await wait(400);
      detail = await runStep(stepReadDetail(ALL_ITEM_LABELS));
    }
    for (let tries = 0; tries < 8 && detail.ok && detail.allFalse; tries++) {
      await wait(500);
      detail = await runStep(stepReadDetail(ALL_ITEM_LABELS));
    }
    if (!detail.ok) {
      change.applied = "실패 — 상세를 읽지 못했습니다: " + detail.reason;
      failed++;
      onLog({ kind: "error", text: who + " — " + change.applied });
      await runStep(STEP_RFID_CLOSE);
      continue;
    }

    const nowChecked = (detail.checked as Record<string, boolean>) ?? {};
    const moved = change.sets.filter((s) => nowChecked[s.label] !== s.from);
    if (moved.length) {
      change.applied =
        "건너뜀 — 점검 뒤에 바뀐 항목이 있습니다 (" + moved.map((s) => s.label).join(", ") + ")";
      skipped++;
      onLog({ kind: "warn", text: who + " — " + change.applied });
      await runStep(STEP_RFID_CLOSE);
      continue;
    }

    // 포털은 항목 합이 팝업의 총시간과 같아야 저장합니다. 지금 팝업의 총시간과 고칠 값의 합이 다르면
    // 그 차이를 신체에 얹어 맞춥니다(신체 = 총시간 − 정서 − 가사 규칙과 같습니다).
    if (change.times && typeof detail.popupTotal === "number") {
      const pt = detail.popupTotal as number;
      const sumTo = change.times.to.reduce((a, b) => a + b, 0);
      if (sumTo !== pt) {
        const adj = [...change.times.to];
        adj[0] += pt - sumTo;
        if (adj[0] < 0) {
          change.applied = "실패 — 팝업의 총시간 " + pt + "분에 맞춰 신체를 계산할 수 없습니다. 직접 확인해 주십시오.";
          failed++;
          onLog({ kind: "error", text: who + " — " + change.applied });
          await runStep(STEP_RFID_CLOSE);
          continue;
        }
        onLog({ kind: "info", text: who + " — 팝업 총시간 " + pt + "분에 맞춰 신체를 " + change.times.to[0] + " → " + adj[0] + "분으로 조정합니다." });
        change.times.to = adj;
      }
    }

    // 시간 칸은 점검 때 읽은 값 그대로일 때만 고칩니다. 그 사이 누가 고쳤으면 덮어쓰지 않습니다.
    if (change.times) {
      const now = (detail.minutes as (number | null)[]) ?? [];
      const same = change.times.from.every((n, i) => now[i] === n);
      if (!same) {
        change.applied =
          "건너뜀 — 점검 뒤에 시간 칸이 바뀌었습니다 (점검 " + change.times.from.join("/") +
          " → 지금 " + now.map((n) => (n == null ? "?" : n)).join("/") + ")";
        skipped++;
        onLog({ kind: "warn", text: who + " — " + change.applied });
        await runStep(STEP_RFID_CLOSE);
        continue;
      }
    }

    const applied = await runStep(
      stepApplyDetail(
        change.sets.map((s) => ({ label: s.label, to: s.to })),
        change.noteAppend,
        change.times?.to,
        change.noteReplace
      )
    );
    for (const alert of (applied.alerts as string[]) ?? []) onLog({ kind: "warn", text: "포털 알림 — " + alert });
    if (applied.noteSkipped) onLog({ kind: "info", text: who + " — 비고는 " + String(applied.noteSkipped) + "." });
    if (change.times && Array.isArray(applied.shown) && (applied.shown as string[]).length) {
      onLog({ kind: "info", text: who + " — 화면 표시: " + (applied.shown as string[]).join(" / ") });
    }

    if (!applied.ok) {
      const why = ((applied.failed as { label: string; reason: string }[]) ?? [])
        .map((f) => f.label + "(" + f.reason + ")")
        .join(", ");
      change.applied = "실패 — 고치지 못했습니다: " + why;
      failed++;
      onLog({ kind: "error", text: who + " — " + change.applied });
      // 반쯤 고친 채로 저장하지 않습니다. 그냥 닫고 나옵니다.
      await runStep(STEP_RFID_CLOSE);
      continue;
    }

    // 자동 문구를 지우는 줄인데 점검 뒤에 특이사항이 달라졌으면 저장하지 않고 닫습니다.
    // (몸씻기 해제를 함께 하는 줄도 포함: 아직 저장 전이라 닫으면 아무것도 바뀌지 않습니다.)
    if (change.noteReplace && applied.noteSkipped && !change.times && !change.noteAppend) {
      change.applied = "건너뜀 — " + String(applied.noteSkipped);
      skipped++;
      onLog({ kind: "warn", text: who + " — " + change.applied });
      await runStep(STEP_RFID_CLOSE);
      continue;
    }

    const stored = await runStep(STEP_RFID_SAVE);
    const savedAlerts = (stored.alerts as string[]) ?? [];
    for (const alert of savedAlerts) onLog({ kind: "warn", text: "포털 알림 — " + alert });
    if (!stored.ok) {
      change.applied = "실패 — 저장하지 못했습니다: " + stored.reason;
      failed++;
      onLog({ kind: "error", text: who + " — " + change.applied });
      await runStep(STEP_RFID_CLOSE);
      continue;
    }
    // 포털이 합계가 안 맞는다며 저장을 막은 경우 '저장됨'으로 세지 않습니다.
    const refused = savedAlerts.find((a) => /일치하지 않습니다/.test(a));
    if (refused) {
      change.applied = "실패 — 포털이 저장을 받지 않았습니다: " + refused.replace(/\s+/g, " ").trim();
      failed++;
      onLog({ kind: "error", text: who + " — " + change.applied });
      await runStep(STEP_RFID_CLOSE);
      continue;
    }

    change.applied = "반영함";
    saved++;
    revertItems.push({
      name: obs.name, date: obs.date, worker: obs.worker, index: idx,
      sets: change.sets.map((s) => ({ label: s.label, from: s.to, to: s.from })),
      noteOriginal: obs.note,
      noteAppended: change.noteAppend,
      noteReplace: change.noteReplace ? { from: change.noteReplace.to, to: change.noteReplace.from } : undefined,
      times: change.times ? { from: change.times.to, to: change.times.from } : undefined,
    });
    onLog({
      kind: "ok",
      text:
        who + " — 항목 " + change.sets.length + "개" +
        (change.times ? " · 시간 " + change.times.from.join("/") + " → " + change.times.to.join("/") : "") + " 반영",
    });

    await wait(500);
    await runStep(STEP_RFID_CLOSE);
    await wait(250);
    // 저장하면 포털이 목록을 새로고침해 자료 묶음이 바뀌는 경우가 있어,
    // 다음 줄에서 헛되이 실패하지 않도록 미리 다시 읽어 둡니다.
    await relist();

    if (popupCount % APPLY_BATCH === 0 && todo.indexOf(change) < todo.length - 1) {
      try {
        await saveSurveyState(survey);
      } catch {
        /* 상태 저장에 실패해도 반영은 계속합니다 */
      }
      onLog({ kind: "info", text: "저장 " + saved + "건 — 45초 쉬면서 메모리를 정리합니다…" });
      await wait(45000);
      await relist();
      onLog({ kind: "info", text: "계속합니다." });
    }
  }

  if (revertItems.length > 0) {
    const revertFile = path.join(survey.options.saveDir, "RFID되돌리기-" + stamp() + ".json");
    try {
      await writeJson(revertFile, {
        timestamp: new Date().toISOString(),
        from: survey.options.from, to: survey.options.to,
        datasetName: survey.datasetName,
        items: revertItems,
      });
      lastRevertFile = revertFile;
      onLog({ kind: "info", text: "되돌리기 파일: " + revertFile });
    } catch (e) {
      onLog({ kind: "warn", text: "되돌리기 파일 저장 실패: " + (e instanceof Error ? e.message : String(e)) });
    }
  }

  // 어떤 줄이 반영됐는지 바뀐 상태 그대로 다시 저장해 둡니다. 실패한 줄이
  // 남아 있으면 다음에 이 상태를 이어받아 그 줄만 다시 시도합니다.
  await saveSurveyState(survey);

  const reportFile = await saveReport(survey, "반영", onLog);
  onLog({
    kind: "ok",
    text: "반영 끝 — 저장 " + saved + "건 · 건너뜀 " + skipped + "건 · 실패 " + failed + "건",
  });
  if (reportFile) onLog({ kind: "info", text: "보고서: " + reportFile });

  return { rows: todo.length, saved, failed, skipped, reportFile, stopped: stopRequested || haltedByPortal };
}

/* ── 3) 되돌리기 ──────────────────────────────────────────────── */

export type RevertResult = { rows: number; reverted: number; failed: number; skipped: number; stopped: boolean };

export async function revertRfid(
  revertFile: string,
  onLog: (log: RfidLog) => void
): Promise<RevertResult> {
  stopRequested = false;
  const empty: RevertResult = { rows: 0, reverted: 0, failed: 0, skipped: 0, stopped: false };

  const { readFile } = await import("node:fs/promises");
  let data: {
    datasetName: string;
    items: {
      name: string; date: string; worker: string; index: number;
      sets: { label: string; from: boolean; to: boolean }[];
      noteOriginal: string; noteAppended?: string;
      noteReplace?: { from: string; to: string };
      times?: { from: number[]; to: number[] };
    }[];
  };
  try {
    data = JSON.parse(await readFile(revertFile, "utf8"));
  } catch (e) {
    onLog({ kind: "error", text: "되돌리기 파일을 읽지 못했습니다: " + (e instanceof Error ? e.message : String(e)) });
    return empty;
  }

  if (!data.items?.length) {
    onLog({ kind: "info", text: "되돌릴 항목이 없습니다." });
    return empty;
  }

  const listed = await runStep(STEP_RFID_LIST);
  if (!listed.ok) {
    onLog({ kind: "error", text: "목록을 읽지 못했습니다: " + listed.reason });
    return empty;
  }
  const current = new Map<number, { name: string; date: string }>();
  for (const row of (listed.rows as { i: number; name: string; date: string }[]) ?? []) {
    current.set(row.i, { name: row.name, date: row.date });
  }

  onLog({ kind: "info", text: "되돌릴 줄 " + data.items.length + "건을 처리합니다." });

  let reverted = 0;
  let failed = 0;
  let skipped = 0;

  for (const item of data.items) {
    if (stopRequested) { onLog({ kind: "warn", text: "중지했습니다." }); break; }

    const who = item.name + " " + item.date;
    const at = current.get(item.index);
    if (!at || at.name !== item.name || at.date !== item.date) {
      skipped++;
      onLog({ kind: "warn", text: who + " — 건너뜀: 목록이 달라졌습니다." });
      continue;
    }

    const opened = await runStep(stepOpenDetail(data.datasetName, item.index));
    if (!opened.ok) {
      failed++;
      onLog({ kind: "error", text: who + " — 열기 실패: " + opened.reason });
      continue;
    }

    await wait(2000);
    let detail = await runStep(stepReadDetail(ALL_ITEM_LABELS));
    for (let tries = 0; tries < 12 && !detail.ok; tries++) {
      await wait(400);
      detail = await runStep(stepReadDetail(ALL_ITEM_LABELS));
    }
    if (!detail.ok) {
      failed++;
      onLog({ kind: "error", text: who + " — 읽기 실패: " + detail.reason });
      await runStep(STEP_RFID_CLOSE);
      continue;
    }

    const applied = await runStep(
      stepApplyDetail(item.sets.map((s) => ({ label: s.label, to: s.to })), undefined, item.times?.to, item.noteReplace)
    );
    if (!applied.ok) {
      failed++;
      onLog({ kind: "error", text: who + " — 되돌리기 실패: " + JSON.stringify(applied.failed) });
      await runStep(STEP_RFID_CLOSE);
      continue;
    }

    const stored = await runStep(STEP_RFID_SAVE);
    if (!stored.ok) {
      failed++;
      onLog({ kind: "error", text: who + " — 저장 실패: " + stored.reason });
      await runStep(STEP_RFID_CLOSE);
      continue;
    }

    reverted++;
    onLog({ kind: "ok", text: who + " — 되돌림 완료" });
    await wait(500);
    await runStep(STEP_RFID_CLOSE);
    await wait(250);
  }

  onLog({
    kind: "ok",
    text: "되돌리기 끝 — 완료 " + reverted + "건 · 건너뜀 " + skipped + "건 · 실패 " + failed + "건",
  });

  return { rows: data.items.length, reverted, failed, skipped, stopped: stopRequested };
}
