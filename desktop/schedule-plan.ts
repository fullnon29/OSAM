// 포털 「일정계획」 엑셀(방문 한 건이 한 줄)을 읽어 방문 일정으로 바꿉니다.
//
// 화면 없이 계산만 합니다(시험하기 쉽도록). 쓰는 곳:
//   - 평가 길잡이 앱 「내 일정」 게시(schedule-sync.ts)
//   - 수급자 기준표 자동 채우기(reftable.ts)
//
// 열은 제목 글자로 찾습니다(열을 끼워 넣어도 어긋나지 않게).
//   일자 · 시작시간 · 종료시간 · 수급자명 · 요양보호사명 · 종사자구분 · 가족여부 · 서비스구분 · 수가명
// 등급·금액(수가)·인정번호·생년월일은 읽지 않습니다(길잡이 앱에는 날짜·시간·이름만 보냅니다).

import { readWorkbook } from "./xlsx";

export type SchedVisit = {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM */
  start: string;
  end: string;
  elder: string;
  staff: string;
  /** 종사자구분 글자 그대로(예: "11.요양보호사 1급", "3.사회복지사") */
  staffType: string;
  family: boolean;
  /** 서비스구분 글자 그대로 */
  service: string;
  /** 수가명(예: "180분이상(방문요양)") — 계약시간 구간과 인지 표시를 읽는 데만 씁니다 */
  feeName: string;
};

const tidy = (s: string | undefined) => (s ?? "").replace(/\s+/g, "").trim();

/** 엑셀 날짜 일련번호·"2026-11-01 00:00:00"·"2026.11.01" 같은 글을 YYYY-MM-DD 로. 읽지 못하면 null. */
export function toIsoDate(raw: string): string | null {
  const t = (raw ?? "").trim();
  if (!t) return null;
  if (/^\d{5}(\.\d+)?$/.test(t)) {
    const ms = Date.UTC(1899, 11, 30) + Math.floor(Number(t)) * 86400000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const m = /^(\d{4})\D(\d{1,2})\D(\d{1,2})/.exec(t);
  if (!m) return null;
  return m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
}

/** "7:00"·"0700"·"07:00:00"·엑셀 시간(소수) → "07:00". 읽지 못하면 null. */
export function toHm(raw: string): string | null {
  const t = (raw ?? "").trim();
  if (!t) return null;
  if (/^0?\.\d+$|^1$|^0$/.test(t) && t.includes(".")) {
    const mins = Math.round(Number(t) * 24 * 60);
    return String(Math.floor(mins / 60) % 24).padStart(2, "0") + ":" + String(mins % 60).padStart(2, "0");
  }
  const m = /^(\d{1,2}):(\d{2})/.exec(t) ?? /^(\d{2})(\d{2})$/.exec(t);
  if (!m) return null;
  return m[1].padStart(2, "0") + ":" + m[2];
}

export type ScheduleRead = { visits: SchedVisit[]; problems: string[] };

export async function readSchedule(file: string): Promise<ScheduleRead> {
  const sheets = await readWorkbook(file);
  const problems: string[] = [];
  if (!sheets.length) return { visits: [], problems: ["시트가 없습니다: " + file] };

  let sheet = sheets[0];
  let headerRow = -1;
  for (const s of sheets) {
    const at = s.rows.findIndex((r) => r.some((c) => tidy(c) === "수급자명") && r.some((c) => tidy(c) === "요양보호사명"));
    if (at >= 0) {
      sheet = s;
      headerRow = at;
      break;
    }
  }
  if (headerRow < 0) {
    return { visits: [], problems: ["제목 줄을 찾지 못했습니다('수급자명'·'요양보호사명'이 같은 줄에 있어야 합니다)."] };
  }
  const header = sheet.rows[headerRow];
  const col = (label: string) => header.findIndex((c) => tidy(c) === label);
  const cDate = col("일자");
  const cStart = col("시작시간");
  const cEnd = col("종료시간");
  const cElder = col("수급자명");
  const cStaff = col("요양보호사명");
  const cType = col("종사자구분");
  const cFamily = col("가족여부");
  const cService = col("서비스구분");
  const cFee = col("수가명");
  for (const [label, c] of [["일자", cDate], ["시작시간", cStart], ["종료시간", cEnd]] as [string, number][]) {
    if (c < 0) problems.push("'" + label + "' 열이 없습니다.");
  }
  if (cDate < 0 || cStart < 0 || cEnd < 0) return { visits: [], problems };

  const visits: SchedVisit[] = [];
  let bad = 0;
  for (let r = headerRow + 1; r < sheet.rows.length; r++) {
    const row = sheet.rows[r];
    const elder = (row[cElder] ?? "").trim();
    const staff = (row[cStaff] ?? "").trim();
    if (!elder && !staff) continue;
    const date = toIsoDate(row[cDate] ?? "");
    const start = toHm(row[cStart] ?? "");
    const end = toHm(row[cEnd] ?? "");
    if (!date || !start || !end || !elder || !staff) {
      bad++;
      continue;
    }
    visits.push({
      date,
      start,
      end,
      elder,
      staff,
      staffType: cType >= 0 ? (row[cType] ?? "").trim() : "",
      family: cFamily >= 0 ? /^(y|예|가족)/i.test((row[cFamily] ?? "").trim()) : false,
      service: cService >= 0 ? (row[cService] ?? "").trim() : "방문요양",
      feeName: cFee >= 0 ? (row[cFee] ?? "").trim() : "",
    });
  }
  if (bad) problems.push("날짜·시간·이름을 읽지 못해 건너뛴 줄 " + bad + "건");
  return { visits, problems };
}

/** 사회복지사 방문은 길잡이 앱 일정(직원 방문)에서 뺍니다. 기존 PDF 일정표의 '★관리자방문' 처리와 같습니다. */
export const isSocialWorkerVisit = (v: SchedVisit) => /사회복지사/.test(v.staffType);

export type GuideVisit = {
  month: string;
  day: number;
  start_time: string;
  end_time: string;
  elder_name: string;
  staff_name: string;
  service: string;
  tags: string[];
};

/** 길잡이 앱에 게시할 모양으로 바꿉니다. 달(YYYY-MM)별로 묶어 돌려줍니다. */
export function toGuideVisits(visits: SchedVisit[]): Map<string, GuideVisit[]> {
  const byMonth = new Map<string, GuideVisit[]>();
  for (const v of visits) {
    if (isSocialWorkerVisit(v)) continue;
    const month = v.date.slice(0, 7);
    const tags: string[] = [];
    if (v.family) tags.push("가족");
    if (/인지/.test(v.feeName)) tags.push("인지");
    const list = byMonth.get(month) ?? [];
    list.push({
      month,
      day: Number(v.date.slice(8, 10)),
      start_time: v.start,
      end_time: v.end,
      elder_name: v.elder,
      staff_name: v.staff,
      service: v.service || "방문요양",
      tags,
    });
    byMonth.set(month, list);
  }
  return byMonth;
}

const WD = ["일", "월", "화", "수", "목", "금", "토"];
const WD_ORDER = ["월", "화", "수", "목", "금", "토", "일"];

export type PersonPattern = {
  elder: string;
  staff: string;
  /** "0800 ~ 1100" (가장 자주 나온 시작·종료) */
  visit: string;
  /** "월/화/수/목/금" */
  days: string;
  /** 수가명의 "N분이상" 중 가장 자주 나온 값 */
  contractMin: number | null;
  family: boolean;
  cognitive: boolean;
  count: number;
};

/** 어르신·요양보호사별 방문 패턴(방문시간·요일·계약시간 구간·가족/인지 표시). 기준표 자동 채우기에 씁니다. */
export function personPatterns(visits: SchedVisit[]): PersonPattern[] {
  const groups = new Map<string, SchedVisit[]>();
  for (const v of visits) {
    if (isSocialWorkerVisit(v)) continue;
    const key = v.elder + "\u0000" + v.staff;
    const g = groups.get(key) ?? [];
    g.push(v);
    groups.set(key, g);
  }
  const mode = <T,>(xs: T[]): T | null => {
    const c = new Map<T, number>();
    for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
    let best: T | null = null;
    let n = 0;
    for (const [k, v] of c) if (v > n) { best = k; n = v; }
    return best;
  };
  const out: PersonPattern[] = [];
  for (const [key, g] of groups) {
    const [elder, staff] = key.split("\u0000");
    const win = mode(g.map((v) => v.start.replace(":", "") + " ~ " + v.end.replace(":", ""))) ?? "";
    const days = new Set(g.map((v) => WD[new Date(v.date + "T00:00:00Z").getUTCDay()]));
    const tiers = g
      .map((v) => /(\d+)\s*분\s*이상/.exec(v.feeName))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => Number(m[1]));
    out.push({
      elder,
      staff,
      visit: win,
      days: WD_ORDER.filter((d) => days.has(d)).join("/"),
      contractMin: mode(tiers),
      family: g.filter((v) => v.family).length > g.length / 2,
      cognitive: g.some((v) => /인지/.test(v.feeName)),
      count: g.length,
    });
  }
  return out;
}
