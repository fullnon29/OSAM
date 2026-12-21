// 급여제공계획서(앱 DB 의 guide_care_plans)로 수급자 기준표의 「후보 변경」을 만듭니다.
//
// 아무것도 바꾸지 않습니다. 표 줄마다 「이렇게 바꾸면 계획서와 맞는다」는 제안과 경고를 돌려줄 뿐이며,
// 반영은 사람이 미리보기에서 고른 것만 표 편집창에 넣고, 저장을 눌러야 파일에 들어갑니다(저장 때 이전 판이 이력에 남습니다).
//
// 사용자가 정한 규칙(2026-11-13)
//   1. 정서는 계획표에 정확히 「일」 주기(일 N회)로 적힌 항목만 인정합니다. 필요시·주 N회는 합산하지 않습니다.
//   2. 종합의견에 적힌 계획 변경성 서술은 「계획서비고」 칸에 옮겨 적기만 합니다(값은 바꾸지 않습니다).
//   3. 「일」 주기 합계가 총 시간(계약시간·이용계획서의 회당 시간)과 다르면 경고합니다.
//   4. 항목은 개인별장기요양이용계획서 기준으로 어르신마다 다릅니다. 계획서에 없는 항목은 ☐(끔)으로 제안합니다.
//   5. 주기가 「필요시」인 항목은 필수 체크가 아닙니다(2026-11-25). 몸씻기뿐 아니라 모든 항목에서 계획서에 있는 것으로 치지 않습니다.
//      같은 칸에 「일」·「주」 주기 항목이 하나라도 있으면 그 칸은 ☑입니다.
//
// 항목(위생~개인활동) 판정은 계획서 항목 이름을 규칙(RULES)으로 8칸에 나누어 봅니다. 80명의 현재 기준표와 견주었을 때
// 칸마다 76~100% 일치했고, 어긋나는 곳이 바로 확인이 필요한 곳입니다.

import type { RefKey, RefRow } from "./reftable";
import { dailyCount } from "./plan-parse";
import type { ParsedIyong } from "./iyong-parse";

export type PlanInput = {
  name: string;
  planNo: string;
  appliedFrom: string;
  appliedTo: string;
  time: { group?: string; label: string; cycle?: string; minutes: number }[];
  cautions: { text: string; tag?: string }[];
  opinion: string;
};

export type FieldChange = { key: RefKey; label: string; from: string; to: string };

export type Candidate = {
  /** 편집창 rows 안의 위치 */
  rowIndex: number;
  name: string;
  worker: string;
  planNo: string;
  appliedFrom: string;
  /** 적용 시작 전(미래)인 계획서 — 기본으로는 반영 대상에서 뺍니다. */
  future: boolean;
  /** 적용기간이 이미 끝남 */
  expired: boolean;
  changes: FieldChange[];
  warnings: string[];
};

export type CandidateReport = {
  today: string;
  candidates: Candidate[];
  /** 변경은 없고 경고만 있는 줄 */
  warnOnly: Candidate[];
  /** 변경도 경고도 없이 계획서와 이미 맞는 줄(적용 시작일을 함께 보여 주기 위함) */
  matched: Candidate[];
  plansNotInTable: string[];
  tableNotInPlans: string[];
  rowsChecked: number;
  rowsSame: number;
  iyongUsed: number;
};

const tidy = (s: string | undefined) => String(s ?? "").replace(/\s+/g, "");

/** 계획서 항목 이름 → 기준표 항목 칸 */
export const RULES: { key: RefKey; pat: RegExp }[] = [
  { key: "hy", pat: /옷|입을|틀니|머리감|손발톱|세수|양치|구강|면도|개인위생|이\s*닦|치아|머리단장|화장|몸단장|외모|세면/ },
  { key: "bs", pat: /몸\s*씻|목욕/ },
  { key: "meal", pat: /식사\s*도움|식사도움|식사하기|식사\s*지시|음식\s*준비|식단/ },
  { key: "pos", pat: /체위|욕창|자세|일어나\s*앉|누워/ },
  { key: "move", pat: /이동|부축|보행|걷기|운동|관절/ },
  { key: "toilet", pat: /화장실|배변|배설|기저귀|배뇨|소변|대변/ },
  // 「음식 준비·식단」은 신체활동지원 그룹의 항목(식사도움 칸)이라 가사 및 일상생활지원의 식사준비 칸에는 넣지 않습니다
  // (2026-11-26, 계획서 80건 중 14건 모두 신체활동지원 그룹. 김지옥 님처럼 가사 항목이 없는데 식사준비가 ☑로 제안되던 문제).
  { key: "cook", pat: /취사|식사준비|세탁|청소|장보기|주변|설거지|환경/ },
  { key: "personal", pat: /외출|동행|병원|산책|개인활동/ },
];
const CHECK_KEYS = RULES.map((r) => r.key);
export const LABELS: Partial<Record<RefKey, string>> = {
  phy: "신체", house: "가사", emo: "정서", cog: "인지", bath: "몸씻", hy: "위생", bs: "몸씻기", meal: "식사도움", pos: "체위",
  move: "이동", toilet: "화장실", cook: "식사준비", personal: "개인활동", planNote: "계획서비고",
};

/** 이름들(여러 항목)에서 걸리는 항목 칸의 집합 */
export function checksOf(texts: string[]): Set<RefKey> {
  const got = new Set<RefKey>();
  for (const t of texts) for (const r of RULES) if (r.pat.test(t)) got.add(r.key);
  return got;
}

const onOff = (v: string): boolean | null => {
  const t = (v ?? "").trim();
  if (!t) return null;
  if (/^(☑|✓|✔|V|O|Y|예|체크|1)$/i.test(t)) return true;
  if (/^(☐|□|X|N|아니오|0|-)$/i.test(t)) return false;
  return null;
};

/** 몸씻기 주기를 표의 글자 모양으로: 주 1회→주1, 월 2회→월2, 일 N회→매일, 필요시 */
export function normalizeBath(cycle: string): string {
  const t = tidy(cycle).replace(/회$/, "");
  if (!t) return "";
  if (/^일\d*$/.test(t) || t === "매일") return "매일";
  if (/^(주|월)\d+$/.test(t)) return t;
  if (t === "필요시") return "필요시";
  return t;
}
const bathKey = (v: string) => normalizeBath(v).replace(/^x$/i, "").replace(/^없음$/, "");

const toInt = (v: string): number | null => {
  const t = (v ?? "").trim();
  if (!t) return 0;
  return /^\d+(\.0+)?$/.test(t) ? Math.round(Number(t)) : null;
};

/**
 * 종합의견에서 「이용계획서의 권고와 다르게 정한 이유·변경」을 말하는 문장만 비고로 옮깁니다.
 * 어르신의 상태 설명(질병·생활 모습)은 옮기지 않습니다. 문장은 마침표·줄바꿈으로 나누어 봅니다.
 */
const PLAN_CHANGE = /이용계획서|권고|제외|추가로|추가하|추가함|변경|요청으로|원하/;
export function noteFromPlan(p: PlanInput): string {
  const sentences = String(p.opinion ?? "")
    .replace(/\r/g, "")
    .split(/\n+|(?<=[.])\s+/)
    .map((x) => x.replace(/^[\s\-•·ㆍ※■*\d.)]+/, "").replace(/\s+/g, " ").trim())
    .filter((x) => x.length >= 8);
  const out: string[] = [];
  for (const sn of sentences) {
    if (!PLAN_CHANGE.test(sn)) continue;
    const t = sn.length > 160 ? sn.slice(0, 160) + "…" : sn;
    if (!out.includes(t)) out.push(t);
    if (out.length >= 5) break;
  }
  return out.join(" / ");
}

type Derived = {
  daily: number;
  phy: number;
  house: number;
  emo: number;
  cog: number;
  other: number;
  checks: Set<RefKey>;
  /** 「필요시」 주기 항목만 있어서 ☑로 보지 않은 칸 */
  asNeededOnly: Set<RefKey>;
  bath: string;
  hasBathItem: boolean;
};

/** 주기가 「필요시」(또는 수시)인가. 주기가 비어 있어도 계획서 읽기에서 「필요시」로 들어옵니다. */
export const isAsNeeded = (cycle: string | undefined): boolean => /필요시|수시/.test(tidy(cycle));

function derive(p: PlanInput): Derived {
  const sum = (re: RegExp) =>
    p.time.filter((t) => re.test(t.group ?? "")).reduce((a, t) => a + dailyCount(t.cycle ?? "") * (t.minutes || 0), 0);
  const phy = sum(/신체/);
  const house = sum(/일상|가사/);
  const emo = sum(/정서/);
  const cog = sum(/인지/);
  const daily = p.time.reduce((a, t) => a + dailyCount(t.cycle ?? "") * (t.minutes || 0), 0);
  const bathItem = p.time.find((t) => /몸\s*씻|목욕/.test(t.label));
  const checks = checksOf(p.time.filter((t) => !isAsNeeded(t.cycle)).map((t) => t.label));
  return {
    daily, phy, house, emo, cog, other: daily - phy - house - emo - cog,
    // 「필요시」 주기 항목은 필수 체크가 아닙니다. 몸씻기는 특히 몸씻 칸에 필요시로 적고 ☐로 두는 것이 관례입니다(80명 중 73명 일치).
    checks,
    asNeededOnly: new Set([...checksOf(p.time.map((t) => t.label))].filter((k) => !checks.has(k))),
    bath: bathItem ? normalizeBath(bathItem.cycle ?? "") : "",
    hasBathItem: !!bathItem,
  };
}

export function buildCandidates(rows: RefRow[], plans: PlanInput[], iyongs: ParsedIyong[], today: string): CandidateReport {
  const planBy = new Map(plans.map((p) => [tidy(p.name), p]));
  const iyongBy = new Map(iyongs.map((y) => [tidy(y.name), y]));
  const candidates: Candidate[] = [];
  const warnOnly: Candidate[] = [];
  const matched: Candidate[] = [];
  let rowsSame = 0;
  let rowsChecked = 0;
  const seen = new Set<string>();

  rows.forEach((row, rowIndex) => {
    const k = tidy(row.name);
    const plan = planBy.get(k);
    if (!k || !plan) return;
    seen.add(k);
    rowsChecked++;
    const d = derive(plan);
    const iy = iyongBy.get(k);
    const style = [...CHECK_KEYS.map((x) => row[x])].some((v) => /[☑☐]/.test(v)) ? { on: "☑", off: "☐" } : { on: "V", off: "-" };
    const changes: FieldChange[] = [];
    const warnings: string[] = [];
    const push = (key: RefKey, from: string, to: string) => changes.push({ key, label: LABELS[key] ?? String(key), from, to });

    const future = !!plan.appliedFrom && plan.appliedFrom > today;
    const expired = !!plan.appliedTo && plan.appliedTo < today;
    if (future) warnings.push(`이 계획서는 ${plan.appliedFrom}부터 적용됩니다(아직 시작 전). 그때까지는 이전 계획서 값이 맞습니다 — 기본으로 반영에서 뺐습니다.`);
    if (expired) warnings.push(`이 계획서의 적용기간이 ${plan.appliedTo}에 끝났습니다. 새 계획서를 받아 오십시오.`);

    // 1) 분 배분 — 가족케어 줄은 시간표가 달라 건드리지 않습니다.
    const isFamily = !!row.family.trim();
    if (isFamily) {
      warnings.push("가족케어 줄이라 분 배분은 계획서와 견주지 않았습니다(직접 확인).");
    } else {
      for (const [key, want] of [["phy", d.phy], ["house", d.house], ["emo", d.emo]] as [RefKey, number][]) {
        const cur = toInt(row[key]);
        if (cur === null) {
          warnings.push(`${LABELS[key]} 칸이 숫자가 아닌 글자(“${row[key]}”)라 견주지 못했습니다. 계획서는 ${want}분입니다.`);
        } else if (cur !== want) {
          push(key, row[key] || "0", String(want));
        }
      }
      const curCog = toInt(row.cog);
      if (d.cog > 0 && curCog !== null && curCog !== d.cog) {
        // 5등급은 신체 칸에 「인지60/ 함께120」처럼 적혀 있는 일이 많습니다. 계획서의 인지활동 시간은 인지+함께의 합계라서,
        // 신체 칸 글자는 그대로 두고 인지 칸에는 글자 속 「인지」 분만 넣습니다(합계가 계획서와 맞을 때).
        const txt = row.phy;
        const mc = /인지\s*(\d+)/.exec(txt);
        if (mc) {
          const nums = (txt.match(/\d+/g) ?? []).map(Number);
          const total = nums.reduce((a, b) => a + b, 0);
          const cogPart = Number(mc[1]);
          if (total === d.cog) {
            if (curCog !== cogPart) push("cog", row.cog || "0", String(cogPart));
            warnings.push(`인지활동 합계 ${d.cog}분 = 신체 칸 글자 「${txt.trim()}」(인지 ${cogPart} + 나머지 ${total - cogPart}). 신체 칸은 그대로 두고 인지 칸만 ${cogPart}분으로 제안했습니다.`);
          } else {
            push("cog", row.cog || "0", String(d.cog));
            warnings.push(`신체 칸 글자 「${txt.trim()}」의 합계 ${total}분이 계획서 인지활동 ${d.cog}분과 다릅니다. 인지 칸은 계획서 값으로 제안했으니 확인하십시오.`);
          }
        } else push("cog", row.cog || "0", String(d.cog));
      }
      else if (d.cog === 0 && curCog !== null && curCog > 0) warnings.push(`인지 칸은 ${curCog}분인데 계획서에는 「일」 주기 인지 항목이 없습니다(5등급 인지지원 여부 확인).`);
    }

    // 2) 몸씻 주기
    const curBath = bathKey(row.bath);
    if (d.hasBathItem && d.bath && curBath !== d.bath) push("bath", row.bath, d.bath);
    else if (!d.hasBathItem && curBath) warnings.push(`몸씻 칸은 “${row.bath}”인데 계획서에 몸씻기 항목이 없습니다.`);

    // 「필요시」뿐인 항목이 표에서 ☑이면 필수 체크로 잘못 올라가 있는 것이라 눈에 띄게 알립니다.
    const markedButAsNeeded = [...d.asNeededOnly].filter((k) => onOff(row[k]) === true);
    if (markedButAsNeeded.length) {
      const names = markedButAsNeeded.map((k) => LABELS[k] ?? String(k)).join(", ");
      const bathNote = markedButAsNeeded.includes("bs") ? ` 몸씻 칸: “${row.bath || "빈 칸"}”.` : "";
      warnings.push(`계획서에는 「필요시」뿐인 항목이 기준표에서 ☑입니다: ${names}. 필요시는 필수 체크가 아니라서 ☐로 제안했으니 확인하십시오.${bathNote}`);
    }

    // 3) 항목 체크 — 계획서에 있으면 ☑, 없으면 ☐
    for (const key of CHECK_KEYS) {
      // 가족케어 줄은 가사 및 일상생활지원(식사준비·개인활동)을 절대 넣지 않습니다(2026-11-26).
      const wantOn = d.checks.has(key) && !(isFamily && (key === "cook" || key === "personal"));
      const cur = onOff(row[key]);
      const to = wantOn ? style.on : style.off;
      if (cur === null) {
        // 빈 칸(손대지 않음)은 계획서에 있는 항목만 채우자고 제안합니다. 없는 항목까지 ☐로 바꾸지는 않습니다.
        if (wantOn) push(key, "", to);
      } else if (cur !== wantOn) {
        push(key, row[key], to);
      }
    }

    // 4) 계획서비고 — 값은 바꾸지 않고 옮겨 적기만 합니다.
    const note = noteFromPlan(plan);
    if (note && tidy(note) !== tidy(row.planNote)) push("planNote", row.planNote, note);

    // 경고: 일 주기 합계 ≠ 총 시간 (규칙 3)
    if (d.daily > 0) {
      const cm = toInt(row.contractMin);
      if (!isFamily && cm && cm > 0 && cm !== d.daily) warnings.push(`일 주기 합계 ${d.daily}분 ≠ 기준표 계약시간 ${cm}분.`);
      const use = iy?.use.find((u) => /방문요양/.test(u.type));
      // 가족요양은 이용계획서의 회당 시간(180분 이상 등)과 다르게 정하는 것이 정상이라 이 경고에서 뺍니다(기준표의 가족케어 줄, 또는 종합의견에 가족요양이라고 적힌 경우).
      const familyException = isFamily || /가족\s*(방문\s*)?요양/.test(plan.opinion);
      if (!familyException && use && use.minutes > 0 && d.daily < use.minutes) warnings.push(`일 주기 합계 ${d.daily}분이 이용계획서의 회당 ${use.minutes}분(이상)보다 적습니다.`);
    } else {
      warnings.push("계획서에 「일」 주기 항목의 시간이 없어 일 합계를 알 수 없습니다.");
    }
    if (d.other !== 0) warnings.push(`일 주기 합계에 신체·가사·정서·인지 밖의 항목 ${d.other}분이 들어 있습니다.`);

    // 경고: 이용계획서에 권고되지 않은 항목이 계획서에 있음 (규칙 4)
    if (iy) {
      const iyChecks = checksOf(iy.areas.flatMap((a) => a.items));
      const onlyPlan = [...d.checks].filter((x) => !iyChecks.has(x));
      if (onlyPlan.length) warnings.push(`이용계획서에 권고되지 않은 항목이 계획서에 있습니다: ${onlyPlan.map((x) => LABELS[x]).join(", ")}.`);
      const planAreas = new Set(plan.time.map((t) => tidy(t.group)).filter(Boolean));
      const iyAreas = new Set(iy.areas.flatMap((a) => tidy(a.area).split(",")));
      const extra = [...planAreas].filter((g) => ![...iyAreas].some((a) => a && (g.startsWith(a) || a.startsWith(g.split(",")[0]))));
      if (extra.length) warnings.push(`이용계획서에 없는 영역이 계획서에 있습니다: ${extra.join(", ")}.`);
    }

    const cand: Candidate = {
      rowIndex, name: row.name, worker: row.worker, planNo: plan.planNo, appliedFrom: plan.appliedFrom, future, expired, changes, warnings,
    };
    if (changes.length) candidates.push(cand);
    else {
      rowsSame++;
      if (warnings.length) warnOnly.push(cand);
      else matched.push(cand);
    }
  });

  const tableNames = new Set(rows.map((r) => tidy(r.name)).filter(Boolean));
  return {
    today,
    candidates,
    warnOnly,
    matched,
    plansNotInTable: plans.filter((p) => !tableNames.has(tidy(p.name))).map((p) => p.name),
    tableNotInPlans: [...new Set(rows.filter((r) => r.name.trim() && !planBy.has(tidy(r.name))).map((r) => r.name))],
    rowsChecked,
    rowsSame,
    iyongUsed: iyongs.length,
  };
}
