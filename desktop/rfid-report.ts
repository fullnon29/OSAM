// 언제·누구를·무엇을 했는지 엑셀로 냅니다.
//
// 점검할 때와 반영한 뒤에 각각 한 장씩 나옵니다. 매월·매주 남겨 두시면
// 나중에 무엇을 근거로 고쳤는지 되짚을 수 있습니다.
//
// 포털을 건드리는 코드는 여기 없습니다. 그래야 화면 없이도 보고서 모양을
// 확인할 수 있습니다.

import path from "node:path";
import {
  BATH_ITEM,
  describeNoteRules,
  UNMAPPED_ITEMS,
  type Change,
  type Observation,
  type PlanOptions,
  type StandardsResult,
  type TimeCheck,
  TIME_TOLERANCE_MIN,
} from "./rfid-plan";
import { writeWorkbook, type Cell } from "./xlsx";

export type ReportInput = {
  /** "점검" 이면 아직 포털에 쓰지 않은 것, "반영" 이면 쓴 뒤의 결과입니다. */
  phase: "점검" | "반영";
  from: string;
  to: string;
  referenceFile: string;
  saveDir: string;
  standards: StandardsResult;
  observations: Observation[];
  changes: Change[];
  problems: string[];
  planOptions: PlanOptions;
  /** 시간배분 점검 결과. 없으면 '시간배분' 장을 만들지 않습니다. */
  timeCheck?: TimeCheck;
};

const yesNo = (on: boolean) => (on ? "체크" : "해제");

/**
 * 파일 이름에 붙일 시각. 우리 시각으로 적습니다.
 *
 * toISOString() 을 쓰면 세계 표준시로 적혀, 오전에 만든 파일이 전날
 * 이름을 달고 나옵니다. 어느 것이 방금 만든 것인지 알 수 없게 됩니다.
 */
export function stamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
    "-" + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds())
  );
}

/** 보고서를 저장하고 그 자리를 돌려줍니다. */
export async function writeReport(input: ReportInput): Promise<string> {
  const at = new Date().toLocaleString("ko-KR");
  const { phase } = input;

  const work: Cell[][] = [
    ["작업일시", "구분", "급여제공일", "어르신", "요양요원", "항목", "변경", "사유", "자동생성", "반영결과"],
  ];
  const attention: Cell[][] = [["구분", "어르신", "급여제공일", "내용"]];

  for (const problem of input.standards.problems) attention.push(["기준표", "", "", problem]);
  for (const problem of input.problems) attention.push(["대조", "", "", problem]);

  for (const obs of input.observations) {
    if (obs.problem) {
      attention.push([
        { v: "오류", red: true },
        { v: obs.name, red: true },
        { v: obs.date, red: true },
        { v: obs.worker + " — " + obs.problem, red: true },
      ]);
    }
  }

  let items = 0;
  let generated = 0;
  const touched = new Set<string>();
  const pending = phase === "점검" ? "아직 반영하지 않음" : "";

  for (const change of input.changes) {
    const obs = change.observation;
    const needsFix = !change.applied || change.applied === pending;
    const r = (v: string): Cell => needsFix ? { v, red: true } : v;

    for (const set of change.sets) {
      items++;
      if (set.generated) generated++;
      touched.add(obs.name);
      work.push([
        at, phase, r(obs.date), r(obs.name), obs.worker,
        r(set.label), r(yesNo(set.from) + " → " + yesNo(set.to)),
        r(set.why),
        set.generated ? "예 — 규칙으로 만든 것" : "",
        change.applied ?? pending,
      ]);
    }

    if (change.times) {
      items++;
      touched.add(obs.name);
      const slots = ["신체", "인지자극", "가사", "정서", "함께하기", "인지행동변화"];
      const diff = slots
        .map((n, i) => ({ n, a: change.times!.from[i], b: change.times!.to[i] }))
        .filter((x) => x.a !== x.b)
        .map((x) => x.n + " " + x.a + "→" + x.b + "분");
      work.push([
        at, phase, r(obs.date), r(obs.name), obs.worker, r("시간배분(분)"),
        r(diff.join(" · ")),
        r(change.times.why.join(" · ")),
        "",
        change.applied ?? pending,
      ]);
    }

    if (change.noteAppend) {
      touched.add(obs.name);
      work.push([
        at, phase, r(obs.date), r(obs.name), obs.worker, r("비고"),
        r((obs.note || "(비어 있음)") + " → " + change.noteAppend),
        r("규칙으로 새로 체크한 날이라 특이사항이 비어 있어 그 까닭을 남깁니다(글이 있으면 고치지 않음)"),
        "예 — 규칙으로 만든 것",
        change.applied ?? pending,
      ]);
    }

    if (change.noteReplace) {
      touched.add(obs.name);
      work.push([
        at, phase, r(obs.date), r(obs.name), obs.worker, r("비고"),
        r((change.noteReplace.from || "(비어 있음)") + " → " + change.noteReplace.to),
        r("앱이 넣었던 자동 문구를 일괄 삭제합니다(몸씻기가 켜져 있으면 별도 줄로 함께 해제)"),
        "",
        change.applied ?? pending,
      ]);
    }

    for (const warning of change.warnings) {
      attention.push(["확인 필요", obs.name, obs.date, warning]);
    }
  }

  // 어르신별로 모아서 보여 주기: 이름(열3) → 급여제공일(열2) 순 정렬
  if (work.length > 2) {
    const header = work[0];
    const rows = work.slice(1);
    const cellText = (c: Cell): string => c == null ? "" : typeof c === "object" ? String(c.v) : String(c);
    rows.sort((a, b) => {
      const na = cellText(a[3]), nb = cellText(b[3]);
      if (na !== nb) return na.localeCompare(nb, "ko");
      const da = cellText(a[2]), db = cellText(b[2]);
      return da.localeCompare(db);
    });
    work.length = 0;
    work.push(header, ...rows);
  }

  if (work.length === 1) work.push(["", "", "", "", "", "고칠 것이 없습니다.", "", "", "", ""]);
  if (attention.length === 1) attention.push(["", "", "", "확인하실 것이 없습니다."]);

  const unreadable = input.observations.filter((o) => o.problem).length;
  const changed = input.changes.filter((c) => c.sets.length || c.noteAppend || c.noteReplace || c.times).length;

  const summary: Cell[][] = [
    ["항목", "값"],
    ["작업 일시", at],
    ["구분", phase === "점검" ? "점검 (포털에 쓰지 않음)" : "반영 (포털에 저장함)"],
    ["급여제공일", input.from + " ~ " + input.to],
    ["기준표 파일", input.referenceFile],
    ["기준표 시트", input.standards.sheetName + " · " + input.standards.list.length + "명"],
    ["", ""],
    ["전송내역", input.observations.length + "건"],
    ["상세를 읽지 못한 건", unreadable + "건"],
    ["고칠 줄", changed + "건"],
    ["고칠 항목", items + "개"],
    ["그중 규칙으로 만든 것", generated + "개"],
    ["관련된 어르신", touched.size + "명"],
    ["", ""],
    ["목욕 '필요시'", "자동 배정 없음 — 특이사항에 목욕 문구가 있는 날만 체크(문구 없는 체크는 기준보다 많은 것으로 봄)"],
    ["횟수를 채운 날의 비고 문구", input.planOptions.asNeededNote],
    ["기준 초과 목욕", input.planOptions.removeExtraBath ? "해제함" : "해제하지 않고 알려만 드림"],
    ["기준과 맞지 않는 개인활동지원", input.planOptions.activityForceOff ? "해제함" : "해제하지 않고 알려만 드림"],
    ["자동 문구 일괄 삭제", input.planOptions.clearAutoNote ? "켬 — 문구가 들어 있는 줄만 점검하고 다른 항목·시간은 점검하지 않음" : "끔"],
    ["목욕을 손대지 않는 비고", input.planOptions.bathSkipNotes.join(", ")],
    ["목욕 항목 이름", BATH_ITEM],
    ["기준표에 칸이 없어 손대지 않은 항목", UNMAPPED_ITEMS.join(", ")],
  ];

  const sheets = [
    { name: "작업내역", rows: work, widths: [19, 6, 12, 10, 10, 16, 22, 46, 20, 30] },
    { name: "확인필요", rows: attention, widths: [10, 10, 12, 84] },
  ];

  // 기준표 비고를 어떻게 읽었는지. 의도와 다르게 읽힌 줄을 여기서 바로 알아볼 수 있습니다.
  const noteRows: Cell[][] = [["어르신", "요양보호사", "개인활동지원 규칙", "몸씻기 규칙", "비고 원문"]];
  for (const s of input.standards.list) {
    if (s.unusable) continue;
    if (!s.note && s.bath.kind !== "주" && s.bath.kind !== "필요시" && s.bath.kind !== "월") continue;
    const d = describeNoteRules(s, input.planOptions);
    noteRows.push([s.name, (s.workers ?? []).join("·"), d.activity, d.bath, s.note]);
  }

  const tc = input.timeCheck;
  if (tc) {
    const timeRows: Cell[][] = [["급여제공일", "어르신", "요양요원", "총시간", "신체(포털)", "정서(포털)", "가사(포털)", "기타(포털)", "기준 신체", "기준 정서", "기준 가사", "인정등급(포털)", "처리", "다른 점"]];
    const sorted = [...tc.issues].sort((a, b) => a.name.localeCompare(b.name, "ko") || a.date.localeCompare(b.date));
    for (const i of sorted) {
      timeRows.push([
        { v: i.date, red: true }, { v: i.name, red: true }, i.worker, i.total ?? "",
        i.actual.phy, i.actual.emo, i.actual.house, i.actual.other,
        i.expected.phy ?? "직접 확인", i.expected.emo ?? "-", i.expected.house ?? "-",
        i.grade ?? "",
        i.fix
          ? (input.planOptions.fixTimes ? "반영 대상 (" + i.fix.to.join("/") + ")" : "알리기만")
          : (i.skipWhy ?? ""),
        { v: i.reasons.join(" · "), red: true },
      ]);
    }
    if (timeRows.length === 1) {
      timeRows.push(["", "", "", "", "", "", "", "", "", "", "", "", "", tc.skippedAll ? tc.notes.join(" ") : "기준과 다른 줄이 없습니다."]);
    }
    sheets.push({ name: "시간배분", rows: timeRows, widths: [12, 10, 10, 8, 10, 10, 10, 10, 10, 10, 10, 14, 34, 70] });

    summary.push(
      ["", ""],
      ["시간배분 점검", tc.skippedAll ? "건너뜀 — " + tc.notes.join(" ") : tc.compared + "건 비교 · 기준과 다른 줄 " + tc.issues.length + "건" + (phase === "점검" ? " (점검 단계라 아직 포털에 쓰지 않음)" : "")],
      ["시간배분 허용 오차", TIME_TOLERANCE_MIN + "분"],
      ["시간 칸 고치기", input.planOptions.fixTimes
        ? "켬 — 반영 대상 " + tc.issues.filter((i) => i.fix).length + "줄 · 직접 확인 " + tc.issues.filter((i) => !i.fix).length + "줄 (신체=총시간−정서−가사, 나머지 칸은 0, 합계 그대로)"
        : "끔 — 알리기만 합니다"],
      ["시간배분 규칙", "정서·가사는 기준표 값, 신체는 총시간−정서−가사(총시간이 모자란 줄도 같음, 정서+가사가 총시간보다 크면 직접 확인). 5등급이 아니면 인지자극·함께하기·인지행동변화는 1분도 없어야 함(오차 없음)"],
    );
  }
  if (noteRows.length > 1) sheets.push({ name: "비고 해석", rows: noteRows, widths: [10, 12, 52, 52, 70] });
  sheets.push({ name: "요약", rows: summary, widths: [30, 62] });

  const file = path.join(input.saveDir, "RFID" + phase + "-" + stamp() + ".xlsx");
  await writeWorkbook(file, sheets);
  return file;
}
