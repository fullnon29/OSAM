// 정기 상태보고서 문구를 다시 씁니다.
//
// 어르신 상태에 변화가 없는 회차에도 서류를 계속 내야 해서, 같은 문장을
// 그대로 다시 올릴 수 없습니다. 사실은 그대로 두고 표현만 새로 바꿉니다.
//
// 정기적으로(자주) 쓰는 기능이라 유료 API 비용이 쌓이는 것을 피하려고,
// 무료 사용량이 넉넉한 Google Gemini(AI Studio 무료 키)를 씁니다.

const MODEL = "gemini-3.6-flash";
const DEFAULT_MIN_LENGTH = 300;

/**
 * "auto"      — 원문에서 쓰인 어미 갈래를 코드로 직접 감지해 그대로 따라감(일반 상태보고서).
 * "narrative" — 원문 어미와 무관하게 욕구사정 서류의 서술형(명사형 종결)으로 강제함.
 * "list"      — 완결된 문장으로 풀어쓰지 않고, 원문처럼 짧은 항목을 나열하는 간결한 구조를 유지함.
 * "monitoring"— 반기별 모니터링(급여제공 결과평가) 기록 틀. 필수 8개 항목을 갖춰 "유지·적정" 근거를 구체적으로 씀.
 */
export type ReportFormat = "auto" | "narrative" | "list" | "monitoring";

type EndingStyle = "nominal" | "hasseumnida" | "haeyo" | "unknown";

/**
 * 원문의 마지막 문장이 어떤 어미로 끝나는지 코드로 직접 판별합니다.
 *
 * 이전에는 이 판단을 AI에게 맡겼더니, 원문이 명사형(~함)으로 끝나는데도
 * 결과를 습니다체로 바꿔 버리는 일이 있었습니다. 어미가 문장 전체에 딱
 * 한 번만 나오는 경우(쉼표로 이어진 긴 문장) AI가 흔한 습니다체로
 * 지레짐작하는 것으로 보여, 판별 자체를 코드로 확정해 지시합니다.
 */
function detectEndingStyle(text: string): EndingStyle {
  const t = text.trim().replace(/[.!?)"'”’\s]+$/g, "");
  if (/(습니다|합니다|니다)$/.test(t)) return "hasseumnida";
  if (/(해요|예요|이에요|어요|아요)$/.test(t)) return "haeyo";
  if (/(함|음|임|됨|하심|계심|드심|드림)$/.test(t)) return "nominal";
  return "unknown";
}

function endingRule(format: ReportFormat, original: string): string {
  if (format === "narrative") {
    return (
      "종결 어미는 원문에 어떻게 쓰여 있든 상관없이 반드시 서술형 명사 종결" +
      "(~함, ~음, ~임, ~됨, ~하심)로 통일하십시오. 욕구사정 서류에 쓰는 형식입니다. " +
      "\"~습니다\", \"~합니다\" 같은 높임 문장체나 \"~있다\", \"~한다\" 같은 평서문 종결은 절대 쓰지 마십시오. " +
      "수급자는 \"어르신\"으로 부르고, 존칭 표현(~하심, ~계심, 드심)을 씁니다."
    );
  }

  // "auto" 와 "list" 는 어미 갈래를 원문에서 그대로 가져옵니다.
  const style = detectEndingStyle(original);
  switch (style) {
    case "nominal":
      return (
        "원문의 종결 어미는 명사형(~함, ~음, ~임, ~됨 계열)입니다. " +
        "결과에 들어가는 모든 문장을 예외 없이 이 명사형 종결로 끝내십시오. " +
        "\"~습니다\", \"~합니다\", \"~있다\", \"~한다\" 같은 문장형 종결은 단 한 문장도 쓰지 마십시오."
      );
    case "hasseumnida":
      return (
        "원문의 종결 어미는 \"~습니다/~합니다\" 높임체입니다. " +
        "결과에 들어가는 모든 문장을 예외 없이 이 높임체로 끝내십시오. 명사형(~함, ~음) 종결은 쓰지 마십시오."
      );
    case "haeyo":
      return (
        "원문의 종결 어미는 \"~해요/~예요\" 체입니다. " +
        "결과에 들어가는 모든 문장을 예외 없이 이 형태로 끝내십시오."
      );
    default:
      return "종결 어미는 원문에서 쓰인 갈래와 같게 통일하십시오. 한 문단 안에서 어미 갈래를 섞지 마십시오.";
  }
}

/**
 * 나열형은 완결된 문장으로 풀어쓰지 않고, 원문처럼 짧은 항목을 이어붙이는
 * 구조를 유지합니다. 서술형(문장형)과는 문장 구조 자체가 다른 별도 축이라
 * 종결 어미 규칙과 별도로 지시합니다.
 */
function structureRule(format: ReportFormat): string | null {
  if (format === "monitoring") {
    return (
      "반기별 모니터링(급여제공 결과평가) 기록으로 쓰십시오. 아래 8개 항목을 이 순서대로, " +
      "항목마다 줄을 바꾸어 \"1. 급여제공목표 달성 여부: ...\" 처럼 번호와 항목명을 붙여 쓰십시오. " +
      "(1) 급여제공목표 달성 여부 (2) 계획한 서비스의 실제 제공 여부 (3) 신체·인지기능의 변화 " +
      "(4) 낙상·욕창 등 위험요인의 변화 (5) 수급자·보호자의 새로운 요구사항 (6) 현재 계획의 적정성 " +
      "(7) 계획서 재작성 또는 변경 필요 여부 (8) 종합평가 및 향후 급여제공 방향. " +
      "\"특이사항 없음\", \"기존과 동일함\"처럼 짧게 끝내지 말고, 원문에 적힌 사실을 근거로 " +
      "어떤 기능·서비스가 유지되고 있고 기존 계획이 왜 적정한지 항목마다 구체적으로 쓰십시오. " +
      "원문에 근거가 없는 항목은 사실을 단정하지 말고 \"[확인 후 기재]\"로 남기십시오. " +
      "(7)은 변화가 없으면 \"기존 목표와 제공내용을 유지하여 재작성\"하는 방향으로, " +
      "[추가로 반영할 상태]가 있으면 그 변화가 반영되는 항목((3)~(5))과 \"변경\" 필요 여부((7))에 함께 쓰십시오."
    );
  }
  if (format !== "list") return null;
  return (
    "완결된 서술형 문장으로 풀어쓰지 마십시오. 원문처럼 짧은 항목(명사구)을 쉼표로 이어 붙이는 " +
    "간결한 나열 구조를 유지하십시오. 예: \"이불 정리, 방 청소, 설거지 도움 등을 지원함.\" 처럼 " +
    "항목을 나열하다가 문장 끝에서 한 번만 종결하십시오. 부연 설명이나 배경 묘사 문장을 덧붙이지 말고, " +
    "나열하는 항목의 표현과 순서만 바꾸어 다르게 쓰십시오."
  );
}

function lengthRule(minLength: number): string {
  return minLength > 0
    ? `결과물은 공백을 포함해 최소 ${minLength}자 이상이 되어야 합니다. ` +
        "원문이 짧으면 같은 사실을 더 구체적이고 자연스럽게 풀어써 분량을 늘리십시오. " +
        "근거 없는 사실·수치·시간·장소·동작을 새로 지어내지는 마십시오."
    : "글자 수 제한은 없습니다. 원문의 분량과 비슷하게, 군더더기 없이 쓰십시오.";
}

function buildSystemPrompt(format: ReportFormat, original: string, minLength: number): string {
  const rules = [
    endingRule(format, original),
    structureRule(format),
    lengthRule(minLength),
    "[추가로 반영할 상태] 가 없으면, 상태나 행동에 변화가 있었음을 암시하는 표현" +
      "(예: 호전됨, 악화됨, 새롭게, 점차, 최근 들어, 예전과 달리, 다소 증가, 다소 감소) 을 쓰지 마십시오. " +
      "상태가 꾸준히 유지되고 있다는 어조로 쓰십시오. " +
      "[추가로 반영할 상태] 입력이 있으면 그 내용에 한해서만 변화를 반영하십시오.",
    "원문에 없는 사실은 새로 지어내지 마십시오. 문장 순서·구조·낱말만 바꾸어 같은 내용을 다른 말로 재구성하십시오.",
    "이미 만들어 둔 이전 결과들과 문장 구조가 겹치지 않게 하십시오.",
    "결과 본문만 출력하십시오. 제목, 설명, 안내 문구는 붙이지 마십시오.",
  ].filter((r): r is string => Boolean(r));

  return [
    "당신은 방문요양 기관에서 정기적으로 제출하는 어르신 상태보고서의 문구를 다듬는 보조 도구입니다.",
    "상태에 변화가 없는 회차에도 서류를 계속 내야 하므로, 같은 문장을 그대로 다시 쓸 수 없습니다.",
    "아래 규칙을 지켜 원문의 사실 내용은 그대로 두고 표현만 새롭게 바꾸어 쓰십시오.",
    "",
    "[규칙]",
    ...rules.map((r, i) => `${i + 1}. ${r}`),
  ].join("\n");
}

export type RewriteResult =
  | { ok: true; text: string }
  | { ok: false; error: string };

type GeminiCandidate = {
  content?: { parts?: { text?: string; thought?: boolean }[] };
  finishReason?: string;
};
type GeminiResponse = { candidates?: GeminiCandidate[] };

const MAX_OUTPUT_TOKENS_CAP = 8192;

/** 요청한 글자 수에 맞춰 토큰 한도를 넉넉하게 잡습니다(한글은 글자당 토큰이 더 많이 듭니다). */
function tokenBudgetFor(minLength: number): number {
  return Math.min(MAX_OUTPUT_TOKENS_CAP, Math.max(1500, minLength * 3));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// 무료 모델은 가끔 "일시적으로 붐빔"(503) 이나 요청 과다(429)를 돌려줍니다.
// 내 코드나 키 문제가 아니라 구글 쪽 사정이라, 잠깐 쉬었다가 자동으로 다시 시도합니다.
const RETRYABLE_STATUS = new Set([429, 503]);
const RETRY_DELAYS_MS = [1500, 3500];

async function callGemini(params: {
  apiKey: string;
  system: string;
  user: string;
  maxOutputTokens: number;
}): Promise<{ text: string; truncated: boolean }> {
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent` +
    `?key=${encodeURIComponent(params.apiKey)}`;

  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: params.system }] },
    contents: [{ role: "user", parts: [{ text: params.user }] }],
    generationConfig: {
      maxOutputTokens: params.maxOutputTokens,
      temperature: 0.9,
      // 이 작업은 긴 추론이 필요 없는 단순 재구성이라 "생각하기"를 끕니다.
      // 켜 두면 눈에 보이지 않는 추론 토큰이 출력 한도를 먼저 써 버려,
      // 정작 답변이 중간에 잘리는 일이 생깁니다.
      thinkingConfig: { thinkingBudget: 0 },
    },
  });

  let res: Response;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    if (res.ok || !RETRYABLE_STATUS.has(res.status) || attempt >= RETRY_DELAYS_MS.length) break;
    await sleep(RETRY_DELAYS_MS[attempt]);
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    let reason = bodyText;
    try {
      reason = JSON.parse(bodyText)?.error?.message ?? bodyText;
    } catch {
      // 그대로 둠
    }
    const busyNote = RETRYABLE_STATUS.has(res.status)
      ? " (여러 번 다시 시도했지만 계속 붐빕니다. 잠시 후 다시 눌러 주세요.)"
      : "";
    throw new Error(`Gemini 요청이 실패했습니다 (${res.status}). ${reason.slice(0, 300)}${busyNote}`);
  }

  const data = (await res.json()) as GeminiResponse;
  const candidate = data.candidates?.[0];
  const text =
    candidate?.content?.parts
      ?.filter((p) => !p.thought)
      .map((p) => p.text ?? "")
      .join("") ?? "";
  return { text: text.trim(), truncated: candidate?.finishReason === "MAX_TOKENS" };
}

export async function rewriteStatusReport(params: {
  apiKey: string;
  original: string;
  additionalStatus?: string;
  avoid?: string[];
  format?: ReportFormat;
  /** 최소 글자 수. 0이면 제한 없음. 생략하면 300자. */
  minLength?: number;
}): Promise<RewriteResult> {
  const original = params.original.trim();
  if (!original) return { ok: false, error: "원문을 입력해 주십시오." };

  const format = params.format ?? "auto";
  const minLength = Math.max(0, params.minLength ?? DEFAULT_MIN_LENGTH);
  const system = buildSystemPrompt(format, original, minLength);

  const buildUser = (retryNote?: string) =>
    [
      "[원문]",
      original,
      params.additionalStatus?.trim()
        ? `\n[추가로 반영할 상태]\n${params.additionalStatus.trim()}`
        : "",
      params.avoid?.length
        ? `\n[이미 써 온 이전 결과 — 이런 문장 구조는 피하십시오]\n${params.avoid
            .map((a, i) => `${i + 1}) ${a}`)
            .join("\n")}`
        : "",
      retryNote ? `\n${retryNote}` : "",
      "\n위 원문과 같은 사실을 담되, 규칙에 따라 표현을 새로 바꾸어 쓰십시오. 본문만 출력하십시오.",
    ]
      .filter(Boolean)
      .join("\n");

  const run = (retryNote: string | undefined, maxOutputTokens: number) =>
    callGemini({ apiKey: params.apiKey, system, user: buildUser(retryNote), maxOutputTokens });

  try {
    let budget = tokenBudgetFor(minLength);
    let { text, truncated } = await run(undefined, budget);

    // 중간에 잘렸으면(토큰 한도 부족) 한도를 두 배로 늘려 다시 시도합니다.
    if (truncated) {
      budget = Math.min(MAX_OUTPUT_TOKENS_CAP, budget * 2);
      ({ text, truncated } = await run(undefined, budget));
    }

    // 잘리지는 않았는데 요청한 최소 글자 수에 못 미치면, 더 풀어써 달라고 다시 요청합니다.
    if (!truncated && minLength > 0 && text.length < minLength) {
      ({ text, truncated } = await run(
        `방금 결과는 ${text.length}자로 ${minLength}자에 못 미쳤습니다. 같은 내용을 더 구체적으로 풀어써서 반드시 ${minLength}자 이상으로 다시 쓰십시오.`,
        budget
      ));
    }

    if (!text) return { ok: false, error: "결과를 받지 못했습니다." };
    if (truncated) {
      return {
        ok: false,
        error:
          `요청한 글자 수(${minLength}자)가 너무 커서 답변이 중간에 잘렸습니다. ` +
          "최소 글자 수를 줄이거나, 다시 한번 눌러 주십시오.",
      };
    }
    return { ok: true, text };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}
