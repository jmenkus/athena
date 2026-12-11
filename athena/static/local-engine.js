/* Zero-backend client-side Athena engine (IndexedDB + FSRS-5 + FIRe + Safe Expression Parser + F&F Beacons) */
(function (root) {
  "use strict";

  const DEFAULT_WEIGHTS = [
    0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046,
    1.54575, 0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315,
    2.9898, 0.51655, 0.6621,
  ];
  const FSRS_FACTOR = 19.0 / 81.0;

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  // -------------------------------------------------------------------------
  // FSRS-5 + FIRe Pure Math
  // -------------------------------------------------------------------------

  function retrievability(elapsedDays, stability) {
    if (stability <= 0) return 0;
    if (elapsedDays <= 0) return 1;
    return Math.pow(1 + FSRS_FACTOR * (elapsedDays / stability), -0.5);
  }

  function nextIntervalDays(stability, desiredRetention = 0.9) {
    if (stability <= 0) return 0;
    const r = clamp(desiredRetention, 0.7, 0.99);
    return Math.max(0.05, (81 / 19) * stability * (Math.pow(r, -2) - 1));
  }

  function forgettingCurvePoints(stability, horizonDays = 60, steps = 25) {
    if (stability <= 0 || steps < 2) return [{ day: 0, r: 0 }];
    const span = Math.max(1, horizonDays);
    const pts = [];
    for (let i = 0; i < steps; i++) {
      const day = (span * i) / (steps - 1);
      pts.push({ day: Number(day.toFixed(2)), r: Number(retrievability(day, stability).toFixed(4)) });
    }
    return pts;
  }

  function initialDifficulty(grade, w) {
    return clamp(w[4] - Math.exp(w[5] * (grade - 1)) + 1, 1, 10);
  }

  function updateDifficulty(d, grade, w) {
    const delta = -w[6] * (grade - 3);
    const damped = d + delta * ((10 - d) / 9);
    const anchor = initialDifficulty(4, w);
    return clamp(w[7] * anchor + (1 - w[7]) * damped, 1, 10);
  }

  function recallStability(s, d, r, grade, w) {
    const mod = grade === 2 ? w[15] : grade === 4 ? w[16] : 1;
    const inc =
      Math.exp(w[8]) *
      (11 - d) *
      Math.pow(Math.max(s, 0.05), -w[9]) *
      (Math.exp(w[10] * (1 - r)) - 1) *
      mod;
    return Math.max(0.1, s * (1 + Math.max(0, inc)));
  }

  function lapseStability(s, d, r, w) {
    const dropped =
      w[11] *
      Math.pow(clamp(d, 1, 10), -w[12]) *
      (Math.pow(Math.max(s, 0.05) + 1, w[13]) - 1) *
      Math.exp(w[14] * (1 - r));
    return clamp(dropped, 0.1, Math.max(0.1, s));
  }

  function stepFsrs(state, grade, elapsedDays = 0, weights = DEFAULT_WEIGHTS, s0Scale = 1) {
    const w = Array.isArray(weights) && weights.length === 19 ? weights : DEFAULT_WEIGHTS;
    const scale = clamp(s0Scale, 0.25, 6);
    if (!state.reps || state.stability <= 0) {
      const s0 = Math.max(0.1, w[grade - 1] * scale);
      return {
        stability: s0,
        difficulty: initialDifficulty(grade, w),
        reps: 1,
        lapses: grade === 1 ? 1 : 0,
        explicit_stability_anchor: s0,
      };
    }
    const dNext = updateDifficulty(state.difficulty, grade, w);
    const t = Math.max(0, elapsedDays);
    if (grade === 1) {
      const rNow = retrievability(t, state.stability);
      const sNext = lapseStability(state.stability, state.difficulty, rNow, w);
      return {
        stability: sNext,
        difficulty: dNext,
        reps: state.reps + 1,
        lapses: (state.lapses || 0) + 1,
        explicit_stability_anchor: sNext,
      };
    }
    let sNext;
    if (t < 1) {
      sNext = Math.max(state.stability, state.stability * Math.exp(w[17] * (grade - 3 + w[18])));
    } else {
      const rNow = retrievability(t, state.stability);
      sNext = recallStability(state.stability, state.difficulty, rNow, grade, w);
    }
    return {
      stability: sNext,
      difficulty: dNext,
      reps: state.reps + 1,
      lapses: state.lapses || 0,
      explicit_stability_anchor: sNext,
    };
  }

  function computeEncompassingPaths(directEdges, maxHops = 3, minWeight = 0.25) {
    const out = {};
    for (const start of Object.keys(directEdges)) {
      const best = {};
      const stack = [[start, 1.0, 0]];
      while (stack.length) {
        const [node, weight, hops] = stack.pop();
        if (hops >= maxHops) continue;
        for (const [prereq, ew] of directEdges[node] || []) {
          if (prereq === start || ew <= 0) continue;
          const cand = weight * clamp(ew, 0, 1);
          if (cand >= minWeight && cand > (best[prereq] || 0)) {
            best[prereq] = Number(cand.toFixed(4));
            stack.push([prereq, cand, hops + 1]);
          }
        }
      }
      if (Object.keys(best).length) out[start] = best;
    }
    return out;
  }

  function applyFireImplicitCredit(anc, weight, elapsedDays, desiredR = 0.9, mult = 1, weights = DEFAULT_WEIGHTS) {
    if (!anc.reps || anc.stability <= 0 || weight <= 0) return [anc, 0];
    const targetI = Math.max(0.5, nextIntervalDays(anc.stability, desiredR));
    const discount = clamp(Math.max(0.15, elapsedDays / targetI), 0.15, 1);
    const gamma = clamp(weight * mult * discount, 0, 0.85);
    const rEff = retrievability(Math.max(0.25, elapsedDays), anc.stability);
    const hyp = recallStability(anc.stability, anc.difficulty, rEff, 3, weights);
    const rawDelta = Math.max(0, gamma * (hyp - anc.stability));
    const anchor = anc.explicit_stability_anchor > 0 ? anc.explicit_stability_anchor : anc.stability;
    const cap = anchor * 2.5;
    const sNew = anc.stability < cap ? Math.min(cap, anc.stability + rawDelta) : anc.stability;
    const delta = Math.max(0, sNew - anc.stability);
    return [{ ...anc, stability: sNew, explicit_stability_anchor: anchor }, delta];
  }

  function selectCompressedReviews(dueKps, masteredKps, encompassingMap, limit = 8) {
    const uncovered = new Set(dueKps);
    const mastered = new Set(masteredKps);
    const selected = [];
    while (uncovered.size && selected.length < limit) {
      let bestKp = null;
      let bestScore = -1;
      let bestCovered = [];
      const cands = new Set(uncovered);
      for (const m of mastered) {
        const map = encompassingMap[m] || {};
        if (Object.keys(map).some((a) => uncovered.has(a))) cands.add(m);
      }
      for (const cand of Array.from(cands).sort()) {
        const direct = uncovered.has(cand) ? 1 : 0;
        const covered = direct ? [cand] : [];
        let gain = 0;
        for (const [anc, w] of Object.entries(encompassingMap[cand] || {})) {
          if (uncovered.has(anc) && w >= 0.4) {
            gain += w;
            covered.push(anc);
          }
        }
        const score = direct + gain - (direct === 0 ? 0.35 : 0);
        if (score > bestScore && covered.length) {
          bestScore = score;
          bestKp = cand;
          bestCovered = covered;
        }
      }
      if (!bestKp) break;
      selected.push({ kp_id: bestKp, covers: bestCovered, compression_score: Number(bestScore.toFixed(3)) });
      bestCovered.forEach((k) => uncovered.delete(k));
    }
    return selected;
  }

  // -------------------------------------------------------------------------
  // Zero-eval() Safe Mathematical & Finance Expression Evaluator
  // -------------------------------------------------------------------------

  function pvAnnuity(rate, periods) {
    const n = Math.trunc(periods);
    if (n <= 0) return 0;
    if (Math.abs(rate) < 1e-10) return n;
    return (1 - Math.pow(1 + rate, -n)) / rate;
  }

  function bondCleanPrice(couponPct, ytmPct, years, freq = 2) {
    const m = Math.max(1, Math.trunc(freq));
    const n = Math.max(1, Math.round(years * m));
    const c = ((couponPct / 100) * 100) / m;
    const y = ytmPct / 100 / m;
    return c * pvAnnuity(y, n) + 100 / Math.pow(1 + y, n);
  }

  function bondDv01(c, y, yrs, f = 2) {
    return bondCleanPrice(c, y - 0.005, yrs, f) - bondCleanPrice(c, y + 0.005, yrs, f);
  }

  function fmtTicks(ticks, half = 0, eighths = 0) {
    const t = Math.trunc(ticks);
    const e = eighths ? Math.trunc(eighths) : half ? 4 : 0;
    const base = String(t).padStart(2, "0");
    if (e === 0) return base;
    if (e === 4) return `${base}+`;
    return `${base}${e}`;
  }

  function ticksToDecimal(handle, ticks, eighths = 0) {
    return Number(handle) + (Number(ticks) + Number(eighths) / 8) / 32;
  }

  const SAFE_FUNCS = {
    abs: Math.abs,
    round: (v, d = 0) => {
      const f = Math.pow(10, d);
      return Math.round(v * f) / f;
    },
    min: Math.min,
    max: Math.max,
    int: Math.trunc,
    float: Number,
    exp: Math.exp,
    log: Math.log,
    sqrt: Math.sqrt,
    pow: Math.pow,
    pv_annuity: pvAnnuity,
    bond_clean_price: bondCleanPrice,
    bond_dv01: bondDv01,
    fmt_ticks: fmtTicks,
    ticks_to_decimal: ticksToDecimal,
  };

  function tokenizeExpr(src) {
    const tokens = [];
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === "'" || ch === '"') {
        const q = ch;
        let j = i + 1;
        let str = "";
        while (j < src.length && src[j] !== q) {
          if (src[j] === "\\" && j + 1 < src.length) {
            str += src[j + 1];
            j += 2;
          } else {
            str += src[j++];
          }
        }
        tokens.push({ t: "str", v: str });
        i = j + 1;
        continue;
      }
      if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] || ""))) {
        let j = i;
        while (j < src.length && /[0-9.eE+-]/.test(src[j])) {
          if ((src[j] === "+" || src[j] === "-") && !/[eE]/.test(src[j - 1])) break;
          j++;
        }
        tokens.push({ t: "num", v: Number(src.slice(i, j)) });
        i = j;
        continue;
      }
      if (/[a-zA-Z_]/.test(ch)) {
        let j = i;
        while (j < src.length && /[a-zA-Z0-9_]/.test(src[j])) j++;
        const id = src.slice(i, j);
        tokens.push({ t: "id", v: id });
        i = j;
        continue;
      }
      const two = src.slice(i, i + 2);
      if (["**", "//", "==", "!=", "<=", ">="].includes(two)) {
        tokens.push({ t: "op", v: two });
        i += 2;
        continue;
      }
      if ("+-*/%(),<>^&|".includes(ch)) {
        tokens.push({ t: "op", v: ch });
        i++;
        continue;
      }
      throw new Error(`Unexpected character '${ch}' in expression`);
    }
    return tokens;
  }

  function evalExpr(exprStr, env) {
    const tokens = tokenizeExpr(String(exprStr));
    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];

    function parseIfExpr() {
      const val = parseOr();
      if (peek() && peek().t === "id" && peek().v === "if") {
        next();
        const cond = parseOr();
        if (!peek() || peek().t !== "id" || peek().v !== "else") {
          throw new Error("Expected 'else' in conditional expression");
        }
        next();
        const alt = parseIfExpr();
        return cond ? val : alt;
      }
      return val;
    }

    function parseOr() {
      let left = parseAnd();
      while (peek() && peek().t === "id" && peek().v === "or") {
        next();
        const right = parseAnd();
        left = Boolean(left) || Boolean(right);
      }
      return left;
    }

    function parseAnd() {
      let left = parseNot();
      while (peek() && peek().t === "id" && peek().v === "and") {
        next();
        const right = parseNot();
        left = Boolean(left) && Boolean(right);
      }
      return left;
    }

    function parseNot() {
      if (peek() && peek().t === "id" && peek().v === "not") {
        next();
        return !parseNot();
      }
      return parseCompare();
    }

    function parseCompare() {
      let left = parseBitwise();
      while (peek() && peek().t === "op" && ["==", "!=", "<", "<=", ">", ">="].includes(peek().v)) {
        const op = next().v;
        const right = parseBitwise();
        if (op === "==") left = left === right;
        else if (op === "!=") left = left !== right;
        else if (op === "<") left = left < right;
        else if (op === "<=") left = left <= right;
        else if (op === ">") left = left > right;
        else if (op === ">=") left = left >= right;
      }
      return left;
    }

    function parseBitwise() {
      let left = parseAdd();
      while (peek() && peek().t === "op" && ["^", "&", "|"].includes(peek().v)) {
        const op = next().v;
        const right = parseAdd();
        if (op === "^") left = Math.trunc(left) ^ Math.trunc(right);
        else if (op === "&") left = Math.trunc(left) & Math.trunc(right);
        else if (op === "|") left = Math.trunc(left) | Math.trunc(right);
      }
      return left;
    }

    function parseAdd() {
      let left = parseMul();
      while (peek() && peek().t === "op" && (peek().v === "+" || peek().v === "-")) {
        const op = next().v;
        const right = parseMul();
        left = op === "+" ? left + right : left - right;
      }
      return left;
    }

    function parseMul() {
      let left = parseUnary();
      while (peek() && peek().t === "op" && ["*", "/", "//", "%"].includes(peek().v)) {
        const op = next().v;
        const right = parseUnary();
        if (op === "*") left = left * right;
        else if (op === "/") left = left / right;
        else if (op === "//") left = Math.floor(left / right);
        else left = left % right;
      }
      return left;
    }

    function parseUnary() {
      if (peek() && peek().t === "op" && (peek().v === "+" || peek().v === "-")) {
        const op = next().v;
        const v = parseUnary();
        return op === "-" ? -v : +v;
      }
      return parsePow();
    }

    function parsePow() {
      const base = parseAtom();
      if (peek() && peek().t === "op" && peek().v === "**") {
        next();
        const exp = parseUnary();
        return Math.pow(base, exp);
      }
      return base;
    }

    function parseAtom() {
      const tok = next();
      if (!tok) throw new Error("Unexpected end of expression");
      if (tok.t === "num" || tok.t === "str") return tok.v;
      if (tok.t === "op" && tok.v === "(") {
        const v = parseIfExpr();
        if (!peek() || peek().v !== ")") throw new Error("Missing ')'");
        next();
        return v;
      }
      if (tok.t === "id") {
        if (peek() && peek().t === "op" && peek().v === "(") {
          next();
          const args = [];
          if (!(peek() && peek().t === "op" && peek().v === ")")) {
            while (true) {
              args.push(parseIfExpr());
              if (peek() && peek().t === "op" && peek().v === ",") next();
              else break;
            }
          }
          if (!peek() || peek().v !== ")") throw new Error("Missing ')' in call");
          next();
          const fn = SAFE_FUNCS[tok.v];
          if (!fn) throw new Error(`Function '${tok.v}' not allowlisted`);
          return fn(...args);
        }
        if (tok.v === "True") return true;
        if (tok.v === "False") return false;
        if (tok.v === "pi") return Math.PI;
        if (tok.v === "e") return Math.E;
        if (Object.prototype.hasOwnProperty.call(env, tok.v)) return env[tok.v];
        throw new Error(`Unknown identifier '${tok.v}'`);
      }
      throw new Error(`Unexpected token '${tok.v}'`);
    }

    const res = parseIfExpr();
    if (pos !== tokens.length) throw new Error("Trailing tokens in expression");
    return res;
  }

  // Deterministic PRNG (Mulberry32) for reproducible seeded sampling
  function makeRng(seedInt) {
    let a = seedInt >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashSeed(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function sampleParam(spec, rand) {
    const dist = spec.dist || "choice";
    if (dist === "int") {
      const lo = Math.trunc(spec.min);
      const hi = Math.trunc(spec.max);
      return lo + Math.floor(rand() * (hi - lo + 1));
    }
    if (dist === "grid") {
      const lo = Number(spec.min);
      const hi = Number(spec.max);
      const step = Number(spec.step);
      const steps = Math.max(0, Math.round((hi - lo) / step));
      return Number((lo + Math.floor(rand() * (steps + 1)) * step).toFixed(6));
    }
    if (dist === "uniform") {
      const lo = Number(spec.min);
      const hi = Number(spec.max);
      const dec = spec.round !== undefined ? Number(spec.round) : 4;
      return Number((lo + rand() * (hi - lo)).toFixed(dec));
    }
    const vals = spec.values || [];
    return vals[Math.floor(rand() * vals.length)];
  }

  function renderTemplate(tpl, env) {
    return String(tpl || "").replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (_, k) => {
      const v = env[k];
      if (typeof v === "number") return Number(v.toFixed(6)).toString();
      return v !== undefined ? String(v) : "";
    });
  }

  // -------------------------------------------------------------------------
  // IndexedDB Persistence Store (with transparent in-memory fallback for tests)
  // -------------------------------------------------------------------------

  async function openStateStore(courseId) {
    const key = `athena_state_${courseId}`;
    if (typeof indexedDB === "undefined") {
      let mem = null;
      return {
        async load() {
          return mem ? JSON.parse(JSON.stringify(mem)) : null;
        },
        async save(obj) {
          mem = JSON.parse(JSON.stringify(obj));
        },
      };
    }
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("athena_static_v1", 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("courses")) {
          req.result.createObjectStore("courses");
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return {
      load() {
        return new Promise((resolve, reject) => {
          const tx = db.transaction("courses", "readonly");
          const req = tx.objectStore("courses").get(key);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => reject(req.error);
        });
      },
      save(obj) {
        return new Promise((resolve, reject) => {
          const tx = db.transaction("courses", "readwrite");
          tx.objectStore("courses").put(obj, key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      },
    };
  }

  // -------------------------------------------------------------------------
  // Local Static Engine Factory
  // -------------------------------------------------------------------------

  async function createLocalEngine(bundle, options = {}) {
    const course = bundle.course;
    const topicsById = {};
    const kpsById = {};
    for (const mod of bundle.modules) {
      for (const t of mod.topics) {
        topicsById[t.topic_id] = t;
        for (const kp of t.kps) kpsById[kp.kp_id] = kp;
      }
    }

    // Build KP encompassing map
    const direct = {};
    for (const kpId of Object.keys(kpsById)) direct[kpId] = [];
    for (const t of Object.values(topicsById)) {
      for (let i = 1; i < t.kps.length; i++) {
        direct[t.kps[i].kp_id].push([t.kps[i - 1].kp_id, 0.85]);
      }
      if (t.kps.length) {
        for (const p of t.prerequisites || []) {
          const pt = topicsById[p.topic_id];
          if (pt && pt.kps.length && p.encompassing_weight > 0) {
            const topKp = pt.kps[pt.kps.length - 1].kp_id;
            for (const kp of t.kps) direct[kp.kp_id].push([topKp, p.encompassing_weight]);
          }
        }
      }
    }
    const kpEncompassing = computeEncompassingPaths(direct, 3, 0.25);

    const store = options.store || (await openStateStore(course.course_id));
    let db = await store.load();
    if (!db) {
      db = {
        settings: {
          learning_speed: "auto",
          desired_retention: 0.9,
          mastery_gate_points: course.defaults?.mastery_gate_points || 3,
          fire_multiplier: 1.0,
          initial_stability_scale: 1.0,
          new_vs_review_ratio: 0.65,
          unlock_policy: "strict_mastery",
          daily_xp_goal: 25,
          theme: "academy",
          ai_assist_enabled: true,
          nerd_hud_enabled: false,
          fsrs_weights: DEFAULT_WEIGHTS.slice(),
          tester_nickname: "",
          invite_code: "",
        },
        kp_states: {},
        reviews: [],
        learning_rate_log: [],
        fire_ledger: [],
        block_clarity: {},
        attempt_errors: [],
        ephemeral_modules: [],
      };
    }
    if (!Array.isArray(db.learning_rate_log)) db.learning_rate_log = [];
    for (const kpId of Object.keys(kpsById)) {
      if (!db.kp_states[kpId]) {
        db.kp_states[kpId] = {
          kp_id: kpId,
          topic_id: kpsById[kpId].topic_id,
          status: "new",
          mastery_points: 0,
          stability: 0,
          difficulty: 5,
          reps: 0,
          lapses: 0,
          explicit_stability_anchor: 0,
          last_explicit_seen_at: null,
          last_implicit_seen_at: null,
          known_cold: false,
          downshifted: false,
          first_try_passes: 0,
          first_try_attempts: 0,
          needs_rewrite: false,
          rewrite_reason: "",
        };
      }
    }
    await store.save(db);

    const activeInstances = new Map();
    let seedSeq = 1;
    const beaconFn = options.sendBeacon || defaultSendFeedback;
    const aiFetchFn = options.callAiProxy || defaultCallAiProxy;

    async function defaultSendFeedback(eventPayload) {
      if (typeof fetch === "undefined") return { sent: false };
      const body = JSON.stringify({
        course_id: course.course_id,
        nickname: db.settings.tester_nickname || "anonymous",
        ...eventPayload,
      });
      for (const url of ["./api/ff/feedback", "/.netlify/functions/athena-feedback"]) {
        try {
          const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
          });
          if (res.ok) return { sent: true };
        } catch (_) {
          // Offline static preview without serverless functions — degrade silently.
        }
      }
      return { sent: false };
    }

    async function defaultCallAiProxy(reqPayload) {
      if (typeof fetch === "undefined" || !db.settings.invite_code) return { available: false };
      const body = JSON.stringify({
        course_id: course.course_id,
        course_title: course.title,
        ai_config: course.ai_config || {},
        nickname: db.settings.tester_nickname || "tester",
        ...reqPayload,
      });
      for (const url of ["./api/ff/ai", "/.netlify/functions/athena-ai"]) {
        try {
          const res = await fetch(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Athena-Invite": db.settings.invite_code,
            },
            body,
          });
          if (res.ok) return await res.json();
        } catch (_) {}
      }
      return { available: false };
    }

    function effectiveElapsedDays(st, nowMs) {
      const t1 = st.last_explicit_seen_at ? Date.parse(st.last_explicit_seen_at) : 0;
      const t2 = st.last_implicit_seen_at ? Date.parse(st.last_implicit_seen_at) : 0;
      const latest = Math.max(t1 || 0, t2 || 0);
      if (!latest) return 0;
      return Math.max(0, (nowMs - latest) / 86400000);
    }

    function rollingAccuracy() {
      const recent = db.reviews.slice(-12);
      if (recent.length < 4) return 0.75;
      const clean = recent.filter((r) => r.grade >= 3 && !r.assisted).length;
      return clean / recent.length;
    }

    function stepVelocityRatchet(vPrev, tierPrev, grade, assisted, solveMs) {
      const alpha = 0.24;
      const refMs = 35000;
      let impulse = 0;
      if (grade >= 3 && !assisted) {
        const phi = solveMs > 0 ? clamp((refMs - solveMs) / refMs, -0.4, 0.5) : 0;
        impulse = clamp(0.94 + 0.14 * phi, 0, 1);
      } else if (grade >= 2) {
        impulse = 0.45;
      }
      const vNext = (1 - alpha) * vPrev + alpha * impulse;
      const suggested = 1 + 2 * clamp((vNext - 0.5) / 0.42, 0, 1);
      let tier = tierPrev;
      if (tier === 1 && suggested >= 1.85) tier = 2;
      if ((tier === 1 || tier === 2) && suggested >= 2.55) tier = 3;
      if (tier === 3 && suggested < 2.25) tier = 2;
      if ((tier === 2 || tier === 3) && suggested < 1.55) tier = 1;
      return [vNext, suggested, tier];
    }

    function computeAutoLearningRate() {
      let v = 0.54;
      let suggested = 1 + 2 * clamp((v - 0.5) / 0.42, 0, 1);
      let tier = 1;
      for (const r of db.reviews) {
        [v, suggested, tier] = stepVelocityRatchet(v, tier, r.grade, Boolean(r.assisted), r.solve_ms || 0);
      }
      return {
        velocity: Number(v.toFixed(4)),
        suggested_rate: Number(suggested.toFixed(2)),
        auto_tier: `${tier}x`,
        observations: db.reviews.length,
      };
    }

    function getLearningRateHistory() {
      const rawMode = db.settings.learning_speed || "auto";
      const initAct = rawMode === "auto" ? 1.0 : parseFloat(rawMode);
      const pts = [{ step: 0, kp_id: "start", suggested_rate: 1.19, actual_rate: initAct, velocity: 0.54, mode: rawMode }];
      const tail = (db.learning_rate_log || []).slice(-80);
      const startIdx = Math.max(1, (db.learning_rate_log || []).length - tail.length + 1);
      tail.forEach((row, idx) => {
        pts.push({
          step: startIdx + idx,
          kp_id: row.kp_id,
          suggested_rate: Number(Number(row.suggested_rate).toFixed(2)),
          actual_rate: Number(Number(row.actual_rate).toFixed(2)),
          velocity: Number(Number(row.velocity).toFixed(4)),
          mode: row.mode,
        });
      });
      return pts;
    }

    function cleanTopicLabel(topicId, title) {
      let s = String(title || "").trim();
      if (s.startsWith(topicId)) s = s.slice(topicId.length).replace(/^[\s.:—-]+/, "");
      return s.replace(/`/g, "");
    }

    function effectiveSpeed() {
      if (db.settings.learning_speed !== "auto") return db.settings.learning_speed;
      return computeAutoLearningRate().auto_tier;
    }

    function topicMastered(t) {
      return t.status === "ready" && t.kps.length > 0 && t.kps.every((k) => db.kp_states[k.kp_id]?.status === "mastered");
    }

    function topicUnlocked(t) {
      if (t.status !== "ready") return false;
      if (db.settings.unlock_policy === "free_navigation" || t.optional) return true;
      return (t.prerequisites || []).every((p) => {
        const pt = topicsById[p.topic_id];
        return !pt || pt.optional || topicMastered(pt);
      });
    }

    function refreshEphemeralStages(nowMs) {
      for (const m of db.ephemeral_modules) {
        if (m.stage === "waiting_48h" && m.gate_cleared_at) {
          if (nowMs - Date.parse(m.gate_cleared_at) >= 48 * 3600 * 1000) {
            m.stage = "due_48h";
          }
        }
      }
    }

    function xpAndStreak(nowMs) {
      const today = new Date(nowMs).toISOString().slice(0, 10);
      let xpToday = 0;
      let xpTotal = 0;
      const days = new Set();
      for (const r of db.reviews) {
        xpTotal += r.xp_awarded || 0;
        const d = String(r.created_at).slice(0, 10);
        if (r.xp_awarded > 0) days.add(d);
        if (d === today) xpToday += r.xp_awarded || 0;
      }
      return { xp_today: xpToday, xp_total: xpTotal, streak_days: days.size ? Math.min(days.size, 365) : 0 };
    }

    function buildTriageQueue() {
      const out = [];
      for (const st of Object.values(db.kp_states)) {
        const hotBlocks = Object.entries(db.block_clarity)
          .filter(([bId, cnt]) => bId.startsWith(st.kp_id + ".") && cnt >= 3)
          .map(([block_id, unclear_count]) => ({ block_id, unclear_count }));
        if (st.needs_rewrite || hotBlocks.length) {
          out.push({
            kp_id: st.kp_id,
            topic_id: st.topic_id,
            lapses: st.lapses,
            first_try_passes: st.first_try_passes,
            first_try_attempts: st.first_try_attempts,
            reason: st.rewrite_reason || "Block clarity threshold exceeded",
            hot_blocks: hotBlocks,
          });
        }
      }
      return out;
    }

    function getOverview(nowMs = Date.now()) {
      refreshEphemeralStages(nowMs);
      const rTarget = db.settings.desired_retention;
      const dueKps = [];
      const masteredKps = [];
      const frontierTopics = [];
      let estDaily = 0;

      const modulesOut = bundle.modules.map((mod) => {
        const topicsOut = mod.topics.map((t) => {
          const mastered = topicMastered(t);
          const unlocked = topicUnlocked(t);
          const unmet = (t.prerequisites || [])
            .map((p) => p.topic_id)
            .filter((pid) => topicsById[pid] && !topicsById[pid].optional && !topicMastered(topicsById[pid]));
          const kpSummaries = t.kps.map((kp) => {
            const st = db.kp_states[kp.kp_id];
            const el = effectiveElapsedDays(st, nowMs);
            const rNow = st.status === "mastered" && st.stability > 0 ? retrievability(el, st.stability) : 0;
            const ivl = st.status === "mastered" && st.stability > 0 ? nextIntervalDays(st.stability, rTarget) : 0;
            const due = st.status === "mastered" && !st.known_cold && rNow < rTarget;
            if (st.status === "mastered") {
              masteredKps.push(kp.kp_id);
              if (!st.known_cold && ivl > 0) estDaily += Math.min(1, 1 / Math.max(1, ivl));
            }
            if (due) dueKps.push(kp.kp_id);
            return {
              kp_id: kp.kp_id,
              index: kp.index,
              title: kp.title,
              status: st.status,
              mastery_points: st.mastery_points,
              stability: Number(st.stability.toFixed(2)),
              difficulty: Number(st.difficulty.toFixed(2)),
              retrievability: Number(rNow.toFixed(4)),
              next_interval_days: Number(ivl.toFixed(2)),
              due,
              known_cold: Boolean(st.known_cold),
              downshifted: Boolean(st.downshifted),
              lapses: st.lapses,
              reps: st.reps,
            };
          });
          const nodeState = t.status !== "ready" ? "planned" : mastered ? "mastered" : unlocked ? "available" : "locked";
          const tp = {
            topic_id: t.topic_id,
            slug: t.slug,
            module_id: t.module_id,
            title: t.title,
            status: t.status,
            node_state: nodeState,
            xp: t.xp,
            optional: t.optional,
            summary: t.summary,
            unmet_prerequisites: unmet,
            prerequisites: t.prerequisites || [],
            kps: kpSummaries,
          };
          if (nodeState === "available" && !t.optional) frontierTopics.push(tp);
          return tp;
        });
        return { ...mod, topics: topicsOut };
      });

      const compressed = selectCompressedReviews(dueKps, masteredKps, kpEncompassing, 8);
      const ephActive = db.ephemeral_modules.filter((e) => e.stage === "active_gate" || e.stage === "due_48h");
      const ephWait = db.ephemeral_modules.filter((e) => e.stage === "waiting_48h");
      const aiActive = Boolean(db.settings.ai_assist_enabled && db.settings.invite_code);
      const autoLr = computeAutoLearningRate();
      const effSp = effectiveSpeed();

      const coreFrontier = frontierTopics.filter((t) => !t.optional);
      const nextFrontier = coreFrontier[0] || frontierTopics[0] || null;
      let nextAction;
      if (ephActive.length) {
        nextAction = {
          kind: "remedial",
          ephemeral_id: ephActive[0].id,
          kicker: "Targeted Skill Tune-Up",
          headline: "Short targeted drill ready",
          subtext: "Clears a recurring slip spotted across your recent exercise answers.",
          button_label: `Next Item: Quick Tune-Up on ${ephActive[0].title}`,
        };
      } else if (compressed.length) {
        const rk = kpsById[compressed[0].kp_id];
        const rt = rk ? topicsById[rk.topic_id] : null;
        const sec = rt ? cleanTopicLabel(rt.topic_id, rt.title) : compressed[0].kp_id;
        nextAction = {
          kind: "review",
          topic_id: rt ? rt.topic_id : "",
          kp_id: compressed[0].kp_id,
          kicker: "Spaced Repetition Check",
          headline: `${compressed.length} quick review check${compressed.length !== 1 ? "s" : ""} ready`,
          subtext: "A brief refresher now locks in earlier lessons before adding new material.",
          button_label: `Next Item: Test Your Knowledge of ${sec}`,
        };
      } else if (nextFrontier) {
        nextAction = {
          kind: "lesson",
          topic_id: nextFrontier.topic_id,
          kicker: "Recommended Next Step",
          headline: masteredKps.length ? "Ready for your next lesson" : "Ready for your first lesson",
          subtext: `${masteredKps.length} of ${Object.keys(kpsById).length} core concepts mastered · Caught up on reviews.`,
          button_label: `Next Item: Lesson ${nextFrontier.topic_id} on ${cleanTopicLabel(nextFrontier.topic_id, nextFrontier.title)}`,
        };
      } else {
        nextAction = {
          kind: "review",
          topic_id: "1.1",
          kp_id: "1.1.kp3",
          kicker: "Course Milestone Reached",
          headline: "All currently published lessons mastered",
          subtext: `${masteredKps.length} of ${Object.keys(kpsById).length} concepts mastered.`,
          button_label: "Next Item: Test Your Knowledge of Time Value of Money",
        };
      }

      return {
        course,
        settings: db.settings,
        effective_speed: effSp,
        learning_rate: {
          mode: db.settings.learning_speed || "auto",
          effective_tier: effSp,
          actual_numeric: parseFloat(effSp),
          suggested_rate: autoLr.suggested_rate,
          auto_tier: autoLr.auto_tier,
          velocity: autoLr.velocity,
          history: getLearningRateHistory(),
        },
        next_action: nextAction,
        ai_active: aiActive,
        static_mode: true,
        stats: {
          ...xpAndStreak(nowMs),
          daily_xp_goal: db.settings.daily_xp_goal,
          mastered_kps: masteredKps.length,
          total_ready_kps: Object.keys(kpsById).length,
          raw_due_reviews: dueKps.length,
          compressed_due_reviews: compressed.length,
          estimated_daily_reviews: Number(estDaily.toFixed(2)),
          rolling_accuracy: Number(rollingAccuracy().toFixed(3)),
        },
        session_queue: {
          ephemeral_remedials: ephActive,
          waiting_remedials: ephWait,
          compressed_reviews: compressed,
          frontier_topics: frontierTopics.slice(0, 4).map((t) => ({ topic_id: t.topic_id, title: t.title, xp: t.xp })),
        },
        triage_queue: buildTriageQueue(),
        modules: modulesOut,
      };
    }

    function workloadCurve() {
      const stabs = Object.values(db.kp_states)
        .filter((s) => s.status === "mastered" && !s.known_cold && s.stability > 0)
        .map((s) => s.stability);
      const pts = [];
      for (let rp = 76; rp < 98; rp += 3) {
        const r = rp / 100;
        const daily = stabs.reduce((acc, s) => acc + Math.min(1, 1 / Math.max(1, nextIntervalDays(s, r))), 0);
        pts.push({ desired_retention: r, estimated_daily_reviews: Number(daily.toFixed(2)) });
      }
      return pts;
    }

    function instantiateExerciseSpec(spec, seed) {
      const rand = makeRng(hashSeed(`${spec.id}:${seed}`));
      if (spec.type === "parametric") {
        const gen = spec.generator || {};
        if (gen.mode === "solver") {
          const variants = spec.precomputed_variants || [];
          const pick = variants[Math.abs(seed) % variants.length];
          return {
            exercise_id: spec.id,
            type: "parametric",
            seed: pick.seed,
            difficulty_tier: spec.difficulty_tier || "competent",
            prompt: pick.prompt,
            unit: pick.unit,
            abs_tol: pick.abs_tol,
            expected_value: pick.expected_value,
            traps: pick.traps || [],
            solution: pick.solution || "",
          };
        }
        let env = {};
        for (let tries = 0; tries < 200; tries++) {
          env = {};
          for (const [k, pSpec] of Object.entries(gen.params || {})) {
            env[k] = sampleParam(pSpec, rand);
          }
          for (const [k, dExpr] of Object.entries(gen.derived || {})) {
            const v = evalExpr(dExpr, env);
            env[k] = typeof v === "number" ? Number(v.toFixed(6)) : v;
          }
          if (!gen.where || Boolean(evalExpr(gen.where, env))) break;
        }
        const expected = Number(evalExpr(spec.answer.expr, env));
        const tol = Number(spec.answer.abs_tol || course.defaults?.numeric_abs_tol || 0.02);
        const traps = (spec.traps || []).map((t) => ({
          value: Number(evalExpr(t.expr, env)),
          misconception: t.misconception || "",
          feedback: renderTemplate(t.feedback || "", env),
        }));
        return {
          exercise_id: spec.id,
          type: "parametric",
          seed,
          difficulty_tier: spec.difficulty_tier || "competent",
          prompt: renderTemplate(spec.prompt, env),
          unit: spec.answer.unit || "",
          abs_tol: tol,
          expected_value: expected,
          traps,
          solution: spec.solution ? renderTemplate(spec.solution, env) : "",
        };
      }
      if (spec.type === "scenario") {
        const indexed = (spec.options || []).map((text, idx) => ({ idx, text }));
        for (let i = indexed.length - 1; i > 0; i--) {
          const j = Math.floor(rand() * (i + 1));
          [indexed[i], indexed[j]] = [indexed[j], indexed[i]];
        }
        const newCorrect = indexed.findIndex((o) => o.idx === spec.answer_index);
        return {
          exercise_id: spec.id,
          type: "scenario",
          seed,
          difficulty_tier: spec.difficulty_tier || "competent",
          prompt: spec.prompt,
          options: indexed.map((o) => o.text),
          expected_index: newCorrect,
          solution: spec.explanation || "",
        };
      }
      return {
        exercise_id: spec.id,
        type: "free_response",
        seed,
        difficulty_tier: spec.difficulty_tier || "expert",
        prompt: spec.prompt,
        model_answer: spec.model_answer || "",
        rubric: spec.rubric || [],
      };
    }

    return {
      async bootstrap(nowMs = Date.now()) {
        return {
          user: db.settings.tester_nickname || "browser",
          csrf_token: "static_local",
          overview: getOverview(nowMs),
          workload_curve: workloadCurve(),
          calibration: [],
        };
      },

      async getTopic(topicId, nowMs = Date.now()) {
        const t = topicsById[topicId];
        if (!t) throw new Error(`Unknown topic ${topicId}`);
        const effSpeed = effectiveSpeed();
        const baseGate = db.settings.mastery_gate_points;
        const anyDown = t.kps.some((k) => db.kp_states[k.kp_id]?.downshifted);
        const unmastered = t.kps.filter((k) => db.kp_states[k.kp_id]?.status !== "mastered");
        let targetKpId = t.kps[t.kps.length - 1]?.kp_id || "";
        let effGate = 1;
        let unified = effSpeed === "2x" || effSpeed === "3x";
        if (unmastered.length) {
          if (effSpeed === "3x" && !anyDown) {
            targetKpId = t.kps[t.kps.length - 1].kp_id;
            effGate = 1;
            unified = true;
          } else if (effSpeed === "2x") {
            targetKpId = unmastered[0].kp_id;
            effGate = Math.min(2, baseGate);
            unified = true;
          } else {
            targetKpId = unmastered[0].kp_id;
            effGate = baseGate;
            unified = false;
          }
        }
        return {
          topic_id: t.topic_id,
          title: t.title,
          status: t.status,
          summary: t.summary,
          xp: t.xp,
          optional: t.optional,
          effective_speed: effSpeed,
          unified_brief: unified,
          any_downshifted: anyDown,
          target_kp_id: targetKpId,
          effective_gate_points: effGate,
          prerequisite_cards: (t.prerequisites || [])
            .map((p) => topicsById[p.topic_id] && { ...topicsById[p.topic_id], encompassing_weight: p.encompassing_weight })
            .filter(Boolean),
          kps: t.kps.map((kp) => {
            const st = db.kp_states[kp.kp_id];
            const el = effectiveElapsedDays(st, nowMs);
            const rNow = st.status === "mastered" && st.stability > 0 ? retrievability(el, st.stability) : 0;
            return {
              ...kp,
              blocks: kp.blocks.map((b) => ({ ...b, clarity_count: db.block_clarity[b.block_id] || 0 })),
              worked_example: kp.worked_example
                ? { ...kp.worked_example, clarity_count: db.block_clarity[kp.worked_example.block_id] || 0 }
                : null,
              state: {
                ...st,
                required_points: effGate,
                retrievability: Number(rNow.toFixed(4)),
                forgetting_curve: forgettingCurvePoints(st.stability, Math.max(14, st.stability * 2.2)),
                fire_ledger: db.fire_ledger.filter((f) => f.target_kp_id === kp.kp_id).slice(-8),
              },
            };
          }),
        };
      },

      async searchReferences(query) {
        const terms = String(query || "")
          .toLowerCase()
          .split(/\s+/)
          .filter((w) => w.length >= 2);
        if (!terms.length) return { results: [] };
        const docs = [
          ...(bundle.references || []).map((r) => ({ doc_kind: "reference", doc_id: r.ref_id, title: r.title, body: r.markdown })),
          ...Object.values(kpsById).map((k) => ({
            doc_kind: "kp",
            doc_id: k.kp_id,
            title: `${k.kp_id}: ${k.title}`,
            body: k.blocks.map((b) => b.markdown).join(" "),
          })),
        ];
        const hits = [];
        for (const d of docs) {
          const hay = (d.title + " " + d.body).toLowerCase();
          const score = terms.reduce((s, t) => s + (hay.includes(t) ? 1 : 0), 0);
          if (score > 0) {
            hits.push({ score, title: d.title, excerpt: d.body.slice(0, 190) + "…" });
          }
        }
        hits.sort((a, b) => b.score - a.score);
        return { results: hits.slice(0, 5) };
      },

      async updateSettings(patch) {
        Object.assign(db.settings, patch);
        await store.save(db);
        return { settings: db.settings, overview: getOverview(), workload_curve: workloadCurve() };
      },

      async nextExercise(body) {
        seedSeq += 1;
        const seed = ((Date.now() & 0x7ffff) ^ (seedSeq * 7919)) >>> 0;
        let kp;
        let mode = body.mode || "study";
        let ephId = body.ephemeral_id ?? null;
        if (ephId !== null) {
          const eph = db.ephemeral_modules.find((m) => m.id === Number(ephId));
          const imp = (eph?.implicated_kps || []).filter((k) => kpsById[k]);
          kp = kpsById[imp[(eph?.mastery_points || 0) % imp.length]];
          mode = "remedial";
        } else {
          kp = kpsById[body.kp_id];
        }
        let cands = kp.exercises.slice();
        const st = db.kp_states[kp.kp_id];
        if (mode === "remedial") {
          const auto = cands.filter((e) => e.type === "parametric" || e.type === "scenario");
          if (auto.length) cands = auto;
        } else {
          if (mode === "test_out" || effectiveSpeed() !== "1x") {
            const nonNov = cands.filter((e) => (e.difficulty_tier || "competent") !== "novice");
            if (nonNov.length) cands = nonNov;
          }
          if ((st?.stability || 0) < 14) {
            const nonFr = cands.filter((e) => e.type !== "free_response");
            if (nonFr.length) cands = nonFr;
          }
        }
        const spec = cands[seed % cands.length];
        const inst = instantiateExerciseSpec(spec, seed);
        const token = `ltok_${inst.exercise_id}_${seed}`;
        activeInstances.set(token, { ...inst, kp_id: kp.kp_id, mode, ephemeral_id: ephId });
        return {
          attempt_token: token,
          kp_id: kp.kp_id,
          kp_title: kp.title,
          topic_id: kp.topic_id,
          exercise_id: inst.exercise_id,
          type: inst.type,
          difficulty_tier: inst.difficulty_tier,
          mode,
          ephemeral_id: ephId,
          prompt: inst.prompt,
          unit: inst.unit,
          abs_tol: inst.abs_tol,
          options: inst.options,
          rubric: inst.rubric,
          model_answer: inst.model_answer,
        };
      },

      async submitAttempt(body, nowMs = Date.now()) {
        const inst = activeInstances.get(body.attempt_token);
        if (!inst) throw new Error("Exercise token expired");
        const tsIso = new Date(nowMs).toISOString();

        // Grade deterministically
        let graded;
        if (inst.type === "parametric") {
          const raw = String(body.answer || "").trim().replace(/[$,%]/g, "").replace(/,/g, "");
          const val = Number(raw);
          if (!raw || Number.isNaN(val)) {
            return { correct: false, invalid_format: true, feedback: "Enter a numeric value." };
          }
          if (Math.abs(val - inst.expected_value) <= inst.abs_tol) {
            graded = {
              correct: true,
              expected_value: Number(inst.expected_value.toFixed(6)),
              unit: inst.unit,
              feedback: "Exact match within tolerance.",
              solution: inst.solution,
            };
          } else {
            let bestTrap = null;
            let bestDist = Infinity;
            for (const tr of inst.traps || []) {
              const d = Math.abs(val - tr.value);
              const tTol = Math.max(inst.abs_tol * 1.5, Math.abs(tr.value) * 0.003);
              if (d <= tTol && d < bestDist) {
                bestDist = d;
                bestTrap = tr;
              }
            }
            const mId = bestTrap ? bestTrap.misconception : "";
            const mMeta = (course.misconceptions || {})[mId] || {};
            graded = {
              correct: false,
              expected_value: Number(inst.expected_value.toFixed(6)),
              unit: inst.unit,
              misconception: mId,
              implicated_kps: mMeta.implicated_kps || [],
              feedback: bestTrap ? bestTrap.feedback : "Value outside tolerance.",
              solution: inst.solution,
            };
          }
        } else if (inst.type === "scenario") {
          const ok = Number(body.selected_index) === inst.expected_index;
          graded = {
            correct: ok,
            expected_index: inst.expected_index,
            feedback: ok ? "Correct." : "Review the scenario mechanics below.",
            solution: inst.solution,
          };
        } else {
          const written = String(body.written_answer || "").trim();
          if (written.length < 8) {
            return { correct: false, invalid_format: true, feedback: "Write your synthesis response first." };
          }
          let checked = body.checked_rubric_ids || [];
          let aiCommentary = "";
          if (body.use_ai_grader && db.settings.invite_code) {
            const aiRes = await aiFetchFn({
              action: "grade_rubric",
              prompt: inst.prompt,
              model_answer: inst.model_answer,
              rubric: inst.rubric,
              written_answer: written,
            });
            if (aiRes.available) {
              checked = aiRes.matched_ids || [];
              aiCommentary = aiRes.commentary || "";
            }
          }
          const set = new Set(checked);
          const tot = (inst.rubric || []).reduce((a, r) => a + (r.points || 1), 0) || 1;
          const got = (inst.rubric || []).reduce((a, r) => a + (set.has(r.id) ? r.points || 1 : 0), 0);
          const ratio = got / tot;
          graded = {
            correct: ratio >= 0.7,
            suggested_fsrs_grade: ratio >= 0.99 ? 4 : ratio >= 0.7 ? 3 : ratio >= 0.45 ? 2 : 1,
            ai_commentary: aiCommentary,
            model_answer: inst.model_answer,
            feedback: `Rubric score: ${got}/${tot} criteria satisfied.`,
          };
        }

        activeInstances.delete(body.attempt_token);

        // Ephemeral remedial attempt branch
        if (inst.ephemeral_id !== null) {
          refreshEphemeralStages(nowMs);
          const eph = db.ephemeral_modules.find((m) => m.id === Number(inst.ephemeral_id));
          if (!eph) return graded;
          let archived = false;
          if (eph.stage === "due_48h") {
            if (graded.correct) {
              eph.stage = "completed";
              eph.completed_at = tsIso;
              archived = true;
            } else {
              eph.stage = "active_gate";
              eph.mastery_points = 1;
            }
          } else {
            eph.mastery_points = graded.correct ? eph.mastery_points + 1 : Math.max(0, eph.mastery_points - 1);
            if (eph.mastery_points >= eph.required_points) {
              eph.stage = "waiting_48h";
              eph.gate_cleared_at = tsIso;
            }
          }
          await store.save(db);
          return { ...graded, ephemeral_module: eph, ephemeral_archived: archived, xp_awarded: graded.correct ? 3 : 1 };
        }

        const kp = kpsById[inst.kp_id];
        const topic = topicsById[kp.topic_id];
        const st = db.kp_states[kp.kp_id];
        const elapsed = effectiveElapsedDays(st, nowMs);
        const effSpeed = effectiveSpeed();
        const assisted = Boolean(body.assisted);
        const grade = !graded.correct
          ? 1
          : inst.suggested_fsrs_grade
            ? assisted ? 2 : inst.suggested_fsrs_grade
            : assisted ? 2 : inst.mode === "test_out" ? 4 : 3;

        const speedBoost = effSpeed === "3x" ? 2.6 : effSpeed === "2x" ? 1.7 : 1.0;
        const memAfter = stepFsrs(
          st,
          grade,
          elapsed,
          db.settings.fsrs_weights,
          db.settings.initial_stability_scale * speedBoost
        );

        const anyDown = topic.kps.some((k) => db.kp_states[k.kp_id]?.downshifted);
        const gateTarget =
          inst.mode === "test_out" || (effSpeed === "3x" && !anyDown)
            ? 1
            : effSpeed === "2x"
              ? Math.min(2, db.settings.mastery_gate_points)
              : db.settings.mastery_gate_points;

        const prevPts = st.mastery_points;
        const newPts =
          graded.correct && !assisted ? prevPts + (grade === 4 ? 2 : 1) : graded.correct ? prevPts : Math.max(0, prevPts - 1);
        const newlyMastered = st.status !== "mastered" && (newPts >= gateTarget || inst.mode === "test_out");

        Object.assign(st, memAfter, {
          status: st.status === "mastered" || newlyMastered ? "mastered" : "learning",
          mastery_points: newPts,
          last_explicit_seen_at: tsIso,
          first_try_attempts: st.first_try_attempts + 1,
          first_try_passes: st.first_try_passes + (graded.correct && !assisted ? 1 : 0),
        });
        if (st.lapses >= 3) {
          st.needs_rewrite = true;
          st.rewrite_reason = `Chronic lapses (${st.lapses})`;
        }

        const xp = graded.correct ? (newlyMastered ? 5 : 2) : 1;
        const solveMs = Math.max(0, Number(body.solve_ms || 0));
        db.reviews.push({
          kp_id: kp.kp_id,
          exercise_id: inst.exercise_id,
          grade,
          elapsed_days: Number(elapsed.toFixed(3)),
          solve_ms: solveMs,
          xp_awarded: xp,
          assisted,
          created_at: tsIso,
        });
        const postLr = computeAutoLearningRate();
        db.learning_rate_log.push({
          kp_id: kp.kp_id,
          suggested_rate: postLr.suggested_rate,
          actual_rate: anyDown ? 1.0 : parseFloat(effSpeed),
          velocity: postLr.velocity,
          mode: db.settings.learning_speed || "auto",
          created_at: tsIso,
        });

        const leapfrogged = [];
        let downshiftedNow = false;
        if ((effSpeed === "3x" && !anyDown && kp.kp_id === topic.kps[topic.kps.length - 1].kp_id) || inst.mode === "test_out") {
          if (graded.correct && !assisted) {
            for (const sub of topic.kps) {
              const subSt = db.kp_states[sub.kp_id];
              if (sub.kp_id !== kp.kp_id && subSt.status !== "mastered") {
                const sm = stepFsrs(subSt, 3, 0, db.settings.fsrs_weights, db.settings.initial_stability_scale * 2.2);
                Object.assign(subSt, sm, { status: "mastered", mastery_points: gateTarget, last_implicit_seen_at: tsIso });
                leapfrogged.push(sub.kp_id);
              }
            }
          } else if (!graded.correct && effSpeed === "3x" && topic.kps.length > 1) {
            topic.kps.forEach((sub) => {
              if (db.kp_states[sub.kp_id].status !== "mastered") db.kp_states[sub.kp_id].downshifted = true;
            });
            downshiftedNow = true;
          }
        }

        // Upward FIRe credit
        const fireUpdates = [];
        if (graded.correct && grade >= 3) {
          for (const [ancId, w] of Object.entries(kpEncompassing[kp.kp_id] || {})) {
            const ancSt = db.kp_states[ancId];
            if (!ancSt || ancSt.status !== "mastered") continue;
            const [up, delta] = applyFireImplicitCredit(
              ancSt,
              w,
              effectiveElapsedDays(ancSt, nowMs),
              db.settings.desired_retention,
              db.settings.fire_multiplier,
              db.settings.fsrs_weights
            );
            if (delta > 0.01) {
              ancSt.stability = up.stability;
              ancSt.last_implicit_seen_at = tsIso;
              db.fire_ledger.push({ source_kp_id: kp.kp_id, target_kp_id: ancId, weight: w, delta_stability: delta, created_at: tsIso });
              fireUpdates.push({ kp_id: ancId, weight: w, delta_stability: Number(delta.toFixed(3)) });
            }
          }
        }

        // Misconception clustering & ephemeral remedial module
        let intervention = null;
        if (!graded.correct && graded.misconception) {
          db.attempt_errors.push({
            kp_id: kp.kp_id,
            exercise_id: inst.exercise_id,
            misconception: graded.misconception,
            user_answer: String(body.answer ?? body.selected_index ?? ""),
            expected_answer: String(graded.expected_value ?? graded.expected_index ?? ""),
            created_at: tsIso,
          });
          beaconFn({
            event_type: "trap_hit",
            kp_id: kp.kp_id,
            exercise_id: inst.exercise_id,
            misconception: graded.misconception,
          });
          const same = db.attempt_errors.filter((e) => e.misconception === graded.misconception);
          const activeExisting = db.ephemeral_modules.find(
            (m) => m.misconception === graded.misconception && m.stage !== "completed"
          );
          if (same.length >= 3 && !activeExisting) {
            const meta = (course.misconceptions || {})[graded.misconception] || {};
            const imp = Array.from(new Set([...(meta.implicated_kps || []), kp.kp_id])).filter((k) => kpsById[k]);
            const eph = {
              id: db.ephemeral_modules.length + 1,
              misconception: graded.misconception,
              title: `Remedial Drill: ${meta.title || graded.misconception}`,
              contrast_rule: meta.contrast_rule || "Compare the governing rules carefully.",
              implicated_kps: imp,
              recent_errors: same.slice(-3),
              mastery_points: 0,
              required_points: 3,
              stage: "active_gate",
              created_at: tsIso,
            };
            db.ephemeral_modules.push(eph);
            intervention = {
              type: "ephemeral_module",
              misconception: graded.misconception,
              ephemeral_module: eph,
              message: `Detected ${same.length} occurrences of '${meta.title || graded.misconception}'. Created a contrastive drill.`,
            };
          }
        }

        await store.save(db);
        return {
          ...graded,
          kp_id: kp.kp_id,
          fsrs_grade: grade,
          xp_awarded: xp,
          newly_mastered: newlyMastered,
          leapfrogged_kps: leapfrogged,
          downshifted_now: downshiftedNow,
          fire_updates: fireUpdates,
          intervention,
        };
      },

      async markKnownCold(kpId, pinned) {
        const st = db.kp_states[kpId];
        if (!st) throw new Error(`Unknown KP ${kpId}`);
        st.known_cold = Boolean(pinned);
        if (pinned) {
          st.status = "mastered";
          st.stability = Math.max(180, st.stability);
          st.explicit_stability_anchor = st.stability;
          st.reps = Math.max(1, st.reps);
          st.last_explicit_seen_at = new Date().toISOString();
        }
        await store.save(db);
        return { kp_state: st };
      },

      async clarity(body) {
        const kp = kpsById[body.kp_id];
        const allBlocks = [...kp.blocks, ...(kp.worked_example ? [kp.worked_example] : [])];
        const blk = allBlocks.find((b) => b.block_id === body.block_id) || allBlocks[0];
        const cleanSel = String(body.selected_text || "").trim().slice(0, 300);
        if (body.unclear_flag) {
          db.block_clarity[blk.block_id] = (db.block_clarity[blk.block_id] || 0) + 1;
          await store.save(db);
          beaconFn({
            event_type: "unclear_block",
            kp_id: kp.kp_id,
            block_id: blk.block_id,
            selected_text: cleanSel,
          });
        }
        let aiResp = { available: false, answer: "" };
        if (body.intent !== "inspect" && body.intent !== "flag_unclear" && db.settings.invite_code && db.settings.ai_assist_enabled) {
          aiResp = await aiFetchFn({
            action: "explain_block",
            kp_id: kp.kp_id,
            kp_title: kp.title,
            block_id: blk.block_id,
            block_markdown: blk.markdown,
            intent: body.intent || "why",
            selected_text: cleanSel,
            question: body.question || "",
            active_exercise: Boolean(body.active_exercise),
          });
        }
        const refs = await this.searchReferences(body.question || cleanSel || kp.title);
        return {
          kp_id: kp.kp_id,
          block_id: blk.block_id,
          selected_text: cleanSel,
          block_unclear_count: db.block_clarity[blk.block_id] || 0,
          offline_deep_dives: kp.blocks.filter((b) => b.kind === "deep_dive" && b.show_offline !== false),
          offline_references: refs.results,
          ai: aiResp,
        };
      },

      async submitFeedbackNote(noteText, contextObj = {}) {
        const clean = String(noteText || "").trim();
        if (!clean) return { sent: false };
        return beaconFn({
          event_type: "ux_note",
          note: clean.slice(0, 800),
          ...contextObj,
        });
      },

      async exportTelemetry() {
        return JSON.parse(JSON.stringify(db));
      },

      async importTelemetry(snapshot) {
        if (!snapshot || typeof snapshot !== "object" || !snapshot.kp_states) {
          throw new Error("Invalid telemetry backup JSON");
        }
        db = snapshot;
        await store.save(db);
        return this.bootstrap();
      },
    };
  }

  const exported = { createLocalEngine, evalExpr, retrievability, nextIntervalDays, stepFsrs };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
  root.AthenaLocalEngine = exported;
})(typeof globalThis !== "undefined" ? globalThis : window);
