"""Idempotent, deterministic seed. Every seeded row has a uuid5 ID derived from a stable name,
so a fresh start and a Reset Demo always produce identical demo state."""
from __future__ import annotations

import json
import shutil
import uuid
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import utcnow
from ..models import (Comparison, DataSource, ImageryAsset, Intervention, MediaAsset, Observation, Region, Scenario,
                      SimulationRun, Station, User, Workspace, WorkspaceMember)
from .region import load_region_grid, validate_presets
from .simulation import INTERVENTION_CATALOG, input_hash, run_dir

NS = uuid.UUID("6f1d3a52-4b8e-4c55-9a0e-6b2f5d9e7a10")


def sid(name: str) -> str:
    return str(uuid.uuid5(NS, name))


DEMO_WS = sid("workspace:lake-erie-demo")
OTHER_WS = sid("workspace:other-agency")
REGION_ID = sid("region:lake-erie")
SEED_SCENARIO_ID = sid("scenario:baseline-default")
SEED_RUN_ID = sid("run:baseline-default")
# A seeded comparison, so the Intervention Studio, the "best reduction" KPI and the decision brief are never empty
# for a demo visitor (a Viewer cannot run a comparison). Its rows are not is_seed: "the" baseline is the is_seed run.
SEED_IV_SCENARIO_ID = sid("scenario:seed-intervention")
SEED_IV_RUN_ID = sid("run:seed-intervention")
SEED_CMP_ID = sid("comparison:seed-default")
SEED_INTERVENTIONS = [{"kind": "agricultural_runoff_reduction", "reduction_fraction": 0.4}]
SEED_KEEP = (SEED_IV_SCENARIO_ID, SEED_IV_RUN_ID, SEED_CMP_ID)
DEMO_USERS = {
    "viewer": (sid("user:demo-viewer"), "demo-viewer", "Demo Viewer (sample role)"),
    "analyst": (sid("user:demo-analyst"), "demo-analyst", "Demo Analyst (sample role)"),
    "admin": (sid("user:demo-admin"), "demo-admin", "Demo Admin (sample role)"),
}
OTHER_ANALYST = (sid("user:other-analyst"), "other-analyst", "Other Agency Analyst (sample role)")

DEFAULT_PARAMS = {
    "region_id": REGION_ID,
    "name": "Baseline - western basin spring load",
    "source": {"id": "maumee", "name": "Maumee River mouth (Toledo, OH)", "kind": "agricultural_tributary",
               "lat": 41.715, "lon": -83.40, "intensity": 120.0, "radius_m": 4000.0},
    "additional_sources": [{"id": "detroit", "name": "Detroit River mouth", "kind": "municipal_point",
                            "lat": 42.02, "lon": -83.13, "intensity": 60.0, "radius_m": 4000.0}],
    "initial_condition_id": None,
    "wind": {"speed_mps": 5.0, "direction_deg": 225.0},
    "wind_drift_factor": 0.02,
    "current": {"u_mps": 0.02, "v_mps": 0.0},
    "diffusion_m2s": 50.0,
    "decay_per_s": 2e-6,
    "duration_hours": 72,
    "frame_interval_hours": 2,
    "threshold_ru": 1.0,
    "wetland_zones": [],
    "seed": 42,
}

FIXED_TS = datetime(2026, 1, 1, tzinfo=timezone.utc)  # stable timestamp for seeded rows


def _parse_ts(s: str | None) -> datetime | None:
    if not s:
        return None
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def _upsert(db: Session, model, id_: str, **fields):
    row = db.get(model, id_)
    if row is None:
        row = model(id=id_, **fields)
        db.add(row)
    else:
        for k, v in fields.items():
            setattr(row, k, v)
    return row


def seed_all(db: Session, compute_baseline: bool = True) -> dict:
    validate_presets()
    fx = get_settings().fixtures_dir
    prov = json.loads((fx / "provenance.json").read_text())["records"]
    src_ids = {}
    for r in prov:
        kind = ("vector" if r["id"].startswith("ne:") else "satellite" if r["id"].startswith(("gibs:modis", "erddap"))
                else "raster" if r["id"].startswith("gibs:bluemarble") else "observations" if r["id"].startswith("glerl")
                else "buoy" if r["id"].startswith("ndbc") else "photo")
        src_ids[r["id"]] = sid("source:" + r["id"])
        _upsert(db, DataSource, src_ids[r["id"]], external_id=r["id"],
                title=r.get("title") or r["id"], publisher=r.get("publisher", ""),
                url=r.get("landing_page") or r["url"], license=r["license"], license_url=r.get("license_url", ""),
                kind=kind, retrieved_at=_parse_ts(r.get("retrieved_at")), checksum=r.get("sha256", ""),
                metadata_json={k: v for k, v in r.items() if k in ("captured_at", "author", "credit", "bbox_epsg3857")}
                | {"download_url": r["url"]})
    db.flush()

    g = load_region_grid()
    _upsert(db, Region, REGION_ID, slug="lake-erie", name="Lake Erie", bounds=g.meta["bounds"],
            water_geometry=g.meta["outline_geojson"], projection=g.meta["projection"],
            grid=g.meta["grid"] | {"mask_checksum_sha256": g.meta["mask_checksum_sha256"]},
            source_id=src_ids["ne:ne_10m_lakes"])

    _upsert(db, Workspace, DEMO_WS, slug="lake-erie-demo", name="Lake Erie Demo Workspace", is_demo=True,
            created_at=FIXED_TS)
    _upsert(db, Workspace, OTHER_WS, slug="other-agency", name="Other Agency (isolation test)", is_demo=True,
            created_at=FIXED_TS)
    for role, (uid, handle, name) in DEMO_USERS.items():
        _upsert(db, User, uid, handle=handle, display_name=name, role=role, is_demo=True, created_at=FIXED_TS)
        _upsert(db, WorkspaceMember, sid(f"member:{handle}"), workspace_id=DEMO_WS, user_id=uid)
    uid, handle, name = OTHER_ANALYST
    _upsert(db, User, uid, handle=handle, display_name=name, role="analyst", is_demo=True, created_at=FIXED_TS)
    _upsert(db, WorkspaceMember, sid(f"member:{handle}"), workspace_id=OTHER_WS, user_id=uid)
    db.flush()

    # stations + observations (real GLERL data)
    st = json.loads((fx / "stations_glerl.json").read_text())
    media_for = {"WE2": "glerl_sampling_2014", "WE4": "glerl_buoy_2015", "WE6": "glerl_lab_2015",
                 "WE8": "glerl_beaker_2017", "WE9": "glerl_lrauv_2021", "WE12": "bloom_shore_kelleys",
                 "WE13": "gwfo_buoy", "WE16": "erie_shoreline"}
    st_ids = {}
    for s in st["stations"]:
        st_ids[s["external_id"]] = sid("station:glerl:" + s["external_id"])
        _upsert(db, Station, st_ids[s["external_id"]], region_id=REGION_ID, external_id=s["external_id"],
                name=s["name"], kind=s["kind"], lat=s["lat"], lon=s["lon"], source_id=src_ids[s["source_id"]],
                media_key=media_for.get(s["external_id"]))
    db.flush()
    existing = set(db.scalars(select(Observation.id)))
    for o in st["observations"]:
        oid = sid(f"obs:{o['station']}:{o['metric']}:{o['observed_at']}")
        if oid in existing:
            continue
        existing.add(oid)
        db.add(Observation(id=oid, station_id=st_ids[o["station"]], metric=o["metric"], value=o["value"],
                           unit=o["unit"], observed_at=_parse_ts(o["observed_at"]), quality_flag=o["quality_flag"],
                           source_id=src_ids[st["source_id"]], is_sample=False))
    buoy = json.loads((fx / "ndbc_45005_events.json").read_text())
    bst = sid("station:ndbc:45005")
    _upsert(db, Station, bst, region_id=REGION_ID, external_id="45005", name=buoy["station"]["name"], kind="buoy",
            lat=buoy["station"]["lat"], lon=buoy["station"]["lon"], source_id=src_ids["ndbc:45005:2019"],
            media_key="gwfo_buoy")
    db.flush()
    for d, ev in buoy["events"].items():
        for rec in ev["records"]:
            for metric, unit, key in (("water_temperature", "degC", "water_temp_c"), ("wind_speed", "m/s", "wind_speed_mps"),
                                      ("wind_direction", "deg_from", "wind_dir_deg")):
                if rec[key] is None:
                    continue
                oid = sid(f"obs:45005:{metric}:{rec['time']}")
                if oid in existing:
                    continue
                existing.add(oid)
                db.add(Observation(id=oid, station_id=bst, metric=metric, value=rec[key], unit=unit,
                                   observed_at=_parse_ts(rec["time"]), quality_flag="ndbc_historical_qc",
                                   source_id=src_ids[ev["source_id"]], is_sample=False))

    # imagery + media
    events = json.loads((fx / "imagery" / "events.json").read_text())["events"]
    for ev in events:
        d = ev["date"]
        _upsert(db, ImageryAsset, sid(f"imagery:truecolor:{d}"), region_id=REGION_ID,
                source_id=src_ids[f"gibs:modis_aqua_truecolor:{d}"], captured_at=_parse_ts(d + "T18:00:00Z"),
                product="modis_aqua_truecolor", asset_path=f"media/truecolor_{d}.webp",
                metadata_json={k: ev["truecolor"][k] for k in ("sensor", "product", "resolution", "bbox", "crs")}
                | {"event_title": ev["title"], "event_summary": ev["summary"], "date": d,
                   "capture_time_note": "MODIS Aqua daytime overpass (~1:30 pm local); exact time not recorded"})
        for kind in ("chl_daily", "chl_8day"):
            prod = "erdMH1chla1day" if kind == "chl_daily" else "erdMH1chla8day"
            _upsert(db, ImageryAsset, sid(f"imagery:{kind}:{d}"), region_id=REGION_ID,
                    source_id=src_ids[f"erddap:{prod}:{d}"], captured_at=_parse_ts(ev[kind]["time"]),
                    product=f"modis_aqua_{kind}", asset_path=f"imagery/events.json#{d}/{kind}",
                    metadata_json={"unit": "mg m-3", "resolution": "4.64 km (0.0417 deg)", "valid_cells": ev[kind]["valid_cells"],
                                   "stats": ev[kind]["stats"], "date": d, "sensor": "MODIS (Aqua)",
                                   "product": "NASA OBPG L3 SMI chlorophyll-a (OC3)"})
    manifest = json.loads((fx / "media_manifest.json").read_text())
    for key, m in manifest.items():
        _upsert(db, MediaAsset, sid("media:" + key), key=key, source_id=src_ids[m["source_id"]],
                asset_path=f"media/{key}.webp", kind=m["kind"], metadata_json=m)

    for iv in INTERVENTION_CATALOG:
        _upsert(db, Intervention, sid("intervention:" + iv["kind"]), kind=iv["kind"], name=iv["name"],
                parameter_schema={"reduction_fraction": {"type": "number", "minimum": 0, "maximum": 0.95},
                                  "targets": iv["targets"], "effect": iv["effect"]},
                description=iv["description"])
    db.flush()

    # baseline scenario + precomputed run (deterministic ID; recomputed only if missing or stale)
    params = dict(DEFAULT_PARAMS)
    seed = params.pop("seed")
    scen = _upsert(db, Scenario, SEED_SCENARIO_ID, workspace_id=DEMO_WS, region_id=REGION_ID,
                   name=params["name"], params_json=params, seed=seed, created_by=DEMO_USERS["analyst"][0],
                   version=1, is_seed=True, created_at=FIXED_TS, deleted_at=None)
    h = input_hash(params, seed)
    run = db.get(SimulationRun, SEED_RUN_ID)
    stale = (run is None or run.input_hash != h or run.status != "succeeded"
             or not (run_dir(SEED_RUN_ID) / "frames.f32").exists())
    if run is None:
        from ..model.solver import MODEL_VERSION

        run = SimulationRun(id=SEED_RUN_ID, scenario_id=scen.id, workspace_id=DEMO_WS, status="queued",
                            model_version=MODEL_VERSION, input_hash=h, is_seed=True, created_at=FIXED_TS)
        db.add(run)
    run.input_hash, run.deleted_at = h, None
    db.commit()
    if stale and compute_baseline:
        run.status = "queued"
        db.commit()
        from .jobs_service import execute_run

        execute_run(SEED_RUN_ID, None)
    cmp_recomputed = _seed_comparison(db, params, seed, compute_baseline)
    return {"scenario_id": SEED_SCENARIO_ID, "run_id": SEED_RUN_ID, "comparison_id": SEED_CMP_ID,
            "recomputed": bool(stale and compute_baseline), "comparison_recomputed": cmp_recomputed}


def _seed_comparison(db: Session, params: dict, seed: int, compute: bool) -> bool:
    """Baseline vs a 40% agricultural-runoff cut, computed by the real solver like any user comparison."""
    from ..model.solver import MODEL_VERSION
    from .simulation import COMBINATION_RULE, apply_interventions, compare_metrics

    new_params, applied = apply_interventions(params, SEED_INTERVENTIONS)
    new_params["name"] = "Intervention: agricultural runoff reduction (40%)"
    _upsert(db, Scenario, SEED_IV_SCENARIO_ID, workspace_id=DEMO_WS, region_id=REGION_ID, name=new_params["name"],
            params_json=new_params, seed=seed, created_by=DEMO_USERS["analyst"][0], version=1, is_seed=False,
            derived_from_id=SEED_SCENARIO_ID, created_at=FIXED_TS, deleted_at=None)
    h = input_hash(new_params, seed)
    iv = db.get(SimulationRun, SEED_IV_RUN_ID)
    stale = (iv is None or iv.input_hash != h or iv.status != "succeeded"
             or not (run_dir(SEED_IV_RUN_ID) / "frames.f32").exists())
    if iv is None:
        iv = SimulationRun(id=SEED_IV_RUN_ID, scenario_id=SEED_IV_SCENARIO_ID, workspace_id=DEMO_WS, status="queued",
                           model_version=MODEL_VERSION, input_hash=h, is_seed=False, created_at=FIXED_TS)
        db.add(iv)
    iv.input_hash, iv.deleted_at = h, None
    db.commit()
    if stale and compute:
        iv.status = "queued"
        db.commit()
        from .jobs_service import execute_run

        execute_run(SEED_IV_RUN_ID, None)
    db.expire_all()
    base, iv = db.get(SimulationRun, SEED_RUN_ID), db.get(SimulationRun, SEED_IV_RUN_ID)
    done = base.status == "succeeded" and iv.status == "succeeded" and base.metrics_json and iv.metrics_json
    _upsert(db, Comparison, SEED_CMP_ID, workspace_id=DEMO_WS, baseline_scenario_id=SEED_SCENARIO_ID,
            intervention_scenario_id=SEED_IV_SCENARIO_ID, baseline_run_id=SEED_RUN_ID,
            intervention_run_id=SEED_IV_RUN_ID, interventions_json=SEED_INTERVENTIONS,
            metric_definition={"threshold_ru": params.get("threshold_ru", 1.0),
                               "affected_area": "count(C >= threshold) * cell_area",
                               "mass_proxy": "sum(C * cell_area)",
                               "pct_change": "(intervention - baseline) / baseline * 100, only if baseline > 0",
                               "combination_rule": COMBINATION_RULE},
            result_json=({"applied": applied, "baseline_run_reused": True}
                         | (compare_metrics(base.metrics_json, iv.metrics_json) if done else {})),
            status="succeeded" if done else "queued", created_by=DEMO_USERS["analyst"][0], created_at=FIXED_TS,
            deleted_at=None)
    db.commit()
    return bool(stale and compute)


def reset_demo(db: Session) -> dict:
    """Soft-delete everything users created in the demo workspace; seeded rows are restored."""
    now = utcnow()
    n_s = n_r = n_c = 0
    for s in db.scalars(select(Scenario).where(Scenario.workspace_id == DEMO_WS, Scenario.is_seed.is_(False),
                                               Scenario.id.not_in(SEED_KEEP), Scenario.deleted_at.is_(None))):
        s.deleted_at = now
        n_s += 1
    for r in db.scalars(select(SimulationRun).where(SimulationRun.workspace_id == DEMO_WS,
                                                    SimulationRun.is_seed.is_(False),
                                                    SimulationRun.id.not_in(SEED_KEEP),
                                                    SimulationRun.deleted_at.is_(None))):
        r.deleted_at = now
        shutil.rmtree(run_dir(r.id), ignore_errors=True)  # purge artifacts; metadata kept for audit
        n_r += 1
    for c in db.scalars(select(Comparison).where(Comparison.workspace_id == DEMO_WS, Comparison.id.not_in(SEED_KEEP),
                                             Comparison.deleted_at.is_(None))):
        c.deleted_at = now
        n_c += 1
    db.commit()
    seeded = seed_all(db)
    return {"scenarios_removed": n_s, "runs_removed": n_r, "comparisons_removed": n_c} | seeded
