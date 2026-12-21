// 엑셀 파일을 "읽기"만 합니다 (OSAM 데스크탑 앱의 xlsx.ts 읽기 부분을 그대로 옮김).
//
// 바깥 꾸러미를 새로 들이지 않았습니다. xlsx 는 결국 zip 에 담긴 XML 이고,
// 우리에게 필요한 것은 '칸에 적힌 글자'뿐이라 그만큼만 다룹니다.

const JSZip = require("jszip");
const { readFile, writeFile } = require("node:fs/promises");

function unescapeXml(s) {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function joinText(xml) {
  let out = "";
  const re = /<t\b[^>]*\/>|<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = re.exec(xml))) out += m[1] ? unescapeXml(m[1]) : "";
  return out;
}

function columnIndex(ref) {
  const letters = ref.replace(/[0-9]/g, "");
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseSheet(xml, shared) {
  const rows = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rowMatch;
  while ((rowMatch = rowRe.exec(xml))) {
    const attrs = rowMatch[1];
    const body = rowMatch[2];
    const rNo = /\br="(\d+)"/.exec(attrs);
    const rowIndex = rNo ? Number(rNo[1]) - 1 : rows.length;
    while (rows.length <= rowIndex) rows.push([]);
    const cells = rows[rowIndex];

    const cellRe = /<c\b([^>]*?)\/>|<c\b([^>]*?)>([\s\S]*?)<\/c>/g;
    let cellMatch;
    let cursor = 0;
    while ((cellMatch = cellRe.exec(body))) {
      const cellAttrs = cellMatch[1] ?? cellMatch[2] ?? "";
      const inner = cellMatch[3] ?? "";
      const ref = /\br="([A-Z]+\d+)"/.exec(cellAttrs);
      const col = ref ? columnIndex(ref[1]) : cursor;
      cursor = col + 1;

      const type = /\bt="([^"]+)"/.exec(cellAttrs)?.[1] ?? "n";
      let text = "";
      if (type === "s") {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        text = v ? (shared[Number(v)] ?? "") : "";
      } else if (type === "inlineStr") {
        text = joinText(inner);
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        text = v ? unescapeXml(v) : "";
      }

      while (cells.length <= col) cells.push("");
      cells[col] = text.trim();
    }
  }
  return rows;
}

/** 엑셀 파일의 모든 시트를 표(문자열 2차원 배열)로 읽습니다. */
async function readWorkbook(file) {
  const zip = await JSZip.loadAsync(await readFile(file));

  const sharedXml = (await zip.file("xl/sharedStrings.xml")?.async("string")) ?? "";
  const shared = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let si;
  while ((si = siRe.exec(sharedXml))) shared.push(joinText(si[1]));

  const bookXml = (await zip.file("xl/workbook.xml")?.async("string")) ?? "";
  const relsXml = (await zip.file("xl/_rels/workbook.xml.rels")?.async("string")) ?? "";

  const targets = new Map();
  const relRe = /<Relationship\b([^>]*)\/>/g;
  let rel;
  while ((rel = relRe.exec(relsXml))) {
    const id = /\bId="([^"]+)"/.exec(rel[1])?.[1];
    const target = /\bTarget="([^"]+)"/.exec(rel[1])?.[1];
    if (id && target) targets.set(id, target.replace(/^\/?xl\//, "").replace(/^\//, ""));
  }

  const sheets = [];
  const sheetRe = /<sheet\b([^>]*)\/>/g;
  let sh;
  let ordinal = 0;
  while ((sh = sheetRe.exec(bookXml))) {
    ordinal++;
    const name = unescapeXml(/\bname="([^"]*)"/.exec(sh[1])?.[1] ?? "시트" + ordinal);
    const rid = /\br:id="([^"]+)"/.exec(sh[1])?.[1];
    const path = (rid && targets.get(rid)) || "worksheets/sheet" + ordinal + ".xml";
    const xml = await zip.file("xl/" + path)?.async("string");
    if (!xml) continue;
    sheets.push({ name, rows: parseSheet(xml, shared) });
  }
  return sheets;
}

/* ── 쓰기 (엑셀 양식 다운로드용) ────────────────────────────── */

function escapeXml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function columnName(index) {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function sheetXml(rows, widths) {
  const cols = (widths || []).length
    ? "<cols>" + widths.map(function (w, i) {
        return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>';
      }).join("") + "</cols>"
    : "";
  const xmlRows = rows.map(function (row, r) {
    const cells = row.map(function (value, c) {
      if (value === null || value === undefined || value === "") return "";
      const ref = columnName(c) + (r + 1);
      const style = r === 0 ? ' s="1"' : "";
      if (typeof value === "number" && Number.isFinite(value)) {
        return '<c r="' + ref + '"' + style + "><v>" + value + "</v></c>";
      }
      return '<c r="' + ref + '"' + style + ' t="inlineStr"><is><t xml:space="preserve">' + escapeXml(String(value)) + "</t></is></c>";
    }).join("");
    return '<row r="' + (r + 1) + '">' + cells + "</row>";
  }).join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    cols + "<sheetData>" + xmlRows + "</sheetData></worksheet>"
  );
}

/** rows: string[][] (첫 줄은 제목 줄로 굵게 표시), 파일 하나에 시트 하나. */
async function writeSimpleWorkbook(filePath, sheetName, rows, widths) {
  const zip = new JSZip();
  const safeName = String(sheetName || "Sheet1").replace(/[\\/*?:[\]]/g, " ").slice(0, 31);

  zip.file("[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    "</Types>");

  zip.file("_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    "</Relationships>");

  zip.file("xl/workbook.xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
    '<sheet name="' + escapeXml(safeName) + '" sheetId="1" r:id="rId1"/></sheets></workbook>');

  zip.file("xl/_rels/workbook.xml.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    "</Relationships>");

  zip.file("xl/styles.xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2"><font><sz val="11"/><name val="맑은 고딕"/></font>' +
    '<font><b/><sz val="11"/><name val="맑은 고딕"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border/></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
    "</styleSheet>");

  zip.file("xl/worksheets/sheet1.xml", sheetXml(rows, widths));

  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  await writeFile(filePath, buffer);
}

module.exports = { readWorkbook, writeSimpleWorkbook };
