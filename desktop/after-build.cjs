// electron-builder 가 산출물을 다 만든 직후 자동으로 실행됩니다 (builder.yml 의 afterAllArtifactBuild).
// 대전제: 빌드할 때마다 구버전은 자동 정리한다. 방금 만든 판 + 바로 전 판만 남긴다.
//  1) C:/osam-dist 의 포터블·설치본·blockmap 중 최신 2개 버전만 남기고 삭제
//  2) 앱이 실행 중이 아닐 때만 %TEMP%\3M* (포터블 압축 해제본) 삭제
//     (실행 중인 앱의 압축 해제본을 지우면 그 앱이 깨지므로 실행 중이면 건너뜁니다)
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const KEEP = 2;
const VERSION = /(\d+)\.(\d+)\.(\d+)/;

function cmpVer(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** dir 안의 "…-x.y.z….exe/.blockmap" 파일을 버전별로 묶어 최신 keep 개 버전만 남기고 지운다. */
function cleanOld(dir, keep, dry) {
  const byVer = new Map();
  for (const name of fs.readdirSync(dir)) {
    if (!/\.(exe|blockmap)$/i.test(name)) continue;
    const m = VERSION.exec(name);
    if (!m) continue;
    const key = m.slice(1, 4).map(Number).join(".");
    if (!byVer.has(key)) byVer.set(key, []);
    byVer.get(key).push(name);
  }
  const versions = [...byVer.keys()].sort((a, b) => cmpVer(a.split(".").map(Number), b.split(".").map(Number)));
  const drop = versions.slice(0, Math.max(0, versions.length - keep));
  const removed = [];
  for (const v of drop) {
    for (const name of byVer.get(v)) {
      if (!dry) {
        try { fs.rmSync(path.join(dir, name), { force: true }); } catch { continue; }
      }
      removed.push(name);
    }
  }
  return { kept: versions.slice(drop.length), removed };
}

function appRunning() {
  try {
    const out = execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" });
    return /오샘|osam/i.test(out);
  } catch {
    return true; // 확인 못 하면 안전하게 건너뜀
  }
}

function cleanTemp() {
  if (appRunning()) return "앱이 실행 중이라 임시 폴더는 건너뜀";
  let n = 0;
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!/^3M/i.test(name)) continue;
    try { fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true }); n++; } catch {}
  }
  return `임시 폴더 ${n}개 삭제`;
}

exports.default = async function afterAllArtifactBuild(result) {
  const dir = result && result.outDir ? result.outDir : "C:/osam-dist";
  const r = cleanOld(dir, KEEP, false);
  console.log(`  • 구버전 자동 정리  남김=${r.kept.join(", ")}  삭제=${r.removed.length}개`);
  console.log(`  • ${cleanTemp()}`);
  return [];
};
exports.cleanOld = cleanOld;
