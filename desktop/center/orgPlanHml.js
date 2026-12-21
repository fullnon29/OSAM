// 연간 교육계획서(.hml) 만들기. 센터가 이미 쓰는 연간계획서 양식(template-plan.hml)의 글자와
// 월별 계획표만 바꿔, 한글에서 기존 계획서와 똑같은 모양으로 열리게 한다. 문서 구조는 건드리지 않는다.
// 계획서 내용(월별 주제, 온라인 수강기간, 보수교육 월)은 저장된 계획 config 에서 온다.
const { readFile } = require("node:fs/promises");
const H = require("./orgHml.js");
const P = require("./orgPlan.js");

const PLAN_INTRO = [
  "오샘재가복지센터(이하 기관)는 종사자의 직무능력과 전문성을 높이고 안정적인 서비스 제공과 사업운영을 위해, 다음과 같이 직원교육을 연간 계획에 따라 체계적으로 실시한다.",
  "오샘재가복지센터(이하 기관)는 서비스의 질을 높이고 종사자의 직무역량을 강화하기 위해, 다음과 같이 직원교육을 정기적으로 계획하여 실시한다.",
];
const PLAN_SPECIAL = [
  "온라인교육을 적극 활용하여 연간계획을 수립하였으며, 요양보호사 보수교육(2년에 1회), 직원 인권침해 대응지침 교육, 자살예방교육을 함께 실시한다. {year}년 변경·신설 사항 : OOO",
  "{year}년에는 온라인교육 수강을 확대하고, 요양보호사 보수교육(2년에 1회)과 직원 인권침해 대응지침 교육, 자살예방교육을 연간 일정에 포함하였다. 올해 변경·신설 사항 : OOO",
];

function unesc(s) { return String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&"); }
const LEAF_P = /<P\b([^>]*)>((?:(?!<P\b|<\/P>)[\s\S])*?)<\/P>/g;
function paraRuns(inner) {
  const out = [], re = /<TEXT CharShape="(\d+)">\s*<CHAR>([\s\S]*?)<\/CHAR>\s*<\/TEXT>/g;
  let m; while ((m = re.exec(inner))) out.push({ cs: m[1], text: unesc(m[2]) });
  return out;
}

function makeRules(year, config, v) {
  const ops = [], byKey = {};
  for (let m = 1; m <= 12; m++) for (const k of (config.topics[m] || [])) {
    if (k === "운영규정") ops.push(m); else (byKey[k] = byKey[k] || []).push(m);
  }
  const hm = (byKey["직원인권침해대응"] || [""])[0];
  const guide = [], extra = [];
  for (let m = 1; m <= 12; m++) for (const k of (config.topics[m] || [])) {
    if (k === "운영규정" || k === "직원인권침해대응") continue;
    if (P.kindOf(k) === "guide") guide.push({ m: m, label: P.topicLabel(k) });
    else extra.push({ m: m, label: P.topicLabel(k) });
  }
  const guideText = guide.map((g) => g.m + "월 " + g.label).join(", ")
    + (extra.length ? " / 월별 추가 교육(집합): " + extra.map((g) => g.m + "월 " + g.label).join(", ") : "");
  const ka = config.kohi[0], kb = config.kohi[1], pa = config.portal[0], pb = config.portal[1], bosu = config.bosu;

  function rules(text, runs) {
    const t = text.trim();
    const lead = text.slice(0, text.length - text.replace(/^\s+/, "").length);
    const first = runs.length ? runs[0].cs : "0", last = runs.length ? runs[runs.length - 1].cs : "0";
    if (/^\d{4}\.\d{2}$/.test(t)) return [[year + ".OOO", first]];
    if (t.startsWith("오샘재가복지센터(이하 기관)는")) return [[lead + PLAN_INTRO[v], first]];
    if (t.startsWith("■ 특이사항")) return [["■ 특이사항 : ", runs[0].cs], [PLAN_SPECIAL[v].replace("{year}", String(year)), runs.length > 1 ? runs[1].cs : first]];
    if (t.startsWith("2) 운영규정 및 급여제공지침")) return [[lead + "2) 운영규정 및 급여제공지침(10개 항목), 법정의무교육(온라인 11개 과정, 자살예방교육 포함), 직원의 인권침해 대응지침교육, 요양보호사 보수교육을 실시한다.", first]];
    if (t.startsWith("② 내용- 인력관리 규정")) return [[text + " (실시월 : " + ops.map((m) => m + "월").join(", ") + ", 연 2회)", first]];
    if (t.startsWith("② 내용- 종사자윤리지침")) return [[lead + "② 내용- " + guideText, first]];
    if (t.startsWith("② 내용- 직원의 인권이 침해")) return [[text + " (실시월 : " + hm + "월)", first]];
    if (t.startsWith("③ 대상- 기관 종사자(요양보호사) 전체")) return [[text, runs[0].cs], [" " + year + "년 대상 : OOO년생(출생연도 홀수·짝수 기준), 실시월 " + bosu + "월, 교육기관 OOO", last]];
    if (t.startsWith("보수교육 면제자는")) return [[text + " (면제자 : OOO)", first]];
    if (t.startsWith(".2025년 노인인권")) return [[lead + ".노인인권 의무교육", last]];
    if (t.startsWith(".2025년 노인학대신고의무자")) return [[lead + ".노인학대신고의무자 교육", last]];
    if (t.startsWith(".2025년 직장 내 장애인")) return [[lead + ".직장 내 장애인 인식개선교육", last]];
    if (t.startsWith("(표창원")) return [[lead, last]];
    if (t === ".퇴직연금") return [[lead + ".퇴직연금 (경기도평생학습포털에서 수강)", last]];
    if (t.startsWith("(김정근") || t.startsWith("(이승국")) return [[lead + "(OOO)", last]];
    if (t.startsWith("★ 한국보건복지인력개발원")) return [[lead + "★ 한국보건복지인재원 (수강기간 " + ka + "월~" + kb + "월)", last]];
    if (t.startsWith("★ 경기도 평생학습포탈")) return [[lead + "★ 경기도평생학습포털 (수강기간 " + pa + "월~" + pb + "월)", last]];
    if (t.startsWith("★ 한국생명존중희망재단")) return [[lead + "★ 한국생명존중희망재단 (수강기간 " + ka + "월~" + kb + "월)", last]];
    if (t === ".자살예방교육") return { runs: [[text, first]], after: [[["            ※ " + year + "년 변경·신설 과정 : OOO", first]]] };
    if (t.startsWith("■") && t.indexOf("교육 실시 계획표") !== -1) return runs.map((r) => [r.text.replace(/20\d\d년/, year + "년"), r.cs]);
    if (text.indexOf("2025") !== -1) return runs.map((r) => [r.text.split("2025").join(String(year)), r.cs]);
    return null;
  }

  return { rules };
}

function normalizeRuleResult(res) {
  if (res === null || res === undefined) return null;
  if (Array.isArray(res)) return { runs: res, after: [] };
  return { runs: res.runs, after: res.after || [] };
}

/** templatePath(전년도 연간계획서 .hml)를 틀로 year 연도 계획서 XML 문자열을 만든다. */
async function buildPlanHml(templatePath, year, config, variant) {
  let xml = await readFile(templatePath, "utf8");
  const v = (variant === undefined || variant === null ? year : variant) % 2;
  const { rules } = makeRules(year, config, v);

  // 'OOO' 가 들어가는 조각에 쓰이는 글자모양만 빨간 복제본을 만든다
  const need = new Set();
  let m;
  const scan = new RegExp(LEAF_P.source, "g");
  while ((m = scan.exec(xml))) {
    const runs = paraRuns(m[2]);
    const r = normalizeRuleResult(rules(runs.map((x) => x.text).join(""), runs));
    if (!r) continue;
    for (const seg of r.runs.concat(...r.after)) if (String(seg[0]).indexOf("OOO") !== -1) need.add(String(seg[1]));
  }
  const redOf = {};
  for (const cs of [...need].sort((a, b) => a - b)) { const r = H.addRedCharShape(xml, cs); xml = r.xml; redOf[cs] = r.id; }

  const build = (attrs, segs) => "<P" + attrs + ">" + segs.map((sg) => H.runsXml(sg[0], sg[1], redOf[String(sg[1])])).join("") + "</P>";
  xml = xml.replace(new RegExp(LEAF_P.source, "g"), (all, attrs, inner) => {
    const runs = paraRuns(inner);
    const r = normalizeRuleResult(rules(runs.map((x) => x.text).join(""), runs));
    if (!r) return all;
    return build(attrs, r.runs) + r.after.map((a) => build(attrs, a)).join("");
  });

  // 월별 계획표: 템플릿의 행을 본보기로 복제해, 계획의 모든 교육(지침·둘째 주제·온라인·보수교육)을 한 행씩 만든다.
  const tables = H.extractTopLevelTables(xml);
  let best = null, bestCols = 0;
  for (const t of tables) {
    const cm = /<TABLE\b[^>]*\bColCount="(\d+)"/.exec(t.text);
    const cols = cm ? Number(cm[1]) : 0;
    if (t.text.indexOf("교육내용") !== -1 && cols > bestCols) { best = t; bestCols = cols; }
  }
  if (!best) throw new Error("양식에서 월별 계획표를 찾지 못했습니다.");
  let tx = best.text;
  const rowRe = /<ROW>[\s\S]*?<\/ROW>/g;
  const rows = tx.match(rowRe) || [];
  const first = tx.indexOf(rows[0]);
  const last = tx.lastIndexOf(rows[rows.length - 1]) + rows[rows.length - 1].length;
  const cellText = (row, col) => {
    const m = new RegExp('<CELL\\b[^>]*\\bColAddr="' + col + '"[^>]*>([\\s\\S]*?)</CELL>').exec(row);
    return m ? (m[1].match(/<CHAR>([\s\S]*?)<\/CHAR>/g) || []).map((c) => c.replace(/<\/?CHAR>/g, "")).join("").trim() : "";
  };
  const proto = {};   // 본보기 행: No 로 찾는다
  rows.forEach((r) => { const no = cellText(r, 0); if (/^\d+$/.test(no) && !proto[no]) proto[no] = r; });
  const protoNos = ["1", "2", "3", "4", "14", "25"];
  for (const k of protoNos) if (!proto[k]) throw new Error("양식의 본보기 행(No " + k + ")을 찾지 못했습니다.");
  const protoFor = (it) => {
    const topic = it.topic.replace(/\s+/g, "");
    if (/신규직원교육/.test(topic)) return proto["1"];
    if (topic === "운영규정") return proto["2"];
    if (/인권침해대응지침/.test(topic)) return proto["3"];
    if (/보수교육/.test(topic)) return proto["25"];
    if (/인터넷/.test(it.note)) return proto["14"];
    return proto["4"];
  };
  const items = P.configToItems(config);
  const built = [rows[0], rows[1]];
  items.forEach((it) => built.push(protoFor(it)));
  // RowAddr 를 0부터 차례로 다시 매기고, 행 수를 맞춘다
  const addrFix = (r, i) => r.replace(/RowAddr="\d+"/g, 'RowAddr="' + i + '"');
  let body = built.map((r, i) => addrFix(r, i)).join("");
  tx = tx.slice(0, first) + body + tx.slice(last);
  tx = tx.replace(/(<TABLE\b[^>]*\bRowCount=")\d+(")/, "$1" + built.length + "$2");

  // 글자 채우기: No, 교육내용, 월별 ●
  const monthCol = {};
  for (const row of P.readDirectGrid(tx)) for (const c of row) { const mm = /^(\d{1,2})\s*월$/.exec(c.text); if (mm) monthCol[c.col] = Number(mm[1]); }
  items.forEach((it, i) => {
    const rowAddr = i + 2;
    const isGuide = !it.custom && it.note.indexOf("집합교육(자체교육)") !== -1 && it.topic !== "운영규정" && !/인권침해대응지침/.test(it.topic)
      && P.nameToKey(it.topic) && P.kindOf(P.nameToKey(it.topic)) === "guide";
    tx = H.setCellText(tx, rowAddr, 0, String(i + 1));
    tx = H.setCellText(tx, rowAddr, 1, isGuide ? "(" + it.topic + ")" : it.topic);
    for (const col of Object.keys(monthCol)) tx = H.setCellText(tx, rowAddr, Number(col), it.months[monthCol[col] - 1] ? "●" : "");
  });
  return xml.slice(0, best.start) + tx + xml.slice(best.end);
}

module.exports = { buildPlanHml };
