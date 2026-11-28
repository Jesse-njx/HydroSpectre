from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..model.solver import MODEL_VERSION
from ..providers.ai import monitor_status
from ..services.region import load_region_grid

router = APIRouter()


@router.get("/healthz", tags=["system"])
def healthz():
    return {"status": "ok"}


@router.get("/readyz", tags=["system"])
def readyz(db: Session = Depends(get_db)):
    checks = {}
    try:
        db.execute(text("SELECT 1"))
        checks["database"] = "ok"
    except Exception:  # noqa: BLE001
        checks["database"] = "unavailable"
    try:
        load_region_grid()
        checks["lake_mask_fixture"] = "ok"
    except Exception:  # noqa: BLE001
        checks["lake_mask_fixture"] = "missing"
    try:
        from ..models import SimulationRun
        from ..services.seed import SEED_RUN_ID

        run = db.get(SimulationRun, SEED_RUN_ID)
        checks["baseline_run"] = "ok" if run is not None and run.status == "succeeded" else "missing"
    except Exception:  # noqa: BLE001
        checks["baseline_run"] = "missing"
    ok = all(v == "ok" for v in checks.values())
    return JSONResponse({"status": "ready" if ok else "not_ready", "checks": checks}, status_code=200 if ok else 503)


@router.get("/api/v1/capabilities", tags=["system"])
def capabilities():
    s = get_settings()
    return {
        "ai": {"mode": s.ai_mode if (s.ai_configured or s.ai_fallback_configured) or s.ai_mode != "live" else "disabled",
               "live_available": s.ai_configured or s.ai_fallback_configured,
               "fallback": "deterministic English command parser (labelled in UI)",
               "model": s.ai_model if s.ai_configured else None,
               "chain": ["primary" if s.ai_configured else None,
                         "fallback" if (s.ai_fallback_configured or s.ai_backup_configured) else None, "rules"],
               "primary": {"configured": s.ai_configured, "requested_model": s.ai_model if s.ai_configured else None,
                           "timeout_s": s.ai_primary_timeout_seconds},
               "fallback_model": {"configured": s.ai_fallback_configured or s.ai_backup_configured,
                                  "requested_model": " then ".join(
                                      m for m in (s.ai_fallback_model if s.ai_fallback_configured else None,
                                                  s.ai_backup_model if s.ai_backup_configured else None) if m) or None,
                                  "timeout_s": s.ai_fallback_timeout_seconds},
               "backup_model": {"configured": s.ai_backup_configured,
                                "requested_model": s.ai_backup_model if s.ai_backup_configured else None,
                                "uses_primary_credentials": True},
               "reasoning_effort": s.ai_reasoning_effort or None,
               "endpoint_probe": monitor_status()},
        "tts": {"provider": "browser speechSynthesis", "server": False},
        "stt": {"provider": "browser Web Speech API (optional, requires user consent)", "server": False},
        "map": {"basemap": "offline Natural Earth vector + NASA Blue Marble raster tiles (bundled)", "online_tiles": False},
        "database": "postgresql" if s.database_url.startswith("postgres") else "sqlite (single-instance demo)",
        "jobs": {"executor": "in-process bounded thread pool", "redis": False, "workers": s.job_workers,
                 "timeout_s": s.job_timeout_seconds},
        "model_version": MODEL_VERSION,
        "demo_login": s.demo_login_enabled,
        "weather": {"provider": "Open-Meteo forecast API (current model values, no credentials, server-side, cached 10 min)",
                    "live": s.weather_live},
        "ocr": False,
        "limits": {"max_duration_hours": 168, "max_frames": 169, "max_sources": 5,
                   "max_active_jobs_per_workspace": s.max_active_jobs_per_workspace,
                   "ai_requests_per_session": s.ai_max_requests_per_session},
    }
