// 이지케어(ezcare) '직원 상담일지' .hml(HWPML) 파일을 읽고, 같은 양식으로
// 다음 분기 초안 파일을 만듭니다.
//
// 별도의 XML 라이브러리를 쓰지 않고, OSAM 데스크탑 앱의 xlsx.ts 와 같은
// 방식(정규식으로 필요한 부분만 집어내기)으로 다룹니다. HWPML 문서 하나에는
// 표(TABLE)가 2개 들어있는데, 첫 번째 표가 실제 작성 내용이고 두 번째 표는
// 다음 상담을 위해 비워둔 빈 양식입니다.

const { readFile, readdir } = require("node:fs/promises");
const path = require("node:path");

const LABELS = ["상담일시", "상담방법", "상담대상자명", "생년월일", "상담직원명",
  "상담내용", "조치필요여부", "조치일자", "조치내역", "첨부자료"];

/** '□ 대면 ■ 유선' 처럼 ■로 표시된(체크된) 항목의 이름을 찾는다. */
function checkedOption(raw, options) {
  if (!raw) return "";
  for (const opt of options) {
    if (raw.includes("■ " + opt) || raw.includes("■" + opt)) return opt;
  }
  return "";
}

function unescapeXml(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function escapeXml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function cellText(cellInner) {
  const chars = [];
  const re = /<CHAR>([\s\S]*?)<\/CHAR>/g;
  let m;
  while ((m = re.exec(cellInner))) chars.push(unescapeXml(m[1]));
  return chars.join("").trim();
}

/** 문서 안의 모든 <TABLE>...</TABLE> 블록을 순서대로 돌려준다. */
function extractTables(xml) {
  const tables = [];
  const re = /<TABLE\b[\s\S]*?<\/TABLE>/g;
  let m;
  while ((m = re.exec(xml))) tables.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  return tables;
}

/** 표 하나(xml 조각)를 행마다 [{col, text}] 배열로 편다. */
function tableToGrid(tableXml) {
  const grid = [];
  const rowRe = /<ROW\b[^>]*>([\s\S]*?)<\/ROW>/g;
  let rowMatch;
  while ((rowMatch = rowRe.exec(tableXml))) {
    const rowBody = rowMatch[1];
    const cellRe = /<CELL\b([^>]*)>([\s\S]*?)<\/CELL>/g;
    let cellMatch;
    const cells = [];
    while ((cellMatch = cellRe.exec(rowBody))) {
      const attrs = cellMatch[1];
      const colMatch = /\bColAddr="(\d+)"/.exec(attrs);
      const col = colMatch ? Number(colMatch[1]) : 0;
      cells.push({ col, text: cellText(cellMatch[2]) });
    }
    cells.sort((a, b) => a.col - b.col);
    grid.push(cells);
  }
  return grid;
}

/** 표 그리드에서 라벨 옆 값을 읽어 record 로 만든다 (파이썬 시제품 파서와 동일 규칙). */
function gridToRecord(grid) {
  const record = {};
  for (const label of LABELS) record[label] = "";

  let lastLabel = null;
  for (const cells of grid) {
    let matchedLabel = null;
    for (let i = 0; i < cells.length; i++) {
      const text = cells[i].text;
      if (LABELS.indexOf(text) !== -1) {
        let value = "";
        for (let j = i + 1; j < cells.length; j++) {
          if (cells[j].text && LABELS.indexOf(cells[j].text) === -1) { value = cells[j].text; break; }
        }
        if (value) record[text] = value;
        matchedLabel = text;
      }
    }
    if (matchedLabel) {
      lastLabel = matchedLabel;
    } else {
      const nonEmpty = cells.filter(function (c) { return c.text; });
      if (nonEmpty.length && lastLabel === "조치필요여부" && !record["조치내역"]) {
        record["조치내역"] = nonEmpty[0].text;
      }
    }
  }

  record["상담방법_선택"] = checkedOption(record["상담방법"], ["대면", "유선"]);
  record["조치필요여부_선택"] = checkedOption(record["조치필요여부"], ["조치 필요", "조치 불필요"]);
  return record;
}

const DATE_RE = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/;
function parseConsultDate(raw) {
  const m = DATE_RE.exec(raw || "");
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

const QUARTER_MONTHS = { 1: [1, 3], 2: [4, 6], 3: [7, 9], 4: [10, 12] };

/** record 의 상담일자가 해당 연도/분기 안에 드는지 본다. */
function recordInQuarter(record, year, quarter) {
  const d = record && record._date;
  if (!d || !d.y) return false;
  const range = QUARTER_MONTHS[quarter];
  return d.y === year && d.m >= range[0] && d.m <= range[1];
}

function findStaffName(record, filePath) {
  const name = (record["상담대상자명"] || "").trim();
  if (name) return name;
  const base = path.basename(filePath, path.extname(filePath));
  const m = /([가-힣]{2,4})\s*-\s*([가-힣]{2,4})/.exec(base);
  return m ? m[1] : null;
}

/** .hml 파일 하나를 읽어 (첫 번째 표 기준) record 를 돌려준다. 실패하면 null. */
async function parseHml(filePath) {
  let xml;
  try {
    xml = await readFile(filePath, "utf8");
  } catch (e) {
    return null;
  }
  const tables = extractTables(xml);
  if (!tables.length) return null;
  const grid = tableToGrid(tables[0].text);
  const record = gridToRecord(grid);
  record._path = filePath;
  record._date = parseConsultDate(record["상담일시"]);
  return record;
}

/** rootDir 아래를 재귀적으로 뒤져 '*상담일지*.hml' 을 모두 읽는다.
 * Map(요양보호사명 -> [record, ...]) (최근 상담일자 순 정렬) 을 돌려준다.
 * excludeDirs 에 속한 폴더(이 도구의 저장 폴더 등)는 뒤지지 않는다. */
async function loadAllRecords(rootDir, onFile, excludeDirs) {
  const byStaff = new Map();
  const files = [];
  const excluded = (excludeDirs || []).map((d) => path.resolve(d));

  async function walk(dir) {
    const resolved = path.resolve(dir);
    if (excluded.some((ex) => resolved === ex || resolved.startsWith(ex + path.sep))) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (e) {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (
        ent.isFile() &&
        ent.name.indexOf("상담일지") !== -1 &&
        ent.name.toLowerCase().endsWith(".hml") &&
        ent.name.indexOf("초안") === -1 // 이 도구가 만든 초안 파일은 실제 상담기록이 아니므로 제외
      ) {
        files.push(full);
      }
    }
  }
  await walk(rootDir);

  for (const filePath of files) {
    const record = await parseHml(filePath);
    if (!record) continue;
    const name = findStaffName(record, filePath);
    if (!name) continue;
    if (!byStaff.has(name)) byStaff.set(name, []);
    byStaff.get(name).push(record);
    if (onFile) onFile(filePath, name);
  }

  for (const entry of byStaff) {
    const list = entry[1];
    list.sort(function (a, b) {
      const av = a._date ? a._date.y * 10000 + a._date.m * 100 + a._date.d : 0;
      const bv = b._date ? b._date.y * 10000 + b._date.m * 100 + b._date.d : 0;
      return bv - av;
    });
  }
  return byStaff;
}

/* ---- 초안(.hml) 만들기 ---- */

// HWP 의 글자색(TextColor)은 Windows COLORREF 형식(0x00BBGGRR)의 10진수다.
// 순수 빨강(RGB 255,0,0) -> 0x000000FF -> 255.
const RED_TEXT_COLOR = 255;

function findCellRange(tableXml, row, col) {
  const re = new RegExp(
    "<CELL(?=[^>]*\\bRowAddr=\"" + row + "\")(?=[^>]*\\bColAddr=\"" + col + "\")[^>]*>([\\s\\S]*?)</CELL>"
  );
  const m = re.exec(tableXml);
  if (!m) return null;
  return { full: m[0], inner: m[1], index: m.index, length: m[0].length };
}

/** 표 안의 특정 칸(row,col) 값을, 글자모양은 그대로 두고 글자만 바꾼다. */
function setPlainCellText(tableXml, row, col, text) {
  const cell = findCellRange(tableXml, row, col);
  if (!cell) return tableXml;
  const newInner = cell.inner.replace(
    /(<PARALIST\b[^>]*>[\s\S]*?<P\b[^>]*><TEXT\b[^>]*><CHAR>)([\s\S]*?)(<\/CHAR>)/,
    function (m0, pre, oldText, post) { return pre + escapeXml(text) + post; }
  );
  return tableXml.slice(0, cell.index) + cell.full.replace(cell.inner, newInner) + tableXml.slice(cell.index + cell.length);
}

/** 상담내용/조치내역처럼, [이전 분기 참고](빨강)+[초안](검정) 두 문단으로 바꾼다. */
function setTwoToneCellText(tableXml, row, col, refText, draftText, blackCharShapeId, redCharShapeId) {
  const cell = findCellRange(tableXml, row, col);
  if (!cell) return tableXml;

  const pOpenMatch = /<P\b[^>]*>/.exec(cell.inner);
  const pOpen = pOpenMatch ? pOpenMatch[0] : '<P ParaShape="13" Style="0">';

  // HWPML 은 <CHAR> 안의 줄바꿈 문자를 그냥 무시하므로, 여러 줄(\n)은 각각
  // 별도의 <P> 문단으로 나눠야 실제로 줄이 바뀐다.
  function toParagraphs(text, charShapeId) {
    return String(text)
      .split("\n")
      .map(function (line) {
        return pOpen + '<TEXT CharShape="' + charShapeId + '"><CHAR>' + escapeXml(line) + "</CHAR></TEXT></P>";
      })
      .join("");
  }

  const paragraphs = [];
  if (refText) {
    paragraphs.push(toParagraphs("[이전 분기 참고] " + refText, redCharShapeId));
  }
  paragraphs.push(toParagraphs(draftText, blackCharShapeId));

  const newInner = cell.inner.replace(
    /<PARALIST\b([^>]*)>[\s\S]*?<\/PARALIST>/,
    function (m0, attrs) { return "<PARALIST" + attrs + ">" + paragraphs.join("") + "</PARALIST>"; }
  );
  return tableXml.slice(0, cell.index) + cell.full.replace(cell.inner, newInner) + tableXml.slice(cell.index + cell.length);
}

/** CHARSHAPELIST 에 빨간 글자모양을 하나 추가하고, 그 Id 를 돌려준다.
 * baseId 글자모양(보통 본문에 쓰는 것)을 복제해 TextColor 만 바꾼다. */
function ensureRedCharShape(xml, baseId) {
  const listRe = /<CHARSHAPELIST Count="(\d+)">([\s\S]*?)<\/CHARSHAPELIST>/;
  const listMatch = listRe.exec(xml);
  if (!listMatch) return { xml: xml, redId: baseId };

  const count = Number(listMatch[1]);
  const body = listMatch[2];

  // CHARSHAPE 는 자식 태그(FONTID 등)를 가진 여는/닫는 태그 쌍이다(자체닫힘 아님).
  const baseRe = new RegExp('<CHARSHAPE\\b(?=[^>]*\\bId="' + baseId + '")[^>]*>[\\s\\S]*?</CHARSHAPE>');
  const baseMatch = baseRe.exec(body);
  if (!baseMatch) return { xml: xml, redId: baseId };
  const baseTag = baseMatch[0];

  const newId = count; // Id 는 0부터 세므로, 다음 번호 = 현재 개수
  const openTagRe = /^<CHARSHAPE\b[^>]*>/;
  const newTag = baseTag.replace(openTagRe, function (openTag) {
    return openTag
      .replace(/\bId="\d+"/, 'Id="' + newId + '"')
      .replace(/\bTextColor="\d+"/, 'TextColor="' + RED_TEXT_COLOR + '"');
  });

  const newXml = xml.replace(listRe, '<CHARSHAPELIST Count="' + (count + 1) + '">' + body + newTag + "</CHARSHAPELIST>");
  return { xml: newXml, redId: newId };
}

/**
 * templatePath(기존 상담일지 .hml 하나)를 바탕으로, target 정보로 채운
 * 새 초안 .hml 문서 문자열을 만든다.
 *
 * target: { name, dob, author }
 * prev:   이전 분기 record 또는 null
 * draft:  { content, action } - 이번 분기 초안 문구(검정)
 */
async function buildDraftHml(templatePath, target, prev, draft) {
  let xml = await readFile(templatePath, "utf8");

  const shaped = ensureRedCharShape(xml, 2); // Id=2 가 본문(상담내용) 글자모양
  xml = shaped.xml;
  const redId = shaped.redId;

  const tables = extractTables(xml);
  if (!tables.length) throw new Error("표를 찾지 못했습니다: " + templatePath);
  let table1 = tables[0].text;

  table1 = setPlainCellText(table1, 3, 1, "     년    월    일 (       ~       )"); // 상담일시(초기화)
  table1 = setPlainCellText(table1, 3, 8, "□ 대면 □ 유선"); // 상담방법(초기화)
  table1 = setPlainCellText(table1, 4, 1, target.name || "");
  table1 = setPlainCellText(table1, 4, 5, target.dob || "");
  table1 = setPlainCellText(table1, 4, 8, target.author || "");
  table1 = setTwoToneCellText(table1, 5, 1, prev ? prev["상담내용"] : "", draft.content, 2, redId);
  table1 = setPlainCellText(table1, 6, 1, "□ 조치 필요     □ 조치 불필요"); // 조치필요여부(초기화)
  table1 = setTwoToneCellText(table1, 7, 1, prev ? prev["조치내역"] : "", draft.action || "", 2, redId);

  // 원본 문서에서 표1 부분만 갈아 끼운다 (표2 - 빈 양식 - 는 그대로 둔다).
  const before = xml.slice(0, tables[0].start);
  const after = xml.slice(tables[0].end);
  return before + table1 + after;
}

module.exports = {
  parseHml: parseHml,
  loadAllRecords: loadAllRecords,
  findStaffName: findStaffName,
  buildDraftHml: buildDraftHml,
  recordInQuarter: recordInQuarter,
  QUARTER_MONTHS: QUARTER_MONTHS,
};
