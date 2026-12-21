// 상담 항목별 답변(양호/약간/어려움 + 한 줄 메모)을 자연스러운 문장으로
// 엮어 상담내용 초안을 만든다. 참고: https://sdot0521.mycafe24.com/center/
//
// 레벨: 0=양호·없음, 1=약간 있음, 2=어려움 있음.
// note 가 있으면 문장 안에 자연스럽게 녹여 넣고, 없으면 항목의 기본
// 문장(사실을 지어내지 않는 중립적 문장)을 쓴다.

function trimEnding(note) {
  return String(note || "").trim().replace(/[.!?。]+$/, "");
}

// 직원 상담(지표 2) 항목 정의.
const STAFF_ITEMS = [
  {
    key: "건강",
    label: "건강 상태",
    phrase: function (level, note) {
      if (note) return "선생님의 건강은 " + trimEnding(note) + "고 하심.";
      if (level === 0) return "건강 상태는 특별한 어려움 없이 양호하다고 하심.";
      if (level === 1) return "건강상 다소 신경 쓰이는 부분이 있다고 하심.";
      return "건강상 어려움을 겪고 있다고 하심.";
    },
  },
  {
    key: "급여제공",
    label: "급여제공 과정",
    phrase: function (level, note) {
      if (note) return "급여제공 과정에서 " + trimEnding(note) + "고 하심.";
      if (level === 0) return "어르신께 급여를 제공하는 과정에서 특별한 어려움 없이 계획된 서비스를 무리 없이 제공하고 있다고 하심.";
      if (level === 1) return "급여제공 과정에서 다소 어려운 부분이 있다고 하심.";
      return "급여제공 과정에서 어려움을 겪고 있다고 하심.";
    },
  },
  {
    key: "관계",
    label: "수급자·보호자 관계",
    phrase: function (level, note) {
      if (note) return "수급자·보호자와의 관계에 대해 " + trimEnding(note) + "고 하심.";
      if (level === 0) return "어르신 및 보호자와의 관계는 원만하며 특별한 애로사항이 없다고 하심.";
      if (level === 1) return "어르신·보호자와의 관계에서 다소 신경 쓰이는 부분이 있다고 하심.";
      return "어르신·보호자와의 관계에서 어려움을 겪고 있다고 하심.";
    },
  },
  {
    key: "근무환경",
    label: "근무환경·일정",
    phrase: function (level, note) {
      if (note) return "근무환경·일정과 관련하여 " + trimEnding(note) + "고 하심.";
      if (level === 0) return "근무 시간이나 일정상 특별한 불편사항 없이 근무하고 계신다고 하심.";
      if (level === 1) return "근무환경·일정에 대해 다소 조정이 필요한 부분이 있다고 하심.";
      return "근무환경·일정에 어려움이 있다고 하심.";
    },
  },
  {
    key: "건의",
    label: "기관 요청·건의",
    phrase: function (level, note) {
      if (note) return "기관에 대해 " + trimEnding(note) + "고 하심.";
      if (level === 0) return "기관에 특별히 요청하거나 건의할 사항은 없다고 하심.";
      if (level === 1) return "기관에 소소하게 건의하고 싶은 사항이 있다고 하심.";
      return "기관에 대한 요청·건의 사항이 있다고 하심.";
    },
  },
];

const STAFF_TOPICS = [
  { key: "응급상황", label: "응급상황 대응 절차", note: "(평가지표 20 관련)" },
  { key: "낙상예방", label: "낙상 예방 방법", note: "(평가지표 21 관련)" },
  { key: "치매대응", label: "치매 증상·문제행동 대응", note: "(평가지표 22 관련)" },
  { key: "급여외행위", label: "급여 외 행위 범위", note: "" },
  { key: "인권침해대응", label: "「직원」 인권침해 대응", note: "" },
  { key: "기록작성법", label: "기록 작성 방법", note: "" },
  { key: "보수교육", label: "보수교육·교육 일정", note: "" },
  { key: "직원교육", label: "직원교육 실시·안내", note: "" },
  { key: "직원회의", label: "직원회의 실시·안내", note: "" },
];

// 수급자 방문상담(지표 11) 항목 정의.
const BENEFICIARY_ITEMS = [
  {
    key: "건강기능",
    label: "건강·기능 상태",
    phrase: function (level, note, cond) {
      const base = cond ? "(" + cond + ") " : "";
      if (note) return base + "건강·기능 상태에 대해 " + trimEnding(note) + "고 함.";
      if (level === 0) return base + "건강·기능 상태는 지난 상담 대비 특별한 변화 없이 양호하다고 함.";
      if (level === 1) return base + "건강·기능 상태에 다소 변화가 있다고 함.";
      return base + "건강·기능 상태에 변화가 있어 반영이 필요하다고 함.";
    },
  },
  {
    key: "식사수면배변",
    label: "식사·수면·배변",
    phrase: function (level, note) {
      if (note) return "식사·수면·배변과 관련하여 " + trimEnding(note) + "고 함.";
      if (level === 0) return "식사·수면·배변 상태는 특별한 변화 없이 양호하다고 함.";
      if (level === 1) return "식사·수면·배변에 다소 변화가 있다고 함.";
      return "식사·수면·배변에 변화가 있어 반영이 필요하다고 함.";
    },
  },
  {
    key: "서비스만족",
    label: "서비스 만족·요양보호사 의견",
    phrase: function (level, note) {
      if (note) return "서비스에 대해 " + trimEnding(note) + "고 함.";
      if (level === 0) return "제공받는 서비스에 특별한 불만 없이 만족한다고 함.";
      if (level === 1) return "서비스에 대해 다소 요청사항이 있다고 함.";
      return "서비스와 관련하여 반영이 필요한 의견이 있다고 함.";
    },
  },
  {
    key: "욕구건의",
    label: "수급자·보호자 욕구·건의",
    phrase: function (level, note) {
      if (note) return "욕구·건의사항으로 " + trimEnding(note) + "고 함.";
      if (level === 0) return "수급자·보호자의 특별한 욕구나 건의사항은 없다고 함.";
      if (level === 1) return "수급자·보호자가 소소한 욕구·건의사항을 말씀하셨음.";
      return "수급자·보호자의 욕구·건의사항이 있어 반영이 필요함.";
    },
  },
  {
    key: "급여변경",
    label: "급여 변경 필요 여부",
    phrase: function (level, note) {
      if (note) return "급여 변경과 관련하여 " + trimEnding(note) + "고 함.";
      if (level === 0) return "현재 급여제공계획대로 제공되고 있으며 변경 필요사항은 없다고 함.";
      if (level === 1) return "급여제공계획 중 일부 조정을 원한다고 함.";
      return "급여제공계획 변경이 필요한 것으로 확인됨.";
    },
  },
];

function levelLabel(level) {
  return level === 0 ? "양호·없음" : level === 1 ? "약간 있음" : "어려움 있음";
}

/** items: [{key,label,phrase}], answers: {key: {level, note}} */
function composeContent(items, answers, opts) {
  const lines = [];
  lines.push("【상담 개요】 " + opts.overview);
  for (const item of items) {
    const ans = (answers && answers[item.key]) || { level: 0, note: "" };
    const text = item.phrase(ans.level, trimEnding(ans.note), opts.condition);
    lines.push("【" + item.label + "】 " + text);
  }
  if (opts.topicsText) lines.push("【안내 사항】 " + opts.topicsText);
  lines.push("【마무리】 " + opts.closing);
  return lines.join("\n");
}

function staffOverview(name, year, quarter, method) {
  const methodText = method === "유선" ? "유선" : "대면";
  return year + "년 " + quarter + "분기 정기 상담으로 " + name + " 선생님의 건강 상태, 급여제공 과정, " +
    "수급자·보호자 관계, 근무환경·일정, 기관 요청·건의 사항을 확인하기 위하여 " + methodText + " 상담을 실시함.";
}

// 실제 상담일지(수백 건)에서 자주 나오는 상황을 익명화·일반화한 예시들이다.
// 이름·날짜 등 특정 개인을 지목하는 내용은 전부 뺐다 — 실제 상담 후 그 선생님의
// 진짜 사정으로 반드시 고쳐 써야 하는 "출발점" 초안이다.
const RICH_TOPICS = [
  {
    title: "근골격계 부담",
    situation: [
      "어르신을 부축하거나 체위 변경, 이동을 도와드리는 과정에서 허리와 손목에 부담이 누적되고 있다고 하심.",
      "특히 혼자서 체중을 지탱해야 하는 상황이 반복되다 보니 근무 후 통증이 지속되어 걱정된다고 하심.",
    ],
    action: [
      "허리를 굽히지 않고 무릎을 굽혀 지지면을 넓히는 신체역학 요령을 다시 안내하고, 가능한 범위에서 보조기구(휠체어, 미끄럼방지 매트 등) 활용을 권함.",
      "통증이 지속되거나 심해질 경우 병원 진료를 받고 즉시 기관에 알려주시도록 당부함.",
    ],
  },
  {
    title: "치매 증상 대응 어려움",
    situation: [
      "어르신께서 같은 말씀을 반복하시거나 사소한 일에도 예민하게 반응하시는 경우가 있어 응대에 어려움을 느낀다고 하심.",
      "특히 이동이나 위생 관리를 도와드릴 때 거부하시는 경우가 있어 시간이 오래 걸리고 심리적으로도 지친다고 하심.",
    ],
    action: [
      "무리하게 설득하기보다 반복적으로 부드럽게 안내하고, 화제를 전환하며 접근하는 방법을 안내함.",
      "어르신의 상태 변화는 상태변화기록지에 기록하고 보호자와도 공유하도록 당부함.",
    ],
  },
  {
    title: "위생 관리 부담",
    situation: [
      "배뇨·배변 관리가 원활하지 않아 기저귀 교체나 청결 유지에 시간과 노력이 많이 든다고 하심.",
      "특히 어르신께서 협조하지 않으실 때는 즉각적인 처치가 어려워 신체적·정서적 피로가 크다고 하심.",
    ],
    action: [
      "그동안의 노고에 공감하고 위로를 전하며, 위생 관리 시 마스크·장갑 등 보호장구 사용을 권함.",
      "환기를 자주 하고, 오염된 물품은 즉시 교체·세탁하여 위생을 유지하도록 안내함.",
    ],
  },
  {
    title: "주거환경 문제",
    situation: [
      "어르신 댁의 난방(또는 조명)이 충분하지 않아 서비스 제공에 어려움이 있다고 하심.",
      "안전과 위생 관리에도 영향이 있어 개선이 필요하다고 느낀다고 하심.",
    ],
    action: [
      "보호자에게 환경 개선(난방기구 점검, 조명 보완 등)의 필요성을 안내하고 협조를 요청함.",
      "개선이 어려운 경우 기관에서 임시로 지원할 수 있는 방안을 검토하기로 함.",
    ],
  },
  {
    title: "서비스 범위 초과 요구",
    situation: [
      "어르신께서 계약된 서비스 범위를 벗어나는 부탁(가족을 위한 음식 준비, 과도한 가사 등)을 하시는 경우가 있어 거절하기 어렵다고 하심.",
      "관계가 서먹해질까 봐 걱정되어 심리적 부담을 느낀다고 하심.",
    ],
    action: [
      "급여 외 행위 범위에 대해 다시 안내하고, 정중하게 거절하는 표현 방법(기관 규정을 이유로 안내하는 방법 등)을 함께 연습함.",
      "반복될 경우 기관에서 어르신(보호자)께 서비스 범위를 다시 안내하기로 함.",
    ],
  },
  {
    title: "일정 변경·취소 반복",
    situation: [
      "어르신 사정으로 서비스 일정이 자주 취소되거나 변경되어 안정적인 서비스 제공에 어려움이 있다고 하심.",
      "갑작스러운 일정 변경으로 다른 업무 조정에도 부담이 생긴다고 하심.",
    ],
    action: [
      "일정 변경이 필요한 경우 사전에 기관과 요양보호사에게 미리 연락해 주시도록 어르신(보호자)께 안내함.",
      "변경 사유는 종료 태그 시 특이사항에 기록하도록 당부함.",
    ],
  },
  {
    title: "낙상 이후 안전 부담",
    situation: [
      "어르신께서 낙상을 겪으신 이후 이동을 두려워하시거나, 반대로 불안감 때문에 체중을 과도하게 의지하셔서 안전사고 부담이 크다고 하심.",
      "돌발적으로 발생할 수 있어 혼자 책임을 지게 될까 봐 걱정된다고 하심.",
    ],
    action: [
      "이동 시 단계별 보행 훈련 수칙(걸터앉아 대기 → 지지 후 대기 → 이동)을 안내하고, 필요 시 보조기구 사용을 권함.",
      "안전사고 발생 가능성에 대해 보호자와도 상황을 공유하도록 안내함.",
    ],
  },
  {
    title: "가족요양의 신체·정서적 소진",
    situation: [
      "가족을 직접 돌보고 계신 선생님께서 정해진 급여시간 외에도 사실상 하루 종일 어르신을 챙기고 계셔서 개인 시간이 부족하다고 하심.",
      "체력적인 피로와 함께, 감정이 격해질 때 죄책감을 느낀다고 토로하심.",
    ],
    action: [
      "그동안의 노고를 깊이 격려하고, 감정이 격해질 때 잠시 자리를 벗어나 호흡을 고르는 등의 방법을 안내함.",
      "필요 시 지역사회 자원(가족 상담 지원 서비스 등) 연계를 안내함.",
    ],
  },
  {
    title: "식사·영양 관리 어려움",
    situation: [
      "어르신의 식욕이 저하되어 식사량이 줄고, 준비한 음식에도 흥미를 보이지 않으셔서 메뉴 선정에 어려움이 크다고 하심.",
      "영양 불균형이 걱정되지만 어떻게 개선해야 할지 막막하다고 하심.",
    ],
    action: [
      "소량씩 자주 제공하는 방식과 기호에 맞는 부드러운 음식 위주로 조정하도록 안내하고, 필요 시 영양 보충 음료 활용을 권함.",
      "식사량 변화는 상태변화기록지에 기록하고 보호자와 공유하도록 당부함.",
    ],
  },
  {
    title: "보호자와의 소통 어려움",
    situation: [
      "보호자께서 서비스 제공 과정에 세부적으로 개입하시거나 어르신의 의견보다 본인 요구를 우선시하셔서 심리적 부담이 크다고 하심.",
      "어르신의 의사를 확인하기 어려운 상황이 반복되고 있다고 하심.",
    ],
    action: [
      "서비스 제공 시 어르신 본인의 의사와 안전이 최우선임을 안내하고, 요구가 충돌할 경우 즉시 기관에 알려주시도록 당부함.",
      "필요 시 기관에서 보호자에게 서비스 범위와 역할을 다시 안내하기로 함.",
    ],
  },
  {
    title: "감정노동(불편한 대화 요구)",
    situation: [
      "어르신께서 특정 주제(개인적·민감한 화제 등)에 대한 대화를 반복적으로 요청하셔서 응대에 어려움을 느낀다고 하심.",
      "어떻게 반응해야 할지 혼란스럽고 부담스럽다고 하심.",
    ],
    action: [
      "어르신의 성향은 존중하되 공감·경청 중심으로 대응하고, 필요 시 자연스럽게 화제를 전환하는 방법을 안내함.",
      "선을 긋기 어려운 상황이 반복되면 기관에 알려 함께 대응 방법을 찾기로 함.",
    ],
  },
  {
    title: "근무시간 경계 모호",
    situation: [
      "근무 시간 종료가 임박한 시점에 어르신께서 추가 업무(심부름, 돌봄 요구 등)를 요청하시는 경우가 있어 거절이 어렵고 부담이 쌓인다고 하심.",
    ],
    action: [
      "근무 종료 전 필요한 사항을 미리 확인하도록 지도하고, 시간이 걸리는 요청은 다음 방문 시 도와드리겠다고 부드럽게 안내하는 방법을 제안함.",
      "반복되는 경우 기관 및 보호자에게 상황을 공유하도록 안내함.",
    ],
  },
  {
    title: "기록 작성 부담",
    situation: [
      "매주 작성하는 상태변화기록지에 어떤 내용을 적어야 할지 몰라 시간이 오래 걸리고, 평가나 점검 때 문제가 될까 봐 걱정된다고 하심.",
    ],
    action: [
      "큰 변화가 없어도 식사량, 배변·배뇨 상태, 수면 상태 등 일상적인 관찰 내용을 기록하면 된다고 안내하고, 참고할 만한 예시 문구를 전달함.",
    ],
  },
  {
    title: "직원 본인 건강문제로 인한 근무 제약",
    situation: [
      "선생님 본인의 건강 문제(수술 예정, 만성 통증 등)로 인해 무리가 가는 신체활동 지원 시 주의가 필요하다고 하심.",
    ],
    action: [
      "건강 관련 일정이 확정되는 대로 기관에 미리 공유해 주시도록 요청하고, 필요 시 대체 인력 투입 등을 검토하여 어르신 케어에 공백이 없도록 하겠다고 안내함.",
    ],
  },
  {
    title: "처우(급여·근속) 관련 문의",
    situation: [
      "다른 기관과 비교했을 때 시급이나 근무 여건이 어떤지 궁금하다며 문의하심.",
    ],
    action: [
      "현재 급여 수준과 장기근속 장려금 등 관련 제도를 안내하고, 궁금한 사항이 있으면 언제든 기관에 문의해 주시도록 안내함.",
    ],
  },
];

// seed 를 바꿔가며 부르면(예: '다시 만들기' 버튼) 다른 주제가 나온다.
// 주제가 실제 사실과 다를 때(예: 치매가 아닌데 치매 관련 주제가 나온 경우)
// 사용자가 직접 재생성할 수 있게 하기 위함이다.
function pickRichTopic(name, seed) {
  let hash = 0;
  const s = String(name || "") + "|" + String(seed || 0);
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  return RICH_TOPICS[hash % RICH_TOPICS.length];
}

/** 항목을 하나도 건드리지 않은 상태(신규 초안)일 때 쓰는, 실제 상담일지 패턴을
 * 바탕으로 한 구체적 주제 1건 + 상세 조치로 구성된 초안. 최소 10줄 이상이 되도록
 * 개요·상황 여러 문장·조치(또는 검토 결과) 여러 문장·마무리를 각각 줄로 나눈다.
 *
 * actionNeeded가 false(기본값 "조치 불필요")면 【조치 내용】을 아예 쓰지 않고,
 * 대신 "별도 조치 없이 지속 관찰"로 정리하는 【검토 결과】 문단으로 대체한다.
 * 화면 위쪽 "조치 필요 여부" 토글에서 실제로 조치가 필요하다고 표시한 경우에만
 * 구체적 조치 문장이 들어가게 하기 위함이다 — 빠지는 분량만큼 관찰 관련 문장을
 * 채워 넣어 전체 길이가 줄어들지 않도록 한다. */
function buildRichTopicDraftContent(name, year, quarter, method, topicKeys, seed, actionNeeded) {
  const topic = pickRichTopic(name, seed);
  const methodText = method === "유선" ? "유선" : "대면";
  const lines = [];
  lines.push("【상담 개요】 " + year + "년 " + quarter + "분기 정기 상담으로 " + name + " 선생님과 " + methodText + " 상담을 실시함.");
  lines.push("【확인된 주제 — " + topic.title + "】");
  for (const s of topic.situation) lines.push(s);
  lines.push("이러한 상황이 반복되면서 선생님께서 심리적으로도 부담을 느끼고 계신 것으로 보여, 지속적인 관찰과 지원이 필요하다고 판단됨.");
  lines.push("어르신(또는 가족) 상태나 요청이 달라질 때마다 선생님께서 바로 기관에 공유해 주시도록 다시 한 번 안내함.");
  if ((topicKeys || []).length) {
    const names = topicKeys.map(function (k) {
      const t = STAFF_TOPICS.find(function (x) { return x.key === k; });
      return t ? t.label : k;
    }).join(", ");
    lines.push("【안내 사항】 " + names + " 안내함.");
  }
  if (actionNeeded) {
    lines.push("【조치 내용】");
    for (const a of topic.action) lines.push(a);
    lines.push("조치 이후에도 상황이 개선되지 않으면 사례관리 회의 등을 통해 추가 지원 방안을 검토하기로 함.");
  } else {
    lines.push("【검토 결과】");
    lines.push(
      "위 내용을 종합적으로 들어본 결과, 현재로서는 업무 수행이나 어르신 케어에 지장을 줄 정도는 아니라고 " +
        "판단되어 이번 분기에는 별도의 공식 조치 없이 현재 지원 방식을 그대로 유지하기로 함."
    );
    lines.push(
      "다만 " + topic.title + " 관련 상황이 앞으로 지속되거나 정도가 심해질 경우에는 다음 정기 상담을 " +
        "기다리지 않고 즉시 기관에 공유해 주시도록 다시 한 번 당부하였으며, 필요하다고 판단되면 그 즉시 " +
        "조치 필요 여부를 재검토하기로 함."
    );
    lines.push(
      "이번 상담에서는 구체적인 조치보다 선생님의 이야기를 충분히 듣고 공감하는 데 중점을 두었으며, " +
        "평소 근무 중 겪는 어려움을 언제든 편하게 말씀해 주시도록 다시 한 번 안내함."
    );
  }
  lines.push("【다음 분기 확인사항】 위 사항이 실제로 개선되었는지, 새로 생긴 어려움은 없는지 다음 분기 상담에서 이어서 확인하기로 함.");
  lines.push("【마무리】 향후 근무나 급여제공 과정에서 어려움이 있을 경우 언제든 기관에 문의하여 도움을 받으시도록 안내하고 상담을 종료함.");
  lines.push("(※ 위 내용은 실제 상담일지 패턴을 바탕으로 한 예시 초안입니다. 실제 상담 후 그 선생님의 진짜 사정으로 반드시 고쳐 써 주세요.)");
  return lines.join("\n");
}

// 항목을 아직 하나도 건드리지 않았어도(isAllDefault) 여기서는 절대 무작위 사례를
// "일어난 일"처럼 단정해서 쓰지 않는다 — 실제로 겪지 않은 낙상·치매대응 등의
// 경험이 총평에 임의로 들어가 그대로 저장되는 사고가 있었기 때문이다. 항목별
// 실제 선택값(기본값 "양호·없음" 포함)만으로 정직하게 문장을 만든다. 예시
// 상황이 필요하면 buildStaffExampleContent를 화면에서 따로(선택) 눌러야 한다.
function buildStaffContent(name, year, quarter, method, answers, topicKeys, seed, actionNeeded) {
  const topicsText = (topicKeys || []).length
    ? (topicKeys || []).map(function (k) {
        const t = STAFF_TOPICS.find(function (x) { return x.key === k; });
        return t ? t.label : k;
      }).join(", ") + " 안내함."
    : "";
  return composeContent(STAFF_ITEMS, answers, {
    overview: staffOverview(name, year, quarter, method),
    topicsText: topicsText,
    closing: "향후 근무나 급여제공 과정에서 어려움이 있을 경우 언제든 기관에 문의하여 도움을 받으시도록 안내하고 상담을 종료함.",
  });
}

// 화면의 "예시 상황 불러오기(참고용)" 버튼에서만 호출된다 — 사용자가 명시적으로
// 예시를 요청했을 때만 무작위 주제 초안을 보여주고, 실제로 겪은 일이 아니면
// 쓰지 말라고 안내한다(buildRichTopicDraftContent 내부 안내 문구 참고).
function buildStaffExampleContent(name, year, quarter, method, topicKeys, seed, actionNeeded) {
  return buildRichTopicDraftContent(name, year, quarter, method, topicKeys, seed, actionNeeded);
}

function beneficiaryOverview(name, year, month, reason, method) {
  const reasonText = reason || "월 정기 상담";
  const methodText = method === "유선" ? "유선" : "방문";
  return year + "년 " + month + "월 " + reasonText + "으로 " + name + " 어르신(보호자)을 " + methodText +
    "하여 건강·기능 상태, 식사·수면·배변, 서비스 만족도, 욕구·건의사항, 급여 변경 필요 여부를 확인함.";
}

function buildBeneficiaryContent(name, year, month, reason, method, condition, answers) {
  return composeContent(BENEFICIARY_ITEMS, answers, {
    overview: beneficiaryOverview(name, year, month, reason, method),
    condition: condition,
    topicsText: "",
    closing: "계획대로 급여가 제공되고 있음을 확인하였으며, 향후 상태 변화가 있을 시 즉시 급여제공계획에 반영하기로 함.",
  });
}

module.exports = {
  STAFF_ITEMS: STAFF_ITEMS,
  STAFF_TOPICS: STAFF_TOPICS,
  BENEFICIARY_ITEMS: BENEFICIARY_ITEMS,
  levelLabel: levelLabel,
  buildStaffContent: buildStaffContent,
  buildStaffExampleContent: buildStaffExampleContent,
  buildBeneficiaryContent: buildBeneficiaryContent,
};
