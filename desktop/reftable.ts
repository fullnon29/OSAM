// 수급자 기준표 — 앱 안에 두는 표 하나.
//
// 전에는 표가 둘이었습니다.
//   - RFID 기준표(성명·신체·정서·가사·몸씻·항목 체크·비고·요양보호사): RFID 전송내역 점검에 씀
//   - 시간배분_최종저장.xlsx(수급자명·가족케어·방문시간·계약·계약시간·인지 …): 방문요양 기록지 만들기에 씀
// 두 표의 열은 거의 겹치고, 실제로 쓰시던 '시간배분(최종저장)' 엑셀 한 장에 모두 들어 있습니다. 그래서
// 표를 하나로 두고, 각 기능에는 필요한 모양으로 바꿔서(RFID 기준표·계약 엑셀) 넘깁니다.
//
// 한 줄 = 어르신 한 분의 한 가지 요양 방식(일반요양/가족요양). 선생님마다 시간표가 다르면 줄을 나누고
// '요양보호사' 칸에 선생님 이름을 적습니다. 칸은 모두 글자(엑셀에서 읽은 그대로)로 둡니다.

import { app } from "electron";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readWorkbook, writeWorkbook, type Cell } from "./xlsx";
import { personPatterns, type SchedVisit } from "./schedule-plan";

export type RefRow = {
  name: string;
  worker: string;
  family: string;
  visit: string;
  days: string;
  contractMin: string;
  cog: string;
  phy: string;
  emo: string;
  house: string;
  bath: string;
  hy: string;
  bs: string;
  meal: string;
  pos: string;
  move: string;
  toilet: string;
  cook: string;
  personal: string;
  note: string;
  /** 급여제공계획서 종합의견에서 옮긴 비고(보기만 합니다. RFID 점검·기록지에는 넘기지 않습니다) */
  planNote: string;
};

export type RefKey = keyof RefRow;

/** 화면·엑셀에 쓰는 열 이름과 순서 */
export const REF_COLUMNS: { key: RefKey; label: string; width: number; check?: boolean }[] = [
  { key: "name", label: "수급자명", width: 10 },
  { key: "worker", label: "요양보호사", width: 10 },
  { key: "family", label: "가족케어", width: 8 },
  { key: "visit", label: "방문시간", width: 14 },
  { key: "days", label: "계약", width: 18 },
  { key: "contractMin", label: "계약시간", width: 8 },
  { key: "cog", label: "인지", width: 6 },
  { key: "phy", label: "신체", width: 6 },
  { key: "emo", label: "정서", width: 6 },
  { key: "house", label: "가사", width: 6 },
  { key: "bath", label: "몸씻", width: 8 },
  { key: "hy", label: "위생", width: 6, check: true },
  { key: "bs", label: "몸씻기", width: 6, check: true },
  { key: "meal", label: "식사도움", width: 8, check: true },
  { key: "pos", label: "체위", width: 6, check: true },
  { key: "move", label: "이동", width: 6, check: true },
  { key: "toilet", label: "화장실", width: 7, check: true },
  { key: "cook", label: "식사준비", width: 8, check: true },
  { key: "personal", label: "개인활동", width: 8, check: true },
  { key: "note", label: "비고", width: 18 },
  { key: "planNote", label: "계획서비고", width: 28 },
];

/** 항목 체크 칸들 */
export const CHECK_KEYS_ALL: RefKey[] = ["hy", "bs", "meal", "pos", "move", "toilet", "cook", "personal"];

/** 엑셀의 ☑·✓·O 등은 「V」, ☐·□·X 등은 「-」로 통일합니다(편집창은 V·-만 체크로 읽습니다). 그 밖의 글자는 그대로 둡니다. */
export function normCheck(v: string): string {
  const t = String(v ?? "").trim();
  if (/^(☑|✓|✔|V|O|Y|예|체크|1)$/i.test(t)) return "V";
  if (/^(☐|□|X|N|아니오|0|-)$/i.test(t)) return "-";
  return t;
}
export const normRow = (r: RefRow): RefRow => {
  const o = { ...r };
  for (const k of CHECK_KEYS_ALL) o[k] = normCheck(o[k]);
  return o;
};

export const emptyRow = (): RefRow => ({
  name: "", worker: "", family: "", visit: "", days: "", contractMin: "", cog: "", phy: "", emo: "", house: "",
  bath: "", hy: "", bs: "", meal: "", pos: "", move: "", toilet: "", cook: "", personal: "", note: "", planNote: "",
});

/* ── 저장·읽기 ─────────────────────────────────────────────── */

function tablePath(): string {
  return path.join(app.getPath("userData"), "reference-table.json");
}

export function loadTable(): RefRow[] {
  try {
    const raw = JSON.parse(readFileSync(tablePath(), "utf8")) as { rows?: Partial<RefRow>[] };
    return (raw.rows ?? []).map((r) => normRow({ ...emptyRow(), ...r }));
  } catch {
    return [];
  }
}

/**
 * 기준표를 쓰는 기능(RFID 점검·방문요양 기록지)이 표를 읽는 길. 서버 기준표(직원 공유)를 쓰도록 main 이 읽는 곳을 정해 줍니다.
 * 정해 주지 않으면(또는 서버 표가 없으면) 이 PC 의 파일 표를 씁니다.
 */
let provider: (() => Promise<RefRow[]>) | null = null;
export function setRefProvider(fn: () => Promise<RefRow[]>): void {
  provider = fn;
}
export async function loadTableAsync(): Promise<RefRow[]> {
  return provider ? provider() : loadTable();
}

function historyDir(): string {
  return path.join(path.dirname(tablePath()), "reference-history");
}

const stamp = (d = new Date()) =>
  `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}_` +
  `${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}${String(d.getSeconds()).padStart(2, "0")}`;

const MAX_HISTORY = 60;

/** 지금 표 파일을 이력 폴더에 한 장 남깁니다(바꾸기 직전 판). 표가 아직 없으면 아무것도 하지 않습니다. */
function snapshotCurrent(reason: string): void {
  const file = tablePath();
  if (!existsSync(file)) return;
  try {
    mkdirSync(historyDir(), { recursive: true });
    const safeReason = reason.replace(/[\\/:*?"<>|]/g, "_").slice(0, 40);
    copyFileSync(file, path.join(historyDir(), `${stamp()}__${safeReason}.json`));
    const all = readdirSync(historyDir()).filter((f) => f.endsWith(".json")).sort();
    for (const old of all.slice(0, Math.max(0, all.length - MAX_HISTORY))) {
      try { unlinkSync(path.join(historyDir(), old)); } catch { /* 지우지 못해도 넘어갑니다 */ }
    }
  } catch {
    /* 이력을 못 남겨도 저장은 합니다 */
  }
}

export type HistoryItem = { id: string; replacedAt: string; reason: string; versionSavedAt: string; rows: number };

/** 되돌릴 수 있는 이전 판 목록(최근 것부터). 「이 판으로 바뀌기 전」 모습들입니다. */
export function listHistory(): HistoryItem[] {
  const dir = historyDir();
  if (!existsSync(dir)) return [];
  const out: HistoryItem[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort().reverse()) {
    const m = /^(\d{8})_(\d{6})__(.*)\.json$/.exec(f);
    if (!m) continue;
    try {
      const raw = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as { savedAt?: string; rows?: unknown[] };
      out.push({
        id: f,
        replacedAt: `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)} ${m[2].slice(0, 2)}:${m[2].slice(2, 4)}`,
        reason: m[3],
        versionSavedAt: raw.savedAt ?? "",
        rows: (raw.rows ?? []).length,
      });
    } catch {
      /* 읽지 못하는 파일은 목록에서 뺍니다 */
    }
  }
  return out;
}

/** 이전 판으로 되돌립니다. 되돌리기 직전 판도 이력에 남기므로, 되돌린 것을 다시 되돌릴 수 있습니다. */
export function restoreHistory(id: string): boolean {
  if (!/^[\w.\-가-힣 ()]+\.json$/.test(id) || id.includes("..")) return false;
  const src = path.join(historyDir(), id);
  if (!existsSync(src)) return false;
  snapshotCurrent("되돌리기 직전");
  copyFileSync(src, tablePath());
  return true;
}

/**
 * 표를 저장합니다. 저장하기 전에 바로 앞 판을 이력(reference-history)에 남기고(최근 60판),
 * 예전 방식의 .bak.json 도 한 장 둡니다. reason 은 이력 목록에 보이는 글입니다.
 */
export function saveTable(rows: RefRow[], reason = "저장"): void {
  const file = tablePath();
  mkdirSync(path.dirname(file), { recursive: true });
  if (existsSync(file)) {
    snapshotCurrent(reason + " 직전");
    try {
      copyFileSync(file, file.replace(/\.json$/, ".bak.json"));
    } catch {
      /* 백업을 못 만들어도 저장은 합니다 */
    }
  }
  const clean = rows
    .map((r) => ({ ...emptyRow(), ...r }))
    .filter((r) => r.name.trim())
    .map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v ?? "").trim()])) as RefRow);
  writeFileSync(file, JSON.stringify({ savedAt: new Date().toISOString(), rows: clean }, null, 1), "utf8");
}

/* ── 엑셀 가져오기 ─────────────────────────────────────────── */

const tidy = (s: string | undefined) => (s ?? "").replace(/\s+/g, "").trim();

/** 제목 글자 → 열. 옛 표의 이름(성명·위생·체위 …)도 받아들입니다. */
const LABEL_TO_KEY: Record<string, RefKey> = {
  수급자명: "name",
  성명: "name",
  요양보호사: "worker",
  요양사: "worker",
  선생님: "worker",
  요양보호사명: "worker",
  가족케어: "family",
  방문시간: "visit",
  계약: "days",
  계약요일: "days",
  계약시간: "contractMin",
  인지: "cog",
  신체: "phy",
  정서: "emo",
  가사: "house",
  몸씻: "bath",
  위생: "hy",
  몸씻기: "bs",
  식사도움: "meal",
  체위: "pos",
  체위변경: "pos",
  이동: "move",
  이동도움: "move",
  화장실: "toilet",
  식사준비: "cook",
  개인활동: "personal",
  비고: "note",
  계획서비고: "planNote",
  계획비고: "planNote",
};

export type ImportResult = { rows: RefRow[]; sheetName: string; columns: string[]; skipped: number };

/** 엑셀에서 기준표를 읽습니다(RFID 기준표 형식·시간배분 형식 모두). 읽지 못하면 오류를 던집니다. */
export async function importRows(file: string): Promise<ImportResult> {
  const sheets = await readWorkbook(file);
  let chosen = null as null | (typeof sheets)[number];
  let headerRow = -1;
  for (const s of sheets) {
    const at = s.rows.findIndex((r) => r.some((c) => ["성명", "수급자명"].includes(tidy(c))));
    if (at >= 0) {
      chosen = s;
      headerRow = at;
      break;
    }
  }
  if (!chosen) throw new Error("제목 줄을 찾지 못했습니다. '성명' 또는 '수급자명' 열이 있는 표여야 합니다.");
  const header = chosen.rows[headerRow];
  const map = new Map<number, RefKey>();
  const used = new Set<RefKey>();
  header.forEach((cell, i) => {
    const key = LABEL_TO_KEY[tidy(cell)];
    // '성명'과 '수급자명'이 둘 다 있으면 앞의 것만 이름으로 봅니다.
    if (key && !used.has(key)) {
      map.set(i, key);
      used.add(key);
    }
  });
  const rows: RefRow[] = [];
  let skipped = 0;
  for (let r = headerRow + 1; r < chosen.rows.length; r++) {
    const src = chosen.rows[r];
    const row = emptyRow();
    for (const [i, key] of map) row[key] = (src[i] ?? "").trim();
    if (!row.name) {
      if (src.some((c) => (c ?? "").trim())) skipped++;
      continue;
    }
    // 엑셀이 숫자를 "90.0" 처럼 읽은 경우를 정리합니다.
    for (const k of ["contractMin", "cog", "phy", "emo", "house", "family"] as RefKey[]) {
      if (/^\d+\.0+$/.test(row[k])) row[k] = row[k].replace(/\.0+$/, "");
    }
    rows.push(normRow(row));
  }
  return { rows, sheetName: chosen.name, columns: [...used].map((k) => REF_COLUMNS.find((c) => c.key === k)!.label), skipped };
}

const NUMERIC_KEYS: RefKey[] = ["contractMin", "cog", "phy", "emo", "house"];
const isNum = (v: string) => /^\d+(\.\d+)?$/.test((v ?? "").trim());

const rowKey = (r: RefRow) => [tidy(r.name), tidy(r.worker), tidy(r.days)].join("|");

/**
 * 가져온 줄을 현재 표에 합칩니다.
 *  - replace: 표를 통째로 바꿉니다.
 *  - merge: 같은 어르신·선생님·계약요일 줄은 가져온 값 중 '비어 있지 않은 칸'만 덮어쓰고, 없는 줄은 덧붙입니다.
 */
export function mergeRows(current: RefRow[], incoming: RefRow[], mode: "replace" | "merge"): { rows: RefRow[]; added: number; updated: number; dupNames: string[] } {
  if (mode === "replace") return { rows: incoming, added: incoming.length, updated: 0, dupNames: [] };
  const rows = current.map((r) => ({ ...r }));
  let added = 0;
  let updated = 0;
  const dup = new Set<string>();
  for (const inc of incoming) {
    // 같은 이름 줄이 하나뿐이고 가져온 줄에 선생님·요일이 없으면 그 줄에 합칩니다.
    const sameName = rows.filter((r) => tidy(r.name) === tidy(inc.name));
    let target = rows.find((r) => rowKey(r) === rowKey(inc));
    if (!target && sameName.length === 1 && !inc.worker && !inc.days) target = sameName[0];
    if (!target && sameName.length === 1 && (!sameName[0].worker || !sameName[0].days)) target = sameName[0];
    if (target) {
      for (const c of REF_COLUMNS) {
        if (!inc[c.key]) continue;
        // 분 칸에 '인지60/ 함께120' 같은 설명 글이 있는 엑셀로 이미 있는 숫자를 덮어쓰지 않습니다.
        if (NUMERIC_KEYS.includes(c.key) && !isNum(inc[c.key]) && isNum(target[c.key])) continue;
        target[c.key] = inc[c.key];
      }
      updated++;
    } else {
      // 같은 이름 줄이 이미 여럿이면 어느 줄에 합칠지 알 수 없어 새 줄로 덧붙입니다(표에서 확인하십시오).
      if (sameName.length > 0) dup.add(inc.name);
      rows.push({ ...inc });
      added++;
    }
  }
  return { rows, added, updated, dupNames: [...dup] };
}

/* ── 일정계획으로 채우기 ───────────────────────────────────── */

export type FillResult = { rows: RefRow[]; filledCells: number; matchedRows: number; notInSchedule: string[]; notInTable: string[] };

/**
 * 일정계획(방문 기록)에서 읽은 패턴으로 비어 있는 칸을 채웁니다(방문시간·계약 요일·계약시간·가족케어).
 * 이미 적힌 칸은 덮어쓰지 않습니다. 인지·신체·정서·가사 분과 체크 항목은 일정계획에 없으니 건드리지 않습니다.
 */
export function fillFromSchedule(rows: RefRow[], visits: SchedVisit[]): FillResult {
  const patterns = personPatterns(visits);
  const out = rows.map((r) => ({ ...r }));
  let filledCells = 0;
  let matchedRows = 0;
  const seenElders = new Set<string>();
  for (const r of out) {
    const mine = patterns.filter((p) => tidy(p.elder) === tidy(r.name));
    if (!mine.length) continue;
    seenElders.add(tidy(r.name));
    // 줄에 선생님이 적혀 있으면 그 선생님 패턴, 없고 패턴이 하나뿐이면 그것, 여럿이면 가족 여부로 고릅니다.
    let p = r.worker ? mine.find((x) => tidy(x.staff) === tidy(r.worker)) : undefined;
    if (!p && !r.worker) {
      if (mine.length === 1) p = mine[0];
      else {
        const wantFamily = !!r.family;
        const cands = mine.filter((x) => x.family === wantFamily);
        if (cands.length === 1) p = cands[0];
      }
    }
    if (!p) continue;
    matchedRows++;
    const put = (k: RefKey, v: string) => {
      if (!v || r[k]) return;
      r[k] = v;
      filledCells++;
    };
    // 같은 어르신 줄이 여럿(일반요양·가족요양)이면 RFID 점검이 선생님 이름으로 줄을 고르므로 이름도 채웁니다.
    if (out.filter((x) => tidy(x.name) === tidy(r.name)).length > 1) put("worker", p.staff);
    put("visit", p.visit);
    put("days", p.days);
    put("contractMin", p.contractMin ? String(p.contractMin) : "");
    if (p.family) put("family", "가족");
  }
  const tableNames = new Set(out.map((r) => tidy(r.name)));
  const notInSchedule = [...tableNames].filter((n) => n && !seenElders.has(n));
  const scheduleNames = new Set(patterns.map((p) => tidy(p.elder)));
  const notInTable = [...scheduleNames].filter((n) => !tableNames.has(n));
  return { rows: out, filledCells, matchedRows, notInSchedule, notInTable };
}

/* ── 다른 기능에 넘기는 모양 ───────────────────────────────── */

/** 엑셀 한 칸으로: 숫자처럼 보이면 숫자로 */
const asCell = (v: string): Cell => (v === "" ? null : /^\d+(\.\d+)?$/.test(v) ? Number(v) : v);

/** RFID 기준표 읽기용 표(제목 줄 + 줄들). readStandards 가 읽는 모양입니다. */
export function toRfidRows(rows: RefRow[]): string[][] {
  const header = ["성명", "신체", "정서", "가사", "몸씻", "위생", "몸씻기", "식사도움", "체위", "이동", "화장실", "식사준비", "개인활동", "비고", "요양보호사", "가족케어"];
  const keys: RefKey[] = ["name", "phy", "emo", "house", "bath", "hy", "bs", "meal", "pos", "move", "toilet", "cook", "personal", "note", "worker", "family"];
  return [header, ...rows.filter((r) => r.name.trim()).map((r) => keys.map((k) => r[k] ?? ""))];
}

/** 방문요양 기록지 스크립트가 읽는 계약 엑셀(시트 '시간배분26'). */
export async function writeContractXlsx(file: string, rows: RefRow[]): Promise<void> {
  mkdirSync(path.dirname(file), { recursive: true });
  const head = ["수급자명", "가족케어", "방문시간", "계약", "계약시간", "인지", "신체", "정서", "가사"];
  const keys: RefKey[] = ["name", "family", "visit", "days", "contractMin", "cog", "phy", "emo", "house"];
  await writeWorkbook(file, [
    {
      name: "시간배분26",
      // 분 칸에 설명 글이 있으면 기록지 스크립트가 숫자로 읽지 못해 멈추므로 비워 보냅니다.
      rows: [
        head,
        ...rows
          .filter((r) => r.name.trim())
          .map((r) => keys.map((k) => (NUMERIC_KEYS.includes(k) && r[k] && !isNum(r[k]) ? null : asCell(r[k] ?? "")))),
      ],
      widths: [12, 9, 14, 20, 9, 6, 6, 6, 6],
    },
  ]);
}

/** 사람이 보고 고치는 내보내기용 엑셀(모든 열). 다시 가져오기도 이 파일로 됩니다. */
export async function exportXlsx(file: string, rows: RefRow[]): Promise<void> {
  mkdirSync(path.dirname(file), { recursive: true });
  const head = REF_COLUMNS.map((c) => c.label);
  await writeWorkbook(file, [
    {
      name: "시간배분26",
      rows: [head, ...rows.filter((r) => r.name.trim()).map((r) => REF_COLUMNS.map((c) => asCell(r[c.key] ?? "")))],
      widths: REF_COLUMNS.map((c) => c.width + 2),
    },
  ]);
}
