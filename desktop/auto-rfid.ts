// RFID 자동 점검 (1단계: 점검만 합니다. 포털에는 아무것도 쓰지 않습니다).
//
// 언제: 그날 포털에 로그인해 업무 화면이 열린 것을 처음 본 때(시각을 따로 정하지 않습니다).
//   - 보통 날: 어제 하루치 RFID 전송내역을 기준표와 맞춰 봅니다(점검만).
//   - 지난주 점검이 아직 없으면(보통 월요일): 지난주 월~일을 한 번에 점검합니다. 목욕처럼 「주 N회」인 항목을
//     그 주 방문 날짜들에 걸쳐 셉니다. 월요일에는 어제(일요일)도 이 점검에 들어 있으므로 하루치는 따로 하지 않습니다.
//   - 하루치 점검은 목욕을 보지 않습니다(횟수는 주·월 단위로 세므로 하루만 보면 틀립니다).
//
// 여러 사람이 이 프로그램을 쓰므로: 시작하기 전에 서버(guide_auto_runs)에 실행 기록 한 줄을 넣어 봅니다.
//   같은 날·같은 주의 기록이 이미 있으면(누가 했든, 성공이든 실패든) 실행하지 않습니다.
//   서버 표가 아직 없으면(마이그레이션 0021 전) 자동으로 돌리지 않습니다. 여러 곳에서 겹쳐 도는 것을 막기 위해서입니다.
//
// 결과: 기존 RFID 점검과 같은 보고서(작업폴더\RFID점검\)와 이어받기용 상태 파일이 남습니다. 반영(포털에 쓰기)은
//   앱에서 보고서를 확인하신 뒤 「승인하고 반영」을 눌러야 합니다. 이 모듈은 반영을 하지 않습니다.

import type { SupabaseClient } from "@supabase/supabase-js";
import os from "node:os";
import { runStep, wait } from "./portal";
import { surveyRfid, APP_REFERENCE, type RfidLog, type SurveyResult } from "./rfid";
import { STEP_RFID_LIST } from "./rfid-steps";
import { clickText, dismissWarnings, doubleClick, find, portalState } from "./schedule-sync";

export type AutoLog = RfidLog;

const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d: Date, n: number) => {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + n);
  return x;
};
/** 그 날이 속한 주의 월요일 */
const mondayOf = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));

export type Plan = {
  kind: "rfid-daily" | "rfid-weekly";
  key: string;
  from: string;
  to: string;
  label: string;
};

/**
 * 오늘 해야 할 점검 목록. 순서대로 합니다.
 * weeklyDone: 서버에 이미 지난주 점검 기록이 있는지(있으면 주간은 하지 않음).
 */
export function plansFor(today: Date, weeklyDone: boolean): Plan[] {
  const plans: Plan[] = [];
  const dow = today.getDay(); // 0 일 · 1 월 … 6 토
  const lastMon = addDays(mondayOf(today), -7);
  const lastSun = addDays(lastMon, 6);
  const yesterday = addDays(today, -1);
  const weekday = dow >= 1 && dow <= 5;
  // 주간 점검: 평일에 지난주 기록이 없으면 합니다(월요일이 기본, 월요일에 못 켰으면 그 주 안에 첫 접속 때).
  if (weekday && !weeklyDone) {
    plans.push({
      kind: "rfid-weekly",
      key: `rfid-weekly:${ymd(lastMon)}`,
      from: ymd(lastMon),
      to: ymd(lastSun),
      label: `지난주 ${ymd(lastMon)} ~ ${ymd(lastSun)}`,
    });
  }
  // 하루치: 어제가 방금 한 주간 점검 기간 안이면(월요일) 생략합니다. 일요일·월요일 아침 로그인은 주간에 포함됩니다.
  // (주간 점검을 이 컴퓨터가 하든, 다른 컴퓨터가 이미 했든 어제가 지난주 안이면 하루치는 필요 없습니다.)
  const yIsInWeekly = ymd(yesterday) >= ymd(lastMon) && ymd(yesterday) <= ymd(lastSun);
  if (!yIsInWeekly && dow !== 0 && dow !== 6) {
    plans.push({ kind: "rfid-daily", key: `rfid-daily:${ymd(yesterday)}`, from: ymd(yesterday), to: ymd(yesterday), label: `어제 ${ymd(yesterday)}` });
  }
  return plans;
}

/* ── 서버 실행 기록 ─────────────────────────────────────────── */

export type ClaimResult =
  | { claimed: true }
  | { claimed: false; reason: "exists"; by: string; at: string; status: string }
  | { claimed: false; reason: "no-table" }
  | { claimed: false; reason: "error"; message: string };

export const machineName = () => os.hostname();

export async function claimRun(db: SupabaseClient, p: Plan): Promise<ClaimResult> {
  const { error } = await db.from("guide_auto_runs").insert({
    run_key: p.key, kind: p.kind, target_from: p.from, target_to: p.to, claimed_by: machineName(), status: "running",
  });
  if (!error) return { claimed: true };
  const code = (error as { code?: string }).code ?? "";
  if (code === "23505") {
    const { data } = await db.from("guide_auto_runs").select("claimed_by, claimed_at, status").eq("run_key", p.key).maybeSingle();
    return { claimed: false, reason: "exists", by: String(data?.claimed_by ?? "?"), at: String(data?.claimed_at ?? ""), status: String(data?.status ?? "") };
  }
  if (code === "42P01" || code === "PGRST205" || /does not exist|schema cache|Could not find the table/i.test(error.message)) {
    return { claimed: false, reason: "no-table" };
  }
  return { claimed: false, reason: "error", message: error.message };
}

export async function finishRun(db: SupabaseClient, key: string, status: "done" | "failed", summary: string): Promise<void> {
  await db.from("guide_auto_runs").update({ status, summary: summary.slice(0, 500), finished_at: new Date().toISOString() }).eq("run_key", key);
}

/** 그 주(월요일 기준 key)의 주간 점검 기록이 서버에 있는지. 표가 없으면 null. */
export async function weeklyRecorded(db: SupabaseClient, today: Date): Promise<boolean | null> {
  const lastMon = ymd(addDays(mondayOf(today), -7));
  const { data, error } = await db.from("guide_auto_runs").select("run_key").eq("run_key", `rfid-weekly:${lastMon}`).maybeSingle();
  if (error) return null;
  return !!data;
}

/* ── 포털의 RFID 전송내역 화면 ──────────────────────────────── */

export async function screenOpen(): Promise<boolean> {
  const r = await runStep(STEP_RFID_LIST);
  return !!(r.ok || (Array.isArray(r.emptyKnown) && (r.emptyKnown as unknown[]).length > 0));
}

/**
 * RFID → 전송내역 → 요양요원-전송내역 화면이 열려 있게 합니다. 이미 열려 있으면 그대로 둡니다.
 * 메뉴 이동은 글자로 찾아 누르는 방식이라 포털 화면이 바뀌면 실패할 수 있습니다. 실패하면 false(사유는 기록에 남음).
 */
export async function ensureRfidScreen(log: (l: AutoLog) => void, allowNavigate = true): Promise<boolean> {
  if (await screenOpen()) return true;
  if (!allowNavigate) return false;
  log({ kind: "info", text: "RFID 전송내역 화면으로 이동합니다: RFID → 전송내역 → 요양요원-전송내역" });
  await dismissWarnings((l) => log({ kind: l.kind, text: l.text }));
  const logAdapter = (l: { kind: "info" | "ok" | "warn" | "error"; text: string }) => log({ kind: l.kind, text: l.text });
  if (!(await clickText("RFID", "first", logAdapter, { prefer: /menuBtn_/ }))) return false;
  await wait(1000);
  await dismissWarnings(logAdapter);
  // 펼침 메뉴가 있으면 그것을, 없으면 왼쪽 메뉴 트리를 더블클릭합니다.
  for (const label of ["전송내역", "요양요원-전송내역"]) {
    const items = await find(label);
    if (!items || !items.hits.length) {
      log({ kind: "warn", text: `메뉴에서 '${label}' 을(를) 찾지 못했습니다.` });
      continue;
    }
    const dropdown = items.hits.filter((h) => /popupmenuitem/.test(h.id));
    const tree = items.hits.find((h) => /leftMenu|grd_/.test(h.id)) ?? items.hits[0];
    if (dropdown.length) {
      const { nativeClick } = await import("./portal");
      await nativeClick(items.win, dropdown[0].x, dropdown[0].y);
    } else {
      await doubleClick(items.win, tree.x, tree.y);
    }
    await wait(1500);
    await dismissWarnings(logAdapter);
  }
  for (let i = 0; i < 12; i++) {
    await wait(800);
    await dismissWarnings(logAdapter);
    if (await screenOpen()) return true;
  }
  log({ kind: "error", text: "RFID 전송내역 화면이 열린 것을 확인하지 못했습니다. 화면을 직접 열어 두시면 다음 접속 때부터 이어서 합니다." });
  return false;
}

/* ── 한 건 실행 ─────────────────────────────────────────────── */

export type RunOutcome = { ok: boolean; summary: string; result?: SurveyResult };

/** 점검을 한 번 합니다(읽기 전용). RFID 화면이 열려 있어야 하고, 서버 기록은 부르는 쪽이 합니다. */
export async function runOne(p: Plan, saveDir: string, log: (l: AutoLog) => void): Promise<RunOutcome> {
  log({ kind: "info", text: `[자동 점검] ${p.label} (${p.kind === "rfid-weekly" ? "주간: 목욕 횟수까지" : "하루치: 목욕은 보지 않음"})` });
  const result = await surveyRfid(
    {
      referenceFile: APP_REFERENCE,
      from: p.from,
      to: p.to,
      saveDir,
      onlyOne: false,
      planOptions: { skipBath: p.kind === "rfid-daily" },
    },
    log
  );
  if (!result.rows) return { ok: true, summary: `${p.label}: 전송내역 0건(휴일이거나 아직 올라오지 않음)`, result };
  const summary = `${p.label}: 읽음 ${result.read} · 못 읽음 ${result.unreadable} · 고칠 줄 ${result.changeRows}` + (result.generated ? ` · 자동 배정 ${result.generated}` : "") + (result.stopped ? " · 중지됨" : "");
  return { ok: result.unreadable === 0 || result.read > 0, summary, result };
}

export { portalState };
