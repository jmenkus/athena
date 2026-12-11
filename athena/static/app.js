/* Athena client application — Milestone Skill Tree, Next Item CTA, Study Workbench, Clarity Drawer, Nerd Panel */
(function () {
  "use strict";

  const { renderMarkdown, esc } = window.AthenaMath;

  const state = {
    csrf: "",
    availableCourses: [],
    overview: null,
    workloadCurve: [],
    calibration: [],
    activeView: "dag",
    currentTopic: null,
    activeKpId: null,
    activeExercise: null,
    exerciseStartedAt: 0,
    usedAssistance: false,
    rubricRevealed: false,
    lastResult: null,
    milestoneChallenge: null, // { milestoneNum, title, queue: [{topic_id, top_kp_id, title}], index }
    activeSelection: null, // { kpId, blockId, text }
  };

  const isStaticBundle = document.documentElement.getAttribute("data-runtime") === "static";
  let localEngine = null;

  async function ensureLocalEngine() {
    if (!localEngine) {
      const res = await fetch("./course-pack.json");
      if (!res.ok) throw new Error(`Failed to load course-pack.json (HTTP ${res.status})`);
      const bundle = await res.json();
      localEngine = await window.AthenaLocalEngine.createLocalEngine(bundle);
    }
    return localEngine;
  }

  async function apiGet(path) {
    if (isStaticBundle) {
      const eng = await ensureLocalEngine();
      if (path === "/api/bootstrap") return eng.bootstrap();
      if (path.startsWith("/api/topic?")) {
        const id = new URLSearchParams(path.split("?")[1]).get("id");
        return eng.getTopic(id);
      }
      if (path.startsWith("/api/references/search?")) {
        const q = new URLSearchParams(path.split("?")[1]).get("q");
        return eng.searchReferences(q);
      }
      if (path === "/api/telemetry/export") return eng.exportTelemetry();
      throw new Error(`Unsupported static GET ${path}`);
    }
    const res = await fetch(path, { credentials: "same-origin" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function apiPost(path, body) {
    if (isStaticBundle) {
      const eng = await ensureLocalEngine();
      if (path === "/api/settings") return eng.updateSettings(body || {});
      if (path === "/api/exercise/next") return eng.nextExercise(body || {});
      if (path === "/api/exercise/submit") return eng.submitAttempt(body || {});
      if (path === "/api/kp/known-cold") return eng.markKnownCold(body.kp_id, body.pinned);
      if (path === "/api/clarity") return eng.clarity(body || {});
      if (path === "/api/fsrs/optimize") {
        return { updated: false, observations: 0, initial_loss: 0, final_loss: 0 };
      }
      if (path === "/api/triage/draft-upgrade") return { available: false, proposal_markdown: "" };
      throw new Error(`Unsupported static POST ${path}`);
    }
    const res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Athena-CSRF": state.csrf,
      },
      body: JSON.stringify(body || {}),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    return res.json();
  }

  function stripTopicPrefix(topicId, title) {
    let s = String(title || "").trim();
    if (s.startsWith(topicId)) {
      s = s.slice(topicId.length).replace(/^[\s.:—-]+/, "");
    }
    return s.replace(/`/g, "");
  }

  function stripModulePrefix(title) {
    return String(title || "")
      .replace(/^(?:Module\s+\d+(?:\s*\([^)]*\))?|Optional\s+Sidecar)\s*:\s*/i, "")
      .trim();
  }

  async function bootstrap() {
    const data = await apiGet("/api/bootstrap");
    state.csrf = data.csrf_token;
    state.availableCourses = data.available_courses || [];
    state.overview = data.overview;
    state.workloadCurve = data.workload_curve || [];
    state.calibration = data.calibration || [];
    applyGlobalChrome();
    renderActiveView();
  }

  function applyGlobalChrome() {
    const ov = state.overview;
    if (!ov) return;
    const settings = ov.settings;
    document.documentElement.setAttribute("data-theme", settings.theme || "academy");

    const switcher = document.getElementById("course-switcher");
    const badge = document.getElementById("course-badge");
    if (switcher && !isStaticBundle && state.availableCourses.length > 1) {
      switcher.hidden = false;
      badge.hidden = true;
      switcher.innerHTML = state.availableCourses
        .map(
          (c) =>
            `<option value="${esc(c.course_id)}" ${c.course_id === ov.course.course_id ? "selected" : ""}>${esc(c.title)} (v${esc(c.version)})</option>`
        )
        .join("");
    } else {
      if (switcher) switcher.hidden = true;
      badge.hidden = false;
      badge.textContent = `${ov.course.title} (v${ov.course.version})`;
    }
    document.getElementById("xp-pill").textContent =
      `${ov.stats.xp_today} / ${ov.stats.daily_xp_goal} XP · ${ov.stats.streak_days}d streak`;

    const aiBtn = document.getElementById("toggle-ai");
    aiBtn.classList.toggle("on", Boolean(ov.ai_active));
    const provTag = ov.ai_active_provider ? ` (${ov.ai_active_provider})` : "";
    aiBtn.textContent = ov.ai_active
      ? `AI Assist: On${provTag}`
      : settings.ai_assist_enabled
        ? "AI: Offline (Zero-LLM)"
        : "AI Assist: Paused";

    const triageBadge = document.getElementById("triage-count");
    const tCount = (ov.triage_queue || []).length;
    triageBadge.hidden = tCount === 0;
    triageBadge.textContent = String(tCount);

    const ffBtn = document.getElementById("btn-ff-feedback");
    if (ffBtn) {
      ffBtn.hidden = !isStaticBundle;
      if (isStaticBundle) {
        const nick = settings.tester_nickname ? ` (${settings.tester_nickname})` : "";
        ffBtn.textContent = `Feedback / Key${nick}`;
      }
    }
  }

  function hideSelectionPopover() {
    const pop = document.getElementById("selection-popover");
    if (pop) pop.hidden = true;
  }

  function switchView(viewName) {
    hideSelectionPopover();
    state.activeView = viewName;
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-view") === viewName);
    });
    ["dag", "study", "nerd", "triage"].forEach((v) => {
      document.getElementById(`view-${v}`).hidden = v !== viewName;
    });
    renderActiveView();
  }

  function renderActiveView() {
    if (!state.overview) return;
    if (state.activeView === "dag") renderDagView();
    else if (state.activeView === "study") renderStudyView();
    else if (state.activeView === "nerd") renderNerdView();
    else if (state.activeView === "triage") renderTriageView();
  }

  // -------------------------------------------------------------------------
  // View 1: Up Next CTA + Milestone-Normalized Visual Skill Tree
  // -------------------------------------------------------------------------

  function computeStageRows(topics) {
    const idSet = new Set(topics.map((t) => t.topic_id));
    const byId = {};
    topics.forEach((t) => {
      byId[t.topic_id] = t;
    });

    const depthMemo = {};
    function getDepth(tid, visiting = new Set()) {
      if (depthMemo[tid] !== undefined) return depthMemo[tid];
      if (visiting.has(tid)) return 0;
      visiting.add(tid);
      const t = byId[tid];
      const intraParents = ((t && t.prerequisites) || [])
        .map((p) => p.topic_id)
        .filter((pid) => idSet.has(pid));
      if (!intraParents.length) {
        depthMemo[tid] = 0;
        return 0;
      }
      const d = 1 + Math.max(...intraParents.map((pid) => getDepth(pid, new Set(visiting))));
      depthMemo[tid] = d;
      return d;
    }

    const levels = {};
    topics.forEach((t) => {
      const d = getDepth(t.topic_id);
      if (!levels[d]) levels[d] = [];
      levels[d].push(t);
    });

    // Chunk any wide row (> 3 nodes) into balanced sub-rows of at most 3 branches.
    const rows = [];
    Object.keys(levels)
      .map(Number)
      .sort((a, b) => a - b)
      .forEach((lvl) => {
        const group = levels[lvl];
        for (let i = 0; i < group.length; i += 3) {
          rows.push(group.slice(i, i + 3));
        }
      });
    return rows;
  }

  function renderTreeNodeHtml(t, hud) {
    const cleanTitle = stripTopicPrefix(t.topic_id, t.title);
    const clickable = t.node_state === "available" || t.node_state === "mastered";

    const statusBadge =
      t.node_state === "mastered"
        ? "✓ Mastered"
        : t.node_state === "available"
          ? `${t.xp} XP`
          : t.node_state === "planned"
            ? "Roadmap"
            : "Locked";

    let progressFooter = "";
    if (hud && t.kps && t.kps.length) {
      const chips = t.kps
        .map((kp) => {
          const cls = kp.due ? "due" : kp.status === "mastered" ? "mastered" : "";
          const stats =
            kp.status === "mastered"
              ? ` S=${kp.stability}d R=${Math.round(kp.retrievability * 100)}%`
              : "";
          return `<span class="kp-chip ${cls}">${esc(kp.kp_id.split(".").pop())}${stats}</span>`;
        })
        .join("");
      progressFooter = `<div class="kp-dots">${chips}</div>`;
    } else if (t.kps && t.kps.length) {
      const masteredCnt = t.kps.filter((k) => k.status === "mastered").length;
      const pips = t.kps
        .map((kp) => {
          const cls = kp.due ? "due" : kp.status === "mastered" ? "mastered" : "";
          return `<span class="kp-pip ${cls}" title="${esc(kp.title)}"></span>`;
        })
        .join("");
      progressFooter = `
        <div class="kp-pips">
          ${pips}
          <span class="mono-meta" style="margin-left:0.25rem">${masteredCnt}/${t.kps.length} parts</span>
        </div>`;
    }

    return `
      <article
        class="tree-node ${t.node_state}"
        data-node-id="${esc(t.topic_id)}"
        ${clickable ? `data-open-topic="${esc(t.topic_id)}"` : ""}
      >
        <div>
          <div class="tree-node-top">
            <span class="mono-meta">Lesson ${esc(t.topic_id)}</span>
            <span class="mono-meta">${esc(statusBadge)}</span>
          </div>
          <div class="tree-node-title">${esc(cleanTitle)}</div>
          <p class="tree-node-summary">${esc(t.summary)}</p>
        </div>
        ${progressFooter}
      </article>`;
  }

  function drawAllTreeSvgs(container, coreModules) {
    coreModules.forEach((mod, stageIdx) => {
      const stageEl = container.querySelector(`[data-tree-stage="${stageIdx}"]`);
      if (!stageEl) return;
      const svg = stageEl.querySelector(".tree-links-svg");
      if (!svg) return;

      const stageRect = stageEl.getBoundingClientRect();
      if (stageRect.width < 10 || stageRect.height < 10) return;
      svg.setAttribute("viewBox", `0 0 ${stageRect.width} ${stageRect.height}`);

      const idSet = new Set(mod.topics.map((t) => t.topic_id));
      const nodeEls = {};
      mod.topics.forEach((t) => {
        const el = stageEl.querySelector(`[data-node-id="${CSS.escape(t.topic_id)}"]`);
        if (el) nodeEls[t.topic_id] = el;
      });
      const gateEl = stageEl.querySelector(".milestone-gate");
      const pillEl = stageEl.querySelector(".tree-stage-pill");

      const paths = [];
      const addCurve = (x1, y1, x2, y2, stateKind) => {
        const dy = Math.max(18, (y2 - y1) * 0.5);
        const stroke =
          stateKind === "mastered"
            ? "#1e6b43"
            : stateKind === "active"
              ? "#223d66"
              : "#c7c0b0";
        const width = stateKind === "upcoming" ? "1.5" : "2.1";
        const dash = stateKind === "upcoming" ? 'stroke-dasharray="4 4"' : "";
        paths.push(
          `<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${(y1 + dy).toFixed(1)}, ${x2.toFixed(1)} ${(y2 - dy).toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${width}" ${dash} />`
        );
      };

      const boxAnchor = (el) => {
        const r = el.getBoundingClientRect();
        return {
          cx: r.left - stageRect.left + r.width / 2,
          top: r.top - stageRect.top,
          bottom: r.bottom - stageRect.top,
        };
      };

      const hasChildInsideStage = new Set();
      mod.topics.forEach((t) => {
        const intraParents = (t.prerequisites || [])
          .map((p) => p.topic_id)
          .filter((pid) => idSet.has(pid));

        const childEl = nodeEls[t.topic_id];
        if (!childEl) return;
        const cPos = boxAnchor(childEl);

        if (intraParents.length) {
          intraParents.forEach((pid) => {
            hasChildInsideStage.add(pid);
            const pEl = nodeEls[pid];
            if (!pEl) return;
            const pPos = boxAnchor(pEl);
            const pTopic = mod.topics.find((x) => x.topic_id === pid);
            const edgeState =
              pTopic && pTopic.node_state === "mastered"
                ? t.node_state === "mastered"
                  ? "mastered"
                  : "active"
                : "upcoming";
            addCurve(pPos.cx, pPos.bottom, cPos.cx, cPos.top, edgeState);
          });
        } else if (pillEl) {
          // Entry branch fanning out from the stage header / prior milestone spine
          const hPos = boxAnchor(pillEl);
          const edgeState =
            t.node_state === "mastered"
              ? "mastered"
              : t.node_state === "available"
                ? "active"
                : "upcoming";
          addCurve(hPos.cx, hPos.bottom + 2, cPos.cx, cPos.top, edgeState);
        }
      });

      // Normalize outgoing links: all stage leaf nodes converge into the Milestone Checkpoint Gate!
      if (gateEl) {
        const gPos = boxAnchor(gateEl);
        mod.topics.forEach((t) => {
          if (hasChildInsideStage.has(t.topic_id)) return;
          const el = nodeEls[t.topic_id];
          if (!el) return;
          const pos = boxAnchor(el);
          const edgeState =
            t.node_state === "mastered"
              ? "mastered"
              : t.node_state === "available"
                ? "active"
                : "upcoming";
          addCurve(pos.cx, pos.bottom, gPos.cx, gPos.top, edgeState);
        });
      }

      svg.innerHTML = paths.join("");
    });
  }

  function renderDagView() {
    const ov = state.overview;
    const hud = Boolean(ov.settings.nerd_hud_enabled);
    const container = document.getElementById("view-dag");
    const na = ov.next_action || {
      kind: "lesson",
      topic_id: "1.1",
      kicker: "Recommended Next Step",
      headline: "Ready for your next lesson",
      subtext: "",
      button_label: "Next Item: Start Lesson 1.1",
    };

    const heroModCls =
      na.kind === "review" ? "review-due" : na.kind === "remedial" ? "remedial-due" : "";

    const heroHtml = `
      <section class="next-action-hero ${heroModCls}">
        <div class="next-action-copy">
          <div class="kicker">${esc(na.kicker)}</div>
          <h2>${esc(na.headline)}</h2>
          <p>${esc(na.subtext)}</p>
        </div>
        <div>
          <button type="button" class="btn next-item-cta" id="btn-next-item">
            ${esc(na.button_label)} &rarr;
          </button>
        </div>
      </section>`;

    const coreModules = ov.modules.filter((m) => !m.optional);
    const optionalModules = ov.modules.filter((m) => m.optional);

    const treeStagesHtml = coreModules
      .map((mod, idx) => {
        const milestoneNum = idx + 1;
        const cleanModTitle = stripModulePrefix(mod.title);
        const rows = computeStageRows(mod.topics);

        const rowsHtml = rows
          .map(
            (rowTopics) =>
              `<div class="tree-row">${rowTopics.map((t) => renderTreeNodeHtml(t, hud)).join("")}</div>`
          )
          .join("");

        const totalTopics = mod.topics.length;
        const masteredTopics = mod.topics.filter((t) => t.node_state === "mastered").length;
        const unmasteredReady = mod.topics.filter(
          (t) => t.status === "ready" && t.node_state !== "mastered" && t.kps && t.kps.length
        );
        const allReadyAndMastered = totalTopics > 0 && masteredTopics === totalTopics;
        const pct = totalTopics ? Math.round((masteredTopics / totalTopics) * 100) : 0;

        const gateCls = allReadyAndMastered
          ? "achieved"
          : unmasteredReady.length
            ? "ready-gate"
            : "";

        const gateIcon = allReadyAndMastered ? "★" : unmasteredReady.length ? "◆" : "◇";
        const testOutBtn = unmasteredReady.length
          ? `<button type="button" class="btn secondary small" data-milestone-testout="${idx}">
               Test Out Milestone ${milestoneNum} (${unmasteredReady.length} Q${unmasteredReady.length > 1 ? "s" : ""})
             </button>`
          : allReadyAndMastered
            ? `<span class="mono-meta" style="color:var(--status-mastered);font-weight:600">Milestone Complete</span>`
            : `<span class="mono-meta">Roadmap Stage</span>`;

        return `
          <section class="tree-stage" data-tree-stage="${idx}">
            <svg class="tree-links-svg" aria-hidden="true"></svg>
            <div class="tree-stage-label">
              <span class="tree-stage-pill">Stage ${milestoneNum} · ${esc(cleanModTitle)}</span>
            </div>
            ${rowsHtml}
            <div class="milestone-gate-wrap">
              <div class="milestone-gate ${gateCls}">
                <div>
                  <div class="kicker" style="margin-bottom:0.15rem">${gateIcon} Milestone ${milestoneNum} Checkpoint</div>
                  <div style="font-weight:600;font-size:0.98rem">${esc(cleanModTitle)}</div>
                  <div class="mono-meta">${masteredTopics} of ${totalTopics} lessons mastered</div>
                  <div class="milestone-progress-track">
                    <div class="milestone-progress-fill" style="width:${pct}%"></div>
                  </div>
                </div>
                <div>${testOutBtn}</div>
              </div>
            </div>
          </section>`;
      })
      .join("");

    const optionalHtml = optionalModules
      .map((mod) => {
        const cleanTitle = stripModulePrefix(mod.title);
        return `
          <section class="optional-section">
            <div class="optional-section-header">
              <div>
                <div class="kicker">Optional Enrichment · Does Not Block Core Milestones</div>
                <h3 class="optional-section-title">${esc(cleanTitle)}</h3>
                <p class="topic-summary" style="margin-bottom:0">${esc(mod.summary)}</p>
              </div>
              <span class="mono-meta">${mod.topics.length} background lesson${mod.topics.length === 1 ? "" : "s"}</span>
            </div>
            <div class="optional-grid">
              ${mod.topics.map((t) => renderTreeNodeHtml(t, hud)).join("")}
            </div>
          </section>`;
      })
      .join("");

    container.innerHTML = `${heroHtml}<div class="skill-tree">${treeStagesHtml}</div>${optionalHtml}`;

    const nextBtn = container.querySelector("#btn-next-item");
    if (nextBtn) {
      nextBtn.addEventListener("click", () => executeNextAction(na));
    }

    container.querySelectorAll("[data-open-topic]").forEach((el) => {
      el.addEventListener("click", () => {
        state.milestoneChallenge = null;
        openTopic(el.getAttribute("data-open-topic"));
      });
    });

    container.querySelectorAll("[data-milestone-testout]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-milestone-testout"));
        startMilestoneTestOut(coreModules[idx], idx + 1);
      });
    });

    requestAnimationFrame(() => drawAllTreeSvgs(container, coreModules));
  }

  window.addEventListener("resize", () => {
    if (state.activeView === "dag" && state.overview) {
      const container = document.getElementById("view-dag");
      const coreModules = state.overview.modules.filter((m) => !m.optional);
      drawAllTreeSvgs(container, coreModules);
    }
  });

  async function executeNextAction(na) {
    state.milestoneChallenge = null;
    if (na.kind === "remedial" && na.ephemeral_id) {
      await startRemedial(Number(na.ephemeral_id));
      return;
    }
    if (na.kind === "review" && na.topic_id) {
      await openTopic(na.topic_id, na.kp_id || null, "review");
      return;
    }
    await openTopic(na.topic_id || "1.1");
  }

  async function startMilestoneTestOut(mod, milestoneNum) {
    const unmasteredReady = (mod.topics || []).filter(
      (t) => t.status === "ready" && t.node_state !== "mastered" && t.kps && t.kps.length
    );
    if (!unmasteredReady.length) return;

    state.milestoneChallenge = {
      milestoneNum,
      title: stripModulePrefix(mod.title),
      queue: unmasteredReady.map((t) => ({
        topic_id: t.topic_id,
        title: stripTopicPrefix(t.topic_id, t.title),
        top_kp_id: t.kps[t.kps.length - 1].kp_id,
      })),
      index: 0,
    };

    const first = state.milestoneChallenge.queue[0];
    await openTopic(first.topic_id, first.top_kp_id, "test_out");
  }

  // -------------------------------------------------------------------------
  // View 2: Topic Study, Milestone Test-Out & Deterministic Exercise Workbench
  // -------------------------------------------------------------------------

  async function openTopic(topicId, focusKpId = null, exerciseMode = "study") {
    const detail = await apiGet(`/api/topic?id=${encodeURIComponent(topicId)}`);
    state.currentTopic = detail;
    state.activeKpId = focusKpId || detail.target_kp_id || (detail.kps[0] && detail.kps[0].kp_id);
    state.lastResult = null;
    switchView("study");
    if (state.activeKpId) {
      await loadNextExercise({ kp_id: state.activeKpId, mode: exerciseMode });
    }
  }

  async function startRemedial(ephemeralId) {
    state.milestoneChallenge = null;
    const eph = (state.overview.session_queue.ephemeral_remedials || []).find((e) => e.id === ephemeralId);
    state.currentTopic = {
      remedial: eph,
      title: eph ? eph.title : "Targeted Remedial Module",
      summary: eph ? eph.contrast_rule : "",
      kps: [],
    };
    state.lastResult = null;
    switchView("study");
    await loadNextExercise({ ephemeral_id: ephemeralId, mode: "remedial" });
  }

  async function loadNextExercise(reqBody) {
    state.activeExercise = await apiPost("/api/exercise/next", reqBody);
    state.exerciseStartedAt = Date.now();
    state.usedAssistance = false;
    state.rubricRevealed = false;
    state.lastResult = null;
    renderStudyView();
  }

  function renderStudyView() {
    const container = document.getElementById("view-study");
    const topic = state.currentTopic;
    if (!topic) {
      container.innerHTML = `
        <div class="panel-card">
          <p>Select a lesson or click <strong>Next Item</strong> on the <strong>Skill Tree</strong> to begin.</p>
          <button class="btn" id="back-to-graph">Open Skill Tree</button>
        </div>`;
      container.querySelector("#back-to-graph").addEventListener("click", () => switchView("dag"));
      return;
    }

    // Branch A: Milestone Checkpoint Test-Out Mode (unscaffolded synthesis exam)
    if (state.milestoneChallenge) {
      const mc = state.milestoneChallenge;
      const curItem = mc.queue[mc.index];
      container.innerHTML = `
        <div class="study-header">
          <div>
            <div class="kicker">★ Milestone ${mc.milestoneNum} Test-Out · Question ${mc.index + 1} of ${mc.queue.length}</div>
            <h2 style="margin:0.2rem 0">${esc(mc.title)}</h2>
            <p class="mono-meta" style="margin:0">Assessing Lesson ${esc(curItem.topic_id)}: ${esc(curItem.title)} (unscaffolded synthesis — pass all ${mc.queue.length} to unlock &amp; complete Milestone ${mc.milestoneNum})</p>
          </div>
          <button class="btn secondary small" id="exit-milestone-test">Cancel Test-Out</button>
        </div>
        <div style="max-width:680px;margin:0 auto" id="drill-slot"></div>`;
      container.querySelector("#exit-milestone-test").addEventListener("click", () => {
        state.milestoneChallenge = null;
        switchView("dag");
      });
      renderDrillCard(container.querySelector("#drill-slot"));
      return;
    }

    // Branch B: Remedial Sidecar Mode
    if (topic.remedial) {
      const r = topic.remedial;
      const errs = (r.recent_errors || [])
        .map(
          (e) =>
            `<li><code>${esc(e.exercise_id)}</code>: answered <strong>${esc(e.user_answer)}</strong> (expected ${esc(e.expected_answer)})</li>`
        )
        .join("");
      container.innerHTML = `
        <div class="study-header">
          <div>
            <div class="kicker">Targeted Skill Tune-Up · ${r.mastery_points}/${r.required_points} pts</div>
            <h2>${esc(r.title)}</h2>
          </div>
          <button class="btn secondary small" id="exit-study">Back to Skill Tree</button>
        </div>
        <div class="study-columns">
          <div class="lesson-prose">
            <div class="kp-section active-target">
              <h3>Contrastive Discrimination Rule</h3>
              <p>${esc(r.contrast_rule)}</p>
              ${r.ai_narrative ? `<div class="deep-dive-box">${renderMarkdown(r.ai_narrative)}</div>` : ""}
              <h4>Recent Error Cluster</h4>
              <ul>${errs}</ul>
              <p class="mono-meta">Implicated KPs: ${(r.implicated_kps || []).join(", ")} · Dissolves after gate + 48h confirmation check.</p>
            </div>
          </div>
          <div id="drill-slot"></div>
        </div>`;
      container.querySelector("#exit-study").addEventListener("click", () => switchView("dag"));
      renderDrillCard(container.querySelector("#drill-slot"));
      return;
    }

    // Branch C: Standard Lesson & Practice View
    const hud = Boolean(state.overview.settings.nerd_hud_enabled);
    const visibleKps = topic.unified_brief
      ? topic.kps
      : topic.kps.filter((kp) => kp.kp_id === state.activeKpId || kp.state.status === "mastered");

    const kpSelector = topic.kps
      .map((kp) => {
        const active = kp.kp_id === state.activeKpId ? "on" : "";
        const mark = kp.state.status === "mastered" ? "✓ " : "";
        const cleanTitle = String(kp.title || "").replace(/`/g, "");
        return `<button type="button" class="pill-toggle ${active}" data-pick-kp="${esc(kp.kp_id)}">${mark}KP ${kp.index}: ${esc(cleanTitle)}</button>`;
      })
      .join(" ");

    const kpsHtml = visibleKps
      .map((kp) => {
        const isTarget = kp.kp_id === state.activeKpId;
        const st = kp.state;
        const hudMeta = hud
          ? `<div class="mono-meta">Status: ${st.status} (${st.mastery_points}/${st.required_points} gate) · S=${st.stability}d · D=${st.difficulty} · R=${Math.round(st.retrievability * 100)}%${st.known_cold ? " · Pinned Cold (180d+)" : ""}</div>`
          : `<div class="mono-meta">Concept progress: ${st.status === "mastered" ? "Mastered" : `${st.mastery_points} of ${st.required_points} checks`}</div>`;

        const blocksHtml = kp.blocks
          .map((b) => {
            const flagCls = b.clarity_count > 0 ? "flagged" : "";
            const label = b.clarity_count > 0 ? `?${b.clarity_count}` : "?";
            const inner =
              b.kind === "widget"
                ? `<div data-athena-widget="${esc(b.widget_type)}"></div>${b.markdown ? `<div class="mono-meta" style="margin-bottom:0.6rem">${renderMarkdown(b.markdown)}</div>` : ""}`
                : b.kind === "deep_dive"
                  ? `<div class="deep-dive-box"><div class="kicker">${esc(b.title || "Deep Dive")}</div>${renderMarkdown(b.markdown)}</div>`
                  : renderMarkdown(b.markdown);
            return `
              <div class="content-block" data-kp-id="${esc(kp.kp_id)}" data-block-id="${esc(b.block_id)}">
                ${inner}
                <button type="button" class="clarity-btn ${flagCls}" data-clarity-kp="${esc(kp.kp_id)}" data-clarity-block="${esc(b.block_id)}" title="Open clarity, references, or ask Why">${esc(label)}</button>
              </div>`;
          })
          .join("");

        const weHtml = kp.worked_example
          ? `<div class="worked-example-box">
               <div class="kicker">Worked Example</div>
               <div class="content-block" data-kp-id="${esc(kp.kp_id)}" data-block-id="${esc(kp.worked_example.block_id)}" style="margin-bottom:0">
                 ${renderMarkdown(kp.worked_example.markdown)}
                 <button type="button" class="clarity-btn" data-clarity-kp="${esc(kp.kp_id)}" data-clarity-block="${esc(kp.worked_example.block_id)}" title="Inspect worked example or ask Why">?</button>
               </div>
             </div>`
          : "";

        return `
          <article class="kp-section ${isTarget ? "active-target" : ""}" id="sec-${esc(kp.kp_id)}">
            <div style="display:flex;justify-content:space-between;align-items:baseline;gap:0.5rem">
              <h3 style="margin:0 0 0.25rem">KP ${kp.index}: ${esc(String(kp.title || "").replace(/`/g, ""))}</h3>
              <button type="button" class="btn secondary small" data-known-cold="${esc(kp.kp_id)}" title="Mark concept trivial (180+ day interval)">${st.known_cold ? "Unpin Cold" : "Already Know Cold"}</button>
            </div>
            ${hudMeta}
            <div style="margin-top:0.85rem">${blocksHtml}${weHtml}</div>
          </article>`;
      })
      .join("");

    const speedBanner =
      topic.effective_speed === "3x" && !topic.any_downshifted
        ? `<span class="mono-meta"> · 3x Pace: unified brief + 1 synthesis solve masters entire lesson</span>`
        : topic.any_downshifted
          ? `<span class="mono-meta"> · Adjusted to step-by-step scaffolding for this lesson</span>`
          : "";

    container.innerHTML = `
      <div class="study-header">
        <div>
          <div class="kicker">Lesson ${esc(topic.topic_id)} · ${topic.xp} XP${speedBanner}</div>
          <h2 style="margin:0.2rem 0 0.5rem">${esc(stripTopicPrefix(topic.topic_id, topic.title))}</h2>
          <div style="display:flex;flex-wrap:wrap;gap:0.4rem">${kpSelector}</div>
        </div>
        <div style="display:flex;gap:0.5rem">
          <button type="button" class="btn secondary small" id="btn-test-out" title="Skip exposition if you already know this lesson">Test Out Lesson</button>
          <button type="button" class="btn secondary small" id="btn-back-dag">Skill Tree</button>
        </div>
      </div>
      <div class="study-columns">
        <div class="lesson-prose">${kpsHtml}</div>
        <div id="drill-slot"></div>
      </div>`;

    container.querySelector("#btn-back-dag").addEventListener("click", () => switchView("dag"));
    container.querySelector("#btn-test-out").addEventListener("click", () => {
      const topKp = topic.kps[topic.kps.length - 1];
      if (topKp) {
        state.activeKpId = topKp.kp_id;
        loadNextExercise({ kp_id: topKp.kp_id, mode: "test_out" });
      }
    });
    container.querySelectorAll("[data-pick-kp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeKpId = btn.getAttribute("data-pick-kp");
        loadNextExercise({ kp_id: state.activeKpId, mode: "study" });
      });
    });
    container.querySelectorAll("[data-known-cold]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const kpId = btn.getAttribute("data-known-cold");
        const kpObj = topic.kps.find((k) => k.kp_id === kpId);
        await apiPost("/api/kp/known-cold", { kp_id: kpId, pinned: !(kpObj && kpObj.state.known_cold) });
        await refreshAfterAction(topic.topic_id);
      });
    });
    container.querySelectorAll("[data-clarity-block]").forEach((btn) => {
      btn.addEventListener("click", () =>
        openClarityDrawer(btn.getAttribute("data-clarity-kp"), btn.getAttribute("data-clarity-block"))
      );
    });

    renderDrillCard(container.querySelector("#drill-slot"));
    if (window.AthenaWidgets) {
      window.AthenaWidgets.hydrateWidgets(container);
    }
  }

  function renderDrillCard(slot) {
    const ex = state.activeExercise;
    if (!ex) {
      slot.innerHTML = `<div class="drill-card"><p class="mono-meta">No exercise loaded.</p></div>`;
      return;
    }

    let controlsHtml = "";
    if (ex.type === "parametric") {
      controlsHtml = `
        <form id="drill-form">
          <label class="mono-meta" for="num-answer">Numeric response ${ex.unit ? `(${esc(ex.unit)}, tol ±${ex.abs_tol})` : ""}</label>
          <div class="input-row">
            <input id="num-answer" name="answer" type="text" inputmode="decimal" autocomplete="off" placeholder="Enter value…" required />
            <button type="submit" class="btn">Check</button>
          </div>
        </form>`;
    } else if (ex.type === "scenario") {
      const opts = (ex.options || [])
        .map(
          (opt, idx) => `
          <label class="option-label">
            <input type="radio" name="scen_opt" value="${idx}" /> ${renderMarkdown(opt).replace(/^<p>|<\/p>$/g, "")}
          </label>`
        )
        .join("");
      controlsHtml = `
        <form id="drill-form">
          <div style="margin-top:0.75rem">${opts}</div>
          <button type="submit" class="btn" style="margin-top:0.5rem">Submit Choice</button>
        </form>`;
    } else if (ex.type === "free_response") {
      const rubricItems = (ex.rubric || [])
        .map(
          (r) => `
          <label class="option-label">
            <input type="checkbox" class="rubric-cb" value="${esc(r.id)}" />
            <strong>(${r.points} pt)</strong> ${esc(r.criterion)}
          </label>`
        )
        .join("");
      controlsHtml = `
        <div style="margin-top:0.75rem">
          <textarea id="fr-text" placeholder="Write a crisp 2–4 sentence synthesis response before revealing the rubric…"></textarea>
          <div style="display:flex;flex-wrap:wrap;gap:0.5rem;margin-top:0.6rem">
            <button type="button" class="btn secondary small" id="btn-reveal-rubric">Reveal Self-Check Rubric (Offline)</button>
            ${
              state.overview.ai_active
                ? `<button type="button" class="btn small" id="btn-ai-rubric">Auto-Grade with AI</button>`
                : ""
            }
          </div>
          <div id="rubric-panel" ${state.rubricRevealed ? "" : "hidden"} style="margin-top:0.9rem">
            <div class="deep-dive-box">
              <div class="kicker">Reference Model Answer</div>
              ${renderMarkdown(ex.model_answer)}
            </div>
            <div class="kicker" style="margin-top:0.7rem">Check Satisfied Rubric Criteria</div>
            ${rubricItems}
            <button type="button" class="btn" id="btn-submit-rubric" style="margin-top:0.4rem">Record Rubric Grade</button>
          </div>
        </div>`;
    }

    let resultHtml = "";
    if (state.lastResult) {
      const r = state.lastResult;
      const cls = r.correct ? "ok" : "miss";
      const hud = Boolean(state.overview.settings.nerd_hud_enabled);
      const fireNotes =
        hud && r.fire_updates && r.fire_updates.length
          ? `<div class="mono-meta" style="margin-top:0.45rem">Implicit review credit applied: ${r.fire_updates
              .map((u) => `${u.kp_id} (+${u.delta_stability}d)`)
              .join(", ")}</div>`
          : "";
      const leapNote =
        r.leapfrogged_kps && r.leapfrogged_kps.length
          ? `<div class="mono-meta" style="margin-top:0.35rem"><strong>Synthesis Leapfrog:</strong> mastered full lesson (${r.leapfrogged_kps.join(", ")})</div>`
          : "";
      const downNote = r.downshifted_now
        ? `<div class="mono-meta" style="margin-top:0.35rem">Shifted to step-by-step scaffolding on this lesson so we isolate the gap cleanly.</div>`
        : "";
      const expLine =
        r.expected_value !== undefined
          ? `<div class="mono-meta">Expected: <strong>${r.expected_value} ${esc(r.unit || "")}</strong></div>`
          : "";
      const solBlock = r.solution ? `<div style="margin-top:0.55rem">${renderMarkdown(r.solution)}</div>` : "";
      const aiNote = r.ai_commentary ? `<p><em>AI Rubric Note:</em> ${esc(r.ai_commentary)}</p>` : "";

      const intervHtml = r.intervention
        ? `<div class="intervention-alert">
             <strong>Recurring Mistake Pattern Spotted:</strong> ${esc(r.intervention.message)}
             ${
               r.intervention.ephemeral_module
                 ? `<div style="margin-top:0.45rem"><button type="button" class="btn small" id="jump-remedial">Open 3-Minute Tune-Up</button></div>`
                 : ""
             }
           </div>`
        : "";

      let nextBtnLabel = "Continue";
      if (state.milestoneChallenge) {
        const mc = state.milestoneChallenge;
        if (!r.correct) {
          nextBtnLabel = `Open Lesson ${mc.queue[mc.index].topic_id} to Review`;
        } else if (mc.index + 1 < mc.queue.length) {
          nextBtnLabel = `Next Milestone Question (${mc.index + 2} of ${mc.queue.length}) →`;
        } else {
          nextBtnLabel = `Complete Milestone ${mc.milestoneNum} →`;
        }
      }

      resultHtml = `
        <div class="feedback-banner ${cls}">
          <strong>${r.correct ? "Pass" : "Needs Refinement"}</strong> — ${esc(r.feedback || "")}
          ${expLine}
          ${aiNote}
          ${solBlock}
          ${leapNote}
          ${downNote}
          ${fireNotes}
          <div style="margin-top:0.75rem">
            <button type="button" class="btn small" id="btn-next-problem">${esc(nextBtnLabel)}</button>
          </div>
        </div>
        ${intervHtml}`;
    }

    const modeTag =
      ex.mode === "test_out"
        ? "Test-Out Challenge"
        : ex.mode === "review"
          ? "Knowledge Check"
          : ex.mode === "remedial"
            ? "Targeted Tune-Up"
            : "Mastery Practice";

    slot.innerHTML = `
      <div class="drill-card" data-kp-id="${esc(ex.kp_id)}" data-block-id="${esc(ex.kp_id)}">
        <div class="kicker">${esc(modeTag)} · ${esc(ex.kp_id)} (${esc(ex.difficulty_tier)})</div>
        <div style="margin-top:0.4rem">${renderMarkdown(ex.prompt)}</div>
        ${state.lastResult ? resultHtml : controlsHtml}
      </div>`;

    const form = slot.querySelector("#drill-form");
    if (form) {
      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const solveMs = Date.now() - state.exerciseStartedAt;
        const body = { attempt_token: ex.attempt_token, solve_ms: solveMs, assisted: state.usedAssistance };
        if (ex.type === "parametric") {
          body.answer = slot.querySelector("#num-answer").value;
        } else if (ex.type === "scenario") {
          const picked = slot.querySelector('input[name="scen_opt"]:checked');
          if (!picked) return;
          body.selected_index = Number(picked.value);
        }
        await handleAttemptSubmission(body);
      });
    }

    const revealBtn = slot.querySelector("#btn-reveal-rubric");
    if (revealBtn) {
      revealBtn.addEventListener("click", () => {
        const txt = slot.querySelector("#fr-text").value.trim();
        if (txt.length < 8) {
          alert("Write your synthesis answer first before revealing the rubric.");
          return;
        }
        state.rubricRevealed = true;
        slot.querySelector("#rubric-panel").hidden = false;
      });
    }

    const submitRubricBtn = slot.querySelector("#btn-submit-rubric");
    if (submitRubricBtn) {
      submitRubricBtn.addEventListener("click", async () => {
        const txt = slot.querySelector("#fr-text").value.trim();
        const checked = Array.from(slot.querySelectorAll(".rubric-cb:checked")).map((c) => c.value);
        await handleAttemptSubmission({
          attempt_token: ex.attempt_token,
          written_answer: txt,
          checked_rubric_ids: checked,
          solve_ms: Date.now() - state.exerciseStartedAt,
          assisted: state.usedAssistance,
        });
      });
    }

    const aiRubricBtn = slot.querySelector("#btn-ai-rubric");
    if (aiRubricBtn) {
      aiRubricBtn.addEventListener("click", async () => {
        const txt = slot.querySelector("#fr-text").value.trim();
        if (txt.length < 8) return;
        aiRubricBtn.disabled = true;
        aiRubricBtn.textContent = "Grading…";
        await handleAttemptSubmission({
          attempt_token: ex.attempt_token,
          written_answer: txt,
          use_ai_grader: true,
          solve_ms: Date.now() - state.exerciseStartedAt,
          assisted: state.usedAssistance,
        });
      });
    }

    const nextBtn = slot.querySelector("#btn-next-problem");
    if (nextBtn) {
      nextBtn.addEventListener("click", async () => {
        if (state.milestoneChallenge) {
          const mc = state.milestoneChallenge;
          if (!state.lastResult || !state.lastResult.correct) {
            const missed = mc.queue[mc.index];
            state.milestoneChallenge = null;
            await openTopic(missed.topic_id);
            return;
          }
          if (mc.index + 1 < mc.queue.length) {
            mc.index += 1;
            const nxt = mc.queue[mc.index];
            await openTopic(nxt.topic_id, nxt.top_kp_id, "test_out");
            return;
          }
          state.milestoneChallenge = null;
          await bootstrap();
          switchView("dag");
          return;
        }

        if (state.currentTopic && state.currentTopic.remedial) {
          if (
            state.lastResult &&
            (state.lastResult.ephemeral_archived ||
              (state.lastResult.ephemeral_module && state.lastResult.ephemeral_module.stage === "waiting_48h"))
          ) {
            await bootstrap();
            switchView("dag");
            return;
          }
          await loadNextExercise({ ephemeral_id: state.currentTopic.remedial.id, mode: "remedial" });
        } else if (state.currentTopic) {
          await openTopic(state.currentTopic.topic_id);
        }
      });
    }

    const jumpRemBtn = slot.querySelector("#jump-remedial");
    if (jumpRemBtn && state.lastResult && state.lastResult.intervention) {
      jumpRemBtn.addEventListener("click", async () => {
        state.milestoneChallenge = null;
        await bootstrap();
        startRemedial(state.lastResult.intervention.ephemeral_module.id);
      });
    }
  }

  async function handleAttemptSubmission(body) {
    const res = await apiPost("/api/exercise/submit", body);
    if (res.invalid_format) {
      alert(res.feedback);
      return;
    }
    state.lastResult = res;
    const boot = await apiGet("/api/bootstrap");
    state.overview = boot.overview;
    state.workloadCurve = boot.workload_curve || [];
    state.calibration = boot.calibration || [];
    applyGlobalChrome();

    if (state.currentTopic && !state.currentTopic.remedial) {
      state.currentTopic = await apiGet(`/api/topic?id=${encodeURIComponent(state.currentTopic.topic_id)}`);
    } else if (state.currentTopic && state.currentTopic.remedial && res.ephemeral_module) {
      state.currentTopic.remedial = res.ephemeral_module;
    }
    renderStudyView();
  }

  async function refreshAfterAction(topicId) {
    const boot = await apiGet("/api/bootstrap");
    state.overview = boot.overview;
    applyGlobalChrome();
    if (topicId) {
      state.currentTopic = await apiGet(`/api/topic?id=${encodeURIComponent(topicId)}`);
      renderStudyView();
    }
  }

  // -------------------------------------------------------------------------
  // Offline + Optional AI Block Clarity Drawer (`?`) & Highlight-to-Ask `Why?`
  // -------------------------------------------------------------------------

  async function openClarityDrawer(kpId, blockId, opts = {}) {
    const selectedText = String(opts.selectedText || "").trim();
    const autoIntent = String(opts.autoIntent || "").trim();
    const autoQuestion = String(opts.autoQuestion || "").trim();

    const drawer = document.getElementById("clarity-drawer");
    const bodyEl = document.getElementById("drawer-body");
    document.getElementById("drawer-block-id").textContent = `${kpId} :: ${blockId}`;
    drawer.hidden = false;
    state.usedAssistance = state.lastResult === null;

    if (autoIntent) {
      bodyEl.innerHTML = `<p class="mono-meta">Looking up "${esc(selectedText.slice(0, 80))}"…</p>`;
    }

    const resp = await apiPost("/api/clarity", {
      kp_id: kpId,
      block_id: blockId,
      intent: autoIntent || "inspect",
      selected_text: selectedText,
      question: autoQuestion,
      unclear_flag: false,
      active_exercise: state.lastResult === null,
    });

    const quoteBanner = selectedText
      ? `<div class="highlight-quote-chip">
           <div class="kicker">Highlighted Selection</div>
           <blockquote>&ldquo;${esc(selectedText)}&rdquo;</blockquote>
         </div>`
      : "";

    const prereqCards = ((state.currentTopic && state.currentTopic.prerequisite_cards) || [])
      .map(
        (p) => `
        <div class="deep-dive-box">
          <div class="mono-meta">Prerequisite ${esc(p.topic_id)}</div>
          <strong>${esc(stripTopicPrefix(p.topic_id, p.title))}</strong>
          <p style="margin:0.25rem 0 0;font-size:0.88rem">${esc(p.summary)}</p>
        </div>`
      )
      .join("");

    const deepDives = (resp.offline_deep_dives || [])
      .map((d) => `<div class="deep-dive-box"><div class="kicker">${esc(d.title)}</div>${renderMarkdown(d.markdown)}</div>`)
      .join("");

    const refsHtml = (resp.offline_references || [])
      .map((r) => `<div class="deep-dive-box"><strong>${esc(r.title)}</strong><div class="ref-excerpt">${renderMarkdown(r.excerpt)}</div></div>`)
      .join("");

    const initialAiHtml =
      resp.ai && resp.ai.available
        ? `<div class="deep-dive-box">${renderMarkdown(resp.ai.answer)}</div>`
        : autoIntent && state.overview.ai_active
          ? `<p class="mono-meta">AI endpoint unavailable; showing offline notes and FTS5 passages below.</p>`
          : "";

    const aiControls = state.overview.ai_active
      ? `<div class="panel-card" style="padding:0.85rem">
           <div class="kicker">Optional Socratic AI Tutor (Default: Why?)</div>
           <p class="mono-meta" style="margin:0 0 0.5rem">Security note: course text &amp; hints are passed into model prompts. Keep AI off on unreviewed community courses.</p>
           <div style="display:flex;flex-wrap:wrap;gap:0.35rem;margin-bottom:0.5rem">
             <button class="btn small" data-ai-intent="why">Why?</button>
             <button class="btn secondary small" data-ai-intent="intuition">Plain Intuition</button>
             <button class="btn secondary small" data-ai-intent="derivation">Derivation</button>
             <button class="btn secondary small" data-ai-intent="desk_example">Concrete Example</button>
           </div>
           <form id="drawer-ai-form" class="input-row" style="margin-top:0.4rem">
             <input id="ai-q" type="text" value="${esc(autoQuestion)}" placeholder="Ask a question (leave blank for 'Why?')…" />
             <button type="submit" class="btn small" id="ai-ask-btn">Ask</button>
           </form>
           <div id="ai-reply-slot" style="margin-top:0.65rem">${initialAiHtml}</div>
         </div>`
      : `<p class="mono-meta">Offline Core Mode active: tip — highlight any phrase or equation in a lesson to search local references or flag where prose should preemptively explain &ldquo;Why&rdquo;.</p>`;

    const flagBtnLabel = selectedText ? 'Flag: Material Should Say "Why" (+1)' : "Flag Block Unclear (+1)";

    bodyEl.innerHTML = `
      ${quoteBanner}
      <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;margin-bottom:0.85rem">
        <span class="mono-meta">Unclear flags: <strong id="blk-flag-cnt">${resp.block_unclear_count}</strong></span>
        <button class="btn secondary small" id="btn-flag-unclear">${flagBtnLabel}</button>
      </div>
      ${aiControls}
      ${deepDives ? `<div class="kicker" style="margin-top:0.9rem">Author Deep-Dive Notes</div>${deepDives}` : ""}
      ${prereqCards ? `<div class="kicker" style="margin-top:0.9rem">Prerequisite Quick-Peek</div>${prereqCards}` : ""}
      <div class="kicker" style="margin-top:0.9rem">Offline FTS5 Reference Search</div>
      <div class="input-row" style="margin-top:0.3rem;margin-bottom:0.6rem">
        <input id="fts-input" type="text" value="${esc(selectedText)}" placeholder="Search conventions, definitions, formulas…" />
        <button class="btn secondary small" id="fts-btn">Search</button>
      </div>
      <div id="fts-results">${refsHtml || '<p class="mono-meta">No matching offline passages.</p>'}</div>`;

    bodyEl.querySelector("#btn-flag-unclear").addEventListener("click", async () => {
      const r2 = await apiPost("/api/clarity", {
        kp_id: kpId,
        block_id: blockId,
        intent: selectedText ? "why" : "flag_unclear",
        selected_text: selectedText,
        unclear_flag: true,
      });
      bodyEl.querySelector("#blk-flag-cnt").textContent = String(r2.block_unclear_count);
      await refreshAfterAction(state.currentTopic && state.currentTopic.topic_id);
    });

    bodyEl.querySelector("#fts-btn").addEventListener("click", async () => {
      const q = bodyEl.querySelector("#fts-input").value;
      const found = await apiGet(`/api/references/search?q=${encodeURIComponent(q)}`);
      bodyEl.querySelector("#fts-results").innerHTML =
        (found.results || [])
          .map((r) => `<div class="deep-dive-box"><strong>${esc(r.title)}</strong><div class="ref-excerpt">${renderMarkdown(r.excerpt)}</div></div>`)
          .join("") || `<p class="mono-meta">No matching offline passages.</p>`;
    });

    bodyEl.querySelectorAll("[data-ai-intent]").forEach((btn) => {
      btn.addEventListener("click", () =>
        askAiBlock(kpId, blockId, btn.getAttribute("data-ai-intent"), "", selectedText)
      );
    });
    const aiForm = bodyEl.querySelector("#drawer-ai-form");
    if (aiForm) {
      aiForm.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const q = bodyEl.querySelector("#ai-q").value.trim();
        askAiBlock(kpId, blockId, q ? "custom" : "why", q, selectedText);
      });
    }
  }

  async function askAiBlock(kpId, blockId, intent, question, selectedText = "") {
    const slot = document.getElementById("ai-reply-slot");
    if (!slot) return;
    slot.innerHTML = `<p class="mono-meta">Querying optional tutor…</p>`;
    const res = await apiPost("/api/clarity", {
      kp_id: kpId,
      block_id: blockId,
      intent: intent || "why",
      selected_text: selectedText,
      question,
      active_exercise: state.lastResult === null,
    });
    slot.innerHTML = res.ai && res.ai.available
      ? `<div class="deep-dive-box">${renderMarkdown(res.ai.answer)}</div>`
      : `<p class="mono-meta">AI endpoint unavailable; use offline references below.</p>`;
  }

  // -------------------------------------------------------------------------
  // View 3: Nerd Panel (Learning Rate Ratchet Trajectory, FIRe & FSRS-5)
  // -------------------------------------------------------------------------

  function renderDualLearningRateSvg(history) {
    const pts = Array.isArray(history) && history.length ? history : [{ step: 0, suggested_rate: 1.19, actual_rate: 1.0 }];
    const series = pts.length === 1 ? [pts[0], { ...pts[0], step: 1 }] : pts;

    const w = 560;
    const h = 185;
    const padL = 42;
    const padR = 20;
    const padT = 22;
    const padB = 28;
    const minX = Number(series[0].step);
    const maxX = Math.max(minX + 1, Number(series[series.length - 1].step));

    const xOf = (step) => padL + ((step - minX) / (maxX - minX)) * (w - padL - padR);
    const yOf = (rate) => {
      const clamped = Math.max(1.0, Math.min(3.0, Number(rate)));
      return h - padB - ((clamped - 1.0) / 2.0) * (h - padT - padB);
    };

    const sugCoords = series.map((p) => `${xOf(p.step).toFixed(1)},${yOf(p.suggested_rate).toFixed(1)}`).join(" ");
    const actCoords = series.map((p) => `${xOf(p.step).toFixed(1)},${yOf(p.actual_rate).toFixed(1)}`).join(" ");

    const gridLines = [1.0, 2.0, 3.0]
      .map((lvl) => {
        const y = yOf(lvl).toFixed(1);
        return `
          <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="#d5cfc2" stroke-width="1" stroke-dasharray="${lvl === 1 ? "" : "3 3"}" />
          <text x="8" y="${Number(y) + 4}" font-size="10.5" font-family="monospace" fill="#57544c">${lvl.toFixed(0)}x</text>`;
      })
      .join("");

    return `
      <svg viewBox="0 0 ${w} ${h}" class="svg-chart" role="img" aria-label="Suggested Auto vs Actual Learning Rate over attempts">
        ${gridLines}
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${h - padB}" stroke="#9e9788" stroke-width="1" />
        <polyline fill="none" stroke="#223d66" stroke-width="2.4" points="${actCoords}" />
        <polyline fill="none" stroke="#9e4718" stroke-width="2.1" stroke-dasharray="5 4" points="${sugCoords}" />
        <line x1="${padL + 8}" y1="13" x2="${padL + 28}" y2="13" stroke="#223d66" stroke-width="2.4" />
        <text x="${padL + 33}" y="16" font-size="10.5" fill="#1e1e1c">Actual Rate Applied</text>
        <line x1="${padL + 165}" y1="13" x2="${padL + 185}" y2="13" stroke="#9e4718" stroke-width="2.1" stroke-dasharray="5 4" />
        <text x="${padL + 190}" y="16" font-size="10.5" fill="#9e4718">Suggested Auto Rate (λ̂)</text>
        <text x="${w - padR - 98}" y="${h - 8}" font-size="10" font-family="monospace" fill="#57544c">Attempts ${minX} → ${pts[pts.length - 1].step}</text>
      </svg>`;
  }

  function renderSvgPolyline(points, xKey, yKey, yLabel) {
    if (!points || points.length < 2) {
      return `<p class="mono-meta">Complete a few reviews to populate this curve.</p>`;
    }
    const w = 460;
    const h = 155;
    const pad = 28;
    const xs = points.map((p) => Number(p[xKey]));
    const ys = points.map((p) => Number(p[yKey]));
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs) || 1;
    const minY = 0;
    const maxY = Math.max(...ys, 1);

    const coords = points
      .map((p) => {
        const x = pad + ((Number(p[xKey]) - minX) / (maxX - minX || 1)) * (w - 2 * pad);
        const y = h - pad - ((Number(p[yKey]) - minY) / (maxY - minY || 1)) * (h - 2 * pad);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

    return `
      <svg viewBox="0 0 ${w} ${h}" class="svg-chart" role="img" aria-label="${esc(yLabel)}">
        <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#9e9788" stroke-width="1" />
        <line x1="${pad}" y1="${pad}" x2="${pad}" y2="${h - pad}" stroke="#9e9788" stroke-width="1" />
        <polyline fill="none" stroke="#223d66" stroke-width="2.2" points="${coords}" />
        <text x="${pad + 4}" y="${pad + 10}" font-size="10" fill="#57544c">${esc(yLabel)} (max ${maxY.toFixed(2)})</text>
        <text x="${w - pad - 65}" y="${h - 8}" font-size="10" fill="#57544c">${minX} → ${maxX}</text>
      </svg>`;
  }

  function renderNerdView() {
    const container = document.getElementById("view-nerd");
    const ov = state.overview;
    const s = ov.settings;
    const lr = ov.learning_rate || {
      mode: s.learning_speed || "auto",
      effective_tier: ov.effective_speed || "1x",
      actual_numeric: parseFloat(ov.effective_speed || "1"),
      suggested_rate: 1.19,
      auto_tier: "1x",
      velocity: 0.54,
      history: [],
    };
    const q = ov.session_queue || { compressed_reviews: [] };

    const equationMd =
      "$$v_k = (1 - \\alpha)v_{k-1} + \\alpha\\,s_k \\quad (\\alpha = 0.24), \\qquad " +
      "\\hat{\\lambda}_k = 1 + 2\\,\\mathrm{clip}\\!\\left(\\frac{v_k - 0.50}{0.42},\\; 0,\\; 1\\right)$$";

    const weightsInputs = (s.fsrs_weights || [])
      .map(
        (val, i) => `
        <label class="mono-meta">
          w${i}
          <input type="number" step="0.0001" class="w-input" data-w-idx="${i}" value="${val}" />
        </label>`
      )
      .join("");

    const calibRows = (state.calibration || [])
      .map(
        (b) =>
          `<tr><td>#${b.bucket}</td><td>${b.count}</td><td>${(b.predicted_r * 100).toFixed(1)}%</td><td>${(b.empirical_r * 100).toFixed(1)}%</td></tr>`
      )
      .join("");

    container.innerHTML = `
      <div class="panel-card">
        <div class="kicker">Adaptive Acquisition Bandwidth</div>
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.8rem">
          <h2 style="margin:0.15rem 0">Learning Rate &amp; Velocity Ratchet</h2>
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:0.6rem">
            <div class="speed-group" role="group" aria-label="Learning rate mode">
              <span class="ctrl-label">Rate</span>
              <button type="button" class="seg-btn ${s.learning_speed === "auto" ? "active" : ""}" data-nerd-speed="auto">Auto (${esc(lr.auto_tier)})</button>
              <button type="button" class="seg-btn ${s.learning_speed === "1x" ? "active" : ""}" data-nerd-speed="1x">1x</button>
              <button type="button" class="seg-btn ${s.learning_speed === "2x" ? "active" : ""}" data-nerd-speed="2x">2x</button>
              <button type="button" class="seg-btn ${s.learning_speed === "3x" ? "active" : ""}" data-nerd-speed="3x">3x</button>
            </div>
            <button type="button" id="nerd-toggle-hud" class="pill-toggle ${s.nerd_hud_enabled ? "on" : ""}">
              Card S/D/R Overlay: ${s.nerd_hud_enabled ? "On" : "Off"}
            </button>
          </div>
        </div>

        <div class="metric-strip">
          <span class="metric-chip">Suggested Auto Rate: <strong>${Number(lr.suggested_rate).toFixed(2)}x</strong> (${esc(lr.auto_tier)} tier)</span>
          <span class="metric-chip">Actual Active Rate: <strong>${Number(lr.actual_numeric).toFixed(1)}x</strong> (${esc(lr.mode)})</span>
          <span class="metric-chip">EWMA Velocity v: <strong>${Number(lr.velocity).toFixed(3)}</strong></span>
          <span class="metric-chip">Rolling First-Try Accuracy: <strong>${Math.round((ov.stats.rolling_accuracy || 0.75) * 100)}%</strong></span>
        </div>

        <div class="deep-dive-box" style="margin:0.75rem 0">
          <div class="kicker">Governing Hysteresis Ratchet</div>
          ${renderMarkdown(equationMd)}
          <p class="mono-meta" style="margin:0.25rem 0 0">Clean unassisted solves push impulse <code>s_k ∈ [0.88, 1.0]</code> (modulated by solve latency around 35s); hints score <code>0.45</code>; misses score <code>0</code>. Discrete auto tiers upshift at <code>1.85x → 2x</code> and <code>2.55x → 3x</code>, and downshift at <code>&lt;2.25x → 2x</code> and <code>&lt;1.55x → 1x</code>.</p>
        </div>

        ${renderDualLearningRateSvg(lr.history)}
      </div>

      <div class="panel-card">
        <div class="kicker">Spaced Repetition &amp; Implicit Graph Compression (FIRe)</div>
        <h2 style="margin-top:0.2rem">Scheduling, Retention &amp; Provider Controls</h2>
        <div class="metric-strip" style="margin-bottom:1rem">
          <span class="metric-chip">Raw Due KPs Below R_target: <strong>${ov.stats.raw_due_reviews}</strong></span>
          <span class="metric-chip">FIRe Set-Cover Compressed Queue: <strong>${q.compressed_reviews.length}</strong></span>
          <span class="metric-chip">Est. Steady-State Load: <strong>${ov.stats.estimated_daily_reviews} reviews/day</strong></span>
        </div>
        <div class="queue-grid" style="margin-top:0.8rem">
          <div>
            <label class="mono-meta">Desired Retention R_target: <strong id="lbl-r">${s.desired_retention}</strong></label>
            <input id="inp-r" type="range" min="0.75" max="0.97" step="0.01" value="${s.desired_retention}" style="width:100%" />
            <p class="topic-summary">Lower R_target stretches FSRS intervals (I ∝ R⁻² − 1) to cut review volume and maximize new-material velocity.</p>
          </div>
          <div>
            <label class="mono-meta">Base Mastery Gate Points (1–3)</label>
            <select id="inp-gate">
              <option value="1" ${s.mastery_gate_points === 1 ? "selected" : ""}>1 (One clean solve = Mastered)</option>
              <option value="2" ${s.mastery_gate_points === 2 ? "selected" : ""}>2 (Accelerated)</option>
              <option value="3" ${s.mastery_gate_points === 3 ? "selected" : ""}>3 (Thorough default at 1x)</option>
            </select>
            <label class="mono-meta" style="display:block;margin-top:0.6rem">Prerequisite Policy</label>
            <select id="inp-policy">
              <option value="strict_mastery" ${s.unlock_policy === "strict_mastery" ? "selected" : ""}>Strict Prerequisite Mastery</option>
              <option value="free_navigation" ${s.unlock_policy === "free_navigation" ? "selected" : ""}>Free Navigation (Unlock All Ready Lessons)</option>
            </select>
            <label class="mono-meta" style="display:block;margin-top:0.6rem">Optional AI Provider Routing</label>
            <select id="inp-ai-provider">
              <option value="auto" ${(s.ai_provider || "auto") === "auto" ? "selected" : ""}>Auto / Failover (${
                (ov.ai_providers || []).map((p) => p.name).join(" → ") || "none configured"
              })</option>
              ${(ov.ai_providers || [])
                .map(
                  (p) =>
                    `<option value="${esc(p.name)}" ${s.ai_provider === p.name ? "selected" : ""}>${esc(p.name)} (${esc(p.model_fast)})</option>`
                )
                .join("")}
            </select>
          </div>
          <div>
            <label class="mono-meta">FIRe Implicit Credit Multiplier (${s.fire_multiplier}x)</label>
            <input id="inp-fire" type="number" step="0.05" min="0.25" max="2.0" value="${s.fire_multiplier}" />
            <label class="mono-meta" style="display:block;margin-top:0.6rem">Initial Stability S0 Scale (${s.initial_stability_scale}x)</label>
            <input id="inp-s0" type="number" step="0.1" min="0.5" max="4.0" value="${s.initial_stability_scale}" />
          </div>
        </div>
        <button class="btn" id="btn-save-params">Apply Scheduling Parameters</button>
      </div>

      <div class="queue-grid">
        <div class="panel-card">
          <div class="kicker">Steady-State Workload Projection</div>
          <h3 style="margin:0.2rem 0 0.6rem">Reviews/Day vs. Desired Retention</h3>
          ${renderSvgPolyline(state.workloadCurve, "desired_retention", "estimated_daily_reviews", "Est. reviews/day")}
        </div>
        <div class="panel-card">
          <div class="kicker">Empirical Retention Calibration</div>
          <h3 style="margin:0.2rem 0 0.6rem">Predicted R(t) vs. Actual Recall</h3>
          ${
            calibRows
              ? `<table class="data-table"><thead><tr><th>Bin</th><th>N</th><th>Predicted R</th><th>Empirical</th></tr></thead><tbody>${calibRows}</tbody></table>`
              : `<p class="mono-meta">Accumulate multi-day reviews to populate empirical calibration bins.</p>`
          }
          <div style="margin-top:0.85rem;display:flex;gap:0.5rem;flex-wrap:wrap">
            <button class="btn secondary small" id="btn-opt-fsrs">Run Offline FSRS Optimizer</button>
            <button class="btn secondary small" id="btn-export-json" type="button">Export Raw JSON</button>
            ${
              isStaticBundle
                ? `<label class="btn secondary small" style="cursor:pointer">Import JSON<input id="inp-import-json" type="file" accept="application/json" hidden /></label>`
                : ""
            }
          </div>
          <div id="opt-status" class="mono-meta" style="margin-top:0.5rem"></div>
        </div>
      </div>

      <div class="panel-card">
        <div class="kicker">FSRS-5 19-Parameter Weight Vector (w0 .. w18)</div>
        <div class="weights-grid">${weightsInputs}</div>
        <button class="btn secondary small" id="btn-save-weights">Save Custom Weights</button>
      </div>

      <div class="panel-card">
        <div class="kicker">Course Pack Security &amp; Trust Audit</div>
        <h3 style="margin:0.2rem 0 0.45rem">Community Course Plugin Risk Profile</h3>
        <p class="topic-summary">Third-party course packs carry code-execution risk (if executable <code>solvers/*.py</code> modules are present) and indirect prompt-injection risk (when optional AI features read course prose and <code>[ai]</code> instructions). Audit untrusted community packs before loading, use <code>--disallow-solvers</code> when needed, and only connect stateless, zero-tool completion APIs.</p>
        <p class="mono-meta">Loaded pack: <strong>${esc(ov.course.course_id)}</strong> · Python solvers present: <strong>${
          ((ov.course.trust_signals && ov.course.trust_signals.solver_files) || []).join(", ") || "none"
        }</strong> (execution ${
          ov.course.trust_signals && ov.course.trust_signals.solvers_enabled ? "enabled" : "blocked"
        }) · Custom AI prompt fields: <strong>${
          ov.course.trust_signals && ov.course.trust_signals.has_custom_ai_prompts ? "yes" : "no"
        }</strong></p>
      </div>`;

    container.querySelectorAll("[data-nerd-speed]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const speed = btn.getAttribute("data-nerd-speed");
        const res = await apiPost("/api/settings", { learning_speed: speed });
        state.overview = res.overview;
        applyGlobalChrome();
        renderNerdView();
      });
    });

    container.querySelector("#nerd-toggle-hud").addEventListener("click", async () => {
      const res = await apiPost("/api/settings", { nerd_hud_enabled: !s.nerd_hud_enabled });
      state.overview = res.overview;
      renderNerdView();
    });

    const rSlider = container.querySelector("#inp-r");
    rSlider.addEventListener("input", () => {
      container.querySelector("#lbl-r").textContent = rSlider.value;
    });

    container.querySelector("#btn-save-params").addEventListener("click", async () => {
      const updated = await apiPost("/api/settings", {
        desired_retention: Number(rSlider.value),
        mastery_gate_points: Number(container.querySelector("#inp-gate").value),
        unlock_policy: container.querySelector("#inp-policy").value,
        ai_provider: container.querySelector("#inp-ai-provider").value,
        fire_multiplier: Number(container.querySelector("#inp-fire").value),
        initial_stability_scale: Number(container.querySelector("#inp-s0").value),
      });
      state.overview = updated.overview;
      state.workloadCurve = updated.workload_curve || [];
      applyGlobalChrome();
      renderNerdView();
    });

    container.querySelector("#btn-save-weights").addEventListener("click", async () => {
      const weights = Array.from(container.querySelectorAll(".w-input")).map((el) => Number(el.value));
      const updated = await apiPost("/api/settings", { fsrs_weights: weights });
      state.overview = updated.overview;
      renderNerdView();
    });

    container.querySelector("#btn-opt-fsrs").addEventListener("click", async () => {
      const res = await apiPost("/api/fsrs/optimize", {});
      container.querySelector("#opt-status").textContent =
        `Observations: ${res.observations} · Loss ${res.initial_loss} → ${res.final_loss} (${res.updated ? "weights updated" : "kept current prior"})`;
      if (res.updated) await bootstrap();
    });

    container.querySelector("#btn-export-json").addEventListener("click", async () => {
      const snapshot = await apiGet("/api/telemetry/export");
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `athena-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    const importInput = container.querySelector("#inp-import-json");
    if (importInput) {
      importInput.addEventListener("change", async () => {
        const file = importInput.files && importInput.files[0];
        if (!file) return;
        const parsed = JSON.parse(await file.text());
        const eng = await ensureLocalEngine();
        await eng.importTelemetry(parsed);
        await bootstrap();
      });
    }
  }

  // -------------------------------------------------------------------------
  // View 4: Curriculum Triage Queue (`needs_rewrite`)
  // -------------------------------------------------------------------------

  function renderTriageView() {
    const container = document.getElementById("view-triage");
    const items = state.overview.triage_queue || [];
    if (!items.length) {
      container.innerHTML = `
        <div class="panel-card">
          <div class="kicker">Self-Healing Curriculum Telemetry</div>
          <h3>Zero Flagged Lessons</h3>
          <p class="topic-summary">Blocks flagged unclear ≥3 times or Knowledge Points with chronic lapses (≥3) or &lt;50% first-try accuracy automatically appear here for revision.</p>
        </div>`;
      return;
    }

    container.innerHTML = items
      .map(
        (item) => `
        <div class="panel-card">
          <div class="kicker">Flagged Knowledge Point · ${esc(item.kp_id)}</div>
          <h3 style="margin:0.2rem 0 0.4rem">${esc(item.reason)}</h3>
          <p class="mono-meta">Lapses: ${item.lapses} · First-try: ${item.first_try_passes}/${item.first_try_attempts} · Hot blocks: ${
            (item.hot_blocks || [])
              .map((b) => `${b.block_id} (${b.unclear_count} unclear${b.why_count ? `, ${b.why_count} Why?` : ""})`)
              .join(", ") || "none"
          }</p>
          ${
            item.why_highlights && item.why_highlights.length
              ? `<p class="mono-meta" style="margin-top:0.25rem"><strong>Highlighted &ldquo;Why?&rdquo; gaps to preempt in prose:</strong> ${item.why_highlights
                  .map((h) => `&ldquo;${esc(h)}&rdquo;`)
                  .join(" · ")}</p>`
              : ""
          }
          <div style="display:flex;gap:0.5rem;margin-top:0.6rem">
            <button class="btn secondary small" data-triage-open="${esc(item.topic_id)}">Open Lesson</button>
            ${
              state.overview.ai_active
                ? `<button class="btn small" data-draft-upgrade="${esc(item.kp_id)}">Draft Lesson Upgrade</button>`
                : ""
            }
          </div>
          <div id="upgrade-${esc(item.kp_id.replace(/\./g, "-"))}" style="margin-top:0.75rem"></div>
        </div>`
      )
      .join("");

    container.querySelectorAll("[data-triage-open]").forEach((btn) => {
      btn.addEventListener("click", () => openTopic(btn.getAttribute("data-triage-open")));
    });
    container.querySelectorAll("[data-draft-upgrade]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const kpId = btn.getAttribute("data-draft-upgrade");
        const slot = container.querySelector(`#upgrade-${kpId.replace(/\./g, "-")}`);
        slot.innerHTML = `<p class="mono-meta">Drafting revision…</p>`;
        const res = await apiPost("/api/triage/draft-upgrade", { kp_id: kpId });
        slot.innerHTML = res.available
          ? `<pre style="white-space:pre-wrap;background:var(--bg-well);padding:0.85rem;font-size:0.82rem">${esc(res.proposal_markdown)}</pre>`
          : `<p class="mono-meta">Optional LLM endpoint unavailable.</p>`;
      });
    });
  }

  // -------------------------------------------------------------------------
  // Global Event Listeners
  // -------------------------------------------------------------------------

  document.getElementById("nav-home").addEventListener("click", () => switchView("dag"));
  const courseSwitcherEl = document.getElementById("course-switcher");
  if (courseSwitcherEl) {
    courseSwitcherEl.addEventListener("change", async () => {
      const res = await apiPost("/api/course/select", { course_id: courseSwitcherEl.value });
      state.availableCourses = res.available_courses || state.availableCourses;
      state.overview = res.overview;
      state.workloadCurve = res.workload_curve || [];
      state.calibration = res.calibration || [];
      state.currentTopic = null;
      state.activeKpId = null;
      state.activeExercise = null;
      state.milestoneChallenge = null;
      applyGlobalChrome();
      switchView("dag");
    });
  }
  document.getElementById("drawer-close").addEventListener("click", () => {
    document.getElementById("clarity-drawer").hidden = true;
  });

  // Highlight-to-Ask "Why?" floating toolbar inside Active Lesson
  (function initHighlightToAskWhy() {
    const pop = document.getElementById("selection-popover");
    const whyBtn = document.getElementById("sel-btn-why");
    const askForm = document.getElementById("sel-ask-form");
    const qInput = document.getElementById("sel-input-q");
    if (!pop || !whyBtn || !askForm || !qInput) return;

    function checkStudySelection(ev) {
      if (state.activeView !== "dag" && state.activeView !== "study") return;
      if (ev && ev.target && ev.target.closest && ev.target.closest("#selection-popover")) return;

      const sel = window.getSelection ? window.getSelection() : null;
      if (!sel || sel.isCollapsed || !sel.rangeCount) {
        hideSelectionPopover();
        return;
      }
      const rawText = sel.toString().replace(/\s+/g, " ").trim();
      if (rawText.length < 2 || rawText.length > 320) {
        hideSelectionPopover();
        return;
      }
      const anchorEl =
        sel.anchorNode && sel.anchorNode.nodeType === 1
          ? sel.anchorNode
          : sel.anchorNode && sel.anchorNode.parentElement;
      if (!anchorEl || anchorEl.closest("input, textarea, button, select, #clarity-drawer, #feedback-drawer")) {
        hideSelectionPopover();
        return;
      }
      const blkEl = anchorEl.closest("#view-study [data-block-id]");
      if (!blkEl) {
        hideSelectionPopover();
        return;
      }

      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        hideSelectionPopover();
        return;
      }

      state.activeSelection = {
        kpId: blkEl.getAttribute("data-kp-id") || state.activeKpId || "",
        blockId: blkEl.getAttribute("data-block-id") || "",
        text: rawText,
      };
      qInput.value = "";
      pop.hidden = false;

      const popRect = pop.getBoundingClientRect();
      const topCandidate = rect.top - (popRect.height || 42) - 8;
      const topPx = topCandidate >= 8 ? topCandidate : Math.min(window.innerHeight - 52, rect.bottom + 8);
      const centerLeft = rect.left + rect.width / 2 - (popRect.width || 310) / 2;
      const leftPx = Math.max(8, Math.min(window.innerWidth - (popRect.width || 310) - 8, centerLeft));
      pop.style.top = `${Math.round(topPx)}px`;
      pop.style.left = `${Math.round(leftPx)}px`;
    }

    document.addEventListener("mouseup", (ev) => {
      setTimeout(() => checkStudySelection(ev), 10);
    });
    document.addEventListener("keyup", (ev) => {
      if (ev.key === "Escape") {
        hideSelectionPopover();
        return;
      }
      if (ev.target && ev.target.closest && ev.target.closest("#selection-popover")) return;
      checkStudySelection(ev);
    });
    document.addEventListener("mousedown", (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest("#selection-popover")) return;
      hideSelectionPopover();
    });
    window.addEventListener("scroll", hideSelectionPopover, { passive: true });

    whyBtn.addEventListener("click", () => {
      const s = state.activeSelection;
      if (!s || !s.kpId) return;
      hideSelectionPopover();
      openClarityDrawer(s.kpId, s.blockId, {
        selectedText: s.text,
        autoIntent: "why",
        autoQuestion: "",
      });
    });

    askForm.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const s = state.activeSelection;
      if (!s || !s.kpId) return;
      const customQ = qInput.value.trim();
      hideSelectionPopover();
      openClarityDrawer(s.kpId, s.blockId, {
        selectedText: s.text,
        autoIntent: customQ ? "custom" : "why",
        autoQuestion: customQ,
      });
    });
  })();

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.getAttribute("data-view")));
  });

  document.getElementById("toggle-ai").addEventListener("click", async () => {
    const next = !state.overview.settings.ai_assist_enabled;
    const res = await apiPost("/api/settings", { ai_assist_enabled: next });
    state.overview = res.overview;
    applyGlobalChrome();
    renderActiveView();
  });

  const ffOpenBtn = document.getElementById("btn-ff-feedback");
  const ffDrawer = document.getElementById("feedback-drawer");
  if (ffOpenBtn && ffDrawer) {
    ffOpenBtn.addEventListener("click", () => {
      const s = (state.overview && state.overview.settings) || {};
      document.getElementById("ff-nickname").value = s.tester_nickname || "";
      document.getElementById("ff-invite").value = s.invite_code || "";
      const ctx = state.currentTopic
        ? `Context: Lesson ${state.currentTopic.topic_id || "tune-up"} · ${state.activeKpId || ""}`
        : "Context: Skill Tree";
      document.getElementById("feedback-context").textContent = ctx;
      document.getElementById("ff-status").textContent = "";
      ffDrawer.hidden = false;
    });
    document.getElementById("feedback-close").addEventListener("click", () => {
      ffDrawer.hidden = true;
    });
    document.getElementById("ff-save-profile").addEventListener("click", async () => {
      const tester_nickname = document.getElementById("ff-nickname").value.trim().slice(0, 40);
      const invite_code = document.getElementById("ff-invite").value.trim();
      const res = await apiPost("/api/settings", { tester_nickname, invite_code });
      state.overview = res.overview;
      applyGlobalChrome();
      renderActiveView();
      document.getElementById("ff-status").textContent = "Saved.";
    });
    document.getElementById("ff-send-note").addEventListener("click", async () => {
      if (!isStaticBundle) return;
      const note = document.getElementById("ff-note").value.trim();
      if (!note) return;
      const eng = await ensureLocalEngine();
      const resp = await eng.submitFeedbackNote(note, {
        topic_id: (state.currentTopic && state.currentTopic.topic_id) || "",
        kp_id: state.activeKpId || "",
      });
      document.getElementById("ff-note").value = "";
      document.getElementById("ff-status").textContent = resp.sent
        ? "Feedback sent—thank you!"
        : "Saved locally (feedback endpoint offline).";
    });
  }

  bootstrap().catch((err) => {
    document.getElementById("view-dag").innerHTML = `<div class="panel-card"><strong>Failed to initialize Athena:</strong> ${esc(err.message)}</div>`;
  });
})();
