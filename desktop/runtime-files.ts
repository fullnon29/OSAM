// 앱과 함께 풀리는 파일(파이썬 스크립트·글꼴·서식)을 어디서 읽을지 정합니다.
//
// 포터블판은 실행할 때마다 임시 폴더(%TEMP%\3M…)에 풀립니다. 그런데 윈도 저장소 감지·
// 임시 파일 정리가 앱이 켜져 있는 동안 그 폴더에서 쓰이지 않는 파일을 지우는 일이
// 있습니다(2026-11-30: app.asar 만 남고 bangmun·assets·locales 가 사라져
// "build_report.py 를 열 수 없습니다" 오류). 그래서 같은 파일을 app.asar 안(bundled/)에도
// 담아 두고, 풀린 폴더에 없으면 사용자 폴더(AppData\Roaming\osam-desktop\runtime)로
// 꺼내 씁니다. asar 안의 파일은 앱 실행 파일이 살아 있는 한 지워지지 않습니다.

import path from "node:path";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { app } from "electron";

function copyTree(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copyTree(source, target);
      continue;
    }
    const bytes = readFileSync(source);
    try {
      // 내용이 같으면 다시 쓰지 않습니다(스크립트가 판마다 바뀌면 덮어씁니다).
      if (existsSync(target) && statSync(target).size === bytes.length && readFileSync(target).equals(bytes)) continue;
    } catch {
      /* 읽지 못하면 새로 씁니다 */
    }
    writeFileSync(target, bytes);
  }
}

/**
 * 포장된 앱에서 `name` 폴더(bangmun | assets)를 읽을 자리를 돌려줍니다.
 * probe 는 그 폴더가 온전한지 보는 파일(또는 하위 폴더) 이름입니다.
 */
export function packagedResourceDir(name: "bangmun" | "assets", probe: string): string {
  const loose = path.join(process.resourcesPath, name);
  if (existsSync(path.join(loose, probe))) return loose;
  const from = path.join(app.getAppPath(), "bundled", name);
  const to = path.join(app.getPath("userData"), "runtime", name);
  copyTree(from, to);
  return to;
}
