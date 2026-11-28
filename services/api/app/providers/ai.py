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
                 model: str | None = None, timeout: float | None = None, max_retries: int = 2):
        self.s = settings
        self.label = label
        self.base_url = base_url if base_url is not None else settings.ai_base_url
        self.api_key = api_key if api_key is not None else settings.ai_api_key
        self.model = model if model is not None else settings.ai_model
        self.timeout = timeout if timeout is not None else settings.ai_timeout_seconds
        self.max_retries = max_retries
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
                else:
                    self._record(False)
                    log.warning("ai provider rejected request status=%s", r.status_code)
                    raise ProviderError("ai_bad_request", "AI provider rejected the request.", 503)
            if attempt >= self.max_retries:
                self._record(False)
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
    """Try providers in order, once each (e.g. primary -> fallback). Failover on timeout, connection error,
    429, 402, 5xx, bad response or an open circuit. The result says which provider answered and the model id
    that provider reported; failed attempts are attached so the caller can be honest about what happened."""
    name = "chain"

    def __init__(self, providers: list[OpenAICompatProvider]):
        self.providers = providers

    def generate(self, messages, tools=None, timeout=None) -> AIResult:
        attempts: list[dict] = []
        last: ProviderError | None = None
        for p in self.providers:
            try:
                res = p.generate(messages, tools=tools)
            except ProviderError as e:
                attempts.append({"provider": p.label, "requested_model": p.model, "code": e.code})
                last = e
                continue
            res.provider_label, res.attempts = p.label, attempts
            return res
        raise ProviderError(last.code if last else "ai_disabled", "No AI provider answered.", 503, attempts)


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
                                          max_retries=0))
    return ProviderChain(chain) if chain else DisabledProvider()


def get_provider() -> AIProvider:
    global _provider
    if _provider is None:
        _provider = build_provider(get_settings())
    return _provider


def set_provider(p: AIProvider | None) -> None:
    global _provider
    _provider = p
