// 한글(HML) 양식에 사람별 값을 채워 한 파일(1명 1장)로 만듭니다.
// 양식(contract-templates\*.hml)은 한 장짜리 견본이고, 그 장을 사람 수만큼 복사해 칸 글자(<CHAR>)만 바꿉니다.
// 양식이 예상과 달라지면(칸 수·제목 칸이 다름) 잘못된 계약서를 만들지 않도록 Error 로 멈춥니다.

import { readFileSync } from "node:fs";
import type { RecipientRow, RecipientRules, StaffRow, StaffRules } from "./contract-types";

const CH = /<CHAR>([\s\S]*?)<\/CHAR>/g;

export class TemplateError extends Error {}

export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function unesc(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export type Parts = { head: string; sec: string; tail: string; chars: string[] };

export function splitTemplate(file: string, label: string): Parts {
  const s = readFileSync(file, "utf8");
  const bi = s.indexOf("<BODY>");
  const first = s.indexOf("<SECTION ", bi);
  const end = s.lastIndexOf("</SECTION>") + "</SECTION>".length;
  if (bi < 0 || first < 0 || end < first) throw new TemplateError(`${label} 양식 파일 구조를 읽지 못했습니다(<BODY>/<SECTION> 없음).`);
  const sec = s.slice(first, end);
  const chars = [...sec.matchAll(CH)].map((m) => unesc(m[1]));
  return { head: s.slice(0, first), sec, tail: s.slice(end), chars };
}

export function need(cond: boolean, msg: string): void {
  if (!cond) throw new TemplateError(msg);
}

/** 순서대로 세어 index 번째 <CHAR> 를 바꿉니다. 값이 빈 문자열이면 <CHAR/> */
function replaceChars(sec: string, val: Map<number, string>): string {
  let k = -1;
  return sec.replace(CH, (m) => {
    k++;
    if (!val.has(k)) return m;
    const v = val.get(k) as string;
    return v ? `<CHAR>${esc(v)}</CHAR>` : "<CHAR/>";
  });
}

/** 문자열 그대로 모두 바꿈(특수 기호 해석 없음) */
export function sub(s: string, a: string, b: string): string {
  return s.split(a).join(b);
}

export function assemble(p: Parts, secs: string[]): string {
  const head = p.head.replace(/SecCnt="\d+"/, `SecCnt="${secs.length}"`);
  const body = secs.map((x, n) => x.replace(/<SECTION Id="\d+"/, `<SECTION Id="${n}"`)).join("");
  return head + body + p.tail;
}

const pad2 = (n: string | number) => String(n).padStart(2, "0");
export const parse = (d: string) => {
  const [y, m, dd] = d.split("-");
  return { y, m: pad2(m), d: pad2(dd), mi: Number(m), di: Number(dd) };
};

/* ───────────── 직원 근로계약서(시급제) ───────────── */

export function insuranceMarks(code: string): string {
  const on = (ch: string, label: string) => (code.includes(ch) ? "■ " : "□ ") + label;
  return "  " + on("고", "고용보험") + "     " + on("산", "산재보험") + "     " + on("국", "국민연금") + "     " + on("건", "건강보험");
}

/** 직원 한 명의 금액. 표준 시급이 아니면 null(금액 칸을 비움) */
export function staffMoney(r: StaffRow, rules: StaffRules): { over1y: boolean; etc: number; total: number } | null {
  if (r.rate !== rules.standardRate) return null;
  const over1y = !!r.hiredAt && r.hiredAt <= rules.tenureRef;
  const etc = over1y ? rules.etcOver1y : rules.etcUnder1y;
  return { over1y, etc, total: rules.minWage + rules.juhyu + etc };
}

export function buildStaffContracts(templateFile: string, people: StaffRow[], rules: StaffRules): { xml: string; count: number } {
  const p = splitTemplate(templateFile, "직원 근로계약서");
  const c = p.chars;
  need(c.length === 111, `직원 양식의 칸 수가 예상(111)과 다릅니다(${c.length}). 양식이 바뀌었으면 앱 갱신이 필요합니다.`);
  need(c[40] === "기본급" && c[43] === "주휴수당" && c[46].startsWith("기타수당") && c[48] === "총시급", "직원 양식의 임금표 칸 위치가 예상과 다릅니다.");
  need(c[103].startsWith("주민번호") && c[105].startsWith("주") && c[110].startsWith("성"), "직원 양식의 인적사항 칸 위치가 예상과 다릅니다.");
  const FLD = /<FIELDBEGIN Command="=SUM\(ABOVE\)\?\?%g,;;[\d,]+"[^>]*\/><CHAR>[\d,]+<\/CHAR><FIELDEND[^>]*\/>/g;
  need((p.sec.match(FLD) ?? []).length === 1, "직원 양식에서 총시급 합계 수식을 찾지 못했습니다.");
  const oldAmt = [c[42], c[44], c[47]];
  const oldTot = c[49];
  need(/원$/.test(oldAmt[0]) && /원$/.test(oldAmt[1]) && /원$/.test(oldAmt[2]) && /^[\d,]+$/.test(oldTot), "직원 양식의 금액 칸 모양이 예상과 다릅니다.");
  const insOld = "<CHAR>  □ 고용보험     □ 산재보험     □ 국민연금     □ 건강보험</CHAR>";
  need(p.sec.includes(insOld), "직원 양식에서 사회보험 체크 줄을 찾지 못했습니다.");

  const ps = parse(rules.periodStart), pe = parse(rules.periodEnd), cd = parse(rules.contractDate);
  const fixed: [string, string][] = [];
  const from = /<CHAR>(  \d{4} 년   \d\d 월  \d\d 일부터)<\/CHAR>/.exec(p.sec);
  const range = /<CHAR>( 1\) 급여적용기간 :[^<]*)<\/CHAR>/.exec(p.sec);
  const cdate = /<CHAR>(근로계약일 :[^<]*)<\/CHAR>/.exec(p.sec);
  need(!!from && !!range && !!cdate, "직원 양식에서 날짜 문구(근로계약기간·급여적용기간·근로계약일)를 찾지 못했습니다.");
  fixed.push([from![1], `  ${ps.y} 년   ${ps.m} 월  ${ps.d} 일부터`]);
  fixed.push([range![1], ` 1) 급여적용기간 :  ${ps.y} 년 ${ps.m}월 ${ps.d}일부터   ${pe.y}년 ${pe.m}월 ${pe.d}일까지`]);
  fixed.push([cdate![1], `근로계약일 :   ${cd.y}  년  ${cd.m} 월  ${cd.d} 일 `]);

  const out: string[] = [];
  for (const d of people) {
    let sec = p.sec;
    for (const [a, b] of fixed) sec = sub(sec, `<CHAR>${esc(a)}</CHAR>`, `<CHAR>${esc(b)}</CHAR>`);
    const money = staffMoney(d, rules);
    if (!money) {
      for (const a of oldAmt) sec = sub(sec, `<CHAR>${esc(a)}</CHAR>`, "<CHAR>          원</CHAR>");
      sec = sec.replace(FLD, () => "<CHAR>        </CHAR>");
    } else {
      const rep = (a: string, b: string) => (sec = sub(sec, `<CHAR>${esc(a)}</CHAR>`, `<CHAR>${b}</CHAR>`));
      rep(oldAmt[0], `${rules.minWage.toLocaleString("en-US")} 원`);
      rep(oldAmt[1], `${rules.juhyu.toLocaleString("en-US")} 원`);
      rep(oldAmt[2], `${money.etc.toLocaleString("en-US")} 원`);
      const t = money.total.toLocaleString("en-US");
      sec = sec.replace(/(<FIELDBEGIN Command="=SUM\(ABOVE\)\?\?%g,;;)[\d,]+(")/, (_m, a, b) => `${a}${t}${b}`);
      sec = sub(sec, `<CHAR>${esc(oldTot)}</CHAR>`, `<CHAR>${t}</CHAR>`);
    }
    sec = sub(sec, insOld, `<CHAR>${insuranceMarks(d.insurance)}</CHAR>`);
    const val = new Map<number, string>([
      [1, c[1].replace(/(라 함\)과\s*)\S+(\s*\(이하)/, (_m, a, b) => a + d.name + b)],
      [19, c[19].replace(/(② 근무시간 :\s*)\S+/, (_m, a) => a + "09:00~12:00")],
      [61, `   ( ${d.bank},${d.account},${d.name} )`],
      [102, d.name],
      [104, d.rrn],
      [106, d.address || " "],
      [109, `(연락처: ${d.phone} )`],
    ]);
    out.push(replaceChars(sec, val));
  }
  return { xml: assemble(p, out), count: out.length };
}

/* ───────────── 어르신 변경계약서 ───────────── */

const ORDER = ["30", "150", "60", "180", "90", "210", "120", "240"]; // 양식의 수가 칸 순서
export const won = (n: number) => n.toLocaleString("en-US");
const dotted = (d: string) => {
  const x = parse(d);
  return `${x.y}. ${x.m}. ${x.d}`;
};

export type RecipientEntry = { row: RecipientRow; /** 본인이 서명할 수 없어 보호자(병) 칸을 채울지 */ guardian: boolean };

/** 보호자(병) 칸의 빈 값 칸 3개(성명·생년월일·연락처)는 <CHAR> 가 없어서, 칸 글자를 바꾼 뒤에 채워 넣습니다. */
function fillGuardian(sec: string, g: RecipientRow): string {
  const a = sec.indexOf("<CHAR>(병)</CHAR>");
  const b = sec.indexOf("<CHAR>※  변경사항", a);
  let blk = sec.slice(a, b);
  const vals = [g.guardName, g.guardBirth, g.guardPhone];
  let k = 0;
  blk = blk.replace(/<TEXT CharShape="11"\/>/g, (m) => {
    const v = vals[k++];
    return v ? `<TEXT CharShape="11"><CHAR>${esc(v)}</CHAR></TEXT>` : m;
  });
  return sec.slice(0, a) + blk + sec.slice(b);
}

export function buildRecipientContracts(templateFile: string, people: RecipientEntry[], rules: RecipientRules): { xml: string; count: number } {
  const p = splitTemplate(templateFile, "어르신 변경계약서");
  const c = p.chars;
  need(c.length === 188, `어르신 양식의 칸 수가 예상(188)과 다릅니다(${c.length}). 양식이 바뀌었으면 앱 갱신이 필요합니다.`);
  need(c[8] === "성 명" && c[10] === "등 급" && c[16] === "연락처" && c[18] === "주 소", "어르신 양식의 인적사항 칸 위치가 예상과 다릅니다.");
  need(/^\d{4}\.\d\d\.\d\d\.$/.test(c[61]) && /\d{4}\. \d\d\. \d\d부터 \d{4}\. \d\d\. \d\d까지/.test(c[62]) && c[63].includes("년"), "어르신 양식의 변경일자·계약기간·체결일 칸 위치가 예상과 다릅니다.");
  need(c[40] === "(병)" && c[41] === "성 명" && c[42] === "관 계" && c[43].startsWith("“갑”") && c[44] === "생년월일" && c[45] === "연락처" && c[46] === "주 소", "어르신 양식의 대리인·보호자(병) 칸 위치가 예상과 다릅니다.");
  {
    const a = p.sec.indexOf("<CHAR>(병)</CHAR>");
    const b = p.sec.indexOf("<CHAR>※  변경사항", a);
    need(a >= 0 && b > a && (p.sec.slice(a, b).match(/<TEXT CharShape="11"\/>/g) ?? []).length === 3, "어르신 양식의 보호자(병) 빈 칸 모양이 예상과 다릅니다.");
  }
  need(c[74].startsWith("(") && c[136].startsWith("(") && /원$/.test(c[80]) && /^[\d,]+$/.test(c[142]), "어르신 양식의 별표 칸 위치가 예상과 다릅니다.");

  const cc = parse(rules.contractDate);
  const chg = parse(rules.changeDate);
  const fromSince = parse(rules.feeFromSince);
  const fromTag = `(${fromSince.y}.${fromSince.m}.${fromSince.d}.부터)`;
  const toTag = `(${chg.y}.${chg.m}.${chg.d}.부터)`;

  const byul = new Map<number, string>();
  byul.set(74, fromTag).set(98, fromTag).set(136, toTag).set(160, toTag);
  ORDER.forEach((m, k) => {
    byul.set(80 + 2 * k, won(rules.feeFrom[m]) + "원");
    byul.set(142 + 2 * k, won(rules.feeTo[m]));
  });
  ["1", "2", "3", "4", "5"].forEach((g, k) => {
    byul.set(104 + 2 * k, won(rules.limitFrom[g]));
    byul.set(166 + k, won(rules.limitTo[g]));
  });

  const out: string[] = [];
  for (const { row: d, guardian } of people) {
    const end = d.contractEnd ? dotted(d.contractEnd) : "    .    .    ";
    const val = new Map<number, string>(byul);
    val.set(9, d.name);
    val.set(12, d.grade);
    val.set(13, `( ${d.certNo} )`);
    val.set(15, d.birth);
    val.set(17, d.phone);
    val.set(19, d.address ? " " + d.address : "");
    val.set(61, `${chg.y}.${chg.m}.${chg.d}.`);
    val.set(62, c[62].replace(/\d{4}\. \d\d\. \d\d부터 \d{4}\. \d\d\. \d\d까지/, `${dotted(rules.changeDate)}부터 ${end}까지`));
    val.set(63, `${cc.y} 년    ${cc.mi}  월   ${cc.di} 일 `);
    if (guardian && d.guardRel) val.set(43, `“갑”  의 (${d.guardRel})`);
    let sec = replaceChars(p.sec, val);
    if (guardian) sec = fillGuardian(sec, d);
    out.push(sec);
  }
  return { xml: assemble(p, out), count: out.length };
}
