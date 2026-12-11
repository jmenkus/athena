"""Stdlib HTTP server for Athena with fail-closed auth modes, CSRF guard, and JSON REST API."""

from __future__ import annotations

from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
from typing import Any, Dict, Mapping, Optional, Tuple
from urllib.parse import parse_qs, urlsplit

from .ai import OptionalAIAdapter
from .course import load_course
from .db import LearnerDB
from .engine import AthenaEngine
from .fsrs import calibration_buckets

STATIC_DIR = Path(__file__).resolve().parent / "static"
MAX_BODY_BYTES = 128 * 1024

STATIC_ASSETS: Dict[str, Tuple[str, str]] = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
    "/math.js": ("math.js", "application/javascript; charset=utf-8"),
    "/widgets.js": ("widgets.js", "application/javascript; charset=utf-8"),
    "/local-engine.js": ("local-engine.js", "application/javascript; charset=utf-8"),
    "/app.js": ("app.js", "application/javascript; charset=utf-8"),
}


class AthenaApp:
    """Application container holding multi-course engine registry, auth config, and CSRF secret."""

    def __init__(
        self,
        course_dir: Path,
        data_dir: Path,
        *,
        env: Optional[Mapping[str, str]] = None,
    ) -> None:
        cfg = env if env is not None else os.environ
        self.auth_mode = (cfg.get("ATHENA_AUTH_MODE") or "none").strip().lower()
        self.auth_header = (cfg.get("ATHENA_AUTH_HEADER") or "X-Forwarded-User").strip()
        self.allowed_user = (cfg.get("ATHENA_ALLOWED_USER") or "").strip()
        self.auth_token = (cfg.get("ATHENA_AUTH_TOKEN") or "").strip()
        self.public_origin = (cfg.get("ATHENA_PUBLIC_ORIGIN") or "").strip().rstrip("/")
        self.csrf_token = secrets.token_urlsafe(32)

        self.db = LearnerDB(data_dir / "learner.db")
        self.ai = OptionalAIAdapter(cfg)
        webhook_url = (cfg.get("ATHENA_WEBHOOK_URL") or "").strip()
        raw_solvers = (cfg.get("ATHENA_ALLOW_SOLVERS") or "true").strip().lower()
        allow_solvers = raw_solvers not in ("0", "false", "no", "off")

        # Discover primary course_dir plus any sibling course packs under `courses/*/`.
        candidate_dirs = [course_dir.resolve()]
        parent = course_dir.resolve().parent
        if parent.name == "courses" and parent.is_dir():
            for child in sorted(parent.iterdir()):
                if child.is_dir() and (child / "course.toml").is_file() and child.resolve() != course_dir.resolve():
                    candidate_dirs.append(child.resolve())

        self.engines: Dict[str, AthenaEngine] = {}
        primary_id = ""
        for idx, cdir in enumerate(candidate_dirs):
            course = load_course(cdir)
            eng = AthenaEngine(
                course=course,
                db=self.db,
                ai=self.ai,
                webhook_url=webhook_url,
                allow_solvers=allow_solvers,
            )
            self.engines[course.course_id] = eng
            if idx == 0:
                primary_id = course.course_id

        saved_cid = str(self.db.get_settings().get("active_course_id") or "").strip()
        self.active_course_id = saved_cid if saved_cid in self.engines else primary_id

    @property
    def engine(self) -> AthenaEngine:
        return self.engines[self.active_course_id]

    def available_courses(self) -> list[Dict[str, str]]:
        return [
            {
                "course_id": eng.course.course_id,
                "title": eng.course.title,
                "version": eng.course.version,
            }
            for eng in self.engines.values()
        ]

    def select_course(self, course_id: str) -> AthenaEngine:
        cid = course_id.strip()
        if cid not in self.engines:
            raise KeyError(f"Unknown course {cid!r}")
        self.active_course_id = cid
        self.db.update_settings({"active_course_id": cid})
        return self.engines[cid]

    def close(self) -> None:
        self.db.close()

    def authenticate(self, headers: Mapping[str, str]) -> Tuple[int, str]:
        """Verify request auth according to `auth_mode`. Returns `(200, username)` or `(403|503, '')`."""
        if self.auth_mode == "none":
            return HTTPStatus.OK, "local"

        if self.auth_mode == "trusted_header":
            if not self.allowed_user:
                return HTTPStatus.SERVICE_UNAVAILABLE, ""
            supplied = (headers.get(self.auth_header) or "").strip()
            if not supplied or supplied.lower() != self.allowed_user.lower():
                return HTTPStatus.FORBIDDEN, ""
            return HTTPStatus.OK, supplied.lower()

        if self.auth_mode == "bearer":
            if not self.auth_token:
                return HTTPStatus.SERVICE_UNAVAILABLE, ""
            raw_auth = (headers.get("Authorization") or "").strip()
            prefix = "Bearer "
            if not raw_auth.startswith(prefix):
                return HTTPStatus.FORBIDDEN, ""
            token = raw_auth[len(prefix):].strip()
            if not token or not secrets.compare_digest(token, self.auth_token):
                return HTTPStatus.FORBIDDEN, ""
            return HTTPStatus.OK, "authenticated"

        return HTTPStatus.SERVICE_UNAVAILABLE, ""

    def verify_csrf(self, headers: Mapping[str, str]) -> bool:
        token = (headers.get("X-Athena-CSRF") or "").strip()
        if not token or not secrets.compare_digest(token, self.csrf_token):
            return False
        fetch_site = (headers.get("Sec-Fetch-Site") or "").strip().lower()
        if fetch_site and fetch_site not in ("same-origin", "none"):
            return False
        origin = (headers.get("Origin") or "").strip().rstrip("/")
        if origin and self.public_origin and origin != self.public_origin:
            return False
        return True


def create_server(app: AthenaApp, host: str = "127.0.0.1", port: int = 8444) -> ThreadingHTTPServer:
    class Handler(BaseHTTPRequestHandler):
        server_version = "Athena/0.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            # Suppress noisy request logs during tests and normal local operation.
            return

        def _send_json(self, status: int, payload: Any) -> None:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(body)

        def _send_bytes(self, status: int, content_type: str, data: bytes) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(data)

        def _read_json_body(self) -> Tuple[Optional[Dict[str, Any]], Optional[int]]:
            length_raw = self.headers.get("Content-Length", "0")
            try:
                length = int(length_raw)
            except ValueError:
                return None, HTTPStatus.BAD_REQUEST
            if length < 0 or length > MAX_BODY_BYTES:
                return None, HTTPStatus.REQUEST_ENTITY_TOO_LARGE
            raw = self.rfile.read(length) if length > 0 else b"{}"
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except ValueError:
                return None, HTTPStatus.BAD_REQUEST
            if not isinstance(parsed, dict):
                return None, HTTPStatus.BAD_REQUEST
            return parsed, None

        def _gate(self) -> Optional[str]:
            code, user = app.authenticate(self.headers)
            if code != HTTPStatus.OK:
                msg = "Authentication unconfigured." if code == HTTPStatus.SERVICE_UNAVAILABLE else "Forbidden."
                self._send_json(code, {"error": msg})
                return None
            return user

        def do_OPTIONS(self) -> None:
            if self._gate() is None:
                return
            self._send_json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "Method not allowed."})

        def do_GET(self) -> None:
            user = self._gate()
            if user is None:
                return

            parsed = urlsplit(self.path)
            path = parsed.path
            query = parse_qs(parsed.query)

            if path in STATIC_ASSETS:
                filename, mime = STATIC_ASSETS[path]
                asset = STATIC_DIR / filename
                if not asset.is_file():
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Missing static asset."})
                    return
                self._send_bytes(HTTPStatus.OK, mime, asset.read_bytes())
                return

            if path == "/api/v1/summary":
                self._send_json(HTTPStatus.OK, app.engine.get_connector_summary())
                return

            if path == "/api/bootstrap":
                _, calib_pairs = app.db.get_review_histories_for_optimizer(app.engine.course.course_id)
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "user": user,
                        "csrf_token": app.csrf_token,
                        "available_courses": app.available_courses(),
                        "overview": app.engine.get_dag_overview(),
                        "workload_curve": app.engine.estimate_workload_curve(),
                        "calibration": calibration_buckets(calib_pairs),
                    },
                )
                return

            if path == "/api/topic":
                tid = (query.get("id") or [""])[0].strip()
                if not tid:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing topic id."})
                    return
                try:
                    detail = app.engine.get_topic_detail(tid)
                except KeyError:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Topic not found."})
                    return
                self._send_json(HTTPStatus.OK, detail)
                return

            if path == "/api/references/search":
                q = (query.get("q") or [""])[0].strip()
                results = app.db.search_references(app.engine.course.course_id, q, limit=6)
                self._send_json(HTTPStatus.OK, {"results": results})
                return

            if path == "/api/telemetry/export":
                self._send_json(HTTPStatus.OK, app.db.export_telemetry(app.engine.course.course_id))
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."})

        def do_POST(self) -> None:
            user = self._gate()
            if user is None:
                return
            if not app.verify_csrf(self.headers):
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Invalid CSRF token."})
                return

            body, err_code = self._read_json_body()
            if err_code is not None or body is None:
                self._send_json(err_code or HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON body."})
                return

            path = urlsplit(self.path).path

            try:
                if path == "/api/course/select":
                    cid = str(body.get("course_id", "")).strip()
                    eng = app.select_course(cid)
                    _, calib_pairs = app.db.get_review_histories_for_optimizer(eng.course.course_id)
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "available_courses": app.available_courses(),
                            "overview": eng.get_dag_overview(),
                            "workload_curve": eng.estimate_workload_curve(),
                            "calibration": calibration_buckets(calib_pairs),
                        },
                    )
                    return

                if path == "/api/settings":
                    updated = app.db.update_settings(body)
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "settings": updated,
                            "overview": app.engine.get_dag_overview(),
                            "workload_curve": app.engine.estimate_workload_curve(),
                        },
                    )
                    return

                if path == "/api/exercise/next":
                    eph_raw = body.get("ephemeral_id")
                    eph_id = int(eph_raw) if eph_raw is not None else None
                    kp_id = str(body.get("kp_id", "")).strip() or None
                    mode = str(body.get("mode", "study"))
                    ex = app.engine.next_exercise(kp_id=kp_id, ephemeral_id=eph_id, mode=mode)
                    self._send_json(HTTPStatus.OK, ex)
                    return

                if path == "/api/exercise/submit":
                    result = app.engine.submit_attempt(body)
                    self._send_json(HTTPStatus.OK, result)
                    return

                if path == "/api/kp/known-cold":
                    kp_id = str(body.get("kp_id", "")).strip()
                    pinned = bool(body.get("pinned", True))
                    state = app.engine.mark_known_cold(kp_id, pinned=pinned)
                    self._send_json(HTTPStatus.OK, {"kp_state": state})
                    return

                if path == "/api/clarity":
                    resp = app.engine.handle_clarity_request(
                        kp_id=str(body.get("kp_id", "")),
                        block_id=str(body.get("block_id", "")),
                        intent=str(body.get("intent", "why")),
                        unclear_flag=bool(body.get("unclear_flag", False)),
                        selected_text=str(body.get("selected_text", "")),
                        question=str(body.get("question", "")),
                        active_exercise=bool(body.get("active_exercise", False)),
                    )
                    self._send_json(HTTPStatus.OK, resp)
                    return

                if path == "/api/fsrs/optimize":
                    res = app.engine.run_fsrs_optimizer()
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/triage/draft-upgrade":
                    kp_id = str(body.get("kp_id", "")).strip()
                    kp = app.engine.course.kps_by_id.get(kp_id)
                    if not kp:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "KP not found."})
                        return
                    triage = next(
                        (t for t in app.db.get_triage_queue(app.engine.course.course_id) if t["kp_id"] == kp_id),
                        {"hot_blocks": [], "why_highlights": []},
                    )
                    res = app.engine.ai.draft_lesson_upgrade(
                        app.engine.course,
                        kp,
                        triage.get("hot_blocks", []),
                        app.db.get_settings(),
                        why_highlights=triage.get("why_highlights", []),
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return

            except KeyError as exc:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                return
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."})

    return ThreadingHTTPServer((host, port), Handler)
