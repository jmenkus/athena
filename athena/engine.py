"""Core mastery engine: DAG unlocking, 1x/2x/3x Learning Speed, FSRS+FIRe updates, and remediation."""

from __future__ import annotations

from datetime import datetime
import json
import random
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple
import urllib.request

from .ai import OptionalAIAdapter
from .course import CoursePack, KnowledgePoint, Topic, course_trust_signals, grade_instance, instantiate_exercise
from .db import LearnerDB, iso_now, utc_now
from .fsrs import (
    MemoryState,
    apply_fire_downward_blame,
    apply_fire_implicit_credit,
    calibration_buckets,
    compute_encompassing_paths,
    forgetting_curve_points,
    next_interval_days,
    optimize_fsrs_weights,
    retrievability,
    select_compressed_reviews,
    step_fsrs,
)


class AthenaEngine:
    """Deterministic pedagogical engine coordinating CoursePack, LearnerDB, and optional AI."""

    def __init__(
        self,
        course: CoursePack,
        db: LearnerDB,
        ai: Optional[OptionalAIAdapter] = None,
        webhook_url: str = "",
        allow_solvers: bool = True,
    ) -> None:
        self.course = course
        self.db = db
        self.ai = ai or OptionalAIAdapter({})
        self.webhook_url = webhook_url.strip()
        self.allow_solvers = allow_solvers
        self.db.sync_course(self.course)
        self._solver_cache: Dict[str, Callable[..., Dict[str, Any]]] = {}
        self.kp_encompassing = self._build_kp_encompassing_graph()
        # Ephemeral server-side exercise cache keyed by token so client never needs expected_value!
        self._active_instances: Dict[str, Dict[str, Any]] = {}
        self._seed_counter = 100

    def _build_kp_encompassing_graph(self) -> Dict[str, Dict[str, float]]:
        direct: Dict[str, List[Tuple[str, float]]] = {kp_id: [] for kp_id in self.course.kps_by_id}
        for topic in self.course.topics_by_id.values():
            # Intra-topic sequential dependency: later KPs encompass earlier KPs in the same topic.
            for idx in range(1, len(topic.kps)):
                curr_kp = topic.kps[idx].kp_id
                prev_kp = topic.kps[idx - 1].kp_id
                direct.setdefault(curr_kp, []).append((prev_kp, 0.85))
            # Inter-topic prerequisite encompassing edges.
            if topic.kps:
                for prereq_tid, weight in topic.prerequisites:
                    prereq_topic = self.course.topics_by_id.get(prereq_tid)
                    if not prereq_topic or not prereq_topic.kps or weight <= 0.0:
                        continue
                    top_prereq_kp = prereq_topic.kps[-1].kp_id
                    for kp in topic.kps:
                        direct.setdefault(kp.kp_id, []).append((top_prereq_kp, weight))
        return compute_encompassing_paths(direct, max_hops=3, min_weight=0.25)

    # ------------------------------------------------------------------
    # Speed Resolution & DAG Status
    # ------------------------------------------------------------------

    def effective_speed(self, settings: Optional[Mapping[str, Any]] = None) -> str:
        cfg = settings or self.db.get_settings()
        raw = str(cfg.get("learning_speed", "auto"))
        if raw != "auto":
            return raw
        return str(self.db.compute_auto_learning_rate(self.course.course_id)["auto_tier"])

    @staticmethod
    def _clean_topic_label(topic_id: str, title: str) -> str:
        cleaned = title.strip()
        if cleaned.startswith(topic_id):
            cleaned = cleaned[len(topic_id):].lstrip(" .:-—")
        return cleaned.replace("`", "")

    def topic_mastered(self, topic: Topic, states: Mapping[str, Mapping[str, Any]]) -> bool:
        if topic.status != "ready" or not topic.kps:
            return False
        return all(states.get(kp.kp_id, {}).get("status") == "mastered" for kp in topic.kps)

    def topic_unlocked(
        self,
        topic: Topic,
        states: Mapping[str, Mapping[str, Any]],
        unlock_policy: str,
    ) -> bool:
        if topic.status != "ready":
            return False
        if unlock_policy == "free_navigation" or topic.optional:
            return True
        for prereq_id, _ in topic.prerequisites:
            prereq = self.course.topics_by_id.get(prereq_id)
            if not prereq or prereq.optional:
                continue
            if not self.topic_mastered(prereq, states):
                return False
        return True

    def get_dag_overview(self, now: Optional[datetime] = None) -> Dict[str, Any]:
        ref = now or utc_now()
        settings = self.db.get_settings()
        states = self.db.get_all_kp_states(self.course.course_id)
        r_target = float(settings["desired_retention"])
        policy = str(settings["unlock_policy"])
        eff_speed = self.effective_speed(settings)

        modules_out = []
        due_kps: List[str] = []
        mastered_kps: List[str] = []
        frontier_topics: List[Dict[str, Any]] = []
        estimated_daily_reviews = 0.0

        for mod in self.course.modules:
            topics_out = []
            for topic in mod.topics:
                is_mastered = self.topic_mastered(topic, states)
                is_unlocked = self.topic_unlocked(topic, states, policy)
                unmet_prereqs = [
                    pid
                    for pid, _ in topic.prerequisites
                    if pid in self.course.topics_by_id
                    and not self.course.topics_by_id[pid].optional
                    and not self.topic_mastered(self.course.topics_by_id[pid], states)
                ]
                kp_summaries = []
                for kp in topic.kps:
                    st = states.get(kp.kp_id, {})
                    s = float(st.get("stability", 0.0))
                    d = float(st.get("difficulty", 5.0))
                    status = str(st.get("status", "new"))
                    known_cold = bool(st.get("known_cold", 0))
                    elapsed = self.db.effective_elapsed_days(st, ref)
                    r_now = retrievability(elapsed, s) if status == "mastered" and s > 0 else 0.0
                    interval = next_interval_days(s, r_target) if status == "mastered" and s > 0 else 0.0
                    is_due = status == "mastered" and not known_cold and r_now < r_target

                    if status == "mastered":
                        mastered_kps.append(kp.kp_id)
                        if not known_cold and interval > 0:
                            estimated_daily_reviews += min(1.0, 1.0 / max(1.0, interval))
                    if is_due:
                        due_kps.append(kp.kp_id)

                    kp_summaries.append(
                        {
                            "kp_id": kp.kp_id,
                            "index": kp.index,
                            "title": kp.title,
                            "status": status,
                            "mastery_points": int(st.get("mastery_points", 0)),
                            "stability": round(s, 2),
                            "difficulty": round(d, 2),
                            "retrievability": round(r_now, 4),
                            "next_interval_days": round(interval, 2),
                            "due": is_due,
                            "known_cold": known_cold,
                            "downshifted": bool(st.get("downshifted", 0)),
                            "lapses": int(st.get("lapses", 0)),
                            "reps": int(st.get("reps", 0)),
                            "last_explicit_seen_at": st.get("last_explicit_seen_at"),
                            "last_implicit_seen_at": st.get("last_implicit_seen_at"),
                            "needs_rewrite": bool(st.get("needs_rewrite", 0)),
                        }
                    )

                node_state = (
                    "planned" if topic.status != "ready"
                    else "mastered" if is_mastered
                    else "available" if is_unlocked
                    else "locked"
                )
                t_payload = {
                    "topic_id": topic.topic_id,
                    "slug": topic.slug,
                    "module_id": topic.module_id,
                    "title": topic.title,
                    "status": topic.status,
                    "node_state": node_state,
                    "xp": topic.xp,
                    "optional": topic.optional,
                    "summary": topic.summary,
                    "unmet_prerequisites": unmet_prereqs,
                    "prerequisites": [
                        {"topic_id": pid, "encompassing_weight": w} for pid, w in topic.prerequisites
                    ],
                    "kps": kp_summaries,
                }
                topics_out.append(t_payload)
                if node_state == "available" and not topic.optional:
                    frontier_topics.append(t_payload)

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

        compressed_reviews = select_compressed_reviews(
            due_kps=due_kps,
            mastered_kps=mastered_kps,
            encompassing_map=self.kp_encompassing,
            limit=8,
        )
        ephemerals = self.db.get_active_ephemeral_modules(self.course.course_id, ref)
        active_ephemerals = [e for e in ephemerals if e["stage"] in ("active_gate", "due_48h")]
        xp_info = self.db.get_xp_and_streak(self.course.course_id, ref)
        auto_lr = self.db.compute_auto_learning_rate(self.course.course_id)

        # Resolve single highest-priority plain-English "Next Item" recommendation.
        core_frontier = [t for t in frontier_topics if not t.get("optional")]
        next_frontier = core_frontier[0] if core_frontier else (frontier_topics[0] if frontier_topics else None)
        if active_ephemerals:
            eph0 = active_ephemerals[0]
            next_action: Dict[str, Any] = {
                "kind": "remedial",
                "ephemeral_id": eph0["id"],
                "kicker": "Targeted Skill Tune-Up",
                "headline": "Short targeted drill ready",
                "subtext": "Clears a recurring slip spotted across your recent exercise answers.",
                "button_label": f"Next Item: Quick Tune-Up on {eph0['title']}",
            }
        elif compressed_reviews:
            rev_kp_id = compressed_reviews[0]["kp_id"]
            rev_kp = self.course.kps_by_id.get(rev_kp_id)
            rev_topic = self.course.topics_by_id.get(rev_kp.topic_id) if rev_kp else None
            sec_title = (
                self._clean_topic_label(rev_topic.topic_id, rev_topic.title)
                if rev_topic
                else rev_kp_id
            )
            cnt = len(compressed_reviews)
            next_action = {
                "kind": "review",
                "topic_id": rev_topic.topic_id if rev_topic else "",
                "kp_id": rev_kp_id,
                "kicker": "Spaced Repetition Check",
                "headline": f"{cnt} quick review check{'s' if cnt != 1 else ''} ready",
                "subtext": "A brief refresher now locks in earlier lessons before adding new material.",
                "button_label": f"Next Item: Test Your Knowledge of {sec_title}",
            }
        elif next_frontier:
            clean_t = self._clean_topic_label(next_frontier["topic_id"], next_frontier["title"])
            next_action = {
                "kind": "lesson",
                "topic_id": next_frontier["topic_id"],
                "kicker": "Recommended Next Step",
                "headline": "Ready for your next lesson" if mastered_kps else "Ready for your first lesson",
                "subtext": f"{len(mastered_kps)} of {len(self.course.kps_by_id)} core concepts mastered · Caught up on reviews.",
                "button_label": f"Next Item: Lesson {next_frontier['topic_id']} on {clean_t}",
            }
        else:
            ready_core = [
                t for m in modules_out if not m["optional"] for t in m["topics"] if t["status"] == "ready"
            ]
            fallback_t = ready_core[-1] if ready_core else None
            clean_fb = (
                self._clean_topic_label(fallback_t["topic_id"], fallback_t["title"])
                if fallback_t
                else self.course.title
            )
            next_action = {
                "kind": "review",
                "topic_id": fallback_t["topic_id"] if fallback_t else "1.1",
                "kp_id": fallback_t["kps"][-1]["kp_id"] if (fallback_t and fallback_t["kps"]) else "",
                "kicker": "Course Milestone Reached",
                "headline": "All currently published lessons mastered",
                "subtext": f"{len(mastered_kps)} of {len(self.course.kps_by_id)} concepts mastered · Keep sharp with a synthesis check.",
                "button_label": f"Next Item: Test Your Knowledge of {clean_fb}",
            }

        return {
            "course": {
                "course_id": self.course.course_id,
                "title": self.course.title,
                "version": self.course.version,
                "license_content": self.course.license_content,
                "license_code": self.course.license_code,
                "trust_signals": {
                    **course_trust_signals(self.course),
                    "solvers_enabled": self.allow_solvers,
                },
            },
            "settings": settings,
            "effective_speed": eff_speed,
            "learning_rate": {
                "mode": str(settings.get("learning_speed", "auto")),
                "effective_tier": eff_speed,
                "actual_numeric": float(eff_speed.rstrip("x")),
                "suggested_rate": auto_lr["suggested_rate"],
                "auto_tier": auto_lr["auto_tier"],
                "velocity": auto_lr["velocity"],
                "history": self.db.get_learning_rate_history(self.course.course_id),
            },
            "next_action": next_action,
            "ai_active": self.ai.is_active(settings),
            "ai_active_provider": self.ai.active_provider_label(settings),
            "ai_providers": self.ai.configured_providers(),
            "stats": {
                **xp_info,
                "daily_xp_goal": int(settings["daily_xp_goal"]),
                "mastered_kps": len(mastered_kps),
                "total_ready_kps": len(self.course.kps_by_id),
                "raw_due_reviews": len(due_kps),
                "compressed_due_reviews": len(compressed_reviews),
                "estimated_daily_reviews": round(estimated_daily_reviews, 2),
                "rolling_accuracy": round(self.db.get_rolling_first_try_accuracy(self.course.course_id), 3),
            },
            "session_queue": {
                "ephemeral_remedials": active_ephemerals,
                "waiting_remedials": [e for e in ephemerals if e["stage"] == "waiting_48h"],
                "compressed_reviews": compressed_reviews,
                "frontier_topics": [
                    {"topic_id": t["topic_id"], "title": t["title"], "xp": t["xp"]}
                    for t in (core_frontier or frontier_topics)[:4]
                ],
            },
            "triage_queue": self.db.get_triage_queue(self.course.course_id),
            "modules": modules_out,
        }

    def estimate_workload_curve(self) -> List[Dict[str, float]]:
        """Compute expected steady-state daily review load across R_target values for the Nerd Panel."""
        states = self.db.get_all_kp_states(self.course.course_id)
        stabilities = [
            float(st["stability"])
            for st in states.values()
            if st.get("status") == "mastered" and not st.get("known_cold") and float(st["stability"]) > 0
        ]
        points = []
        for r_pct in range(76, 98, 3):
            r = r_pct / 100.0
            daily = sum(min(1.0, 1.0 / max(1.0, next_interval_days(s, r))) for s in stabilities)
            points.append({"desired_retention": r, "estimated_daily_reviews": round(daily, 2)})
        return points

    # ------------------------------------------------------------------
    # Topic & KP Lesson Payload (Supports 1x Stepwise & 2x/3x Unified Brief)
    # ------------------------------------------------------------------

    def get_topic_detail(self, topic_id: str, now: Optional[datetime] = None) -> Dict[str, Any]:
        topic = self.course.topics_by_id.get(topic_id)
        if not topic:
            raise KeyError(f"Unknown topic {topic_id!r}")
        ref = now or utc_now()
        settings = self.db.get_settings()
        eff_speed = self.effective_speed(settings)
        states = self.db.get_all_kp_states(self.course.course_id)
        base_gate = int(settings["mastery_gate_points"])

        # Determine active target KP under current Learning Speed.
        any_downshifted = any(bool(states.get(kp.kp_id, {}).get("downshifted", 0)) for kp in topic.kps)
        unmastered = [kp for kp in topic.kps if states.get(kp.kp_id, {}).get("status") != "mastered"]
        if not unmastered:
            target_kp_id = topic.kps[-1].kp_id if topic.kps else ""
            effective_gate = 1
            unified_brief = eff_speed in ("2x", "3x")
        elif eff_speed == "3x" and not any_downshifted:
            target_kp_id = topic.kps[-1].kp_id
            effective_gate = 1
            unified_brief = True
        elif eff_speed == "2x":
            target_kp_id = unmastered[0].kp_id
            effective_gate = min(2, base_gate)
            unified_brief = True
        else:
            target_kp_id = unmastered[0].kp_id
            effective_gate = base_gate
            unified_brief = False

        prereq_cards = []
        for pid, weight in topic.prerequisites:
            pt = self.course.topics_by_id.get(pid)
            if not pt:
                continue
            prereq_cards.append(
                {
                    "topic_id": pt.topic_id,
                    "title": pt.title,
                    "summary": pt.summary,
                    "encompassing_weight": weight,
                    "kps": [
                        {
                            "kp_id": pkp.kp_id,
                            "title": pkp.title,
                            "excerpt": pkp.blocks[0].markdown if pkp.blocks else "",
                        }
                        for pkp in pt.kps
                    ],
                }
            )

        kps_payload = []
        for kp in topic.kps:
            st = states.get(kp.kp_id, {})
            s = float(st.get("stability", 0.0))
            elapsed = self.db.effective_elapsed_days(st, ref)
            r_now = retrievability(elapsed, s) if st.get("status") == "mastered" and s > 0 else 0.0
            clarity_counts = self.db.get_block_clarity_counts(self.course.course_id, kp.kp_id)
            kps_payload.append(
                {
                    "kp_id": kp.kp_id,
                    "index": kp.index,
                    "title": kp.title,
                    "blocks": [
                        {
                            "block_id": b.block_id,
                            "kind": b.kind,
                            "title": b.title,
                            "markdown": b.markdown,
                            "show_offline": b.show_offline,
                            "widget_type": b.widget_type,
                            "widget_props": b.widget_props,
                            "clarity_count": clarity_counts.get(b.block_id, 0),
                        }
                        for b in kp.blocks
                    ],
                    "worked_example": (
                        {
                            "block_id": kp.worked_example.block_id,
                            "markdown": kp.worked_example.markdown,
                            "clarity_count": clarity_counts.get(kp.worked_example.block_id, 0),
                        }
                        if kp.worked_example
                        else None
                    ),
                    "state": {
                        "status": st.get("status", "new"),
                        "mastery_points": int(st.get("mastery_points", 0)),
                        "required_points": effective_gate,
                        "stability": round(s, 3),
                        "difficulty": round(float(st.get("difficulty", 5.0)), 3),
                        "retrievability": round(r_now, 4),
                        "reps": int(st.get("reps", 0)),
                        "lapses": int(st.get("lapses", 0)),
                        "known_cold": bool(st.get("known_cold", 0)),
                        "downshifted": bool(st.get("downshifted", 0)),
                        "last_explicit_seen_at": st.get("last_explicit_seen_at"),
                        "last_implicit_seen_at": st.get("last_implicit_seen_at"),
                        "forgetting_curve": forgetting_curve_points(s, horizon_days=max(14.0, s * 2.2)),
                        "fire_ledger": self.db.get_fire_ledger_for_kp(self.course.course_id, kp.kp_id),
                    },
                }
            )

        return {
            "topic_id": topic.topic_id,
            "title": topic.title,
            "status": topic.status,
            "summary": topic.summary,
            "xp": topic.xp,
            "optional": topic.optional,
            "effective_speed": eff_speed,
            "unified_brief": unified_brief,
            "any_downshifted": any_downshifted,
            "target_kp_id": target_kp_id,
            "effective_gate_points": effective_gate,
            "prerequisite_cards": prereq_cards,
            "kps": kps_payload,
        }

    # ------------------------------------------------------------------
    # Exercise Serving (Normal, 3x Synthesis, Test-Out, Ephemeral Remedial)
    # ------------------------------------------------------------------

    def next_exercise(
        self,
        *,
        kp_id: Optional[str] = None,
        ephemeral_id: Optional[int] = None,
        mode: str = "study",  # "study" | "test_out" | "remedial"
    ) -> Dict[str, Any]:
        settings = self.db.get_settings()
        eff_speed = self.effective_speed(settings)
        self._seed_counter += 1
        seed = random.SystemRandom().randint(1, 999_999) ^ self._seed_counter

        if ephemeral_id is not None:
            active_mods = {m["id"]: m for m in self.db.get_active_ephemeral_modules(self.course.course_id)}
            eph = active_mods.get(ephemeral_id)
            if not eph:
                raise KeyError(f"Ephemeral module {ephemeral_id} is not active")
            imp_kps = [k for k in eph["implicated_kps"] if k in self.course.kps_by_id]
            if not imp_kps:
                imp_kps = list(self.course.kps_by_id.keys())[:1]
            # Interleave across implicated KPs based on current mastery_points.
            chosen_kp_id = imp_kps[int(eph["mastery_points"]) % len(imp_kps)]
            kp = self.course.kps_by_id[chosen_kp_id]
            auto_specs = [ex for ex in kp.exercises if ex.get("type") in ("parametric", "scenario")]
            spec = random.SystemRandom().choice(auto_specs or kp.exercises)
            inst = instantiate_exercise(
                self.course, spec, seed=seed, solver_cache=self._solver_cache, allow_solvers=self.allow_solvers
            )
            return self._register_public_instance(kp, inst, mode="remedial", ephemeral_id=ephemeral_id)

        if not kp_id or kp_id not in self.course.kps_by_id:
            raise KeyError(f"Unknown Knowledge Point {kp_id!r}")
        kp = self.course.kps_by_id[kp_id]
        st = self.db.get_kp_state(self.course.course_id, kp.kp_id) or {}
        stability = float(st.get("stability", 0.0))

        candidates = list(kp.exercises)
        if mode == "test_out" or eff_speed in ("2x", "3x"):
            non_novice = [e for e in candidates if e.get("difficulty_tier", "competent") != "novice"]
            if non_novice:
                candidates = non_novice

        # Prefer parametric/scenario until KP reaches high stability, unless user is at expert S >= 14d.
        if stability < 14.0 and mode != "expert_synthesis":
            non_fr = [e for e in candidates if e.get("type") in ("parametric", "scenario")]
            if non_fr:
                candidates = non_fr

        spec = candidates[seed % len(candidates)]
        inst = instantiate_exercise(
            self.course, spec, seed=seed, solver_cache=self._solver_cache, allow_solvers=self.allow_solvers
        )
        return self._register_public_instance(kp, inst, mode=mode, ephemeral_id=None)

    def _register_public_instance(
        self,
        kp: KnowledgePoint,
        inst: Dict[str, Any],
        *,
        mode: str,
        ephemeral_id: Optional[int],
    ) -> Dict[str, Any]:
        token = f"tok_{inst['exercise_id']}_{inst['seed']}_{random.SystemRandom().randint(1000, 9999)}"
        stored = dict(inst)
        stored["kp_id"] = kp.kp_id
        stored["mode"] = mode
        stored["ephemeral_id"] = ephemeral_id
        self._active_instances[token] = stored
        # Keep memory bounded.
        if len(self._active_instances) > 512:
            oldest = next(iter(self._active_instances))
            self._active_instances.pop(oldest, None)

        public: Dict[str, Any] = {
            "attempt_token": token,
            "kp_id": kp.kp_id,
            "kp_title": kp.title,
            "topic_id": kp.topic_id,
            "exercise_id": inst["exercise_id"],
            "type": inst["type"],
            "difficulty_tier": inst.get("difficulty_tier", "competent"),
            "mode": mode,
            "ephemeral_id": ephemeral_id,
            "prompt": inst["prompt"],
        }
        if inst["type"] == "parametric":
            public["unit"] = inst.get("unit", "")
            public["abs_tol"] = inst.get("abs_tol", 0.01)
        elif inst["type"] == "scenario":
            public["options"] = inst["options"]
        elif inst["type"] == "free_response":
            # Rubric and model_answer are included so offline mode can reveal checklist after response typing!
            public["rubric"] = inst["rubric"]
            public["model_answer"] = inst["model_answer"]
        return public

    # ------------------------------------------------------------------
    # Grading, FSRS + FIRe Updates, 3x Leapfrogging & Remediation
    # ------------------------------------------------------------------

    def submit_attempt(self, payload: Mapping[str, Any], now: Optional[datetime] = None) -> Dict[str, Any]:
        ref = now or utc_now()
        ts_iso = ref.isoformat()
        token = str(payload.get("attempt_token", ""))
        inst = self._active_instances.get(token)
        if not inst:
            raise KeyError("Exercise session token expired or unknown; request a fresh problem.")

        settings = self.db.get_settings()
        eff_speed = self.effective_speed(settings)
        assisted = bool(payload.get("assisted", False))
        solve_ms = max(0, int(payload.get("solve_ms", 0)))

        # Optional AI auto-rubric grading for free_response if requested and enabled.
        ai_rubric_result: Optional[Dict[str, Any]] = None
        submission = dict(payload)
        if (
            inst["type"] == "free_response"
            and payload.get("use_ai_grader")
            and self.ai.is_active(settings)
            and "checked_rubric_ids" not in payload
        ):
            ai_rubric_result = self.ai.evaluate_free_response(
                self.course,
                inst,
                str(payload.get("written_answer", "")),
                settings,
            )
            if ai_rubric_result.get("available"):
                submission["checked_rubric_ids"] = ai_rubric_result["matched_ids"]

        graded = grade_instance(self.course, inst, submission)
        if graded.get("invalid_format"):
            return graded
        if ai_rubric_result and ai_rubric_result.get("available"):
            graded["ai_graded"] = True
            graded["ai_commentary"] = ai_rubric_result.get("commentary", "")
            graded["matched_rubric_ids"] = ai_rubric_result.get("matched_ids", [])

        # Remove single-use token once validly graded.
        self._active_instances.pop(token, None)

        # Branch 1: Ephemeral Remedial Module Attempt
        if inst.get("ephemeral_id") is not None:
            return self._handle_ephemeral_attempt(int(inst["ephemeral_id"]), inst, graded, settings, ts_iso)

        kp_id = str(inst["kp_id"])
        kp = self.course.kps_by_id[kp_id]
        topic = self.course.topics_by_id[kp.topic_id]
        row = self.db.get_kp_state(self.course.course_id, kp_id) or {}
        mem_before = self.db.row_to_memory(row)
        elapsed = self.db.effective_elapsed_days(row, ref)
        pred_r = retrievability(elapsed, mem_before.stability) if mem_before.stability > 0 else 0.0

        # Map correctness + assistance + self-rating to FSRS grade (1..4).
        explicit_grade = payload.get("self_grade")
        if not graded["correct"]:
            grade = 1
        elif inst["type"] == "free_response" and "suggested_fsrs_grade" in graded:
            grade = 2 if assisted else int(graded["suggested_fsrs_grade"])
        elif assisted:
            grade = 2
        elif explicit_grade in (2, 3, 4):
            grade = int(explicit_grade)
        else:
            fast_solve = 0 < solve_ms <= 25_000 and eff_speed in ("2x", "3x")
            grade = 4 if (inst.get("mode") == "test_out" or fast_solve) else 3

        speed_s0_boost = 2.6 if eff_speed == "3x" else (1.7 if eff_speed == "2x" else 1.0)
        s0_scale = float(settings["initial_stability_scale"]) * speed_s0_boost
        weights = settings.get("fsrs_weights", [])
        mem_after = step_fsrs(
            mem_before,
            grade=grade,
            elapsed_days=elapsed,
            weights=weights,
            initial_stability_scale=s0_scale,
        )

        # Mastery gate calculation
        any_downshifted = any(
            bool((self.db.get_kp_state(self.course.course_id, k.kp_id) or {}).get("downshifted", 0))
            for k in topic.kps
        )
        base_gate = int(settings["mastery_gate_points"])
        gate_target = (
            1 if (inst.get("mode") == "test_out" or (eff_speed == "3x" and not any_downshifted))
            else (min(2, base_gate) if eff_speed == "2x" else base_gate)
        )

        prev_status = str(row.get("status", "new"))
        prev_pts = int(row.get("mastery_points", 0))
        if graded["correct"] and not assisted:
            gain = 2 if (grade == 4 and prev_status != "mastered") else 1
            new_pts = prev_pts + gain
        elif graded["correct"] and assisted:
            new_pts = prev_pts  # Assisted solve preserves progress without advancing gate.
        else:
            new_pts = max(0, prev_pts - 1)

        newly_mastered = prev_status != "mastered" and (new_pts >= gate_target or inst.get("mode") == "test_out")
        new_status = "mastered" if (prev_status == "mastered" or newly_mastered) else "learning"

        first_attempts = int(row.get("first_try_attempts", 0)) + 1
        first_passes = int(row.get("first_try_passes", 0)) + (1 if (graded["correct"] and not assisted) else 0)
        needs_rewrite = bool(row.get("needs_rewrite", 0))
        rewrite_reason = str(row.get("rewrite_reason", ""))
        if mem_after.lapses >= 3:
            needs_rewrite = True
            rewrite_reason = f"Chronic lapses ({mem_after.lapses})"
        elif first_attempts >= 4 and (first_passes / first_attempts) < 0.50:
            needs_rewrite = True
            rewrite_reason = f"Low first-try pass rate ({first_passes}/{first_attempts})"

        was_triage_before = bool(row.get("needs_rewrite", 0))

        self.db.save_kp_state(
            self.course.course_id,
            kp_id,
            {
                "status": new_status,
                "mastery_points": new_pts,
                "stability": mem_after.stability,
                "difficulty": mem_after.difficulty,
                "reps": mem_after.reps,
                "lapses": mem_after.lapses,
                "explicit_stability_anchor": mem_after.explicit_stability_anchor,
                "last_explicit_seen_at": ts_iso,
                "first_try_passes": first_passes,
                "first_try_attempts": first_attempts,
                "assisted_solves": int(row.get("assisted_solves", 0)) + (1 if assisted else 0),
                "last_solve_ms": solve_ms,
                "needs_rewrite": 1 if needs_rewrite else 0,
                "rewrite_reason": rewrite_reason,
            },
        )

        xp_awarded = (5 if newly_mastered else 2) if graded["correct"] else 1
        self.db.log_review(
            course_id=self.course.course_id,
            kp_id=kp_id,
            exercise_id=inst["exercise_id"],
            review_kind=inst.get("mode", "study"),
            grade=grade,
            predicted_r=pred_r,
            elapsed_days=elapsed,
            stability_before=mem_before.stability,
            stability_after=mem_after.stability,
            difficulty_after=mem_after.difficulty,
            solve_ms=solve_ms,
            xp_awarded=xp_awarded,
            assisted=assisted,
            now_iso=ts_iso,
        )

        # Log post-attempt suggested auto rate vs actual applied rate for Nerd Panel trajectory.
        post_lr = self.db.compute_auto_learning_rate(self.course.course_id)
        applied_numeric = 1.0 if any_downshifted else float(eff_speed.rstrip("x"))
        self.db.log_learning_rate_point(
            course_id=self.course.course_id,
            kp_id=kp_id,
            suggested_rate=post_lr["suggested_rate"],
            actual_rate=applied_numeric,
            velocity=post_lr["velocity"],
            mode=str(settings.get("learning_speed", "auto")),
            now_iso=ts_iso,
        )

        leapfrogged_kps: List[str] = []
        downshifted_now = False
        fire_updates: List[Dict[str, Any]] = []
        intervention: Optional[Dict[str, Any]] = None

        # 3x Speed Intra-Topic Leapfrogging vs Graceful Downshift!
        if (
            (eff_speed == "3x" and not any_downshifted and kp == topic.kps[-1])
            or inst.get("mode") == "test_out"
        ):
            if graded["correct"] and not assisted:
                for sub_kp in topic.kps:
                    if sub_kp.kp_id == kp_id:
                        continue
                    sub_row = self.db.get_kp_state(self.course.course_id, sub_kp.kp_id) or {}
                    if sub_row.get("status") != "mastered":
                        sub_mem = step_fsrs(
                            self.db.row_to_memory(sub_row),
                            grade=3,
                            elapsed_days=0.0,
                            weights=weights,
                            initial_stability_scale=s0_scale * 0.9,
                        )
                        self.db.save_kp_state(
                            self.course.course_id,
                            sub_kp.kp_id,
                            {
                                "status": "mastered",
                                "mastery_points": gate_target,
                                "stability": sub_mem.stability,
                                "difficulty": sub_mem.difficulty,
                                "reps": sub_mem.reps,
                                "explicit_stability_anchor": sub_mem.explicit_stability_anchor,
                                "last_implicit_seen_at": ts_iso,
                            },
                        )
                        self.db.log_fire_event(
                            self.course.course_id, kp_id, sub_kp.kp_id, "leapfrog_3x", 0.85, sub_mem.stability, ts_iso
                        )
                        leapfrogged_kps.append(sub_kp.kp_id)
            elif not graded["correct"] and eff_speed == "3x" and len(topic.kps) > 1:
                for sub_kp in topic.kps:
                    sub_row = self.db.get_kp_state(self.course.course_id, sub_kp.kp_id) or {}
                    if sub_row.get("status") != "mastered":
                        self.db.save_kp_state(self.course.course_id, sub_kp.kp_id, {"downshifted": 1})
                downshifted_now = True

        # Upward FIRe Implicit Stability Credit on clean recall/mastery
        if graded["correct"] and grade >= 3:
            for anc_kp_id, weight in self.kp_encompassing.get(kp_id, {}).items():
                anc_row = self.db.get_kp_state(self.course.course_id, anc_kp_id)
                if not anc_row or anc_row.get("status") != "mastered":
                    continue
                anc_elapsed = self.db.effective_elapsed_days(anc_row, ref)
                updated_anc, delta_s = apply_fire_implicit_credit(
                    self.db.row_to_memory(anc_row),
                    encompassing_weight=weight,
                    elapsed_days=anc_elapsed,
                    desired_retention=float(settings["desired_retention"]),
                    fire_multiplier=float(settings["fire_multiplier"]),
                    weights=weights,
                )
                if delta_s > 0.01:
                    self.db.save_kp_state(
                        self.course.course_id,
                        anc_kp_id,
                        {
                            "stability": updated_anc.stability,
                            "last_implicit_seen_at": ts_iso,
                        },
                    )
                    self.db.log_fire_event(
                        self.course.course_id, kp_id, anc_kp_id, "credit", weight, delta_s, ts_iso
                    )
                    fire_updates.append(
                        {"kp_id": anc_kp_id, "weight": weight, "delta_stability": round(delta_s, 3)}
                    )

        # Error Recording, Downward Blame & Longitudinal Ephemeral Remediation
        if not graded["correct"]:
            misc_id = str(graded.get("misconception", ""))
            implicated = list(graded.get("implicated_kps", []))
            user_str = str(
                payload.get("answer")
                if inst["type"] == "parametric"
                else payload.get("selected_index", payload.get("written_answer", ""))
            )
            exp_str = str(
                graded.get("expected_value")
                if inst["type"] == "parametric"
                else graded.get("expected_index", "rubric")
            )
            recent = self.db.record_attempt_error(
                course_id=self.course.course_id,
                kp_id=kp_id,
                exercise_id=inst["exercise_id"],
                misconception=misc_id,
                error_category="misconception_trap" if misc_id else "execution_miss",
                implicated_kps=implicated,
                prompt_excerpt=inst["prompt"],
                user_answer=user_str,
                expected_answer=exp_str,
                feedback=str(graded.get("feedback", "")),
            )
            intervention = self._evaluate_error_cluster(kp_id, misc_id, implicated, recent, settings, ts_iso)

        # Optional outbound webhooks on high-signal milestones
        if needs_rewrite and not was_triage_before:
            self._emit_webhook("kp.needs_rewrite", {"course_id": self.course.course_id, "kp_id": kp_id, "reason": rewrite_reason})
        if newly_mastered or leapfrogged_kps:
            states_after = self.db.get_all_kp_states(self.course.course_id)
            mod = next((m for m in self.course.modules if m.module_id == topic.module_id), None)
            if mod and all(self.topic_mastered(t, states_after) for t in mod.topics if t.status == "ready"):
                self._emit_webhook("module.mastered", {"course_id": self.course.course_id, "module_id": mod.module_id, "title": mod.title})

        return {
            **graded,
            "kp_id": kp_id,
            "fsrs_grade": grade,
            "xp_awarded": xp_awarded,
            "newly_mastered": newly_mastered,
            "leapfrogged_kps": leapfrogged_kps,
            "downshifted_now": downshifted_now,
            "fire_updates": fire_updates,
            "intervention": intervention,
            "kp_state": {
                "status": new_status,
                "mastery_points": new_pts,
                "required_points": gate_target,
                "stability": round(mem_after.stability, 3),
                "difficulty": round(mem_after.difficulty, 3),
                "reps": mem_after.reps,
                "lapses": mem_after.lapses,
            },
        }

    def _evaluate_error_cluster(
        self,
        source_kp_id: str,
        misconception_id: str,
        implicated_kps: Sequence[str],
        recent_errors: Sequence[Mapping[str, Any]],
        settings: Mapping[str, Any],
        ts_iso: str,
    ) -> Optional[Dict[str, Any]]:
        if not misconception_id or len(recent_errors) < 3:
            return None
        valid_imp = [k for k in implicated_kps if k in self.course.kps_by_id]
        misc_meta = self.course.misconceptions.get(misconception_id, {})
        title = str(misc_meta.get("title", misconception_id.replace("_", " ").title()))
        contrast_rule = str(misc_meta.get("contrast_rule", "Compare the governing conventions carefully."))

        # Route A: Single upstream prerequisite KP decay -> re-anchor directly.
        distinct_topics = {e["kp_id"] for e in recent_errors}
        if len(valid_imp) == 1 and valid_imp[0] != source_kp_id and len(distinct_topics) == 1:
            target = valid_imp[0]
            t_row = self.db.get_kp_state(self.course.course_id, target)
            if t_row and t_row.get("status") == "mastered":
                penalized = apply_fire_downward_blame(self.db.row_to_memory(t_row), 0.75)
                delta = penalized.stability - float(t_row["stability"])
                self.db.save_kp_state(
                    self.course.course_id,
                    target,
                    {"stability": penalized.stability, "difficulty": penalized.difficulty},
                )
                self.db.log_fire_event(self.course.course_id, source_kp_id, target, "blame", 0.75, delta, ts_iso)
            return {
                "type": "reanchor_kp",
                "misconception": misconception_id,
                "title": title,
                "target_kp_id": target,
                "message": f"Recurring pattern ({len(recent_errors)}x): {title}. Re-anchor {target} before advancing.",
            }

        # Route B: Cross-concept boundary bug -> spawn self-dissolving Ephemeral Remedial Module!
        drill_kps = list(dict.fromkeys(valid_imp + [source_kp_id]))[:3]
        narrative = self.ai.draft_remedial_narrative(self.course, title, contrast_rule, recent_errors, settings)
        eph = self.db.create_ephemeral_module(
            course_id=self.course.course_id,
            misconception=misconception_id,
            title=f"Remedial Drill: {title}",
            contrast_rule=contrast_rule,
            implicated_kps=drill_kps,
            recent_errors=recent_errors,
            ai_narrative=narrative,
            required_points=3,
        )
        return {
            "type": "ephemeral_module",
            "misconception": misconception_id,
            "ephemeral_module": eph,
            "message": f"Detected {len(recent_errors)} occurrences of '{title}'. Created a focused contrastive drill.",
        }

    def _handle_ephemeral_attempt(
        self,
        ephemeral_id: int,
        inst: Mapping[str, Any],
        graded: Dict[str, Any],
        settings: Mapping[str, Any],
        ts_iso: str,
    ) -> Dict[str, Any]:
        active = {m["id"]: m for m in self.db.get_active_ephemeral_modules(self.course.course_id)}
        eph = active.get(ephemeral_id)
        if not eph:
            return {**graded, "ephemeral_status": "inactive"}

        stage = eph["stage"]
        pts = int(eph["mastery_points"])
        req = int(eph["required_points"])

        if stage == "due_48h":
            if graded["correct"]:
                updated = self.db.update_ephemeral_module(
                    ephemeral_id, {"stage": "completed", "completed_at": ts_iso}
                )
                # Credit FSRS stability back onto implicated canonical KPs upon 48h confirmation!
                for imp_kp in eph["implicated_kps"]:
                    row = self.db.get_kp_state(self.course.course_id, imp_kp)
                    if row and row.get("status") == "mastered":
                        mem_up, delta = apply_fire_implicit_credit(
                            self.db.row_to_memory(row),
                            encompassing_weight=0.75,
                            elapsed_days=2.0,
                            desired_retention=float(settings["desired_retention"]),
                            fire_multiplier=float(settings["fire_multiplier"]),
                            weights=settings.get("fsrs_weights", []),
                        )
                        self.db.save_kp_state(
                            self.course.course_id,
                            imp_kp,
                            {"stability": mem_up.stability, "last_implicit_seen_at": ts_iso},
                        )
                return {**graded, "ephemeral_module": updated, "ephemeral_archived": True, "xp_awarded": 4}
            updated = self.db.update_ephemeral_module(
                ephemeral_id, {"stage": "active_gate", "mastery_points": max(0, req - 2)}
            )
            return {**graded, "ephemeral_module": updated, "ephemeral_archived": False, "xp_awarded": 1}

        new_pts = (pts + 1) if graded["correct"] else max(0, pts - 1)
        if new_pts >= req:
            updated = self.db.update_ephemeral_module(
                ephemeral_id, {"mastery_points": new_pts, "stage": "waiting_48h", "gate_cleared_at": ts_iso}
            )
        else:
            updated = self.db.update_ephemeral_module(ephemeral_id, {"mastery_points": new_pts})
        return {**graded, "ephemeral_module": updated, "ephemeral_archived": False, "xp_awarded": 2 if graded["correct"] else 1}

    # ------------------------------------------------------------------
    # Known-Cold Pin, Clarity Drawer, Optimizer & Connector Summary
    # ------------------------------------------------------------------

    def mark_known_cold(self, kp_id: str, pinned: bool = True) -> Dict[str, Any]:
        if kp_id not in self.course.kps_by_id:
            raise KeyError(f"Unknown KP {kp_id!r}")
        row = self.db.get_kp_state(self.course.course_id, kp_id) or {}
        if pinned:
            s_new = max(180.0, float(row.get("stability", 0.0)))
            self.db.save_kp_state(
                self.course.course_id,
                kp_id,
                {
                    "status": "mastered",
                    "known_cold": 1,
                    "stability": s_new,
                    "explicit_stability_anchor": s_new,
                    "reps": max(1, int(row.get("reps", 0))),
                    "last_explicit_seen_at": iso_now(),
                },
            )
        else:
            self.db.save_kp_state(self.course.course_id, kp_id, {"known_cold": 0})
        return self.db.get_kp_state(self.course.course_id, kp_id) or {}

    def handle_clarity_request(
        self,
        *,
        kp_id: str,
        block_id: str,
        intent: str,
        unclear_flag: bool = False,
        selected_text: str = "",
        question: str = "",
        active_exercise: bool = False,
    ) -> Dict[str, Any]:
        kp = self.course.kps_by_id.get(kp_id)
        if not kp:
            raise KeyError(f"Unknown KP {kp_id!r}")
        all_blocks = list(kp.blocks) + ([kp.worked_example] if kp.worked_example else [])
        block = next((b for b in all_blocks if b.block_id == block_id), all_blocks[0])
        clean_sel = str(selected_text or "").strip()[:300]

        settings = self.db.get_settings()
        states = self.db.get_all_kp_states(self.course.course_id)
        mastered_titles = [
            f"{k}: {self.course.kps_by_id[k].title}"
            for k, st in states.items()
            if st.get("status") == "mastered" and k in self.course.kps_by_id
        ]

        ai_resp = {"available": False, "answer": ""}
        if intent not in ("inspect", "flag_unclear") and self.ai.is_active(settings):
            ai_resp = self.ai.explain_block(
                self.course,
                kp,
                block,
                intent,
                question,
                mastered_titles,
                active_exercise,
                settings,
                selected_text=clean_sel,
            )

        blk_cnt, kp_cnt, why_cnt = self.db.record_clarity_event(
            self.course.course_id,
            kp_id,
            block.block_id,
            intent,
            unclear_flag=unclear_flag,
            selected_text=clean_sel,
            question_text=question,
            ai_answer=ai_resp.get("answer", ""),
        )

        # Trigger curriculum rewrite triage when unclear flags or repeated 'Why?' highlights reach threshold!
        row = states.get(kp_id, {})
        was_flagged = bool(row.get("needs_rewrite", 0))
        if blk_cnt >= 3 or kp_cnt >= 5 or why_cnt >= 3:
            reason = (
                f"Repeated 'Why?' highlights on {block.block_id} ({why_cnt}x) — preempt motivation in prose"
                if why_cnt >= 3 and blk_cnt < 3
                else f"Clarity threshold exceeded on {block.block_id} ({blk_cnt} flags)"
            )
            self.db.save_kp_state(self.course.course_id, kp_id, {"needs_rewrite": 1, "rewrite_reason": reason})
            if not was_flagged:
                self._emit_webhook("kp.needs_rewrite", {"course_id": self.course.course_id, "kp_id": kp_id, "reason": reason})

        search_q = question.strip() or clean_sel or kp.title
        offline_refs = self.db.search_references(self.course.course_id, search_q, limit=4)
        offline_deep_dives = [
            {"block_id": b.block_id, "title": b.title, "markdown": b.markdown}
            for b in kp.blocks
            if b.kind == "deep_dive" and b.show_offline
        ]

        return {
            "kp_id": kp_id,
            "block_id": block.block_id,
            "selected_text": clean_sel,
            "block_unclear_count": blk_cnt,
            "kp_unclear_count": kp_cnt,
            "block_why_count": why_cnt,
            "offline_deep_dives": offline_deep_dives,
            "offline_references": offline_refs,
            "ai": ai_resp,
        }

    def run_fsrs_optimizer(self) -> Dict[str, Any]:
        settings = self.db.get_settings()
        histories, calib_pairs = self.db.get_review_histories_for_optimizer(self.course.course_id)
        result = optimize_fsrs_weights(histories, base_weights=settings["fsrs_weights"])
        if result["updated"]:
            self.db.update_settings({"fsrs_weights": result["weights"]})
        result["calibration"] = calibration_buckets(calib_pairs)
        return result

    def get_connector_summary(self) -> Dict[str, Any]:
        """Compact `< 1 KB` read-only status payload for external dashboards / assistants."""
        overview = self.get_dag_overview()
        stats = overview["stats"]
        queue = overview["session_queue"]
        return {
            "active_course": overview["course"]["course_id"],
            "course_title": overview["course"]["title"],
            "streak_days": stats["streak_days"],
            "xp_today": stats["xp_today"],
            "xp_goal": stats["daily_xp_goal"],
            "mastered_kps": stats["mastered_kps"],
            "total_ready_kps": stats["total_ready_kps"],
            "due_reviews": stats["compressed_due_reviews"],
            "active_remedials": len(queue["ephemeral_remedials"]),
            "next_topics": [t["title"] for t in queue["frontier_topics"][:2]],
            "flagged_rewrite_kps": [t["kp_id"] for t in overview["triage_queue"]],
        }

    def _emit_webhook(self, event_type: str, data: Mapping[str, Any]) -> None:
        if not self.webhook_url:
            return
        body = json.dumps({"event": event_type, "timestamp": iso_now(), "data": dict(data)}).encode("utf-8")
        try:
            req = urllib.request.Request(
                self.webhook_url,
                data=body,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            urllib.request.urlopen(req, timeout=3).close()
        except Exception:
            pass
