// 일정계획을 새로 올릴 때, 올라가 있던 일정과 무엇이 달라졌는지 가려냅니다.
//
//   - 변경: 같은 날 같은 어르신의 방문이 바뀜(직원·시간·서비스·표시)
//   - 추가 / 삭제: 한쪽에만 있는 방문
//   - 지난 일정 변동: 받은 날(기준일)보다 앞선 날짜의 변동. 이미 지나간 날의 일정이 고쳐졌다는 뜻이라
//     따로 엑셀(누적 파일)에 쌓아 둡니다.
//
// 화면·DB 없이 계산만 합니다(시험하기 쉽도록). 엑셀 쓰기는 xlsx.ts 를 씁니다.

import { existsSync } from "node:fs";
import { readWorkbook, writeWorkbook, type Cell } from "./xlsx";

export type VisitRow = {
  day: number;
  start_time: string;
  end_time: string;
  elder_name: string;
  staff_name: string;
  service: string;
  tags: string[];
};

export type Change = {
  kind: "변경" | "추가" | "삭제";
  /** YYYY-MM-DD */
  date: string;
  elder: string;
  before?: VisitRow;
  after?: VisitRow;
  /** 받은 날보다 앞선 날짜인가 */
  past: boolean;
  /** 무엇이 어떻게 바뀌었는지 한 줄 설명 */
  detail: string;
};

const WD = ["일", "월", "화", "수", "목", "금", "토"];
const hm = (s: string) => String(s ?? "").slice(0, 5);
const nm = (s: string) => String(s ?? "").replace(/\s/g, "");
const tagText = (v: VisitRow) => [...(v.tags ?? [])].sort().join(",");
const timeText = (v: VisitRow) => `${hm(v.start_time)}~${hm(v.end_time)}`;

const keyOf = (v: VisitRow) =>
  [v.day, nm(v.elder_name), nm(v.staff_name), hm(v.start_time), hm(v.end_time), nm(v.service), tagText(v)].join("|");

const dateOf = (month: string, day: number) => `${month}-${String(day).padStart(2, "0")}`;

function weekday(date: string): string {
  return WD[new Date(date + "T00:00:00Z").getUTCDay()];
}

/** "11/05(목)" */
export function shortDate(date: string): string {
  return `${date.slice(5, 7)}/${date.slice(8, 10)}(${weekday(date)})`;
}

function differences(a: VisitRow, b: VisitRow): string {
  const parts: string[] = [];
  if (nm(a.staff_name) !== nm(b.staff_name)) parts.push(`직원 ${a.staff_name}→${b.staff_name}`);
  if (timeText(a) !== timeText(b)) parts.push(`시간 ${timeText(a)}→${timeText(b)}`);
  if (nm(a.service) !== nm(b.service)) parts.push(`서비스 ${a.service}→${b.service}`);
  if (tagText(a) !== tagText(b)) parts.push(`표시 ${tagText(a) || "없음"}→${tagText(b) || "없음"}`);
  return parts.join(" · ");
}

/**
 * 올라가 있던 일정(oldRows)과 새 일정(newRows)을 견줍니다. today 는 받은 날(YYYY-MM-DD).
 * 같은 방문이 두 번 있어도(같은 날 같은 어르신 같은 시간) 개수까지 맞춰 견줍니다.
 */
export function diffVisits(month: string, oldRows: VisitRow[], newRows: VisitRow[], today: string): Change[] {
  // 양쪽에 똑같이 있는 것은 서로 지웁니다.
  const pool = new Map<string, VisitRow[]>();
  for (const v of oldRows) {
    const k = keyOf(v);
    const l = pool.get(k) ?? [];
    l.push(v);
    pool.set(k, l);
  }
  const added: VisitRow[] = [];
  for (const v of newRows) {
    const l = pool.get(keyOf(v));
    if (l && l.length) l.pop();
    else added.push(v);
  }
  const removed: VisitRow[] = [];
  for (const l of pool.values()) removed.push(...l);

  const out: Change[] = [];
  const mk = (kind: Change["kind"], v: VisitRow, before?: VisitRow, after?: VisitRow, detail = ""): Change => {
    const date = dateOf(month, v.day);
    return { kind, date, elder: v.elder_name, before, after, past: date < today, detail };
  };

  // 1단계: 같은 날·같은 어르신·같은 직원 → 시간 등이 바뀐 것. 2단계: 같은 날·같은 어르신 → 직원이 바뀐 것.
  const stages: ((a: VisitRow, b: VisitRow) => boolean)[] = [
    (a, b) => a.day === b.day && nm(a.elder_name) === nm(b.elder_name) && nm(a.staff_name) === nm(b.staff_name),
    (a, b) => a.day === b.day && nm(a.elder_name) === nm(b.elder_name),
  ];
  for (const same of stages) {
    for (let i = removed.length - 1; i >= 0; i--) {
      const j = added.findIndex((b) => same(removed[i], b));
      if (j < 0) continue;
      const [a, b] = [removed[i], added[j]];
      out.push(mk("변경", b, a, b, differences(a, b)));
      removed.splice(i, 1);
      added.splice(j, 1);
    }
  }
  for (const v of removed) out.push(mk("삭제", v, v, undefined, `${v.staff_name} ${timeText(v)} 방문이 없어짐`));
  for (const v of added) out.push(mk("추가", v, undefined, v, `${v.staff_name} ${timeText(v)} 방문이 생김`));

  out.sort((a, b) => a.date.localeCompare(b.date) || a.elder.localeCompare(b.elder));
  return out;
}

/** 기록 한 줄: "11/05(목) 김영희 · 변경 · 직원 A→B" */
export function changeLine(c: Change): string {
  return `${shortDate(c.date)} ${c.elder} · ${c.kind} · ${c.detail}`;
}

/* ── 지난 일정 변동 누적 엑셀 ─────────────────────────────────── */

const SHEET_ALL = "지난일정 변동";
const SHEET_RUN = "연동 기록";
const HEAD_ALL = ["기록일시", "연동 파일", "구분", "일자", "요일", "수급자", "변경 전 직원", "변경 전 시간", "변경 후 직원", "변경 후 시간", "변경 내용"];
const HEAD_RUN = ["기록일시", "달", "받은 날(기준일)", "연동 파일", "이전 건수", "새 건수", "변동 합계", "지난 일정 변동", "비고"];

export type RunInfo = {
  /** 기록 시각 표시용 "2026-11-12 13:47" */
  stamp: string;
  month: string;
  today: string;
  fileName: string;
  oldCount: number;
  newCount: number;
  changes: Change[];
  note?: string;
};

async function readOld(file: string): Promise<{ all: string[][]; run: string[][] }> {
  if (!existsSync(file)) return { all: [], run: [] };
  const sheets = await readWorkbook(file);
  const body = (name: string) => (sheets.find((s) => s.name === name)?.rows ?? []).slice(1).filter((r) => r.some((c) => c));
  return { all: body(SHEET_ALL), run: body(SHEET_RUN) };
}

/**
 * 누적 엑셀에 이번 연동을 덧붙입니다. 지난 일정 변동이 있으면 「지난일정 변동」 시트에 줄이 쌓이고,
 * 「연동 기록」 시트에는 연동할 때마다 한 줄이 쌓입니다. 기존 줄은 그대로 둡니다.
 * 엑셀이 열려 있어 저장하지 못하면 임시 이름으로 저장하고 그 경로를 돌려줍니다.
 */
export async function appendPastChanges(file: string, run: RunInfo): Promise<{ saved: string; pastCount: number }> {
  const old = await readOld(file);
  const past = run.changes.filter((c) => c.past);
  const all: Cell[][] = [HEAD_ALL, ...old.all];
  for (const c of past) {
    all.push([
      run.stamp,
      run.fileName,
      c.kind,
      c.date,
      weekday(c.date),
      c.elder,
      c.before?.staff_name ?? "",
      c.before ? timeText(c.before) : "",
      c.after?.staff_name ?? "",
      c.after ? timeText(c.after) : "",
      c.detail,
    ]);
  }
  const runs: Cell[][] = [
    HEAD_RUN,
    ...old.run,
    [run.stamp, run.month, run.today, run.fileName, run.oldCount, run.newCount, run.changes.length, past.length, run.note ?? ""],
  ];
  const sheets = [
    { name: SHEET_ALL, rows: all, widths: [17, 30, 7, 12, 6, 12, 14, 14, 14, 14, 44] },
    { name: SHEET_RUN, rows: runs, widths: [17, 9, 15, 30, 9, 9, 9, 13, 30] },
  ];
  try {
    await writeWorkbook(file, sheets);
    return { saved: file, pastCount: past.length };
  } catch (err) {
    // 엑셀로 열어 둔 파일은 덮어쓸 수 없습니다. 내용을 잃지 않도록 옆에 임시 이름으로 저장합니다.
    const alt = file.replace(/\.xlsx$/i, `_임시${run.stamp.replace(/\D/g, "").slice(0, 12)}.xlsx`);
    await writeWorkbook(alt, sheets);
    void err;
    return { saved: alt, pastCount: past.length };
  }
}
