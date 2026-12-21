// 포털 「직원_다운로드」 양식(직원 현황)을 읽습니다.
//
//   No · 이름 · 휴대전화 · 친족케어(○) · 건강검진(최종)
//
// 열은 제목 글자로 찾습니다. 앞으로 양식에 생년월일·입사일·구분(직종) 열이 더해져도 읽을 수 있습니다.
// .xls(포털이 주는 형식)와 .xlsx(엑셀에서 다시 저장한 것) 모두 읽습니다.

import path from "node:path";
import { readXls } from "./xls";
import { readWorkbook, type Sheet } from "./xlsx";
import { toIsoDate } from "./schedule-plan";

export type RosterRow = {
  name: string;
  /** 숫자만 */
  phone: string;
  kinCare: boolean;
  /** YYYY-MM-DD, 없으면 "" */
  healthCheckedAt: string;
  /** 양식에 있을 때만 */
  birth?: string;
  hiredAt?: string;
  /** 「사회복지사」가 적혀 있으면 social_worker */
  role?: "employee" | "social_worker";
};

export type RosterRead = { rows: RosterRow[]; problems: string[] };

const tidy = (s: string | undefined) => (s ?? "").replace(/\s+/g, "");
const digits = (s: string) => s.replace(/\D/g, "");
const YES = /^(○|o|y|yes|예|1|true|✓|v)$/i;

export async function readRoster(file: string): Promise<RosterRead> {
  const ext = path.extname(file).toLowerCase();
  const sheets: Sheet[] = ext === ".xls" ? await readXls(file) : await readWorkbook(file);
  const problems: string[] = [];
  let headerAt = -1;
  let sheet: Sheet | undefined;
  for (const s of sheets) {
    const at = s.rows.findIndex((r) => r.some((c) => tidy(c) === "이름") && r.some((c) => /^(휴대전화|휴대폰|전화번호|연락처|전화)$/.test(tidy(c))));
    if (at >= 0) {
      sheet = s;
      headerAt = at;
      break;
    }
  }
  if (!sheet) return { rows: [], problems: ["제목 줄을 찾지 못했습니다('이름'과 '휴대전화'가 같은 줄에 있어야 합니다)."] };
  const head = sheet.rows[headerAt].map(tidy);
  const col = (re: RegExp) => head.findIndex((h) => re.test(h));
  const cName = col(/^이름$/);
  const cPhone = col(/^(휴대전화|휴대폰|전화번호|연락처|전화)$/);
  const cKin = col(/^친족케어/);
  const cHealth = col(/^건강검진/);
  const cBirth = col(/^생년월일|^생일/);
  const cHired = col(/^입사일|^입사/);
  const cRole = col(/^(구분|직종|종사자구분|직책|직급)$/);

  const rows: RosterRow[] = [];
  let bad = 0;
  for (let r = headerAt + 1; r < sheet.rows.length; r++) {
    const row = sheet.rows[r];
    const name = (row[cName] ?? "").replace(/\s+/g, " ").trim();
    if (!name) continue;
    const phone = digits(row[cPhone] ?? "");
    if (phone.length < 10 || phone.length > 11) {
      bad++;
      problems.push(`${name}: 휴대전화를 읽지 못해 건너뜁니다.`);
      continue;
    }
    const item: RosterRow = {
      name,
      phone,
      kinCare: cKin >= 0 && YES.test((row[cKin] ?? "").trim()),
      healthCheckedAt: cHealth >= 0 ? toIsoDate(row[cHealth] ?? "") ?? "" : "",
    };
    if (cBirth >= 0) {
      const d = digits(row[cBirth] ?? "");
      const b = d.length === 8 ? d.slice(2) : d;
      if (b.length === 6) item.birth = b;
    }
    if (cHired >= 0) {
      const h = toIsoDate(row[cHired] ?? "");
      if (h) item.hiredAt = h;
    }
    if (cRole >= 0) item.role = /사회복지/.test(row[cRole] ?? "") ? "social_worker" : "employee";
    rows.push(item);
  }
  if (bad) problems.push(`읽지 못해 건너뛴 줄 ${bad}건`);
  return { rows, problems };
}
