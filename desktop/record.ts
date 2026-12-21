// 월간 급여제공기록지를 어르신마다 받아 옵니다.
//
// 로그인과 화면 이동은 선생님이 직접 해 두십니다. 이 프로그램은 「급여내용 자료관리」
// 화면에 급여제공일을 넣고 「조회」까지 한 상태에서 시작합니다. 날짜와 조회 조건은
// 바꾸지 않습니다. 화면에 뜬 그대로의 달을 받는 것이 가장 실수가 적기 때문입니다.
//
// 받은 파일은 <저장폴더>/<YYYY-MM>/<이름>_<인정번호>.pdf 로 두고, 옆에 같은 이름의
// .json 을 남깁니다. PDF 안의 한글은 글자가 깨져 읽히지 않아서, 어르신·선생님 성함은
// 포털 화면에서 읽은 것을 이 파일에 적어 두어야 서명 대조(기록지서명확인/check_sign.py)가
// 이름을 알 수 있습니다.
//
// 어긋나면 그 어르신은 건너뛰고 다음으로 넘어가되, 왜 안 됐는지 남깁니다.
// 받은 PDF 의 인정번호가 고른 어르신과 다르면(앞 건의 미리보기가 남은 경우) 그 파일은
// '확인필요' 폴더로 빼고, 잇달아 어긋나면 멈춥니다.

import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  closePreviewWindows,
  closeWindowsOpenedAfter,
  looksFilled,
  portalWindows,
  nativeClick,
  runStep,
  runStepInWindow,
  wait,
  waitForDownload,
} from "./portal";
import { stepConfirmWarning, stepExportPdf, STEP_CLOSE_PREVIEW } from "./portal-steps";
import { STEP_REC_LOCATE, STEP_REC_PRINT, stepRecCellRect, stepRecPick, stepRecReadDetail } from "./record-steps";

export type RecordLog = { kind: "info" | "ok" | "warn" | "error"; text: string };
export type RecordResult = { saved: number; skipped: number; failed: number; stopped: boolean; folder: string; months: string[] };
export type RecordOptions = {
  saveDir: string;
  /** 개인정보 열람 사유(경고 창이 뜰 때만 씁니다). 공단에 그대로 기록됩니다. */
  reason: string;
  onlyOne: boolean;
};

type DetailRow = { date: string; worker: string; kin: string; ltc: string };

let stopRequested = false;
export function requestRecordStop(): void {
  stopRequested = true;
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, "_").trim();

/** 가장 많이 나온 값. 선생님이 한 달에 여럿이어도 대표 이름을 하나 정하기 위한 것. */
function mostCommon(values: string[]): string {
  const count = new Map<string, number>();
  for (const v of values) if (v) count.set(v, (count.get(v) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

export async function runRecordDownload(opts: RecordOptions, onLog: (l: RecordLog) => void): Promise<RecordResult> {
  stopRequested = false;
  const result: RecordResult = { saved: 0, skipped: 0, failed: 0, stopped: false, folder: opts.saveDir, months: [] };
  const baseline = new Set(portalWindows().map((w) => w.id));

  // 메뉴·팝업 메뉴 자료는 수십 개라 로그가 묻히므로 뺍니다.
  const logCandidates = (c: unknown) => {
    const list2 = ((c as { name: string; rows: number; cols: string[] }[]) ?? []).filter((x) => !/menu/i.test(x.name) && x.rows > 0);
    for (const x of list2.slice(0, 30)) onLog({ kind: "info", text: `  자료 ${x.name} · ${x.rows}줄 · 열 ${x.cols.join(",")}` });
  };
  const located = await runStep(STEP_REC_LOCATE);
  if (!located.ok) {
    onLog({ kind: "error", text: String(located.reason) });
    logCandidates(located.candidates);
    return result;
  }
  const list = located.list as { name: string; rows: number; ltcCol: string; nameCol: string };
  type DetailInfo = { name: string; dateCol: string; workerCol: string; kinCol: string; ltcCol?: string; cols?: string[] };
  let detail = located.detail as DetailInfo | null;
  onLog({ kind: "info", text: `수급자 ${list.rows}명 (목록 ${list.name}: 이름 ${list.nameCol}, 인정번호 ${list.ltcCol})` });
  const describeDetail = (d: DetailInfo) => {
    const detail = d;
    onLog({ kind: "info", text: `날짜별 급여 ${detail.name}: 날짜 ${detail.dateCol}, 요양요원 ${detail.workerCol || "(못 찾음)"}` + (detail.kinCol ? `, 가족 ${detail.kinCol}` : "") });
    if (!detail.workerCol) {
      onLog({ kind: "warn", text: "요양요원 이름 열을 찾지 못했습니다. 아래 열 목록에서 이름 열을 알려 주십시오." });
      onLog({ kind: "info", text: `  ${detail.name} 열 전체: ${(detail.cols ?? []).join(",")}` });
    }
  };
  if (detail) describeDetail(detail);
  else onLog({ kind: "info", text: "날짜별 급여 자료는 어르신을 고른 뒤에 다시 찾습니다." });

  const readDetail = async (): Promise<DetailRow[] | null> => {
    if (!detail) return null;
    const r = await runStep(stepRecReadDetail(detail.name, detail.dateCol, detail.workerCol, detail.kinCol, detail.ltcCol ?? ""));
    return r.ok ? ((r.rows as DetailRow[]) ?? []) : null;
  };
  const signature = (rows: DetailRow[] | null) =>
    rows ? `${rows.length}|${rows[0]?.date}|${rows[0]?.worker}|${rows[rows.length - 1]?.date}` : "";

  let prevSig = "";
  // 이 화면에는 열람 사유 창이 없는 것으로 확인되면 다음 어르신부터는 묻지 않습니다(시간과 로그를 아낍니다).
  let skipReasonStep = false;
  let diagClicks = 0;
  let paneStuck = 0;
  let diagFails = 0;
  let failures = 0;
  let wrongFile = 0;
  const total = list.rows;

  for (let i = 0; i < total; i++) {
    if (stopRequested) {
      result.stopped = true;
      onLog({ kind: "warn", text: "중지했습니다." });
      break;
    }
    const tag = `${i + 1}/${total}`;

    // 1) 어르신 고르기 → 오른쪽 급여가 바뀔 때까지 기다림
    let pick = await runStep(stepRecPick(list.name, list.ltcCol, list.nameCol, i, false));
    if (pick.done) break;
    if (!pick.ok) {
      result.failed++;
      failures++;
      onLog({ kind: "error", text: `${tag} · 어르신을 고르지 못했습니다: ${pick.reason}` });
      if (failures >= 3) {
        onLog({ kind: "error", text: "같은 이유로 3번 잇달아 실패해 멈춥니다. 포털 화면이 닫혔거나 로그인이 풀렸는지 확인해 주십시오." });
        result.stopped = true;
        break;
      }
      continue;
    }
    failures = 0;
    const name = String(pick.name);
    const ltcNo = String(pick.ltcNo);

    // 날짜별 급여 자료는 어르신을 고른 뒤에야 줄이 채워집니다. 처음에 못 찾았으면 지금 다시 찾습니다.
    if (!detail) {
      for (let t = 0; t < 8 && !detail; t++) {
        await wait(t === 0 ? 900 : 700);
        if (t === 4) pick = await runStep(stepRecPick(list.name, list.ltcCol, list.nameCol, i, true));
        const again = await runStep(STEP_REC_LOCATE);
        if (again.ok && again.detail) {
          detail = again.detail as DetailInfo;
          describeDetail(detail);
        }
      }
      if (!detail) {
        onLog({ kind: "warn", text: `${tag} · ${name} 날짜별 급여 자료를 찾지 못했습니다. 아래는 지금 화면에 줄이 있는 자료입니다.` });
        const again = await runStep(STEP_REC_LOCATE);
        logCandidates(again.candidates);
      }
    }

    let rows: DetailRow[] | null = null;
    const settle = async () => {
      for (let t = 0; t < 6; t++) {
        await wait(t === 0 ? 900 : 600);
        rows = await readDetail();
        if (!detail) return true;
        const cur = rows as DetailRow[] | null;
        // 오른쪽 급여의 인정번호가 고른 어르신과 같아야 그 어르신 것이 떠 있는 것입니다.
        if (detail.ltcCol) {
          if (cur && cur.length && cur.every((x) => x.ltc === ltcNo)) return true;
        } else if (cur && cur.length && signature(cur) !== prevSig) return true;
      }
      return false;
    };
    // 어르신 바꾸기: 목록 줄에 실제 마우스 클릭을 보내고, 오른쪽 화면이 바뀔 때까지 최대 4번 누릅니다.
    // 자료 위치만 옮겨서는 오른쪽이 갱신되지 않는 화면입니다(로그 확인).
    // 먼저 지금 이미 그 어르신 것이 떠 있는지만 바로 확인합니다(기다리지 않습니다).
    rows = await readDetail();
    let ready = !detail
      ? false
      : detail.ltcCol
        ? !!(rows && (rows as DetailRow[]).length && (rows as DetailRow[]).every((x) => x.ltc === ltcNo))
        : false;
    for (let attempt = 0; attempt < 4 && !ready; attempt++) {
      let clicked = false;
      let lastFound: { res: Record<string, unknown> } | null = null;
      for (let scroll = 0; scroll < 4 && !clicked; scroll++) {
        const found = await runStepInWindow(stepRecCellRect(list.name, i, ltcNo));
        lastFound = found;
        if (!found) break;
        if (found.res.ok) {
          await nativeClick(found.win, Number(found.res.x), Number(found.res.y));
          clicked = true;
          if (diagClicks < 2) {
            diagClicks++;
            onLog({ kind: "info", text: `  클릭 위치 (${Math.round(Number(found.res.x))}, ${Math.round(Number(found.res.y))}) ${JSON.stringify(found.res.debug)}` });
          }
        } else if (found.res.scrolled) {
          await wait(450); // 스크롤이 반영될 때까지
        } else {
          break;
        }
      }
      if (!clicked && diagFails < 4) {
        // 왜 못 눌렀는지 남깁니다. 조용히 넘어가면 원인을 알 수 없습니다.
        diagFails++;
        onLog({
          kind: "warn",
          text: `${tag} · ${name} 목록 줄을 누르지 못했습니다: ${lastFound ? String(lastFound.res.reason) : "포털 화면에서 응답이 없었습니다"} ${lastFound ? JSON.stringify(lastFound.res.debug) : ""}`,
        });
      }
      if (!clicked) break;
      ready = await settle();
      const cur0 = rows as DetailRow[] | null;
      // 두 번 눌렀는데 오른쪽이 비어 있으면 실제로 급여가 없는 어르신입니다.
      if (!ready && attempt >= 1 && cur0 && cur0.length === 0) break;
      if (!ready) onLog({ kind: "info", text: `${tag} · ${name} 오른쪽이 아직 안 바뀌어 다시 누릅니다(${attempt + 2}번째).` });
    }
    if (detail && rows && !(rows as DetailRow[]).length) {
      result.skipped++;
      onLog({ kind: "info", text: `${tag} · ${name} 조회 기간에 급여가 없어 건너뜁니다.` });
      prevSig = signature(rows);
      continue;
    }
    if (detail && !ready) {
      const shown = [...new Set(((rows ?? []) as DetailRow[]).map((x) => x.ltc).filter(Boolean))];
      if (detail.ltcCol && shown.length && !shown.includes(ltcNo)) {
        // 다른 어르신의 급여가 떠 있는 채로 출력하면 그 어르신 기록지가 내려옵니다.
        result.failed++;
        onLog({ kind: "error", text: `${tag} · ${name} 오른쪽 화면이 ${shown.join(",")} 로 남아 있어 건너뜁니다(고른 어르신으로 바뀌지 않음).` });
        if (opts.onlyOne) return result;
        paneStuck++;
        if (paneStuck >= 3) {
          onLog({ kind: "error", text: "오른쪽 화면이 3명 연속으로 바뀌지 않아 멈춥니다. 위의 「목록 줄을 누르지 못했습니다」·「클릭 위치」 줄을 알려 주십시오." });
          result.stopped = true;
          return result;
        }
        continue;
      }
      onLog({ kind: "warn", text: `${tag} · ${name} 오른쪽 급여가 바뀌었는지 확인하지 못했습니다(받은 PDF 의 인정번호로 다시 확인합니다).` });
    }
    paneStuck = 0;
    prevSig = signature(rows);
    const rowList = (rows ?? []) as DetailRow[];
    const staffByDate: Record<string, string> = {};
    for (const r of rowList) if (r.worker && !staffByDate[r.date]) staffByDate[r.date] = r.worker;
    const staff = mostCommon(rowList.map((r) => r.worker));
    const staffNames = [...new Set(rowList.map((r) => r.worker).filter(Boolean))];
    const ym = (rowList[0]?.date ?? "").slice(0, 7) || "월미상";

    if (/^\d{4}-\d{2}$/.test(ym) && !result.months.includes(ym)) result.months.push(ym);
    const dir = path.join(opts.saveDir, ym);
    mkdirSync(dir, { recursive: true });
    const stem = `${safe(name)}_${ltcNo}`;
    const finalPdf = path.join(dir, `${stem}.pdf`);
    if (existsSync(finalPdf)) {
      result.skipped++;
      onLog({ kind: "info", text: `${tag} · ${name} 이미 받은 파일이 있어 건너뜁니다.` });
      continue;
    }

    // 2) 인쇄 → (열람 사유 창이 뜨면 확인) → 미리보기에서 PDF
    closePreviewWindows();
    await runStep(STEP_CLOSE_PREVIEW);
    // 오른쪽 화면이 다시 그려지는 동안에는 단추가 잠시 보이지 않습니다. 조금 기다리며 다시 찾습니다.
    let print = await runStep(STEP_REC_PRINT);
    for (let t = 0; t < 8 && !print.ok; t++) {
      await wait(700);
      print = await runStep(STEP_REC_PRINT);
    }
    for (const a of (print.alerts as string[]) ?? []) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
    if (!print.ok) {
      result.failed++;
      onLog({ kind: "error", text: `${tag} · ${name} 출력 단추를 누르지 못했습니다: ${print.reason}` });
      if (opts.onlyOne) return result;
      continue;
    }
    await wait(900);

    if (opts.reason && !skipReasonStep) {
      const warn = await runStep(stepConfirmWarning(opts.reason));
      for (const a of (warn.alerts as string[]) ?? []) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
      if (warn.ok) {
        onLog({ kind: "info", text: `열람 사유 '${warn.recordedAs}' 로 기록됩니다.` });
        await wait(2500);
      } else {
        // 열람 사유 창이 없는 화면이거나, 사유 이름이 다른 화면일 수 있습니다. 어느 쪽인지 알 수 있게
        // 화면에서 본 콤보와 항목을 남기고, 실패로 끝내지 않고 미리보기 단계로 넘어갑니다.
        // 정말 사유 창이 막고 있으면 다음 단계(PDF)가 못 받는다고 알려 줍니다.
        skipReasonStep = true;
        onLog({ kind: "info", text: `열람 사유 창을 쓰지 않았습니다(다음부터 묻지 않습니다): ${warn.reason}` });
        const opts2 = ((warn.options as string[]) ?? []).filter(Boolean);
        if (opts2.length) onLog({ kind: "info", text: `  화면의 콤보 항목: ${opts2.slice(0, 12).join(", ")}` });
        for (const note of (warn.combos as Record<string, unknown>[]) ?? []) {
          onLog({ kind: "info", text: `  콤보 ${JSON.stringify(note)}` });
        }
        await wait(1800);
      }
    } else {
      await wait(2500);
    }

    // 미리보기가 이 어르신 것으로 뜰 때까지 기다렸다가 PDF 를 누릅니다.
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

    // 3) 내려받은 파일이 정말 그 어르신 것인지 인정번호로 확인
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
      } else if (check.ltcNo && check.ltcNo !== ltcNo) {
        result.failed++;
        wrongFile++;
        const quarantine = path.join(opts.saveDir, "확인필요");
        mkdirSync(quarantine, { recursive: true });
        const moved = path.join(quarantine, `${stem}_받은것은${check.ltcNo}.pdf`);
        try { renameSync(file, moved); } catch { /* 옮기지 못하면 그 자리에 둡니다 */ }
        onLog({ kind: "error", text: `${tag} · ${name}(${ltcNo}) 을 받으려 했는데 ${check.ltcNo} 의 기록지가 내려왔습니다. '확인필요' 폴더로 뺐습니다.` });
        if (wrongFile >= 2) {
          onLog({ kind: "error", text: "다른 어르신의 기록지가 잇달아 내려와 멈춥니다. 미리보기가 앞 건에서 치워지지 않는 것입니다. 포털 창을 닫고 다시 여신 뒤 시도해 주십시오." });
          result.stopped = true;
          closePreviewWindows();
          closeWindowsOpenedAfter(baseline);
          return result;
        }
      } else {
        wrongFile = 0;
        renameSync(file, finalPdf);
        writeFileSync(
          path.join(dir, `${stem}.json`),
          JSON.stringify({ recipient: name, ltcNo, staff, staffNames, staffByDate, kinDays: rowList.filter((r) => /^(Y|1|true)$/i.test(r.kin)).map((r) => r.date) }, null, 1),
          "utf8"
        );
        result.saved++;
        onLog({ kind: "ok", text: `${tag} · ${name} 받음${staff ? ` (선생님 ${staffNames.join("·")})` : ""}` });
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
