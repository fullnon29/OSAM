// 「배포하기.bat」 이 부르는 한 번에 배포 스크립트 (osamcare.com + 평가 길잡이 APK)
//  1) 앱 내용(data.js) 판이 바뀌었으면 content.json 을 새로 만든다
//  2) 바뀐 파일을 커밋하고 push → Vercel 이 자동 배포
//  3) 앱 폴더의 새 APK(평가길잡이-<버전>-시험용.apk)가 아직 안 올라갔으면 올리고, 버전 표시 파일도 커밋·push
// 다른 작업 폴더(desktop/, dist/, .claude/)의 바뀐 파일은 건드리지 않는다.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const OSAM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(OSAM);
const APP = path.resolve(OSAM, "..", "..", "요양보호사_평가안내앱");
const SKIP = [/^desktop\//, /^dist\//, /^\.claude\//, /^scripts\/release-guide\.mjs$/, /배포하기\.bat$/];

const rl = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (q) => (await rl.question(q)).trim();
const git = (...args) => execFileSync("git", ["-c", "core.quotepath=false", ...args], { encoding: "utf8" });
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: false, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} 실패 (코드 ${r.status})`);
};
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());

function changedFiles() {
  return git("status", "--porcelain", "-uall")
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3).replace(/^"|"$/g, "").split(" -> ").pop())
    .filter((f) => !SKIP.some((re) => re.test(f)));
}
function commitAndPush(files, message) {
  run("git", ["add", "-A", "--", ...files]);
  run("git", ["commit", "-m", message, "-m", "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"]);
  run("git", ["push"]);
}

try {
  console.log("\n=== 평가 길잡이 · osamcare.com 배포 ===\n");

  // 1) 앱 내용 판 확인
  const dataJs = readFileSync(path.join(APP, "www", "data.js"), "utf8");
  const appContent = (dataJs.match(/DATA\.contentVersion\s*=\s*'([^']+)'/) || [])[1];
  const served = JSON.parse(readFileSync("src/guide-content/content.json", "utf8")).version;
  if (appContent && appContent !== served) {
    console.log(`앱 내용 판이 바뀌었습니다 (${served} → ${appContent}). content.json 을 새로 만듭니다.`);
    run("node", [path.join(APP, "tools", "export_content.mjs"), OSAM]);
  }

  // 2) 코드 배포
  const files = changedFiles();
  if (files.length) {
    console.log("바뀐 파일:");
    files.forEach((f) => console.log("  " + f));
    const msg = (await ask(`\n커밋 메시지 (그냥 Enter = "평가 길잡이 업데이트 ${today}"): `)) || `평가 길잡이 업데이트 ${today}`;
    commitAndPush(files, msg);
    console.log("✅ push 완료 → 1~2분 뒤 osamcare.com 에 반영됩니다.\n");
  } else {
    console.log("배포할 바뀐 파일이 없습니다.\n");
  }

  // 3) APK 올리기
  const appVer = JSON.parse(readFileSync(path.join(APP, "package.json"), "utf8")).version;
  const released = JSON.parse(readFileSync("src/guide-content/app-release.json", "utf8")).version;
  const apk = path.join(APP, `평가길잡이-${appVer}-시험용.apk`);
  if (appVer === released) {
    console.log(`APK: osamcare.com/app 은 이미 ${released} 입니다. 올릴 것 없음.`);
  } else if (!existsSync(apk)) {
    console.log(`APK: 앱 버전은 ${appVer} 인데 파일이 없습니다 → ${apk}`);
  } else {
    const yn = await ask(`새 APK ${appVer} 를 osamcare.com/app 에 올릴까요? (지금 ${released}) [Y/n]: `);
    if (!/^n/i.test(yn)) {
      run("node", ["scripts/upload-guide-apk.mjs", apk, appVer]);
      commitAndPush(["src/guide-content/app-release.json"], `평가 길잡이 ${appVer} 올림`);
      console.log(`✅ APK ${appVer} 올림 (내려받기는 바로, 페이지 버전 표시는 1~2분 뒤)`);
    }
  }
  console.log("\n끝났습니다.");
} catch (e) {
  console.error("\n❌ 멈췄습니다: " + (e.message || e));
  console.error("위 메시지를 캡처해서 보내 주세요.");
  process.exitCode = 1;
} finally {
  rl.close();
}
