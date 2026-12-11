/* Athena client application — DAG, Unified/Stepwise Study, Drills, Clarity Drawer, Nerd HUD */
(function () {
  "use strict";

  const { renderMarkdown, esc } = window.AthenaMath;

  const state = {
    csrf: "",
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
    selectedNerdKp: null,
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

  async function bootstrap() {
    const data = await apiGet("/api/bootstrap");
    state.csrf = data.csrf_token;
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
    document.getElementById("course-badge").textContent = `${ov.course.title} (v${ov.course.version})`;
    document.getElementById("xp-pill").textContent =
      `${ov.stats.xp_today} / ${ov.stats.daily_xp_goal} XP · ${ov.stats.streak_days}d streak`;

    document.querySelectorAll(".seg-btn[data-speed]").forEach((btn) => {
      const sp = btn.getAttribute("data-speed");
      const label = sp === "auto" ? `Auto (${ov.effective_speed})` : sp;
      btn.textContent = label;
      btn.classList.toggle("active", settings.learning_speed === sp);
    });

    const nerdBtn = document.getElementById("toggle-nerd");
    nerdBtn.classList.toggle("on", Boolean(settings.nerd_hud_enabled));
    nerdBtn.textContent = settings.nerd_hud_enabled ? "Nerd HUD: On" : "Nerd HUD: Off";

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

  function switchView(viewName) {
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
  // View 1: Skill Graph & Daily Session Queue
  // -------------------------------------------------------------------------

  function renderDagView() {
    const ov = state.overview;
    const q = ov.session_queue;
    const hud = ov.settings.nerd_hud_enabled;
    const container = document.getElementById("view-dag");

    const remedialsHtml = q.ephemeral_remedials.length
      ? q.ephemeral_remedials
          .map(
            (r) => `
          <div class="queue-box remedial">
            <div class="kicker">Targeted Remedial (${r.stage === "due_48h" ? "48h Confirmation" : `${r.mastery_points}/${r.required_points} pts`})</div>
            <div class="topic-title">${esc(r.title)}</div>
            <p class="topic-summary">${esc(r.contrast_rule)}</p>
            <button class="btn small" data-start-remedial="${r.id}">Run Contrastive Drill</button>
          </div>`
          )
          .join("")
      : "";

    const reviewsHtml = `
      <div class="queue-box ${q.compressed_reviews.length ? "due" : ""}">
        <div class="kicker">FIRe-Compressed Reviews</div>
        <div class="topic-title">${q.compressed_reviews.length} selected (${ov.stats.raw_due_reviews} raw due)</div>
        <p class="topic-summary">${
          q.compressed_reviews.length
            ? q.compressed_reviews
                .slice(0, 3)
                .map((c) => `<code>${esc(c.kp_id)}</code> (covers ${c.covers.length})`)
                .join(", ")
            : "All mastered Knowledge Points are above Desired Retention."
        }</p>
        ${
          q.compressed_reviews.length
            ? `<button class="btn small" data-review-kp="${esc(q.compressed_reviews[0].kp_id)}">Start Compressed Review</button>`
            : ""
        }
      </div>`;

    const frontierHtml = `
      <div class="queue-box">
        <div class="kicker">Active Frontier (${esc(ov.effective_speed)} speed)</div>
        <div class="topic-title">${ov.stats.mastered_kps} / ${ov.stats.total_ready_kps} Ready KPs Mastered</div>
        <p class="topic-summary">${
          q.frontier_topics.length
            ? "Next unlocked: " + q.frontier_topics.map((t) => esc(t.title)).join(" · ")
            : "Current ready frontier complete."
        }</p>
        ${
          q.frontier_topics.length
            ? `<button class="btn small" data-open-topic="${esc(q.frontier_topics[0].topic_id)}">Continue Frontier</button>`
            : ""
        }
      </div>`;

    const modulesHtml = ov.modules
      .map((mod) => {
        const cards = mod.topics
          .map((t) => {
            const prereqStr = t.prerequisites.length
              ? "Prereqs: " +
                t.prerequisites.map((p) => `${p.topic_id}${hud ? ` (e=${p.encompassing_weight})` : ""}`).join(", ")
              : "Entry node";

            const kpChips = t.kps
              .map((kp) => {
                const cls = kp.due ? "due" : kp.status === "mastered" ? "mastered" : "";
                const hudTxt =
                  hud && kp.status === "mastered"
                    ? ` · S=${kp.stability}d R=${Math.round(kp.retrievability * 100)}%`
                    : "";
                return `<span class="kp-chip ${cls}">${esc(kp.kp_id)}${hudTxt}</span>`;
              })
              .join("");

            const badge =
              t.node_state === "planned"
                ? "Roadmap Node"
                : t.node_state === "mastered"
                  ? "Mastered"
                  : t.node_state === "available"
                    ? `${t.xp} XP`
                    : `Locked (${t.unmet_prerequisites.join(", ")})`;

            const clickable = t.node_state === "available" || t.node_state === "mastered";
            return `
              <article class="topic-card ${t.node_state}" ${clickable ? `data-open-topic="${esc(t.topic_id)}"` : ""}>
                <div>
                  <div class="mono-meta">${esc(t.topic_id)} · ${esc(badge)}${t.optional ? " · Optional" : ""}</div>
                  <div class="topic-title">${esc(t.title)}</div>
                  <p class="topic-summary">${esc(t.summary)}</p>
                </div>
                <div>
                  <div class="mono-meta">${esc(prereqStr)}</div>
                  ${kpChips ? `<div class="kp-dots">${kpChips}</div>` : ""}
                </div>
              </article>`;
          })
          .join("");

        return `
          <section class="module-section">
            <div class="module-header">
              <h2>${esc(mod.title)}</h2>
              <span class="mono-meta">${esc(mod.summary)}</span>
            </div>
            <div class="topic-grid">${cards}</div>
          </section>`;
      })
      .join("");

    container.innerHTML = `<div class="queue-grid">${remedialsHtml}${reviewsHtml}${frontierHtml}</div>${modulesHtml}`;

    container.querySelectorAll("[data-open-topic]").forEach((el) => {
      el.addEventListener("click", () => openTopic(el.getAttribute("data-open-topic")));
    });
    container.querySelectorAll("[data-review-kp]").forEach((el) => {
      el.addEventListener("click", () => {
        const kpId = el.getAttribute("data-review-kp");
        const topicId = kpId.split(".").slice(0, -1).join(".");
        openTopic(topicId, kpId);
      });
    });
    container.querySelectorAll("[data-start-remedial]").forEach((el) => {
      el.addEventListener("click", () => startRemedial(Number(el.getAttribute("data-start-remedial"))));
    });
  }

  // -------------------------------------------------------------------------
  // View 2: Topic Study & Deterministic Exercise Workbench
  // -------------------------------------------------------------------------

  async function openTopic(topicId, focusKpId = null) {
    const detail = await apiGet(`/api/topic?id=${encodeURIComponent(topicId)}`);
    state.currentTopic = detail;
    state.activeKpId = focusKpId || detail.target_kp_id || (detail.kps[0] && detail.kps[0].kp_id);
    state.lastResult = null;
    switchView("study");
    if (state.activeKpId) {
      await loadNextExercise({ kp_id: state.activeKpId, mode: "study" });
    }
  }

  async function startRemedial(ephemeralId) {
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
          <p>Select an unlocked topic or due review from the <strong>Skill Graph</strong> to begin.</p>
          <button class="btn" id="back-to-graph">Open Skill Graph</button>
        </div>`;
      container.querySelector("#back-to-graph").addEventListener("click", () => switchView("dag"));
      return;
    }

    // Remedial Sidecar Mode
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
            <div class="kicker">Self-Dissolving Ephemeral Remedial Module · ${r.mastery_points}/${r.required_points} pts</div>
            <h2>${esc(r.title)}</h2>
          </div>
          <button class="btn secondary small" id="exit-study">Back to Graph</button>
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

    const hud = state.overview.settings.nerd_hud_enabled;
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
          : `<div class="mono-meta">Gate progress: ${st.mastery_points} / ${st.required_points}</div>`;

        const blocksHtml = kp.blocks
          .map((b) => {
            const flagCls = b.clarity_count > 0 ? "flagged" : "";
            const label = b.clarity_count > 0 ? `?${b.clarity_count}` : "?";
            const inner =
              b.kind === "deep_dive"
                ? `<div class="deep-dive-box"><div class="kicker">${esc(b.title || "Deep Dive")}</div>${renderMarkdown(b.markdown)}</div>`
                : renderMarkdown(b.markdown);
            return `
              <div class="content-block">
                ${inner}
                <button type="button" class="clarity-btn ${flagCls}" data-clarity-kp="${esc(kp.kp_id)}" data-clarity-block="${esc(b.block_id)}" title="Open clarity, references, or flag unclear">${esc(label)}</button>
              </div>`;
          })
          .join("");

        const weHtml = kp.worked_example
          ? `<details class="worked-example-box" ${topic.unified_brief && !isTarget ? "" : "open"}>
               <summary><strong>Worked Example</strong></summary>
               <div class="content-block" style="margin-top:0.55rem">
                 ${renderMarkdown(kp.worked_example.markdown)}
                 <button type="button" class="clarity-btn" data-clarity-kp="${esc(kp.kp_id)}" data-clarity-block="${esc(kp.worked_example.block_id)}" title="Inspect worked example">?</button>
               </div>
             </details>`
          : "";

        return `
          <article class="kp-section ${isTarget ? "active-target" : ""}" id="sec-${esc(kp.kp_id)}">
            <div style="display:flex;justify-content:space-between;align-items:baseline;gap:0.5rem">
              <h3 style="margin:0 0 0.25rem">KP ${kp.index}: ${esc(kp.title)}</h3>
              <button type="button" class="btn secondary small" data-known-cold="${esc(kp.kp_id)}" title="Pin stability to 180+ days">${st.known_cold ? "Unpin Cold" : "Known Cold (180d)"}</button>
            </div>
            ${hudMeta}
            <div style="margin-top:0.85rem">${blocksHtml}${weHtml}</div>
          </article>`;
      })
      .join("");

    const speedBanner =
      topic.effective_speed === "3x" && !topic.any_downshifted
        ? `<span class="mono-meta"> · 3x Leapfrog Active: unified brief + 1 clean solve on top KP masters entire topic</span>`
        : topic.any_downshifted
          ? `<span class="mono-meta"> · Gracefully downshifted to stepwise scaffolding for this topic</span>`
          : "";

    container.innerHTML = `
      <div class="study-header">
        <div>
          <div class="kicker">Topic ${esc(topic.topic_id)} · ${topic.xp} XP${speedBanner}</div>
          <h2 style="margin:0.2rem 0 0.5rem">${esc(topic.title)}</h2>
          <div style="display:flex;flex-wrap:wrap;gap:0.4rem">${kpSelector}</div>
        </div>
        <div style="display:flex;gap:0.5rem">
          <button type="button" class="btn secondary small" id="btn-test-out" title="Skip exposition if you already know this topic">Test-Out Topic</button>
          <button type="button" class="btn secondary small" id="btn-back-dag">Skill Graph</button>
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
      const fireNotes =
        r.fire_updates && r.fire_updates.length
          ? `<div class="mono-meta" style="margin-top:0.45rem">FIRe implicit stability propagated: ${r.fire_updates
              .map((u) => `${u.kp_id} (+${u.delta_stability}d)`)
              .join(", ")}</div>`
          : "";
      const leapNote =
        r.leapfrogged_kps && r.leapfrogged_kps.length
          ? `<div class="mono-meta" style="margin-top:0.35rem"><strong>3x Synthesis Leapfrog:</strong> auto-mastered ${r.leapfrogged_kps.join(", ")}</div>`
          : "";
      const downNote = r.downshifted_now
        ? `<div class="mono-meta" style="margin-top:0.35rem">Shifted to stepwise KP scaffolding for this topic so we isolate the gap cleanly.</div>`
        : "";
      const expLine =
        r.expected_value !== undefined
          ? `<div class="mono-meta">Expected: <strong>${r.expected_value} ${esc(r.unit || "")}</strong></div>`
          : "";
      const solBlock = r.solution ? `<div style="margin-top:0.55rem">${renderMarkdown(r.solution)}</div>` : "";
      const aiNote = r.ai_commentary ? `<p><em>AI Rubric Note:</em> ${esc(r.ai_commentary)}</p>` : "";

      const intervHtml = r.intervention
        ? `<div class="intervention-alert">
             <strong>Longitudinal Pattern Detected:</strong> ${esc(r.intervention.message)}
             ${
               r.intervention.ephemeral_module
                 ? `<div style="margin-top:0.45rem"><button type="button" class="btn small" id="jump-remedial">Open Remedial Sidecar</button></div>`
                 : ""
             }
           </div>`
        : "";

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
            <button type="button" class="btn small" id="btn-next-problem">Next Exercise</button>
          </div>
        </div>
        ${intervHtml}`;
    }

    const modeTag =
      ex.mode === "test_out" ? "Test-Out Challenge" : ex.mode === "remedial" ? "Contrastive Remedial" : "Mastery Practice";

    slot.innerHTML = `
      <div class="drill-card">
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
        if (state.currentTopic && state.currentTopic.remedial) {
          if (state.lastResult && (state.lastResult.ephemeral_archived || (state.lastResult.ephemeral_module && state.lastResult.ephemeral_module.stage === "waiting_48h"))) {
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
  // Offline + Optional AI Block Clarity Drawer (`?`)
  // -------------------------------------------------------------------------

  async function openClarityDrawer(kpId, blockId) {
    const drawer = document.getElementById("clarity-drawer");
    const bodyEl = document.getElementById("drawer-body");
    document.getElementById("drawer-block-id").textContent = `${kpId} :: ${blockId}`;
    drawer.hidden = false;
    state.usedAssistance = state.lastResult === null;

    const resp = await apiPost("/api/clarity", {
      kp_id: kpId,
      block_id: blockId,
      intent: "inspect",
      unclear_flag: false,
      active_exercise: state.lastResult === null,
    });

    const prereqCards = ((state.currentTopic && state.currentTopic.prerequisite_cards) || [])
      .map(
        (p) => `
        <div class="deep-dive-box">
          <div class="mono-meta">Prerequisite ${esc(p.topic_id)} (FIRe e=${p.encompassing_weight})</div>
          <strong>${esc(p.title)}</strong>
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

    const aiControls = state.overview.ai_active
      ? `<div class="panel-card" style="padding:0.85rem">
           <div class="kicker">Optional Socratic AI Tutor</div>
           <p class="mono-meta" style="margin:0 0 0.5rem">Security note: course text &amp; hints are passed into model prompts. Keep AI off on unreviewed community courses.</p>
           <div style="display:flex;flex-wrap:wrap;gap:0.35rem;margin-bottom:0.5rem">
             <button class="btn secondary small" data-ai-intent="intuition">Plain Intuition</button>
             <button class="btn secondary small" data-ai-intent="derivation">Math Derivation</button>
             <button class="btn secondary small" data-ai-intent="desk_example">Market Example</button>
           </div>
           <div class="input-row" style="margin-top:0.4rem">
             <input id="ai-q" type="text" placeholder="Ask a specific question…" />
             <button class="btn small" id="ai-ask-btn">Ask</button>
           </div>
           <div id="ai-reply-slot" style="margin-top:0.65rem"></div>
         </div>`
      : `<p class="mono-meta">Offline Core Mode active: showing pre-authored notes, prerequisite cards, and local FTS5 reference search.</p>`;

    bodyEl.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.85rem">
        <span class="mono-meta">Unclear flags on block: <strong id="blk-flag-cnt">${resp.block_unclear_count}</strong></span>
        <button class="btn secondary small" id="btn-flag-unclear">Flag Block Unclear (+1)</button>
      </div>
      ${aiControls}
      ${deepDives ? `<div class="kicker" style="margin-top:0.9rem">Author Deep-Dive Notes</div>${deepDives}` : ""}
      ${prereqCards ? `<div class="kicker" style="margin-top:0.9rem">Prerequisite Quick-Peek</div>${prereqCards}` : ""}
      <div class="kicker" style="margin-top:0.9rem">Offline FTS5 Reference Search</div>
      <div class="input-row" style="margin-top:0.3rem;margin-bottom:0.6rem">
        <input id="fts-input" type="text" placeholder="Search conventions, accrued, repo, 32nds…" />
        <button class="btn secondary small" id="fts-btn">Search</button>
      </div>
      <div id="fts-results">${refsHtml}</div>`;

    bodyEl.querySelector("#btn-flag-unclear").addEventListener("click", async () => {
      const r2 = await apiPost("/api/clarity", {
        kp_id: kpId,
        block_id: blockId,
        intent: "flag_unclear",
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
      btn.addEventListener("click", () => askAiBlock(kpId, blockId, btn.getAttribute("data-ai-intent"), ""));
    });
    const askBtn = bodyEl.querySelector("#ai-ask-btn");
    if (askBtn) {
      askBtn.addEventListener("click", () => {
        const q = bodyEl.querySelector("#ai-q").value;
        askAiBlock(kpId, blockId, "custom", q);
      });
    }
  }

  async function askAiBlock(kpId, blockId, intent, question) {
    const slot = document.getElementById("ai-reply-slot");
    if (!slot) return;
    slot.innerHTML = `<p class="mono-meta">Querying optional tutor…</p>`;
    const res = await apiPost("/api/clarity", {
      kp_id: kpId,
      block_id: blockId,
      intent,
      question,
      active_exercise: state.lastResult === null,
    });
    slot.innerHTML = res.ai && res.ai.available
      ? `<div class="deep-dive-box">${renderMarkdown(res.ai.answer)}</div>`
      : `<p class="mono-meta">AI endpoint unavailable; use offline references below.</p>`;
  }

  // -------------------------------------------------------------------------
  // View 3: Nerd Mode Engine & FSRS-5 Parameter Inspector
  // -------------------------------------------------------------------------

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
    const s = state.overview.settings;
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
        <div class="kicker">Pacing, Retention &amp; Gate Parameters</div>
        <h2 style="margin-top:0.2rem">Scheduling &amp; Velocity Controls</h2>
        <div class="queue-grid" style="margin-top:1rem">
          <div>
            <label class="mono-meta">Desired Retention R_target: <strong id="lbl-r">${s.desired_retention}</strong></label>
            <input id="inp-r" type="range" min="0.75" max="0.97" step="0.01" value="${s.desired_retention}" style="width:100%" />
            <p class="topic-summary">Lower R_target stretches FSRS intervals ($I \\propto R^{-2}-1$) to cut review volume and maximize frontier speed.</p>
          </div>
          <div>
            <label class="mono-meta">Base Mastery Gate Points (1–3)</label>
            <select id="inp-gate">
              <option value="1" ${s.mastery_gate_points === 1 ? "selected" : ""}>1 (One clean solve = Mastered)</option>
              <option value="2" ${s.mastery_gate_points === 2 ? "selected" : ""}>2 (Accelerated)</option>
              <option value="3" ${s.mastery_gate_points === 3 ? "selected" : ""}>3 (Thorough default)</option>
            </select>
            <label class="mono-meta" style="display:block;margin-top:0.6rem">Prerequisite Policy</label>
            <select id="inp-policy">
              <option value="strict_mastery" ${s.unlock_policy === "strict_mastery" ? "selected" : ""}>Strict Prerequisite Mastery</option>
              <option value="free_navigation" ${s.unlock_policy === "free_navigation" ? "selected" : ""}>Free Navigation (Unlock All Ready Topics)</option>
            </select>
            <label class="mono-meta" style="display:block;margin-top:0.6rem">Optional AI Provider Routing</label>
            <select id="inp-ai-provider">
              <option value="auto" ${(s.ai_provider || "auto") === "auto" ? "selected" : ""}>Auto / Failover (${
                (state.overview.ai_providers || []).map((p) => p.name).join(" → ") || "none configured"
              })</option>
              ${(state.overview.ai_providers || [])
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
        <p class="mono-meta">Loaded pack: <strong>${esc(state.overview.course.course_id)}</strong> · Python solvers present: <strong>${
          (state.overview.course.trust_signals && state.overview.course.trust_signals.solver_files || []).join(", ") || "none"
        }</strong> (execution ${
          state.overview.course.trust_signals && state.overview.course.trust_signals.solvers_enabled ? "enabled" : "blocked"
        }) · Custom AI prompt fields: <strong>${
          state.overview.course.trust_signals && state.overview.course.trust_signals.has_custom_ai_prompts ? "yes" : "no"
        }</strong></p>
      </div>`;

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
          <p class="topic-summary">Blocks flagged unclear ≥3 times or Knowledge Points with chronic lapses (≥3) or <50% first-try accuracy automatically appear here for revision.</p>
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
            (item.hot_blocks || []).map((b) => `${b.block_id} (${b.unclear_count}x)`).join(", ") || "none"
          }</p>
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
  document.getElementById("drawer-close").addEventListener("click", () => {
    document.getElementById("clarity-drawer").hidden = true;
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.getAttribute("data-view")));
  });

  document.querySelectorAll(".seg-btn[data-speed]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const speed = btn.getAttribute("data-speed");
      const res = await apiPost("/api/settings", { learning_speed: speed });
      state.overview = res.overview;
      applyGlobalChrome();
      if (state.currentTopic && !state.currentTopic.remedial) {
        await openTopic(state.currentTopic.topic_id);
      } else {
        renderActiveView();
      }
    });
  });

  document.getElementById("toggle-nerd").addEventListener("click", async () => {
    const next = !state.overview.settings.nerd_hud_enabled;
    const res = await apiPost("/api/settings", { nerd_hud_enabled: next });
    state.overview = res.overview;
    applyGlobalChrome();
    renderActiveView();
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
        ? `Context: Topic ${state.currentTopic.topic_id || "remedial"} · ${state.activeKpId || ""}`
        : "Context: Skill Graph";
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
