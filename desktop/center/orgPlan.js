// 연간 교육계획서(.hml)에서 "월별 교육 실시 계획표"(교육내용 × 1~12월 × 비고)를
// 읽어 {topic, months:[12개 bool], note} 배열로 만든다. .hwp 로 읽으면 표의
// 칸 위치(어느 달에 ● 표시가 있는지)가 사라지지만, 사용자가 원본 .hml 로
// 내보내 주면 RowAddr/ColAddr 이 살아있어 정확히 읽을 수 있다.

const { readFile } = require("node:fs/promises");
const { extractTopLevelTables } = require("./orgHml.js");

function unescapeXml(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
function cellText(inner) {
  const chars = [];
  const re = /<CHAR>([\s\S]*?)<\/CHAR>/g;
  let m;
  while ((m = re.exec(inner))) chars.push(unescapeXml(m[1]));
  return chars.join("").trim();
}

/** 표 자신에게 직접 속한(중첩 표 안이 아닌) ROW/CELL 만으로 격자를 만든다. */
function readDirectGrid(tableXml) {
  const grid = [];
  const tagRe = /<(\/)?([A-Za-z]+)\b([^>]*)>/g;
  let m, tableDepth = 0, curRow = null, cellStart = null, cellAttrs = null;
  while ((m = tagRe.exec(tableXml))) {
    const closing = !!m[1], name = m[2].toUpperCase(), attrs = m[3];
    if (name === "TABLE") { tableDepth += closing ? -1 : 1; continue; }
    if (tableDepth !== 1) continue;
    if (name === "ROW") {
      if (!closing) curRow = [];
      else { if (curRow) grid.push(curRow); curRow = null; }
      continue;
    }
    if (name === "CELL" && curRow) {
      if (!closing) { cellStart = m.index + m[0].length; cellAttrs = attrs; }
      else if (cellStart !== null) {
        const inner = tableXml.slice(cellStart, m.index);
        const rowAddr = /\bRowAddr="(\d+)"/.exec(cellAttrs);
        const colAddr = /\bColAddr="(\d+)"/.exec(cellAttrs);
        curRow.push({ row: rowAddr ? Number(rowAddr[1]) : null, col: colAddr ? Number(colAddr[1]) : null, text: cellText(inner) });
        cellStart = null;
      }
    }
  }
  return grid;
}

/** xml(연간 교육계획서 .hml 전체 문자열)에서 월별 배정표를 찾아 파싱한다. */
function parsePlanItems(xml) {
  const tables = extractTopLevelTables(xml);
  let best = null, bestCols = 0;
  for (const t of tables) {
    const m = /<TABLE\b[^>]*\bColCount="(\d+)"/.exec(t.text);
    const cols = m ? Number(m[1]) : 0;
    if (t.text.indexOf("교육내용") !== -1 && cols > bestCols) { best = t.text; bestCols = cols; }
  }
  if (!best) return [];
  const grid = readDirectGrid(best);

  // 헤더 행에서 "N월" 칸의 컬럼번호 -> 월(1~12) 매핑을 만든다.
  const monthCol = {};
  for (const row of grid) {
    for (const cell of row) {
      const m = /^(\d{1,2})\s*월$/.exec(cell.text);
      if (m) monthCol[cell.col] = Number(m[1]);
    }
    if (Object.keys(monthCol).length >= 10) break;
  }
  if (!Object.keys(monthCol).length) return [];

  const monthColNums = Object.keys(monthCol).map(Number);
  const noteCol = Math.max.apply(null, monthColNums) + 1;

  const items = [];
  for (const row of grid) {
    // 번호("No") 칸이 숫자인 실제 항목 행만 대상으로 한다 — 그렇지 않으면
    // 제목 행("교육내용" 등, 여러 칸에 걸친 "실시 예정 월" 칸이 1월 칸
    // 주소를 겹쳐 써서 마치 1월에 배정된 항목처럼 잘못 잡힌다.
    const noCell = row.find((c) => c.col === 0);
    if (!noCell || !/^\d+$/.test(noCell.text)) continue;
    const topicCell = row.find((c) => c.col === 1);
    if (!topicCell || !topicCell.text) continue;
    const months = new Array(12).fill(false);
    for (const cell of row) {
      const month = monthCol[cell.col];
      if (month && cell.text) months[month - 1] = true;
    }
    if (!months.some(Boolean)) continue;
    const noteCell = row.find((c) => c.col === noteCol);
    items.push({
      topic: topicCell.text.replace(/^[(（]|[)）]$/g, "").trim(),
      months: months,
      note: noteCell ? noteCell.text : "",
    });
  }
  return items;
}

function guessPlanYear(filePath, xml) {
  // 문서 안의 "20xx년 직원교육 연간계획서" 같은 제목 문구가 가장 믿을 만하다.
  // 파일 경로에는 임시폴더 이름 등 우연히 숫자 4자리가 들어있을 수 있으므로,
  // 경로 전체가 아니라 파일 이름(확장자 제외)만, 그리고 문서 제목을 우선한다.
  const fromText = /(\d{4})\s*년\s*(직원교육|교육\s*실시)/.exec(xml || "");
  if (fromText) return Number(fromText[1]);
  const base = require("node:path").basename(String(filePath || ""), require("node:path").extname(String(filePath || "")));
  const fromName = /(\d{4})/.exec(base);
  if (fromName) return Number(fromName[1]);
  const fromAnyText = /(\d{4})\s*년/.exec(xml || "");
  return fromAnyText ? Number(fromAnyText[1]) : new Date().getFullYear();
}

/** 화면에 보여줄 짧은 요약 텍스트(달별로 어떤 주제가 있는지)를 만든다. */
function summarizePlanItems(items) {
  const byMonth = {};
  for (const it of items) {
    it.months.forEach((on, idx) => {
      if (!on) return;
      const m = idx + 1;
      (byMonth[m] = byMonth[m] || []).push(it.topic);
    });
  }
  const lines = [];
  for (let m = 1; m <= 12; m++) {
    if (byMonth[m]) lines.push(m + "월: " + byMonth[m].join(", "));
  }
  return lines.join("\n");
}

/** items 중 해당 월에 그 달에만(또는 몇 달만) 지정된 특정 주제를 찾는다.
 * '신규직원교육'처럼 거의 매달 표시되거나 '수시(인터넷)'로 상시 진행되는
 * 항목은 "이달의 특별 주제"가 아니므로 제외한다. 같은 달에 지정된 주제가
 * 여러 개면(예: 운영규정 교육을 연 2회 중 1월에도 실시) seed 로 그 중
 * 하나를 고른다 — "다시 만들기"를 누르면 다른 지정 주제를 보여준다. */
function getMonthlyTopic(items, month, seed) {
  const candidates = (items || []).filter((it) => {
    if (!it.months[month - 1]) return false;
    if (/인터넷|수시/.test(it.note || "")) return false;
    return it.months.filter(Boolean).length <= 3;
  });
  if (!candidates.length) return null;
  const idx = ((seed || 0) % candidates.length + candidates.length) % candidates.length;
  return candidates[idx];
}

/** 해당 월에 연간 교육계획서가 배정한 교육 전체를 돌려준다.
 *  - topics : 그 달의 집합교육(지침류·운영규정·인권침해 대응지침 등). 한 달에 둘 이상일 수 있다.
 *             각 항목은 { name, nth, total } — nth 는 그 주제가 연중 몇 번째 실시인지(0부터),
 *             total 은 연 몇 회인지(운영규정은 연 2회).
 *  - online : 그 달이 수강기간인 인터넷(온라인) 법정의무교육 과정 이름들
 *  - bosu   : 그 달이 보수교육 실시 월인지
 *  계획서에 없는 교육은 절대 넣지 않는다. */
function getMonthPlan(items, month) {
  const topics = [], online = [];
  let bosu = false;
  for (const it of items || []) {
    if (!it.months || !it.months[month - 1]) continue;
    const name = String(it.topic || "").trim();
    const compact = name.replace(/\s+/g, "");
    const note = it.note || "";
    const count = it.months.filter(Boolean).length;
    if (/신규직원교육/.test(compact)) continue;
    if (/인터넷/.test(note)) { online.push(name); continue; }
    if (/보수교육/.test(compact)) { bosu = true; continue; }
    if (count > 3) continue;                       // 거의 매달 표시되는 상시 항목은 '이달의 교육'이 아니다
    const nth = it.months.slice(0, month - 1).filter(Boolean).length;
    topics.push({ name: name, nth: nth, total: count, custom: !!it.custom });
  }
  return { topics: topics, online: online, bosu: bosu };
}

/* ── 연간 교육계획 구성(월별 주제 배치) ─────────────────────────
 * 계획 → 주제 → 초안 → 저장이 한 흐름이 되도록, 연간 교육계획을 이 프로그램 안에서
 * 직접 구성·저장한다. 저장된 계획의 items 가 그대로 교육일지 초안의 기준이 된다.
 * config 모양: { topics: {1:[키…],…,12:[…]}, kohi:[시작월,종료월], portal:[시작월,종료월], bosu:월 }
 */
const PLAN_TOPICS = [
  // ── 지침류 (급여제공지침·운영규정·직원 인권침해 대응지침)
  { key: "운영규정", label: "운영규정", item: "운영규정", kind: "guide" },
  { key: "종사자윤리지침", label: "종사자윤리지침", item: "종사자윤리지침", kind: "guide" },
  { key: "성폭력예방", label: "성폭력 예방 및 관리지침", item: "성폭력 예방 및 관리지침", kind: "guide" },
  { key: "응급상황대응", label: "응급상황대응지침", item: "응급상황대응지침", kind: "guide" },
  { key: "감염예방", label: "감염예방 및 관리지침", item: "감염예방 및 관리지침", kind: "guide" },
  { key: "치매예방", label: "치매예방 및 관리지침", item: "치매예방 및 관리지침", kind: "guide" },
  { key: "욕창예방", label: "욕창예방 및 관리지침", item: "욕창예방 및 관리지침", kind: "guide" },
  { key: "낙상예방", label: "낙상예방 및 관리지침", item: "낙상예방 및 관리지침", kind: "guide" },
  { key: "노인인권보호", label: "노인인권보호지침", item: "노인인권보호지침", kind: "guide" },
  { key: "근골격계질환예방", label: "근골격계질환예방지침", item: "근골격계질환예방지침", kind: "guide" },
  { key: "개인정보보호", label: "개인정보보호지침", item: "개인정보보호지침", kind: "guide" },
  { key: "직원인권침해대응", label: "직원 인권침해 대응지침", item: "인권침해대응지침", kind: "guide" },
  // ── 법정의무교육 중 집합교육으로 실시한 것 (2020~2024년 계획서·일지에 나온 것)
  { key: "아동학대신고의무자교육", label: "아동학대 신고의무자 교육", item: "아동학대신고의무자교육", kind: "legal" },
  { key: "응급처치교육", label: "응급처치교육", item: "응급처치교육", kind: "legal" },
  { key: "직장내성희롱예방교육", label: "직장 내 성희롱 예방교육", item: "직장 내 성희롱 예방교육", kind: "legal" },
  { key: "직장내괴롭힘예방교육", label: "직장 내 괴롭힘 예방교육", item: "직장 내 괴롭힘 예방교육", kind: "legal" },
  { key: "장애인인식개선교육", label: "장애인 인식개선교육", item: "장애인 인식개선교육", kind: "legal" },
  { key: "개인정보보호교육", label: "개인정보보호교육", item: "개인정보보호교육", kind: "legal" },
  { key: "긴급복지지원신고의무자교육", label: "긴급복지지원 신고의무자 교육", item: "긴급복지지원 신고의무자 교육", kind: "legal" },
  { key: "장애인학대신고의무자교육", label: "장애인학대 신고의무자 교육", item: "장애인학대 신고의무자 교육", kind: "legal" },
  // ── 행정·제도 안내 (일지에 둘째 주제로 자주 들어간 것)
  { key: "퇴직연금가입자교육", label: "퇴직연금가입자 교육", item: "퇴직연금가입자 교육", kind: "admin" },
  { key: "연말정산서류안내", label: "연말정산·서류 제출 안내", item: "연말정산·서류 제출 안내", kind: "admin" },
  { key: "건강검진안내", label: "건강검진 안내", item: "건강검진 안내", kind: "admin" },
  { key: "태그전송률안내", label: "태그 전송률·급여제공기록 안내", item: "태그 전송률·급여제공기록 안내", kind: "admin" },
  { key: "근무시간4대보험안내", label: "근무시간(60시간)·4대보험 안내", item: "근무시간(60시간)·4대보험 안내", kind: "admin" },
  { key: "방한용품명절선물안내", label: "방한용품·명절선물 지급 안내", item: "방한용품·명절선물 지급 안내", kind: "admin" },
  { key: "장기근속장려금안내", label: "장기근속장려금 안내", item: "장기근속장려금 안내", kind: "admin" },
];
const PLAN_KIND_LABEL = { guide: "지침 교육", legal: "법정의무교육(집합)", admin: "행정·제도 안내" };
// 「기타」: 목록에 없는 교육을 직접 적어 넣은 주제. 키는 "기타:문구" 로 저장하고, 계획 항목에는 custom 표시를 남겨
// 이름에 지침 이름(치매·감염 등)이 들어 있어도 그 지침 교육으로 오인하지 않게 한다.
const CUSTOM_PREFIX = "기타:";
function isCustomKey(key) { return String(key || "").indexOf(CUSTOM_PREFIX) === 0; }
function customText(key) { return String(key).slice(CUSTOM_PREFIX.length).trim(); }
function kindOf(key) { if (isCustomKey(key)) return "legal"; const t = PLAN_TOPICS.find((x) => x.key === key); return t ? t.kind : "guide"; }
const PLAN_KEY_PATTERNS = [
  ["아동학대", "아동학대신고의무자교육"], ["응급처치", "응급처치교육"], ["성희롱", "직장내성희롱예방교육"],
  ["괴롭힘", "직장내괴롭힘예방교육"], ["장애인인식", "장애인인식개선교육"], ["개인정보보호교육", "개인정보보호교육"],
  ["긴급", "긴급복지지원신고의무자교육"], ["장애인학대", "장애인학대신고의무자교육"], ["퇴직연금", "퇴직연금가입자교육"],
  ["연말정산", "연말정산서류안내"], ["건강검진", "건강검진안내"], ["태그", "태그전송률안내"], ["근무시간", "근무시간4대보험안내"],
  ["방한용품", "방한용품명절선물안내"], ["명절선물", "방한용품명절선물안내"], ["장기근속", "장기근속장려금안내"],
  ["운영규정", "운영규정"], ["종사자윤리", "종사자윤리지침"], ["성폭력", "성폭력예방"], ["응급상황", "응급상황대응"],
  ["감염", "감염예방"], ["치매", "치매예방"], ["욕창", "욕창예방"], ["낙상", "낙상예방"],
  ["노인인권보호", "노인인권보호"], ["근골격", "근골격계질환예방"], ["개인정보", "개인정보보호"], ["인권침해", "직원인권침해대응"],
];
const KOHI_COURSES = ["노인인권교육", "노인학대신고의무자교육", "직장 내 장애인 인식개선교육", "긴급복지지원신고의무교육",
  "직장 내 성희롱 예방교육", "개인정보보호교육", "직장 내 괴롭힘 예방 교육"];
const PORTAL_COURSES = ["장애인학대 예방 및 신고의무자교육", "퇴직연금 교육", "아동학대신고의무자교육"];

// 2025년은 실제 연간계획서 배치, 2026년은 2021~2025년 어느 해와도 같지 않게(1월 제외) 새로 배치한 계획.
const KNOWN_PLANS = {
  2025: {
    topics: { 1: ["운영규정", "종사자윤리지침"], 2: ["성폭력예방"], 3: ["응급상황대응"], 4: ["감염예방"], 5: ["치매예방"],
      6: ["욕창예방"], 7: ["낙상예방"], 8: ["노인인권보호"], 9: ["근골격계질환예방"], 10: ["개인정보보호"],
      11: ["운영규정"], 12: ["직원인권침해대응"] },
    kohi: [3, 12], portal: [8, 12], bosu: 11,
  },
  2026: {
    topics: { 1: ["운영규정", "종사자윤리지침", "연말정산서류안내"], 2: ["낙상예방", "아동학대신고의무자교육"],
      3: ["개인정보보호", "개인정보보호교육"], 4: ["치매예방", "퇴직연금가입자교육"],
      5: ["근골격계질환예방", "장애인인식개선교육"], 6: ["직원인권침해대응", "직장내괴롭힘예방교육"],
      7: ["운영규정", "건강검진안내"], 8: ["욕창예방", "태그전송률안내"], 9: ["성폭력예방", "직장내성희롱예방교육"],
      10: ["노인인권보호", "근무시간4대보험안내"], 11: ["감염예방", "방한용품명절선물안내"],
      12: ["응급상황대응", "응급처치교육"] },
    kohi: [2, 11], portal: [5, 11], bosu: 9,
  },
};
const ROT_KEYS = ["성폭력예방", "응급상황대응", "감염예방", "치매예방", "욕창예방", "낙상예방",
  "노인인권보호", "근골격계질환예방", "개인정보보호", "직원인권침해대응"];
const OPS2_CYCLE = [11, 7, 9, 5, 12];
const BOSU_CYCLE = [9, 10, 11];

function cloneConfig(c) { return JSON.parse(JSON.stringify(c)); }
function topicLabel(key) { if (isCustomKey(key)) return customText(key); const t = PLAN_TOPICS.find((x) => x.key === key); return t ? t.label : key; }

function nameToKey(name) {
  const c = String(name || "").replace(/[\s()（）]/g, "");
  for (const p of PLAN_KEY_PATTERNS) if (c.indexOf(p[0]) !== -1) return p[1];
  return null;
}

// 둘째·셋째 주제: 과거 계획서(2020~2024)와 일지에서 한 달에 지침 하나만 한 것이 아니라
// 지침 + 법정의무교육(집합) 또는 행정·제도 안내를 함께 했다. 자동 구성도 그렇게 배치한다.
const SECOND_PAIRS = [   // 같은 달에 짝으로 묶는 것 (2020·2021년 계획서의 짝짓기)
  ["응급상황대응", "응급처치교육"], ["성폭력예방", "직장내성희롱예방교육"],
  ["개인정보보호", "개인정보보호교육"], ["직원인권침해대응", "직장내괴롭힘예방교육"],
];
const SECOND_POOL = ["아동학대신고의무자교육", "퇴직연금가입자교육", "장애인인식개선교육", "건강검진안내",
  "태그전송률안내", "근무시간4대보험안내", "장기근속장려금안내", "긴급복지지원신고의무자교육", "장애인학대신고의무자교육"];

function primaryOf(arr) { return (arr || []).filter((k) => kindOf(k) === "guide"); }
function secondsOf(arr) { return (arr || []).filter((k) => kindOf(k) !== "guide"); }
function monthOfKey(topics, key) { for (let m = 1; m <= 12; m++) if ((topics[m] || []).indexOf(key) !== -1) return m; return null; }

/** 지침만 배치된 topics 에 둘째·셋째 주제를 채운다. base(전년도 계획)와 같은 달에 같은 둘째 주제가 오지 않게 회전한다. */
function addSecondTopics(topics, base) {
  const put = (m, k) => { if (topics[m].indexOf(k) === -1) topics[m].push(k); };
  put(1, "연말정산서류안내");                                   // 1월: 연말정산·서류 제출 안내
  for (const pr of SECOND_PAIRS) { const m = monthOfKey(topics, pr[0]); if (m) put(m, pr[1]); }
  put(11, "방한용품명절선물안내");                              // 11월: 방한용품·명절선물 지급 안내
  const need = [];
  for (let m = 2; m <= 12; m++) if (secondsOf(topics[m]).length === 0) need.push(m);
  let best = null;
  for (let sh = 0; sh < SECOND_POOL.length; sh++) {
    const pool = SECOND_POOL.slice(sh).concat(SECOND_POOL.slice(0, sh));
    const trial = {};
    need.forEach((m, i) => { trial[m] = pool[i % pool.length]; });
    let clash = 0;
    need.forEach((m) => { if (base && secondsOf(base.topics[m]).indexOf(trial[m]) !== -1) clash++; });
    if (!best || clash < best.clash) best = { trial: trial, clash: clash };
    if (clash === 0) break;
  }
  need.forEach((m) => put(m, best.trial[m]));
  return topics;
}

/** 전년도 배치와 모든 달(1월 제외)의 지침이 달라지도록 새 연도 계획을 구성한다. prev 가 없으면 내장 배치를 기준으로 한다.
 *  각 달에 지침 하나만이 아니라 둘째·셋째 주제(법정의무교육 집합·행정 안내)도 함께 배치한다. */
function composeConfig(year, prev) {
  if (KNOWN_PLANS[year]) return cloneConfig(KNOWN_PLANS[year]);
  if (year < 2025) return cloneConfig(KNOWN_PLANS[2025]);
  const base = prev || (year - 1 >= 2025 ? composeConfig(year - 1, null) : KNOWN_PLANS[2025]);
  const monthOf = {}, ops = [];
  for (let m = 1; m <= 12; m++) {
    for (const k of primaryOf(base.topics[m])) {
      if (k === "운영규정") ops.push(m);
      else if (k !== "종사자윤리지침") monthOf[k] = m;
    }
  }
  const prevOrder = ROT_KEYS.filter((k) => monthOf[k]).sort((a, b) => monthOf[a] - monthOf[b]);
  const prevOps2 = ops.length > 1 ? ops[ops.length - 1] : 7;
  const ops2 = OPS2_CYCLE[(Math.max(0, OPS2_CYCLE.indexOf(prevOps2)) + 1) % OPS2_CYCLE.length];
  const slots = [];
  for (let m = 2; m <= 12; m++) if (m !== ops2) slots.push(m);
  let chosen = null;
  for (const sh of [3, 4, 5, 6, 7, 8, 9, 1, 2]) {
    if (sh >= prevOrder.length) continue;
    const order = prevOrder.slice(sh).concat(prevOrder.slice(0, sh));
    const topics = { 1: ["운영규정", "종사자윤리지침"] };
    for (let m = 2; m <= 12; m++) topics[m] = [];
    topics[ops2] = ["운영규정"];
    slots.forEach((m, i) => { if (order[i]) topics[m] = [order[i]]; });
    let clash = 0;
    for (let m = 2; m <= 12; m++) if (JSON.stringify(topics[m]) === JSON.stringify(primaryOf(base.topics[m]))) clash++;
    if (!chosen) chosen = topics;
    if (clash === 0) { chosen = topics; break; }
  }
  addSecondTopics(chosen, base);
  const start = base.kohi && base.kohi[0] === 2 ? 3 : 2;
  const bi = BOSU_CYCLE.indexOf(base.bosu);
  return { topics: chosen, kohi: [start, 11], portal: [start + 3, 11], bosu: BOSU_CYCLE[(bi + 1) % BOSU_CYCLE.length] };
}

/** a 와 b 의 월별 주제가 다른 달 수 / 같은 달 목록 (비교 기준 b 가 없으면 null) */
function configDiff(a, b) {
  if (!b) return null;
  const same = [];
  for (let m = 1; m <= 12; m++) {
    if (JSON.stringify(a.topics[m] || []) === JSON.stringify(b.topics[m] || [])) same.push(m);
  }
  return { changed: 12 - same.length, same: same };
}

function monthRange(r) { const o = []; for (let m = r[0]; m <= r[1]; m++) o.push(m); return o; }
function flags(list) { const f = new Array(12).fill(false); for (const m of list) if (m >= 1 && m <= 12) f[m - 1] = true; return f; }

/** config -> 연간계획서 표와 같은 월별 항목(items) */
function configToItems(config) {
  const all = []; for (let m = 1; m <= 12; m++) all.push(m);
  const items = [];
  const NOTE_IN = "집합교육(자체교육)", NOTE_ON = "수시(인터넷)";
  items.push({ topic: "신규직원교육", months: flags(all), note: "수시" });
  const ops = [], byKey = {};
  for (let m = 1; m <= 12; m++) for (const k of (config.topics[m] || [])) {
    if (k === "운영규정") ops.push(m); else (byKey[k] = byKey[k] || []).push(m);
  }
  items.push({ topic: "운영규정", months: flags(ops), note: NOTE_IN });
  const row = (key) => { if (isCustomKey(key)) return customText(key); const t = PLAN_TOPICS.find((x) => x.key === key); return t ? t.item : key; };
  if (byKey["직원인권침해대응"]) items.push({ topic: row("직원인권침해대응"), months: flags(byKey["직원인권침해대응"]), note: NOTE_IN });
  const guide = Object.keys(byKey).filter((k) => k !== "직원인권침해대응")
    .sort((a, b) => Math.min.apply(null, byKey[a]) - Math.min.apply(null, byKey[b]));
  for (const k of guide) items.push(Object.assign({ topic: row(k), months: flags(byKey[k]), note: NOTE_IN }, isCustomKey(k) ? { custom: true } : {}));
  const kr = monthRange(config.kohi), pr = monthRange(config.portal);
  for (const c of KOHI_COURSES) items.push({ topic: c, months: flags(kr), note: NOTE_ON });
  for (const c of PORTAL_COURSES) items.push({ topic: c, months: flags(pr), note: NOTE_ON });
  items.push({ topic: "자살예방교육", months: flags(kr), note: NOTE_ON });
  items.push({ topic: "보수교육", months: flags([config.bosu]), note: "집합교육(외부교육)" });
  return items;
}

/** items(가져온 계획서 포함) -> config. 알 수 없는 주제 이름은 이름 그대로 둔다. */
function itemsToConfig(items) {
  const cfg = { topics: {}, kohi: [3, 12], portal: [8, 12], bosu: 11 };
  for (let m = 1; m <= 12; m++) cfg.topics[m] = [];
  const km = new Set(), pm = new Set();
  let bosuSet = false;
  for (const it of items || []) {
    const compact = String(it.topic || "").replace(/\s+/g, "");
    const note = it.note || "";
    const months = (it.months || []).map((b, i) => (b ? i + 1 : 0)).filter(Boolean);
    if (/신규직원교육/.test(compact)) continue;
    if (/인터넷/.test(note)) { for (const m of months) (/장애인학대|퇴직연금|아동학대/.test(compact) ? pm : km).add(m); continue; }
    if (/보수교육/.test(compact)) { if (months.length) { cfg.bosu = months[0]; bosuSet = true; } continue; }
    if (months.length > 3) continue;
    const key = it.custom ? CUSTOM_PREFIX + String(it.topic || "").trim() : (nameToKey(compact) || it.topic);
    for (const m of months) cfg.topics[m].push(key);
  }
  const rng = (s, d) => (s.size ? [Math.min.apply(null, [...s]), Math.max.apply(null, [...s])] : d);
  cfg.kohi = rng(km, cfg.kohi);
  cfg.portal = rng(pm, cfg.portal);
  if (!bosuSet) cfg.bosu = 11;
  return cfg;
}

/** 해당 연도 계획: items 가 있는 계획 중 가장 최근에 등록·저장한 것 */
function pickPlan(plans, year) {
  const list = (plans || []).filter((p) => p.year === year && p.items && p.items.length);
  list.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return list[0] || null;
}

async function loadAndParsePlan(filePath) {
  const xml = await readFile(filePath, "utf8");
  const items = parsePlanItems(xml);
  const year = guessPlanYear(filePath, xml);
  return { year, items };
}

module.exports = {
  parsePlanItems, summarizePlanItems, getMonthlyTopic, getMonthPlan, guessPlanYear, loadAndParsePlan,
  readDirectGrid, isCustomKey, customText, CUSTOM_PREFIX, PLAN_TOPICS, KNOWN_PLANS, composeConfig, configDiff, configToItems, itemsToConfig, pickPlan, topicLabel, nameToKey,
  KOHI_COURSES, PORTAL_COURSES, addSecondTopics, primaryOf, secondsOf, kindOf, PLAN_KIND_LABEL,
};
