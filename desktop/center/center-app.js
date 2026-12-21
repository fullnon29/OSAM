// 렌더러(화면) 로직. window.app.* (preload.js) 를 통해서만 메인 프로세스와 통신한다.
(function () {
  "use strict";

  const STAFF_CATS = [
    { key: "건강", label: "건강 상태" },
    { key: "급여제공", label: "급여제공 과정" },
    { key: "관계", label: "수급자·보호자 관계" },
    { key: "근무환경", label: "근무환경·일정" },
    { key: "건의", label: "기관 요청·건의" },
  ];
  const STAFF_TOPICS = [
    { key: "응급상황", label: "응급상황 대응 절차" },
    { key: "낙상예방", label: "낙상 예방 방법" },
    { key: "치매대응", label: "치매 증상·문제행동 대응" },
    { key: "급여외행위", label: "급여 외 행위 범위" },
    { key: "인권침해대응", label: "「직원」 인권침해 대응" },
    { key: "기록작성법", label: "기록 작성 방법" },
    { key: "보수교육", label: "보수교육·교육 일정" },
    { key: "직원교육", label: "직원교육 실시·안내" },
    { key: "직원회의", label: "직원회의 실시·안내" },
  ];
  const BENEF_CATS = [
    { key: "건강기능", label: "건강·기능 상태" },
    { key: "식사수면배변", label: "식사·수면·배변" },
    { key: "서비스만족", label: "서비스 만족·요양보호사 의견" },
    { key: "욕구건의", label: "수급자·보호자 욕구·건의" },
    { key: "급여변경", label: "급여 변경 필요 여부" },
  ];
  const LEVELS = [
    { level: 0, label: "양호·없음" },
    { level: 1, label: "약간 있음" },
    { level: 2, label: "어려움 있음", warn: true },
  ];

  const S = {
    data: null,
    wAnswers: {}, wMethod: "대면", wActionNeeded: false, wTopics: {},
    bwAnswers: {}, bwMethod: "방문", bwActionNeeded: false,
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function currentQuarter() { return Math.floor(new Date().getMonth() / 3) + 1; }

  async function refresh() {
    S.data = await window.app.dataLoad();
    renderAll();
  }

  function renderAll() {
    // 설정
    $("cfgCenter").value = S.data.center.name || "";
    $("cfgCounselor").value = S.data.center.counselorName || "";
    $("cfgStartMonth").value = S.data.center.startMonth || "";

    renderStaffRoster();
    renderStaffSelect();
    renderStaffManage();
    renderStaffActions();
    renderBenefRoster();
    renderBenefSelect();
    renderBenefManage();
    renderCaregiverAlerts();
    renderCaregiverChangeSelect();
    renderMeetingPanel();
    renderTrainingPanel();
    renderTrainingPlans();
    renderLaborPanel();
    renderSteeringPanel();
    renderCasePanel();
  }

  /* ── 탭 전환 ─────────────────────────────────────────────── */
  function setMode(mode) {
    $("panelStaff").hidden = mode !== "staff";
    $("panelBenef").hidden = mode !== "benef";
    $("panelMeeting").hidden = mode !== "meeting";
    $("panelTraining").hidden = mode !== "training";
    $("panelLabor").hidden = mode !== "labor";
    $("panelSteering").hidden = mode !== "steering";
    $("panelCase").hidden = mode !== "case";
    $("panelChange").hidden = mode !== "change";
    $("panelSettings").hidden = mode !== "settings";
    ["modeStaff", "modeBenef", "modeMeeting", "modeTraining", "modeLabor", "modeSteering", "modeCase", "modeChange", "modeSettings"].forEach(function (id) { $(id).classList.remove("active"); });
    $({ staff: "modeStaff", benef: "modeBenef", meeting: "modeMeeting", training: "modeTraining", labor: "modeLabor", steering: "modeSteering", case: "modeCase", change: "modeChange", settings: "modeSettings" }[mode]).classList.add("active");
  }
  $("modeStaff").onclick = function () { setMode("staff"); };
  $("modeBenef").onclick = function () { setMode("benef"); };
  $("modeMeeting").onclick = function () { setMode("meeting"); };
  $("modeTraining").onclick = function () { setMode("training"); };
  $("modeLabor").onclick = function () { setMode("labor"); };
  $("modeSteering").onclick = function () { setMode("steering"); };
  $("modeCase").onclick = function () { setMode("case"); };
  $("modeChange").onclick = function () { setMode("change"); loadChange(); };
  $("modeSettings").onclick = function () { setMode("settings"); };

  function setStaffView(view) {
    ["Roster", "Write", "Manage", "Actions"].forEach(function (v) { $("st" + v).hidden = v.toLowerCase() !== view; });
    ["stTabRoster", "stTabWrite", "stTabManage", "stTabActions"].forEach(function (id) { $(id).classList.remove("active"); });
    $({ roster: "stTabRoster", write: "stTabWrite", manage: "stTabManage", actions: "stTabActions" }[view]).classList.add("active");
  }
  $("stTabRoster").onclick = function () { setStaffView("roster"); };
  $("stTabWrite").onclick = function () { setStaffView("write"); };
  $("stTabManage").onclick = function () { setStaffView("manage"); };
  $("stTabActions").onclick = function () { setStaffView("actions"); };

  function setBenefView(view) {
    ["Roster", "Write", "Manage"].forEach(function (v) { $("be" + v).hidden = v.toLowerCase() !== view; });
    ["beTabRoster", "beTabWrite", "beTabManage"].forEach(function (id) { $(id).classList.remove("active"); });
    $({ roster: "beTabRoster", write: "beTabWrite", manage: "beTabManage" }[view]).classList.add("active");
  }
  $("beTabRoster").onclick = function () { setBenefView("roster"); };
  $("beTabWrite").onclick = function () { setBenefView("write"); };
  $("beTabManage").onclick = function () { setBenefView("manage"); };

  /* ── 직원 · 현황 ─────────────────────────────────────────── */
  let editingStaffId = null;

  // startMonth(YYYY-MM) 이전 분기는 아직 입사 전이므로 '놓침'으로 안 친다.
  function startedBefore(s, year, quarter) {
    if (!s.startMonth) return true;
    const parts = s.startMonth.split("-").map(Number);
    const sy = parts[0], sm = parts[1];
    if (!sy || !sm) return true;
    const qEndMonth = quarter * 3;
    return year * 12 + qEndMonth >= sy * 12 + sm;
  }

  function renderStaffRoster() {
    const year = new Date().getFullYear();
    const quarter = currentQuarter();
    $("stQuarterLabel").textContent = "(" + year + "년, 지금은 " + quarter + "분기)";

    const body = $("stRosterBody");
    body.innerHTML = "";
    const missedList = []; // {name, quarters:[1,2,...]}
    const showLeft = $("stShowLeft").checked;
    for (const s of S.data.staff) {
      if (s.left && !showLeft) continue;
      const consults = S.data.staffConsults.filter(function (c) { return c.staffId === s.id; });
      const doneQ = {};
      const missedQ = {};
      const staffMissed = [];
      for (const qn of [1, 2, 3, 4]) {
        doneQ[qn] = consults.some(function (c) { return c.year === year && c.quarter === qn; });
        // '지나간 분기'만 놓침으로 본다: 이미 끝난 분기(qn < 지금 분기)이고, 그때 이미 입사한 상태인데 완료 기록이 없는 경우.
        missedQ[qn] = !s.left && qn < quarter && !doneQ[qn] && startedBefore(s, year, qn);
        if (missedQ[qn]) staffMissed.push(qn + "분기");
      }
      if (staffMissed.length) missedList.push(s.name + "(" + staffMissed.join(",") + ")");
      const last = consults.slice().sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); })[0];
      const q = function (n) {
        const cls = doneQ[n] ? "yes" : (missedQ[n] ? "missed" : "no");
        const mark = doneQ[n] ? "✓" : (missedQ[n] ? "✕" : "·");
        return '<span class="q ' + cls + '">' + mark + "</span>";
      };
      const tr = document.createElement("tr");
      if (s.left) tr.style.opacity = "0.55";
      const nameCell = esc(s.name) + (s.profileId ? ' <span title="오샘케어 직원과 연결됨">🔗</span>' : "") + (s.left ? ' <span class="hint">(퇴사' + (s.leftAt ? " " + esc(s.leftAt) : "") + ")</span>" : "");

      if (editingStaffId === s.id) {
        tr.innerHTML =
          "<td>" + nameCell + "</td>" +
          '<td><input type="text" class="edit-phone" value="' + esc(s.phone || "") + '" style="width:110px"></td>' +
          '<td><input type="text" class="edit-bene" value="' + esc(s.beneficiaryName || "") + '" style="width:90px"></td>' +
          '<td><input type="month" class="edit-start" value="' + esc(s.startMonth || "") + '" style="width:120px"></td>' +
          "<td>" + q(1) + "</td><td>" + q(2) + "</td><td>" + q(3) + "</td><td>" + q(4) + "</td>" +
          "<td>" + esc(last ? last.date : "-") + "</td>" +
          '<td><button class="small primary" data-save="' + s.id + '">저장</button> ' +
          '<button class="small" data-cancel="1">취소</button></td>';
      } else {
        tr.innerHTML =
          "<td>" + nameCell + "</td><td>" + esc(s.phone || "-") + "</td><td>" + esc(s.beneficiaryName || "-") + "</td>" +
          "<td>" + esc(s.startMonth || "-") + "</td>" +
          "<td>" + q(1) + "</td><td>" + q(2) + "</td><td>" + q(3) + "</td><td>" + q(4) + "</td>" +
          "<td>" + esc(last ? last.date : "-") + "</td>" +
          "<td>" + (s.left ? "" : "<button class=\"small\" data-write=\"" + s.id + "\">상담작성</button> ") +
          "<button class=\"small\" data-edit=\"" + s.id + "\">수정</button> " +
          "<button class=\"small\" data-left=\"" + s.id + "\">" + (s.left ? "복귀" : "퇴사") + "</button> " +
          "<button class=\"small\" data-del=\"" + s.id + "\">삭제</button></td>";
      }
      body.appendChild(tr);
    }

    const banner = $("missedBanner");
    if (missedList.length) {
      banner.style.display = "block";
      banner.innerHTML = "⚠ 지난 분기 상담을 놓친 선생님 " + missedList.length + "명: " + missedList.map(esc).join(", ");
    } else {
      banner.style.display = "none";
      banner.textContent = "";
    }

    body.querySelectorAll("[data-write]").forEach(function (btn) {
      btn.onclick = function () {
        setStaffView("write");
        $("wName").value = btn.dataset.write;
        onWNameChange();
      };
    });
    body.querySelectorAll("[data-left]").forEach(function (btn) {
      btn.onclick = async function () {
        const s = S.data.staff.find(function (x) { return x.id === btn.dataset.left; });
        if (!s) return;
        if (!s.left && !confirm(s.name + " 선생님을 퇴사로 표시할까요? (상담기록은 남고, 지난 분기 놓침 알림에서 빠집니다)")) return;
        S.data = await window.app.staffUpdate(s.id, s.left ? { left: false, leftAt: "", leftNote: "" } : { left: true, leftAt: new Date().toISOString().slice(0, 10), leftNote: "직접 표시" });
        renderAll();
      };
    });
    body.querySelectorAll("[data-edit]").forEach(function (btn) {
      btn.onclick = function () { editingStaffId = btn.dataset.edit; renderStaffRoster(); };
    });
    body.querySelectorAll("[data-cancel]").forEach(function (btn) {
      btn.onclick = function () { editingStaffId = null; renderStaffRoster(); };
    });
    body.querySelectorAll("[data-save]").forEach(function (btn) {
      btn.onclick = async function () {
        const tr2 = btn.closest("tr");
        const patch = {
          phone: tr2.querySelector(".edit-phone").value.trim(),
          beneficiaryName: tr2.querySelector(".edit-bene").value.trim(),
          startMonth: tr2.querySelector(".edit-start").value,
        };
        S.data = await window.app.staffUpdate(btn.dataset.save, patch);
        editingStaffId = null;
        renderAll();
      };
    });
    body.querySelectorAll("[data-del]").forEach(function (btn) {
      btn.onclick = async function () {
        if (!confirm("이 직원을 삭제할까요? (상담기록은 남습니다)")) return;
        S.data = await window.app.staffDelete(btn.dataset.del);
        renderAll();
      };
    });
  }

  $("stShowLeft").onchange = function () { renderStaffRoster(); };

  function linkSummaryHtml(pl) {
    const li = function (arr, f) { return arr.map(function (x) { return "<li>" + f(x) + "</li>"; }).join(""); };
    let h = "<b>비교 결과</b><ul>";
    h += "<li>이미 연결됨 " + pl.alreadyLinked.length + "명 · 새로 연결 " + pl.links.length + "명</li>";
    if (pl.toAdd.length) h += "<li>오샘케어에는 재직 중인데 센터 명단에 없음(추가 대상) " + pl.toAdd.length + "명: " + pl.toAdd.map(function (a) { return esc(a.name); }).join(", ") + "</li>";
    if (pl.leaveNow.length) h += "<li>오샘케어에서 퇴사 처리됨(센터에도 퇴사 표시) " + pl.leaveNow.length + "명: " + pl.leaveNow.map(function (a) { return esc(a.name); }).join(", ") + "</li>";
    if (pl.fillStart.length) h += "<li>입사일로 시작월을 채울 수 있음 " + pl.fillStart.length + "명</li>";
    h += "</ul>";
    if (pl.centerOnly.length) {
      h += "<b>센터 명단에만 있는 직원 " + pl.centerOnly.length + "명</b> (오샘케어에 없음 — 퇴사했다면 줄의 「퇴사」 버튼으로 표시하세요. 자동으로 바꾸지 않습니다)<ul>" +
        li(pl.centerOnly, function (x) { return esc(x.name) + (x.phone ? " " + esc(x.phone) : "") + " · 상담기록 " + x.consults + "건"; }) + "</ul>";
    }
    if (pl.duplicates.length) {
      h += "<b>같은 사람이 두 줄로 들어 있는 듯한 직원 " + pl.duplicates.length + "명</b> (오샘케어에서는 한 명인데 센터 명단에 같은 이름이 또 있음 — 상담기록이 없는 줄은 「삭제」로 정리하세요)<ul>" +
        li(pl.duplicates, function (x) { return esc(x.name) + (x.phone ? " " + esc(x.phone) : " (전화번호 없음)") + " · 상담기록 " + x.consults + "건"; }) + "</ul>";
    }
    if (pl.conflicts.length) h += "<b>확인이 필요한 줄 " + pl.conflicts.length + "건</b><ul>" + li(pl.conflicts, function (x) { return esc(x.name) + " — " + esc(x.why); }) + "</ul>";
    return h;
  }

  $("stLinkBtn").onclick = async function () {
    const box = $("stLinkBox");
    box.style.display = "block";
    box.textContent = "오샘케어 직원 목록을 읽는 중…";
    try {
      const pl = await window.app.staffLinkPreview();
      const nothing = !pl.links.length && !pl.toAdd.length && !pl.leaveNow.length && !pl.fillStart.length;
      box.innerHTML = linkSummaryHtml(pl) +
        (nothing ? "" : '<div class="row" style="margin-top:8px"><label class="hint"><input type="checkbox" id="stLinkAdd" checked /> 재직 중인 새 직원도 센터 명단에 추가</label>' +
          '<button class="primary" id="stLinkApply">적용</button></div>');
      if (!nothing) {
        $("stLinkApply").onclick = async function () {
          this.disabled = true;
          try {
            const r = await window.app.staffLinkApply({ add: $("stLinkAdd").checked, leave: true });
            S.data = r.data;
            renderAll();
            box.innerHTML = "<b>적용했습니다.</b> 새로 연결 " + r.done.linked + "명 · 전화번호 채움 " + r.done.phone + "명 · 시작월 채움 " + r.done.start + "명 · 새로 추가 " + r.done.added + "명 · 퇴사 표시 " + r.done.left + "명" + linkSummaryHtml(r.plan);
          } catch (e) { box.textContent = "적용하지 못했습니다: " + (e && e.message || e); }
        };
      }
    } catch (e) { box.textContent = "비교하지 못했습니다: " + (e && e.message || e); }
  };

  $("stExportStatus").onclick = async function () {
    const p = await window.app.exportStaffStatusXlsx(new Date().getFullYear());
    if (p) window.app.openPath(p);
  };

  $("stAdd").onclick = async function () {
    const name = $("stName").value.trim();
    if (!name) return;
    S.data = await window.app.staffAdd({
      name: name, phone: $("stPhone").value.trim(), beneficiaryName: $("stBeneName").value.trim(),
      startMonth: $("stStart").value || "",
    });
    $("stName").value = ""; $("stPhone").value = ""; $("stBeneName").value = ""; $("stStart").value = "";
    renderAll();
  };
  $("stDownloadTemplate").onclick = async function () {
    const p = await window.app.downloadStaffTemplate();
    if (p) window.app.openPath(p);
  };

  let legacyFolder = null, legacyRoster = null;
  function refreshLegacyBtn() { $("legacyImport").disabled = !legacyFolder; }
  $("pickLegacyFolder").onclick = async function () {
    const p = await window.app.chooseLegacyFolder();
    if (!p) return;
    legacyFolder = p;
    $("legacyFolderPath").textContent = p;
    refreshLegacyBtn();
  };
  $("pickLegacyRoster").onclick = async function () {
    const p = await window.app.chooseLegacyRoster();
    if (!p) return;
    legacyRoster = p;
    $("legacyRosterPath").textContent = p;
  };
  const legacyLogBox = $("legacyLog");
  window.app.onLegacyLog(function (log) {
    legacyLogBox.style.display = "block";
    const line = document.createElement("div");
    line.textContent = log.text;
    if (log.kind === "ok") line.style.color = "var(--pine-deep)";
    legacyLogBox.appendChild(line);
    legacyLogBox.scrollTop = legacyLogBox.scrollHeight;
  });
  $("legacyImport").onclick = async function () {
    if (!legacyFolder) return;
    legacyLogBox.innerHTML = "";
    legacyLogBox.style.display = "block";
    $("legacyImport").disabled = true;
    S.data = await window.app.importLegacyRecords({ folder: legacyFolder, rosterPath: legacyRoster });
    $("legacyImport").disabled = false;
    renderAll();
  };
  $("stBulkAdd").onclick = async function () {
    const text = $("stBulk").value;
    if (!text.trim()) return;
    const r = await window.app.bulkAddStaffText(text);
    S.data = r.data; $("stBulk").value = "";
    renderAll();
    alert(r.added + "명 추가되었습니다.");
  };
  $("stImportExcel").onclick = async function () {
    const r = await window.app.importStaffExcel();
    if (!r) return;
    S.data = r.data;
    renderAll();
    alert(r.added + "명 추가됨 (엑셀 " + r.total + "행 중)");
  };

  /* ── 직원 상담 작성 ──────────────────────────────────────── */
  function renderStaffSelect() {
    const sel = $("wName");
    const cur = sel.value;
    sel.innerHTML = S.data.staff.length
      ? S.data.staff.filter(function (s) { return !s.left; }).map(function (s) { return '<option value="' + s.id + '">' + esc(s.name) + "</option>"; }).join("")
      : '<option value="">직원을 먼저 등록하세요</option>';
    if (cur) sel.value = cur;
  }

  function renderCategoryBlocks(container, cats, answers, onChange) {
    container.innerHTML = "";
    for (const cat of cats) {
      if (!answers[cat.key]) answers[cat.key] = { level: 0, note: "" };
      const div = document.createElement("div");
      div.className = "cat";
      div.innerHTML =
        "<b>" + esc(cat.label) + "</b>" +
        '<div class="row" style="margin:8px 0">' +
        LEVELS.map(function (lv) {
          return '<button type="button" class="level" data-cat="' + cat.key + '" data-level="' + lv.level + '">' + lv.label + "</button>";
        }).join("") +
        "</div>" +
        '<input type="text" data-note="' + cat.key + '" placeholder="예) 팔목이 아프지만 병원 갈 정도는 아니다" style="width:100%" />';
      container.appendChild(div);
    }
    function paint() {
      container.querySelectorAll("[data-cat]").forEach(function (btn) {
        const k = btn.dataset.cat, lv = Number(btn.dataset.level);
        const active = answers[k].level === lv;
        btn.classList.toggle("active", active);
        btn.classList.toggle("warn", active && lv === 2);
      });
    }
    container.querySelectorAll("[data-cat]").forEach(function (btn) {
      btn.onclick = function () {
        answers[btn.dataset.cat].level = Number(btn.dataset.level);
        paint();
        if (onChange) onChange();
      };
    });
    container.querySelectorAll("[data-note]").forEach(function (inp) {
      inp.value = answers[inp.dataset.note].note || "";
      inp.oninput = function () { answers[inp.dataset.note].note = inp.value; };
    });
    paint();
  }

  function onWNameChange() {
    const staffId = $("wName").value;
    const consults = S.data.staffConsults.filter(function (c) { return c.staffId === staffId; });
    const last = consults.slice().sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); })[0];
    const box = $("wPrevBox");
    if (last) {
      box.hidden = false;
      box.textContent = "[참고] 지난 상담(" + last.year + "년 " + last.quarter + "분기, " + (last.date || "") + "): " +
        (last.content || "").slice(0, 200) + (last.content && last.content.length > 200 ? "…" : "");
    } else {
      box.hidden = true;
    }
    const staff = S.data.staff.find(function (s) { return s.id === staffId; });
    if (staff && !$("wAuthor").value) $("wAuthor").value = S.data.center.counselorName || "";
    wSeed = 0;
  }
  $("wName").onchange = onWNameChange;

  $("wYear").value = new Date().getFullYear();
  $("wQuarter").value = String(currentQuarter());
  $("wDate").value = new Date().toISOString().slice(0, 10);

  function setMethod(prefix, method) {
    S[prefix + "Method"] = method;
    const visitBtn = prefix === "w" ? $("wMethodVisit") : $("bwMethodVisit");
    const phoneBtn = prefix === "w" ? $("wMethodPhone") : $("bwMethodPhone");
    const visitVal = prefix === "w" ? "대면" : "방문";
    visitBtn.classList.toggle("active", method === visitVal);
    phoneBtn.classList.toggle("active", method === "유선");
  }
  $("wMethodVisit").onclick = function () { setMethod("w", "대면"); };
  $("wMethodPhone").onclick = function () { setMethod("w", "유선"); };
  setMethod("w", "대면");

  function renderTopics() {
    const box = $("wTopics");
    box.innerHTML = STAFF_TOPICS.map(function (t) {
      return '<label><input type="checkbox" data-topic="' + t.key + '"> ' + esc(t.label) + "</label>";
    }).join("");
    box.querySelectorAll("[data-topic]").forEach(function (cb) {
      cb.onchange = function () { S.wTopics[cb.dataset.topic] = cb.checked; };
    });
  }
  renderTopics();
  renderCategoryBlocks($("wCats"), STAFF_CATS, S.wAnswers);

  let wSeed = 0;
  function requireStaff() {
    const staffId = $("wName").value;
    const staff = S.data.staff.find(function (s) { return s.id === staffId; });
    if (!staff) { alert("직원을 먼저 선택해 주세요."); return null; }
    return staff;
  }
  async function composeStaffDraft() {
    const staff = requireStaff();
    if (!staff) return;
    const topics = Object.keys(S.wTopics).filter(function (k) { return S.wTopics[k]; });
    const content = await window.app.composeStaffDraft({
      name: staff.name, year: Number($("wYear").value), quarter: Number($("wQuarter").value),
      method: S.wMethod, answers: S.wAnswers, topics: topics, seed: wSeed, actionNeeded: S.wActionNeeded,
    });
    $("wContent").value = content;
  }
  $("wCompose").onclick = function () { wSeed = 0; composeStaffDraft(); };

  // "예시 상황 불러오기"는 실제로 겪은 일이 확인되지 않은 이상 자동으로 넣지
  // 않기로 했으므로, 이 버튼을 눌렀을 때만 무작위 예시 주제를 보여준다.
  async function composeStaffExampleDraft() {
    const staff = requireStaff();
    if (!staff) return;
    const topics = Object.keys(S.wTopics).filter(function (k) { return S.wTopics[k]; });
    const content = await window.app.composeStaffExampleDraft({
      name: staff.name, year: Number($("wYear").value), quarter: Number($("wQuarter").value),
      method: S.wMethod, topics: topics, seed: wSeed, actionNeeded: S.wActionNeeded,
    });
    $("wContent").value = content;
  }
  $("wExample").onclick = function () { wSeed = 0; composeStaffExampleDraft(); };
  $("wRetry").onclick = function () { wSeed++; composeStaffExampleDraft(); };

  $("wPolish").onclick = async function () {
    $("wMsg").textContent = "Claude에게 다듬어 달라고 요청 중...";
    const r = await window.app.claudePolish($("wContent").value, "장기요양기관 요양보호사 분기별 상담일지");
    if (r.ok) { $("wContent").value = r.text; $("wMsg").textContent = "다듬기 완료."; }
    else { $("wMsg").textContent = r.error; }
  };

  function setAction(prefix, needed) {
    S[prefix + "ActionNeeded"] = needed;
    const noBtn = prefix === "w" ? $("wActionNo") : $("bwActionNo");
    const yesBtn = prefix === "w" ? $("wActionYes") : $("bwActionYes");
    const box = prefix === "w" ? $("wActionBox") : $("bwActionBox");
    noBtn.classList.toggle("active", !needed);
    yesBtn.classList.toggle("active", needed);
    yesBtn.classList.toggle("warn", needed);
    box.hidden = !needed;
  }
  $("wActionNo").onclick = function () { setAction("w", false); };
  $("wActionYes").onclick = function () { setAction("w", true); };
  setAction("w", false);

  $("wSave").onclick = async function () {
    const staffId = $("wName").value;
    const staff = S.data.staff.find(function (s) { return s.id === staffId; });
    if (!staff) { alert("직원을 먼저 선택해 주세요."); return; }
    const record = {
      staffId: staffId, year: Number($("wYear").value), quarter: Number($("wQuarter").value),
      date: $("wDate").value, method: S.wMethod, author: $("wAuthor").value,
      items: S.wAnswers, topics: Object.keys(S.wTopics).filter(function (k) { return S.wTopics[k]; }),
      content: $("wContent").value, actionNeeded: S.wActionNeeded, actionPlan: $("wActionPlan").value,
    };
    S.data = await window.app.staffConsultSave(record);
    $("wMsg").textContent = "저장되었습니다.";
    renderAll();
  };

  $("wExportHml").onclick = async function () {
    const staffId = $("wName").value;
    const staff = S.data.staff.find(function (s) { return s.id === staffId; });
    if (!staff) { alert("직원을 먼저 선택해 주세요."); return; }
    const p = await window.app.exportStaffHml({
      name: staff.name, year: Number($("wYear").value), quarter: Number($("wQuarter").value),
      dob: staff.dob || "", author: $("wAuthor").value,
      content: $("wContent").value, action: $("wActionPlan").value,
    });
    if (p) { $("wMsg").textContent = "저장됨: " + p; window.app.openPath(p); }
  };

  /* ── 직원 상담 관리 / 조치 관리 ──────────────────────────── */
  function renderStaffManage() {
    const body = $("stManageBody");
    body.innerHTML = "";
    const rows = S.data.staffConsults.slice().sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); });
    for (const c of rows) {
      const staff = S.data.staff.find(function (s) { return s.id === c.staffId; }) || { name: "(삭제됨)" };
      const tr = document.createElement("tr");
      tr.innerHTML =
        "<td>" + esc(staff.name) + "</td><td>" + c.year + "." + c.quarter + "분기</td><td>" + esc(c.date) + "</td>" +
        "<td>" + esc(c.method) + "</td><td>" + (c.actionNeeded ? "필요" : "-") + "</td>" +
        "<td><button class=\"small\" data-del=\"" + c.id + "\">삭제</button></td>";
      body.appendChild(tr);
    }
    body.querySelectorAll("[data-del]").forEach(function (btn) {
      btn.onclick = async function () {
        if (!confirm("삭제할까요?")) return;
        S.data = await window.app.staffConsultDelete(btn.dataset.del);
        renderAll();
      };
    });
  }
  function renderStaffActions() {
    const body = $("stActionsBody");
    body.innerHTML = "";
    const rows = S.data.staffConsults.filter(function (c) { return c.actionNeeded; });
    for (const c of rows) {
      const staff = S.data.staff.find(function (s) { return s.id === c.staffId; }) || { name: "(삭제됨)" };
      const tr = document.createElement("tr");
      tr.innerHTML = "<td>" + esc(staff.name) + "</td><td>" + c.year + "." + c.quarter + "분기</td><td>" + esc(c.actionPlan || "") + "</td><td></td>";
      body.appendChild(tr);
    }
  }

  /* ── 수급자 · 현황 ───────────────────────────────────────── */
  const CAREGIVER_CHANGE_REASON = "급여제공직원 변경 후 상담(14일 내)";

  // 지표19②: 담당 요양보호사가 바뀐 날로부터 14일 이내에 그 사유로 상담이
  // 기록되었는지 계산한다. 처음 등록 시 배정된 요양보호사는 "변경"이 아니므로
  // caregiverHistory가 2건 이상(=실제 교체가 있었음) 이어야 기한을 계산한다.
  function caregiverDeadlineInfo(b) {
    const hist = b.caregiverHistory || [];
    if (hist.length < 2) return null;
    const last = hist[hist.length - 1];
    if (!last.changedAt) return null;
    const changed = new Date(last.changedAt + "T00:00:00");
    const due = new Date(changed.getTime() + 14 * 24 * 60 * 60 * 1000);
    const done = S.data.beneficiaryConsults.some(function (c) {
      return c.beneficiaryId === b.id && c.reason === CAREGIVER_CHANGE_REASON && c.date && c.date >= last.changedAt;
    });
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const daysLeft = Math.round((due - today) / (24 * 60 * 60 * 1000));
    return {
      caregiverName: last.caregiverName, changedAt: last.changedAt,
      dueDate: due.toISOString().slice(0, 10), done: done, daysLeft: daysLeft, overdue: !done && daysLeft < 0,
    };
  }

  function renderBenefRoster() {
    const year = new Date().getFullYear(), month = new Date().getMonth() + 1;
    $("beMonthLabel").textContent = "(" + year + "년 " + month + "월)";
    const body = $("beRosterBody");
    body.innerHTML = "";
    for (const b of S.data.beneficiaries) {
      const consults = S.data.beneficiaryConsults.filter(function (c) { return c.beneficiaryId === b.id; });
      const done = consults.some(function (c) { return c.year === year && c.month === month; });
      const last = consults.slice().sort(function (a, b2) { return (b2.date || "").localeCompare(a.date || ""); })[0];
      const info = caregiverDeadlineInfo(b);
      let changeCell = "-";
      if (info) {
        changeCell = info.done
          ? '<span class="pill done">완료</span>'
          : info.overdue
            ? '<span class="pill warn">기한초과</span>'
            : '<span class="pill">D-' + info.daysLeft + '</span>';
      }
      const oneYearAgo = new Date(); oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
      const recentChanges = (b.caregiverHistory || []).filter(function (h) {
        return h.changedAt && new Date(h.changedAt + "T00:00:00") >= oneYearAgo;
      }).length;
      const frequentTag = recentChanges >= 3 ? ' <span class="pill warn" title="최근 1년 내 요양보호사 변경 ' + recentChanges + '회">변경잦음</span>' : "";
      const tr = document.createElement("tr");
      tr.innerHTML =
        "<td>" + esc(b.name) + "</td><td>" + esc(b.grade || "-") + "</td><td>" + esc(b.guardianName || "-") + "</td>" +
        "<td>" + esc(b.caregiverName || "-") + frequentTag + "</td>" +
        "<td><span class=\"pill" + (done ? " done" : "") + "\">" + (done ? "완료" : "미완료") + "</span></td>" +
        "<td>" + esc(last ? last.date : "-") + "</td>" +
        "<td>" + changeCell + "</td>" +
        "<td><button class=\"small\" data-write=\"" + b.id + "\">상담작성</button> " +
        "<button class=\"small\" data-del=\"" + b.id + "\">삭제</button></td>";
      body.appendChild(tr);
    }
    body.querySelectorAll("[data-write]").forEach(function (btn) {
      btn.onclick = function () { setBenefView("write"); $("bwName").value = btn.dataset.write; onBwNameChange(); };
    });
    body.querySelectorAll("[data-del]").forEach(function (btn) {
      btn.onclick = async function () {
        if (!confirm("이 수급자를 삭제할까요? (상담기록은 남습니다)")) return;
        S.data = await window.app.beneficiaryDelete(btn.dataset.del);
        renderAll();
      };
    });
  }

  function renderCaregiverAlerts() {
    const body = $("bcAlertBody");
    body.innerHTML = "";
    for (const b of S.data.beneficiaries) {
      const info = caregiverDeadlineInfo(b);
      if (!info || info.done) continue;
      const statusHtml = info.overdue
        ? '<span class="pill warn">기한초과(' + Math.abs(info.daysLeft) + '일 지남)</span>'
        : '<span class="pill">D-' + info.daysLeft + '</span>';
      const tr = document.createElement("tr");
      tr.innerHTML =
        "<td>" + esc(b.name) + "</td><td>" + esc(info.caregiverName || "-") + "</td>" +
        "<td>" + esc(info.changedAt) + "</td><td>" + esc(info.dueDate) + "</td>" +
        "<td>" + statusHtml + "</td>" +
        "<td><button class=\"small\" data-write=\"" + b.id + "\">상담작성</button></td>";
      body.appendChild(tr);
    }
    body.querySelectorAll("[data-write]").forEach(function (btn) {
      btn.onclick = function () {
        setBenefView("write"); $("bwName").value = btn.dataset.write; onBwNameChange();
        $("bwReason").value = CAREGIVER_CHANGE_REASON;
      };
    });
    if (!body.children.length) {
      body.innerHTML = '<tr><td colspan="6" class="hint">현재 기한 내 대응이 필요한 직원변경 상담은 없습니다.</td></tr>';
    }
  }

  function renderCaregiverChangeSelect() {
    const sel = $("bcName");
    const cur = sel.value;
    sel.innerHTML = S.data.beneficiaries.length
      ? S.data.beneficiaries.map(function (b) { return '<option value="' + b.id + '">' + esc(b.name) + "</option>"; }).join("")
      : '<option value="">수급자를 먼저 등록하세요</option>';
    if (cur) sel.value = cur;
  }

  $("beAdd").onclick = async function () {
    const name = $("beName").value.trim();
    if (!name) return;
    const caregiverName = $("beCaregiver").value.trim();
    S.data = await window.app.beneficiaryAdd({
      name: name, grade: $("beGrade").value, startMonth: $("beStart").value,
      fixedWeek: $("beWeek").value, conditions: $("beCond").value, planSummary: $("bePlan").value,
      guardianName: $("beGuardian").value, guardianRelation: $("beRelation").value,
      caregiverName: caregiverName,
      caregiverHistory: caregiverName ? [{ caregiverName: caregiverName, changedAt: new Date().toISOString().slice(0, 10) }] : [],
    });
    ["beName", "beCond", "bePlan", "beGuardian", "beRelation", "beCaregiver"].forEach(function (id) { $(id).value = ""; });
    renderAll();
  };

  $("bcDate").value = new Date().toISOString().slice(0, 10);
  $("bcSave").onclick = async function () {
    const id = $("bcName").value;
    const b = S.data.beneficiaries.find(function (x) { return x.id === id; });
    const newCaregiver = $("bcNewCaregiver").value.trim();
    const changedAt = $("bcDate").value;
    if (!b) { alert("수급자를 먼저 선택해 주세요."); return; }
    if (!newCaregiver) { alert("새 담당 요양보호사 이름을 입력해 주세요."); return; }
    if (!changedAt) { alert("변경일을 입력해 주세요."); return; }
    const history = (b.caregiverHistory || []).concat([{ caregiverName: newCaregiver, changedAt: changedAt }]);
    S.data = await window.app.beneficiaryUpdate(id, { caregiverName: newCaregiver, caregiverHistory: history });
    $("bcNewCaregiver").value = "";
    $("bcMsg").textContent = b.name + " 님의 담당 요양보호사 변경을 기록했습니다. 14일 이내 상담을 진행해 주세요.";
    renderAll();
  };
  $("beBulkAdd").onclick = async function () {
    const text = $("beBulk").value;
    if (!text.trim()) return;
    const r = await window.app.bulkAddBeneficiaryText(text);
    S.data = r.data; $("beBulk").value = "";
    renderAll();
    alert(r.added + "명 추가되었습니다.");
  };
  $("beImportExcel").onclick = async function () {
    const r = await window.app.importBeneficiaryExcel();
    if (!r) return;
    S.data = r.data; renderAll();
    alert(r.added + "명 추가됨 (엑셀 " + r.total + "행 중)");
  };
  $("beDownloadTemplate").onclick = async function () {
    const p = await window.app.downloadBeneficiaryTemplate();
    if (p) window.app.openPath(p);
  };

  /* ── 수급자 상담 작성 ────────────────────────────────────── */
  function renderBenefSelect() {
    const sel = $("bwName");
    const cur = sel.value;
    sel.innerHTML = S.data.beneficiaries.length
      ? S.data.beneficiaries.map(function (b) { return '<option value="' + b.id + '">' + esc(b.name) + "</option>"; }).join("")
      : '<option value="">수급자를 먼저 등록하세요</option>';
    if (cur) sel.value = cur;
  }
  function onBwNameChange() {
    const id = $("bwName").value;
    const consults = S.data.beneficiaryConsults.filter(function (c) { return c.beneficiaryId === id; });
    const last = consults.slice().sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); })[0];
    const box = $("bwPrevBox");
    if (last) {
      box.hidden = false;
      box.textContent = "[참고] 지난 상담(" + last.year + "." + last.month + ", " + (last.date || "") + "): " +
        (last.content || "").slice(0, 200) + (last.content && last.content.length > 200 ? "…" : "");
    } else box.hidden = true;
    if (!$("bwAuthor").value) $("bwAuthor").value = S.data.center.counselorName || "";
  }
  $("bwName").onchange = onBwNameChange;
  $("bwYear").value = new Date().getFullYear();
  $("bwMonth").value = new Date().getMonth() + 1;
  $("bwDate").value = new Date().toISOString().slice(0, 10);

  $("bwMethodVisit").onclick = function () { setMethod("bw", "방문"); };
  $("bwMethodPhone").onclick = function () { setMethod("bw", "유선"); };
  setMethod("bw", "방문");

  renderCategoryBlocks($("bwCats"), BENEF_CATS, S.bwAnswers);

  $("bwCompose").onclick = async function () {
    const id = $("bwName").value;
    const b = S.data.beneficiaries.find(function (x) { return x.id === id; });
    if (!b) { alert("수급자를 먼저 선택해 주세요."); return; }
    const content = await window.app.composeBeneficiaryDraft({
      name: b.name, year: Number($("bwYear").value), month: Number($("bwMonth").value),
      reason: $("bwReason").value, method: S.bwMethod, condition: b.conditions || "", answers: S.bwAnswers,
    });
    $("bwContent").value = content;
  };
  $("bwPolish").onclick = async function () {
    $("bwMsg").textContent = "Claude에게 다듬어 달라고 요청 중...";
    const r = await window.app.claudePolish($("bwContent").value, "장기요양기관 수급자 월별 방문상담일지");
    if (r.ok) { $("bwContent").value = r.text; $("bwMsg").textContent = "다듬기 완료."; }
    else { $("bwMsg").textContent = r.error; }
  };
  $("bwActionNo").onclick = function () { setAction("bw", false); };
  $("bwActionYes").onclick = function () { setAction("bw", true); };
  setAction("bw", false);

  $("bwSave").onclick = async function () {
    const id = $("bwName").value;
    const b = S.data.beneficiaries.find(function (x) { return x.id === id; });
    if (!b) { alert("수급자를 먼저 선택해 주세요."); return; }
    const record = {
      beneficiaryId: id, year: Number($("bwYear").value), month: Number($("bwMonth").value),
      reason: $("bwReason").value, date: $("bwDate").value, method: S.bwMethod, attendee: $("bwAttendee").value,
      author: $("bwAuthor").value, items: S.bwAnswers, content: $("bwContent").value,
      actionNeeded: S.bwActionNeeded, actionPlan: $("bwActionPlan").value,
    };
    S.data = await window.app.beneficiaryConsultSave(record);
    $("bwMsg").textContent = "저장되었습니다.";
    renderAll();
  };
  $("bwExportXlsx").onclick = function () {
    alert("엑셀 내보내기는 상담 관리 화면에서 여러 건을 한 번에 내보내는 기능으로 곧 추가할 예정입니다. 지금은 '상담 저장' 후 상담 관리 목록에서 확인해 주세요.");
  };

  function renderBenefManage() {
    const body = $("beManageBody");
    body.innerHTML = "";
    const rows = S.data.beneficiaryConsults.slice().sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); });
    for (const c of rows) {
      const b = S.data.beneficiaries.find(function (x) { return x.id === c.beneficiaryId; }) || { name: "(삭제됨)" };
      const tr = document.createElement("tr");
      tr.innerHTML =
        "<td>" + esc(b.name) + "</td><td>" + c.year + "." + c.month + "</td><td>" + esc(c.reason || "") + "</td>" +
        "<td>" + esc(c.method) + "</td><td>" + (c.actionNeeded ? "필요" : "-") + "</td>" +
        "<td><button class=\"small\" data-del=\"" + c.id + "\">삭제</button></td>";
      body.appendChild(tr);
    }
    body.querySelectorAll("[data-del]").forEach(function (btn) {
      btn.onclick = async function () {
        if (!confirm("삭제할까요?")) return;
        S.data = await window.app.beneficiaryConsultDelete(btn.dataset.del);
        renderAll();
      };
    });
  }

  /* ── 직원회의 · 직원교육 (공통 연도별·월별 현황판) ───────────── */
  // 기록에 등장하는 가장 이른 연도부터 올해까지 전부 한 화면에 보여준다.
  // (연도를 직접 골라야만 지난 기록의 체크가 보이면 "가져왔는데도 체크가
  // 안 된다"는 오해가 생기기 쉬워, 연도 선택 없이 전체를 표시하도록 했다.)
  function yearRange(records) {
    const curYear = new Date().getFullYear();
    const years = records.map(function (r) { return r.year; }).filter(Boolean);
    const minY = years.length ? Math.min(curYear, Math.min.apply(null, years)) : curYear;
    const maxY = years.length ? Math.max(curYear, Math.max.apply(null, years)) : curYear;
    const out = [];
    for (let y = maxY; y >= minY; y--) out.push(y);
    return out;
  }

  function renderMonthGridMulti(bodyEl, bannerEl, records, label) {
    const now = new Date();
    const curYear = now.getFullYear(), curMonth = now.getMonth() + 1;
    bodyEl.innerHTML = "";
    const missedByYear = [];
    for (const year of yearRange(records)) {
      const missed = [];
      let html = "<td><b>" + year + "년</b></td>";
      for (let m = 1; m <= 12; m++) {
        const done = records.some(function (r) { return r.year === year && r.month === m; });
        const isPast = year < curYear || (year === curYear && m < curMonth);
        const cls = done ? "yes" : (isPast ? "missed" : "no");
        const mark = done ? "✓" : (isPast ? "✕" : "·");
        if (isPast && !done) missed.push(m + "월");
        html += '<td><span class="q ' + cls + '">' + mark + "</span></td>";
      }
      const tr = document.createElement("tr");
      tr.innerHTML = html;
      bodyEl.appendChild(tr);
      if (missed.length) missedByYear.push(year + "년(" + missed.join(",") + ")");
    }
    if (missedByYear.length) {
      bannerEl.style.display = "block";
      bannerEl.innerHTML = "⚠ " + label + " 놓친 달: " + missedByYear.join(" / ");
    } else {
      bannerEl.style.display = "none";
      bannerEl.textContent = "";
    }
  }

  function renderRecordList(bodyEl, records, year, onDelete) {
    bodyEl.innerHTML = "";
    const rows = records.filter(function (r) { return r.year === year; })
      .sort(function (a, b) { return a.month - b.month; });
    for (const r of rows) {
      const tr = document.createElement("tr");
      const preview = (r.content || "").replace(/\n/g, " ").slice(0, 60);
      tr.innerHTML =
        "<td>" + r.month + "월</td><td>" + esc(r.dateText || "-") + "</td>" +
        "<td>" + esc(preview) + (preview.length >= 60 ? "…" : "") + "</td>" +
        "<td><button class=\"small\" data-del=\"" + r.id + "\">삭제</button></td>";
      bodyEl.appendChild(tr);
    }
    bodyEl.querySelectorAll("[data-del]").forEach(function (btn) {
      btn.onclick = async function () {
        if (!confirm("삭제할까요?")) return;
        S.data = await onDelete(btn.dataset.del);
        renderAll();
      };
    });
  }

  // renderRecordList 와 같은 역할이지만, month 대신 quarter/half 등 다른
  // 주기 필드를 쓰는 기록(노사협의회·운영위원회)에 쓴다.
  function renderRecordList2(bodyEl, records, year, periodKey, periodSuffix, onDelete) {
    bodyEl.innerHTML = "";
    const rows = records.filter(function (r) { return r.year === year; })
      .sort(function (a, b) { return a[periodKey] - b[periodKey]; });
    for (const r of rows) {
      const tr = document.createElement("tr");
      const preview = (r.content || "").replace(/\n/g, " ").slice(0, 60);
      const periodText = periodKey === "half" ? (r.half === 1 ? "상반기" : "하반기") : (r[periodKey] + periodSuffix);
      tr.innerHTML =
        "<td>" + periodText + "</td><td>" + esc(r.dateText || "-") + "</td>" +
        "<td>" + esc(preview) + (preview.length >= 60 ? "…" : "") + "</td>" +
        "<td><button class=\"small\" data-del=\"" + r.id + "\">삭제</button></td>";
      bodyEl.appendChild(tr);
    }
    bodyEl.querySelectorAll("[data-del]").forEach(function (btn) {
      btn.onclick = async function () {
        if (!confirm("삭제할까요?")) return;
        S.data = await onDelete(btn.dataset.del);
        renderAll();
      };
    });
  }

  /* ── 직원회의 ─────────────────────────────────────────────── */
  function renderMeetingPanel() {
    renderMonthGridMulti($("mtGridBody"), $("mtMissedBanner"), S.data.staffMeetings, "직원회의");
    const year = Number($("mtWYear").value) || new Date().getFullYear();
    renderRecordList($("mtListBody"), S.data.staffMeetings, year, window.app.meetingDelete);
  }
  $("mtWYear").value = new Date().getFullYear();
  $("mtWMonth").value = new Date().getMonth() + 1;
  $("mtWYear").onchange = renderMeetingPanel;

  let mtSeed = 0;
  async function composeMeetingDraft() {
    const year = Number($("mtWYear").value) || new Date().getFullYear();
    const month = Number($("mtWMonth").value) || (new Date().getMonth() + 1);
    $("mtContent").value = await window.app.composeMeetingDraft({ year: year, month: month, seed: mtSeed });
  }
  $("mtCompose").onclick = function () { mtSeed = 0; composeMeetingDraft(); };
  $("mtRetry").onclick = function () { mtSeed++; composeMeetingDraft(); };

  $("mtSave").onclick = async function () {
    const record = {
      year: Number($("mtWYear").value), month: Number($("mtWMonth").value),
      facilitator: $("mtFacilitator").value.trim(),
      targetCount: Number($("mtTarget").value) || 0,
      attendCount: Number($("mtAttend").value) || 0,
      content: $("mtContent").value,
    };
    if (!record.year || !record.month) { alert("연도와 월을 입력해 주세요."); return; }
    S.data = await window.app.meetingSave(record);
    $("mtMsg").textContent = "저장되었습니다.";
    renderAll();
  };
  $("mtExportHml").onclick = async function () {
    const p = await window.app.exportMeetingHml({
      year: Number($("mtWYear").value), month: Number($("mtWMonth").value),
      facilitator: $("mtFacilitator").value.trim(),
      targetCount: Number($("mtTarget").value) || 0,
      attendCount: Number($("mtAttend").value) || 0,
      content: $("mtContent").value,
    });
    if (p) { $("mtMsg").textContent = "저장됨: " + p; window.app.openPath(p); }
  };

  /* ── 직원교육 ─────────────────────────────────────────────── */
  function renderTrainingPanel() {
    renderMonthGridMulti($("ttGridBody"), $("ttMissedBanner"), S.data.staffTrainings, "직원교육");
    const year = Number($("ttWYear").value) || new Date().getFullYear();
    renderRecordList($("ttListBody"), S.data.staffTrainings, year, window.app.trainingDelete);
  }
  $("ttWYear").value = new Date().getFullYear();
  $("ttWMonth").value = new Date().getMonth() + 1;
  $("ttWYear").onchange = renderTrainingPanel;
  $("ttGoImport").onclick = function () { setMode("meeting"); };

/* (교육일지 초안 만들기·다시 만들기는 아래 "연간 교육계획 → 초안" 블록에 있습니다.) */

  $("ttSave").onclick = async function () {
    const record = {
      year: Number($("ttWYear").value), month: Number($("ttWMonth").value),
      instructor: $("ttInstructor").value.trim(),
      content: $("ttContent").value,
    };
    if (!record.year || !record.month) { alert("연도와 월을 입력해 주세요."); return; }
    // 저장 전에 연간 교육계획의 그 달 배정과 맞는지 확인한다.
    const chk = await window.app.trainingCheck({ year: record.year, month: record.month, content: record.content });
    if (chk && !chk.noPlan && !chk.ok) {
      if (!confirm("연간 교육계획의 " + record.month + "월 배정과 다른 점이 있습니다.\n\n- " + chk.problems.join("\n- ") + "\n\n그래도 저장할까요?")) return;
    }
    S.data = await window.app.trainingSave(record);
    $("ttMsg").textContent = "저장되었습니다.";
    renderAll();
  };
  $("ttExportHml").onclick = async function () {
    const p = await window.app.exportTrainingHml({
      year: Number($("ttWYear").value), month: Number($("ttWMonth").value),
      instructor: $("ttInstructor").value.trim(),
      content: $("ttContent").value,
    });
    if (p) {
      const chk = await window.app.trainingCheck({ year: Number($("ttWYear").value), month: Number($("ttWMonth").value), content: $("ttContent").value });
      $("ttMsg").textContent = "저장됨: " + p + (chk && !chk.noPlan && !chk.ok ? " ⚠ 계획서와 다른 점: " + chk.problems.join(" / ") : "");
      window.app.openPath(p);
    }
  };

  /* ── 연간 교육계획서 ──────────────────────────────────────── */
  function renderTrainingPlans() {
    const body = $("tpListBody");
    body.innerHTML = "";
    const rows = S.data.trainingPlans.slice().sort(function (a, b) { return b.year - a.year; });
    for (const p of rows) {
      const preview = p.items && p.items.length
        ? "월별 배정 " + p.items.length + "항목 (" + (p.source === "tool" ? "이 프로그램에서 작성" : "가져옴") + ") — 교육일지 초안에 반영됨"
        : "참고용 텍스트(월별 반영 안 됨) — " + (p.rawText || "").replace(/\n/g, " ").slice(0, 40);
      const tr = document.createElement("tr");
      tr.innerHTML =
        "<td>" + p.year + "년</td><td>" + esc(preview) + "</td>" +
        "<td><button class=\"small\" data-view=\"" + p.id + "\">불러오기</button> " +
        "<button class=\"small\" data-del=\"" + p.id + "\">삭제</button></td>";
      body.appendChild(tr);
    }
    body.querySelectorAll("[data-view]").forEach(function (btn) {
      btn.onclick = function () {
        const p = S.data.trainingPlans.find(function (x) { return x.id === btn.dataset.view; });
        if (!p) return;
        $("tpYear").value = p.year;
        $("tpText").value = p.rawText || "";
      };
    });
    body.querySelectorAll("[data-del]").forEach(function (btn) {
      btn.onclick = async function () {
        if (!confirm("삭제할까요?")) return;
        S.data = await window.app.trainingPlanDelete(btn.dataset.del);
        renderAll();
      };
    });
  }
  $("tpYear").value = new Date().getFullYear();
  $("tpSave").onclick = async function () {
    const year = Number($("tpYear").value);
    if (!year) { alert("연도를 입력해 주세요."); return; }
    S.data = await window.app.trainingPlanSave({ year: year, rawText: $("tpText").value });
    renderAll();
  };
  $("tpImportHml").onclick = async function () {
    const r = await window.app.importTrainingPlanHml();
    if (!r) return;
    if (r.error) { alert(r.error); return; }
    S.data = r.data;
    renderAll();
    alert(r.year + "년 연간계획서에서 " + r.count + "개 항목을 가져왔습니다. 이제 그 해 교육일지 초안에 월별 지정 주제가 반영됩니다.");
    $("tpeYear").value = r.year; tpeLoad(false);
    if (Number($("ttWYear").value) === r.year) ttOnPeriodChange(false);
  };

  /* ── ① 연간 교육계획 작성 → ② 교육일지 초안 → ③ 저장·출력 이 한 흐름 ───────────────── */
  // 주제 목록(종류별)은 메인 프로세스(orgPlan.js)에서 한 번 받아 온다.
  let PLAN_META = null;
  async function ensurePlanMeta() { if (!PLAN_META) PLAN_META = await window.app.planTopics(); return PLAN_META; }

  // 해당 연도에서 월별 배정(items)이 있는 가장 최근 계획 (메인 프로세스의 pickPlan 과 같은 규칙)
  function planRecFor(year) {
    const list = (S.data.trainingPlans || []).filter(function (p) { return p.year === year && p.items && p.items.length; });
    list.sort(function (a, b) { return String(b.createdAt || "").localeCompare(String(a.createdAt || "")); });
    return list[0] || null;
  }

  // 「기타」: 목록에 없는 교육은 직접 적는다. 저장 값은 "기타:문구" (목록 밖의 옛 주제 이름도 기타로 보여 준다)
  const ETC = "__etc__";
  function customOf(selected) {
    if (!selected) return null;
    if (String(selected).indexOf("기타:") === 0) return String(selected).slice(3);
    const known = PLAN_META.topics.some(function (o) { return o.key === selected; });
    return known ? null : String(selected);
  }
  function topicOptionsHtml(selected, withEmpty) {
    const custom = customOf(selected);
    let html = withEmpty ? '<option value=""></option>' : "";
    ["guide", "legal", "admin"].forEach(function (kind) {
      const list = PLAN_META.topics.filter(function (o) { return o.kind === kind; });
      html += '<optgroup label="' + esc(PLAN_META.kinds[kind]) + '">';
      list.forEach(function (o) {
        html += '<option value="' + esc(o.key) + '"' + (o.key === selected ? " selected" : "") + ">" + esc(o.label) + "</option>";
      });
      html += "</optgroup>";
    });
    html += '<option value="' + ETC + '"' + (custom !== null ? " selected" : "") + ">기타 (직접 입력)</option>";
    return html;
  }
  function topicCellHtml(id, selected, withEmpty) {
    const custom = customOf(selected);
    return '<select id="' + id + '">' + topicOptionsHtml(selected, withEmpty) + "</select>" +
      '<input type="text" id="' + id + 'x" maxlength="60" placeholder="교육 이름을 직접 입력" value="' + esc(custom || "") + '" style="width:100%;margin-top:4px;' + (custom !== null ? "" : "display:none") + '">';
  }
  // 선택값을 저장 값으로: 기타면 입력한 문구("기타:문구"), 비어 있으면 ""
  function topicValue(id) {
    const v = $(id).value;
    if (v !== ETC) return v;
    const t = $(id + "x").value.replace(/\s+/g, " ").trim();
    return t ? "기타:" + t : "";
  }

  function fillPlanEditor(config) {
    const body = $("tpeBody");
    body.innerHTML = "";
    for (let m = 1; m <= 12; m++) {
      const t = (config.topics && config.topics[m]) || [];
      const tr = document.createElement("tr");
      tr.innerHTML = "<td>" + m + "월</td>" +
        "<td>" + topicCellHtml("tpeA" + m, t[0] || "", false) + "</td>" +
        "<td>" + topicCellHtml("tpeB" + m, t[1] || "", true) + "</td>" +
        "<td>" + topicCellHtml("tpeC" + m, t[2] || "", true) + "</td>";
      body.appendChild(tr);
      ["A", "B", "C"].forEach(function (c) {
        const sel = $("tpe" + c + m), inp = $("tpe" + c + m + "x");
        sel.onchange = function () {
          const on = sel.value === ETC;
          inp.style.display = on ? "" : "none";
          if (on) inp.focus();
        };
      });
    }
    $("tpeKa").value = config.kohi[0]; $("tpeKb").value = config.kohi[1];
    $("tpePa").value = config.portal[0]; $("tpePb").value = config.portal[1];
    $("tpeBm").value = config.bosu;
  }

  function readPlanEditor() {
    const topics = {};
    for (let m = 1; m <= 12; m++) {
      const a = topicValue("tpeA" + m), b = topicValue("tpeB" + m), c = topicValue("tpeC" + m);
      topics[m] = [a, b, c].filter(function (x, i, arr) { return x && arr.indexOf(x) === i; });
    }
    const num = function (id) { return Number($(id).value); };
    return {
      topics: topics, kohi: [num("tpeKa"), num("tpeKb")], portal: [num("tpePa"), num("tpePb")], bosu: num("tpeBm"),
    };
  }

  function planStatusText(r, year) {
    let s = r.registered
      ? year + "년 연간 교육계획이 저장되어 있어 불러왔습니다."
      : (r.hasRegistered
        ? year + "년에 이미 저장된 계획이 있습니다. 전년도와 다르게 새로 자동 구성한 안을 표시했습니다. [계획 저장]을 누르면 현재 저장된 계획을 이 안으로 바꿉니다."
        : year + "년 연간 교육계획이 아직 없어 전년도와 다르게 자동 구성했습니다. 확인·수정한 뒤 [계획 저장]을 눌러 주세요.");
    if (r.diff) {
      s += r.diff.changed === 0
        ? " ⚠ " + r.prevYear + "년 계획과 모든 달이 같습니다. 월별 주제를 바꿔 주세요."
        : " · " + r.prevYear + "년 계획과 다른 달: " + r.diff.changed + "개월" + (r.diff.same.length ? " (같은 달: " + r.diff.same.map(function (m) { return m + "월"; }).join(", ") + ")" : "");
    } else {
      s += " (비교할 " + r.prevYear + "년 계획이 없습니다.)";
    }
    return s;
  }

  async function tpeLoad(compose) {
    await ensurePlanMeta();
    const year = Number($("tpeYear").value) || new Date().getFullYear();
    const r = compose ? await window.app.planCompose({ year: year }) : await window.app.planGet({ year: year });
    fillPlanEditor(r.config);
    $("tpeStatus").textContent = planStatusText(r, year);
    $("tpeMsg").textContent = "";
  }
  $("tpeYear").value = new Date().getFullYear();
  $("tpeLoad").onclick = function () { tpeLoad(false); };
  $("tpeCompose").onclick = function () { tpeLoad(true); };
  $("tpeYear").onchange = function () { tpeLoad(false); };
  // 자동 구성 + 저장을 한 번에: 구성한 계획을 바로 저장하고, 그 해 교육일지가 즉시 이 계획을 따르게 한다.
  $("tpeComposeSave").onclick = async function () {
    await ensurePlanMeta();
    const year = Number($("tpeYear").value) || new Date().getFullYear();
    const r = await window.app.planCompose({ year: year });
    const sv = await window.app.planSaveConfig({ year: year, config: r.config });
    if (sv.error) { alert(sv.error); return; }
    S.data = sv.data;
    renderAll();
    fillPlanEditor(r.config);
    $("tpeStatus").textContent = year + "년 계획을 자동 구성해 저장했습니다." + (r.diff ? " · " + r.prevYear + "년 계획과 다른 달: " + r.diff.changed + "개월" : "");
    $("tpeMsg").textContent = "저장했습니다. 이제 " + year + "년 교육일지 초안이 이 계획의 월별 배정을 그대로 따릅니다.";
    if (Number($("ttWYear").value) === year) ttOnPeriodChange(true);
  };

  // 「기타」를 골랐는데 이름을 안 적은 칸이 있으면 알려 준다
  function emptyEtcCells() {
    const bad = [];
    for (let m = 1; m <= 12; m++) ["A", "B", "C"].forEach(function (c) {
      const sel = $("tpe" + c + m);
      if (sel && sel.value === ETC && !$("tpe" + c + m + "x").value.trim()) bad.push(m + "월");
    });
    return bad;
  }
  $("tpeSave").onclick = async function () {
    const year = Number($("tpeYear").value);
    if (!year) { alert("연도를 입력해 주세요."); return; }
    const emptyEtc = emptyEtcCells();
    if (emptyEtc.length) { alert("「기타」를 고른 칸에 교육 이름을 적어 주세요: " + emptyEtc.join(", ")); return; }
    const r = await window.app.planSaveConfig({ year: year, config: readPlanEditor() });
    if (r.error) { alert(r.error); return; }
    S.data = r.data;
    renderAll();
    $("tpeMsg").textContent = "저장했습니다. 이제 " + year + "년 교육일지 초안이 이 계획의 월별 배정을 그대로 따릅니다.";
    $("tpeStatus").textContent = year + "년 연간 교육계획이 저장되어 있습니다.";
    if (Number($("ttWYear").value) === year) ttOnPeriodChange(true);
  };
  $("tpeExport").onclick = async function () {
    const year = Number($("tpeYear").value);
    const p = await window.app.planExportHml({ year: year, config: readPlanEditor() });
    if (p) { $("tpeMsg").textContent = "저장됨: " + p + " (사실 확인이 필요한 곳은 붉은색 OOO입니다.)"; window.app.openPath(p); }
  };

  // ② 교육일지 작성란: 연도·월을 고르면 그 달 배정과 과거 기록을 참고한 초안이 자동으로 채워진다.
  let ttAutoText = "";
  function ttBannerHtml(year, month, basis) {
    if (!basis || !basis.hasPlan) {
      return "⚠ <b>" + year + "년 연간 교육계획이 등록되어 있지 않습니다.</b> 교육 주제는 연간 교육계획이 정하므로 임의로 채우지 않았습니다. " +
        '<button class="small" id="ttPlanAuto">이 연도 계획 자동 구성 → 저장</button> ' +
        '<button class="small" id="ttPlanGo">① 계획 작성으로 이동</button>';
    }
    const parts = basis.topics.slice();
    if (basis.online) parts.push("온라인교육 안내(" + basis.online + "과정)");
    if (basis.bosu) parts.push("보수교육 안내");
    let t = "✔ " + year + "년 연간 교육계획 기준 — " + month + "월 배정: <b>" + esc(parts.join(" + ") || "없음") + "</b>";
    if (basis.sameAsPrev) {
      t += "<br>⚠ <b>이 연도 계획이 " + basis.prevYear + "년 계획과 모든 달이 같습니다.</b> 계획서를 복사해 둔 것일 수 있으니, 위 ①에서 [계획 자동 구성]으로 새로 구성해 [계획 저장]을 눌러 주세요.";
    }
    if (basis.references && basis.references.length) {
      t += "<br>참고한 과거 기록: " + esc(basis.references.map(function (x) { return x.topic + " ← " + x.from; }).join(" / "));
    }
    return t;
  }
  function ttShowBasis(year, month, basis) {
    const box = $("ttPlanBanner");
    const warn = !basis || !basis.hasPlan;
    box.style.display = "block";
    const same = !warn && basis.sameAsPrev;
    box.style.background = warn ? "#FDEAEA" : (same ? "#FFF3DC" : "#EAF4EC");
    box.style.color = warn ? "var(--red)" : (same ? "#8a5a00" : "#2f5d3a");
    box.innerHTML = ttBannerHtml(year, month, basis);
    const auto = $("ttPlanAuto");
    if (auto) auto.onclick = async function () {
      const pc = await window.app.planCompose({ year: year });
      const sv = await window.app.planSaveConfig({ year: year, config: pc.config });
      if (sv.error) { alert(sv.error); return; }
      S.data = sv.data; renderAll();
      $("tpeYear").value = year; await tpeLoad(false);
      $("tpeMsg").textContent = "자동 구성한 " + year + "년 계획을 저장했습니다. 위 ①에서 월별 주제를 수정할 수 있습니다.";
      await composeTrainingDraft();
    };
    const go = $("ttPlanGo");
    if (go) go.onclick = function () {
      $("tpeYear").value = year; tpeLoad(true);
      $("tpeCard").scrollIntoView({ behavior: "smooth", block: "start" });
    };
  }

  let ttSeed = 0;
  async function composeTrainingDraft() {
    const year = Number($("ttWYear").value) || new Date().getFullYear();
    const month = Number($("ttWMonth").value) || (new Date().getMonth() + 1);
    const r = await window.app.composeTrainingDraft({ year: year, month: month, seed: ttSeed });
    $("ttContent").value = r.content;
    $("ttInstructor").value = r.instructor;
    ttAutoText = r.content;
    ttShowBasis(year, month, r.basis);
  }
  // 「다시 만들기」 뒤에 어디가 바뀌었는지 보여 준다(바뀐 곳이 화면 아래쪽 총평이라 눌러도 변화가 없어 보였다)
  function ttShowChange(oldText, newText) {
    const a = oldText.split("\n"), b = newText.split("\n");
    let first = -1, count = 0;
    b.forEach(function (line, i) { if (line !== a[i]) { count++; if (first < 0) first = i; } });
    const msg = $("ttBasis");
    if (first < 0) { msg.textContent = "이 달 주제에는 더 바꿀 문장이 없어 같은 글입니다."; return; }
    msg.textContent = "다른 문장으로 바꿨습니다 — 바뀐 곳 " + count + "줄(" + (ttSeed + 1) + "번째 글). 바뀐 첫 줄을 아래 글 상자에서 선택해 두었습니다. 마음에 들 때까지 다시 누를 수 있습니다.";
    const ta = $("ttContent");
    const start = b.slice(0, first).join("\n").length + (first ? 1 : 0);
    ta.focus();
    ta.setSelectionRange(start, start + b[first].length);
    ta.scrollTop = Math.max(0, ta.scrollHeight * (start / Math.max(1, newText.length)) - ta.clientHeight / 3);
    ta.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  // 연도·월이 바뀌면 자동으로 다시 불러온다. 사용자가 이미 고친 내용이 있으면 덮어쓰지 않는다.
  async function ttOnPeriodChange(force) {
    const cur = $("ttContent").value;
    if (force === true || !cur.trim() || cur === ttAutoText) { ttSeed = 0; await composeTrainingDraft(); }
    else {
      const year = Number($("ttWYear").value), month = Number($("ttWMonth").value);
      $("ttBasis").textContent = "작성 중인 내용이 있어 자동으로 바꾸지 않았습니다. [교육일지 초안 만들기]를 누르면 " + year + "년 " + month + "월 초안으로 새로 만듭니다.";
    }
  }
  $("ttWYear").addEventListener("change", function () { ttOnPeriodChange(false); });
  $("ttWMonth").addEventListener("change", function () { ttOnPeriodChange(false); });
  $("ttCompose").onclick = function () { ttSeed = 0; composeTrainingDraft(); };
  $("ttRetry").onclick = async function () {
    const cur = $("ttContent").value;
    if (cur.trim() && cur !== ttAutoText && !confirm("직접 고친 내용이 있습니다. 다른 문장의 새 초안으로 바꾸면 고친 내용이 사라집니다. 계속할까요?")) return;
    const before = cur.trim() ? cur : "";
    ttSeed++;
    await composeTrainingDraft();
    ttShowChange(before, $("ttContent").value);
  };
  $("modeTraining").addEventListener("click", function () {
    if (!$("tpeBody").children.length) tpeLoad(false);
    if (!$("ttContent").value.trim()) ttOnPeriodChange(true);
  });

  /* ── 직원회의·직원교육 과거기록 가져오기 (공통) ──────────────── */
  let orgFolder = null;
  $("orgPickFolder").onclick = async function () {
    const p = await window.app.chooseOrgLegacyFolder();
    if (!p) return;
    orgFolder = p;
    $("orgFolderPath").textContent = p;
    $("orgImport").disabled = false;
  };
  const orgLogBox = $("orgLog");
  window.app.onOrgLegacyLog(function (log) {
    orgLogBox.style.display = "block";
    const line = document.createElement("div");
    line.textContent = log.text;
    if (log.kind === "ok") line.style.color = "var(--pine-deep)";
    orgLogBox.appendChild(line);
    orgLogBox.scrollTop = orgLogBox.scrollHeight;
  });
  $("orgImport").onclick = async function () {
    if (!orgFolder) return;
    orgLogBox.innerHTML = "";
    orgLogBox.style.display = "block";
    $("orgImport").disabled = true;
    S.data = await window.app.importOrgLegacy(orgFolder);
    $("orgImport").disabled = false;
    renderAll();
  };

  /* ── 노사협의회 · 운영위원회 (공통 연도별·주기별 현황판) ─────── */
  function currentHalf() { return new Date().getMonth() < 6 ? 1 : 2; }

  function renderPeriodGridMulti(bodyEl, bannerEl, records, label, periodKey, periodLabels, currentPeriod) {
    const curYear = new Date().getFullYear();
    bodyEl.innerHTML = "";
    const missedByYear = [];
    for (const year of yearRange(records)) {
      const missed = [];
      let html = "<td><b>" + year + "년</b></td>";
      for (let p = 1; p <= periodLabels.length; p++) {
        const done = records.some(function (r) { return r.year === year && r[periodKey] === p; });
        const isPast = year < curYear || (year === curYear && p < currentPeriod);
        const cls = done ? "yes" : (isPast ? "missed" : "no");
        const mark = done ? "✓" : (isPast ? "✕" : "·");
        if (isPast && !done) missed.push(periodLabels[p - 1]);
        html += '<td><span class="q ' + cls + '">' + mark + "</span></td>";
      }
      const tr = document.createElement("tr");
      tr.innerHTML = html;
      bodyEl.appendChild(tr);
      if (missed.length) missedByYear.push(year + "년(" + missed.join(",") + ")");
    }
    if (missedByYear.length) {
      bannerEl.style.display = "block";
      bannerEl.innerHTML = "⚠ " + label + " 놓친 " + (periodKey === "quarter" ? "분기" : "반기") + ": " + missedByYear.join(" / ");
    } else {
      bannerEl.style.display = "none";
      bannerEl.textContent = "";
    }
  }

  /* ── 노사협의회 ───────────────────────────────────────────── */
  function renderLaborPanel() {
    renderPeriodGridMulti($("loGridBody"), $("loMissedBanner"), S.data.laborCouncils, "노사협의회", "quarter", ["1분기", "2분기", "3분기", "4분기"], currentQuarter());
    const year = Number($("loWYear").value) || new Date().getFullYear();
    renderRecordList2($("loListBody"), S.data.laborCouncils, year, "quarter", "분기", window.app.laborDelete);
  }
  $("loWYear").value = new Date().getFullYear();
  $("loWQuarter").value = String(currentQuarter());
  $("loWYear").onchange = renderLaborPanel;

  let loSeed = 0;
  async function composeLaborDraft() {
    const year = Number($("loWYear").value) || new Date().getFullYear();
    const quarter = Number($("loWQuarter").value) || currentQuarter();
    $("loContent").value = await window.app.composeLaborDraft({ year: year, quarter: quarter, seed: loSeed });
  }
  $("loCompose").onclick = function () { loSeed = 0; composeLaborDraft(); };
  $("loRetry").onclick = function () { loSeed++; composeLaborDraft(); };

  $("loSave").onclick = async function () {
    const record = { year: Number($("loWYear").value), quarter: Number($("loWQuarter").value), content: $("loContent").value };
    if (!record.year || !record.quarter) { alert("연도와 분기를 입력해 주세요."); return; }
    S.data = await window.app.laborSave(record);
    $("loMsg").textContent = "저장되었습니다.";
    renderAll();
  };
  $("loExportHml").onclick = async function () {
    const p = await window.app.exportLaborHml({ year: Number($("loWYear").value), quarter: Number($("loWQuarter").value), content: $("loContent").value });
    if (p) { $("loMsg").textContent = "저장됨: " + p; window.app.openPath(p); }
  };

  /* ── 운영위원회 ───────────────────────────────────────────── */
  function renderSteeringPanel() {
    renderPeriodGridMulti($("stGridBody"), $("stMissedBanner"), S.data.steeringCommittees, "운영위원회", "half", ["상반기", "하반기"], currentHalf());
    const year = Number($("stWYear").value) || new Date().getFullYear();
    renderRecordList2($("stListBody"), S.data.steeringCommittees, year, "half", "half", window.app.steeringDelete);
  }
  $("stWYear").value = new Date().getFullYear();
  $("stWHalf").value = String(currentHalf());
  $("stWYear").onchange = renderSteeringPanel;
  $("stGoImport").onclick = function () { setMode("labor"); };

  let stSeed = 0;
  async function composeSteeringDraft() {
    const year = Number($("stWYear").value) || new Date().getFullYear();
    const half = Number($("stWHalf").value) || currentHalf();
    $("stContent").value = await window.app.composeSteeringDraft({ year: year, half: half, seed: stSeed });
  }
  $("stCompose").onclick = function () { stSeed = 0; composeSteeringDraft(); };
  $("stRetry").onclick = function () { stSeed++; composeSteeringDraft(); };

  $("stSave").onclick = async function () {
    const record = { year: Number($("stWYear").value), half: Number($("stWHalf").value), content: $("stContent").value };
    if (!record.year || !record.half) { alert("연도와 반기를 입력해 주세요."); return; }
    S.data = await window.app.steeringSave(record);
    $("stMsg").textContent = "저장되었습니다.";
    renderAll();
  };
  $("stExportHml").onclick = async function () {
    const p = await window.app.exportSteeringHml({ year: Number($("stWYear").value), half: Number($("stWHalf").value), content: $("stContent").value });
    if (p) { $("stMsg").textContent = "저장됨: " + p; window.app.openPath(p); }
  };

  /* ── 노사협의회·운영위원회 과거기록 가져오기 (공통) ──────────── */
  let councilFolder = null;
  $("councilPickFolder").onclick = async function () {
    const p = await window.app.chooseCouncilLegacyFolder();
    if (!p) return;
    councilFolder = p;
    $("councilFolderPath").textContent = p;
    $("councilImport").disabled = false;
  };
  const councilLogBox = $("councilLog");
  window.app.onCouncilLegacyLog(function (log) {
    councilLogBox.style.display = "block";
    const line = document.createElement("div");
    line.textContent = log.text;
    if (log.kind === "ok") line.style.color = "var(--pine-deep)";
    councilLogBox.appendChild(line);
    councilLogBox.scrollTop = councilLogBox.scrollHeight;
  });
  $("councilImport").onclick = async function () {
    if (!councilFolder) return;
    councilLogBox.innerHTML = "";
    councilLogBox.style.display = "block";
    $("councilImport").disabled = true;
    S.data = await window.app.importCouncilLegacy(councilFolder);
    $("councilImport").disabled = false;
    renderAll();
  };

  /* ── 사례회의 ─────────────────────────────────────────────── */
  function renderCasePanel() {
    const year = Number($("caWYear").value) || new Date().getFullYear();
    const body = $("caListBody");
    body.innerHTML = "";
    const rows = S.data.caseMeetings.slice()
      .sort(function (a, b) { return (b.year - a.year) || String(a.dateText || "").localeCompare(String(b.dateText || "")); });
    for (const r of rows) {
      const preview = (r.reason || r.content || "").replace(/\n/g, " ").slice(0, 50);
      const tr = document.createElement("tr");
      tr.innerHTML =
        "<td>" + r.year + "년" + (r.period ? " " + esc(r.period) : "") + "</td>" +
        "<td>" + esc(r.dateText || "-") + "</td>" +
        "<td>" + esc(r.beneficiary || "-") + "</td>" +
        "<td>" + esc(preview) + (preview.length >= 50 ? "…" : "") + "</td>" +
        "<td><button class=\"small\" data-del=\"" + r.id + "\">삭제</button></td>";
      body.appendChild(tr);
    }
    body.querySelectorAll("[data-del]").forEach(function (btn) {
      btn.onclick = async function () {
        if (!confirm("삭제할까요?")) return;
        S.data = await window.app.caseDelete(btn.dataset.del);
        renderAll();
      };
    });
  }
  $("caWYear").value = new Date().getFullYear();

  let caSeed = 0;
  async function composeCaseDraft() {
    const year = Number($("caWYear").value) || new Date().getFullYear();
    const period = $("caWPeriod").value;
    const choices = {
      topicIndex: $("caTopic").value === "" ? undefined : Number($("caTopic").value),
      grade: $("caGrade").value,
      schedule: $("caSchedule").value,
      cohabit: $("caCohabit").value,
      trigger: $("caTrigger").value,
      guardian: $("caGuardian").value,
      risk: $("caRisk").value,
      visitAdjust: $("caVisitAdjust").value,
      beneficiary: $("caBeneficiary").value,
      centerHead: $("caCenterHead").value,
      socialWorker: $("caSocialWorker").value,
      caregiver: $("caCaregiver").value,
      meetingDate: $("caMeetingDate").value,
      timeStart: $("caTimeStart").value,
      timeEnd: $("caTimeEnd").value,
    };
    $("caContent").value = await window.app.composeCaseDraft({ year: year, period: period, seed: caSeed, choices: choices });
  }
  $("caCompose").onclick = function () { caSeed = 0; composeCaseDraft(); };
  $("caRetry").onclick = function () { caSeed++; composeCaseDraft(); };

  $("caSave").onclick = async function () {
    const meetingDate = $("caMeetingDate").value;
    const timeStart = $("caTimeStart").value;
    const timeEnd = $("caTimeEnd").value;
    const dateText = meetingDate ? meetingDate + (timeStart && timeEnd ? ` (${timeStart}~${timeEnd})` : "") : "";
    const record = {
      year: Number($("caWYear").value),
      period: $("caWPeriod").value,
      content: $("caContent").value,
      beneficiary: $("caBeneficiary").value || undefined,
      leader: $("caSocialWorker").value || $("caCenterHead").value || undefined,
      dateText: dateText || undefined,
    };
    if (!record.year) { alert("연도를 입력해 주세요."); return; }
    S.data = await window.app.caseSave(record);
    $("caMsg").textContent = "저장되었습니다.";
    renderAll();
  };
  $("caExportHml").onclick = async function () {
    const p = await window.app.exportCaseHml({
      year: Number($("caWYear").value),
      period: $("caWPeriod").value,
      content: $("caContent").value,
      beneficiary: $("caBeneficiary").value,
    });
    if (p) { $("caMsg").textContent = "저장됨: " + p; window.app.openPath(p); }
  };

  let caseFolder = null;
  $("casePickFolder").onclick = async function () {
    const p = await window.app.chooseCaseLegacyFolder();
    if (!p) return;
    caseFolder = p;
    $("caseFolderPath").textContent = p;
    $("caseImport").disabled = false;
  };
  const caseLogBox = $("caseLog");
  window.app.onCaseLegacyLog(function (log) {
    caseLogBox.style.display = "block";
    const line = document.createElement("div");
    line.textContent = log.text;
    if (log.kind === "ok") line.style.color = "var(--pine-deep)";
    caseLogBox.appendChild(line);
    caseLogBox.scrollTop = caseLogBox.scrollHeight;
  });
  $("caseImport").onclick = async function () {
    if (!caseFolder) return;
    caseLogBox.innerHTML = "";
    caseLogBox.style.display = "block";
    $("caseImport").disabled = true;
    S.data = await window.app.importCaseLegacy(caseFolder);
    $("caseImport").disabled = false;
    renderAll();
  };

  /* ── 설정 · 데이터 ───────────────────────────────────────── */
  $("cfgSave").onclick = async function () {
    const center = Object.assign({}, S.data.center, {
      name: $("cfgCenter").value, counselorName: $("cfgCounselor").value, startMonth: $("cfgStartMonth").value,
    });
    await window.app.saveCenter(center);
    S.data.center = center;
    alert("저장되었습니다.");
  };
  $("cfgCheckOnline").onclick = async function () {
    $("cfgOnlineResult").textContent = "확인 중...";
    const online = await window.app.claudeCheckOnline();
    updateOnlineBadge(online);
    $("cfgOnlineResult").textContent = online ? "온라인 상태입니다." : "오프라인 상태입니다 (인터넷 연결을 확인하세요).";
  };
  $("dataExport").onclick = async function () {
    const p = await window.app.exportDataBackup();
    if (p) { window.app.openPath(p); }
  };
  $("dataImport").onclick = async function () {
    if (!confirm("백업 파일의 기록을 현재 기록에 합칩니다(같은 기록은 백업 내용으로 바뀌고, 없는 기록은 추가됩니다). 계속할까요?")) return;
    const data = await window.app.importDataBackup();
    if (data) { S.data = data; renderAll(); alert("불러왔습니다."); }
  };
  $("syncNowBtn").onclick = async function () {
    $("syncDetail").textContent = "맞추는 중...";
    const st = await window.app.syncNow();
    await refresh();
    showSync(st);
  };

  /* ── 직원변경 14일 점검 ──────────────────────────────────── */
  S.change = null;
  async function loadChange(scan) {
    $("chMsg").textContent = scan ? "서버 일정을 읽는 중..." : "";
    try {
      S.change = scan ? await window.app.changeScan() : await window.app.changeList();
      if (scan) S.data = await window.app.dataLoad();
      $("chMsg").textContent = scan ? "점검했습니다." : "";
    } catch (e) {
      $("chMsg").textContent = "오류: " + String((e && e.message) || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, "");
    }
    renderChange();
  }
  function renderChange() {
    const c = S.change, body = $("chBody");
    body.innerHTML = "";
    if (!c) { $("chInfo").textContent = ""; return; }
    $("chInfo").textContent = c.months.length
      ? "점검에 쓴 일정: " + c.months.join(", ") + " · 변경 " + c.events.length + "건 · 오늘 " + c.today
      : "아직 점검한 일정이 없습니다. 「일정에서 변경 찾기」를 눌러 주세요.";
    const onlyOpen = $("chOnlyOpen").checked;
    const rows = c.events.filter(function (e) { return !onlyOpen || e.status === "상담 필요" || e.status === "기한 초과"; });
    const order = { "기한 초과": 0, "상담 필요": 1 };
    rows.sort(function (a, b) { return (order[a.status] != null ? order[a.status] : 5) - (order[b.status] != null ? order[b.status] : 5) || a.due.localeCompare(b.due); });
    for (const e of rows) {
      const cls = e.status === "완료" ? "pill done" : e.status === "예외" ? "pill" : "pill warn";
      const left = e.left == null ? "" : e.left >= 0 ? " (D-" + e.left + ")" : " (" + (-e.left) + "일 지남)";
      const tr = document.createElement("tr");
      tr.innerHTML =
        "<td>" + esc(e.elder) + "</td>" +
        "<td>" + esc(e.prev) + (e.prevFamily ? "(가족)" : "") + " → <b>" + esc(e.next) + "</b>" + (e.nextFamily ? "(가족)" : "") + "</td>" +
        "<td>" + esc(e.date) + "</td><td>" + esc(e.due) + esc(left) + "</td>" +
        '<td><span class="' + cls + '">' + esc(e.status) + "</span>" + (e.elapsed != null ? " " + e.elapsed + "일째" : "") + "</td>" +
        '<td><input type="date" data-cd="' + esc(e.key) + '" value="' + esc(e.manualConsult || e.consultDate || "") + '" style="width:140px" title="이미 한 상담일을 직접 적어 둘 수 있습니다(예전 한글 파일로 한 상담 등)" /></td>' +
        "<td>" + (e.hints.length ? '<span class="pill warn">' + esc(e.hints.join(" · ")) + "</span> " : "") +
          '<input type="text" data-memo="' + esc(e.key) + '" value="' + esc(e.exceptReason || e.memo || "") + '" placeholder="예외 사유·메모" style="width:170px" /></td>' +
        '<td style="white-space:nowrap"><button class="small" data-write="' + esc(e.key) + '">상담 작성</button> ' +
          '<button class="small" data-exc="' + esc(e.key) + '">' + (e.status === "예외" ? "예외 해제" : "예외 처리") + "</button></td>";
      body.appendChild(tr);
    }
    if (!body.children.length) body.innerHTML = '<tr><td colspan="8" class="hint">' + (c.events.length ? "처리할 변경이 없습니다(체크를 풀면 전체가 보입니다)." : "찾은 변경이 없습니다.") + "</td></tr>";
    const byKey = {};
    c.events.forEach(function (e) { byKey[e.key] = e; });
    const save = async function (key, patch) { S.change = await window.app.changeNote(key, patch, byKey[key]); S.data = await window.app.dataLoad(); renderChange(); };
    body.querySelectorAll("[data-cd]").forEach(function (el) { el.onchange = function () { save(el.dataset.cd, { consultDate: el.value }); }; });
    body.querySelectorAll("[data-memo]").forEach(function (el) {
      el.onchange = function () { const e = byKey[el.dataset.memo]; save(el.dataset.memo, e.status === "예외" ? { reason: el.value } : { memo: el.value }); };
    });
    body.querySelectorAll("[data-exc]").forEach(function (btn) {
      btn.onclick = function () {
        const e = byKey[btn.dataset.exc];
        if (e.status === "예외") { save(e.key, { status: "" }); return; }
        const r = prompt("예외 사유를 적어 주세요 (예: 재교체, 일반→가족, 모니터링 목적 사회복지사 변경, 오전/오후 교대)", e.memo || e.hints[0] || "");
        if (r === null) return;
        save(e.key, { status: "예외", reason: r.trim() });
      };
    });
    body.querySelectorAll("[data-write]").forEach(function (btn) {
      btn.onclick = async function () {
        const e = byKey[btn.dataset.write];
        let b = S.data.beneficiaries.find(function (x) { return x.name === e.elder; });
        if (!b) {
          if (!confirm(e.elder + " 님이 수급자 목록에 없어 먼저 등록합니다. 계속할까요?")) return;
          S.data = await window.app.beneficiaryAdd({ name: e.elder, grade: "", startMonth: "", fixedWeek: "", conditions: "", planSummary: "", guardianName: "", guardianRelation: "", caregiverName: e.next, caregiverHistory: [{ caregiverName: e.prev, changedAt: "" }, { caregiverName: e.next, changedAt: e.date }] });
          b = S.data.beneficiaries.find(function (x) { return x.name === e.elder; });
          renderAll();
        }
        setMode("benef"); setBenefView("write"); $("bwName").value = b.id; onBwNameChange();
        $("bwReason").value = CAREGIVER_CHANGE_REASON;
      };
    });
  }
  $("chScan").onclick = function () { loadChange(true); };
  $("chOnlyOpen").onchange = renderChange;

  /* ── 서버 동기화 표시 ─────────────────────────────────────── */
  S.rev = null;
  function showSync(st) {
    const el = $("syncBadge");
    if (!st) return;
    const label = st.mode === "server" ? "서버 연결됨" : st.mode === "offline" ? "서버 연결 끊김" : "서버 표 없음(이 PC만)";
    el.textContent = label + (st.pending ? " · 올릴 변경 " + st.pending + "건" : "");
    el.className = "badge-online " + (st.mode === "server" && !st.pending ? "on" : "off");
    el.title = st.lastError || "";
    const d = $("syncDetail");
    if (d) d.textContent = st.lastError ? "(" + st.lastError + ")" : "";
    if (st.notes && st.notes.length) alert(st.notes.join("\n"));
  }
  async function pollSync() {
    try {
      const st = await window.app.syncStatus();
      showSync(st);
      if (S.rev !== null && st.rev !== S.rev) {
        const ae = document.activeElement;
        // 글을 쓰는 중이면 방해하지 않고 다음 확인 때 새로 불러옵니다.
        if (!(ae && /^(TEXTAREA|INPUT|SELECT)$/.test(ae.tagName))) { await refresh(); S.rev = st.rev; }
      } else if (S.rev === null) S.rev = st.rev;
    } catch (e) { /* 다음 확인 때 다시 */ }
  }
  setInterval(pollSync, 20000);

  function updateOnlineBadge(online) {
    const el = $("onlineBadge");
    el.textContent = online ? "온라인" : "오프라인";
    el.className = "badge-online " + (online ? "on" : "off");
  }

  /* ── 시작 ────────────────────────────────────────────────── */
  setMode("staff"); setStaffView("roster"); setBenefView("roster");
  pollSync();
  refresh().then(function () {
    window.app.claudeCheckOnline().then(updateOnlineBadge);
  });
})();
