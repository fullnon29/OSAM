// 포털 창에서 사람이 직접 내려받은 PDF 를 열어 어르신·서류 종류·날짜를 알아내고
//   <어르신>_<서류 이름>_<날짜>.pdf   로 이름을 바꿔 서류 종류별 폴더에 둡니다.
// 모니터링이면 작업 폴더\모니터링\ 으로 옮기고 앱의 모니터링 기록에도 바로 보관합니다.
//
// 자동 받기(일지 수집·계획서 받기 등)가 받는 파일은 건드리지 않습니다(portal.ts 가 그런 때는 부르지 않음).
// 이름·종류·날짜를 확실히 알아내지 못하면 파일을 그대로 둡니다.

import type { SupabaseClient } from "@supabase/supabase-js";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import { classifyDocument } from "../src/lib/documents/classify";
import { extractPdfText } from "../src/lib/documents/extract-text";
import { extractWorklog } from "../src/lib/documents/extract-worklog";
import { identifyDocument } from "../src/lib/documents/identify";
import { readMonitoringPdf } from "../src/lib/documents/monitoring-parse";
import { importMonitoringDoc } from "./care-core";

/** 포털이 PDF 에 붙이는 기본 이름(report.pdf, report (12).pdf)일 때만 손봅니다. */
const GENERIC = /^report(\s*\(\d+\))?\.pdf$/i;

const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, "_").trim();

function freePath(dir: string, base: string): string {
  mkdirSync(dir, { recursive: true });
  let p = path.join(dir, `${base}.pdf`);
  for (let n = 2; existsSync(p); n++) p = path.join(dir, `${base} (${n}).pdf`);
  return p;
}

const dateIn = (text: string, label: RegExp): string | null => {
  const m = label.exec(text);
  if (!m) return null;
  const d = m[1].replace(/[.\s]/g, "-").replace(/-+/g, "-").replace(/-$/, "");
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
};

export async function sortDownloadedPdf(file: string, workDir: string, getDb: () => SupabaseClient): Promise<{ file: string; message: string } | null> {
  const name0 = path.basename(file);
  if (!workDir || !GENERIC.test(name0)) return null;
  if (statSync(file).size > 30 * 1024 * 1024) return null;
  const bytes = readFileSync(file);
  const text = (await extractPdfText(bytes)).text;
  const types = classifyDocument(text);

  // 모니터링: 모니터링 폴더로 옮기고 앱에도 보관
  if (types.includes("모니터링")) {
    const doc = await readMonitoringPdf(new Uint8Array(bytes));
    if (!doc || !doc.recipient.name || !doc.evalDate) return null;
    const target = freePath(path.join(workDir, "모니터링"), `${safe(doc.recipient.name)}_모니터링_${doc.evalDate}`);
    renameSync(file, target);
    let note = "";
    try {
      const r = await importMonitoringDoc(getDb(), new Uint8Array(bytes), path.basename(target));
      note = ` · ${r.message}`;
    } catch (e) {
      note = ` · 앱 모니터링 기록에는 넣지 못했습니다(${e instanceof Error ? e.message : String(e)}). 어르신 화면의 「받은 서류 읽어 넣기」로 넣을 수 있습니다.`;
    }
    return { file: target, message: `모니터링으로 분류: ${path.basename(target)}${note}` };
  }

  const id = identifyDocument(text, undefined);

  // 업무수행일지: 같은 폴더에서 이름만 바꿉니다
  if (types.includes("업무수행일지")) {
    const wl = extractWorklog(text);
    if (!id.name || !wl?.visitDate) return null;
    const target = freePath(path.dirname(file), `${safe(id.name)}_업무수행일지_${wl.visitDate}`);
    renameSync(file, target);
    return { file: target, message: `업무수행일지로 분류: ${path.basename(target)}` };
  }

  // 급여제공계획서(작성일을 읽을 수 있을 때만)
  if (types.includes("급여제공계획")) {
    const date = dateIn(text, /작성일[^\d]{0,6}(\d{4}[.\-]\s?\d{2}[.\-]\s?\d{2})/);
    if (!id.name || !date) return null;
    const target = freePath(path.join(workDir, "급여제공계획서"), `${safe(id.name)}_급여제공계획서_${date}`);
    renameSync(file, target);
    return { file: target, message: `급여제공계획서로 분류: ${path.basename(target)}` };
  }
  return null;
}
