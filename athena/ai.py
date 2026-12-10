"""Strictly optional LLM adapter using stdlib HTTPS JSON calls (no-op when disabled)."""

from __future__ import annotations

import json
import os
import re
from typing import Any, Dict, List, Mapping, Optional, Sequence
import urllib.error
import urllib.request

from .course import ContentBlock, CoursePack, KnowledgePoint


class OptionalAIAdapter:
    """Zero-dependency HTTP JSON client for optional tutoring, rubric scoring, and diff drafting."""

    def __init__(self, env: Optional[Mapping[str, str]] = None) -> None:
        cfg = env if env is not None else os.environ
        self.provider = cfg.get("ATHENA_LLM_PROVIDER", "openai_compatible").strip().lower()
        self.api_key = (cfg.get("ATHENA_LLM_API_KEY") or "").strip()
        self.base_url = (cfg.get("ATHENA_LLM_BASE_URL") or "").strip().rstrip("/")
        self.model_fast = (cfg.get("ATHENA_LLM_MODEL_FAST") or "gpt-4o-mini").strip()
        self.model_primary = (cfg.get("ATHENA_LLM_MODEL_PRIMARY") or self.model_fast).strip()
        raw_flag = (cfg.get("ATHENA_AI_ENABLED") or "auto").strip().lower()
        if raw_flag in ("0", "false", "no", "off"):
            self._env_enabled = False
        elif raw_flag in ("1", "true", "yes", "on"):
            self._env_enabled = bool(self.api_key)
        else:
            self._env_enabled = bool(self.api_key)

    def is_active(self, settings: Mapping[str, Any]) -> bool:
        return bool(self._env_enabled and self.api_key and settings.get("ai_assist_enabled", True))

    def _complete(self, system_prompt: str, user_prompt: str, *, use_primary: bool = False, timeout: int = 15) -> Optional[str]:
        if not self._env_enabled or not self.api_key:
            return None
        model = self.model_primary if use_primary else self.model_fast

        try:
            if self.provider == "json_generate":
                base = self.base_url or "https://generativelanguage.googleapis.com/v1beta"
                url = f"{base}/models/{model}:generateContent?key={self.api_key}"
                payload = {
                    "systemInstruction": {"parts": [{"text": system_prompt}]},
                    "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                    "generationConfig": {"temperature": 0.2, "maxOutputTokens": 900},
                }
                req = urllib.request.Request(
                    url,
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    body = json.loads(resp.read().decode("utf-8"))
                candidates = body.get("candidates") or []
                if not candidates:
                    return None
                parts = candidates[0].get("content", {}).get("parts", [])
                return "".join(str(p.get("text", "")) for p in parts).strip() or None

            # Default: standard `/v1/chat/completions` JSON protocol.
            base = self.base_url or "https://api.openai.com/v1"
            url = f"{base}/chat/completions"
            payload = {
                "model": model,
                "temperature": 0.2,
                "max_tokens": 900,
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
            }
            req = urllib.request.Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {self.api_key}",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            choices = body.get("choices") or []
            if not choices:
                return None
            return str(choices[0].get("message", {}).get("content", "")).strip() or None
        except (urllib.error.URLError, TimeoutError, ValueError, KeyError, OSError):
            return None

    def explain_block(
        self,
        course: CoursePack,
        kp: KnowledgePoint,
        block: ContentBlock,
        intent: str,
        question: str,
        mastered_prereq_titles: Sequence[str],
        active_exercise: bool,
        settings: Mapping[str, Any],
    ) -> Dict[str, Any]:
        if not self.is_active(settings):
            return {"available": False, "answer": ""}

        persona = course.ai_config.get("tutor_persona", "Clear, rigorous technical tutor.")
        guardrails = "\n".join(f"- {g}" for g in course.ai_config.get("guardrails", []))
        spoiler_rule = (
            "CRITICAL: The learner is mid-exercise. Provide Socratic scaffolding or the governing formula only—never compute or reveal final numerical answers."
            if active_exercise
            else "Provide a concise, high-clarity explanation in Markdown with LaTeX ($...$)."
        )
        known = ", ".join(mastered_prereq_titles[:15]) or "foundational arithmetic only"
        hint = f"\nAuthor pedagogical hint: {block.ai_hint}" if block.ai_hint else ""

        sys_prompt = (
            f"{persona}\n{spoiler_rule}\n"
            f"Mastered prerequisites available to reference: {known}.\n"
            f"Guardrails:\n{guardrails}{hint}"
        )
        user_prompt = (
            f"Knowledge Point: {kp.kp_id} — {kp.title}\n"
            f"Target Block ({block.block_id}):\n{block.markdown}\n\n"
            f"Requested Mode: {intent}\n"
            f"Learner Question: {question or 'Explain this block clearly.'}"
        )
        text = self._complete(sys_prompt, user_prompt, use_primary=False)
        if not text:
            return {"available": False, "answer": ""}
        return {"available": True, "answer": text}

    def evaluate_free_response(
        self,
        course: CoursePack,
        instance: Mapping[str, Any],
        written_answer: str,
        settings: Mapping[str, Any],
    ) -> Dict[str, Any]:
        if not self.is_active(settings):
            return {"available": False, "matched_ids": [], "commentary": ""}

        rubric_lines = "\n".join(
            f"- {r['id']} ({r['points']} pt): {r['criterion']}" for r in instance.get("rubric", [])
        )
        sys_prompt = (
            "You are a strict rubric evaluator. Return ONLY valid JSON with keys "
            '{"matched_ids": ["..."], "commentary": "1-2 concise sentences noting any missed nuance"}.'
        )
        user_prompt = (
            f"Course: {course.title}\n"
            f"Prompt:\n{instance.get('prompt')}\n\n"
            f"Reference Model Answer:\n{instance.get('model_answer')}\n\n"
            f"Rubric Criteria:\n{rubric_lines}\n\n"
            f"Learner Submission:\n{written_answer}"
        )
        raw = self._complete(sys_prompt, user_prompt, use_primary=False)
        if not raw:
            return {"available": False, "matched_ids": [], "commentary": ""}
        match = re.search(r"\{.*\}", raw, flags=re.DOTALL)
        if not match:
            return {"available": False, "matched_ids": [], "commentary": ""}
        try:
            parsed = json.loads(match.group(0))
            valid_ids = {r["id"] for r in instance.get("rubric", [])}
            matched = [str(i) for i in parsed.get("matched_ids", []) if str(i) in valid_ids]
            return {
                "available": True,
                "matched_ids": matched,
                "commentary": str(parsed.get("commentary", "")).strip(),
            }
        except ValueError:
            return {"available": False, "matched_ids": [], "commentary": ""}

    def draft_remedial_narrative(
        self,
        course: CoursePack,
        title: str,
        contrast_rule: str,
        recent_errors: Sequence[Mapping[str, Any]],
        settings: Mapping[str, Any],
    ) -> str:
        if not self.is_active(settings):
            return ""
        samples = "\n".join(
            f"- Exercise {e.get('exercise_id')}: answered {e.get('user_answer')!r} vs expected {e.get('expected_answer')!r}"
            for e in recent_errors[:3]
        )
        sys_prompt = "Write a 3-sentence contrastive diagnostic note helping a quantitative learner break a recurring mistake pattern."
        user_prompt = (
            f"Course: {course.title}\nPattern: {title}\nRule: {contrast_rule}\nRecent misses:\n{samples}"
        )
        return self._complete(sys_prompt, user_prompt, use_primary=False) or ""

    def draft_lesson_upgrade(
        self,
        course: CoursePack,
        kp: KnowledgePoint,
        hot_blocks: Sequence[Mapping[str, Any]],
        settings: Mapping[str, Any],
    ) -> Dict[str, Any]:
        if not self.is_active(settings):
            return {"available": False, "proposal_markdown": ""}
        current_md = "\n\n".join(f"[{b.block_id}]\n{b.markdown}" for b in kp.blocks)
        hot_summary = ", ".join(f"{b['block_id']} ({b['unclear_count']} flags)" for b in hot_blocks) or "general KP lapses"
        sys_prompt = (
            "Propose a cleaner, better-scaffolded revision of the Knowledge Point exposition in Markdown/LaTeX. "
            "Preserve existing block IDs and add a clearer intermediate step before the exercises."
        )
        user_prompt = (
            f"Course: {course.title}\nKP: {kp.kp_id} — {kp.title}\n"
            f"High-friction blocks: {hot_summary}\n\nCurrent Blocks:\n{current_md}"
        )
        proposal = self._complete(sys_prompt, user_prompt, use_primary=True)
        if not proposal:
            return {"available": False, "proposal_markdown": ""}
        return {"available": True, "proposal_markdown": proposal}
