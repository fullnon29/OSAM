// 어르신마다 가장 최근 급여제공계획서를 포털에서 받아 둡니다.
//
// 로그인과 화면 이동은 직접 해 두십니다: 급여계약 → 급여제공계획서 → 「급여제공계획서 내역」 탭에서 「조회」까지.
// 이 프로그램은 목록에서 어르신마다 적용기간이 가장 늦은 계획서 한 줄을 골라, 사람이 「출력」을 누르는 것과 같게 출력해서
//   <저장폴더>/급여제공계획서/<이름>_<인정번호>_<계획서번호>.pdf   와
//   <같은 이름>.json   (그 순간 화면 자료 — PDF 내용을 표로 바꿀 때 대조하는 용도)
// 를 남깁니다. 이미 받은 계획서(같은 번호)는 건너뛰므로 여러 번 돌려도 새 계획서만 받습니다.
// 열람 사유 창은 기존 수집기처럼 선택한 사유로 답하고, 그대로 공단에 기록됩니다.

import { existsSync, mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { closePreviewWindows, closeWindowsOpenedAfter, looksFilled, portalWindows, runStep, wait, waitForDownload } from "./portal";
import { stepConfirmWarning, stepExportPdf, STEP_CLOSE_PREVIEW } from "./portal-steps";
import { STEP_PLAN_LOCATE, STEP_PLAN_READ, stepPlanPrint } from "./plan-steps";

export type PlanLog = { kind: "info" | "ok" | "warn" | "error"; text: string };
export type PlanDlOptions = {
  saveDir: string;
  reason: string;
  /** 첫 한 명만 받아 시험 */
  onlyOne: boolean;
  /** 이름으로 고르기(비우면 전체) */
  names?: string[];
  /** 한 명을 받아 저장한 직후 부르는 곳(받은 .json 내용을 표로 바꿔 앱 DB 에 반영). 돌려준 글이 로그에 남습니다. */
  onSaved?: (json: Record<string, unknown>) => Promise<string>;
};
export type PlanDlResult = { saved: number; skipped: number; failed: number; stopped: boolean; folder: string };

type ListRow = Record<string, string> & { i: number };

let stopRequested = false;
export function requestPlanStop(): void {
  stopRequested = true;
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, "_").trim();

/** 어르신마다(장기요양관리번호) 적용기간 시작이 가장 늦은 줄, 같으면 계획서 번호가 큰 줄 */
export function latestPerElder(rows: ListRow[]): ListRow[] {
  const best = new Map<string, ListRow>();
  for (const r of rows) {
    const key = r.LTC_MGMT_NO;
    if (!key || !r.POF_PLNPP_MGMT_NO) continue;
    const cur = best.get(key);
    const rank = (x: ListRow) => (x.ADPT_FR_DT || "") + "|" + x.POF_PLNPP_MGMT_NO;
    if (!cur || rank(r) > rank(cur)) best.set(key, r);
  }
  return [...best.values()].sort((a, b) => a.i - b.i);
}

export async function runPlanDownload(opts: PlanDlOptions, onLog: (l: PlanLog) => void): Promise<PlanDlResult> {
  stopRequested = false;
  const dir = path.join(opts.saveDir, "급여제공계획서");
  mkdirSync(dir, { recursive: true });
  const result: PlanDlResult = { saved: 0, skipped: 0, failed: 0, stopped: false, folder: dir };
  const baseline = new Set(portalWindows().map((w) => w.id));

  const located = await runStep(STEP_PLAN_LOCATE);
  for (const a of (located.alerts as string[]) ?? []) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
  if (!located.ok) {
    onLog({ kind: "error", text: String(located.reason) });
    return result;
  }
  const all = (located.rows as ListRow[]) ?? [];
  let targets = latestPerElder(all);
  if (opts.names?.length) {
    const want = new Set(opts.names.map((n) => n.replace(/\s/g, "")));
    targets = targets.filter((r) => want.has((r.FNM || "").replace(/\s/g, "")));
  }
  onLog({ kind: "info", text: `목록 ${all.length}줄 → 어르신 ${targets.length}명의 최신 계획서를 받습니다.` });
  if (!targets.length) return result;

  // 이미 받은 것(같은 계획서 번호)은 건너뜁니다.
  const have = new Set(readdirSync(dir).map((f) => f.replace(/\.(pdf|json)$/i, "")));

  let failures = 0;
  let skipReasonStep = false;
  for (let n = 0; n < targets.length; n++) {
    if (stopRequested) {
      result.stopped = true;
      onLog({ kind: "warn", text: "중지했습니다." });
      break;
    }
    const row = targets[n];
    const tag = `${n + 1}/${targets.length}`;
    const name = row.FNM || "(이름 없음)";
    const stem = `${safe(name)}_${row.LTC_MGMT_NO}_${row.POF_PLNPP_MGMT_NO}`;
    if (have.has(stem)) {
      result.skipped++;
      onLog({ kind: "info", text: `${tag} · ${name} 이미 받은 계획서(${row.POF_PLNPP_MGMT_NO})라 건너뜁니다.` });
      continue;
    }

    closePreviewWindows();
    await runStep(STEP_CLOSE_PREVIEW);

    // 1) 줄을 고르고 「출력」
    const print = await runStep(stepPlanPrint(row.i, row.POF_PLNPP_MGMT_NO));
    for (const a of (print.alerts as string[]) ?? []) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
    if (!print.ok) {
      result.failed++;
      failures++;
      onLog({ kind: "error", text: `${tag} · ${name} 출력을 시작하지 못했습니다: ${print.reason}` });
      if (opts.onlyOne || failures >= 3) {
        if (failures >= 3) {
          onLog({ kind: "error", text: "같은 이유로 3번 잇달아 실패해 멈춥니다." });
          result.stopped = true;
        }
        return result;
      }
      continue;
    }
    failures = 0;
    await wait(1200);

    // 2) 열람 사유 창
    if (opts.reason && !skipReasonStep) {
      const warn = await runStep(stepConfirmWarning(opts.reason));
      for (const a of (warn.alerts as string[]) ?? []) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
      if (warn.ok) {
        onLog({ kind: "info", text: `열람 사유 '${warn.recordedAs}' 로 기록됩니다.` });
        await wait(2500);
      } else {
        skipReasonStep = true;
        onLog({ kind: "info", text: `열람 사유 창을 쓰지 않았습니다(다음부터 묻지 않습니다): ${warn.reason}` });
        const opts2 = ((warn.options as string[]) ?? []).filter(Boolean);
        if (opts2.length) onLog({ kind: "info", text: `  화면의 콤보 항목: ${opts2.slice(0, 12).join(", ")}` });
        await wait(1800);
      }
    } else {
      await wait(2500);
    }

    // 3) 그 순간 화면 자료를 읽어 둡니다(뷰어가 뜨기 전·후 모두 같은 자료입니다).
    const read = await runStep(STEP_PLAN_READ);
    const data = read.ok ? (read.data as Record<string, unknown>) : null;
    if (!data) onLog({ kind: "warn", text: `${tag} · ${name} 화면 자료를 읽지 못했습니다: ${read.reason}` });

    // 4) 미리보기에서 PDF
    let exported = await runStep(stepExportPdf([]));
    for (let t = 0; t < 100 && !exported.ok; t++) {
      await wait(500);
      exported = await runStep(stepExportPdf([]));
    }
    if (!exported.ok) {
      result.failed++;
      onLog({ kind: "error", text: `${tag} · ${name} PDF 를 내려받지 못했습니다: ${exported.reason}` });
      for (const f of (exported.frames as string[]) ?? []) onLog({ kind: "info", text: `  틀: ${f}` });
      closePreviewWindows();
      await runStep(STEP_CLOSE_PREVIEW);
      closeWindowsOpenedAfter(baseline);
      if (opts.onlyOne) return result;
      continue;
    }

    const file = await waitForDownload(30000);
    if (!file) {
      result.failed++;
      onLog({ kind: "warn", text: `${tag} · ${name} 내려받기를 기다렸지만 오지 않았습니다.` });
    } else {
      const check = await looksFilled(file, []);
      if (!check.filled) {
        result.failed++;
        onLog({ kind: "error", text: `${tag} · ${name} 빈 서식이 내려왔습니다. 자료가 채워지기 전에 출력된 것입니다.` });
        try { unlinkSync(file); } catch { /* 지우지 못해도 넘어갑니다 */ }
      } else {
        const finalPdf = path.join(dir, `${stem}.pdf`);
        renameSync(file, finalPdf);
        writeFileSync(
          path.join(dir, `${stem}.json`),
          JSON.stringify({ recipient: name, ltcNo: row.LTC_MGMT_NO, planNo: row.POF_PLNPP_MGMT_NO, appliedFrom: row.ADPT_FR_DT, appliedTo: row.ADPT_TO_DT, grade: row.LTC_RCGT_GRADE_NM, listRow: row, screenData: data, pdfLtcNo: check.ltcNo ?? "" }, null, 1),
          "utf8"
        );
        result.saved++;
        onLog({ kind: "ok", text: `${tag} · ${name} 받음 (계획서 ${row.POF_PLNPP_MGMT_NO}, 적용 ${row.ADPT_FR_DT}~${row.ADPT_TO_DT})` });
        if (opts.onSaved) {
          try {
            const msg = await opts.onSaved({ recipient: name, ltcNo: row.LTC_MGMT_NO, planNo: row.POF_PLNPP_MGMT_NO, screenData: data });
            if (msg) onLog({ kind: "info", text: `  앱 계획서 표: ${msg}` });
          } catch (err) {
            onLog({ kind: "warn", text: `  앱 계획서 표에 반영하지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
          }
        }
        if (check.ltcNo && check.ltcNo !== row.LTC_MGMT_NO) {
          onLog({ kind: "warn", text: `  PDF 의 인정번호(${check.ltcNo})와 목록의 번호(${row.LTC_MGMT_NO})가 표기가 다릅니다. 같은 어르신인지 확인해 주십시오.` });
        }
      }
    }

    closePreviewWindows();
    await runStep(STEP_CLOSE_PREVIEW);
    await wait(500);
    closeWindowsOpenedAfter(baseline);

    if (opts.onlyOne) {
      onLog({ kind: "info", text: "한 명만 시험했습니다. 결과를 확인해 주십시오." });
      return result;
    }
  }
  return result;
}

export function planFolderExists(saveDir: string): boolean {
  return existsSync(path.join(saveDir, "급여제공계획서"));
}
