"""Strictly optional multi-provider LLM adapter using stdlib HTTPS JSON calls (no-op when disabled)."""

from __future__ import annotations

from dataclasses import dataclass
import json
import os
import re
import time
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence
import urllib.error
import urllib.request

from .course import ContentBlock, CoursePack, KnowledgePoint

UrlopenFn = Callable[..., Any]


@dataclass(frozen=True)
class ProviderEndpoint:
    """Resolved non-secret provider metadata + API key kept strictly in-memory."""

    name: str          # "openai" | "anthropic" | "gemini" | "custom"
    protocol: str      # "openai_chat" | "anthropic_messages" | "gemini_generate"
    api_key: str
    base_url: str
    model_fast: str
    model_primary: str


def _infer_protocol_and_defaults(provider_hint: str, api_key: str, base_url: str, model_hint: str) -> tuple[str, str, str, str, str]:
    """Infer `(name, protocol, base_url, default_fast, default_primary)` from hints or key prefix."""
    hint = provider_hint.strip().lower()
    m_low = model_hint.strip().lower()
    b_low = base_url.strip().lower()

    if hint in ("anthropic", "anthropic_messages", "claude") or (
        hint in ("", "auto") and (api_key.startswith("sk-ant-") or "anthropic.com" in b_low or m_low.startswith("claude-"))
    ):
        return (
            "anthropic",
            "anthropic_messages",
            base_url or "https://api.anthropic.com/v1",
            "claude-haiku-5-5",
            "claude-sonnet-5-5",
        )

    if hint in ("gemini", "json_generate", "google") or (
        hint in ("", "auto") and (api_key.startswith("AIza") or "generativelanguage.googleapis.com" in b_low or m_low.startswith("gemini-"))
    ):
        return (
            "gemini",
            "gemini_generate",
            base_url or "https://generativelanguage.googleapis.com/v1beta",
            "gemini-2.5-flash",
            "gemini-2.5-pro",
        )

    name = "openai" if (not base_url or "api.openai.com" in b_low) and hint in ("", "auto", "openai", "openai_compatible") else "custom"
    return (
        name,
        "openai_chat",
        base_url or "https://api.openai.com/v1",
        "gpt-5-mini",
        "gpt-5.5",
    )


def _uses_modern_openai_tokens(base_url: str, model: str) -> bool:
    m = model.strip().lower()
    if m.startswith(("gpt-5", "o1", "o3", "o4")):
        return True
    if "api.openai.com" in base_url.lower() and not m.startswith(("gpt-3.5", "gpt-4")):
        return True
    return False


class OptionalAIAdapter:
    """Zero-dependency HTTP JSON client for optional tutoring, rubric scoring, and diff drafting."""

    def __init__(self, env: Optional[Mapping[str, str]] = None, *, urlopen_fn: Optional[UrlopenFn] = None) -> None:
        cfg = env if env is not None else os.environ
        self._urlopen: UrlopenFn = urlopen_fn or urllib.request.urlopen

        raw_flag = (cfg.get("ATHENA_AI_ENABLED") or "auto").strip().lower()
        flag_disabled = raw_flag in ("0", "false", "no", "off")

        self.preferred_provider = (cfg.get("ATHENA_LLM_PROVIDER") or "auto").strip().lower()
        self._endpoints: Dict[str, ProviderEndpoint] = {}
        self._order: List[str] = []

        if not flag_disabled:
            # 1. Explicit primary `ATHENA_LLM_API_KEY` slot (backward-compatible)
            generic_key = (cfg.get("ATHENA_LLM_API_KEY") or "").strip()
            generic_base = (cfg.get("ATHENA_LLM_BASE_URL") or "").strip().rstrip("/")
            generic_fast = (cfg.get("ATHENA_LLM_MODEL_FAST") or "").strip()
            generic_primary = (cfg.get("ATHENA_LLM_MODEL_PRIMARY") or "").strip()
            if generic_key:
                name, proto, resolved_base, def_fast, def_prim = _infer_protocol_and_defaults(
                    self.preferred_provider, generic_key, generic_base, generic_fast or generic_primary
                )
                fast_m = generic_fast or def_fast
                prim_m = generic_primary or generic_fast or def_prim
                self._register(
                    ProviderEndpoint(
                        name=name,
                        protocol=proto,
                        api_key=generic_key,
                        base_url=resolved_base.rstrip("/"),
                        model_fast=fast_m,
                        model_primary=prim_m,
                    )
                )

            # 2. Named multi-provider slots (can coexist for instant switching & failover)
            named_specs = [
                (
                    "openai",
                    "openai_chat",
                    (cfg.get("OPENAI_API_KEY") or "").strip(),
                    (cfg.get("OPENAI_BASE_URL") or "https://api.openai.com/v1").strip().rstrip("/"),
                    (cfg.get("OPENAI_MODEL_FAST") or "gpt-5-mini").strip(),
                    (cfg.get("OPENAI_MODEL_PRIMARY") or "gpt-5.5").strip(),
                ),
                (
                    "anthropic",
                    "anthropic_messages",
                    (cfg.get("ANTHROPIC_API_KEY") or "").strip(),
                    (cfg.get("ANTHROPIC_BASE_URL") or "https://api.anthropic.com/v1").strip().rstrip("/"),
                    (cfg.get("ANTHROPIC_MODEL_FAST") or "claude-haiku-5-5").strip(),
                    (cfg.get("ANTHROPIC_MODEL_PRIMARY") or "claude-sonnet-5-5").strip(),
                ),
                (
                    "gemini",
                    "gemini_generate",
                    (cfg.get("GEMINI_API_KEY") or "").strip(),
                    (cfg.get("GEMINI_BASE_URL") or "https://generativelanguage.googleapis.com/v1beta").strip().rstrip("/"),
                    (cfg.get("GEMINI_MODEL_FAST") or "gemini-2.5-flash").strip(),
                    (cfg.get("GEMINI_MODEL_PRIMARY") or "gemini-2.5-pro").strip(),
                ),
            ]
            for name, proto, key, base, fast_m, prim_m in named_specs:
                if key and name not in self._endpoints:
                    self._register(
                        ProviderEndpoint(
                            name=name,
                            protocol=proto,
                            api_key=key,
                            base_url=base,
                            model_fast=fast_m,
                            model_primary=prim_m,
                        )
                    )

        self._env_enabled = bool(self._order) and not flag_disabled

    def _register(self, ep: ProviderEndpoint) -> None:
        if ep.name not in self._endpoints:
            self._order.append(ep.name)
        self._endpoints[ep.name] = ep

    def configured_providers(self) -> List[Dict[str, str]]:
        """Return non-secret summary of configured LLM providers."""
        return [
            {
                "name": self._endpoints[name].name,
                "protocol": self._endpoints[name].protocol,
                "model_fast": self._endpoints[name].model_fast,
                "model_primary": self._endpoints[name].model_primary,
            }
            for name in self._order
        ]

    def _candidate_endpoints(self, settings: Optional[Mapping[str, Any]] = None) -> List[ProviderEndpoint]:
        if not self._env_enabled:
            return []
        requested = str((settings or {}).get("ai_provider") or "auto").strip().lower()
        if requested in ("", "auto"):
            pref = self.preferred_provider
            if pref in self._endpoints:
                ordered = [pref] + [n for n in self._order if n != pref]
                return [self._endpoints[n] for n in ordered]
            return [self._endpoints[n] for n in self._order]
        if requested in self._endpoints:
            ordered = [requested] + [n for n in self._order if n != requested]
            return [self._endpoints[n] for n in ordered]
        return [self._endpoints[n] for n in self._order]

    def active_provider_label(self, settings: Mapping[str, Any]) -> str:
        if not self.is_active(settings):
            return ""
        cands = self._candidate_endpoints(settings)
        return cands[0].name if cands else ""

    def is_active(self, settings: Mapping[str, Any]) -> bool:
        return bool(self._env_enabled and self._order and settings.get("ai_assist_enabled", True))

    def _call_endpoint(
        self,
        ep: ProviderEndpoint,
        system_prompt: str,
        user_prompt: str,
        *,
        use_primary: bool = False,
        max_output_tokens: int = 2048,
        timeout: int = 20,
    ) -> Optional[str]:
        model = ep.model_primary if use_primary else ep.model_fast

        if ep.protocol == "gemini_generate":
            url = f"{ep.base_url}/models/{model}:generateContent"
            payload: Dict[str, Any] = {
                "systemInstruction": {"parts": [{"text": system_prompt}]},
                "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                "generationConfig": {"maxOutputTokens": max_output_tokens},
            }
            req = urllib.request.Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": ep.api_key,
                },
                method="POST",
            )
            with self._urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            candidates = body.get("candidates") or []
            if not candidates:
                return None
            parts = candidates[0].get("content", {}).get("parts", [])
            return "".join(str(p.get("text", "")) for p in parts if "text" in p).strip() or None

        if ep.protocol == "anthropic_messages":
            url = f"{ep.base_url}/messages"
            payload = {
                "model": model,
                "max_tokens": max_output_tokens,
                "system": system_prompt,
                "messages": [{"role": "user", "content": user_prompt}],
            }
            req = urllib.request.Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "x-api-key": ep.api_key,
                    "anthropic-version": "2023-06-01",
                },
                method="POST",
            )
            with self._urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            blocks = body.get("content") or []
            texts = [str(b.get("text", "")) for b in blocks if isinstance(b, dict) and b.get("type") == "text"]
            return "".join(texts).strip() or None

        # OpenAI & OpenAI-compatible `/v1/chat/completions`
        url = f"{ep.base_url}/chat/completions"
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        }
        if _uses_modern_openai_tokens(ep.base_url, model):
            payload["max_completion_tokens"] = max_output_tokens
        else:
            payload["max_tokens"] = max_output_tokens
            payload["temperature"] = 0.2

        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {ep.api_key}",
            },
            method="POST",
        )
        with self._urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        choices = body.get("choices") or []
        if not choices:
            return None
        return str(choices[0].get("message", {}).get("content", "")).strip() or None

    def _complete(
        self,
        system_prompt: str,
        user_prompt: str,
        *,
        settings: Optional[Mapping[str, Any]] = None,
        use_primary: bool = False,
        timeout: int = 20,
    ) -> Optional[str]:
        for ep in self._candidate_endpoints(settings):
            try:
                out = self._call_endpoint(
                    ep,
                    system_prompt,
                    user_prompt,
                    use_primary=use_primary,
                    timeout=timeout,
                )
                if out:
                    return out
            except urllib.error.HTTPError as exc:
                try:
                    exc.close()
                except OSError:
                    pass
                continue
            except (urllib.error.URLError, TimeoutError, ValueError, KeyError, OSError):
                continue
        return None

    def probe_providers(self, timeout: int = 12) -> List[Dict[str, Any]]:
        """Run a lightweight connectivity check against each configured provider (never exposes keys)."""
        results: List[Dict[str, Any]] = []
        for name in self._order:
            ep = self._endpoints[name]
            t0 = time.monotonic()
            try:
                reply = self._call_endpoint(
                    ep,
                    "Reply with the single word READY.",
                    "Health check.",
                    use_primary=False,
                    max_output_tokens=64,
                    timeout=timeout,
                )
                ms = int((time.monotonic() - t0) * 1000)
                results.append(
                    {
                        "provider": ep.name,
                        "model_fast": ep.model_fast,
                        "ok": bool(reply),
                        "latency_ms": ms,
                        "detail": (reply or "Empty response")[:60],
                    }
                )
            except urllib.error.HTTPError as exc:
                ms = int((time.monotonic() - t0) * 1000)
                err_body = ""
                try:
                    err_body = exc.read().decode("utf-8", errors="ignore")[:140]
                except OSError:
                    pass
                results.append(
                    {
                        "provider": ep.name,
                        "model_fast": ep.model_fast,
                        "ok": False,
                        "latency_ms": ms,
                        "detail": f"HTTP {exc.code}: {err_body}".strip(),
                    }
                )
            except (urllib.error.URLError, TimeoutError, ValueError, KeyError, OSError) as exc:
                ms = int((time.monotonic() - t0) * 1000)
                results.append(
                    {
                        "provider": ep.name,
                        "model_fast": ep.model_fast,
                        "ok": False,
                        "latency_ms": ms,
                        "detail": str(exc)[:140],
                    }
                )
        return results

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
        *,
        selected_text: str = "",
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
        clean_sel = str(selected_text or "").strip()[:300]
        clean_q = str(question or "").strip()
        is_why = intent == "why" or (not clean_q and bool(clean_sel))
        why_directive = (
            "\nFOCUS ON 'WHY': Never merely restate a definition as a brute fact. Explain the underlying causal mechanism, "
            "first-principles derivation, arbitrage/incentive/physical constraint, or historical problem that forces this to be true so it sticks effortlessly in memory."
            if is_why
            else ""
        )
        known = ", ".join(mastered_prereq_titles[:15]) or "foundational arithmetic only"
        hint = f"\nAuthor pedagogical hint: {block.ai_hint}" if block.ai_hint else ""

        sys_prompt = (
            f"{persona}\n{spoiler_rule}{why_directive}\n"
            f"Mastered prerequisites available to reference: {known}.\n"
            f"Guardrails:\n{guardrails}{hint}"
        )
        sel_line = f'Highlighted Excerpt: "{clean_sel}"\n' if clean_sel else ""
        default_q = (
            f'Why is "{clean_sel}" true / why is it designed this way? Motivate the underlying mechanism and intuition.'
            if clean_sel and is_why
            else "Why is this true, and what underlying mechanism or first-principles intuition motivates it?"
            if is_why
            else "Explain this block clearly."
        )
        user_prompt = (
            f"Knowledge Point: {kp.kp_id} — {kp.title}\n"
            f"Target Block ({block.block_id}):\n{block.markdown}\n\n"
            f"{sel_line}"
            f"Requested Mode: {'why' if is_why else intent}\n"
            f"Learner Question: {clean_q or default_q}"
        )
        text = self._complete(sys_prompt, user_prompt, settings=settings, use_primary=False)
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
        raw = self._complete(sys_prompt, user_prompt, settings=settings, use_primary=False)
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
        return self._complete(sys_prompt, user_prompt, settings=settings, use_primary=False) or ""

    def draft_lesson_upgrade(
        self,
        course: CoursePack,
        kp: KnowledgePoint,
        hot_blocks: Sequence[Mapping[str, Any]],
        settings: Mapping[str, Any],
        *,
        why_highlights: Sequence[str] = (),
    ) -> Dict[str, Any]:
        if not self.is_active(settings):
            return {"available": False, "proposal_markdown": ""}
        current_md = "\n\n".join(f"[{b.block_id}]\n{b.markdown}" for b in kp.blocks)
        hot_summary = ", ".join(f"{b['block_id']} ({b['unclear_count']} flags)" for b in hot_blocks) or "general KP lapses"
        why_note = (
            "\nExcerpts learners highlighted asking 'Why?': " + "; ".join(f'"{h}"' for h in why_highlights[:6])
            if why_highlights
            else ""
        )
        sys_prompt = (
            "Propose a cleaner, intuition-first revision of the Knowledge Point exposition in Markdown/LaTeX. "
            "Preemptively motivate WHY every formula or convention exists before stating it, preserve existing block IDs, "
            "and avoid unmotivated facts."
        )
        user_prompt = (
            f"Course: {course.title}\nKP: {kp.kp_id} — {kp.title}\n"
            f"High-friction blocks: {hot_summary}{why_note}\n\nCurrent Blocks:\n{current_md}"
        )
        proposal = self._complete(sys_prompt, user_prompt, settings=settings, use_primary=True)
        if not proposal:
            return {"available": False, "proposal_markdown": ""}
        return {"available": True, "proposal_markdown": proposal}
