"""Course Pack loader, Topic parser, deterministic exercise generator/grader, and CI linter."""

from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import math
from pathlib import Path
import random
import re
import tomllib
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from .expr import (
    UnsafeExpressionError,
    audit_solver_source,
    eval_expr,
    load_verified_solver,
    render_template,
    sample_declarative_params,
)


SUPPORTED_WIDGET_TYPES = {
    "discount-curve",
    "caesar-frequency",
    "xor-two-time-pad",
    "avalanche-feistel",
    "ecb-vs-ctr",
    "hash-merkle",
    "dh-clock",
    "rsa-workbench",
}


@dataclass
class ContentBlock:
    block_id: str
    kind: str  # "prose" | "deep_dive" | "widget" | "worked_example"
    markdown: str
    title: str = ""
    ai_hint: str = ""
    show_offline: bool = True
    widget_type: str = ""
    widget_props: Dict[str, str] = field(default_factory=dict)


@dataclass
class KnowledgePoint:
    kp_id: str
    topic_id: str
    index: int
    title: str
    blocks: List[ContentBlock] = field(default_factory=list)
    worked_example: Optional[ContentBlock] = None
    exercises: List[Dict[str, Any]] = field(default_factory=list)


@dataclass
class Topic:
    topic_id: str
    slug: str
    module_id: str
    title: str
    status: str  # "ready" | "planned"
    xp: int
    optional: bool
    summary: str
    prerequisites: List[Tuple[str, float]] = field(default_factory=list)  # (topic_id, encompassing_weight)
    kps: List[KnowledgePoint] = field(default_factory=list)
    source_path: Optional[Path] = None


@dataclass
class ModuleSpec:
    module_id: str
    order: int
    title: str
    summary: str
    optional: bool
    topics: List[Topic] = field(default_factory=list)


@dataclass
class CoursePack:
    course_id: str
    title: str
    version: str
    license_content: str
    license_code: str
    defaults: Dict[str, Any]
    misconceptions: Dict[str, Dict[str, Any]]
    ai_config: Dict[str, Any]
    migrations: Dict[str, Any]
    modules: List[ModuleSpec]
    topics_by_id: Dict[str, Topic]
    kps_by_id: Dict[str, KnowledgePoint]
    references: List[Dict[str, str]]
    root_dir: Path


_FRONTMATTER_RE = re.compile(r"\A\+\+\+\s*\n(.*?)\n\+\+\+\s*\n?(.*)\Z", re.DOTALL)
_KP_HEADING_RE = re.compile(r"^##\s+KP\s+(\d+)\s*:\s*(.+?)(?:\s*\{#([a-zA-Z0-9_.-]+)\})?\s*$", re.MULTILINE)
_EXERCISES_FENCE_RE = re.compile(r"```toml\s+exercises\s*\n(.*?)```", re.DOTALL)
_DEEP_DIVE_RE = re.compile(r":::deep-dive\{([^}]*)\}\s*\n(.*?)\n:::", re.DOTALL)
_WIDGET_RE = re.compile(r":::widget\{([^}]*)\}(?:\s*\n(.*?)\n:::|\s*:::)", re.DOTALL)
_ATTR_PAIR_RE = re.compile(r'([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*"([^"]*)"')
_BLOCK_ANCHOR_RE = re.compile(r"^\s*\{#([a-zA-Z0-9_.-]+)\}\s*\n?", re.MULTILINE)


def _parse_attrs(attr_str: str) -> Dict[str, str]:
    return {m.group(1): m.group(2) for m in _ATTR_PAIR_RE.finditer(attr_str)}


def _parse_kp_body(topic_id: str, kp_id: str, raw_body: str) -> Tuple[List[ContentBlock], Optional[ContentBlock], List[Dict[str, Any]]]:
    exercises: List[Dict[str, Any]] = []

    def _strip_exercises(match: re.Match[str]) -> str:
        toml_src = match.group(1)
        parsed = tomllib.loads(toml_src)
        for ex in parsed.get("exercises", []):
            exercises.append(dict(ex))
        return ""

    cleaned = _EXERCISES_FENCE_RE.sub(_strip_exercises, raw_body).strip()

    # Split optional `### Worked Example` section from exposition.
    we_split = re.split(r"^###\s+Worked\s+Example(?:\s*\{#([a-zA-Z0-9_.-]+)\})?\s*$", cleaned, maxsplit=1, flags=re.MULTILINE)
    exposition_raw = we_split[0].strip()
    worked_example: Optional[ContentBlock] = None
    if len(we_split) == 3:
        we_anchor = we_split[1] or f"{kp_id}.worked-example"
        we_text = re.split(r"^###\s+Exercises\s*$", we_split[2], maxsplit=1, flags=re.MULTILINE)[0].strip()
        if we_text:
            worked_example = ContentBlock(
                block_id=f"{kp_id}.{we_anchor}" if not we_anchor.startswith(topic_id) else we_anchor,
                kind="worked_example",
                markdown=we_text,
                title="Worked Example",
            )

    # Remove optional `### Exposition` or `### Exercises` headers from prose.
    exposition_raw = re.sub(r"^###\s+(?:Exposition|Exercises)\s*$", "", exposition_raw, flags=re.MULTILINE).strip()

    blocks: List[ContentBlock] = []
    special_blocks: List[Tuple[int, int, ContentBlock]] = []
    for idx, match in enumerate(_DEEP_DIVE_RE.finditer(exposition_raw)):
        attrs = _parse_attrs(match.group(1))
        dd_id = attrs.get("id", f"dd{idx + 1}")
        full_id = dd_id if dd_id.startswith(topic_id) else f"{kp_id}.{dd_id}"
        dd_block = ContentBlock(
            block_id=full_id,
            kind="deep_dive",
            markdown=match.group(2).strip(),
            title=attrs.get("title", attrs.get("kind", "Deep Dive").replace("-", " ").title()),
            ai_hint=attrs.get("ai_hint", ""),
            show_offline=attrs.get("show_offline", "true").lower() != "false",
        )
        special_blocks.append((match.start(), match.end(), dd_block))

    for idx, match in enumerate(_WIDGET_RE.finditer(exposition_raw)):
        attrs = _parse_attrs(match.group(1))
        w_type = attrs.get("type", "").strip()
        w_id = attrs.get("id", f"widget-{w_type or (idx + 1)}")
        full_id = w_id if w_id.startswith(topic_id) else f"{kp_id}.{w_id}"
        caption = (match.group(2) or "").strip()
        w_block = ContentBlock(
            block_id=full_id,
            kind="widget",
            markdown=caption,
            title=attrs.get("title", w_type.replace("-", " ").title()),
            ai_hint=attrs.get("ai_hint", ""),
            show_offline=True,
            widget_type=w_type,
            widget_props=attrs,
        )
        special_blocks.append((match.start(), match.end(), w_block))

    special_blocks.sort(key=lambda item: item[0])

    # Walk segments around special callouts/widgets in reading order.
    cursor = 0
    auto_idx = 1
    for start, end, sp_block in special_blocks:
        segment = exposition_raw[cursor:start].strip()
        if segment:
            auto_idx = _append_prose_paragraphs(blocks, topic_id, kp_id, segment, auto_idx)
        blocks.append(sp_block)
        cursor = end
    tail = exposition_raw[cursor:].strip()
    if tail:
        _append_prose_paragraphs(blocks, topic_id, kp_id, tail, auto_idx)

    return blocks, worked_example, exercises


def _append_prose_paragraphs(
    blocks: List[ContentBlock],
    topic_id: str,
    kp_id: str,
    segment: str,
    next_idx: int,
) -> int:
    # Split on `{#anchor}` markers or double blank lines outside display math.
    chunks = re.split(r"\n{2,}(?=\{#[a-zA-Z0-9_.-]+\})", segment)
    for chunk in chunks:
        text = chunk.strip()
        if not text:
            continue
        anchor_match = _BLOCK_ANCHOR_RE.match(text)
        if anchor_match:
            raw_id = anchor_match.group(1)
            block_id = raw_id if raw_id.startswith(topic_id) else f"{kp_id}.{raw_id}"
            body = text[anchor_match.end():].strip()
        else:
            block_id = f"{kp_id}.p{next_idx}"
            next_idx += 1
            body = text
        if body:
            blocks.append(ContentBlock(block_id=block_id, kind="prose", markdown=body))
    return next_idx


def _parse_topic_file(module_id: str, path: Path) -> Topic:
    raw = path.read_text(encoding="utf-8")
    fm_match = _FRONTMATTER_RE.match(raw)
    if not fm_match:
        raise ValueError(f"{path}: missing +++ TOML frontmatter block")
    meta = tomllib.loads(fm_match.group(1))
    body = fm_match.group(2)

    topic_id = str(meta["id"])
    prereqs: List[Tuple[str, float]] = []
    for item in meta.get("prerequisites", []):
        prereqs.append((str(item["topic"]), float(item.get("encompassing_weight", 0.5))))

    topic = Topic(
        topic_id=topic_id,
        slug=str(meta.get("slug", path.stem)),
        module_id=module_id,
        title=str(meta["title"]),
        status=str(meta.get("status", "ready")),
        xp=int(meta.get("xp", 15)),
        optional=bool(meta.get("optional", False)),
        summary=str(meta.get("summary", "")),
        prerequisites=prereqs,
        source_path=path,
    )

    headings = list(_KP_HEADING_RE.finditer(body))
    for i, match in enumerate(headings):
        kp_num = int(match.group(1))
        kp_title = match.group(2).strip()
        kp_slug = match.group(3) or f"kp{kp_num}"
        kp_id = kp_slug if kp_slug.startswith(f"{topic_id}.") else f"{topic_id}.{kp_slug}"
        sec_start = match.end()
        sec_end = headings[i + 1].start() if i + 1 < len(headings) else len(body)
        kp_body = body[sec_start:sec_end]
        blocks, worked_ex, exercises = _parse_kp_body(topic_id, kp_id, kp_body)
        topic.kps.append(
            KnowledgePoint(
                kp_id=kp_id,
                topic_id=topic_id,
                index=kp_num,
                title=kp_title,
                blocks=blocks,
                worked_example=worked_ex,
                exercises=exercises,
            )
        )

    return topic


def load_course(course_dir: Path) -> CoursePack:
    """Load and index a declarative Athena course pack from `course_dir`."""
    root = course_dir.resolve()
    manifest_path = root / "course.toml"
    if not manifest_path.is_file():
        raise FileNotFoundError(f"Missing course.toml in {root}")
    manifest = tomllib.loads(manifest_path.read_text(encoding="utf-8"))

    modules_dir = root / "modules"
    modules: List[ModuleSpec] = []
    topics_by_id: Dict[str, Topic] = {}
    kps_by_id: Dict[str, KnowledgePoint] = {}

    if modules_dir.is_dir():
        for mod_folder in sorted(p for p in modules_dir.iterdir() if p.is_dir()):
            mod_toml_path = mod_folder / "module.toml"
            if not mod_toml_path.is_file():
                continue
            mod_meta = tomllib.loads(mod_toml_path.read_text(encoding="utf-8"))
            mod = ModuleSpec(
                module_id=str(mod_meta["id"]),
                order=int(mod_meta.get("order", len(modules) + 1)),
                title=str(mod_meta["title"]),
                summary=str(mod_meta.get("summary", "")),
                optional=bool(mod_meta.get("optional", False)),
            )
            for md_file in sorted(mod_folder.glob("*.md")):
                topic = _parse_topic_file(mod.module_id, md_file)
                mod.topics.append(topic)
                if topic.topic_id in topics_by_id:
                    raise ValueError(f"Duplicate topic_id {topic.topic_id!r} in {md_file}")
                topics_by_id[topic.topic_id] = topic
                for kp in topic.kps:
                    if kp.kp_id in kps_by_id:
                        raise ValueError(f"Duplicate kp_id {kp.kp_id!r} in {md_file}")
                    kps_by_id[kp.kp_id] = kp
            modules.append(mod)

    modules.sort(key=lambda m: (m.order, m.module_id))

    references: List[Dict[str, str]] = []
    refs_dir = root / "references"
    if refs_dir.is_dir():
        for ref_file in sorted(refs_dir.glob("*.md")):
            text = ref_file.read_text(encoding="utf-8").strip()
            first_line = text.splitlines()[0].lstrip("# ").strip() if text else ref_file.stem
            references.append(
                {
                    "ref_id": ref_file.stem,
                    "title": first_line,
                    "markdown": text,
                }
            )

    lic = manifest.get("license", {})
    return CoursePack(
        course_id=str(manifest["id"]),
        title=str(manifest["title"]),
        version=str(manifest.get("version", "0.1.0")),
        license_content=str(lic.get("content", "CC-BY-SA-4.0")),
        license_code=str(lic.get("code", "Apache-2.0")),
        defaults=dict(manifest.get("defaults", {})),
        misconceptions={k: dict(v) for k, v in manifest.get("misconceptions", {}).items()},
        ai_config=dict(manifest.get("ai", {})),
        migrations=dict(manifest.get("migrations", {})),
        modules=modules,
        topics_by_id=topics_by_id,
        kps_by_id=kps_by_id,
        references=references,
        root_dir=root,
    )


# ---------------------------------------------------------------------------
# Deterministic Exercise Instantiation & Grading
# ---------------------------------------------------------------------------


def course_trust_signals(course: CoursePack) -> Dict[str, Any]:
    """Inspect executable solver modules and custom AI prompt fields present in a course pack."""
    solvers_dir = course.root_dir / "solvers"
    solver_files = (
        sorted(f"solvers/{p.name}" for p in solvers_dir.glob("*.py") if p.is_file())
        if solvers_dir.is_dir()
        else []
    )
    has_ai_hints = any(
        bool(b.ai_hint)
        for kp in course.kps_by_id.values()
        for b in kp.blocks
    )
    has_ai_config = bool(course.ai_config.get("tutor_persona") or course.ai_config.get("guardrails"))
    return {
        "has_executable_solvers": len(solver_files) > 0,
        "solver_files": solver_files,
        "has_custom_ai_prompts": has_ai_config or has_ai_hints,
    }


def instantiate_exercise(
    course: CoursePack,
    exercise_spec: Mapping[str, Any],
    seed: int,
    solver_cache: Optional[Dict[str, Callable[..., Dict[str, Any]]]] = None,
    allow_solvers: bool = True,
) -> Dict[str, Any]:
    """Generate a concrete, deterministic exercise instance from `exercise_spec` and `seed`."""
    ex_id = str(exercise_spec["id"])
    ex_type = str(exercise_spec["type"])
    # Combine exercise ID + seed so distinct exercises don't share identical random draws.
    digest = hashlib.sha256(f"{ex_id}:{seed}".encode("utf-8")).digest()
    rng = random.Random(int.from_bytes(digest[:8], "big"))

    if ex_type == "parametric":
        gen = exercise_spec.get("generator", {})
        mode = gen.get("mode", "declarative")
        if mode == "declarative":
            env = sample_declarative_params(gen, rng)
            ans_spec = exercise_spec["answer"]
            exact_val = float(eval_expr(str(ans_spec["expr"]), env))
            abs_tol = float(ans_spec.get("abs_tol", course.defaults.get("numeric_abs_tol", 0.02)))
            unit = str(ans_spec.get("unit", ""))
            prompt = render_template(str(exercise_spec["prompt"]), env)
            solution_steps = render_template(str(exercise_spec.get("solution", "")), env) if exercise_spec.get("solution") else ""
            traps = []
            for t_spec in exercise_spec.get("traps", []):
                t_val = float(eval_expr(str(t_spec["expr"]), env))
                traps.append(
                    {
                        "value": t_val,
                        "misconception": str(t_spec.get("misconception", "")),
                        "feedback": render_template(str(t_spec.get("feedback", "")), env),
                    }
                )
            return {
                "exercise_id": ex_id,
                "type": "parametric",
                "seed": seed,
                "difficulty_tier": str(exercise_spec.get("difficulty_tier", "competent")),
                "prompt": prompt,
                "unit": unit,
                "abs_tol": abs_tol,
                "expected_value": exact_val,
                "traps": traps,
                "solution": solution_steps,
                "params": env,
            }
        if mode == "solver":
            if not allow_solvers:
                raise UnsafeExpressionError(
                    f"Executable Python solver disabled by policy (--disallow-solvers / ATHENA_ALLOW_SOLVERS=false): {ex_id}"
                )
            fn_ref = str(gen["fn"])
            cache = solver_cache if solver_cache is not None else {}
            if fn_ref not in cache:
                cache[fn_ref] = load_verified_solver(course.root_dir, fn_ref)
            payload = cache[fn_ref](rng, dict(gen.get("config", {})))
            env = dict(payload.get("params", payload))
            exact_val = float(payload["expected_value"])
            abs_tol = float(payload.get("abs_tol", exercise_spec.get("answer", {}).get("abs_tol", 0.02)))
            unit = str(payload.get("unit", exercise_spec.get("answer", {}).get("unit", "")))
            prompt = payload.get("prompt") or render_template(str(exercise_spec["prompt"]), env)
            solution_steps = payload.get("solution") or (
                render_template(str(exercise_spec.get("solution", "")), env) if exercise_spec.get("solution") else ""
            )
            return {
                "exercise_id": ex_id,
                "type": "parametric",
                "seed": seed,
                "difficulty_tier": str(exercise_spec.get("difficulty_tier", "competent")),
                "prompt": str(prompt),
                "unit": unit,
                "abs_tol": abs_tol,
                "expected_value": exact_val,
                "traps": list(payload.get("traps", [])),
                "solution": str(solution_steps),
                "params": env,
            }
        raise ValueError(f"Unsupported parametric generator mode {mode!r} in {ex_id}")

    if ex_type == "scenario":
        raw_options = list(exercise_spec["options"])
        correct_idx = int(exercise_spec["answer_index"])
        trap_map = dict(exercise_spec.get("option_misconceptions", {}))
        indexed = list(enumerate(raw_options))
        rng.shuffle(indexed)
        new_correct = 0
        shuffled_options = []
        shuffled_traps: Dict[int, str] = {}
        for pos, (orig_idx, text) in enumerate(indexed):
            shuffled_options.append(str(text))
            if orig_idx == correct_idx:
                new_correct = pos
            elif str(orig_idx) in trap_map:
                shuffled_traps[pos] = str(trap_map[str(orig_idx)])
        return {
            "exercise_id": ex_id,
            "type": "scenario",
            "seed": seed,
            "difficulty_tier": str(exercise_spec.get("difficulty_tier", "competent")),
            "prompt": str(exercise_spec["prompt"]),
            "options": shuffled_options,
            "expected_index": new_correct,
            "option_traps": shuffled_traps,
            "solution": str(exercise_spec.get("explanation", "")),
        }

    if ex_type == "free_response":
        rubric = [
            {
                "id": str(r["id"]),
                "points": int(r.get("points", 1)),
                "criterion": str(r["criterion"]),
            }
            for r in exercise_spec.get("rubric", [])
        ]
        return {
            "exercise_id": ex_id,
            "type": "free_response",
            "seed": seed,
            "difficulty_tier": str(exercise_spec.get("difficulty_tier", "expert")),
            "min_stability_days": float(exercise_spec.get("min_stability_days", 0.0)),
            "prompt": str(exercise_spec["prompt"]),
            "model_answer": str(exercise_spec.get("model_answer", "")),
            "rubric": rubric,
        }

    raise ValueError(f"Unknown exercise type {ex_type!r} in {ex_id}")


def grade_instance(
    course: CoursePack,
    instance: Mapping[str, Any],
    submission: Mapping[str, Any],
) -> Dict[str, Any]:
    """Deterministically grade a parametric, scenario, or self-checked free-response attempt."""
    ex_type = instance["type"]

    if ex_type == "parametric":
        raw_text = str(submission.get("answer", "")).strip().replace(",", "").replace("$", "").replace("%", "")
        try:
            user_val = float(raw_text)
        except ValueError:
            return {
                "correct": False,
                "invalid_format": True,
                "feedback": "Enter a numeric value (for example, 101.578 or -2.4).",
            }
        expected = float(instance["expected_value"])
        tol = float(instance["abs_tol"])
        if math.isfinite(user_val) and abs(user_val - expected) <= tol:
            return {
                "correct": True,
                "expected_value": round(expected, 6),
                "user_value": user_val,
                "unit": instance.get("unit", ""),
                "feedback": "Exact match within tolerance.",
                "solution": instance.get("solution", ""),
            }

        # Check deterministic misconception traps!
        best_trap = None
        best_dist = float("inf")
        for trap in instance.get("traps", []):
            t_val = float(trap["value"])
            dist = abs(user_val - t_val)
            trap_tol = max(tol * 1.5, abs(t_val) * 0.003)
            if dist <= trap_tol and dist < best_dist:
                best_dist = dist
                best_trap = trap

        misconception_id = best_trap["misconception"] if best_trap else ""
        misc_meta = course.misconceptions.get(misconception_id, {}) if misconception_id else {}
        implicated = list(misc_meta.get("implicated_kps", []))
        trap_msg = best_trap["feedback"] if best_trap else "Value outside tolerance."

        return {
            "correct": False,
            "expected_value": round(expected, 6),
            "user_value": user_val,
            "unit": instance.get("unit", ""),
            "misconception": misconception_id,
            "misconception_title": misc_meta.get("title", ""),
            "implicated_kps": implicated,
            "feedback": trap_msg,
            "solution": instance.get("solution", ""),
        }

    if ex_type == "scenario":
        picked = submission.get("selected_index")
        if picked is None or not isinstance(picked, int):
            return {"correct": False, "invalid_format": True, "feedback": "Select an option."}
        expected_idx = int(instance["expected_index"])
        if picked == expected_idx:
            return {
                "correct": True,
                "expected_index": expected_idx,
                "feedback": "Correct.",
                "solution": instance.get("solution", ""),
            }
        traps = instance.get("option_traps", {})
        misc_id = traps.get(picked) or traps.get(str(picked), "")
        misc_meta = course.misconceptions.get(misc_id, {}) if misc_id else {}
        return {
            "correct": False,
            "expected_index": expected_idx,
            "misconception": misc_id,
            "misconception_title": misc_meta.get("title", ""),
            "implicated_kps": list(misc_meta.get("implicated_kps", [])),
            "feedback": misc_meta.get("contrast_rule") or "Review the scenario mechanics below.",
            "solution": instance.get("solution", ""),
        }

    if ex_type == "free_response":
        written = str(submission.get("written_answer", "")).strip()
        if len(written) < 8:
            return {
                "correct": False,
                "invalid_format": True,
                "feedback": "Write a concise response first before scoring against the rubric.",
            }
        checked_ids = set(submission.get("checked_rubric_ids", []))
        rubric = instance.get("rubric", [])
        total_pts = sum(int(r.get("points", 1)) for r in rubric) or 1
        earned_pts = sum(int(r.get("points", 1)) for r in rubric if r["id"] in checked_ids)
        ratio = earned_pts / total_pts
        suggested_grade = 4 if ratio >= 0.99 else (3 if ratio >= 0.70 else (2 if ratio >= 0.45 else 1))
        return {
            "correct": ratio >= 0.70,
            "earned_points": earned_pts,
            "total_points": total_pts,
            "ratio": round(ratio, 3),
            "suggested_fsrs_grade": suggested_grade,
            "model_answer": instance.get("model_answer", ""),
            "feedback": f"Rubric score: {earned_pts}/{total_pts} criteria satisfied.",
        }

    raise ValueError(f"Unsupported exercise type: {ex_type!r}")


# ---------------------------------------------------------------------------
# Seven-Check Course Pack Linter (`python3 -m athena lint <course-dir>`)
# ---------------------------------------------------------------------------


def _check_math_syntax(text: str, location: str) -> List[str]:
    """Check balanced `$$...$$`, inline `$...$`, and brace balance inside math expressions."""
    errors: List[str] = []
    # Strip escaped literal dollars `\$` and fenced code blocks first.
    no_code = re.sub(r"```.*?```", "", text, flags=re.DOTALL)
    no_code = re.sub(r"`[^`\n]*`", "", no_code)
    scrubbed = no_code.replace(r"\$", "USD")

    display_parts = scrubbed.split("$$")
    if len(display_parts) % 2 == 0:
        errors.append(f"{location}: unbalanced display math '$$' delimiters")
        return errors

    math_segments: List[str] = []
    for idx, part in enumerate(display_parts):
        if idx % 2 == 1:
            math_segments.append(part)
        else:
            inline_parts = part.split("$")
            if len(inline_parts) % 2 == 0:
                errors.append(f"{location}: unbalanced inline math '$' delimiters (escape literal dollars as \\$)")
                break
            for j, sub in enumerate(inline_parts):
                if j % 2 == 1:
                    math_segments.append(sub)

    for seg in math_segments:
        depth = 0
        escaped = False
        for ch in seg:
            if escaped:
                escaped = False
                continue
            if ch == "\\":
                escaped = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth < 0:
                    errors.append(f"{location}: unmatched '}}' inside math formula")
                    break
        if depth > 0:
            errors.append(f"{location}: unclosed '{{' inside math formula")

    return errors


def lint_course(course_dir: Path, fuzz_seeds: int = 40, allow_solvers: bool = True) -> List[str]:
    """Run all 7 deterministic CI validation checks on a course pack. Returns list of error strings."""
    errors: List[str] = []
    try:
        course = load_course(course_dir)
    except Exception as exc:
        return [f"Failed to load course pack: {exc}"]

    # 1. Manifest & license check
    if not course.course_id or not course.title:
        errors.append("course.toml: 'id' and 'title' must be non-empty")
    if not course.modules:
        errors.append("course pack contains zero modules")

    # 2.Solver AST sandbox check across all files under solvers/
    solvers_dir = course.root_dir / "solvers"
    if solvers_dir.is_dir():
        for py_file in sorted(solvers_dir.glob("*.py")):
            if py_file.is_symlink():
                errors.append(f"{py_file.name}: symlinks are forbidden inside solvers/")
                continue
            errors.extend(audit_solver_source(py_file.read_text(encoding="utf-8"), f"solvers/{py_file.name}"))

    # 3. DAG target validity, encompassing weight bounds, and cycle detection
    for topic_id, topic in course.topics_by_id.items():
        if topic.status not in ("ready", "planned"):
            errors.append(f"Topic {topic_id}: invalid status {topic.status!r}")
        for prereq_id, weight in topic.prerequisites:
            if prereq_id not in course.topics_by_id:
                errors.append(f"Topic {topic_id}: unknown prerequisite topic {prereq_id!r}")
            if not (0.0 <= weight <= 1.0):
                errors.append(f"Topic {topic_id} -> {prereq_id}: encompassing_weight {weight} outside [0, 1]")

    visiting: set[str] = set()
    visited: set[str] = set()

    def _dfs(node_id: str) -> None:
        if node_id in visiting:
            errors.append(f"Cycle detected in prerequisite DAG involving topic {node_id!r}")
            return
        if node_id in visited or node_id not in course.topics_by_id:
            return
        visiting.add(node_id)
        for prereq_id, _ in course.topics_by_id[node_id].prerequisites:
            _dfs(prereq_id)
        visiting.remove(node_id)
        visited.add(node_id)

    for tid in course.topics_by_id:
        _dfs(tid)

    # 4. Misconception catalog KP reference check
    for misc_id, misc in course.misconceptions.items():
        for imp_kp in misc.get("implicated_kps", []):
            if imp_kp not in course.kps_by_id:
                errors.append(f"misconceptions.{misc_id}: unknown implicated KP {imp_kp!r}")

    # 5, 6, 7. Block uniqueness, math syntax, offline completeness, & multi-seed generator fuzzing
    seen_blocks: set[str] = set()
    seen_exercises: set[str] = set()
    solver_cache: Dict[str, Callable[..., Dict[str, Any]]] = {}

    for topic in course.topics_by_id.values():
        if topic.status == "planned":
            if not topic.summary:
                errors.append(f"Planned topic {topic.topic_id}: missing summary")
            continue

        if not topic.kps:
            errors.append(f"Ready topic {topic.topic_id}: must contain at least 1 Knowledge Point")

        for kp in topic.kps:
            if not kp.blocks:
                errors.append(f"KP {kp.kp_id}: missing exposition blocks")
            if kp.worked_example is None:
                errors.append(f"KP {kp.kp_id}: missing '### Worked Example' section")
            if not kp.exercises:
                errors.append(f"KP {kp.kp_id}: zero exercises (fails Zero-LLM offline completeness)")

            all_blocks = list(kp.blocks) + ([kp.worked_example] if kp.worked_example else [])
            for blk in all_blocks:
                if blk.block_id in seen_blocks:
                    errors.append(f"KP {kp.kp_id}: duplicate block_id {blk.block_id!r}")
                seen_blocks.add(blk.block_id)
                if blk.kind == "widget" and blk.widget_type not in SUPPORTED_WIDGET_TYPES:
                    errors.append(
                        f"KP {kp.kp_id} ({blk.block_id}): unknown widget type {blk.widget_type!r} "
                        f"(supported: {sorted(SUPPORTED_WIDGET_TYPES)})"
                    )
                errors.extend(_check_math_syntax(blk.markdown, f"{kp.kp_id} ({blk.block_id})"))

            has_auto_gradable = False
            for ex in kp.exercises:
                ex_id = str(ex.get("id", ""))
                if not ex_id:
                    errors.append(f"KP {kp.kp_id}: exercise missing 'id'")
                    continue
                if ex_id in seen_exercises:
                    errors.append(f"Exercise {ex_id}: duplicate exercise ID")
                seen_exercises.add(ex_id)

                ex_type = ex.get("type")
                if ex_type in ("parametric", "scenario"):
                    has_auto_gradable = True
                if ex_type == "free_response" and not ex.get("rubric"):
                    errors.append(f"Exercise {ex_id}: free_response must define [[exercises.rubric]] for offline self-grading")

                errors.extend(_check_math_syntax(str(ex.get("prompt", "")), f"Exercise {ex_id} prompt"))

                seeds = range(fuzz_seeds) if ex_type == "parametric" else (0,)
                for seed in seeds:
                    try:
                        inst = instantiate_exercise(
                            course, ex, seed=seed, solver_cache=solver_cache, allow_solvers=allow_solvers
                        )
                    except (UnsafeExpressionError, Exception) as exc:
                        errors.append(f"Exercise {ex_id} (seed={seed}): failed instantiation: {exc}")
                        break

                    if inst["type"] == "parametric":
                        val = float(inst["expected_value"])
                        tol = float(inst["abs_tol"])
                        if not math.isfinite(val) or tol <= 0:
                            errors.append(f"Exercise {ex_id} (seed={seed}): non-finite answer or non-positive tolerance")
                            break
                        for trap in inst.get("traps", []):
                            t_val = float(trap["value"])
                            if not math.isfinite(t_val):
                                errors.append(f"Exercise {ex_id} (seed={seed}): non-finite trap value")
                                break
                            if abs(t_val - val) <= tol * 1.1:
                                errors.append(
                                    f"Exercise {ex_id} (seed={seed}): trap ({trap.get('misconception')}) "
                                    f"collides with true answer ({t_val} vs {val}, tol={tol})"
                                )
                                break
                            misc = trap.get("misconception")
                            if misc and misc not in course.misconceptions:
                                errors.append(
                                    f"Exercise {ex_id}: trap references undeclared misconception {misc!r} in course.toml"
                                )
                                break

            if not has_auto_gradable:
                errors.append(f"KP {kp.kp_id}: needs at least one parametric or scenario exercise")

    return errors
