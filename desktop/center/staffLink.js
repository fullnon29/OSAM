// 센터 직원 명단 ↔ 오샘케어 직원(profiles) 연결.
// - 이름(공백 제외)이 같고 전화번호가 모순되지 않으면 같은 사람으로 보고 staff.profileId 를 붙입니다.
// - 오샘케어에 재직 중인데 센터 명단에 없는 사람은 추가 후보, 오샘케어에서 퇴사 처리된 사람은 센터에서도 퇴사 표시합니다.
// - 센터 명단에만 있는 사람은 자동으로 건드리지 않고 알려 드립니다(퇴사 여부는 사람이 정함).
// 계산(plan)은 화면·서버와 무관한 순수 함수라 시험하기 쉽습니다.

const nm = (s) => String(s || "").replace(/\s/g, "");
const digits = (s) => String(s || "").replace(/\D/g, "");
const fmtPhone = (s) => {
  const d = digits(s);
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return String(s || "");
};
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** staff: 센터 직원 배열, profiles: 서버 profiles 줄, consults: 직원 상담 기록(상담 건수 표시용) */
function plan(staff, profiles, consults) {
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const byName = new Map();
  for (const p of profiles) byName.set(nm(p.name), [...(byName.get(nm(p.name)) || []), p]);
  const used = new Set();
  const out = { alreadyLinked: [], links: [], conflicts: [], duplicates: [], centerOnly: [], toAdd: [], leaveNow: [], fillStart: [] };

  // 이미 연결된 줄 먼저(같은 프로필을 두 번 쓰지 않도록)
  for (const s of staff) if (s.profileId && byId.has(s.profileId)) used.add(s.profileId);

  for (const s of staff) {
    let p = s.profileId ? byId.get(s.profileId) : null;
    if (p) {
      out.alreadyLinked.push({ id: s.id, name: s.name, profileName: p.name });
    } else {
      const sameName = byName.get(nm(s.name)) || [];
      const cands = sameName.filter((c) => !used.has(c.id));
      if (!cands.length && sameName.length) {
        // 이름이 같은 오샘케어 직원이 이미 다른 센터 줄과 짝지어짐 → 같은 사람을 두 줄로 올려 둔 중복 후보
        if (!s.left) out.duplicates.push({ id: s.id, name: s.name, phone: s.phone || "", consults: (consults || []).filter((c) => c.staffId === s.id).length });
        continue;
      }
      if (!cands.length) {
        if (s.left) continue;
        const n = (consults || []).filter((c) => c.staffId === s.id).length;
        out.centerOnly.push({ id: s.id, name: s.name, phone: s.phone || "", consults: n });
        continue;
      }
      const phoneOk = (c) => !digits(c.phone) || !digits(s.phone) || digits(c.phone) === digits(s.phone);
      const fit = cands.filter(phoneOk);
      if (cands.length > 1 && fit.length !== 1) {
        out.conflicts.push({ id: s.id, name: s.name, why: "오샘케어에 같은 이름이 여러 명이라 건너뜁니다(동명이인 확인 필요)." });
        continue;
      }
      if (fit.length !== 1) {
        out.conflicts.push({ id: s.id, name: s.name, why: `전화번호가 다릅니다(센터 ${s.phone || "-"} / 오샘케어 ${fmtPhone(cands[0].phone) || "-"}). 같은 사람이면 한쪽을 고친 뒤 다시 맞춰 주세요.` });
        continue;
      }
      p = fit[0];
      used.add(p.id);
      out.links.push({ id: s.id, name: s.name, profileId: p.id, fillPhone: !digits(s.phone) && digits(p.phone) ? fmtPhone(p.phone) : "" });
    }
    if (!p.is_active && !s.left) out.leaveNow.push({ id: s.id, name: s.name });
    const ym = p.hired_at ? String(p.hired_at).slice(0, 7) : "";
    if (ym && !s.startMonth) out.fillStart.push({ id: s.id, name: s.name, startMonth: ym });
  }

  for (const p of profiles) {
    if (used.has(p.id) || !p.is_active || p.role === "admin") continue;
    // 이름이 같은 센터 직원이 이미 다른 프로필과 연결되어 있으면(동명이인) 건드리지 않음
    if (staff.some((s) => nm(s.name) === nm(p.name))) continue;
    out.toAdd.push({ profileId: p.id, name: p.name, phone: fmtPhone(p.phone), role: p.role, startMonth: p.hired_at ? String(p.hired_at).slice(0, 7) : "" });
  }
  return out;
}

/** plan 결과를 data.staff 에 반영합니다(data 를 직접 고침). opts.add=false 면 새 직원 추가는 건너뜁니다. */
function apply(data, pl, opts, newId) {
  const o = Object.assign({ add: true, leave: true }, opts || {});
  const by = new Map(data.staff.map((s) => [s.id, s]));
  const done = { linked: 0, phone: 0, start: 0, added: 0, left: 0 };
  for (const l of pl.links) {
    const s = by.get(l.id);
    if (!s) continue;
    s.profileId = l.profileId;
    done.linked++;
    if (l.fillPhone) { s.phone = l.fillPhone; done.phone++; }
  }
  for (const f of pl.fillStart) {
    const s = by.get(f.id);
    if (s && !s.startMonth) { s.startMonth = f.startMonth; done.start++; }
  }
  if (o.leave) {
    for (const l of pl.leaveNow) {
      const s = by.get(l.id);
      if (s && !s.left) { s.left = true; s.leftAt = todayIso(); s.leftNote = "오샘케어 퇴사 처리와 맞춤"; done.left++; }
    }
  }
  if (o.add) {
    for (const a of pl.toAdd) {
      if (data.staff.some((s) => s.profileId === a.profileId)) continue;
      data.staff.push({ id: newId(), name: a.name, phone: a.phone, beneficiaryName: "", startMonth: a.startMonth || "", profileId: a.profileId });
      done.added++;
    }
  }
  return done;
}

async function loadProfiles(db) {
  const r = await db.from("profiles").select("id, name, role, is_active, phone, hired_at").in("role", ["employee", "social_worker", "admin"]);
  if (r.error) throw new Error("오샘케어 직원 목록을 읽지 못했습니다: " + r.error.message);
  return r.data || [];
}

function register({ handle, store, getOpts }) {
  handle("staff-link-preview", async () => {
    const profiles = await loadProfiles(getOpts().getDb());
    const data = store.load();
    return plan(data.staff, profiles, data.staffConsults);
  });
  handle("staff-link-apply", async (_e, opts) => {
    const profiles = await loadProfiles(getOpts().getDb());
    const data = store.load();
    const pl = plan(data.staff, profiles, data.staffConsults);
    const done = apply(data, pl, opts, () => store.newId());
    store.save(data);
    return { done, data, plan: plan(data.staff, profiles, data.staffConsults) };
  });
}

module.exports = { plan, apply, register, nm, fmtPhone };
