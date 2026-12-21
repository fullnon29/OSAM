// main/preload 를 electron 이 바로 실행할 수 있는 형태로 묶습니다.
// 웹앱과 공유하는 src/lib 코드가 TypeScript 라 번들이 필요합니다.
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("desktop/dist", { recursive: true });

for (const entry of ["main", "preload"]) {
  await build({
    entryPoints: [`desktop/${entry}.ts`],
    bundle: true,
    platform: "node",
    target: "node20",
    format: "cjs",
    outfile: `desktop/dist/${entry}.js`,
    // electron 과 node 내장 모듈은 실행 시점에 있으므로 묶지 않습니다.
    external: ["electron"],
    // next 전용 보호 장치(server-only)는 데스크톱에서는 필요 없어 빈 모듈로 바꿉니다.
    alias: { "server-only": "./desktop/empty-module.js" },
    logLevel: "info",
  });
}

// 센터 기록 도우미(합친 도구): 창 쪽 preload 는 따로 묶고, 화면·서식 파일은 dist/center/ 로 복사합니다.
// center-main.js 는 main.ts 가 require 하므로 위 main 번들에 함께 들어갑니다.
await build({
  entryPoints: ["desktop/center/center-preload.js"],
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  outfile: "desktop/dist/center-preload.js",
  external: ["electron"],
  logLevel: "info",
});
mkdirSync("desktop/dist/center", { recursive: true });
for (const f of ["center.html", "center-app.js", "template.hml", "template-case.hml", "template-labor.hml", "template-meeting.hml", "template-plan.hml", "template-steering.hml", "template-training.hml"]) {
  copyFileSync(`desktop/center/${f}`, `desktop/dist/center/${f}`);
}

// 욕구사정 도우미 화면은 브라우저 쪽 코드라 따로 묶습니다.
await build({
  entryPoints: ["desktop/assess-ui.ts"],
  bundle: true,
  platform: "browser",
  target: "chrome120",
  format: "iife",
  outfile: "desktop/dist/assess-ui.js",
  logLevel: "info",
});

copyFileSync("desktop/index.html", "desktop/dist/index.html");
copyFileSync("desktop/status-report.html", "desktop/dist/status-report.html");
copyFileSync("desktop/reference.html", "desktop/dist/reference.html");
copyFileSync("desktop/staff.html", "desktop/dist/staff.html");
copyFileSync("desktop/care-plan.html", "desktop/dist/care-plan.html");
copyFileSync("desktop/contract.html", "desktop/dist/contract.html");
// 계약서 양식(개인정보를 뺀 한 장짜리 견본 3종: 근로계약서·수가 변경계약서·입소이용신청서)
mkdirSync("desktop/dist/contract-templates", { recursive: true });
for (const f of ["staff-hourly.hml", "recipient-change.hml", "apply-form.hml"]) {
  copyFileSync(`desktop/contract-templates/${f}`, `desktop/dist/contract-templates/${f}`);
}
console.log("빌드 완료: desktop/dist");
