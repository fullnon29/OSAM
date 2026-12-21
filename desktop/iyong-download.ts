// 어르신마다 가장 최근 개인별장기요양이용계획서를 포털에서 받아 둡니다.
//
// 로그인과 화면 이동은 직접 해 두십니다: 급여계약 → 급여제공계획서 → 「급여제공계획서 내역」 탭에서 「조회」까지.
// (급여제공계획서 받기와 같은 화면입니다.) 이 프로그램은 목록에서 어르신마다 가장 늦은 줄을 골라, 사람이
// 「개인별장기요양이용계획서조회」 → 「조회」 → PDF 를 누르는 것과 같게 해서
//   <저장폴더>/개인별장기요양이용계획서/<이름>_<인정번호>_<이용계획서번호>_<발급일>.pdf   와
//   <같은 이름>.json   (그 순간 화면 자료. 주민등록번호·주소는 담지 않음)
// 를 남깁니다. 이미 받은 것(같은 번호·발급일)은 건너뛰므로 여러 번 돌려도 새 이용계획서만 받습니다.
// 포털이 열람을 막는 어르신(열람 불가·유효기간 종료 등)은 실패가 아니라 「건너뜀」으로 세고 사유를 적습니다.

import { existsSync, mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { closePreviewWindows, closeWindowsOpenedAfter, looksFilled, portalWindows, runStep, wait, waitForDownload } from "./portal";
import { stepConfirmWarning, stepExportPdf, STEP_CLOSE_PREVIEW } from "./portal-steps";
import { latestPerElder } from "./plan-download";
import { STEP_IY_CLOSE_POPUP, STEP_IY_LOCATE, stepIyOpen, stepIyPopupReady, stepIyRead, stepIySearch } from "./iyong-steps";

export type IyongLog = { kind: "info" | "ok" | "warn" | "error"; text: string };
export type IyongDlOptions = {
  saveDir: string;
  reason: string;
  /** 첫 한 명만 받아 시험 */
  onlyOne: boolean;
  /** 이름으로 고르기(비우면 전체) */
  names?: string[];
  /** 한 명을 받아 저장한 직후 부르는 곳(받은 내용을 표로 바꿔 쓰는 쪽). 돌려준 글이 로그에 남습니다. */
  onSaved?: (json: Record<string, unknown>) => Promise<string>;
};
export type IyongDlResult = { saved: number; skipped: number; blocked: number; failed: number; stopped: boolean; folder: string };

type ListRow = Record<string, string> & { i: number };

let stopRequested = false;
export function requestIyongStop(): void {
  stopRequested = true;
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, "_").trim();

/** 걸음을 되풀이해(0.5초 간격) 준비될 때까지 기다립니다. 준비 안 되면 마지막 결과를 돌려줍니다. */
async function until(script: string, tries: number): Promise<Awaited<ReturnType<typeof runStep>>> {
  let r = await runStep(script);
  for (let t = 0; t < tries && !r.ok && r.waiting; t++) {
    await wait(500);
    r = await runStep(script);
  }
  return r;
}

export async function runIyongDownload(opts: IyongDlOptions, onLog: (l: IyongLog) => void): Promise<IyongDlResult> {
  stopRequested = false;
  const dir = path.join(opts.saveDir, "개인별장기요양이용계획서");
  mkdirSync(dir, { recursive: true });
  const result: IyongDlResult = { saved: 0, skipped: 0, blocked: 0, failed: 0, stopped: false, folder: dir };
  const baseline = new Set(portalWindows().map((w) => w.id));

  const located = await runStep(STEP_IY_LOCATE);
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
  onLog({ kind: "info", text: `목록 ${all.length}줄 → 어르신 ${targets.length}명의 최신 이용계획서를 받습니다.` });
  if (!targets.length) return result;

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

    closePreviewWindows();
    await runStep(STEP_CLOSE_PREVIEW);
    await runStep(STEP_IY_CLOSE_POPUP);

    // 1) 줄을 고르고 「개인별장기요양이용계획서조회」
    const open = await runStep(stepIyOpen(row.i, row.POF_PLNPP_MGMT_NO));
    for (const a of (open.alerts as string[]) ?? []) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
    if (!open.ok) {
      if (open.blocked) {
        result.blocked++;
        onLog({ kind: "warn", text: `${tag} · ${name} 건너뜀: ${open.reason}` });
        continue;
      }
      result.failed++;
      failures++;
      onLog({ kind: "error", text: `${tag} · ${name} 조회를 시작하지 못했습니다: ${open.reason}` });
      if (opts.onlyOne || failures >= 3) {
        if (failures >= 3) {
          onLog({ kind: "error", text: "같은 이유로 3번 잇달아 실패해 멈춥니다." });
          result.stopped = true;
        }
        await runStep(STEP_IY_CLOSE_POPUP);
        return result;
      }
      continue;
    }
    failures = 0;

    // 2) 팝업의 이용계획서 목록이 채워지길 기다림
    const ready = await until(stepIyPopupReady(row.LTC_MGMT_NO), 40);
    if (!ready.ok) {
      result.failed++;
      onLog({ kind: "error", text: `${tag} · ${name} 조회 팝업이 준비되지 않았습니다: ${ready.reason}` });
      await runStep(STEP_IY_CLOSE_POPUP);
      if (opts.onlyOne) return result;
      continue;
    }

    // 이미 받은 이용계획서인지 알아봅니다(팝업 목록의 가장 최신 줄 기준). 같은 번호·발급일이면 건너뜀.
    const popRows = (ready.rows as Record<string, string>[]) ?? [];
    const latest = [...popRows].sort((a, b) => (b.UTIL_PLNPP_SEQ_NO + "|" + b.OUTPUT_FR_DT).localeCompare(a.UTIL_PLNPP_SEQ_NO + "|" + a.OUTPUT_FR_DT))[0];
    const stem = `${safe(name)}_${row.LTC_MGMT_NO}_${latest?.UTIL_PLNPP_SEQ_NO ?? "000"}_${latest?.IN_DTHMS ?? ""}`;
    if (have.has(stem)) {
      result.skipped++;
      onLog({ kind: "info", text: `${tag} · ${name} 이미 받은 이용계획서라 건너뜁니다.` });
      await runStep(STEP_IY_CLOSE_POPUP);
      continue;
    }

    // 3) 「조회」
    const search = await runStep(stepIySearch(row.LTC_MGMT_NO));
    for (const a of (search.alerts as string[]) ?? []) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
    if (!search.ok) {
      result.failed++;
      onLog({ kind: "error", text: `${tag} · ${name} 「조회」를 누르지 못했습니다: ${search.reason}` });
      await runStep(STEP_IY_CLOSE_POPUP);
      if (opts.onlyOne) return result;
      continue;
    }
    await wait(1200);

    // 4) 열람 사유 창이 뜨면 선택한 사유로 답합니다(뜨지 않는 화면이면 한 번 알아보고 다음부터 묻지 않습니다).
    if (opts.reason && !skipReasonStep) {
      const warn = await runStep(stepConfirmWarning(opts.reason));
      for (const a of (warn.alerts as string[]) ?? []) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
      if (warn.ok) {
        onLog({ kind: "info", text: `열람 사유 '${warn.recordedAs}' 로 기록됩니다.` });
        await wait(2000);
      } else {
        skipReasonStep = true;
        onLog({ kind: "info", text: "열람 사유 창이 뜨지 않았습니다(이 화면은 사유를 묻지 않습니다). 다음부터 묻지 않습니다." });
      }
    }

    // 5) 서버가 채운 화면 자료를 읽습니다.
    const read = await until(stepIyRead(row.LTC_MGMT_NO), 60);
    if (!read.ok) {
      result.failed++;
      onLog({ kind: "error", text: `${tag} · ${name} 화면 자료를 읽지 못했습니다: ${read.reason}` });
      closePreviewWindows();
      await runStep(STEP_CLOSE_PREVIEW);
      await runStep(STEP_IY_CLOSE_POPUP);
      if (opts.onlyOne) return result;
      continue;
    }
    const data = read.data as Record<string, unknown>;

    // 6) 미리보기에서 PDF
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
      await runStep(STEP_IY_CLOSE_POPUP);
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
      const wrongElder = !!check.ltcNo && check.ltcNo !== row.LTC_MGMT_NO;
      if (!check.filled) {
        result.failed++;
        onLog({ kind: "error", text: `${tag} · ${name} 빈 서식이 내려왔습니다. 자료가 채워지기 전에 출력된 것입니다.` });
        try { unlinkSync(file); } catch { /* 지우지 못해도 넘어갑니다 */ }
      } else if (wrongElder) {
        // 앞 건의 미리보기가 남아 있어 다른 어르신 것이 내려온 경우입니다. 저장하지 않습니다.
        result.failed++;
        onLog({ kind: "error", text: `${tag} · ${name} 내려온 PDF 의 인정번호(${check.ltcNo})가 목록(${row.LTC_MGMT_NO})과 달라 저장하지 않았습니다.` });
        try { unlinkSync(file); } catch { /* 지우지 못해도 넘어갑니다 */ }
      } else {
        const finalPdf = path.join(dir, `${stem}.pdf`);
        renameSync(file, finalPdf);
        const payload = {
          recipient: name, ltcNo: row.LTC_MGMT_NO, ltcSeq: row.LTC_MGMT_NO_SEQ, planSeq: latest?.UTIL_PLNPP_SEQ_NO ?? "", issuedAt: latest?.IN_DTHMS ?? "",
          grade: row.LTC_RCGT_GRADE_NM, fetchedAt: new Date().toISOString(), screenData: data,
        };
        writeFileSync(path.join(dir, `${stem}.json`), JSON.stringify(payload, null, 1), "utf8");
        have.add(stem);
        result.saved++;
        onLog({ kind: "ok", text: `${tag} · ${name} 받음 (이용계획서 ${latest?.UTIL_PLNPP_SEQ_NO ?? "?"}, 발급 ${latest?.IN_DTHMS ?? "?"})` });
        if (opts.onSaved) {
          try {
            const msg = await opts.onSaved(payload);
            if (msg) onLog({ kind: "info", text: `  ${msg}` });
          } catch (err) {
            onLog({ kind: "warn", text: `  받은 내용을 처리하지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
          }
        }
      }
    }

    closePreviewWindows();
    await runStep(STEP_CLOSE_PREVIEW);
    await wait(400);
    await runStep(STEP_IY_CLOSE_POPUP);
    closeWindowsOpenedAfter(baseline);

    if (opts.onlyOne) {
      onLog({ kind: "info", text: "한 명만 시험했습니다. 결과를 확인해 주십시오." });
      return result;
    }
  }
  return result;
}

export function iyongFolderExists(saveDir: string): boolean {
  return existsSync(path.join(saveDir, "개인별장기요양이용계획서"));
}
