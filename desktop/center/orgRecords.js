// 과거 직원회의록·직원교육일지·연간 교육계획서(.hwp)를 찾아 구조화된 레코드로 읽어온다.
// records.js(개인별 상담일지)와 달리 이 문서들은 센터 전체 기준 월례 문서다.

const path = require("node:path");
const fs = require("node:fs/promises");
const { extractHwpText } = require("./hwp.js");

function splitLines(text) {
  return String(text || "").split("\n").map((s) => s.trim()).filter(Boolean);
}

/** 라벨이 여러 줄로 쪼개져 있는 경우(예: "결과 및" + "조치사항")를 한 줄짜리
 * 표준 라벨로 합친다. */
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

/** startLabel부터 끝까지를 라벨별 구간으로 나눈다. 페이지 머리말처럼 대괄호로만
 * 이루어진 줄(예: "[ 오샘재가복지센터 ]")은 잡음으로 보고 버린다. */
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

/* ── 직원회의록 ─────────────────────────────────────────────── */

const MEETING_LABELS = ["회의일시", "회의장소", "진행자", "회의안건", "문의사항",
  "회의내용", "결과및조치사항", "참석자", "대상인원", "참석인원", "붙임", "비고"];
const MEETING_MERGE_RULES = [
  { match: ["회의내용, 결과 및", "조치사항"], as: "회의내용" },
  { match: ["결과 및", "조치사항"], as: "결과및조치사항" },
];

function parseMeetingText(fullText, filename) {
  const lines = mergeLabelLines(splitLines(fullText), MEETING_MERGE_RULES);
  const rec = extractSections(lines, "회의일시", MEETING_LABELS);
  if (!rec) return null;
  const content = [rec["회의내용"], rec["결과및조치사항"]].filter(Boolean).join("\n\n").trim();
  if (!content) return null;
  const date = parseDate(rec["회의일시"]) || guessYearMonthFromFilename(filename);
  if (!date) return null;
  return {
    year: date.y,
    month: date.m,
    dateText: rec["회의일시"].trim(),
    location: rec["회의장소"].trim(),
    facilitator: rec["진행자"].trim(),
    agenda: rec["회의안건"].trim(),
    qna: rec["문의사항"].trim(),
    content: content,
    targetCount: Number((rec["대상인원"].match(/\d+/) || [])[0] || 0),
    attendCount: Number((rec["참석인원"].match(/\d+/) || [])[0] || 0),
    note: rec["비고"].trim(),
  };
}

/* ── 직원교육일지 ───────────────────────────────────────────── */

const TRAINING_LABELS = ["교육 일시", "교육 장소", "강사", "교육내용및교육방법", "교육결과및총평", "붙임", "비고"];
const TRAINING_MERGE_RULES = [
  { match: ["교육내용", "및", "교육방법"], as: "교육내용및교육방법" },
  { match: ["교육결과", "및", "총평"], as: "교육결과및총평" },
];

function parseTrainingText(fullText, filename) {
  const lines = mergeLabelLines(splitLines(fullText), TRAINING_MERGE_RULES);
  const rec = extractSections(lines, "교육 일시", TRAINING_LABELS);
  if (!rec) return null;
  const content = [rec["교육내용및교육방법"], rec["교육결과및총평"]].filter(Boolean).join("\n\n").trim();
  if (!content) return null;
  const date = parseDate(rec["교육 일시"]) || guessYearMonthFromFilename(filename);
  if (!date) return null;
  return {
    year: date.y,
    month: date.m,
    dateText: rec["교육 일시"].trim(),
    location: rec["교육 장소"].trim(),
    instructor: rec["강사"].trim(),
    content: content,
    note: rec["비고"].trim(),
  };
}

/* ── 연간 교육계획서 ────────────────────────────────────────── */

function parsePlanText(fullText, filename) {
  const m = /(\d{4})/.exec(filename || "") || /(\d{4})/.exec(fullText || "");
  if (!m) return null;
  const text = String(fullText || "").trim();
  if (!text) return null;
  return { year: Number(m[1]), rawText: text };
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
    // 연간 교육계획서는 .hml 이면 월별 배정표(items)까지 읽을 수 있으므로 함께 가져온다.
    else if (ent.isFile() && ent.name.toLowerCase().endsWith(".hml") && ent.name.indexOf("계획") !== -1) out.push(full);
  }
}

function classify(filename) {
  if (filename.indexOf("명단") !== -1) return null; // 참석자 명단 단독 파일은 제외
  if (filename.indexOf("계획") !== -1) return "plan";
  if (filename.indexOf("교육일지") !== -1) return "training";
  if (filename.indexOf("회의록") !== -1) return "meeting";
  return null;
}

/** rootDir 아래 모든 .hwp 를 찾아 직원회의록/직원교육일지/연간계획서로 분류·파싱한다. */
async function scanOrgLegacy(rootDir, onProgress) {
  const files = [];
  await walk(rootDir, files);
  const meetings = [], trainings = [], plans = [];
  for (let i = 0; i < files.length; i++) {
    const full = files[i];
    const base = path.basename(full);
    const kind = classify(base);
    if (kind) {
      try {
        if (/\.hml$/i.test(full)) {
          // .hml 연간계획서: 월별 배정표(items)를 읽어 교육일지 초안의 기준으로 쓸 수 있게 한다.
          const orgPlan = require("./orgPlan.js");
          const xml = await fs.readFile(full, "utf8");
          const items = orgPlan.parsePlanItems(xml);
          if (items.length) {
            plans.push({ year: orgPlan.guessPlanYear(full, xml), rawText: orgPlan.summarizePlanItems(items), items: items, sourceFile: full });
          }
          if (onProgress) onProgress(i + 1, files.length);
          continue;
        }
        const text = extractHwpText(await fs.readFile(full));
        if (kind === "meeting") {
          const rec = parseMeetingText(text, base);
          if (rec) meetings.push(Object.assign(rec, { sourceFile: full }));
        } else if (kind === "training") {
          const rec = parseTrainingText(text, base);
          if (rec) trainings.push(Object.assign(rec, { sourceFile: full }));
        } else if (kind === "plan") {
          const rec = parsePlanText(text, base);
          if (rec) plans.push(Object.assign(rec, { sourceFile: full }));
        }
      } catch (e) {
        // 읽기 실패한 문서는 건너뜀
      }
    }
    if (onProgress) onProgress(i + 1, files.length);
  }
  return { meetings, trainings, plans };
}

module.exports = { scanOrgLegacy, parseMeetingText, parseTrainingText, parsePlanText, guessYearMonthFromFilename };
