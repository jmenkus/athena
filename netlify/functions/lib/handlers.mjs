// Pure Web-Standard Request/Response handlers for keystore feedback & invite-gated AI proxy.
import { timingSafeEqual } from "node:crypto";

function safeEqual(expected, supplied) {
  if (!expected || !supplied) return false;
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(supplied));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function escHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sanitizeSlug(str, maxLen = 80) {
  return String(str || "")
    .replace(/[^a-zA-Z0-9_.:-]/g, "")
    .slice(0, maxLen);
}

const ALLOWED_EVENTS = new Set(["unclear_block", "trap_hit", "ux_note"]);

export function createFeedbackHandler(openStore, env = process.env) {
  return async (req) => {
    const url = new URL(req.url);

    // Private playtest triage dashboard: GET ?key=<ATHENA_ADMIN_KEY> (&format=json optional)
    if (req.method === "GET") {
      const suppliedKey = url.searchParams.get("key") || "";
      if (!env.ATHENA_ADMIN_KEY || !safeEqual(env.ATHENA_ADMIN_KEY, suppliedKey)) {
        return new Response("", { status: 404 });
      }
      const store = openStore();
      const listed = await store.list();
      const blobs = (listed && listed.blobs) || [];

      const unclearCounts = {};
      const trapCounts = {};
      let notes = [];

      for (const item of blobs) {
        if (item.key === "notes:recent") {
          const rawNotes = await store.get(item.key);
          if (rawNotes) {
            try {
              notes = JSON.parse(rawNotes);
            } catch (_) {}
          }
          continue;
        }
        const val = parseInt((await store.get(item.key)) || "0", 10);
        if (item.key.startsWith("unclear:")) {
          const target = item.key.slice("unclear:".length);
          unclearCounts[target] = (unclearCounts[target] || 0) + val;
        } else if (item.key.startsWith("trap:")) {
          const target = item.key.slice("trap:".length);
          trapCounts[target] = (trapCounts[target] || 0) + val;
        }
      }

      if (url.searchParams.get("format") === "json") {
        return new Response(
          JSON.stringify({ unclear_blocks: unclearCounts, trap_hits: trapCounts, notes }, null, 2),
          { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } }
        );
      }

      const unclearRows = Object.entries(unclearCounts)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `<tr><td><code>${escHtml(k)}</code></td><td>${v}</td></tr>`)
        .join("");

      const trapRows = Object.entries(trapCounts)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `<tr><td><code>${escHtml(k)}</code></td><td>${v}</td></tr>`)
        .join("");

      const noteRows = notes
        .slice()
        .reverse()
        .map(
          (n) =>
            `<tr><td>${escHtml(n.at)}</td><td><strong>${escHtml(n.nickname)}</strong></td><td><code>${escHtml(n.context)}</code></td><td>${escHtml(n.note)}</td></tr>`
        )
        .join("");

      const html = `<!DOCTYPE html><meta charset="utf-8"><title>Athena — Playtest Feedback Tally</title>
        <style>
          body{font:16px/1.55 Georgia,serif;color:#1e1e1c;background:#f3f0e8;max-width:960px;margin:0 auto;padding:28px}
          h2,h3{margin-bottom:8px}
          table{width:100%;border-collapse:collapse;background:#faf8f3;margin-bottom:24px;font-size:14px}
          th,td{border:1px solid #d4cec0;padding:6px 10px;text-align:left;vertical-align:top}
          th{background:#ebe6da;font-family:monospace;font-size:12px;text-transform:uppercase}
        </style>
        <h2>Athena — Friends &amp; Family Usability &amp; Curriculum Triage</h2>
        <h3>Flagged Unclear Blocks</h3>
        <table><tr><th>Course :: Block ID</th><th>Flags</th></tr>${unclearRows || "<tr><td colspan='2'>None yet</td></tr>"}</table>
        <h3>Misconception Trap Hits</h3>
        <table><tr><th>Course :: KP :: Misconception</th><th>Hits</th></tr>${trapRows || "<tr><td colspan='2'>None yet</td></tr>"}</table>
        <h3>Tester UX &amp; Lesson Notes (${notes.length})</h3>
        <table><tr><th>Timestamp</th><th>Tester</th><th>Context</th><th>Note</th></tr>${noteRows || "<tr><td colspan='4'>None yet</td></tr>"}</table>`;

      return new Response(html, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    if (req.method !== "POST") {
      return new Response("", { status: 405 });
    }

    let payload;
    try {
      payload = await req.json();
    } catch (_) {
      return new Response("", { status: 400 });
    }

    const eventType = payload && payload.event_type;
    if (!ALLOWED_EVENTS.has(eventType)) {
      return new Response("", { status: 400 });
    }

    const store = openStore();
    const courseId = sanitizeSlug(payload.course_id || "course", 50) || "course";
    const kpId = sanitizeSlug(payload.kp_id || "", 50);

    const bump = async (key) => {
      const current = parseInt((await store.get(key)) || "0", 10);
      await store.set(key, String(current + 1));
    };

    if (eventType === "unclear_block") {
      const blockId = sanitizeSlug(payload.block_id || "unknown", 80);
      await bump(`unclear:${courseId}::${blockId}`);
    } else if (eventType === "trap_hit") {
      const misc = sanitizeSlug(payload.misconception || "unknown", 60);
      await bump(`trap:${courseId}::${kpId}::${misc}`);
    } else if (eventType === "ux_note") {
      const noteText = String(payload.note || "").trim().slice(0, 800);
      if (!noteText) return new Response("", { status: 400 });
      const nickname = String(payload.nickname || "anonymous").trim().slice(0, 32) || "anonymous";
      const topicId = sanitizeSlug(payload.topic_id || "", 40);
      let existing = [];
      try {
        const raw = await store.get("notes:recent");
        if (raw) existing = JSON.parse(raw);
      } catch (_) {}
      existing.push({
        at: new Date().toISOString().slice(0, 19) + "Z",
        nickname,
        context: [courseId, topicId, kpId].filter(Boolean).join(" / "),
        note: noteText,
      });
      // Keep bounded ring buffer of 200 most recent notes in keystore.
      if (existing.length > 200) existing = existing.slice(-200);
      await store.set("notes:recent", JSON.stringify(existing));
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  };
}

export function createAiProxyHandler(openStore, env = process.env, fetchImpl = fetch) {
  return async (req) => {
    if (req.method !== "POST") {
      return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405 });
    }

    // Fail closed if invite code or upstream LLM API key is unconfigured.
    if (!env.ATHENA_INVITE_CODE || !env.ATHENA_LLM_API_KEY) {
      return new Response(JSON.stringify({ available: false, error: "AI proxy unconfigured" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }

    const suppliedInvite = req.headers.get("x-athena-invite") || "";
    if (!safeEqual(env.ATHENA_INVITE_CODE, suppliedInvite)) {
      return new Response(JSON.stringify({ available: false, error: "Invalid invite code" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }

    let body;
    try {
      body = await req.json();
    } catch (_) {
      return new Response(JSON.stringify({ error: "Invalid JSON" }), { status: 400 });
    }

    // Daily keystore rate limit (protects inference budget during F&F testing).
    const store = openStore();
    const day = new Date().toISOString().slice(0, 10);
    const globalCap = parseInt(env.ATHENA_DAILY_AI_LIMIT || "250", 10);
    const globalKey = `ai_calls:${day}`;
    const usedToday = parseInt((await store.get(globalKey)) || "0", 10);
    if (usedToday >= globalCap) {
      return new Response(JSON.stringify({ available: false, error: "Daily playtest AI quota reached" }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      });
    }
    await store.set(globalKey, String(usedToday + 1));

    const action = body.action;
    let systemPrompt = "";
    let userPrompt = "";

    if (action === "explain_block") {
      const persona = String(body.ai_config?.tutor_persona || "Clear, rigorous technical tutor.").slice(0, 500);
      const cleanSel = String(body.selected_text || "").trim().slice(0, 300);
      const cleanQ = String(body.question || "").trim().slice(0, 500);
      const isWhy = body.intent === "why" || (!cleanQ && Boolean(cleanSel));
      const spoilerRule = body.active_exercise
        ? "CRITICAL: Learner is mid-exercise. Give Socratic guidance or governing formulas only; never reveal final numerical answers."
        : "Provide a concise Markdown + LaTeX ($...$) explanation.";
      const whyRule = isWhy
        ? "\nFOCUS ON 'WHY': Never merely restate a definition. Explain the underlying causal mechanism, first-principles constraint, or intuition that forces this to be true."
        : "";
      systemPrompt = `${persona}\n${spoilerRule}${whyRule}`;
      const selLine = cleanSel ? `Highlighted Excerpt: "${cleanSel}"\n` : "";
      const defaultQ =
        cleanSel && isWhy
          ? `Why is "${cleanSel}" true / why is it designed this way?`
          : isWhy
            ? "Why is this true, and what underlying mechanism motivates it?"
            : "Explain clearly.";
      userPrompt =
        `KP: ${String(body.kp_id || "").slice(0, 40)} — ${String(body.kp_title || "").slice(0, 120)}\n` +
        `Block:\n${String(body.block_markdown || "").slice(0, 2000)}\n\n` +
        selLine +
        `Mode: ${String(isWhy ? "why" : body.intent || "intuition").slice(0, 40)}\n` +
        `Question: ${cleanQ || defaultQ}`;
    } else if (action === "grade_rubric") {
      const rubricLines = (body.rubric || [])
        .slice(0, 8)
        .map((r) => `- ${r.id} (${r.points || 1} pt): ${r.criterion}`)
        .join("\n");
      systemPrompt =
        'You are a strict rubric evaluator. Return ONLY valid JSON: {"matched_ids":["..."],"commentary":"1-2 concise sentences"}.';
      userPrompt =
        `Prompt:\n${String(body.prompt || "").slice(0, 1500)}\n\n` +
        `Model Answer:\n${String(body.model_answer || "").slice(0, 1500)}\n\n` +
        `Rubric:\n${rubricLines}\n\n` +
        `Learner Submission:\n${String(body.written_answer || "").slice(0, 2000)}`;
    } else {
      return new Response(JSON.stringify({ error: "Unknown action" }), { status: 400 });
    }

    const rawProv = (env.ATHENA_LLM_PROVIDER || "auto").toLowerCase();
    const apiKey = env.ATHENA_LLM_API_KEY || "";
    const provider =
      rawProv === "anthropic" || rawProv === "anthropic_messages" || (rawProv === "auto" && apiKey.startsWith("sk-ant-"))
        ? "anthropic_messages"
        : rawProv === "json_generate" || rawProv === "gemini" || (rawProv === "auto" && apiKey.startsWith("AIza"))
          ? "json_generate"
          : "openai_chat";
    const defaultModel =
      provider === "anthropic_messages"
        ? "claude-haiku-5-5"
        : provider === "json_generate"
          ? "gemini-2.5-flash"
          : "gpt-5-mini";
    const model = env.ATHENA_LLM_MODEL_FAST || defaultModel;
    let text = "";

    try {
      if (provider === "json_generate") {
        const base = (env.ATHENA_LLM_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");
        const resp = await fetchImpl(`${base}/models/${model}:generateContent`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: "user", parts: [{ text: userPrompt }] }],
            generationConfig: { maxOutputTokens: 1500 },
          }),
        });
        if (!resp.ok) throw new Error(`Upstream ${resp.status}`);
        const data = await resp.json();
        text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
      } else if (provider === "anthropic_messages") {
        const base = (env.ATHENA_LLM_BASE_URL || "https://api.anthropic.com/v1").replace(/\/$/, "");
        const resp = await fetchImpl(`${base}/messages`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model,
            max_tokens: 1500,
            system: systemPrompt,
            messages: [{ role: "user", content: userPrompt }],
          }),
        });
        if (!resp.ok) throw new Error(`Upstream ${resp.status}`);
        const data = await resp.json();
        text = (data.content || [])
          .filter((b) => b && b.type === "text")
          .map((b) => b.text || "")
          .join("")
          .trim();
      } else {
        const base = (env.ATHENA_LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
        const modernTokens = /^(gpt-5|o1|o3|o4)/i.test(model) || (base.includes("api.openai.com") && !/^gpt-(3\.5|4)/i.test(model));
        const payload = {
          model,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        };
        if (modernTokens) {
          payload.max_completion_tokens = 1500;
        } else {
          payload.max_tokens = 1500;
          payload.temperature = 0.2;
        }
        const resp = await fetchImpl(`${base}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(payload),
        });
        if (!resp.ok) throw new Error(`Upstream ${resp.status}`);
        const data = await resp.json();
        text = String(data.choices?.[0]?.message?.content || "").trim();
      }
    } catch (_) {
      return new Response(JSON.stringify({ available: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (action === "grade_rubric") {
      const m = text.match(/\{[\s\S]*\}/);
      if (!m) {
        return new Response(JSON.stringify({ available: false }), { headers: { "Content-Type": "application/json" } });
      }
      try {
        const parsed = JSON.parse(m[0]);
        const valid = new Set((body.rubric || []).map((r) => String(r.id)));
        const matched = (parsed.matched_ids || []).map(String).filter((id) => valid.has(id));
        return new Response(
          JSON.stringify({ available: true, matched_ids: matched, commentary: String(parsed.commentary || "") }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      } catch (_) {
        return new Response(JSON.stringify({ available: false }), { headers: { "Content-Type": "application/json" } });
      }
    }

    return new Response(JSON.stringify({ available: Boolean(text), answer: text }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
}
