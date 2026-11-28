"""Bounded in-process job executor (demo substitute for a Redis queue).

State machine: queued -> running -> succeeded | failed | cancelled. Every transition
and progress update is persisted as a JobEvent with a monotonically increasing seq.
Limitation (documented): jobs that are queued/running when the process restarts are
marked failed on the next start; nothing is retried automatically.
"""
from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import SessionLocal, utcnow
from ..models import Job, JobEvent

log = logging.getLogger("hydrospectre.jobs")
TERMINAL = {"succeeded", "failed", "cancelled"}


class JobCancelled(Exception):
    pass


class JobTimeout(Exception):
    pass


def add_event(db: Session, job: Job, stage: str, status: str, progress: float, message: str) -> JobEvent:
    progress = max(float(job.progress or 0.0), min(1.0, float(progress)))  # monotonic
    seq = (db.scalar(select(func.max(JobEvent.seq)).where(JobEvent.job_id == job.id)) or 0) + 1
    ev = JobEvent(job_id=job.id, seq=seq, stage=stage, status=status, progress=progress, message=message[:300])
    job.stage, job.status, job.progress = stage, status, progress
    db.add(ev)
    db.commit()
    return ev


class JobContext:
    """Handed to job bodies: progress reporting + cooperative cancel/timeout checks."""

    def __init__(self, job_id: str, timeout_s: float):
        self.job_id = job_id
        self.deadline = time.monotonic() + timeout_s
        self._last_emit = 0.0

    def check(self) -> None:
        if time.monotonic() > self.deadline:
            raise JobTimeout()
        with SessionLocal() as db:
            if db.scalar(select(Job.cancel_requested).where(Job.id == self.job_id)):
                raise JobCancelled()

    def progress(self, stage: str, frac: float, message: str, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self._last_emit < 0.15:
            return
        self._last_emit = now
        with SessionLocal() as db:
            job = db.get(Job, self.job_id)
            if job is not None:
                add_event(db, job, stage, "running", frac, message)


JobBody = Callable[[JobContext], dict]


class Executor:
    def __init__(self, workers: int):
        self.pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="hs-job")
        self.bodies: dict[str, JobBody] = {}
        self.lock = threading.Lock()

    def submit(self, job_id: str, body: JobBody) -> None:
        self.pool.submit(self._run, job_id, body)

    def _run(self, job_id: str, body: JobBody) -> None:
        settings = get_settings()
        with SessionLocal() as db:
            # atomic queued -> running transition (a concurrent cancel wins if it got there first)
            res = db.execute(update(Job).where(Job.id == job_id, Job.status == "queued")
                             .values(status="running", started_at=utcnow(), stage="validating"))
            db.commit()
            if res.rowcount != 1:
                return
            job = db.get(Job, job_id)
            add_event(db, job, "validating", "running", 0.02, "Validating parameters and loading lake mask")
        ctx = JobContext(job_id, settings.job_timeout_seconds)
        status, code, detail, result = "succeeded", None, None, {}
        try:
            result = body(ctx)
        except JobCancelled:
            status, code, detail = "cancelled", "cancelled", "Cancelled by user"
        except JobTimeout:
            status, code, detail = "failed", "timeout", "Job exceeded its time limit"
        except Exception as exc:  # noqa: BLE001 - sanitized message stored, full trace logged
            log.exception("job %s failed", job_id)
            status, code = "failed", getattr(exc, "code", "job_failed")
            detail = getattr(exc, "detail", None) or "The simulation failed. Check parameters and try again."
        with SessionLocal() as db:
            job = db.get(Job, job_id)
            job.result_json = result or {}
            job.error_code, job.error_detail = code, detail
            job.finished_at = utcnow()
            final_progress = 1.0 if status == "succeeded" else job.progress
            msg = "Complete" if status == "succeeded" else (detail or status)
            add_event(db, job, "complete" if status == "succeeded" else status, status, final_progress, msg)
            on_done = _finalizers.get(job.kind)
            if on_done:
                on_done(db, job)
                db.commit()


_finalizers: dict[str, Callable[[Session, Job], None]] = {}


def register_finalizer(kind: str, fn: Callable[[Session, Job], None]) -> None:
    _finalizers[kind] = fn


_executor: Executor | None = None


def get_executor() -> Executor:
    global _executor
    if _executor is None:
        _executor = Executor(get_settings().job_workers)
    return _executor


def recover_interrupted_jobs() -> int:
    """Mark jobs left queued/running by a previous process as failed (in-process executor limitation)."""
    n = 0
    with SessionLocal() as db:
        for job in db.scalars(select(Job).where(Job.status.in_(["queued", "running"]))):
            job.error_code, job.error_detail, job.finished_at = "interrupted", "Server restarted while job was active", utcnow()
            add_event(db, job, "failed", "failed", job.progress, "Interrupted by server restart")
            fin = _finalizers.get(job.kind)
            if fin:
                fin(db, job)
            n += 1
        db.commit()
    return n
