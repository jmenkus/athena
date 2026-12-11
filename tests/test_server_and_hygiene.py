"""HTTP security tests (fail-closed auth, CSRF), connector summary test, and repo brand/PII hygiene check."""

import http.client
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import threading
import unittest

from athena.server import AthenaApp, create_server

REPO_ROOT = Path(__file__).resolve().parents[1]
RATES_DIR = REPO_ROOT / "courses" / "interest-rate-markets"


class TestServerAndHygiene(unittest.TestCase):
    def _boot(self, env):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        app = AthenaApp(course_dir=RATES_DIR, data_dir=Path(tmp.name), env=env)
        httpd = create_server(app, host="127.0.0.1", port=0)
        thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        self.addCleanup(app.close)
        self.addCleanup(httpd.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(httpd.shutdown)
        return app, httpd.server_port

    def _req(self, port, path, method="GET", headers=None, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            payload = json.dumps(body).encode("utf-8") if isinstance(body, dict) else body
            hdrs = dict(headers or {})
            if payload is not None:
                hdrs.setdefault("Content-Type", "application/json")
            conn.request(method, path, body=payload, headers=hdrs)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8")
            if (resp.getheader("Content-Type") or "").startswith("application/json"):
                return resp.status, json.loads(raw)
            return resp.status, raw
        finally:
            conn.close()

    def test_trusted_header_auth_fails_closed_and_enforces_csrf(self):
        # Missing allowed user -> 503 fail-closed
        _, p_unconf = self._boot({"ATHENA_AUTH_MODE": "trusted_header", "ATHENA_ALLOWED_USER": ""})
        self.assertEqual(self._req(p_unconf, "/")[0], 503)
        self.assertEqual(self._req(p_unconf, "/api/v1/summary")[0], 503)

        # Configured user -> rejects missing/wrong header with 403, accepts matching user
        _, port = self._boot(
            {
                "ATHENA_AUTH_MODE": "trusted_header",
                "ATHENA_AUTH_HEADER": "X-Proxy-Login",
                "ATHENA_ALLOWED_USER": "learner@example.test",
                "ATHENA_PUBLIC_ORIGIN": "https://learn.example.test",
            }
        )
        self.assertEqual(self._req(port, "/")[0], 403)
        self.assertEqual(self._req(port, "/", headers={"X-Proxy-Login": "intruder@example.test"})[0], 403)

        auth_hdr = {"X-Proxy-Login": "LEARNER@example.test"}
        code, html = self._req(port, "/", headers=auth_hdr)
        self.assertEqual(code, 200)
        self.assertIn('data-theme="academy"', html)

        code, boot = self._req(port, "/api/bootstrap", headers=auth_hdr)
        self.assertEqual(code, 200)
        csrf = boot["csrf_token"]

        # POST without CSRF or with cross-site header fails with 403
        self.assertEqual(self._req(port, "/api/settings", "POST", headers=auth_hdr, body={"learning_speed": "2x"})[0], 403)
        bad_origin = {**auth_hdr, "X-Athena-CSRF": csrf, "Origin": "https://evil.example"}
        self.assertEqual(self._req(port, "/api/settings", "POST", headers=bad_origin, body={"learning_speed": "2x"})[0], 403)

        good_hdrs = {**auth_hdr, "X-Athena-CSRF": csrf, "Origin": "https://learn.example.test", "Sec-Fetch-Site": "same-origin"}
        code, updated = self._req(port, "/api/settings", "POST", headers=good_hdrs, body={"learning_speed": "2x"})
        self.assertEqual(code, 200)
        self.assertEqual(updated["settings"]["learning_speed"], "2x")

        # Read-only connector summary endpoint stays compact (< 1 KB)
        code, summary = self._req(port, "/api/v1/summary", headers=auth_hdr)
        self.assertEqual(code, 200)
        self.assertLess(len(json.dumps(summary)), 1024)
        self.assertEqual(summary["active_course"], "interest-rate-markets")

        # Multi-course discovery & live course switching (/api/course/select)
        course_ids = {c["course_id"] for c in boot["available_courses"]}
        self.assertIn("interest-rate-markets", course_ids)
        self.assertIn("intro-to-cryptography", course_ids)
        code, switched = self._req(
            port,
            "/api/course/select",
            "POST",
            headers=good_hdrs,
            body={"course_id": "intro-to-cryptography"},
        )
        self.assertEqual(code, 200)
        self.assertEqual(switched["overview"]["course"]["course_id"], "intro-to-cryptography")
        self.assertEqual(switched["overview"]["stats"]["total_ready_kps"], 29)

    def test_repository_zero_commercial_brand_namedrops_and_zero_pii(self):
        # Build patterns via concatenation so this test file itself stays brand-free as plain words.
        forbidden_patterns = [
            re.compile(r"\bduo" + r"lingo\b", re.IGNORECASE),
            re.compile(r"\bmath\s+" + r"academy\b", re.IGNORECASE),
            re.compile(r"\bbloom" + r"berg\b", re.IGNORECASE),
            re.compile(r"\btele" + r"rate\b", re.IGNORECASE),
            re.compile(r"\bberkshire\s+" + r"hathaway\b", re.IGNORECASE),
            re.compile(r"\btail" + r"scale\b", re.IGNORECASE),
            re.compile(r"\bmen" + r"korp\b", re.IGNORECASE),
            re.compile(r"MacBook" + r"Pro", re.IGNORECASE),
            re.compile(r"\.ts\." + r"net\b", re.IGNORECASE),
            re.compile(r"@" + r"gmail\.com\b", re.IGNORECASE),
        ]

        checked_files = 0
        violations = []
        for path in REPO_ROOT.rglob("*"):
            if not path.is_file():
                continue
            rel = path.relative_to(REPO_ROOT)
            if any(part.startswith(".git") or part == "__pycache__" for part in rel.parts):
                continue
            if path.suffix in (".pyc", ".db", ".png", ".woff2"):
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            checked_files += 1
            for pat in forbidden_patterns:
                match = pat.search(text)
                if match:
                    violations.append(f"{rel}: matched forbidden term {match.group(0)!r}")

        self.assertGreater(checked_files, 35)
        self.assertEqual(violations, [], "Brand / PII hygiene check failed:\n" + "\n".join(violations))


if __name__ == "__main__":
    unittest.main()
