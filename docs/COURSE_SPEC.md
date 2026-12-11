# Athena Open Course Pack Specification (`v1.0`)

An **Athena Course Pack** is a Git-native, plain-text directory of `TOML` manifests and `CommonMark + LaTeX` topic files (plus optional AST-restricted pure-math Python solvers). Every valid pack works **100% offline (`ATHENA_AI_ENABLED=false`)** and validates in `< 2 seconds` via `python3 -m athena lint <course-dir>`.

> **Why TOML + Markdown?** Python `>= 3.11` ships `tomllib` in its standard library (zero external package installs), and TOML literal multiline strings (`'''...'''`) preserve LaTeX backslashes (`\frac`, `\text`, `\sigma`) verbatim without double-escaping.

---

## 0. Pedagogical Authoring Standard: Post-AI Intuition Over Rote Mechanics

Athena educates learners for a **post-AI world** where computers already execute multi-decimal arithmetic and formula lookup at zero cost. Every Athena course pack—whether authored by a domain expert or drafted with a coding agent—must prioritize **causal intuition, structural invariants, and conceptual synthesis** over rote memorization and mechanical calculation:

| Element | Anti-Pattern (Do Not Author) | Athena Post-AI Standard (Required) |
| :--- | :--- | :--- |
| **Exposition Opening** | Dropping an unmotivated definition or formula out of thin air (*"The discount factor is $P(0,T) = (1+y/m)^{-mT}$"*). | **Preemptive "Why" Before "What":** Unmotivated facts have no memory hooks. Start from the puzzle, arbitrage constraint, physical limit, or historical friction that *forces* the object or convention to exist (preempting learners having to highlight the line and click **`Why?`**). |
| **Formulas & Conventions** | Presenting equations as isolated facts to memorize. | Show **how pieces fit together**: limiting cases ($T \to 0$, $m \to \infty$), directional comparative statics, and links to upstream/downstream nodes. |
| **Numeric (`parametric`) Drills** | Pocket-calculator drudgery (*"Compute $100 \times (1.02375)^{-14}$ to 3 decimal places"*). | **Mental Structural Math:** Choose clean parameters so learners execute scaling laws, linearity, or practitioner rules-of-thumb *in their heads* in seconds. |
| **Conceptual (`scenario` / `free_response`) Drills** | Trivial vocabulary recall (*"What does SOFR stand for?"*). | **Causal Judgment & Model Auditing:** Predict directional regime shifts, diagnose broken invariants, or spot fake arbitrages / flawed AI-generated analyses. |
| **Interactive Visuals (`:::widget`)** | Static walls of algebraic manipulation where visual dynamics are opaque. | Embed zero-CDN interactive labs so computers handle live arithmetic while learners explore slopes, diffusion, symmetry, and failure modes directly. |

---

## 1. Directory Layout

```text
<course-slug>/
├── LICENSE                         # Course content license (e.g. CC-BY-SA-4.0)
├── course.toml                     # Root manifest: metadata, misconceptions, AI persona, migrations
├── references/                     # Optional Markdown primers indexed into offline SQLite FTS5
│   └── conventions.md
├── solvers/                        # Optional pure-math functions (restricted stdlib AST; zero I/O)
│   └── bond_math.py
└── modules/
    └── 01-foundations/
        ├── module.toml             # Module metadata & ordering
        └── 1.1-tvm-compounding.md  # Topic frontmatter (`+++`) + KP sections + `toml` exercise blocks
```

---

## 2. Root Manifest (`course.toml`)

```toml
spec_version = "1.0"
id = "interest-rate-markets"
title = "Interest Rate Markets"
version = "0.1.0"
authors = ["jmenkus"]
tags = ["finance", "fixed-income", "rates"]

[license]
content = "CC-BY-SA-4.0"
code = "Apache-2.0"

[defaults]
mastery_gate_points = 3
numeric_abs_tol = 0.01

[misconceptions.clean_vs_dirty_principal]
title = "Financing Clean Price Instead of Dirty (Invoice) Price"
implicated_kps = ["1.3.kp2", "2.1.kp3"]
contrast_rule = "Bonds quote on Clean Price, but settle and finance in repo on Dirty Price (Clean + Accrued Interest)."

[ai]
tutor_persona = "Institutional fixed-income strategist and quantitative educator. Ground explanations in $100-par cashflows and exact day-count conventions."
guardrails = [
  "Never invent unverified bond prices, yields, or DV01 values.",
  "Reference only prerequisite KPs the learner has already mastered."
]

[ai.notation]
"P(0,T)" = "Zero-coupon discount factor from t=0 to T"
"DV01" = "Dollar value of a 1 basis point (0.01%) yield shift per $100 par"

[migrations.renamed_kps]
# "old.kp.id" = "new.kp.id"
```

---

## 3. Module Manifest (`modules/<dir>/module.toml`)

```toml
id = "01-foundations"
order = 1
title = "Module 1: Fixed-Income Math, Cash Treasuries & Quoting"
summary = "Discount factors, day-count conventions, cash bills/notes/bonds, clean vs. dirty valuation, and fractional 32nds/64ths quoting."
optional = false
```

---

## 4. Single-File Topic Format (`<topic-id>.md`)

Each Topic file starts with `+++` **TOML frontmatter** declaring its DAG prerequisites and FIRe `encompassing_weight` values ($e \in [0, 1]$).

- `status = "ready"` topics must include `## KP <n>: <Title> {#kp<n>}` sections ordered from foundational to synthesis, each containing prose blocks (`{#block-id}`), an annotated `### Worked Example`, and a ` ```toml exercises ` fenced block.
- `status = "planned"` topics declare full DAG wiring and summaries for roadmap visualization while curriculum authoring is in progress.

### Example Topic Snippet

````markdown
+++
id = "1.4"
slug = "quoting-dynamics-32nds-64ths"
title = "Quoting Dynamics: 32nds, 64ths & Tick Microstructure"
status = "ready"
xp = 15
optional = false
summary = "Fractional 32nds, '+' half-ticks (64ths), fine 8ths, and rapid notional P&L conversion."

[[prerequisites]]
topic = "1.3"
encompassing_weight = 0.60
+++

## KP 1: Fractional 32nds, Plus (`+`) & Eighths Notation {#kp1}

{#exp-fractional-quote}
US Treasury notes and bonds quote clean prices as a percentage of \$100 par using **handle-ticks** (`handle-32nds`), where each tick equals $\frac{1}{32} = \$0.03125$ per \$100 par. A trailing `+` adds half a 32nd ($\frac{1}{64} = \$0.015625$).

:::deep-dive{id="dd-eighths" title="Fine Tick Third Digits (2, +, 6)"}
Electronic order books subdivide a 32nd into quarters or eighths in the third digit after the hyphen: `2` = $2/8$ ($1/4$ tick), `+` or `4` = $4/8$ ($1/2$ tick = $1/64$), and `6` = $6/8$ ($3/4$ tick).
:::

### Worked Example

Convert `101-18+` to a decimal clean price and compute the principal clean value on \$10,000,000 par:
1. Handle $= 101$. Fractional ticks $= 18.5 / 32 = 0.578125$.
2. Clean price per \$100 par $= 101.578125$.
3. On \$10,000,000 par ($100{,}000 \times \$100$): $\$10{,}157{,}812.50$.

```toml exercises
[[exercises]]
id = "1.4.kp1.ex1"
type = "parametric"
difficulty_tier = "competent"
prompt = '''Convert the Treasury quote **{{handle}}-{{ticks_str}}** into a decimal clean price per \$100 par (to 5 decimal places).'''

[exercises.generator]
mode = "declarative"

[exercises.generator.params]
handle = { dist = "int", min = 94, max = 107 }
ticks = { dist = "int", min = 1, max = 31 }
half = { dist = "choice", values = [0, 1] }

[exercises.generator.derived]
ticks_num = "ticks + 0.5 * half"
ticks_str = "fmt_ticks(ticks, half)"

[exercises.answer]
expr = "handle + (ticks + 0.5 * half) / 32.0"
unit = "per $100 par"
abs_tol = 0.0005

[[exercises.traps]]
expr = "handle + ticks / 100.0"
misconception = "decimal_vs_32nds_quote"
feedback = "Digits after the hyphen represent 32nds of a point, not decimal hundredths."
```
````

---

## 5. Exercise Types & Two-Tier Generator Sandbox

1. **`type = "parametric"`**:
   - `mode = "declarative"` *(Default — Safe for Untrusted Shared Repos)*: Uses Athena's zero-import mathematical AST evaluator (`+ - * / **`, `exp`, `log`, `sqrt`, `round`, `min`, `max`, `abs`, `pv_annuity`, `fmt_ticks`) over sampled `params`.
   - `mode = "solver"`: Invokes `"solvers/<module>.py::<function>"` receiving `(rng, params)`. Static AST linting permits **only** pure standard-library math imports (`math`, `decimal`, `fractions`, `statistics`), rejecting any filesystem, process, network, or dynamic import calls.
2. **`type = "scenario"`**: Structured qualitative/regime-analysis multiple-choice items (`options = [...]`, `answer_index = 0`, optional per-option `trap_misconception` and `explanation`).
3. **`type = "free_response"`**: Open synthesis prompt with `model_answer` and `[[exercises.rubric]]` items (`id`, `points`, `criterion`). Works offline via interactive self-check after response entry, and automatically drives structured LLM grading when `ATHENA_AI_ENABLED=true`.

---

## 6. Validation (`python3 -m athena lint <path>`)

The built-in linter enforces seven deterministic checks in CI:
1. Root `course.toml` and `module.toml` schema & SPDX license validity.
2. Prerequisite DAG acyclicity, valid target references, and $e \in [0, 1]$.
3. Unique `topic_id`, `kp_id`, `block_id`, and `exercise_id` integrity.
4. Balanced `$...$` / `$$...$$` LaTeX math delimiter & macro syntax validation.
5. Zero-LLM offline completeness across all `status = "ready"` topics.
6. 50-seed parametric fuzzing (verifying finite answers and ensuring no trap value collides within `1.5 * abs_tol` of the true answer).
7. Static AST security audit of any Python files under `solvers/`.

---

## 7. Security Warning: Community Courses (Code Execution & Prompt Injection)

Installing a third-party course pack carries risks comparable to installing a community plugin:

- **Arbitrary Code Execution Risk (`solvers/*.py`):** Static AST checks in `athena lint` restrict imports to pure standard-library math modules as a guardrail against author mistakes, **not** as a hardened OS or VM security boundary against adversarial Python code. Users evaluating untrusted community courses MUST audit `solvers/*.py` line-by-line before running, or pass `--disallow-solvers` (`ATHENA_ALLOW_SOLVERS=false`) so only zero-import declarative expressions (`mode = "declarative"`) are permitted.
- **Indirect Prompt Injection (`[ai]`, `ai_hint`, Markdown & Rubrics):** When a learner enables optional LLM features, text from `course.toml` (`[ai].tutor_persona`, `guardrails`), `:::deep-dive{ai_hint="..."}`, lesson Markdown, and rubrics is sent inside model prompts. Untrusted course content can attempt indirect prompt injection to alter model outputs:
  1. Learners should review `[ai]` fields and `ai_hint` attributes or leave `ATHENA_AI_ENABLED=false` on unverified community packs.
  2. Athena's LLM adapter invokes stateless, tool-free text completions; users must **never** point `ATHENA_LLM_BASE_URL` at a tool-enabled agent proxy capable of executing commands, reading files, or sending messages.
  3. All Markdown and LLM responses are HTML-escaped on the client prior to formatting and MathML rendering to prevent DOM XSS.

