# Athena — System & Pedagogical Design

Athena is a self-hosted mastery learning engine built for a **post-AI world**—combining **first-principles causal intuition**, **interactive visual mental models**, **Bloom's Mastery Learning**, **Sweller's Worked-Example Effect**, **FSRS-5 (Free Spaced Repetition Scheduler)** memory modeling, and **Fractional Implicit Repetition (FIRe)** over hierarchical skill graphs—with strictly optional AI tutoring and grading hooks.

---

## 1. Pedagogical North Star: Educating for a Post-AI World

Computers and language models already execute arithmetic, formula plug-and-chug, and rote definition lookup instantaneously at zero marginal cost. Training a human to memorize unmotivated equations and evaluate `(1.02375)^(-14)` by hand optimizes for an obsolete clerical skill set.

Athena is designed around what makes a human expert **formidable alongside computation and AI**: deep structural intuition, knowing *why* mechanisms and conventions exist, seeing how concepts interlock across a system, rapid mental order-of-magnitude sanity-checking, and immediately spotting when an automated script or model output violates a fundamental invariant.

### Four Non-Negotiable Curriculum Rules
1. **"Why" Before "What" (Preemptive Motivation + Highlight-to-Ask `"Why?"` Loop):**
   - Unmotivated textbook assertions lack elaborative-encoding hooks in human memory, making them nearly impossible to retain. Static course prose must **preemptively answer *"Why?"***—starting from the underlying puzzle, no-arbitrage law, physical/computational constraint, or historical friction that *forces* a concept or convention to exist before stating its formula.
   - As a second line of defense (and curriculum-improvement sensor), learners can **highlight any phrase, term, or equation** in a lesson to pop up a 1-click **`Why?`** prompt (or type a custom question, defaulting to `"Why?"`). Optional AI answers with the causal mechanism rather than restating definitions, while Zero-LLM mode runs instant FTS5 reference lookup on the highlighted phrase—and repeated `"Why?"` highlights on the same excerpt automatically feed **Curriculum Triage** so authors bake the missing motivation directly into the core prose.
2. **System Topology, Limiting Cases & Directional Intuition:**
   - Teach how each node connects to upstream prerequisites and downstream mechanisms, how formulas behave at extremes ($T \to 0$, $m \to \infty$, zero-bound vs. high-rate regimes), and *which force dominates* when two effects collide.
3. **Anti-Calculator Exercise Mandate (Ban Mechanical Drudgery):**
   - **Never ask learners to act as pocket calculators.** If solving an exercise mostly tests punching multi-decimal powers, logarithms, or tedious arithmetic into a keypad, it is an anti-pattern.
   - Exercises must instead train and test **post-AI human judgment**:
     - *Mental Structural Laws & Scaling Rules-of-Thumb:* Parametric drills use clean, human-friendly numbers chosen so the learner executes the *structural relationship* in their head in seconds (e.g., no-arbitrage dot-product replication, the `+1 bp per 72 bps` `ACT/360 → ACT/365` rule, `DV01 × Δy`, XOR key cancellation).
     - *Causal & Comparative-Statics Scenarios:* Predict direction, sign, convexity, and regime behavior *without* brute-force calculation.
     - *"Audit the Broken Model / Spot the Fake Arbitrage":* Diagnose subtle invariant violations, hidden risks, or convention mismatches in plausible analyst pitches and automated model outputs.
     - *Synthesis & Mechanism Critiques:* Free-response rubric prompts requiring crisp causal explanation of how multiple moving parts interact.
4. **Interactive Visual Manipulation (`:::widget`):**
   - Let deterministic client-side widgets handle continuous calculation and animation in real time while the learner drags parameters, tests failure modes, and builds direct visual/kinesthetic intuition for the governing math.

---

## 2. Architecture Boundaries

- **Deterministic Core (`athena/`):** Pure Python 3.11+ standard-library backend (`sqlite3` in WAL mode + FTS5 full-text reference search, `tomllib` course loader, safe `ast` expression evaluator, `ThreadingHTTPServer`).
- **Declarative Course Packs (`courses/<slug>/`):** Plain-text `TOML` + `CommonMark/LaTeX` packages governed by [docs/COURSE_SPEC.md](docs/COURSE_SPEC.md). Code and pure solvers are licensed under `Apache-2.0`; curriculum prose and non-code educational assets are licensed under `CC-BY-SA-4.0`.
- **Out-of-Tree Learner State (`$ATHENA_DATA_DIR/learner.db`):** All user review logs, FSRS weights, clarity telemetry, and ephemeral remedial modules live strictly outside the Git working tree (defaulting to `~/.local/share/athena/learner.db`).
- **Optional AI Layer (`athena/ai.py`):** Disabled by default when no provider key is configured (`ATHENA_AI_ENABLED=false`), and toggleable per session in the header UI. Supports standard HTTPS JSON chat-completion endpoints for Socratic block explanations, automated free-response rubric evaluation, narrative error post-mortems, and curriculum patch proposals.

---

## 3. Pedagogical & Scheduling Mechanics

### 3.1 Prerequisite DAG & Fractional Implicit Repetition (FIRe)
- A **Course** is a Directed Acyclic Graph (DAG) of **Topics**, each divided into sequential **Knowledge Points (KPs)** ordered from foundational mechanics to synthesis.
- Edges carry both a boolean `prerequisite` gate and an `encompassing_weight` $e_{A \to B} \in [0, 1]$ measuring how strongly solving an exercise in $A$ forces active execution of upstream skill $B$.
- **FSRS-5 DSR State:** Every KP tracks **Difficulty** $D \in [1, 10]$, **Stability** $S$ (days for recall probability to decay from $100\%$ to $90\%$), and instantaneous **Retrievability**:
  $$R(t) = \left(1 + \frac{19}{81} \cdot \frac{t}{S}\right)^{-0.5}$$
- **Upward Implicit Credit & Downward Blame:** Passing a downstream KP $A$ propagates discounted stability credit ($\gamma = e_{A \leadsto B} \cdot \min(1, t_B / I_B)$) down encompassing paths ($\le 3$ hops, $e_{A \leadsto B} \ge 0.25$), updating `last_implicit_seen_at` while keeping `last_explicit_seen_at` auditable. Failing $A$ on a known prerequisite trap flags the implicated upstream KP for immediate re-anchoring.
- **Review Compression:** The daily session planner uses greedy weighted set-cover to select high-level synthesis reviews that clear multiple due prerequisites simultaneously.

### 3.2 Learning Speed Dial vs. Prior-Knowledge Test-Out
- **`Learning Speed` (`1x` | `2x` | `3x` | `auto`) — For Fast Learners of *New* Material:**
  - Keeps 100% of teaching expositions visible (rendered as a single unified Topic brief at `2x/3x` without forced step-by-step drip-feeding).
  - Compresses exercise gates (`mastery_gate_points = 3` at `1x` $\to$ `2` at `2x` $\to$ `1` synthesis leapfrog at `3x`). At `3x`, passing the top KP's synthesis exercise unassisted on the first try automatically masters preceding sub-KPs in that Topic via intra-topic FIRe and applies an initial stability boost $S_0$; missing it gracefully downshifts scaffolding for that Topic alone.
- **`Test-Out` & `Known Cold` — For *Prior* Knowledge:**
  - `Test-Out` skips exposition and serves unscaffolded challenge problems to credit full Topic mastery.
  - `Known Cold` pins trivial KPs directly to $S = 180$ days so they never consume explicit review slots unless blamed by a downstream mistake.

### 3.3 Longitudinal Error Diagnosis & Ephemeral Remedial Micro-Modules
- Parametric generators and scenario distractors tag mistakes with canonical `misconception` IDs mapped to `implicated_kps` in `course.toml`.
- When a `misconception` clusters ($\ge 3$ hits across recent attempts), Athena either:
  1. **Re-anchors** a single decayed upstream KP, or
  2. Injects a temporary **Ephemeral Remedial Sidecar Module** contrasting the learner's recent errors against the governing rules of the confused KPs and serving 4 interleaved discrimination drills. Once cleared (plus one 48-hour confirmation review), the ephemeral node archives automatically without bloating the permanent review deck.

### 3.4 Block & Highlight-Level Friction Telemetry (`"Why?"` Loop & Curriculum Triage)
- Every exposition block, interactive widget, and worked-example step carries a stable `block_id`.
- Highlighting any text or formula surfaces a floating **`Why?`** / **`Ask…`** popover anchored to `(kp_id, block_id, selected_text)`, and clicking `?` opens the offline-ready Clarity Drawer (author deep-dive notes, inline prerequisite KP cards, local SQLite FTS5 reference search pre-seeded with any highlighted excerpt, and a *"Flag Unclear / Needs Why"* counter, plus optional Socratic AI tabs led by **`Why?`**).
- Blocks with $\ge 3$ unclear flags, $\ge 3$ repeated `"Why?"` highlights, or KPs with high first-try failure / lapse rates automatically enter the **Curriculum Triage Queue** (`needs_rewrite = true`) alongside the exact highlighted excerpts (`why_highlights`) so authors can preempt those questions in static prose.

---

## 4. Visual Theme Architecture (`data-theme`)

All surfaces, native MathML formulas, and SVG charts consume semantic CSS custom properties (`<html data-theme="...">`) with zero external font CDNs:
1. **`academy` *(Implemented Default)*:** Charcoal ink on warm stone/off-white paper, classic book serif typography, crisp monospace tickers, textbook measure.
2. **`cyberpunk` *(Planned Token Preset)*:** Phosphor green and warm amber on carbon black, cassette-futurism CRT terminal styling.
3. **`y2k` *(Planned Token Preset)*:** 1990s plain-HTML hypertext minimalism (`#000000` on `#FFFFFF`, classic blue/purple underlined links, crisp `0px`-radius borders and rules).
4. **`vice84` *(Planned Token Preset)*:** 1980s twilight retrowave with deep indigo surfaces and purple-pink-orange-cyan sunset accents.

---

## 5. Security & Extension Hooks

- **Loopback & Fail-Closed Trusted-Header Auth:** Binds to `127.0.0.1:8444` by default. Supports `ATHENA_AUTH_MODE=none` (local single-user desktop), `trusted_header` (verifying reverse-proxy identity headers fail-closed, returning `503` if unconfigured and `403` on mismatch), or `bearer`, plus CSRF token verification on all mutating `POST` routes.
- **Community Course Threat Model (RCE & Indirect Prompt Injection):**
  - *Executable Solvers (`solvers/*.py`):* Static AST import checks provide defense-in-depth against accidental I/O, not a hardened sandbox against adversarial Python execution. `--disallow-solvers` (`ATHENA_ALLOW_SOLVERS=false`) disables Python solver loading completely for untrusted third-party courses, and `athena lint` / `serve` emit explicit trust notices whenever `solvers/*.py` files exist.
  - *Indirect Prompt Injection:* Course prose, rubrics, and `[ai]` persona fields enter LLM prompts when optional AI tutoring is enabled. Athena mitigates blast radius by issuing strictly stateless, zero-tool completion requests, escaping all rendered HTML/MathML on the client, surfacing course trust indicators in the UI, and warning operators never to route `ATHENA_LLM_BASE_URL` through a tool-enabled agent gateway.
- **Vendor-Neutral Connectors:** Exposes `GET /api/v1/summary` (compact read-only study status) and optional outbound JSON webhooks on `module.mastered` and `kp.needs_rewrite`.

---

## 6. Engine & Course-Spec Roadmap

- **Additional Built-In Theme Presets:** Complete CSS token palettes and toggle UI for `cyberpunk`, `y2k`, and `vice84` alongside `academy`.
- **Real-Time Audio & MIDI Input (`audio_performance` Exercise Archetype):** Extend the zero-LLM client engine with `Web Audio API` (`AudioWorklet` pitch tracking in `±cents`, spectral-flux onset timing in `±ms` against a metronome grid, and polyphonic chord matching) plus optional `WebMIDI` capture so community courses can teach **musical instruments, sight-reading, ear training, and spoken pronunciation** with full FIRe graph compression, deterministic performance-error traps, ephemeral measure-level remediation, and optional multimodal AI phrasing feedback.
- **Adaptive Bayesian Placement Diagnostic:** Fast 15-minute graph binary search to initialize FSRS states across partially known courses prior to daily study.
