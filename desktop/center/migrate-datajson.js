// 예전 센터기록도우미의 data.json 을 서버(center_records)로 옮깁니다. 같은 id 가 이미 서버에 있으면 건드리지 않습니다.
// 사용: node desktop/center/migrate-datajson.js <data.json 경로> [--apply]   (--apply 없으면 건수만 보여 줍니다)
const fs = require("node:fs");
const path = require("node:path");
const store = require("./center-store.js");

async function main() {
  const file = process.argv[2];
  const apply = process.argv.includes("--apply");
  if (!file) { console.error("data.json 경로를 적어 주세요."); process.exit(1); }
  const d = Object.assign(JSON.parse(JSON.stringify(store.EMPTY)), JSON.parse(fs.readFileSync(file, "utf8")));
  const rows = [...store.flatten(d).values()].map((r) => ({ ...r, updated_by: "이관(센터기록도우미 data.json)" }));
  const by = {};
  for (const r of rows) by[r.kind] = (by[r.kind] || 0) + 1;
  console.log("옮길 기록:", JSON.stringify(by), "합계", rows.length);
  if (!apply) { console.log("(확인만 했습니다. 실제로 올리려면 --apply)"); return; }
  const s = JSON.parse(fs.readFileSync(path.join(process.env.APPDATA, "osam-desktop", "settings.json"), "utf8"));
  const h = { apikey: s.key, Authorization: "Bearer " + s.key, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" };
  let n = 0;
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100);
    const r = await fetch(s.url + "/rest/v1/center_records?on_conflict=id", { method: "POST", headers: h, body: JSON.stringify(part) });
    if (!r.ok) { console.error("실패", r.status, await r.text()); process.exit(1); }
    n += part.length;
  }
  const c = await fetch(s.url + "/rest/v1/center_records?select=id", { headers: { apikey: s.key, Authorization: "Bearer " + s.key, Prefer: "count=exact", Range: "0-0" } });
  console.log("올림:", n, "건 / 서버 전체:", c.headers.get("content-range"));
}
main().catch((e) => { console.error(e); process.exit(1); });
