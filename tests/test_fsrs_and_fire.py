"""Unit tests for FSRS-5 equations, FIRe credit/blame propagation, set-cover compression, and weight optimizer."""

import unittest

from athena.fsrs import (
    DEFAULT_FSRS5_WEIGHTS,
    MemoryState,
    apply_fire_downward_blame,
    apply_fire_implicit_credit,
    compute_encompassing_paths,
    next_interval_days,
    optimize_fsrs_weights,
    retrievability,
    select_compressed_reviews,
    step_fsrs,
)


class TestFSRSAndFIRe(unittest.TestCase):
    def test_fsrs_retrievability_and_interval_identity(self):
        # By definition of Stability S in FSRS-5, R(t=S, S) == 0.90 and I(S, 0.90) == S.
        self.assertAlmostEqual(retrievability(10.0, 10.0), 0.90, places=6)
        self.assertAlmostEqual(next_interval_days(12.5, 0.90), 12.5, places=6)
        # Lower desired retention stretches intervals nonlinearly.
        self.assertGreater(next_interval_days(10.0, 0.84), next_interval_days(10.0, 0.90) * 1.5)

    def test_fsrs_lifecycle_recall_and_lapse(self):
        s0 = step_fsrs(MemoryState(), grade=3)
        self.assertEqual(s0.reps, 1)
        self.assertAlmostEqual(s0.stability, DEFAULT_FSRS5_WEIGHTS[2], places=4)

        s1 = step_fsrs(s0, grade=3, elapsed_days=s0.stability)
        self.assertGreater(s1.stability, s0.stability * 2.0)

        lapsed = step_fsrs(s1, grade=1, elapsed_days=s1.stability)
        self.assertEqual(lapsed.lapses, 1)
        self.assertLess(lapsed.stability, s1.stability)
        self.assertGreater(lapsed.difficulty, s1.difficulty)

    def test_fire_paths_credit_cap_and_compression(self):
        edges = {
            "4.3.kp1": [("2.1.kp3", 0.80)],
            "2.1.kp3": [("1.3.kp2", 0.75)],
            "1.3.kp2": [],
        }
        paths = compute_encompassing_paths(edges)
        self.assertAlmostEqual(paths["4.3.kp1"]["2.1.kp3"], 0.80)
        self.assertAlmostEqual(paths["4.3.kp1"]["1.3.kp2"], 0.60)

        anc = step_fsrs(MemoryState(), grade=3)
        boosted, delta = apply_fire_implicit_credit(anc, encompassing_weight=0.80, elapsed_days=2.5)
        self.assertGreater(delta, 0.1)
        self.assertGreater(boosted.stability, anc.stability)

        # Repeated implicit credits cap at 2.5x the last explicit stability anchor.
        cur = anc
        for _ in range(25):
            cur, _ = apply_fire_implicit_credit(cur, encompassing_weight=0.90, elapsed_days=10.0)
        self.assertLessEqual(cur.stability, anc.explicit_stability_anchor * 2.5 + 1e-6)

        blamed = apply_fire_downward_blame(cur, encompassing_weight=0.80)
        self.assertLess(blamed.stability, cur.stability)

        # Set-cover picks 4.3.kp1 to compress due reviews across all three KPs.
        compressed = select_compressed_reviews(
            due_kps=["1.3.kp2", "2.1.kp3", "4.3.kp1"],
            mastered_kps=["1.3.kp2", "2.1.kp3", "4.3.kp1"],
            encompassing_map=paths,
        )
        self.assertEqual(len(compressed), 1)
        self.assertEqual(compressed[0]["kp_id"], "4.3.kp1")
        self.assertEqual(set(compressed[0]["covers"]), {"4.3.kp1", "2.1.kp3", "1.3.kp2"})

    def test_offline_weight_optimizer_reduces_or_preserves_loss(self):
        # Synthetic high-retention learner history across 15 KPs.
        histories = [[(0.0, 3), (4.0, 4), (18.0, 3), (45.0, 4)] for _ in range(15)]
        res = optimize_fsrs_weights(histories, iterations=8)
        self.assertEqual(res["observations"], 45)
        self.assertLessEqual(res["final_loss"], res["initial_loss"])
        self.assertEqual(len(res["weights"]), 19)


if __name__ == "__main__":
    unittest.main()
