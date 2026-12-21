// 수급자 기준표를 서버(Supabase ref_table_rows)에서 직원들이 함께 쓰는 방식.
//
// 표 한 장을 통째로 덮어쓰지 않고 「줄 단위」로 저장합니다. 두 사람이 서로 다른 어르신 줄을 고치면 둘 다 반영되고,
// 같은 줄을 서로 다르게 고쳤을 때만 먼저 저장한 사람의 것을 두고 나중 사람에게 알립니다.
// 저장할 때마다 바로 앞 판을 ref_table_history 에 통째로 남기고(최근 60판) 되돌릴 수 있습니다.
// 서버 표(마이그레이션 0023)가 아직 없으면 null 을 돌려주고, 부르는 쪽이 이 PC 의 파일 표를 씁니다.

import type { SupabaseClient } from "@supabase/supabase-js";
import { emptyRow, normRow, REF_COLUMNS, type HistoryItem, type RefKey, type RefRow } from "./reftable";

const MAX_HISTORY = 60;
const KEYS = REF_COLUMNS.map((c) => c.key);

/** 앱의 칸 이름 ↔ 서버 열 이름(두 곳만 다릅니다) */
const COL: Partial<Record<RefKey, string>> = { contractMin: "contract_min", planNote: "plan_note" };
const colOf = (k: RefKey) => COL[k] ?? k;

export type SharedRow = RefRow & { id?: string };

const isMissing = (e: { message?: string; code?: string } | null | undefined) =>
  !!e && (e.code === "PGRST205" || e.code === "42P01" || /Could not find the table|does not exist|schema cache/i.test(e.message ?? ""));

const clean = (r: RefRow): RefRow => Object.fromEntries(KEYS.map((k) => [k, String(r[k] ?? "").trim()])) as unknown as RefRow;
const sig = (r: RefRow) => JSON.stringify(KEYS.map((k) => String(r[k] ?? "").trim()));

type DbRow = Record<string, unknown> & { id: string; sort_order: number };
const fromDb = (d: DbRow): SharedRow => {
  const r = emptyRow() as unknown as Record<string, string>;
  for (const k of KEYS) r[k] = String(d[colOf(k)] ?? "");
  return { ...normRow(r as unknown as RefRow), id: d.id };
};
const toDb = (r: RefRow, order: number, by: string): Record<string, unknown> => {
  const o: Record<string, unknown> = { sort_order: order, updated_by: by };
  for (const k of KEYS) o[colOf(k)] = String(r[k] ?? "").trim();
  return o;
};

/** 마지막으로 화면에 올려 준 표의 내용(줄 id → 내용). 저장할 때 「내가 본 모습」과 견줘 누가 무엇을 고쳤는지 가립니다. */
let baseline = new Map<string, string>();

async function fetchAll(db: SupabaseClient): Promise<{ rows: (SharedRow & { sort: number })[]; missing: boolean }> {
  const { data, error } = await db.from("ref_table_rows").select("*").order("sort_order", { ascending: true }).order("name", { ascending: true }).limit(5000);
  if (error) {
    if (isMissing(error)) return { rows: [], missing: true };
    throw new Error("서버 기준표를 읽지 못했습니다: " + error.message);
  }
  return { rows: ((data ?? []) as DbRow[]).map((d) => ({ ...fromDb(d), sort: d.sort_order })), missing: false };
}

/** 서버 표를 읽습니다. 서버 표가 없으면 null. track 이면 이 모습을 「내가 본 표」로 기억합니다(편집창이 불러올 때). */
export async function loadShared(db: SupabaseClient, track = false): Promise<SharedRow[] | null> {
  const { rows, missing } = await fetchAll(db);
  if (missing) return null;
  const out = rows.map(({ sort: _s, ...r }) => { void _s; return r as SharedRow; });
  if (track) baseline = new Map(out.map((r) => [r.id as string, sig(r)]));
  return out;
}

export type SaveReport = { saved: number; inserted: number; updated: number; deleted: number; conflicts: string[]; keptRows: string[] };

async function pushHistory(db: SupabaseClient, current: SharedRow[], reason: string, by: string): Promise<void> {
  if (!current.length) return;
  const { data: last } = await db.from("ref_table_rows").select("updated_at").order("updated_at", { ascending: false }).limit(1);
  await db.from("ref_table_history").insert({
    saved_by: by, reason: reason.slice(0, 60), row_count: current.length,
    version_saved_at: (last?.[0] as { updated_at?: string } | undefined)?.updated_at ?? null,
    rows: current.map(({ id, ...r }) => ({ id, ...clean(r as RefRow) })),
  });
  const { data: old } = await db.from("ref_table_history").select("id").order("saved_at", { ascending: false }).range(MAX_HISTORY, MAX_HISTORY + 200);
  const ids = ((old ?? []) as { id: string }[]).map((o) => o.id);
  if (ids.length) await db.from("ref_table_history").delete().in("id", ids);
}

/**
 * 편집한 표를 줄 단위로 저장합니다.
 *   - id 없는 줄 = 새 줄 → 추가
 *   - id 있고 내용이 내가 본 것과 달라졌으면 → 고침. 그 사이 다른 사람이 같은 줄을 다르게 고쳤으면 건드리지 않고 알림.
 *   - 내가 본 표에 있었는데 지금 표에서 빠진 줄 → 삭제(그 사이 다른 사람이 고친 줄은 남김)
 */
export async function saveShared(db: SupabaseClient, rows: SharedRow[], reason: string, by: string): Promise<SaveReport | null> {
  const { rows: current, missing } = await fetchAll(db);
  if (missing) return null;
  const cur = new Map(current.map((c) => [c.id as string, c]));
  const submitted = rows.filter((r) => String(r.name ?? "").trim());
  const submittedIds = new Set(submitted.map((r) => r.id).filter(Boolean) as string[]);

  const toInsert: { row: RefRow; order: number }[] = [];
  const toUpdate: { id: string; row: RefRow; order: number; content: boolean }[] = [];
  const toDelete: string[] = [];
  const conflicts: string[] = [];
  const keptRows: string[] = [];

  submitted.forEach((r, order) => {
    const row = clean(r);
    const id = r.id;
    if (!id) { toInsert.push({ row, order }); return; }
    const c = cur.get(id);
    const b = baseline.get(id);
    if (!c) {
      // 내가 편집하는 사이 다른 사람이 지운 줄: 내가 고쳤다면 다시 살려 둡니다.
      if (b === undefined || sig(row) !== b) toInsert.push({ row, order });
      return;
    }
    const mineChanged = b === undefined || sig(row) !== b;
    if (mineChanged) {
      const remoteChanged = b !== undefined && sig(c) !== b;
      if (remoteChanged && sig(c) !== sig(row)) { conflicts.push(row.name); return; }
      if (sig(c) !== sig(row)) toUpdate.push({ id, row, order, content: true });
    }
    if (c.sort !== order && !toUpdate.some((u) => u.id === id)) toUpdate.push({ id, row, order, content: false });
  });
  for (const [id, b] of baseline) {
    if (submittedIds.has(id)) continue;
    const c = cur.get(id);
    if (!c) continue;
    if (sig(c) !== b) keptRows.push(c.name); // 내가 보는 사이 다른 사람이 고친 줄은 지우지 않습니다.
    else toDelete.push(id);
  }

  const contentChanges = toInsert.length + toUpdate.filter((u) => u.content).length + toDelete.length;
  if (contentChanges) await pushHistory(db, current.map(({ sort: _s, ...r }) => { void _s; return r as SharedRow; }), reason + " 직전", by);

  if (toInsert.length) {
    const { error } = await db.from("ref_table_rows").insert(toInsert.map((x) => toDb(x.row, x.order, by)));
    if (error) throw new Error("새 줄을 저장하지 못했습니다: " + error.message);
  }
  for (const u of toUpdate) {
    const patch = u.content ? toDb(u.row, u.order, by) : { sort_order: u.order };
    const { error } = await db.from("ref_table_rows").update(patch).eq("id", u.id);
    if (error) throw new Error(`${u.row.name} 줄을 저장하지 못했습니다: ${error.message}`);
  }
  if (toDelete.length) {
    const { error } = await db.from("ref_table_rows").delete().in("id", toDelete);
    if (error) throw new Error("줄을 지우지 못했습니다: " + error.message);
  }
  const after = await fetchAll(db);
  return { saved: after.rows.length, inserted: toInsert.length, updated: toUpdate.filter((u) => u.content).length, deleted: toDelete.length, conflicts, keptRows };
}

/** 이 PC 의 파일 표를 서버 표로 올립니다(서버 표가 비어 있을 때 한 번). */
export async function uploadLocalToShared(db: SupabaseClient, local: RefRow[], by: string): Promise<{ ok: boolean; message: string; count: number }> {
  const { rows, missing } = await fetchAll(db);
  if (missing) return { ok: false, message: "서버 기준표가 아직 없습니다. 마이그레이션 0023 을 먼저 실행하십시오.", count: 0 };
  if (rows.length) return { ok: false, message: `서버 기준표에 이미 ${rows.length}줄이 있어 올리지 않았습니다.`, count: rows.length };
  const valid = local.filter((r) => r.name.trim());
  if (!valid.length) return { ok: false, message: "올릴 줄이 없습니다.", count: 0 };
  const { error } = await db.from("ref_table_rows").insert(valid.map((r, i) => toDb(clean(r), i, by)));
  if (error) return { ok: false, message: "올리지 못했습니다: " + error.message, count: 0 };
  return { ok: true, message: `이 PC 의 기준표 ${valid.length}줄을 서버에 올렸습니다.`, count: valid.length };
}

const fmt = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** 되돌릴 수 있는 이전 판 목록(최근 것부터). */
export async function listHistoryShared(db: SupabaseClient): Promise<HistoryItem[] | null> {
  const { data, error } = await db.from("ref_table_history").select("id, saved_at, saved_by, reason, row_count, version_saved_at").order("saved_at", { ascending: false }).limit(MAX_HISTORY);
  if (error) { if (isMissing(error)) return null; throw new Error("이력을 읽지 못했습니다: " + error.message); }
  return ((data ?? []) as { id: string; saved_at: string; saved_by: string; reason: string; row_count: number; version_saved_at: string | null }[]).map((h) => ({
    id: h.id,
    replacedAt: fmt(h.saved_at),
    reason: `${h.reason}${h.saved_by ? " · " + h.saved_by : ""}`,
    versionSavedAt: h.version_saved_at ?? "",
    rows: h.row_count,
  }));
}

/** 이전 판으로 되돌립니다. 되돌리기 직전 판도 이력에 남기므로 다시 되돌릴 수 있습니다. 되돌린 표를 돌려줍니다. */
export async function restoreHistoryShared(db: SupabaseClient, id: string, by: string): Promise<SharedRow[] | null> {
  const { data, error } = await db.from("ref_table_history").select("rows").eq("id", id).maybeSingle();
  if (error) { if (isMissing(error)) return null; throw new Error("이력을 읽지 못했습니다: " + error.message); }
  if (!data) return [];
  const snap = ((data as { rows: (RefRow & { id?: string })[] }).rows ?? []).map((r) => normRow({ ...emptyRow(), ...r }));
  const { rows: current } = await fetchAll(db);
  await pushHistory(db, current.map(({ sort: _s, ...r }) => { void _s; return r as SharedRow; }), "되돌리기 직전", by);
  if (current.length) {
    const { error: de } = await db.from("ref_table_rows").delete().in("id", current.map((c) => c.id as string));
    if (de) throw new Error("현재 표를 비우지 못했습니다: " + de.message);
  }
  if (snap.length) {
    const { error: ie } = await db.from("ref_table_rows").insert(snap.map((r, i) => toDb(clean(r), i, by)));
    if (ie) throw new Error("이전 판을 넣지 못했습니다: " + ie.message);
  }
  return (await loadShared(db, true)) ?? [];
}
