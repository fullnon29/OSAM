// 과거 노사협의회 회의록·운영위원회 회의록(.hwp)을 찾아 구조화된
// 레코드로 읽어온다. orgRecords.js(직원회의·직원교육)와 같은 방식이다.

const path = require("node:path");
const fs = require("node:fs/promises");
const { extractHwpText } = require("./hwp.js");

function splitLines(text) {
  return String(text || "").split("\n").map((s) => s.trim()).filter(Boolean);
}

function mergeLabelLines(lines, rules) {
  const out = [];
  outer: for (let i = 0; i < lines.length; i++) {
    for (const rule of rules) {
      const seq = rule.match;
      if (lines.slice(i, i + seq.length).every((l, j) => l === seq[j])) {
        out.push(rule.as);
        i += seq.length - 1;
        continue outer;
      }
    }
    out.push(lines[i]);
  }
  return out;
}

function extractSections(lines, startLabel, labels) {
  const from = lines.indexOf(startLabel);
  if (from === -1) return null;
  const block = lines.slice(from);
  const record = {};
  for (const l of labels) record[l] = "";
  let current = null;
  for (const line of block) {
    if (/^\[[^\]]*\]$/.test(line)) continue;
    if (labels.includes(line)) { current = line; continue; }
    if (current) record[current] = record[current] ? record[current] + "\n" + line : line;
  }
  return record;
}

const DATE_RE = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/;
function parseDate(text) {
  const m = DATE_RE.exec(text || "");
  return m ? { y: Number(m[1]), m: Number(m[2]) } : null;
}
function guessYearMonthFromFilename(name) {
  const m = /(\d{2,4})[.\-](\d{1,2})[.\-]\d{1,2}/.exec(name || "");
  if (!m) return null;
  let y = Number(m[1]);
  if (y < 100) y += 2000;
  return { y, m: Number(m[2]) };
}
function quarterOfMonth(m) {
  return Math.floor((m - 1) / 3) + 1;
}
function halfOfMonth(m) {
  return m <= 6 ? 1 : 2;
}

/* ── 노사협의회 ─────────────────────────────────────────────── */

const LABOR_LABELS = ["회의일시", "회의장소", "협의사항", "보고사항", "의결사항",
  "의결된 사항 및 그 이행에 관한 사항", "그 밖의 참고사항 및 전분기 의결된 사항의 이행 상황", "참석위원"];

function parseLaborText(fullText, filename) {
  const lines = splitLines(fullText);
  const rec = extractSections(lines, "회의일시", LABOR_LABELS);
  if (!rec) return null;
  const content = [rec["협의사항"], rec["보고사항"], rec["의결사항"]].filter(Boolean).join("\n\n").trim();
  if (!content) return null;
  const date = parseDate(rec["회의일시"]) || guessYearMonthFromFilename(filename);
  if (!date) return null;
  return {
    year: date.y,
    quarter: quarterOfMonth(date.m),
    dateText: rec["회의일시"].trim(),
    location: rec["회의장소"].trim(),
    agenda: rec["협의사항"].trim(),
    report: rec["보고사항"].trim(),
    resolution: rec["의결사항"].trim(),
    followUp: [rec["의결된 사항 및 그 이행에 관한 사항"], rec["그 밖의 참고사항 및 전분기 의결된 사항의 이행 상황"]]
      .filter(Boolean).join("\n").trim(),
    content: content,
  };
}

/* ── 운영위원회 ─────────────────────────────────────────────── */

const STEERING_LABELS = ["회의일시", "회의장소", "회의안건및회의내용", "회의결과", "참석자확인"];
const STEERING_MERGE_RULES = [
  { match: ["회의안건", "및", "회의내용"], as: "회의안건및회의내용" },
  { match: ["회의결과", "(중요결정사항)"], as: "회의결과" },
];

function parseSteeringText(fullText, filename) {
  const lines = mergeLabelLines(splitLines(fullText), STEERING_MERGE_RULES);
  const rec = extractSections(lines, "회의일시", STEERING_LABELS);
  if (!rec) return null;
  const content = [rec["회의안건및회의내용"], rec["회의결과"]].filter(Boolean).join("\n\n").trim();
  if (!content) return null;
  const date = parseDate(rec["회의일시"]) || guessYearMonthFromFilename(filename);
  if (!date) return null;
  return {
    year: date.y,
    half: halfOfMonth(date.m),
    dateText: rec["회의일시"].trim(),
    location: rec["회의장소"].trim(),
    agenda: rec["회의안건및회의내용"].trim(),
    result: rec["회의결과"].trim(),
    content: content,
  };
}

/* ── 폴더 스캔 ──────────────────────────────────────────────── */

async function walk(dir, out) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    return;
  }
  for (const ent of entries) {
    if (ent.name === "node_modules" || ent.name.startsWith("~$")) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) await walk(full, out);
    else if (ent.isFile() && ent.name.toLowerCase().endsWith(".hwp")) out.push(full);
  }
}

function classify(filename) {
  if (filename.indexOf("양식") !== -1) return null; // 빈 양식 파일은 실제 기록이 아니므로 제외
  if (filename.indexOf("노사협의회") !== -1) return "labor";
  if (filename.indexOf("운영위원회") !== -1) return "steering";
  return null;
}

/** rootDir 아래 모든 .hwp 를 찾아 노사협의회록/운영위원회록으로 분류·파싱한다. */
async function scanCouncilLegacy(rootDir, onProgress) {
  const files = [];
  await walk(rootDir, files);
  const labor = [], steering = [];
  for (let i = 0; i < files.length; i++) {
    const full = files[i];
    const base = path.basename(full);
    const kind = classify(base);
    if (kind) {
      try {
        const text = extractHwpText(await fs.readFile(full));
        if (kind === "labor") {
          const rec = parseLaborText(text, base);
          if (rec) labor.push(Object.assign(rec, { sourceFile: full }));
        } else if (kind === "steering") {
          const rec = parseSteeringText(text, base);
          if (rec) steering.push(Object.assign(rec, { sourceFile: full }));
        }
      } catch (e) {
        // 읽기 실패한 문서는 건너뜀
      }
    }
    if (onProgress) onProgress(i + 1, files.length);
  }
  return { labor, steering };
}

module.exports = { scanCouncilLegacy, parseLaborText, parseSteeringText };
