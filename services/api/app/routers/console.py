"""Operator console summary and live external weather (server-side, cached, keyless)."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from ..db import get_db
from ..security.auth import Principal, current_principal
from ..services.console import console_summary
from ..services.weather import current_wind

router = APIRouter(prefix="/api/v1", tags=["console"])


@router.get("/console")
def console(db: Session = Depends(get_db), p: Principal = Depends(current_principal)):
    return console_summary(db, p)


@router.get("/weather/wind")
async def live_wind(_: Principal = Depends(current_principal)):
    # the outbound call is blocking httpx with a 4 s timeout; keep it off the event loop
    return await run_in_threadpool(current_wind)
