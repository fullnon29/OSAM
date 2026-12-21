// 사례회의(비정기, 연 1~4회) 과거 .hwp 기록을 훑어서 읽어들인다.
//
// 실제 사례회의록은 특정 수급자(어르신) 개인의 건강 상태·문제 상황·가족
// 여건 등 민감한 개인정보를 다룬다. 이 파일은 "가져오기(과거 기록 보관)"
// 용도로만 원문을 그대로 저장하며, 이 정보를 바탕으로 새 초안을 지어내지
// 않는다(초안 생성은 caseDraftEngine.js에서 전부 빈칸 처리).
const path = require("path");
const fs = require("fs");
const { extractHwpText } = require("./hwp.js");

function splitLines(text) {
  return String(text || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

function isCaseMeetingFile(filename) {
  if (filename.indexOf("사례회의") === -1) return false;
  if (!/\.(hwp|hml)$/i.test(filename)) return false;
  const exclude = ["참석자", "출석부", "사진", "명단", "욕구사정", "양식", "서식"];
  return !exclude.some((k) => filename.indexOf(k) !== -1);
}

function findIndexFrom(lines, label, from) {
  for (let i = Math.max(from, 0); i < lines.length; i++) {
    if (lines[i] === label) return i;
  }
  return -1;
}

// "회의결과" 항목은 원본 표 안에서 줄바꿈 때문에 "회의결과"/"및"/"조치사항"
// 세 줄로 쪼개져 나오는 경우가 많다. 라벨 전체를 건너뛴 다음 줄 인덱스를 구한다.
function skipResultLabel(lines, idx) {
  let i = idx + 1;
  while (i < lines.length && (lines[i] === "및" || lines[i] === "조치사항" || lines[i] === "회의결과")) i++;
  return i;
}

function extractCaseFields(text) {
  const lines = splitLines(text);
  const titleLine = lines[0] || "";

  const dtIdx = findIndexFrom(lines, "회의일시", 0);
  if (dtIdx === -1) return null;
  const dateText = lines[dtIdx + 1] || "";

  const locIdx = findIndexFrom(lines, "회의장소", dtIdx);
  const location = locIdx !== -1 ? lines[locIdx + 1] || "" : "";

  let leaderIdx = findIndexFrom(lines, "진행(사회)자", locIdx);
  if (leaderIdx === -1) leaderIdx = findIndexFrom(lines, "진행자", locIdx);
  const leader = leaderIdx !== -1 ? lines[leaderIdx + 1] || "" : "";

  const afterLeader = leaderIdx !== -1 ? leaderIdx + 2 : Math.max(locIdx, dtIdx) + 1;
  const caseIdx = findIndexFrom(lines, "사례선정", afterLeader);
  const contentIdx = findIndexFrom(lines, "회의내용", caseIdx === -1 ? afterLeader : caseIdx);
  const resultIdx = findIndexFrom(lines, "회의결과", contentIdx === -1 ? afterLeader : contentIdx);
  const attachIdx = findIndexFrom(lines, "붙임", resultIdx === -1 ? (contentIdx === -1 ? afterLeader : contentIdx) : resultIdx);

  const caseBlockEnd = contentIdx !== -1 ? contentIdx : (resultIdx !== -1 ? resultIdx : (attachIdx !== -1 ? attachIdx : lines.length));
  const caseBlock = caseIdx !== -1 ? lines.slice(caseIdx + 1, caseBlockEnd) : [];

  let beneficiary = "";
  let reason = "";
  for (const l of caseBlock) {
    const m1 = /수급자\s*[:：]\s*(.+)/.exec(l);
    if (m1) beneficiary = m1[1].trim();
    const m2 = /선정\s*사유\s*[:：]\s*(.+)/.exec(l);
    if (m2) reason = m2[1].trim();
  }

  const contentEnd = resultIdx !== -1 ? resultIdx : (attachIdx !== -1 ? attachIdx : lines.length);
  const content = contentIdx !== -1 ? lines.slice(contentIdx + 1, contentEnd).join("\n") : "";

  const resultStart = resultIdx !== -1 ? skipResultLabel(lines, resultIdx) : -1;
  const resultEnd = attachIdx !== -1 ? attachIdx : lines.length;
  const result = resultStart !== -1 ? lines.slice(resultStart, resultEnd).join("\n") : "";

  // 문서 제목에서 연도와 시기(분기/상반기/하반기) 표기를 함께 뽑는다.
  // (파일/폴더명은 "2018 사례회의"처럼 실제 회차와 어긋나는 경우가 있어 신뢰하지 않는다.)
  const yearMatch = /(\d{4})\s*년/.exec(titleLine) || /(\d{4})\s*년/.exec(dateText);
  const year = yearMatch ? Number(yearMatch[1]) : null;
  let period = "";
  if (/1\s*분기/.test(titleLine)) period = "1분기";
  else if (/2\s*분기/.test(titleLine)) period = "2분기";
  else if (/3\s*분기/.test(titleLine)) period = "3분기";
  else if (/4\s*분기/.test(titleLine)) period = "4분기";
  else if (/상반기/.test(titleLine)) period = "상반기";
  else if (/하반기/.test(titleLine)) period = "하반기";

  if (!year) return null;

  return { year, period, dateText, location, leader, beneficiary, reason, content, result };
}

async function walk(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return;
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) await walk(full, out);
    else if (isCaseMeetingFile(ent.name)) out.push(full);
  }
}

async function scanCaseLegacy(rootDir, onProgress) {
  const files = [];
  await walk(rootDir, files);
  const results = [];
  let done = 0;
  for (const f of files) {
    try {
      const buf = fs.readFileSync(f);
      const text = extractHwpText(buf);
      const fields = extractCaseFields(text);
      if (fields) results.push(Object.assign({ sourceFile: f, rawText: text }, fields));
    } catch (e) {
      // 파일 하나가 깨져 있어도 나머지는 계속 읽는다.
    }
    done++;
    if (onProgress) onProgress(done, files.length);
  }
  return results;
}

module.exports = { scanCaseLegacy, extractCaseFields, isCaseMeetingFile };
