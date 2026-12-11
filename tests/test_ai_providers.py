"""Tests for multi-provider LLM adapter (OpenAI GPT-5, Anthropic Messages API, Gemini, failover) & env loader."""

import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import urllib.error

from athena.ai import OptionalAIAdapter
from athena.cli import load_env_file
from athena.course import load_course

REPO_ROOT = Path(__file__).resolve().parents[1]
RATES_DIR = REPO_ROOT / "courses" / "interest-rate-markets"


class _FakeHTTPResponse:
    def __init__(self, payload: dict) -> None:
        self._raw = json.dumps(payload).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class TestAIProvidersAndEnvLoader(unittest.TestCase):
    def setUp(self) -> None:
        self.course = load_course(RATES_DIR)
        self.kp = self.course.kps_by_id["1.1.kp1"]
        self.block = self.kp.blocks[0]

    def test_load_env_file_parses_comments_exports_and_quotes(self) -> None:
        with TemporaryDirectory() as tmp:
            p = Path(tmp) / "app.env"
            p.write_text(
                "# comment line\n"
                "ATHENA_AI_ENABLED=auto\n"
                "export OPENAI_API_KEY='sk-proj-test123'\n"
                'ANTHROPIC_API_KEY="sk-ant-test456"\n'
                "GEMINI_API_KEY=\n",
                encoding="utf-8",
            )
            parsed = load_env_file(p)
            self.assertEqual(parsed["ATHENA_AI_ENABLED"], "auto")
            self.assertEqual(parsed["OPENAI_API_KEY"], "sk-proj-test123")
            self.assertEqual(parsed["ANTHROPIC_API_KEY"], "sk-ant-test456")
            self.assertEqual(parsed["GEMINI_API_KEY"], "")

    def test_openai_gpt5_uses_max_completion_tokens_without_deprecated_temperature(self) -> None:
        captured = []

        def fake_urlopen(req, timeout=20):
            captured.append((req.full_url, dict(req.header_items()), json.loads(req.data.decode("utf-8"))))
            return _FakeHTTPResponse({"choices": [{"message": {"content": "Discount factor intuition."}}]})

        ai = OptionalAIAdapter({"OPENAI_API_KEY": "sk-proj-unit-test"}, urlopen_fn=fake_urlopen)
        self.assertEqual([p["name"] for p in ai.configured_providers()], ["openai"])
        out = ai.explain_block(
            self.course, self.kp, self.block, "intuition", "Why?", [], False, {"ai_assist_enabled": True}
        )
        self.assertTrue(out["available"])
        self.assertEqual(out["answer"], "Discount factor intuition.")
        url, headers, body = captured[0]
        self.assertEqual(url, "https://api.openai.com/v1/chat/completions")
        self.assertEqual(headers["Authorization"], "Bearer sk-proj-unit-test")
        self.assertEqual(body["model"], "gpt-5-mini")
        self.assertIn("max_completion_tokens", body)
        self.assertNotIn("max_tokens", body)
        self.assertNotIn("temperature", body)

    def test_anthropic_messages_api_filters_thinking_blocks_and_auto_detects_sk_ant(self) -> None:
        captured = []

        def fake_urlopen(req, timeout=20):
            captured.append((req.full_url, {k.lower(): v for k, v in req.header_items()}, json.loads(req.data.decode("utf-8"))))
            return _FakeHTTPResponse(
                {
                    "content": [
                        {"type": "thinking", "thinking": "Internal reasoning should not leak into JSON rubric."},
                        {"type": "text", "text": '{"matched_ids": ["r1"], "commentary": "Clean desk logic."}'},
                    ]
                }
            )

        ai = OptionalAIAdapter({"ATHENA_LLM_API_KEY": "sk-ant-unit-test"}, urlopen_fn=fake_urlopen)
        self.assertEqual([p["name"] for p in ai.configured_providers()], ["anthropic"])

        graded = ai.evaluate_free_response(
            self.course,
            {
                "prompt": "Explain discount factor monotonicity.",
                "model_answer": "Positive forward rates imply P(0,T) decreases with T.",
                "rubric": [{"id": "r1", "points": 1, "criterion": "Positive forward rates"}],
            },
            "Because positive forward rates cause discount factors to decline with maturity.",
            {"ai_assist_enabled": True},
        )
        self.assertTrue(graded["available"])
        self.assertEqual(graded["matched_ids"], ["r1"])
        url, headers, body = captured[0]
        self.assertEqual(url, "https://api.anthropic.com/v1/messages")
        self.assertEqual(headers["x-api-key"], "sk-ant-unit-test")
        self.assertEqual(headers["anthropic-version"], "2023-06-01")
        self.assertNotIn("temperature", body)

    def test_gemini_uses_header_key_and_multi_provider_failover_works(self) -> None:
        calls = []

        def fake_urlopen(req, timeout=20):
            calls.append((req.full_url, {k.lower(): v for k, v in req.header_items()}))
            if "api.openai.com" in req.full_url:
                raise urllib.error.HTTPError(req.full_url, 429, "Quota exceeded", {}, io.BytesIO(b"rate limit"))
            return _FakeHTTPResponse({"candidates": [{"content": {"parts": [{"text": "Failover succeeded."}]}}]})

        ai = OptionalAIAdapter(
            {
                "OPENAI_API_KEY": "sk-proj-primary",
                "GEMINI_API_KEY": "AIzaSyUnitTestKey",
            },
            urlopen_fn=fake_urlopen,
        )
        self.assertEqual([p["name"] for p in ai.configured_providers()], ["openai", "gemini"])

        out = ai.explain_block(
            self.course,
            self.kp,
            self.block,
            "intuition",
            "Explain",
            [],
            False,
            {"ai_assist_enabled": True, "ai_provider": "auto"},
        )
        self.assertTrue(out["available"])
        self.assertEqual(out["answer"], "Failover succeeded.")
        self.assertEqual(len(calls), 2)
        gemini_url, gemini_headers = calls[1]
        self.assertNotIn("key=", gemini_url)
        self.assertEqual(gemini_headers["x-goog-api-key"], "AIzaSyUnitTestKey")

    def test_highlight_selection_defaults_to_first_principles_why_prompt(self):
        captured = {}

        def fake_urlopen(req, timeout=20):
            import json as _json

            captured["body"] = _json.loads(req.data.decode("utf-8"))
            return _FakeHTTPResponse({"choices": [{"message": {"content": "Because no-arbitrage enforces one price per date."}}]})

        ai = OptionalAIAdapter({"OPENAI_API_KEY": "sk-proj-why"}, urlopen_fn=fake_urlopen)
        out = ai.explain_block(
            self.course,
            self.kp,
            self.block,
            intent="custom",
            question="",
            mastered_prereq_titles=[],
            active_exercise=False,
            settings={"ai_assist_enabled": True},
            selected_text="zero-coupon discount factor P(0, T)",
        )
        self.assertTrue(out["available"])
        msgs = captured["body"]["messages"]
        self.assertIn("FOCUS ON 'WHY'", msgs[0]["content"])
        self.assertIn('Highlighted Excerpt: "zero-coupon discount factor P(0, T)"', msgs[1]["content"])
        self.assertIn("Requested Mode: why", msgs[1]["content"])


if __name__ == "__main__":
    unittest.main()
