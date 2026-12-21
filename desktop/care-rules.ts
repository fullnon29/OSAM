// 사회복지사 업무(모니터링·급여계획)의 규칙. 화면(브라우저)과 본체(Node) 양쪽에서 같이 씁니다.
// 여기에는 계산만 둡니다(파일·네트워크·AI 없음). 숫자와 변경 내역은 AI 가 아니라 이 코드가 만듭니다.
//
// 규칙의 출처: 센터 평가 서류체크리스트(방문요양 지표 17·18·24)와 업무가이드의 모니터링 메모.
//   - 결과평가(모니터링)는 반기별 1회 이상, 필수 확인사항은 일자·총평(종합소견)·작성자
//   - 「특이사항없음」「양호함」「지난주와 동일함」 같은 형식적 기재, 단순 급여제공내용만 적은 것은 불인정
//   - 결과평가를 반영한 계획은 30일 이내 재작성(상태 변화가 없으면 판단근거를 적고 생략 가능)
//   - 지속되는 내용·시간·횟수 변경은 계획서 재작성, 일시적 변경은 제공기록지에 건별 사유, 시간대만 바뀐 것은 변경 사유 아님

/* ── 반기 ──────────────────────────────────────────────────── */

export type HalfPeriod = { key: string; label: string; from: string; to: string };

/** 날짜(YYYY-MM-DD)가 속한 반기. 회계연도 기준(상반기 1~6월, 하반기 7~12월). */
export function halfOf(date: string): HalfPeriod {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  return m <= 6
    ? { key: `${y}-H1`, label: `${y}년 상반기`, from: `${y}-01-01`, to: `${y}-06-30` }
    : { key: `${y}-H2`, label: `${y}년 하반기`, from: `${y}-07-01`, to: `${y}-12-31` };
}

export function prevHalf(p: HalfPeriod): HalfPeriod {
  const y = Number(p.key.slice(0, 4));
  return p.key.endsWith("H1") ? halfOf(`${y - 1}-12-01`) : halfOf(`${y}-06-01`);
}

export const addDays = (date: string, days: number): string => {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export const daysBetween = (from: string, to: string): number =>
  Math.round((new Date(to + "T00:00:00Z").getTime() - new Date(from + "T00:00:00Z").getTime()) / 86400000);

export type DueLevel = "done" | "ok" | "soon" | "late" | "info";
export type MonitoringDue = {
  period: HalfPeriod;
  level: DueLevel;
  /** 화면에 보일 짧은 글 */
  label: string;
  /** 설명(추정의 근거) */
  note: string;
};

/**
 * 이번 반기 모니터링의 도래 상태(추정).
 *   - 이번 반기 기록이 있으면 완료
 *   - 현재 계획서가 이번 반기에 시작됐으면: 신규·재계약·등급변경일 수 있어 「생략 가능 여부 확인」을 함께 알림
 *   - 반기 끝 45일 전부터 「곧」, 반기가 지나면 「지남」
 */
export function monitoringDue(today: string, donePeriods: string[], planAppliedFrom: string | null): MonitoringDue {
  const period = halfOf(today);
  if (donePeriods.includes(period.key)) return { period, level: "done", label: `${period.label} 완료`, note: "이번 반기 모니터링 기록이 있습니다." };
  const left = daysBetween(today, period.to);
  const startedThisHalf = !!planAppliedFrom && planAppliedFrom >= period.from && planAppliedFrom <= period.to;
  const special = startedThisHalf
    ? ` 현재 계획서가 이번 반기(${planAppliedFrom})에 시작됐습니다. 신규·재계약이나 등급 변경이면 이번 반기는 생략할 수 있는지 확인하십시오(추정).`
    : "";
  if (left <= 45) return { period, level: "soon", label: `${period.label} 미작성 · D-${left}`, note: `반기 끝(${period.to})까지 ${left}일 남았습니다.` + special };
  return { period, level: startedThisHalf ? "info" : "ok", label: `${period.label} 미작성`, note: `${period.to}까지 1회 이상 평가합니다.` + special };
}

/* ── 모니터링(급여제공계획서 모니터링 서식) ─────────────────────── */
// 포털 서식: 목표 표[목표 | 달성/미달성 | 횟수목표 미달성 원인(분석) | 향후계획] + 종합의견(1. 목표달성상황 / 2. 종합의견)
//           + 계획 계속/변경/종료 + (재설명·지역사회자원 연계·사례회의 요청·이용계획서 재발급·기타)

export type MonGoal = { goal: string; achieved: boolean | null; cause: string; plan: string };
export type MonDecision = "계속" | "변경" | "종료";
export type MonForm = { goals: MonGoal[]; s1: string; s2: string; decision: MonDecision | null; options: string[]; author: string };

export const MON_OPTIONS = ["수급자(보호자) 계획내용 재설명", "지역사회자원 연계", "(공단)사례회의 대상자 선정 요청", "표준장기요양이용계획서 재발급 필요 안내", "기타"] as const;
export const MON_DECISIONS: { value: MonDecision; label: string; hint: string }[] = [
  { value: "계속", label: "계획 계속", hint: "상태·욕구 변화가 없어 현재 급여제공계획을 그대로 유지합니다(판단근거를 종합의견에 적습니다)" },
  { value: "변경", label: "계획 변경", hint: "급여 내용·횟수·시간을 바꿔야 해 30일 이내에 계획서를 다시 작성합니다" },
  { value: "종료", label: "종료", hint: "급여를 종료합니다" },
];

export const emptyForm = (author = ""): MonForm => ({ goals: [], s1: "", s2: "", decision: null, options: [], author });

/** 화면의 결정(계속/변경/종료)을 저장 칸(decision: keep/rewrite)에 맞춥니다. 종료는 칸 값이 없습니다. */
export const decisionColumn = (d: MonDecision | null): "keep" | "rewrite" | null => (d === "계속" ? "keep" : d === "변경" ? "rewrite" : null);

export type QualityIssue = { code: string; severity: "blocking" | "warning"; message: string };

/** 평가에서 인정되지 않는 형식적 표현 */
const HOLLOW: RegExp[] = [
  /특이\s*사항\s*(이\s*)?없/, /^\s*양호(함|하심)?\.?\s*$/, /(지난|전)\s*(주|달|월|반기)(와|과)\s*(동일|같)/, /기존과\s*동일/, /변동\s*없음\.?\s*$/, /해당\s*(사항\s*)?없음\.?\s*$/,
];

const grams = (s: string): Set<string> => {
  const t = s.replace(/[\s.,·ㆍ\-()0-9]/g, "");
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
};

/** 두 글이 얼마나 겹치는지(0~1, 두 글자 단위). 같은 문장을 되풀이했는지 볼 때 씁니다. */
export function overlap(a: string, b: string): number {
  const A = grams(a), B = grams(b);
  if (A.size < 8 || B.size < 8) return 0;
  let hit = 0;
  for (const g of A) if (B.has(g)) hit++;
  return hit / Math.min(A.size, B.size);
}

/**
 * 모니터링 글의 품질 점검.
 *   blocking: 평가일·작성자·총평·결정이 없거나, 목표별 달성 표시가 없거나, 미달성인데 원인이 없거나, 「[확인 후 기재]」가 남은 경우
 *   warning : 너무 짧거나 형식적 표현, 지난 회차와 거의 같은 문장, 결정과 내용이 어긋나는 경우
 */
export function checkMonitoring(p: {
  form: MonForm;
  assessedAt: string;
  periodFrom: string;
  periodTo: string;
  changes: PlanChange[];
  previous?: MonForm | null;
}): QualityIssue[] {
  const out: QualityIssue[] = [];
  const f = p.form;
  if (!p.assessedAt) out.push({ code: "date", severity: "blocking", message: "평가 일자가 없습니다(평가 필수 확인사항)." });
  if (!f.author.trim()) out.push({ code: "author", severity: "blocking", message: "작성자(평가자)가 없습니다(평가 필수 확인사항)." });
  if (!p.periodFrom || !p.periodTo) out.push({ code: "period", severity: "blocking", message: "평가 기간이 비어 있습니다." });
  else if (p.periodTo < p.periodFrom) out.push({ code: "period", severity: "blocking", message: "평가 기간의 끝이 시작보다 앞섭니다." });
  else if (p.assessedAt && p.assessedAt < p.periodTo) out.push({ code: "period", severity: "warning", message: `평가 일자(${p.assessedAt})가 평가 기간의 끝(${p.periodTo})보다 빠릅니다.` });

  if (!f.goals.length) out.push({ code: "goals", severity: "blocking", message: "목표 표가 비어 있습니다. 계획서의 모니터링 세부목표를 불러오거나 직접 추가하십시오." });
  f.goals.forEach((g, i) => {
    const name = `목표 ${i + 1}`;
    if (g.achieved === null) out.push({ code: `g${i}`, severity: "blocking", message: `${name}: 달성/미달성을 고르지 않았습니다.` });
    if (g.achieved === false && g.cause.trim().length < 8) out.push({ code: `g${i}`, severity: "blocking", message: `${name}: 미달성이면 원인(분석)과 향후계획을 적어야 합니다.` });
    if (/\[확인 후 기재\]|\[사유 기재\]/.test(g.cause + g.plan)) out.push({ code: `g${i}`, severity: "blocking", message: `${name}: 「[확인 후 기재]」가 남아 있습니다. 확인한 사실로 바꿔 적으십시오.` });
    const text = (g.plan + g.cause).trim();
    if (!text) out.push({ code: `g${i}`, severity: "warning", message: `${name}: 향후계획(제공 내용) 칸이 비어 있습니다.` });
    else if (HOLLOW.some((re) => re.test(text)) && text.replace(/[\s.]/g, "").length < 30) out.push({ code: `g${i}`, severity: "blocking", message: `${name}: 「특이사항 없음·양호함」 같은 형식적 기재는 인정되지 않습니다.` });
  });

  const one = (key: "s1" | "s2", title: string, required: boolean, minLen: number) => {
    const text = f[key].trim();
    if (!text) { out.push({ code: key, severity: required ? "blocking" : "warning", message: required ? `${title}: 비어 있습니다(평가 필수 확인사항).` : `${title}: 비어 있습니다.` }); return; }
    if (/\[확인 후 기재\]|\[사유 기재\]/.test(text)) out.push({ code: key, severity: "blocking", message: `${title}: 「[확인 후 기재]」가 남아 있습니다. 확인한 사실로 바꿔 적으십시오.` });
    const bare = text.replace(/[\s.\-]/g, "");
    if (HOLLOW.some((re) => re.test(text)) && bare.length < 40) out.push({ code: key, severity: "blocking", message: `${title}: 「특이사항 없음·양호함·전과 동일」 같은 형식적 기재는 평가에서 인정되지 않습니다. 무엇을 보고 그렇게 판단했는지 적으십시오.` });
    else if (bare.length < minLen) out.push({ code: key, severity: "warning", message: `${title}: 너무 짧습니다(${bare.length}자). 판단의 근거가 된 사실을 덧붙이십시오.` });
    const prev = (p.previous?.[key] ?? "").trim();
    if (prev && overlap(text, prev) >= 0.85) out.push({ code: key, severity: "warning", message: `${title}: 지난 회차와 거의 같은 문장입니다. 이번 기간에 확인한 사실로 다시 쓰십시오(문구 재작성).` });
  };
  one("s1", "종합의견 1. 급여제공계획의 목표달성상황", false, 30);
  one("s2", "종합의견 2. 종합의견", true, 40);

  if (!f.decision) out.push({ code: "decision", severity: "blocking", message: "계획 계속 / 계획 변경 / 종료 중 하나를 고르지 않았습니다." });
  if (f.decision === "계속" && f.goals.some((g) => g.achieved === false)) out.push({ code: "decision", severity: "warning", message: "미달성 목표가 있는데 「계획 계속」입니다. 계속하는 판단근거를 종합의견에 적으십시오." });
  if (f.decision === "변경" && !p.changes.some((c) => c.lasting !== false)) out.push({ code: "decision", severity: "warning", message: "「계획 변경」으로 골랐지만 지속되는 변경 항목이 없습니다. 아래 변경 항목 표를 채우면 새 계획서의 4번 문장에 반영됩니다." });
  if (f.decision === "변경" && !/변경|재작성|조정|바꾸|추가|늘|줄/.test(f.s2)) out.push({ code: "decision", severity: "warning", message: "「계획 변경」인데 종합의견에 무엇을 왜 바꾸는지 적혀 있지 않습니다." });
  return out;
}

/* ── 시간표(급여 내용·주기·분) ───────────────────────────────── */

export type TimeItem = { group: string; label: string; cycle: string; minutes: number; /** 모니터링 세부목표(계획서 항목의 목표) */ goal?: string };

/** 변경 항목 한 줄. from/to 가 비면 추가/삭제. lasting=false 는 일시적 변경(계획서 재작성 사유 아님). */
export type PlanChange = { label: string; group?: string; from?: { cycle: string; minutes: number } | null; to?: { cycle: string; minutes: number } | null; lasting?: boolean; reason?: string };

const key = (s: string) => s.replace(/[\s·ㆍ,()]/g, "");

/** 주기 글자 → { unit: 일|주|월|필요시, count } */
export function parseCycle(cycle: string): { unit: "일" | "주" | "월" | "필요시" | "기타"; count: number } {
  const t = cycle.replace(/\s/g, "");
  const m = /^(일|주|월)(\d+)회/.exec(t);
  if (m) return { unit: m[1] as "일" | "주" | "월", count: Number(m[2]) };
  if (/필요시|수시/.test(t)) return { unit: "필요시", count: 0 };
  return { unit: "기타", count: 0 };
}

const slot = (v: { cycle: string; minutes: number }) => `${v.cycle}(${v.minutes}분)`;

/** 방문 1회(하루)에 들어가는 분: 「일 N회」 항목의 합. 주·월·필요시는 따로 봅니다. */
export function dailyMinutes(time: TimeItem[]): number {
  return time.reduce((a, t) => { const c = parseCycle(t.cycle); return a + (c.unit === "일" ? c.count * t.minutes : 0); }, 0);
}

/** 이전 시간표와 새 시간표의 차이(추가·삭제·주기/분 변경). */
export function diffTime(prev: TimeItem[], next: TimeItem[]): PlanChange[] {
  const out: PlanChange[] = [];
  const P = new Map(prev.map((t) => [key(t.label), t]));
  const N = new Map(next.map((t) => [key(t.label), t]));
  for (const [k, n] of N) {
    const p = P.get(k);
    if (!p) out.push({ label: n.label, group: n.group, from: null, to: { cycle: n.cycle, minutes: n.minutes } });
    else if (p.cycle.replace(/\s/g, "") !== n.cycle.replace(/\s/g, "") || p.minutes !== n.minutes)
      out.push({ label: n.label, group: n.group, from: { cycle: p.cycle, minutes: p.minutes }, to: { cycle: n.cycle, minutes: n.minutes } });
  }
  for (const [k, p] of P) if (!N.has(k)) out.push({ label: p.label, group: p.group, from: { cycle: p.cycle, minutes: p.minutes }, to: null });
  return out;
}

/** 변경 항목을 시간표에 적용합니다(모니터링의 변경 표 → 새 계획서 시간표의 시작값). */
export function applyChanges(time: TimeItem[], changes: PlanChange[]): TimeItem[] {
  let out = time.map((t) => ({ ...t }));
  for (const c of changes) {
    if (c.lasting === false) continue;
    const i = out.findIndex((t) => key(t.label) === key(c.label));
    if (!c.to) { if (i >= 0) out = out.filter((_, k) => k !== i); continue; }
    if (i >= 0) out[i] = { ...out[i], cycle: c.to.cycle, minutes: c.to.minutes };
    else out.push({ group: c.group ?? "신체활동지원", label: c.label, cycle: c.to.cycle, minutes: c.to.minutes });
  }
  return out;
}

export const josa = (word: string, pair: "을/를" | "은/는" | "이/가"): string => {
  const ch = word.replace(/[)\s]+$/, "").slice(-1);
  const code = ch.charCodeAt(0);
  const [a, b] = pair.split("/");
  if (code < 0xac00 || code > 0xd7a3) return a;
  return (code - 0xac00) % 28 ? a : b;
};

/** 변경 항목을 한 구절로: 「몸씻기 도움을 주 2회(20분)에서 주 1회(30분)으로 변경」 */
export function changePhrase(c: PlanChange): string {
  if (c.from && c.to) return `${c.label}${josa(c.label, "을/를")} ${slot(c.from)}에서 ${slot(c.to)}으로 변경`;
  if (c.to) return `${c.label}${josa(c.label, "을/를")} ${slot(c.to)} 추가`;
  if (c.from) return `${c.label}(${slot(c.from)})${josa(c.label, "을/를")} 삭제`;
  return c.label;
}

export type IyongLite = { areas: { area: string; items: string[] }[]; use: { type: string; term: string; count: number; minutes: number }[] };

/** 이용계획서(공단 권고)의 방문요양 횟수·시간 글자: 「주 6회(180분)」. 없으면 "". */
export function iyongVisit(iy: IyongLite | null): { text: string; count: number; minutes: number; term: string } {
  const u = iy?.use.find((x) => /방문요양/.test(x.type));
  if (!u) return { text: "", count: 0, minutes: 0, term: "" };
  return { text: `${u.term} ${u.count}회(${u.minutes}분)`, count: u.count, minutes: u.minutes, term: u.term };
}

/** 계획서의 필요내용(「A · B」로 묶인 것은 나눠서)이 이용계획서 권고에 있는지 견줍니다. */
export function compareWithIyong(time: TimeItem[], iy: IyongLite | null): { extra: TimeItem[]; missing: { area: string; item: string }[] } {
  if (!iy) return { extra: [], missing: [] };
  const rec = iy.areas.flatMap((a) => a.items.map((item) => ({ area: a.area, item, k: key(item) })));
  const planKeys = time.flatMap((t) => t.label.split(/\s*·\s*/).map((s) => key(s)));
  const has = (k: string, list: string[]) => list.some((x) => x === k || (x.length >= 4 && k.includes(x)) || (k.length >= 4 && x.includes(k)));
  const recKeys = rec.map((r) => r.k);
  const extra = time.filter((t) => !t.label.split(/\s*·\s*/).some((s) => has(key(s), recKeys)));
  const missing = rec.filter((r) => !has(r.k, planKeys)).map((r) => ({ area: r.area, item: r.item }));
  return { extra, missing };
}

/**
 * 종합의견 3번(개인별장기요양이용계획서와 다른 내용).
 * 어떤 항목이 다른지는 코드가 견줘서 정하고, 사유는 사람이 채웁니다(「[사유 기재]」).
 * 직전 계획서의 3번에 같은 항목의 줄이 있으면 그 줄(사유 포함)을 이어받되, 주기·분이 달라졌으면 알려 줍니다.
 */
export function iyongDiffText(time: TimeItem[], iy: IyongLite | null, previousS3 = ""): string {
  const { extra, missing } = compareWithIyong(time, iy);
  const prevLines = previousS3.split("\n").map((l) => l.trim()).filter(Boolean);
  const inherited = (name: string) => prevLines.find((l) => name.split(/\s*·\s*/).some((part) => key(part).length >= 3 && key(l).includes(key(part))));
  const lines: string[] = [];
  for (const t of extra) {
    const old = inherited(t.label);
    if (old) {
      const same = key(old).includes(key(slot(t))) || key(old).includes(key(`${t.cycle}((${t.minutes}분)`));
      lines.push(same ? old : `${old} [주기·시간 확인: 지금 시간표는 ${slot(t)}]`);
    } else lines.push(`-개인별장기요양이용계획서 상에는 권고하고 있지 않으나 [사유 기재] ${t.label}${josa(t.label, "을/를")} ${slot(t)} 지원함.`);
  }
  const used = new Set<string>();
  for (const m of missing) {
    const old = inherited(m.item);
    if (old) { if (!used.has(old) && !lines.includes(old)) lines.push(old); used.add(old); }
    else lines.push(`-개인별장기요양이용계획서 상에는 ${m.item}${josa(m.item, "을/를")} 권고하고 있으나 [사유 기재] 필요하지 않다고 판단되어 제외하도록 함.`);
  }
  return lines.join("\n");
}

/** 종합의견 4번(모니터링 결과 반영) */
export function monitoringReflectText(changes: PlanChange[], iy: IyongLite | null, weekly: { count: number; minutes: number; term?: string } | null): string {
  const lasting = changes.filter((c) => c.lasting !== false);
  const visit = weekly && weekly.count && weekly.minutes ? `방문요양 ${weekly.term ?? "주"} ${weekly.count}회(${weekly.minutes}분)` : "방문요양";
  const rec = iyongVisit(iy);
  const follow = rec.text && weekly && rec.count === weekly.count && rec.minutes === weekly.minutes ? "장기요양이용계획서에서 권고하는 바와 같이 " : "";
  if (!lasting.length) return `모니터링 결과 어르신의 기능상태와 욕구에 변화가 없어 기존 급여내용을 유지하고 ${follow}${visit}로 하여 장기요양급여계획을 수립함.`;
  return `모니터링 결과(${lasting.map(changePhrase).join(", ")})를 반영하고 ${follow}${visit}로 하여 장기요양급여계획을 수립함.`;
}

export type PlanIssue = { severity: "blocking" | "warning" | "info"; message: string };

/** 새 계획서 시간표의 자동 점검. */
export function checkPlan(p: { time: TimeItem[]; weekly: { count: number; minutes: number; family?: boolean } | null; iyong: IyongLite | null; opinion: Record<string, string>; goals: string; writtenAt: string; appliedFrom: string }): PlanIssue[] {
  const out: PlanIssue[] = [];
  const day = dailyMinutes(p.time);
  if (!p.time.length) out.push({ severity: "blocking", message: "시간표가 비어 있습니다." });
  for (const t of p.time) {
    if (!t.label.trim()) out.push({ severity: "blocking", message: "이름이 없는 항목이 있습니다." });
    if (!(t.minutes > 0)) out.push({ severity: "warning", message: `${t.label}: 시간이 0분입니다.` });
    if (parseCycle(t.cycle).unit === "기타") out.push({ severity: "warning", message: `${t.label}: 주기 「${t.cycle}」를 읽지 못했습니다(일 1회·주 2회·월 1회·필요시 형식).` });
  }
  if (p.weekly?.minutes) {
    if (day !== p.weekly.minutes)
      out.push({ severity: p.weekly.family ? "info" : "warning", message: `「일」 주기 항목의 합이 ${day}분입니다(회당 ${p.weekly.minutes}분과 ${day > p.weekly.minutes ? "넘칩니다" : "모자랍니다"} ${Math.abs(day - p.weekly.minutes)}분).` + (p.weekly.family ? " 가족요양이라 참고만 하십시오." : "") });
  }
  const rec = iyongVisit(p.iyong);
  if (rec.text && p.weekly && (rec.count !== p.weekly.count || rec.minutes !== p.weekly.minutes))
    out.push({ severity: p.weekly.family ? "info" : "warning", message: `이용계획서 권고는 ${rec.text}인데 계획은 ${rec.term || "주"} ${p.weekly.count}회(${p.weekly.minutes}분)입니다.` + (p.weekly.family ? " 가족요양은 180분 기준의 예외입니다." : " 다르게 정한 사유를 종합의견에 적으십시오.") });
  if (!p.iyong) out.push({ severity: "info", message: "이용계획서(공단 권고) 자료가 없어 권고와의 차이는 견주지 못했습니다. 포털에서 이용계획서를 받으면 자동으로 견줍니다." });
  for (const [k, name] of [["s1", "1. 어르신의 신체적·정신적 상태"], ["s2", "2. 서비스 제공방향"], ["s4", "4. 모니터링 결과 반영"]] as const)
    if (!(p.opinion[k] ?? "").trim()) out.push({ severity: "blocking", message: `종합의견 ${name}이(가) 비어 있습니다.` });
  if (/\[사유 기재\]|\[확인 후 기재\]/.test(Object.values(p.opinion).join("\n"))) out.push({ severity: "blocking", message: "종합의견에 「[사유 기재]」가 남아 있습니다. 실제 사유로 바꿔 적으십시오." });
  if (!p.goals.trim()) out.push({ severity: "blocking", message: "장기요양 세부목표가 비어 있습니다." });
  if (!p.writtenAt) out.push({ severity: "blocking", message: "작성일이 없습니다." });
  if (!p.appliedFrom) out.push({ severity: "warning", message: "적용 시작일이 없습니다. 변경계획은 시작일까지 공단에 통보해야 합니다." });
  return out;
}

/** 종합의견 원문을 번호 소제목(1. 2. 3. 4.)으로 나눕니다. 나눌 수 없으면 s1 에 통째로. */
export function splitOpinion(text: string): { s1: string; s2: string; s3: string; s4: string; extra: string } {
  const out = { s1: "", s2: "", s3: "", s4: "", extra: "" };
  const src = String(text ?? "").replace(/\r/g, "");
  const marks = [...src.matchAll(/^[ \t]*([1-4])\s*\.\s*(?=\S)/gm)];
  if (marks.length < 2) { out.s1 = src.trim(); return out; }
  const starts = marks.map((m) => ({ n: Number(m[1]), at: m.index ?? 0 }));
  starts.forEach((s, i) => {
    let body = src.slice(s.at, i + 1 < starts.length ? starts[i + 1].at : src.length).trim();
    // 맨 끝의 ※ 안내는 따로 둡니다.
    if (i === starts.length - 1) {
      const k = body.search(/\n\s*[※*]/);
      if (k > 0) { out.extra = body.slice(k).trim(); body = body.slice(0, k).trim(); }
    }
    const first = body.split("\n")[0];
    const rest = body.slice(first.length).trim();
    const title = first.replace(/^[1-4]\s*\.\s*/, "");
    // 소제목 줄에 본문이 이어 붙은 경우(4번처럼 한 문단)는 그 줄 전체가 본문입니다.
    const text = /모니터링\s*결과\s*\(/.test(title) || title.length > 40 ? [title, rest].filter(Boolean).join("\n") : rest || title;
    const slotKey = /모니터링/.test(title) ? "s4" : /다른\s*(내용|사항)|이용계획서/.test(title) ? "s3" : /제공\s*방향|급여\s*계획|서비스/.test(title) ? "s2" : /상태|기능|욕구/.test(title) ? "s1" : (`s${s.n}` as "s1" | "s2" | "s3" | "s4");
    out[slotKey] = out[slotKey] ? out[slotKey] + "\n" + text : text;
  });
  return out;
}

/** 종합의견 네 부분을 포털에 붙일 한 글로 합칩니다. */
export function joinOpinion(o: { s1?: string; s2?: string; s3?: string; s4?: string; extra?: string }): string {
  const parts: string[] = [];
  if (o.s1?.trim()) parts.push(`1. 어르신의 신체적, 정신적 상태\n${o.s1.trim()}`);
  if (o.s2?.trim()) parts.push(`2. 서비스 제공방향\n${o.s2.trim()}`);
  if (o.s3?.trim()) parts.push(`3. 개인별장기요양이용계획서와 다른 내용\n${o.s3.trim()}`);
  if (o.s4?.trim()) parts.push(`${parts.length + 1}. ${o.s4.trim()}`);
  if (o.extra?.trim()) parts.push(o.extra.trim());
  return parts.join("\n\n");
}
