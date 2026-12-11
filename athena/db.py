"""Out-of-tree SQLite (WAL + FTS5) persistence for learner FSRS state, telemetry, and remediation."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3
import threading
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from .course import CoursePack
from .fsrs import DEFAULT_FSRS5_WEIGHTS, MemoryState


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def iso_now() -> str:
    return utc_now().isoformat()


def parse_iso(ts: Optional[str]) -> Optional[datetime]:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(ts)
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


DEFAULT_SETTINGS: Dict[str, Any] = {
    "learning_speed": "auto",         # "auto" (default) | "1x" | "2x" | "3x"
    "desired_retention": 0.90,        # [0.75, 0.97]
    "mastery_gate_points": 3,         # 1 | 2 | 3
    "fire_multiplier": 1.0,           # [0.5, 1.5]
    "initial_stability_scale": 1.0,   # [0.5, 4.0]
    "new_vs_review_ratio": 0.65,      # [0.1, 0.95]
    "unlock_policy": "strict_mastery",# "strict_mastery" | "free_navigation"
    "daily_xp_goal": 25,
    "theme": "academy",               # "academy" | "cyberpunk" | "y2k" | "vice84"
    "ai_assist_enabled": True,
    "ai_provider": "auto",            # "auto" | "openai" | "anthropic" | "gemini" | "custom"
    "active_course_id": "",
    "nerd_hud_enabled": False,
    "fsrs_weights": list(DEFAULT_FSRS5_WEIGHTS),
}


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kp_state (
    course_id TEXT NOT NULL,
    kp_id TEXT NOT NULL,
    topic_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new',
    mastery_points INTEGER NOT NULL DEFAULT 0,
    stability REAL NOT NULL DEFAULT 0.0,
    difficulty REAL NOT NULL DEFAULT 5.0,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    explicit_stability_anchor REAL NOT NULL DEFAULT 0.0,
    last_explicit_seen_at TEXT,
    last_implicit_seen_at TEXT,
    known_cold INTEGER NOT NULL DEFAULT 0,
    downshifted INTEGER NOT NULL DEFAULT 0,
    first_try_passes INTEGER NOT NULL DEFAULT 0,
    first_try_attempts INTEGER NOT NULL DEFAULT 0,
    assisted_solves INTEGER NOT NULL DEFAULT 0,
    last_solve_ms INTEGER NOT NULL DEFAULT 0,
    needs_rewrite INTEGER NOT NULL DEFAULT 0,
    rewrite_reason TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (course_id, kp_id)
);

CREATE TABLE IF NOT EXISTS review_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT NOT NULL,
    kp_id TEXT NOT NULL,
    exercise_id TEXT NOT NULL,
    review_kind TEXT NOT NULL,
    grade INTEGER NOT NULL,
    predicted_r REAL NOT NULL,
    elapsed_days REAL NOT NULL,
    stability_before REAL NOT NULL,
    stability_after REAL NOT NULL,
    difficulty_after REAL NOT NULL,
    solve_ms INTEGER NOT NULL DEFAULT 0,
    xp_awarded INTEGER NOT NULL DEFAULT 0,
    assisted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fire_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT NOT NULL,
    source_kp_id TEXT NOT NULL,
    target_kp_id TEXT NOT NULL,
    direction TEXT NOT NULL,
    weight REAL NOT NULL,
    delta_stability REAL NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS block_clarity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT NOT NULL,
    kp_id TEXT NOT NULL,
    block_id TEXT NOT NULL,
    intent TEXT NOT NULL,
    unclear_flag INTEGER NOT NULL DEFAULT 0,
    selected_text TEXT NOT NULL DEFAULT '',
    question_text TEXT NOT NULL DEFAULT '',
    ai_answer TEXT NOT NULL DEFAULT '',
    marked_helpful INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attempt_errors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT NOT NULL,
    kp_id TEXT NOT NULL,
    exercise_id TEXT NOT NULL,
    misconception TEXT NOT NULL,
    error_category TEXT NOT NULL,
    implicated_kps_json TEXT NOT NULL,
    prompt_excerpt TEXT NOT NULL,
    user_answer TEXT NOT NULL,
    expected_answer TEXT NOT NULL,
    feedback TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ephemeral_modules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT NOT NULL,
    misconception TEXT NOT NULL,
    title TEXT NOT NULL,
    contrast_rule TEXT NOT NULL,
    implicated_kps_json TEXT NOT NULL,
    recent_errors_json TEXT NOT NULL,
    ai_narrative TEXT NOT NULL DEFAULT '',
    mastery_points INTEGER NOT NULL DEFAULT 0,
    required_points INTEGER NOT NULL DEFAULT 3,
    stage TEXT NOT NULL DEFAULT 'active_gate',
    gate_cleared_at TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS references_fts USING fts5(
    course_id UNINDEXED,
    doc_kind UNINDEXED,
    doc_id UNINDEXED,
    title,
    body
);

CREATE TABLE IF NOT EXISTS learning_rate_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT NOT NULL,
    kp_id TEXT NOT NULL,
    suggested_rate REAL NOT NULL,
    actual_rate REAL NOT NULL,
    velocity REAL NOT NULL,
    mode TEXT NOT NULL,
    created_at TEXT NOT NULL
);
"""


class LearnerDB:
    """Thread-safe SQLite WAL persistence store for Athena."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL;")
            self._conn.execute("PRAGMA synchronous=NORMAL;")
            self._conn.executescript(SCHEMA_SQL)
            # Add `selected_text` column to `block_clarity` on existing databases.
            bc_cols = {r["name"] for r in self._conn.execute("PRAGMA table_info(block_clarity)").fetchall()}
            if "selected_text" not in bc_cols:
                self._conn.execute("ALTER TABLE block_clarity ADD COLUMN selected_text TEXT NOT NULL DEFAULT ''")
            # Upgrade untouched 0-review databases from legacy 1x default to Auto-Adjust default.
            rev_cnt = int(self._conn.execute("SELECT COUNT(*) FROM review_log").fetchone()[0])
            mig = self._conn.execute("SELECT value_json FROM settings WHERE key = '_auto_lr_default_v2'").fetchone()
            if rev_cnt == 0 and mig is None:
                self._conn.execute(
                    "INSERT INTO settings (key, value_json) VALUES ('learning_speed', '\"auto\"') "
                    "ON CONFLICT(key) DO UPDATE SET value_json = '\"auto\"'"
                )
                self._conn.execute("INSERT INTO settings (key, value_json) VALUES ('_auto_lr_default_v2', 'true')")
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ------------------------------------------------------------------
    # Settings
    # ------------------------------------------------------------------

    def get_settings(self) -> Dict[str, Any]:
        merged = dict(DEFAULT_SETTINGS)
        with self._lock:
            rows = self._conn.execute("SELECT key, value_json FROM settings").fetchall()
        for row in rows:
            if row["key"] in merged:
                merged[row["key"]] = json.loads(row["value_json"])
        return merged

    def update_settings(self, patch: Mapping[str, Any]) -> Dict[str, Any]:
        current = self.get_settings()
        allowed_speeds = {"1x", "2x", "3x", "auto"}
        allowed_themes = {"academy", "cyberpunk", "y2k", "vice84"}
        allowed_policies = {"strict_mastery", "free_navigation"}

        updates: Dict[str, Any] = {}
        if "learning_speed" in patch and patch["learning_speed"] in allowed_speeds:
            updates["learning_speed"] = patch["learning_speed"]
        if "theme" in patch and patch["theme"] in allowed_themes:
            updates["theme"] = patch["theme"]
        if "unlock_policy" in patch and patch["unlock_policy"] in allowed_policies:
            updates["unlock_policy"] = patch["unlock_policy"]
        if "desired_retention" in patch:
            updates["desired_retention"] = max(0.75, min(0.97, float(patch["desired_retention"])))
        if "mastery_gate_points" in patch:
            updates["mastery_gate_points"] = max(1, min(3, int(patch["mastery_gate_points"])))
        if "fire_multiplier" in patch:
            updates["fire_multiplier"] = max(0.25, min(2.0, float(patch["fire_multiplier"])))
        if "initial_stability_scale" in patch:
            updates["initial_stability_scale"] = max(0.5, min(4.0, float(patch["initial_stability_scale"])))
        if "new_vs_review_ratio" in patch:
            updates["new_vs_review_ratio"] = max(0.10, min(0.95, float(patch["new_vs_review_ratio"])))
        if "daily_xp_goal" in patch:
            updates["daily_xp_goal"] = max(5, min(300, int(patch["daily_xp_goal"])))
        if "ai_assist_enabled" in patch:
            updates["ai_assist_enabled"] = bool(patch["ai_assist_enabled"])
        if "ai_provider" in patch and patch["ai_provider"] in {"auto", "openai", "anthropic", "gemini", "custom"}:
            updates["ai_provider"] = patch["ai_provider"]
        if "active_course_id" in patch and isinstance(patch["active_course_id"], str):
            updates["active_course_id"] = patch["active_course_id"].strip()[:80]
        if "nerd_hud_enabled" in patch:
            updates["nerd_hud_enabled"] = bool(patch["nerd_hud_enabled"])
        if "fsrs_weights" in patch:
            weights = [float(x) for x in patch["fsrs_weights"]]
            if len(weights) == 19:
                updates["fsrs_weights"] = weights

        with self._lock:
            for key, val in updates.items():
                self._conn.execute(
                    "INSERT INTO settings (key, value_json) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                    (key, json.dumps(val)),
                )
            self._conn.commit()
        current.update(updates)
        return current

    # ------------------------------------------------------------------
    # Course Synchronization, Migrations & Offline FTS5 Indexing
    # ------------------------------------------------------------------

    def sync_course(self, course: CoursePack) -> None:
        """Apply KP rename/split migrations, initialize missing KP rows, and refresh FTS5 index."""
        renamed = course.migrations.get("renamed_kps", {})
        split = course.migrations.get("split_kps", {})

        with self._lock:
            for old_id, new_id in renamed.items():
                if new_id in course.kps_by_id:
                    new_topic = course.kps_by_id[new_id].topic_id
                    self._conn.execute(
                        "UPDATE OR IGNORE kp_state SET kp_id = ?, topic_id = ? WHERE course_id = ? AND kp_id = ?",
                        (new_id, new_topic, course.course_id, old_id),
                    )
            for parent_id, child_ids in split.items():
                parent = self._conn.execute(
                    "SELECT * FROM kp_state WHERE course_id = ? AND kp_id = ?",
                    (course.course_id, parent_id),
                ).fetchone()
                if parent:
                    for cid in child_ids:
                        if cid in course.kps_by_id:
                            self._conn.execute(
                                """
                                INSERT OR IGNORE INTO kp_state (
                                    course_id, kp_id, topic_id, status, mastery_points,
                                    stability, difficulty, reps, lapses, explicit_stability_anchor,
                                    last_explicit_seen_at, last_implicit_seen_at, known_cold
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                (
                                    course.course_id,
                                    cid,
                                    course.kps_by_id[cid].topic_id,
                                    parent["status"],
                                    parent["mastery_points"],
                                    parent["stability"],
                                    parent["difficulty"],
                                    parent["reps"],
                                    parent["lapses"],
                                    parent["explicit_stability_anchor"],
                                    parent["last_explicit_seen_at"],
                                    parent["last_implicit_seen_at"],
                                    parent["known_cold"],
                                ),
                            )

            for kp_id, kp in course.kps_by_id.items():
                self._conn.execute(
                    "INSERT OR IGNORE INTO kp_state (course_id, kp_id, topic_id) VALUES (?, ?, ?)",
                    (course.course_id, kp_id, kp.topic_id),
                )

            # Rebuild FTS5 reference index for this course.
            self._conn.execute("DELETE FROM references_fts WHERE course_id = ?", (course.course_id,))
            for ref in course.references:
                self._conn.execute(
                    "INSERT INTO references_fts (course_id, doc_kind, doc_id, title, body) VALUES (?, ?, ?, ?, ?)",
                    (course.course_id, "reference", ref["ref_id"], ref["title"], ref["markdown"]),
                )
            for kp in course.kps_by_id.values():
                prose = "\n\n".join(b.markdown for b in kp.blocks if b.show_offline)
                self._conn.execute(
                    "INSERT INTO references_fts (course_id, doc_kind, doc_id, title, body) VALUES (?, ?, ?, ?, ?)",
                    (course.course_id, "kp", kp.kp_id, f"{kp.kp_id}: {kp.title}", prose),
                )
            self._conn.commit()

    def search_references(self, course_id: str, query: str, limit: int = 6) -> List[Dict[str, str]]:
        """Offline FTS5 search over course reference primers and KP expositions."""
        tokens = [
            "".join(ch for ch in word if ch.isalnum())
            for word in query.strip().split()
        ]
        tokens = [t for t in tokens if len(t) >= 2]
        if not tokens:
            return []
        fts_query = " OR ".join(f'"{t}"*' for t in tokens[:6])
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT doc_kind, doc_id, title,
                       snippet(references_fts, 4, '[', ']', ' ... ', 28) AS excerpt
                FROM references_fts
                WHERE course_id = ? AND references_fts MATCH ?
                ORDER BY rank
                LIMIT ?
                """,
                (course_id, fts_query, limit),
            ).fetchall()
        return [dict(r) for r in rows]

    # ------------------------------------------------------------------
    # KP State & Memory Helpers
    # ------------------------------------------------------------------

    def get_all_kp_states(self, course_id: str) -> Dict[str, Dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM kp_state WHERE course_id = ?",
                (course_id,),
            ).fetchall()
        return {row["kp_id"]: dict(row) for row in rows}

    def get_kp_state(self, course_id: str, kp_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM kp_state WHERE course_id = ? AND kp_id = ?",
                (course_id, kp_id),
            ).fetchone()
        return dict(row) if row else None

    @staticmethod
    def row_to_memory(row: Mapping[str, Any]) -> MemoryState:
        return MemoryState(
            stability=float(row["stability"]),
            difficulty=float(row["difficulty"]),
            reps=int(row["reps"]),
            lapses=int(row["lapses"]),
            explicit_stability_anchor=float(row["explicit_stability_anchor"]),
        )

    @staticmethod
    def effective_elapsed_days(row: Mapping[str, Any], now: Optional[datetime] = None) -> float:
        ref = now or utc_now()
        exp_dt = parse_iso(row.get("last_explicit_seen_at"))
        imp_dt = parse_iso(row.get("last_implicit_seen_at"))
        candidates = [d for d in (exp_dt, imp_dt) if d is not None]
        if not candidates:
            return 0.0
        latest = max(candidates)
        return max(0.0, (ref - latest).total_seconds() / 86400.0)

    def save_kp_state(self, course_id: str, kp_id: str, fields: Mapping[str, Any]) -> None:
        if not fields:
            return
        cols = ", ".join(f"{k} = ?" for k in fields.keys())
        vals = list(fields.values()) + [course_id, kp_id]
        with self._lock:
            self._conn.execute(
                f"UPDATE kp_state SET {cols} WHERE course_id = ? AND kp_id = ?",
                vals,
            )
            self._conn.commit()

    def log_review(
        self,
        *,
        course_id: str,
        kp_id: str,
        exercise_id: str,
        review_kind: str,
        grade: int,
        predicted_r: float,
        elapsed_days: float,
        stability_before: float,
        stability_after: float,
        difficulty_after: float,
        solve_ms: int = 0,
        xp_awarded: int = 0,
        assisted: bool = False,
        now_iso: Optional[str] = None,
    ) -> None:
        ts = now_iso or iso_now()
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO review_log (
                    course_id, kp_id, exercise_id, review_kind, grade, predicted_r,
                    elapsed_days, stability_before, stability_after, difficulty_after,
                    solve_ms, xp_awarded, assisted, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    course_id, kp_id, exercise_id, review_kind, grade, predicted_r,
                    elapsed_days, stability_before, stability_after, difficulty_after,
                    solve_ms, xp_awarded, 1 if assisted else 0, ts,
                ),
            )
            self._conn.commit()

    def log_fire_event(
        self,
        course_id: str,
        source_kp_id: str,
        target_kp_id: str,
        direction: str,
        weight: float,
        delta_stability: float,
        now_iso: Optional[str] = None,
    ) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO fire_ledger (
                    course_id, source_kp_id, target_kp_id, direction, weight, delta_stability, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (course_id, source_kp_id, target_kp_id, direction, weight, delta_stability, now_iso or iso_now()),
            )
            self._conn.commit()

    def get_fire_ledger_for_kp(self, course_id: str, kp_id: str, limit: int = 12) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT source_kp_id, target_kp_id, direction, weight, delta_stability, created_at
                FROM fire_ledger
                WHERE course_id = ? AND (target_kp_id = ? OR source_kp_id = ?)
                ORDER BY id DESC
                LIMIT ?
                """,
                (course_id, kp_id, kp_id, limit),
            ).fetchall()
        return [dict(r) for r in rows]

    # ------------------------------------------------------------------
    # Clarity Telemetry, Error Patterns & Ephemeral Remediation
    # ------------------------------------------------------------------

    def record_clarity_event(
        self,
        course_id: str,
        kp_id: str,
        block_id: str,
        intent: str,
        unclear_flag: bool = False,
        selected_text: str = "",
        question_text: str = "",
        ai_answer: str = "",
    ) -> Tuple[int, int, int]:
        """Record a clarity/highlight interaction and return (block_unclear_count, kp_unclear_count, block_why_count)."""
        clean_sel = str(selected_text or "").strip()[:300]
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO block_clarity (
                    course_id, kp_id, block_id, intent, unclear_flag, selected_text, question_text, ai_answer, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    course_id,
                    kp_id,
                    block_id,
                    intent,
                    1 if unclear_flag else 0,
                    clean_sel,
                    question_text,
                    ai_answer,
                    iso_now(),
                ),
            )
            blk_cnt = self._conn.execute(
                "SELECT COUNT(*) AS c FROM block_clarity WHERE course_id = ? AND block_id = ? AND unclear_flag = 1",
                (course_id, block_id),
            ).fetchone()["c"]
            kp_cnt = self._conn.execute(
                "SELECT COUNT(*) AS c FROM block_clarity WHERE course_id = ? AND kp_id = ? AND unclear_flag = 1",
                (course_id, kp_id),
            ).fetchone()["c"]
            why_cnt = self._conn.execute(
                "SELECT COUNT(*) AS c FROM block_clarity WHERE course_id = ? AND block_id = ? AND intent = 'why' AND selected_text != ''",
                (course_id, block_id),
            ).fetchone()["c"]
            self._conn.commit()
        return int(blk_cnt), int(kp_cnt), int(why_cnt)

    def get_block_clarity_counts(self, course_id: str, kp_id: str) -> Dict[str, int]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT block_id, COUNT(*) AS c
                FROM block_clarity
                WHERE course_id = ? AND kp_id = ?
                GROUP BY block_id
                """,
                (course_id, kp_id),
            ).fetchall()
        return {row["block_id"]: int(row["c"]) for row in rows}

    def record_attempt_error(
        self,
        *,
        course_id: str,
        kp_id: str,
        exercise_id: str,
        misconception: str,
        error_category: str,
        implicated_kps: Sequence[str],
        prompt_excerpt: str,
        user_answer: str,
        expected_answer: str,
        feedback: str,
    ) -> List[Dict[str, Any]]:
        """Log an attempt error and return recent occurrences of the same `misconception` if non-empty."""
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO attempt_errors (
                    course_id, kp_id, exercise_id, misconception, error_category,
                    implicated_kps_json, prompt_excerpt, user_answer, expected_answer, feedback, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    course_id,
                    kp_id,
                    exercise_id,
                    misconception,
                    error_category,
                    json.dumps(list(implicated_kps)),
                    prompt_excerpt[:280],
                    user_answer[:120],
                    expected_answer[:120],
                    feedback[:280],
                    iso_now(),
                ),
            )
            self._conn.commit()
            if not misconception:
                return []
            rows = self._conn.execute(
                """
                SELECT * FROM attempt_errors
                WHERE course_id = ? AND misconception = ?
                ORDER BY id DESC
                LIMIT 6
                """,
                (course_id, misconception),
            ).fetchall()
        return [dict(r) for r in rows]

    def get_active_ephemeral_modules(self, course_id: str, now: Optional[datetime] = None) -> List[Dict[str, Any]]:
        ref = now or utc_now()
        with self._lock:
            # Transition any 48h-waiting modules that have matured into `due_48h`.
            waiting = self._conn.execute(
                "SELECT id, gate_cleared_at FROM ephemeral_modules WHERE course_id = ? AND stage = 'waiting_48h'",
                (course_id,),
            ).fetchall()
            for row in waiting:
                cleared_dt = parse_iso(row["gate_cleared_at"])
                if cleared_dt and (ref - cleared_dt) >= timedelta(hours=48):
                    self._conn.execute(
                        "UPDATE ephemeral_modules SET stage = 'due_48h' WHERE id = ?",
                        (row["id"],),
                    )
            self._conn.commit()
            rows = self._conn.execute(
                """
                SELECT * FROM ephemeral_modules
                WHERE course_id = ? AND stage IN ('active_gate', 'due_48h', 'waiting_48h')
                ORDER BY id DESC
                """,
                (course_id,),
            ).fetchall()
        result = []
        for r in rows:
            item = dict(r)
            item["implicated_kps"] = json.loads(item["implicated_kps_json"])
            item["recent_errors"] = json.loads(item["recent_errors_json"])
            result.append(item)
        return result

    def create_ephemeral_module(
        self,
        *,
        course_id: str,
        misconception: str,
        title: str,
        contrast_rule: str,
        implicated_kps: Sequence[str],
        recent_errors: Sequence[Mapping[str, Any]],
        ai_narrative: str = "",
        required_points: int = 3,
    ) -> Dict[str, Any]:
        with self._lock:
            existing = self._conn.execute(
                """
                SELECT * FROM ephemeral_modules
                WHERE course_id = ? AND misconception = ? AND stage IN ('active_gate', 'waiting_48h', 'due_48h')
                """,
                (course_id, misconception),
            ).fetchone()
            if existing:
                item = dict(existing)
                item["implicated_kps"] = json.loads(item["implicated_kps_json"])
                item["recent_errors"] = json.loads(item["recent_errors_json"])
                return item

            cur = self._conn.execute(
                """
                INSERT INTO ephemeral_modules (
                    course_id, misconception, title, contrast_rule,
                    implicated_kps_json, recent_errors_json, ai_narrative,
                    mastery_points, required_points, stage, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 'active_gate', ?)
                """,
                (
                    course_id,
                    misconception,
                    title,
                    contrast_rule,
                    json.dumps(list(implicated_kps)),
                    json.dumps([dict(e) for e in recent_errors[:3]]),
                    ai_narrative,
                    required_points,
                    iso_now(),
                ),
            )
            self._conn.commit()
            row = self._conn.execute("SELECT * FROM ephemeral_modules WHERE id = ?", (cur.lastrowid,)).fetchone()
        item = dict(row)
        item["implicated_kps"] = json.loads(item["implicated_kps_json"])
        item["recent_errors"] = json.loads(item["recent_errors_json"])
        return item

    def update_ephemeral_module(self, module_id: int, fields: Mapping[str, Any]) -> Optional[Dict[str, Any]]:
        cols = ", ".join(f"{k} = ?" for k in fields.keys())
        vals = list(fields.values()) + [module_id]
        with self._lock:
            self._conn.execute(f"UPDATE ephemeral_modules SET {cols} WHERE id = ?", vals)
            self._conn.commit()
            row = self._conn.execute("SELECT * FROM ephemeral_modules WHERE id = ?", (module_id,)).fetchone()
        if not row:
            return None
        item = dict(row)
        item["implicated_kps"] = json.loads(item["implicated_kps_json"])
        item["recent_errors"] = json.loads(item["recent_errors_json"])
        return item

    # ------------------------------------------------------------------
    # Analytics, XP / Streak, Triage Queue & Raw Exports
    # ------------------------------------------------------------------

    def get_xp_and_streak(self, course_id: str, now: Optional[datetime] = None) -> Dict[str, int]:
        ref = now or utc_now()
        today_str = ref.date().isoformat()
        with self._lock:
            rows = self._conn.execute(
                "SELECT created_at, xp_awarded FROM review_log WHERE course_id = ?",
                (course_id,),
            ).fetchall()
        xp_today = 0
        xp_total = 0
        active_days: set[str] = set()
        for r in rows:
            xp = int(r["xp_awarded"])
            xp_total += xp
            day = str(r["created_at"])[:10]
            if xp > 0:
                active_days.add(day)
            if day == today_str:
                xp_today += xp

        streak = 0
        cursor = ref.date()
        if cursor.isoformat() not in active_days and (cursor - timedelta(days=1)).isoformat() in active_days:
            cursor = cursor - timedelta(days=1)
        while cursor.isoformat() in active_days:
            streak += 1
            cursor = cursor - timedelta(days=1)

        return {"xp_today": xp_today, "xp_total": xp_total, "streak_days": streak}

    def get_rolling_first_try_accuracy(self, course_id: str, window: int = 12) -> float:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT grade, assisted FROM review_log
                WHERE course_id = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (course_id, window),
            ).fetchall()
        if len(rows) < 4:
            return 0.75
        clean = sum(1 for r in rows if int(r["grade"]) >= 3 and int(r["assisted"]) == 0)
        return clean / len(rows)

    @staticmethod
    def _step_velocity_ratchet(
        v_prev: float,
        tier_prev: int,
        grade: int,
        assisted: bool,
        solve_ms: int,
    ) -> Tuple[float, float, int]:
        """Advance EWMA mastery velocity `v` and hysteresis learning-rate ratchet `(v, suggested_rate, tier)`."""
        alpha = 0.24
        ref_ms = 35_000.0
        if grade >= 3 and not assisted:
            phi = max(-0.40, min(0.50, (ref_ms - float(solve_ms)) / ref_ms)) if solve_ms > 0 else 0.0
            impulse = max(0.0, min(1.0, 0.94 + 0.14 * phi))
        elif grade >= 2:
            impulse = 0.45
        else:
            impulse = 0.0

        v_next = (1.0 - alpha) * v_prev + alpha * impulse
        suggested = 1.0 + 2.0 * max(0.0, min(1.0, (v_next - 0.50) / 0.42))

        tier = tier_prev
        if tier == 1 and suggested >= 1.85:
            tier = 2
        if tier in (1, 2) and suggested >= 2.55:
            tier = 3
        if tier == 3 and suggested < 2.25:
            tier = 2
        if tier in (2, 3) and suggested < 1.55:
            tier = 1
        return v_next, suggested, tier

    def compute_auto_learning_rate(self, course_id: str) -> Dict[str, Any]:
        """Evaluate current EWMA velocity, continuous suggested auto rate [1.0..3.0], and discrete auto tier."""
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT grade, assisted, solve_ms
                FROM review_log
                WHERE course_id = ?
                ORDER BY id ASC
                """,
                (course_id,),
            ).fetchall()

        v = 0.54
        suggested = 1.0 + 2.0 * max(0.0, min(1.0, (v - 0.50) / 0.42))
        tier = 1
        for r in rows:
            v, suggested, tier = self._step_velocity_ratchet(
                v, tier, int(r["grade"]), bool(r["assisted"]), int(r["solve_ms"])
            )
        return {
            "velocity": round(v, 4),
            "suggested_rate": round(suggested, 2),
            "auto_tier": f"{tier}x",
            "observations": len(rows),
        }

    def log_learning_rate_point(
        self,
        *,
        course_id: str,
        kp_id: str,
        suggested_rate: float,
        actual_rate: float,
        velocity: float,
        mode: str,
        now_iso: Optional[str] = None,
    ) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO learning_rate_log (
                    course_id, kp_id, suggested_rate, actual_rate, velocity, mode, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    course_id,
                    kp_id,
                    round(float(suggested_rate), 3),
                    round(float(actual_rate), 3),
                    round(float(velocity), 4),
                    str(mode),
                    now_iso or iso_now(),
                ),
            )
            self._conn.commit()

    def get_learning_rate_history(self, course_id: str, limit: int = 80) -> List[Dict[str, Any]]:
        """Return historical trajectory of suggested auto rate vs actual applied rate over attempts."""
        baseline_v = 0.54
        baseline_sug = round(1.0 + 2.0 * max(0.0, min(1.0, (baseline_v - 0.50) / 0.42)), 2)
        settings = self.get_settings()
        raw_mode = str(settings.get("learning_speed", "auto"))
        init_actual = 1.0 if raw_mode == "auto" else float(raw_mode.rstrip("x"))

        with self._lock:
            logged = self._conn.execute(
                """
                SELECT kp_id, suggested_rate, actual_rate, velocity, mode, created_at
                FROM learning_rate_log
                WHERE course_id = ?
                ORDER BY id ASC
                """,
                (course_id,),
            ).fetchall()

        points: List[Dict[str, Any]] = [
            {
                "step": 0,
                "kp_id": "start",
                "suggested_rate": baseline_sug,
                "actual_rate": init_actual,
                "velocity": baseline_v,
                "mode": raw_mode,
            }
        ]

        if logged:
            tail = logged[-limit:]
            start_idx = max(1, len(logged) - len(tail) + 1)
            for offset, row in enumerate(tail):
                points.append(
                    {
                        "step": start_idx + offset,
                        "kp_id": row["kp_id"],
                        "suggested_rate": round(float(row["suggested_rate"]), 2),
                        "actual_rate": round(float(row["actual_rate"]), 2),
                        "velocity": round(float(row["velocity"]), 4),
                        "mode": row["mode"],
                    }
                )
            return points

        # Reconstruct from review_log if DB pre-dated `learning_rate_log`.
        with self._lock:
            reviews = self._conn.execute(
                "SELECT kp_id, grade, assisted, solve_ms FROM review_log WHERE course_id = ? ORDER BY id ASC",
                (course_id,),
            ).fetchall()
        v = baseline_v
        tier = 1
        for idx, r in enumerate(reviews[-limit:], start=1):
            v, sug, tier = self._step_velocity_ratchet(
                v, tier, int(r["grade"]), bool(r["assisted"]), int(r["solve_ms"])
            )
            act = float(tier) if raw_mode == "auto" else float(raw_mode.rstrip("x"))
            points.append(
                {
                    "step": idx,
                    "kp_id": r["kp_id"],
                    "suggested_rate": round(sug, 2),
                    "actual_rate": round(act, 2),
                    "velocity": round(v, 4),
                    "mode": raw_mode,
                }
            )
        return points

    def get_review_histories_for_optimizer(
        self, course_id: str
    ) -> Tuple[List[List[Tuple[float, int]]], List[Tuple[float, int]]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT kp_id, elapsed_days, grade, predicted_r
                FROM review_log
                WHERE course_id = ?
                ORDER BY id ASC
                """,
                (course_id,),
            ).fetchall()
        by_kp: Dict[str, List[Tuple[float, int]]] = {}
        calib: List[Tuple[float, int]] = []
        for r in rows:
            by_kp.setdefault(r["kp_id"], []).append((float(r["elapsed_days"]), int(r["grade"])))
            if float(r["elapsed_days"]) >= 0.05:
                calib.append((float(r["predicted_r"]), 1 if int(r["grade"]) >= 2 else 0))
        return list(by_kp.values()), calib

    def get_triage_queue(self, course_id: str) -> List[Dict[str, Any]]:
        with self._lock:
            flagged_kps = self._conn.execute(
                """
                SELECT kp_id, topic_id, lapses, first_try_passes, first_try_attempts, rewrite_reason
                FROM kp_state
                WHERE course_id = ? AND needs_rewrite = 1
                """,
                (course_id,),
            ).fetchall()
            hot_blocks = self._conn.execute(
                """
                SELECT kp_id, block_id,
                       SUM(CASE WHEN unclear_flag = 1 THEN 1 ELSE 0 END) AS unclear_count,
                       SUM(CASE WHEN intent = 'why' AND selected_text != '' THEN 1 ELSE 0 END) AS why_count
                FROM block_clarity
                WHERE course_id = ?
                GROUP BY kp_id, block_id
                HAVING SUM(CASE WHEN unclear_flag = 1 THEN 1 ELSE 0 END) >= 3
                    OR SUM(CASE WHEN intent = 'why' AND selected_text != '' THEN 1 ELSE 0 END) >= 3
                """,
                (course_id,),
            ).fetchall()
            highlight_rows = self._conn.execute(
                """
                SELECT kp_id, selected_text
                FROM block_clarity
                WHERE course_id = ? AND selected_text != ''
                ORDER BY id DESC
                LIMIT 120
                """,
                (course_id,),
            ).fetchall()
        highlights_by_kp: Dict[str, List[str]] = {}
        for hr in highlight_rows:
            arr = highlights_by_kp.setdefault(hr["kp_id"], [])
            txt = str(hr["selected_text"]).strip()
            if txt and txt not in arr and len(arr) < 6:
                arr.append(txt)

        by_kp: Dict[str, Dict[str, Any]] = {}
        for row in flagged_kps:
            by_kp[row["kp_id"]] = {
                "kp_id": row["kp_id"],
                "topic_id": row["topic_id"],
                "lapses": int(row["lapses"]),
                "first_try_passes": int(row["first_try_passes"]),
                "first_try_attempts": int(row["first_try_attempts"]),
                "reason": row["rewrite_reason"],
                "hot_blocks": [],
                "why_highlights": highlights_by_kp.get(row["kp_id"], []),
            }
        for b in hot_blocks:
            entry = by_kp.setdefault(
                b["kp_id"],
                {
                    "kp_id": b["kp_id"],
                    "topic_id": b["kp_id"].rsplit(".", 1)[0],
                    "lapses": 0,
                    "first_try_passes": 0,
                    "first_try_attempts": 0,
                    "reason": (
                        "Repeated 'Why?' highlights — preempt motivation in prose"
                        if int(b["why_count"] or 0) >= 3 and int(b["unclear_count"] or 0) < 3
                        else "Block clarity threshold exceeded"
                    ),
                    "hot_blocks": [],
                    "why_highlights": highlights_by_kp.get(b["kp_id"], []),
                },
            )
            entry["hot_blocks"].append(
                {
                    "block_id": b["block_id"],
                    "unclear_count": int(b["unclear_count"] or 0),
                    "why_count": int(b["why_count"] or 0),
                }
            )
        return list(by_kp.values())

    def export_telemetry(self, course_id: str) -> Dict[str, Any]:
        with self._lock:
            reviews = [
                dict(r)
                for r in self._conn.execute(
                    "SELECT * FROM review_log WHERE course_id = ? ORDER BY id ASC", (course_id,)
                ).fetchall()
            ]
            fire = [
                dict(r)
                for r in self._conn.execute(
                    "SELECT * FROM fire_ledger WHERE course_id = ? ORDER BY id ASC", (course_id,)
                ).fetchall()
            ]
        return {
            "course_id": course_id,
            "exported_at": iso_now(),
            "settings": self.get_settings(),
            "kp_states": list(self.get_all_kp_states(course_id).values()),
            "reviews": reviews,
            "fire_ledger": fire,
            "triage_queue": self.get_triage_queue(course_id),
        }
