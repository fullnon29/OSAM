// 포털 「일정계획」을 받아 평가 길잡이 앱 「내 일정」으로 게시합니다.
//
//   1) 포털에서 기타 → 엑셀 다운로드 → 일정계획 → 조회 → 엑셀 다운로드  (로그인은 사람이 해 둡니다)
//   2) 받은 엑셀을 읽어 날짜·시간·어르신·방문직원만 추립니다(등급·금액은 보내지 않습니다)
//   3) 같은 달 일정을 새로 바꿔 넣습니다(관리자 웹의 「일정표 올리기」와 같은 표에 같은 모양으로)
//
// 포털 화면 조작은 화면에 적힌 글자를 찾아 사람처럼 눌러서 합니다. 화면이 바뀌어 못 찾으면
// 무엇을 찾았고 무엇이 없었는지 기록에 그대로 남깁니다.

import type { SupabaseClient } from "@supabase/supabase-js";
import { appendFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { app, shell } from "electron";
import { nativeClick, portalWindows, runStep, runStepInWindow, wait, waitForDownload } from "./portal";
import { stepConfirmWarning } from "./portal-steps";
import { readSchedule, toGuideVisits, type GuideVisit } from "./schedule-plan";
import { appendPastChanges, changeLine, diffVisits, type VisitRow } from "./schedule-diff";

export type SyncLog = { kind: "info" | "ok" | "warn" | "error"; text: string };

/** 기록 파일: %APPDATA%\osam-desktop\schedule-log.txt */
export function scheduleLogFile(): string {
  return path.join(app.getPath("userData"), "schedule-log.txt");
}

export function makeLogger(sink?: (l: SyncLog) => void): (l: SyncLog) => void {
  return (l) => {
    try {
      appendFileSync(scheduleLogFile(), `[${new Date().toISOString()}] [${l.kind}] ${l.text}\n`, "utf8");
    } catch {
      /* 기록을 못 남겨도 일은 계속합니다 */
    }
    sink?.(l);
  };
}

/* ── 포털 화면에서 글자로 찾기 ─────────────────────────────── */

type Hit = { x: number; y: number; w: number; h: number; id: string; tag: string };

/** 화면에서 글자가 정확히 text 인 보이는 칸들의 자리를 찾는 스크립트 */
function stepFindText(text: string): string {
  return `(() => { try {
    const want = ${JSON.stringify(text)}.replace(/\\s/g, "");
    const hits = [];
    document.querySelectorAll("*").forEach((el) => {
      const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join("");
      const label = (own || el.getAttribute("title") || "").replace(/\\s/g, "");
      if (label !== want) return;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") return;
      if (r.bottom < 0 || r.right < 0 || r.top > window.innerHeight || r.left > window.innerWidth) return;
      hits.push({ x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, id: el.id || "", tag: el.tagName });
    });
    return JSON.stringify({ ok: hits.length > 0, hits: hits, url: location.href.slice(0, 80), title: document.title, vw: window.innerWidth });
  } catch (e) { return JSON.stringify({ ok: false, reason: String(e && e.message || e) }); } })()`;
}

export async function find(text: string): Promise<{ hits: Hit[]; win: Electron.BrowserWindow } | null> {
  const r = await runStepInWindow(stepFindText(text));
  if (!r || !r.res.ok) return null;
  return { hits: (r.res.hits as Hit[]) ?? [], win: r.win };
}

/**
 * 글자로 찾은 칸을 누릅니다. 같은 글자가 여러 곳에 있을 때(메뉴·탭·단추·아래쪽 창 탭 …)
 * prefer 에 맞는 id 를 우선하고 avoid 에 맞는 id 는 뺍니다.
 */
export async function clickText(
  text: string,
  pick: "first" | "last",
  log: (l: SyncLog) => void,
  opt: { prefer?: RegExp; avoid?: RegExp } = {}
): Promise<boolean> {
  const f = await find(text);
  if (!f) {
    log({ kind: "warn", text: `화면에서 '${text}' 를 찾지 못했습니다.` });
    return false;
  }
  let hits = f.hits;
  if (opt.avoid) {
    const kept = hits.filter((h) => !opt.avoid!.test(h.id));
    if (kept.length) hits = kept;
  }
  if (opt.prefer) {
    const pref = hits.filter((h) => opt.prefer!.test(h.id));
    if (pref.length) hits = pref;
  }
  const h = pick === "first" ? hits[0] : hits[hits.length - 1];
  log({ kind: "info", text: `'${text}' 누름 (후보 ${f.hits.length}개, 자리 ${Math.round(h.x)},${Math.round(h.y)} ${h.id ? "id=" + h.id.slice(-40) : h.tag})` });
  await nativeClick(f.win, h.x, h.y);
  return true;
}

/** 창 안의 좌표에 더블클릭을 보냅니다. */
export async function doubleClick(win: Electron.BrowserWindow, x: number, y: number): Promise<void> {
  const wc = win.webContents;
  const at = { x: Math.round(x), y: Math.round(y) };
  wc.focus();
  wc.sendInputEvent({ type: "mouseMove", ...at });
  await wait(60);
  for (const clickCount of [1, 2]) {
    wc.sendInputEvent({ type: "mouseDown", ...at, button: "left", clickCount });
    await wait(40);
    wc.sendInputEvent({ type: "mouseUp", ...at, button: "left", clickCount });
    await wait(60);
  }
}

/**
 * 포털이 띄우는 '통합정보시스템 경고문구' 같은 안내창을 닫습니다.
 * 이 창이 떠 있으면 뒤의 화면이 눌리지 않아 자동 진행이 멈춥니다. 화면 위쪽(화면 전체 닫기)의 '닫기'를
 * 잘못 누르지 않도록, 안내창 제목에 가장 가까운 '닫기'만 누릅니다.
 */
export async function dismissWarnings(log: (l: SyncLog) => void): Promise<number> {
  let n = 0;
  for (let i = 0; i < 4; i++) {
    const title = await find("통합정보시스템 경고문구");
    const closes = await find("닫기");
    if (!closes) break;
    let h: Hit | undefined;
    if (title) {
      const t = title.hits[0];
      h = closes.hits.reduce((best, c) =>
        Math.hypot(c.x - t.x, c.y - t.y) < Math.hypot(best.x - t.x, best.y - t.y) ? c : best
      );
    } else if (closes.hits.length >= 2) {
      // 제목을 못 찾아도 '닫기'가 둘 이상이면 안내창이 떠 있는 것으로 보고 가장 아래쪽(안내창) 것을 누릅니다.
      h = closes.hits.reduce((a, c) => (c.y > a.y ? c : a));
    }
    if (!h) break;
    log({ kind: "info", text: `안내창을 닫습니다(자리 ${Math.round(h.x)},${Math.round(h.y)}).` });
    await nativeClick(closes.win, h.x, h.y);
    await wait(800);
    n++;
  }
  return n;
}

/** 포털 창이 열려 있고 로그인된 업무 화면이 있는지 대충 살핍니다. */
export async function portalState(): Promise<"nowindow" | "login" | "ready"> {
  if (!portalWindows().length) return "nowindow";
  // 업무 화면에는 '조회' 단추나 '기타' 메뉴가 있습니다. 로그인 화면에는 없고 '로그인' 글자가 있습니다.
  if ((await find("기타")) || (await find("조회"))) return "ready";
  return "login";
}

/**
 * 포털에서 일정계획 엑셀을 받습니다. 성공하면 저장된 파일 경로를 돌려줍니다.
 * 로그인이 안 돼 있으면 null(사유는 기록에 남습니다).
 */
/**
 * 엑셀 다운로드를 누르면 뜨는 「개인정보다운로드경고」에서 다운로드 사유를 고르고 확인을 누릅니다.
 * 창이 없으면(사유 칸을 못 찾으면) 아무것도 하지 않습니다.
 * 원하는 사유가 목록에 없으면 목록의 첫 사유('선택' 다음 것)를 고르고 무엇을 골랐는지 기록에 남깁니다.
 */
async function answerDownloadReason(reason: string, log: (l: SyncLog) => void): Promise<boolean> {
  let res = await runStep(stepConfirmWarning(reason || "내부"));
  const options = Array.isArray(res.options) ? (res.options as string[]) : [];
  if (!res.ok && options.length) {
    const first = options.find((o) => o.trim() && !/선택/.test(o));
    log({ kind: "warn", text: `사유 '${reason}' 가 목록에 없어 '${first ?? "?"}' 로 고릅니다. 목록: ${options.join(" / ")}` });
    if (first) res = await runStep(stepConfirmWarning(first));
  }
  if (res.ok) {
    log({ kind: "info", text: `다운로드 사유를 '${String(res.recordedAs ?? reason)}' 로 고르고 확인을 눌렀습니다.` });
    return true;
  }
  return false;
}

export async function downloadScheduleFromPortal(
  log: (l: SyncLog) => void,
  reason = "내부 업무처리"
): Promise<{ file: string | null; needLogin?: boolean }> {
  const state = await portalState();
  if (state === "nowindow") {
    log({ kind: "warn", text: "포털 창이 열려 있지 않습니다. 「포털 열기」로 열고 로그인해 주십시오." });
    return { file: null, needLogin: true };
  }
  if (state === "login") {
    log({ kind: "warn", text: "포털에 로그인되어 있지 않은 것 같습니다(업무 메뉴를 찾지 못함). 로그인한 뒤 다시 시도합니다." });
    return { file: null, needLogin: true };
  }

  // 이미 일정계획 탭이 열려 있으면 메뉴 이동을 건너뜁니다. 탭 줄(위쪽)에 있는 '일정계획' 이어야 합니다.
  const tabNow = await find("일정계획");
  if (!tabNow) {
    log({ kind: "info", text: "메뉴로 이동합니다: 기타 → 엑셀 다운로드" });
    if (!(await clickText("기타", "first", log, { prefer: /menuBtn_/ }))) return { file: null };
    await wait(1000);
    // '기타' 아래로 펼쳐진 메뉴 항목(popupmenuitem)을 우선 누릅니다. 왼쪽 메뉴 트리에도 같은 글자가 있어 id 로 가립니다.
    const items = await find("엑셀 다운로드");
    const dropdown = items?.hits.filter((h) => /popupmenuitem/.test(h.id)) ?? [];
    if (items && dropdown.length) {
      log({ kind: "info", text: `'엑셀 다운로드' 메뉴 항목 누름 (후보 ${items.hits.length}개 중 펼침 메뉴, 자리 ${Math.round(dropdown[0].x)},${Math.round(dropdown[0].y)})` });
      await nativeClick(items.win, dropdown[0].x, dropdown[0].y);
    } else if (items) {
      // 펼침 메뉴가 보이지 않으면 왼쪽 메뉴 트리의 항목을 두 번 눌러 엽니다(트리는 더블클릭으로 열리는 화면이 많습니다).
      const tree = items.hits.find((h) => /leftMenu|grd_/.test(h.id)) ?? items.hits[0];
      log({ kind: "info", text: `펼침 메뉴가 없어 왼쪽 메뉴에서 '엑셀 다운로드'를 더블클릭합니다(자리 ${Math.round(tree.x)},${Math.round(tree.y)}).` });
      await doubleClick(items.win, tree.x, tree.y);
    } else {
      log({ kind: "error", text: "'엑셀 다운로드' 메뉴를 찾지 못했습니다." });
      return { file: null };
    }
    // 화면이 열려 '일정계획' 탭이 보일 때까지 기다립니다(안내창이 뜨면 닫으면서).
    let shown = false;
    for (let i = 0; i < 10 && !shown; i++) {
      await wait(800);
      await dismissWarnings(log);
      shown = !!(await find("일정계획"));
    }
    if (!shown) log({ kind: "warn", text: "엑셀 다운로드 화면이 열린 것을 확인하지 못했습니다." });
  }
  await dismissWarnings(log);

  if (!(await clickText("일정계획", "first", log, { prefer: /tabbutton/ }))) {
    log({ kind: "error", text: "'일정계획' 탭을 찾지 못했습니다." });
    return { file: null };
  }
  await wait(1500);
  await dismissWarnings(log);

  // 조회를 먼저 눌러 자료를 채웁니다(비어 있는 채로 내려받지 않게).
  if (await clickText("조회", "first", log, { prefer: /btn_search/ })) {
    await wait(5000);
  } else {
    log({ kind: "warn", text: "'조회' 단추를 찾지 못해 그대로 내려받기를 시도합니다." });
  }
  await dismissWarnings(log);

  const pending = waitForDownload(90000);
  // 화면 위쪽의 '엑셀 다운로드' 단추. 같은 글자가 화면 아래쪽 창 탭(_mdi…tabbutton)·메뉴에도 있어 id 로 가립니다.
  if (!(await clickText("엑셀 다운로드", "last", log, { prefer: /\.btn_|btn_.*excel|excel.*btn_/i, avoid: /tabbutton|popupmenuitem|_mdi/ }))) {
    log({ kind: "error", text: "'엑셀 다운로드' 단추를 찾지 못했습니다." });
    return { file: null };
  }
  // 개인정보 경고창(다운로드 사유 선택)이 뜨면 답합니다. 안 뜨면 그대로 받아집니다.
  let answered = false;
  for (let i = 0; i < 5 && !answered; i++) {
    await wait(1200);
    answered = await answerDownloadReason(reason, log);
    await dismissWarnings(log);
  }
  const file = await pending;
  if (!file) {
    log({ kind: "error", text: "엑셀 다운로드를 눌렀지만 90초 안에 파일이 오지 않았습니다. 포털에 알림창이 떠 있는지 확인해 주십시오." });
    return { file: null };
  }
  log({ kind: "ok", text: "일정계획을 받았습니다: " + file });
  return { file };
}

/* ── 게시 ──────────────────────────────────────────────────── */

const normName = (s: string) => s.replace(/\s/g, "");

export type PublishPreview = {
  month: string;
  visits: number;
  staffNames: number;
  matched: number;
  unmatched: string[];
  existingVisits: number;
};

async function staffIndex(db: SupabaseClient): Promise<Map<string, string | null>> {
  // 관리자 웹 「일정표 올리기」와 같은 대상: 재직 중인 직원·사회복지사. 같은 이름이 여럿이면 맞추지 않습니다(null).
  const { data, error } = await db
    .from("profiles")
    .select("id, name")
    .in("role", ["employee", "social_worker"])
    .eq("is_active", true);
  if (error) throw new Error("직원 목록을 읽지 못했습니다: " + error.message);
  const byName = new Map<string, string | null>();
  for (const p of data ?? []) {
    const k = normName(String(p.name ?? ""));
    if (!k) continue;
    byName.set(k, byName.has(k) ? null : (p.id as string));
  }
  return byName;
}

/** 게시하기 전에 무엇이 올라갈지 봅니다. DB 에는 아무것도 쓰지 않습니다. */
export async function previewSchedule(db: SupabaseClient, file: string): Promise<{ months: PublishPreview[]; problems: string[] }> {
  const { visits, problems } = await readSchedule(file);
  const staff = await staffIndex(db);
  const months: PublishPreview[] = [];
  for (const [month, list] of toGuideVisits(visits)) {
    const names = [...new Set(list.map((v) => v.staff_name))];
    const unmatched = names.filter((n) => !staff.get(normName(n)));
    const { count } = await db
      .from("guide_schedule_visits")
      .select("id", { count: "exact", head: true })
      .eq("month", month);
    months.push({ month, visits: list.length, staffNames: names.length, matched: names.length - unmatched.length, unmatched, existingVisits: count ?? 0 });
  }
  return { months, problems };
}

export type PublishResult = {
  ok: boolean;
  month?: string;
  saved?: number;
  matched?: number;
  error?: string;
  /** 올라가 있던 일정과 달라진 방문 수 / 그중 받은 날 이전(지난 일정) */
  changed?: number;
  pastChanged?: number;
};

export type PublishOpts = {
  /** 받은 날. 이보다 앞선 날짜의 변동이 「지난 일정 변동」입니다. 기본은 오늘. */
  receivedAt?: Date;
  /** 지난 일정 변동을 쌓아 둘 엑셀 경로. 없으면 쌓지 않습니다. */
  accumFile?: string;
};

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const stampOf = (d: Date) => `${ymd(d)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** 지금 올라가 있는 달의 방문을 모두 읽습니다(1000건씩). */
async function loadExistingVisits(db: SupabaseClient, month: string): Promise<VisitRow[]> {
  const out: VisitRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from("guide_schedule_visits")
      .select("day, start_time, end_time, elder_name, staff_name, service, tags")
      .eq("month", month)
      .order("id")
      .range(from, from + 999);
    if (error) throw new Error("올라가 있는 일정을 읽지 못했습니다: " + error.message);
    for (const r of data ?? []) {
      out.push({
        day: Number(r.day),
        start_time: String(r.start_time ?? ""),
        end_time: String(r.end_time ?? ""),
        elder_name: String(r.elder_name ?? ""),
        staff_name: String(r.staff_name ?? ""),
        service: String(r.service ?? ""),
        tags: Array.isArray(r.tags) ? (r.tags as string[]) : [],
      });
    }
    if (!data || data.length < 1000) break;
  }
  return out;
}

/**
 * 같은 달 일정을 새로 바꿔 넣습니다.
 * 안전장치: 새 일정이 올라가 있던 것의 절반도 안 되면(포털에서 일부만 받은 경우) 지우지 않고 멈춥니다.
 */
export async function publishSchedule(
  db: SupabaseClient,
  file: string,
  log: (l: SyncLog) => void,
  fileName?: string,
  opts: PublishOpts = {}
): Promise<PublishResult> {
  const { visits, problems } = await readSchedule(file);
  for (const p of problems) log({ kind: "warn", text: p });
  const byMonth = toGuideVisits(visits);
  if (!byMonth.size) {
    const error = "게시할 방문 일정이 없습니다(파일에서 읽은 줄 " + visits.length + "건).";
    log({ kind: "error", text: error });
    return { ok: false, error };
  }
  // 가장 많은 달 하나를 게시합니다(일정계획은 한 달 단위로 받습니다).
  const [month, list] = [...byMonth.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  if (byMonth.size > 1) log({ kind: "warn", text: "여러 달이 섞여 있어 가장 많은 " + month + " 만 게시합니다." });

  const staff = await staffIndex(db);
  const { count: existing } = await db
    .from("guide_schedule_visits")
    .select("id", { count: "exact", head: true })
    .eq("month", month);
  if ((existing ?? 0) > 0 && list.length < (existing ?? 0) * 0.5) {
    const error = `새 일정(${list.length}건)이 지금 올라가 있는 ${month} 일정(${existing}건)의 절반도 안 되어 바꾸지 않았습니다. 포털에서 일부만 받은 것은 아닌지 확인해 주십시오.`;
    log({ kind: "error", text: error });
    return { ok: false, month, error };
  }

  const rows = list.map((v: GuideVisit) => ({
    month: v.month,
    day: v.day,
    start_time: v.start_time,
    end_time: v.end_time,
    elder_name: v.elder_name,
    staff_name: v.staff_name,
    employee_id: staff.get(normName(v.staff_name)) ?? null,
    service: v.service,
    tags: v.tags,
  }));

  // 지우기 전에 지금 올라가 있는 일정을 읽어 둡니다(무엇이 달라졌는지 견주려고). 못 읽어도 게시는 계속합니다.
  let before: VisitRow[] | null = null;
  try {
    before = await loadExistingVisits(db, month);
  } catch (err) {
    log({ kind: "warn", text: (err instanceof Error ? err.message : String(err)) + " — 변동 비교는 건너뜁니다." });
  }

  // 같은 달 일정표는 지우고(방문도 함께 지워짐) 새로 넣는다 — 관리자 웹과 같은 방식
  const del = await db.from("guide_schedules").delete().eq("month", month);
  if (del.error) {
    const error = "기존 일정을 지우지 못했습니다: " + del.error.message;
    log({ kind: "error", text: error });
    return { ok: false, month, error };
  }
  const ins = await db
    .from("guide_schedules")
    .insert({ month, file_name: (fileName ?? path.basename(file)).slice(0, 200), page_count: null, uploaded_by: null })
    .select("id")
    .single();
  if (ins.error || !ins.data) {
    const error = "일정표를 만들지 못했습니다: " + (ins.error?.message ?? "알 수 없음");
    log({ kind: "error", text: error });
    return { ok: false, month, error };
  }
  for (let i = 0; i < rows.length; i += 500) {
    const e = await db
      .from("guide_schedule_visits")
      .insert(rows.slice(i, i + 500).map((r) => ({ ...r, schedule_id: ins.data!.id })));
    if (e.error) {
      await db.from("guide_schedules").delete().eq("id", ins.data.id);
      const error = "방문 일정을 저장하지 못했습니다: " + e.error.message;
      log({ kind: "error", text: error });
      return { ok: false, month, error };
    }
  }
  const matched = rows.filter((r) => r.employee_id).length;
  log({ kind: "ok", text: `${month} 일정 ${rows.length}건을 게시했습니다(직원에 연결된 것 ${matched}건).` });

  // 변동 기록: 바뀐 방문마다 한 줄씩 남기고, 받은 날 이전 날짜의 변동은 누적 엑셀에도 쌓습니다.
  let changed: number | undefined;
  let pastChanged: number | undefined;
  if (before) {
    const received = opts.receivedAt ?? new Date();
    const today = ymd(received);
    const now: VisitRow[] = list.map((v) => ({
      day: v.day, start_time: v.start_time, end_time: v.end_time, elder_name: v.elder_name,
      staff_name: v.staff_name, service: v.service, tags: v.tags,
    }));
    try {
      const changes = before.length ? diffVisits(month, before, now, today) : [];
      changed = changes.length;
      pastChanged = changes.filter((c) => c.past).length;
      if (!before.length) {
        log({ kind: "info", text: `[변동] ${month} 은(는) 처음 올리는 달이라 견줄 이전 일정이 없습니다.` });
      } else if (!changes.length) {
        log({ kind: "info", text: `[변동] ${month} 이전과 달라진 방문이 없습니다(${before.length}건 → ${rows.length}건).` });
      } else {
        log({ kind: "info", text: `[변동] ${month} 이전 ${before.length}건 → ${rows.length}건, 달라진 방문 ${changes.length}건(받은 날 ${today} 이전 날짜 ${pastChanged}건)` });
        for (const c of changes) {
          log({ kind: c.past ? "warn" : "info", text: `[변동${c.past ? "·지난일정" : ""}] ${changeLine(c)}` });
        }
      }
      if (opts.accumFile) {
        const note = !before.length ? "처음 올린 달(비교 없음)" : "";
        const r = await appendPastChanges(opts.accumFile, {
          stamp: stampOf(received), month, today, fileName: (fileName ?? path.basename(file)),
          oldCount: before.length, newCount: rows.length, changes, note,
        });
        if (pastChanged) log({ kind: "warn", text: `[지난일정] 지난 일정 변동 ${r.pastCount}건을 누적 엑셀에 기록했습니다: ${r.saved}` });
        else log({ kind: "info", text: `[지난일정] 지난 일정 변동은 없습니다(연동 기록만 누적 엑셀에 한 줄 추가): ${r.saved}` });
        if (r.saved !== opts.accumFile) log({ kind: "warn", text: "누적 엑셀이 열려 있어 임시 이름으로 저장했습니다. 엑셀을 닫은 뒤 두 파일을 합쳐 주십시오." });
      }
    } catch (err) {
      log({ kind: "warn", text: "변동 기록을 남기지 못했습니다: " + (err instanceof Error ? err.message : String(err)) });
    }
  }
  return { ok: true, month, saved: rows.length, matched, changed, pastChanged };
}

/** 폴더에서 가장 최근에 받은 일정계획 엑셀(원하는 달이 있으면 그 달 우선). */
export function latestScheduleFile(dirs: string[], ym?: string): string | null {
  const hits: { p: string; mt: number }[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (f.startsWith("~$") || !f.startsWith("일정계획") || !f.endsWith(".xlsx")) continue;
      if (ym && !f.includes(ym)) continue;
      const full = path.join(dir, f);
      hits.push({ p: full, mt: statSync(full).mtimeMs });
    }
  }
  hits.sort((a, b) => b.mt - a.mt);
  return hits[0]?.p ?? null;
}

/**
 * 일정계획 엑셀을 최신 keep 개만 남기고 나머지는 휴지통으로 보냅니다(되살릴 수 있게 영구 삭제하지 않습니다).
 * 「일정계획」으로 시작하는 .xlsx 만 다룹니다. 누적 엑셀 등 다른 파일은 건드리지 않습니다.
 */
export async function pruneScheduleFiles(dir: string, keep: number, log: (l: SyncLog) => void, protectFile?: string): Promise<number> {
  return pruneFiles(dir, keep, log, { prefix: "일정계획", exts: [".xlsx"], protect: protectFile, label: "일정계획" });
}

/** 폴더에서 이름이 prefix 로 시작하고 확장자가 exts 인 파일을 최신 keep 개만 남기고 휴지통으로 보냅니다. */
export async function pruneFiles(
  dir: string,
  keep: number,
  log: (l: SyncLog) => void,
  o: { prefix: string; exts: string[]; protect?: string; label: string }
): Promise<number> {
  const protectFile = o.protect;
  if (!existsSync(dir)) return 0;
  const files = readdirSync(dir)
    .filter((f) => f.startsWith(o.prefix) && o.exts.some((e) => f.toLowerCase().endsWith(e)) && !f.startsWith("~$"))
    .map((f) => ({ f, p: path.join(dir, f), mt: statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mt - a.mt);
  let n = 0;
  for (const old of files.slice(keep)) {
    if (protectFile && path.resolve(protectFile) === path.resolve(old.p)) continue; // 지금 쓰는 파일은 지우지 않습니다
    try {
      await shell.trashItem(old.p);
      log({ kind: "info", text: `[정리] 오래된 ${o.label} 파일을 휴지통으로 보냈습니다: ${old.f}` });
      n++;
    } catch (err) {
      log({ kind: "warn", text: `[정리] ${old.f} 를 정리하지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
    }
  }
  return n;
}

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}
