"""Compile an Athena course pack and web frontend into a standalone static browser bundle."""

from __future__ import annotations

import json
from pathlib import Path
import shutil
from typing import Any, Callable, Dict, List

from .course import CoursePack, course_trust_signals, instantiate_exercise, lint_course, load_course

STATIC_SRC_DIR = Path(__file__).resolve().parent / "static"


def compile_course_bundle(
    course: CoursePack,
    *,
    solver_variants: int = 24,
    allow_solvers: bool = True,
) -> Dict[str, Any]:
    """Serialize `CoursePack` into a JSON-able dictionary for client-side browser execution."""
    solver_cache: Dict[str, Callable[..., Dict[str, Any]]] = {}
    modules_out: List[Dict[str, Any]] = []

    for mod in course.modules:
        topics_out: List[Dict[str, Any]] = []
        for topic in mod.topics:
            kps_out: List[Dict[str, Any]] = []
            for kp in topic.kps:
                exercises_out: List[Dict[str, Any]] = []
                for ex in kp.exercises:
                    ex_copy = json.loads(json.dumps(ex))
                    if (
                        ex_copy.get("type") == "parametric"
                        and ex_copy.get("generator", {}).get("mode") == "solver"
                    ):
                        variants = []
                        for s in range(max(1, solver_variants)):
                            inst = instantiate_exercise(
                                course,
                                ex,
                                seed=1000 + s,
                                solver_cache=solver_cache,
                                allow_solvers=allow_solvers,
                            )
                            variants.append(
                                {
                                    "seed": inst["seed"],
                                    "prompt": inst["prompt"],
                                    "unit": inst["unit"],
                                    "abs_tol": inst["abs_tol"],
                                    "expected_value": round(float(inst["expected_value"]), 6),
                                    "traps": inst["traps"],
                                    "solution": inst["solution"],
                                }
                            )
                        ex_copy["precomputed_variants"] = variants
                    exercises_out.append(ex_copy)

                kps_out.append(
                    {
                        "kp_id": kp.kp_id,
                        "topic_id": kp.topic_id,
                        "index": kp.index,
                        "title": kp.title,
                        "blocks": [
                            {
                                "block_id": b.block_id,
                                "kind": b.kind,
                                "title": b.title,
                                "markdown": b.markdown,
                                "ai_hint": b.ai_hint,
                                "show_offline": b.show_offline,
                                "widget_type": b.widget_type,
                                "widget_props": b.widget_props,
                            }
                            for b in kp.blocks
                        ],
                        "worked_example": (
                            {
                                "block_id": kp.worked_example.block_id,
                                "markdown": kp.worked_example.markdown,
                            }
                            if kp.worked_example
                            else None
                        ),
                        "exercises": exercises_out,
                    }
                )

            topics_out.append(
                {
                    "topic_id": topic.topic_id,
                    "slug": topic.slug,
                    "module_id": topic.module_id,
                    "title": topic.title,
                    "status": topic.status,
                    "xp": topic.xp,
                    "optional": topic.optional,
                    "summary": topic.summary,
                    "prerequisites": [
                        {"topic_id": pid, "encompassing_weight": w} for pid, w in topic.prerequisites
                    ],
                    "kps": kps_out,
                }
            )

        modules_out.append(
            {
                "module_id": mod.module_id,
                "order": mod.order,
                "title": mod.title,
                "summary": mod.summary,
                "optional": mod.optional,
                "topics": topics_out,
            }
        )

    return {
        "bundle_format": "athena-static-v1",
        "course": {
            "course_id": course.course_id,
            "title": course.title,
            "version": course.version,
            "license_content": course.license_content,
            "license_code": course.license_code,
            "defaults": course.defaults,
            "misconceptions": course.misconceptions,
            "ai_config": course.ai_config,
            "migrations": course.migrations,
            "trust_signals": {
                **course_trust_signals(course),
                "solvers_enabled": False,
                "static_precomputed_solvers": True,
            },
        },
        "modules": modules_out,
        "references": course.references,
    }


def build_static_site(
    course_dir: Path,
    out_dir: Path,
    *,
    solver_variants: int = 24,
    allow_solvers: bool = True,
) -> Dict[str, Any]:
    """Lint `course_dir` and emit a self-contained static web bundle into `out_dir`."""
    errors = lint_course(course_dir, fuzz_seeds=30, allow_solvers=allow_solvers)
    if errors:
        raise ValueError("Course pack failed validation:\n" + "\n".join(f"  - {e}" for e in errors))

    course = load_course(course_dir)
    bundle = compile_course_bundle(course, solver_variants=solver_variants, allow_solvers=allow_solvers)

    out_dir.mkdir(parents=True, exist_ok=True)
    for filename in ("styles.css", "math.js", "widgets.js", "local-engine.js", "app.js"):
        src = STATIC_SRC_DIR / filename
        if src.is_file():
            shutil.copyfile(src, out_dir / filename)

    index_html = (STATIC_SRC_DIR / "index.html").read_text(encoding="utf-8")
    static_html = index_html.replace(
        '<html lang="en" data-theme="academy">',
        '<html lang="en" data-theme="academy" data-runtime="static">',
        1,
    )
    (out_dir / "index.html").write_text(static_html, encoding="utf-8")
    (out_dir / "course-pack.json").write_text(
        json.dumps(bundle, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    return {
        "course_id": course.course_id,
        "out_dir": str(out_dir),
        "modules": len(course.modules),
        "topics": len(course.topics_by_id),
        "kps": len(course.kps_by_id),
    }
