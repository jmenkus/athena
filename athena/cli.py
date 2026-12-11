"""Command-line interface for Athena (`serve`, `lint`, `init-course`)."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys
from typing import Dict, Optional, Sequence

from .ai import OptionalAIAdapter
from .course import course_trust_signals, lint_course, load_course
from .server import AthenaApp, create_server
from .static_export import build_static_site


def _default_course_dir() -> Path:
    repo_root = Path(__file__).resolve().parent.parent
    return repo_root / "courses" / "interest-rate-markets"


def _default_data_dir() -> Path:
    env_dir = os.environ.get("ATHENA_DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    return (Path.home() / ".local" / "share" / "athena").resolve()


def _default_env_file() -> Path:
    env_path = os.environ.get("ATHENA_ENV_FILE", "").strip()
    if env_path:
        return Path(env_path).expanduser().resolve()
    return (Path.home() / ".config" / "athena" / "app.env").resolve()


def load_env_file(path: Path) -> Dict[str, str]:
    """Parse a simple `KEY=VALUE` env file (strictly out-of-tree; ignores comments/blank lines)."""
    loaded: Dict[str, str] = {}
    if not path.is_file():
        return loaded
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export "):].strip()
        if "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
            val = val[1:-1]
        if key:
            loaded[key] = val
    return loaded


def _merged_runtime_env(env_file: Optional[str]) -> Dict[str, str]:
    base_file = Path(env_file).expanduser().resolve() if env_file else _default_env_file()
    merged = load_env_file(base_file)
    # Explicit process environment variables take precedence over the file.
    merged.update(os.environ)
    return merged


def _print_trust_warnings(course) -> None:
    signals = course_trust_signals(course)
    if signals["has_executable_solvers"]:
        files = ", ".join(signals["solver_files"])
        print(
            f"[SECURITY NOTICE] Course '{course.course_id}' includes executable Python solver module(s): {files}. "
            "Audit solver code before running untrusted community packs, or pass --disallow-solvers.",
            file=sys.stderr,
        )
    if signals["has_custom_ai_prompts"]:
        print(
            f"[SECURITY NOTICE] Course '{course.course_id}' defines custom [ai] prompt/hint fields. "
            "Untrusted community courses carry indirect prompt-injection risk when optional AI features are enabled.",
            file=sys.stderr,
        )


def cmd_lint(args: argparse.Namespace) -> int:
    target = Path(args.course_dir).resolve()
    allow_solvers = not bool(args.disallow_solvers)
    errors = lint_course(target, fuzz_seeds=args.seeds, allow_solvers=allow_solvers)
    if errors:
        print(f"FAIL: {len(errors)} validation error(s) in {target}:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1
    course = load_course(target)
    _print_trust_warnings(course)
    ready_topics = sum(1 for t in course.topics_by_id.values() if t.status == "ready")
    planned_topics = sum(1 for t in course.topics_by_id.values() if t.status == "planned")
    print(
        f"OK: {course.title} ({course.course_id} v{course.version}) — "
        f"{len(course.modules)} modules, {ready_topics} ready topics, "
        f"{planned_topics} planned DAG nodes, {len(course.kps_by_id)} Knowledge Points verified."
    )
    return 0


def cmd_serve(args: argparse.Namespace) -> int:
    env = _merged_runtime_env(args.env_file)
    course_dir = Path(args.course).expanduser().resolve()
    data_dir = Path(env.get("ATHENA_DATA_DIR") or args.data_dir).expanduser().resolve()
    if args.disallow_solvers:
        env["ATHENA_ALLOW_SOLVERS"] = "false"
    allow_solvers = (env.get("ATHENA_ALLOW_SOLVERS") or "true").strip().lower() not in ("0", "false", "no", "off")
    errors = lint_course(course_dir, fuzz_seeds=10, allow_solvers=allow_solvers)
    if errors:
        print("Course pack failed pre-flight validation:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    app = AthenaApp(course_dir=course_dir, data_dir=data_dir, env=env)
    _print_trust_warnings(app.engine.course)
    providers = [p["name"] for p in app.engine.ai.configured_providers()]
    ai_label = ",".join(providers) if providers else "offline"
    httpd = create_server(app, host=args.host, port=args.port)
    addr, bound_port = httpd.server_address[:2]
    print(
        f"Athena listening on http://{addr}:{bound_port} "
        f"(course={app.engine.course.course_id}, auth={app.auth_mode}, ai={ai_label})"
    )
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
        app.close()
    return 0


ENV_TEMPLATE = """# Athena local / server configuration (keep chmod 600, out of Git)
# Configure one or more optional LLM providers below. Leave blank for 100% offline zero-LLM mode.
ATHENA_AI_ENABLED=auto
ATHENA_LLM_PROVIDER=auto

# Option A: OpenAI API (e.g. claimed ChatGPT Pro monthly API credits at platform.openai.com)
OPENAI_API_KEY=
OPENAI_MODEL_FAST=gpt-5-mini
OPENAI_MODEL_PRIMARY=gpt-5.5

# Option B: Anthropic Claude API (e.g. claimed Claude Max/Ultra monthly API credits at console.anthropic.com)
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL_FAST=claude-haiku-5-5
ANTHROPIC_MODEL_PRIMARY=claude-sonnet-5-5

# Option C: Google Gemini API (e.g. claimed Google AI Studio / Cloud monthly API credits)
GEMINI_API_KEY=
GEMINI_MODEL_FAST=gemini-2.5-flash
GEMINI_MODEL_PRIMARY=gemini-2.5-pro
"""


def cmd_check_ai(args: argparse.Namespace) -> int:
    target_env_file = Path(args.env_file).expanduser().resolve() if args.env_file else _default_env_file()
    if args.init_env and not target_env_file.exists():
        target_env_file.parent.mkdir(parents=True, exist_ok=True)
        old_umask = os.umask(0o077)
        try:
            target_env_file.write_text(ENV_TEMPLATE, encoding="utf-8")
        finally:
            os.umask(old_umask)
        os.chmod(target_env_file, 0o600)
        print(f"Created chmod-600 config template at {target_env_file}")

    env = _merged_runtime_env(str(target_env_file))
    adapter = OptionalAIAdapter(env)
    configured = adapter.configured_providers()
    if not configured:
        print(f"AI status: OFFLINE (zero API keys configured; checked {target_env_file})")
        return 0

    print(f"Configured providers ({len(configured)}): " + ", ".join(f"{p['name']} ({p['model_fast']})" for p in configured))
    if args.no_ping:
        return 0

    results = adapter.probe_providers()
    any_failed = False
    for r in results:
        status = "OK" if r["ok"] else "FAIL"
        if not r["ok"]:
            any_failed = True
        print(f"  [{status}] {r['provider']} ({r['model_fast']}) — {r['latency_ms']} ms — {r['detail']}")
    return 1 if any_failed else 0


def cmd_init_course(args: argparse.Namespace) -> int:
    root = Path(args.target_dir).expanduser().resolve()
    mod_dir = root / "modules" / "01-foundations"
    mod_dir.mkdir(parents=True, exist_ok=True)
    (root / "references").mkdir(exist_ok=True)

    course_toml = root / "course.toml"
    if not course_toml.exists():
        course_toml.write_text(
            f'spec_version = "1.0"\n'
            f'id = "{args.id}"\n'
            f'title = "{args.title}"\n'
            f'version = "0.1.0"\n\n'
            f"[license]\n"
            f'content = "CC-BY-SA-4.0"\n'
            f'code = "Apache-2.0"\n\n'
            f"[defaults]\n"
            f"mastery_gate_points = 3\n"
            f"numeric_abs_tol = 0.01\n",
            encoding="utf-8",
        )

    mod_toml = mod_dir / "module.toml"
    if not mod_toml.exists():
        mod_toml.write_text(
            'id = "01-foundations"\n'
            "order = 1\n"
            'title = "Module 1: Foundations"\n'
            'summary = "Core building blocks."\n'
            "optional = false\n",
            encoding="utf-8",
        )

    sample_topic = mod_dir / "1.1-intro.md"
    if not sample_topic.exists():
        sample_topic.write_text(
            '+++\n'
            'id = "1.1"\n'
            'slug = "intro"\n'
            'title = "1.1 Core Foundations"\n'
            'status = "ready"\n'
            'xp = 10\n'
            'optional = false\n'
            'summary = "Introductory knowledge point."\n'
            '+++\n\n'
            '## KP 1: Linear Scaling {#kp1}\n\n'
            '{#exp-1}\n'
            'Given scale factor $k$ and base input $x$, the output is $y = k \\cdot x$.\n\n'
            '### Worked Example\n\n'
            'For $k = 3$ and $x = 12$, $y = 3 \\times 12 = 36$.\n\n'
            '```toml exercises\n'
            '[[exercises]]\n'
            'id = "1.1.kp1.ex1"\n'
            'type = "parametric"\n'
            'prompt = """Compute $y = k \\\\cdot x$ for $k = {{k}}$ and $x = {{x}}$."""\n\n'
            '[exercises.generator]\n'
            'mode = "declarative"\n\n'
            '[exercises.generator.params]\n'
            'k = { dist = "int", min = 2, max = 9 }\n'
            'x = { dist = "int", min = 5, max = 25 }\n\n'
            '[exercises.answer]\n'
            'expr = "k * x"\n'
            'abs_tol = 0.01\n'
            '```\n',
            encoding="utf-8",
        )

    print(f"Initialized Athena course pack at {root}")
    return 0


def cmd_build_static(args: argparse.Namespace) -> int:
    course_dir = Path(args.course).expanduser().resolve()
    out_dir = Path(args.out_dir).expanduser().resolve()
    allow_solvers = not bool(args.disallow_solvers)
    course = load_course(course_dir)
    _print_trust_warnings(course)
    try:
        summary = build_static_site(
            course_dir=course_dir,
            out_dir=out_dir,
            solver_variants=args.solver_variants,
            allow_solvers=allow_solvers,
        )
    except ValueError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        return 1
    print(
        f"OK: Built static bundle for '{summary['course_id']}' -> {summary['out_dir']} "
        f"({summary['modules']} modules, {summary['topics']} topics, {summary['kps']} KPs)."
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="athena", description="Athena mastery learning engine")
    sub = parser.add_subparsers(dest="command", required=True)

    p_lint = sub.add_parser("lint", help="Validate an Athena course pack")
    p_lint.add_argument("course_dir", nargs="?", default=str(_default_course_dir()))
    p_lint.add_argument("--seeds", type=int, default=40, help="Number of parametric fuzz seeds per exercise")
    p_lint.add_argument(
        "--disallow-solvers",
        action="store_true",
        help="Reject executable Python solvers/*.py (require declarative TOML expressions only)",
    )
    p_lint.set_defaults(func=cmd_lint)

    p_serve = sub.add_parser("serve", help="Run the Athena web server")
    p_serve.add_argument("--host", default=os.environ.get("ATHENA_HOST", "127.0.0.1"))
    p_serve.add_argument("--port", type=int, default=int(os.environ.get("ATHENA_PORT", "8444")))
    p_serve.add_argument("--course", default=os.environ.get("ATHENA_COURSE_DIR", str(_default_course_dir())))
    p_serve.add_argument("--data-dir", default=str(_default_data_dir()))
    p_serve.add_argument(
        "--env-file",
        default="",
        help="Optional KEY=VALUE config file (defaults to ~/.config/athena/app.env if present)",
    )
    p_serve.add_argument(
        "--disallow-solvers",
        action="store_true",
        help="Block executable Python solvers/*.py at runtime for untrusted community courses",
    )
    p_serve.set_defaults(func=cmd_serve)

    p_ai = sub.add_parser("check-ai", help="Verify configured optional AI providers (never prints API keys)")
    p_ai.add_argument(
        "--env-file",
        default="",
        help="Optional KEY=VALUE config file (defaults to ~/.config/athena/app.env)",
    )
    p_ai.add_argument(
        "--init-env",
        action="store_true",
        help="Create a chmod-600 ~/.config/athena/app.env template if it does not exist yet",
    )
    p_ai.add_argument("--no-ping", action="store_true", help="Check configured providers without sending a live test request")
    p_ai.set_defaults(func=cmd_check_ai)

    p_init = sub.add_parser("init-course", help="Scaffold a new shareable course pack")
    p_init.add_argument("target_dir")
    p_init.add_argument("--id", required=True)
    p_init.add_argument("--title", required=True)
    p_init.set_defaults(func=cmd_init_course)

    p_static = sub.add_parser("build-static", help="Compile a standalone client-side static web bundle")
    p_static.add_argument("out_dir", nargs="?", default="dist")
    p_static.add_argument("--course", default=os.environ.get("ATHENA_COURSE_DIR", str(_default_course_dir())))
    p_static.add_argument("--solver-variants", type=int, default=24)
    p_static.add_argument(
        "--disallow-solvers",
        action="store_true",
        help="Reject Python solvers/*.py during static build",
    )
    p_static.set_defaults(func=cmd_build_static)

    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))
