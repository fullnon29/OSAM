// 업무수행일지 PDF 의 「체크 표시」를 읽습니다.
//
// 포털이 만드는 일지 PDF 는 글자만 뽑으면 체크 표시가 사라집니다(유지/악화/호전, 제공/미제공,
// 변화 있음/없음이 모두 글자가 아니라 그림입니다). 체크 칸은 10×10 네모로, 표시는 그 안에
// 채워진 작은 도형으로 그려져 있어, 좌표를 맞춰 보면 어느 칸에 표시했는지 정확히 알 수 있습니다.
//
// 읽는 것
//   3항  수급자의 심신상태 및 환경변화 — 9개 항목의 유지/악화/호전
//   4항  급여제공계획 및 제공내용 확인 — 영역별 제공/미제공
//   5항  인지활동형프로그램 — 제공/미제공
//   7항  향후계획 — 서비스 욕구 변화, 심신상태 변화, 급여제공계획 유지/재작성
//   1항  방문 구분·장소, 2항 욕구조사에 표시한 항목 이름(참고용)
//
// 웹과 로컬 프로그램이 함께 쓰는 공용 모듈이라 server-only 가드를 두지 않습니다.

import { getDocumentProxy, getResolvedPDFJS } from "unpdf";

export type StatusMark = "유지" | "악화" | "호전";

export type WorklogChecks = {
  version: 1;
  /** 3항: 항목별 표시(표시가 없으면 null, 두 칸 이상이면 multi) */
  status: { label: string; mark: StatusMark | null; multi?: boolean }[];
  /** 4항·5항: 영역별 제공 여부(둘 다 비어 있으면 null — 그 영역은 계획에 없음)와 그 줄의 확인내용·미제공 사유 글 */
  provided: { area: string; mark: "제공" | "미제공" | null; text?: string }[];
  /** 7항 */
  future: {
    /** 서비스 욕구 변화: true 있음 / false 없음 / null 표시 없음 */
    needChange: boolean | null;
    /** 수급자 심신상태 등 변화 있음에 표시했는지 */
    conditionChange: boolean;
    /** 급여제공계획: 유지 / 재작성 / 표시 없음 */
    plan: "유지" | "재작성" | null;
  };
  /** 1항 */
  visit: { during: boolean | null; place: string | null; unable: string | null };
  /** 2항 욕구조사에 표시한 항목 이름(이름이 붙은 칸만) */
  needs: string[];
  /** 읽은 칸 수 / 표시된 칸 수 */
  boxes: number;
  checked: number;
  /** 서식이 예상과 달라 순서로 맞추지 못한 곳 */
  warnings: string[];
};

export const STATUS_LABELS = [
  "식사 및 영양상태",
  "보행",
  "신체기능",
  "배뇨·배변기능",
  "위생관리",
  "일상생활수행",
  "인지기능",
  "행동증상",
  "가족 및 생활환경",
] as const;

export const PROVIDED_AREAS_4 = [
  "신체활동지원",
  "인지관리지원",
  "정서지원",
  "일상생활·개인활동지원",
  "인지활동지원",
  "방문목욕",
  "방문간호(건강관리)",
  "방문간호(간호관리)",
] as const;

export const PROVIDED_AREAS_5 = ["인지자극활동", "일상생활 함께하기"] as const;

type Box = { page: number; x: number; y: number; w: number; h: number; checked: boolean; label: string; section: string };
type TextItem = { page: number; x: number; y: number; w: number; str: string };

const tidy = (s: string) => s.replace(/\s+/g, "");

type Matrix = [number, number, number, number, number, number];
const mul = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];
const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

const SECTION_HEADS: { key: string; re: RegExp }[] = [
  { key: "1", re: /^1\.기본정보/ },
  { key: "2", re: /^2\.욕구조사/ },
  { key: "3", re: /^3\.수급자의심신상태/ },
  { key: "4", re: /^4\.급여제공계획/ },
  { key: "5", re: /^5\.인지활동형/ },
  { key: "6", re: /^6\.수급자\(보호자\)상담/ },
  { key: "7", re: /^7\.향후계획/ },
  { key: "참고", re: /^참고$/ },
];

/** PDF 한 건에서 체크 칸을 모두 찾아 냅니다(쪽·좌표·표시 여부·오른쪽 이름·어느 항인지). */
async function readBoxes(bytes: Uint8Array): Promise<{ boxes: Box[]; texts: TextItem[]; sectionAt: (page: number, y: number) => string }> {
  // pdf.js 는 받은 버퍼를 가져가(transfer) 버리므로 사본을 넘깁니다.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { OPS } = await getResolvedPDFJS();
  const boxes: Box[] = [];
  const texts: TextItem[] = [];
  const heads: { key: string; page: number; y: number }[] = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    for (const it of tc.items as { str?: string; transform?: number[]; width?: number }[]) {
      const str = String(it.str ?? "");
      if (!str.trim() || !it.transform) continue;
      const t: TextItem = { page: p, x: it.transform[4], y: it.transform[5], w: Number(it.width ?? 0), str };
      texts.push(t);
      const n = tidy(str);
      const head = SECTION_HEADS.find((h) => h.re.test(n));
      if (head) heads.push({ key: head.key, page: p, y: t.y });
    }

    const ops = await page.getOperatorList();
    let ctm: Matrix = [1, 0, 0, 1, 0, 0];
    const stack: Matrix[] = [];
    const rects: { x: number; y: number; w: number; h: number }[] = [];
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i] as unknown[];
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
      else if (fn === OPS.transform) ctm = mul(args as unknown as Matrix, ctm);
      else if (fn === OPS.constructPath) {
        // [그리기 방식, [경로 자료], [최소x, 최소y, 최대x, 최대y]]
        const mm = args?.[2] as ArrayLike<number> | undefined;
        if (!mm || mm.length < 4) continue;
        const [x0, y0] = apply(ctm, mm[0], mm[1]);
        const [x1, y1] = apply(ctm, mm[2], mm[3]);
        rects.push({ x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) });
      }
    }
    const pageBoxes = rects.filter((r) => r.w >= 8 && r.w <= 12.5 && r.h >= 8 && r.h <= 12.5 && Math.abs(r.w - r.h) < 1.5);
    const marks = rects.filter((r) => r.w >= 2.5 && r.w < 8 && r.h >= 2.5 && r.h < 8);
    // 같은 자리에 두 번 그려진 네모는 하나로 봅니다.
    const uniq: typeof pageBoxes = [];
    for (const b of pageBoxes) if (!uniq.some((u) => Math.abs(u.x - b.x) < 1 && Math.abs(u.y - b.y) < 1)) uniq.push(b);
    for (const b of uniq) {
      const checked = marks.some((m) => {
        const cx = m.x + m.w / 2, cy = m.y + m.h / 2;
        return cx > b.x - 0.5 && cx < b.x + b.w + 0.5 && cy > b.y - 0.5 && cy < b.y + b.h + 0.5;
      });
      boxes.push({ page: p, x: b.x, y: b.y, w: b.w, h: b.h, checked, label: "", section: "" });
    }
  }

  // 어느 항에 속한 칸인지: 그 칸보다 앞(위)에 있는 가장 가까운 제목
  const before = (a: { page: number; y: number }, b: { page: number; y: number }) => a.page < b.page || (a.page === b.page && a.y > b.y);
  heads.sort((a, b) => (before(a, b) ? -1 : 1));
  const sectionAt = (page: number, y: number): string => {
    let sec = "";
    for (const hd of heads) if (before(hd, { page, y })) sec = hd.key;
    return sec;
  };
  for (const b of boxes) b.section = sectionAt(b.page, b.y + b.h);

  // 칸 오른쪽 이름: 같은 줄에서 다음 칸 전까지의 글
  for (const b of boxes) {
    const row = boxes.filter((o) => o.page === b.page && Math.abs(o.y - b.y) < 3 && o.x > b.x + 1).sort((a, c) => a.x - c.x);
    const limit = row.length ? row[0].x - 1 : b.x + 320;
    const items = texts
      .filter((t) => t.page === b.page && t.y > b.y - 4 && t.y < b.y + b.h + 1 && t.x >= b.x + b.w - 2 && t.x < limit)
      .sort((a, c) => a.x - c.x);
    b.label = tidy(items.map((t) => t.str).join(""));
  }
  // 읽는 순서(쪽 → 위에서 아래 → 왼쪽에서 오른쪽)
  boxes.sort((a, c) => a.page - c.page || (Math.abs(a.y - c.y) < 3 ? a.x - c.x : c.y - a.y));
  return { boxes, texts, sectionAt };
}

/**
 * 표의 한 칸에 들어 있는 글 조각들을 읽는 순서대로 잇습니다.
 * 칸 너비에 걸려 낱말 가운데서 줄이 바뀐 곳은 붙이고(그 줄이 칸 오른쪽 끝까지 찬 경우), 그 밖에는 띄웁니다.
 */
function joinCell(items: TextItem[]): string {
  if (!items.length) return "";
  const lines: { y: number; left: number; right: number; str: string }[] = [];
  for (const t of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - t.y) < 2.5) { last.str += t.str; last.right = Math.max(last.right, t.x + t.w); }
    else lines.push({ y: t.y, left: t.x, right: t.x + t.w, str: t.str });
  }
  const edge = Math.max(...lines.map((l) => l.right));
  let out = "";
  lines.forEach((l, i) => {
    const prev = lines[i - 1];
    const wrapped = prev && prev.right >= edge - 7 && !/[.!?,)\s]$/.test(out);
    out += (i === 0 || wrapped ? "" : " ") + l.str.trim();
  });
  return out.replace(/\s+/g, " ").trim();
}

/** 같은 줄(같은 쪽, 높이 차이 3 미만)끼리 묶습니다. */
function rowsOf(boxes: Box[]): Box[][] {
  const rows: Box[][] = [];
  for (const b of boxes) {
    const last = rows[rows.length - 1];
    if (last && last[0].page === b.page && Math.abs(last[0].y - b.y) < 3) last.push(b);
    else rows.push([b]);
  }
  return rows;
}

/** 일지 PDF 에서 체크 표시를 읽습니다. 일지 서식이 아니거나 칸을 하나도 찾지 못하면 null. */
export async function readWorklogChecks(bytes: Uint8Array): Promise<WorklogChecks | null> {
  let read: Awaited<ReturnType<typeof readBoxes>>;
  try {
    read = await readBoxes(bytes);
  } catch {
    return null;
  }
  const { boxes, texts, sectionAt } = read;
  if (!boxes.length) return null;
  const warnings: string[] = [];

  // 3항: 세 칸짜리 줄 = 유지·악화·호전
  const s3 = rowsOf(boxes.filter((b) => b.section === "3")).filter((r) => r.length === 3);
  if (!s3.length) return null; // 3항이 없으면 이 서식의 일지가 아닙니다.
  if (s3.length !== STATUS_LABELS.length) warnings.push(`3항 줄 수가 ${s3.length}개입니다(예상 ${STATUS_LABELS.length}개).`);
  const MARKS: StatusMark[] = ["유지", "악화", "호전"];
  const status = s3.map((row, i) => {
    const on = row.map((b, k) => (b.checked ? MARKS[k] : null)).filter((m): m is StatusMark => !!m);
    return { label: STATUS_LABELS[i] ?? `항목 ${i + 1}`, mark: on.length ? on[on.length - 1] : null, ...(on.length > 1 ? { multi: true } : {}) };
  });

  // 4항·5항: 「제공」「미제공」 칸의 짝
  const pairsOf = (section: string, names: readonly string[]) => {
    const list = boxes.filter((b) => b.section === section && /^(미제공|제공)/.test(b.label));
    const out: { area: string; mark: "제공" | "미제공" | null; text?: string }[] = [];
    const pairs: { yes: Box; no: Box | null }[] = [];
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (!b.label.startsWith("제공")) continue;
      pairs.push({ yes: b, no: list[i + 1] && list[i + 1].label.startsWith("미제공") ? list[i + 1] : null });
    }
    pairs.forEach((pr, k) => {
      // 이 줄의 글: 「제공/미제공」 이름표 오른쪽. 「제공」 칸은 줄 높이의 1/4, 「미제공」 칸은 3/4 자리에 있으므로
      // 두 칸 사이 간격의 절반만큼 위아래로 넓히면 그 줄의 범위가 됩니다.
      const yesC = pr.yes.y + pr.yes.h / 2;
      const noC = pr.no && pr.no.page === pr.yes.page ? pr.no.y + pr.no.h / 2 : yesC - 28;
      const half = (yesC - noC) / 2;
      const top = yesC + half + 1.5;
      const bottom = noC - half - 1.5;
      const left = pr.yes.x + 40; // 이름표(제공·미제공)가 끝나는 곳
      const cell = texts.filter((t) => t.page === pr.yes.page && t.x >= left && t.y < top && t.y >= bottom && sectionAt(t.page, t.y) === section && !/^(제공|미제공)$/.test(tidy(t.str)));
      const mark = pr.yes.checked ? "제공" : pr.no?.checked ? "미제공" : null;
      // 표시가 없는 줄(계획에 없는 영역)은 글도 없습니다. 이웃 줄의 끝자락이 걸려 들어오는 것을 막습니다.
      const text = mark ? joinCell(cell) : "";
      out.push({ area: names[k] ?? `영역 ${k + 1}`, mark, ...(text ? { text } : {}) });
    });
    if (out.length && out.length !== names.length) warnings.push(`${section}항 제공 칸이 ${out.length}쌍입니다(예상 ${names.length}쌍).`);
    return out;
  };
  const provided = [...pairsOf("4", PROVIDED_AREAS_4), ...pairsOf("5", PROVIDED_AREAS_5)];

  // 7항
  const s7 = boxes.filter((b) => b.section === "7");
  const find7 = (re: RegExp) => s7.find((b) => re.test(b.label));
  const needYes = find7(/서비스욕구/), needNo = find7(/^변화없음/);
  const cond = find7(/심신상태/);
  const keep = find7(/급여제공계획유지|^급여제공계/), redo = find7(/재작성|욕구조사재실/);
  const future: WorklogChecks["future"] = {
    needChange: needYes?.checked ? true : needNo?.checked ? false : null,
    conditionChange: !!cond?.checked,
    plan: redo?.checked ? "재작성" : keep?.checked ? "유지" : null,
  };
  if (!s7.length) warnings.push("7항(향후계획) 체크 칸을 찾지 못했습니다.");

  // 1항
  const s1 = boxes.filter((b) => b.section === "1");
  const on1 = (re: RegExp) => s1.find((b) => re.test(b.label) && b.checked);
  const visit: WorklogChecks["visit"] = {
    during: on1(/^급여제공중/) ? true : on1(/^급여제공외/) ? false : null,
    place: on1(/^수급자자/) ? "수급자 자택" : on1(/^기타장소/) ? "기타장소" : null,
    unable: on1(/^사망/) ? "사망" : on1(/^입원/) ? "입원" : on1(/^월중/) ? "월 중 급여제공 종료" : null,
  };

  // 2항: 표시한 칸 가운데 이름이 붙은 것(같은 줄의 뒤 칸 이름이 섞이지 않게 위에서 잘라 두었습니다)
  const needs = boxes.filter((b) => b.section === "2" && b.checked && b.label).map((b) => b.label.replace(/\($/, ""));

  return {
    version: 1,
    status,
    provided,
    future,
    visit,
    needs,
    boxes: boxes.length,
    checked: boxes.filter((b) => b.checked).length,
    warnings,
  };
}
