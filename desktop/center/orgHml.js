// 직원회의록·직원교육일지를 사용자가 보내준 빈 양식(.hml, HWPML)에 채워
// 새 문서를 만든다. hml.js(직원상담용)와 같은 정규식 기반 접근이지만, 이
// 두 양식은 담당자 결재란(사회복지사/관리책임자)이나 페이지 머리말 같은
// 표가 본문 표 "안에" 중첩되어 있어, 표 깊이를 추적하지 않고 단순히
// 'RowAddr="N" ColAddr="M"' 문자열을 처음 찾는 방식(hml.js의 setPlainCellText)을
// 쓰면 중첩된 표의 칸을 잘못 집을 수 있다. 그래서 여기서는 표 중첩 깊이를
// 세어 바깥 표 자신에게 직접 속한 칸만 찾는다.

const { readFile } = require("node:fs/promises");

function escapeXml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** 문서 안의 최상위(중첩되지 않은) <TABLE>...</TABLE> 블록들을 순서대로 돌려준다. */
function extractTopLevelTables(xml) {
  const tables = [];
  const tagRe = /<(\/)?TABLE\b[^>]*>/g;
  let m, depth = 0, start = null;
  while ((m = tagRe.exec(xml))) {
    if (!m[1]) {
      if (depth === 0) start = m.index;
      depth++;
    } else {
      depth--;
      if (depth === 0 && start !== null) {
        tables.push({ text: xml.slice(start, m.index + m[0].length), start, end: m.index + m[0].length });
        start = null;
      }
    }
  }
  return tables;
}

/** tableXml 표 자신에게 직접 속한(중첩된 표 안이 아닌) RowAddr/ColAddr 칸을 찾는다. */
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

/** 칸 안에 이미 있는 문단(ParaShape)·글자모양(CharShape) 설정을 그대로 재사용한다. */
function cellParaDefaults(cellInner) {
  const pMatch = /<P\b([^>]*)>/.exec(cellInner);
  const paraAttrs = pMatch ? pMatch[1] : ' ParaShape="0" Style="0"';
  const csMatch = /<TEXT\b[^>]*\bCharShape="(\d+)"/.exec(cellInner);
  const charShape = csMatch ? csMatch[1] : "0";
  return { paraAttrs, charShape };
}

/** base 글자모양을 복제해 글자색만 빨강(255)으로 바꾼 새 글자모양을 추가하고 { xml, id } 를 돌려준다.
 *  사실을 직접 채워야 하는 'OOO' 를 붉은 글자로 보여 주기 위한 것이다. */
function addRedCharShape(xml, baseId) {
  const base = new RegExp('<CHARSHAPE\\b[^>]*\\bId="' + baseId + '"[^>]*>[\\s\\S]*?</CHARSHAPE>').exec(xml);
  const cnt = /<CHARSHAPELIST\b[^>]*\bCount="(\d+)"/.exec(xml);
  if (!base || !cnt) return { xml: xml, id: String(baseId) };
  const newId = String(Number(cnt[1]));
  const clone = base[0].replace(/\bId="\d+"/, 'Id="' + newId + '"').replace(/\bTextColor="\d+"/, 'TextColor="255"');
  let out = xml.replace("</CHARSHAPELIST>", clone + "</CHARSHAPELIST>");
  out = out.replace(/(<CHARSHAPELIST\b[^>]*\bCount=")\d+(")/, "$1" + (Number(newId) + 1) + "$2");
  return { xml: out, id: newId };
}

/** 한 줄 텍스트를 <TEXT> 조각들로 만든다. 'OOO' 는 redId 글자모양(빨강)으로 쓴다. */
function runsXml(line, charShape, redId) {
  const parts = String(line).split(/(OOO)/).filter((x) => x !== "");
  if (!parts.length) return '<TEXT CharShape="' + charShape + '"/>';
  return parts
    .map((x) => '<TEXT CharShape="' + (x === "OOO" && redId ? redId : charShape) + '"><CHAR>' + escapeXml(x) + "</CHAR></TEXT>")
    .join("");
}

/** 표 안의 특정 칸(row,col) 내용을 text로 바꾼다. 줄바꿈(\n)은 별도 문단으로 나뉜다. */
function setCellText(tableXml, row, col, text, redId) {
  const cell = findDirectCellRange(tableXml, row, col);
  if (!cell) return tableXml;
  const { paraAttrs, charShape } = cellParaDefaults(cell.inner);
  const lines = String(text || "").split("\n");
  const paras = lines
    .map((line) => "<P" + paraAttrs + ">" + runsXml(line, charShape, redId) + "</P>")
    .join("");
  const newInner = cell.inner.replace(
    /<PARALIST\b([^>]*)>[\s\S]*?<\/PARALIST>/,
    (m0, attrs) => "<PARALIST" + attrs + ">" + paras + "</PARALIST>"
  );
  return tableXml.slice(0, cell.index) + cell.full.replace(cell.inner, newInner) + tableXml.slice(cell.index + cell.length);
}

// 화면의 안내문구("(※ 위 내용은 ... 고쳐 써 주세요.)" 등)는 실제 문서에는
// 남으면 안 되므로, 표에 넣기 전에 걸러낸다. 사용자가 【】 표시를 지우고
// 자유롭게 다시 써서 아래 추출이 전체 본문으로 대신 떨어지는 경우에도
// 안내문구만은 항상 빠지도록 하는 안전망이다.
function stripDraftNotes(text) {
  if (!text) return text;
  return String(text)
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      if (!t) return true;
      if (t.startsWith("(※")) return false;
      if (/^\(.*(실제 회의|실제 교육|고쳐 써|보완해|직접 작성)/.test(t)) return false;
      return true;
    })
    .join("\n")
    .trim();
}

/** 초안 텍스트(【】 표시가 있는 화면 표시용 문자열)에서 회의록 각 칸에 넣을
 * 값을 뽑아낸다. 사용자가 자유롭게 고쳐 써도(표시가 사라져도) 오류 없이
 * 전체 내용을 회의내용 칸에 담는 방식으로 대비한다. */
function splitMeetingContent(content) {
  const text = String(content || "");
  const agendaM = /【회의안건】\s*([^\n]*)/.exec(text);
  const bodyM = /【회의내용[^】]*】\s*([\s\S]*?)(?=\n?【참석자】|\n?【붙임】|$)/.exec(text);
  return {
    agenda: stripDraftNotes(agendaM ? agendaM[1].trim() : ""),
    body: stripDraftNotes((bodyM ? bodyM[1] : text).trim()),
  };
}

function splitTrainingContent(content) {
  const text = String(content || "");
  const bodyM = /【교육내용[^】]*】\s*([\s\S]*?)(?=\n?【교육결과[^】]*】|$)/.exec(text);
  const resultM = /【교육결과[^】]*】\s*([\s\S]*?)(?=\n?【붙임】|$)/.exec(text);
  return {
    body: stripDraftNotes((bodyM ? bodyM[1] : text).trim()),
    result: stripDraftNotes(resultM ? resultM[1].trim() : ""),
  };
}

/** templatePath(빈 회의록 .hml)에 record 내용을 채운 새 문서 문자열을 만든다.
 * record: { year, month, facilitator, targetCount, attendCount, content } */
async function buildMeetingHml(templatePath, record) {
  let xml = await readFile(templatePath, "utf8");
  // 본문 칸의 글자모양을 복제해 빨간 글자모양(OOO 용)을 만든다
  let tables = extractTopLevelTables(xml);
  let main = tables.find((t) => /RowCount="9"/.test(t.text)) || tables[tables.length - 1];
  const bodyCell = findDirectCellRange(main.text, 4, 1);
  const baseCs = bodyCell ? cellParaDefaults(bodyCell.inner).charShape : "0";
  const red = addRedCharShape(xml, baseCs);
  xml = red.xml;
  tables = extractTopLevelTables(xml);
  main = tables.find((t) => /RowCount="9"/.test(t.text)) || tables[tables.length - 1];
  const { agenda, body } = splitMeetingContent(record.content);

  let t = main.text;
  t = setCellText(t, 0, 1, record.year + "년 " + record.month + "월 중 (실제 일시로 채워 주세요)", red.id);
  t = setCellText(t, 1, 1, "오샘재가복지센터", red.id);
  t = setCellText(t, 1, 6, record.facilitator || "", red.id);
  t = setCellText(t, 3, 1, agenda, red.id);
  t = setCellText(t, 4, 1, body, red.id);
  t = setCellText(
    t, 7, 1,
    "요양보호사 (대상인원 " + (record.targetCount || "__") + "명 / 참석인원 " + (record.attendCount || "__") + "명)", red.id
  );
  t = setCellText(t, 8, 1, "참석자 명단 1부", red.id);

  xml = xml.slice(0, main.start) + t + xml.slice(main.end);
  // 문서 제목("2025년 10월 직원회의록")의 연월도 실제 연월로 바꾼다 (양식에 남아 있던 옛 연월 방지)
  return xml.replace(/<CHAR>\d{4}년 \d{1,2}월 직원회의록<\/CHAR>/, "<CHAR>" + record.year + "년 " + record.month + "월 직원회의록</CHAR>");
}

/** templatePath(빈 교육일지 .hml)에 record 내용을 채운 새 문서 문자열을 만든다.
 * record: { year, month, instructor, content } */
async function buildTrainingHml(templatePath, record) {
  let xml = await readFile(templatePath, "utf8");
  let tables = extractTopLevelTables(xml);
  let main = tables.find((t) => /RowCount="6"/.test(t.text)) || tables[0];
  const bodyCell = findDirectCellRange(main.text, 3, 1);
  const baseCs = bodyCell ? cellParaDefaults(bodyCell.inner).charShape : "0";
  const red = addRedCharShape(xml, baseCs);
  xml = red.xml;
  tables = extractTopLevelTables(xml);
  main = tables.find((t) => /RowCount="6"/.test(t.text)) || tables[0];
  const { body, result } = splitTrainingContent(record.content);

  let t = main.text;
  t = setCellText(t, 0, 1, record.year + "년 " + record.month + "월 중 (실제 일시로 채워 주세요)", red.id);
  t = setCellText(t, 1, 1, "오샘재가복지센터", red.id);
  t = setCellText(t, 2, 1, record.instructor || "", red.id);
  t = setCellText(t, 3, 1, body, red.id);
  t = setCellText(t, 4, 1, result || "교육 내용을 유인물과 함께 전달하였으며, 참석자들의 질의에 답변함.", red.id);
  t = setCellText(t, 5, 1, "참석자 명단 1부, 교육교안 1부", red.id);

  xml = xml.slice(0, main.start) + t + xml.slice(main.end);
  // 문서 제목(표 머리글의 "2024년 6월")을 실제 연월로 — 이전에는 양식의 옛 연월이 그대로 남았다
  xml = xml.replace(/<CHAR>(\s*)\d{4}년<\/CHAR>/, "<CHAR>$1" + record.year + "년</CHAR>");
  xml = xml.replace(/<CHAR>\d{1,2}월<\/CHAR>/, "<CHAR>" + record.month + "월</CHAR>");
  return xml;
}

module.exports = {
  buildMeetingHml, buildTrainingHml, extractTopLevelTables,
  escapeXml, findDirectCellRange, cellParaDefaults, addRedCharShape, runsXml, setCellText,
};
