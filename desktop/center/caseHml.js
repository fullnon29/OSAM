// 사례회의록을 사용자가 보내준 빈 양식(.hml)에 채워 새 문서를 만든다.
// orgHml.js 와 같은 표 처리 로직(중첩 표 깊이를 세어 바깥 표 자신에게
// 직접 속한 칸만 찾는 방식)을 그대로 재사용한다. 수급자·건강상태 등
// 개인정보는 caseDraftEngine.js 단계에서 이미 전부 공란(__)으로 채워져
// 있으므로, 여기서는 그 텍스트를 표 칸에 그대로 옮겨 적기만 한다.

const { readFile } = require("node:fs/promises");
const { extractTopLevelTables } = require("./orgHml.js");

function escapeXml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function findDirectCellRange(tableXml, row, col) {
  const tagRe = /<(\/)?([A-Za-z]+)\b([^>]*)>/g;
  let m, tableDepth = 0, cellOpenStart = null, cellOpenEnd = null, cellAttrs = null;
  while ((m = tagRe.exec(tableXml))) {
    const closing = !!m[1], name = m[2].toUpperCase(), attrs = m[3];
    if (name === "TABLE") { tableDepth += closing ? -1 : 1; continue; }
    if (tableDepth !== 1) continue;
    if (name === "CELL") {
      if (!closing) {
        cellOpenStart = m.index;
        cellOpenEnd = m.index + m[0].length;
        cellAttrs = attrs;
      } else if (cellOpenEnd !== null) {
        const rowAddr = /\bRowAddr="(\d+)"/.exec(cellAttrs);
        const colAddr = /\bColAddr="(\d+)"/.exec(cellAttrs);
        if (rowAddr && Number(rowAddr[1]) === row && colAddr && Number(colAddr[1]) === col) {
          return {
            full: tableXml.slice(cellOpenStart, m.index + m[0].length),
            inner: tableXml.slice(cellOpenEnd, m.index),
            index: cellOpenStart,
            length: (m.index + m[0].length) - cellOpenStart,
          };
        }
        cellOpenEnd = null;
      }
    }
  }
  return null;
}

function cellParaDefaults(cellInner) {
  const pMatch = /<P\b([^>]*)>/.exec(cellInner);
  const paraAttrs = pMatch ? pMatch[1] : ' ParaShape="0" Style="0"';
  const csMatch = /<TEXT\b[^>]*\bCharShape="(\d+)"/.exec(cellInner);
  const charShape = csMatch ? csMatch[1] : "0";
  return { paraAttrs, charShape };
}

// 실제 사례 내용으로 "직접 채워야 하는" 빈칸(__ 또는 __(안내문))을 찾아
// 빨간 글자로 강조한다. 나머지 문장 구조·안내 문구는 그대로 검정색으로 둔다.
const BLANK_RE = /(__(?:\([^)]*\))?)/g;

function splitBlankSegments(text) {
  const parts = [];
  let lastIndex = 0;
  let m;
  BLANK_RE.lastIndex = 0;
  while ((m = BLANK_RE.exec(text))) {
    if (m.index > lastIndex) parts.push({ text: text.slice(lastIndex, m.index), red: false });
    parts.push({ text: m[0], red: true });
    lastIndex = m.index + m[0].length;
  }
  if (lastIndex < text.length) parts.push({ text: text.slice(lastIndex), red: false });
  if (parts.length === 0) parts.push({ text: "", red: false });
  return parts;
}

function setCellTextHighlighted(tableXml, row, col, text, redCharShape) {
  const cell = findDirectCellRange(tableXml, row, col);
  if (!cell) return tableXml;
  const { paraAttrs, charShape } = cellParaDefaults(cell.inner);
  const lines = String(text || "").split("\n");
  const paras = lines
    .map((line) => {
      const runs = splitBlankSegments(line)
        .map((seg) => '<TEXT CharShape="' + (seg.red ? redCharShape : charShape) + '"><CHAR>' + escapeXml(seg.text) + "</CHAR></TEXT>")
        .join("");
      return "<P" + paraAttrs + ">" + runs + "</P>";
    })
    .join("");
  const newInner = cell.inner.replace(
    /<PARALIST\b([^>]*)>[\s\S]*?<\/PARALIST>/,
    (m0, attrs) => "<PARALIST" + attrs + ">" + paras + "</PARALIST>"
  );
  return tableXml.slice(0, cell.index) + cell.full.replace(cell.inner, newInner) + tableXml.slice(cell.index + cell.length);
}

// 표 칸에서 실제로 쓰이는 글자모양(CharShape) 하나를 찾아, 같은 폰트·크기
// 설정에 글자색만 빨간색(TextColor="255" = RGB FF0000)으로 바꾼 새 글자모양을
// 문서 <HEAD><CHARSHAPELIST>에 추가한다. 이미 추가돼 있으면 그 id를 재사용한다.
function ensureRedCharShape(xml, baseId) {
  const baseRe = new RegExp('<CHARSHAPE\\b[^>]*\\bId="' + baseId + '"[^>]*>[\\s\\S]*?<\\/CHARSHAPE>');
  const baseMatch = baseRe.exec(xml);
  const listRe = /<CHARSHAPELIST Count="(\d+)">/;
  const listMatch = listRe.exec(xml);
  if (!baseMatch || !listMatch) return { xml, redId: baseId };

  const count = Number(listMatch[1]);
  const newId = count;
  const redDef = baseMatch[0]
    .replace(/\bId="\d+"/, 'Id="' + newId + '"')
    .replace(/\bTextColor="\d+"/, 'TextColor="255"');

  let newXml = xml.replace(listRe, '<CHARSHAPELIST Count="' + (count + 1) + '">');
  newXml = newXml.replace("</CHARSHAPELIST>", redDef + "</CHARSHAPELIST>");
  return { xml: newXml, redId: newId };
}

function findCellCharShape(tableXml, row, col) {
  const cell = findDirectCellRange(tableXml, row, col);
  if (!cell) return null;
  const m = /<TEXT\b[^>]*\bCharShape="(\d+)"/.exec(cell.inner);
  return m ? m[1] : null;
}

function stripDraftNotes(text) {
  if (!text) return text;
  return String(text)
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      if (!t) return true;
      if (t.startsWith("(※")) return false;
      return true;
    })
    .join("\n")
    .trim();
}

function extractBetween(text, startRe, endRe) {
  const s = startRe.exec(text);
  if (!s) return "";
  const from = s.index + s[0].length;
  const e = endRe ? endRe.exec(text.slice(from)) : null;
  const to = e ? from + e.index : text.length;
  return text.slice(from, to).trim();
}

function splitCaseContent(content) {
  const text = String(content || "");
  return {
    dateText: stripDraftNotes(extractBetween(text, /【회의일시】/, /\n/)),
    selection: stripDraftNotes(extractBetween(text, /【사례선정】/, /【회의내용】/)),
    body: stripDraftNotes(extractBetween(text, /【회의내용】/, /【회의결과[^】]*】/)),
    result: stripDraftNotes(extractBetween(text, /【회의결과[^】]*】/, /【붙임】/)),
  };
}

/** templatePath(빈 사례회의 .hml)에 record 내용을 채운 새 문서 문자열을 만든다.
 * record: { content } — 수급자명 등 개인정보는 content 안에 이미 __ 로 처리되어 있다.
 * 실제로 손으로 채워야 하는 __ 빈칸(과 그 안내 괄호)은 빨간 글자로 표시한다. */
async function buildCaseHml(templatePath, record) {
  const rawXml = await readFile(templatePath, "utf8");
  const tablesForBase = extractTopLevelTables(rawXml);
  const mainForBase = tablesForBase.find((t) => /RowCount="7"/.test(t.text)) || tablesForBase[tablesForBase.length - 1];
  const baseCharShape = findCellCharShape(mainForBase.text, 4, 1) || "0";

  const { xml, redId } = ensureRedCharShape(rawXml, baseCharShape);
  const tables = extractTopLevelTables(xml);
  const main = tables.find((t) => /RowCount="7"/.test(t.text)) || tables[tables.length - 1];
  const { dateText, selection, body, result } = splitCaseContent(record.content);

  let t = main.text;
  t = setCellTextHighlighted(t, 0, 1, dateText, redId);
  t = setCellTextHighlighted(t, 3, 1, selection, redId);
  t = setCellTextHighlighted(t, 4, 1, body, redId);
  t = setCellTextHighlighted(t, 5, 1, result, redId);
  // 회의장소(1,1)·진행자(1,3)·붙임(6,1)은 양식에 이미 채워져 있어 건드리지 않는다.

  return xml.slice(0, main.start) + t + xml.slice(main.end);
}

module.exports = { buildCaseHml };
