"""Tests for the safe AST expression engine, solver sandbox auditor, and Interest Rate Markets course pack."""

from pathlib import Path
import unittest

from athena.course import course_trust_signals, grade_instance, instantiate_exercise, lint_course, load_course
from athena.expr import UnsafeExpressionError, audit_solver_source, eval_expr

REPO_ROOT = Path(__file__).resolve().parents[1]
RATES_DIR = REPO_ROOT / "courses" / "interest-rate-markets"
CRYPTO_DIR = REPO_ROOT / "courses" / "intro-to-cryptography"


class TestCourseAndExpressions(unittest.TestCase):
    def test_safe_expression_blocks_sandbox_escapes(self):
        self.assertAlmostEqual(eval_expr("round(ticks_to_decimal(101, 16, 4), 6)", {}), 101.515625)
        for bad in (
            "__import__('os')",
            "(1).__class__",
            "open('/etc/passwd')",
            "[x for x in (1, 2)]",
            "2 ** 5000",
            "_secret",
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(UnsafeExpressionError):
                    eval_expr(bad, {"_secret": 1})

    def test_solver_ast_auditor_rejects_impure_python(self):
        self.assertEqual(audit_solver_source("import math\ndef f(r, c):\n    return {'expected_value': math.sqrt(4)}\n"), [])
        for bad_src in (
            "import os\n",
            "from pathlib import Path\n",
            "def f(r, c):\n    return open('x')\n",
            "def f(r, c):\n    return c.__class__\n",
        ):
            with self.subTest(bad_src=bad_src.strip()):
                self.assertTrue(len(audit_solver_source(bad_src)) > 0)

    def test_interest_rate_markets_lints_cleanly_across_50_seeds(self):
        errors = lint_course(RATES_DIR, fuzz_seeds=50)
        self.assertEqual(errors, [], f"Course linter failed: {errors}")

        course = load_course(RATES_DIR)
        self.assertEqual(len(course.modules), 10)
        self.assertEqual(len(course.topics_by_id), 38)
        ready = [t for t in course.topics_by_id.values() if t.status == "ready"]
        planned = [t for t in course.topics_by_id.values() if t.status == "planned"]
        self.assertEqual(len(ready), 11)
        self.assertEqual(len(planned), 27)
        self.assertEqual(len(course.kps_by_id), 34)

    def test_deterministic_grading_and_trap_detection(self):
        course = load_course(RATES_DIR)
        # 1.4.kp1.ex1: 32nds conversion + decimal trap
        spec = course.kps_by_id["1.4.kp1"].exercises[0]
        inst = instantiate_exercise(course, spec, seed=7)
        ok = grade_instance(course, inst, {"answer": str(inst["expected_value"])})
        self.assertTrue(ok["correct"])

        trap_val = inst["traps"][0]["value"]
        missed = grade_instance(course, inst, {"answer": str(trap_val)})
        self.assertFalse(missed["correct"])
        self.assertEqual(missed["misconception"], "decimal_vs_32nds_quote")
        self.assertIn("1.4.kp1", missed["implicated_kps"])

    def test_trust_signals_and_disallow_solvers_policy(self):
        course = load_course(RATES_DIR)
        signals = course_trust_signals(course)
        self.assertTrue(signals["has_executable_solvers"])
        self.assertIn("solvers/bond_math.py", signals["solver_files"])
        self.assertTrue(signals["has_custom_ai_prompts"])

        # Declarative exercises still work when allow_solvers=False, while Python solvers are blocked.
        decl_spec = course.kps_by_id["1.1.kp1"].exercises[0]
        inst = instantiate_exercise(course, decl_spec, seed=1, allow_solvers=False)
        self.assertEqual(inst["type"], "parametric")

        solver_spec = course.kps_by_id["1.3.kp2"].exercises[0]
        with self.assertRaises(UnsafeExpressionError):
            instantiate_exercise(course, solver_spec, seed=1, allow_solvers=False)

    def test_intro_to_cryptography_lints_and_exposes_all_seven_widgets(self):
        errors = lint_course(CRYPTO_DIR, fuzz_seeds=50)
        self.assertEqual(errors, [], f"Cryptography course linter failed: {errors}")

        course = load_course(CRYPTO_DIR)
        self.assertEqual(len(course.modules), 8)
        self.assertEqual(len(course.topics_by_id), 23)
        ready = [t for t in course.topics_by_id.values() if t.status == "ready"]
        planned = [t for t in course.topics_by_id.values() if t.status == "planned"]
        self.assertEqual(len(ready), 10)
        self.assertEqual(len(planned), 13)
        self.assertEqual(len(course.kps_by_id), 29)

        widget_types = {
            blk.widget_type
            for kp in course.kps_by_id.values()
            for blk in kp.blocks
            if blk.kind == "widget"
        }
        self.assertEqual(
            widget_types,
            {
                "caesar-frequency",
                "xor-two-time-pad",
                "avalanche-feistel",
                "ecb-vs-ctr",
                "hash-merkle",
                "dh-clock",
                "rsa-workbench",
            },
        )


if __name__ == "__main__":
    unittest.main()
