// 릴리스 점검: 새 판을 빌드한 뒤 "빠뜨린 것이 없는지" 사람의 기억 대신 한 번에 확인합니다.
//   실행: node desktop/release-check.cjs        (OSAM 폴더에서)
//   결과: 화면 + 바탕화면\방문요양\00_마지막점검.txt
// 통과(OK)·경고(WARN)·실패(FAIL)로 나옵니다. FAIL 이 하나라도 있으면 종료 코드 1.
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const HOME = os.homedir();
const DESKTOP = path.join(HOME, "Desktop");
const DIST = "C:/osam-dist";
const HUB = path.join(DESKTOP, "방문요양");
const OSAM = path.resolve(__dirname, "..");
const APPDATA = process.env.APPDATA || path.join(HOME, "AppData", "Roaming");
const RUN_KEY = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_NAMES = ["electron.app.오샘 서류 정리 도구", "electron.app.BlueStacks Services"];

const rows = [];
const add = (level, title, detail) => rows.push({ level, title, detail: detail || "" });
const ok = (t, d) => add("OK", t, d);
const warn = (t, d) => add("WARN", t, d);
const fail = (t, d) => add("FAIL", t, d);

function exists(p) { try { fs.accessSync(p); return true; } catch { return false; } }
// 앱에 들어가지 않는 도구 파일(빌드·점검용)은 "소스가 더 새롭다" 비교에서 뺀다
const NOT_PACKED = ["release-check.cjs", "hub-links.ps1", "after-build.cjs", "builder-share.tmp.yml"];
function newestMtime(dir, exts, skip) {
  let best = { t: 0, f: "" };
  (function walk(d) {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!skip.includes(e.name)) walk(p); continue; }
      if (!exts.some((x) => e.name.endsWith(x))) continue;
      if (NOT_PACKED.includes(e.name)) continue;
      const t = fs.statSync(p).mtimeMs;
      if (t > best.t) best = { t, f: p };
    }
  })(dir);
  return best;
}
function sha(p) { return crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex"); }
function find7za() {
  const root = path.join(process.env.LOCALAPPDATA || path.join(HOME, "AppData", "Local"), "electron-builder", "Cache");
  let found = "";
  (function walk(d, depth) {
    if (found || depth > 5) return;
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isFile() && e.name.toLowerCase() === "7za.exe" && /win/i.test(p)) { found = p; return; }
      if (e.isDirectory()) walk(p, depth + 1);
    }
  })(root, 0);
  return found;
}
function ps(cmd) {
  return execFileSync("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " + cmd], { encoding: "utf8" }).trim();
}

// ── 1. 버전 ─────────────────────────────────────────────
const yml = fs.readFileSync(path.join(OSAM, "desktop", "builder.yml"), "utf8");
const vm = /^\s*version:\s*([\d.]+)\s*$/m.exec(yml);
const V = vm ? vm[1] : "";
if (!V) fail("버전", "builder.yml 에서 version 을 읽지 못했습니다.");
else ok("버전", "builder.yml = " + V);

const portable = path.join(DIST, `오샘서류정리도구-${V}.exe`);
const setup = path.join(DIST, `오샘서류정리도구-설치-${V}.exe`);

// ── 2. 산출물 존재 + 소스보다 오래되지 않았는지 ───────────────
for (const [label, f] of [["포터블", portable], ["설치본", setup]]) {
  if (exists(f)) ok(label, path.basename(f) + " (" + Math.round(fs.statSync(f).size / 1048576) + "MB)");
  else fail(label, "없음: " + f);
}
if (exists(portable)) {
  const src = [
    newestMtime(path.join(OSAM, "desktop"), [".ts", ".js", ".cjs", ".mjs", ".html", ".yml"], ["node_modules", "dist"]),
    newestMtime(path.join(OSAM, "src", "lib", "documents"), [".ts"], []),
  ].sort((a, b) => b.t - a.t)[0];
  const built = fs.statSync(portable).mtimeMs;
  if (src.t > built + 2000) fail("빌드가 소스보다 오래됨", `${path.relative(OSAM, src.f)} (${new Date(src.t).toLocaleString("ko-KR")}) 이 포터블(${new Date(built).toLocaleString("ko-KR")})보다 새롭습니다. 다시 빌드하세요.`);
  else ok("빌드가 최신 소스 반영", "가장 최근 수정 " + path.relative(OSAM, src.f));
}

// ── 3. 공유용 설치본에 설정 파일이 들어 있는지 ─────────────────
if (exists(setup)) {
  const z = find7za();
  if (!z) warn("설치본 설정 파일", "7za 를 찾지 못해 확인하지 못했습니다.");
  else {
    let list = "";
    try { list = execFileSync(z, ["l", setup], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }); } catch (e) { list = String(e.stdout || ""); }
    if (/resources[\\/]settings\.json/i.test(list)) ok("설치본에 resources\\settings.json 포함");
    else fail("설치본에 resources\\settings.json 없음", "공유용 설치본(builder-share.tmp.yml)으로 다시 만들어야 합니다. 설정 항목은 extraResources 의 **마지막** filter 줄 뒤에 넣습니다.");
  }
}

// ── 4. 구버전 정리 ────────────────────────────────────────
try {
  const vers = new Set();
  for (const n of fs.readdirSync(DIST)) { if (/\.(exe|blockmap)$/i.test(n)) { const m = /(\d+\.\d+\.\d+)/.exec(n); if (m) vers.add(m[1]); } }
  if (vers.size <= 2) ok("C:\\osam-dist 구버전", "남은 판: " + [...vers].join(", "));
  else {
    // 구버전 포터블이 실행 중이면 파일이 잠겨 지울 수 없다(앱을 끄지 않는 것이 원칙) — 실패가 아니라 경고
    let tasks = "";
    try { tasks = execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" }); } catch {}
    const sorted = [...vers].sort((a, b) => a.split(".").map(Number).reduce((r, x, i) => r || x - b.split(".").map(Number)[i], 0));
    const extra = sorted.slice(0, sorted.length - 2);
    // tasklist 출력은 한글이 깨지므로 숫자 부분(-0.18.30.exe)으로 찾는다
    const locked = extra.filter((v) => tasks.includes("-" + v + ".exe"));
    if (locked.length === extra.length) warn("C:\\osam-dist 구버전이 실행 중이라 못 지움", `${extra.join(", ")} — 앱을 닫은 뒤 다음 빌드 때 정리됩니다 (남은 판: ${sorted.join(", ")})`);
    else fail("C:\\osam-dist 구버전이 3개 이상", sorted.join(", "));
  }
} catch (e) { fail("C:\\osam-dist 확인", String(e.message)); }
// 다른 곳에 흩어진 옛 exe
const strays = [];
for (const dir of [DESKTOP, path.join(DESKTOP, "오샘재가복지센터-네트워크"), path.join(HOME, "Downloads")]) {
  try { for (const n of fs.readdirSync(dir)) if (/^오샘서류정리도구.*\.(exe|blockmap)$/i.test(n)) strays.push(path.join(dir, n)); } catch {}
}
if (strays.length) warn("다른 폴더에 흩어진 옛 exe", strays.length + "개: " + strays.join(" | "));
else ok("다른 폴더에 흩어진 옛 exe 없음");
// 실행 중이 아닌 압축 해제본
try {
  const running = /오샘|osam/i.test(execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" }));
  const tmp = fs.readdirSync(os.tmpdir()).filter((n) => /^3M/i.test(n));
  if (tmp.length && !running) warn("%TEMP% 압축 해제본 잔재", tmp.length + "개");
  else ok("%TEMP% 압축 해제본", running ? "앱 실행 중이라 건너뜀(정상)" : "잔재 없음");
} catch {}

// ── 5. 자동 실행 등록 ───────────────────────────────────────
try {
  for (const name of RUN_NAMES) {
    const val = ps(`(Get-ItemProperty '${RUN_KEY}').'${name}'`).replace(/^"|"$/g, "");
    if (!val) fail("자동 실행 등록", name + " 이 없습니다.");
    else if (path.resolve(val).toLowerCase() === path.resolve(portable).toLowerCase()) ok("자동 실행 등록", name);
    else fail("자동 실행 등록이 옛 판", `${name} → ${val}`);
  }
} catch (e) { warn("자동 실행 등록", "읽지 못했습니다: " + String(e.message).slice(0, 80)); }

// ── 6. 같은 코드가 두 곳인 것(bangmun) ─────────────────────────
try {
  const a = path.join(OSAM, "desktop", "bangmun"), b = "C:/방문요양-자동화";
  const diff = [];
  for (const n of fs.readdirSync(a).filter((x) => x.endsWith(".py"))) {
    const pb = path.join(b, n);
    if (!exists(pb)) { diff.push(n + "(자동화 폴더에 없음)"); continue; }
    if (sha(path.join(a, n)) !== sha(pb)) diff.push(n + "(내용 다름)");
  }
  if (diff.length) warn("기록지 파이썬 사본이 서로 다름", diff.join(", ") + "  — 앱이 쓰는 것은 OSAM\\desktop\\bangmun 쪽");
  else ok("기록지 파이썬 사본 동일");
} catch (e) { warn("기록지 파이썬 사본 비교", String(e.message).slice(0, 80)); }

// ── 6-2. 계약서 갱신: 번들 양식·화면이 빌드 산출물에 들어 있는지 ─────────────
{
  const need = ["contract.html", "contract-templates/staff-hourly.hml", "contract-templates/recipient-change.hml", "contract-templates/apply-form.hml"];
  const miss = need.filter((n) => !exists(path.join(OSAM, "desktop", "dist", n)));
  if (miss.length) fail("계약서 갱신 파일이 빌드에 없음", miss.join(", ") + "  — node desktop/build.mjs 를 다시 실행하세요.");
  else ok("계약서 갱신 화면·양식 번들", "dist\\contract.html, contract-templates\\ 3종");
  // 번들 양식에는 개인정보(주민번호 형태)가 없어야 합니다.
  for (const n of need.filter((x) => x.endsWith(".hml"))) {
    const p = path.join(OSAM, "desktop", "dist", n);
    if (!exists(p)) continue;
    const t = fs.readFileSync(p, "utf8");
    const bad = (t.match(/\d{6}-\d{7}/g) || []).filter((x) => x !== "000000-0000000");
    if (bad.length) fail("번들 양식에 주민번호 형태가 있음", n);
  }
}

// ── 7. 앱이 기대하는 위치 ───────────────────────────────────
const prefsFile = path.join(APPDATA, "osam-desktop", "prefs.json");
let work = "";
try { work = JSON.parse(fs.readFileSync(prefsFile, "utf8")).downloadDir || ""; } catch {}
if (!exists(path.join(APPDATA, "osam-desktop", "settings.json"))) fail("접속 설정", "%APPDATA%\\osam-desktop\\settings.json 이 없습니다.");
else ok("접속 설정 파일", "%APPDATA%\\osam-desktop\\settings.json");
if (!work) warn("작업 폴더 설정", "prefs.json 에 downloadDir 가 없습니다(문서 폴더를 씁니다).");
else if (!exists(work)) fail("작업 폴더가 없음", work);
else {
  ok("작업 폴더", work);
  const need = ["급여제공계획서", "개인별장기요양이용계획서", "서류검증", "RFID전송내용", "방문요양기록지", "직원명단"];
  const miss = need.filter((n) => !exists(path.join(work, n)));
  if (miss.length) warn("작업 폴더 안에 없는 하위 폴더", miss.join(", ") + " (아직 받은 적이 없으면 정상)");
}
if (!exists(path.join(DESKTOP, "기록지서명확인", "check_sign.py"))) warn("서명 대조 도구", "바탕화면\\기록지서명확인\\check_sign.py 가 없습니다.");
else ok("서명 대조 도구 check_sign.py");

// ── 8. 허브 폴더 ────────────────────────────────────────────
if (!exists(HUB)) warn("방문요양 허브 폴더", "없음: " + HUB);
else {
  const broken = [];
  let links = 0;
  for (const g of fs.readdirSync(HUB, { withFileTypes: true })) {
    if (!g.isDirectory()) continue;
    for (const e of fs.readdirSync(path.join(HUB, g.name), { withFileTypes: true })) {
      const p = path.join(HUB, g.name, e.name);
      let st; try { st = fs.lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) { links++; if (!exists(p)) broken.push(g.name + "\\" + e.name); }
    }
  }
  if (broken.length) fail("허브 연결이 깨짐", broken.join(", "));
  else ok("허브 연결", links + "개 모두 정상");
  const out = path.join(HUB, "09_산출물");
  if (!exists(path.join(out, "목록.md"))) warn("산출물 목록", "09_산출물\\목록.md 가 없습니다.");
  else ok("산출물 목록 있음");
}

// ── 9. Claude 모델 이름: 3곳이 같은지, 지금도 쓸 수 있는지 ──────────────
// (모델이 퇴역하면 요청이 404 로 거절됩니다 — 2026-11-30 claude-sonnet-4-5 가 그랬습니다)
try {
  const files = ["desktop/center/claude.js", "src/lib/assessment-ai.ts", "src/lib/documents/extract-assessment.ts"];
  const found = files.map((f) => {
    const m = /const MODEL\s*=\s*"([^"]+)"/.exec(fs.readFileSync(path.join(OSAM, f), "utf8"));
    return { f, model: m ? m[1] : "" };
  });
  const names = [...new Set(found.map((x) => x.model))];
  if (names.length !== 1 || !names[0]) fail("Claude 모델 이름이 서로 다름", found.map((x) => `${x.f}=${x.model || "없음"}`).join(" | "));
  else {
    ok("Claude 모델 이름 3곳 동일", names[0]);
    let key = "";
    try { key = JSON.parse(fs.readFileSync(path.join(APPDATA, "osam-desktop", "settings.json"), "utf8")).anthropicKey || ""; } catch {}
    if (!key) warn("Claude 모델 사용 가능 여부", "settings.json 에 anthropicKey 가 없어 확인하지 못했습니다.");
    else {
      const code = `fetch("https://api.anthropic.com/v1/models/"+process.env.M,{headers:{"x-api-key":process.env.K,"anthropic-version":"2023-06-01"}}).then(async r=>{const j=await r.json().catch(()=>({}));console.log(r.status+"|"+((j.error&&j.error.message)||j.display_name||""))}).catch(e=>console.log("0|"+e.message))`;
      const out = execFileSync(process.execPath, ["-e", code], { encoding: "utf8", env: { ...process.env, K: key, M: names[0] }, timeout: 20000 }).trim();
      const [st, msg] = [out.split("|")[0], out.split("|").slice(1).join("|")];
      if (st === "200") ok("Claude 모델 사용 가능", `${names[0]} (${msg})`);
      else if (st === "0") warn("Claude 모델 사용 가능 여부", "인터넷에 연결하지 못해 확인하지 못했습니다.");
      else fail("Claude 모델을 쓸 수 없음", `${names[0]} → ${st} ${msg}`);
    }
  }
} catch (e) { warn("Claude 모델 점검", String(e.message).slice(0, 80)); }

// ── 결과 ───────────────────────────────────────────────────
const cnt = (l) => rows.filter((r) => r.level === l).length;
const mark = { OK: "[통과]", WARN: "[경고]", FAIL: "[실패]" };
const lines = rows.map((r) => `${mark[r.level]} ${r.title}${r.detail ? " — " + r.detail : ""}`);
const head = `방문요양 릴리스 점검 · ${new Date().toLocaleString("ko-KR")} · 버전 ${V} · 통과 ${cnt("OK")} / 경고 ${cnt("WARN")} / 실패 ${cnt("FAIL")}`;
const text = head + "\n" + "=".repeat(60) + "\n" + lines.join("\n") + "\n";
console.log(text);
try { if (exists(HUB)) fs.writeFileSync(path.join(HUB, "00_마지막점검.txt"), text, "utf8"); } catch {}
process.exit(cnt("FAIL") ? 1 : 0);
