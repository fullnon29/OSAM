// 폴더 안의 과거 상담일지(.hml, .hwp)를 전부 찾아 구조화된 레코드로 읽어온다.
// 파일 이름 규칙에 의존하지 않고, 실제로 상담일지 양식(상담대상자명·상담내용이
// 있는 문서)인지로 판단한다 — 사회복지사마다 파일명 붙이는 방식이 다 다르기 때문.

const path = require("node:path");
const fs = require("node:fs/promises");
const { parseHml } = require("./hml.js");
const { extractHwpText, parseConsultText } = require("./hwp.js");

async function walk(dir, excluded, out) {
  const resolved = path.resolve(dir);
  if (excluded.some((ex) => resolved === ex || resolved.startsWith(ex + path.sep))) return;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    return;
  }
  for (const ent of entries) {
    if (ent.name === "node_modules" || ent.name.startsWith("~$")) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      await walk(full, excluded, out);
    } else if (ent.isFile()) {
      const lower = ent.name.toLowerCase();
      // '초안' 이 들어간 파일은 이 도구가 예전에 만든 초안 산출물이지 실제
      // 상담기록이 아니므로 가져오기 대상에서 뺀다.
      if ((lower.endsWith(".hml") || lower.endsWith(".hwp")) && ent.name.indexOf("초안") === -1) {
        out.push(full);
      }
    }
  }
}

/** 이름 뒤에 붙는 '요양보호사'/'선생님'과 사람이 실수로 넣은 띄어쓰기를 없애
 * 기존 직원 명단과 비교할 수 있는 형태로 만든다. */
function normalizeName(raw) {
  let s = String(raw || "").replace(/\s+/g, "");
  s = s.replace(/(요양보호사|선생님)$/g, "");
  return s.trim();
}

/** '□ 조치 필요  ■ 조치 불필요' 형태의 원문에서 실제 체크된 쪽을 판단한다. */
function isActionNeeded(raw) {
  const m = /([□■☑✓✔])\s*조치\s*필요[\s\S]{0,10}?([□■☑✓✔])\s*조치\s*불필요/.exec(raw || "");
  if (m) return m[1] !== "□";
  return /[■☑✓✔]\s*조치\s*필요/.test(raw || "");
}

const QUARTER_MONTHS = { 1: [1, 3], 2: [4, 6], 3: [7, 9], 4: [10, 12] };
function quarterOfMonth(m) {
  for (const q of [1, 2, 3, 4]) if (m >= QUARTER_MONTHS[q][0] && m <= QUARTER_MONTHS[q][1]) return q;
  return 1;
}

/** 파일 경로에 'YYYY년 N분기' 처럼 적혀 있으면 그것을 우선 쓴다(문서 안 날짜가
 * 비어 있거나 신뢰하기 어려운 경우의 보조 수단). */
function guessFromPath(filePath) {
  const m = /(\d{4})\D{0,4}(\d)\s*분기/.exec(filePath);
  if (m) return { year: Number(m[1]), quarter: Number(m[2]) };
  return null;
}

async function parseOneFile(filePath) {
  let record = null;
  if (filePath.toLowerCase().endsWith(".hml")) {
    record = await parseHml(filePath);
  } else if (filePath.toLowerCase().endsWith(".hwp")) {
    try {
      const text = extractHwpText(await fs.readFile(filePath));
      record = parseConsultText(text);
    } catch (e) {
      return null;
    }
  }
  if (!record) return null;
  const name = normalizeName(record["상담대상자명"]);
  const content = (record["상담내용"] || "").trim();
  if (!name || !content) return null; // 상담일지 양식이 아닌 문서로 판단

  const fromPath = guessFromPath(filePath);
  const year = (record._date && record._date.y) || (fromPath && fromPath.year) || new Date().getFullYear();
  const quarter = record._date ? quarterOfMonth(record._date.m) : (fromPath ? fromPath.quarter : null);

  return {
    name,
    dob: (record["생년월일"] || "").trim(),
    author: (record["상담직원명"] || "").replace(/사회복지사$/, "").trim(),
    date: record._date ? record._date.y + "-" + String(record._date.m).padStart(2, "0") + "-" + String(record._date.d).padStart(2, "0") : "",
    method: /유선/.test(record["상담방법"] || "") && !/■\s*대면|☑\s*대면/.test(record["상담방법"] || "") ? "유선" : "대면",
    content: content,
    actionNeeded: isActionNeeded(record["조치필요여부"]),
    actionPlan: (record["조치내역"] || "").trim(),
    year: year,
    quarter: quarter || quarterOfMonth(new Date().getMonth() + 1),
    quarterGuessed: !record._date,
    sourcePath: filePath,
  };
}

/** rootDir 아래 모든 .hml/.hwp 를 찾아 파싱한다. onProgress(done,total,file) 콜백으로 진행상황을 알린다. */
async function scanLegacyRecords(rootDir, excludeDirs, onProgress) {
  const files = [];
  await walk(rootDir, (excludeDirs || []).map((d) => path.resolve(d)), files);
  const results = [];
  for (let i = 0; i < files.length; i++) {
    const rec = await parseOneFile(files[i]);
    if (rec) results.push(rec);
    if (onProgress) onProgress(i + 1, files.length, files[i], !!rec);
  }
  return results;
}

module.exports = { scanLegacyRecords, normalizeName, isActionNeeded };
