// 포털에서 받은 급여제공계획서(화면 자료)를 앱에서 쓰는 표 모양으로 바꿉니다.
//
//   ds_npba50Prn  계획서 머리: 목표(GOAL_CONTN), 종합의견(OVR_OPIN_CONTN), 적용기간 …
//   ds_npba51Prn  서비스 항목 줄: 영역(PAYMT_TYPE_NM)·필요내용(LTCP_CONTN_NM)·주기(HLT_MGMT_CYCL_VL)·시간(NEED_TMN)·묶음 코드(FTU_DETAIL_CD)
//
// 시간은 항목마다 있는 것이 아니라 「묶음 코드(FTU_DETAIL_CD)」마다 한 번입니다(PDF 에서 칸이 합쳐져 한 번만 적힌 줄들).
// 그래서 같은 묶음의 항목은 한 줄로 합쳐 이름을 이어 붙이고 시간은 한 번만 셉니다.
// 이렇게 합친 「일」 주기 시간의 합이 계획서의 「주 N회 회당 M분」과 맞는 것을 확인했습니다(예: 180분).
//
// 특이사항은 종합의견에서 뽑습니다: 「2. 어르신의 주요 상태」의 항목들, 그리고 별표(*)로 시작하는 안내.

export type PlanTimeItem = {
  /** 영역 (예: 신체활동지원) */
  group: string;
  /** 필요내용 (같은 묶음이면 · 로 이어 붙임) */
  label: string;
  /** 주기 (예: 일 1회 / 주 1회 / 필요시) */
  cycle: string;
  minutes: number;
  /** 이 묶음의 모니터링 세부목표(MNTR_DETAIL_GOAL_CONTN) — 모니터링 표의 행이 됩니다 */
  goal?: string;
};

export type PlanCaution = { text: string; tag: string };

export type ParsedPlan = {
  name: string;
  ltcNo: string;
  planNo: string;
  appliedFrom: string;
  appliedTo: string;
  writtenAt: string;
  goals: string;
  opinion: string;
  time: PlanTimeItem[];
  cautions: PlanCaution[];
  /** 「일」 주기 항목의 하루(방문 1회) 합계 분 */
  dailyMinutes: number;
};

type Row = Record<string, string>;

const ymd = (s: string) => {
  const d = String(s ?? "").replace(/\D/g, "");
  return d.length >= 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : "";
};

/** 주기 글자에서 하루 횟수: "일 2회" → 2, 그 밖에는 0 */
export const dailyCount = (cycle: string): number => {
  const m = /^일\s*(\d+)\s*회/.exec(cycle.trim());
  return m ? Number(m[1]) : 0;
};

/**
 * 종합의견 글에서 특이사항 줄들을 뽑습니다.
 *
 * 종합의견은 어르신마다 소제목이 다릅니다(「어르신의 주요 상태」「주요 기능 상태」「신체적·정신적 상태」「모니터링 결과」
 * 「개인별장기요양이용계획서와 다른 내용」…). 그래서 번호가 아니라 소제목의 뜻으로 가립니다.
 *   - 특이사항으로 보는 소제목: 상태·기능·특이·모니터링·다른 내용/사항·유의·주의·알러지·욕구
 *   - 제외하는 소제목: 급여계획·서비스 제공 방향(앞으로 할 일이지 어르신의 특이한 점이 아님)
 * 별표(*)로 시작하는 줄은 한 줄짜리 안내이거나(다음 줄이 - 로 시작하지 않으면) 소제목입니다.
 * 소제목 아래는 「-」 항목이 있으면 그 항목들, 없으면 줄마다 한 항목으로 봅니다.
 */
const WANT_HEAD = /상태|기능|특이|모니터링|다른\s*(내용|사항)|유의|주의|알러지|알레르기|욕구/;
const SKIP_HEAD = /급여\s*계획|서비스\s*제공|제공\s*방향|^방향/;

export function cautionsFromOpinion(opinion: string): PlanCaution[] {
  const lines = String(opinion ?? "").replace(/\r/g, "").split("\n").map((l) => l.replace(/\s+$/g, ""));
  const out: PlanCaution[] = [];
  const clean = (t: string) => t.replace(/\s+/g, " ").trim();
  const push = (text: string, tag: string) => {
    const t = clean(text);
    if (t.length >= 2) out.push({ text: t, tag });
  };
  type Sec = { tag: string; want: boolean; bullets: string[]; plain: string[] };
  let sec: Sec | null = null;
  const flush = () => {
    if (!sec || !sec.want) {
      sec = null;
      return;
    }
    // 「-」 항목이 있으면 그것들(이어지는 줄은 앞 항목에 붙임), 없으면 줄마다 한 항목
    for (const b of sec.bullets.length ? sec.bullets : sec.plain) push(b, sec.tag);
    sec = null;
  };
  const nextNonEmpty = (from: number) => {
    for (let k = from + 1; k < lines.length; k++) if (lines[k].trim()) return lines[k].trim();
    return "";
  };
  const isBullet = (l: string) => /^[-•·ㆍ※]\s*/.test(l);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const head = /^(\d{1,2})\s*[.)]\s*(.+)$/.exec(line);
    if (head && !isBullet(line) && head[2].length <= 120) {
      flush();
      const title = head[2].trim();
      const want = WANT_HEAD.test(title) && !SKIP_HEAD.test(title);
      sec = { tag: title.length > 28 ? "" : title.replace(/[:：]\s*$/, ""), want, bullets: [], plain: [] };
      // 소제목 자체에 임상 내용이 길게 들어 있으면(예: 「모니터링 결과(교통사고 후유증으로 …)」) 그 글도 항목으로 담는다
      if (want && title.length > 30) push(title, "모니터링/상태");
      continue;
    }
    if (line.startsWith("*")) {
      flush();
      const body = line.replace(/^\*+\s*/, "");
      if (isBullet(nextNonEmpty(i))) {
        sec = { tag: body.length > 28 ? body.slice(0, 28) + "…" : body, want: true, bullets: [], plain: [] };
      } else {
        push(body, "기타 안내");
      }
      continue;
    }
    if (!sec) continue;
    if (isBullet(line)) {
      sec.bullets.push(line.replace(/^[-•·ㆍ※]\s*/, ""));
    } else if (sec.bullets.length) {
      // 앞 항목이 줄 바꿈으로 이어진 글
      sec.bullets[sec.bullets.length - 1] += " " + line;
    } else {
      sec.plain.push(line);
    }
  }
  flush();
  return out;
}

/** 서비스 항목 줄들을 묶음 코드마다 한 줄로 합칩니다. */
export function timeFromRows(rows: Row[]): PlanTimeItem[] {
  const byKey = new Map<string, { group: string; names: string[]; cycle: string; minutes: number; order: number; goal: string }>();
  const sorted = [...rows].sort((a, b) => Number(a.POF_SEQ_NO ?? 0) - Number(b.POF_SEQ_NO ?? 0));
  sorted.forEach((r, idx) => {
    if ((r.PAY_CONTN_CHOICE_YN ?? "Y") === "N") return; // 선택하지 않은 항목
    const group = (r.PAYMT_TYPE_NM ?? "").trim();
    const name = (r.LTCP_CONTN_NM ?? r.LTCP_CONTN ?? "").trim();
    if (!name) return;
    const key = (r.FTU_DETAIL_CD ?? "") || `${group}|${name}`;
    const cycle = (r.HLT_MGMT_CYCL_VL ?? "").trim() || "필요시";
    const minutes = Number(r.NEED_TMN ?? 0) || 0;
    const goal = (r.MNTR_DETAIL_GOAL_CONTN ?? "").trim();
    const e = byKey.get(key);
    if (e) {
      if (!e.names.includes(name)) e.names.push(name);
      if (!e.goal && goal) e.goal = goal;
    } else {
      byKey.set(key, { group, names: [name], cycle, minutes, order: idx, goal });
    }
  });
  return [...byKey.values()].sort((a, b) => a.order - b.order).map((e) => ({ group: e.group, label: e.names.join(" · "), cycle: e.cycle, minutes: e.minutes, ...(e.goal ? { goal: e.goal } : {}) }));
}

/** 받아 둔 .json(plan-download.ts 가 남긴 것)을 읽어 표 모양으로 바꿉니다. 못 읽으면 null. */
export function parsePlanFile(j: { recipient?: string; ltcNo?: string; planNo?: string; screenData?: Record<string, Row[] | null> | null }): ParsedPlan | null {
  const sd = j.screenData;
  const head = sd?.ds_npba50Prn?.[0];
  const rows = sd?.ds_npba51Prn ?? [];
  if (!head || !rows.length) return null;
  const time = timeFromRows(rows);
  const opinion = String(head.OVR_OPIN_CONTN ?? "");
  return {
    name: String(j.recipient ?? "").trim(),
    ltcNo: String(j.ltcNo ?? ""),
    planNo: String(head.POF_PLNPP_MGMT_NO ?? j.planNo ?? ""),
    appliedFrom: ymd(head.ADPT_FR_DT),
    appliedTo: ymd(head.ADPT_TO_DT),
    writtenAt: ymd(head.WRT_DT ?? head.LTCO_CFR_DT),
    goals: String(head.GOAL_CONTN ?? "").trim(),
    opinion: opinion.trim(),
    time,
    cautions: cautionsFromOpinion(opinion),
    dailyMinutes: time.reduce((a, t) => a + dailyCount(t.cycle) * t.minutes, 0),
  };
}
