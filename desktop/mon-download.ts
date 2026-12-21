// 어르신마다 가장 최근 「급여제공계획서 모니터링」을 포털 화면에서 읽어 둡니다.
//
// 로그인과 화면 이동은 직접 해 두십니다: 포털의 모니터링 내역 화면(서비스모니터링)에서 「조회」까지.
// 이 프로그램은 목록에서 어르신마다 적용기간이 가장 늦은 계획서 한 줄을 골라 사람이 줄을 더블클릭해 여는 것과 같게 열고,
// 모니터링 상세 목록의 각 회차를 열어 화면 자료(머리·목표 표·종합의견·체크)를 읽어
//   <저장폴더>/모니터링/받은것/<이름>_<인정번호>_<계획서번호>_<평가일>.json   으로 남깁니다.
// 읽기만 하고 포털의 저장·삭제·등록은 부르지 않습니다.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runStep, wait } from "./portal";
import { STEP_MON_LOCATE, STEP_MON_READ, STEP_MON_STATE, STEP_MON_TO_DETAIL_TAB, STEP_MON_TO_LIST_TAB, stepMonOpenDetail, stepMonOpenList } from "./mon-steps";

export type MonLog = { kind: "info" | "ok" | "warn" | "error"; text: string };
export type MonDlOptions = {
  saveDir: string;
  onlyOne: boolean;
  /** 이전 계획서(최신이 아닌 줄)의 모니터링까지 읽기 */
  allPlans?: boolean;
  names?: string[];
  /** 한 명을 읽어 저장한 직후 부르는 곳(앱 DB 에 보관). 돌려준 글이 로그에 남습니다. */
  onSaved?: (json: Record<string, unknown>) => Promise<string>;
};
export type MonDlResult = { saved: number; skipped: number; failed: number; stopped: boolean; folder: string };

type ListRow = Record<string, string> & { i: number };
type Rows = Record<string, string>[];

let stopRequested = false;
export function requestMonStop(): void {
  stopRequested = true;
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, "_").trim();

/** 어르신마다(장기요양관리번호) 적용기간 시작이 가장 늦은 줄, 같으면 계획서 번호가 큰 줄 */
function latestPerElder(rows: ListRow[]): ListRow[] {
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

/** 조건이 맞을 때까지 상태를 몇 번 다시 읽습니다. */
async function pollState(until: (s: { dtl: Rows; n42: number | null; n43: number | null }) => boolean, tries = 12): Promise<{ dtl: Rows; n42: number | null; n43: number | null; tab: number | null; alerts: string[]; ok: boolean; reason?: string }> {
  let last = { dtl: [] as Rows, n42: null as number | null, n43: null as number | null, tab: null as number | null, alerts: [] as string[], ok: false, reason: "" as string | undefined };
  for (let t = 0; t < tries; t++) {
    await wait(700);
    const s = await runStep(STEP_MON_STATE);
    last = { dtl: (s.dtl as Rows) ?? [], n42: (s.n42 as number | null) ?? null, n43: (s.n43 as number | null) ?? null, tab: (s.tab as number | null) ?? null, alerts: (s.alerts as string[]) ?? [], ok: !!s.ok, reason: s.reason as string | undefined };
    if (!s.ok) break;
    if (until(last)) break;
  }
  return last;
}

export async function runMonitoringDownload(opts: MonDlOptions, onLog: (l: MonLog) => void): Promise<MonDlResult> {
  stopRequested = false;
  const dir = path.join(opts.saveDir, "모니터링", "받은것");
  mkdirSync(dir, { recursive: true });
  const result: MonDlResult = { saved: 0, skipped: 0, failed: 0, stopped: false, folder: dir };

  const located = await runStep(STEP_MON_LOCATE);
  for (const a of (located.alerts as string[]) ?? []) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
  if (!located.ok) {
    onLog({ kind: "error", text: String(located.reason) });
    return result;
  }
  const all = (located.rows as ListRow[]) ?? [];
  // 평가가 한 번이라도 있는 줄만(평가일이 비어 있으면 아직 모니터링이 없는 계획서)
  const withMon = all.filter((r) => (r.VLT_DT ?? "").trim());
  const base = withMon.length ? withMon : all;
  // 기본은 어르신마다 최신 계획서 한 줄. allPlans 면 목록의 모든 줄(이전 계획서의 모니터링까지)을 읽습니다.
  let targets = opts.allPlans ? [...base].sort((a, b) => a.i - b.i) : latestPerElder(base);
  if (opts.names?.length) {
    const want = new Set(opts.names.map((n) => n.replace(/\s/g, "")));
    targets = targets.filter((r) => want.has((r.PRS_NM || "").replace(/\s/g, "")));
  }
  onLog({ kind: "info", text: `목록 ${all.length}줄 (모니터링이 있는 줄 ${withMon.length}) → 어르신 ${targets.length}명의 최신 계획서 모니터링을 읽습니다.` });
  if (!targets.length) return result;

  const have = new Set(readdirSync(dir).map((f) => f.replace(/\.json$/i, "")));
  let failures = 0;
  for (let n = 0; n < targets.length; n++) {
    if (stopRequested) {
      result.stopped = true;
      onLog({ kind: "warn", text: "중지했습니다." });
      break;
    }
    const row = targets[n];
    const tag = `${n + 1}/${targets.length}`;
    const name = row.PRS_NM || "(이름 없음)";
    const stem = `${safe(name)}_${row.LTC_MGMT_NO}_${row.POF_PLNPP_MGMT_NO}_${(row.VLT_DT || "").replace(/\D/g, "")}`;
    if (have.has(stem)) {
      result.skipped++;
      onLog({ kind: "info", text: `${tag} · ${name} 이미 읽은 모니터링(${row.VLT_DT})이라 건너뜁니다.` });
      continue;
    }

    // 1) 목록 줄을 열어 상세 목록(회차)을 채웁니다.
    //    앞 어르신을 읽은 뒤에는 포털이 내용 탭에 있어, 목록 탭으로 돌아와 화면이 다시 그려질 때까지 기다린 뒤 열고,
    //    비어 있으면 한 번 더 시도합니다(탭을 바꾼 직후에 열면 비어 오는 일이 한 명 걸러 한 명씩 있었습니다).
    let opened = await runStep(STEP_MON_STATE);
    let st = { dtl: [] as Rows, n42: null as number | null, n43: null as number | null, tab: null as number | null, alerts: [] as string[], ok: false, reason: "" as string | undefined } as Awaited<ReturnType<typeof pollState>>;
    for (let attempt = 0; attempt < 2; attempt++) {
      await runStep(STEP_MON_TO_LIST_TAB);
      await wait(attempt ? 1500 : 900);
      opened = await runStep(stepMonOpenList(row.i, row.POF_PLNPP_MGMT_NO));
      for (const a of (opened.alerts as string[]) ?? []) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
      if (!opened.ok) break;
      st = await pollState((s) => s.dtl.length > 0);
      if (st.dtl.length) break;
    }
    if (!opened.ok) {
      result.failed++; failures++;
      onLog({ kind: "error", text: `${tag} · ${name} 줄을 열지 못했습니다: ${opened.reason}` });
      if (opts.onlyOne || failures >= 3) { if (failures >= 3) { onLog({ kind: "error", text: "같은 이유로 3번 잇달아 실패해 멈춥니다." }); result.stopped = true; } return result; }
      continue;
    }
    for (const a of st.alerts) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
    if (!st.dtl.length) {
      result.failed++; failures++;
      onLog({ kind: "error", text: `${tag} · ${name} 상세 목록이 채워지지 않았습니다(탭 ${st.tab}, 내용 줄 ${st.n42}/${st.n43}). 포털에서 이 어르신 줄을 직접 더블클릭해 모니터링 상세가 열리는지 확인해 주십시오.` });
      if (opts.onlyOne || failures >= 3) { if (failures >= 3) { onLog({ kind: "error", text: "같은 이유로 3번 잇달아 실패해 멈춥니다." }); result.stopped = true; } return result; }
      continue;
    }
    onLog({ kind: "info", text: `${tag} · ${name} 모니터링 ${st.dtl.length}회차 (탭 ${st.tab}) — 컬럼: ${Object.keys(st.dtl[0]).slice(0, 14).join(",")}` });

    // 2) 등록이 끝난 회차(등록완료일 DATA_TRS_DT 가 있는 것)만, 최근 것부터 열어 내용(머리·목표 표)을 읽습니다(최대 4회차).
    //    등록하지 않은 회차(작성 중)는 서버에 내용이 없어 열어도 비어 있습니다.
    const done = st.dtl.map((d, k) => ({ d, k })).filter((x) => (x.d.DATA_TRS_DT ?? "").trim());
    const draftCount = st.dtl.length - done.length;
    if (draftCount) onLog({ kind: "info", text: `  등록하지 않은(작성 중) 회차 ${draftCount}건은 건너뜁니다.` });
    if (!done.length) {
      result.skipped++;
      onLog({ kind: "info", text: `${tag} · ${name} 등록 완료된 모니터링이 없어 건너뜁니다.` });
      continue;
    }
    done.sort((x, y) => Number(y.d.MNTR_SEQ_NO ?? 0) - Number(x.d.MNTR_SEQ_NO ?? 0));
    const items: { k: number; ds_npba42: Rows; ds_npba43: Rows }[] = [];
    for (const { k } of done.slice(0, 4)) {
      // 앞 회차를 열면 내용(등록) 탭에 머물러 있으므로, 상세 목록 탭으로 돌아온 뒤 다음 회차를 엽니다.
      const back = await runStep(STEP_MON_TO_DETAIL_TAB);
      if (back.ok && Number(back.dtlRows ?? 0) < st.dtl.length) onLog({ kind: "warn", text: `  상세 목록이 ${back.dtlRows}줄로 줄었습니다(원래 ${st.dtl.length}줄).` });
      await wait(900);
      const op = await runStep(stepMonOpenDetail(k));
      for (const a of (op.alerts as string[]) ?? []) onLog({ kind: "warn", text: `포털 알림 — ${a}` });
      if (!op.ok) { onLog({ kind: "warn", text: `  ${k + 1}번째 줄을 열지 못했습니다: ${op.reason}` }); continue; }
      const s2 = await pollState((s) => (s.n42 ?? 0) > 0 && (s.n43 ?? 0) > 0, 14);
      const rd = await runStep(STEP_MON_READ);
      const h = (rd.ds_npba42 as Rows) ?? [];
      const g = (rd.ds_npba43 as Rows) ?? [];
      if (!h.length) { onLog({ kind: "warn", text: `  ${k + 1}번째 줄: 내용이 채워지지 않았습니다(탭 ${s2.tab}, 줄 ${s2.n42}/${s2.n43}).` }); continue; }
      items.push({ k, ds_npba42: h, ds_npba43: g });
      onLog({ kind: "info", text: `  ${h[0].VLT_DT ?? ""} 평가: 목표 ${g.length}줄` });
    }
    if (!items.length) {
      result.failed++; failures++;
      onLog({ kind: "error", text: `${tag} · ${name} 모니터링 내용을 읽지 못했습니다.` });
      if (opts.onlyOne || failures >= 3) { if (failures >= 3) { onLog({ kind: "error", text: "같은 이유로 3번 잇달아 실패해 멈춥니다." }); result.stopped = true; } return result; }
      continue;
    }
    failures = 0;

    const json = { recipient: name, ltcNo: row.LTC_MGMT_NO, planNo: row.POF_PLNPP_MGMT_NO, listRow: row, detailList: st.dtl, monitorings: items, savedAt: new Date().toISOString() };
    writeFileSync(path.join(dir, `${stem}.json`), JSON.stringify(json, null, 1), "utf8");
    result.saved++;
    onLog({ kind: "ok", text: `${tag} · ${name} 읽음 (계획서 ${row.POF_PLNPP_MGMT_NO}, 모니터링 ${items.length}건)` });
    if (opts.onSaved) {
      try {
        const msg = await opts.onSaved(json as unknown as Record<string, unknown>);
        if (msg) onLog({ kind: "info", text: `  앱 모니터링 표: ${msg}` });
      } catch (err) {
        onLog({ kind: "warn", text: `  앱 모니터링 표에 반영하지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
    if (opts.onlyOne) {
      onLog({ kind: "info", text: "한 명만 시험했습니다. 결과를 확인해 주십시오." });
      return result;
    }
  }
  return result;
}

export function monFolderExists(saveDir: string): boolean {
  return existsSync(path.join(saveDir, "모니터링", "받은것"));
}
