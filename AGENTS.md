# Athena — Repository Agent & Contributor Rules

## Core Invariants
1. **Zero-LLM Completeness (`AI_ENABLED=false` Default):** Every learning workflow, exercise archetype, clarity drawer, and longitudinal error-remediation path must work completely offline without external API keys or paid inference subscriptions. AI adapters are strictly optional progressive enhancements.
2. **Deterministic Mathematical Truth:** Never rely on language models to invent or verify quantitative exercise numbers. All numerical parameters, target answers, tolerances, and misconception trap values must be computed deterministically by declarative AST expressions or pure restricted math solvers.
3. **Zero Commercial Brand Namedrops or PII:** Never reference closed-source commercial learning apps, financial terminals, or proprietary products anywhere in code, UI, themes, comments, documentation, or commits. Keep personal hostnames, private infrastructure names, and personal email addresses strictly out of tracked files and Git metadata.
4. **Zero Mandatory External Dependencies:** Core runtime (`athena/`) targets Python `>= 3.11` standard library (`tomllib`, `sqlite3`, `http.server`, `ast`, `urllib.request`) so it runs immediately on Linux and macOS with minimal memory (<50 MB RSS) and zero supply-chain bloat.
5. **Zero External Browser CDNs:** Serve all CSS, JavaScript, and MathML typesetting locally so the interface functions reliably on air-gapped or private networks.

## Verification Checklist (Run Before Opening Any PR)
- Always work on feature branches; never push directly to `main`.
- Lint all bundled course packs:
  ```bash
  python3 -m athena lint courses/interest-rate-markets
  ```
- Run the full offline unit, HTTP security, fuzz, and repository-hygiene test suite:
  ```bash
  python3 -m unittest discover -s tests -v
  ```
