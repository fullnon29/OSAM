// 모니터링(급여제공 결과평가)·급여제공계획 초안을 서명용 워드 문서로 만듭니다.
// 공식 등록은 포털에서 하고, 이 문서는 서면 보관·서명용입니다.

import { AlignmentType, BorderStyle, Document, Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType } from "docx";
import { MON_DECISIONS, MON_OPTIONS, changePhrase, dailyMinutes, joinOpinion, type MonForm, type PlanChange, type TimeItem } from "./care-rules";

const FONT = "맑은 고딕";
const run = (text: string, opts: { bold?: boolean; size?: number; color?: string } = {}) => new TextRun({ text, font: FONT, size: opts.size ?? 20, bold: opts.bold, color: opts.color });
const para = (text: string, opts: { bold?: boolean; size?: number; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; after?: number } = {}) =>
  new Paragraph({ alignment: opts.align, spacing: { after: opts.after ?? 80, line: 300 }, children: [run(text, opts)] });
/** 줄바꿈이 있는 글을 문단 여러 개로 */
const paras = (text: string) => String(text ?? "").split(/\r?\n/).map((l) => para(l));

const border = { style: BorderStyle.SINGLE, size: 4, color: "808080" };
const borders = { top: border, bottom: border, left: border, right: border };
const cell = (children: Paragraph[], widthPct: number, shade = false) =>
  new TableCell({ children, borders, width: { size: widthPct, type: WidthType.PERCENTAGE }, margins: { top: 80, bottom: 80, left: 110, right: 110 }, ...(shade ? { shading: { type: ShadingType.CLEAR, fill: "EEF3F0", color: "auto" } } : {}) });
const table = (rows: TableRow[]) => new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows });
const kv = (pairs: [string, string][]) =>
  table([new TableRow({ children: pairs.flatMap(([k, v]) => [cell([para(k, { bold: true, after: 0 })], 14, true), cell([para(v || " ", { after: 0 })], 100 / pairs.length - 14)]) })]);

export type RecipientHead = { name: string; ltc_grade?: string | null; ltc_number?: string | null };

export async function monitoringDocx(p: {
  recipient: RecipientHead & { birth?: string | null };
  kind: "regular" | "adhoc";
  from: string;
  to: string;
  assessedAt: string;
  authorName: string;
  planNotice?: string | null;
  planFrom?: string | null;
  planTo?: string | null;
  org?: string;
  form: MonForm;
  changes: PlanChange[];
  /** 근거로 본 일지(방문일) */
  worklogDates: string[];
}): Promise<Uint8Array> {
  const f = p.form;
  const lasting = p.changes.filter((c) => c.lasting !== false);
  const temp = p.changes.filter((c) => c.lasting === false);
  const lab = (t: string) => cell([para(t, { bold: true, after: 0 })], 16, true);
  const val = (t: string, w: number) => cell([para(t || " ", { after: 0 })], w);
  const head = table([
    new TableRow({ children: [lab("수급자 성명"), val(p.recipient.name, 17), lab("장기요양등급"), val(p.recipient.ltc_grade ?? "", 17), lab("생년월일"), val(p.recipient.birth ?? "", 18)] }),
    new TableRow({ children: [lab("장기요양인정번호"), val(p.recipient.ltc_number ?? "", 17), lab("급여제공계획서 통보일"), val(p.planNotice ?? "", 17), lab("급여제공계획서 적용기간"), val(`${p.planFrom ?? ""}~${p.planTo ?? ""}`, 18)] }),
    new TableRow({ children: [lab("장기요양기관 기호"), val(p.org ?? "", 17), lab("급여종별"), val("방문요양", 17), lab("평가기간(평가일)"), val(`${p.from}~${p.to} (${p.assessedAt})`, 18)] }),
    new TableRow({ children: [lab("작성자(평가자)"), val(p.authorName || f.author, 17), lab("확인한 일지"), val(p.worklogDates.join(", ") || "없음", 51)] }),
  ]);
  const O = (on: boolean) => para(on ? "O" : " ", { align: AlignmentType.CENTER, after: 0 });
  const goalRows = [
    new TableRow({ tableHeader: true, children: [cell([para("목표", { bold: true, after: 0, align: AlignmentType.CENTER })], 26, true), cell([para("달성", { bold: true, after: 0, align: AlignmentType.CENTER })], 8, true), cell([para("미달성", { bold: true, after: 0, align: AlignmentType.CENTER })], 8, true), cell([para("횟수목표 미달성 원인(분석)", { bold: true, after: 0, align: AlignmentType.CENTER })], 29, true), cell([para("향후계획", { bold: true, after: 0, align: AlignmentType.CENTER })], 29, true)] }),
    ...f.goals.map((g) => new TableRow({ cantSplit: true, children: [cell(paras(g.goal), 26), cell([O(g.achieved === true)], 8), cell([O(g.achieved === false)], 8), cell(paras(g.cause), 29), cell(paras(g.plan), 29)] })),
  ];
  const box = (on: boolean, label: string) => para(`${on ? "■" : "□"} ${label}`, { after: 40 });
  const decisions = MON_DECISIONS.map((d) => box(f.decision === d.value, d.label));
  const options = MON_OPTIONS.map((o) => box(f.options.includes(o), o));
  const opinionText = [
    "1. 급여제공계획의 목표달성상황",
    ...String(f.s1 ?? "").split(/\r?\n/).filter((l) => l.trim()),
    "",
    "2. 종합의견",
    ...String(f.s2 ?? "").split(/\r?\n/).filter((l) => l.trim()),
  ];
  const opinion = table([
    new TableRow({ children: [cell([para("종합 의견", { bold: true, after: 0 })], 100, true)] }),
    new TableRow({ children: [cell([para("작성자 의견", { bold: true, after: 0 })], 60, true), cell([para(" ", { after: 0 })], 40, true)] }),
    new TableRow({ children: [cell(opinionText.map((l) => para(l)), 60), cell([...decisions, para(" ", { after: 40 }), ...options], 40)] }),
  ]);
  const extra: (Paragraph | Table)[] = [];
  if (lasting.length || temp.length) {
    extra.push(para("", { after: 60 }), para("변경 항목(내부 참고 — 포털 입력은 새 급여제공계획서에서)", { bold: true, size: 20 }));
    for (const c of lasting) extra.push(para(`· ${changePhrase(c)}${c.reason ? ` — ${c.reason}` : ""}`));
    for (const c of temp) extra.push(para(`· (일시) ${changePhrase(c)}${c.reason ? ` — ${c.reason}` : ""} — 제공기록지에 건별 사유 기록`));
  }
  const body: (Paragraph | Table)[] = [
    para(`급여제공계획서 모니터링${p.kind === "adhoc" ? " (수시)" : ""}`, { bold: true, size: 30, align: AlignmentType.CENTER, after: 200 }),
    head,
    para("", { after: 60 }),
    table(goalRows),
    para("", { after: 60 }),
    opinion,
    ...extra,
    para("", { after: 200 }),
    para(`작성자(평가자)  ${p.authorName || f.author}  (서명)                시설장                (서명)`, { align: AlignmentType.RIGHT }),
  ];
  const doc = new Document({ sections: [{ properties: { page: { margin: { top: 1000, bottom: 1000, left: 1000, right: 1000 } } }, children: body }] });
  return new Uint8Array(await Packer.toBuffer(doc));
}

export async function planDocx(p: {
  recipient: RecipientHead;
  writtenAt: string;
  appliedFrom: string | null;
  appliedTo: string | null;
  authorName: string;
  goals: string;
  opinion: Record<string, string>;
  time: TimeItem[];
  weekly: { term?: string; count: number; minutes: number } | null;
  changeReason: string;
}): Promise<Uint8Array> {
  const groups: string[] = [];
  for (const t of p.time) if (!groups.includes(t.group)) groups.push(t.group);
  const timeRows: TableRow[] = [new TableRow({ tableHeader: true, children: [cell([para("필요영역", { bold: true, after: 0 })], 22, true), cell([para("필요내용(세부 제공내용)", { bold: true, after: 0 })], 50, true), cell([para("횟수", { bold: true, after: 0 })], 14, true), cell([para("시간(분)", { bold: true, after: 0 })], 14, true)] })];
  for (const g of groups) for (const t of p.time.filter((x) => x.group === g)) timeRows.push(new TableRow({ children: [cell([para(g, { after: 0 })], 22), cell([para(t.label, { after: 0 })], 50), cell([para(t.cycle, { after: 0 })], 14), cell([para(String(t.minutes), { after: 0 })], 14)] }));
  const body: (Paragraph | Table)[] = [
    para("장기요양 급여제공계획서 (초안)", { bold: true, size: 30, align: AlignmentType.CENTER, after: 80 }),
    para("포털 입력용 초안입니다. 공식 계획서는 장기요양정보시스템에서 작성·출력한 것입니다.", { size: 17, align: AlignmentType.CENTER, after: 200 }),
    kv([["수급자", p.recipient.name], ["등급", p.recipient.ltc_grade ?? ""], ["인정번호", p.recipient.ltc_number ?? ""]]),
    kv([["작성일", p.writtenAt], ["적용기간", `${p.appliedFrom ?? ""} ~ ${p.appliedTo ?? ""}`], ["작성자", p.authorName]]),
    kv([["급여", p.weekly ? `방문요양 ${p.weekly.term ?? "주"} ${p.weekly.count}회 (${p.weekly.minutes}분)` : ""], ["하루 합계", `${dailyMinutes(p.time)}분(「일」 주기 항목)`]]),
    para("", { after: 60 }),
    para("장기요양 세부목표", { bold: true, size: 22 }),
    ...paras(p.goals),
    para("", { after: 60 }),
    para("급여 내용", { bold: true, size: 22 }),
    table(timeRows),
    para("", { after: 60 }),
    para("종합의견", { bold: true, size: 22 }),
    ...paras(joinOpinion(p.opinion)),
    ...(p.changeReason.trim() ? [para("", { after: 60 }), para("변경 사유", { bold: true, size: 22 }), ...paras(p.changeReason)] : []),
    para("", { after: 200 }),
    para(`작성자  ${p.authorName}  (서명)          수급자(보호자)                (서명)`, { align: AlignmentType.RIGHT }),
  ];
  const doc = new Document({ sections: [{ properties: { page: { margin: { top: 1000, bottom: 1000, left: 1000, right: 1000 } } }, children: body }] });
  return new Uint8Array(await Packer.toBuffer(doc));
}
