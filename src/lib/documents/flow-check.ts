// 서류 흐름 검증: 욕구사정 ↔ 위험도평가 ↔ 급여제공계획 ↔ 모니터링이 서로 맞는지 코드로 판정합니다.
//
// 근거(2026 평가 교육자료 4쪽·37~38쪽):
//   - 위험도평가에 "약 3개 이상 복용"인데 욕구사정에 "복용하는 약이 없음"이면 두 지표 모두 감점.
//   - 위험도평가에서 많이 깎이는 것: 성함·인정번호 불일치, 개별 점수와 합계가 다름, 점수 누락.
//
// 원칙
//   1) 서류에서 "사실"을 뽑는 일(parse*)과, 사실끼리 맞는지 판정하는 일(crossCheck)을 나눕니다.
//      판정은 이 파일의 규칙(코드)이 하고, AI 는 쓰지 않습니다.
//   2) 읽을 수 없는 것은 "일치"로 처리하지 않고 "확인 불가"로 남깁니다.
//   3) 모든 사실에는 근거 문장(quote)을 붙여 사람이 원문과 대조할 수 있게 합니다.
//
// 웹과 로컬 프로그램이 함께 쓰는 공용 모듈이라 server-only 가드를 두지 않습니다.

/* ── 체크 표시 읽기 ─────────────────────────────────────────── */

export type Mark = "checked" | "empty" | "unknown";

// 한글 서식에서 쓰이는 체크 글자. ■·√ 는 앱이 한글 서식에 체크를 찍을 때 쓰는 글자입니다.
const CHECKED = "☑☒✓✔■√";
const EMPTY = "□☐";

const squash = (s: string) => s.replace(/\s+/g, "");

/** 라벨 글자 사이의 공백이 달라도 찾을 수 있게 만든 정규식 */
function labelRegex(label: string): RegExp {
  const chars = [...squash(label)].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(chars.join("\\s*"));
}

/** text 안에서 라벨 앞에 붙은 체크 글자를 읽습니다. 글자가 없으면 unknown. */
export function readOption(text: string, label: string, from = 0, to = text.length): Mark {
  const seg = text.slice(from, to);
  const re = new RegExp(labelRegex(label).source, "g");
  // 같은 낱말이 문장 속에도 나오므로(예: 「치매안심센터」) 체크 글자가 붙은 첫 자리를 찾습니다.
  for (const m of seg.matchAll(re)) {
    const before = seg.slice(Math.max(0, m.index! - 4), m.index!).replace(/[\s\n]/g, "");
    const last = before.slice(-1);
    if (last && CHECKED.includes(last)) return "checked";
    if (last && EMPTY.includes(last)) return "empty";
  }
  return "unknown";
}

/* ── 위험도평가(낙상·욕창·인지) ────────────────────────────── */

export type RiskDoc = {
  kind: "fall" | "braden";
  /** 항목별 점수(낙상 7개, 욕창 6개). 읽지 못한 항목이 있으면 개수가 모자랍니다. */
  items: number[];
  total: number | null;
  /** 항목 합과 합계가 같은가. 항목이 모자라면 null(판정 불가) */
  sumOk: boolean | null;
  date: string | null;
  ltcNo: string | null;
  /** 낙상평가의 「복용한 약」 항목 점수(7번째 항목). 읽지 못하면 null */
  medScore: number | null;
  /** 낙상평가의 「배변」 항목 점수(3번째) */
  excretionScore: number | null;
  note: string | null;
};

const EXPECT_ITEMS = { fall: 7, braden: 6 } as const;

function sectionOf(text: string, start: RegExp, stops: RegExp[]): string | null {
  const s = text.search(start);
  if (s < 0) return null;
  const rest = text.slice(s + 1);
  let end = rest.length;
  for (const r of stops) {
    const at = rest.search(r);
    if (at >= 0 && at < end) end = at;
  }
  return rest.slice(0, end);
}

function dateIn(section: string): string | null {
  const m = section.match(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
}

function parseRiskSection(kind: "fall" | "braden", sec: string): RiskDoc | null {
  const flat = sec.replace(/\s+/g, " ");
  const totalM = flat.match(/합계\s*[^0-9]{0,6}?(\d{1,3})\s*점/);
  if (!totalM) return null;
  const total = Number(totalM[1]);
  const headEnd = kind === "fall" ? flat.search(/평가\s*연령/) : flat.search(/항목\s*척도\(?배점\)?\s*내용\s*점수/);
  const bodyStart = headEnd >= 0 ? headEnd : 0;
  const body = flat.slice(bodyStart, flat.indexOf(totalM[0], bodyStart));
  const items = [...body.matchAll(/(\d)\s*점/g)].map((m) => Number(m[1]));
  const want = EXPECT_ITEMS[kind];
  const sumOk = items.length === want ? items.reduce((a, b) => a + b, 0) === total : null;
  const ltc = flat.match(/장기요양인정번호\s*(L\d{9,12})/);
  const noteM = flat.match(/기타의견\s*(.{0,600}?)(?=\d{4}\s*년\s*\d{1,2}\s*월|직종\s*\/|$)/);
  return {
    kind,
    items,
    total,
    sumOk,
    date: dateIn(sec),
    ltcNo: ltc ? ltc[1] : null,
    medScore: kind === "fall" && items.length === 7 ? items[6] : null,
    excretionScore: kind === "fall" && items.length === 7 ? items[2] : null,
    note: noteM?.[1]?.trim() || null,
  };
}

export type RiskDocs = { fall: RiskDoc | null; braden: RiskDoc | null; cist: { total: number; date: string | null } | null };

/** 한 서류(또는 이어 붙은 서류)에서 낙상·욕창·인지 평가를 읽습니다. */
export function parseRiskDocs(text: string): RiskDocs {
  const FALL = /Huhn의?\s*낙상위험도|낙상위험도\s*평가도구/;
  const BRADEN = /Braden\s*scale|욕창위험도\s*평가도구/i;
  const CIST = /인지선별검사\s*\(?CIST|인지선별검사/;
  const fallSec = sectionOf(text, FALL, [BRADEN, CIST]);
  const bradenSec = sectionOf(text, BRADEN, [CIST]);
  const cistSec = sectionOf(text, CIST, []);
  const fall = fallSec ? parseRiskSection("fall", fallSec) : null;
  const braden = bradenSec ? parseRiskSection("braden", bradenSec) : null;
  let cist: RiskDocs["cist"] = null;
  if (cistSec) {
    const m = cistSec.replace(/\s+/g, " ").match(/합계\s*[^0-9]{0,6}?(\d{1,3})\s*점/);
    if (m) cist = { total: Number(m[1]), date: dateIn(cistSec) };
  }
  return { fall, braden, cist };
}

/** 낙상평가 「복용한 약」 점수 → 복용 개수(서식의 첫 선택지가 가장 높은 점수) */
export function medCountFromScore(score: number | null): "none" | "1" | "2" | "3+" | null {
  if (score === null) return null;
  if (score >= 4) return "3+";
  if (score === 3) return "2";
  if (score === 2) return "1";
  return "none";
}

/* ── 욕구사정 ───────────────────────────────────────────────── */

export type MedState = {
  /** true=약 복용 있음, false=복용하는 약 없음, null=알 수 없음 */
  present: boolean | null;
  /**
   * marked   : 선택 표시(체크 글자)로 읽음
   * app      : 앱에서 직접 쓴 응답
   * inferred : 체크 글자는 없고 사유·병원명 같은 적힌 내용으로 추정(사람 확인 필요)
   * oldForm  : 서식에 복약 항목이 없음(2026 이전 서식)
   * unreadable : 항목은 있으나 선택을 읽을 수 없음
   */
  basis: "marked" | "app" | "inferred" | "oldForm" | "unreadable";
  quote: string;
};

export type AssessFacts = {
  source: "hwp" | "app";
  meds: MedState;
  /** 질병·상태 선택(치매 등). 읽지 못한 것은 unknown */
  dementia: Mark;
};

const MED_LABELS = {
  none: "복용하는 약이 없음",
  regular: "정기적 약 복용",
  irregular: "비정기적 약 복용",
  sleep: "수면장애로 인한 약 복용",
};

function medFromText(text: string): MedState {
  const anchor = labelRegex(MED_LABELS.none).exec(text);
  if (!anchor) return { present: null, basis: "oldForm", quote: "이 서식에는 복약 항목이 없습니다" };
  const from = Math.max(0, anchor.index - 6);
  const to = Math.min(text.length, anchor.index + 420);
  const flat = text.slice(from, to).replace(/\s+/g, " ");
  const mk = {
    none: readOption(text, MED_LABELS.none, from, to),
    regular: readOption(text, MED_LABELS.regular, from, to),
    irregular: readOption(text, MED_LABELS.irregular, from, to),
    sleep: readOption(text, MED_LABELS.sleep, from, to),
  };
  const known = Object.values(mk).filter((v) => v !== "unknown").length;
  if (known >= 2) {
    const anyMed = mk.regular === "checked" || mk.irregular === "checked" || mk.sleep === "checked";
    if (mk.none === "checked" && !anyMed) return { present: false, basis: "marked", quote: flat.slice(0, 160) };
    if (anyMed && mk.none !== "checked") return { present: true, basis: "marked", quote: flat.slice(0, 160) };
    if (mk.none === "checked" && anyMed) return { present: null, basis: "unreadable", quote: "「복용하는 약이 없음」과 「약 복용」이 함께 체크되어 있습니다. " + flat.slice(0, 120) };
    return { present: null, basis: "unreadable", quote: "복약 칸에 체크가 하나도 없습니다. " + flat.slice(0, 120) };
  }
  // 체크 글자가 없는 파일: 정기적 약 복용 뒤에 사유·병원명이 적혀 있으면 복용 중으로 추정
  const reg = /정기적\s*약\s*복용\s*\(?\s*사유\s*:?\s*([^,)]{1,40})/.exec(flat);
  const reason = reg?.[1]?.replace(/병원명|진료주기|월|회|[:\s]/g, "") ?? "";
  if (reason.length >= 2) return { present: true, basis: "inferred", quote: flat.slice(0, 160) };
  return { present: null, basis: "unreadable", quote: "복약 항목은 있으나 선택 표시를 읽을 수 없습니다. " + flat.slice(0, 120) };
}

export function assessFactsFromText(text: string): AssessFacts {
  return { source: "hwp", meds: medFromText(text), dementia: readOption(text, "치매") };
}

/** 앱에서 직접 쓴 욕구사정 응답(needs_assessments.responses)에서 같은 사실을 만듭니다. */
export function assessFactsFromResponses(r: Record<string, unknown>): AssessFacts {
  const med = Array.isArray(r.s2b_medication) ? (r.s2b_medication as string[]) : r.s2b_medication ? [String(r.s2b_medication)] : [];
  let meds: MedState;
  if (!med.length) meds = { present: null, basis: "unreadable", quote: "복약 및 의료이용 칸이 비어 있습니다" };
  else if (med.includes(MED_LABELS.none) && med.length === 1) meds = { present: false, basis: "app", quote: MED_LABELS.none };
  else if (med.includes(MED_LABELS.none)) meds = { present: null, basis: "unreadable", quote: "「복용하는 약이 없음」과 다른 항목이 함께 선택되어 있습니다" };
  else meds = { present: true, basis: "app", quote: med.join(", ") };
  const dis = Array.isArray(r.s2a_diseases) ? (r.s2a_diseases as string[]) : [];
  return { source: "app", meds, dementia: dis.length ? (dis.includes("치매") ? "checked" : "empty") : "unknown" };
}

/* ── 급여제공계획 ───────────────────────────────────────────── */

export type Domain = "medication" | "fall" | "pressure" | "cognition" | "excretion";

export const DOMAIN_LABEL: Record<Domain, string> = {
  medication: "복약",
  fall: "낙상예방·이동",
  pressure: "욕창예방·체위변경",
  cognition: "인지·정서",
  excretion: "배설",
};

const DOMAIN_RE: Record<Domain, RegExp> = {
  medication: /복약|약복용|약을|투약|약물/,
  fall: /낙상|부축|보행|이동시|이동보조|이동도움/,
  pressure: /욕창|체위변경|체위를/,
  cognition: /인지|치매|기억|회상|말벗|정서/,
  excretion: /배설|기저귀|화장실|대소변|배변|실금/,
};

export type PlanFacts = {
  has: Record<Domain, string[]>;
  chars: number;
  /** 계획서 작성일(YYYY-MM-DD) — 위험도평가가 얼마나 오래됐는지 볼 때 씁니다 */
  writtenAt?: string | null;
  /** 급여 항목이 인지활동형 프로그램뿐(5등급). 이런 계획서에는 복약·이동 같은 신체 서비스를 넣을 수 없습니다 */
  cognitionOnly?: boolean;
};

/** 5등급 인지활동형 방문요양의 급여 항목인가 */
export const isCognitionOnly = (labels: string[]): boolean => {
  const ls = labels.map((x) => x.trim()).filter(Boolean);
  return ls.length > 0 && ls.every((l) => /인지\s*활동|인지\s*자극|일상\s*생활\s*함께/.test(l));
};

/** 급여제공계획 서류의 글(공백이 붙어 나오는 경우가 많아 공백을 모두 없애고 찾습니다). */
export function planFactsFromText(text: string): PlanFacts {
  // 욕구사정과 이어 붙은 서류는 계획서 부분만 씁니다.
  const flatAll = squash(text);
  const start = Math.max(flatAll.lastIndexOf("급여제공계획서"), 0);
  const flat = flatAll.slice(start > flatAll.length / 3 ? start : 0);
  const has = {} as Record<Domain, string[]>;
  for (const d of Object.keys(DOMAIN_RE) as Domain[]) {
    const out: string[] = [];
    for (const m of flat.matchAll(new RegExp(".{0,14}(" + DOMAIN_RE[d].source + ").{0,22}", "g"))) {
      out.push(m[0]);
      if (out.length >= 2) break;
    }
    has[d] = out;
  }
  return { has, chars: flat.length };
}

/** 포털에서 받은 급여제공계획서(screenData)의 목표·종합의견·서비스 항목 이름에서 같은 사실을 읽습니다. */
export type PortalPlan = {
  ds_npba50Prn?: { POF_PLNPP_MGMT_NO?: string; GOAL_CONTN?: string; OVR_OPIN_CONTN?: string; WRT_DT?: string; ADPT_FR_DT?: string; ADPT_TO_DT?: string }[];
  ds_npba51Prn?: { LTCP_CONTN_NM?: string; FTU_DETAIL_NM?: string; MNTR_DETAIL_GOAL_CONTN?: string }[];
};

export type PlanHead = PlanFacts & {
  planNo: string | null;
  writtenAt: string | null;
  appliedFrom: string | null;
  appliedTo: string | null;
  /** 종합의견 전문 */
  opinion: string;
  /** 모니터링에서 평가하는 세부목표(중복 제거) */
  goals: string[];
};

/** 포털은 목표 여러 개를 한 칸에 이어 붙이기도 하므로 「…다.」 단위로 나눕니다. */
export function splitGoals(t: string): string[] {
  return t.split(/(?<=다\.)\s*|\n+/).map((x) => x.trim()).filter(Boolean);
}

/** 20251212 · 2025.12.12 · 2025/12/12 · 2025-12-12 → 2025-12-12 (읽을 수 없으면 null) */
const isoDate = (d?: string | null) => {
  const m = String(d ?? "").match(/(\d{4})\D?(\d{1,2})\D?(\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
};

export function planFactsFromPortal(sd: PortalPlan): PlanHead {
  const head = sd.ds_npba50Prn?.[0] ?? {};
  const parts = [head.GOAL_CONTN ?? "", head.OVR_OPIN_CONTN ?? ""];
  const goals: string[] = [];
  const labels: string[] = [];
  for (const r of sd.ds_npba51Prn ?? []) {
    if (r.LTCP_CONTN_NM) labels.push(r.LTCP_CONTN_NM);
    parts.push(r.LTCP_CONTN_NM ?? "", r.FTU_DETAIL_NM ?? "", r.MNTR_DETAIL_GOAL_CONTN ?? "");
    for (const g of splitGoals(r.MNTR_DETAIL_GOAL_CONTN ?? "")) if (!goals.some((x) => squash(x) === squash(g))) goals.push(g);
  }
  const f = planFactsFromText(parts.join("\n"));
  return {
    ...f,
    planNo: head.POF_PLNPP_MGMT_NO ?? null,
    writtenAt: isoDate(head.WRT_DT),
    appliedFrom: isoDate(head.ADPT_FR_DT),
    appliedTo: isoDate(head.ADPT_TO_DT),
    opinion: head.OVR_OPIN_CONTN ?? "",
    goals,
    cognitionOnly: isCognitionOnly(labels),
  };
}

/** 앱에서 쓰는 중인 계획서(초안) 글에서 같은 모양의 사실을 만듭니다. */
export function planHeadFromDraft(d: { writtenAt: string | null; appliedFrom: string | null; opinion: string; goals: string; timeLabels: string[] }): PlanHead {
  const f = planFactsFromText([d.goals, d.opinion, ...d.timeLabels].join("\n"));
  return { ...f, planNo: null, writtenAt: d.writtenAt, appliedFrom: d.appliedFrom, appliedTo: null, opinion: d.opinion, goals: d.goals.split(/\n+/).map((x) => x.trim()).filter(Boolean), cognitionOnly: isCognitionOnly(d.timeLabels) };
}

/* ── 대조 규칙 ──────────────────────────────────────────────── */

export type Severity = "mismatch" | "omission" | "unknown" | "doc";

export type Finding = {
  code: string;
  severity: Severity;
  title: string;
  /** 어느 서류에서 무엇을 읽었는지 */
  detail: string;
  /** 어떻게 고치면 되는지 */
  fix: string;
};

export type FlowInput = {
  assess?: AssessFacts | null;
  fall?: RiskDoc | null;
  braden?: RiskDoc | null;
  cist?: { total: number } | null;
  plan?: PlanFacts | null;
};

const SEV_ORDER: Record<Severity, number> = { mismatch: 0, doc: 1, omission: 2, unknown: 3 };

export function crossCheck(i: FlowInput): Finding[] {
  const out: Finding[] = [];
  const { assess, fall, braden, plan } = i;

  // 서류 자체 검산 (교육자료 38쪽)
  for (const d of [fall, braden]) {
    if (!d) continue;
    const name = d.kind === "fall" ? "낙상위험도 평가" : "욕창위험도 평가";
    if (d.sumOk === false)
      out.push({
        code: "S1",
        severity: "doc",
        title: `${name}: 항목 점수의 합이 합계와 다릅니다`,
        detail: `항목 점수 ${d.items.join("+")} = ${d.items.reduce((a, b) => a + b, 0)}, 서류에 적힌 합계 ${d.total}점 (${d.date ?? "날짜 불명"})`,
        fix: "원본 서류에서 틀린 쪽(항목 점수 또는 합계)을 바로잡아 다시 저장·통보합니다.",
      });
    if (d.sumOk === null) {
      const sum = d.items.reduce((a, b) => a + b, 0);
      out.push({
        code: "S3",
        severity: "unknown",
        title: `${name}: 항목 점수를 모두 읽지 못했습니다`,
        detail:
          `읽은 항목 ${d.items.length}개 / 필요 ${EXPECT_ITEMS[d.kind]}개 (합계 ${d.total}점, 읽은 점수의 합 ${sum}점` +
          (sum === d.total ? " — 읽지 못한 칸을 0점으로 보면 합계와 맞습니다)" : ")"),
        fix: "원본에서 점수가 빈 칸이 없는지 확인합니다. 빈 칸은 「점수가 빠져 있는 경우」로 감점될 수 있으니 0점이어도 「0점」이라고 적습니다.",
      });
    }
  }

  // 복약: 위험도 ↔ 욕구사정 ↔ 계획
  const medCount = medCountFromScore(fall?.medScore ?? null);
  const riskHasMed = medCount === null ? null : medCount !== "none";
  const planMed = plan ? plan.has.medication.length > 0 : null;

  if (riskHasMed === true && assess) {
    if (assess.meds.present === false)
      out.push({
        code: "M1",
        severity: "mismatch",
        title: "복약: 위험도평가는 약을 복용하는데 욕구사정은 「복용하는 약이 없음」",
        detail: `낙상 「복용한 약」 점수 ${fall!.medScore}점(약 ${medCount === "3+" ? "3개 이상" : medCount + "개"}) ↔ 욕구사정 ${assess.meds.basis === "app" ? "(앱 작성)" : ""}: ${assess.meds.quote}`,
        fix: "실제 복용 여부를 어르신·보호자에게 확인해 욕구사정(복약 및 의료이용)과 위험도평가 중 틀린 쪽을 고칩니다. 두 서류가 같아야 합니다.",
      });
    else if (assess.meds.present === null && assess.meds.basis !== "oldForm")
      out.push({
        code: "M0",
        severity: "unknown",
        title: "복약: 욕구사정의 복약 선택을 읽을 수 없어 위험도평가와 대조하지 못했습니다",
        detail: `낙상 「복용한 약」 ${fall!.medScore}점 ↔ 욕구사정: ${assess.meds.quote}`,
        fix: "욕구사정 한글 서식의 체크 칸(□→☑)을 글자로 표시해 다시 올리거나, 앱에서 복약 및 의료이용 칸을 직접 확인해 저장합니다.",
      });
  }
  if (riskHasMed === true && assess && assess.meds.basis === "oldForm")
    out.push({
      code: "M0b",
      severity: "unknown",
      title: "복약: 이 욕구사정 서식에는 복약 항목이 없습니다(2026 서식으로 새로 작성 필요)",
      detail: `낙상 「복용한 약」 ${fall!.medScore}점 — 대조할 욕구사정 항목이 없습니다.`,
      fix: "2026년 서식(복약 및 의료이용 칸 포함)으로 올해 욕구사정을 작성할 때 위험도평가와 맞춥니다.",
    });
  if (planMed === true && assess && assess.meds.present === false)
    out.push({
      code: "M3",
      severity: "mismatch",
      title: "복약: 급여제공계획에 복약 도움이 있는데 욕구사정은 「복용하는 약이 없음」",
      detail: `계획: …${plan!.has.medication[0]}… ↔ 욕구사정: ${assess.meds.quote}`,
      fix: "욕구사정을 실제에 맞게 고치거나 계획의 복약 항목을 정리합니다.",
    });
  if (riskHasMed === true && planMed === false)
    out.push({
      code: "M2",
      severity: "omission",
      title: "복약: 위험도평가에서 약을 복용 중인데 급여제공계획에 복약 도움이 보이지 않습니다",
      detail: `낙상 「복용한 약」 ${fall!.medScore}점(약 ${medCount === "3+" ? "3개 이상" : medCount + "개"}), 계획서 글에서 복약·투약 관련 문구를 찾지 못함`,
      fix: "계획서 서비스·목표·종합의견에 복약 도움(복약지도·복용 확인)과 근거를 넣습니다.",
    });

  // 낙상
  if (fall && fall.total !== null && fall.total >= 5 && plan && plan.has.fall.length === 0)
    out.push({
      code: "F1",
      severity: "omission",
      title: `낙상: 위험도 ${fall.total}점(${fall.total >= 11 ? "아주 높음" : "높음"})인데 계획에 낙상예방·이동 도움이 보이지 않습니다`,
      detail: `낙상위험도 ${fall.total}점 (${fall.date ?? "날짜 불명"})`,
      fix: "계획서에 부축·이동 시 도움 등 낙상예방 서비스와 근거를 넣습니다.",
    });
  // 욕창
  if (braden && braden.total !== null && braden.total <= 14 && plan && plan.has.pressure.length === 0)
    out.push({
      code: "B1",
      severity: "omission",
      title: `욕창: 위험도 ${braden.total}점(중간 이하 위험)인데 계획에 체위변경·욕창예방이 보이지 않습니다`,
      detail: `욕창위험도 ${braden.total}점 (${braden.date ?? "날짜 불명"})`,
      fix: "계획서에 체위변경·피부관리 등 욕창예방 서비스를 넣습니다.",
    });
  // 인지
  const cognitionRisk = assess?.dementia === "checked" || (i.cist ? i.cist.total <= 20 : false);
  if (cognitionRisk && plan && plan.has.cognition.length === 0)
    out.push({
      code: "C1",
      severity: "omission",
      title: "인지: 치매 또는 인지검사 점수가 낮은데 계획에 인지·정서 지원이 보이지 않습니다",
      detail: assess?.dementia === "checked" ? "욕구사정에 치매 체크" : `인지선별검사 ${i.cist!.total}점`,
      fix: "계획서에 인지자극·정서지원 서비스를 넣습니다.",
    });
  // 배설
  if (fall && fall.excretionScore !== null && fall.excretionScore >= 2 && plan && plan.has.excretion.length === 0)
    out.push({
      code: "E1",
      severity: "omission",
      title: "배설: 낙상평가의 배변 점수가 높은데 계획에 배설 도움이 보이지 않습니다",
      detail: `낙상 「배변」 항목 ${fall.excretionScore}점`,
      fix: "계획서에 배설(화장실 이용·기저귀) 도움이 필요한지 확인해 넣거나 불필요 사유를 적습니다.",
    });

  return guardPlanOmissions(out, i).sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]);
}

/**
 * 위험도평가 → 계획 「누락」 규칙(M2·F1·B1·E1)이 맞지 않는 두 경우를 걸러냅니다.
 *  · 위험도평가가 계획서 작성일보다 1년 넘게 오래됨: 지금 상태가 아니므로 계획과 견줄 수 없음
 *  · 계획서가 5등급 인지활동형 프로그램뿐: 복약·이동 같은 신체 서비스를 넣을 수 없는 구조
 * 걸러낸 것은 사라지지 않고 「확인 필요」 한 건(R0·R1)으로 남깁니다.
 */
function guardPlanOmissions(found: Finding[], i: FlowInput): Finding[] {
  const GUARDED = new Set(["M2", "F1", "B1", "E1"]);
  const { fall, braden, plan } = i;
  const planDate = plan?.writtenAt ?? null;
  const ageDays = (d: RiskDoc | null | undefined) => (planDate && d?.date ? dayDiff(d.date, planDate) : 0);
  const kept: Finding[] = [];
  const stale: string[] = [];
  const cog: string[] = [];
  for (const f of found) {
    if (!GUARDED.has(f.code)) { kept.push(f); continue; }
    if (ageDays(f.code === "B1" ? braden : fall) > 365) stale.push(f.code);
    else if (plan?.cognitionOnly) cog.push(f.code);
    else kept.push(f);
  }
  if (stale.length) {
    const yr = (d: RiskDoc | null | undefined) => (d?.date ? `${d.date}(${Math.floor(ageDays(d) / 365)}년 전)` : null);
    kept.push({
      code: "R0",
      severity: "unknown",
      title: "위험도평가가 계획서보다 오래되어 계획 반영 여부를 판단하지 않았습니다",
      detail: `계획서 작성 ${planDate}, 위험도평가 ${[yr(fall) && "낙상 " + yr(fall), yr(braden) && "욕창 " + yr(braden)].filter(Boolean).join(" · ")} — 제외한 점검: ${[...new Set(stale)].join(", ")}` +
        (plan?.cognitionOnly ? " · 계획서는 5등급 인지활동형 프로그램 항목뿐" : ""),
      fix: "계획서는 가장 최근에 실시한 욕구사정·위험도평가를 반영해야 합니다(교육자료 41쪽). 최근 위험도평가가 있으면 앱에 올리고, 없으면 새로 실시한 뒤 다시 점검합니다.",
    });
  }
  if (cog.length)
    kept.push({
      code: "R1",
      severity: "unknown",
      title: "계획서가 5등급 인지활동형 프로그램뿐이라 복약·이동·배설 서비스 반영을 요구하지 않았습니다",
      detail: `제외한 점검: ${[...new Set(cog)].join(", ")}`,
      fix: "신체 영역 위험(복약·낙상·욕창·배설)이 있는 어르신이면 등급·급여 종류가 현재 상태와 맞는지 확인합니다.",
    });
  return kept;
}

/* ── 모니터링 ↔ 급여제공계획 ────────────────────────────────── */
// 근거(교육자료 59~60쪽 · 평가지표 24): 반기 1회 결과평가 → 30일 이내 급여제공계획서 재작성.
//   · 결과평가에서 계획을 바꾸기로 했으면 30일 안에 새 계획서가 있어야 하고, 그 계획서에 모니터링 결과가 반영되어야 합니다.
//   · 모니터링의 목표 표는 그 모니터링이 평가한 계획서의 세부목표와 같아야 합니다.
//   · 급여제공계획서는 회계연도마다 1회 이상 작성합니다(지표 17).

export type MonLink = {
  assessedAt: string;
  /** 계속 / 변경 / 종료 */
  decision: "계속" | "변경" | "종료" | null;
  /** 이 모니터링이 평가한 계획서 번호(모르면 null) */
  planNo: string | null;
  goals: { goal: string; achieved: boolean | null; plan?: string; cause?: string }[];
  s1: string;
  s2: string;
};

export type MonLinkInput = {
  mon?: MonLink | null;
  plan?: PlanHead | null;
  /** YYYY-MM-DD */
  today: string;
  /** 이번 반기에 모니터링이 이미 있는가 */
  halfDone?: boolean;
  halfLabel?: string;
  /** true 이면 plan 은 아직 쓰는 중인 초안(번호·종료일 없음) */
  planIsDraft?: boolean;
};

const dayDiff = (a: string, b: string) => Math.round((new Date(b + "T00:00:00Z").getTime() - new Date(a + "T00:00:00Z").getTime()) / 86400000);
const GOAL_NORM = (t: string) => squash(t).replace(/[.,·ㆍ]/g, "");
const monGoalSet = (goals: { goal: string }[]) => goals.flatMap((g) => splitGoals(g.goal)).map(GOAL_NORM).filter(Boolean);
const REFLECT_RE = /모니터링|결과\s*평가|급여제공\s*결과|평가\s*결과/;

export function domainsOf(text: string): Domain[] {
  const f = squash(text);
  return (Object.keys(DOMAIN_RE) as Domain[]).filter((d) => DOMAIN_RE[d].test(f));
}

export function crossCheckMonitoring(i: MonLinkInput): Finding[] {
  const out: Finding[] = [];
  const { mon, plan, today } = i;

  // MP6: 이번 반기 모니터링
  if (plan && i.halfDone === false) {
    const startedThisHalf = !!plan.appliedFrom && !!i.halfLabel && plan.appliedFrom >= halfStart(today);
    out.push({
      code: "MP6",
      severity: startedThisHalf ? "unknown" : "omission",
      title: `모니터링: ${i.halfLabel ?? "이번 반기"} 결과평가 기록이 없습니다`,
      detail: startedThisHalf
        ? `현재 계획서가 이번 반기(${plan.appliedFrom})에 시작됨 — 신규·재계약·등급변경이면 이번 반기는 생략될 수 있습니다(공단 문의 2026-08-26 근거, 추정).`
        : `현재 계획서 적용 ${plan.appliedFrom ?? "날짜 불명"}부터, 이번 반기 모니터링 기록 없음`,
      fix: "반기 말까지 모니터링(결과평가)을 작성하고 포털에 등록합니다.",
    });
  }

  // P1: 급여제공계획서 연 1회(회계연도)
  if (plan && !i.planIsDraft && plan.writtenAt && plan.writtenAt.slice(0, 4) < today.slice(0, 4))
    out.push({
      code: "P1",
      severity: "omission",
      title: `급여제공계획서: ${today.slice(0, 4)}년에 작성한 계획서가 없습니다`,
      detail: `현재 계획서 작성일 ${plan.writtenAt}, 적용 ${plan.appliedFrom ?? "?"}~${plan.appliedTo ?? "?"}`,
      fix: "회계연도마다 1회 이상 재작성합니다(욕구사정·위험도평가·이용계획서 반영).",
    });

  if (!mon || !plan) return out;

  // 이 계획서가 모니터링 이후에 새로 쓴 것인가
  const sameAsEvaluated = !!(mon.planNo && plan.planNo && mon.planNo === plan.planNo);
  const newer = !sameAsEvaluated && !!plan.writtenAt && plan.writtenAt >= mon.assessedAt;

  if (mon.decision === "변경") {
    if (!newer) {
      const days = dayDiff(mon.assessedAt, today);
      if (days > 30)
        out.push({
          code: "MP1",
          severity: "mismatch",
          title: "모니터링은 「계획 변경」인데 30일 안에 새 급여제공계획서가 없습니다",
          detail: `모니터링 ${mon.assessedAt}(계획 변경) → ${days}일 경과, 그 뒤 작성된 계획서 없음(현재 계획서 작성일 ${plan.writtenAt ?? "불명"})`,
          fix: "먼저 포털에서 급여제공계획서를 다시 받아(메인 화면 「급여제공계획」) 새 계획서가 이미 있는지 확인합니다. 정말 없으면 결과평가를 반영해 재작성하고 공단에 통보합니다. 변경이 필요 없었다면 모니터링의 결정을 「계속」으로 고치고 판단근거를 적습니다.",
        });
      else
        out.push({
          code: "MP1",
          severity: "unknown",
          title: `모니터링은 「계획 변경」 — 새 계획서 작성 기한 D-${30 - days}`,
          detail: `모니터링 ${mon.assessedAt}, 기한 ${addDaysIso(mon.assessedAt, 30)}`,
          fix: "기한 안에 급여제공계획서를 재작성합니다.",
        });
    } else {
      const gap = dayDiff(mon.assessedAt, plan.writtenAt!);
      if (gap > 30)
        out.push({
          code: "MP1",
          severity: "mismatch",
          title: "모니터링 후 새 급여제공계획서를 30일이 지나서 작성했습니다",
          detail: `모니터링 ${mon.assessedAt} → 계획서 작성 ${plan.writtenAt} (${gap}일)`,
          fix: "평가 기준은 30일 이내입니다. 이미 지난 건은 사유를 기록해 두고, 앞으로는 기한을 지킵니다.",
        });
      if (!REFLECT_RE.test(plan.opinion))
        out.push({
          code: "MP2",
          severity: "omission",
          title: "새 급여제공계획서 종합의견에 모니터링 결과 반영 문구가 보이지 않습니다",
          detail: `모니터링 ${mon.assessedAt}(계획 변경) → 계획서 ${plan.writtenAt}, 종합의견에서 「모니터링·결과평가」 언급을 찾지 못함`,
          fix: "종합의견에 모니터링 일자와 어떤 결과를 어떻게 반영했는지(변경 내용·사유)를 적습니다.",
        });
      // 모니터링에서 미달성이었던 영역이 새 계획에 있는가
      const failedText = mon.goals.filter((g) => g.achieved === false).map((g) => `${g.goal} ${g.cause ?? ""}`).join(" ");
      const need = domainsOf(failedText).filter((d) => plan.has[d].length === 0);
      if (need.length)
        out.push({
          code: "MP4",
          severity: "omission",
          title: `모니터링에서 미달성이던 영역(${need.map((d) => DOMAIN_LABEL[d]).join("·")})이 새 계획서에 보이지 않습니다`,
          detail: `미달성 목표: ${mon.goals.filter((g) => g.achieved === false).map((g) => g.goal).join(" / ").slice(0, 120)}`,
          fix: "미달성 원인을 반영해 해당 서비스·목표를 계획서에 넣거나, 넣지 않은 사유를 종합의견에 적습니다.",
        });
    }
  }

  // MP3: 이 모니터링이 평가한 계획서의 세부목표와 목표 표가 같은가
  if (sameAsEvaluated && plan.goals.length && mon.goals.length) {
    const pg = plan.goals.map(GOAL_NORM);
    const mg = monGoalSet(mon.goals);
    const missing = plan.goals.filter((_, k) => !mg.includes(pg[k]));
    const extra = [...new Set(mg)].filter((g) => !pg.includes(g));
    if (missing.length || extra.length)
      out.push({
        code: "MP3",
        severity: "mismatch",
        title: "모니터링 목표 표가 급여제공계획서의 세부목표와 다릅니다",
        detail:
          (missing.length ? `모니터링에 없는 계획 목표 ${missing.length}개: ${missing.map((g) => g.slice(0, 24)).join(" / ")}` : "") +
          (missing.length && extra.length ? " · " : "") +
          (extra.length ? `계획에 없는 모니터링 목표 ${extra.length}개: ${extra.map((g) => g.slice(0, 24)).join(" / ")}` : ""),
        fix: "모니터링 목표 표를 계획서 세부목표와 같게 맞춥니다(목표별 달성 여부를 모두 적습니다).",
      });
  }
  return out.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]);
}

function addDaysIso(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 오늘이 속한 반기의 시작일 */
function halfStart(today: string): string {
  return today.slice(5, 7) <= "06" ? `${today.slice(0, 4)}-01-01` : `${today.slice(0, 4)}-07-01`;
}

/* ── 급여제공계획서 종합의견 5요소 ───────────────────────────── */
// 근거(교육자료 41쪽 · 45쪽 · 평가지표 17): 종합의견에 다음 5가지를 기계적으로 포함합니다.
//   ① (계획 변경 시) 작성/변경 사유  ② 수급자의 기능상태 및 유의사항  ③ 수급자·보호자의 욕구(욕구사정 기반)
//   ④ 개인별장기요양이용계획서와 다른 내용과 그 사유(개장기를 반영하지 못한 내용은 사유 기록)  ⑤ 서비스 제공 계획
// 소제목은 서식마다 달라 내용의 키워드로 판정합니다(키워드로 못 찾은 것은 「없음」이 아니라 「찾지 못함」이며 원문 확인이 필요합니다).

export type OpinionCtx = {
  /** 모니터링 결과로 바꾼 계획서이면 true, 알 수 없으면 null */
  isChange: boolean | null;
  /** 이용계획서와 시간표의 차이(권고에 없는데 넣은 것 / 권고인데 뺀 것). 이용계획서 자료가 없으면 null */
  iyong: { extra: string[]; missing: string[] } | null;
};

export type OpinionCells = { c1: string; c2: string; c2b: string; c3: string; c4: string; c5: string };

const OP_RE = {
  reason: /변경|재작성|모니터링|결과\s*평가|방문\s*상담|사례\s*(관리\s*)?회의|상태\s*(가\s*)?(변화|악화|호전)|욕구.{0,6}(변화|변경)|보호자.{0,8}(요구|요청)|갱신|신규|재계약|등급/,
  state: /기능\s*상태|신체|정신|인지|보행|거동|질환|진단|치매|뇌경색|당뇨|고혈압|관절|마비|와상|시력|청력|의사소통|복용|병원|통증|낙상|욕창/g,
  caution: /유의|주의|알러지|알레르기|기피|※|삼킴|연하|흡인|부드러운/,
  // 「지원함」의 「원함」에 걸리지 않도록 「지」 뒤는 제외하고, 어르신·보호자가 주체인 표현만 욕구로 봅니다.
  need: /욕구|(어르신|수급자|보호자|가족|자제분?|따님|아드님|배우자|본인|며느리|딸|아들)(께서|이|은|는|의|가)?[^.\n]{0,28}((?<!지)원하|(?<!지)원함|희망|요청|요구|호소|바라|선호|싫어)/,
  plan: /서비스\s*제공|제공\s*방향|지원함|도움\s*드려|제공하여|제공함|지원하여|방문요양|급여\s*계획/,
  iyong: /이용\s*계획서|개인별\s*장기요양|권고|개장기/,
  diffSection: /다른\s*내용|권고(하고|하지|에)\s*(있으나|있지|않|없)|권고하고\s*있/,
  why: /사유|거부|불필요|필요\s*(하지|없)|판단|어려워|어려움|요청|않아|않으|때문|(으)?로\s*인해|제외|대신|이용\s*중|따로|하지\s*못/,
};

const opKey = (s: string) => s.replace(/[\s·ㆍ,()]/g, "");

/** 이용계획서 항목 이름이 종합의견의 어느 줄에 나오는지(줄 번호 목록). */
function linesMentioning(lines: string[], item: string): number[] {
  const parts = item.split(/\s*[·,]\s*/).map(opKey).filter(Boolean);
  const hit: number[] = [];
  lines.forEach((ln, i) => {
    const k = opKey(ln);
    const ok = parts.some((p) => {
      const core = p.replace(/(도움|하기|지원)$/, "");
      return k.includes(p) || (core.length >= 3 && k.includes(core)) || (p.length >= 4 && k.includes(p.slice(0, 4)));
    });
    if (ok) hit.push(i);
  });
  return hit;
}

export function checkOpinion(plan: PlanHead, ctx: OpinionCtx): { cells: OpinionCells; findings: Finding[] } {
  const op = plan.opinion ?? "";
  const lines = op.split(/\n+/).map((x) => x.trim()).filter(Boolean);
  const out: Finding[] = [];
  const cells: OpinionCells = { c1: "해당 없음", c2: "", c2b: "", c3: "", c4: "", c5: "" };
  const miss = (code: string, title: string, detail: string, fix: string, severity: Severity = "omission") => out.push({ code, severity, title, detail, fix });
  const head = `종합의견(${plan.writtenAt ?? "작성일 불명"})`;

  if (op.replace(/\s/g, "").length < 40) {
    miss("OP0", `${head}이 거의 비어 있습니다`, `글자 ${op.replace(/\s/g, "").length}자`, "종합의견 5요소를 기록합니다.", "mismatch");
    return { cells: { c1: "", c2: "없음", c2b: "없음", c3: "없음", c4: "없음", c5: "없음" }, findings: out };
  }

  // ① 작성/변경 사유 — 변경한 계획서일 때만 필수
  if (ctx.isChange === true) {
    const has = OP_RE.reason.test(op);
    cells.c1 = has ? "있음" : "없음";
    if (!has) miss("OP1", `${head}: 계획 변경 사유가 보이지 않습니다`, "모니터링 결과로 바꾼 계획서인데 변경·사유 문구를 찾지 못함", "「모니터링(결과평가·방문상담·사례회의) 시 ○○ 변화를 확인하여 급여제공계획을 변경함」처럼 변경 사유를 적습니다.");
  } else if (ctx.isChange === null) cells.c1 = OP_RE.reason.test(op) ? "있음(해당 여부 미확인)" : "해당 여부 미확인";

  // ② 기능상태 및 유의사항
  const stateHits = new Set((op.match(OP_RE.state) ?? []).map((x) => x.replace(/\s/g, "")));
  const state = stateHits.size >= 2;
  cells.c2 = state ? "있음" : "찾지 못함";
  if (!state) miss("OP2", `${head}: 수급자의 기능상태 설명이 보이지 않습니다`, `기능상태 관련 단어 ${stateHits.size}종`, "신체·인지·질환 등 어르신의 현재 기능상태를 적습니다.");
  const caution = OP_RE.caution.test(op);
  cells.c2b = caution ? "있음" : "찾지 못함";
  if (!caution) miss("OP2b", `${head}: 유의사항 문구가 보이지 않습니다`, "알레르기·기피 음식·삼킴·주의사항 등의 문구 없음", "해당이 없어도 「알러지·기피 음식 없음」처럼 확인한 사실을 적어 둡니다.", "unknown");

  // ③ 수급자·보호자의 욕구
  const need = OP_RE.need.test(op);
  cells.c3 = need ? "있음" : "찾지 못함";
  if (!need) miss("OP3", `${head}: 수급자·보호자의 욕구가 보이지 않습니다`, "욕구·희망·요구·요청·거부 등의 문구를 찾지 못함(교육자료는 「추천」 항목)", "욕구사정에서 확인한 어르신·보호자의 욕구를 한두 문장으로 적습니다.");

  // ⑤ 서비스 제공 계획
  const svc = OP_RE.plan.test(op);
  cells.c5 = svc ? "있음" : "찾지 못함";
  if (!svc) miss("OP5", `${head}: 서비스 제공 계획이 보이지 않습니다`, "제공방향·지원 내용 문구를 찾지 못함", "어떤 서비스를 어떻게 제공할지(제공방향)를 적습니다.");

  // ④ 이용계획서와 다른 내용과 그 사유
  if (ctx.iyong) {
    const goalLines = plan.goals ?? [];
    const diffs = [
      ...ctx.iyong.extra.map((x) => ({ item: x, kind: "권고에 없는데 계획에 넣음" })),
      // 시간표 이름에는 없어도 세부목표에 들어 있으면 반영된 것으로 봅니다.
      ...ctx.iyong.missing.filter((x) => !linesMentioning(goalLines, x).length).map((x) => ({ item: x, kind: "권고인데 계획에서 뺌" })),
    ];
    if (!diffs.length) cells.c4 = "차이 없음";
    else {
      const noMention: string[] = [], noReason: string[] = [];
      for (const d of diffs) {
        const at = linesMentioning(lines, d.item);
        if (!at.length) noMention.push(`${d.item}(${d.kind})`);
        else if (!at.some((i) => OP_RE.why.test(lines[i]))) noReason.push(`${d.item}(${d.kind})`);
      }
      // 「다른 내용」을 적는 부분(또는 권고와 다르다는 문구)이 아예 없으면 누락, 있으면 묶어서 적었을 수 있어 확인 필요로 둡니다.
      const hasSection = OP_RE.diffSection.test(op);
      const list = (xs: string[]) => `${xs.slice(0, 4).join(" / ")}${xs.length > 4 ? ` … 외 ${xs.length - 4}건` : ""}`;
      const dropped = diffs.filter((d) => d.kind.includes("뺌"));
      if (!hasSection) {
        cells.c4 = `차이 ${diffs.length}건(권고 항목 제외 ${dropped.length}) · 「다른 내용」 기록 없음`;
        miss("OP4", `${head}: 이용계획서와 다른 내용·사유 부분이 없습니다`, `이용계획서와 다른 항목 ${diffs.length}건: ${list(diffs.map((d) => `${d.item}(${d.kind})`))}`,
          "종합의견에 「개인별장기요양이용계획서와 다른 내용」을 넣고, 다른 항목마다 「권고하고 있으나 (사유)로 제외」 또는 「권고하고 있지 않으나 (사유)로 추가」를 적습니다. (교육자료 45쪽: 개장기를 반영하지 못한 내용은 사유를 종합의견에 기록)",
          dropped.length ? "omission" : "unknown");
      } else if (noMention.length || noReason.length) {
        cells.c4 = `차이 ${diffs.length}건 · 항목 이름 안 보임 ${noMention.length} · 사유 불명 ${noReason.length}`;
        miss("OP4b", `${head}: 이용계획서와 다른 항목 중 개별 사유가 확인되지 않는 것이 있습니다`,
          `${noMention.length + noReason.length}건: ${list([...noMention, ...noReason])}`,
          "「다른 내용」을 항목 묶음으로 적었다면 그대로 두고, 아니라면 항목마다 사유(어르신 거부·필요성 없음·다른 서비스 이용 중 등)를 분명히 적습니다.", "unknown");
      } else cells.c4 = `차이 ${diffs.length}건 · 모두 기록`;
    }
  } else {
    const has = OP_RE.iyong.test(op);
    cells.c4 = has ? "언급 있음(비교 자료 없음)" : "비교 자료 없음";
    if (!has) miss("OP4", `${head}: 이용계획서와의 비교 내용이 보이지 않습니다`, "이용계획서 자료가 없어 차이를 계산하지 못했고, 종합의견에도 이용계획서 언급이 없음", "이용계획서를 받아 권고와 다른 내용이 있는지 확인하고, 없으면 「이용계획서의 권고와 같음」이라도 적습니다.", "unknown");
  }
  return { cells, findings: out.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]) };
}
