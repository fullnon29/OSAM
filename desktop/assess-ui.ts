// 욕구사정 도우미 화면(앱 안의 독립 창). 서버(웹)를 거치지 않고 이 프로그램이 바로 Supabase·AI 를 부릅니다.
// 서식 정의와 공단 평가 점검은 웹과 같은 코드를 그대로 씁니다.

import { getSections, CURRENT_FORM_VERSION, type Field } from "../src/lib/forms/index";
import { checkCompliance, summarizeCompliance } from "../src/lib/assessment-compliance";
import { mountCare } from "./care-ui";

type Responses = Record<string, string | string[] | number | undefined>;
type Api = Record<string, (...a: any[]) => Promise<any>>;
const api = (window as unknown as { osam: Api }).osam;

const root = document.getElementById("asApp")!;
const msgBar = document.getElementById("asMsg")!;

/* ── 작은 도우미들 ─────────────────────────────────────────── */

type Child = Node | string | null | undefined | false | Child[];
function h(tag: string, attrs: Record<string, any> = {}, ...kids: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.setAttribute("style", v);
    else if (k.startsWith("on")) (el as any)[k.toLowerCase()] = v;
    else if (k === "value") (el as HTMLInputElement).value = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of (kids as Child[]).flat(3) as Child[]) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid as Node | string);
  }
  return el;
}
const say = (text: string, kind: "" | "err" | "ok" = "") => {
  msgBar.textContent = text;
  msgBar.className = "msg " + kind;
};
const today = () => new Date().toISOString().slice(0, 10);
const monthsAgo = (d: string | null): number | null => {
  if (!d) return null;
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return null;
  const n = new Date();
  return (n.getFullYear() - t.getFullYear()) * 12 + n.getMonth() - t.getMonth();
};

let authorId = "";
let authors: { id: string; name: string; role: string }[] = [];

/* ── 이 컴퓨터에 남기는 것(인터넷이 없을 때 쓰는 사본·대기열) ─────────────
   목록·작성자 사본: 인터넷이 없어도 어르신을 고르고 쓸 수 있게 합니다.
   대기열: 저장하지 못한 기록을 남겨 두었다가 연결이 돌아오면 자동으로 보냅니다. */
const LS = {
  get<T>(k: string, d: T): T { try { const r = localStorage.getItem(k); return r ? (JSON.parse(r) as T) : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 공간이 없어도 화면은 계속됩니다 */ } },
};
type RecipientForm = { name: string; birth_date: string; gender: string; ltc_grade: string; ltc_number: string; address: string; guardian_name: string; guardian_phone: string; memo: string };
type QueueItem = { qid: string; assessmentId: string | null; recipientId: string; recipientName: string; recipientForm: RecipientForm | null; payload: any; queuedAt: string; lastError: string | null };
const readQueue = (): QueueItem[] => LS.get<QueueItem[]>("as_queue", []);
const writeQueue = (q: QueueItem[]) => LS.set("as_queue", q);
const isLocalId = (id: string) => id.startsWith("local:");
const newLocalId = () => `local:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const looksOffline = (e: unknown) => !navigator.onLine || /fetch failed|network|ENOTFOUND|ECONN|EAI_AGAIN|timed out|timeout|ETIMEDOUT|offline/i.test(String((e as Error)?.message ?? e));
let offlineNow = false;

const queueChip = document.getElementById("asQueueChip") as HTMLElement | null;
function drawQueueChip() {
  if (!queueChip) return;
  const n = readQueue().length;
  queueChip.style.display = n || offlineNow ? "" : "none";
  queueChip.textContent = (offlineNow ? "인터넷 연결 없음 · " : "") + (n ? `보내지 못한 기록 ${n}건 (연결되면 자동 전송)` : "");
  (queueChip as HTMLElement).className = "chip " + (n ? "amber" : "");
}

let flushing = false;
async function flushQueue(manual = false): Promise<void> {
  if (flushing) return;
  let q = readQueue();
  if (!q.length) { drawQueueChip(); return; }
  flushing = true;
  let sent = 0;
  try {
    for (const item of [...q]) {
      try {
        let recipientId = item.recipientId;
        if (isLocalId(recipientId)) {
          if (!item.recipientForm) throw new Error("수급자 정보가 없는 대기 건입니다.");
          // 같은 인정번호가 이미 있으면 그 수급자를 씁니다(중복 등록 방지).
          const rec = await api.asCreateRecipient(item.recipientForm, { reuseExisting: true });
          recipientId = rec.id;
          for (const other of q) if (other.recipientId === item.recipientId) other.recipientId = rec.id;
          for (const other of q) if (other.payload && other.payload.recipientId === item.recipientId) other.payload.recipientId = rec.id;
        }
        await api.asSave({ ...item.payload, id: item.assessmentId, recipientId });
        q = q.filter((x) => x.qid !== item.qid);
        writeQueue(q);
        sent++;
      } catch (e) {
        item.lastError = (e as Error).message;
        writeQueue(q);
        if (looksOffline(e)) { offlineNow = true; break; }
      }
    }
  } finally {
    flushing = false;
  }
  if (sent) { offlineNow = false; recipientCache = null; say(`보내지 못했던 기록 ${sent}건을 서버에 저장했습니다.`, "ok"); }
  else if (manual && readQueue().length) say("아직 보내지 못했습니다: " + (readQueue()[0].lastError ?? "연결을 확인하십시오."), "err");
  drawQueueChip();
}
window.addEventListener("online", () => { offlineNow = false; void flushQueue(); });
window.addEventListener("offline", () => { offlineNow = true; drawQueueChip(); });
setInterval(() => { if (readQueue().length) void flushQueue(); }, 60 * 1000);


/* ── 작성자 선택 ───────────────────────────────────────────── */

async function loadAuthors() {
  try {
    authors = await api.asAuthors();
    LS.set("as_authors_cache", authors);
  } catch (e) {
    authors = LS.get("as_authors_cache", []);
    offlineNow = true;
    say(authors.length ? "인터넷에 연결되지 않아 이 컴퓨터에 남은 작성자 목록을 씁니다." : "작성자 목록을 읽지 못했습니다: " + (e as Error).message, authors.length ? "" : "err");
  }
  try {
    const saved = await api.asGetAuthor();
    authorId = authors.find((a) => a.id === saved)?.id ?? "";
    if (authorId) LS.set("as_author_cache", authorId);
  } catch {
    authorId = LS.get("as_author_cache", "");
  }
  const sel = document.getElementById("asAuthor") as HTMLSelectElement;
  sel.innerHTML = "";
  sel.append(h("option", { value: "" }, "(작성자 선택)"));
  for (const a of authors) sel.append(h("option", { value: a.id, ...(a.id === authorId ? { selected: true } : {}) }, `${a.name}${a.role === "admin" ? " (관리자)" : ""}`));
  sel.onchange = async () => {
    authorId = sel.value;
    await api.asSetAuthor(authorId);
  };
}

/* ── 1) 수급자 목록 ────────────────────────────────────────── */

type RecipientRow = {
  id: string; name: string; ltc_grade: string | null; ltc_number: string | null; birth_date: string | null; is_active: boolean; valid: boolean;
  rounds: number; lastAssessed: string | null; lastDocument: string | null; docs: number;
};
let recipientCache: RecipientRow[] | null = null;
type Basis = { file: string | null; fileDate: string | null; validCount: number; today: string; daysOld: number };
let basisCache: { basis: Basis; validNotRegistered: string[] } | null = null;
/** 목록의 「할 일」: 이번 반기 모니터링 유무와 계획서 재작성 기한(새 표가 없으면 비어 있습니다) */
type Overview = { missing: boolean; period: { key: string; label: string; to: string }; byRecipient: Record<string, { mon: "done" | "draft" | null; rewriteDue: string | null; last: { date: string; decision: "계속" | "변경" | "종료" | null } | null }> };
let overviewCache: Overview | null = null;

type PickMode = "plan" | "monitoring" | "worklog";
const PICK_LABEL: Record<PickMode, string> = { plan: "급여계획 작성", monitoring: "모니터링 작성", worklog: "업무수행일지 보조" };
let pickMode: PickMode | null = null;

async function viewList() {
  root.innerHTML = "";
  say("수급자 목록을 불러오는 중…");
  if (!recipientCache) {
    try {
      const res = await api.asRecipients();
      recipientCache = res.rows as RecipientRow[];
      basisCache = { basis: res.basis, validNotRegistered: res.validNotRegistered ?? [] };
      LS.set("as_recipients_cache", recipientCache);
      LS.set("as_basis_cache", basisCache);
      offlineNow = false;
    } catch (e) {
      const cached = LS.get<RecipientRow[]>("as_recipients_cache", []);
      if (!cached.length) {
        say("수급자 목록을 읽지 못했습니다: " + (e as Error).message + " (인터넷 없이 새 어르신을 쓰려면 아래 단추를 누르십시오)", "err");
        root.append(h("div", { class: "asbar" }, h("button", { class: "primary", onclick: () => viewOfflineNew() }, "인터넷 없이 새 어르신 작성"), h("button", { onclick: () => { recipientCache = null; void viewList(); } }, "다시 시도")));
        offlineNow = true; drawQueueChip();
        return;
      }
      recipientCache = cached;
      basisCache = LS.get<typeof basisCache>("as_basis_cache", null);
      offlineNow = true;
      say("인터넷에 연결되지 않아 이 컴퓨터에 남은 수급자 목록을 보여 드립니다. 어르신을 고르면 이어서 쓰고, 저장은 연결될 때 자동으로 보냅니다.", "");
      drawQueueChip();
      const note = true; void note;
    }
  }
  if (!offlineNow) say("");
  drawQueueChip();
  if (!overviewCache && !offlineNow) { try { overviewCache = await api.careOverview(); } catch { overviewCache = null; } }
  const ov = overviewCache;
  const todo = (r: RecipientRow): Child => {
    if (!ov || ov.missing) return null;
    const o = ov.byRecipient[r.id];
    const out: Child[] = [];
    // 가장 중요한 두 가지: 최근 모니터링의 작성일, 계획 변경 유무
    if (o?.last) {
      const dec = o.last.decision;
      out.push(h("span", { class: "chip" + (dec === "변경" ? " amber" : ""), title: `가장 최근 모니터링 ${o.last.date}` }, `${o.last.date.slice(2)} · ${dec ? "계획 " + dec : "결정 표시 없음"}`));
    } else out.push(h("span", { class: "chip red", title: "완료된 모니터링 기록이 없습니다" }, "모니터링 없음"));
    out.push(" ", o?.mon === "done" ? h("span", { class: "chip", title: `${ov.period.label} 모니터링 완료` }, "반기 ✔") : o?.mon === "draft" ? h("span", { class: "chip amber" }, "작성 중") : h("span", { class: "chip amber", title: `${ov.period.label} 모니터링이 아직 없습니다(${ov.period.to}까지)` }, "이번 반기 전"));
    if (o?.rewriteDue) out.push(" ", h("span", { class: "chip " + (o.rewriteDue < today() ? "red" : "amber"), title: "최근 모니터링이 계획 변경 — 30일 이내에 새 급여제공계획서 작성(받은 계획서의 작성일이 평가일 이후면 사라짐)" }, `계획서 반영 ~${o.rewriteDue.slice(5)}`));
    return out;
  };
  /** 메뉴에서 「급여계획 작성」 등으로 들어왔으면 어르신을 고르는 즉시 그 화면으로 갑니다. */
  const openFor = (r: RecipientRow) => {
    if (pickMode === "plan") return care.viewPlan(r.id, null);
    if (pickMode === "monitoring") return care.viewMonitoring(r.id, { kind: "regular" });
    if (pickMode === "worklog") return care.viewWorklogAid(r.id, r.name);
    return care.viewHub(r.id);
  };
  const pickBanner = pickMode
    ? h("div", { class: "box note" }, h("b", {}, `${PICK_LABEL[pickMode]}: `), "어르신 이름을 누르면 바로 그 화면이 열립니다. ",
        h("button", { class: "small", onclick: () => { pickMode = null; void viewList(); } }, "어르신 화면으로 보기로 바꾸기"))
    : null;
  const q = h("input", { type: "search", placeholder: "이름·인정번호 찾기", id: "q" }) as HTMLInputElement;
  const activeOnly = h("input", { type: "checkbox", id: "act", checked: true }) as HTMLInputElement;
  const b = basisCache?.basis;
  const body = h("tbody");
  const count = h("span", { class: "muted" });
  const draw = () => {
    body.innerHTML = "";
    const needle = q.value.replace(/\s/g, "");
    let n = 0;
    for (const r of recipientCache!) {
      if (activeOnly.checked && !(r.is_active && r.valid)) continue;
      if (needle && !(r.name.includes(needle) || (r.ltc_number ?? "").includes(needle))) continue;
      n++;
      const last = [r.lastAssessed, r.lastDocument].filter(Boolean).sort().pop() ?? null;
      const m = monthsAgo(last);
      const state = !last ? h("span", { class: "chip red" }, "기록 없음") : m !== null && m >= 12 ? h("span", { class: "chip amber", title: `마지막 욕구사정에서 ${m}개월이 지나 재작성 시기입니다` }, `재작성 ${m}개월`) : h("span", { class: "chip" }, "최근");
      body.append(
        h("tr", { class: "click", onclick: () => openFor(r) },
          h("td", { class: "nw" }, h("b", {}, r.name)), h("td", { class: "nw" }, r.ltc_grade ?? ""), h("td", { class: "muted c-ltc" }, r.ltc_number ?? ""),
          h("td", { class: "nw" }, String(r.rounds)), h("td", { class: "c-last" }, r.lastAssessed ?? ""), h("td", { class: "nw" }, r.lastDocument ?? ""), h("td", { class: "nw" }, state), h("td", { class: "nw c-todo" }, todo(r)))
      );
    }
    count.textContent = `${n}명`;
  };
  q.oninput = draw;
  activeOnly.onchange = draw;
  root.append(
    pickBanner ?? "",
    b?.file ? h("div", { class: "box note" }, h("b", {}, `유효한 어르신 ${b.validCount}명만 보입니다. `), `판정 기준: ${b.fileDate} 받은 「급여제공계획서 내역」(급여계약 유효 · 계약종료일·인정유효기간이 ${b.today} 이후)`,
      b.daysOld > 0 ? h("span", { style: "color:#b8741a" }, ` — 이 자료는 ${b.daysOld}일 전 것입니다. 포털에서 다시 받으면 최신으로 판정합니다.`) : null,
      basisCache?.validNotRegistered.length ? h("div", { style: "color:#b3261e;margin-top:4px" }, `유효한데 수급자 표에 없는 어르신 ${basisCache.validNotRegistered.length}명: ${basisCache.validNotRegistered.join(", ")} — 「새 수급자 등록」으로 등록하십시오.`) : null)
      : h("div", { class: "box note" }, "유효 판정 자료(작업 폴더의 급여제공계획서 내역)가 없어 전체 수급자를 보여 드립니다. 포털에서 「급여제공계획서 내역」을 받으면 유효한 어르신만 보입니다."),
    h("div", { class: "asbar" }, q, h("label", { class: "muted" }, activeOnly, " 유효한 어르신만"), count,
      h("span", { style: "flex:1" }),
      h("button", { onclick: () => viewRegister() }, "＋ 새 수급자 등록"), h("button", { onclick: () => viewUnmatched() }, "미연결 서류 연결"),
      h("button", { onclick: () => viewOfflineNew() }, "인터넷 없이 새 어르신 작성"), h("button", { onclick: () => { recipientCache = null; overviewCache = null; void viewList(); } }, "새로고침")),
    h("table", {}, h("thead", {}, h("tr", {}, ...["수급자", "등급", "인정번호", "욕구사정 회차", "마지막 작성(도우미)", "마지막 욕구사정 서류", "욕구사정", "할 일"].map((t, i) => h("th", { class: i === 2 ? "c-ltc" : i === 4 ? "c-last" : i === 7 ? "c-todo" : i < 4 ? "nw" : "" }, t)))), body)
  );
  draw();
}

/* ── 2) 수급자 상세 ────────────────────────────────────────── */

async function viewDetail(id: string) {
  root.innerHTML = "";
  say("불러오는 중…");
  let d: any;
  try {
    d = await api.asDetail(id);
  } catch (e) {
    say((e as Error).message, "err");
    return;
  }
  say("");
  const r = d.recipient;
  const rows = (d.assessments as any[]).map((a) =>
    h("tr", {},
      h("td", {}, `${a.round_no}회차`), h("td", {}, a.assessed_at ?? ""), h("td", {}, a.status === "completed" ? h("span", { class: "chip" }, "완료") : h("span", { class: "chip amber" }, "임시저장")),
      h("td", {}, h("button", { onclick: () => openEditor(id, a.id) }, a.status === "completed" ? "열기·수정" : "이어서 쓰기"),
        a.status === "completed" ? [" ", ...(["docx", "pdf", "hwp"] as const).map((f) => h("button", { class: "small", onclick: () => doExport(a.id, f) }, f === "docx" ? "워드" : f === "pdf" ? "PDF" : "한글"))] : null))
  );
  const risk = (d.risks as any[]).flatMap((x) => {
    const ra = x.risk_assessments ?? {};
    return [["낙상", ra.fall], ["욕창", ra.pressureUlcer]].filter(([, v]) => v).map(([k, v]: any) => h("tr", {}, h("td", {}, k), h("td", {}, `${v.total}점`), h("td", {}, v.level ?? ""), h("td", {}, v.date ?? ""), h("td", { class: "muted" }, x.filename)));
  });
  root.append(
    h("div", { class: "asbar" }, h("button", { onclick: () => care.viewHub(id) }, "← 어르신 화면"), h("h2", {}, `${r.name} 어르신 · 욕구사정`),
      h("span", { class: "muted" }, [r.ltc_grade, r.ltc_number, r.birth_date].filter(Boolean).join(" · ")), h("span", { style: "flex:1" }),
      h("button", { class: "primary", onclick: () => openEditor(id, null) }, "새 욕구사정 작성")),
    h("h3", {}, "이 도우미로 작성한 욕구사정"),
    rows.length ? h("table", {}, h("thead", {}, h("tr", {}, ...["회차", "작성일", "상태", ""].map((t) => h("th", {}, t)))), h("tbody", {}, ...rows)) : h("p", { class: "muted" }, "아직 작성한 기록이 없습니다. 「새 욕구사정 작성」을 누르면 보관 서류에서 읽어 낸 내용을 시작값으로 불러옵니다."),
    h("h3", {}, "낙상·욕창 위험도"), risk.length ? h("table", {}, h("thead", {}, h("tr", {}, ...["구분", "점수", "수준", "날짜", "서류"].map((t) => h("th", {}, t)))), h("tbody", {}, ...risk)) : h("p", { class: "muted" }, "읽어 낸 위험도 기록이 없습니다."),
    h("h3", {}, `보관 서류 (${(d.documents as any[]).length}건)`),
    (d.documents as any[]).length ? h("table", {}, h("thead", {}, h("tr", {}, ...["파일", "종류", "작성일"].map((t) => h("th", {}, t)))), h("tbody", {}, ...(d.documents as any[]).map((x) => h("tr", {}, h("td", {}, x.filename), h("td", {}, (x.doc_types ?? []).join("·")), h("td", {}, x.document_date ?? ""))))) : h("p", { class: "muted" }, "연결된 서류가 없습니다.")
  );
}

async function doExport(id: string, fmt: "docx" | "pdf" | "hwp") {
  say("내보내는 중…");
  try {
    const file = await api.asExport(id, fmt);
    say("저장했습니다: " + file, "ok");
  } catch (e) {
    say((e as Error).message, "err");
  }
}

/* ── 3) 작성 화면 ──────────────────────────────────────────── */


/* ── 복사 아이콘 ───────────────────────────────────────────── */

const COPY_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
const CHECK_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 클립보드 권한이 막힌 경우를 위한 예비 방법
    const t = document.createElement("textarea");
    t.value = text;
    t.style.position = "fixed";
    t.style.opacity = "0";
    document.body.append(t);
    t.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    t.remove();
    return ok;
  }
}

/** 글이 적히는 곳 옆에 두는 복사 아이콘. 누르면 그 순간의 글을 복사합니다(비어 있으면 알려 줍니다). */
function copyBtn(getText: () => string, title = "복사"): HTMLElement {
  const b = h("button", { type: "button", class: "copy-ico", title, "aria-label": title }) as HTMLButtonElement;
  b.innerHTML = COPY_SVG;
  b.onclick = async (e) => {
    e.preventDefault();
    const text = getText().trim();
    if (!text) { say("복사할 글이 아직 없습니다.", ""); return; }
    const ok = await copyText(text);
    b.classList.toggle("done", ok);
    b.innerHTML = ok ? CHECK_SVG : COPY_SVG;
    b.title = ok ? "복사했습니다" : "복사하지 못했습니다";
    if (ok) say(`복사했습니다 (${text.length}자)`, "ok");
    setTimeout(() => { b.classList.remove("done"); b.innerHTML = COPY_SVG; b.title = title; }, 1400);
  };
  return b;
}


const PASTE_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h6a1 1 0 0 1 1 1v1H8V5a1 1 0 0 1 1-1z"/><path d="M8 6H7a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-1"/><path d="M9 14l3 3 3-3M12 17v-6" /></svg>';
const REWRITE_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';

/** 붙여넣기 아이콘: 클립보드의 글을 커서 자리에 넣습니다(선택한 글이 있으면 그것을 바꿉니다). */
function pasteBtn(ta: HTMLTextAreaElement, onChanged: () => void, title = "붙여넣기"): HTMLElement {
  const b = h("button", { type: "button", class: "copy-ico", title, "aria-label": title }) as HTMLButtonElement;
  b.innerHTML = PASTE_SVG;
  b.onclick = async (e) => {
    e.preventDefault();
    let clip = "";
    try { clip = await navigator.clipboard.readText(); } catch { clip = ""; }
    if (!clip) { say("붙여넣을 글이 없거나 클립보드를 읽지 못했습니다. 입력칸을 눌러 Ctrl+V 로 붙여넣어 주십시오.", "err"); ta.focus(); return; }
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, start) + clip + ta.value.slice(end);
    ta.selectionStart = ta.selectionEnd = start + clip.length;
    ta.focus();
    onChanged();
    say(`붙여넣었습니다 (${clip.length}자)`, "ok");
  };
  return b;
}

/** 이름표 줄: 이름 + (복사 아이콘) */
function labelRow(label: string, copy?: HTMLElement | null, extra?: Child): HTMLElement {
  return h("div", { class: "lbl" }, h("label", {}, label), extra, copy ?? null);
}

function renderInput(field: Field, value: any, onChange: (v: any) => void): HTMLElement {
  if (field.type === "text") return h("input", { type: "text", value: value ?? "", placeholder: field.placeholder ?? "", oninput: (e: any) => onChange(e.target.value) });
  if (field.type === "number") return h("input", { type: "number", value: value ?? "", oninput: (e: any) => onChange(e.target.value === "" ? undefined : Number(e.target.value)) });
  if (field.type === "textarea") {
    const t = h("textarea", { placeholder: field.placeholder ?? "", oninput: (e: any) => onChange(e.target.value) }) as HTMLTextAreaElement;
    t.value = value ?? "";
    return t;
  }
  const multi = field.type === "multiselect";
  const wrap = h("div", { class: "pills" });
  const draw = (cur: any) => {
    wrap.innerHTML = "";
    for (const opt of field.options ?? []) {
      const on = multi ? Array.isArray(cur) && cur.includes(opt) : cur === opt;
      wrap.append(h("button", { type: "button", class: "pill" + (on ? " on" : ""), onclick: () => {
        let next: any;
        if (multi) { const a = Array.isArray(cur) ? cur : []; next = a.includes(opt) ? a.filter((x: string) => x !== opt) : [...a, opt]; }
        else next = cur === opt ? undefined : opt;
        cur = next; onChange(next); draw(next);
      } }, opt));
    }
  };
  draw(value);
  return wrap;
}

async function openEditor(recipientId: string, assessmentId: string | null) {
  root.innerHTML = "";
  say("불러오는 중…");
  // 인터넷이 없거나 아직 서버에 없는 어르신(인터넷 없이 새로 쓰는 경우)이면 서버 자료 없이도 쓸 수 있습니다.
  const locals = LS.get<Record<string, RecipientForm>>("as_local_recipients", {});
  let recipient: any;
  let existing: any = null;
  let seed: any = null;
  let offlineMode = false;
  if (isLocalId(recipientId)) {
    const lf = locals[recipientId];
    recipient = { id: recipientId, name: lf?.name ?? "새 어르신", ltc_grade: lf?.ltc_grade ?? "" };
    seed = { responses: {}, previousRoundNo: undefined, priorDocument: null };
    offlineMode = true;
  } else {
    try {
      const d = await api.asDetail(recipientId);
      recipient = d.recipient;
      if (assessmentId) existing = await api.asGet(assessmentId);
      else seed = await api.asSeed(recipientId);
      LS.set("as_seed_" + recipientId, { recipient, existing, seed });
    } catch (e) {
      const cache = LS.get<any>("as_seed_" + recipientId, null);
      const row = (recipientCache ?? LS.get<RecipientRow[]>("as_recipients_cache", [])).find((r) => r.id === recipientId);
      if (!looksOffline(e) && !cache && !row) { say((e as Error).message, "err"); return; }
      offlineMode = true;
      recipient = cache?.recipient ?? { id: recipientId, name: row?.name ?? "어르신", ltc_grade: row?.ltc_grade ?? "" };
      existing = cache?.existing && assessmentId ? cache.existing : null;
      seed = cache?.seed ?? { responses: {}, previousRoundNo: undefined, priorDocument: null };
      offlineNow = true;
      drawQueueChip();
    }
  }
  say(offlineMode ? "인터넷 없이 작성 중입니다. 저장하면 이 컴퓨터에 보관했다가 연결되면 자동으로 보냅니다. 총평·판단근거는 규칙기반 초안으로 만들어집니다(AI는 연결이 있을 때만)." : "");

  const formVersion: string = existing?.form_version || CURRENT_FORM_VERSION;
  const sections = getSections(formVersion);
  const draftKey = `as_draft_${recipientId}_${assessmentId ?? "new"}`;
  let responses: Responses = { ...(existing?.responses ?? seed?.responses ?? {}) };
  let assessedAt: string = existing?.assessed_at ?? today();
  let draftSummary: string = existing?.draft_summary ?? "";
  let aiSummary: string = existing?.ai_summary ?? "";
  let finalSummary: string = existing?.final_summary ?? "";
  let restored = "";
  try {
    const raw = localStorage.getItem(draftKey);
    if (raw) {
      const s = JSON.parse(raw);
      responses = s.responses ?? responses; assessedAt = s.assessedAt || assessedAt; draftSummary = s.draftSummary ?? draftSummary; aiSummary = s.aiSummary ?? aiSummary; finalSummary = s.finalSummary ?? finalSummary;
      restored = s.savedAt ?? "";
    }
  } catch { /* 저장소를 못 읽어도 작성은 됩니다 */ }
  const notesBackup: Record<string, string> = {};
  let worklogRefs: { section: string; body: string; yearMonth: string | null; notable: boolean }[] = [];
  let referenced = 0;

  const persist = () => {
    try { localStorage.setItem(draftKey, JSON.stringify({ responses, assessedAt, draftSummary, aiSummary, finalSummary, savedAt: new Date().toISOString() })); } catch { /* 무시 */ }
  };
  const compliance = h("div", { class: "box" });
  const refreshCompliance = () => {
    const issues = checkCompliance({ responses, finalSummary, assessedAt });
    const s = summarizeCompliance(issues);
    compliance.innerHTML = "";
    compliance.append(
      h("h4", {}, "공단 평가기준 점검 ", s.passed ? h("span", { class: "chip" }, "충족") : h("span", { class: "chip red" }, `미충족 ${s.blocking}건${s.warnings ? ` · 확인 ${s.warnings}건` : ""}`)),
      s.passed ? h("p", { class: "muted" }, "세부내용 8개 항목의 판단근거와 총평이 모두 작성되었습니다.")
        : h("div", {}, h("p", { class: "muted" }, "체크만 하고 판단근거가 없으면 평가에서 인정되지 않습니다. 아래 항목을 채운 뒤 완료 처리하십시오."),
          h("ul", { class: "issues" }, ...issues.map((i) => h("li", { class: i.severity }, h("b", {}, i.item + " "), i.message))))
    );
  };

  // 서류 연결 점검: 위험도평가·급여제공계획서와 이 욕구사정이 서로 맞는지(복약 등) 대조합니다. 판정은 코드가 합니다.
  const flowBox = h("div", { class: "box" });
  const SEV: Record<string, string> = { mismatch: "불일치", doc: "서류 오류", omission: "반영 누락", unknown: "확인 불가" };
  const runFlow = async (): Promise<{ mismatch: number } | null> => {
    flowBox.innerHTML = "";
    flowBox.append(h("h4", {}, "서류 연결 점검 (위험도평가·급여제공계획과 대조)"));
    if (isLocalId(recipientId)) { flowBox.append(h("p", { class: "muted" }, "아직 서버에 없는 어르신이라 점검할 수 없습니다. 연결된 뒤 다시 눌러 주세요.")); return null; }
    flowBox.append(h("p", { class: "muted" }, "점검하는 중…"));
    try {
      const r = await api.flowCheckOne(recipientId, responses);
      flowBox.innerHTML = "";
      const bad = r.findings.filter((f: any) => f.severity === "mismatch" || f.severity === "doc").length;
      flowBox.append(
        h("h4", {}, "서류 연결 점검 (위험도평가·급여제공계획과 대조) ", bad ? h("span", { class: "chip red" }, `불일치 ${bad}건`) : r.findings.length ? h("span", { class: "chip" }, `확인 ${r.findings.length}건`) : h("span", { class: "chip" }, "이상 없음")),
        h("p", { class: "muted" }, "대조한 서류: " + (r.used.length ? r.used.join(" · ") : "없음(대조할 서류가 없습니다)")),
        r.findings.length
          ? h("ul", { class: "issues" }, ...r.findings.map((f: any) => h("li", { class: f.severity === "mismatch" || f.severity === "doc" ? "blocking" : "warning" },
              h("b", {}, `[${SEV[f.severity] ?? f.severity}] `), f.title, h("br"), h("span", { class: "muted" }, f.detail), h("br"), h("span", {}, "→ " + f.fix))))
          : h("p", { class: "muted" }, "복약·낙상·욕창·인지·배설이 위험도평가·계획서와 어긋나는 곳을 찾지 못했습니다. (읽을 수 없는 항목은 위에 「확인 불가」로 표시됩니다.)"),
        h("button", { class: "ghost", onclick: () => void runFlow() }, "다시 점검"));
      return { mismatch: bad };
    } catch (e) {
      flowBox.innerHTML = "";
      flowBox.append(h("h4", {}, "서류 연결 점검"), h("p", { class: "muted" }, "점검하지 못했습니다: " + (e as Error).message), h("button", { class: "ghost", onclick: () => void runFlow() }, "다시 시도"));
      return null;
    }
  };
  flowBox.append(h("h4", {}, "서류 연결 점검 (위험도평가·급여제공계획과 대조)"),
    h("p", { class: "muted" }, "복약·낙상·욕창·인지 같은 내용이 위험도평가·급여제공계획과 서로 맞는지 확인합니다. 평가에서는 서로 어긋나면 두 서류 모두 감점됩니다."),
    h("button", { class: "ghost", onclick: () => void runFlow() }, "연결 점검 실행"));

  const worklogBox = h("div");
  const drawWorklog = () => {
    worklogBox.innerHTML = "";
    if (!worklogRefs.length) return;
    worklogBox.append(h("div", { class: "box" }, h("h4", {}, `업무수행일지 참조 (${worklogRefs.length}건)`),
      h("ul", { class: "wl" }, ...worklogRefs.map((w) => h("li", { class: w.notable ? "hot" : "" }, h("b", {}, `[${w.yearMonth ?? "날짜 미상"}·${w.section}] `), w.body, " ", copyBtn(() => w.body, "이 일지 글 복사"))))));
  };
  if (!isLocalId(recipientId)) void api.asWorklogRefs(recipientId).then((r: any[]) => { worklogRefs = r; drawWorklog(); }).catch(() => {});

  const form = h("div");
  const navChips: { code: string; chip: HTMLElement; opinionCodes: string[] }[] = [];
  const detailsList: HTMLDetailsElement[] = [];
  const opinionFilled = (codes: string[]) => codes.length > 0 && codes.every((c) => typeof responses[c] === "string" && (responses[c] as string).trim().length > 0);
  const refreshNav = () => {
    let n = 0;
    for (const c of navChips) {
      const ok = opinionFilled(c.opinionCodes);
      if (ok) n++;
      c.chip.classList.toggle("done", ok);
      c.chip.querySelector(".mk")!.textContent = ok ? "●" : "○";
    }
    const cnt = document.getElementById("asOpCount");
    if (cnt) cnt.textContent = `판단근거 ${n}/${navChips.length}`;
    for (const sec of sections) {
      const st = document.getElementById("asst_" + sec.code);
      const codes = sec.fields.filter((f) => f.code.endsWith("_opinion")).map((f) => f.code);
      if (st && codes.length) { const ok = opinionFilled(codes); st.textContent = ok ? "판단근거 작성됨" : "판단근거 미작성"; st.className = "chip " + (ok ? "" : "red"); }
    }
  };
  for (const section of sections) {
    const opinionFields = section.fields.filter((f) => f.code.endsWith("_opinion"));
    const otherFields = section.fields.filter((f) => !f.code.endsWith("_opinion"));
    const card = h("div", { class: "card sec", id: "asec_" + section.code });
    card.append(h("div", { class: "sechead" }, h("h3", {}, section.title),
      opinionFields.length ? h("span", { id: "asst_" + section.code, class: "chip red" }, "판단근거 미작성") : null));
    if (section.note) card.append(h("p", { class: "muted" }, section.note));

    // 1) 의견 및 판단근거 — 가장 크게, 맨 위에
    for (const field of opinionFields) {
      const holder = h("div", { class: "field opinion" });
      const ta = h("textarea", { class: "op-area", placeholder: "이 항목의 의견 및 판단근거를 적으십시오. 방문 때 보신 것을 짧게 적고 「판단근거 작성」을 누르면 오샘 서술형식으로 풀어 씁니다.", oninput: (e: any) => { responses[field.code] = e.target.value; persist(); refreshCompliance(); refreshNav(); } }) as HTMLTextAreaElement;
      ta.value = typeof responses[field.code] === "string" ? (responses[field.code] as string) : "";
      holder.append(ta);
      const btn = h("button", { type: "button", class: "primary small" }, "🪄 판단근거 작성 (오샘 서술형식)") as HTMLButtonElement;
      const undo = h("button", { type: "button", class: "small", style: "display:none" }, "↩ 이전 글로 되돌리기") as HTMLButtonElement;
      const applyText = (next: string) => {
        const prevText = typeof responses[field.code] === "string" ? (responses[field.code] as string).trim() : "";
        if (prevText) { notesBackup[field.code] = prevText; undo.style.display = ""; }
        responses[field.code] = next;
        ta.value = next;
        persist(); refreshCompliance(); refreshNav();
      };

      // 문구 재작성: 같은 사실을 다른 표현으로 다시 씁니다. 결과를 미리 보여 주고, 마음에 들 때만 바꿉니다.
      const rewriteBox = h("div", { class: "rewrite", style: "display:none" });
      const previousResults: string[] = [];
      const rewrite = async () => {
        const text = ta.value.trim();
        if (text.length < 10) { say("다시 쓸 글이 너무 짧습니다. 판단근거를 조금 더 적은 뒤 눌러 주십시오.", "err"); return; }
        rewriteBtn.setAttribute("disabled", "");
        rewriteBox.style.display = "";
        rewriteBox.innerHTML = "";
        rewriteBox.append(h("p", { class: "muted" }, "문구를 다시 쓰는 중…"));
        try {
          const res = await api.asRewrite({ text, sectionTitle: section.title, recipientName: recipient.name, previous: previousResults.slice(-3) });
          previousResults.push(res.text);
          rewriteBox.innerHTML = "";
          rewriteBox.append(
            h("div", { class: "lbl" }, h("b", {}, "재작성 결과 (사실은 그대로, 표현만 바꿈)"), copyBtn(() => res.text, "재작성 결과 복사")),
            h("p", { class: "rw-text" }, res.text),
            h("div", { class: "assist" },
              h("button", { type: "button", class: "primary small", onclick: () => { applyText(res.text); rewriteBox.style.display = "none"; say("재작성한 문구로 바꿨습니다. 마음에 안 들면 「이전 글로 되돌리기」를 누르십시오.", "ok"); } }, "이 문구로 바꾸기"),
              h("button", { type: "button", class: "small", onclick: () => void rewrite() }, "다시 재작성"),
              h("button", { type: "button", class: "small", onclick: () => { rewriteBox.style.display = "none"; } }, "닫기")),
            h("p", { class: "muted" }, "AI가 쓴 글입니다. 어르신의 실제 상태와 맞는지 확인한 뒤 바꾸십시오."));
        } catch (e) {
          rewriteBox.style.display = "none";
          say("문구를 다시 쓰지 못했습니다: " + (e as Error).message, "err");
        }
        rewriteBtn.removeAttribute("disabled");
      };
      const rewriteBtn = h("button", { type: "button", class: "copy-ico wide", title: "문구 재작성 — 같은 사실을 다른 표현으로 다시 씁니다", onclick: () => void rewrite() }) as HTMLButtonElement;
      rewriteBtn.innerHTML = REWRITE_SVG + '<span>문구 재작성</span>';

      // 이름표 줄: 이름 | 복사 · 붙여넣기 · 문구 재작성
      holder.insertBefore(h("div", { class: "lbl" }, h("label", {}, field.label || "의견 및 판단근거"),
        copyBtn(() => ta.value, `${section.title} 판단근거 복사`),
        pasteBtn(ta, () => { responses[field.code] = ta.value; persist(); refreshCompliance(); refreshNav(); }, `${section.title} 붙여넣기`),
        rewriteBtn), ta);
      holder.insertBefore(rewriteBox, ta.nextSibling);

      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = "작성 중…";
        try {
          const res = await api.asOpinion({ responses, recipientName: recipient.name, recipientId, sectionCode: section.code, formVersion });
          applyText(res.opinion);
        } catch (e) { say("판단근거를 만들지 못했습니다: " + (e as Error).message, "err"); }
        btn.disabled = false; btn.textContent = "🪄 판단근거 작성 (오샘 서술형식)";
      };
      undo.onclick = () => {
        const saved = notesBackup[field.code]; if (saved === undefined) return;
        responses[field.code] = saved; ta.value = saved;
        delete notesBackup[field.code]; undo.style.display = "none"; persist(); refreshCompliance(); refreshNav();
      };
      holder.append(h("div", { class: "assist" }, btn, undo));
      card.append(holder);
    }

    // 2) 문항(체크 항목) — 접어 두고, 필요할 때 펼칩니다
    if (otherFields.length) {
      const det = h("details", { class: "qs", ...(opinionFields.length ? {} : { open: true }) }) as HTMLDetailsElement;
      det.append(h("summary", {}, `문항 보기 · 체크 항목 ${otherFields.length}개 (판단근거의 바탕이 되는 응답)`));
      otherFields.forEach((field, i) => {
        const prev = i > 0 ? otherFields[i - 1].group : undefined;
        if (field.group && field.group !== prev) det.append(h("div", { class: "group" }, field.group));
        const isText = field.type === "text" || field.type === "textarea" || field.type === "number";
        const holder = h("div", { class: "field" });
        const input = renderInput(field, responses[field.code], (v) => { responses[field.code] = v; persist(); refreshCompliance(); });
        const copy = isText ? copyBtn(() => String(responses[field.code] ?? ""), `${field.label} 복사`) : null;
        holder.append(labelRow(field.label + (field.suffix ? ` (${field.suffix})` : ""), copy), input);
        det.append(holder);
      });
      detailsList.push(det);
      card.append(det);
    }
    form.append(card);
    if (opinionFields.length) {
      const chip = h("button", { type: "button", class: "navchip", onclick: () => card.scrollIntoView({ behavior: "smooth", block: "start" }) }, h("span", { class: "mk" }, "○"), " " + section.title.replace(/^\d+\.\s*/, ""));
      navChips.push({ code: section.code, chip, opinionCodes: opinionFields.map((f) => f.code) });
    }
  }
  const navBar = h("div", { class: "navbar" },
    h("div", { class: "navrow" }, h("b", { id: "asOpCount" }, ""),
      h("button", { type: "button", class: "small", onclick: () => { const open = detailsList.some((d) => !d.open); detailsList.forEach((d) => { d.open = open; }); } }, "문항 모두 펼치기/접기"),
      h("button", { type: "button", class: "small", onclick: async () => {
        const parts: string[] = [];
        for (const sec of sections) for (const f of sec.fields.filter((x) => x.code.endsWith("_opinion"))) {
          const t = typeof responses[f.code] === "string" ? (responses[f.code] as string).trim() : "";
          if (t) parts.push(`[${sec.title}]\n${t}`);
        }
        if (finalSummary.trim()) parts.push(`[10. 종합의견 (총평)]\n${finalSummary.trim()}`);
        if (!parts.length) { say("복사할 판단근거가 아직 없습니다.", ""); return; }
        say((await copyText(parts.join("\n\n"))) ? `판단근거 ${parts.length}건을 모두 복사했습니다.` : "복사하지 못했습니다.", "ok");
      } }, "판단근거 전체 복사")),
    h("div", { class: "navchips" }, ...navChips.map((c) => c.chip)));

  // 총평
  const finalArea = h("textarea", { class: "big", placeholder: "총평 생성 버튼을 누르면 초안이 채워집니다. 자유롭게 수정하세요.", oninput: (e: any) => { finalSummary = e.target.value; persist(); refreshCompliance(); } }) as HTMLTextAreaElement;
  finalArea.value = finalSummary;
  const draftBox = h("div"), aiBox = h("div"), refNote = h("div", { class: "muted" });
  const drawSummaries = () => {
    draftBox.innerHTML = ""; aiBox.innerHTML = "";
    if (draftSummary) draftBox.append(h("div", { class: "box" }, h("div", { class: "lbl" }, h("h4", {}, "규칙기반 초안 (오샘 서술형식)"), copyBtn(() => draftSummary, "초안 복사")), h("p", {}, draftSummary)));
    if (aiSummary) aiBox.append(h("div", { class: "box" }, h("div", { class: "lbl" }, h("h4", {}, "AI 보완본"), copyBtn(() => aiSummary, "AI 보완본 복사")), h("p", {}, aiSummary)));
    refNote.textContent = referenced ? `이 어르신의 지난 기록 ${referenced}건을 함께 참고했습니다.` : "";
  };
  const genBtn = h("button", { class: "primary", type: "button" }, "🪄 총평 생성 (오샘 서술형식)") as HTMLButtonElement;
  genBtn.onclick = async () => {
    genBtn.disabled = true; genBtn.textContent = "생성 중…";
    try {
      const res = await api.asSummary({ responses, recipientName: recipient.name, recipientId, formVersion });
      draftSummary = res.draftSummary; aiSummary = res.aiSummary; finalSummary = res.aiSummary; finalArea.value = finalSummary;
      referenced = res.referencedPastRecords ?? 0; worklogRefs = res.worklogRefs ?? worklogRefs;
      if (res.offline) say("인터넷 연결이 없어 AI 보완 없이 규칙기반 초안으로 만들었습니다. 연결된 뒤 다시 생성하면 AI 보완본이 붙습니다.", "");
      drawSummaries(); drawWorklog(); persist(); refreshCompliance();
    } catch (e) { say("총평을 만들지 못했습니다: " + (e as Error).message, "err"); }
    genBtn.disabled = false; genBtn.textContent = "🪄 총평 생성 (오샘 서술형식)";
  };

  const save = async (status: "draft" | "completed") => {
    if (!authorId) { say("위쪽에서 작성자를 먼저 고르십시오.", "err"); return; }
    if (status === "completed") {
      const s = summarizeCompliance(checkCompliance({ responses, finalSummary, assessedAt }));
      if (s.blocking > 0 && !confirm(`공단 평가기준 미충족 ${s.blocking}건이 남아 있습니다. 그래도 완료로 저장할까요?`)) return;
      const flow = await runFlow();
      if (flow && flow.mismatch > 0 && !confirm(`위험도평가·계획서와 어긋나는 곳이 ${flow.mismatch}건 있습니다(아래 「서류 연결 점검」 참고). 그래도 완료로 저장할까요?`)) return;
    }
    say("저장하는 중…");
    const payload = { assessedAt, responses, draftSummary: draftSummary || null, aiSummary: aiSummary || null, finalSummary: finalSummary || null, status, authorId, recipientId };
    const queueIt = (why: string) => {
      const q = readQueue();
      q.push({ qid: `q${Date.now()}`, assessmentId, recipientId, recipientName: recipient.name, recipientForm: isLocalId(recipientId) ? LS.get<Record<string, RecipientForm>>("as_local_recipients", {})[recipientId] ?? null : null, payload, queuedAt: new Date().toISOString(), lastError: why });
      writeQueue(q);
      try { localStorage.removeItem(draftKey); } catch { /* 무시 */ }
      offlineNow = true;
      drawQueueChip();
      say("연결되지 않아 이 컴퓨터에 보관했습니다. 인터넷이 연결되면 자동으로 보냅니다(위쪽에 대기 건수가 보입니다).", "ok");
      void viewList();
    };
    if (isLocalId(recipientId) || (offlineMode && !navigator.onLine)) { queueIt("연결 없음"); return; }
    try {
      const saved = await api.asSave({ id: assessmentId, recipientId, authorId, assessedAt, responses, draftSummary: draftSummary || null, aiSummary: aiSummary || null, finalSummary: finalSummary || null, status });
      try { localStorage.removeItem(draftKey); } catch { /* 무시 */ }
      recipientCache = null;
      await viewDetail(recipientId);
      say(`${saved.round_no}회차를 ${status === "completed" ? "완료로" : "임시"} 저장했습니다.`, "ok");
    } catch (e) {
      // 연결 문제면 잃지 않도록 대기열에 넣고, 그 밖의 오류(서버가 거절)는 알립니다.
      if (looksOffline(e)) queueIt((e as Error).message);
      else say((e as Error).message + " (작성 내용은 이 컴퓨터에 남아 있습니다)", "err");
    }
  };

  root.append(h("div", {},
    h("div", { class: "asbar" }, h("button", { onclick: () => viewDetail(recipientId) }, "← 수급자 상세"), h("h2", {}, `${recipient.name} 어르신 욕구조사기록지 · ${existing ? `${existing.round_no}회차` : "신규 작성"}`)),
    !existing && seed?.previousRoundNo !== undefined ? h("div", { class: "box note" }, h("b", {}, `${seed.previousRoundNo}회차 응답을 불러왔습니다.`), " 변경된 부분만 수정한 뒤 「총평 생성」으로 이번 회차 총평을 새로 만드십시오.") : null,
    !existing && seed?.priorDocument ? h("div", { class: "box note" }, h("b", {}, "과거 서류에서 불러온 내용입니다. "), `${seed.priorDocument.filename}${seed.priorDocument.date ? " · " + seed.priorDocument.date : ""}`, h("br"), "자동으로 읽어 채운 추정값이라 틀리거나 빠진 항목이 있을 수 있습니다. 현재 상태와 대조해 확인·수정한 뒤 저장하십시오.") : null,
    restored ? h("div", { class: "box note" }, `작성 중이던 내용을 이 컴퓨터에서 되살렸습니다 (${new Date(restored).toLocaleString("ko-KR")}).`) : null,
    h("div", { class: "card" }, h("div", { class: "field" }, h("label", {}, "작성(방문사정)일"), h("input", { type: "date", value: assessedAt, style: "max-width:220px", oninput: (e: any) => { assessedAt = e.target.value; persist(); refreshCompliance(); } }))),
    navBar,
    form,
    h("div", { class: "card" }, h("h3", {}, "10. 종합의견 (총평)"), genBtn, refNote, draftBox, aiBox,
      h("div", { class: "field" }, labelRow("최종 총평 (직접 검토·수정 후 저장하세요)", copyBtn(() => finalArea.value, "총평 복사")), finalArea), worklogBox, compliance, flowBox,
      h("div", { class: "actions" }, h("button", { onclick: () => save("draft") }, "임시저장"), h("button", { class: "primary", onclick: () => save("completed") }, "완료로 저장")))
  ));
  drawSummaries(); refreshCompliance(); refreshNav();
}

/* ── 시작 ──────────────────────────────────────────────────── */


/* ── 새 수급자 등록 ────────────────────────────────────────── */

const FORM_FIELDS: [keyof RecipientForm, string, string][] = [
  ["name", "성함 (필수)", "text"], ["birth_date", "생년월일", "date"], ["ltc_grade", "장기요양등급 (예: 3등급)", "text"], ["ltc_number", "장기요양인정번호", "text"],
  ["address", "주소", "text"], ["guardian_name", "보호자 성함", "text"], ["guardian_phone", "보호자 연락처", "text"], ["memo", "메모", "text"],
];
const emptyForm = (): RecipientForm => ({ name: "", birth_date: "", gender: "", ltc_grade: "", ltc_number: "", address: "", guardian_name: "", guardian_phone: "", memo: "" });

function recipientFormCard(f: RecipientForm, onChange?: () => void): HTMLElement {
  const card = h("div", { class: "card" });
  for (const [k, label, type] of FORM_FIELDS) {
    card.append(h("div", { class: "field" }, h("label", {}, label), h("input", { type, value: f[k], oninput: (e: any) => { f[k] = e.target.value; onChange?.(); } })));
  }
  const gender = h("div", { class: "pills" });
  const drawG = () => {
    gender.innerHTML = "";
    for (const [v, t] of [["M", "남"], ["F", "여"]] as const) gender.append(h("button", { type: "button", class: "pill" + (f.gender === v ? " on" : ""), onclick: () => { f.gender = f.gender === v ? "" : v; drawG(); onChange?.(); } }, t));
  };
  drawG();
  card.append(h("div", { class: "field" }, h("label", {}, "성별"), gender));
  return card;
}

async function viewRegister(prefill?: Partial<RecipientForm>, afterCreate?: (rec: any) => Promise<void>) {
  root.innerHTML = "";
  say("");
  const f = { ...emptyForm(), ...prefill };
  const btn = h("button", { class: "primary", onclick: async () => {
    if (!f.name.trim()) { say("성함은 꼭 적어 주십시오.", "err"); return; }
    btn.setAttribute("disabled", "");
    say("등록하는 중…");
    try {
      const rec = await api.asCreateRecipient(f);
      recipientCache = null;
      say(`${rec.name} 어르신을 등록했습니다.`, "ok");
      if (afterCreate) await afterCreate(rec);
      else await viewDetail(rec.id);
    } catch (e) {
      say((e as Error).message, "err");
      btn.removeAttribute("disabled");
    }
  } }, "등록");
  root.append(h("div", { class: "asbar" }, h("button", { onclick: () => viewList() }, "← 목록"), h("h2", {}, "새 수급자 등록")),
    recipientFormCard(f), h("div", { class: "actions" }, btn));
}

/* ── 인터넷 없이 새 어르신 작성 ─────────────────────────────── */

function viewOfflineNew() {
  root.innerHTML = "";
  say("");
  const f = { ...emptyForm(), ...LS.get<Partial<RecipientForm>>("as_offline_form", {}) };
  root.append(
    h("div", { class: "asbar" }, h("button", { onclick: () => viewList() }, "← 목록"), h("h2", {}, "인터넷 없이 새 어르신 욕구사정 작성")),
    h("div", { class: "box note" }, "처음 뵙는 어르신을 연결 없이도 처음부터 끝까지 쓸 수 있습니다. 저장하면 이 컴퓨터에 보관했다가 인터넷이 연결되면 어르신 등록과 욕구사정을 순서대로 자동으로 보냅니다. 같은 인정번호의 어르신이 이미 있으면 그 어르신에게 붙입니다."),
    recipientFormCard(f, () => LS.set("as_offline_form", f)),
    h("div", { class: "actions" }, h("button", { class: "primary", onclick: () => {
      if (!f.name.trim()) { say("성함은 꼭 적어 주십시오.", "err"); return; }
      const id = newLocalId();
      const locals = LS.get<Record<string, RecipientForm>>("as_local_recipients", {});
      locals[id] = { ...f };
      LS.set("as_local_recipients", locals);
      LS.set("as_offline_form", emptyForm());
      void openEditor(id, null);
    } }, "욕구사정 작성으로"))
  );
}

/* ── 미연결 서류 연결 ──────────────────────────────────────── */

async function viewUnmatched() {
  root.innerHTML = "";
  say("미연결 서류를 불러오는 중…");
  let docs: any[];
  try {
    docs = await api.asUnmatched();
    if (!recipientCache) recipientCache = await api.asRecipients();
  } catch (e) { say("불러오지 못했습니다: " + (e as Error).message, "err"); return; }
  say("");
  const recips = recipientCache!;
  const byName = new Map<string, RecipientRow[]>();
  for (const r of recips) (byName.get(r.name) ?? byName.set(r.name, []).get(r.name)!).push(r);
  const picked: Record<string, string> = {};
  const body = h("tbody");
  const filter = h("input", { type: "search", placeholder: "이름·파일명 찾기" }) as HTMLInputElement;
  const count = h("span", { class: "muted" });
  const draw = () => {
    body.innerHTML = "";
    const needle = filter.value.replace(/\s/g, "");
    let n = 0;
    for (const d of docs) {
      if (needle && !((d.extracted_name ?? "").includes(needle) || d.filename.includes(needle))) continue;
      n++;
      const same = byName.get(d.extracted_name ?? "") ?? [];
      if (picked[d.id] === undefined) picked[d.id] = same.length === 1 ? same[0].id : "";
      const sel = h("select", { onchange: (e: any) => { picked[d.id] = e.target.value; } }, h("option", { value: "" }, "수급자 선택…"),
        ...recips.map((r) => h("option", { value: r.id, ...(picked[d.id] === r.id ? { selected: true } : {}) }, `${r.name}${r.ltc_grade ? " · " + r.ltc_grade : ""}${r.ltc_number ? " · " + r.ltc_number : ""}`))) as HTMLSelectElement;
      const row = h("tr", {},
        h("td", {}, d.extracted_name ?? h("span", { class: "muted" }, "(이름 못 읽음)")), h("td", {}, [d.extracted_ltc_number, d.extracted_ltc_grade].filter(Boolean).join(" · ")),
        h("td", {}, (d.doc_types ?? []).join("·")), h("td", { class: "muted" }, d.filename), h("td", {}, sel),
        h("td", {}, h("button", { class: "small primary", onclick: async () => {
          if (!picked[d.id]) { say("수급자를 선택해 주십시오.", "err"); return; }
          try {
            const r = await api.asLinkDoc(d.id, picked[d.id]);
            docs = docs.filter((x) => x.id !== d.id);
            recipientCache = null;
            say(`연결했습니다${r.narratives ? ` (서술 ${r.narratives}개를 총평 참고 자료로 저장)` : ""}.`, "ok");
            draw();
          } catch (e) { say((e as Error).message, "err"); }
        } }, "연결"), " ",
          d.extracted_name ? h("button", { class: "small", title: "이 서류에서 읽은 이름·인정번호·등급으로 수급자를 새로 등록하고 연결합니다", onclick: async () => {
            if (!confirm(`${d.extracted_name} 어르신을 새 수급자로 등록하고 이 서류를 연결할까요?`)) return;
            try {
              const rec = await api.asCreateRecipient({ name: d.extracted_name, ltc_number: d.extracted_ltc_number, ltc_grade: d.extracted_ltc_grade });
              const r = await api.asLinkDoc(d.id, rec.id);
              docs = docs.filter((x) => x.id !== d.id);
              recipientCache = null;
              say(`${rec.name} 어르신을 등록하고 연결했습니다${r.narratives ? ` (서술 ${r.narratives}개 저장)` : ""}.`, "ok");
              draw();
            } catch (e) { say((e as Error).message, "err"); }
          } }, "새로 등록하고 연결") : null));
      body.append(row);
    }
    count.textContent = `${n}건`;
  };
  filter.oninput = draw;
  root.append(
    h("div", { class: "asbar" }, h("button", { onclick: () => viewList() }, "← 목록"), h("h2", {}, "미연결 서류 연결"), filter, count),
    h("div", { class: "box note" }, "인정번호가 없거나 수급자 표에 없어 자동으로 붙지 못한 서류입니다. 이름이 같은 수급자가 한 명뿐이면 미리 골라 둡니다. 동명이인이 있을 수 있으니 확인한 뒤 「연결」을 누르십시오."),
    h("table", {}, h("thead", {}, h("tr", {}, ...["이름", "인정번호·등급", "종류", "파일", "연결할 수급자", ""].map((t) => h("th", {}, t)))), body)
  );
  draw();
}

/* ── 사회복지사 업무(어르신 한 분 화면·일지 보조·모니터링·급여계획) ──
   목록에서 어르신을 누르면 네 가지(욕구사정·급여계획·업무일지·모니터링)가 한 화면에 나옵니다. */
const care = mountCare({
  h, say, api, root, copyBtn, pasteBtn, copyText, LS,
  authorId: () => authorId,
  authorName: () => authors.find((a) => a.id === authorId)?.name ?? "",
  viewList: () => { overviewCache = null; void viewList(); },
  viewAssessment: (id: string) => void viewDetail(id),
});

/* ── 오버레이로 열고 닫기 ─────────────────────────────────────
   별도 창이 아니라 도구 창 위에 덮어 띄웁니다. 닫아도 작성 중이던 화면은 그대로 남아, 다시 열면 이어서 쓸 수 있습니다. */
let overlayReady = false;
const overlayEl = document.getElementById("asOverlay");
async function openAssessmentOverlay(mode?: PickMode) {
  if (!overlayEl) return;
  overlayEl.classList.add("open");
  // 메뉴에서 들어온 방식을 기억합니다(작성 중이던 화면은 임시저장되어 있어 목록으로 돌아가도 남습니다).
  const modeChanged = (mode ?? null) !== pickMode;
  pickMode = mode ?? null;
  if (!overlayReady) {
    overlayReady = true;
    await loadAuthors();
    await viewList();
    void flushQueue();
  } else if (mode || modeChanged) {
    await viewList();
  }
}
function closeAssessmentOverlay() {
  overlayEl?.classList.remove("open");
}
document.getElementById("asClose")?.addEventListener("click", closeAssessmentOverlay);
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && overlayEl?.classList.contains("open")) closeAssessmentOverlay();
});
(window as unknown as Record<string, unknown>).openAssessmentOverlay = openAssessmentOverlay;
void flushQueue();
