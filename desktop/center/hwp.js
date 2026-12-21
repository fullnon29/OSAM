// .hwp(바이너리, OLE 복합문서) 파일의 본문 텍스트를 읽는다.
// OSAM 웹앱(src/lib/documents/extract-text.ts, src/lib/hwp/record-stream.ts)의
// 로직을 그대로 옮긴 것 — 이미 이 센터의 실제 hwp 파일들로 검증된 코드다.

const zlib = require("node:zlib");
const CFB = require("cfb");

const CHAR_KIND_CODES = new Set([0x00, 0x0a, 0x0d, 0x18, 0x1e, 0x1f]);
const HWPTAG_PARA_TEXT = 67;

function controlCharUnitLen(code) {
  if (code >= 32) return 1;
  return CHAR_KIND_CODES.has(code) ? 1 : 8;
}

function parseRecords(raw) {
  const records = [];
  let pos = 0;
  while (pos < raw.length) {
    const header = raw.readUInt32LE(pos);
    const tagId = header & 0x3ff;
    let size = (header >> 20) & 0xfff;
    pos += 4;
    if (size === 0xfff) {
      size = raw.readUInt32LE(pos);
      pos += 4;
    }
    const data = raw.subarray(pos, pos + size);
    records.push({ tagId, data: Buffer.from(data) });
    pos += size;
  }
  return records;
}

const PUA_PLACEHOLDER = "○";

function decodeParaTextForReading(data) {
  let out = "";
  let i = 0;
  while (i < data.length) {
    const code = data.readUInt16LE(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 2 < data.length) {
      const low = data.readUInt16LE(i + 2);
      if (low >= 0xdc00 && low <= 0xdfff) {
        out += PUA_PLACEHOLDER;
        i += 4;
        continue;
      }
    }
    const units = controlCharUnitLen(code);
    if (code >= 32) out += String.fromCharCode(code);
    else if (code === 0x0a || code === 0x0d) out += "\n";
    i += units * 2;
  }
  return out;
}

/** .hwp 파일 바이트를 받아 전체 본문 텍스트(구역별로 이어붙임)를 돌려준다. */
function extractHwpText(bytes) {
  const cfb = CFB.read(bytes, { type: "buffer" });
  const sectionIdx = cfb.FullPaths
    .map((p, i) => ({ p, i }))
    .filter((x) => /BodyText\/Section\d+$/.test(x.p))
    .sort((a, b) => {
      const n = (s) => Number((s.match(/Section(\d+)$/) || [])[1] || 0);
      return n(a.p) - n(b.p);
    });

  if (sectionIdx.length === 0) return "";

  const parts = [];
  for (const { i } of sectionIdx) {
    const entry = cfb.FileIndex[i];
    const content = Buffer.from(entry.content);
    let raw;
    try {
      raw = Buffer.from(zlib.inflateRawSync(content));
    } catch (e) {
      raw = content;
    }
    const lines = [];
    for (const rec of parseRecords(raw)) {
      if (rec.tagId !== HWPTAG_PARA_TEXT) continue;
      const t = decodeParaTextForReading(rec.data).trim();
      if (t) lines.push(t);
    }
    parts.push(lines.join("\n"));
  }
  return parts.join("\n\n");
}

const LABELS = ["상담일시", "상담방법", "상담대상자명", "생년월일", "상담직원명",
  "상담내용", "조치필요여부", "조치일자", "조치내역", "첨부자료"];

/** '조치' + '필요여부' 두 줄로 나뉘어 있으면 '조치필요여부' 한 줄로 합친다. */
function mergeSplitLabels(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === "조치" && lines[i + 1] === "필요여부") {
      out.push("조치필요여부");
      i++;
    } else {
      out.push(lines[i]);
    }
  }
  return out;
}

const DATE_RE = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/;

/** 상담일지 본문 텍스트(여러 건이 이어질 수 있음)에서 첫 번째(작성된) 건을 record 로 만든다. */
function parseConsultText(fullText) {
  const rawLines = fullText.split("\n").map((s) => s.trim()).filter(Boolean);
  const lines = mergeSplitLabels(rawLines);

  const starts = [];
  lines.forEach((l, i) => { if (l === "상담일시") starts.push(i); });
  if (!starts.length) return null;
  const from = starts[0];
  const to = starts.length > 1 ? starts[1] : lines.length;
  const block = lines.slice(from, to);

  const record = {};
  for (const label of LABELS) record[label] = "";
  let current = null;
  for (const line of block) {
    if (LABELS.includes(line)) {
      current = line;
      continue;
    }
    if (current) record[current] = record[current] ? record[current] + " " + line : line;
  }

  const m = DATE_RE.exec(record["상담일시"] || "");
  record._date = m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
  return record;
}

module.exports = { extractHwpText, parseConsultText };
