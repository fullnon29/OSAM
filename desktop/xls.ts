// 옛 엑셀(.xls, BIFF8) 읽기 — 포털 「직원_다운로드」 파일용.
//
// 바깥 꾸러미 없이 글자·숫자 칸만 읽습니다(서식·수식·그림은 읽지 않습니다).
// 포털이 만든 .xls 는 파일 안의 섹터 연결표가 살짝 어긋나 있어 엄격하게 읽는 도구(xlrd 등)는
// "손상"이라며 거절하기도 합니다. 여기서는 연결을 따라가되 어긋남은 눈감고 읽습니다.
// 글자는 한글이 2바이트(cp949)로 그대로 들어 있어 euc-kr 로 풀어 읽습니다.

import { readFile } from "node:fs/promises";
import type { Sheet } from "./xlsx";

const FREE = 0xffffffff;
const END = 0xfffffffe;

/** 복합 문서(OLE2)에서 이름이 name 인 스트림을 꺼냅니다. */
function readStream(buf: Buffer, wanted: string[]): Buffer {
  if (buf.length < 512 || buf.readUInt32BE(0) !== 0xd0cf11e0) throw new Error("엑셀(.xls) 파일이 아닙니다.");
  const secSize = 1 << buf.readUInt16LE(0x1e);
  const miniSize = 1 << buf.readUInt16LE(0x20);
  const dirStart = buf.readUInt32LE(0x30);
  const cutoff = buf.readUInt32LE(0x38);
  const miniFatStart = buf.readUInt32LE(0x3c);
  let difatNext = buf.readUInt32LE(0x44);
  const sector = (id: number) => buf.subarray((id + 1) * secSize, (id + 2) * secSize);

  const fatIds: number[] = [];
  for (let i = 0; i < 109; i++) {
    const id = buf.readUInt32LE(0x4c + i * 4);
    if (id !== FREE && id !== END) fatIds.push(id);
  }
  for (let guard = 0; difatNext !== END && difatNext !== FREE && guard < 64; guard++) {
    const s = sector(difatNext);
    for (let i = 0; i < secSize / 4 - 1; i++) {
      const id = s.readUInt32LE(i * 4);
      if (id !== FREE && id !== END) fatIds.push(id);
    }
    difatNext = s.readUInt32LE(secSize - 4);
  }
  const fat: number[] = [];
  for (const id of fatIds) {
    const s = sector(id);
    for (let i = 0; i + 4 <= s.length; i += 4) fat.push(s.readUInt32LE(i));
  }

  const chain = (start: number, table: number[]): number[] => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let id = start; id < 0xfffffff0 && !seen.has(id) && out.length < 1 << 20; id = table[id] ?? END) {
      seen.add(id);
      out.push(id);
    }
    return out;
  };
  const read = (start: number, size: number): Buffer => {
    const parts = chain(start, fat).map(sector);
    const all = Buffer.concat(parts);
    return size > 0 && size <= all.length ? all.subarray(0, size) : all;
  };

  // 디렉터리
  const dir = Buffer.concat(chain(dirStart, fat).map(sector));
  type Ent = { name: string; type: number; start: number; size: number };
  const ents: Ent[] = [];
  for (let off = 0; off + 128 <= dir.length; off += 128) {
    const nl = dir.readUInt16LE(off + 0x40);
    if (!nl) continue;
    ents.push({
      name: dir.subarray(off, off + Math.max(0, nl - 2)).toString("utf16le"),
      type: dir.readUInt8(off + 0x42),
      start: dir.readUInt32LE(off + 0x74),
      size: dir.readUInt32LE(off + 0x78),
    });
  }
  const hit = ents.find((e) => e.type === 2 && wanted.includes(e.name));
  if (!hit) throw new Error("엑셀 본문(Workbook)을 찾지 못했습니다.");
  if (hit.size >= cutoff) return read(hit.start, hit.size);

  // 작은 스트림은 루트 항목 안의 조각(mini sector)으로 흩어져 있습니다.
  const root = ents.find((e) => e.type === 5);
  if (!root) throw new Error("엑셀 본문 위치를 찾지 못했습니다.");
  const miniData = read(root.start, root.size);
  const miniFat: number[] = [];
  for (const id of chain(miniFatStart, fat)) {
    const s = sector(id);
    for (let i = 0; i + 4 <= s.length; i += 4) miniFat.push(s.readUInt32LE(i));
  }
  const parts = chain(hit.start, miniFat).map((id) => miniData.subarray(id * miniSize, (id + 1) * miniSize));
  return Buffer.concat(parts).subarray(0, hit.size);
}

/* ── 글자 조각 읽기(SST 는 CONTINUE 로 끊겨 있을 수 있음) ─────────── */

class Chunks {
  private i = 0;
  private p = 0;
  constructor(private readonly chunks: Buffer[]) {}
  private cur(): Buffer | undefined {
    return this.chunks[this.i];
  }
  left(): number {
    const c = this.cur();
    return c ? c.length - this.p : 0;
  }
  more(): boolean {
    while (this.cur() && this.p >= this.cur()!.length) {
      this.i++;
      this.p = 0;
    }
    return !!this.cur();
  }
  u8(): number {
    this.more();
    return this.cur()!.readUInt8(this.p++);
  }
  u16(): number {
    const a = this.u8();
    return a | (this.u8() << 8);
  }
  u32(): number {
    const a = this.u16();
    return (a | (this.u16() << 16)) >>> 0;
  }
  skip(n: number): void {
    while (n > 0 && this.more()) {
      const k = Math.min(n, this.left());
      this.p += k;
      n -= k;
    }
  }
  /** 글자 n 개를 읽습니다. 조각이 바뀌면 새 조각 맨 앞의 글자 형식 바이트를 다시 읽습니다. */
  chars(n: number, wide: boolean): { bytes: number[]; wide: boolean }[] {
    const out: { bytes: number[]; wide: boolean }[] = [];
    let w = wide;
    while (n > 0) {
      if (this.cur() && this.p >= this.cur()!.length) {
        this.more();
        w = (this.u8() & 1) === 1; // 이어지는 조각의 형식
      }
      if (!this.cur()) break;
      const unit = w ? 2 : 1;
      const take = Math.min(n, Math.floor(this.left() / unit));
      if (take <= 0) break;
      const bytes = Array.from(this.cur()!.subarray(this.p, this.p + take * unit));
      this.p += take * unit;
      n -= take;
      out.push({ bytes, wide: w });
    }
    return out;
  }
}

const euc = new TextDecoder("euc-kr");

function decodeParts(parts: { bytes: number[]; wide: boolean }[]): string {
  let s = "";
  for (const { bytes, wide } of parts) {
    const b = Buffer.from(bytes);
    if (wide) s += b.toString("utf16le");
    else s += b.some((x) => x >= 0x80) ? euc.decode(b) : b.toString("latin1");
  }
  return s;
}

function readSst(chunks: Buffer[]): string[] {
  const c = new Chunks(chunks);
  c.u32(); // 전체 참조 수
  const unique = c.u32();
  const out: string[] = [];
  for (let k = 0; k < unique && c.more(); k++) {
    const cch = c.u16();
    const flags = c.u8();
    const rich = flags & 0x08 ? c.u16() : 0;
    const ext = flags & 0x04 ? c.u32() : 0;
    out.push(decodeParts(c.chars(cch, (flags & 1) === 1)));
    if (rich) c.skip(rich * 4);
    if (ext) c.skip(ext);
  }
  return out;
}

function rkValue(rk: number): number {
  let v: number;
  if (rk & 2) v = rk >> 2;
  else {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(((rk & 0xfffffffc) >>> 0), 4);
    v = b.readDoubleLE(0);
  }
  return rk & 1 ? v / 100 : v;
}

const numText = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1e9) / 1e9));

/** .xls 의 첫 번째 시트를 표로 읽습니다. */
export async function readXls(file: string): Promise<Sheet[]> {
  const book = readStream(await readFile(file), ["Workbook", "Book"]);
  let sst: string[] = [];
  const sheets: Sheet[] = [];
  const names: string[] = [];
  let cells: Map<string, string> | null = null;
  let depth = 0;

  const finish = () => {
    if (!cells) return;
    const rows: string[][] = [];
    for (const [k, v] of cells) {
      const [r, c] = k.split(",").map(Number);
      while (rows.length <= r) rows.push([]);
      while (rows[r].length <= c) rows[r].push("");
      rows[r][c] = v.trim();
    }
    sheets.push({ name: names[sheets.length] || "시트" + (sheets.length + 1), rows });
    cells = null;
  };

  let off = 0;
  while (off + 4 <= book.length) {
    const id = book.readUInt16LE(off);
    const len = book.readUInt16LE(off + 2);
    const body = book.subarray(off + 4, off + 4 + len);
    off += 4 + len;
    switch (id) {
      case 0x0809: { // BOF
        const type = body.length >= 4 ? body.readUInt16LE(2) : 0;
        if (depth === 0 && type === 0x0010) cells = new Map();
        else if (type !== 0x0005 && type !== 0x0010) { /* 차트 등은 건너뜀 */ }
        depth++;
        break;
      }
      case 0x000a: // EOF
        depth--;
        if (cells && depth === 0) finish();
        break;
      case 0x0085: { // BOUNDSHEET: 오프셋4 + 상태2 + 이름(1바이트 길이 + 형식 1 + 글자)
        const cch = body.readUInt8(6);
        const wide = (body.readUInt8(7) & 1) === 1;
        const raw = body.subarray(8, 8 + cch * (wide ? 2 : 1));
        names.push(wide ? raw.toString("utf16le") : raw.some((x) => x >= 0x80) ? euc.decode(raw) : raw.toString("latin1"));
        break;
      }
      case 0x00fc: { // SST + 이어지는 CONTINUE
        const parts = [body];
        while (off + 4 <= book.length && book.readUInt16LE(off) === 0x003c) {
          const l = book.readUInt16LE(off + 2);
          parts.push(book.subarray(off + 4, off + 4 + l));
          off += 4 + l;
        }
        sst = readSst(parts);
        break;
      }
      case 0x00fd: // LABELSST
        cells?.set(`${body.readUInt16LE(0)},${body.readUInt16LE(2)}`, sst[body.readUInt32LE(6)] ?? "");
        break;
      case 0x0204: { // LABEL
        const cch = body.readUInt16LE(6);
        const wide = (body.readUInt8(8) & 1) === 1;
        const raw = body.subarray(9, 9 + cch * (wide ? 2 : 1));
        cells?.set(`${body.readUInt16LE(0)},${body.readUInt16LE(2)}`, wide ? raw.toString("utf16le") : raw.some((x) => x >= 0x80) ? euc.decode(raw) : raw.toString("latin1"));
        break;
      }
      case 0x0203: // NUMBER
        cells?.set(`${body.readUInt16LE(0)},${body.readUInt16LE(2)}`, numText(body.readDoubleLE(6)));
        break;
      case 0x027e: // RK
        cells?.set(`${body.readUInt16LE(0)},${body.readUInt16LE(2)}`, numText(rkValue(body.readUInt32LE(6))));
        break;
      case 0x00bd: { // MULRK
        const row = body.readUInt16LE(0);
        const first = body.readUInt16LE(2);
        const n = (body.length - 6) / 6;
        for (let i = 0; i < n; i++) cells?.set(`${row},${first + i}`, numText(rkValue(body.readUInt32LE(4 + i * 6 + 2))));
        break;
      }
      default:
        break;
    }
  }
  finish();
  if (!sheets.length) throw new Error("엑셀에서 시트를 읽지 못했습니다.");
  return sheets;
}
