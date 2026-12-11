"""Tests for Zero-LLM offline mastery, 1x/2x/3x Learning Speed leapfrogging/downshift, and ephemeral remediation."""

from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from athena.ai import OptionalAIAdapter
from athena.course import load_course
from athena.db import LearnerDB, utc_now
from athena.engine import AthenaEngine

REPO_ROOT = Path(__file__).resolve().parents[1]
RATES_DIR = REPO_ROOT / "courses" / "interest-rate-markets"


class TestEngineAndRemediation(unittest.TestCase):
    def setUp(self):
        self._tmp = TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.course = load_course(RATES_DIR)
        self.db = LearnerDB(Path(self._tmp.name) / "learner.db")
        self.addCleanup(self.db.close)
        # Explicitly zero API keys -> offline deterministic mode.
        self.engine = AthenaEngine(course=self.course, db=self.db, ai=OptionalAIAdapter({}))

    def _solve_cleanly(self, pub_ex, now=None):
        stored = self.engine._active_instances[pub_ex["attempt_token"]]
        if pub_ex["type"] == "parametric":
            body = {"attempt_token": pub_ex["attempt_token"], "answer": str(stored["expected_value"]), "solve_ms": 12000}
        elif pub_ex["type"] == "scenario":
            body = {"attempt_token": pub_ex["attempt_token"], "selected_index": stored["expected_index"], "solve_ms": 9000}
        else:
            all_ids = [r["id"] for r in pub_ex["rubric"]]
            body = {
                "attempt_token": pub_ex["attempt_token"],
                "written_answer": "Detailed institutional cashflow synthesis response.",
                "checked_rubric_ids": all_ids,
                "solve_ms": 20000,
            }
        return self.engine.submit_attempt(body, now=now)

    def _miss_cleanly(self, pub_ex, now=None):
        if pub_ex["type"] == "parametric":
            body = {"attempt_token": pub_ex["attempt_token"], "answer": "-999"}
        elif pub_ex["type"] == "scenario":
            stored = self.engine._active_instances[pub_ex["attempt_token"]]
            wrong_idx = (int(stored["expected_index"]) + 1) % len(pub_ex["options"])
            body = {"attempt_token": pub_ex["attempt_token"], "selected_index": wrong_idx}
        else:
            body = {"attempt_token": pub_ex["attempt_token"], "written_answer": "Unsure.", "checked_rubric_ids": []}
        return self.engine.submit_attempt(body, now=now)

    def test_3x_speed_synthesis_leapfrogs_sub_kps_and_unlocks_dependents(self):
        self.assertFalse(self.engine.get_dag_overview()["ai_active"])
        self.db.update_settings({"learning_speed": "3x"})

        detail = self.engine.get_topic_detail("1.1")
        self.assertTrue(detail["unified_brief"])
        self.assertEqual(detail["target_kp_id"], "1.1.kp3")

        ex = self.engine.next_exercise(kp_id="1.1.kp3")
        res = self._solve_cleanly(ex)
        self.assertTrue(res["correct"])
        self.assertTrue(res["newly_mastered"])
        self.assertEqual(set(res["leapfrogged_kps"]), {"1.1.kp1", "1.1.kp2"})

        # Topic 1.2 had prerequisite 1.1 and must now be unlocked!
        ov = self.engine.get_dag_overview()
        mod1 = next(m for m in ov["modules"] if m["module_id"] == "01-foundations")
        t12 = next(t for t in mod1["topics"] if t["topic_id"] == "1.2")
        self.assertEqual(t12["node_state"], "available")

    def test_3x_speed_miss_gracefully_downshifts_to_kp1(self):
        self.db.update_settings({"learning_speed": "3x"})
        ex = self.engine.next_exercise(kp_id="1.1.kp3")
        res = self._miss_cleanly(ex)
        self.assertFalse(res["correct"])
        self.assertTrue(res["downshifted_now"])

        detail = self.engine.get_topic_detail("1.1")
        self.assertTrue(detail["any_downshifted"])
        self.assertEqual(detail["target_kp_id"], "1.1.kp1")

    def test_cross_topic_trap_spawns_ephemeral_remedial_and_dissolves_after_48h(self):
        # Hit 'clean_vs_dirty_principal' trap 3 times across 1.3.kp2 and 2.1.kp1.
        t0 = utc_now()
        last_res = None
        for kp_id in ("1.3.kp2", "2.1.kp1", "2.1.kp1"):
            pub = self.engine.next_exercise(kp_id=kp_id)
            stored = self.engine._active_instances[pub["attempt_token"]]
            clean_trap = next(t for t in stored["traps"] if t["misconception"] == "clean_vs_dirty_principal")
            last_res = self.engine.submit_attempt(
                {"attempt_token": pub["attempt_token"], "answer": str(clean_trap["value"])},
                now=t0,
            )

        self.assertIsNotNone(last_res["intervention"])
        self.assertEqual(last_res["intervention"]["type"], "ephemeral_module")
        eph_id = last_res["intervention"]["ephemeral_module"]["id"]

        # Pass 3 interleaved contrastive drills to clear initial gate -> waiting_48h.
        for _ in range(3):
            rem_ex = self.engine.next_exercise(ephemeral_id=eph_id, mode="remedial")
            rem_res = self._solve_cleanly(rem_ex, now=t0)
            self.assertTrue(rem_res["correct"])
        self.assertEqual(rem_res["ephemeral_module"]["stage"], "waiting_48h")

        # Advance clock 49 hours -> transitions to due_48h, then 1 confirmation pass archives it!
        t_confirm = t0 + timedelta(hours=49)
        due_mods = self.db.get_active_ephemeral_modules(self.course.course_id, now=t_confirm)
        self.assertEqual(due_mods[0]["stage"], "due_48h")

        conf_ex = self.engine.next_exercise(ephemeral_id=eph_id, mode="remedial")
        conf_res = self._solve_cleanly(conf_ex, now=t_confirm)
        self.assertTrue(conf_res["ephemeral_archived"])
        self.assertEqual(self.db.get_active_ephemeral_modules(self.course.course_id, now=t_confirm), [])

    def test_offline_clarity_fts5_and_rewrite_triage_flag(self):
        for i in range(3):
            resp = self.engine.handle_clarity_request(
                kp_id="1.4.kp1",
                block_id="1.4.kp1.exp-32nds",
                intent="flag_unclear",
                unclear_flag=True,
                question="32nds ticks",
            )
        self.assertEqual(resp["block_unclear_count"], 3)
        self.assertTrue(len(resp["offline_references"]) >= 1)
        triage = self.db.get_triage_queue(self.course.course_id)
        self.assertTrue(any(item["kp_id"] == "1.4.kp1" for item in triage))

    def test_highlight_to_ask_why_offline_fts5_and_triage_preemption_telemetry(self):
        for _ in range(3):
            resp = self.engine.handle_clarity_request(
                kp_id="1.1.kp2",
                block_id="1.1.kp2.exp-why-day-counts",
                intent="why",
                selected_text="ACT/360 money markets",
                question="",
            )
        self.assertEqual(resp["block_why_count"], 3)
        self.assertEqual(resp["selected_text"], "ACT/360 money markets")
        self.assertTrue(len(resp["offline_references"]) >= 1)

        triage = self.db.get_triage_queue(self.course.course_id)
        kp112 = next((item for item in triage if item["kp_id"] == "1.1.kp2"), None)
        self.assertIsNotNone(kp112)
        self.assertIn("ACT/360 money markets", kp112["why_highlights"])

    def test_auto_learning_rate_ratchet_trajectory_and_next_item_cta(self):
        ov0 = self.engine.get_dag_overview()
        # Default mode is auto-adjust, starting calmly at 1x scaffolding.
        self.assertEqual(ov0["settings"]["learning_speed"], "auto")
        self.assertEqual(ov0["effective_speed"], "1x")
        # Next Item points to core Lesson 1.1 (never optional sidecar H1).
        self.assertEqual(ov0["next_action"]["kind"], "lesson")
        self.assertEqual(ov0["next_action"]["topic_id"], "1.1")
        self.assertIn("Next Item: Lesson 1.1 on", ov0["next_action"]["button_label"])

        # Consecutive brisk, unassisted clean solves ratchet suggested rate & auto tier 1x -> 2x -> 3x.
        for _ in range(6):
            ex = self.engine.next_exercise(kp_id="1.1.kp1")
            self._solve_cleanly(ex)

        ov_fast = self.engine.get_dag_overview()
        self.assertEqual(ov_fast["learning_rate"]["auto_tier"], "3x")
        self.assertGreaterEqual(ov_fast["learning_rate"]["suggested_rate"], 2.55)
        self.assertGreaterEqual(len(ov_fast["learning_rate"]["history"]), 7)

        # Two consecutive misses ratchet auto tier back down cleanly.
        for _ in range(2):
            ex = self.engine.next_exercise(kp_id="1.1.kp1")
            self._miss_cleanly(ex)
        ov_down = self.engine.get_dag_overview()
        self.assertEqual(ov_down["learning_rate"]["auto_tier"], "1x")
        self.assertLess(ov_down["learning_rate"]["suggested_rate"], 1.55)

        # When a mastered KP decays past its interval, Next Item switches to "Test Your Knowledge of ...".
        future = utc_now() + timedelta(days=90)
        ov_due = self.engine.get_dag_overview(now=future)
        self.assertEqual(ov_due["next_action"]["kind"], "review")
        self.assertIn("Next Item: Test Your Knowledge of", ov_due["next_action"]["button_label"])


if __name__ == "__main__":
    unittest.main()
