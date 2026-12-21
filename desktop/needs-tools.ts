// 욕구사정 관련 두 가지 도구.
//
//  1) 최신 욕구사정 올리기: 사회복지사가 새로 쓴 욕구사정 서류(hwp·pdf)를 골라 올립니다.
//     욕구사정 서식으로 읽히는 파일만 올리고(그 밖의 파일은 올리지 않고 알려 줍니다), 서류에 적힌 작성일과
//     서술 문장(신체상태·총평 등)까지 저장합니다. 그래야 웹의 총평 초안이 최신 글투와 지난 서술을 참고합니다.
//  2) 전월 업무수행일지 확인: 지난달 일지가 어르신마다 올라와 있는지(누락), 6항 상담·7항 향후계획 내용, 특이점을 엑셀로 봅니다.

import type { SupabaseClient } from "@supabase/supabase-js";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { importDocuments, type ImportProgress, type ImportResult } from "../src/lib/documents/import-runner";
import { cleanFuturePlan, hasNotableKeyword } from "../src/lib/documents/extract-worklog";
import { writeWorkbook, type Cell } from "./xlsx";

/* ── 1) 최신 욕구사정 올리기 ───────────────────────────────── */

export async function uploadNeeds(
  db: SupabaseClient,
  files: string[],
  onProgress: (p: ImportProgress) => void,
  shouldCancel: () => boolean
): Promise<ImportResult> {
  return importDocuments({ files, only: "욕구사정", db, onProgress, shouldCancel });
}

/* ── 2) 전월 업무수행일지 확인 ─────────────────────────────── */

const pad = (n: number) => String(n).padStart(2, "0");
const tidy = (s: string) => String(s ?? "").replace(/\s+/g, "");

/** 지난달 "YYYY-MM" */
export function prevMonth(today = new Date()): string {
  const d = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export type MonthReport = {
  ok: boolean;
  message: string;
  file?: string;
  month: string;
  targets: number;
  written: number;
  missing: string[];
  notable: number;
};

async function fetchAll<T>(db: SupabaseClient, table: string, cols: string, filter?: (q: any) => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    let q: any = db.from(table).select(cols).range(from, from + 999);
    if (filter) q = filter(q);
    const { data, error } = await q;
    if (error) throw new Error(`${table} 을(를) 읽지 못했습니다: ${error.message}`);
    if (!data?.length) break;
    out.push(...(data as T[]));
    if (data.length < 1000) break;
  }
  return out;
}

export async function runWorklogMonth(db: SupabaseClient, ym: string, saveDir: string): Promise<MonthReport> {
  const empty = { month: ym, targets: 0, written: 0, missing: [] as string[], notable: 0 };
  if (!/^\d{4}-\d{2}$/.test(ym)) return { ok: false, message: "월 형식이 맞지 않습니다(예: 2026-10).", ...empty };
  const from = `${ym}-01`;
  const end = new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0);
  const to = `${ym}-${pad(end.getDate())}`;

  // 대상: 급여제공계획서가 있는 어르신(적용이 그 달 끝보다 늦게 시작하는 계획서는 제외)
  const plans = await fetchAll<{ elder_name: string; ltc_no: string | null; applied_from: string | null }>(db, "guide_care_plans", "elder_name, ltc_no, applied_from");
  const targets = plans.filter((p) => !p.applied_from || p.applied_from <= to);

  const docs = await fetchAll<{ id: string; filename: string; extracted_name: string | null; extracted_ltc_number: string | null; document_date: string | null; care_recipient_id: string | null; raw_text: string | null }>(
    db, "care_documents", "id, filename, extracted_name, extracted_ltc_number, document_date, care_recipient_id, raw_text",
    (q) => q.contains("doc_types", ["업무수행일지"]).gte("document_date", from).lte("document_date", to)
  );
  const ids = docs.map((d) => d.id);
  const nar: { document_id: string; section: string; body: string }[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from("narrative_samples").select("document_id, section, body").in("document_id", ids.slice(i, i + 100)).in("section", ["상담기록", "향후계획"]);
    if (error) throw new Error("서술을 읽지 못했습니다: " + error.message);
    nar.push(...((data ?? []) as typeof nar));
  }

  const rows: Cell[][] = [["수급자", "방문일", "급여제공자", "6항 수급자(보호자) 상담", "7항 향후계획 및 기타사항", "특이점", "연결", "파일"]];
  const missing: string[] = [];
  let written = 0;
  let notableCount = 0;
  const used = new Set<string>();

  for (const p of targets.sort((a, b) => a.elder_name.localeCompare(b.elder_name, "ko"))) {
    const mine = docs.filter((d) => (p.ltc_no && d.extracted_ltc_number === p.ltc_no) || tidy(d.extracted_name ?? "") === tidy(p.elder_name));
    if (!mine.length) {
      missing.push(p.elder_name);
      continue;
    }
    written++;
    let anyNotable = false;
    for (const d of mine.sort((a, b) => (a.document_date ?? "").localeCompare(b.document_date ?? ""))) {
      used.add(d.id);
      const consult = nar.filter((n) => n.document_id === d.id && n.section === "상담기록").map((n) => n.body).join(" ");
      const plan = cleanFuturePlan(nar.filter((n) => n.document_id === d.id && n.section === "향후계획").map((n) => n.body).join(" "));
      const hot = hasNotableKeyword(consult) || hasNotableKeyword(plan);
      if (hot) anyNotable = true;
      const giver = /급여제공자\s*성명\s*([가-힣]{2,4})/.exec(d.raw_text ?? "")?.[1] ?? "";
      const flag = (t: string): Cell => (t && hasNotableKeyword(t) ? { v: t, red: true } : t);
      rows.push([p.elder_name, d.document_date ?? "", giver, flag(consult), flag(plan), hot ? { v: "특이", red: true } : "", d.care_recipient_id ? "연결됨" : "미연결", d.filename]);
    }
    if (anyNotable) notableCount++;
  }
  // 대상 명단에 없는 일지(수급자 이름이 계획서에 없는 경우)도 빠뜨리지 않고 아래에 붙입니다.
  for (const d of docs.filter((x) => !used.has(x.id))) {
    const consult = nar.filter((n) => n.document_id === d.id && n.section === "상담기록").map((n) => n.body).join(" ");
    const plan = cleanFuturePlan(nar.filter((n) => n.document_id === d.id && n.section === "향후계획").map((n) => n.body).join(" "));
    rows.push([`${d.extracted_name ?? "?"} (급여제공계획서 명단 밖)`, d.document_date ?? "", /급여제공자\s*성명\s*([가-힣]{2,4})/.exec(d.raw_text ?? "")?.[1] ?? "", consult, plan, "", d.care_recipient_id ? "연결됨" : "미연결", d.filename]);
  }

  const dir = path.join(saveDir, "업무수행일지점검");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `전월일지확인_${ym}.xlsx`);
  const summary: Cell[][] = [
    ["전월 업무수행일지 확인", ym],
    ["대상 어르신(급여제공계획서 기준)", targets.length],
    ["일지가 올라온 어르신", written],
    ["일지가 없는 어르신", missing.length],
    ["특이 키워드가 있는 어르신", notableCount],
    ["올라온 일지 수(그 달 방문일 기준)", docs.length],
    [],
    ["일지가 없는 어르신", missing.join(", ") || "없음"],
    [],
    ["특이점: 약화·변화·호소·병원·기력·낙상·욕창·악화가 들어 있으면 빨간색(「변화 없음」처럼 부정하는 표현은 제외)"],
    ["일지가 안 올라온 것은 포털에서 아직 받지 않았거나 받은 뒤 「최신 욕구사정/서류 올리기」를 하지 않은 경우일 수 있습니다. 포털에서 일지를 받아 올린 뒤 다시 확인하십시오."],
  ];
  await writeWorkbook(file, [
    { name: "요약", rows: summary, widths: [36, 60] },
    { name: "일지 내용", rows, widths: [14, 12, 10, 60, 60, 8, 8, 28] },
  ]);
  return {
    ok: true,
    month: ym,
    targets: targets.length,
    written,
    missing,
    notable: notableCount,
    file,
    message: `${ym}: 대상 ${targets.length}명 중 일지 있음 ${written}명 · 없음 ${missing.length}명 · 특이 ${notableCount}명 — ${file}`,
  };
}

/* ── 일지가 없는 달 찾기 ───────────────────────────────────── */

export type MissingMonths = {
  /** 인정번호 → 일지가 없는 달들 */
  byLtc: Record<string, string[]>;
  /** 이름(안내용) */
  names: Record<string, string>;
  elders: number;
  pairs: number;
  months: string[];
};

/** from~to("YYYY-MM") 사이 달 목록 */
export function monthsBetween(fromYm: string, toYm: string): string[] {
  const out: string[] = [];
  let y = +fromYm.slice(0, 4), m = +fromYm.slice(5, 7);
  const ey = +toYm.slice(0, 4), em = +toYm.slice(5, 7);
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${pad(m)}`);
    m++;
    if (m > 12) { m = 1; y++; }
    if (out.length > 36) break;
  }
  return out;
}

/**
 * 급여제공계획서가 있는 어르신 중, 고른 기간의 달마다 업무수행일지(방문일 기준)가 올라와 있지 않은 달을 찾습니다.
 * 계획서 적용이 그 달이 끝난 뒤에 시작하는 어르신은 그 달에서 뺍니다.
 */
export async function findMissingMonths(db: SupabaseClient, fromYm: string, toYm: string): Promise<MissingMonths> {
  const months = monthsBetween(fromYm, toYm);
  const out: MissingMonths = { byLtc: {}, names: {}, elders: 0, pairs: 0, months };
  if (!months.length) return out;
  const first = `${months[0]}-01`;
  const last = new Date(+toYm.slice(0, 4), +toYm.slice(5, 7), 0);
  const to = `${toYm}-${pad(last.getDate())}`;
  const plans = await fetchAll<{ elder_name: string; ltc_no: string | null; applied_from: string | null }>(db, "guide_care_plans", "elder_name, ltc_no, applied_from");
  const docs = await fetchAll<{ extracted_name: string | null; extracted_ltc_number: string | null; document_date: string | null }>(
    db, "care_documents", "extracted_name, extracted_ltc_number, document_date",
    (q) => q.contains("doc_types", ["업무수행일지"]).gte("document_date", first).lte("document_date", to)
  );
  for (const p of plans) {
    if (!p.ltc_no) continue; // 포털 목록에서 어르신을 가리는 열쇠가 인정번호라, 없으면 수집할 수 없습니다.
    const have = new Set(
      docs.filter((d) => d.extracted_ltc_number === p.ltc_no || tidy(d.extracted_name ?? "") === tidy(p.elder_name)).map((d) => (d.document_date ?? "").slice(0, 7))
    );
    const miss = months.filter((ym) => {
      const monthEnd = new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0);
      const endStr = `${ym}-${pad(monthEnd.getDate())}`;
      if (p.applied_from && p.applied_from > endStr) return false;
      return !have.has(ym);
    });
    if (miss.length) {
      out.byLtc[p.ltc_no] = miss;
      out.names[p.ltc_no] = p.elder_name;
      out.elders++;
      out.pairs += miss.length;
    }
  }
  return out;
}
