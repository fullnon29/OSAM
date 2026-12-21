// 포털 「직원_다운로드」·「수급자_다운로드」 엑셀을 계약서용으로 읽습니다.
// 머리글 이름으로 열을 찾으므로 열 순서가 바뀌어도 됩니다. 주민번호·계좌가 들어 있어 결과는 화면으로 보내지 않습니다.

import path from "node:path";
import { readXls } from "./xls";
import { readWorkbook, type Sheet } from "./xlsx";
import type { RecipientRow, StaffRow } from "./contract-types";

const tidy = (s: unknown) => String(s ?? "").replace(/\s+/g, "");
const txt = (s: unknown) => String(s ?? "").trim();

async function sheets(file: string): Promise<Sheet[]> {
  return path.extname(file).toLowerCase() === ".xls" ? readXls(file) : readWorkbook(file);
}

function findTable(all: Sheet[], must: string[]): { rows: string[][]; head: string[]; at: number } | null {
  for (const s of all) {
    const at = s.rows.findIndex((r) => must.every((m) => r.some((c) => tidy(c) === m)));
    if (at >= 0) return { rows: s.rows, head: s.rows[at].map(tidy), at };
  }
  return null;
}

/** 엑셀 날짜(2024-04-22 또는 2024.04.22)를 YYYY-MM-DD 로 */
function ymd(v: unknown): string {
  const m = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(txt(v));
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "";
}

function birth6(v: unknown): string {
  const x = txt(v).split(".")[0].replace(/\D/g, "");
  return x ? x.slice(-6).padStart(6, "0") : "";
}

/** 보호자연락처 칸의 「010-1111-2222/」「번호1/번호2」 모양을 정리 */
function phones(v: unknown): string {
  return txt(v).split("/").map((x) => x.trim()).filter(Boolean).join(" / ");
}

export type StaffRead = { rows: StaffRow[]; problems: string[] };
export type RecipientRead = { rows: RecipientRow[]; problems: string[] };

export async function readStaffForContracts(file: string): Promise<StaffRead> {
  const t = findTable(await sheets(file), ["이름", "주민등록번호"]);
  if (!t) return { rows: [], problems: ["직원 엑셀의 제목 줄을 찾지 못했습니다('이름'과 '주민등록번호' 열이 있어야 합니다). 직원_다운로드 파일이 맞는지 확인해 주세요."] };
  const col = (name: string) => t.head.indexOf(name);
  const need = ["이름", "주민등록번호", "휴대전화", "주소", "입사일자", "시급", "직종구분", "수당산정방식", "사회보험가입", "급여계좌"];
  const lack = need.filter((n) => col(n) < 0);
  const problems = lack.length ? [`엑셀에 없는 열: ${lack.join(", ")} — 해당 칸은 비어 있는 것으로 처리합니다.`] : [];
  const g = (r: string[], n: string) => (col(n) < 0 ? "" : txt(r[col(n)]));
  const rows: StaffRow[] = [];
  for (const r of t.rows.slice(t.at + 1)) {
    const name = g(r, "이름");
    if (!name) continue;
    const state = g(r, "상태");
    if (state && state !== "활동") continue;
    const acc = g(r, "급여계좌").split("/");
    rows.push({
      name,
      rrn: g(r, "주민등록번호"),
      phone: g(r, "휴대전화"),
      address: [g(r, "주소"), g(r, "상세주소")].filter(Boolean).join(" "),
      bank: (acc[0] ?? "").trim(),
      account: (acc[1] ?? "").trim(),
      hiredAt: ymd(g(r, "입사일자")),
      payMode: g(r, "수당산정방식"),
      rate: Number(g(r, "시급").replace(/[^\d]/g, "")) || 0,
      role: g(r, "직종구분"),
      kin: g(r, "친족케어") === "○",
      insurance: g(r, "사회보험가입"),
    });
  }
  return { rows, problems };
}

export async function readRecipientsForContracts(file: string): Promise<RecipientRead> {
  const t = findTable(await sheets(file), ["수급자명", "장기요양등급"]);
  if (!t) return { rows: [], problems: ["수급자 엑셀의 제목 줄을 찾지 못했습니다('수급자명'과 '장기요양등급' 열이 있어야 합니다). 수급자_다운로드 파일이 맞는지 확인해 주세요."] };
  const col = (name: string) => t.head.indexOf(name);
  const need = ["장기요양인증번호", "생년월일", "수급자연락처", "거주지_주소", "계약기간_종료", "유효기간_만료", "해지일"];
  const lack = need.filter((n) => col(n) < 0);
  const problems = lack.length ? [`엑셀에 없는 열: ${lack.join(", ")} — 해당 칸은 비어 있는 것으로 처리합니다.`] : [];
  const g = (r: string[], n: string) => (col(n) < 0 ? "" : txt(r[col(n)]));
  const rows: RecipientRow[] = [];
  for (const r of t.rows.slice(t.at + 1)) {
    const name = g(r, "수급자명");
    if (!name) continue;
    const state = g(r, "상태");
    if (state && state !== "수급중") continue;
    rows.push({
      name,
      grade: g(r, "장기요양등급"),
      certNo: g(r, "장기요양인증번호"),
      birth: birth6(g(r, "생년월일")),
      phone: g(r, "수급자연락처"),
      address: [g(r, "거주지_주소"), g(r, "거주지_상세주소")].filter(Boolean).join(" "),
      contractEnd: ymd(g(r, "계약기간_종료")),
      validEnd: ymd(g(r, "유효기간_만료")),
      cancelDate: ymd(g(r, "해지일")),
      kin: g(r, "친족케어").toUpperCase() === "O",
      payRatio: g(r, "자부담비율"),
      guardName: g(r, "보호자명"),
      guardRel: g(r, "관계"),
      guardBirth: g(r, "보호자_생년월일") ? birth6(g(r, "보호자_생년월일")) : "",
      guardPhone: phones(g(r, "보호자연락처")),
    });
  }
  return { rows, problems };
}
