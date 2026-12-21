// 직원변경(요양보호사 교체) 14일 점검 — 계산만 합니다(화면·서버 접근 없음, 시험하기 쉽게).
//
// 근거: 평가지표 「급여제공직원이 변경되면 변경일(새 요양보호사의 급여개시일)부터 14일 이내에 수급자 상담」.
// 입력: 포털 일정계획을 올린 서버 표 guide_schedule_visits 의 방문(월·일·수급자·요양보호사·가족 표시).
//       서버에는 지금 달 일정만 있어서, 달마다 「수급자별 요양보호사 방문일」 스냅샷을 기록으로 쌓아 둡니다(careSnaps).
// 판단: 한 수급자의 방문을 요양보호사별 「연속 구간」(방문 사이가 14일 넘게 비면 끊김)으로 나눕니다.
//   - 새 구간이 시작될 때 다른 요양보호사의 구간이 이미 끝나 있으면 → 교체(이전 담당→새 담당, 개시일=새 구간 첫 방문일)
//   - 다른 요양보호사 구간이 계속되는 중이면 → 오전/오후·요일 교대(병행)라 변경으로 보지 않음
//   - 맨 처음 기록된 담당은 비교할 이전이 없어 변경으로 보지 않음

const DAY = 86400000;
const GAP_DAYS = 14;
const DUE_DAYS = 14;

const toMs = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const toIso = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso, n) => toIso(toMs(iso) + n * DAY);
const diffDays = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);
const pad = (n) => String(n).padStart(2, "0");

/** 서버 방문 줄들(한 달 이상) → 달별 스냅샷 기록 [{id, year, month, byElder}] */
function buildSnapshots(visits) {
  const months = new Map();
  for (const v of visits) {
    const elder = String(v.elder_name || "").trim();
    const cg = String(v.staff_name || "").trim();
    const ym = String(v.month || "");
    if (!elder || !cg || !/^\d{4}-\d{2}$/.test(ym) || !v.day) continue;
    if (!months.has(ym)) months.set(ym, {});
    const by = months.get(ym);
    const e = (by[elder] = by[elder] || {});
    const c = (e[cg] = e[cg] || { days: [], fam: 0 });
    if (!c.days.includes(Number(v.day))) c.days.push(Number(v.day));
    if (Array.isArray(v.tags) && v.tags.includes("가족")) c.fam++;
  }
  const out = [];
  for (const [ym, by] of months) {
    const byElder = {};
    for (const [elder, cgs] of Object.entries(by)) {
      byElder[elder] = {};
      for (const [cg, c] of Object.entries(cgs)) {
        c.days.sort((a, b) => a - b);
        byElder[elder][cg] = { days: c.days, family: c.fam * 2 >= c.days.length };
      }
    }
    out.push({ id: "snap-" + ym, year: +ym.slice(0, 4), month: +ym.slice(5, 7), byElder });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** 스냅샷들 → 수급자별 방문 타임라인 { 이름: [{date, cg, family}] } */
function timelines(snaps) {
  const by = {};
  for (const s of snaps) {
    for (const [elder, cgs] of Object.entries(s.byElder || {})) {
      for (const [cg, c] of Object.entries(cgs)) {
        for (const d of c.days) {
          (by[elder] = by[elder] || []).push({ date: `${s.year}-${pad(s.month)}-${pad(d)}`, cg, family: !!c.family });
        }
      }
    }
  }
  for (const list of Object.values(by)) list.sort((a, b) => a.date.localeCompare(b.date));
  return by;
}

/** 한 수급자의 방문 → 요양보호사별 연속 구간 */
function runsOf(list) {
  const last = new Map(); // cg -> 현재 구간
  const runs = [];
  for (const v of list) {
    const cur = last.get(v.cg);
    if (cur && diffDays(cur.end, v.date) <= GAP_DAYS) {
      cur.end = v.date;
      cur.visits++;
      continue;
    }
    const r = { cg: v.cg, start: v.date, end: v.date, visits: 1, family: v.family };
    runs.push(r);
    last.set(v.cg, r);
  }
  return runs.sort((a, b) => a.start.localeCompare(b.start) || a.cg.localeCompare(b.cg));
}

/** 변경 사건 목록(오래된 순). key 는 다시 점검해도 같은 사건이면 같은 값. */
function detectChanges(snaps) {
  const out = [];
  const firstData = snaps.length ? snaps[0].id.slice(5) : "";
  for (const [elder, list] of Object.entries(timelines(snaps))) {
    const runs = runsOf(list);
    for (const y of runs) {
      const others = runs.filter((r) => r.cg !== y.cg && r.start < y.start);
      if (!others.length) continue; // 처음 기록된 담당
      if (others.some((r) => r.end >= y.start)) continue; // 다른 담당이 계속 방문 중 → 교대·병행
      const prev = others.reduce((a, b) => (b.end > a.end ? b : a));
      out.push({
        key: `${elder}|${y.start}|${y.cg}`,
        elder,
        date: y.start,
        prev: prev.cg,
        next: y.cg,
        prevFamily: prev.family,
        nextFamily: y.family,
        prevLast: prev.end,
        nextVisits: y.visits,
        nextEnd: y.end,
      });
    }
  }
  void firstData;
  // 짧은 시간 안에 되돌아가는 교체(재교체) 표시
  const byElder = new Map();
  for (const e of out) (byElder.get(e.elder) || byElder.set(e.elder, []).get(e.elder)).push(e);
  for (const list of byElder.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    list.forEach((e, i) => {
      const nx = list[i + 1];
      e.reswap = !!nx && diffDays(e.date, nx.date) <= DUE_DAYS;
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.elder.localeCompare(b.elder));
}

/**
 * 변경 사건에 상담 여부·예외를 붙여 상태를 정합니다.
 *   notes     : 사람이 남긴 판단 [{id(=key), status:"예외"|"", reason, consultDate, memo}]
 *   consults  : 수급자 상담 [{elder, date}]  (사유가 직원 변경인 상담만 넣어 주세요)
 *   today     : YYYY-MM-DD
 */
function evaluate(events, notes, consults, today) {
  const noteBy = new Map((notes || []).map((n) => [n.id, n]));
  return events.map((e) => {
    const note = noteBy.get(e.key) || {};
    const due = addDays(e.date, DUE_DAYS);
    const dates = [];
    if (note.consultDate) dates.push(note.consultDate);
    for (const c of consults || []) if (c.elder === e.elder && c.date && c.date >= e.date) dates.push(c.date);
    dates.sort();
    const consultDate = dates[0] || "";
    const elapsed = consultDate ? diffDays(e.date, consultDate) : null;
    const hints = [];
    if (e.reswap) hints.push("재교체(14일 안에 다시 바뀜)");
    if (!e.prevFamily && e.nextFamily) hints.push("일반→가족 변경");
    let status;
    let left = diffDays(today, due);
    if (note.status === "예외") status = "예외";
    else if (consultDate) status = elapsed <= DUE_DAYS ? "완료" : "기한 후 상담";
    else status = left >= 0 ? "상담 필요" : "기한 초과";
    return {
      ...e,
      due,
      left: consultDate || status === "예외" ? null : left,
      consultDate,
      elapsed,
      status,
      hints,
      exceptReason: note.reason || "",
      memo: note.memo || "",
      manualConsult: note.consultDate || "",
    };
  });
}

module.exports = { buildSnapshots, timelines, runsOf, detectChanges, evaluate, addDays, diffDays, DUE_DAYS, GAP_DAYS };
