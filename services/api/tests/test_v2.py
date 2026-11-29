"""v2 backend: operator console summary, live wind (mocked transport, no network) and the HTML decision brief."""
from __future__ import annotations

import json

import httpx
import pytest

from app.config import get_settings
from app.services import weather


# ------------------------------------------------------------------ console
def test_console_kpis_are_computed_from_stored_data(analyst):
    r = analyst.get("/api/v1/console")
    assert r.status_code == 200
    d = r.json()
    k = {x["id"]: x for x in d["kpis"]}
    seed = next(x for x in analyst.get("/api/v1/simulations").json()["items"] if x["is_seed"])
    assert k["baseline_peak_area"]["value"] == round(seed["stats"]["peak_affected_area_km2"])
    assert all(x["how"] for x in d["kpis"])  # every card says how it is computed
    # measured rule: WE6 has a cached particulate microcystin sample of 15.4 ug/L (>= 8 ug/L criterion)
    assert k["microcystin_sites"]["value"] >= 1
    assert any(a["id"] == "mc:WE6" and a["link"] == "/field?station=WE6&metric=particulate_microcystin" for a in d["attention"])
    # every attention row links to a real page
    assert all(a["link"].startswith(("/field", "/mission", "/interventions")) for a in d["attention"])


def test_console_best_reduction_comes_from_the_seeded_comparison_then_the_best_one(admin, analyst, region_id):
    from app.services.seed import SEED_CMP_ID, SEED_SCENARIO_ID

    admin.post("/api/v1/admin/reset-demo", json={})
    # the demo seeds one finished comparison, and a reset keeps it, so the KPI is never empty for a visitor
    seeded = analyst.get(f"/api/v1/comparisons/{SEED_CMP_ID}").json()
    assert seeded["status"] == "succeeded"
    k = {x["id"]: x for x in analyst.get("/api/v1/console").json()["kpis"]}
    assert k["best_reduction"]["value"] == round(seeded["result"]["summary"]["final_mass_pct_change"], 1)
    assert k["best_reduction"]["link"] == f"/interventions?cmp={SEED_CMP_ID}"

    j = analyst.post("/api/v1/comparisons", json={"baseline_scenario_id": SEED_SCENARIO_ID, "interventions": [
        {"kind": "source_reduction", "reduction_fraction": 0.9}]}).json()
    assert analyst.wait_job(j["job_id"])["status"] == "succeeded"
    cmp = analyst.get(f"/api/v1/comparisons/{j['comparison_id']}").json()
    assert cmp["result"]["summary"]["final_mass_pct_change"] < seeded["result"]["summary"]["final_mass_pct_change"]
    k = {x["id"]: x for x in analyst.get("/api/v1/console").json()["kpis"]}
    assert k["best_reduction"]["value"] == round(cmp["result"]["summary"]["final_mass_pct_change"], 1)
    assert k["best_reduction"]["link"] == f"/interventions?cmp={j['comparison_id']}"

    r = admin.post("/api/v1/admin/reset-demo", json={}).json()
    assert r["comparisons_removed"] >= 1
    assert analyst.get(f"/api/v1/comparisons/{j['comparison_id']}").status_code == 404
    assert analyst.get(f"/api/v1/comparisons/{SEED_CMP_ID}").json()["status"] == "succeeded"


def test_console_requires_session(app):
    from fastapi.testclient import TestClient

    assert TestClient(app).get("/api/v1/console").status_code == 401


# ------------------------------------------------------------------ live wind
@pytest.fixture
def live_weather(monkeypatch):
    monkeypatch.setattr(get_settings(), "weather_live", True)
    yield
    weather.set_transport(None)


def _om(handler):
    weather.set_transport(httpx.MockTransport(handler))


def test_live_wind_parses_open_meteo_and_caches(analyst, live_weather):
    calls = []

    def h(req: httpx.Request):
        calls.append(req)
        return httpx.Response(200, json={"latitude": 41.7, "longitude": -83.0,
                                         "current_units": {"time": "iso8601", "wind_speed_10m": "m/s"},
                                         "current": {"time": "2026-11-28T15:00", "interval": 900,
                                                     "wind_speed_10m": 6.34, "wind_direction_10m": 251}})

    _om(h)
    d = analyst.get("/api/v1/weather/wind").json()
    assert d["available"] is True and d["speed_mps"] == 6.3 and d["direction_deg"] == 251
    assert d["observed_at"].startswith("2026-11-28T15:00") and d["kind"] == "model_analysis"
    assert "Open-Meteo" in d["source"]["name"] and d["cached"] is False
    q = dict(calls[0].url.params)
    assert q["wind_speed_unit"] == "ms" and "wind_direction_10m" in q["current"]
    assert "key" not in str(calls[0].url).lower()  # keyless
    d2 = analyst.get("/api/v1/weather/wind").json()
    assert d2["cached"] is True and len(calls) == 1


@pytest.mark.parametrize("handler,reason", [
    (lambda r: (_ for _ in ()).throw(httpx.ConnectTimeout("t")), "timeout"),
    (lambda r: (_ for _ in ()).throw(httpx.ConnectError("down")), "network_error"),
    (lambda r: httpx.Response(503, text="busy"), "provider_error"),
    (lambda r: httpx.Response(200, json={"current": {"time": "2026-11-28T15:00"}}), "bad_response"),
    (lambda r: httpx.Response(200, json={"current": {"time": "2026-11-28T15:00", "wind_speed_10m": 400,
                                                     "wind_direction_10m": 10}}), "implausible_value"),
])
def test_live_wind_failures_are_reported_never_invented(analyst, live_weather, handler, reason):
    _om(handler)
    d = analyst.get("/api/v1/weather/wind").json()
    assert d["available"] is False and d["reason"] == reason
    assert "speed_mps" not in d and "direction_deg" not in d


def test_live_wind_disabled_says_so(analyst):
    weather.clear_cache()
    d = analyst.get("/api/v1/weather/wind").json()
    assert d["available"] is False and d["reason"] == "disabled"


# ------------------------------------------------------------------ decision brief
def test_html_decision_brief_uses_the_comparison_numbers(analyst, region_id):
    from app.services.seed import SEED_SCENARIO_ID

    j = analyst.post("/api/v1/comparisons", json={"baseline_scenario_id": SEED_SCENARIO_ID, "interventions": [
        {"kind": "agricultural_runoff_reduction", "reduction_fraction": 0.4}]}).json()
    assert analyst.wait_job(j["job_id"])["status"] == "succeeded"
    cmp = analyst.get(f"/api/v1/comparisons/{j['comparison_id']}").json()
    r = analyst.post("/api/v1/reports", json={"comparison_id": j["comparison_id"], "format": "html"})
    assert r.status_code == 201, r.text
    dl = analyst.get(r.json()["download_url"] + "?inline=true")
    assert dl.status_code == 200 and dl.headers["content-type"].startswith("text/html")
    assert "script-src" not in dl.headers["content-security-policy"] and "<script" not in dl.text
    assert dl.headers["x-frame-options"] == "SAMEORIGIN" and dl.headers["content-disposition"].startswith("inline")
    s = cmp["result"]["summary"]
    last = cmp["result"]["aligned"][-1]
    html = dl.text
    assert f"{s['final_mass_pct_change']:+.1f}%" in html
    assert f"{last['baseline_mass']:,.0f}" in html and f"{last['intervention_mass']:,.0f}" in html
    assert "hs-adr" in html and "seed 42" in html
    for phrase in ("Transport proxy", "Relative units", "Not a forecast", "Linear in the source"):
        assert phrase in html
    assert "<polyline" in html  # mass proxy chart for both runs
    # Maumee load is cut 40 %: 120 -> 72 RU*km2/h, shown in the parameter table
    assert "120.0 RU*km2/h" in html and "72.0 RU*km2/h" in html


def test_html_brief_needs_a_comparison(analyst):
    seed = next(x for x in analyst.get("/api/v1/simulations").json()["items"] if x["is_seed"])
    r = analyst.post("/api/v1/reports", json={"run_id": seed["id"], "format": "html"})
    assert r.status_code == 422
    assert json.loads(r.text)["status"] == 422
