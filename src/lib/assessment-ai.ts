import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { HOUSE_STYLE_GUIDE } from "./narrative-style";

// 규칙기반 초안을 우리 센터 글투로 다듬습니다.
//
// 글투 지침과 예문은 어느 어르신이든 똑같이 앞에 붙습니다. 그래야
// 모든 기록이 같은 형식으로 나오고, 앞부분이 매번 같아 요청 비용도 아낍니다.
// 그 어르신 본인의 지난 서술은 뒤에 붙여, 과거와 어긋나지 않게 합니다.

// 모델은 종료(퇴역)되면 요청이 404 로 거절됩니다. 바꿀 때는 이 줄만 고치고 release-check.cjs 가 3곳이 같은지 확인합니다.
const MODEL = "claude-sonnet-5-5";

function buildSystemPrompt(houseSamples: string): string {
  const base =
    "당신은 재가 장기요양기관 '오샘재가복지센터'의 사회복지사를 돕는 보조 도구입니다.\n" +
    "주어진 근거만으로 욕구사정 서술을 작성합니다. 문답에 없는 사실을 추측하거나 지어내지 마십시오.\n" +
    "진단을 내리거나 과장하지 말고, 관찰된 사실과 필요한 지원을 중심으로 적으십시오.\n\n" +
    HOUSE_STYLE_GUIDE;
  return houseSamples ? `${base}\n\n${houseSamples}` : base;
}

/** Anthropic 호출부. 글투 지침은 캐시해 두고 재사용합니다. */
async function ask(params: {
  system: string;
  user: string;
  maxTokens: number;
}): Promise<string> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY 가 없습니다.");

  const client = new Anthropic({ apiKey });
  const message = await client.messages.create({
    model: MODEL,
    max_tokens: params.maxTokens,
    system: [
      {
        type: "text",
        text: params.system,
        // 어느 어르신이든 앞부분이 같으므로 캐시가 걸립니다.
        cache_control: { type: "ephemeral" },
      },
    ],
    messages: [{ role: "user", content: params.user }],
  });

  // 새 모델은 「생각」에도 max_tokens 를 씁니다. 한도에 걸리면 글이 중간에 끊기거나 비어 오므로, 끊긴 글은 쓰지 않고 실패로 다룹니다.
  if (message.stop_reason === "max_tokens") throw new Error("AI 답이 한도에서 끊겼습니다(max_tokens).");

  return message.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

/**
 * 총평을 우리 글투로 다듬습니다.
 *
 * 실패하면 규칙기반 초안을 그대로 돌려줍니다. 초안도 이미 우리 글투라
 * AI를 못 쓰는 상황에서도 형식은 지켜집니다.
 */
export async function refineSummaryWithAI(params: {
  recipientName: string;
  draftSummary: string;
  fullQA: string;
  /** 센터 글투 예문 (모든 어르신 공통) */
  houseSamples?: string;
  /** 이 어르신의 지난 서술 */
  recipientHistory?: string;
}): Promise<string> {
  try {
    const user = [
      `수급자 성명: ${params.recipientName}`,
      "",
      "[규칙기반 초안]",
      params.draftSummary,
      "",
      "[이번 회차 전체 문답]",
      params.fullQA,
      params.recipientHistory ? `\n[이 어르신의 지난 기록]\n${params.recipientHistory}` : "",
      "",
      "위 근거만으로 종합의견(총평)을 작성하십시오.",
      "결과는 총평 본문만 출력하고 제목이나 설명은 붙이지 마십시오.",
    ].join("\n");

    const text = await ask({
      system: buildSystemPrompt(params.houseSamples ?? ""),
      user,
      maxTokens: 4000,
    });
    return text || params.draftSummary;
  } catch (err) {
    console.error("AI 총평 보완 실패", err);
    return params.draftSummary;
  }
}

/**
 * 항목별 '의견 및 판단근거'를 우리 글투로 써 줍니다.
 *
 * 공단 평가에서 체크만 한 기록은 인정받지 못하므로, 항목마다 판단근거가
 * 필요합니다. 총평과 같은 글투를 쓰되 그 항목 이야기만 적습니다.
 */
export async function draftOpinionWithAI(params: {
  recipientName: string;
  sectionTitle: string;
  sectionQA: string;
  houseSamples?: string;
  recipientHistory?: string;
  /**
   * 사회복지사가 방문 때 직접 적어 둔 관찰 메모.
   *
   * 판단근거가 인정받으려면 어르신의 현재 상태를 구체적으로 적어야 하는데,
   * 그 구체적인 내용은 실제로 보신 것이어야 합니다. 메모를 주시면 AI가
   * 지어내는 대신 그 내용을 풀어 씁니다.
   */
  observationNotes?: string;
}): Promise<string> {
  const notes = params.observationNotes?.trim();

  const user = [
    `수급자 성명: ${params.recipientName}`,
    `작성할 항목: ${params.sectionTitle}`,
    "",
    "[이 항목의 문답]",
    params.sectionQA,
    notes
      ? `\n[사회복지사가 방문 때 직접 적은 관찰 메모]\n${notes}\n` +
        "이 메모는 실제로 보고 들은 내용입니다. 빠뜨리지 말고 모두 살려서, " +
        "짧게 적힌 것을 온전한 문장으로 풀어 쓰십시오. 여기 적힌 구체적인 내용" +
        "(동작·부위·사물·장소 등)은 그대로 쓰셔도 됩니다."
      : "",
    params.recipientHistory ? `\n[이 어르신의 지난 기록]\n${params.recipientHistory}` : "",
    "",
    `'${params.sectionTitle}' 항목의 '의견 및 판단근거'를 3~5문장으로 작성하십시오.`,
    "무엇을 보고 판단했는지 먼저 밝히고, 어르신의 현재 상태를 구체적으로 적은 다음,",
    "필요한 지원으로 맺으십시오.",
    "이 항목과 관계없는 내용은 적지 마십시오. 본문만 출력하십시오.",
  ].join("\n");

  return ask({
    system: buildSystemPrompt(params.houseSamples ?? ""),
    user,
    maxTokens: 2000,
  });
}

/**
 * 이미 적어 둔 「의견 및 판단근거」의 문구만 다시 씁니다.
 *
 * 새로 쓰는 것이 아니라 같은 사실을 다른 표현·문장 구성으로 바꾸는 일입니다. 공단에 내는 기록이므로
 * 사실(장소·사물·시간·숫자·진단)은 한 가지도 더하거나 빼지 않고, 우리 센터 글투(명사형 종결, 어르신 호칭)는 지킵니다.
 * previous 에 이전에 만든 결과를 주면 그것들과 다르게 씁니다(「다시 재작성」을 눌렀을 때).
 */
export async function rewriteOpinionWithAI(params: {
  recipientName: string;
  sectionTitle: string;
  text: string;
  previous?: string[];
}): Promise<string> {
  const prev = (params.previous ?? []).filter(Boolean);
  const user = [
    `수급자 성명: ${params.recipientName}`,
    `항목: ${params.sectionTitle}`,
    "",
    "[원문 — 사회복지사가 작성한 의견 및 판단근거]",
    params.text.trim(),
    prev.length ? "\n[이미 만든 재작성본 — 이것들과 문장 구성과 어휘를 다르게 쓰십시오]\n" + prev.map((p, i) => `(${i + 1}) ${p}`).join("\n") : "",
    "",
    "위 원문의 문구만 다시 쓰십시오. 지켜야 할 것:",
    "1. 사실은 그대로 두십시오. 원문에 없는 장소·사물·시간·숫자·진단·원인을 넣지 말고, 원문에 있는 사실을 빼지도 마십시오.",
    "   특히 원문에 없는 지원 방법·도움 종류(예: 동행, 보조기 사용, 신체적 도움)나 평가 결과를 새로 만들어 붙이지 마십시오. 원문에 적힌 도움은 같은 의미로만 옮기십시오(예: '수행도움'을 '동행'으로 바꾸지 않습니다).",
    "2. 무엇을 보고 판단했는지 → 어르신의 현재 상태 → 필요한 지원의 흐름은 유지하되, 문장 구성과 어휘와 순서를 원문과 다르게 바꾸십시오.",
    "3. 종결어미는 명사형(~함, ~음, ~임, ~됨, ~하심)으로, 수급자는 \"어르신\"으로 부르십시오.",
    "4. 분량은 원문과 비슷하게(±20%) 하십시오. 새 제목·번호·설명 없이 본문만 출력하십시오.",
  ].join("\n");
  return ask({
    system:
      buildSystemPrompt("") +
      "\n\n이번 작업은 새로 쓰는 것이 아니라, 이미 작성된 글의 표현만 바꾸는 것입니다. 원문의 사실을 근거로만 쓰십시오.",
    user,
    maxTokens: 3000,
  });
}

/* ── 업무수행일지·모니터링·급여계획 (서류정리 도구의 「사회복지사 업무」) ───────────────
   공통 원칙: 숫자·횟수·변경 내역 같은 사실은 코드가 모아서 넘겨 주고, AI 는 그 사실을 문장으로 옮기기만 합니다.
   근거가 없는 칸은 지어내지 않고 「[확인 후 기재]」로 남겨 사람이 채우게 합니다. */

const RECORD_RULES =
  "\n\n이번 작업의 원칙:\n" +
  "- 주어진 [근거]에 있는 사실만 쓰십시오. 근거에 없는 장소·사물·시간·숫자·진단·원인·도움 방법을 만들지 마십시오.\n" +
  "- 근거가 없어 쓸 수 없는 내용은 추측하지 말고 「[확인 후 기재]」라고 적으십시오.\n" +
  "- 누가 무엇을 했는지도 근거에 적힌 대로만 쓰십시오(근거에 없는 상담·면담·제공 행위를 한 것처럼 쓰지 않습니다).\n" +
  "- 종결어미는 명사형(~함, ~음, ~임, ~됨, ~하심)으로, 수급자는 \"어르신\"으로 부르십시오.\n" +
  "- 「특이사항 없음」「양호함」「전과 동일함」처럼 근거 없이 짧게 끝내는 표현은 쓰지 마십시오. 무엇을 보고 판단했는지를 함께 적으십시오.";

/**
 * 이미 적어 둔 기록 문구(일지의 판단근거·확인내용, 모니터링 항목 등)를 같은 사실로 다시 씁니다.
 * avoid 에 지난달(지난 회차) 글을 주면 그것과 같은 문장이 되지 않게 씁니다.
 */
export async function rewriteRecordWithAI(params: {
  recipientName: string;
  /** 어떤 칸의 글인지 (예: 업무수행일지 3항 보행 판단근거) */
  context: string;
  text: string;
  previous?: string[];
  avoid?: string;
}): Promise<string> {
  const prev = (params.previous ?? []).filter(Boolean);
  const user = [
    `수급자 성명: ${params.recipientName}`,
    `기록 칸: ${params.context}`,
    "",
    "[원문]",
    params.text.trim(),
    params.avoid?.trim() ? "\n[지난 기록의 같은 칸 — 이 글과 같은 문장이 되지 않게 하되, 여기에만 있는 사실을 가져오지는 마십시오]\n" + params.avoid.trim() : "",
    prev.length ? "\n[이미 만든 재작성본 — 이것들과 문장 구성과 어휘를 다르게 쓰십시오]\n" + prev.map((p, i) => `(${i + 1}) ${p}`).join("\n") : "",
    "",
    "위 원문의 문구만 다시 쓰십시오. 지켜야 할 것:",
    "1. 사실은 그대로 두십시오. 원문에 없는 내용을 넣지 말고, 원문에 있는 사실을 빼지도 마십시오. 원문에 적힌 도움은 같은 의미로만 옮기십시오.",
    "2. 문장 구성과 어휘와 순서를 원문과 다르게 바꾸십시오. 원문이 번호나 「-」로 나뉘어 있으면 그 구분은 유지하십시오.",
    "3. 종결어미는 원문과 같은 갈래로 통일하십시오(원문이 ~함/~음/~하심이면 명사형, ~드림이면 그대로).",
    "4. 분량은 원문과 비슷하게(±20%) 하십시오. 제목·설명 없이 본문만 출력하십시오.",
  ].join("\n");
  return ask({
    system: buildSystemPrompt("") + "\n\n이번 작업은 새로 쓰는 것이 아니라, 이미 작성된 기록의 표현만 바꾸는 것입니다. 원문의 사실을 근거로만 쓰십시오.",
    user,
    maxTokens: 3000,
  });
}

/** 글에서 JSON 객체 하나를 찾아 읽습니다(앞뒤에 다른 글이나 코드 울타리가 붙어도 읽습니다). */
function parseJsonObject(text: string): Record<string, string> | null {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const obj = JSON.parse(text.slice(a, b + 1)) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) if (typeof v === "string") out[k] = v.trim();
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

/**
 * 「급여제공계획서 모니터링」 서식의 글칸 초안: 목표별 향후계획(제공 내용)·미달성 원인, 종합의견 1·2.
 * facts 는 코드가 모은 근거(일지의 유지/악화/호전·제공 집계, 판단근거 글, 위험도 점수, 계획서 시간표 등)입니다.
 * 달성/미달성과 계속/변경/종료는 쓰지 않습니다(사람이 근거를 보고 고르는 칸).
 * 실패하면 null — 부르는 쪽이 규칙기반 초안을 그대로 씁니다.
 */
export async function draftMonitoringFormWithAI(params: {
  recipientName: string;
  periodLabel: string;
  facts: string;
  /** 계획서의 모니터링 세부목표(표의 행) */
  goals: string[];
  /** 코드가 계산한 문장(제공 횟수·악화 표시 등). 숫자는 이 값을 그대로 써야 합니다. */
  ruleNotes: string;
  /** 사회복지사가 직접 적은 메모 */
  notes?: string;
  /** 지난 모니터링의 글 — 같은 문장을 되풀이하지 않도록, 서식의 말투 본보기로 */
  previous?: { goals: { goal: string; plan: string }[]; s1: string; s2: string } | null;
  /** 사람이 이미 고른 결정(있으면 종합의견 2 의 방향을 맞춤) */
  decision?: "계속" | "변경" | "종료" | null;
  /** 바탕 글: 지난 모니터링에서 가져왔거나 사람이 고쳐 둔 현재 글. 있으면 이것을 센터 어조로 다시 쓴다 */
  base?: { goals: { goal: string; plan: string; cause: string }[]; s1: string; s2: string } | null;
  /** 센터에서 완성한 다른 어르신의 최근 모니터링(말투·형식·끝맺음만 본보기) */
  toneSamples?: { s1: string; s2: string; plans: string[] }[];
}): Promise<{ goals: { plan: string; cause: string }[]; s1: string; s2: string } | null> {
  const hasBase = !!params.base && (params.base.s1.trim() || params.base.s2.trim() || params.base.goals.some((g) => g.plan.trim()));
  const baseBlock = hasBase
    ? "\n[바탕 글 — 지난 모니터링에서 가져온(또는 사람이 고쳐 둔) 현재 글]\n" +
      params.base!.goals.map((g, i) => `${i + 1}. 목표「${g.goal}」\n   향후계획: ${g.plan || "(비어 있음)"}${g.cause ? `\n   원인: ${g.cause}` : ""}`).join("\n") +
      `\n종합의견 1:\n${params.base!.s1 || "(비어 있음)"}\n종합의견 2:\n${params.base!.s2 || "(비어 있음)"}`
    : "";
  const toneBlock = params.toneSamples?.length
    ? "\n[센터에서 자주 쓰는 어조 본보기 — 다른 어르신의 완성된 글입니다. 문장 길이·끝맺음·구성만 따르고, 여기 나온 질환·사건·내용은 절대 쓰지 마십시오]\n" +
      params.toneSamples.map((t, i) => `(본보기 ${i + 1})\n향후계획 예: ${t.plans.slice(0, 2).join(" / ")}\n종합의견 1: ${t.s1.slice(0, 400)}\n종합의견 2: ${t.s2.slice(0, 400)}`).join("\n")
    : "";
  const prev = params.previous
    ? "\n[지난 모니터링(말투·형식의 본보기 — 같은 문장을 되풀이하지 말고, 여기에만 있는 사실을 이번 기간의 사실처럼 쓰지 말 것)]\n" +
      params.previous.goals.slice(0, 4).map((g) => `- 목표「${g.goal}」 → ${g.plan}`).join("\n") +
      `\n종합의견 1: ${params.previous.s1.slice(0, 500)}\n종합의견 2: ${params.previous.s2.slice(0, 500)}`
    : "";
  const user = [
    `수급자 성명: ${params.recipientName}`,
    `평가 기간: ${params.periodLabel}`,
    "",
    "[근거 — 코드가 일지·평가·계획서에서 모은 사실]",
    params.facts,
    "",
    "[코드가 계산한 사실 — 숫자와 횟수는 이 값을 그대로 쓰십시오]",
    params.ruleNotes,
    params.notes?.trim() ? `\n[사회복지사가 직접 적은 메모 — 실제로 확인한 내용이므로 빠뜨리지 말고 반영]\n${params.notes.trim()}` : "",
    hasBase ? "" : prev,
    baseBlock,
    toneBlock,
    "",
    "[목표 표 — 이 순서·개수 그대로]",
    params.goals.map((g, i) => `${i + 1}. ${g}`).join("\n"),
    "",
    "위 근거만으로 급여제공계획서 모니터링 서식의 글칸을 쓰십시오.",
    "- plan: 그 목표를 위해 이번 기간 실제로 제공한 지원(일지의 제공 확인·판단근거에 있는 내용). 「…어르신으로 …를 통해 …할 수 있도록 지원함.」 꼴로 1~3문장, 근거에 있는 어르신의 상태·질환을 앞에 한 마디 넣습니다.",
    "- cause: 「횟수목표 미달성 원인」 칸입니다. 달성 여부는 사람이 고르므로 항상 빈 문자열 \"\"로 두십시오. 「미제공」·「악화」 표시는 plan·s1·s2 문장에서 다룹니다.",
    "- s1: 「- 」로 시작하는 줄을 목표별로 한 줄씩(관련 목표는 묶어도 됨). 목표가 어떻게 달성·유지되고 있는지, 일지에서 확인한 사실로 씁니다.",
    params.decision === "변경"
      ? "- s2: 종합의견. 일지에서 확인된 변화와 그에 따라 급여제공계획의 무엇을 변경할지를 적습니다. 변경 내용은 근거에 없으면 「[확인 후 기재]」로 두십시오."
      : params.decision === "종료"
        ? "- s2: 종합의견. 종료 사유는 근거에 없으면 「[확인 후 기재]」로 두십시오."
        : "- s2: 종합의견. 수립했던 급여계획대로 제공됐는지, 신체·인지 상태와 욕구의 변화 유무, 그에 따라 급여제공계획을 어떻게 할지(변화가 없으면 변경 없이 유지)를 「- 」 한두 줄로 씁니다. 악화 표시나 미제공이 있으면 반드시 언급합니다.",
    "- 근거에 없는 질환·사건·상담·수치는 쓰지 마십시오. 모르면 「[확인 후 기재]」.",
    "- 「요양보호사와의 상담을 통해」「직접 관찰을 통해」처럼 누가 어떻게 확인했는지는 근거에 그렇게 적힌 경우에만 쓰십시오. 그 밖에는 일지에서 확인된 사실만 「…하고 계심」「…이 잘 이루어지고 있음」꼴로 서술합니다.",
    "- 문장은 포털 서식의 말투(「…함.」「…있음.」「…하고 계심.」)로 끝맺습니다.",
    ...(hasBase
      ? [
          "",
          "[이번 작업은 「재작성」입니다 — 위 [바탕 글]을 이번 기간에 맞게 센터 어조로 다시 쓰는 것이 목적입니다]",
          "- 바탕 글의 구성·내용을 그대로 이어 가되, 문장을 베끼지 말고 [어조 본보기]의 말투로 다른 표현을 써서 새로 쓰십시오(같은 문장이 반복되면 평가에서 형식적 기재로 봅니다).",
          "- 어르신의 질환·기본 상태 설명은 바탕 글을 따릅니다. 이번 기간 동안의 제공·변화에 관한 서술은 [근거]로 확인되는 것만 쓰고, 근거에서 달라진 점(악화·호전·미제공·새 상담)은 반드시 반영합니다.",
          "- 바탕 글이 비어 있는 칸은 [근거]만으로 새로 씁니다. 근거로 확인되지 않는 새 사실은 만들지 않습니다.",
        ]
      : []),
    "- 출력은 JSON 객체 하나만: {\"goals\":[{\"plan\":\"…\",\"cause\":\"\"}, … (목표 수만큼)],\"s1\":\"…\",\"s2\":\"…\"} — 다른 글은 붙이지 마십시오.",
  ].join("\n");
  try {
    const text = await ask({ system: buildSystemPrompt("") + RECORD_RULES, user, maxTokens: 6000 });
    const m = /\{[\s\S]*\}/.exec(text);
    if (!m) return null;
    const obj = JSON.parse(m[0]) as { goals?: { plan?: unknown; cause?: unknown }[]; s1?: unknown; s2?: unknown };
    const goals = params.goals.map((_, i) => ({ plan: String(obj.goals?.[i]?.plan ?? "").trim(), cause: String(obj.goals?.[i]?.cause ?? "").trim() }));
    return { goals, s1: String(obj.s1 ?? "").trim(), s2: String(obj.s2 ?? "").trim() };
  } catch (err) {
    console.error("모니터링 AI 초안 실패", err);
    return null;
  }
}

type ToneSample = { s1: string; s2: string; plans: string[] };
const toneText = (samples: ToneSample[] | undefined, what: "plan" | "summary"): string =>
  samples?.length
    ? "\n[센터에서 자주 쓰는 어조 본보기 — 다른 어르신의 완성된 글입니다. 문장 길이·끝맺음·구성만 따르고, 여기 나온 질환·사건·내용은 절대 쓰지 마십시오]\n" +
      samples.map((t, i) => (what === "plan" ? `(본보기 ${i + 1}) ${t.plans.slice(0, 2).join(" / ")}` : `(본보기 ${i + 1})\n종합의견 1: ${t.s1.slice(0, 450)}\n종합의견 2: ${t.s2.slice(0, 450)}`)).join("\n")
    : "";

/**
 * 모니터링의 한 부분만 센터 어조로 다시 쓰기(전체가 아니라 눌린 그 칸만).
 *   kind "goal"    목표 하나의 「향후계획」(또는 미달성 「원인」) — 현재 입력한 글을 바탕으로, 지난 모니터링의 같은 목표 글을 참고
 *   kind "summary" 종합의견 1·2 — 지난 모니터링의 종합의견(앞)과 오늘 작성한 목표별 내용(당일)을 바탕으로 정리
 * 근거(facts)에 없는 새 사실은 만들지 않습니다. 실패하면 null.
 */
export async function rewriteMonitoringPartWithAI(params: {
  kind: "goal" | "cause" | "summary";
  recipientName: string;
  periodLabel: string;
  /** 코드가 모은 근거(일지 집계·판단근거·계획서 등) */
  facts: string;
  ruleNotes?: string;
  notes?: string;
  toneSamples?: ToneSample[];
  /** goal·cause: 그 목표 */
  goal?: string;
  /** goal·cause: 현재 입력된 글(바탕) */
  base?: string;
  /** goal: 지난 모니터링의 같은 목표 글 */
  previousText?: string;
  /** summary: 오늘 작성한 목표별 내용 */
  goals?: { goal: string; achieved: boolean | null; plan: string; cause: string }[];
  /** summary: 지난 모니터링 종합의견과 현재 종합의견 칸 */
  previous?: { s1: string; s2: string } | null;
  current?: { s1: string; s2: string };
  decision?: "계속" | "변경" | "종료" | null;
}): Promise<{ text?: string; s1?: string; s2?: string } | null> {
  const common = [`수급자 성명: ${params.recipientName}`, `평가 기간: ${params.periodLabel}`, "", "[근거 — 코드가 일지·평가·계획서에서 모은 사실]", params.facts.slice(0, 9000), params.ruleNotes ? `\n[코드가 계산한 사실 — 숫자와 횟수는 이 값을 그대로]\n${params.ruleNotes}` : "", params.notes?.trim() ? `\n[사회복지사가 직접 적은 메모 — 실제로 확인한 내용이므로 반영]\n${params.notes.trim()}` : ""];
  const style = [
    "- 문장은 포털 서식의 말투(「…함.」「…있음.」「…하고 계심.」)로 끝맺습니다.",
    "- 근거에 없는 질환·사건·상담·수치는 만들지 마십시오. 모르면 「[확인 후 기재]」.",
    "- 「상담을 통해」「직접 관찰을 통해」처럼 누가 어떻게 확인했는지는 근거에 그렇게 적힌 경우에만 쓰십시오.",
  ];
  let user: string;
  if (params.kind === "summary") {
    const gl = (params.goals ?? []).map((g, i) => `${i + 1}. ${g.goal} — ${g.achieved === true ? "달성" : g.achieved === false ? "미달성" : "(달성 여부 미선택)"}\n   향후계획: ${g.plan || "(비어 있음)"}${g.cause ? `\n   원인: ${g.cause}` : ""}`).join("\n");
    user = [
      ...common,
      "",
      "[지난 모니터링의 종합의견 — 앞의 기록]",
      `종합의견 1:\n${params.previous?.s1 || "(없음)"}\n종합의견 2:\n${params.previous?.s2 || "(없음)"}`,
      "",
      "[오늘 작성한 목표별 내용 — 당일의 기록]",
      gl,
      params.current && (params.current.s1.trim() || params.current.s2.trim()) ? `\n[현재 종합의견 칸에 적힌 글]\n1: ${params.current.s1}\n2: ${params.current.s2}` : "",
      toneText(params.toneSamples, "summary"),
      "",
      "작업: 위 [앞의 기록]과 [당일의 기록]을 바탕으로 종합의견을 센터 어조로 정리해 초안을 쓰십시오.",
      "- 종합의견 1(목표달성상황): 「- 」로 시작하는 줄로, 오늘 작성한 목표별 내용을 목표마다(관련 목표는 묶어도 됨) 한 줄씩 요약합니다. 지난 종합의견 1의 구성을 따르되 문장은 새로 씁니다.",
      params.decision === "변경" ? "- 종합의견 2: 일지에서 확인된 변화와 급여제공계획을 무엇을 왜 바꾸는지를 적습니다. 변경 내용이 근거에 없으면 「[확인 후 기재]」." : params.decision === "종료" ? "- 종합의견 2: 종료 사유는 근거에 없으면 「[확인 후 기재]」." : "- 종합의견 2: 수립한 급여계획대로 제공됐는지, 신체·인지 상태와 욕구의 변화 유무, 그에 따라 급여제공계획을 어떻게 할지(변화가 없으면 변경 없이 유지)를 「- 」 한두 줄로 씁니다. 근거에 악화 표시나 미제공이 있으면 반드시 언급합니다.",
      "- 지난 종합의견의 문장을 그대로 베끼지 마십시오(같은 문장이 반복되면 평가에서 형식적 기재로 봅니다).",
      ...style,
      "- 출력은 JSON 객체 하나만: {\"s1\":\"…\",\"s2\":\"…\"} — 다른 글은 붙이지 마십시오.",
    ].join("\n");
  } else {
    const isCause = params.kind === "cause";
    user = [
      ...common,
      "",
      `[목표] ${params.goal ?? ""}`,
      params.previousText?.trim() ? `[지난 모니터링의 같은 목표 글]\n${params.previousText.trim()}` : "",
      `[현재 입력한 글 — 이것을 바탕으로 다시 씁니다]\n${params.base?.trim() || "(비어 있음)"}`,
      toneText(params.toneSamples, "plan"),
      "",
      isCause
        ? "작업: 위 목표의 「횟수목표 미달성 원인(분석)」 글을 센터 어조로 다듬어 다시 쓰십시오. 현재 입력한 글의 사실만 쓰고, 근거에 없는 원인은 만들지 않습니다."
        : "작업: 위 목표 하나의 「향후계획」(이 목표를 위해 이번 기간 제공한 지원)을 센터 어조로 1~3문장 재작성하십시오. 「…어르신으로 …를 통해 …할 수 있도록 지원함.」 꼴입니다.",
      "- 이 목표와 관련된 근거만 쓰십시오(다른 목표의 내용을 끌어오지 마십시오).",
      ...(isCause ? [] : ["- 어르신의 질환·기본 상태 설명은 [현재 입력한 글]을 따르고, 이번 기간 동안의 제공·변화는 [근거]로 확인되는 것만 반영합니다(악화·호전·미제공이 있으면 포함).", "- [현재 입력한 글]·[지난 글]과 같은 문장을 그대로 베끼지 말고 다른 표현으로 쓰십시오."]),
      ...style,
      "- 출력은 다시 쓴 글 본문만(설명·번호·따옴표 없이).",
    ].join("\n");
  }
  try {
    const out = await ask({ system: buildSystemPrompt("") + RECORD_RULES, user, maxTokens: params.kind === "summary" ? 6000 : 3000 });
    if (params.kind === "summary") {
      const m = /\{[\s\S]*\}/.exec(out);
      if (!m) return null;
      const obj = JSON.parse(m[0]) as { s1?: unknown; s2?: unknown };
      return { s1: String(obj.s1 ?? "").trim(), s2: String(obj.s2 ?? "").trim() };
    }
    const text = out.trim().replace(/^["「]|["」]$/g, "");
    return text ? { text } : null;
  } catch (err) {
    console.error("모니터링 부분 재작성 실패", err);
    return null;
  }
}

/**
 * 급여제공계획서 종합의견의 한 부분(s1 어르신 상태 / s2 서비스 제공방향)이나 세부목표(goals)의 초안.
 * 종합의견 3번(이용계획서와 다른 내용)·4번(모니터링 반영)은 코드가 시간표를 견줘서 만들므로 여기서 쓰지 않습니다.
 */
export async function draftPlanSectionWithAI(params: {
  recipientName: string;
  section: "s1" | "s2" | "goals";
  /** 근거(욕구사정 총평·모니터링 글·위험도·일지 요약) */
  basis: string;
  /** 새 시간표(영역·필요내용·주기·분) */
  timeText: string;
  /** 직전 계획서의 같은 부분 — 형식의 본보기. 지금과 다른 사실은 가져오지 않습니다 */
  previousText?: string;
}): Promise<string> {
  const what =
    params.section === "s1"
      ? "종합의견의 「1. 어르신의 신체적, 정신적 상태」를 쓰십시오. 「-」로 시작하는 줄 3~6개로, 질환·복약, 신체기능·보행, 통증·위험요인, 인지·의사소통 순서로 [근거]에 있는 것만 적으십시오."
      : params.section === "s2"
        ? "종합의견의 「2. 서비스 제공방향」을 쓰십시오. [새 시간표]의 급여 내용을 비슷한 것끼리 묶어 「- … 지원함.」 형태의 줄로 적으십시오. 시간표에 없는 급여는 쓰지 말고, 시간표에 있는 급여는 빠뜨리지 마십시오. 왜 그 도움이 필요한지는 [근거]에 있을 때만 붙이십시오."
        : "장기요양 세부목표를 쓰십시오. [새 시간표]의 영역(신체활동지원·정서지원·일상생활지원 등)에 맞춰 「1.… 할 수 있다.」 형태의 번호 줄 3~5개로 적으십시오. 목표는 「~할 수 있다.」로 끝냅니다(이 부분만 명사형 종결의 예외).";
  const user = [
    `수급자 성명: ${params.recipientName}`,
    "",
    "[근거]",
    params.basis || "(없음)",
    "",
    "[새 시간표]",
    params.timeText || "(없음)",
    params.previousText?.trim() ? `\n[직전 계획서의 같은 부분 — 형식과 글투의 본보기. 지금의 근거·시간표와 어긋나는 내용은 가져오지 마십시오]\n${params.previousText.trim()}` : "",
    "",
    what,
    "제목이나 설명 없이 본문만 출력하십시오.",
  ].join("\n");
  return ask({ system: buildSystemPrompt("") + RECORD_RULES, user, maxTokens: 3000 });
}
