"""Scenarios, simulation runs, comparisons and jobs (all workspace-scoped)."""
from __future__ import annotations

import asyncio
import gzip
import json
import threading

import numpy as np
from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response, StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import SessionLocal, get_db, utcnow
from ..errors import ProblemError
from ..jobs.executor import TERMINAL, add_event
from ..models import Comparison, Job, JobEvent, Region, Scenario, SimulationRun
from ..schemas.scenario import ComparisonCreate, ScenarioCreate, SimulationCreate
from ..security.auth import Principal, audit, current_principal, writer
from ..services import jobs_service as js
from ..services.simulation import effective_current, read_all_frames, read_frame, validate_scenario_geometry

router = APIRouter(prefix="/api/v1", tags=["simulation"])


def owned(db: Session, model, id_: str, p: Principal):
    """Fetch a workspace-scoped row; anything outside the caller's workspace is reported as 404 (no IDOR oracle)."""
    if len(id_) > 64:
        raise ProblemError(404, "not_found", "Resource not found.")
    row = db.get(model, id_)
    if row is None or row.workspace_id != p.workspace.id or getattr(row, "deleted_at", None) is not None:
        raise ProblemError(404, "not_found", f"{model.__name__} not found.")
    return row


# ------------------------------------------------------------------ scenarios
def scenario_out(s: Scenario) -> dict:
    u, v = effective_current(s.params_json)
    return {"id": s.id, "name": s.name, "region_id": s.region_id, "params": s.params_json, "seed": s.seed,
            "version": s.version, "created_by": s.created_by, "created_at": s.created_at.isoformat(),
            "is_seed": s.is_seed, "derived_from_id": s.derived_from_id,
            "derived": {"effective_u_mps": u, "effective_v_mps": v,
                        "note": "effective current = background current + wind_drift_factor * wind speed (downwind)"}}


@router.post("/scenarios", status_code=201)
def create_scenario(body: ScenarioCreate, request: Request, db: Session = Depends(get_db),
                    p: Principal = Depends(writer("analyst"))):
    if db.get(Region, body.region_id) is None:
        raise ProblemError(422, "unknown_region", "region_id does not exist.")
    params = body.model_dump(exclude={"seed"})
    validate_scenario_geometry(params)
    s = Scenario(workspace_id=p.workspace.id, region_id=body.region_id, name=body.name, params_json=params,
                 seed=body.seed, created_by=p.user.id)
    db.add(s)
    db.flush()
    audit(db, request, p, "scenario.create", "scenario", s.id)
    db.commit()
    return scenario_out(s)


@router.get("/scenarios")
def list_scenarios(limit: int = Query(25, ge=1, le=100), db: Session = Depends(get_db),
                   p: Principal = Depends(current_principal)):
    rows = db.scalars(select(Scenario).where(Scenario.workspace_id == p.workspace.id, Scenario.deleted_at.is_(None))
                      .order_by(Scenario.created_at.desc()).limit(limit))
    return {"items": [scenario_out(s) for s in rows], "next_cursor": None}


@router.get("/scenarios/{scenario_id}")
def get_scenario(scenario_id: str, db: Session = Depends(get_db), p: Principal = Depends(current_principal)):
    return scenario_out(owned(db, Scenario, scenario_id, p))


# ------------------------------------------------------------------ simulations
def run_out(r: SimulationRun, include_metrics=False) -> dict:
    d = {"id": r.id, "scenario_id": r.scenario_id, "status": r.status, "model_version": r.model_version,
         "input_hash": r.input_hash, "frame_count": r.frame_count, "job_id": r.job_id, "is_seed": r.is_seed,
         "created_at": r.created_at.isoformat(), "finished_at": r.finished_at.isoformat() if r.finished_at else None,
         "diagnostics": r.diagnostics_json, "data_mode": "simulation"}
    m = r.metrics_json or {}
    if m:
        d["stats"] = {"final_mass_proxy": m["mass_proxy"][-1], "peak_max": max(m["max"]),
                      "peak_affected_area_km2": max(m["affected_area_km2"]), "threshold_ru": m["threshold"],
                      "units": m["units"], "time_h": m["time_h"]}
    if include_metrics:
        d["metrics"] = m
    return d


@router.post("/simulations", status_code=202)
def create_simulation(body: SimulationCreate, request: Request, db: Session = Depends(get_db),
                      p: Principal = Depends(writer("analyst")),
                      idempotency_key: str | None = Header(None, alias="Idempotency-Key")):
    payload = body.model_dump()
    prior = js.idem_lookup(db, p, "POST /simulations", idempotency_key, payload)
    if prior:
        return JSONResponse(prior, status_code=202)
    scen = owned(db, Scenario, body.scenario_id, p)
    job, run = js.start_simulation(db, p, scen)
    resp = js.job_response(job, {"run_id": run.id})
    js.idem_store(db, p, "POST /simulations", idempotency_key, payload, resp)
    audit(db, request, p, "simulation.create", "simulation_run", run.id)
    js.commit_or_conflict(db)
    js.submit_simulation(job.id, run.id)
    return JSONResponse(resp, status_code=202)


@router.get("/simulations")
def list_simulations(limit: int = Query(25, ge=1, le=100), db: Session = Depends(get_db),
                     p: Principal = Depends(current_principal)):
    rows = db.scalars(select(SimulationRun).where(SimulationRun.workspace_id == p.workspace.id,
                                                  SimulationRun.deleted_at.is_(None))
                      .order_by(SimulationRun.is_seed.desc(), SimulationRun.created_at.desc()).limit(limit))
    return {"items": [run_out(r) for r in rows], "next_cursor": None}


@router.get("/simulations/{run_id}")
def get_simulation(run_id: str, db: Session = Depends(get_db), p: Principal = Depends(current_principal)):
    r = owned(db, SimulationRun, run_id, p)
    out = run_out(r)
    out["scenario"] = scenario_out(db.get(Scenario, r.scenario_id))
    return out


@router.get("/simulations/{run_id}/metrics")
def get_metrics(run_id: str, db: Session = Depends(get_db), p: Principal = Depends(current_principal)):
    r = owned(db, SimulationRun, run_id, p)
    if r.status != "succeeded":
        raise ProblemError(409, "run_not_ready", f"Run status is '{r.status}'.")
    return {"run_id": r.id, "metrics": r.metrics_json, "data_mode": "simulation",
            "labels": {"mass_proxy": "simulated", "mean": "simulated", "max": "simulated",
                       "affected_area_km2": "derived from simulated field", "probes": "simulated at station cells"}}


def _frame_response(data: bytes, shape: list[int], extra: dict) -> Response:
    body = gzip.compress(data, compresslevel=5)
    headers = {"Content-Encoding": "gzip", "X-Frame-Shape": ",".join(map(str, shape)), "X-Frame-Dtype": "float32",
               "X-Frame-Endianness": "little", "X-Frame-Unit": "relative units (RU)",
               "X-Frame-Row-Order": "south_to_north", "Cache-Control": "private, max-age=3600"}
    headers.update({k: str(v) for k, v in extra.items()})
    return Response(body, media_type="application/octet-stream", headers=headers)


@router.get("/simulations/{run_id}/frames/{index}")
def get_frame(run_id: str, index: int, db: Session = Depends(get_db), p: Principal = Depends(current_principal)):
    r = owned(db, SimulationRun, run_id, p)
    if r.status != "succeeded" or not r.artifact_path:
        raise ProblemError(409, "run_not_ready", f"Run status is '{r.status}'.")
    data, manifest = read_frame(r.artifact_path, index)
    return _frame_response(data, manifest["shape"][1:], {"X-Frame-Index": index,
                                                         "X-Frame-Time-H": manifest["times_h"][index]})


# ------------------------------------------------------------------ comparisons
def cmp_out(db: Session, c: Comparison) -> dict:
    return {"id": c.id, "status": c.status, "baseline_scenario_id": c.baseline_scenario_id,
            "intervention_scenario_id": c.intervention_scenario_id, "baseline_run_id": c.baseline_run_id,
            "intervention_run_id": c.intervention_run_id, "interventions": c.interventions_json,
            "metric_definition": c.metric_definition, "result": c.result_json, "job_id": c.job_id,
            "created_at": c.created_at.isoformat(), "data_mode": "simulation",
            "assumptions": ["Same initial state, weather, seed and threshold for both runs.",
                            "Intervention effects are user-entered fractions, not measured efficiencies.",
                            "Transport proxy only: no algal growth, light, temperature or sediment processes.",
                            c.metric_definition.get("combination_rule", "")]}


@router.post("/comparisons", status_code=202)
def create_comparison(body: ComparisonCreate, request: Request, db: Session = Depends(get_db),
                      p: Principal = Depends(writer("analyst")),
                      idempotency_key: str | None = Header(None, alias="Idempotency-Key")):
    payload = body.model_dump()
    prior = js.idem_lookup(db, p, "POST /comparisons", idempotency_key, payload)
    if prior:
        return JSONResponse(prior, status_code=202)
    base = owned(db, Scenario, body.baseline_scenario_id, p)
    job, cmp = js.start_comparison(db, p, base, [i.model_dump() for i in body.interventions], body.name)
    resp = js.job_response(job, {"comparison_id": cmp.id})
    js.idem_store(db, p, "POST /comparisons", idempotency_key, payload, resp)
    audit(db, request, p, "comparison.create", "comparison", cmp.id)
    js.commit_or_conflict(db)
    js.submit_comparison(job.id, cmp.id)
    return JSONResponse(resp, status_code=202)


@router.get("/comparisons")
def list_comparisons(limit: int = Query(25, ge=1, le=100), db: Session = Depends(get_db),
                     p: Principal = Depends(current_principal)):
    rows = db.scalars(select(Comparison).where(Comparison.workspace_id == p.workspace.id,
                                               Comparison.deleted_at.is_(None))
                      .order_by(Comparison.created_at.desc()).limit(limit))
    return {"items": [cmp_out(db, c) for c in rows], "next_cursor": None}


@router.get("/comparisons/{cmp_id}")
def get_comparison(cmp_id: str, db: Session = Depends(get_db), p: Principal = Depends(current_principal)):
    return cmp_out(db, owned(db, Comparison, cmp_id, p))


@router.get("/comparisons/{cmp_id}/difference/{index}")
def get_difference(cmp_id: str, index: int, db: Session = Depends(get_db), p: Principal = Depends(current_principal)):
    c = owned(db, Comparison, cmp_id, p)
    if c.status != "succeeded":
        raise ProblemError(409, "comparison_not_ready", f"Comparison status is '{c.status}'.")
    b, i = db.get(SimulationRun, c.baseline_run_id), db.get(SimulationRun, c.intervention_run_id)
    fb, mb = read_frame(b.artifact_path, index)
    fi, _ = read_frame(i.artifact_path, index)
    diff = (np.frombuffer(fi, dtype="<f4") - np.frombuffer(fb, dtype="<f4")).astype("<f4")
    return _frame_response(diff.tobytes(), mb["shape"][1:], {"X-Frame-Index": index,
                                                             "X-Frame-Kind": "intervention_minus_baseline"})


# ------------------------------------------------------------------ jobs
def job_out(j: Job) -> dict:
    return {"id": j.id, "kind": j.kind, "status": j.status, "stage": j.stage, "progress": j.progress,
            "params": j.params_json, "result": j.result_json, "error": {"code": j.error_code, "detail": j.error_detail}
            if j.error_code else None, "created_at": j.created_at.isoformat(),
            "started_at": j.started_at.isoformat() if j.started_at else None,
            "finished_at": j.finished_at.isoformat() if j.finished_at else None,
            "events_url": f"/api/v1/jobs/{j.id}/events"}


@router.get("/jobs/{job_id}")
def get_job(job_id: str, db: Session = Depends(get_db), p: Principal = Depends(current_principal)):
    return job_out(owned(db, Job, job_id, p))


@router.post("/jobs/{job_id}/cancel", status_code=202)
def cancel_job(job_id: str, request: Request, db: Session = Depends(get_db), p: Principal = Depends(writer("analyst"))):
    j = owned(db, Job, job_id, p)
    if j.status in TERMINAL:
        raise ProblemError(409, "job_finished", f"Job already {j.status}.")
    j.cancel_requested = True
    if j.status == "queued":
        from sqlalchemy import update

        res = db.execute(update(Job).where(Job.id == j.id, Job.status == "queued").values(status="cancelled",
                                                                                          finished_at=utcnow()))
        if res.rowcount == 1:
            db.refresh(j)
            add_event(db, j, "cancelled", "cancelled", j.progress, "Cancelled before start")
            from ..jobs.executor import _finalizers

            fin = _finalizers.get(j.kind)
            if fin:
                fin(db, j)
    audit(db, request, p, "job.cancel", "job", j.id)
    db.commit()
    return job_out(j)


_sse_lock = threading.Lock()
_sse_open: dict[str, int] = {}


def ev_out(e: JobEvent) -> dict:
    return {"id": e.id, "job_id": e.job_id, "seq": e.seq, "stage": e.stage, "status": e.status,
            "progress": e.progress, "message": e.message, "ts": e.ts.isoformat()}


@router.get("/jobs/{job_id}/events")
async def job_events(job_id: str, request: Request, after_seq: int = Query(0, ge=0),
                     last_event_id: str | None = Header(None, alias="Last-Event-ID"),
                     db: Session = Depends(get_db), p: Principal = Depends(current_principal)):
    owned(db, Job, job_id, p)
    start = after_seq
    if last_event_id and last_event_id.isdigit():
        start = max(start, int(last_event_id))
    uid = p.user.id
    with _sse_lock:
        if _sse_open.get(uid, 0) >= get_settings().max_sse_per_user:
            raise ProblemError(429, "too_many_streams", "Too many open event streams.", headers={"Retry-After": "3"})
        _sse_open[uid] = _sse_open.get(uid, 0) + 1

    def fetch(after: int):
        with SessionLocal() as s:
            evs = list(s.scalars(select(JobEvent).where(JobEvent.job_id == job_id, JobEvent.seq > after)
                                 .order_by(JobEvent.seq)))
            return [ev_out(e) for e in evs]

    async def gen():
        last = start
        idle = 0.0
        try:
            yield "retry: 2000\n\n"
            while True:
                if await request.is_disconnected():
                    return
                evs = await run_in_threadpool(fetch, last)
                for e in evs:
                    last = e["seq"]
                    yield f"id: {e['seq']}\nevent: job\ndata: {json.dumps(e)}\n\n"
                    if e["status"] in TERMINAL:
                        return
                if evs:
                    idle = 0.0
                await asyncio.sleep(0.3)
                idle += 0.3
                if idle >= 15:
                    idle = 0.0
                    yield ": heartbeat\n\n"
        finally:
            with _sse_lock:
                _sse_open[uid] = max(0, _sse_open.get(uid, 1) - 1)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/jobs/{job_id}/events.json")
def job_events_poll(job_id: str, after_seq: int = Query(0, ge=0), db: Session = Depends(get_db),
                    p: Principal = Depends(current_principal)):
    """Polling fallback for clients that cannot use SSE (poll every 1-3 s)."""
    owned(db, Job, job_id, p)
    evs = db.scalars(select(JobEvent).where(JobEvent.job_id == job_id, JobEvent.seq > after_seq).order_by(JobEvent.seq))
    return {"items": [ev_out(e) for e in evs], "next_cursor": None}


def all_frames_for(run: SimulationRun) -> np.ndarray:
    return read_all_frames(run.artifact_path)
