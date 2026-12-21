// 직원변경 14일 점검의 메인 쪽: 서버 일정 읽기 → 스냅샷 기록 → 변경 사건 계산 → 사람이 남긴 판단 저장.
const cc = require("./changeCheck.js");

const CHANGE_REASON = "급여제공직원 변경 후 상담(14일 내)";
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function view(store) {
  const data = store.load();
  const snaps = (data.careSnaps || []).slice().sort((a, b) => a.id.localeCompare(b.id));
  const nameOf = new Map((data.beneficiaries || []).map((b) => [b.id, b.name]));
  const consults = (data.beneficiaryConsults || [])
    .filter((c) => c.reason === CHANGE_REASON && nameOf.get(c.beneficiaryId))
    .map((c) => ({ elder: nameOf.get(c.beneficiaryId), date: c.date }));
  const events = cc.evaluate(cc.detectChanges(snaps), data.staffChanges || [], consults, todayIso());
  return {
    events,
    months: snaps.map((s) => s.id.slice(5)),
    registered: (data.beneficiaries || []).map((b) => b.name),
    today: todayIso(),
  };
}

function register({ handle, store, getOpts }) {
  handle("change-list", () => view(store));

  handle("change-scan", async () => {
    const db = getOpts().getDb();
    const visits = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from("guide_schedule_visits").select("month, day, elder_name, staff_name, tags").order("id").range(from, from + 999);
      if (error) throw new Error("서버 일정을 읽지 못했습니다: " + error.message);
      visits.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    if (!visits.length) throw new Error("서버에 올라간 일정이 없습니다. 먼저 「평가 길잡이 앱 일정 연동」으로 일정계획을 올려 주세요.");
    const fresh = cc.buildSnapshots(visits);
    const data = store.load();
    const keep = (data.careSnaps || []).filter((s) => !fresh.some((f) => f.id === s.id));
    data.careSnaps = [...keep, ...fresh.map((f) => ({ ...f, scannedAt: new Date().toISOString() }))];
    store.save(data);
    return view(store);
  });

  // 사람이 남기는 판단: { status: "예외"|"", reason, consultDate, memo } (키 = 변경 사건 key)
  handle("change-note", (_e, key, patch, base) => {
    const data = store.load();
    data.staffChanges = data.staffChanges || [];
    let n = data.staffChanges.find((x) => x.id === key);
    if (!n) { n = { id: key, year: Number(String(base && base.date || "").slice(0, 4)) || null, month: Number(String(base && base.date || "").slice(5, 7)) || null, elder: base && base.elder || "", date: base && base.date || "", prev: base && base.prev || "", next: base && base.next || "" }; data.staffChanges.push(n); }
    Object.assign(n, patch, { updatedAt: new Date().toISOString() });
    store.save(data);
    return view(store);
  });
}

module.exports = { register, view, CHANGE_REASON };
