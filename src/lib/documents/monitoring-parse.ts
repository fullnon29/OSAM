// 포털에서 받은 「급여제공계획서 모니터링」 PDF 를 읽습니다.
//
// 구성(2쪽): 머리(수급자·인정번호·계획서 통보일/적용기간·평가기간/평가일·작성자) →
//   목표 표 [목표 | 달성 | 미달성 | 횟수목표 미달성 원인(분석) | 향후계획] → 종합의견(작성자 의견: 1. 목표달성상황 / 2. 종합의견)
//   → 계획 계속/변경/종료 체크칸 + 수급자 재설명·지역사회자원 연계·사례회의 요청·이용계획서 재발급·기타 체크칸.
//
// 글자만 뽑으면 어느 칸(달성/미달성)인지, 어느 체크칸에 표시했는지가 사라집니다.
// 열 경계(표의 세로선)와 체크칸(10×10 네모 안의 채워진 도형)을 좌표로 읽습니다.
// 일지 체크 읽기(worklog-checks.ts)와 같은 방식입니다. 웹·로컬 프로그램 공용이라 server-only 가드가 없습니다.

import { getDocumentProxy, getResolvedPDFJS } from "unpdf";

export type MonitoringGoal = {
  goal: string;
  /** true 달성 / false 미달성 / null 표시 없음 */
  achieved: boolean | null;
  /** 횟수목표 미달성 원인(분석) 칸 */
  cause: string;
  /** 향후계획 칸(포털 서식에서는 여기에 제공 내용을 적는 경우가 많음) */
  plan: string;
};

export type MonitoringDecision = "계속" | "변경" | "종료";

export type MonitoringDoc = {
  version: 1;
  recipient: { name: string; grade: string; birth: string; ltcNo: string };
  planNotice: string | null;
  planFrom: string | null;
  planTo: string | null;
  org: string;
  benefit: string;
  periodFrom: string | null;
  periodTo: string | null;
  evalDate: string | null;
  author: string;
  goals: MonitoringGoal[];
  /** 종합의견 1. 급여제공계획의 목표달성상황 */
  s1: string;
  /** 종합의견 2. 종합의견 */
  s2: string;
  decision: MonitoringDecision | null;
  /** 체크된 보조 항목(수급자 재설명 등) */
  options: string[];
  warnings: string[];
};

export const DECISION_LABELS: Record<MonitoringDecision, string> = { 계속: "계획 계속", 변경: "계획 변경", 종료: "종료" };
export const OPTION_LABELS = ["수급자(보호자) 계획내용 재설명", "지역사회자원 연계", "(공단)사례회의 대상자 선정 요청", "표준장기요양이용계획서 재발급 필요 안내", "기타"] as const;

type Matrix = [number, number, number, number, number, number];
const mul = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];
const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const tidy = (s: string) => s.replace(/\s+/g, "");
const iso = (s: string | undefined | null) => (s ? s.replace(/\./g, "-") : null);

type T = { page: number; x: number; y: number; w: number; str: string };
type R = { page: number; x: number; y: number; w: number; h: number };

async function readShapes(bytes: Uint8Array): Promise<{ texts: T[]; rects: R[]; pages: number }> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { OPS } = await getResolvedPDFJS();
  const texts: T[] = [];
  const rects: R[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    for (const it of tc.items as { str?: string; transform?: number[]; width?: number }[]) {
      const str = String(it.str ?? "");
      if (!str.trim() || !it.transform) continue;
      texts.push({ page: p, x: it.transform[4], y: it.transform[5], w: Number(it.width ?? 0), str });
    }
    const ops = await page.getOperatorList();
    let ctm: Matrix = [1, 0, 0, 1, 0, 0];
    const stack: Matrix[] = [];
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i] as unknown[];
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
      else if (fn === OPS.transform) ctm = mul(args as unknown as Matrix, ctm);
      else if (fn === OPS.constructPath) {
        const mm = args?.[2] as ArrayLike<number> | undefined;
        if (!mm || mm.length < 4) continue;
        const [x0, y0] = apply(ctm, mm[0], mm[1]);
        const [x1, y1] = apply(ctm, mm[2], mm[3]);
        rects.push({ page: p, x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) });
      }
    }
  }
  return { texts, rects, pages: pdf.numPages };
}

const near = (a: number, b: number, tol = 1.2) => Math.abs(a - b) <= tol;

/** 표 칸 안의 글 조각을 줄 단위로 묶어 읽는 순서대로 잇습니다. 표 칸은 낱말 단위로 줄이 바뀌므로 띄어 씁니다. */
function cellText(items: T[]): string {
  const lines: { y: number; str: string }[] = [];
  for (const t of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - t.y) < 2.5) last.str += t.str;
    else lines.push({ y: t.y, str: t.str });
  }
  return lines.map((l) => l.str.trim()).join(" ").replace(/\s+/g, " ").trim();
}

/** 종합의견 칸: 글상자는 글자 수로 줄이 바뀌어 낱말 가운데서도 끊깁니다. 「- 」·「1.」로 시작하는 줄만 새 문단입니다. */
function paragraphs(items: T[]): string[] {
  const lines: { y: number; str: string }[] = [];
  for (const t of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - t.y) < 2.5) last.str += t.str;
    else lines.push({ y: t.y, str: t.str });
  }
  const out: string[] = [];
  for (const l of lines) {
    const s = l.str.trim();
    if (!s) continue;
    if (/^(-|·|•|\d+\s*\.)/.test(s) || !out.length) out.push(s);
    else out[out.length - 1] += (/(,|\.|및|또는|와|과|이며|으며)$/.test(out[out.length - 1]) ? " " : "") + s;
  }
  return out;
}

export async function readMonitoringPdf(bytes: Uint8Array): Promise<MonitoringDoc | null> {
  const { texts, rects, pages } = await readShapes(bytes);
  if (!texts.length) return null;

  // ── 머리 ──
  // 쪽·위쪽 순으로 정렬한 글을 한 줄로 이어 정규식으로 찾습니다(머리는 칸마다 글이 따로라 순서가 섞이므로 칸 이름 기준).
  const sorted = [...texts].sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x);
  const flat = sorted.filter((t) => t.page === 1).map((t) => t.str.trim()).join(" ");
  if (!tidy(flat).includes("급여제공계획서모니터링")) return null;
  const near2 = (label: string, pred: (t: T) => boolean): T[] => texts.filter((t) => t.page === 1 && pred(t) && tidy(t.str) !== tidy(label));
  const labelAt = (label: string) => texts.find((t) => t.page === 1 && tidy(t.str) === tidy(label));
  /** 칸 이름 오른쪽의 값(같은 줄, 다음 칸 이름 전까지) */
  const valueRight = (label: string, stopAt: number, tol = 3): string => {
    const lb = labelAt(label);
    if (!lb) return "";
    return near2(label, (t) => Math.abs(t.y - lb.y) < tol && t.x > lb.x + lb.w - 1 && t.x < stopAt)
      .sort((a, b) => a.x - b.x).map((t) => t.str.trim()).join(" ").trim();
  };
  const x = (label: string, fallback: number) => labelAt(label)?.x ?? fallback;

  const warnings: string[] = [];
  const name = valueRight("수급자 성명", x("장기요양등급", 220));
  const grade = valueRight("장기요양등급", x("생년월일", 360));
  const birth = valueRight("생년월일", 600);
  const ltcNo = valueRight("장기요양인정번호", 215);
  const noticeM = valueRight("통보일", 362, 9).match(/\d{4}\.\d{2}\.\d{2}/);
  // 적용기간: 값이 두 줄(시작일~ / 종료일)로 나뉘어 있음
  const applyHead = labelAt("적용기간");
  const applyStr = applyHead
    ? texts.filter((t) => t.page === 1 && t.x > applyHead.x + applyHead.w && t.y > applyHead.y - 4 && t.y < applyHead.y + 14).sort((a, b) => b.y - a.y || a.x - b.x).map((t) => t.str.trim()).join("")
    : "";
  const applyM = applyStr.match(/(\d{4}\.\d{2}\.\d{2})~(\d{4}\.\d{2}\.\d{2})/);
  // 서식이 두 가지입니다: (평가일) 이름이 날짜 앞에 오는 것 / 날짜가 위 줄에 있고 「(평가일)」 이름이 아래 줄에 오는 것(2026년 서식).
  const D = "(\\d{4}\\.\\d{2}\\.\\d{2})";
  const flatT = tidy(flat);
  const evalM = flatT.match(new RegExp(`\\(평가일\\)${D}~${D}\\(${D}\\)`))
    ?? flatT.match(new RegExp(`${D}~${D}\\(평가일\\)\\(${D}\\)`))
    ?? flatT.match(new RegExp(`평가기간.*?${D}~${D}.*?\\(${D}\\)`))
    ?? flatT.match(new RegExp(`모니터링기간.*?${D}~${D}.*?\\(${D}\\)`));
  const author = valueRight("작성자(평가자)", 600);
  const org = valueRight("기호", 600, 9).replace(/\D/g, "");
  const benefit = valueRight("급여종별", 600);
  if (!name || !ltcNo) warnings.push("수급자 이름이나 인정번호를 읽지 못했습니다.");
  if (!evalM) warnings.push("평가기간·평가일을 읽지 못했습니다.");

  // ── 목표 표 ──
  // 열 경계: 표 머리(「목표」「달성」「미달성」…)의 세로선
  const goalHead = texts.find((t) => t.page === 1 && tidy(t.str) === "목표");
  const goals: MonitoringGoal[] = [];
  if (goalHead) {
    const vlines = rects.filter((r) => r.page === 1 && r.w < 0.6 && r.h > 15 && r.y < goalHead.y && r.y + r.h > goalHead.y);
    const xs: number[] = [];
    for (const v of vlines.map((r) => r.x).sort((a, b) => a - b)) if (!xs.length || v - xs[xs.length - 1] > 3) xs.push(v);
    // 기본값(포털 서식): 목표 | 달성 | 미달성 | 원인 | 향후계획
    const edges = xs.length >= 6 ? xs.slice(0, 6) : [42.5, 155.9, 205.8, 255.1, 411.0, 538.6];
    const [e0, e1, e2, e3, e4, e5] = edges;
    // 행 경계: 첫 열(목표) 위·아래 가로선
    const hl = (page: number) => rects
      .filter((r) => r.page === page && r.h < 0.6 && near(r.x, e0, 1.5) && near(r.w, e1 - e0, 3))
      .map((r) => r.y).sort((a, b) => b - a)
      .filter((v, i, a) => i === 0 || a[i - 1] - v > 3);
    for (let p = 1; p <= pages; p++) {
      const ys = hl(p);
      // 표 머리 아래부터
      const subHead = p === 1 ? texts.find((t) => t.page === 1 && tidy(t.str) === "미달성") : undefined;
      const top = subHead ? subHead.y - 6 : Infinity;
      for (let i = 0; i + 1 < ys.length; i++) {
        const yTop = ys[i], yBot = ys[i + 1];
        if (yTop > top) continue;
        const inRow = (t: T) => t.page === p && t.y < yTop + 1 && t.y > yBot - 1;
        const cell = (a: number, b: number) => texts.filter((t) => inRow(t) && t.x >= a - 1 && t.x < b - 1);
        const goalText = cellText(cell(e0, e1));
        if (!goalText || /^(목표|종합의견)/.test(tidy(goalText))) continue;
        const ach = cell(e1, e2).some((t) => t.str.trim());
        const notAch = cell(e2, e3).some((t) => t.str.trim());
        goals.push({
          goal: goalText,
          achieved: ach && !notAch ? true : notAch && !ach ? false : null,
          cause: cellText(cell(e3, e4)),
          plan: cellText(cell(e4, e5 + 2)),
        });
      }
    }
    if (!goals.length) warnings.push("목표 표를 읽지 못했습니다.");
    for (const g of goals) if (g.achieved === null) warnings.push(`「${g.goal.slice(0, 14)}…」의 달성/미달성 표시를 읽지 못했습니다.`);
  } else warnings.push("목표 표 머리를 찾지 못했습니다.");

  // ── 종합의견 ──
  // 「종합 의견」 머리가 있는 쪽의 왼쪽 칸(작성자 의견)
  const opHead = texts.find((t) => /^종합\s*의견$/.test(t.str.trim()) || tidy(t.str) === "종합의견");
  let s1 = "", s2 = "";
  const boxes: { page: number; x: number; y: number; w: number; h: number; checked: boolean; label: string }[] = [];
  if (opHead) {
    const pg = opHead.page;
    const leftCell = rects.find((r) => r.page === pg && r.w < 0.6 && r.h > 100 && r.y < opHead.y);
    const rightEdge = rects.filter((r) => r.page === pg && r.w < 0.6 && r.h > 100 && r.y < opHead.y).map((r) => r.x).sort((a, b) => a - b);
    // 작성자 의견 칸의 가로 범위: 첫 세로선 ~ 두 번째 세로선(없으면 표 가운데)
    const xL = rightEdge.length ? rightEdge[0] : 42.5;
    const xR = rightEdge.length >= 3 ? rightEdge[1] : 302;
    void leftCell;
    const body = texts.filter((t) => t.page === pg && t.y < opHead.y - 6 && t.x >= xL - 1 && t.x < xR - 1);
    const ps = paragraphs(body);
    let cur: "" | "s1" | "s2" = "";
    const a1: string[] = [], a2: string[] = [];
    for (const p of ps) {
      const n = tidy(p);
      if (/^1\.?급여(제공)?계획의?목표달성(상황|현황)/.test(n)) { cur = "s1"; continue; }
      if (/^2\.?종합의견/.test(n)) { cur = "s2"; continue; }
      if (cur === "s1") a1.push(p); else if (cur === "s2") a2.push(p);
    }
    s1 = a1.join("\n");
    s2 = a2.join("\n").replace(/^"|"$/g, "");
    if (!s1 && !s2) warnings.push("종합의견 글을 읽지 못했습니다.");

    // 체크칸: 10×10 네모, 안의 작은 채움이 표시
    const sq = rects.filter((r) => r.page === pg && r.w >= 8 && r.w <= 12.5 && r.h >= 8 && r.h <= 12.5 && Math.abs(r.w - r.h) < 1.5);
    const marks = rects.filter((r) => r.page === pg && r.w >= 2.5 && r.w < 8 && r.h >= 2.5 && r.h < 8);
    const uniq: R[] = [];
    for (const b of sq) if (!uniq.some((u) => near(u.x, b.x, 1) && near(u.y, b.y, 1))) uniq.push(b);
    for (const b of uniq) {
      const checked = marks.some((m) => {
        const cx = m.x + m.w / 2, cy = m.y + m.h / 2;
        return cx > b.x - 0.5 && cx < b.x + b.w + 0.5 && cy > b.y - 0.5 && cy < b.y + b.h + 0.5;
      });
      const sameRow = uniq.filter((o) => Math.abs(o.y - b.y) < 6 && o.x > b.x + 1).sort((a, c) => a.x - c.x);
      const limit = sameRow.length ? sameRow[0].x - 1 : b.x + 220;
      const label = tidy(texts.filter((t) => t.page === pg && t.y > b.y - 4 && t.y < b.y + b.h + 1 && t.x >= b.x + b.w - 2 && t.x < limit).sort((a, c) => a.x - c.x).map((t) => t.str).join(""));
      boxes.push({ page: pg, x: b.x, y: b.y, w: b.w, h: b.h, checked, label });
    }
  } else warnings.push("종합의견 칸을 찾지 못했습니다.");

  let decision: MonitoringDecision | null = null;
  // 서식 두 가지: 「계획 계속/계획 변경/종료」(이전) / 「급여제공계획 유지 / 욕구조사 재실시 및 급여제공계획서 재작성 / 급여제공 종료」(2026년)
  const DEC_OF: [RegExp, MonitoringDecision][] = [[/^(계획계속|급여제공계획유지)$/, "계속"], [/^(계획변경|욕구조사재실시및급여제공계획서재작성)$/, "변경"], [/^(종료|급여제공종료)$/, "종료"]];
  const decOf = (label: string) => DEC_OF.find(([re]) => re.test(label))?.[1] ?? null;
  const dec = boxes.filter((b) => b.checked && decOf(b.label));
  if (dec.length === 1) decision = decOf(dec[0].label);
  else if (dec.length > 1) warnings.push("계획 계속/변경/종료가 두 곳 이상 표시되어 있습니다.");
  else if (boxes.length) warnings.push("계획 계속/변경/종료 표시를 찾지 못했습니다.");
  // 부가 항목은 서식마다 글이 조금 다릅니다(재설명↔재안내, 사례회의 요청↔실시 등). 같은 뜻으로 묶습니다.
  const OPT_ALIAS: [(typeof OPTION_LABELS)[number], RegExp][] = [
    [OPTION_LABELS[0], /^수급자\(보호자\)(급여제공)?계획내용재(설명|안내)$/],
    [OPTION_LABELS[1], /^지역사회자원연계$/],
    [OPTION_LABELS[2], /^(\(공단\))?사례회의(대상자선정요청|실시)$/],
    [OPTION_LABELS[3], /^(표준|개인별)장기요양이용계획서재발급필요안내$/],
    [OPTION_LABELS[4], /^기타$/],
  ];
  const options = OPT_ALIAS.filter(([, re]) => boxes.some((b) => b.checked && re.test(b.label))).map(([o]) => o);

  return {
    version: 1,
    recipient: { name, grade, birth, ltcNo },
    planNotice: iso(noticeM?.[0]),
    planFrom: iso(applyM?.[1]),
    planTo: iso(applyM?.[2]),
    org,
    benefit,
    periodFrom: iso(evalM?.[1]),
    periodTo: iso(evalM?.[2]),
    evalDate: iso(evalM?.[3]),
    author,
    goals,
    s1,
    s2,
    decision,
    options: [...options],
    warnings,
  };
}
