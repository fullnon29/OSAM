import { spawn } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { app } from "electron";
import { packagedResourceDir } from "./runtime-files";
import { loadTableAsync, writeContractXlsx } from "./reftable";

/** 포털에서 받은 파일이 정리되어 쌓이는 작업 폴더(일정계획\·RFID전송내용\ 하위 폴더). 기록지 만들기가 여기서도 찾습니다. */
let portalDir = "";
export function setPortalDir(dir: string): void {
  portalDir = dir;
}

export type BmLog = { kind: "info" | "ok" | "warn" | "error"; text: string };

const FIXED_HOLIDAYS: [number, number, string, boolean][] = [
  [1, 1, "신정", false],
  [3, 1, "삼일절", true],
  [5, 5, "어린이날", true],
  [6, 6, "현충일", false],
  [8, 15, "광복절", true],
  [10, 3, "개천절", true],
  [10, 9, "한글날", true],
  [12, 25, "성탄절", true],
];

const LUNAR_MONTHS: Record<number, string> = {
  1: "설날",
  2: "설날",
  4: "부처님오신날",
  5: "부처님오신날",
  9: "추석",
  10: "추석",
};

const WD = "일월화수목금토";

function weekday(d: Date): number {
  return (d.getDay() + 6) % 7;
}

export function suggestHolidays(
  year: number,
  month: number,
): { days: string[]; notes: string[]; lunarWarning?: string } {
  const holidays: Date[] = [];
  const notes: string[] = [];
  const lastDay = new Date(year, month, 0).getDate();
  const pad = (n: number) => String(n).padStart(2, "0");

  for (const [m, d, name, substitute] of FIXED_HOLIDAYS) {
    if (m !== month || d > lastDay) continue;
    const dt = new Date(year, month - 1, d);
    holidays.push(dt);
    notes.push(`${pad(m)}-${pad(d)} ${name}(${WD[dt.getDay()]})`);

    if (substitute && weekday(dt) >= 5) {
      let nxt = new Date(dt);
      for (;;) {
        nxt = new Date(nxt.getTime() + 86400000);
        if (
          weekday(nxt) < 5 &&
          !holidays.some((h) => h.getTime() === nxt.getTime())
        )
          break;
      }
      if (nxt.getMonth() === month - 1) {
        holidays.push(nxt);
        notes.push(
          `${pad(nxt.getMonth() + 1)}-${pad(nxt.getDate())} ${name} 대체공휴일(${WD[nxt.getDay()]})`,
        );
      }
    }
  }

  const sorted = [...holidays].sort((a, b) => a.getTime() - b.getTime());
  const days = sorted.map(
    (d) => `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
  );

  return {
    days,
    notes,
    lunarWarning: LUNAR_MONTHS[month]
      ? `${LUNAR_MONTHS[month]}은(는) 음력이라 자동으로 넣지 않습니다. 직접 확인해서 입력해 주세요.`
      : undefined,
  };
}

export function findInputFiles(
  ym: string,
  workDir: string,
  refDir?: string,
): { rfid: string | null; sched: string | null; contract: boolean } {
  const downloads = path.join(app.getPath("home"), "Downloads");
  const CONTRACT = "시간배분_최종저장.xlsx";
  const contractDir = refDir || workDir;

  const find = (prefix: string): string | null => {
    const hits: { p: string; mt: number }[] = [];
    const dirs = [workDir, downloads];
    if (portalDir) dirs.push(path.join(portalDir, prefix), portalDir);
    for (const dir of dirs) {
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir)) {
        if (f.startsWith("~$")) continue;
        if (f.startsWith(`${prefix}_${ym}`) && f.endsWith(".xlsx")) {
          const full = path.join(dir, f);
          hits.push({ p: full, mt: statSync(full).mtimeMs });
        }
      }
    }
    if (!hits.length) return null;
    hits.sort((a, b) => b.mt - a.mt);
    return hits[0].p;
  };

  return {
    rfid: find("RFID전송내용"),
    sched: find("일정계획"),
    contract: existsSync(path.join(contractDir, CONTRACT)),
  };
}

function stageFile(src: string, destName: string, workDir: string): string {
  const dest = path.join(workDir, destName);
  if (path.resolve(src) === path.resolve(dest)) return dest;
  const sameFile =
    existsSync(dest) &&
    statSync(dest).size === statSync(src).size &&
    statSync(dest).mtimeMs >= statSync(src).mtimeMs;
  if (!sameFile) copyFileSync(src, dest);
  return dest;
}

/**
 * 이번에 만드는 결과물의 버전 이름: "yymm-작성일자-N회수정" (예: 2610-20261028-2회수정).
 *
 * 같은 달 결과물을 고쳐서 다시 만들 때마다 N 이 1씩 늘어납니다. N 은 작업 폴더에 이미 있는 같은 달
 * 버전 폴더(날짜와 상관없이) 중 가장 큰 번호 + 1 이라, 마지막 버전이 항상 가장 큰 번호입니다.
 * 이 이름이 결과 폴더 이름이자 파일 이름 끝에 붙는 꼬리표가 됩니다.
 */
export function versionTag(workDir: string, year: number, month: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const yymm = `${String(year).slice(-2)}${pad(month)}`;
  const now = new Date();
  const ymd = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const pattern = new RegExp(`^${yymm}-\\d{8}-(\\d+)회수정$`);
  let max = 0;
  if (existsSync(workDir)) {
    for (const f of readdirSync(workDir)) {
      const m = pattern.exec(f);
      if (m && statSync(path.join(workDir, f)).isDirectory()) max = Math.max(max, Number(m[1]));
    }
  }
  return `${yymm}-${ymd}-${max + 1}회수정`;
}

/** 아무것도 만들지 못하고 끝났으면 빈 버전 폴더를 치웁니다(번호가 헛되이 건너뛰지 않게). */
function removeIfEmpty(dir: string): void {
  try {
    if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
    /* 지우지 못해도 무방합니다 */
  }
}

type PythonCmd = { cmd: string; prefix: string[] };

async function findPython(): Promise<PythonCmd | null> {
  for (const candidate of [
    { cmd: "py", testArgs: ["-3", "--version"] as string[], prefix: ["py", "-3"] },
    { cmd: "python3", testArgs: ["--version"] as string[], prefix: ["python3"] },
    { cmd: "python", testArgs: ["--version"] as string[], prefix: ["python"] },
  ]) {
    const ok = await new Promise<boolean>((resolve) => {
      try {
        const proc = spawn(candidate.cmd, candidate.testArgs, {
          shell: true,
          stdio: "pipe",
        });
        let out = "";
        proc.stdout?.on("data", (d: Buffer) => (out += d));
        proc.stderr?.on("data", (d: Buffer) => (out += d));
        proc.on("close", (code) => resolve(code === 0 && out.includes("3.")));
        proc.on("error", () => resolve(false));
      } catch {
        resolve(false);
      }
    });
    if (ok) return { cmd: candidate.cmd, prefix: candidate.prefix };
  }
  return null;
}

function scriptDir(): string {
  if (app.isPackaged) return packagedResourceDir("bangmun", "build_report.py");
  return path.join(__dirname, "..", "bangmun");
}

function runScript(
  python: PythonCmd,
  script: string,
  args: string[],
  cwd: string,
  onLog: (log: BmLog) => void,
  onFullStderr?: (text: string) => void,
): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn(python.prefix[0], [...python.prefix.slice(1), script, ...args], {
      cwd,
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
      },
      stdio: "pipe",
    });

    let stderr = "";

    proc.stdout?.on("data", (data: Buffer) => {
      for (const line of data.toString("utf8").split("\n")) {
        const t = line.trim();
        if (t) onLog({ kind: t.startsWith("경고") ? "warn" : "info", text: t });
      }
    });

    proc.stderr?.on("data", (data: Buffer) => {
      stderr += data.toString("utf8");
    });

    proc.on("close", (code) => {
      if (code !== 0) {
        onFullStderr?.(stderr);
        for (const line of stderr.split("\n").filter((l) => l.trim()).slice(-8)) {
          onLog({ kind: "error", text: line.trim() });
        }
        resolve(false);
      } else {
        resolve(true);
      }
    });

    proc.on("error", (err) => {
      onLog({ kind: "error", text: String(err) });
      resolve(false);
    });
  });
}

export async function runBangmun(
  opts: {
    workDir: string;
    refDir: string;
    year: number;
    month: number;
    holidays: string;
    /** true 면 앱 안의 수급자 기준표로 계약 엑셀을 만들어 씁니다(기준 폴더의 엑셀 대신). */
    useAppTable?: boolean;
  },
  uiLog: (log: BmLog) => void,
): Promise<{ ok: boolean; files: string[]; outDir?: string; logFile?: string }> {
  // 화면에 보이는 로그를 파일로도 남긴다(실패했을 때 원인을 나중에 다시 볼 수 있도록).
  const nowStamp = new Date();
  const p2 = (n: number) => String(n).padStart(2, "0");
  const logFile = path.join(
    opts.workDir,
    `방문요양기록-${nowStamp.getFullYear()}${p2(nowStamp.getMonth() + 1)}${p2(nowStamp.getDate())}-${p2(nowStamp.getHours())}${p2(nowStamp.getMinutes())}${p2(nowStamp.getSeconds())}.txt`,
  );
  const writeLog = (line: string) => {
    try {
      if (existsSync(opts.workDir)) appendFileSync(logFile, `${line}\r\n`, "utf8");
    } catch {
      /* 기록을 못 남겨도 만드는 일은 계속합니다 */
    }
  };
  const onLog = (log: BmLog) => {
    writeLog(`[${log.kind}] ${log.text}`);
    uiLog(log);
  };
  writeLog(`시작 ${new Date().toLocaleString("ko-KR")} · ${opts.year}년 ${opts.month}월 · 작업 폴더 ${opts.workDir} · 기준 폴더 ${opts.refDir}`);
  const ym = `${opts.year}${String(opts.month).padStart(2, "0")}`;
  const CONTRACT_NAME = "시간배분_최종저장.xlsx";
  let contractPath = path.join(opts.refDir, CONTRACT_NAME);
  const results: string[] = [];

  onLog({ kind: "info", text: "Python을 찾는 중..." });
  const python = await findPython();
  if (!python) {
    onLog({
      kind: "error",
      text: "Python 3을 찾지 못했습니다. Python 3을 설치해 주세요.",
    });
    return { ok: false, files: [] };
  }
  onLog({ kind: "info", text: `Python: ${python.prefix.join(" ")}` });

  if (opts.useAppTable) {
    const rows = await loadTableAsync();
    if (!rows.length) {
      onLog({ kind: "error", text: "앱 안의 수급자 기준표가 비어 있습니다. 「수급자 기준표」에서 엑셀을 가져오거나 줄을 추가해 주세요." });
      return { ok: false, files: [] };
    }
    contractPath = path.join(app.getPath("userData"), "generated", CONTRACT_NAME);
    await writeContractXlsx(contractPath, rows);
    onLog({ kind: "ok", text: `계약 기준: 앱 수급자 기준표 ${rows.length}줄` });
  } else {
    if (!existsSync(contractPath)) {
      onLog({
        kind: "error",
        text: `기준 파일(${CONTRACT_NAME})이 기준 폴더에 없습니다: ${opts.refDir}`,
      });
      return { ok: false, files: [] };
    }
    onLog({ kind: "ok", text: `계약 기준: ${contractPath}` });
  }

  const files = findInputFiles(ym, opts.workDir);
  if (!files.rfid && !files.sched) {
    onLog({
      kind: "error",
      text: `${opts.year}년 ${opts.month}월 데이터 파일(RFID전송내용 또는 일정계획)을 찾지 못했습니다.`,
    });
    return { ok: false, files: [] };
  }

  if (files.rfid) {
    stageFile(files.rfid, `RFID전송내용_${ym}.xlsx`, opts.workDir);
    onLog({ kind: "ok", text: `RFID: ${path.basename(files.rfid)}` });
  } else {
    onLog({ kind: "warn", text: "RFID 없음 → 기록지작성은 건너뜁니다" });
  }

  if (files.sched) {
    stageFile(files.sched, `일정계획_${ym}.xlsx`, opts.workDir);
    onLog({ kind: "ok", text: `일정계획: ${path.basename(files.sched)}` });
  } else {
    onLog({ kind: "warn", text: "일정계획 없음 → 시간변경기록지는 건너뜁니다" });
  }

  const scripts = scriptDir();

  // 결과물은 항상 새 버전 폴더(yymm-작성일자-N회수정) 안에, 파일 이름 끝에도 같은 꼬리표를 붙여 만듭니다.
  // 같은 이름으로 덮어쓰거나 "_이전_" 으로 밀어내지 않으므로 어느 것이 마지막인지 이름만 보고 알 수 있습니다.
  const tag = versionTag(opts.workDir, opts.year, opts.month);
  const outDir = path.join(opts.workDir, tag);
  mkdirSync(outDir, { recursive: true });
  onLog({ kind: "info", text: `이번 버전: ${tag} (결과는 이 폴더에 저장됩니다)` });

  if (files.rfid) {
    const outName = path.join(tag, `기록지작성_${tag}.xlsx`);
    onLog({ kind: "info", text: "기록지작성 + 수급자일지 생성 중..." });
    const ok = await runScript(
      python,
      path.join(scripts, "build_report.py"),
      [
        `RFID전송내용_${ym}.xlsx`,
        String(opts.year),
        String(opts.month),
        opts.holidays || "",
        outName,
        contractPath,
      ],
      opts.workDir,
      onLog,
      (full) => writeLog("--- 파이썬 오류 전문 ---\r\n" + full.trim() + "\r\n---"),
    );
    if (!ok) {
      onLog({ kind: "error", text: "기록지작성에 실패했습니다." });
      onLog({ kind: "info", text: `실행 기록: ${logFile} (파이썬 오류 전문이 들어 있습니다)` });
      removeIfEmpty(outDir);
      return { ok: false, files: results };
    }
    results.push(path.basename(outName));
  }

  if (files.sched) {
    const outName = path.join(tag, `월별_시간변경기록지_${tag}.xlsx`);
    onLog({ kind: "info", text: "월별 시간변경기록지 생성 중..." });
    const ok = await runScript(
      python,
      path.join(scripts, "build_time_change.py"),
      [
        `일정계획_${ym}.xlsx`,
        contractPath,
        String(opts.year),
        String(opts.month),
        outName,
      ],
      opts.workDir,
      onLog,
      (full) => writeLog("--- 파이썬 오류 전문 ---\r\n" + full.trim() + "\r\n---"),
    );
    if (!ok) {
      onLog({ kind: "error", text: "시간변경기록지에 실패했습니다." });
      onLog({ kind: "info", text: `실행 기록: ${logFile} (파이썬 오류 전문이 들어 있습니다)` });
      removeIfEmpty(outDir);
      return { ok: false, files: results, outDir: results.length ? outDir : undefined };
    }
    results.push(path.basename(outName));
  }

  onLog({
    kind: "ok",
    text: `완료: ${results.join(", ")}`,
  });
  onLog({ kind: "ok", text: `결과 폴더: ${outDir}` });
  onLog({ kind: "info", text: `실행 기록: ${logFile}` });
  return { ok: true, files: results, outDir, logFile };
}
