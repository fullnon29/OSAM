// 센터 기록 도우미의 기록 저장소 — 서버(Supabase center_records)가 본체이고, 이 PC 에는 캐시를 둡니다.
//
// 기존 앱은 userData\data.json 한 파일에 모든 기록을 두고 load()/save(data) 로 통째로 읽고 썼습니다.
// 그 모양(동기 load/save)을 그대로 두어 기존 처리 코드를 거의 고치지 않고,
//   - load()  : 메모리에 올려 둔 기록의 사본을 돌려줍니다.
//   - save()  : 메모리와 이 PC 캐시에 바로 쓰고, 잠시 뒤 서버에 「바뀐 기록만」 올립니다(없어진 기록은 서버에서도 지움).
//   - pull()  : 서버의 최신 기록을 가져와 합칩니다(열 때, 그리고 주기적으로).
// 서버에 못 닿으면(오프라인·표 없음) 캐시로 계속 쓰고, 닿으면 모아 둔 변경을 올립니다.
// 같은 기록을 두 사람이 고치면 먼저 서버에 올라간 쪽이 남고, 나중 사람에게 알립니다(그 기록은 서버 내용으로 바뀜).

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ARRAYS = [
  "counselors", "staff", "beneficiaries", "staffConsults", "beneficiaryConsults", "staffMeetings", "staffTrainings",
  "trainingPlans", "laborCouncils", "steeringCommittees", "caseMeetings", "staffChanges", "careSnaps",
];
const EMPTY = {
  center: { name: "", counselorName: "", startMonth: "" },
  counselors: [],
  staff: [],
  beneficiaries: [],
  staffConsults: [],
  beneficiaryConsults: [],
  staffMeetings: [],
  staffTrainings: [],
  trainingPlans: [],
  laborCouncils: [],
  steeringCommittees: [],
  caseMeetings: [],
  // 직원변경 14일 점검: 예외 판단·메모({ id, key, … })
  staffChanges: [],
  // 일정계획에서 뽑은 달별 「수급자-요양보호사 방문일」 스냅샷(직원변경 감지용)
  careSnaps: [],
};
const TABLE = "center_records";
const MAX_AUTO_DELETES = 10;
const clone = (x) => JSON.parse(JSON.stringify(x));
const sigOf = (rec) => crypto.createHash("sha1").update(JSON.stringify(rec)).digest("hex");
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

let ctx = null; // { getDb, who, cacheFile }
let data = clone(EMPTY);
let baseline = new Map(); // id -> { sig, rev }  (rev = 서버가 알려 준 updated_at)
let mode = "local"; // server | offline | local
let lastError = "";
let notes = []; // 사용자에게 알릴 말(충돌 등)
let rev = 0; // 다른 직원의 변경으로 기록이 바뀔 때마다 올라가는 번호(화면이 새로 불러올 때 씁니다)
let timer = null;
let loop = null;
let pushing = false;
let again = false;

/* ── 기록 ↔ 서버 줄 ─────────────────────────────────────────── */

/** API 키는 서버에 올리지 않습니다(설정 파일의 키를 씁니다). */
function cleanCenter(c) {
  const { claudeApiKey, ...rest } = c || {};
  void claudeApiKey;
  return rest;
}

function flatten(d) {
  const m = new Map();
  m.set("center", { id: "center", kind: "center", year: null, period: null, data: cleanCenter(d.center) });
  for (const kind of ARRAYS) {
    for (const rec of d[kind] || []) {
      if (!rec || !rec.id) continue;
      const p = rec.month ?? rec.quarter ?? rec.half ?? rec.period;
      m.set(rec.id, { id: rec.id, kind, year: Number.isInteger(rec.year) ? rec.year : null, period: Number.isInteger(p) ? p : null, data: rec });
    }
  }
  return m;
}

function assemble(m, keepKey) {
  const d = clone(EMPTY);
  if (keepKey) d.center = Object.assign(d.center, keepKey);
  const rows = [...m.values()];
  const c = rows.find((r) => r.kind === "center");
  if (c) d.center = Object.assign(d.center, c.data);
  for (const kind of ARRAYS) d[kind] = rows.filter((r) => r.kind === kind).map((r) => r.data);
  return d;
}

/* ── 이 PC 캐시 ─────────────────────────────────────────────── */

function writeCache() {
  try {
    fs.mkdirSync(path.dirname(ctx.cacheFile), { recursive: true });
    fs.writeFileSync(ctx.cacheFile, JSON.stringify({ savedAt: new Date().toISOString(), data, baseline: [...baseline] }), "utf8");
  } catch (e) {
    /* 캐시를 못 써도 서버 저장은 계속합니다 */
  }
}

function readCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(ctx.cacheFile, "utf8"));
    data = Object.assign(clone(EMPTY), raw.data || {});
    baseline = new Map(raw.baseline || []);
    return true;
  } catch (e) {
    return false;
  }
}

/* ── 서버 읽기·쓰기 ─────────────────────────────────────────── */

const missingTable = (e) => !!e && (e.code === "PGRST205" || e.code === "42P01" || /Could not find the table|does not exist|schema cache/i.test(e.message || ""));

async function fetchAll(db) {
  const out = new Map();
  for (let from = 0; ; from += 500) {
    const { data: rows, error } = await db.from(TABLE).select("id, kind, year, period, data, updated_at").order("id", { ascending: true }).range(from, from + 499);
    if (error) {
      if (missingTable(error)) return null;
      throw new Error(error.message);
    }
    for (const r of rows || []) out.set(r.id, r);
    if (!rows || rows.length < 500) break;
  }
  return out;
}

/** 서버의 최신 기록을 가져와 합칩니다. */
async function pull() {
  const db = ctx.getDb();
  const remote = await fetchAll(db);
  if (remote === null) { mode = "local"; lastError = "서버 표(center_records)가 아직 없습니다. 마이그레이션 0024 를 실행하면 서버 공유로 바뀝니다."; return false; }
  const local = flatten(data);
  const next = new Map(local);
  for (const [id, r] of remote) {
    const rsig = sigOf(r.data);
    const b = baseline.get(id);
    const l = local.get(id);
    const take = () => { next.set(id, { id, kind: r.kind, year: r.year, period: r.period, data: r.data }); baseline.set(id, { sig: rsig, rev: r.updated_at }); };
    if (!l) { if (b) continue; take(); continue; } // b 가 있는데 로컬에 없으면 내가 지운 것(곧 서버에서도 지움)
    const lsig = sigOf(l.data);
    // 처음 열 때의 빈 기관 정보(기본값)는 내가 고친 것이 아니므로 서버 것을 그대로 받습니다.
    const untouchedDefault = !b && id === "center" && lsig === sigOf(cleanCenter(EMPTY.center));
    const localChanged = !untouchedDefault && (!b || lsig !== b.sig);
    if (!localChanged) { if (lsig !== rsig) take(); else baseline.set(id, { sig: rsig, rev: r.updated_at }); continue; }
    if (b && b.rev === r.updated_at) continue; // 내가 고친 것만 있음 → 올릴 대상
    if (lsig === rsig) { baseline.set(id, { sig: rsig, rev: r.updated_at }); continue; } // 같은 내용으로 둘 다 고침
    notes.push(`다른 직원이 먼저 고친 기록이 있어 서버 내용으로 바꿨습니다(${r.kind} · ${(r.data && (r.data.dateText || r.data.name || r.data.year)) || id}).`);
    take();
  }
  for (const [id, b] of [...baseline]) {
    if (remote.has(id)) continue;
    const l = local.get(id);
    if (l && sigOf(l.data) !== b.sig) baseline.delete(id); // 내가 고친 기록인데 서버에서 지워졌으면 다시 올림
    else { next.delete(id); baseline.delete(id); } // 다른 직원이 지운 기록
  }
  const beforeJson = JSON.stringify(data);
  data = assemble(next, null);
  if (JSON.stringify(data) !== beforeJson) rev++;
  writeCache();
  return true;
}

/** 바뀐 기록만 서버에 올립니다. */
async function push() {
  if (pushing) { again = true; return; }
  pushing = true;
  try {
    const db = ctx.getDb();
    const who = ctx.who();
    const local = flatten(data);
    const ups = [];
    for (const [id, l] of local) {
      const sig = sigOf(l.data);
      const b = baseline.get(id);
      if (!b || b.sig !== sig) ups.push({ l, b, sig });
    }
    const dels = [...baseline.keys()].filter((id) => !local.has(id));
    if (dels.length > MAX_AUTO_DELETES) {
      lastError = `한꺼번에 ${dels.length}건을 지우려는 변경은 서버에 올리지 않았습니다(실수 방지). 필요하면 서버에서 직접 정리하십시오.`;
      notes.push(lastError);
      // 지우려던 기록은 서버 기준으로 되살립니다.
      for (const id of dels) baseline.delete(id);
      await pull();
      return;
    }
    const fresh = ups.filter((u) => !u.b);
    const changed = ups.filter((u) => u.b);
    for (let i = 0; i < fresh.length; i += 100) {
      const part = fresh.slice(i, i + 100);
      const { data: res, error } = await db.from(TABLE).insert(part.map((u) => ({ id: u.l.id, kind: u.l.kind, year: u.l.year, period: u.l.period, data: u.l.data, updated_by: who }))).select("id, updated_at");
      if (error) {
        if (missingTable(error)) { mode = "local"; lastError = "서버 표(center_records)가 아직 없습니다."; return; }
        if (/duplicate key/i.test(error.message)) { await pull(); again = true; return; }
        throw new Error(error.message);
      }
      for (const r of res || []) { const u = part.find((x) => x.l.id === r.id); if (u) baseline.set(r.id, { sig: u.sig, rev: r.updated_at }); }
    }
    for (const u of changed) {
      const { data: res, error } = await db.from(TABLE).update({ kind: u.l.kind, year: u.l.year, period: u.l.period, data: u.l.data, updated_by: who }).eq("id", u.l.id).eq("updated_at", u.b.rev).select("id, updated_at");
      if (error) throw new Error(error.message);
      if (res && res.length) { baseline.set(u.l.id, { sig: u.sig, rev: res[0].updated_at }); continue; }
      // 그 사이 서버 기록이 바뀌었거나 지워졌습니다 → 서버 것으로 맞추고 알림
      const { data: cur } = await db.from(TABLE).select("id, kind, year, period, data, updated_at").eq("id", u.l.id).maybeSingle();
      if (cur) {
        notes.push(`다른 직원이 먼저 고친 기록이 있어 서버 내용으로 바꿨습니다(${cur.kind} · ${(cur.data && (cur.data.dateText || cur.data.name || cur.data.year)) || cur.id}).`);
        const rows = flatten(data);
        rows.set(cur.id, { id: cur.id, kind: cur.kind, year: cur.year, period: cur.period, data: cur.data });
        data = assemble(rows, null);
        rev++;
        baseline.set(cur.id, { sig: sigOf(cur.data), rev: cur.updated_at });
      } else baseline.delete(u.l.id); // 서버에서 지워졌으면 다음 바퀴에 새 기록으로 다시 올림
      again = true;
    }
    for (let i = 0; i < dels.length; i += 100) {
      const part = dels.slice(i, i + 100);
      const { error } = await db.from(TABLE).delete().in("id", part);
      if (error) throw new Error(error.message);
      for (const id of part) baseline.delete(id);
    }
    mode = "server";
    lastError = "";
    writeCache();
  } catch (e) {
    mode = "offline";
    lastError = e instanceof Error ? e.message : String(e);
  } finally {
    pushing = false;
    if (again) { again = false; schedule(300); }
  }
}

function schedule(ms) {
  if (!ctx) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void push(); }, ms ?? 800);
}

/* ── 겉에서 쓰는 모양 ──────────────────────────────────────── */

/** ctx: { getDb(), who(), cacheFile } */
function init(c) {
  ctx = c;
  readCache();
}

/** 서버와 한 번 맞춥니다(열 때). 서버에 못 닿으면 캐시로 계속합니다. */
async function ready() {
  if (!ctx) return;
  try {
    const ok = await pull();
    if (ok) { await push(); mode = pushing ? mode : (lastError ? "offline" : "server"); }
  } catch (e) {
    mode = "offline";
    lastError = e instanceof Error ? e.message : String(e);
  }
  if (!loop) {
    loop = setInterval(() => { void (async () => { try { if (await pull()) await push(); } catch (e) { mode = "offline"; lastError = e instanceof Error ? e.message : String(e); } })(); }, 90000);
    if (loop.unref) loop.unref();
  }
}

function load() {
  return clone(data);
}

function save(d) {
  data = Object.assign(clone(EMPTY), clone(d || {}));
  writeCache();
  schedule();
}

/** 백업 파일 등을 가져올 때: 서버·이 PC 의 기록을 지우지 않고, 같은 id 는 덮어쓰고 없는 id 는 덧붙입니다. */
function merge(d) {
  const cur = flatten(data);
  const inc = flatten(Object.assign(clone(EMPTY), d || {}));
  for (const [id, r] of inc) if (id !== "center") cur.set(id, r);
  const keep = data.center;
  data = assemble(cur, null);
  data.center = Object.assign({}, EMPTY.center, keep, (d && d.center) ? cleanCenter(d.center) : {});
  writeCache();
  schedule();
}

function status() {
  const local = flatten(data);
  let pending = 0;
  for (const [id, l] of local) { const b = baseline.get(id); if (!b || b.sig !== sigOf(l.data)) pending++; }
  pending += [...baseline.keys()].filter((id) => !local.has(id)).length;
  const n = notes.splice(0, notes.length);
  return { mode, pending, lastError, notes: n, rev };
}

/** 한 번에 서버로 올립니다(이관용). */
async function flush() {
  await push();
  return status();
}

module.exports = { init, ready, load, save, merge, status, flush, pull, newId, EMPTY, ARRAYS, flatten };
