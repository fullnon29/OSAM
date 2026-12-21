// 온라인일 때만 동작하는 Claude API 다듬기 기능.
// API 키는 로컬 데이터 파일에만 저장되며, api.anthropic.com 외에는 전송하지 않는다.

// 모델은 종료(퇴역)되면 요청이 404 로 거절됩니다. 바꿀 때는 이 줄만 고치고 release-check.cjs 가 3곳이 같은지 확인합니다.
const MODEL = "claude-sonnet-5-5";
const ENDPOINT = "https://api.anthropic.com/v1/messages";

async function isOnline() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 3000);
    await fetch("https://api.anthropic.com", { method: "HEAD", signal: ctrl.signal });
    clearTimeout(timer);
    return true;
  } catch (e) {
    return false;
  }
}

/** draftText 를 더 자연스럽게 다듬는다. 실패하면 이유를 담아 ok:false 를 돌려준다. */
async function polishDraft(apiKey, draftText, contextNote) {
  if (!apiKey) return { ok: false, error: "API 키가 설정되지 않았습니다. 설정에서 Claude API 키를 입력해 주세요." };

  const prompt =
    "다음은 장기요양기관 사회복지사가 작성 중인 상담일지 초안이다. " +
    "사실 관계(항목별 결과, 날짜, 이름 등)는 절대 바꾸지 말고, 문장만 더 자연스럽고 매끄럽게 다듬어라. " +
    "【항목명】 표시는 그대로 유지하고, 존댓말이 아닌 '~하심/~함' 개조식 보고체를 유지하라. " +
    "새로운 사실을 지어내지 마라. 다듬은 본문만 출력하고 다른 설명은 절대 덧붙이지 마라." +
    (contextNote ? "\n\n참고사항: " + contextNote : "") +
    "\n\n---초안---\n" + draftText;

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 30000);
    const res = await fetch(ENDPOINT, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 4096, // 새 모델은 생각 토큰도 이 한도를 씁니다
        messages: [{ role: "user", content: prompt }],
      }),
    });
    clearTimeout(timer);

    if (!res.ok) {
      const body = await res.text().catch(function () { return ""; });
      return { ok: false, error: "Claude API 오류 (" + res.status + "): " + body.slice(0, 200) };
    }
    const data = await res.json();
    const text = (data.content || []).map(function (c) { return c.text || ""; }).join("").trim();
    if (!text) return { ok: false, error: "Claude 응답이 비어 있습니다." };
    return { ok: true, text: text };
  } catch (err) {
    const msg = err && err.name === "AbortError" ? "요청 시간이 초과되었습니다." : (err && err.message) || String(err);
    return { ok: false, error: "인터넷 연결을 확인해 주세요 (" + msg + ")" };
  }
}

module.exports = { isOnline: isOnline, polishDraft: polishDraft };
