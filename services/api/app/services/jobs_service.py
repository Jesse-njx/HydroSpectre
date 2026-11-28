"""Creates simulation / comparison jobs, enforces quotas, idempotency, and runs job bodies."""
from __future__ import annotations

import hashlib
import json
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import SessionLocal, utcnow
from ..errors import ProblemError
from ..jobs.executor import JobContext, add_event, get_executor, register_finalizer
from ..model.solver import MODEL_VERSION, Cancelled, solve
from ..models import Comparison, IdempotencyKey, Job, Scenario, SimulationRun
from ..security.auth import Principal
from .simulation import (COMBINATION_RULE, apply_interventions, build_solver_input, compare_metrics, input_hash,
                         validate_scenario_geometry, write_artifacts)


# ------------------------------------------------------------------ idempotency
def body_hash(payload: dict) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def idem_lookup(db: Session, p: Principal, route: str, key: str | None, payload: dict) -> dict | None:
    if not key:
        return None
    if len(key) > 128:
        raise ProblemError(400, "bad_idempotency_key", "Idempotency-Key must be at most 128 characters.")
    row = db.scalar(select(IdempotencyKey).where(IdempotencyKey.user_id == p.user.id,
                                                 IdempotencyKey.workspace_id == p.workspace.id,
                                                 IdempotencyKey.route == route, IdempotencyKey.key == key))
    if row is None:
        return None
    if row.request_hash != body_hash(payload):
        raise ProblemError(409, "idempotency_conflict", "Idempotency-Key was already used with a different request body.")
    return row.response_json


def idem_store(db: Session, p: Principal, route: str, key: str | None, payload: dict, response: dict) -> None:
    if not key:
        return
    db.add(IdempotencyKey(user_id=p.user.id, workspace_id=p.workspace.id, route=route, key=key,
                          request_hash=body_hash(payload), response_json=response))


# ------------------------------------------------------------------ quotas
def check_quota(db: Session, p: Principal) -> None:
    s = get_settings()
    active = db.scalar(select(func.count()).select_from(Job).where(Job.workspace_id == p.workspace.id,
                                                                    Job.status.in_(["queued", "running"])))
    if active >= s.max_active_jobs_per_workspace:
        raise ProblemError(429, "too_many_active_jobs", "Too many jobs are running in this workspace. Try again shortly.",
                           headers={"Retry-After": "5"})
    today = db.scalar(select(func.count()).select_from(Job).where(Job.created_by == p.user.id,
                                                                   Job.created_at >= utcnow() - timedelta(days=1)))
    if today >= s.max_jobs_per_user_per_day:
        raise ProblemError(429, "daily_quota_exceeded", "Daily job quota reached.", headers={"Retry-After": "3600"})


def job_response(job: Job, extra: dict | None = None) -> dict:
    r = {"job_id": job.id, "status": job.status, "events_url": f"/api/v1/jobs/{job.id}/events"}
    if extra:
        r.update(extra)
    return r


# ------------------------------------------------------------------ simulation
def execute_run(run_id: str, ctx: JobContext | None) -> dict:
    """Solve one run and persist artifacts. Used by jobs and by the seed (ctx=None)."""
    with SessionLocal() as db:
        run = db.get(SimulationRun, run_id)
        scen = db.get(Scenario, run.scenario_id)
        params, seed = scen.params_json, scen.seed
        run.status = "running"
        db.commit()
    inp = build_solver_input(params)
    if ctx:
        ctx.check()

    def prog(step, total):
        if ctx:
            ctx.check()
            ctx.progress("solving", 0.05 + 0.85 * step / total, f"Solving time step {step}/{total}")

    try:
        out = solve(inp, progress=prog)
    except Cancelled:
        raise
    if ctx:
        ctx.progress("rendering", 0.92, "Writing frames and metrics", force=True)
    path, manifest = write_artifacts(run_id, out)
    with SessionLocal() as db:
        run = db.get(SimulationRun, run_id)
        run.status = "succeeded"
        run.frame_count = len(out.times_h)
        run.artifact_path = path
        run.metrics_json = out.metrics
        run.diagnostics_json = out.diagnostics | {"effective_u_mps": inp.u, "effective_v_mps": inp.v,
                                                  "frames_sha256": manifest["sha256"], "seed": seed,
                                                  "frame_shape": manifest["shape"]}
        run.finished_at = utcnow()
        db.commit()
    return {"run_id": run_id, "frame_count": len(out.times_h)}


def _sim_finalizer(db: Session, job: Job) -> None:
    run_id = (job.params_json or {}).get("run_id")
    run = db.get(SimulationRun, run_id) if run_id else None
    if run and job.status != "succeeded" and run.status != "succeeded":
        run.status = job.status
        run.finished_at = utcnow()


register_finalizer("simulation", _sim_finalizer)


def create_run(db: Session, p_ws: str, scen: Scenario, job_id: str | None, is_seed=False) -> SimulationRun:
    run = SimulationRun(scenario_id=scen.id, workspace_id=p_ws, status="queued", model_version=MODEL_VERSION,
                        input_hash=input_hash(scen.params_json, scen.seed), job_id=job_id, is_seed=is_seed)
    db.add(run)
    db.flush()
    return run


def start_simulation(db: Session, p: Principal, scen: Scenario) -> tuple[Job, SimulationRun]:
    validate_scenario_geometry(scen.params_json)
    check_quota(db, p)
    job = Job(workspace_id=p.workspace.id, created_by=p.user.id, kind="simulation", status="queued", stage="queued",
              progress=0.0)
    db.add(job)
    db.flush()
    run = create_run(db, p.workspace.id, scen, job.id)
    job.params_json = {"run_id": run.id, "scenario_id": scen.id}
    add_event(db, job, "queued", "queued", 0.0, "Job queued")
    return job, run


def submit_simulation(job_id: str, run_id: str) -> None:
    get_executor().submit(job_id, lambda ctx: execute_run(run_id, ctx))


# ------------------------------------------------------------------ comparison
def start_comparison(db: Session, p: Principal, base: Scenario, interventions: list[dict], name: str | None):
    validate_scenario_geometry(base.params_json)
    new_params, applied = apply_interventions(base.params_json, interventions)
    check_quota(db, p)
    label = name or ("Intervention: " + ", ".join(i["kind"].replace("_", " ") for i in interventions))
    iscen = Scenario(workspace_id=p.workspace.id, region_id=base.region_id, name=label[:160], params_json=new_params,
                     seed=base.seed, created_by=p.user.id, derived_from_id=base.id)
    db.add(iscen)
    job = Job(workspace_id=p.workspace.id, created_by=p.user.id, kind="comparison", status="queued", stage="queued")
    db.add(job)
    db.flush()
    # Reuse an existing successful baseline run with identical inputs (same seed/params/model/mask).
    h = input_hash(base.params_json, base.seed)
    b_run = db.scalar(select(SimulationRun).where(SimulationRun.workspace_id == p.workspace.id,
                                                  SimulationRun.input_hash == h,
                                                  SimulationRun.status == "succeeded",
                                                  SimulationRun.deleted_at.is_(None))
                      .order_by(SimulationRun.created_at.desc()))
    reused = b_run is not None
    if b_run is None:
        b_run = create_run(db, p.workspace.id, base, job.id)
    i_run = create_run(db, p.workspace.id, iscen, job.id)
    cmp = Comparison(workspace_id=p.workspace.id, baseline_scenario_id=base.id, intervention_scenario_id=iscen.id,
                     baseline_run_id=b_run.id, intervention_run_id=i_run.id, interventions_json=interventions,
                     metric_definition={"threshold_ru": base.params_json.get("threshold_ru", 1.0),
                                        "affected_area": "count(C >= threshold) * cell_area",
                                        "mass_proxy": "sum(C * cell_area)",
                                        "pct_change": "(intervention - baseline) / baseline * 100, only if baseline > 0",
                                        "combination_rule": COMBINATION_RULE},
                     result_json={"applied": applied, "baseline_run_reused": reused},
                     status="queued", job_id=job.id, created_by=p.user.id)
    db.add(cmp)
    db.flush()
    job.params_json = {"comparison_id": cmp.id, "baseline_run_id": b_run.id, "intervention_run_id": i_run.id,
                       "baseline_reused": reused}
    add_event(db, job, "queued", "queued", 0.0, "Comparison queued")
    return job, cmp


def execute_comparison(cmp_id: str, ctx: JobContext) -> dict:
    with SessionLocal() as db:
        cmp = db.get(Comparison, cmp_id)
        b_id, i_id = cmp.baseline_run_id, cmp.intervention_run_id
        b_done = db.get(SimulationRun, b_id).status == "succeeded"
        db.execute(Comparison.__table__.update().where(Comparison.id == cmp_id).values(status="running"))
        db.commit()

    class Sub:
        def __init__(self, lo, hi, label):
            self.lo, self.hi, self.label = lo, hi, label

        def check(self):
            ctx.check()

        def progress(self, stage, frac, msg, force=False):
            f = self.lo + (self.hi - self.lo) * min(max((frac - 0.05) / 0.9, 0), 1)
            ctx.progress("solving", f, f"{self.label}: {msg}", force)

    if not b_done:
        execute_run(b_id, Sub(0.05, 0.45, "Baseline"))  # type: ignore[arg-type]
    else:
        ctx.progress("solving", 0.45, "Baseline: reusing identical cached run", force=True)
    execute_run(i_id, Sub(0.45, 0.88, "Intervention"))  # type: ignore[arg-type]
    ctx.progress("rendering", 0.92, "Aligning metrics and computing differences", force=True)
    with SessionLocal() as db:
        cmp = db.get(Comparison, cmp_id)
        b, i = db.get(SimulationRun, b_id), db.get(SimulationRun, i_id)
        cmp.result_json = dict(cmp.result_json) | compare_metrics(b.metrics_json, i.metrics_json)
        cmp.status = "succeeded"
        db.commit()
    return {"comparison_id": cmp_id}


def _cmp_finalizer(db: Session, job: Job) -> None:
    cid = (job.params_json or {}).get("comparison_id")
    cmp = db.get(Comparison, cid) if cid else None
    if cmp and job.status != "succeeded":
        cmp.status = job.status
        for rid in (cmp.baseline_run_id, cmp.intervention_run_id):
            run = db.get(SimulationRun, rid)
            if run and run.status in ("queued", "running"):
                run.status = job.status


register_finalizer("comparison", _cmp_finalizer)


def submit_comparison(job_id: str, cmp_id: str) -> None:
    get_executor().submit(job_id, lambda ctx: execute_comparison(cmp_id, ctx))


def commit_or_conflict(db: Session) -> None:
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise ProblemError(409, "conflict", "Concurrent duplicate request.") from None
