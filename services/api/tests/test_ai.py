"""AI Commander: deterministic parser, strict tool validation, provider failure handling (no network)."""
from __future__ import annotations

import json

import httpx
import pytest

from app.config import Settings
from app.providers.ai import AIResult, OpenAICompatProvider, ProviderError, ToolCall, set_provider
from app.services import commander as cmd


def ctx(api):
    runs = api.get("/api/v1/simulations").json()["items"]
    seed = next(r for r in runs if r["is_seed"])
    region = api.get("/api/v1/regions").json()["items"][0]["id"]
    return {"region_id": region, "scenario_id": seed["scenario_id"], "run_id": seed["id"]}


@pytest.mark.parametrize("text,tool,args", [
    ("Show the western basin", "set_map_view", {"region": "western_basin"}),
    ("Run a 72-hour simulation with stronger westward currents", "run_simulation",
     {"duration_hours": 72, "current_u_mps": -0.15}),
    ("Compare a 30% source reduction against the baseline", "compare_interventions",
     {"interventions": [{"kind": "source_reduction", "reduction_fraction": 0.3}]}),
    ("Explain the assumptions", "describe_result", {"topic": "assumptions"}),
    ("hide the satellite layer", "set_layer", {"layer": "satellite", "visible": False}),
    ("go to hour 36", "seek_time", {"hour": 36.0}),
])
def test_deterministic_parser_presets(text, tool, args):
    calls, _ = cmd.parse_command(text)
    assert calls and calls[0][0] == tool
    for k, v in args.items():
        assert calls[0][1][k] == v


def test_command_endpoint_deterministic_mode(analyst):
    r = analyst.post("/api/v1/ai/command", json={"message": "Compare a 30% source reduction against the baseline",
                                                 "context": ctx(analyst)})
    assert r.status_code == 200
    body = r.json()
    assert body["mode"] == "deterministic" and "Deterministic" in body["labels"]["mode"]
    a = body["actions"][0]
    assert a["tool"] == "compare_interventions" and a["status"] == "ready" and a["requires_confirmation"]


def test_out_of_range_parameters_are_rejected_not_clamped(analyst):
    body = analyst.post("/api/v1/ai/command", json={"message": "Run a 500-hour simulation",
                                                    "context": ctx(analyst)}).json()
    a = body["actions"][0]
    assert a["status"] == "invalid" and any("duration_hours" in e for e in a["errors"])


def test_viewer_write_actions_are_forbidden(viewer):
    body = viewer.post("/api/v1/ai/command", json={"message": "Run a 24-hour simulation",
                                                   "context": ctx(viewer)}).json()
    assert body["actions"][0]["status"] == "forbidden"


def test_describe_uses_real_run_statistics(analyst):
    c = ctx(analyst)
    body = analyst.post("/api/v1/ai/describe", json={"topic": "current_run", "run_id": c["run_id"]}).json()
    m = analyst.get(f"/api/v1/simulations/{c['run_id']}/metrics").json()["metrics"]
    assert f"{m['mass_proxy'][-1]:.1f}" in body["text"]
    assert body["references"][0]["id"] == c["run_id"] and body["ai_polished"] is False


def test_context_from_other_workspace_is_rejected(analyst, outsider):
    c = ctx(analyst)
    c2 = dict(c, region_id=c["region_id"])
    r = outsider.post("/api/v1/ai/command", json={"message": "Explain the assumptions", "context": c2})
    assert r.status_code == 404


class FakeProvider:
    name = "fake"

    def __init__(self, result=None, error=None):
        self.result, self.error, self.calls = result, error, 0

    def generate(self, messages, tools=None, timeout=None):
        self.calls += 1
        if self.error:
            raise self.error
        return self.result


def test_live_mode_validates_tool_calls_and_blocks_unknown_tools(analyst):
    fake = FakeProvider(AIResult(content="Running.", tool_calls=[
        ToolCall("run_simulation", json.dumps({"duration_hours": 48, "current_u_mps": -0.15})),
        ToolCall("execute_sql", json.dumps({"q": "drop table users"})),
        ToolCall("set_layer", "{not json"),
    ]))
    set_provider(fake)
    try:
        body = analyst.post("/api/v1/ai/command", json={"message": "anything", "context": ctx(analyst)}).json()
    finally:
        set_provider(None)
    assert body["mode"] == "live"
    st = [(a["tool"], a["status"]) for a in body["actions"]]
    assert st == [("run_simulation", "ready"), ("execute_sql", "invalid"), ("set_layer", "invalid")]


def test_provider_errors_fall_back_to_labelled_deterministic_parser(analyst):
    set_provider(FakeProvider(error=ProviderError("ai_timeout", "timed out")))
    try:
        body = analyst.post("/api/v1/ai/command", json={"message": "Show the western basin",
                                                        "context": ctx(analyst)}).json()
    finally:
        set_provider(None)
    assert body["mode"] == "deterministic" and "ai_timeout" in body["note"]
    assert body["actions"][0]["tool"] == "set_map_view"


def _settings():
    return Settings(ai_mode="live", ai_base_url="https://ai.example.test/v1", ai_api_key="sk-test-not-real",
                    ai_model="m", ai_timeout_seconds=1)


def test_openai_adapter_retries_429_then_succeeds_and_respects_retry_after():
    n = {"i": 0}
    sleeps = []

    def handler(req: httpx.Request):
        n["i"] += 1
        assert req.headers["authorization"] == "Bearer sk-test-not-real"
        if n["i"] == 1:
            return httpx.Response(429, headers={"Retry-After": "2"})
        return httpx.Response(200, json={"choices": [{"message": {"content": "", "tool_calls": [
            {"function": {"name": "set_map_view", "arguments": "{\"region\":\"western_basin\"}"}}]}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}})

    p = OpenAICompatProvider(_settings(), transport=httpx.MockTransport(handler), sleep=sleeps.append)
    res = p.generate([{"role": "user", "content": "x"}])
    assert res.tool_calls[0].name == "set_map_view" and res.usage["total_tokens"] == 15
    assert n["i"] == 2 and sleeps and sleeps[0] >= 2


def test_openai_adapter_gives_up_after_two_retries_on_timeout():
    n = {"i": 0}

    def handler(req):
        n["i"] += 1
        raise httpx.ReadTimeout("slow", request=req)

    p = OpenAICompatProvider(_settings(), transport=httpx.MockTransport(handler), sleep=lambda s: None)
    with pytest.raises(ProviderError) as e:
        p.generate([{"role": "user", "content": "x"}])
    assert e.value.code == "ai_timeout" and n["i"] == 3


def test_openai_adapter_does_not_retry_4xx_and_circuit_opens():
    n = {"i": 0}

    def handler(req):
        n["i"] += 1
        return httpx.Response(400, json={"error": "bad"})

    p = OpenAICompatProvider(_settings(), transport=httpx.MockTransport(handler), sleep=lambda s: None)
    for _ in range(3):
        with pytest.raises(ProviderError):
            p.generate([{"role": "user", "content": "x"}])
    assert n["i"] == 3
    with pytest.raises(ProviderError) as e:
        p.generate([{"role": "user", "content": "x"}])
    assert e.value.code == "ai_circuit_open" and n["i"] == 3


def test_polish_rejects_changed_numbers():
    tmpl = "Mass proxy reached 120.5 RU*km2 at T+72h."
    assert cmd.numbers_preserved(tmpl, "By hour 72 (T+72h) the proxy hit 120.5 RU*km2.") is False
    assert cmd.numbers_preserved(tmpl, "At T+72h the mass proxy was 120.5 RU*km2.") is True
    bad = FakeProvider(AIResult(content="The mass proxy reached 999 RU*km2 at T+72h."))
    assert cmd.polish(bad, tmpl) == (tmpl, False)


def test_unconfigured_live_mode_reports_disabled(app):
    from fastapi.testclient import TestClient

    cap = TestClient(app).get("/api/v1/capabilities").json()
    assert cap["ai"]["live_available"] is False


# ---- provider chain: primary (short timeout, no retries) -> fallback once -> rule parser ----

def _chain_settings():
    return Settings(ai_mode="live", ai_base_url="https://primary.example.test/v1", ai_api_key="sk-primary-not-real",
                    ai_model="requested-primary", ai_fallback_base_url="https://fallback.example.test/v1",
                    ai_fallback_api_key="sk-fallback-not-real", ai_fallback_model="requested-fallback",
                    ai_primary_timeout_seconds=1, ai_fallback_timeout_seconds=1)


def _ok(model_reported: str):
    return httpx.Response(200, json={"model": model_reported, "choices": [{"message": {"content": "", "tool_calls": [
        {"function": {"name": "set_map_view", "arguments": "{\"region\":\"western_basin\"}"}}]}}]})


def test_chain_primary_timeout_then_fallback_answers_and_reports_its_model(analyst):
    from app.providers.ai import build_provider
    hits = {"primary": 0, "fallback": 0}

    def handler(req: httpx.Request):
        if req.url.host == "primary.example.test":
            hits["primary"] += 1
            raise httpx.ReadTimeout("slow", request=req)
        hits["fallback"] += 1
        assert req.headers["authorization"] == "Bearer sk-fallback-not-real"
        return _ok("model-id-reported-by-server")

    chain = build_provider(_chain_settings(), transport=httpx.MockTransport(handler), sleep=lambda s: None)
    set_provider(chain)
    try:
        body = analyst.post("/api/v1/ai/command", json={"message": "anything", "context": ctx(analyst)}).json()
    finally:
        set_provider(None)
    assert hits == {"primary": 1, "fallback": 1}  # no retries on the primary
    assert body["mode"] == "live"
    assert body["answered_by"]["by"] == "fallback"
    # the model id shown is the one the server reported, not the one requested
    assert body["answered_by"]["model"] == "model-id-reported-by-server"
    assert "model-id-reported-by-server" in body["labels"]["mode"] and "Fallback model" in body["labels"]["mode"]
    assert "ai_timeout" in body["note"]
    assert body["actions"][0]["tool"] == "set_map_view"


def test_chain_primary_answers_without_touching_fallback(analyst):
    from app.providers.ai import build_provider
    hits = {"fallback": 0}

    def handler(req: httpx.Request):
        if req.url.host == "fallback.example.test":
            hits["fallback"] += 1
        return _ok("primary-served-model")

    set_provider(build_provider(_chain_settings(), transport=httpx.MockTransport(handler)))
    try:
        body = analyst.post("/api/v1/ai/command", json={"message": "x", "context": ctx(analyst)}).json()
    finally:
        set_provider(None)
    assert body["answered_by"]["by"] == "primary" and body["answered_by"]["model"] == "primary-served-model"
    assert hits["fallback"] == 0 and body["note"] is None


def test_chain_fallback_402_goes_to_rules_with_note_and_is_skipped_afterwards(analyst):
    from app.providers.ai import build_provider
    hits = {"primary": 0, "fallback": 0}

    def handler(req: httpx.Request):
        if req.url.host == "primary.example.test":
            hits["primary"] += 1
            return httpx.Response(503)
        hits["fallback"] += 1
        return httpx.Response(402, json={"error": "insufficient credit"})

    set_provider(build_provider(_chain_settings(), transport=httpx.MockTransport(handler), sleep=lambda s: None))
    try:
        first = analyst.post("/api/v1/ai/command", json={"message": "Show the western basin",
                                                         "context": ctx(analyst)}).json()
        second = analyst.post("/api/v1/ai/command", json={"message": "Show the western basin",
                                                          "context": ctx(analyst)}).json()
    finally:
        set_provider(None)
    for body in (first, second):
        assert body["mode"] == "deterministic" and body["answered_by"]["by"] == "rules"
        assert body["actions"][0]["tool"] == "set_map_view"
        assert "rule parser" in body["note"]
    assert "fallback: ai_payment_required" in first["note"]
    assert "primary: ai_upstream_error" in first["note"]
    # 402 is cached: the fallback is not called again during the cool-down
    assert hits["fallback"] == 1 and "fallback: ai_circuit_open" in second["note"]


def test_capabilities_list_fallback_configuration(app):
    from fastapi.testclient import TestClient
    cap = TestClient(app).get("/api/v1/capabilities").json()["ai"]
    assert cap["fallback_model"]["configured"] is False and cap["primary"]["configured"] is False
    assert cap["chain"][-1] == "rules"
    assert "key" not in json.dumps(cap).lower()
