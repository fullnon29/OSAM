// 「사회복지사 업무」 화면: 어르신 한 분 화면(허브) · 업무수행일지 보조 · 모니터링 · 급여계획.
// 욕구사정 도우미와 같은 오버레이 안에서 열립니다(assess-ui 가 도구 모음을 넘겨줍니다).
// 규칙(반기·기한·품질 점검·시간표 비교)은 care-rules 의 계산을 그대로 씁니다.

import {
  MON_DECISIONS, MON_OPTIONS, emptyForm, checkMonitoring, checkPlan, diffTime, applyChanges, changePhrase, dailyMinutes, iyongDiffText, monitoringReflectText,
  joinOpinion, overlap, halfOf, iyongVisit, compareWithIyong,
  type PlanChange, type TimeItem, type IyongLite, type MonForm,
} from "./care-rules";

type Child = Node | string | null | undefined | false | Child[];
export type Kit = {
  h: (tag: string, attrs?: Record<string, any>, ...kids: Child[]) => HTMLElement;
  say: (text: string, kind?: "" | "err" | "ok") => void;
  api: Record<string, (...a: any[]) => Promise<any>>;
  root: HTMLElement;
  copyBtn: (getText: () => string, title?: string) => HTMLElement;
  pasteBtn: (ta: HTMLTextAreaElement, onChanged: () => void, title?: string) => HTMLElement;
  copyText: (text: string) => Promise<boolean>;
  LS: { get<T>(k: string, d: T): T; set(k: string, v: unknown): void };
  authorId: () => string;
  /** 위쪽에서 고른 작성자의 이름 */
  authorName: () => string;
  viewList: () => void;
  /** 욕구사정 칸(지금까지의 수급자 상세 화면) */
  viewAssessment: (id: string) => void;
};

const REWRITE_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';
const HOLLOW = /특이\s*사항\s*(이\s*)?없|(전|지난)\s*(월|달|주)(과|와)\s*(같|동일)|이상\s*없음|기존과\s*동일/;
const mLabel = (m: string | null) => (m ? `${Number(m.slice(5, 7))}월` : "미상");
const GROUPS = ["신체활동지원", "인지관리지원", "정서지원", "일상생활지원", "환경관리", "개인활동지원", "인지활동지원"];

/** 빈 칸(null·false)과 중첩 배열을 건너뛰며 붙인다 */
function add(parent: HTMLElement, ...kids: Child[]): void {
  for (const k of kids.flat(3) as Child[]) {
    if (k === null || k === undefined || k === false) continue;
    parent.append(k as Node | string);
  }
}

export function mountCare(kit: Kit) {
  const { h, say, api, root, copyBtn, pasteBtn, copyText, LS } = kit;

  /** 연결 · 종합의견 점검 상자. getDraft 가 지금 쓰는 글(모니터링 또는 계획서)을 돌려줍니다. */
  const SEVL: Record<string, string> = { mismatch: "불일치", doc: "서류 오류", omission: "반영 누락", unknown: "확인 필요" };
  function linkPanel(recipientId: string, getDraft: () => Record<string, unknown>) {
    const box = h("div", { class: "box" });
    const run = async (): Promise<number> => {
      box.innerHTML = "";
      box.append(h("h4", {}, "연결 · 종합의견 점검"), h("p", { class: "muted" }, "점검하는 중…"));
      try {
        const r = await api.flowCheckLink(recipientId, getDraft());
        const bad = (r.findings as any[]).filter((f) => f.severity === "mismatch" || f.severity === "doc").length;
        box.innerHTML = "";
        box.append(
          h("h4", {}, "연결 · 종합의견 점검 ", bad ? h("span", { class: "chip red" }, `불일치 ${bad}건`) : r.findings.length ? h("span", { class: "chip amber" }, `확인 ${r.findings.length}건`) : h("span", { class: "chip" }, "이상 없음")),
          h("p", { class: "muted" }, "대조한 서류: " + (r.used.length ? (r.used as string[]).join(" · ") : "없음")),
          r.findings.length
            ? h("ul", { class: "issues" }, ...(r.findings as any[]).map((f) => h("li", { class: f.severity === "mismatch" || f.severity === "doc" ? "blocking" : "warning" },
                h("b", {}, `[${SEVL[f.severity] ?? f.severity}] `), f.title, h("br"), h("span", { class: "muted" }, f.detail), h("br"), "→ " + f.fix)))
            : h("p", { class: "muted" }, "결과평가 결정·30일 재작성·목표 표·종합의견 5요소에서 어긋난 곳을 찾지 못했습니다."),
          h("button", { class: "small", onclick: () => void run() }, "다시 점검"));
        return bad;
      } catch (e) {
        box.innerHTML = "";
        box.append(h("h4", {}, "연결 · 종합의견 점검"), h("p", { class: "muted" }, "점검하지 못했습니다: " + (e as Error).message), h("button", { class: "small", onclick: () => void run() }, "다시 시도"));
        return 0;
      }
    };
    box.append(h("h4", {}, "연결 · 종합의견 점검"),
      h("p", { class: "muted" }, "결과평가의 「계획 변경」이 30일 안에 새 계획서로 이어졌는지, 목표 표가 계획서와 같은지, 계획서 종합의견에 5요소(변경 사유·기능상태와 유의사항·욕구·이용계획서와 다른 내용과 사유·서비스 제공 계획)가 들어 있는지 대조합니다. 어긋나면 평가에서 서류가 함께 감점됩니다."),
      h("button", { class: "small", onclick: () => void run() }, "연결 점검 실행"));
    return { box, run };
  }
  const today = () => new Date().toISOString().slice(0, 10);
  const delLocal = (k: string) => { try { localStorage.removeItem(k); } catch { /* 무시 */ } };

  /** 글칸 하나: 이름 · 복사 · 붙여넣기 · 문구 재작성(미리보기 → 바꾸기/다시/닫기) · 이전 글로 되돌리기 */
  function textField(o: {
    label: string; value: string; onChange: (v: string) => void; context: string; recipientName: () => string;
    avoid?: () => string; big?: boolean; placeholder?: string; extra?: Child; rows?: number;
  }) {
    const ta = h("textarea", { class: o.big ? "op-area" : "", placeholder: o.placeholder ?? "", ...(o.rows ? { style: `min-height:${o.rows * 24}px` } : {}) }) as HTMLTextAreaElement;
    ta.value = o.value ?? "";
    let backup: string | null = null;
    const undo = h("button", { type: "button", class: "small", style: "display:none" }, "↩ 이전 글로 되돌리기") as HTMLButtonElement;
    const set = (next: string, keepBackup = true) => {
      if (keepBackup && ta.value.trim() && ta.value !== next) { backup = ta.value; undo.style.display = ""; }
      ta.value = next;
      o.onChange(next);
    };
    ta.oninput = () => o.onChange(ta.value);
    undo.onclick = () => { if (backup === null) return; ta.value = backup; o.onChange(backup); backup = null; undo.style.display = "none"; };
    const box = h("div", { class: "rewrite", style: "display:none" });
    const made: string[] = [];
    const rewriteBtn = h("button", { type: "button", class: "copy-ico wide", title: "문구 재작성 — 같은 사실을 다른 표현으로 다시 씁니다" }) as HTMLButtonElement;
    rewriteBtn.innerHTML = REWRITE_SVG + "<span>문구 재작성</span>";
    const rewrite = async () => {
      const text = ta.value.trim();
      if (text.length < 10) { say("다시 쓸 글이 너무 짧습니다. 조금 더 적은 뒤 눌러 주십시오.", "err"); return; }
      rewriteBtn.setAttribute("disabled", "");
      box.style.display = ""; box.innerHTML = "";
      box.append(h("p", { class: "muted" }, "문구를 다시 쓰는 중…"));
      try {
        const res = await api.careRewrite({ text, context: o.context, recipientName: o.recipientName(), previous: made.slice(-3), avoid: o.avoid?.() ?? "" });
        made.push(res.text);
        box.innerHTML = "";
        box.append(
          h("div", { class: "lbl" }, h("b", {}, "재작성 결과 (사실은 그대로, 표현만 바꿈)"), copyBtn(() => res.text, "재작성 결과 복사")),
          h("p", { class: "rw-text" }, res.text),
          h("div", { class: "assist" },
            h("button", { type: "button", class: "primary small", onclick: () => { set(res.text); box.style.display = "none"; say("재작성한 문구로 바꿨습니다. 마음에 안 들면 「이전 글로 되돌리기」를 누르십시오.", "ok"); } }, "이 문구로 바꾸기"),
            h("button", { type: "button", class: "small", onclick: () => void rewrite() }, "다시 재작성"),
            h("button", { type: "button", class: "small", onclick: () => { box.style.display = "none"; } }, "닫기")),
          h("p", { class: "muted" }, "AI가 쓴 글입니다. 실제 사실과 맞는지 확인한 뒤 바꾸십시오."));
      } catch (e) {
        box.style.display = "none";
        say("문구를 다시 쓰지 못했습니다: " + (e as Error).message, "err");
      }
      rewriteBtn.removeAttribute("disabled");
    };
    rewriteBtn.onclick = () => void rewrite();
    const el = h("div", { class: "field" + (o.big ? " opinion" : "") },
      h("div", { class: "lbl" }, h("label", {}, o.label), o.extra, copyBtn(() => ta.value, `${o.label} 복사`), pasteBtn(ta, () => o.onChange(ta.value), `${o.label} 붙여넣기`), rewriteBtn),
      ta, box, h("div", { class: "assist" }, undo));
    return { el, get: () => ta.value, set, ta };
  }

  const sqlNote = () =>
    h("div", { class: "box note" }, h("b", {}, "아직 저장용 표가 없습니다. "),
      "근거 보기·초안·복사·서명용 워드는 지금도 됩니다. 저장까지 하려면 ", h("code", {}, "supabase\\migrations\\0022_care_monitoring_plans.sql"),
      " 을 Supabase SQL Editor 에서 한 번 실행해 주십시오. 그때까지 작성 중인 내용은 이 컴퓨터에 남습니다.");

  /* ── 어르신 한 분 화면 ─────────────────────────────────────── */

  async function viewHub(id: string) {
    root.innerHTML = "";
    say("불러오는 중… (일지의 체크 표시를 읽느라 처음에는 몇 초 걸릴 수 있습니다)");
    let d: any;
    try { d = await api.careHub(id); } catch (e) { say((e as Error).message, "err"); root.append(h("div", { class: "asbar" }, h("button", { onclick: () => kit.viewList() }, "← 목록"), h("button", { onclick: () => kit.viewAssessment(id) }, "욕구사정만 열기"))); return; }
    say("");
    const r = d.recipient;
    const dueChip = (level: string, text: string, title = "") => h("span", { class: "chip " + (level === "done" || level === "ok" ? "" : level === "late" ? "red" : "amber"), title }, text);

    // 욕구사정
    const cardAssess = h("div", { class: "card hub" },
      h("div", { class: "sechead" }, h("h3", {}, "욕구사정"), d.assessment?.date ? h("span", { class: "chip" }, `최근 ${d.assessment.date}`) : h("span", { class: "chip red" }, "날짜를 읽은 기록 없음")),
      h("p", { class: "muted" }, d.assessment ? `출처: ${d.assessment.source}` : "보관 서류나 도우미로 쓴 기록이 없습니다."),
      h("div", { class: "assist" }, h("button", { class: "primary", onclick: () => kit.viewAssessment(id) }, "욕구사정 열기")));

    // 급여계획
    const p = d.plan;
    const planChips: Child[] = [];
    if (d.rewrite && !d.rewrite.done) planChips.push(h("span", { class: "chip " + (d.rewrite.left < 0 ? "red" : "amber"), title: `${d.rewrite.fromMonitoring} 모니터링에서 재작성으로 결정 — 평가 기준: 30일 이내 재작성` }, d.rewrite.left < 0 ? `재작성 기한 ${-d.rewrite.left}일 지남` : `재작성 기한 D-${d.rewrite.left}`));
    if (p && !p.writtenThisYear) planChips.push(h("span", { class: "chip amber", title: "급여제공계획은 연 1회 이상(작성일 기준 회계연도 내) 수립합니다" }, "올해 작성한 계획서 없음"));
    const drafts = (d.servicePlans as any[]).map((sp) => h("tr", {},
      h("td", { class: "nw" }, `초안 ${sp.version}`), h("td", { class: "nw" }, sp.written_at ?? ""),
      h("td", {}, sp.status === "completed" ? h("span", { class: "chip" }, "확정") : h("span", { class: "chip amber" }, "임시저장"), " ",
        sp.portal === "matched" ? h("span", { class: "chip", title: "포털에서 받은 계획서의 시간표와 같습니다" }, "포털 등록됨") : sp.portal === "differs" ? h("span", { class: "chip red", title: (sp.diffs as PlanChange[]).map(changePhrase).join(" / ") }, `포털 계획서와 ${sp.diffs.length}곳 다름`) : sp.portal === "waiting" ? h("span", { class: "chip amber", title: "포털에 입력한 뒤 「급여제공계획」에서 계획서를 다시 받으면 자동으로 대조합니다" }, "포털 입력 대기") : null),
      h("td", {}, h("button", { class: "small", onclick: () => viewPlan(id, sp.id) }, sp.status === "completed" ? "열기" : "이어서 쓰기"))));
    const cardPlan = h("div", { class: "card hub" },
      h("div", { class: "sechead" }, h("h3", {}, "급여계획"), ...planChips),
      p ? h("p", {}, h("b", {}, p.planNo), ` · 적용 ${p.appliedFrom ?? "?"} ~ ${p.appliedTo ?? "?"} · 작성 ${p.writtenAt ?? "?"}`, h("br"), h("span", { class: "muted" }, `급여 내용 ${p.items}줄${p.weekly ? ` · 방문요양 ${p.weekly.term} ${p.weekly.count}회(${p.weekly.minutes}분)` : ""} — 포털에서 받은 최신 계획서`))
        : h("p", { class: "muted" }, "포털에서 받은 계획서가 없습니다. 메인 화면 「급여제공계획」에서 먼저 받아 주십시오."),
      drafts.length ? h("table", { class: "mini" }, h("tbody", {}, ...drafts)) : null,
      h("div", { class: "assist" }, h("button", { class: "primary", onclick: () => viewPlan(id, null) }, "새 계획 초안 작성")));

    // 업무일지
    const monthChips = (d.months as any[]).slice().reverse().map((m) =>
      h("span", { class: "chip " + (m.has ? (m.bad ? "amber" : "") : "red"), title: m.has ? `방문 ${m.visitDate}${m.bad ? ` · 악화 ${m.bad}항목` : ""}${m.good ? ` · 호전 ${m.good}항목` : ""}${m.plan ? ` · 계획 ${m.plan}` : ""}` : "보관된 일지가 없습니다" },
        `${mLabel(m.month)} ${m.has ? "✔" : "없음"}${m.bad ? ` 악화${m.bad}` : ""}`));
    const cardLog = h("div", { class: "card hub" },
      h("div", { class: "sechead" }, h("h3", {}, "업무수행일지")),
      h("div", { class: "pills" }, ...monthChips),
      h("p", { class: "muted" }, "일지는 현장에서 작성합니다. 여기서는 전월 내용을 참고로 보고, 문구를 다시 쓸 수 있습니다."),
      h("div", { class: "assist" }, h("button", { class: "primary", onclick: () => viewWorklogAid(id, r.name) }, "일지 보조 열기 (전월 참고 · 문구 재작성)")));

    // 모니터링
    const sig = d.signals as string[];
    const decChip = (m: any) => {
      const dec = m.formDecision as string | null;
      const txt = dec ? `계획 ${dec}` : m.decision === "rewrite" ? "계획 변경" : m.decision === "keep" ? "계획 계속" : "결정 표시 없음";
      return h("span", { class: "chip " + (dec === "변경" || m.decision === "rewrite" ? "amber" : "") }, (m.status === "completed" ? "완료 · " : "") + txt);
    };
    const monRows = (d.monitorings as any[]).map((m) => h("tr", {},
      h("td", { class: "nw" }, m.kind === "adhoc" ? `수시 (${m.assessed_at})` : `${m.period_from}~${m.period_to}`),
      h("td", { class: "nw" }, m.assessed_at),
      h("td", {}, m.status === "completed" ? decChip(m) : h("span", { class: "chip amber" }, "임시저장"), " ",
        m.goalCount ? h("span", { class: "muted" }, `목표 ${m.goalCount}${m.unmetCount ? ` · 미달성 ${m.unmetCount}` : ""}`) : null, " ",
        m.fromPortal ? h("span", { class: "chip", title: "포털에서 받은 모니터링 서류를 읽어 보관한 기록" }, "포털 서류") : (m.status === "completed" ? h("label", { class: "muted", title: "포털(장기요양정보시스템)에 입력했으면 표시해 두십시오" }, (() => {
          const cb = h("input", { type: "checkbox", ...(m.portal_entered_at ? { checked: true } : {}) }) as HTMLInputElement;
          cb.onchange = async () => { try { await api.careMonPortal(m.id, cb.checked ? today() : null); say(cb.checked ? "포털 입력함으로 표시했습니다." : "포털 입력 표시를 지웠습니다.", "ok"); } catch (e) { say((e as Error).message, "err"); cb.checked = !cb.checked; } };
          return cb;
        })(), m.portal_entered_at ? ` 포털 입력 ${m.portal_entered_at}` : " 포털 입력함") : null)),
      h("td", {}, h("button", { class: "small", onclick: () => viewMonitoring(id, { monitoringId: m.id }) }, m.status === "completed" ? "열기" : "이어서 쓰기"))));
    const cardMon = h("div", { class: "card hub" },
      h("div", { class: "sechead" }, h("h3", {}, "모니터링 (급여제공 결과평가)"), dueChip(d.due.level, d.due.label, d.due.note)),
      (() => {
        // 가장 중요한 두 가지: 최근 모니터링의 작성일, 계획 변경 유무
        const last = (d.monitorings as any[]).filter((m) => m.status === "completed").sort((a, b) => String(b.assessed_at).localeCompare(String(a.assessed_at)))[0];
        if (!last) return h("div", { class: "box note" }, h("b", {}, "최근 모니터링 없음"), " — 완료된 모니터링 기록이 없습니다. 메인 화면 「모니터링 받기」로 포털에서 읽거나 새로 쓰십시오.");
        const dec = (last.formDecision as string | null) ?? (last.decision === "rewrite" ? "변경" : last.decision === "keep" ? "계속" : null);
        return h("div", { class: "box", style: "padding:10px 14px" },
          h("div", { style: "font-size:13px;color:var(--soft)" }, "가장 최근 모니터링"),
          h("div", { style: "font-size:18px;font-weight:700;margin-top:2px" }, `작성 ${last.assessed_at}`, "  ", h("span", { class: "chip " + (dec === "변경" ? "amber" : ""), style: "font-size:14px;padding:2px 12px" }, dec ? `계획 ${dec}` : "결정 표시 없음")),
          dec === "변경" && d.rewrite && !d.rewrite.done ? h("div", { style: "margin-top:4px;color:#b3261e" }, `새 급여제공계획서 작성 필요 — 기한 ${d.rewrite.due}${d.rewrite.left < 0 ? ` (${-d.rewrite.left}일 지남)` : ` (D-${d.rewrite.left})`}`) : null,
          dec === "변경" && d.rewrite?.done ? h("div", { style: "margin-top:4px;color:var(--pine)" }, "변경 뒤 새 급여제공계획서가 작성되어 있습니다.") : null);
      })(),
      h("p", { class: "muted" }, d.due.note + " (도래·특례는 자료로 본 추정입니다)"),
      sig.length ? h("div", { class: "box", style: "margin:8px 0" }, h("b", {}, "수시 모니터링 검토 신호 "), h("span", { class: "muted" }, "— 마지막 모니터링 뒤 일지에 표시된 변화"),
        h("ul", { class: "wl" }, ...sig.slice(-5).map((s) => h("li", {}, s)), sig.length > 5 ? h("li", { class: "muted" }, `외 ${sig.length - 5}건`) : null)) : null,
      monRows.length ? h("table", { class: "mini" }, h("tbody", {}, ...monRows)) : null,
      h("div", { class: "assist" },
        h("button", { class: "primary", onclick: () => viewMonitoring(id, { kind: "regular" }) }, d.due.level === "done" ? "새 정기 모니터링" : `${d.due.period.label} 모니터링 쓰기`),
        h("button", { onclick: () => viewMonitoring(id, { kind: "adhoc" }) }, "수시 모니터링 쓰기"),
        (() => {
          // 읽는 동안 몇 개 중 몇 개를 읽었는지 보여 줍니다(다운로드 폴더가 크면 몇 분 걸립니다).
          const prog = h("div", { class: "muted", style: "margin-top:6px;min-height:20px;flex-basis:100%" });
          const btnAuto = h("button", { title: "작업 폴더의 일지 폴더·작업 폴더·다운로드 폴더의 PDF를 모두 훑어, 포털에서 받은 「급여제공계획서 모니터링」을 찾아 보관합니다(다운로드 폴더가 크면 몇 분 걸립니다)" }, "받은 서류 읽어 넣기") as HTMLButtonElement;
          const btnPick = h("button", { title: "넣을 모니터링 PDF 를 직접 골라 보관합니다(빠릅니다)" }, "파일 골라 넣기") as HTMLButtonElement;
          const run = async (files?: string[]) => {
            btnAuto.disabled = true; btnPick.disabled = true;
            const t0 = Date.now();
            prog.textContent = files?.length ? `파일 ${files.length}개를 읽는 중…` : "읽을 서류를 찾는 중…";
            say("모니터링 서류를 찾아 읽는 중…");
            api.onCareMonProgress((p: { done: number; total: number; name: string }) => {
              const sec = Math.round((Date.now() - t0) / 1000);
              prog.textContent = p.total ? `읽는 중 ${p.done}/${p.total}개 (${Math.round((p.done * 100) / p.total)}%) · ${sec}초 지남${p.name ? " · " + p.name : ""}` : "읽을 서류를 찾는 중…";
            });
            try {
              const r = await api.careMonImport(files);
              say(`모니터링 서류 ${r.isMon}건 확인 · 새로 보관 ${r.added} · 이미 있음 ${r.same}${r.failed ? ` · 못 읽음 ${r.failed}` : ""}` + (r.isMon === 0 ? " — 모니터링 서식으로 읽히는 서류가 없었습니다" : "") + (r.lines?.length ? " — " + r.lines.slice(0, 3).join(" / ") : ""), r.failed || r.isMon === 0 ? "err" : "ok");
              await viewHub(id);
            } catch (er) { say((er as Error).message, "err"); prog.textContent = ""; btnAuto.disabled = false; btnPick.disabled = false; }
          };
          btnAuto.onclick = () => void run();
          btnPick.onclick = async () => {
            btnPick.disabled = true;
            let files: string[] | null = null;
            try { files = await api.careMonPick(); } catch (er) { say((er as Error).message, "err"); }
            btnPick.disabled = false;
            if (files?.length) await run(files);
          };
          return h("span", { style: "display:contents" }, btnAuto, btnPick, prog);
        })()));

    const risk = (d.risks as any[]).map((x) => h("tr", {}, h("td", {}, x.kind), h("td", {}, `${x.total}점`), h("td", {}, x.level ?? ""), h("td", {}, x.date ?? ""), h("td", { class: "muted" }, x.filename)));
    add(root, 
      h("div", { class: "asbar" }, h("button", { onclick: () => kit.viewList() }, "← 목록"), h("h2", {}, `${r.name} 어르신`),
        h("span", { class: "muted" }, [r.ltc_grade, r.ltc_number, r.birth_date].filter(Boolean).join(" · ")), h("span", { style: "flex:1" }),
        h("button", { onclick: () => void viewHub(id) }, "새로고침")),
      d.tablesMissing ? sqlNote() : null,
      h("div", { class: "hubgrid" }, cardAssess, cardPlan, cardLog, cardMon),
      risk.length ? h("details", { class: "qs" }, h("summary", {}, `낙상·욕창·인지 위험도 평가 (보관 서류 ${risk.length}건)`), h("table", {}, h("thead", {}, h("tr", {}, ...["구분", "점수", "수준", "날짜", "서류"].map((t) => h("th", {}, t)))), h("tbody", {}, ...risk))) : null);
  }

  /* ── 업무수행일지 보조 ─────────────────────────────────────── */

  async function viewWorklogAid(id: string, name: string) {
    root.innerHTML = "";
    say("최근 일지를 불러오는 중…");
    let logs: any[];
    try { logs = (await api.careWorklogAid(id, 4)).worklogs; } catch (e) { say((e as Error).message, "err"); root.append(h("div", { class: "asbar" }, h("button", { onclick: () => void viewHub(id) }, "← 어르신 화면"))); return; }
    say("");
    const last = logs[0] ?? null;
    const slots: { key: string; label: string; ref: (w: any) => string }[] = [
      ...["식사 및 영양상태", "보행", "신체기능", "배뇨·배변기능", "위생관리", "일상생활수행", "인지기능", "행동증상", "가족 및 생활환경"].map((l) => ({ key: "3:" + l, label: `3항 ${l} 판단근거`, ref: (w: any) => w.status.find((s: any) => s.label === l)?.text ?? "" })),
      { key: "3:종합", label: "3항 기타 및 종합의견", ref: (w: any) => w.overall },
      ...["신체활동지원", "정서지원", "일상생활·개인활동지원", "인지활동지원"].map((a) => ({ key: "4:" + a, label: `4항 ${a} 확인내용`, ref: (w: any) => w.provided.find((p: any) => p.area === a)?.text ?? "" })),
      { key: "6", label: "6항 수급자(보호자) 상담", ref: (w: any) => w.consult },
      { key: "7", label: "7항 유의사항 및 세부계획", ref: (w: any) => w.future },
    ];
    let slot = slots[0];
    const warn = h("div");
    const refBox = h("div", { class: "box", style: "margin-top:8px" });
    const drawWarn = (text: string) => {
      warn.innerHTML = "";
      const prev = last ? slot.ref(last) : "";
      const notes: Child[] = [];
      if (text.trim() && prev && overlap(text, prev) >= 0.85) notes.push(h("li", { class: "warning" }, `전월(${last.visitDate ?? ""}) 같은 칸과 거의 같은 문장입니다. 이번 달에 본 것을 반영해 고치거나 「문구 재작성」을 쓰십시오.`));
      if (HOLLOW.test(text) && text.replace(/\s/g, "").length < 40) notes.push(h("li", { class: "warning" }, "「전월과 같음·이상 없음」처럼 짧게 끝내면 형식적 기재로 볼 수 있습니다. 무엇을 보고 판단했는지 덧붙이십시오."));
      if (notes.length) warn.append(h("ul", { class: "issues" }, ...notes));
    };
    const field = textField({
      label: "이번 달 일지 문구", value: "", big: true, context: `업무수행일지 ${slot.label}`, recipientName: () => name,
      placeholder: "현장에서 쓴 문구를 붙여넣거나, 아래 전월 내용에서 「이 칸으로」를 눌러 가져온 뒤 고치십시오.",
      onChange: (v) => drawWarn(v), avoid: () => (last ? slot.ref(last) : ""),
    });
    const drawRef = () => {
      refBox.innerHTML = "";
      const prev = last ? slot.ref(last) : "";
      refBox.append(h("div", { class: "lbl" }, h("b", {}, `전월 같은 칸 (${last?.visitDate ?? "일지 없음"})`), prev ? copyBtn(() => prev, "전월 글 복사") : null),
        prev ? h("p", { class: "rw-text", style: "font-size:14px" }, prev) : h("p", { class: "muted" }, "전월 일지에 이 칸의 글이 없습니다."));
    };
    const sel = h("select", { onchange: (e: any) => { slot = slots.find((s) => s.key === e.target.value) ?? slots[0]; drawRef(); drawWarn(field.get()); } }, ...slots.map((s) => h("option", { value: s.key }, s.label))) as HTMLSelectElement;
    drawRef();

    const useBtn = (key: string, text: string) => h("button", { class: "small", title: "이 글을 위 칸으로 가져와 고치거나 다시 씁니다", onclick: () => { sel.value = key; slot = slots.find((s) => s.key === key) ?? slots[0]; field.set(text, false); drawRef(); drawWarn(text); root.scrollTo?.({ top: 0 }); field.ta.scrollIntoView({ behavior: "smooth", block: "center" }); } }, "이 칸으로");
    const markChip = (m: string | null) => (m ? h("span", { class: "chip " + (m === "악화" || m === "미제공" ? "red" : m === "호전" ? "amber" : "") }, m) : h("span", { class: "muted" }, "–"));
    const cards = logs.map((w, i) => {
      const rows: HTMLElement[] = [];
      for (const s of w.status as any[]) rows.push(h("tr", {}, h("td", { class: "nw" }, s.label), h("td", { class: "nw" }, markChip(s.mark)), h("td", {}, s.text || h("span", { class: "muted" }, "(글 없음)")), h("td", { class: "nw" }, s.text ? [copyBtn(() => s.text, "복사"), " ", useBtn("3:" + s.label, s.text)] : null)));
      if (w.overall) rows.push(h("tr", {}, h("td", { class: "nw" }, "기타 및 종합의견"), h("td", {}), h("td", {}, w.overall), h("td", { class: "nw" }, copyBtn(() => w.overall, "복사"), " ", useBtn("3:종합", w.overall))));
      for (const p of w.provided as any[]) rows.push(h("tr", {}, h("td", { class: "nw" }, `4항 ${p.area}`), h("td", { class: "nw" }, markChip(p.mark)), h("td", {}, p.text || h("span", { class: "muted" }, "(글 없음)")), h("td", { class: "nw" }, p.text ? [copyBtn(() => p.text, "복사"), " ", slots.some((s) => s.key === "4:" + p.area) ? useBtn("4:" + p.area, p.text) : null] : null)));
      if (w.consult) rows.push(h("tr", {}, h("td", { class: "nw" }, "6항 상담"), h("td", {}), h("td", {}, w.consult), h("td", { class: "nw" }, copyBtn(() => w.consult, "복사"), " ", useBtn("6", w.consult))));
      if (w.future) rows.push(h("tr", {}, h("td", { class: "nw" }, "7항 향후계획"), h("td", { class: "nw" }, w.futureMarks?.plan ? markChip(w.futureMarks.plan === "재작성" ? "호전" : "유지") : null), h("td", {}, w.future), h("td", { class: "nw" }, copyBtn(() => w.future, "복사"), " ", useBtn("7", w.future))));
      const det = h("details", { class: "qs", ...(i === 0 ? { open: true } : {}) }) as HTMLDetailsElement;
      det.append(h("summary", {}, h("b", {}, `${w.visitDate ?? "날짜 미상"} 방문`), ` ${w.visitTime ?? ""} · 방문자 ${w.visitor ?? "?"} · ${w.filename}`, !w.checksRead ? h("span", { class: "chip amber", style: "margin-left:8px" }, "체크 표시 못 읽음") : null,
        w.futureMarks ? h("span", { class: "muted" }, ` · 7항: 욕구 변화 ${w.futureMarks.needChange === true ? "있음" : w.futureMarks.needChange === false ? "없음" : "표시 없음"} · 계획 ${w.futureMarks.plan ?? "표시 없음"}`) : null),
        h("table", {}, h("thead", {}, h("tr", {}, ...["칸", "표시", "내용", ""].map((t) => h("th", {}, t)))), h("tbody", {}, ...rows)));
      return det;
    });
    add(root, 
      h("div", { class: "asbar" }, h("button", { onclick: () => void viewHub(id) }, "← 어르신 화면"), h("h2", {}, `${name} 어르신 · 업무수행일지 보조`)),
      h("div", { class: "card sec" }, h("div", { class: "sechead" }, h("h3", {}, "문구 재작성"), h("span", { class: "muted" }, "어느 칸의 글인지 고르면 전월의 같은 칸을 함께 보여 줍니다"), h("span", { style: "flex:1" }), sel),
        field.el, warn, refBox),
      h("h3", {}, `전월 내용 참고 (최근 일지 ${logs.length}건)`),
      logs.length ? cards : h("p", { class: "muted" }, "보관된 업무수행일지가 없습니다. 메인 화면에서 일지를 받아 올린 뒤 다시 열어 주십시오."));
  }

  /* ── 모니터링 ──────────────────────────────────────────────── */

  async function viewMonitoring(id: string, opts: { monitoringId?: string | null; kind?: "regular" | "adhoc" }) {
    root.innerHTML = "";
    say("불러오는 중…");
    let existing: any = null;
    if (opts.monitoringId) { try { existing = await api.careMonGet(opts.monitoringId); } catch (e) { say((e as Error).message, "err"); return; } }
    const fromPortalDoc = String((existing?.basis as { source?: string } | null)?.source ?? "").startsWith("portal");
    const form0: MonForm = { ...emptyForm(), ...((existing?.items as { form?: MonForm } | undefined)?.form ?? {}) };
    const st = {
      id: (existing?.id as string | null) ?? null,
      kind: ((existing?.kind ?? opts.kind ?? "regular") as "regular" | "adhoc"),
      from: (existing?.period_from as string) ?? "",
      to: (existing?.period_to as string) ?? today(),
      assessedAt: (existing?.assessed_at as string) ?? today(),
      form: { ...form0, goals: form0.goals.map((g) => ({ ...g })), options: [...form0.options] } as MonForm,
      changes: ((existing?.changes ?? []) as PlanChange[]).map((c) => ({ ...c })),
      notes: "",
      /** 지난 모니터링에서 글을 가져온 경우 그 평가일 */
      fromPrev: "",
    };
    const draftKey = `care_mon2_${id}_${existing?.id ?? st.kind}`;
    const saved = existing ? null : LS.get<any>(draftKey, null);
    let restored = "";
    if (saved) { Object.assign(st, saved.st); restored = saved.at ?? ""; }
    const persist = () => LS.set(draftKey, { st, at: new Date().toISOString() });
    if (!st.form.author) st.form.author = kit.authorName();

    let basis: any = null;
    const basisBox = h("div");
    const alertBox = h("div");
    const quality = h("div", { class: "box" });
    const link = linkPanel(id, () => ({ draftMon: { assessedAt: st.assessedAt, decision: st.form.decision, planNo: basis?.plan?.planNo ?? null, goals: st.form.goals, s1: st.form.s1, s2: st.form.s2 } }));
    const goalsBox = h("div");
    const fields: Record<string, ReturnType<typeof textField>> = {};
    let recipientName = "";

    const refreshQuality = () => {
      const issues = checkMonitoring({ form: st.form, assessedAt: st.assessedAt, periodFrom: st.from, periodTo: st.to, changes: st.changes, previous: basis?.previous?.form ?? null });
      const blocking = issues.filter((i) => i.severity === "blocking").length;
      quality.innerHTML = "";
      quality.append(h("h4", {}, "평가기준 점검 ", issues.length ? h("span", { class: "chip " + (blocking ? "red" : "amber") }, blocking ? `고칠 곳 ${blocking}건${issues.length - blocking ? ` · 확인 ${issues.length - blocking}건` : ""}` : `확인 ${issues.length}건`) : h("span", { class: "chip" }, "충족")),
        issues.length ? h("ul", { class: "issues" }, ...issues.map((i) => h("li", { class: i.severity }, i.message))) : h("p", { class: "muted" }, "필수 확인사항(일자·종합의견·작성자)과 목표별 달성 표시가 모두 채워졌습니다."));
      return issues;
    };

    const markCell = (m: string | null, title = "") => h("td", { class: "mk " + (m === "악화" || m === "미제공" ? "bad" : m === "호전" ? "good" : m ? "keep" : "none"), title }, m ?? "–");
    const drawBasis = () => {
      basisBox.innerHTML = ""; alertBox.innerHTML = "";
      if (!basis) return;
      recipientName = basis.recipient.name;
      if (basis.tablesMissing) alertBox.append(sqlNote());
      if ((basis.alerts as string[]).length) alertBox.append(h("div", { class: "box", style: "border-color:#e0b96a;background:#fdf6e7" }, h("h4", {}, "살펴볼 점"), h("ul", { class: "issues" }, ...(basis.alerts as string[]).map((a) => h("li", { class: "warning" }, a)))));
      const months = (basis.worklogs as any[]).map((w) => w.month);
      const head = h("tr", {}, h("th", {}, ""), ...(basis.worklogs as any[]).map((w) => h("th", { class: "nw", title: `${w.visitDate ?? ""} ${w.visitor ?? ""}` }, mLabel(w.month))));
      const sRows = (basis.statusRows as any[]).map((r) => h("tr", {}, h("td", { class: "nw" }, r.label), ...r.marks.map((m: any) => markCell(m.mark, m.text))));
      const pRows = (basis.providedRows as any[]).map((r) => h("tr", {}, h("td", { class: "nw" }, r.area), ...r.cells.map((c: any) => markCell(c.mark, c.text))));
      const fRow = h("tr", {}, h("td", { class: "nw" }, "7항 계획"), ...(basis.futureRows as any[]).map((f) => markCell(f.plan === "재작성" ? "악화" : f.plan ? "유지" : null, f.text)).map((td, i) => { td.textContent = (basis.futureRows[i].plan ?? "–") + (basis.futureRows[i].needChange ? " · 욕구변화" : ""); return td; }));
      const det = h("details", { class: "qs", open: true }) as HTMLDetailsElement;
      add(det, h("summary", {}, h("b", {}, `근거 자료 — 평가 기간 일지 ${months.length}건`), " (표의 칸에 마우스를 올리면 그 달의 판단근거가 보입니다)"),
        months.length ? h("div", { class: "scrollx" }, h("table", { class: "matrix" }, h("thead", {}, head), h("tbody", {}, h("tr", { class: "grp" }, h("td", { colspan: String(months.length + 1) }, "3항 심신상태")), ...sRows, h("tr", { class: "grp" }, h("td", { colspan: String(months.length + 1) }, "4·5항 급여 제공")), ...pRows, fRow))) : h("p", { class: "muted" }, "평가 기간에 보관된 일지가 없습니다."),
        (basis.consults as any[]).length ? h("details", { class: "qs" }, h("summary", {}, `6항 상담 기록 ${basis.consults.length}건`), h("ul", { class: "wl" }, ...(basis.consults as any[]).map((c) => h("li", {}, h("b", {}, `[${mLabel(c.month)}] `), c.text, " ", copyBtn(() => c.text, "상담 글 복사"))))) : null,
        (basis.overall as any[]).length ? h("details", { class: "qs" }, h("summary", {}, `3항 기타 및 종합의견 ${basis.overall.length}건`), h("ul", { class: "wl" }, ...(basis.overall as any[]).map((c) => h("li", {}, h("b", {}, `[${mLabel(c.month)}] `), c.text, " ", copyBtn(() => c.text, "복사"))))) : null,
        h("p", { class: "muted" }, basis.plan ? `현재 계획서 ${basis.plan.planNo} (적용 ${basis.plan.appliedFrom ?? "?"}~${basis.plan.appliedTo ?? "?"})` : "포털에서 받은 계획서가 없습니다.",
          (basis.risks as any[]).length ? " · 위험도: " + (basis.risks as any[]).slice(0, 3).map((x) => `${x.kind} ${x.total}점(${x.date ?? "날짜 미상"})`).join(", ") : "",
          basis.previous ? ` · 지난 모니터링 ${basis.previous.assessed_at}(계획 ${basis.previous.form.decision ?? "표시 없음"})` : " · 지난 모니터링 기록 없음"));
      basisBox.append(det);
    };

    /* 목표 표: 목표 | 달성/미달성 | 원인(분석) | 향후계획 */
    const hintOf = (goal: string) => (basis?.goalHints as any[] | undefined)?.find((x) => x.goal === goal);
    const drawGoals = () => {
      goalsBox.innerHTML = "";
      const norm = (s: string) => s.replace(/\s+/g, "");
      /** 글칸 + 그 칸만 센터 어조로 재작성하는 단추(이 칸만 바뀌고, 되돌리기 있음) */
      const area = (g: { goal: string; plan: string; cause: string }, key: "plan" | "cause", ph: string) => {
        const ta = h("textarea", { placeholder: ph, style: "min-height:120px", oninput: (e: any) => { g[key] = e.target.value; persist(); refreshQuality(); } }) as HTMLTextAreaElement;
        ta.value = g[key] ?? "";
        let backup: string | null = null;
        const undo = h("button", { class: "small", type: "button", style: "display:none;margin-left:4px" }, "↩") as HTMLButtonElement;
        undo.title = "재작성 전 글로 되돌리기";
        const btn = h("button", { class: "small", type: "button", title: key === "plan" ? "이 목표의 향후계획만, 현재 글과 지난 모니터링의 같은 목표 글·이번 기간 일지 근거를 바탕으로 센터 어조로 다시 씁니다" : "적어 둔 원인 글만 센터 어조로 다듬어 다시 씁니다" }, "🪄 재작성") as HTMLButtonElement;
        btn.onclick = async () => {
          const base = (g[key] ?? "").trim();
          const prevGoal = ((basis?.previous?.form?.goals ?? []) as any[]).find((x) => norm(x.goal) === norm(g.goal));
          if (key === "cause" && !base) { say("원인 칸이 비어 있습니다. 적어 둔 원인을 다듬는 단추입니다.", "err"); return; }
          if (key === "plan" && !base && !prevGoal?.plan) { say("다시 쓸 바탕이 없습니다. 먼저 글을 적거나 「지난 기록 그대로 가져오기」를 누르십시오.", "err"); return; }
          btn.disabled = true; btn.textContent = "재작성 중…";
          try {
            const res = await api.careMonPart({ kind: key === "plan" ? "goal" : "cause", recipientName, periodLabel: `${st.from}~${st.to}`, facts: basis?.facts ?? "", ruleNotes: Object.values(basis?.ruleNotes ?? {}).filter(Boolean).join("\n"), notes: st.notes, toneSamples: basis?.toneSamples ?? [], goal: g.goal, base: base || (prevGoal?.plan ?? ""), previousText: prevGoal?.plan ?? "" });
            backup = g[key]; g[key] = res.text; ta.value = res.text; undo.style.display = "";
            persist(); refreshQuality();
            say("이 칸만 다시 썼습니다. 사실과 맞는지 확인하십시오.", "ok");
          } catch (e) { say("재작성하지 못했습니다: " + (e as Error).message, "err"); }
          btn.disabled = false; btn.textContent = "🪄 재작성";
        };
        undo.onclick = () => { if (backup === null) return; g[key] = backup; ta.value = backup; backup = null; undo.style.display = "none"; persist(); refreshQuality(); };
        // 단추는 글칸 위: 재작성 · 되돌리기 · 복사
        return h("div", {}, h("div", { style: "display:flex;gap:4px;align-items:center;margin-bottom:4px" }, btn, undo, copyBtn(() => ta.value, key === "plan" ? "향후계획 복사" : "원인 복사")), ta);
      };
      const rows = st.form.goals.map((g, i) => {
        const hint = hintOf(g.goal);
        const tog = (val: boolean, label: string) => h("button", { type: "button", class: "pill" + (g.achieved === val ? " on" : ""), onclick: () => { g.achieved = g.achieved === val ? null : val; persist(); drawGoals(); refreshQuality(); } }, label);
        return h("tr", {},
          h("td", { style: "min-width:190px" }, h("textarea", { style: "min-height:60px", oninput: (e: any) => { g.goal = e.target.value; persist(); } }, g.goal),
            hint ? h("div", { class: "muted", style: "margin-top:4px" }, hint.bad.length ? h("span", { style: "color:#b3261e", title: hint.bad.join(", ") }, `일지: ${hint.bad.length <= 2 ? hint.bad.join(", ") : `악화 표시 ${hint.bad.length}건 (${hint.bad[0]} … ${hint.bad[hint.bad.length - 1]})`}`) : `일지 ${hint.areas.join("·") || "관련 항목 없음"}: 유지 ${hint.keep}회 · 악화 없음`) : null),
          h("td", { class: "nw" }, h("div", { class: "pills" }, tog(true, "달성"), tog(false, "미달성"))),
          h("td", {}, area(g, "cause", g.achieved === false ? "미달성 원인과 대처(필수)" : "미달성일 때 원인")),
          h("td", {}, area(g, "plan", "이 목표를 위해 제공한 지원 · 향후계획")),
          h("td", {}, h("button", { class: "small", onclick: () => { st.form.goals.splice(i, 1); persist(); drawGoals(); refreshQuality(); } }, "지움")));
      });
      add(goalsBox,
        rows.length ? h("div", { class: "scrollx" }, h("table", { class: "mini" }, h("thead", {}, h("tr", {}, ...["목표", "달성 여부", "횟수목표 미달성 원인(분석)", "향후계획", ""].map((t) => h("th", {}, t)))), h("tbody", {}, ...rows))) : h("p", { class: "muted" }, "목표가 없습니다. 「목표 불러오기」를 누르거나 직접 추가하십시오."),
        h("div", { class: "assist" },
          h("button", { class: "small", onclick: () => { st.form.goals.push({ goal: "", achieved: null, cause: "", plan: "" }); persist(); drawGoals(); refreshQuality(); } }, "＋ 목표 추가"),
          h("button", { class: "small", title: "계획서의 모니터링 세부목표로 표를 맞춥니다(이미 적은 글은 같은 목표에 그대로 둡니다)", onclick: () => { applyPlanGoals(true); } }, "목표 불러오기"),
          h("button", { class: "small", title: "일지에서 악화 표시가 없는 목표를 「달성」으로 채웁니다(이미 고른 것은 그대로)", onclick: () => { for (const g of st.form.goals) if (g.achieved === null) { const x = hintOf(g.goal); if (x?.suggest === true) g.achieved = true; } persist(); drawGoals(); refreshQuality(); } }, "일지 기준 달성 표시")));
    };
    const applyPlanGoals = (force: boolean) => {
      const goals: string[] = basis?.goals ?? [];
      if (!goals.length) { if (force) say("불러올 목표가 없습니다. 계획서(.json)가 작업 폴더에 있는지 확인하십시오.", "err"); return; }
      const old = st.form.goals;
      if (!force && old.length) return;
      st.form.goals = goals.map((goal) => old.find((o) => o.goal.replace(/\s+/g, "") === goal.replace(/\s+/g, "")) ?? { goal, achieved: ((basis.goalHints as any[]).find((x) => x.goal === goal)?.suggest ?? null) as boolean | null, cause: "", plan: "" });
      persist(); drawGoals(); refreshQuality();
    };

    const loadBasis = async () => {
      say("근거를 모으는 중… (일지 체크 표시를 읽습니다)");
      try {
        basis = await api.careMonBasis(id, st.from, st.to);
        if (!st.from) { st.from = basis.from; persist(); }
        say("");
      } catch (e) { say("근거를 모으지 못했습니다: " + (e as Error).message, "err"); }
      applyPlanGoals(false);
      // 새로 쓰는 모니터링이면 완성된 지난 모니터링의 글을 그대로 가져와 시작합니다(그 글을 센터 어조로 재작성하는 것이 주 용도).
      if (!existing && !restored && !st.fromPrev) prefillFromPrevious(false);
      drawBasis(); drawGoals(); drawChanges(); drawPrevNote(); refreshQuality();
      fromInput.value = st.from;
    };

    /* 지난 모니터링(가장 최근 완성본)의 글 가져오기 */
    const prevNote = h("div");
    const drawPrevNote = () => {
      prevNote.innerHTML = "";
      const prev = basis?.previous;
      if (!prev) { if (!existing) add(prevNote, h("div", { class: "box note" }, "가져올 지난 모니터링이 없습니다. 위 「초안」으로 일지 근거에서 새로 쓰거나 직접 적으십시오.")); return; }
      add(prevNote, h("div", { class: "box note" },
        st.fromPrev
          ? [h("b", {}, `지난 모니터링(${st.fromPrev}${prev.form.decision ? " · 계획 " + prev.form.decision : ""})의 글을 그대로 가져왔습니다. `), "각 목표 줄의 「🪄 재작성」과 종합의견의 「🪄 종합의견 초안」으로 이번 기간에 맞게 센터 어조로 칸마다 새로 쓰십시오. 그대로 두면 지난 회차와 같은 문장이라 평가기준 점검에서 걸립니다. "]
          : [h("b", {}, `지난 모니터링(${prev.assessed_at}${prev.form.decision ? " · 계획 " + prev.form.decision : ""})이 있습니다. `)],
        h("button", { class: "small", type: "button", onclick: () => prefillFromPrevious(true) }, st.fromPrev ? "지난 기록 다시 가져오기" : "지난 기록 그대로 가져오기")));
    };
    const prefillFromPrevious = (force: boolean): boolean => {
      const prev = basis?.previous;
      if (!prev?.form) { if (force) say("가져올 지난 모니터링이 없습니다.", "err"); return false; }
      const empty = !st.form.s1.trim() && !st.form.s2.trim() && st.form.goals.every((g) => !g.plan.trim() && !g.cause.trim());
      if (!force && !empty) return false;
      if (force && !empty && !confirm("지금 적은 글을 지난 모니터링의 글로 바꿀까요? (종합의견 칸은 「이전 글로 되돌리기」로 되살릴 수 있고, 목표 표의 글은 되돌릴 수 없습니다)")) return false;
      const norm = (s: string) => s.replace(/\s+/g, "");
      const pg: any[] = prev.form.goals ?? [];
      const rows = st.form.goals.length ? st.form.goals : pg.map((g) => ({ goal: g.goal, achieved: null as boolean | null, cause: "", plan: "" }));
      rows.forEach((g, i) => {
        const m = pg.find((x) => norm(x.goal) === norm(g.goal)) ?? (pg.length === rows.length ? pg[i] : undefined);
        // 포털 칸의 줄바꿈은 칸 너비에 따른 것이라 문단 구분이 아닙니다 → 공백으로 이어서 가져옵니다.
        if (m) { g.plan = String(m.plan ?? "").replace(/\s*\n\s*/g, " ").trim(); g.cause = ""; if (g.achieved === null && m.achieved === true) g.achieved = true; }
      });
      st.form.goals = rows;
      fields.s1.set(prev.form.s1 ?? "");
      fields.s2.set(prev.form.s2 ?? "");
      if (!st.form.decision && prev.form.decision === "계속") st.form.decision = "계속";
      st.fromPrev = prev.assessed_at;
      persist(); drawGoals(); drawDecision(); drawPrevNote(); refreshQuality();
      return true;
    };

    // 종합의견 1·2
    const mkField = (key: "s1" | "s2", label: string, rows: number, ph: string) => {
      const f = textField({ label, value: st.form[key], context: `모니터링 종합의견 ${label}`, recipientName: () => recipientName, rows, placeholder: ph,
        avoid: () => basis?.previous?.form?.[key] ?? "", extra: h("button", { type: "button", class: "small", title: "일지에서 코드가 집계한 문장을 넣습니다(숫자는 이 문장이 기준입니다)", onclick: () => { const t = basis?.ruleDraft?.[key]; if (!t) { say("집계 문장이 없습니다. 근거를 먼저 모으십시오.", "err"); return; } fields[key].set(t); } }, "집계 문장 넣기"),
        onChange: (v) => { st.form[key] = v; persist(); refreshQuality(); } });
      fields[key] = f;
      return f.el;
    };
    const s1Field = mkField("s1", "1. 급여제공계획의 목표달성상황", 8, "「- 」로 시작하는 줄을 목표별로 한 줄씩: 목표가 달성·유지되고 있는 근거(일지에서 확인한 사실)");
    const s2Field = mkField("s2", "2. 종합의견", 5, "수립한 급여계획대로 제공됐는지, 신체·인지 상태와 욕구의 변화, 계획을 계속·변경·종료하는 이유(평가 필수 확인사항)");

    // AI 초안
    const notes = h("textarea", { placeholder: "방문·상담에서 직접 확인한 것(새 요구사항, 특이사항, 보호자 의견 등)을 적어 두면 초안에 반영합니다. 적지 않아도 됩니다.", style: "min-height:60px", oninput: (e: any) => { st.notes = e.target.value; persist(); } }) as HTMLTextAreaElement;
    notes.value = st.notes;
    // 종합의견만: 지난 모니터링의 종합의견(앞)과 오늘 작성한 목표별 내용(당일)을 바탕으로 센터 어조로 정리한 초안
    const sumLabel = "🪄 종합의견 초안 (지난 종합의견 + 오늘 쓴 목표별 내용 → 센터 어조)";
    const sumBtn = h("button", { class: "primary", type: "button" }, sumLabel) as HTMLButtonElement;
    sumBtn.onclick = async () => {
      if (!st.form.goals.some((g) => g.plan.trim())) { say("목표별 향후계획을 먼저 적거나 각 줄의 「재작성」으로 채우십시오. 종합의견은 그 내용을 바탕으로 정리합니다.", "err"); return; }
      sumBtn.disabled = true; sumBtn.textContent = "정리하는 중… (약 15초)";
      try {
        const res = await api.careMonPart({
          kind: "summary", recipientName, periodLabel: `${st.from}~${st.to}`, facts: basis?.facts ?? "", ruleNotes: Object.values(basis?.ruleNotes ?? {}).filter(Boolean).join("\n"),
          notes: st.notes, toneSamples: basis?.toneSamples ?? [], decision: st.form.decision,
          goals: st.form.goals.map((g) => ({ goal: g.goal, achieved: g.achieved, plan: g.plan, cause: g.cause })),
          previous: basis?.previous ? { s1: basis.previous.form.s1 ?? "", s2: basis.previous.form.s2 ?? "" } : null,
          current: { s1: st.form.s1, s2: st.form.s2 },
        });
        if (res.s1) fields.s1.set(res.s1);
        if (res.s2) fields.s2.set(res.s2);
        persist(); refreshQuality();
        say("종합의견 초안을 만들었습니다. 사실과 맞는지 확인하고 고치십시오(각 칸의 「이전 글로 되돌리기」로 되살릴 수 있습니다). 계속·변경·종료는 직접 고르십시오.", "ok");
      } catch (e) { say("종합의견을 만들지 못했습니다: " + (e as Error).message, "err"); }
      sumBtn.disabled = false; sumBtn.textContent = sumLabel;
    };

    // 결정·변경 항목
    const decisionBox = h("div");
    const changesBox = h("div");
    const drawChanges = () => {
      changesBox.innerHTML = "";
      if (st.form.decision !== "변경") return;
      const planTime: TimeItem[] = basis?.plan?.time ?? [];
      const dl = h("datalist", { id: "careLabels" }, ...planTime.map((t) => h("option", { value: t.label })));
      const rows = st.changes.map((c, i) => {
        const cur = planTime.find((t) => t.label === c.label);
        const kind = c.from && c.to ? "변경" : c.to ? "추가" : "삭제";
        const num = (v: number | undefined, on: (n: number) => void) => h("input", { type: "number", class: "sm", value: v ?? "", oninput: (e: any) => { on(Number(e.target.value) || 0); persist(); refreshQuality(); } });
        const txt = (v: string | undefined, on: (s: string) => void, ph = "") => h("input", { type: "text", class: "sm", value: v ?? "", placeholder: ph, oninput: (e: any) => { on(e.target.value); persist(); refreshQuality(); } });
        return h("tr", {},
          h("td", {}, h("input", { type: "text", list: "careLabels", value: c.label, placeholder: "급여 내용(예: 몸씻기 도움)", onchange: (e: any) => { c.label = e.target.value; const t = planTime.find((x) => x.label === c.label); if (t && kind !== "추가") c.from = { cycle: t.cycle, minutes: t.minutes }; persist(); drawChanges(); refreshQuality(); } })),
          h("td", { class: "nw" }, kind),
          h("td", { class: "nw muted" }, c.from ? `${c.from.cycle}(${c.from.minutes}분)` : cur ? `${cur.cycle}(${cur.minutes}분)` : "–"),
          h("td", { class: "nw" }, c.to ? [txt(c.to.cycle, (s) => { c.to!.cycle = s; }, "주 1회"), " ", num(c.to.minutes, (n) => { c.to!.minutes = n; }), "분"] : "삭제"),
          h("td", { class: "nw" }, h("select", { onchange: (e: any) => { c.lasting = e.target.value === "1"; persist(); refreshQuality(); } }, h("option", { value: "1", ...(c.lasting !== false ? { selected: true } : {}) }, "지속(재작성 사유)"), h("option", { value: "0", ...(c.lasting === false ? { selected: true } : {}) }, "일시(기록지에 사유)"))),
          h("td", {}, txt(c.reason, (s) => { c.reason = s; }, "사유(기능상태 변화·욕구·보호자 요구 등)")),
          h("td", {}, h("button", { class: "small", onclick: () => { st.changes.splice(i, 1); persist(); drawChanges(); refreshQuality(); } }, "지움")));
      });
      add(changesBox, h("h4", { style: "margin-top:14px" }, "변경 항목 (새 계획서 초안의 시간표·4번 문장에 반영됩니다)"), dl,
        rows.length ? h("div", { class: "scrollx" }, h("table", { class: "mini" }, h("thead", {}, h("tr", {}, ...["급여 내용", "구분", "지금", "바꿀 값", "지속/일시", "사유", ""].map((t) => h("th", {}, t)))), h("tbody", {}, ...rows))) : h("p", { class: "muted" }, "변경 항목이 없습니다. 급여 내용·횟수·시간을 바꿔야 하면 아래 단추로 추가하십시오. (오전↔오후처럼 시간대만 바뀌는 것은 변경 사유가 아닙니다)"),
        h("div", { class: "assist" },
          h("button", { class: "small", onclick: () => { st.changes.push({ label: "", from: { cycle: "", minutes: 0 }, to: { cycle: "주 1회", minutes: 30 }, lasting: true }); persist(); drawChanges(); } }, "＋ 횟수·시간 변경"),
          h("button", { class: "small", onclick: () => { st.changes.push({ label: "", from: null, to: { cycle: "주 1회", minutes: 30 }, lasting: true }); persist(); drawChanges(); } }, "＋ 급여 추가"),
          h("button", { class: "small", onclick: () => { st.changes.push({ label: "", from: { cycle: "", minutes: 0 }, to: null, lasting: true }); persist(); drawChanges(); } }, "＋ 급여 삭제")),
        st.changes.some((c) => c.label) ? h("p", { class: "muted" }, "계획서 4번에 들어갈 문장: ", monitoringReflectText(st.changes.filter((c) => c.label), null, basis?.plan?.weekly ?? null)) : null);
    };
    const drawDecision = () => {
      decisionBox.innerHTML = "";
      const pick = (d: (typeof MON_DECISIONS)[number]) => h("button", { type: "button", class: "pill" + (st.form.decision === d.value ? " on" : ""), title: d.hint, onclick: () => { st.form.decision = st.form.decision === d.value ? null : d.value; persist(); drawDecision(); drawChanges(); refreshQuality(); } }, d.label);
      const opts2 = MON_OPTIONS.map((o) => h("label", { style: "display:block;margin:3px 0" }, (() => {
        const cb = h("input", { type: "checkbox", ...(st.form.options.includes(o) ? { checked: true } : {}) }) as HTMLInputElement;
        cb.onchange = () => { st.form.options = cb.checked ? [...st.form.options, o] : st.form.options.filter((x) => x !== o); persist(); };
        return cb;
      })(), " " + o));
      add(decisionBox, h("div", { class: "pills" }, ...MON_DECISIONS.map(pick)),
        st.form.decision ? h("p", { class: "muted" }, MON_DECISIONS.find((d) => d.value === st.form.decision)!.hint + (st.form.decision === "변경" ? ` — 재작성 기한: 평가일(${st.assessedAt})에서 30일. 완료로 저장하면 어르신 화면에 기한이 표시되고, 「새 계획 초안 작성」에서 아래 변경 항목이 시간표에 적용됩니다.` : "")) : null,
        h("div", { style: "margin-top:8px" }, h("b", {}, "함께 표시할 것"), ...opts2));
    };

    const payload = (status: "draft" | "completed") => ({ id: st.id, recipientId: id, authorId: kit.authorId(), kind: st.kind, from: st.from, to: st.to, assessedAt: st.assessedAt, form: { ...st.form, author: st.form.author || kit.authorName() }, changes: st.changes.filter((c) => c.label.trim()), planNo: basis?.plan?.planNo ?? null, status });
    const save = async (status: "draft" | "completed") => {
      if (!kit.authorId()) { say("위쪽에서 작성자를 먼저 고르십시오.", "err"); return; }
      if (status === "completed") {
        const blocking = refreshQuality().filter((i) => i.severity === "blocking").length;
        if (blocking && !confirm(`평가기준 점검에서 고칠 곳 ${blocking}건이 남아 있습니다. 그래도 완료로 저장할까요?`)) return;
        const lb = await link.run();
        if (lb && !confirm(`급여제공계획과 어긋나는 곳이 ${lb}건 있습니다(위 「연결 점검」 참고). 그래도 완료로 저장할까요?`)) return;
      }
      say("저장하는 중…");
      try {
        const row = await api.careMonSave({ ...payload(status), basis: basis ? { worklogs: (basis.worklogs as any[]).map((w) => w.visitDate), planFrom: basis.plan?.appliedFrom ?? null, planTo: basis.plan?.appliedTo ?? null, planNo: basis.plan?.planNo ?? null, org: basis.orgCode || undefined } : undefined });
        st.id = row.id; delLocal(draftKey);
        say(status === "completed" ? "완료로 저장했습니다. 포털에 입력한 뒤 어르신 화면에서 「포털 입력함」에 표시해 두십시오." : "임시저장했습니다.", "ok");
        if (status === "completed") await viewHub(id);
      } catch (e) { persist(); say((e as Error).message + " (작성 내용은 이 컴퓨터에 남아 있습니다)", "err"); }
    };
    const allText = () => {
      const f = st.form;
      const goalLines = f.goals.map((g, i) => `${i + 1}. ${g.goal} — ${g.achieved === true ? "달성" : g.achieved === false ? "미달성" : "(미선택)"}${g.cause.trim() ? `\n   원인(분석): ${g.cause.trim()}` : ""}${g.plan.trim() ? `\n   향후계획: ${g.plan.trim()}` : ""}`).join("\n");
      return `[목표별 달성 상황]\n${goalLines}\n\n[종합 의견 — 작성자 의견]\n1. 급여제공계획의 목표달성상황\n${f.s1.trim()}\n\n2. 종합의견\n${f.s2.trim()}\n\n[결정] ${f.decision ? MON_DECISIONS.find((d) => d.value === f.decision)!.label : "(미선택)"}${f.options.length ? "\n" + f.options.map((o) => "- " + o).join("\n") : ""}`
        + (f.decision === "변경" && st.changes.some((c) => c.label) ? `\n\n[변경 항목]\n${st.changes.filter((c) => c.label).map((c) => "· " + changePhrase(c) + (c.reason ? ` — ${c.reason}` : "")).join("\n")}` : "");
    };

    const dateIn = (v: string, on: (s: string) => void, reload = false) => h("input", { type: "date", value: v, style: "max-width:170px", onchange: (e: any) => { on(e.target.value); persist(); if (reload) void loadBasis(); else { refreshQuality(); drawDecision(); } } }) as HTMLInputElement;
    const fromInput = dateIn(st.from, (s) => { st.from = s; }, true);
    add(root,
      h("div", { class: "asbar" }, h("button", { onclick: () => void viewHub(id) }, "← 어르신 화면"), h("h2", {}, `급여제공계획서 모니터링 · ${existing ? (existing.status === "completed" ? "완료본" : "임시저장본") : "새로 쓰기"}`)),
      restored ? h("div", { class: "box note" }, `작성 중이던 내용을 이 컴퓨터에서 되살렸습니다 (${new Date(restored).toLocaleString("ko-KR")}).`) : null,
      fromPortalDoc ? h("div", { class: "box note" }, `포털에서 받은 모니터링 서류(${(existing.basis as any).filename ?? ""})를 읽어 보관한 기록입니다. 고쳐서 저장하면 보관본이 바뀝니다 — 보기·참고용으로 쓰시고, 새로 쓸 때는 어르신 화면에서 새 모니터링을 시작하십시오.`) : null,
      h("div", { class: "card" }, h("div", { class: "asbar", style: "margin:0" },
        h("label", {}, "종류 ", h("select", { onchange: (e: any) => { st.kind = e.target.value; persist(); } }, h("option", { value: "regular", ...(st.kind === "regular" ? { selected: true } : {}) }, "정기(반기)"), h("option", { value: "adhoc", ...(st.kind === "adhoc" ? { selected: true } : {}) }, "수시(욕구 변화)"))),
        h("label", {}, "평가 기간 ", fromInput, " ~ ", dateIn(st.to, (s) => { st.to = s; }, true)),
        h("label", {}, "평가 일자 ", dateIn(st.assessedAt, (s) => { st.assessedAt = s; })),
        h("label", {}, "작성자(평가자) ", h("input", { type: "text", value: st.form.author, style: "max-width:130px", oninput: (e: any) => { st.form.author = e.target.value; persist(); refreshQuality(); } })),
        h("button", { class: "small", onclick: () => void loadBasis() }, "근거 다시 모으기")),
        h("p", { class: "muted", style: "margin:6px 0 0" }, "평가 기간은 포털 서식처럼 계획서 적용 시작일부터 평가일까지가 기본입니다. 작성자 칸은 위쪽에서 고른 작성자 이름이 들어갑니다.")),
      alertBox, basisBox,
      h("div", { class: "card" }, h("h3", {}, "지난 기록 가져오기"), prevNote, h("div", { class: "field" }, h("div", { class: "lbl" }, h("label", {}, "직접 확인한 내용 메모 (선택 — 재작성에 반영됩니다)")), notes),
        h("p", { class: "muted" }, "재작성은 칸마다 따로 합니다. 목표별 향후계획은 각 줄의 「🪄 재작성」(현재 글 + 지난 모니터링의 같은 목표 글 + 이번 기간 일지 근거를 센터 어조로), 종합의견은 아래 「종합의견 초안」(지난 종합의견 + 오늘 쓴 목표별 내용). 센터 말투는 다른 어르신의 최근 완성본을 본보기로 삼습니다. 달성/미달성과 계속·변경·종료는 직접 고르는 칸입니다.")),
      h("div", { class: "card sec" }, h("h3", {}, "목표별 달성 상황"), goalsBox),
      h("div", { class: "card sec" }, h("h3", {}, "종합 의견 (작성자 의견)"), h("div", { class: "assist", style: "margin:0 0 10px" }, sumBtn), s1Field, s2Field),
      h("div", { class: "card sec" }, h("h3", {}, "계획 계속 · 변경 · 종료"), decisionBox, changesBox),
      quality, link.box,
      h("div", { class: "actions" },
        h("button", { onclick: async () => { say((await copyText(allText())) ? "목표별 상황·종합의견·결정을 복사했습니다(포털 입력용)." : "복사하지 못했습니다.", "ok"); } }, "전체 복사"),
        h("button", { onclick: async () => { say("문서를 만드는 중…"); try { const f = await api.careMonExport({ ...payload("draft"), planNotice: basis?.plan?.writtenAt ?? null, planFrom: basis?.plan?.appliedFrom ?? null, planTo: basis?.plan?.appliedTo ?? null, org: basis?.orgCode || "", worklogDates: ((basis?.worklogs ?? []) as any[]).map((w) => w.visitDate).filter(Boolean) }); say("저장했습니다: " + f, "ok"); } catch (e) { say((e as Error).message, "err"); } } }, "서명용 워드"),
        h("button", { onclick: () => void save("draft") }, "임시저장"), h("button", { class: "primary", onclick: () => void save("completed") }, "완료로 저장")));
    drawDecision(); drawGoals(); drawChanges(); refreshQuality();
    await loadBasis();
  }

  /* ── 급여계획 ──────────────────────────────────────────────── */

  async function viewPlan(id: string, planId: string | null) {
    root.innerHTML = "";
    say("근거를 모으는 중…");
    let b: any; let existing: any = null;
    try { b = await api.carePlanBasis(id); if (planId) existing = await api.carePlanGet(planId); } catch (e) { say((e as Error).message, "err"); root.append(h("div", { class: "asbar" }, h("button", { onclick: () => void viewHub(id) }, "← 어르신 화면"))); return; }
    say("");
    const name: string = b.recipient.name;
    const cur = b.current;
    const iy: IyongLite | null = b.iyong?.lite ?? null;
    const prevTime: TimeItem[] = (cur?.time ?? []).map((t: TimeItem) => ({ ...t }));
    const monChanges: PlanChange[] = b.monitoring?.changes ?? [];
    const st = {
      id: (existing?.id as string | null) ?? null,
      writtenAt: (existing?.written_at as string) ?? today(),
      appliedFrom: (existing?.applied_from as string) ?? "",
      appliedTo: (existing?.applied_to as string) ?? "",
      goals: (existing?.goals as string) ?? cur?.goals ?? "",
      opinion: { s1: "", s2: "", s3: "", s4: "", extra: "", ...(existing?.opinion ?? cur?.sections ?? {}) } as Record<string, string>,
      time: ((existing?.time_alloc ?? (b.monitoring?.decision === "rewrite" ? applyChanges(prevTime, monChanges) : prevTime)) as TimeItem[]).map((t) => ({ ...t })),
      weekly: { term: "주", count: 0, minutes: 0, family: !!b.family, ...(existing?.weekly ?? b.weekly ?? {}) } as { term: string; count: number; minutes: number; family: boolean },
      changeReason: (existing?.change_reason as string) ?? (monChanges.filter((c) => c.lasting !== false && c.reason).map((c) => `${c.label}: ${c.reason}`).join("\n")),
    };
    const draftKey = `care_plan_${id}_${existing?.id ?? "new"}`;
    const saved = existing ? null : LS.get<any>(draftKey, null);
    let restored = "";
    if (saved) { Object.assign(st, saved.st); restored = saved.at ?? ""; }
    const fresh = !existing && !saved;
    const persist = () => LS.set(draftKey, { st, at: new Date().toISOString() });
    const changes = () => diffTime(prevTime, st.time);
    // 새 초안이면 3·4번은 코드가 다시 만듭니다(직전 계획서의 사유 줄은 이어받음).
    if (fresh && cur) { st.opinion.s3 = iyongDiffText(st.time, iy, cur.sections?.s3 ?? ""); st.opinion.s4 = monitoringReflectText(changes(), iy, st.weekly); }

    const checks = h("div", { class: "box" });
    const link = linkPanel(id, () => ({ draftPlan: { writtenAt: st.writtenAt || null, appliedFrom: st.appliedFrom || null, opinion: [st.opinion.s1, st.opinion.s2, st.opinion.s3, st.opinion.s4, st.opinion.extra].filter(Boolean).join("\n"), goals: st.goals, timeLabels: st.time.map((t) => t.label) } }));
    const totalBox = h("span", { class: "muted" });
    const diffBox = h("div");
    const refresh = () => {
      const day = dailyMinutes(st.time);
      totalBox.textContent = `「일」 주기 합계 ${day}분${st.weekly.minutes ? ` / 회당 ${st.weekly.minutes}분` : ""}`;
      (totalBox as HTMLElement).style.color = st.weekly.minutes && day !== st.weekly.minutes && !st.weekly.family ? "#b8741a" : "";
      const ch = changes();
      diffBox.innerHTML = "";
      diffBox.append(ch.length ? h("div", { class: "pills" }, h("span", { class: "muted" }, "직전 계획서와 달라진 곳: "), ...ch.map((c) => h("span", { class: "chip amber" }, changePhrase(c)))) : h("span", { class: "muted" }, cur ? "직전 계획서와 시간표가 같습니다." : ""));
      const issues = checkPlan({ time: st.time, weekly: st.weekly, iyong: iy, opinion: st.opinion, goals: st.goals, writtenAt: st.writtenAt, appliedFrom: st.appliedFrom });
      const blocking = issues.filter((i) => i.severity === "blocking").length;
      checks.innerHTML = "";
      checks.append(h("h4", {}, "자동 점검 ", blocking ? h("span", { class: "chip red" }, `고칠 곳 ${blocking}건`) : issues.some((i) => i.severity === "warning") ? h("span", { class: "chip amber" }, "확인 필요") : h("span", { class: "chip" }, "이상 없음")),
        issues.length ? h("ul", { class: "issues" }, ...issues.map((i) => h("li", { class: i.severity === "info" ? "" : i.severity }, i.message))) : h("p", { class: "muted" }, "시간표·종합의견·목표가 모두 채워졌습니다."));
      return issues;
    };

    // 시간표
    const timeBox = h("div");
    const drawTime = () => {
      timeBox.innerHTML = "";
      const rows = st.time.map((t, i) => h("tr", {},
        h("td", {}, h("select", { onchange: (e: any) => { t.group = e.target.value; persist(); refresh(); } }, ...[...new Set([...GROUPS, t.group].filter(Boolean))].map((g) => h("option", { value: g, ...(g === t.group ? { selected: true } : {}) }, g)))),
        h("td", {}, h("input", { type: "text", value: t.label, oninput: (e: any) => { t.label = e.target.value; persist(); refresh(); } })),
        h("td", {}, h("input", { type: "text", class: "sm", value: t.cycle, placeholder: "일 1회", oninput: (e: any) => { t.cycle = e.target.value; persist(); refresh(); } })),
        h("td", { class: "nw" }, h("input", { type: "number", class: "sm", value: t.minutes, oninput: (e: any) => { t.minutes = Number(e.target.value) || 0; persist(); refresh(); } }), "분"),
        h("td", {}, h("button", { class: "small", onclick: () => { st.time.splice(i, 1); persist(); drawTime(); refresh(); } }, "지움"))));
      timeBox.append(h("div", { class: "scrollx" }, h("table", { class: "mini" }, h("thead", {}, h("tr", {}, ...["필요영역", "필요내용", "횟수", "시간", ""].map((x) => h("th", {}, x)))), h("tbody", {}, ...rows))),
        h("div", { class: "assist" }, h("button", { class: "small", onclick: () => { st.time.push({ group: "신체활동지원", label: "", cycle: "주 1회", minutes: 30 }); persist(); drawTime(); refresh(); } }, "＋ 급여 내용 추가"),
          cur ? h("button", { class: "small", onclick: () => { if (!confirm("시간표를 직전 계획서 그대로 되돌릴까요?")) return; st.time = prevTime.map((t) => ({ ...t })); persist(); drawTime(); refresh(); } }, "직전 계획서로 되돌리기") : null,
          monChanges.length ? h("button", { class: "small", title: monChanges.map(changePhrase).join(" / "), onclick: () => { st.time = applyChanges(prevTime, monChanges); persist(); drawTime(); refresh(); say("모니터링의 변경 항목을 직전 시간표에 적용했습니다.", "ok"); } }, `모니터링 변경 ${monChanges.filter((c) => c.lasting !== false).length}건 적용`) : null,
          totalBox));
    };

    const aiBtn = (section: "s1" | "s2" | "goals", f: () => ReturnType<typeof textField>) => {
      const btn = h("button", { type: "button", class: "small primary" }, "🪄 초안") as HTMLButtonElement;
      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = "쓰는 중…";
        try {
          const res = await api.carePlanDraft({ recipientId: id, recipientName: name, section, time: st.time, previousText: section === "goals" ? cur?.goals ?? "" : cur?.sections?.[section] ?? "", monitoringItems: b.monitoring?.items ?? {} });
          f().set(res.text);
          say("초안을 넣었습니다. AI가 쓴 글이므로 사실과 맞는지 확인하십시오.", "ok");
        } catch (e) { say((e as Error).message, "err"); }
        btn.disabled = false; btn.textContent = "🪄 초안";
      };
      return btn;
    };
    const calcBtn = (label: string, title: string, make: () => string, f: () => ReturnType<typeof textField>) => h("button", { type: "button", class: "small", title, onclick: () => { f().set(make()); say("시간표를 견줘 다시 만들었습니다.", "ok"); } }, label);
    const mk = (key: string, label: string, context: string, extra: Child, rows = 5, ph = "") => textField({ label, value: key === "goals" ? st.goals : st.opinion[key] ?? "", context, recipientName: () => name, rows, placeholder: ph, extra,
      avoid: () => "", onChange: (v) => { if (key === "goals") st.goals = v; else st.opinion[key] = v; persist(); refresh(); } });
    const fGoals: ReturnType<typeof textField> = mk("goals", "장기요양 세부목표", "급여제공계획서 세부목표", aiBtn("goals", () => fGoals), 5);
    const fS1: ReturnType<typeof textField> = mk("s1", "1. 어르신의 신체적, 정신적 상태", "급여제공계획서 종합의견 1. 어르신의 신체적, 정신적 상태", aiBtn("s1", () => fS1), 6);
    const fS2: ReturnType<typeof textField> = mk("s2", "2. 서비스 제공방향", "급여제공계획서 종합의견 2. 서비스 제공방향", aiBtn("s2", () => fS2), 7);
    const fS3: ReturnType<typeof textField> = mk("s3", "3. 개인별장기요양이용계획서와 다른 내용", "급여제공계획서 종합의견 3. 개인별장기요양이용계획서와 다른 내용",
      calcBtn("권고와 견줘 다시 만들기", "이용계획서의 권고와 지금 시간표를 견줘 다른 항목을 찾습니다(사유는 직접 적습니다)", () => iyongDiffText(st.time, iy, st.opinion.s3 || cur?.sections?.s3 || ""), () => fS3), 4, iy ? "권고와 다른 내용이 없으면 비워 둡니다." : "이용계획서 자료가 없어 자동으로 견주지 못했습니다.");
    const fS4: ReturnType<typeof textField> = mk("s4", "4. 모니터링 결과 반영", "급여제공계획서 종합의견 4. 모니터링 결과 반영",
      calcBtn("변경 내역으로 다시 만들기", "직전 계획서와 지금 시간표의 차이로 문장을 만듭니다", () => monitoringReflectText(changes(), iy, st.weekly), () => fS4), 3);
    const fExtra: ReturnType<typeof textField> = mk("extra", "※ 그 밖의 안내 (알러지·기피 음식 등)", "급여제공계획서 종합의견 끝의 안내", null, 2);

    const payload = (status: "draft" | "completed") => ({ id: st.id, recipientId: id, authorId: kit.authorId(), writtenAt: st.writtenAt, appliedFrom: st.appliedFrom || null, appliedTo: st.appliedTo || null, goals: st.goals, opinion: st.opinion, time: st.time.filter((t) => t.label.trim()), weekly: st.weekly, changeReason: st.changeReason, status,
      basis: { assessment_id: b.assessment?.id ?? null, monitoring_id: b.monitoring?.id ?? null, prev_plan_no: cur?.planNo ?? null, iyong_seq: b.iyong?.planSeq ?? null } });
    const afterBox = h("div");
    const save = async (status: "draft" | "completed") => {
      if (!kit.authorId()) { say("위쪽에서 작성자를 먼저 고르십시오.", "err"); return; }
      if (status === "completed") {
        const blocking = refresh().filter((i) => i.severity === "blocking").length;
        if (blocking && !confirm(`자동 점검에서 고칠 곳 ${blocking}건이 남아 있습니다. 그래도 확정으로 저장할까요?`)) return;
        const lb = await link.run();
        if (lb && !confirm(`모니터링과 어긋나는 곳이 ${lb}건 있습니다(아래 「연결 점검」 참고). 그래도 확정으로 저장할까요?`)) return;
      }
      say("저장하는 중…");
      try {
        const row = await api.carePlanSave(payload(status));
        st.id = row.id; delLocal(draftKey);
        say(status === "completed" ? "확정으로 저장했습니다. 아래 다음 할 일을 확인하십시오." : "임시저장했습니다.", "ok");
        if (status === "completed") {
          afterBox.innerHTML = "";
          afterBox.append(h("div", { class: "box note" }, h("h4", {}, "확정 뒤 할 일"), h("ol", { style: "margin:4px 0 0;padding-left:20px" },
            h("li", {}, "포털(장기요양정보시스템)에 계획서를 입력합니다 — 「종합의견 전체 복사」와 칸별 복사를 쓰십시오."),
            h("li", {}, `수급자(보호자)에게 설명하고 확인서명을 받은 뒤, 적용 시작일${st.appliedFrom ? `(${st.appliedFrom})` : ""}까지 공단에 통보합니다.`),
            h("li", {}, "포털에서 새 계획서를 다시 받으면(메인 화면 「급여제공계획」) 이 초안과 자동으로 대조해 「포털 등록됨」으로 표시합니다."),
            h("li", {}, "시간이 바뀌었으면 「수급자 기준표」에서 갱신 미리보기로 기준표(RFID 점검 기준)를 맞춥니다. ", h("button", { class: "small", onclick: () => gotoMenu("수급자 기준표") }, "기준표로 가기")))));
          afterBox.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      } catch (e) { persist(); say((e as Error).message + " (작성 내용은 이 컴퓨터에 남아 있습니다)", "err"); }
    };

    const rec = iyongVisit(iy);
    const cmp = compareWithIyong(st.time, iy);
    const num = (v: number, on: (n: number) => void) => h("input", { type: "number", class: "sm", value: v || "", oninput: (e: any) => { on(Number(e.target.value) || 0); persist(); refresh(); } });
    const dateIn = (v: string, on: (s: string) => void) => h("input", { type: "date", value: v, style: "max-width:170px", onchange: (e: any) => { on(e.target.value); persist(); refresh(); } });
    const reason = h("textarea", { style: "min-height:56px", placeholder: "변경 사유(기능상태 변화·수급자 욕구·보호자 요구 등)와 변경 내용. 변경이 없으면 비워 둡니다.", oninput: (e: any) => { st.changeReason = e.target.value; persist(); } }) as HTMLTextAreaElement;
    reason.value = st.changeReason;
    add(root, 
      h("div", { class: "asbar" }, h("button", { onclick: () => void viewHub(id) }, "← 어르신 화면"), h("h2", {}, `${name} 어르신 급여제공계획 · ${existing ? (existing.status === "completed" ? `확정본(초안 ${existing.version})` : `임시저장본(초안 ${existing.version})`) : "새 초안"}`)),
      b.tablesMissing ? sqlNote() : null,
      restored ? h("div", { class: "box note" }, `작성 중이던 내용을 이 컴퓨터에서 되살렸습니다 (${new Date(restored).toLocaleString("ko-KR")}).`) : null,
      h("div", { class: "box" }, h("h4", {}, "근거"),
        h("ul", { class: "wl" },
          h("li", {}, h("b", {}, "직전 계획서 "), cur ? `${cur.planNo} · 적용 ${cur.appliedFrom ?? "?"}~${cur.appliedTo ?? "?"} · 급여 내용 ${cur.time.length}줄` : "없음 — 포털에서 계획서를 받으면 시간표·목표·종합의견을 시작값으로 불러옵니다."),
          h("li", {}, h("b", {}, "이용계획서(공단 권고) "), b.iyong ? `${rec.text ? "방문요양 " + rec.text + " · " : ""}유효 ${b.iyong.validFrom}~${b.iyong.validTo} · 자료: ${b.iyong.source}${cmp.extra.length || cmp.missing.length ? ` · 권고와 다른 항목 ${cmp.extra.length + cmp.missing.length}개` : " · 권고와 같음"}` : "자료 없음 — 메인 화면에서 이용계획서를 받으면 권고와의 차이를 자동으로 견줍니다."),
          h("li", {}, h("b", {}, "최근 모니터링 "), b.monitoring ? `${b.monitoring.assessed_at} · ${b.monitoring.items?.form?.decision ? "계획 " + b.monitoring.items.form.decision : b.monitoring.decision === "rewrite" ? "계획 변경" : "계획 계속"}으로 결정 · 변경 항목 ${monChanges.length}건${b.monitoring.rewrite_due ? ` · 재작성 기한 ${b.monitoring.rewrite_due}` : ""}` : "완료된 모니터링 기록이 없습니다(모니터링을 먼저 쓰면 변경 항목이 여기에 적용됩니다)."),
          h("li", {}, h("b", {}, "욕구사정 "), b.assessment ? `${b.assessment.date ?? "날짜 미상"} · ${b.assessment.source}` : "기록 없음"))),
      h("div", { class: "card" }, h("div", { class: "asbar", style: "margin:0" },
        h("label", {}, "작성일 ", dateIn(st.writtenAt, (s) => { st.writtenAt = s; })),
        h("label", {}, "적용기간 ", dateIn(st.appliedFrom, (s) => { st.appliedFrom = s; }), " ~ ", dateIn(st.appliedTo, (s) => { st.appliedTo = s; })),
        h("label", {}, "방문요양 ", h("select", { onchange: (e: any) => { st.weekly.term = e.target.value; persist(); refresh(); } }, ...["주", "월"].map((x) => h("option", { value: x, ...(st.weekly.term === x ? { selected: true } : {}) }, x))), " ", num(st.weekly.count, (n) => { st.weekly.count = n; }), "회 · 회당 ", num(st.weekly.minutes, (n) => { st.weekly.minutes = n; }), "분"),
        h("label", { class: "muted", title: "가족요양은 180분 기준의 예외입니다(점검에서 참고로만 알립니다)" }, (() => { const cb = h("input", { type: "checkbox", ...(st.weekly.family ? { checked: true } : {}) }) as HTMLInputElement; cb.onchange = () => { st.weekly.family = cb.checked; persist(); refresh(); }; return cb; })(), " 가족요양"))),
      h("div", { class: "card sec" }, h("h3", {}, "급여 내용 (시간표)"), diffBox, timeBox),
      h("div", { class: "card sec" }, h("h3", {}, "세부목표"), fGoals.el),
      h("div", { class: "card sec" }, h("div", { class: "sechead" }, h("h3", {}, "종합의견"), h("span", { class: "muted" }, "3번·4번은 시간표를 견줘 코드가 만듭니다. 「[사유 기재]」는 직접 채우십시오.")), fS1.el, fS2.el, fS3.el, fS4.el, fExtra.el),
      h("div", { class: "card" }, h("div", { class: "field" }, h("div", { class: "lbl" }, h("label", {}, "변경 사유 (계획을 바꾼 경우)"), copyBtn(() => reason.value, "변경 사유 복사")), reason)),
      checks, link.box, afterBox,
      h("div", { class: "actions" },
        h("button", { onclick: async () => { say((await copyText(joinOpinion(st.opinion))) ? "종합의견 전체를 복사했습니다(포털 입력용)." : "복사하지 못했습니다.", "ok"); } }, "종합의견 전체 복사"),
        h("button", { onclick: async () => { say((await copyText(st.time.map((t) => `${t.group}\t${t.label}\t${t.cycle}\t${t.minutes}`).join("\n"))) ? "시간표를 복사했습니다(엑셀에 붙여넣을 수 있습니다)." : "복사하지 못했습니다.", "ok"); } }, "시간표 복사"),
        h("button", { onclick: async () => { say("문서를 만드는 중…"); try { const { status: _s, basis: _b, id: _i, ...rest } = payload("draft"); void _s; void _b; void _i; const f = await api.carePlanExport(rest); say("저장했습니다: " + f, "ok"); } catch (e) { say((e as Error).message, "err"); } } }, "서명용 워드"),
        h("button", { onclick: () => void save("draft") }, "임시저장"), h("button", { class: "primary", onclick: () => void save("completed") }, "확정으로 저장")));
    drawTime(); refresh();
    if (fresh && cur) persist();
  }

  /** 오버레이를 닫고 메인 화면의 기능으로 갑니다. */
  function gotoMenu(label: string) {
    const btn = Array.from(document.querySelectorAll<HTMLButtonElement>("#menu button.item")).find((x) => (x.textContent ?? "").includes(label));
    document.getElementById("asOverlay")?.classList.remove("open");
    btn?.click();
  }

  return { viewHub, viewWorklogAid, viewMonitoring, viewPlan };
}
