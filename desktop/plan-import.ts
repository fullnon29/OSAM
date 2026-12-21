// 포털에서 받은 계획서(plan-parse 결과)를 앱의 급여제공계획 표(guide_care_plans)에 반영합니다.
//
//   - 어르신마다 가장 최신 계획서 한 건만 유효합니다. 이미 더 늦은 적용기간의 계획서가 있으면 건너뜁니다.
//   - 같은 계획서(번호가 같음)를 다시 반영할 때는 센터가 정한 「노출」 지정과 코멘트를 그대로 둡니다.
//   - 새 계획서(번호가 바뀜)는 내용이 새로 들어오므로 모든 항목이 「숨김」으로 시작합니다(센터가 다시 골라 엽니다).
//     센터 코멘트는 그대로 둡니다. 이전 계획서는 기록(guide_care_plan_versions)으로 남깁니다.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { ParsedPlan } from "./plan-parse";

const key = (name: string) => String(name ?? "").replace(/\s/g, "");

type DbCaution = { text: string; visible: boolean; tag?: string };
type DbTime = { group?: string; label: string; cycle?: string; minutes: number; visible: boolean; goal?: string };

/** 선생님에게 보이는 내용만 뽑아 비교용 글로 */
const visibleSig = (planNo: string, from: string, to: string, cautions: DbCaution[], time: DbTime[], comment: string) =>
  JSON.stringify([
    planNo, from, to,
    cautions.filter((c) => c.visible && c.text.trim()).map((c) => c.text.trim()),
    time.filter((t) => t.visible && t.label.trim()).map((t) => [t.group ?? "", t.label.trim(), t.cycle ?? "", t.minutes]),
    comment.trim(),
  ]);

export type ImportStatus = "new" | "same" | "updated" | "newer-plan" | "skipped-old" | "error";

export async function importPlan(
  db: SupabaseClient,
  p: ParsedPlan,
  fetchedAt: string
): Promise<{ status: ImportStatus; message: string }> {
  const k = key(p.name);
  if (!k || !p.planNo) return { status: "error", message: "이름이나 계획서 번호가 없습니다." };

  const { data: old, error: oe } = await db.from("guide_care_plans").select("*").eq("elder_key", k).maybeSingle();
  if (oe) return { status: "error", message: "기존 계획서를 읽지 못했습니다: " + oe.message };

  const prevFrom = old ? String(old.applied_from ?? "") : "";
  if (old && prevFrom && p.appliedFrom && prevFrom > p.appliedFrom) {
    return { status: "skipped-old", message: `이미 더 늦은 적용기간(${prevFrom})의 계획서가 있어 건너뜁니다.` };
  }

  const samePlan = !!old && String(old.plan_no ?? "") === p.planNo;
  const oldC = ((old?.cautions ?? []) as DbCaution[]);
  const oldT = ((old?.time_alloc ?? []) as DbTime[]);

  // 같은 계획서면 센터가 정한 노출 지정을 이어받고, 새 계획서면 모두 숨김으로 시작
  const cautions: DbCaution[] = p.cautions.map((c) => ({
    text: c.text,
    tag: c.tag,
    visible: samePlan ? !!oldC.find((o) => o.text.trim() === c.text.trim())?.visible : false,
  }));
  const time: DbTime[] = p.time.map((t) => ({
    group: t.group,
    label: t.label,
    cycle: t.cycle,
    minutes: t.minutes,
    ...(t.goal ? { goal: t.goal } : {}),
    visible: samePlan ? !!oldT.find((o) => (o.group ?? "") === t.group && o.label === t.label && (o.cycle ?? "") === t.cycle && o.minutes === t.minutes)?.visible : false,
  }));
  const comment = String(old?.center_comment ?? "");

  // 이전 계획서를 기록으로 남김
  if (old && old.plan_no && !samePlan) {
    await db.from("guide_care_plan_versions").insert({ elder_key: k, plan_no: old.plan_no, snapshot: old });
  }

  const before = old
    ? visibleSig(String(old.plan_no ?? ""), String(old.applied_from ?? ""), String(old.applied_to ?? ""), oldC, oldT, comment)
    : "";
  const after = visibleSig(p.planNo, p.appliedFrom, p.appliedTo, cautions, time, comment);
  const changed = !old || before !== after;

  const row: Record<string, unknown> = {
    elder_key: k,
    elder_name: p.name,
    plan_no: p.planNo,
    applied_from: p.appliedFrom || null,
    applied_to: p.appliedTo || null,
    written_at: p.writtenAt || null,
    cautions,
    time_alloc: time,
    center_comment: comment || null,
    source: "portal",
    fetched_at: fetchedAt,
    ltc_no: p.ltcNo || null,
    goal_text: p.goals || null,
    opinion_text: p.opinion || null,
    ...(changed ? { updated_at: new Date().toISOString() } : {}),
  };
  let up = await db.from("guide_care_plans").upsert(row, { onConflict: "elder_key" });
  if (up.error && /ltc_no|goal_text|opinion_text|column/i.test(up.error.message)) {
    // 0020 마이그레이션 전이면 새 칸 없이 저장(핵심 내용은 들어갑니다)
    delete row.ltc_no;
    delete row.goal_text;
    delete row.opinion_text;
    up = await db.from("guide_care_plans").upsert(row, { onConflict: "elder_key" });
    if (!up.error) return { status: old ? (samePlan ? "same" : "newer-plan") : "new", message: "저장했습니다(목표·종합의견 칸은 마이그레이션 0020 실행 후 채워집니다)." };
  }
  if (up.error) return { status: "error", message: "저장하지 못했습니다: " + up.error.message };
  if (!old) return { status: "new", message: `새로 저장 (특이사항 ${cautions.length}·시간 분배 ${time.length}, 모두 숨김으로 시작)` };
  if (samePlan) return { status: "same", message: "같은 계획서라 노출 지정과 코멘트를 그대로 두고 갱신했습니다." };
  return { status: "newer-plan", message: `새 계획서(${p.planNo})로 바뀌어 모든 항목을 숨김으로 다시 시작했습니다. 이전 계획서는 기록으로 남겼습니다.` };
}
