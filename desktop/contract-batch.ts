// 계약서 갱신: 미리보기(대상 분류·금액·점검) → 만들기(한글 파일 + 점검표 엑셀 + 작성내역).
// 엑셀은 미리보기 때와 만들 때 각각 다시 읽습니다(주민번호·계좌를 화면으로 보내지 않고, 상태를 들고 있지 않기 위해).
// 출력 파일은 기존 파일을 덮어쓰지 않고, 같은 이름이 있으면 뒤에 시각을 붙입니다.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { applyBox, applyDefault, buildApplications, calcApply, checkApply, listPlans, readPlan, type ApplyEntry } from "./contract-apply";
import { checkGuardian, checkRecipient, checkStaff } from "./contract-check";
import { buildRecipientContracts, buildStaffContracts, staffMoney, TemplateError } from "./contract-hml";
import { readRecipientsForContracts, readStaffForContracts } from "./contract-read";
import type { ContractRules, Finding, PlanLine, PlanResult, RecipientRow, StaffRow } from "./contract-types";
import { writeWorkbook } from "./xlsx";

export type ContractKind = "staff" | "recipient";

type StaffItem = { row: StaffRow; line: PlanLine };
type RecipientItem = { row: RecipientRow; line: PlanLine };

const won = (n: number) => n.toLocaleString("en-US");

function classifyStaff(rows: StaffRow[], rules: ContractRules): StaffItem[] {
  const st = rules.staff;
  return rows.map((row, id) => {
    let include = true;
    let reason = "";
    if (st.excludeNames.includes(row.name)) {
      include = false;
      reason = "대표자 등 별도 제출";
    } else if (row.kin) {
      include = false;
      reason = "가족(친족케어) — 별도 단계";
    } else if (row.role !== "요양보호사") {
      include = false;
      reason = `${row.role || "요양보호사 외"} · ${row.payMode || "월급제"} — 양식 별도(3단계)`;
    }
    const money = staffMoney(row, st);
    const line: PlanLine = {
      id,
      name: row.name,
      kind: row.payMode || "시급",
      include,
      reason,
      detail: money ? (money.over1y ? "근속 1년 이상" : "근속 1년 미만") : "금액 공란",
      total: money ? money.total : null,
      endDate: "",
      findings: include ? checkStaff(row, st) : [],
    };
    return { row, line };
  });
}

/** 어르신 분류. ov 가 있으면 화면에서 고른 보호자·신청서 체크를 기본값 대신 씁니다(만들 때). */
function classifyRecipients(rows: RecipientRow[], rules: ContractRules, planDir: string, ov?: { guardian: Set<number>; apply: Set<number> }): RecipientItem[] {
  const rc = rules.recipient;
  const plans = listPlans(planDir);
  return rows.map((row, id) => {
    const include = !row.kin;
    const guardian = ov ? ov.guardian.has(id) : include && rc.guardianNames.includes(row.name);
    const cand = ov ? ov.apply.has(id) : applyDefault(row, rc);
    let apply = cand;
    const findings: Finding[] = include ? checkRecipient(row, rc) : [];
    if (guardian) findings.push(...checkGuardian(row));
    let note = "";
    if (cand) {
      const plan = readPlan(planDir, plans, row);
      const calc = calcApply(plan, rc);
      const af = checkApply(row, plan, calc, rc, rules.year);
      findings.push(...af);
      // 이용계획서에 방문요양이 없으면 기본으로는 만들지 않습니다(화면에서 직접 체크하면 만듭니다).
      if (!ov && af.some((x) => x.code === "CA2")) apply = false;
      note = applyBox(row, rc).note;
      if (!/기초|의료/.test(row.payRatio) && !rc.veteranNames.includes(row.name)) {
        findings.push({ code: "CA10", severity: "info", title: `자부담 구분 「${row.payRatio || "없음"}」`, detail: "기초·의료급여도 보훈 명단도 아닌데 신청서를 만들도록 체크되어 있습니다." });
      }
      if (/의료/.test(row.payRatio) && !rc.veteranNames.includes(row.name)) {
        findings.push({ code: "CA11", severity: "warn", title: "의료급여 — 보훈 명단에 없음", detail: "구분을 「제1호 외」로 표시했습니다. 기초생활수급(제1호)이면 규칙의 보훈 명단과 구분을 확인하세요." });
      }
    }
    const line: PlanLine = {
      id,
      name: row.name,
      kind: row.kin ? "가족(친족케어)" : "수급자",
      include,
      reason: row.kin ? "가족(친족케어) — 별도 단계" : "",
      detail: row.grade,
      total: null,
      endDate: row.contractEnd,
      findings,
      guardian,
      apply,
      applyNote: note,
    };
    return { row, line };
  });
}

function notices(kind: ContractKind, rules: ContractRules): string[] {
  const out = ["주민번호·계좌 등이 들어 있는 파일이 만들어집니다. 이 PC에서만 열어 주세요."];
  if (kind === "recipient" && !rules.recipient.confirmed) {
    out.push(`수가표는 「고시 확정 전」 자료입니다(${rules.recipient.source || "출처 미입력"}). 확정되면 규칙의 숫자만 고쳐 다시 만드세요.`);
  }
  if (kind === "recipient") {
    out.push("입소·이용신청서는 다음 해 서비스 허가를 받으려고 각 구청에 12월 28일까지 내는 서류입니다(작성일은 규칙에서 바꿉니다). 주민등록번호는 앞 6자리까지만 채웁니다(뒷자리는 엑셀에 없음). 한글에서 직접 적어 주세요. 이용내역서의 서비스·횟수는 받아 둔 개인별장기요양이용계획서에서 읽습니다.");
  }
  return out;
}

export async function planContracts(kind: ContractKind, file: string, rules: ContractRules, planDir: string): Promise<PlanResult> {
  if (!file || !existsSync(file)) return { ok: false, message: "엑셀 파일을 찾을 수 없습니다.", year: rules.year, kind, lines: [], notices: [] };
  const read = kind === "staff" ? await readStaffForContracts(file) : await readRecipientsForContracts(file);
  if (!read.rows.length) return { ok: false, message: read.problems.join("\n") || "읽은 사람이 없습니다.", year: rules.year, kind, lines: [], notices: [] };
  const lines = kind === "staff" ? classifyStaff(read.rows as StaffRow[], rules).map((x) => x.line) : classifyRecipients(read.rows as RecipientRow[], rules, planDir).map((x) => x.line);
  const n = lines.filter((l) => l.include).length;
  return { ok: true, message: [`${lines.length}명을 읽었고 ${n}명이 만들기 대상입니다.`, ...read.problems].join("\n"), year: rules.year, kind, lines, notices: notices(kind, rules) };
}

export type MakeResult = { ok: boolean; message: string; files: string[]; count: number };

function freeName(dir: string, name: string): string {
  const p = path.join(dir, name);
  if (!existsSync(p)) return p;
  const t = new Date();
  const stamp = `${String(t.getHours()).padStart(2, "0")}${String(t.getMinutes()).padStart(2, "0")}${String(t.getSeconds()).padStart(2, "0")}`;
  const ext = path.extname(name);
  return path.join(dir, `${path.basename(name, ext)}_${stamp}${ext}`);
}

function findingLine(fs: Finding[]): string {
  return fs.map((x) => `[${x.code}] ${x.title}`).join(" / ");
}

export async function makeContracts(args: {
  kind: ContractKind;
  file: string;
  rules: ContractRules;
  /** 미리보기에서 만들기로 체크된 줄 번호 */
  includeIds: number[];
  /** 미리보기 때 줄 수(그사이 엑셀이 바뀌었는지 확인) */
  total: number;
  /** 어르신: 보호자(병)를 적을 줄 번호 / 입소·이용신청서를 만들 줄 번호 */
  guardianIds?: number[];
  applyIds?: number[];
  /** 개인별장기요양이용계획서(JSON) 폴더 */
  planDir?: string;
  outDir: string;
  templatesDir: string;
}): Promise<MakeResult> {
  const { kind, file, rules, includeIds, outDir, templatesDir } = args;
  const planDir = args.planDir ?? "";
  try {
    const read = kind === "staff" ? await readStaffForContracts(file) : await readRecipientsForContracts(file);
    if (read.rows.length !== args.total) {
      return { ok: false, message: `미리보기 때(${args.total}명)와 지금 엑셀(${read.rows.length}명)이 다릅니다. 미리보기를 다시 해 주세요.`, files: [], count: 0 };
    }
    const pick = new Set(includeIds);
    mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 10);
    const files: string[] = [];
    let count = 0;
    let items: { line: PlanLine }[];
    let resultMsg = "";
    if (kind === "staff") {
      const all = classifyStaff(read.rows as StaffRow[], rules);
      items = all;
      const chosen = all.filter((x) => pick.has(x.line.id));
      if (!chosen.length) return { ok: false, message: "만들 사람이 없습니다.", files: [], count: 0 };
      const r = buildStaffContracts(path.join(templatesDir, "staff-hourly.hml"), chosen.map((x) => x.row), rules.staff);
      const out = freeName(outDir, `[근로자전체]${rules.year}.근로계약서(시급제).hml`);
      writeFileSync(out, r.xml, "utf8");
      files.push(out);
      count = r.count;
    } else {
      const all = classifyRecipients(read.rows as RecipientRow[], rules, planDir, { guardian: new Set(args.guardianIds ?? []), apply: new Set(args.applyIds ?? []) });
      items = all;
      const chosen = all.filter((x) => pick.has(x.line.id));
      const forms = all.filter((x) => x.line.apply);
      if (!chosen.length && !forms.length) return { ok: false, message: "만들 사람이 없습니다.", files: [], count: 0 };
      const msgs: string[] = [];
      if (chosen.length) {
        const r = buildRecipientContracts(path.join(templatesDir, "recipient-change.hml"), chosen.map((x) => ({ row: x.row, guardian: !!x.line.guardian })), rules.recipient);
        const out = freeName(outDir, `[수급자전체]${rules.year}.변경계약서.hml`);
        writeFileSync(out, r.xml, "utf8");
        files.push(out);
        count = r.count;
        msgs.push(`${r.count}명의 변경계약서(보호자 칸 ${chosen.filter((x) => x.line.guardian).length}명)`);
      }
      if (forms.length) {
        const plans = listPlans(planDir);
        const entries: ApplyEntry[] = forms.map((x) => ({ row: x.row, calc: calcApply(readPlan(planDir, plans, x.row), rules.recipient), box: applyBox(x.row, rules.recipient).box }));
        const r = buildApplications(path.join(templatesDir, "apply-form.hml"), entries, rules.recipient, rules.year);
        const out = freeName(outDir, `[수급자전체]${rules.year}.입소이용신청서.hml`);
        writeFileSync(out, r.xml, "utf8");
        files.push(out);
        msgs.push(`${r.count}명의 입소·이용신청서`);
      }
      resultMsg = msgs.join(", ") + "를 만들었습니다. 한글에서 처음 두 장과 마지막 장을 열어 확인해 주세요. 신청서의 주민등록번호 뒷자리는 직접 적어 주세요.";
    }

    // 점검표(엑셀) — 주민번호·계좌 없이 이름·구분·금액·경고만
    const lines = items.map((x) => x.line);
    const head = kind === "staff" ? ["이름", "구분", "만들기", "근속", "총시급", "제외 사유", "점검"] : ["이름", "구분", "만들기", "등급", "계약 종료", "보호자 칸", "신청서", "제외 사유", "점검"];
    const rows = lines.map((l) =>
      kind === "staff"
        ? [l.name, l.kind, pick.has(l.id) ? "예" : "아니오", l.detail, l.total ? won(l.total) : "", l.reason, findingLine(l.findings)]
        : [l.name, l.kind, pick.has(l.id) ? "예" : "아니오", l.detail, l.endDate, pick.has(l.id) && l.guardian ? "예" : "", l.apply ? `예(${l.applyNote})` : "", l.reason, findingLine(l.findings)],
    );
    const xlsxPath = freeName(outDir, `${rules.year}_${kind === "staff" ? "근로계약서" : "수급자계약서"}_점검표_${stamp}.xlsx`);
    await writeWorkbook(xlsxPath, [{ name: "점검표", rows: [head, ...rows], widths: kind === "staff" ? [12, 12, 8, 14, 12, 28, 60] : [12, 12, 8, 10, 12, 9, 22, 28, 60] }]);
    files.push(xlsxPath);

    // 작성내역(.md) — 개인정보 없음
    const md = writeLedger(kind, rules, lines, pick, stamp);
    const mdPath = freeName(outDir, `${rules.year}_${kind === "staff" ? "근로계약서" : "수급자계약서"}_작성내역_${stamp}.md`);
    writeFileSync(mdPath, md, "utf8");
    files.push(mdPath);

    return { ok: true, message: resultMsg || `${count}명의 계약서를 만들었습니다. 한글에서 처음 두 장과 마지막 장을 열어 확인해 주세요.`, files, count };
  } catch (e) {
    if (e instanceof TemplateError) return { ok: false, message: `양식 문제로 만들기를 멈췄습니다: ${e.message}`, files: [], count: 0 };
    return { ok: false, message: `만들기에 실패했습니다: ${(e as Error).message}`, files: [], count: 0 };
  }
}

function writeLedger(kind: ContractKind, rules: ContractRules, lines: PlanLine[], pick: Set<number>, stamp: string): string {
  const made = lines.filter((l) => pick.has(l.id));
  const skipped = lines.filter((l) => !pick.has(l.id));
  const o: string[] = [];
  o.push(`# ${rules.year} ${kind === "staff" ? "근로계약서(시급제)" : "장기요양급여 변경계약서"} 작성내역 (${stamp})`, "");
  o.push("- 이 문서에는 주민번호·계좌·주소를 적지 않았습니다.", "");
  if (kind === "staff") {
    const s = rules.staff;
    o.push("## 적용한 규칙", `- 최저시급 ${won(s.minWage)} · 주휴 ${won(s.juhyu)} · 기타수당(1년 미만 ${won(s.etcUnder1y)} / 1년 이상 ${won(s.etcOver1y)})`);
    o.push(`- 표준 시급 ${won(s.standardRate)}원이 아닌 사람은 금액 칸을 비움 · 근속 기준일 ${s.tenureRef} · 급여적용 ${s.periodStart} ~ ${s.periodEnd} · 계약일 ${s.contractDate}`, "");
    const byTotal = new Map<string, number>();
    for (const l of made) byTotal.set(l.total ? `${won(l.total)}원` : "공란", (byTotal.get(l.total ? `${won(l.total)}원` : "공란") ?? 0) + 1);
    o.push("## 금액 결과", ...[...byTotal].map(([k, v]) => `- ${k}: ${v}명`), "");
  } else {
    const r = rules.recipient;
    o.push("## 적용한 규칙", `- 변경일자 ${r.changeDate} · 계약일 ${r.contractDate} · 변경 전 수가 시작 ${r.feeFromSince}`);
    o.push(`- 수가 출처: ${r.source || "(미입력)"} · ${r.confirmed ? "고시 확정" : "**고시 확정 전**"}`);
    o.push(`- 입소·이용신청서 작성일 ${r.applyDate} · 보훈 가족 명단 ${r.veteranNames.join(", ") || "(없음)"}`, "");
    const gs = made.filter((l) => l.guardian);
    if (gs.length) o.push(`## 보호자(병) 칸을 채운 어르신 ${gs.length}명`, gs.map((l) => l.name).join(", "), "");
    const ap = lines.filter((l) => l.apply);
    if (ap.length) o.push(`## 입소·이용신청서를 만든 어르신 ${ap.length}명`, ap.map((l) => `${l.name}(${l.applyNote})`).join(", "), "");
  }
  o.push(`## 만든 사람 ${made.length}명`, made.map((l) => l.name).join(", "), "");
  if (skipped.length) {
    o.push(`## 만들지 않은 사람 ${skipped.length}명`, ...skipped.map((l) => `- ${l.name}${l.reason ? ` — ${l.reason}` : ""}`), "");
  }
  const warns = made.filter((l) => l.findings.length);
  if (warns.length) {
    o.push("## 확인할 것(점검)", ...warns.map((l) => `- ${l.name}: ${findingLine(l.findings)}`), "");
  }
  o.push("## 한글에서 확인", "- 한 파일에 한 사람이 한 장씩 이어져 있습니다. 앞 두 장·중간 한 장·마지막 장을 열어 날짜·금액·칸 모양을 확인하세요. 앱은 한글 화면을 대신 검증하지 못합니다.", "");
  return o.join("\n");
}
