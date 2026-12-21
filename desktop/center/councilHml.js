// 노사협의회·운영위원회 회의록을 사용자가 보내준 빈 양식(.hml)에 채워
// 새 문서를 만든다. orgHml.js 와 같은 표 처리 로직(중첩 표 깊이를 세어
// 바깥 표 자신에게 직접 속한 칸만 찾는 방식)을 그대로 재사용한다.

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

function setCellText(tableXml, row, col, text) {
  const cell = findDirectCellRange(tableXml, row, col);
  if (!cell) return tableXml;
  const { paraAttrs, charShape } = cellParaDefaults(cell.inner);
  const lines = String(text || "").split("\n");
  const paras = lines
    .map((line) => "<P" + paraAttrs + '><TEXT CharShape="' + charShape + '"><CHAR>' + escapeXml(line) + "</CHAR></TEXT></P>")
    .join("");
  const newInner = cell.inner.replace(
    /<PARALIST\b([^>]*)>[\s\S]*?<\/PARALIST>/,
    (m0, attrs) => "<PARALIST" + attrs + ">" + paras + "</PARALIST>"
  );
  return tableXml.slice(0, cell.index) + cell.full.replace(cell.inner, newInner) + tableXml.slice(cell.index + cell.length);
}

function stripDraftNotes(text) {
  if (!text) return text;
  return String(text)
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      if (!t) return true;
      if (t.startsWith("(※")) return false;
      if (/^\(.*(실제 협의|실제 회의|고쳐 써|보완해|직접 작성)/.test(t)) return false;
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

function splitLaborContent(content) {
  const text = String(content || "");
  return {
    agenda: stripDraftNotes(extractBetween(text, /【협의사항[^】]*】/, /【보고사항】/)),
    report: stripDraftNotes(extractBetween(text, /【보고사항】/, /【의결사항】/)),
    resolution: stripDraftNotes(extractBetween(text, /【의결사항】/, /【의결된 사항[^】]*】/)),
    followUp1: stripDraftNotes(extractBetween(text, /【의결된 사항[^】]*】/, /【그 밖의[^】]*】/)),
    followUp2: stripDraftNotes(extractBetween(text, /【그 밖의[^】]*】/, /【참석위원】/)),
  };
}

function splitSteeringContent(content) {
  const text = String(content || "");
  return {
    agenda: stripDraftNotes(extractBetween(text, /【회의안건[^】]*】/, /【회의결과[^】]*】/)),
    result: stripDraftNotes(extractBetween(text, /【회의결과[^】]*】/, /【참석자확인】/)),
  };
}

/** templatePath(빈 노사협의회 .hml)에 record 내용을 채운 새 문서 문자열을 만든다.
 * record: { year, quarter, content } */
async function buildLaborHml(templatePath, record) {
  const xml = await readFile(templatePath, "utf8");
  const tables = extractTopLevelTables(xml);
  const main = tables[0];
  const { agenda, report, resolution, followUp1, followUp2 } = splitLaborContent(record.content);

  let t = main.text;
  t = setCellText(t, 1, 0, "제 __차 (정기ㆍ임시) 노사협의회 회의록 (실제 차수로 채워 주세요)");
  t = setCellText(t, 2, 1, record.year + "년 " + record.quarter + "분기 중 (실제 일시로 채워 주세요)");
  t = setCellText(t, 3, 1, "오샘재가복지센터 사무실");
  t = setCellText(t, 4, 1, agenda);
  t = setCellText(t, 5, 1, report);
  t = setCellText(t, 6, 1, resolution);
  t = setCellText(t, 7, 1, followUp1);
  t = setCellText(t, 8, 1, followUp2);
  // 참석위원 서명란(9~14행)은 실제 참석자 서명이 필요한 칸이라 건드리지 않는다.

  return xml.slice(0, main.start) + t + xml.slice(main.end);
}

/** templatePath(빈 운영위원회 .hml)에 record 내용을 채운 새 문서 문자열을 만든다.
 * record: { year, half, content } */
async function buildSteeringHml(templatePath, record) {
  const xml = await readFile(templatePath, "utf8");
  const tables = extractTopLevelTables(xml);
  const main = tables[0];
  const { agenda, result } = splitSteeringContent(record.content);
  const halfLabel = record.half === 1 ? "상반기" : "하반기";

  let t = main.text;
  t = setCellText(t, 0, 1, record.year + "년 " + halfLabel + " 중 (실제 일시로 채워 주세요)");
  t = setCellText(t, 1, 1, "오샘재가복지센터 사무실");
  t = setCellText(t, 3, 1, agenda);
  t = setCellText(t, 4, 1, result);
  // 참석자확인(위원장·부위원장·위원) 표는 이미 구성원이 채워져 있어 건드리지 않는다.

  return xml.slice(0, main.start) + t + xml.slice(main.end);
}

module.exports = { buildLaborHml, buildSteeringHml };
