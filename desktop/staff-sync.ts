// 직원 명단(포털 「직원_다운로드」)을 평가 길잡이 앱의 직원 목록(profiles)에 맞춥니다.
//
//   - 이름 + 전화번호가 같으면 같은 사람으로 보고 정보를 맞춥니다(생년월일은 양식에 없습니다).
//     선생님이 앱에서 처음 연결할 때 입력한 생년월일은 서버가 그때 저장합니다.
//   - 명단에 있는데 앱에 없으면 앱 전용 계정으로 새로 등록합니다(웹 로그인 없음, 앱 자체 가입과 같은 방식).
//   - 이름은 같은데 전화번호가 다르면 같은 사람인지 알 수 없으므로 건드리지 않고 알려 드립니다.
//   - 명단에 없는 직원은 알려 드리기만 합니다(원하면 퇴사 처리).
//   - 미리보기(apply=false)는 DB 에 아무것도 쓰지 않습니다.

import type { SupabaseClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import type { SyncLog } from "./schedule-sync";
import type { RosterRow } from "./staff-roster";

const STAFF_EMAIL_DOMAIN = "osam-staff.local";
const nm = (s: string) => (s ?? "").replace(/\s/g, "");

export type Profile = {
  id: string;
  name: string;
  role: string;
  is_active: boolean;
  phone: string | null;
  birth_yymmdd: string | null;
  hired_at: string | null;
  registered_via: string | null;
  created_at: string | null;
  kin_care?: boolean | null;
  health_checked_at?: string | null;
};

type Item =
  | { kind: "create"; row: RosterRow; role: "employee" | "social_worker" }
  | { kind: "update"; row: RosterRow; p: Profile; patch: Record<string, unknown>; notes: string[] }
  | { kind: "same"; row: RosterRow; p: Profile }
  | { kind: "skip"; row: RosterRow; why: string };

export type StaffPlan = {
  items: Item[];
  missing: Profile[];
  /** 0017 마이그레이션(친족케어·건강검진 칸)이 DB 에 있는가 */
  hasExtraCols: boolean;
  counts: { create: number; update: number; same: number; skip: number; missing: number };
};

const BASE_COLS = "id, name, role, is_active, phone, birth_yymmdd, hired_at, registered_via, created_at";
const EXTRA_COLS = ", kin_care, health_checked_at";

export async function loadProfiles(db: SupabaseClient): Promise<{ list: Profile[]; hasExtraCols: boolean }> {
  const ask = (cols: string) =>
    db.from("profiles").select(cols).in("role", ["employee", "social_worker", "admin"]) as unknown as Promise<{
      data: Profile[] | null;
      error: { message: string } | null;
    }>;
  let r = await ask(BASE_COLS + EXTRA_COLS);
  let hasExtraCols = true;
  if (r.error && /kin_care|health_checked_at|column/i.test(r.error.message)) {
    hasExtraCols = false;
    r = await ask(BASE_COLS);
  }
  if (r.error) throw new Error("직원 목록을 읽지 못했습니다: " + r.error.message);
  return { list: r.data ?? [], hasExtraCols };
}

/** KST 기준 날짜(YYYY-MM-DD) */
const kstDate = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date(iso)) : "";

/**
 * 명단과 DB 를 견줘 무엇을 할지 계획합니다.
 * scheduleRoles: 일정계획의 종사자구분이 「사회복지사」인 사람 이름(사회복지사 역할 부여에 씁니다).
 */
export async function planStaff(db: SupabaseClient, rows: RosterRow[], socialWorkers: Set<string>): Promise<StaffPlan> {
  const { list, hasExtraCols } = await loadProfiles(db);
  const byName = new Map<string, Profile[]>();
  for (const p of list) {
    const k = nm(p.name);
    byName.set(k, [...(byName.get(k) ?? []), p]);
  }
  const items: Item[] = [];
  const used = new Set<string>();

  for (const row of rows) {
    const cands = (byName.get(nm(row.name)) ?? []).filter((p) => !used.has(p.id));
    const sameNameAll = byName.get(nm(row.name)) ?? [];
    let p: Profile | undefined;
    if (cands.length) {
      const exact = cands.filter((c) => c.phone === row.phone);
      const blank = cands.filter((c) => !c.phone);
      if (exact.length === 1) p = exact[0];
      else if (exact.length > 1) {
        items.push({ kind: "skip", row, why: "같은 이름·전화번호의 직원이 앱에 여러 명 있어 건너뜁니다." });
        continue;
      } else if (blank.length === 1 && cands.length === 1) p = blank[0];
      else {
        items.push({ kind: "skip", row, why: "앱에 같은 이름이 있으나 전화번호가 달라 같은 사람인지 알 수 없습니다(번호가 바뀌었다면 관리자 웹에서 고쳐 주십시오)." });
        continue;
      }
    } else if (sameNameAll.length) {
      items.push({ kind: "skip", row, why: "같은 이름이 이미 다른 줄과 연결되어 있어 건너뜁니다(동명이인 확인 필요)." });
      continue;
    }

    if (!p) {
      const role = row.role ?? (socialWorkers.has(nm(row.name)) ? "social_worker" : "employee");
      items.push({ kind: "create", row, role });
      continue;
    }
    used.add(p.id);

    const patch: Record<string, unknown> = {};
    const notes: string[] = [];
    if (!p.phone) { patch.phone = row.phone; notes.push("전화번호 입력"); }
    if (!p.is_active) { patch.is_active = true; notes.push("재직으로 되돌림"); }
    if (p.role !== "admin") {
      const wantSw = row.role === "social_worker" || socialWorkers.has(nm(row.name));
      if (wantSw && p.role !== "social_worker") { patch.role = "social_worker"; notes.push("역할을 사회복지사로"); }
    }
    if (hasExtraCols) {
      if (!!p.kin_care !== row.kinCare) { patch.kin_care = row.kinCare; notes.push(`친족케어 ${row.kinCare ? "○" : "해제"}`); }
      if (row.healthCheckedAt && p.health_checked_at !== row.healthCheckedAt) {
        patch.health_checked_at = row.healthCheckedAt;
        notes.push(`건강검진 ${row.healthCheckedAt}`);
      }
    }
    if (row.birth && !p.birth_yymmdd) { patch.birth_yymmdd = row.birth; notes.push("생년월일 입력"); }
    if (row.hiredAt) {
      if (p.hired_at !== row.hiredAt) { patch.hired_at = row.hiredAt; notes.push(`입사일 ${row.hiredAt}`); }
    } else if (p.registered_via === "app" && p.hired_at && p.hired_at === kstDate(p.created_at)) {
      // 앱으로 가입한 날짜가 입사일로 들어가 있던 것(신입직원 교육 대상으로 잘못 잡힘) — 비웁니다.
      patch.hired_at = null;
      notes.push(`가입일(${p.hired_at})이 들어 있던 입사일 비움`);
    }
    items.push(Object.keys(patch).length ? { kind: "update", row, p, patch, notes } : { kind: "same", row, p });
  }

  const matchedIds = new Set(items.flatMap((i) => ("p" in i ? [i.p.id] : [])));
  const missing = list.filter((p) => p.role !== "admin" && p.is_active && !matchedIds.has(p.id));
  const counts = {
    create: items.filter((i) => i.kind === "create").length,
    update: items.filter((i) => i.kind === "update").length,
    same: items.filter((i) => i.kind === "same").length,
    skip: items.filter((i) => i.kind === "skip").length,
    missing: missing.length,
  };
  return { items, missing, hasExtraCols, counts };
}

const roleText = (r: string) => (r === "social_worker" ? "사회복지사" : r === "admin" ? "관리자" : "직원");

/** 계획을 기록에 한 줄씩 적습니다(미리보기·적용 공통). */
export function logPlan(plan: StaffPlan, log: (l: SyncLog) => void, applying: boolean): void {
  const c = plan.counts;
  log({
    kind: "info",
    text: `[직원] ${applying ? "적용 계획" : "미리보기"}: 새로 등록 ${c.create}명 · 정보 맞춤 ${c.update}명 · 이미 같음 ${c.same}명 · 건너뜀 ${c.skip}명 · 명단에 없는 앱 직원 ${c.missing}명`,
  });
  if (!plan.hasExtraCols) {
    log({ kind: "warn", text: "[직원] DB 에 친족케어·건강검진 칸이 아직 없어 두 항목은 올리지 않습니다(마이그레이션 0017 실행 후 다시 연동하면 채워집니다)." });
  }
  for (const i of plan.items) {
    if (i.kind === "create") log({ kind: "info", text: `[직원] 새로 등록: ${i.row.name} (${roleText(i.role)}${i.row.kinCare ? ", 친족케어" : ""}${i.row.healthCheckedAt ? ", 건강검진 " + i.row.healthCheckedAt : ""})` });
    else if (i.kind === "update") log({ kind: "info", text: `[직원] 맞춤: ${i.row.name} — ${i.notes.join(", ")}` });
    else if (i.kind === "skip") log({ kind: "warn", text: `[직원] 건너뜀: ${i.row.name} — ${i.why}` });
  }
  for (const p of plan.missing) {
    log({ kind: "warn", text: `[직원] 명단에 없음: ${p.name} (${roleText(p.role)}${p.registered_via === "app" ? ", 앱 가입" : ""}) — 퇴사자라면 「명단에 없는 직원은 퇴사 처리」를 켜고 연동하십시오.` });
  }
}

export type NewStaff = {
  name: string;
  role: "employee" | "social_worker";
  phone: string;
  birth?: string | null;
  hiredAt?: string | null;
  kinCare?: boolean;
  healthCheckedAt?: string | null;
};

/**
 * 앱 전용 계정 + 직원 프로필을 새로 만듭니다(앱 자체 가입과 같은 방식: 웹 로그인용 아이디·비밀번호는 쓰지 않음).
 * 입사일은 주어지지 않으면 비워 둡니다(가입일을 넣지 않음). 실패하면 만든 계정을 지웁니다.
 */
export async function createStaffAccount(db: SupabaseClient, n: NewStaff, hasExtraCols: boolean): Promise<{ id?: string; error?: string }> {
  const u = await db.auth.admin.createUser({
    email: `app-${randomBytes(6).toString("hex")}@${STAFF_EMAIL_DOMAIN}`,
    password: randomBytes(24).toString("base64url"),
    email_confirm: true,
  });
  if (u.error || !u.data.user) return { error: "계정을 만들지 못했습니다: " + (u.error?.message ?? "알 수 없음") };
  const row: Record<string, unknown> = {
    id: u.data.user.id,
    name: n.name,
    role: n.role,
    is_active: true,
    phone: n.phone,
    birth_yymmdd: n.birth || null,
    hired_at: n.hiredAt || null,
    registered_via: "roster",
  };
  if (hasExtraCols) {
    row.kin_care = !!n.kinCare;
    row.health_checked_at = n.healthCheckedAt || null;
  }
  const ins = await db.from("profiles").insert(row);
  if (ins.error) {
    await db.auth.admin.deleteUser(u.data.user.id);
    return { error: ins.error.message };
  }
  return { id: u.data.user.id };
}

export type StaffApplyResult = { created: number; updated: number; deactivated: number; failed: number };

export async function applyStaff(
  db: SupabaseClient,
  plan: StaffPlan,
  opts: { deactivateMissing: boolean },
  log: (l: SyncLog) => void
): Promise<StaffApplyResult> {
  const res: StaffApplyResult = { created: 0, updated: 0, deactivated: 0, failed: 0 };

  for (const i of plan.items) {
    if (i.kind === "update") {
      const { error } = await db.from("profiles").update(i.patch).eq("id", i.p.id);
      if (error) { res.failed++; log({ kind: "error", text: `[직원] ${i.row.name} 맞춤 실패: ${error.message}` }); }
      else { res.updated++; log({ kind: "ok", text: `[직원] 맞췄습니다: ${i.row.name} — ${i.notes.join(", ")}` }); }
    } else if (i.kind === "create") {
      const c = await createStaffAccount(db, {
        name: i.row.name, role: i.role, phone: i.row.phone, birth: i.row.birth, hiredAt: i.row.hiredAt,
        kinCare: i.row.kinCare, healthCheckedAt: i.row.healthCheckedAt,
      }, plan.hasExtraCols);
      if (c.error) {
        res.failed++;
        log({ kind: "error", text: `[직원] ${i.row.name} 등록 실패: ${c.error}` });
      } else {
        res.created++;
        log({ kind: "ok", text: `[직원] 등록했습니다: ${i.row.name} (${roleText(i.role)})` });
      }
    }
  }

  if (opts.deactivateMissing) {
    for (const p of plan.missing) {
      const { error } = await db.from("profiles").update({ is_active: false }).eq("id", p.id);
      if (error) { res.failed++; log({ kind: "error", text: `[직원] ${p.name} 퇴사 처리 실패: ${error.message}` }); continue; }
      await db.from("guide_devices").update({ revoked_at: new Date().toISOString() }).eq("employee_id", p.id).is("revoked_at", null);
      res.deactivated++;
      log({ kind: "ok", text: `[직원] 퇴사 처리: ${p.name} (앱 연결도 해제)` });
    }
  }
  log({
    kind: res.failed ? "warn" : "ok",
    text: `[직원] 끝: 새로 등록 ${res.created}명 · 맞춤 ${res.updated}명 · 퇴사 처리 ${res.deactivated}명` + (res.failed ? ` · 실패 ${res.failed}건` : ""),
  });
  return res;
}
