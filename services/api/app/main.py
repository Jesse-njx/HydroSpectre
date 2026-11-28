"""FastAPI application factory."""
from __future__ import annotations

import json
import logging
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request

from .config import get_settings
from .db import init_engine
from .errors import install_error_handlers, problem_response
from .jobs.executor import recover_interrupted_jobs
from .routers import ai, auth, console, data, reports, sim, system


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        d = {"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(record.created)), "level": record.levelname,
             "logger": record.name, "msg": record.getMessage()}
        for k in ("request_id", "path", "method", "status", "latency_ms", "job_id"):
            if hasattr(record, k):
                d[k] = getattr(record, k)
        if record.exc_info:
            d["exc_type"] = record.exc_info[0].__name__ if record.exc_info[0] else None
        return json.dumps(d)


def setup_logging() -> None:
    h = logging.StreamHandler()
    h.setFormatter(JsonFormatter())
    root = logging.getLogger("hydrospectre")
    root.handlers[:] = [h]
    root.setLevel(logging.INFO)
    root.propagate = False


SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Cross-Origin-Resource-Policy": "same-origin",
}


def create_app(run_startup: bool = True) -> FastAPI:
    settings = get_settings()
    setup_logging()
    log = logging.getLogger("hydrospectre.http")

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if run_startup:
            init_engine()
            n = recover_interrupted_jobs()
            if n:
                logging.getLogger("hydrospectre").info("marked %d interrupted jobs failed", n)
            from .providers.ai import start_monitor
            start_monitor()
        yield
        from .providers.ai import stop_monitor
        stop_monitor()

    app = FastAPI(title="HydroSpectre API", version="1.0.0", lifespan=lifespan,
                  docs_url="/api/docs" if settings.app_env != "prod" else None,
                  openapi_url="/api/openapi.json" if settings.app_env != "prod" else None, redoc_url=None)
    install_error_handlers(app)

    @app.middleware("http")
    async def request_context(request: Request, call_next):
        rid = request.headers.get("x-request-id")
        rid = rid if rid and len(rid) <= 40 and rid.replace("-", "").isalnum() else uuid.uuid4().hex
        request.state.request_id = rid
        cl = request.headers.get("content-length")
        if cl and cl.isdigit() and int(cl) > settings.max_request_bytes:
            resp = problem_response(request, 413, "payload_too_large", "Request body is too large.")
        else:
            t0 = time.perf_counter()
            resp = await call_next(request)
            log.info("request", extra={"request_id": rid, "path": request.url.path, "method": request.method,
                                       "status": resp.status_code,
                                       "latency_ms": round((time.perf_counter() - t0) * 1000, 1)})
        resp.headers["X-Request-ID"] = rid
        for k, v in SECURITY_HEADERS.items():
            if k == "Content-Security-Policy" and request.url.path.startswith("/api/docs"):
                continue
            resp.headers.setdefault(k, v)
        return resp

    app.include_router(system.router)
    app.include_router(auth.router)
    app.include_router(data.router)
    app.include_router(sim.router)
    app.include_router(ai.router)
    app.include_router(reports.router)
    app.include_router(console.router)
    return app


app = create_app()
