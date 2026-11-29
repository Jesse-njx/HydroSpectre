"""Contract, security and end-to-end API tests against a real (temporary SQLite) database."""
from __future__ import annotations

import gzip
import json

import numpy as np
from fastapi.testclient import TestClient

from conftest import ORIGIN, scenario_body


def decode_frame(resp):
    shape = tuple(int(x) for x in resp.headers["X-Frame-Shape"].split(","))
    raw = resp.content
    if raw[:2] == b"\x1f\x8b":  # some clients do not auto-decompress
        raw = gzip.decompress(raw)
    return np.frombuffer(raw, dtype="<f4").reshape(shape)


# ------------------------------------------------------------------ system
def test_health_ready_capabilities(app):
    c = TestClient(app)
    assert c.get("/healthz").json() == {"status": "ok"}
    r = c.get("/readyz")
    assert r.status_code == 200 and r.json()["checks"]["baseline_run"] == "ok"
    cap = c.get("/api/v1/capabilities").json()
    assert cap["ai"]["mode"] == "disabled" and cap["ai"]["live_available"] is False
    assert "key" not in json.dumps(cap).lower().replace("api_key", "")  # no secrets
    assert r.headers["X-Content-Type-Options"] == "nosniff"


def test_unauthenticated_requests_get_problem_details(app):
    c = TestClient(app)
    r = c.get("/api/v1/regions")
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")
    body = r.json()
    assert {"type", "title", "status", "detail", "instance", "code", "request_id"} <= body.keys()


# ------------------------------------------------------------------ auth
def test_demo_login_sets_httponly_cookie_and_logout_revokes(app):
    c = TestClient(app)
    r = c.post("/api/v1/auth/demo-login", json={"role": "viewer"}, headers={"Origin": ORIGIN})
    assert r.status_code == 200
    cookie = r.headers["set-cookie"]
    assert "HttpOnly" in cookie and "SameSite=lax" in cookie
    csrf = r.json()["csrf_token"]
    assert c.get("/api/v1/auth/session").json()["user"]["role"] == "viewer"
    assert c.post("/api/v1/auth/logout", headers={"Origin": ORIGIN}).status_code == 403  # no CSRF token
    assert c.post("/api/v1/auth/logout", headers={"Origin": ORIGIN, "X-CSRF-Token": csrf}).status_code == 204
    c2 = TestClient(app)
    c2.cookies.set("hs_session", cookie.split(";")[0].split("=", 1)[1])
    assert c2.get("/api/v1/auth/session").status_code == 401


def test_demo_login_rejects_unknown_role_and_foreign_origin(app):
    c = TestClient(app)
    assert c.post("/api/v1/auth/demo-login", json={"role": "root"}, headers={"Origin": ORIGIN}).status_code == 422
    assert c.post("/api/v1/auth/demo-login", json={"role": "admin"},
                  headers={"Origin": "https://evil.example"}).status_code == 403


def test_demo_login_is_rate_limited(app):
    from app.security.auth import login_limiter

    login_limiter.hits.clear()
    c = TestClient(app)
    codes = [c.post("/api/v1/auth/demo-login", json={"role": "viewer"}, headers={"Origin": ORIGIN}).status_code
             for _ in range(25)]
    assert codes[:20] == [200] * 20 and codes[-1] == 429
    login_limiter.hits.clear()


def test_csrf_and_origin_required_for_writes(analyst, region_id):
    body = scenario_body(region_id)
    r = analyst.c.post("/api/v1/scenarios", json=body, headers={"Origin": ORIGIN})
    assert r.status_code == 403 and r.json()["code"] == "csrf_failed"
    r = analyst.c.post("/api/v1/scenarios", json=body,
                       headers={"Origin": "https://evil.example", "X-CSRF-Token": analyst.csrf})
    assert r.status_code == 403 and r.json()["code"] == "bad_origin"


def test_roles_enforced_on_backend(viewer, analyst, region_id):
    r = viewer.post("/api/v1/scenarios", json=scenario_body(region_id))
    assert r.status_code == 403
    ds = {"external_id": "test:src", "title": "Test source", "url": "https://example.org/x", "license": "CC0",
          "kind": "vector"}
    assert analyst.post("/api/v1/data-sources", json=ds).status_code == 403
    assert viewer.post("/api/v1/admin/reset-demo").status_code == 403
    assert analyst.post("/api/v1/admin/reset-demo").status_code == 403


def test_admin_can_register_https_source_only(admin):
    bad = {"external_id": "test:ssrf", "title": "Internal", "url": "http://169.254.169.254/latest", "license": "CC0",
           "kind": "vector"}
    assert admin.post("/api/v1/data-sources", json=bad).status_code == 422
    ok = dict(bad, url="https://example.org/data.geojson", external_id="test:ok")
    r = admin.post("/api/v1/data-sources", json=ok)
    assert r.status_code == 201
    assert admin.post("/api/v1/data-sources", json=ok).status_code == 409


# ------------------------------------------------------------------ validation
def test_scenario_validation_errors(analyst, region_id):
    r = analyst.post("/api/v1/scenarios", json=scenario_body(region_id, duration_hours=500))
    assert r.status_code == 422 and r.json()["code"] == "validation_error"
    r = analyst.post("/api/v1/scenarios", json=scenario_body(region_id, current={"u_mps": 5, "v_mps": 0}))
    assert r.status_code == 422
    r = analyst.post("/api/v1/scenarios", json=scenario_body(region_id, exec="import os"))
    assert r.status_code == 422  # unknown fields are rejected
    land = scenario_body(region_id)
    land["source"] = dict(land["source"], lat=41.40, lon=-83.50)  # Ohio farmland
    r = analyst.post("/api/v1/scenarios", json=land)
    assert r.status_code == 422 and r.json()["code"] == "source_not_in_water"
    r = analyst.post("/api/v1/scenarios", json=scenario_body(region_id, duration_hours=71, frame_interval_hours=2))
    assert r.status_code == 422


def test_request_body_size_limit(analyst):
    r = analyst.c.post("/api/v1/scenarios", content=b"x" * 300_000,
                       headers={"Origin": ORIGIN, "X-CSRF-Token": analyst.csrf, "Content-Type": "application/json"})
    assert r.status_code == 413


# ------------------------------------------------------------------ simulation end to end
def run_scenario(api, region_id, **over):
    s = api.post("/api/v1/scenarios", json=scenario_body(region_id, **over))
    assert s.status_code == 201, s.text
    r = api.post("/api/v1/simulations", json={"scenario_id": s.json()["id"]})
    assert r.status_code == 202, r.text
    body = r.json()
    assert {"job_id", "status", "events_url", "run_id"} <= body.keys()
    job = api.wait_job(body["job_id"])
    assert job["status"] == "succeeded", job
    return s.json(), body["run_id"]


def test_simulation_end_to_end_and_frames(analyst, region_id):
    scen, run_id = run_scenario(analyst, region_id, duration_hours=24, frame_interval_hours=6)
    run = analyst.get(f"/api/v1/simulations/{run_id}").json()
    assert run["status"] == "succeeded" and run["frame_count"] == 5
    m = analyst.get(f"/api/v1/simulations/{run_id}/metrics").json()["metrics"]
    # two sources: 120 + 60 RU*km2/h for 24 h minus first-order decay
    assert 0 < m["mass_proxy"][-1] < 180 * 24
    fr = analyst.get(f"/api/v1/simulations/{run_id}/frames/4")
    assert fr.status_code == 200 and fr.headers["X-Frame-Dtype"] == "float32"
    arr = decode_frame(fr)
    assert arr.shape == (88, 192) and np.isfinite(arr).all() and arr.min() >= 0 and arr.max() > 0
    assert analyst.get(f"/api/v1/simulations/{run_id}/frames/99").status_code == 404


def test_parameters_really_change_the_result(analyst, region_id):
    _, east = run_scenario(analyst, region_id, duration_hours=24, frame_interval_hours=6,
                           wind={"speed_mps": 0, "direction_deg": 0}, current={"u_mps": 0.15, "v_mps": 0})
    _, west = run_scenario(analyst, region_id, duration_hours=24, frame_interval_hours=6,
                           wind={"speed_mps": 0, "direction_deg": 0}, current={"u_mps": -0.15, "v_mps": 0})
    ce = analyst.get(f"/api/v1/simulations/{east}/metrics").json()["metrics"]["centroid_ij"][-1]
    cw = analyst.get(f"/api/v1/simulations/{west}/metrics").json()["metrics"]["centroid_ij"][-1]
    assert ce[1] > cw[1] + 1  # eastward current pushes the centroid east


def test_idempotency_key_returns_same_job_and_conflicts_on_new_body(analyst, region_id):
    s = analyst.post("/api/v1/scenarios", json=scenario_body(region_id, duration_hours=6, frame_interval_hours=6)).json()
    h = {"Idempotency-Key": "abc-123"}
    a = analyst.post("/api/v1/simulations", json={"scenario_id": s["id"]}, headers=h)
    b = analyst.post("/api/v1/simulations", json={"scenario_id": s["id"]}, headers=h)
    assert a.status_code == b.status_code == 202 and a.json()["job_id"] == b.json()["job_id"]
    s2 = analyst.post("/api/v1/scenarios", json=scenario_body(region_id, duration_hours=6, frame_interval_hours=6)).json()
    c = analyst.post("/api/v1/simulations", json={"scenario_id": s2["id"]}, headers=h)
    assert c.status_code == 409 and c.json()["code"] == "idempotency_conflict"
    analyst.wait_job(a.json()["job_id"])


def test_sse_stream_and_resume(analyst, region_id):
    s = analyst.post("/api/v1/scenarios", json=scenario_body(region_id, duration_hours=12, frame_interval_hours=6)).json()
    job = analyst.post("/api/v1/simulations", json={"scenario_id": s["id"]}).json()
    analyst.wait_job(job["job_id"])
    with analyst.c.stream("GET", job["events_url"]) as r:
        assert r.headers["content-type"].startswith("text/event-stream")
        text = "".join(r.iter_text())
    events = [json.loads(line[6:]) for line in text.splitlines() if line.startswith("data: ")]
    seqs = [e["seq"] for e in events]
    assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)
    progress = [e["progress"] for e in events]
    assert progress == sorted(progress)
    assert [e["status"] for e in events].count("succeeded") == 1 and events[-1]["status"] == "succeeded"
    assert {"validating", "solving", "rendering", "complete"} <= {e["stage"] for e in events}
    # reconnect with Last-Event-ID: only later events are replayed
    with analyst.c.stream("GET", job["events_url"], headers={"Last-Event-ID": str(seqs[-2])}) as r:
        text2 = "".join(r.iter_text())
    again = [json.loads(line[6:]) for line in text2.splitlines() if line.startswith("data: ")]
    assert [e["seq"] for e in again] == [seqs[-1]]


def test_comparison_source_reduction_is_exactly_proportional(analyst, region_id):
    s = analyst.post("/api/v1/scenarios", json=scenario_body(region_id, duration_hours=24, frame_interval_hours=6)).json()
    r = analyst.post("/api/v1/comparisons", json={"baseline_scenario_id": s["id"],
                                                  "interventions": [{"kind": "source_reduction",
                                                                     "reduction_fraction": 0.3}]})
    assert r.status_code == 202
    job = analyst.wait_job(r.json()["job_id"])
    assert job["status"] == "succeeded"
    c = analyst.get(f"/api/v1/comparisons/{r.json()['comparison_id']}").json()
    assert c["status"] == "succeeded"
    s_ = c["result"]["summary"]
    assert abs(s_["final_mass_pct_change"] - (-30.0)) < 1e-3  # linear model, zero initial state
    assert c["result"]["aligned"][0]["mass_pct_change"] is None  # baseline is zero at T0 -> not computed
    d = analyst.get(f"/api/v1/comparisons/{c['id']}/difference/4")
    diff = decode_frame(d)
    assert diff.min() < 0 and diff.max() <= 1e-6
    rep = analyst.post("/api/v1/reports", json={"comparison_id": c["id"], "format": "json"})
    assert rep.status_code == 201
    doc = analyst.get(rep.json()["download_url"]).json()
    assert doc["baseline_run"]["seed"] == 42 and doc["model_version"].startswith("hs-adr")
    assert doc["intervention_run"]["frames_sha256"] and doc["comparison"]["metric_definition"]["combination_rule"]
    csv_rep = analyst.post("/api/v1/reports", json={"comparison_id": c["id"], "format": "csv"}).json()
    assert analyst.get(csv_rep["download_url"]).text.splitlines()[1].startswith("time_h")


def test_wetland_and_targeted_interventions(analyst, region_id):
    s = analyst.post("/api/v1/scenarios", json=scenario_body(region_id, duration_hours=24, frame_interval_hours=6)).json()
    r = analyst.post("/api/v1/comparisons", json={"baseline_scenario_id": s["id"], "interventions": [
        {"kind": "agricultural_runoff_reduction", "reduction_fraction": 0.4},
        {"kind": "wetland_buffer", "reduction_fraction": 0.5, "area_id": "maumee_bay"}]})
    job = analyst.wait_job(r.json()["job_id"])
    assert job["status"] == "succeeded"
    c = analyst.get(f"/api/v1/comparisons/{r.json()['comparison_id']}").json()
    applied = c["result"]["applied"]
    assert any(a.get("source_id") == "maumee" and a["intensity_after"] == 72.0 for a in applied)
    assert not any(a.get("source_id") == "detroit" for a in applied)  # municipal source untouched
    assert c["result"]["summary"]["final_mass_pct_change"] < -20
    bad = analyst.post("/api/v1/comparisons", json={"baseline_scenario_id": s["id"], "interventions": [
        {"kind": "wastewater_treatment_upgrade", "reduction_fraction": 0.3, "source_ids": ["nope"]}]})
    assert bad.status_code == 422 and bad.json()["code"] == "intervention_targets_nothing"


# ------------------------------------------------------------------ tenancy / IDOR
def test_other_workspace_cannot_read_or_use_resources(analyst, outsider, region_id):
    runs = analyst.get("/api/v1/simulations").json()["items"]
    seed_run = next(r for r in runs if r["is_seed"])
    assert outsider.get(f"/api/v1/simulations/{seed_run['id']}").status_code == 404
    assert outsider.get(f"/api/v1/simulations/{seed_run['id']}/frames/0").status_code == 404
    assert outsider.get(f"/api/v1/scenarios/{seed_run['scenario_id']}").status_code == 404
    assert outsider.post("/api/v1/simulations", json={"scenario_id": seed_run["scenario_id"]}).status_code == 404
    assert outsider.post("/api/v1/reports", json={"run_id": seed_run["id"], "format": "json"}).status_code == 404
    assert all(not r["is_seed"] for r in outsider.get("/api/v1/simulations").json()["items"])
    if seed_run.get("job_id"):
        assert outsider.get(f"/api/v1/jobs/{seed_run['job_id']}").status_code == 404


# ------------------------------------------------------------------ data
def test_observations_are_real_and_paginated(analyst, region_id):
    st = analyst.get(f"/api/v1/regions/{region_id}/stations").json()["items"]
    we2 = next(s for s in st if s["external_id"] == "WE2")
    page = analyst.get("/api/v1/observations", params={"region_id": region_id, "station_id": we2["id"],
                                                       "metric": "water_temperature", "limit": 5}).json()
    assert len(page["items"]) == 5 and page["next_cursor"]
    assert all(o["unit"] == "degC" and o["kind"] == "measured" and not o["is_sample"] for o in page["items"])
    nxt = analyst.get("/api/v1/observations", params={"region_id": region_id, "station_id": we2["id"],
                                                      "metric": "water_temperature", "limit": 5,
                                                      "cursor": page["next_cursor"]}).json()
    assert {o["id"] for o in nxt["items"]}.isdisjoint({o["id"] for o in page["items"]})
    assert analyst.get("/api/v1/observations", params={"region_id": region_id, "limit": 500}).status_code == 422
    assert analyst.get("/api/v1/observations", params={"region_id": region_id, "cursor": "!!"}).status_code == 400


def test_imagery_has_provenance_and_media_has_no_traversal(analyst, region_id):
    items = analyst.get("/api/v1/imagery", params={"region_id": region_id, "date": "2011-10-09"}).json()["items"]
    tc = next(i for i in items if i["product"] == "modis_aqua_truecolor")
    assert tc["source"]["license"] and tc["source"]["url"].startswith("https://")
    assert analyst.get(tc["url"]).headers["content-type"] == "image/webp"
    chl = next(i for i in items if i["product"] == "modis_aqua_chl_daily")
    assert chl["grid"]["unit"] == "mg m-3" and chl["limitations"]
    assert analyst.get("/api/v1/media/..%2F..%2Fprovenance.json").status_code == 404
    assert analyst.get("/api/v1/media/does-not-exist").status_code == 404


# ------------------------------------------------------------------ jobs: cancel / failure
def test_executor_cancel_and_failure_states(app, analyst):
    import threading

    from app.db import SessionLocal
    from app.jobs.executor import Executor, add_event
    from app.models import Job
    from app.services.seed import DEMO_USERS, DEMO_WS

    ex = Executor(1)
    gate = threading.Event()

    def make_job():
        with SessionLocal() as db:
            j = Job(workspace_id=DEMO_WS, created_by=DEMO_USERS["analyst"][0], kind="test", status="queued")
            db.add(j)
            db.flush()
            add_event(db, j, "queued", "queued", 0.0, "queued")
            return j.id

    def slow(ctx):
        gate.wait(5)
        for _ in range(50):
            ctx.check()
            ctx.progress("solving", 0.5, "working", force=True)
        return {}

    jid = make_job()
    ex.submit(jid, slow)
    analyst.post(f"/api/v1/jobs/{jid}/cancel")
    gate.set()
    final = analyst.wait_job(jid)
    assert final["status"] == "cancelled"

    def boom(ctx):
        raise RuntimeError("secret internal path /etc/passwd")

    jid2 = make_job()
    ex.submit(jid2, boom)
    final = analyst.wait_job(jid2)
    assert final["status"] == "failed" and "/etc/passwd" not in json.dumps(final)
    assert analyst.post(f"/api/v1/jobs/{jid2}/cancel").status_code == 409


# ------------------------------------------------------------------ admin reset determinism
def test_reset_demo_restores_identical_seed(admin, analyst, region_id):
    before = analyst.get("/api/v1/simulations").json()["items"]
    seed_before = next(r for r in before if r["is_seed"])
    run_scenario(analyst, region_id, duration_hours=6, frame_interval_hours=6)
    r = admin.post("/api/v1/admin/reset-demo")
    assert r.status_code == 200 and r.json()["runs_removed"] >= 1
    after = analyst.get("/api/v1/simulations").json()["items"]
    from app.services.seed import SEED_IV_RUN_ID

    # the seeded baseline and the seeded comparison's intervention run survive; the user's run is gone
    assert sorted(x["id"] for x in after) == sorted([seed_before["id"], SEED_IV_RUN_ID])
    after = [x for x in after if x["is_seed"]]
    assert after[0]["diagnostics"]["frames_sha256"] == seed_before["diagnostics"]["frames_sha256"]
    audit = admin.get("/api/v1/admin/audit").json()["items"]
    assert any(a["action"] == "admin.reset_demo" for a in audit)


def test_prod_refuses_default_session_secret(monkeypatch):
    import pytest as _pytest
    from app.config import Settings
    with _pytest.raises(ValueError):
        Settings(app_env="prod", session_secret="dev-insecure-session-secret-change-me")
    assert Settings(app_env="prod", session_secret="x" * 32).app_env == "prod"


def test_report_csv_cells_are_formula_safe():
    from app.services.reports import _csv_safe
    assert _csv_safe("=HYPERLINK(\"http://x\")") == "'=HYPERLINK(\"http://x\")"
    assert _csv_safe("@SUM(A1)") == "'@SUM(A1)"
    assert _csv_safe("-12.5") == "-12.5"  # numbers stay numbers
    assert _csv_safe("Baseline") == "Baseline"


def test_modis_initial_condition_seeds_the_field_and_unknown_dates_are_rejected(analyst, region_id):
    _, clean = run_scenario(analyst, region_id, duration_hours=6, frame_interval_hours=6)
    _, sat = run_scenario(analyst, region_id, duration_hours=6, frame_interval_hours=6,
                          initial_condition_id="modis-chl-2011-10-09")
    m0 = analyst.get(f"/api/v1/simulations/{clean}/metrics").json()["metrics"]["mass_proxy"][0]
    m1 = analyst.get(f"/api/v1/simulations/{sat}/metrics").json()["metrics"]["mass_proxy"][0]
    assert m0 == 0 and m1 > 0  # T+0 comes from the cached MODIS chl-a grid (chl/10)
    bad = analyst.post("/api/v1/scenarios", json=scenario_body(region_id, initial_condition_id="modis-chl-2000-01-01"))
    assert bad.status_code == 422
