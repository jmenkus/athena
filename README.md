# Athena

A research-backed, self-hosted mastery learning engine with hierarchical spaced repetition, deterministic quantitative problem generation, longitudinal error remediation, and **strictly optional** AI tutoring.

## Key Capabilities

- **Zero-LLM Standalone Core (`Python >= 3.11`, Zero Mandatory `pip` Packages):** Runs completely offline out of the box using `sqlite3` (WAL + FTS5), `tomllib`, and native browser MathML—no paid inference subscriptions or external CDNs required.
- **FSRS-5 + Fractional Implicit Repetition (FIRe):** Models every Knowledge Point with the 19-parameter FSRS-5 DSR memory model while propagating fractional stability credit down prerequisite DAG edges and compressing daily review queues via weighted set-cover.
- **Learning Speed Dial (`1x` / `2x` / `3x` / `Auto`) + Prior-Knowledge `Test-Out`:** Keeps full teaching expositions intact for fast learners tackling brand-new subjects while bypassing repetitive warmup drills via intra-topic synthesis leapfrogging (gracefully downshifting only on a miss).
- **Exposed "Nerd Mode" Telemetry & Knobs:** Inspect live per-KP Difficulty ($D$), Stability ($S$), Retrievability ($R$), forgetting curves, FIRe credit ledgers, and all 19 FSRS weights ($w_0 \dots w_{18}$), tune Desired Retention ($R_{\text{target}}$), or run an offline weight optimizer on your own review log.
- **Deterministic Trap Diagnostics & Ephemeral Remedial Modules:** Detects recurring cross-topic misconception signatures and generates self-dissolving contrastive micro-modules without permanent review bloat.
- **Git-Native Open Course Pack Standard:** Author, lint, and share courses as plain `TOML + CommonMark/LaTeX` Git repositories ([docs/COURSE_SPEC.md](docs/COURSE_SPEC.md)). Includes the flagship **Interest Rate Markets** course (`courses/interest-rate-markets/`).

## Quickstart

```bash
# 1. Validate bundled course packs (schema, DAG acyclicity, math syntax, 50-seed generator fuzzing)
python3 -m athena lint courses/interest-rate-markets

# 2. Run the test suite
python3 -m unittest discover -s tests -v

# 3. Start Athena locally on http://127.0.0.1:8444 (zero API keys required)
python3 -m athena serve --port 8444

# 4. Or compile a standalone static browser bundle (IndexedDB state, zero Python server at runtime)
python3 -m athena build-static dist
```

### Static Browser & Playtest Keystore Mode (`build-static`)

`python3 -m athena build-static dist` compiles the course pack (including precomputed variants for any `solvers/*.py` drills) and bundles the client-side `IndexedDB` FSRS-5 + FIRe engine (`local-engine.js`) into `dist/` so it can be hosted on any static CDN or subfolder.

When paired with the optional serverless keystore functions in `netlify/functions/`:
- **`athena-feedback.mjs` (`/api/ff/feedback`):** Collects tester *"Flag Unclear"* clicks, misconception trap hits, and written UX notes into a key-value blob store; view the private triage report at `/.netlify/functions/athena-feedback?key=<ATHENA_ADMIN_KEY>`.
- **`athena-ai.mjs` (`/api/ff/ai`):** Optional invite-code gated (`ATHENA_INVITE_CODE`) and daily rate-limited (`ATHENA_DAILY_AI_LIMIT`, default `250`) stateless LLM proxy for playtesters.

### Optional AI & Proxy Auth Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `ATHENA_DATA_DIR` | `~/.local/share/athena` | Out-of-tree directory for `learner.db` |
| `ATHENA_HOST` / `ATHENA_PORT` | `127.0.0.1` / `8444` | Bind address and port |
| `ATHENA_AUTH_MODE` | `none` | `none` (local desktop), `trusted_header` (fail-closed reverse-proxy identity header), or `bearer` |
| `ATHENA_AUTH_HEADER` | `X-Forwarded-User` | Trusted proxy header checked when `ATHENA_AUTH_MODE=trusted_header` |
| `ATHENA_ALLOWED_USER` | *(empty — fails closed in `trusted_header` mode)* | Allowed user login for `trusted_header` mode |
| `ATHENA_AI_ENABLED` | `auto` (`true` if key set, else `false`) | Enable optional LLM tutor, rubric auto-grader, and diff drafter |
| `ATHENA_LLM_PROVIDER` | `openai_compatible` | `openai_compatible` (`/v1/chat/completions`) or `json_generate` (`generateContent` REST format) |
| `ATHENA_LLM_API_KEY` | *(empty)* | API key for optional AI layer |
| `ATHENA_LLM_MODEL_FAST` | *(provider default)* | Fast model identifier for inline block explanations & rubric checks |
| `ATHENA_LLM_MODEL_PRIMARY` | *(provider default)* | Primary model identifier for lesson rewrite proposals & deep synthesis |
| `ATHENA_ALLOW_SOLVERS` | `true` | Set to `false` (or pass `--disallow-solvers`) to block Python `solvers/*.py` execution on untrusted third-party courses |

## Security Warning: Third-Party & Community Course Packs

Treat third-party course packs downloaded from external repositories with the same caution as **untrusted community plugins**:

1. **Code Execution Risk (`solvers/*.py`):** While declarative `TOML` exercises use a restricted mathematical expression parser, courses may also bundle Python modules under `solvers/`. Athena's static AST check in `python3 -m athena lint` catches accidental impure imports, **not** adversarial CPython sandbox escapes or resource-exhaustion attacks. Always audit `solvers/*.py` before loading a community course, or run with `--disallow-solvers` (`ATHENA_ALLOW_SOLVERS=false`) to reject executable solver modules completely.
2. **Indirect Prompt Injection Risk (When Optional AI Is Enabled):** When `ATHENA_AI_ENABLED` is active, course prose, `ai_hint` attributes, `rubric` text, and `course.toml` `[ai]` instructions from the loaded pack are inserted into LLM prompts. A malicious community course could embed prompt-injection payloads to manipulate tutor responses or rubric grading:
   - Keep **AI Assist disabled** (`ATHENA_AI_ENABLED=false`) when evaluating unreviewed community courses.
   - Only point `ATHENA_LLM_BASE_URL` / `ATHENA_LLM_API_KEY` at a **bare, stateless text-completion API** with zero tool, filesystem, shell, or account privileges—**never** route Athena through an agentic gateway that has access to tools or private data.

## License

This repository is dual-licensed by asset type:

- **Software & Code (`Apache-2.0`):** All platform source code, UI components, tests, and executable exercise generators are licensed under the [Apache License 2.0](LICENSE).
- **Course Content (`CC-BY-SA-4.0`):** All instructional prose, worked examples, curriculum specifications, and non-code educational media under `courses/` are licensed under the [Creative Commons Attribution-ShareAlike 4.0 International License](LICENSE-CONTENT).
