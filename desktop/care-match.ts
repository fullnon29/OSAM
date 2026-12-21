// 일정계획의 「어르신 ↔ 방문 직원」 짝을 기준으로 선생님별 담당 어르신을 앱에 맞추고, 특이점을 가려냅니다.
//
//   - 담당: 이번 달 방문이 MIN_VISITS 회 이상인 짝(1~2회는 대체 방문으로 보고 담당에 넣지 않고 알립니다).
//   - 맞춤은 덧붙이기만 합니다. 선생님이 앱에 직접 적은 어르신·주의점은 지우거나 바꾸지 않습니다.
//   - 사회복지사 구분 직원의 방문은 담당 목록에 넣지 않습니다(사회복지사는 앱에서 모든 어르신을 봅니다).
//   - 미리보기(apply=false)는 DB 에 아무것도 쓰지 않습니다.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { SchedVisit } from "./schedule-plan";
import type { RosterRow } from "./staff-roster";
import type { SyncLog } from "./schedule-sync";

export const MIN_VISITS = 3;
const nm = (s: string) => (s ?? "").replace(/\s/g, "");

export type Anomaly = { kind: string; who: string; detail: string };

type Pair = { elder: string; staff: string; n: number; family: number; sw: boolean };

export type CarePlanStaff = {
  staff: string;
  profileId: string | null;
  /** 이미 앱에 있는 어르신 이름(선생님이 적은 것 포함) */
  existing: string[];
  /** 새로 덧붙일 어르신 */
  add: string[];
};

export type CarePlan = {
  staff: CarePlanStaff[];
  anomalies: Anomaly[];
  /** 앱에 아직 직원이 없어 건너뛴 직원 이름 */
  notRegistered: string[];
  /** 앱에 직원이 있는 선생님의 담당 짝 전체("선생님|어르신"). 처리한 짝을 기억하는 데 씁니다. */
  pairKeys: string[];
  counts: { staffWithCares: number; add: number; unregistered: number; anomalies: number };
};

function buildPairs(visits: SchedVisit[]): Pair[] {
  const m = new Map<string, Pair>();
  for (const v of visits) {
    const sw = /사회복지사/.test(v.staffType);
    const key = nm(v.elder) + "|" + nm(v.staff);
    const p = m.get(key) ?? { elder: v.elder, staff: v.staff, n: 0, family: 0, sw };
    p.n++;
    if (v.family) p.family++;
    if (sw) p.sw = true;
    m.set(key, p);
  }
  return [...m.values()];
}

/** 일정계획과 명단을 견줘 특이점을 모읍니다(DB 없이 계산만). */
export function findAnomalies(allVisits: SchedVisit[], roster: RosterRow[] | null, adminNames: Set<string>): Anomaly[] {
  const out: Anomaly[] = [];
  // 사회복지사 구분 직원은 일정(방문 직원)에 넣지 않으므로 어느 점검에도 넣지 않습니다.
  const swNames = new Set(allVisits.filter((v) => /사회복지사/.test(v.staffType)).map((v) => nm(v.staff)));
  const visits = allVisits.filter((v) => !swNames.has(nm(v.staff)));
  const pairs = buildPairs(visits);
  const care = pairs.filter((p) => !p.sw && p.n >= MIN_VISITS);
  const sub = pairs.filter((p) => !p.sw && p.n < MIN_VISITS);

  // 1. 한 어르신을 둘 이상이 나눠 맡음
  const byElder = new Map<string, Pair[]>();
  for (const p of pairs.filter((x) => !x.sw)) byElder.set(nm(p.elder), [...(byElder.get(nm(p.elder)) ?? []), p]);
  for (const [, list] of byElder) {
    if (list.length >= 2) {
      const sorted = [...list].sort((a, b) => b.n - a.n);
      out.push({ kind: "어르신을 여럿이 담당", who: sorted[0].elder, detail: sorted.map((p) => `${p.staff} ${p.n}회${p.family ? "(가족)" : ""}`).join(" · ") });
    }
  }
  // 2. 대체 방문(1~2회)
  for (const p of sub) {
    out.push({ kind: "대체 방문(담당에 넣지 않음)", who: p.staff, detail: `${p.elder} ${p.n}회 — 다른 선생님 대신 간 방문으로 보임` });
  }
  // 3. 담당 직원이 없는 어르신
  const withCare = new Set(care.map((p) => nm(p.elder)));
  for (const [k, list] of byElder) {
    if (!withCare.has(k)) out.push({ kind: "담당 선생님이 없는 어르신", who: list[0].elder, detail: `이번 달 방문이 ${list.map((p) => `${p.staff} ${p.n}회`).join(", ")} 뿐입니다(신규·종결·결원 확인).` });
  }
  // 4. 한 직원이 어르신 3명 이상
  const byStaff = new Map<string, Pair[]>();
  for (const p of care) byStaff.set(nm(p.staff), [...(byStaff.get(nm(p.staff)) ?? []), p]);
  for (const [, list] of byStaff) {
    if (list.length >= 3) out.push({ kind: "한 선생님이 어르신 3명 이상", who: list[0].staff, detail: list.map((p) => `${p.elder} ${p.n}회`).join(" · ") });
  }
  // 6. 한 어르신에 가족 직원 둘 이상
  const famByElder = new Map<string, Pair[]>();
  for (const p of pairs.filter((x) => x.family > 0)) famByElder.set(nm(p.elder), [...(famByElder.get(nm(p.elder)) ?? []), p]);
  for (const [, list] of famByElder) {
    if (list.length >= 2) out.push({ kind: "한 어르신에 가족 직원 둘 이상", who: list[0].elder, detail: list.map((p) => `${p.staff}(${p.n}회)`).join(" · ") });
  }
  // 7. 같은 직원의 같은 날 겹치는 방문
  const day = new Map<string, SchedVisit[]>();
  for (const v of visits) day.set(nm(v.staff) + "|" + v.date, [...(day.get(nm(v.staff) + "|" + v.date) ?? []), v]);
  for (const [, list] of day) {
    list.sort((a, b) => a.start.localeCompare(b.start));
    for (let i = 1; i < list.length; i++) {
      if (list[i].start < list[i - 1].end) {
        out.push({ kind: "같은 날 방문 시간이 겹침", who: list[i].staff, detail: `${list[i].date} ${list[i - 1].elder} ${list[i - 1].start}~${list[i - 1].end} / ${list[i].elder} ${list[i].start}~${list[i].end}` });
      }
    }
  }
  // 8. 명단과의 어긋남
  if (roster) {
    const sched = new Set(visits.map((v) => nm(v.staff)));
    const famStaff = new Set(visits.filter((v) => v.family).map((v) => nm(v.staff)));
    for (const r of roster) {
      const k = nm(r.name);
      if (swNames.has(k)) continue; // 사회복지사는 방문 직원 점검 대상이 아님
      if (!sched.has(k) && !adminNames.has(k)) out.push({ kind: "명단에는 있으나 이번 달 방문 없음", who: r.name, detail: r.kinCare ? "친족케어 ○" : "" });
      if (r.kinCare && sched.has(k) && !famStaff.has(k)) out.push({ kind: "친족케어 ○ 인데 가족 방문 표시 없음", who: r.name, detail: "" });
      if (!r.kinCare && famStaff.has(k)) out.push({ kind: "가족 방문 표시가 있는데 친족케어 아님", who: r.name, detail: "" });
    }
    const names = new Set(roster.map((r) => nm(r.name)));
    for (const s of new Set(visits.map((v) => v.staff))) { // 사회복지사 제외된 방문
      if (!names.has(nm(s))) out.push({ kind: "일정에는 있으나 직원 명단에 없음", who: s, detail: "" });
    }
  }
  return out;
}

/**
 * 담당 어르신 맞춤 계획. 앱에 아직 없는 직원(이름이 맞는 프로필이 없음)은 notRegistered 로 알리고 건너뜁니다.
 * 같은 이름이 둘 이상이면 어느 쪽인지 알 수 없어 건너뜁니다.
 */
export const pairKey = (staff: string, elder: string) => nm(staff) + "|" + nm(elder);

/**
 * skipPairs: 이미 한 번 처리한 짝(덧붙였거나 이미 있었던 것). 선생님이 앱에서 일부러 뺀 어르신이
 * 매일 다시 들어오지 않도록, 자동 실행은 이 짝을 건너뜁니다. 직접 누르는 실행은 비워 두고 부릅니다.
 */
export async function planCares(
  db: SupabaseClient,
  visits: SchedVisit[],
  roster: RosterRow[] | null,
  skipPairs?: Set<string>
): Promise<CarePlan> {
  const { data: profs, error } = await db.from("profiles").select("id, name, role, is_active").in("role", ["employee", "social_worker", "admin"]);
  if (error) throw new Error("직원 목록을 읽지 못했습니다: " + error.message);
  const byName = new Map<string, string | null>();
  const adminNames = new Set<string>();
  for (const p of profs ?? []) {
    if (p.role === "admin") adminNames.add(nm(p.name));
    if (!p.is_active || p.role === "admin") continue;
    const k = nm(p.name);
    byName.set(k, byName.has(k) ? null : (p.id as string));
  }

  const pairs = buildPairs(visits).filter((p) => !p.sw && p.n >= MIN_VISITS);
  const wanted = new Map<string, { staff: string; elders: Pair[] }>();
  for (const p of pairs) {
    const e = wanted.get(nm(p.staff)) ?? { staff: p.staff, elders: [] };
    e.elders.push(p);
    wanted.set(nm(p.staff), e);
  }

  const ids = [...wanted.keys()].map((k) => byName.get(k)).filter((x): x is string => !!x);
  const have = new Map<string, string[]>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error: ce } = await db.from("guide_staff_cares").select("employee_id, elder_name").in("employee_id", ids.slice(i, i + 100));
    if (ce) throw new Error("담당 어르신 목록을 읽지 못했습니다: " + ce.message);
    for (const r of data ?? []) have.set(r.employee_id as string, [...(have.get(r.employee_id as string) ?? []), String(r.elder_name)]);
  }

  const staff: CarePlanStaff[] = [];
  const notRegistered: string[] = [];
  const pairKeys: string[] = [];
  for (const [k, w] of wanted) {
    const id = byName.get(k) ?? null;
    if (!id) {
      notRegistered.push(w.staff);
      continue;
    }
    const existing = have.get(id) ?? [];
    const exist = new Set(existing.map(nm));
    for (const p of w.elders) pairKeys.push(pairKey(w.staff, p.elder));
    const add = w.elders
      .sort((a, b) => b.n - a.n)
      .map((p) => p.elder)
      .filter((e) => !exist.has(nm(e)) && !skipPairs?.has(pairKey(w.staff, e)));
    staff.push({ staff: w.staff, profileId: id, existing, add: add.slice(0, Math.max(0, 30 - existing.length)) });
  }
  const anomalies = findAnomalies(visits, roster, adminNames);
  return {
    staff,
    anomalies,
    notRegistered,
    pairKeys,
    counts: {
      staffWithCares: staff.filter((s) => s.add.length).length,
      add: staff.reduce((a, s) => a + s.add.length, 0),
      unregistered: notRegistered.length,
      anomalies: anomalies.length,
    },
  };
}

export function logCarePlan(plan: CarePlan, log: (l: SyncLog) => void, applying: boolean): void {
  const c = plan.counts;
  log({ kind: "info", text: `[담당] ${applying ? "적용 계획" : "미리보기"}: 어르신을 덧붙일 선생님 ${c.staffWithCares}명(어르신 ${c.add}건) · 앱에 아직 직원이 없어 건너뜀 ${c.unregistered}명 · 특이점 ${c.anomalies}건` });
  for (const s of plan.staff) {
    if (s.add.length) log({ kind: "info", text: `[담당] ${s.staff}: ${s.add.join(", ")} 추가${s.existing.length ? `(기존 ${s.existing.length}명은 그대로)` : ""}` });
  }
  if (plan.notRegistered.length) {
    log({ kind: "warn", text: `[담당] 앱에 직원이 없어 건너뜀: ${plan.notRegistered.join(", ")} — 「직원 명단 연동」으로 등록한 뒤 다시 실행하십시오.` });
  }
  for (const a of plan.anomalies) log({ kind: "warn", text: `[특이] ${a.kind} — ${a.who}${a.detail ? ": " + a.detail : ""}` });
}

/** 담당 어르신을 덧붙입니다(기존 줄은 그대로). */
export async function applyCares(db: SupabaseClient, plan: CarePlan, log: (l: SyncLog) => void): Promise<{ added: number; failed: number }> {
  let added = 0;
  let failed = 0;
  for (const s of plan.staff) {
    if (!s.profileId || !s.add.length) continue;
    const rows = s.add.map((e, i) => ({ employee_id: s.profileId, elder_name: e, cautions: null, sort_order: s.existing.length + i }));
    const { error } = await db.from("guide_staff_cares").insert(rows);
    if (error) {
      failed++;
      log({ kind: "error", text: `[담당] ${s.staff} 저장 실패: ${error.message}` });
    } else {
      added += rows.length;
      log({ kind: "ok", text: `[담당] ${s.staff}: ${s.add.join(", ")} 추가했습니다.` });
    }
  }
  log({ kind: failed ? "warn" : "ok", text: `[담당] 끝: 어르신 ${added}건을 덧붙였습니다.` + (failed ? ` 실패 ${failed}명(기록 확인)` : "") });
  return { added, failed };
}
