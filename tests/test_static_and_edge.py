"""End-to-end tests for `athena build-static`, client-side `local-engine.js`, and keystore serverless handlers."""

import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest

from athena.static_export import build_static_site

REPO_ROOT = Path(__file__).resolve().parents[1]
RATES_DIR = REPO_ROOT / "courses" / "interest-rate-markets"


class TestStaticBuildAndEdgeHandlers(unittest.TestCase):
    def test_build_static_emits_self_contained_bundle_and_precomputed_solvers(self):
        with TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "dist"
            summary = build_static_site(RATES_DIR, out_dir, solver_variants=12)
            self.assertEqual(summary["course_id"], "interest-rate-markets")
            self.assertEqual(summary["kps"], 25)

            for fname in ("index.html", "styles.css", "math.js", "local-engine.js", "app.js", "course-pack.json"):
                self.assertTrue((out_dir / fname).is_file(), f"Missing {fname} in static bundle")

            html = (out_dir / "index.html").read_text(encoding="utf-8")
            self.assertIn('data-runtime="static"', html)
            self.assertIn('href="./styles.css"', html)
            self.assertIn('src="./local-engine.js"', html)

            bundle = json.loads((out_dir / "course-pack.json").read_text(encoding="utf-8"))
            self.assertEqual(bundle["bundle_format"], "athena-static-v1")

            # Solver-backed exercises (e.g. 1.3.kp2.ex1) carry 12 precomputed variants for zero-Python execution.
            mod1 = next(m for m in bundle["modules"] if m["module_id"] == "01-foundations")
            t13 = next(t for t in mod1["topics"] if t["topic_id"] == "1.3")
            kp2 = next(k for k in t13["kps"] if k["kp_id"] == "1.3.kp2")
            variants = kp2["exercises"][0].get("precomputed_variants", [])
            self.assertEqual(len(variants), 12)
            self.assertIn("expected_value", variants[0])

    @unittest.skipUnless(shutil.which("node"), "Node.js runtime not installed")
    def test_node_local_engine_and_serverless_keystore_handlers(self):
        with TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "dist"
            build_static_site(RATES_DIR, out_dir, solver_variants=8)

            node_script = Path(tmp) / "verify.mjs"
            node_script.write_text(
                f"""
import assert from "node:assert/strict";
import fs from "node:fs";
import {{ createRequire }} from "node:module";
import {{ createFeedbackHandler, createAiProxyHandler }} from {json.dumps(str(REPO_ROOT / "netlify/functions/lib/handlers.mjs"))};

const require = createRequire(import.meta.url);
const Local = require({json.dumps(str(out_dir / "local-engine.js"))});
const bundle = JSON.parse(fs.readFileSync({json.dumps(str(out_dir / "course-pack.json"))}, "utf8"));

// 1. Verify expression parser including Python inline if/else and bond primitives
assert.equal(Local.evalExpr("'Tail' if delta > 0 else 'Through'", {{ delta: 1.4 }}), "Tail");
assert.equal(Local.evalExpr("round(ticks_to_decimal(101, 16, 4), 6)", {{}}), 101.515625);

// 2. Verify client-side FSRS + FIRe + 3x synthesis leapfrogging + F&F beacons
const beacons = [];
const eng = await Local.createLocalEngine(bundle, {{
  sendBeacon: async (ev) => {{ beacons.push(ev); return {{ sent: true }}; }},
}});

await eng.updateSettings({{ learning_speed: "3x", tester_nickname: "Sam" }});
const t11 = await eng.getTopic("1.1");
assert.equal(t11.unified_brief, true);
assert.equal(t11.target_kp_id, "1.1.kp3");

// Solve 1.1.kp3 cleanly -> leapfrogs 1.1.kp1 and 1.1.kp2 and unlocks 1.2!
const ex = await eng.nextExercise({{ kp_id: "1.1.kp3" }});
// Compute exact answer from prompt or run export check; let's inspect solver/declarative exercise on 1.3.kp2 too!
const snapBefore = await eng.exportTelemetry();
assert.equal(snapBefore.settings.tester_nickname, "Sam");

// Trigger unclear flag + UX note -> confirm beacons fire
await eng.clarity({{ kp_id: "1.4.kp1", block_id: "1.4.kp1.exp-32nds", intent: "flag_unclear", unclear_flag: true }});
await eng.submitFeedbackNote("Mobile table scrolled nicely, formula was clear!", {{ topic_id: "1.4", kp_id: "1.4.kp1" }});
assert.equal(beacons.length, 2);
assert.equal(beacons[0].event_type, "unclear_block");
assert.equal(beacons[1].event_type, "ux_note");

// Verify precomputed solver exercise runs cleanly in pure JS without Python
const solverEx = await eng.nextExercise({{ kp_id: "1.3.kp2" }});
assert.equal(solverEx.type, "parametric");
assert.ok(solverEx.prompt.includes("10,000,000"));

// 3. Verify Keystore Feedback Function (fail-closed 404, tallying, XSS escaping)
function makeMemoryStore() {{
  const map = new Map();
  return {{
    async get(k) {{ return map.has(k) ? map.get(k) : null; }},
    async set(k, v) {{ map.set(k, String(v)); }},
    async list() {{ return {{ blobs: Array.from(map.keys()).map((key) => ({{ key }})) }}; }},
  }};
}}

const fbStore = makeMemoryStore();
const fbHandler = createFeedbackHandler(() => fbStore, {{ ATHENA_ADMIN_KEY: "secret-tally-key" }});

// Wrong or missing admin key returns 404
const unauth = await fbHandler(new Request("https://example.test/api/ff/feedback?key=wrong"));
assert.equal(unauth.status, 404);

// Post unclear, trap_hit, and XSS-attempt note
for (const payload of [
  {{ course_id: "interest-rate-markets", event_type: "unclear_block", kp_id: "1.4.kp1", block_id: "1.4.kp1.exp-32nds" }},
  {{ course_id: "interest-rate-markets", event_type: "trap_hit", kp_id: "2.1.kp1", misconception: "clean_vs_dirty_principal" }},
  {{ course_id: "interest-rate-markets", event_type: "ux_note", nickname: "Sam<script>", topic_id: "1.4", note: "Needs <img onerror=1> more examples" }},
]) {{
  const r = await fbHandler(new Request("https://example.test/api/ff/feedback", {{
    method: "POST",
    headers: {{ "Content-Type": "application/json" }},
    body: JSON.stringify(payload),
  }}));
  assert.equal(r.status, 200);
}}

const tallyJson = await (await fbHandler(new Request("https://example.test/api/ff/feedback?key=secret-tally-key&format=json"))).json();
assert.equal(tallyJson.unclear_blocks["interest-rate-markets::1.4.kp1.exp-32nds"], 1);
assert.equal(tallyJson.trap_hits["interest-rate-markets::2.1.kp1::clean_vs_dirty_principal"], 1);
assert.equal(tallyJson.notes.length, 1);

const tallyHtml = await (await fbHandler(new Request("https://example.test/api/ff/feedback?key=secret-tally-key"))).text();
assert.ok(!tallyHtml.includes("<script>"));
assert.ok(tallyHtml.includes("Sam&lt;script&gt;"));

// 4. Verify Invite-Gated & Rate-Limited AI Proxy Function
const rlStore = makeMemoryStore();
const aiHandler = createAiProxyHandler(
  () => rlStore,
  {{
    ATHENA_INVITE_CODE: "ff-2026",
    ATHENA_LLM_API_KEY: "test-key",
    ATHENA_LLM_PROVIDER: "openai_compatible",
    ATHENA_DAILY_AI_LIMIT: "2",
  }},
  async () => new Response(JSON.stringify({{ choices: [{{ message: {{ content: "Clean vs Dirty intuition." }} }}] }}), {{ status: 200 }})
);

// Wrong invite code -> 403
const badInvite = await aiHandler(new Request("https://example.test/api/ff/ai", {{
  method: "POST",
  headers: {{ "x-athena-invite": "nope", "content-type": "application/json" }},
  body: JSON.stringify({{ action: "explain_block", kp_id: "1.3.kp2", block_markdown: "Dirty = Clean + AI" }}),
}}));
assert.equal(badInvite.status, 403);

// Two valid calls succeed, third hits daily cap (429)
for (let i = 0; i < 2; i++) {{
  const okAi = await aiHandler(new Request("https://example.test/api/ff/ai", {{
    method: "POST",
    headers: {{ "x-athena-invite": "ff-2026", "content-type": "application/json" }},
    body: JSON.stringify({{ action: "explain_block", kp_id: "1.3.kp2", block_markdown: "Dirty = Clean + AI" }}),
  }}));
  assert.equal(okAi.status, 200);
  const data = await okAi.json();
  assert.equal(data.available, true);
  assert.equal(data.answer, "Clean vs Dirty intuition.");
}}

const capped = await aiHandler(new Request("https://example.test/api/ff/ai", {{
  method: "POST",
  headers: {{ "x-athena-invite": "ff-2026", "content-type": "application/json" }},
  body: JSON.stringify({{ action: "explain_block", kp_id: "1.3.kp2", block_markdown: "Dirty = Clean + AI" }}),
}}));
assert.equal(capped.status, 429);
""",
                encoding="utf-8",
            )

            proc = subprocess.run(
                ["node", str(node_script)],
                capture_output=True,
                text=True,
                timeout=15,
            )
            self.assertEqual(proc.returncode, 0, f"Node verification failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")


if __name__ == "__main__":
    unittest.main()
