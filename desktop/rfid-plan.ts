// 기준표를 읽고, 포털에서 본 것과 견주어 '무엇을 바꿀지'를 정합니다.
//
// 포털을 건드리는 코드는 여기 없습니다. 순수한 계산만 있어 화면 없이도
// 시험할 수 있고, 무엇을 왜 바꾸는지 한곳에서 읽힙니다.
//
// 손대는 범위는 기준표에 적힌 항목뿐입니다. 기준표에 칸이 비어 있으면
// 켜지도 끄지도 않습니다. 근거 없이 기록을 고치지 않기 위해서입니다.

import { readWorkbook } from "./xlsx";

/* ── 기준표의 항목과 포털 항목을 잇는 표 ────────────────────────
   기준표는 여덟 칸으로 줄여 적습니다. 포털의 급여제공기록은 항목이 더
   잘게 나뉘어 있어 아래처럼 이어 줍니다.

   포털 항목 이름이 조금이라도 다르면 이 표만 고치면 됩니다.
   (실제 화면에서 뽑은 이름으로 맞춰 두는 것이 가장 확실합니다.) */

export type ItemKey =
  | "위생"
  | "몸씻기"
  | "식사도움"
  | "체위변경"
  | "이동도움"
  | "화장실"
  | "식사준비"
  | "개인활동";

export const ITEM_TARGETS: Record<ItemKey, string[]> = {
  // RFID 전송내역 팝업(npfc624p21)의 실제 체크박스 라벨.
  // 2026-08-27 화면 살펴보기로 확인한 이름입니다.
  위생: ["개인위생"],
  몸씻기: ["몸 씻기"],
  식사도움: ["식사 도움"],
  체위변경: ["체위변경"],
  이동도움: ["이동도움"],
  화장실: ["화장실이용하기"],
  식사준비: ["식사준비, 청소, 주변정리정돈, 세탁 등"],
  개인활동: ["개인활동지원"],
};

/** 포털에는 있으나 기준표에 칸이 없는 항목들. 손대지 않고 보고서에만 적습니다. */
export const UNMAPPED_ITEMS: string[] = [];

/** 몸 씻기가 걸려 있는 포털 항목 이름. 횟수 규칙은 이 항목에만 씁니다. */
export const BATH_ITEM = ITEM_TARGETS.몸씻기[0];

/* ── 기준표 읽기 ───────────────────────────────────────────── */

export type BathRule =
  | { kind: "주"; times: number }
  | { kind: "월"; times: number }
  | { kind: "매일" }
  | { kind: "필요시" }
  | { kind: "없음" }
  | { kind: "모름"; raw: string };

export type Standard = {
  name: string;
  /** 기준표의 줄 번호(1부터). 보고서에서 되짚을 때 씁니다. */
  excelRow: number;
  bath: BathRule;
  /** 기준표 비고란 */
  note: string;
  /** 기준표에 적힌 항목만 담깁니다. 빈 칸은 아예 넣지 않습니다. */
  items: Partial<Record<ItemKey, boolean>>;
  /** 이 기준을 쓸 수 없는 이유. 있으면 손대지 않고 알려만 드립니다. */
  unusable?: string;
  /** 기준표 '신체·정서·가사' 칸의 분(시간배분). 칸이 비면 0, 열이 없으면 아예 없습니다. */
  minutes?: { phy: number; emo: number; house: number };
  /** 신체·정서·가사 칸에 숫자가 아닌 글이 있어 분을 읽지 못한 까닭 */
  minutesProblem?: string;
  /**
   * 이 줄이 적용되는 요양보호사(선생님) 이름들. 기준표에 '요양보호사' 열이 있고 칸이 채워진 경우만.
   * 같은 어르신이 일반요양·가족요양처럼 선생님마다 시간표가 다를 때 이 이름으로 줄을 고릅니다.
   */
  workers?: string[];
  /**
   * 기준표 「가족케어」 칸이 채워진 줄(가족요양). 가족케어는 가사 및 일상생활지원(식사준비 묶음·개인활동지원, 가사 분)을
   * 절대 기록하지 않습니다(현장 지시 2026-11-26).
   */
  family?: boolean;
};

/** 비고가 비어 있는지. 포털이 기본으로 채워 두는 '없음.' 같은 글도 빈 것으로 봅니다. */
export function isBlankNote(note: string | undefined): boolean {
  const t = (note ?? "").split(" ").join("").trim();
  return !t || /^(없음|해당없음|특이사항없음|-)[.]?$/.test(t);
}

/** 앱이 비고에 넣는 자동 문구들(설정한 문구와 기본 문구, 띄어쓰기 변형). */
export function autoNotePhrases(options: Pick<PlanOptions, "asNeededNote">): string[] {
  const list = [options.asNeededNote, "어르신의 요청으로 목욕도움", "어르신의 요청으로 목욕 도움"];
  return [...new Set(list.map((t) => (t ?? "").trim()).filter(Boolean))];
}

/**
 * 비고에서 자동 문구를 지운 글. 자동 문구가 없으면 null.
 * 띄어쓰기는 무시하고 찾으며, 지우고 남은 글이 없으면 포털 기본값 「없음.」으로 돌립니다.
 * 자동 문구 속의 「목욕도움」이 목욕 문구로 잘못 인정되지 않게 목욕 문구 찾기에서도 먼저 지웁니다.
 */
export function stripAutoNote(note: string | undefined, phrases: string[]): string | null {
  const src = note ?? "";
  let out = src;
  const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const ph of phrases) {
    const chars = [...ph].filter((c) => c.trim() !== "");
    if (!chars.length) continue;
    out = out.replace(new RegExp(chars.map(esc).join("\\s*"), "g"), " ");
  }
  if (out === src) return null;
  const tidyOut = out.replace(/\s{2,}/g, " ").replace(/^[\s,./·]+|[\s,./·]+$/g, "").trim();
  return !tidyOut || isBlankNote(tidyOut) ? "없음." : tidyOut;
}

/** 기준표 제목 줄에 적힌 이름 → 우리가 쓰는 이름 */
const HEADER_TO_ITEM: Record<string, ItemKey> = {
  위생: "위생",
  몸씻기: "몸씻기",
  식사도움: "식사도움",
  체위: "체위변경",
  체위변경: "체위변경",
  이동: "이동도움",
  이동도움: "이동도움",
  화장실: "화장실",
  식사준비: "식사준비",
  개인활동: "개인활동",
};

const tidy = (s: string | undefined) => (s ?? "").replace(/\s+/g, "").trim();

/**
 * 체크 칸을 읽습니다.
 *
 * ☑ 는 켬, ☐ 는 끔, 빈 칸은 '적히지 않음'입니다. 셋을 구별해야 합니다.
 * 빈 칸을 '끔'으로 보면 기준에 없는 항목까지 꺼 버리게 됩니다.
 */
function readCheck(raw: string | undefined): boolean | undefined {
  const v = tidy(raw);
  if (!v) return undefined;
  if (/^(☑|✓|✔|V|O|Y|예|체크|1)$/i.test(v)) return true;
  if (/^(☐|□|X|N|아니오|0|-)$/i.test(v)) return false;
  return undefined;
}

/** 기준표 '몸씻' 칸을 규칙으로 옮깁니다. */
export function parseBathRule(raw: string | undefined): BathRule {
  const v = tidy(raw);
  if (!v) return { kind: "모름", raw: "" };
  if (/^(x|×|없음|안함|해당없음)$/i.test(v)) return { kind: "없음" };
  if (/매일/.test(v)) return { kind: "매일" };
  if (/필요시/.test(v)) return { kind: "필요시" };
  const week = /^주(\d+)/.exec(v);
  if (week) return { kind: "주", times: Number(week[1]) };
  const month = /^월(\d+)/.exec(v);
  if (month) return { kind: "월", times: Number(month[1]) };
  return { kind: "모름", raw: v };
}

/** 규칙을 사람이 읽는 글로 되돌립니다. 보고서에 적습니다. */
export function bathRuleText(rule: BathRule): string {
  switch (rule.kind) {
    case "주":
      return "주 " + rule.times + "회";
    case "월":
      return "월 " + rule.times + "회";
    case "매일":
      return "매일";
    case "필요시":
      return "필요시";
    case "없음":
      return "없음";
    default:
      return rule.raw ? "알 수 없음(" + rule.raw + ")" : "적혀 있지 않음";
  }
}

export type StandardsResult = {
  list: Standard[];
  byName: Map<string, Standard>;
  /** 기준표 자체의 문제. 보고서 '확인 필요' 장에 그대로 옮깁니다. */
  problems: string[];
  sheetName: string;
};

/**
 * 기준표를 읽습니다.
 *
 * 열 자리는 제목 줄의 글자로 찾습니다. 열을 하나 끼워 넣으셔도 어긋나지
 * 않게 하기 위해서입니다.
 */
export async function readStandards(file: string): Promise<StandardsResult> {
  const sheets = await readWorkbook(file);
  return standardsFromSheets(sheets, file);
}

/** 앱 안의 기준표(줄들)를 RFID 기준표로 읽습니다. 제목 줄이 맨 앞에 있는 표를 넘깁니다. */
export function standardsFromRows(rows: string[][]): StandardsResult {
  return standardsFromSheets([{ name: "앱 기준표", rows }], "앱 기준표");
}

function standardsFromSheets(sheets: { name: string; rows: string[][] }[], file: string): StandardsResult {
  if (!sheets.length) throw new Error("기준표에 시트가 없습니다: " + file);

  // 제목 줄이 있는 시트를 찾습니다. 시트가 여럿이어도 헤매지 않습니다.
  let chosen = sheets[0];
  let headerRow = -1;
  for (const sheet of sheets) {
    const at = sheet.rows.findIndex(
      (row) => row.some((c) => tidy(c) === "성명") && row.some((c) => tidy(c) === "몸씻기")
    );
    if (at >= 0) {
      chosen = sheet;
      headerRow = at;
      break;
    }
  }
  if (headerRow < 0) {
    throw new Error(
      "기준표에서 제목 줄을 찾지 못했습니다. '성명' 과 '몸씻기' 가 같은 줄에 있어야 합니다: " + file
    );
  }

  const header = chosen.rows[headerRow];
  const columnOf = (label: string) => header.findIndex((c) => tidy(c) === label);

  const nameCol = columnOf("성명");
  const bathCol = header.findIndex((c) => /^몸씻$/.test(tidy(c)));
  const noteCol = columnOf("비고");
  const phyCol = columnOf("신체");
  const emoCol = columnOf("정서");
  const houseCol = columnOf("가사");
  const hasMinutes = phyCol >= 0 && emoCol >= 0 && houseCol >= 0;
  const workerCol = header.findIndex((c) => /^(요양보호사|요양사|선생님|요양보호사명)$/.test(tidy(c)));
  const familyCol = columnOf("가족케어");

  const itemCols: { key: ItemKey; col: number }[] = [];
  header.forEach((cell, col) => {
    const key = HEADER_TO_ITEM[tidy(cell)];
    // '몸씻'(횟수)과 '몸씻기'(항목)는 다른 칸입니다. 헷갈리지 않게 합니다.
    if (key && col !== bathCol) itemCols.push({ key, col });
  });

  const problems: string[] = [];
  if (bathCol < 0) problems.push("기준표에 '몸씻'(목욕 횟수) 열이 없어 목욕도움은 손대지 않습니다.");
  if (noteCol < 0) problems.push("기준표에 '비고' 열이 없습니다.");
  if (!hasMinutes) problems.push("기준표에 '신체·정서·가사' 열이 없어 시간배분은 점검하지 않습니다.");
  for (const key of Object.keys(ITEM_TARGETS) as ItemKey[]) {
    if (!itemCols.some((c) => c.key === key)) {
      problems.push("기준표에 '" + key + "' 열이 없어 그 항목은 손대지 않습니다.");
    }
  }

  const list: Standard[] = [];
  for (let r = headerRow + 1; r < chosen.rows.length; r++) {
    const row = chosen.rows[r];
    const name = tidy(row[nameCol]);
    if (!name) continue;

    const items: Partial<Record<ItemKey, boolean>> = {};
    for (const { key, col } of itemCols) {
      const value = readCheck(row[col]);
      if (value !== undefined) items[key] = value;
    }

    const standard: Standard = {
      name,
      excelRow: r + 1,
      bath: bathCol >= 0 ? parseBathRule(row[bathCol]) : { kind: "모름", raw: "" },
      note: (row[noteCol] ?? "").trim(),
      items,
    };
    if (familyCol >= 0 && tidy(row[familyCol])) standard.family = true;
    if (workerCol >= 0) {
      const names = (row[workerCol] ?? "")
        .split(/[,/、·\s]+/)
        .map((n) => n.trim())
        .filter(Boolean);
      if (names.length) standard.workers = names;
    }
    if (hasMinutes) {
      // 숫자만 받습니다. '60/90'·'인지60/ 함께120' 같은 글에서 숫자만 뽑으면
      // 6090분처럼 엉뚱한 값이 되므로, 숫자가 아닌 칸은 읽지 않고 알려 드립니다.
      const cells: [string, number][] = [["신체", phyCol], ["정서", emoCol], ["가사", houseCol]];
      const vals: number[] = [];
      let bad = "";
      for (const [label, c] of cells) {
        const raw = tidy(row[c]);
        if (!raw) vals.push(0);
        else if (/^\d+(\.\d+)?$/.test(raw)) vals.push(Number(raw));
        else {
          vals.push(0);
          if (!bad) bad = label + " 칸이 숫자가 아닙니다('" + (row[c] ?? "").trim() + "')";
        }
      }
      if (bad) {
        standard.minutesProblem = bad;
      } else {
        standard.minutes = { phy: vals[0], emo: vals[1], house: vals[2] };
      }
    }

    // 항목 칸이 통째로 비어 있으면 인지활동형처럼 이 표로 다룰 수 없는
    // 분입니다. 억지로 맞추면 엉뚱한 기록이 되므로 알려만 드립니다.
    if (!Object.keys(items).length) {
      standard.unusable = "기준표에 항목 표시가 없습니다(인지활동형 등). 손대지 않습니다.";
    } else if (standard.minutesProblem) {
      problems.push(
        "기준표 " + (r + 1) + "줄 '" + name + "' — " + standard.minutesProblem +
          ". 이 분의 시간배분은 점검하지 않습니다."
      );
    }

    list.push(standard);
  }

  /* 같은 성함이 여러 줄인 경우.
     내용까지 같으면 그냥 중복이니 한 줄로 봅니다. 내용이 다르면 어느 쪽을
     따라야 할지 우리가 알 수 없습니다. 찍어서 고르면 엉뚱한 어르신 기록이
     되므로 손대지 않고 여쭙습니다. */
  const grouped = new Map<string, Standard[]>();
  for (const s of list) {
    const same = grouped.get(s.name) ?? [];
    same.push(s);
    grouped.set(s.name, same);
  }

  const signature = (s: Standard) =>
    JSON.stringify([
      bathRuleText(s.bath),
      (Object.keys(ITEM_TARGETS) as ItemKey[]).map((k) => s.items[k] ?? null),
      s.minutes ? [s.minutes.phy, s.minutes.emo, s.minutes.house] : null,
    ]);

  const byName = new Map<string, Standard>();
  for (const [name, rows] of grouped) {
    const distinct = new Set(rows.map(signature));
    if (rows.length > 1 && distinct.size > 1) {
      // 줄마다 요양보호사 이름이 적혀 있고 서로 겹치지 않으면, 포털의 선생님 이름으로 줄을 고릅니다.
      const allNamed = rows.every((r) => r.workers && r.workers.length);
      const seen = new Set<string>();
      let overlap = "";
      if (allNamed) {
        for (const r of rows) for (const w of r.workers!) {
          if (seen.has(w)) overlap = w;
          seen.add(w);
        }
      }
      const where = rows.map((r) => r.excelRow + "줄").join(", ");
      if (allNamed && !overlap) {
        problems.push(
          "기준표에 '" + name + "' 이(가) " + rows.length + "줄(" + where + ") 있어 요양보호사 이름으로 줄을 고릅니다 (" +
            rows.map((r) => r.excelRow + "줄=" + r.workers!.join("·")).join(", ") + ")."
        );
      } else {
        const reason =
          "기준표에 '" + name + "' 이(가) 여러 줄(" + where + ") 있고 내용이 서로 다릅니다." +
          (overlap
            ? " 요양보호사 '" + overlap + "' 이(가) 두 줄에 적혀 있습니다."
            : " 줄마다 '요양보호사' 열에 선생님 이름을 적어 주시면 이름으로 줄을 고릅니다.");
        for (const r of rows) r.unusable = reason + " 어느 쪽인지 알 수 없어 손대지 않습니다.";
        problems.push(reason);
      }
    } else if (rows.length > 1) {
      problems.push(
        "기준표에 '" + name + "' 이(가) " + rows.length + "줄(" +
          rows.map((r) => r.excelRow + "줄").join(", ") + ") 있습니다. 내용이 같아 첫 줄을 씁니다."
      );
    }
    byName.set(name, rows[0]);
  }

  return { list, byName, problems, sheetName: chosen.name };
}

/**
 * 어르신과 선생님 이름으로 기준표 줄을 찾습니다.
 *
 * 한 줄뿐이면 그 줄입니다. 여러 줄이면 '요양보호사' 열의 이름으로 고르고,
 * 이름이 맞는 줄이 없으면 어느 줄인지 몰라 손대지 않도록 쓸 수 없음으로 돌려줍니다.
 */
export function findStandard(
  standards: StandardsResult,
  name: string,
  worker: string
): Standard | undefined {
  const rows = standards.list.filter((s) => s.name === name);
  if (!rows.length) return undefined;
  if (rows.length === 1) return rows[0];
  // 여러 줄인데 이미 쓸 수 없는 것으로 표시됐다면(이름이 없거나 겹침) 그대로 둡니다.
  if (rows.some((r) => r.unusable)) return rows.find((r) => r.unusable)!;
  const w = (worker ?? "").trim();
  const hit = rows.find((r) => r.workers!.includes(w));
  if (hit) return hit;
  const names = rows.map((r) => r.excelRow + "줄=" + r.workers!.join("·")).join(", ");
  return {
    ...rows[0],
    unusable:
      "요양보호사 '" + w + "' 이(가) 기준표 '" + name + "' 줄에 없습니다(" + names + "). 어느 줄인지 몰라 손대지 않습니다.",
  };
}

/* ── 포털에서 본 것 ────────────────────────────────────────── */

export type Observation = {
  /** 목록에서의 줄 번호. 반영할 때 다시 찾아갑니다. */
  index: number;
  /** 수급자 성함 */
  name: string;
  /** 급여제공일 YYYY-MM-DD */
  date: string;
  /** 요양요원 성함 */
  worker: string;
  /** 지금 켜져 있는 항목들. 화면에 있던 항목만 담깁니다. */
  checked: Record<string, boolean>;
  /** 비고란에 적혀 있던 글 */
  note: string;
  /** 상세를 읽지 못했다면 그 까닭 */
  problem?: string;
  /** 목록에서 읽은 항목별 제공시간(분). 시간배분 점검에 씁니다. */
  times?: { tm: (number | null)[]; tot: number | null; fr: string; to: string };
  /** 목록에 적힌 인정등급(코드와 이름). 5등급 구분에 씁니다. */
  grade?: string;
  gradeNm?: string;
  /** 팝업에 보이는 실제 총시간(분). 포털은 이 값과 항목 합이 같아야 저장합니다. */
  popupTotal?: number | null;
};

/* ── 무엇을 바꿀지 정하기 ──────────────────────────────────── */

export type Set1 = {
  label: string;
  from: boolean;
  to: boolean;
  /** 왜 바꾸는지. 그대로 보고서에 적습니다. */
  why: string;
  /** 실제 제공 여부와 무관하게 규칙으로 만들어 낸 것인지 */
  generated?: boolean;
};

export type Change = {
  observation: Observation;
  standard?: Standard;
  sets: Set1[];
  /** 비고란에 적을 글. 비어 있을 때만 채웁니다. */
  noteAppend?: string;
  /** 비고란의 글을 통째로 바꿉니다(자동 문구 일괄 삭제). 지금 글이 from 과 같을 때만 to 로 바꿉니다. */
  noteReplace?: { from: string; to: string };
  /** 손대지 않지만 알려 드릴 것 */
  warnings: string[];
  /** 반영해 본 결과. 점검 단계에서는 비어 있습니다. */
  applied?: string;
  /**
   * 시간 칸(분) 고치기. 순서는 포털 입력칸 1~6번:
   * 신체·인지자극·가사·정서·함께하기·인지행동변화. 합계(총시간)는 그대로입니다.
   */
  times?: { from: number[]; to: number[]; why: string[] };
};

export type PlanOptions = {
  /** 기준보다 많이 켜져 있는 목욕도움을 끌지. 기본은 끄지 않습니다. */
  removeExtraBath: boolean;
  /** 시간배분이 기준과 다른 줄의 분 칸도 고칠지. 끄면 보고서에 알리기만 합니다. */
  fixTimes: boolean;
  /** '필요시' 어르신에게 한 달에 몇 회를 배정할지 */
  asNeededPerMonth: [number, number];
  /** 그때 비고가 비어 있으면 적을 글 */
  asNeededNote: string;
  /**
   * 앱이 예전에 비고(특이사항)에 넣은 자동 문구(「어르신의 요청으로 목욕도움」)를 모두 지우는 점검을 합니다(2026-11-26).
   * 켜면 문구가 들어 있는 줄만 대상으로 하고 다른 항목·시간은 점검하지 않습니다. 기본은 꺼짐.
   */
  clearAutoNote: boolean;
  /** 되풀이해도 같은 날이 나오도록 하는 씨앗 */
  seed: string;
  /** 기준표 비고에 이 말이 있으면 목욕도움은 손대지 않습니다 */
  bathSkipNotes: string[];
  /**
   * 개인활동지원은 기준표 비고에 개인활동 규칙(「개인활동은 병원 동행 포함해서 주 2회」 등)이 있는 어르신만,
   * 그날 특이사항(비고란)에 이 말 가운데 하나가 있을 때 켭니다(현장 지시 2026-11-25).
   */
  activityKeywords: string[];
  /** 특이사항에 동행 기록이 없는데 켜져 있는 개인활동지원을 끌지. 기본은 알리기만 합니다. */
  activityForceOff: boolean;
  /** 특이사항에 이 말이 있는 날은 목욕을 한 날로 봅니다(기준표 비고의 「목욕 문구」). 「모욕」은 실제 기록에 있던 오타입니다. */
  bathKeywords: string[];
  /** 주 2회 목욕은 두 날 사이를 이만큼(일) 이상 벌립니다. 비고에 「N일 간격」이 있으면 그 값을 씁니다. */
  bathGapDays: number;
  /** 목욕도움은 아예 보지 않습니다. 하루치만 점검할 때 씁니다(목욕 횟수는 한 주·한 달 단위로 세므로 하루만 보면 틀립니다). */
  skipBath?: boolean;
};

export const DEFAULT_PLAN_OPTIONS: PlanOptions = {
  removeExtraBath: false,
  fixTimes: true,
  asNeededPerMonth: [1, 2],
  asNeededNote: "어르신의 요청으로 목욕도움",
  clearAutoNote: false,
  seed: "osam",
  // 방문목욕 차량으로 목욕하시는 분은 방문요양 기록에 목욕도움을 켜면
  // 안 됩니다. 같은 목욕이 두 번 청구된 것처럼 보이기 때문입니다.
  bathSkipNotes: ["차량목욕"],
  activityKeywords: ["동행", "산책", "외출", "투석"],
  activityForceOff: false,
  bathKeywords: ["목욕", "몸씻", "샤워", "모욕"],
  bathGapDays: 3,
};

export type PlanResult = {
  changes: Change[];
  /** 어느 어르신에도 붙지 못한 이야기 */
  problems: string[];
};

/* 되풀이해도 같은 답이 나오는 난수.
   실행할 때마다 다른 날이 뽑히면, 어제 만든 보고서와 오늘 만든 보고서가
   달라져 무엇이 맞는지 알 수 없게 됩니다. */

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeRng(text: string): () => number {
  let a = hashSeed(text);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 날짜를 YYYY-MM-DD 로 적습니다.
 *
 * toISOString() 을 쓰면 안 됩니다. 그것은 세계 표준시로 바꿔 적기 때문에
 * 우리 시각으로 8월 3일 0시가 8월 2일로 적힙니다. 주가 하루씩 밀립니다.
 */
function ymd(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return d.getFullYear() + "-" + month + "-" + day;
}

/** 월요일부터 세는 그 주의 첫날. 주 단위 묶음의 이름으로 씁니다. */
function weekKey(date: string): string {
  const d = new Date(date + "T00:00:00");
  if (Number.isNaN(d.getTime())) return date;
  const dow = (d.getDay() + 6) % 7; // 월요일 = 0
  d.setDate(d.getDate() - dow);
  return ymd(d) + "주";
}

const monthKey = (date: string) => date.slice(0, 7);

/** 월요일=0 … 일요일=6 */
function dowOf(date: string): number {
  const d = new Date(date + "T00:00:00");
  return Number.isNaN(d.getTime()) ? 0 : (d.getDay() + 6) % 7;
}

/* ── 기준표 비고 해석 ──────────────────────────────────────────
   비고에 적힌 규칙 문장을 읽어 개인활동지원·몸씻기에 씁니다(2026-11-25 새 기준표).
   문장은 사람이 쓴 것이라 여기서 알아듣는 말투만 처리하고, 알아듣지 못하면 규칙이 없는 것으로 봅니다
   (기준표의 몸씻 칸·개인활동 칸대로 하던 예전 방식). 규칙 정의는 청구준비\RFID점검\새_기준표_규칙_초안 문서와 같습니다. */

const compact = (s: string | undefined) => (s ?? "").replace(/\s+/g, "");
const DOW_CHARS = "월화수목금토일";

/** 「병원동행」은 {병원, 동행}, 「병원」은 {병원} */
export type ActivityTerm = { word: string; escort: boolean };

export type ActivityRule =
  | { kind: "없음" }
  | {
      kind: "조건";
      /** 「주 N회」. 없으면 문구가 있는 날만 켜고 상한도 채움도 없습니다. */
      perWeek: number | null;
      /** 비고 문장(보고서에 적음) */
      text: string;
      /** 비고에 적힌 말(병원동행·외출 등). 비어 있고 anyEscort 도 아니면 기본 말 목록을 씁니다. */
      terms: ActivityTerm[];
      /** 「…등 동행이 있을 경우」처럼 동행이면 무엇이든 인정 */
      anyEscort: boolean;
      /** 「화,금요일 투석 날 포함」처럼 정해 둔 요일(월=0). 그 요일 방문은 문구가 없어도 켭니다. */
      days: number[];
    };

const ACTIVITY_CACHE = new Map<string, ActivityRule | undefined>();

/** 기준표 비고에서 개인활동 규칙을 읽습니다. 개인활동 이야기가 없으면 undefined(기존대로 기준표 체크 칸을 따름). */
export function parseActivityRule(note: string | undefined): ActivityRule | undefined {
  const key = note ?? "";
  if (ACTIVITY_CACHE.has(key)) return ACTIVITY_CACHE.get(key);
  const result = parseActivityRuleUncached(key);
  ACTIVITY_CACHE.set(key, result);
  return result;
}

function parseActivityRuleUncached(note: string): ActivityRule | undefined {
  const raw = note.replace(/\s+/g, " ").trim();
  if (!/개인활동/.test(raw)) return undefined;
  // 문장으로 나눕니다: 「/」(날짜의 12/2 는 제외), 「체크」「안함」「않음」 바로 뒤의 쉼표·마침표
  const parts = raw.split(/(?<!\d)\/|\/(?!\d)|(?<=체크|안함|않음)\s*[,.]\s*/);
  const mine = parts.filter((p) => /개인활동/.test(p));
  const clause = mine.join(" ").trim();
  const seg = compact(clause);
  if (/개인활동(활동)?(은|는)?체크(안함|하지않음)/.test(seg)) return { kind: "없음" };

  const week = /주(\d+)회/.exec(seg);
  const terms: ActivityTerm[] = [];
  for (const m of seg.matchAll(/(병원|산책|외출|시장|투석)(동행)?/g)) {
    const term = { word: m[1], escort: !!m[2] };
    if (!terms.some((t) => t.word === term.word && t.escort === term.escort)) terms.push(term);
  }
  const days: number[] = [];
  const dayMatch = /((?:[월화수목금토일][,·]?)+)요일/.exec(seg);
  if (dayMatch) {
    for (const ch of dayMatch[1]) {
      const at = DOW_CHARS.indexOf(ch);
      if (at >= 0 && !days.includes(at)) days.push(at);
    }
  }
  return {
    kind: "조건",
    perWeek: week ? Number(week[1]) : null,
    text: clause.length > 70 ? clause.slice(0, 70) + "…" : clause,
    terms,
    anyEscort: /등동행|동행이있/.test(seg),
    days,
  };
}

/**
 * 그날 특이사항에 개인활동으로 인정할 말이 있는지. 찾은 말을 돌려줍니다.
 * 띄어쓰기는 보지 않습니다. 「병원동행」은 「병원」과 「동행」이 함께 있으면 인정합니다(「병원에 동행」 등).
 */
export function activityHit(
  note: string | undefined,
  rule: Extract<ActivityRule, { kind: "조건" }>,
  defaults: string[]
): string | undefined {
  const c = compact(note);
  if (!c) return undefined;
  if (rule.anyEscort && c.includes("동행")) return "동행";
  for (const t of rule.terms) {
    if (t.escort) {
      if (c.includes(t.word) && c.includes("동행")) return t.word + "동행";
    } else if (c.includes(t.word)) {
      return t.word;
    }
  }
  if (!rule.terms.length && !rule.anyEscort) return defaults.find((k) => c.includes(compact(k)));
  return undefined;
}

/** 몸씻기에 대한 비고 문장 */
export type BathNote = {
  /** 「목욕 문구가 들어 있는 날에는 몸씻기 체크」: 특이사항에 목욕 말이 있는 날은 켠다 */
  keywordOn: boolean;
  /** 「목욕 문구가 있을때만 몸씻기에 체크」: 모든 어르신에게 걸리는 대전제라 어르신 개별 처리는 하지 않는다(읽기만 함) */
  keywordOnly: boolean;
  /** 「3일 간격을 두고」 */
  gap?: number;
  /** 「몸씻기는 화요일,토요일 체크」(월=0) */
  days?: number[];
  /** 「12/2일부터 몸씻기 주 1회 체크」 */
  switchAt?: { month: number; day: number; times: number };
};

const BATH_NOTE_CACHE = new Map<string, BathNote | undefined>();

/** 기준표 비고에서 몸씻기 규칙 문장을 읽습니다. 알아들을 문장이 없으면 undefined(몸씻 칸대로). */
export function parseBathNote(note: string | undefined): BathNote | undefined {
  const key = note ?? "";
  if (BATH_NOTE_CACHE.has(key)) return BATH_NOTE_CACHE.get(key);
  const c = compact(key);
  let out: BathNote | undefined;
  if (/(몸씻|목욕)/.test(c)) {
    const b: BathNote = { keywordOn: false, keywordOnly: false };
    b.keywordOnly = /목욕문구가있을때만|목욕있으면몸씻기/.test(c);
    b.keywordOn = !b.keywordOnly && /목욕문구(가|는)?(들어)?있는날에는/.test(c);
    const gap = /(\d+)일간격/.exec(c);
    if (gap) b.gap = Number(gap[1]);
    const days = /몸씻기(?:는|를)?((?:[월화수목금토일]요일[,·]?)+)(?:에)?체크/.exec(c);
    if (days) {
      const list: number[] = [];
      for (const m of days[1].matchAll(/([월화수목금토일])요일/g)) {
        const at = DOW_CHARS.indexOf(m[1]);
        if (!list.includes(at)) list.push(at);
      }
      if (list.length) b.days = list;
    }
    const sw = /(\d{1,2})\/(\d{1,2})일?부터몸씻기주(\d+)회/.exec(c);
    if (sw) b.switchAt = { month: Number(sw[1]), day: Number(sw[2]), times: Number(sw[3]) };
    if (b.keywordOn || b.keywordOnly || b.gap || b.days || b.switchAt) out = b;
  }
  BATH_NOTE_CACHE.set(key, out);
  return out;
}

/**
 * 어르신 한 분의 비고를 어떻게 읽었는지 사람이 읽는 글로 적습니다(보고서 「비고 해석」 장).
 * 의도와 다르게 읽혔으면 이 글에서 바로 알아볼 수 있게 하기 위한 것입니다.
 */
export function describeNoteRules(std: Standard, options: PlanOptions = DEFAULT_PLAN_OPTIONS): { activity: string; bath: string } {
  const a = parseActivityRule(std.note);
  let activity: string;
  if (!a) {
    const own = std.items.개인활동;
    activity = own === undefined ? "비고에 없음 · 기준표 칸이 비어 손대지 않음" : own ? "비고에 없음 · 기준표 ☑ → 매 방문 켬" : "비고에 없음 · 기준표 ☐ → 끔";
  } else if (a.kind === "없음") {
    activity = "켜지 않음 (개인활동 체크 안함)";
  } else {
    const words = a.terms.map((t) => t.word + (t.escort ? "동행" : "")).concat(a.anyEscort ? ["동행이면 무엇이든"] : []);
    const days = a.days.map((d) => DOW_CHARS[d]).join("·");
    const when = (words.length ? "특이사항에 [" + words.join("·") + "]" : "특이사항에 기본 말[" + options.activityKeywords.join("·") + "]") + (days ? " 또는 " + days + "요일" : "");
    activity = when + " 있는 날 켬" + (a.perWeek !== null ? " · 주 " + a.perWeek + "회가 되도록 모자라면 채움(목욕 없는 날 우선, 월~수/목~일에 한 번씩, 그 주 방문이 2번 이하면 1번만)" : " (횟수 제한 없음)");
  }

  let bath: string;
  if (options.bathSkipNotes.some((w) => std.note.includes(w))) {
    bath = "차량목욕 — 손대지 않음";
  } else {
    const n = parseBathNote(std.note);
    const base = "몸씻 칸 " + bathRuleText(std.bath);
    if (!n) {
      bath =
        base +
        (std.bath.kind === "주" && std.bath.times === 2 ? " · 두 날 사이 " + options.bathGapDays + "일 이상" : "") +
        (std.bath.kind === "주" || std.bath.kind === "월" ? " · 목욕 문구가 있는 날은 횟수와 상관없이 켬 + 모자라면 채움" : "") +
        (std.bath.kind === "필요시" ? " · 목욕 문구가 있는 날만 체크(자동 배정 안 함, 문구 없는 체크는 기준보다 많은 것으로 봄)" : "") +
        (/(몸씻|목욕)/.test(std.note) ? " (비고의 몸씻기 문장은 칸과 같은 뜻이라 칸대로)" : " (비고 규칙 없음)");
    } else {
      const bits: string[] = [];
      if (!n.days && (std.bath.kind === "주" || std.bath.kind === "월")) bits.push("목욕 문구가 있는 날은 횟수와 상관없이 켬 + 모자라면 채움");
      if (!n.days && std.bath.kind === "필요시") bits.push("목욕 문구가 있는 날만 체크(자동 배정 안 함, 문구 없는 체크는 기준보다 많은 것으로 봄)");
      if (n.gap) bits.push("두 날 사이 " + n.gap + "일 이상");
      else if (std.bath.kind === "주" && std.bath.times === 2 && !n.keywordOnly && !n.days) bits.push("두 날 사이 " + options.bathGapDays + "일 이상");
      if (n.days) bits.push(n.days.map((d) => DOW_CHARS[d]).join("·") + "요일 방문에 켬");
      if (n.switchAt) bits.push(n.switchAt.month + "/" + n.switchAt.day + "부터 주 " + n.switchAt.times + "회");
      bath = base + " · " + bits.join(" · ");
    }
  }
  return { activity, bath };
}

/** 특이사항에 words 가운데 하나가 있으면 그 말. 띄어쓰기는 보지 않습니다. */
function findWord(note: string | undefined, words: string[]): string | undefined {
  const c = compact(note);
  if (!c) return undefined;
  return words.find((w) => c.includes(compact(w)));
}

/**
 * 후보 가운데 need 개를 고릅니다.
 *
 * 규칙적인 횟수(주2회 등)는 고르게 퍼뜨립니다. 이틀 내리 목욕하고 나머지
 * 닷새를 비우는 것보다 실제와 가깝기 때문입니다.
 * '필요시'는 정해진 날이 없으므로 씨앗 난수로 뽑되, 되풀이해도 같습니다.
 */
function chooseVisits(candidates: number[], need: number, rng: () => number, spread: boolean): number[] {
  if (need <= 0) return [];
  if (need >= candidates.length) return candidates.slice();

  if (spread) {
    // 후보를 need 등분하고 각 구간 안에서 무작위로 한 날씩 고릅니다(2026-11-26).
    // 예전에는 구간의 가운데 날을 고정으로 골라 늘 같은 요일(주로 월~수)에 몰렸습니다.
    // 구간마다 하나씩이라 고르게 퍼지면서도 날짜는 무작위입니다. need 가 1이면 후보 전체에서 무작위입니다.
    const picked: number[] = [];
    for (let k = 0; k < need; k++) {
      const lo = Math.floor((k * candidates.length) / need);
      const hi = Math.max(lo, Math.floor(((k + 1) * candidates.length) / need) - 1);
      picked.push(candidates[lo + Math.floor(rng() * (hi - lo + 1))]);
    }
    return picked.sort((a, b) => a - b);
  }

  const pool = candidates.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, need).sort((a, b) => a - b);
}

/** YYYY-MM-DD → 일 수(날짜 차를 셀 때 씁니다) */
function dayNum(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Math.round(Date.UTC(y, (m || 1) - 1, d || 1) / 86400000);
}

/** 「12/2부터」처럼 해가 없는 날짜를 방문일에 가장 가까운 해의 날짜로 읽습니다(해가 바뀌어도 이어지도록). */
function nearestDate(month: number, day: number, around: string): string {
  const y = Number(around.slice(0, 4));
  let best = "";
  let bestDiff = Infinity;
  for (const yy of [y - 1, y, y + 1]) {
    const s = yy + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
    const diff = Math.abs(dayNum(s) - dayNum(around));
    if (diff < bestDiff) {
      best = s;
      bestDiff = diff;
    }
  }
  return best;
}

/**
 * need 개를 골라 이미 있는 날(fixed)과 포함해 날짜 사이가 gap 일 이상 벌어지게 합니다.
 * 가능한 짝 가운데 간격이 gap~gap+1일로 가장 가까운 것들 중에서 씨앗 난수로 고릅니다(요일이 한쪽으로 쏠리지 않게).
 * 불가능하면 가장 많이 벌어지는 짝을 고르고 short=true 로 알립니다.
 */
function chooseWithGap(
  candidates: Observation[],
  fixed: Observation[],
  need: number,
  gap: number,
  rng: () => number
): { picked: Observation[]; short: boolean } {
  if (need <= 0) return { picked: [], short: false };
  if (need >= candidates.length) return { picked: candidates.slice(), short: false };

  const combos: Observation[][] = [];
  const build = (start: number, acc: Observation[]) => {
    if (acc.length === need) {
      combos.push(acc.slice());
      return;
    }
    for (let i = start; i < candidates.length; i++) {
      acc.push(candidates[i]);
      build(i + 1, acc);
      acc.pop();
    }
  };
  build(0, []);

  const stat = (combo: Observation[]) => {
    const days = [...fixed, ...combo].map((v) => dayNum(v.date)).sort((a, b) => a - b);
    let minDiff = Infinity;
    let excess = 0;
    for (let i = 1; i < days.length; i++) {
      const d = days[i] - days[i - 1];
      minDiff = Math.min(minDiff, d);
      excess += Math.max(0, d - gap);
    }
    return { minDiff, excess };
  };
  const scored = combos.map((combo) => ({ combo, ...stat(combo) }));
  const valid = scored.filter((s) => s.minDiff >= gap);
  const pick = <T>(list: T[]): T => list[Math.min(list.length - 1, Math.floor(rng() * list.length))];

  if (valid.length) {
    // 간격을 지키는 모든 짝 가운데에서 무작위로 고릅니다(2026-11-26). 예전에는 간격이 가장 가까운 짝만 골라
    // 첫 날이 월·화·수에 몰렸습니다. 한 날씩 무작위로 고르고 그 날과 간격이 맞는 짝만 남기는 방식이라,
    // 짝을 통째로 고르는 것보다 요일이 고르게 나옵니다.
    let pool = valid;
    const chosen: Observation[] = [];
    while (chosen.length < need) {
      const days = [...new Set(pool.flatMap((s) => s.combo.filter((v) => !chosen.includes(v))))];
      // 가능한 짝에 많이 들어 있는 요일(양 끝 날 등)이 더 자주 나오지 않도록, 들어 있는 짝 수의 역수로 가중해 고릅니다.
      const weight = days.map((d) => 1 / pool.filter((s) => s.combo.includes(d)).length);
      let roll = rng() * weight.reduce((a, b) => a + b, 0);
      let at = 0;
      while (at < days.length - 1 && roll >= weight[at]) roll -= weight[at++];
      const day = days[at];
      chosen.push(day);
      pool = pool.filter((s) => s.combo.includes(day));
    }
    return { picked: chosen.sort((a, b) => (a.date < b.date ? -1 : 1)), short: false };
  }
  const widest = Math.max(...scored.map((s) => s.minDiff));
  return { picked: pick(scored.filter((s) => s.minDiff === widest)).combo, short: true };
}

type BathPlan = {
  on: Set<number>;
  generated: Set<number>;
  quotaText: string;
  /** 방문(index)별로 보고서에 알릴 말 */
  warnAt: Map<number, string[]>;
  /** 기본 까닭 대신 쓸 까닭(특이사항에 목욕 말이 있어서 켠 날 등) */
  reasons: Map<number, string>;
};

/**
 * 목욕도움을 어느 날에 켤지 정합니다.
 *
 * 이미 켜져 있는 날을 먼저 셈에 넣습니다. 요양요원이 실제로 적어 둔 것을
 * 우리가 지우고 다른 날로 옮기는 일이 없도록 하기 위해서입니다.
 *
 * 기준표 비고(2026-11-25): 목욕 문구가 있는 날은 켠다 / 문구가 있는 날만 켠다 / 3일 간격 / 요일 고정 / 날짜 이후 규칙 바뀜.
 * 주 2회는 비고가 없어도 날짜 사이를 3일 이상 벌립니다(예전의 월~수·목~일 구간 나누기를 대체).
 */
function planBath(visits: Observation[], standard: Standard, options: PlanOptions): BathPlan {
  // on 에 들지 않은 날에 목욕이 켜져 있으면 '기준보다 많다'는 뜻입니다.
  // 그 처리는 바깥(plan)에서 한곳으로 모아 합니다.
  const on = new Set<number>();
  const generated = new Set<number>();
  const warnAt = new Map<number, string[]>();
  const reasons = new Map<number, string>();
  const warn = (index: number, text: string) => warnAt.set(index, [...(warnAt.get(index) ?? []), text]);
  const result = (quotaText: string): BathPlan => ({ on, generated, quotaText, warnAt, reasons });

  const rule = standard.bath;
  const note = parseBathNote(standard.note);
  // 앱이 넣은 자동 문구(「…목욕도움」)는 선생님이 쓴 목욕 기록이 아니므로 목욕 문구 찾기에서 뺍니다.
  const autoPhrases = autoNotePhrases(options);
  const bathWord = (v: Observation) => findWord(stripAutoNote(v.note, autoPhrases) ?? v.note, options.bathKeywords);
  const isOn = (v: Observation) => v.checked[BATH_ITEM] === true;
  const byDate = (a: Observation, b: Observation) => (a.date < b.date ? -1 : 1);

  // '없음'이면 기준상 목욕이 없는 분이라 아무 날도 켜지 않습니다.
  if (rule.kind === "모름" || rule.kind === "없음") return result(bathRuleText(rule));

  if (rule.kind === "매일") {
    for (const v of visits) on.add(v.index);
    return result("매일");
  }

  // 비고의 「목욕 문구가 있을때만 몸씻기에 체크」는 강용호·임영남·허덕자 개별 규칙이 아니라 모든 어르신에게 적용되는 대전제입니다
  // (현장 지시 2026-11-26). 그래서 어르신 개별로 따로 처리하지 않고, 아래 공통 규칙(목욕 문구 날 인정, 선생님 체크 인정, 필요시는 자동 배정 없음)을 따릅니다.

  // 「몸씻기는 화요일,토요일 체크」: 정해 둔 요일의 방문만 켭니다.
  if (note?.days?.length) {
    const names = note.days.map((d) => DOW_CHARS[d] + "요일").join("·");
    for (const v of visits) {
      if (!note.days.includes(dowOf(v.date))) continue;
      on.add(v.index);
      if (!isOn(v)) generated.add(v.index);
    }
    return result("비고: " + names);
  }

  // 기준표 몸씻 칸이 「필요시」: 목욕 문구가 있는 날만 체크하고 나머지는 해제 대상입니다(현장 지시 2026-11-26·12-03).
  // 필수 체크가 아니라서 자동 배정은 하지 않습니다. 문구가 없는 날의 체크는 '기준보다 많은 것'이라
  // 「기준보다 많은 목욕도움 해제」를 켠 때만 끄고, 아니면 알려만 드립니다(바깥 plan 의 처리).
  if (rule.kind === "필요시") {
    for (const v of visits) {
      const hit = bathWord(v);
      if (hit) {
        on.add(v.index);
        reasons.set(v.index, "특이사항에 '" + hit + "' 기록 (기준표 몸씻 칸 필요시: 목욕 문구가 있는 날만 체크, 자동 배정 안 함)");
      } else if (isOn(v)) {
        reasons.set(v.index, "기준표 몸씻 칸 필요시인데 특이사항에 목욕 문구가 없는 날입니다(목욕 문구가 있는 날만 체크)");
      }
    }
    return result("필요시 — 목욕 문구가 있는 날만 체크(자동 배정 안 함)");
  }

  // 12/2부터 규칙이 바뀌는 비고: 바뀌는 날이 든 주부터 새 규칙(주 N회 채움)을 씁니다.
  const ruleAt = (date: string) => {
    const sw = note?.switchAt;
    if (sw && weekKey(date) >= weekKey(nearestDate(sw.month, sw.day, date))) {
      return { rule: { kind: "주", times: sw.times } as BathRule, gap: undefined as number | undefined, keywordOn: true, switched: true };
    }
    const twice = rule.kind === "주" && rule.times === 2;
    return {
      rule,
      gap: twice ? note?.gap ?? options.bathGapDays : note?.gap,
      keywordOn: true, // 현장 규칙(2026-11-25): 특이사항에 목욕 말이 있는 날은 횟수와 상관없이 켠다
      switched: false,
    };
  };

  // 주 단위인지 달 단위인지에 따라 묶는 기준이 다릅니다.
  const buckets = new Map<string, Observation[]>();
  for (const v of visits) {
    const r = ruleAt(v.date).rule;
    const key = r.kind === "주" ? weekKey(v.date) : monthKey(v.date);
    const same = buckets.get(key) ?? [];
    same.push(v);
    buckets.set(key, same);
  }

  const quotas: string[] = [];
  for (const [key, bucket] of [...buckets].sort(([a], [b]) => (a < b ? -1 : 1))) {
    bucket.sort(byDate);
    const eff = ruleAt(bucket[0].date);
    const r = eff.rule;

    const rng = makeRng(options.seed + "|" + standard.name + "|" + key);
    let quota: number;
    if (r.kind === "필요시") {
      const [min, max] = options.asNeededPerMonth;
      quota = min + Math.floor(rng() * (Math.max(min, max) - min + 1));
    } else if (r.kind === "주" || r.kind === "월") {
      quota = r.times;
    } else {
      continue;
    }
    quotas.push(key + " " + quota + "회" + (eff.switched ? "(비고로 바뀜)" : ""));

    const chosen = new Set<Observation>();
    // 1) 선생님이 이미 체크한 날을 먼저 횟수 안에 넣습니다(특이사항에 문구가 없어도 선생님이 한 것이 우선입니다, 2026-11-26).
    //    횟수보다 많이 체크했으면 목욕 말이 있는 날, 그다음 빠른 날부터 남기고 나머지는 바깥에서 '기준보다 많다'고 알립니다.
    const checkedDays = bucket
      .filter(isOn)
      .sort((a, b) => Number(!!bathWord(b)) - Number(!!bathWord(a)) || byDate(a, b));
    for (const v of checkedDays) {
      if (chosen.size < quota) chosen.add(v);
    }
    // 2) 목욕 문구가 있는 날은 횟수와 상관없이 켭니다(실제 목욕이 있었다는 기록).
    if (eff.keywordOn) {
      for (const v of bucket) {
        const hit = bathWord(v);
        if (!hit) continue;
        chosen.add(v);
        if (!isOn(v)) reasons.set(v.index, "특이사항에 '" + hit + "' 기록 (현장 규칙: 특이사항에 목욕 말이 있는 날은 횟수와 상관없이 체크)");
      }
    }

    // 모자라면 채웁니다. 이미 기준만큼(또는 그 이상) 있으면 더 켜지 않습니다.
    const need = quota - chosen.size;
    if (need > 0) {
      const candidates = bucket.filter((v) => !chosen.has(v));
      let picked: Observation[];
      if (eff.gap && quota === 2) {
        const res = chooseWithGap(candidates, [...chosen], need, eff.gap, rng);
        picked = res.picked;
        if (res.short && picked.length) {
          for (const v of picked) {
            warn(v.index, "방문일이 적어 " + eff.gap + "일 간격을 둘 수 없었습니다. 가장 많이 벌어진 날로 배정했습니다.");
          }
        }
      } else {
        const indexes = chooseVisits(candidates.map((v) => v.index), need, rng, r.kind !== "필요시");
        picked = candidates.filter((v) => indexes.includes(v.index));
      }
      for (const v of picked) {
        chosen.add(v);
        // 규칙만 보고 만들어 낸 날입니다. 보고서에서 따로 표시합니다.
        generated.add(v.index);
      }
    }

    // 이미 켜진 두 날이 너무 붙어 있으면 고치지 않고 알립니다.
    if (eff.gap && quota === 2) {
      const days = [...chosen].sort(byDate);
      for (let i = 1; i < days.length; i++) {
        if (dayNum(days[i].date) - dayNum(days[i - 1].date) < eff.gap && isOn(days[i]) && isOn(days[i - 1])) {
          warn(days[i].index, "목욕도움 두 날(" + days[i - 1].date.slice(5) + "·" + days[i].date.slice(5) + ")이 " + eff.gap + "일 간격보다 가깝습니다. 수정하지 않았습니다.");
        }
      }
    }
    for (const v of chosen) on.add(v.index);
  }

  const gapText = (rule.kind === "주" && rule.times === 2 ? note?.gap ?? options.bathGapDays : note?.gap) || 0;
  const text =
    bathRuleText(rule) +
    (gapText ? " · " + gapText + "일 간격" : "") +
    " · 목욕 문구일 켬" +
    (note?.switchAt ? " · " + note.switchAt.month + "/" + note.switchAt.day + "부터 주 " + note.switchAt.times + "회" : "");
  return result(text + " (" + quotas.join(" · ") + ")");
}

const obs0 = (o: Observation, label: string) => o.checked[label];

/** 포털에서 본 것과 기준표를 견주어 바꿀 목록을 만듭니다. */
export function plan(
  standards: StandardsResult,
  observations: Observation[],
  options: PlanOptions = DEFAULT_PLAN_OPTIONS
): PlanResult {
  const problems: string[] = [];
  const changes = new Map<number, Change>();

  const changeFor = (obs: Observation, standard?: Standard): Change => {
    let existing = changes.get(obs.index);
    if (!existing) {
      existing = { observation: obs, standard, sets: [], warnings: [] };
      changes.set(obs.index, existing);
    }
    return existing;
  };

  // 「자동 문구 일괄 삭제」: 앱이 예전에 넣은 문구만 지우고 나머지는 점검하지 않습니다.
  if (options.clearAutoNote) {
    const phrases = autoNotePhrases(options);
    for (const obs of observations) {
      if (obs.problem) continue;
      const to = stripAutoNote(obs.note, phrases);
      if (to == null) continue;
      const change = changeFor(obs);
      change.noteReplace = { from: obs.note ?? "", to };
      // 문구가 들어 있던 줄은 앱이 켠 몸씻기이므로 함께 해제합니다(2026-11-26 사용자 요청).
      // 문구 말고 다른 글이 함께 있으면 선생님이 쓴 기록일 수 있어 몸씻기는 그대로 두고 알립니다.
      if (obs.checked[BATH_ITEM] === true) {
        if (isBlankNote(to)) {
          change.sets.push({ label: BATH_ITEM, from: true, to: false, why: "앱이 자동 문구와 함께 켠 몸씻기라 문구를 지울 때 함께 해제합니다" });
        } else {
          change.warnings.push("자동 문구 말고 다른 글(" + to + ")이 함께 적혀 있어 몸씻기는 해제하지 않았습니다. 직접 확인해 주십시오.");
        }
      }
    }
    return { changes: [...changes.values()].sort((a, b) => a.observation.index - b.observation.index), problems };
  }

  // 어르신별로 묶습니다. 목욕 횟수는 하루만 보고는 정할 수 없기 때문입니다.
  const byPerson = new Map<string, Observation[]>();
  for (const obs of observations) {
    const same = byPerson.get(obs.name) ?? [];
    same.push(obs);
    byPerson.set(obs.name, same);
  }

  for (const [name, visits] of byPerson) {
    visits.sort((a, b) => (a.date < b.date ? -1 : 1));

    const readableAll = visits.filter((v) => !v.problem);
    for (const v of visits) {
      if (v.problem) changeFor(v).warnings.push("상세를 읽지 못했습니다: " + v.problem);
    }
    if (!readableAll.length) continue;

    // 선생님마다 시간표가 다른 어르신(일반요양·가족요양 등)은 방문마다 그 선생님 줄을 씁니다.
    const stdOf = (obs: Observation) => findStandard(standards, name, obs.worker);
    if (!stdOf(readableAll[0])) {
      problems.push(
        name + " — 기준표에 없는 성함입니다 (" + visits.length + "건). 손대지 않았습니다."
      );
      for (const v of readableAll) changeFor(v).warnings.push("기준표에 없는 성함입니다.");
      continue;
    }
    const readable: Observation[] = [];
    const skippedWhy = new Map<string, number>();
    for (const v of readableAll) {
      const std = stdOf(v)!;
      if (std.unusable) {
        changeFor(v, std).warnings.push(std.unusable);
        skippedWhy.set(std.unusable, (skippedWhy.get(std.unusable) ?? 0) + 1);
      } else {
        readable.push(v);
      }
    }
    for (const [why, count] of skippedWhy) problems.push(name + " — " + why + " (" + count + "건)");
    if (!readable.length) continue;

    // 목욕 횟수는 어르신 한 분 단위로 셉니다. 대표 줄을 하나 잡고, 줄마다 목욕 규칙이 다르면 목욕은 손대지 않습니다.
    const standard = stdOf(readable[0])!;
    const bathRulesAgree = readable.every((o) => {
      const t = stdOf(o)!;
      return bathRuleText(t.bath) === bathRuleText(standard.bath) && t.note === standard.note;
    });

    /* 1) 목욕도움 말고 나머지 항목. 방문할 때마다 기준과 같아야 합니다. */
    for (const obs of readable) {
      const obsStd = stdOf(obs)!;
      const change = changeFor(obs, obsStd);
      for (const key of Object.keys(ITEM_TARGETS) as ItemKey[]) {
        if (key === "몸씻기") continue; // 목욕은 아래에서 따로 셈합니다
        // 가족케어는 가사 및 일상생활지원(식사준비 묶음·개인활동지원)을 기록하지 않습니다. 기준표 칸과 상관없이 끕니다.
        const familyBlock = !!obsStd.family && (key === "식사준비" || key === "개인활동");
        if (key === "개인활동" && !obsStd.family && parseActivityRule(obsStd.note)) continue; // 아래 3)에서 특이사항으로 따로 정합니다
        const desired = familyBlock ? false : obsStd.items[key];
        if (desired === undefined) continue; // 기준표가 비어 있으면 손대지 않습니다

        for (const label of ITEM_TARGETS[key]) {
          const current = obs.checked[label];
          if (current === undefined) {
            change.warnings.push("화면에서 '" + label + "' 항목을 찾지 못했습니다.");
            continue;
          }
          if (current === desired) continue;
          change.sets.push({
            label,
            from: current,
            to: desired,
            why: familyBlock
              ? "가족케어(기준표 " + obsStd.excelRow + "줄)는 가사 및 일상생활지원을 기록하지 않습니다"
              : "기준표 " + obsStd.excelRow + "줄 '" + key + "' = " + (desired ? "체크" : "해제"),
          });
        }
      }
    }

    /* 1-2) 개인활동지원: 기준표 비고에 개인활동 규칙이 있는 어르신은 비고대로 정합니다(2026-11-25 새 기준표).
            ① 「체크 안함」이면 켜지 않음 ② 특이사항에 동행 문구(또는 비고의 정해진 요일)가 있는 날은 켬
            ③ 「주 N회」가 있으면 그 주 합계를 N회에 맞춰 모자란 몫은 문구 없는 날로 채움(하루치 점검에서는 채우지 않음) */
    {
      const label = ITEM_TARGETS.개인활동[0];
      const groups = new Map<string, Observation[]>(); // 같은 기준표 줄 · 같은 주
      for (const obs of readable) {
        const obsStd = stdOf(obs)!;
        if (obsStd.family) continue; // 가족케어는 위 1)에서 개인활동지원을 끕니다
        if (!parseActivityRule(obsStd.note)) continue;
        const key = obsStd.excelRow + "|" + weekKey(obs.date);
        groups.set(key, [...(groups.get(key) ?? []), obs]);
      }
      for (const [groupKey, group] of groups) {
        const obsStd = stdOf(group[0])!;
        const rule = parseActivityRule(obsStd.note)!;
        const rowText = "기준표 " + obsStd.excelRow + "줄 비고 '" + (rule.kind === "조건" ? rule.text : "개인활동 체크 안함") + "'";
        const vs: Observation[] = [];
        for (const v of group) {
          if (v.checked[label] === undefined) changeFor(v, obsStd).warnings.push("화면에서 '" + label + "' 항목을 찾지 못했습니다.");
          else vs.push(v);
        }
        if (!vs.length) continue;
        const isOn = (v: Observation) => v.checked[label] === true;

        if (rule.kind === "없음") {
          for (const v of vs) {
            if (!isOn(v)) continue;
            if (options.activityForceOff) {
              changeFor(v, obsStd).sets.push({ label, from: true, to: false, why: "기준표 비고가 '개인활동 체크 안함'이라 개인활동지원을 끕니다" });
            } else {
              changeFor(v, obsStd).warnings.push("기준표 비고가 '개인활동 체크 안함'인데 개인활동지원이 켜져 있습니다. 확인이 필요합니다(끄지 않았습니다).");
            }
          }
          continue;
        }

        const cap = rule.perWeek;
        const enforceCap = cap !== null && !options.skipBath; // 하루치만 보면 그 주 횟수를 알 수 없습니다
        const hitOf = (v: Observation) =>
          activityHit(v.note, rule, options.activityKeywords) ??
          (rule.days.includes(dowOf(v.date)) ? DOW_CHARS[dowOf(v.date)] + "요일" : undefined);
        let used = vs.filter(isOn).length;
        const turnedOn = new Set<number>();

        // 문구(또는 정해진 요일)가 있는 날을 켭니다.
        for (const v of vs) {
          if (isOn(v)) continue;
          const hit = hitOf(v);
          if (!hit) continue;
          if (enforceCap && used >= cap!) {
            changeFor(v, obsStd).warnings.push("특이사항에 '" + hit + "' 기록이 있으나 그 주 개인활동이 이미 " + used + "회라 기준표 비고(주 " + cap + "회)를 넘어 켜지 않았습니다.");
            continue;
          }
          used++;
          turnedOn.add(v.index);
          changeFor(v, obsStd).sets.push({ label, from: false, to: true, why: rowText + " + " + (hit.endsWith("요일") ? "정해 둔 요일(" + hit + ")" : "특이사항에 '" + hit + "' 기록") });
        }

        // 「주 N회」에 모자라면 문구 없는 날로 채웁니다.
        // 현장 지시(2026-11-26): ① 목욕이 있는 날은 피해서 채움 ② 한 주를 월~수 / 목~일 두 덩이로 보고 덩이마다 고르게
        //                        ③ 그 주 방문이 2번 이하이면 주 2회 이상이라도 1번만 채움
        if (enforceCap && used < cap!) {
          const fillCap = vs.length <= 2 ? Math.min(cap!, 1) : cap!;
          const need = fillCap - used;
          if (need > 0) {
            const autoPhrases = autoNotePhrases(options);
            const hasBath = (v: Observation) =>
              v.checked[BATH_ITEM] === true || !!findWord(stripAutoNote(v.note, autoPhrases) ?? v.note, options.bathKeywords);
            const open = vs.filter((v) => !isOn(v) && !turnedOn.has(v.index));
            const rng = makeRng(options.seed + "|" + obsStd.name + "|개인활동|" + groupKey);
            const early = (v: Observation) => dowOf(v.date) <= 2; // 월~수
            const blockCount = [0, 0]; // [월~수, 목~일] 이미 켜진 날
            for (const v of vs) if (isOn(v) || turnedOn.has(v.index)) blockCount[early(v) ? 0 : 1]++;
            const picked = new Set<number>();
            const take = (pool: Observation[], want: number) => {
              const left = pool.slice();
              while (want > 0 && left.length) {
                const blocks = [left.filter((v) => early(v)), left.filter((v) => !early(v))];
                const usable = [0, 1].filter((b) => blocks[b].length);
                const low = Math.min(...usable.map((b) => blockCount[b]));
                const best = usable.filter((b) => blockCount[b] === low);
                const b = best[Math.floor(rng() * best.length)];
                const v = blocks[b][Math.floor(rng() * blocks[b].length)];
                picked.add(v.index);
                blockCount[b]++;
                left.splice(left.indexOf(v), 1);
                want--;
              }
              return want;
            };
            const rest = take(open.filter((v) => !hasBath(v)), need); // 목욕 없는 날 먼저
            if (rest > 0) take(open.filter((v) => hasBath(v) && !picked.has(v.index)), rest); // 모자라면 목욕 있는 날도
            const shortNote = fillCap < cap! ? " (그 주 방문이 " + vs.length + "번이라 1번만)" : "";
            for (const v of vs) {
              if (!picked.has(v.index)) continue;
              changeFor(v, obsStd).sets.push({ label, from: false, to: true, why: rowText + " — 주 " + cap + "회에 모자라 규칙으로 채움" + shortNote, generated: true });
            }
          }
        }

        // 켜져 있는데 비고와 맞지 않는 것: 문구만 보는 규칙은 문구 없는 날, 횟수 규칙은 횟수를 넘는 몫
        const on = vs.filter(isOn);
        if (cap === null) {
          for (const v of on) {
            if (hitOf(v)) continue;
            if (options.activityForceOff) {
              changeFor(v, obsStd).sets.push({ label, from: true, to: false, why: "특이사항에 동행 기록이 없어 개인활동지원을 끕니다(" + rowText + ")" });
            } else {
              changeFor(v, obsStd).warnings.push("특이사항에 동행 기록이 없는데 개인활동지원이 켜져 있습니다(" + rowText + "). 확인 필요(끄지 않았습니다).");
            }
          }
        } else if (enforceCap && on.length > cap) {
          // 문구가 있는 날은 남기고, 문구 없는 날 가운데 남길 날을 무작위(고르게)로 뽑아 나머지를 끕니다.
          // 예전에는 늦은 날부터 꺼서 늘 앞쪽(월·화)만 남았습니다(2026-11-26).
          const plain = on.filter((v) => !hitOf(v));
          const keepNeed = Math.max(0, cap! - (on.length - plain.length));
          const keepRng = makeRng(options.seed + "|" + obsStd.name + "|개인활동삭제|" + groupKey);
          const kept = new Set(chooseVisits(plain.map((v) => v.index), keepNeed, keepRng, true));
          const extras = plain.filter((v) => !kept.has(v.index));
          for (const v of extras) {
            if (options.activityForceOff) {
              changeFor(v, obsStd).sets.push({ label, from: true, to: false, why: "그 주 개인활동이 " + on.length + "회라 " + rowText + " 을(를) 넘어 끕니다" });
            } else {
              changeFor(v, obsStd).warnings.push("그 주 개인활동지원이 " + on.length + "회로 기준표 비고(주 " + cap + "회)보다 많습니다. 확인 필요(끄지 않았습니다).");
            }
          }
        }
      }
    }

    if (options.skipBath) continue;

    /* 2) 목욕도움. 기준표 비고에 차량목욕이라 적혀 있으면 손대지 않습니다. */
    if (!bathRulesAgree) {
      for (const obs of readable) {
        changeFor(obs, stdOf(obs)!).warnings.push(
          "기준표 줄마다 목욕 규칙이 달라 목욕도움은 손대지 않았습니다."
        );
      }
      continue;
    }
    const skipReason = options.bathSkipNotes.find((word) => standard.note.includes(word));
    if (skipReason) {
      for (const obs of readable) {
        changeFor(obs, standard).warnings.push(
          "기준표 비고가 '" + standard.note + "' 이라 목욕도움은 손대지 않았습니다."
        );
      }
      continue;
    }
    if (standard.bath.kind === "모름") {
      for (const obs of readable) {
        changeFor(obs, standard).warnings.push(
          "기준표 '몸씻' 칸이 " + bathRuleText(standard.bath) + " 이라 목욕도움은 손대지 않았습니다."
        );
      }
      continue;
    }

    const bath = planBath(readable, standard, options);
    for (const obs of readable) {
      const change = changeFor(obs, standard);
      const current = obs.checked[BATH_ITEM];
      if (current === undefined) {
        change.warnings.push("화면에서 '" + BATH_ITEM + "' 항목을 찾지 못했습니다.");
        continue;
      }

      const wanted = bath.on.has(obs.index);
      const madeUp = bath.generated.has(obs.index);
      for (const text of bath.warnAt.get(obs.index) ?? []) change.warnings.push(text);

      if (wanted && !current) {
        const own = bath.reasons.get(obs.index);
        change.sets.push({
          label: BATH_ITEM,
          from: false,
          to: true,
          why:
            "기준표 " + standard.excelRow + "줄 몸씻 " + bath.quotaText +
            (own ? " — " + own : madeUp ? " — 규칙에 따라 이 날로 배정" : ""),
          generated: madeUp,
        });
        // 규칙으로 새로 켠 날은 특이사항이 비어 있을 때만 까닭을 남깁니다. 무슨 글이든 적혀 있으면 고치지 않습니다.
        if (madeUp && isBlankNote(obs.note)) {
          change.noteAppend = options.asNeededNote;
        }
      } else if (!wanted && current) {
        // 기준보다 많습니다. 기본은 알려만 드립니다. 요양요원이 실제로
        // 해 드린 목욕을 우리가 지우면 그편이 더 큰 잘못이기 때문입니다.
        if (options.removeExtraBath) {
          change.sets.push({
            label: BATH_ITEM,
            from: true,
            to: false,
            why: bath.reasons.get(obs.index) ?? "기준표 " + standard.excelRow + "줄 몸씻 " + bath.quotaText + " 을(를) 넘습니다",
          });
        } else {
          const own = bath.reasons.get(obs.index);
          change.warnings.push(
            own
              ? own + ". 끄지 않았습니다."
              : "목욕도움이 기준(" + bathRuleText(standard.bath) + ")보다 많습니다. 끄지 않았습니다."
          );
        }
      }
    }
  }

  const list = [...changes.values()].sort((a, b) => a.observation.index - b.observation.index);
  return { changes: list, problems };
}


/* ── 시간배분 점검 ─────────────────────────────────────────── */

/**
 * 포털 목록의 항목별 제공시간 열(LTCP_ITEM_OFFR_TM1~8)이 어느 항목인지.
 *
 * 2026-10-21 실제 점검(170줄)으로 확인: 총시간이 기준 합과 맞는 110줄 중 106줄(96%)이
 * 1번 신체·3번 가사·4번 정서와 일치했고, 어긋난 것은 인지형 어르신과 실제 불일치였습니다.
 * 2번은 인지, 5번은 '일상생활 함께하기', 6번은 '인지행동변화 관리'입니다(팝업 입력칸 msk_ltcItemOffrTm1~6 과 같은 순서,
 * 5·6번은 소거법과 박춘자 10/2 한 줄로 확인).
 * 기준표에 칸이 없는 2번·5~8번은 '기타'로 묶어 봅니다.
 */
export const TM_SLOT = { phy: 0, cog: 1, house: 2, emo: 3 } as const;

/** "2026.10.19\r\n08:55:59" 같은 두 시각 사이의 분(초는 버림). 읽지 못하면 null. */
function minutesBetween(fr: string | undefined, to: string | undefined): number | null {
  const re = /(\d{4})\D(\d{1,2})\D(\d{1,2})\D+(\d{1,2}):(\d{2}):(\d{2})/;
  const a = re.exec(fr ?? "");
  const b = re.exec(to ?? "");
  if (!a || !b) return null;
  const at = Date.UTC(+a[1], +a[2] - 1, +a[3], +a[4], +a[5], +a[6]);
  const bt = Date.UTC(+b[1], +b[2] - 1, +b[3], +b[4], +b[5], +b[6]);
  const m = Math.floor((bt - at) / 60000);
  return m > 0 ? m : null;
}

/**
 * 5등급(인지형) 어르신인지. 인정등급 값 모양을 아직 못 봐서 코드와 이름에서 폭넓게 찾습니다.
 * strict=false 면 기준표가 '인지활동형'(항목 표시 없음)으로 본 분도 같은 취급을 합니다.
 * 체크를 끄는 규칙처럼 잘못 판단하면 안 되는 곳에서는 strict=true (등급만 봅니다).
 */
export function isCognitiveObs(obs: Observation, std?: Standard, strict = false): boolean {
  const g = (obs.grade ?? "").replace(/\s/g, "");
  const gn = (obs.gradeNm ?? "").replace(/\s/g, "");
  if (/^0?5$/.test(g) || /5등급/.test(gn)) return true;
  if (strict) return false;
  return !!std?.unusable && /인지활동형/.test(std.unusable);
}

/**
 * 등급에 따른 체크 규칙(2026-11-09 사용자 지시).
 *   - 5등급은 인지자극활동·일상생활 함께하기(분 칸)만 쓰므로, 몸 쪽 체크 항목(개인위생~개인활동지원)은 모두 꺼져 있어야 한다.
 * (「정서 0분이면 개인활동지원은 꺼져 있어야 한다」는 규칙은 2026-11-25 폐지했습니다. 개인활동지원 체크는
 *  「가사 및 일상생활지원」 묶음 항목이라 정서 시간과 무관합니다.)
 * 기준표와 부딪치면 이 규칙이 이깁니다. 반영 전 보고서에서 이유와 함께 보여 드립니다.
 * 반드시 시간 고치기(attachTimeFixes) 뒤에 부르세요(고친 뒤의 정서 분을 봅니다).
 */
export function applyGradeRules(
  changes: Change[],
  observations: Observation[],
  standards: StandardsResult
): { cognitiveOff: number; familyOff: number } {
  const byIndex = new Map<number, Change>();
  for (const c of changes) byIndex.set(c.observation.index, c);
  const ALL_BOXES = (Object.keys(ITEM_TARGETS) as ItemKey[]).flatMap((k) => ITEM_TARGETS[k]);
  const stat = { cognitiveOff: 0, familyOff: 0 };
  // 가족케어는 가사 및 일상생활지원(식사준비 묶음·개인활동지원)을 절대 기록하지 않습니다(2026-11-26).
  const FAMILY_BOXES = [...ITEM_TARGETS.식사준비, ...ITEM_TARGETS.개인활동];

  const force = (obs: Observation, label: string, why: string): boolean => {
    const cur = obs.checked[label];
    if (cur === undefined) return false;
    let change = byIndex.get(obs.index);
    const planned = change?.sets.find((s) => s.label === label);
    // 이미 꺼져 있는데 기준표가 켜라고 했다면 그 계획을 지웁니다.
    if (!cur) {
      if (planned && planned.to) {
        change!.sets = change!.sets.filter((s) => s !== planned);
        change!.warnings.push("'" + label + "' 켜기를 취소했습니다: " + why);
      }
      return false;
    }
    if (planned) {
      if (!planned.to) return false; // 이미 끄기로 계획됨
      planned.to = false;
      planned.why = why + " (기준표보다 우선)";
      return true;
    }
    if (!change) {
      change = { observation: obs, sets: [], warnings: [] };
      changes.push(change);
      byIndex.set(obs.index, change);
    }
    change.sets.push({ label, from: true, to: false, why });
    return true;
  };

  for (const obs of observations) {
    if (obs.problem) continue;
    if (isCognitiveObs(obs, undefined, true)) {
      for (const label of ALL_BOXES) {
        if (force(obs, label, "5등급은 인지자극활동·일상생활 함께하기만 기록합니다")) stat.cognitiveOff++;
      }
      continue;
    }
    if (findStandard(standards, obs.name, obs.worker)?.family) {
      for (const label of FAMILY_BOXES) {
        if (force(obs, label, "가족케어는 가사 및 일상생활지원을 기록하지 않습니다")) stat.familyOff++;
      }
    }
  }

  changes.sort((a, b) => a.observation.index - b.observation.index);
  return stat;
}

/** 기준표와 이 분 수 이하로 다르면 같은 것으로 봅니다(실제 방문은 몇 분씩 늘고 줆). */
export const TIME_TOLERANCE_MIN = 5;

export type TimeIssue = {
  /** 목록에서의 줄 번호(Observation.index) */
  index: number;
  name: string;
  date: string;
  worker: string;
  total: number | null;
  actual: { phy: number; emo: number; house: number; other: number };
  /** 기준표를 쓸 수 없는 어르신은 null (금지 항목만 본 줄) */
  expected: { phy: number | null; emo: number | null; house: number | null };
  reasons: string[];
  grade?: string;
  /** 고칠 수 있으면 지금 값과 고칠 값(분 칸 1~6번 순서). 합계는 총시간과 같습니다. */
  fix?: { from: number[]; to: number[] };
  /** 고치지 않고 사람이 보게 하는 까닭 */
  skipWhy?: string;
};

export type TimeCheck = {
  /** 시간을 비교해 본 줄 수 */
  compared: number;
  /** 기준표에 없거나 쓸 수 없어 못 본 줄 */
  noStandard: number;
  /** 열 대응이 맞지 않아 보여 못 본 줄(합계가 총시간과 안 맞음 등) */
  unsure: number;
  /** 열 대응 자체를 믿을 수 없어 점검을 통째로 건너뛰었는지 */
  skippedAll: boolean;
  issues: TimeIssue[];
  notes: string[];
};

/**
 * 시간배분을 점검합니다. 읽기만 하고 포털에는 아무것도 쓰지 않습니다.
 *
 * 기준(기록지 작성과 같은 규칙):
 *   - 정서·가사는 기준표 값 그대로
 *   - 총시간이 기준 합(신체+정서+가사) 이상이면 신체 = 총시간 − 정서 − 가사 (초과분은 신체에)
 *   - 총시간이 기준 합에 못 미쳐도 같은 공식을 씁니다(2026-10-21 사용자 결정). 다만 총시간이 정서+가사보다 적으면
 *     신체가 음수가 되므로 계산하지 않고 직접 확인으로 남깁니다.
 *   - 인지·일상생활 함께하기·인지행동변화 등 기준표에 없는 항목에 시간이 있으면 알림
 */
export function checkTimes(standards: StandardsResult, observations: Observation[]): TimeCheck {
  const out: TimeCheck = { compared: 0, noStandard: 0, unsure: 0, skippedAll: false, issues: [], notes: [] };
  const withTimes = observations.filter((o) => !o.problem && o.times && o.times.tm.some((v) => v != null));
  if (!withTimes.length) {
    out.skippedAll = true;
    out.notes.push("목록에서 항목별 제공시간을 읽지 못해 시간배분은 점검하지 않았습니다.");
    return out;
  }

  type Ready = { obs: Observation; v: number[]; total: number };
  const ready: Ready[] = [];
  for (const obs of withTimes) {
    const t = obs.times!;
    const v = t.tm.map((x) => x ?? 0);
    const sum = v.reduce((a, b) => a + b, 0);
    // 실제 총시간: 팝업에 보이는 값, 없으면 종료−시작(분 미만 버림). 목록의 '총시간'은 항목 합계일 뿐이라
    // 쓰지 않습니다(2026-10-21: 484줄 전부 합계와 같았고, 실제 총시간과 1분 어긋난 줄을 포털이 저장하지 않음).
    // 항목이 하나도 없으면 시간이 기록되지 않은 줄입니다.
    const total = sum === 0 ? 0 : (obs.popupTotal ?? minutesBetween(t.fr, t.to) ?? sum);
    // 항목 합이 총시간과 크게(5분 넘게) 다르면 열 대응이나 총시간을 믿을 수 없어 이 줄은 건너뜁니다.
    // (1~5분 차이는 입력 실수이므로 아래에서 알리고 고칩니다.)
    if (sum > 0 && Math.abs(sum - total) > TIME_TOLERANCE_MIN) {
      out.unsure++;
      continue;
    }
    ready.push({ obs, v, total });
  }

  // 믿을 수 있는 줄이 절반도 안 되면 열 대응이 틀렸다고 보고 통째로 건너뜁니다.
  if (ready.length < withTimes.length / 2) {
    out.skippedAll = true;
    out.notes.push(
      "항목별 시간의 합이 총시간과 맞는 줄이 " + ready.length + "/" + withTimes.length +
        "건뿐이라 열 대응(LTCP_ITEM_OFFR_TM1~8)이 맞지 않는 것으로 보고 시간배분은 점검하지 않았습니다."
    );
    return out;
  }

  const isCognitive = (obs: Observation, std?: Standard): boolean => isCognitiveObs(obs, std);

  // 기준표와 상관없이 5등급이 아니면 0 이어야 하는 칸(오차 없음, 1분도 안 됨).
  const FORBIDDEN: { slot: number; label: string }[] = [
    { slot: TM_SLOT.cog, label: "인지자극활동" },
    { slot: 4, label: "일상생활 함께하기" },
    { slot: 5, label: "인지행동변화 관리" },
  ];

  for (const { obs, v, total } of ready) {
    const std = findStandard(standards, obs.name, obs.worker);
    const cognitive = isCognitive(obs, std);
    const reasons: string[] = [];
    let other = v.reduce((a, b) => a + b, 0) - v[TM_SLOT.phy] - v[TM_SLOT.emo] - v[TM_SLOT.house];

    if (!cognitive) {
      for (const f of FORBIDDEN) {
        if (v[f.slot] > 0) reasons.push(f.label + " " + v[f.slot] + "분 (5등급이 아니면 0이어야 함)");
      }
    }
    // 7·8번 열은 무엇인지 몰라 오차를 두고 알립니다.
    const rest = (v[6] ?? 0) + (v[7] ?? 0);
    if (!cognitive && rest > TIME_TOLERANCE_MIN) reasons.push("기준표에 없는 칸(7·8번 열)에 " + rest + "분");

    const usable = !!std && !std.unusable && !!std.minutes;
    let expected: TimeIssue["expected"] = { phy: null, emo: null, house: null };
    const actual = { phy: v[TM_SLOT.phy], emo: v[TM_SLOT.emo], house: v[TM_SLOT.house], other };

    if (cognitive) {
      // 5등급은 인지자극활동·일상생활 함께하기만 기록합니다(2026-11-26). 신체·가사·정서·인지행동변화 분이 있으면 알립니다.
      // 두 칸 사이를 어떻게 나눌지는 알 수 없어 자동으로 고치지 않습니다.
      out.compared++;
      const NOT_ALLOWED: [number, string][] = [
        [TM_SLOT.phy, "신체활동지원"], [TM_SLOT.house, "가사 및 일상생활지원"], [TM_SLOT.emo, "정서지원"], [5, "인지행동변화 관리"],
      ];
      for (const [slot, label] of NOT_ALLOWED) {
        if ((v[slot] ?? 0) > 0) reasons.push(label + " " + v[slot] + "분 (5등급은 인지자극활동·일상생활 함께하기만 기록)");
      }
    } else if (!usable) {
      out.noStandard++;
    } else if (total <= 0) {
      // 시간이 하나도 기록되지 않은 줄입니다. 항목별로 따지면 잡음이라 한 줄로 알립니다.
      out.compared++;
      reasons.length = 0;
      reasons.push("총시간 0분 — 시간이 기록되지 않았습니다(태그 확인)");
      expected = { phy: null, emo: std!.minutes!.emo, house: std!.minutes!.house };
    } else {
      out.compared++;
      const m = std!.minutes!;
      // 신체 = 총시간 − 정서 − 가사 (초과분·빼낸 분은 모두 신체로). 총시간이 모자란 줄도 같은 공식입니다.
      // 정서+가사가 총시간보다 크면 신체가 음수가 되므로 계산하지 않습니다.
      // 가족케어는 가사 및 일상생활지원을 기록하지 않으므로 가사는 기준표 값과 상관없이 0분입니다(2026-11-26).
      const houseWant = std!.family ? 0 : m.house;
      const rawPhy = total - m.emo - houseWant;
      const expectedPhy = rawPhy >= 0 ? rawPhy : null;
      expected = { phy: expectedPhy, emo: m.emo, house: houseWant };
      const off = (a: number, b: number) => Math.abs(a - b) > TIME_TOLERANCE_MIN;
      if (off(actual.emo, m.emo)) reasons.unshift("정서 " + actual.emo + "분 (기준 " + m.emo + "분)");
      if (std!.family ? actual.house > 0 : off(actual.house, m.house)) {
        reasons.unshift("가사 " + actual.house + "분 (" + (std!.family ? "가족케어는 0분이어야 함" : "기준 " + m.house + "분") + ")");
      }
      if (expectedPhy != null && off(actual.phy, expectedPhy)) {
        reasons.unshift("신체 " + actual.phy + "분 (총 " + total + "분 기준 " + expectedPhy + "분)");
      }
    }

    // 항목 합이 총시간과 1분이라도 다르면 포털이 저장을 받지 않습니다. 오차 없이 알립니다.
    const sumNow = v.reduce((a, b) => a + b, 0);
    if (!cognitive && total > 0 && sumNow !== total) {
      reasons.unshift("항목 합 " + sumNow + "분이 총시간 " + total + "분과 달라 포털이 저장하지 않습니다");
    }

    if (reasons.length) {
      // 고칠 값: 신체 = 총시간 − 정서 − 가사, 정서·가사는 기준표 값, 인지자극·함께하기·인지행동변화는 0.
      // (빼낸 분은 모두 신체로 갑니다.) 기준표를 못 쓰면 정서·가사는 그대로 두고 금지 칸의 분만 신체로 옮깁니다.
      const from6 = v.slice(0, 6);
      let fix: TimeIssue["fix"];
      let skipWhy: string | undefined;
      const sumAll = v.reduce((a, b) => a + b, 0);
      const forbidden = v[TM_SLOT.cog] + v[4] + v[5];
      if (cognitive) {
        skipWhy = "5등급은 인지자극활동·일상생활 함께하기 분 배분을 직접 확인해 주십시오";
      } else if ((v[6] ?? 0) + (v[7] ?? 0) > 0) {
        skipWhy = "7·8번 열에 시간이 있어 직접 확인해 주십시오";
      } else if (total <= 0) {
        skipWhy = "총시간이 0분이라 직접 확인해 주십시오";
      } else if (usable && expected.phy == null) {
        skipWhy = "총시간이 정서+가사보다 적어 신체를 계산할 수 없습니다. 직접 확인해 주십시오";
      } else if (usable) {
        fix = { from: from6, to: [expected.phy!, 0, expected.house!, expected.emo!, 0, 0] };
      } else if (forbidden > 0 || sumAll !== total) {
        // 기준표를 못 쓰는 줄: 정서·가사는 그대로 두고, 금지 칸의 분과 합계 차이를 신체로 옮깁니다.
        fix = { from: from6, to: [v[0] + forbidden + (total - sumAll), 0, v[2], v[3], 0, 0] };
      } else {
        skipWhy = "기준표를 쓸 수 없어 직접 확인해 주십시오";
      }
      if (fix) {
        const sumTo = fix.to.reduce((a, b) => a + b, 0);
        if (fix.to.some((n) => n < 0) || sumTo !== total) {
          skipWhy = "계산한 값의 합이 총시간과 맞지 않아 직접 확인해 주십시오";
          fix = undefined;
        } else if (fix.to.every((n, i) => n === fix!.from[i])) {
          fix = undefined; // 이미 같은 값
        }
      }
      out.issues.push({
        index: obs.index,
        name: obs.name, date: obs.date, worker: obs.worker, total,
        actual, expected, reasons,
        grade: [obs.grade, obs.gradeNm].filter(Boolean).join(" "),
        fix, skipWhy,
      });
    }
  }

  if (out.unsure) out.notes.push("합계가 총시간과 안 맞아 못 본 줄 " + out.unsure + "건");
  if (out.noStandard) out.notes.push("기준표에 없거나 쓸 수 없는 어르신이라 시간을 못 본 줄 " + out.noStandard + "건");
  return out;
}
