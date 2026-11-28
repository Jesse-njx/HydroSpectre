"""Unified AI provider interface with an OpenAI-compatible adapter.

generate(messages, tools=None, timeout=None) -> AIResult
Retries: at most 2 on 429/5xx/timeouts, exponential backoff with jitter, honours Retry-After.
A concurrency semaphore and a small circuit breaker protect the upstream and our credits.
The API key never leaves the server and is never logged.
"""
from __future__ import annotations

import logging
import random
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Protocol

import httpx

from ..config import Settings, get_settings

log = logging.getLogger("hydrospectre.ai")


TIMEOUT_COOLDOWN_S = 45.0


class ProviderError(Exception):
    def __init__(self, code: str, detail: str, status: int = 503, attempts: list[dict] | None = None):
        super().__init__(detail)
        self.code, self.detail, self.status = code, detail, status
        self.attempts = attempts or []


@dataclass
class ToolCall:
    name: str
    arguments: str  # raw JSON string from the model


@dataclass
class AIResult:
    content: str
    tool_calls: list[ToolCall] = field(default_factory=list)
    usage: dict[str, Any] | None = None
    model: str | None = None  # the model id the provider REPORTS in its response (not the one requested)
    provider_label: str | None = None  # "primary" | "fallback" when produced by a ProviderChain
    attempts: list[dict] = field(default_factory=list)  # earlier failed attempts in the chain


class AIProvider(Protocol):
    name: str

    def generate(self, messages: list[dict], tools: list[dict] | None = None,
                 timeout: float | None = None) -> AIResult: ...


class DisabledProvider:
    name = "disabled"

    def generate(self, messages, tools=None, timeout=None) -> AIResult:
        raise ProviderError("ai_disabled", "Live AI is not configured; the deterministic parser is used instead.")


class OpenAICompatProvider:
    name = "openai-compatible"

    def __init__(self, settings: Settings, transport: httpx.BaseTransport | None = None, sleep=time.sleep, *,
                 label: str = "primary", base_url: str | None = None, api_key: str | None = None,
                 model: str | None = None, timeout: float | None = None, max_retries: int = 2,
                 reasoning_effort: str | None = None):
        self.s = settings
        self.label = label
        self.base_url = base_url if base_url is not None else settings.ai_base_url
        self.api_key = api_key if api_key is not None else settings.ai_api_key
        self.model = model if model is not None else settings.ai_model
        self.timeout = timeout if timeout is not None else settings.ai_timeout_seconds
        self.max_retries = max_retries
        self.reasoning_effort = (settings.ai_reasoning_effort if reasoning_effort is None else reasoning_effort) or ""
        self.sem = threading.BoundedSemaphore(settings.ai_max_concurrent)
        self.transport = transport
        self.sleep = sleep
        self.failures = 0
        self.open_until = 0.0
        self.lock = threading.Lock()

    def _client(self, timeout: float) -> httpx.Client:
        return httpx.Client(base_url=self.base_url.rstrip("/"), timeout=timeout, transport=self.transport,
                            headers={"Authorization": f"Bearer {self.api_key}"})

    def generate(self, messages, tools=None, timeout=None) -> AIResult:
        if time.monotonic() < self.open_until:
            raise ProviderError("ai_circuit_open", "AI provider temporarily disabled after repeated failures.")
        if not self.sem.acquire(timeout=5):
            raise ProviderError("ai_busy", "Too many concurrent AI requests.", 429)
        try:
            return self._generate(messages, tools, timeout or self.timeout)
        finally:
            self.sem.release()

    def _generate(self, messages, tools, timeout) -> AIResult:
        body: dict[str, Any] = {"model": self.model, "messages": messages, "temperature": 0.1,
                                "max_tokens": self.s.ai_max_tokens}
        if tools:
            body["tools"] = tools
            body["tool_choice"] = "auto"
        if self.reasoning_effort:
            body["reasoning_effort"] = self.reasoning_effort
        attempt = 0
        while True:
            try:
                with self._client(timeout) as c:
                    r = c.post("/chat/completions", json=body)
            except httpx.TimeoutException:
                err = ProviderError("ai_timeout", "AI provider timed out.", 503)
                retry_after = None
            except httpx.HTTPError:
                err = ProviderError("ai_unreachable", "AI provider unreachable.", 503)
                retry_after = None
            else:
                if r.status_code == 200:
                    self._record(True)
                    return self._parse(r.json())
                retry_after = r.headers.get("retry-after")
                if r.status_code == 402:
                    # no credit on this key: fail fast and quietly, and skip this provider for 10 minutes
                    with self.lock:
                        self.open_until = time.monotonic() + 600
                    log.info("ai provider %s returned 402 (payment required)", self.label)
                    raise ProviderError("ai_payment_required", "AI provider has no credit (HTTP 402).", 503)
                if r.status_code == 429:
                    err = ProviderError("ai_rate_limited", "AI provider rate limit reached.", 429)
                elif r.status_code >= 500:
                    err = ProviderError("ai_upstream_error", "AI provider error.", 503)
                elif r.status_code in (400, 422) and "reasoning_effort" in body:
                    # this provider does not accept the parameter: drop it for good and retry at once
                    body.pop("reasoning_effort")
                    self.reasoning_effort = ""
                    log.info("ai provider %s rejected reasoning_effort; retrying without it", self.label)
                    continue
                else:
                    self._record(False)
                    log.warning("ai provider rejected request status=%s", r.status_code)
                    raise ProviderError("ai_bad_request", "AI provider rejected the request.", 503)
            if attempt >= self.max_retries:
                self._record(False)
                if err.code == "ai_timeout":
                    # a stalled endpoint stays stalled for a while: answer from the next tier at once instead of
                    # making every request wait out the full timeout
                    with self.lock:
                        self.open_until = time.monotonic() + TIMEOUT_COOLDOWN_S
                raise err
            delay = min(8.0, 0.5 * 2**attempt) + random.uniform(0, 0.25)
            if retry_after:
                try:
                    delay = max(delay, min(float(retry_after), 10.0))
                except ValueError:
                    pass
            attempt += 1
            self.sleep(delay)

    def _record(self, ok: bool) -> None:
        with self.lock:
            if ok:
                self.failures = 0
            else:
                self.failures += 1
                if self.failures >= 3:
                    self.open_until = time.monotonic() + 60
                    self.failures = 0

    @staticmethod
    def _parse(data: dict) -> AIResult:
        try:
            msg = data["choices"][0]["message"]
        except (KeyError, IndexError, TypeError):
            raise ProviderError("ai_bad_response", "AI provider returned an unexpected response.") from None
        calls = []
        for tc in msg.get("tool_calls") or []:
            fn = tc.get("function") or {}
            if isinstance(fn.get("name"), str):
                calls.append(ToolCall(name=fn["name"], arguments=fn.get("arguments") or "{}"))
        usage = data.get("usage")
        return AIResult(content=(msg.get("content") or "").strip(), tool_calls=calls,
                        usage={k: usage.get(k) for k in ("prompt_tokens", "completion_tokens", "total_tokens")}
                        if isinstance(usage, dict) else None, model=data.get("model"))


class ProviderChain:
    """Try providers in order, once each (primary -> fallback provider -> backup model on the primary key). Failover on timeout, connection error,
    429, 402, 5xx, bad response or an open circuit. The result says which provider answered and the model id
    that provider reported; failed attempts are attached so the caller can be honest about what happened."""
    name = "chain"

    def __init__(self, providers: list[OpenAICompatProvider]):
        self.providers = providers

    def generate(self, messages, tools=None, timeout=None) -> AIResult:
        attempts: list[dict] = []
        last: ProviderError | None = None
        stalled: set[tuple[str, str]] = set()
        for p in self.providers:
            if (p.base_url, p.api_key) in stalled:
                # same endpoint and key as a provider that just timed out: it stalls with it, so do not wait again
                attempts.append({"provider": p.label, "requested_model": p.model, "code": "ai_skipped_same_endpoint"})
                continue
            try:
                res = p.generate(messages, tools=tools)
            except ProviderError as e:
                attempts.append({"provider": p.label, "requested_model": p.model, "code": e.code})
                last = e
                if e.code == "ai_timeout":
                    stalled.add((p.base_url, p.api_key))
                    for q in self.providers:  # pause every model behind the stalled endpoint, not just this one
                        if (q.base_url, q.api_key) == (p.base_url, p.api_key):
                            q.open_until = max(q.open_until, time.monotonic() + TIMEOUT_COOLDOWN_S)
                continue
            res.provider_label, res.attempts = p.label, attempts
            return res
        raise ProviderError(last.code if last else "ai_disabled", "No AI provider answered.", 503, attempts)


class EndpointMonitor(threading.Thread):
    """Background health probe for the primary endpoint.

    The upstream sometimes stalls for a minute or two for every model behind one key. Without this, the first user
    request during a stall waits out the whole timeout before the rule fallback answers. The probe sends a tiny request
    every `interval` seconds; if it does not answer within `probe_timeout`, every provider on that endpoint is paused,
    so user requests are answered by the next tier at once. A probe that answers lifts the pause."""

    def __init__(self, providers: list[OpenAICompatProvider], interval: float, probe_timeout: float = 5.0):
        super().__init__(daemon=True, name="ai-endpoint-monitor")
        self.target = providers[0]
        self.group = [q for q in providers if (q.base_url, q.api_key) == (self.target.base_url, self.target.api_key)]
        self.interval, self.probe_timeout = interval, probe_timeout
        self.stop_event = threading.Event()
        self.paused_by_probe = False
        self.last: dict[str, Any] = {"ok": None, "latency_ms": None, "checked_at": None}

    def probe_once(self) -> bool:
        p = self.target
        body = {"model": p.model, "messages": [{"role": "user", "content": "ok"}], "max_tokens": 1, "temperature": 0}
        if p.reasoning_effort:
            body["reasoning_effort"] = p.reasoning_effort
        t0 = time.monotonic()
        try:
            with p._client(self.probe_timeout) as c:
                r = c.post("/chat/completions", json=body)
            ok = r.status_code < 500 and r.status_code != 429
        except httpx.HTTPError:
            ok = False
        with p.lock:
            if ok and self.paused_by_probe:
                for q in self.group:
                    q.open_until = 0.0
            elif not ok:
                until = time.monotonic() + self.interval + self.probe_timeout + 5
                for q in self.group:
                    q.open_until = max(q.open_until, until)
            self.paused_by_probe = not ok
        self.last = {"ok": ok, "latency_ms": int((time.monotonic() - t0) * 1000), "checked_at": time.time()}
        if not ok:
            log.info("ai endpoint probe failed; endpoint paused until the next good probe")
        return ok

    def run(self) -> None:
        while not self.stop_event.is_set():
            try:
                self.probe_once()
            except Exception:  # noqa: BLE001 - the monitor must never take the app down
                log.exception("ai endpoint probe crashed")
            self.stop_event.wait(self.interval)


_monitor: EndpointMonitor | None = None


def start_monitor() -> EndpointMonitor | None:
    """Start the probe if a live primary provider is configured. Safe to call more than once."""
    global _monitor
    s = get_settings()
    p = get_provider()
    if _monitor is None and s.ai_health_probe_seconds > 0 and isinstance(p, ProviderChain) and s.ai_configured:
        _monitor = EndpointMonitor(p.providers, s.ai_health_probe_seconds)
        _monitor.start()
    return _monitor


def stop_monitor() -> None:
    global _monitor
    if _monitor is not None:
        _monitor.stop_event.set()
        _monitor = None


def monitor_status() -> dict | None:
    return dict(_monitor.last) if _monitor is not None else None


_provider: AIProvider | None = None


def build_provider(s: Settings, transport: httpx.BaseTransport | None = None, sleep=time.sleep) -> AIProvider:
    chain: list[OpenAICompatProvider] = []
    if s.ai_configured:
        chain.append(OpenAICompatProvider(s, transport, sleep, label="primary",
                                          timeout=s.ai_primary_timeout_seconds, max_retries=0))
    if s.ai_fallback_configured:
        chain.append(OpenAICompatProvider(s, transport, sleep, label="fallback",
                                          base_url=s.ai_fallback_base_url, api_key=s.ai_fallback_api_key,
                                          model=s.ai_fallback_model, timeout=s.ai_fallback_timeout_seconds,
                                          max_retries=0, reasoning_effort=s.ai_fallback_reasoning_effort))
    if s.ai_backup_configured:
        # second model on the primary endpoint and key; reported as "fallback" with the model id the provider returns
        chain.append(OpenAICompatProvider(s, transport, sleep, label="fallback", model=s.ai_backup_model,
                                          timeout=s.ai_fallback_timeout_seconds, max_retries=0))
    return ProviderChain(chain) if chain else DisabledProvider()


def get_provider() -> AIProvider:
    global _provider
    if _provider is None:
        _provider = build_provider(get_settings())
    return _provider


def set_provider(p: AIProvider | None) -> None:
    global _provider
    _provider = p
