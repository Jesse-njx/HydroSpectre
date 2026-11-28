from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..errors import ProblemError
from ..models import Comparison, DataSource, Region, Scenario, SimulationRun
from ..providers.ai import DisabledProvider, ProviderError, get_provider
from ..security.auth import Principal, ai_limiter, audit, writer
from ..services import commander as cmd
from .data import source_ref
from .sim import cmp_out, owned, run_out, scenario_out

router = APIRouter(prefix="/api/v1/ai", tags=["ai"])
log = logging.getLogger("hydrospectre.ai")


class Ctx(BaseModel):
    model_config = ConfigDict(extra="forbid")
    region_id: str = Field(max_length=64)
    scenario_id: str | None = Field(default=None, max_length=64)
    run_id: str | None = Field(default=None, max_length=64)
    comparison_id: str | None = Field(default=None, max_length=64)


class CommandIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str = Field(min_length=1, max_length=500)
    context: Ctx
    prefer: str = Field(default="auto", pattern="^(auto|deterministic)$")


class DescribeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    topic: str = Field(pattern="^(current_run|comparison|assumptions|data_sources)$")
    run_id: str | None = Field(default=None, max_length=64)
    comparison_id: str | None = Field(default=None, max_length=64)
    region_id: str | None = Field(default=None, max_length=64)
    polish: bool = False


def _describe(db: Session, p: Principal, topic: str, run_id: str | None, cmp_id: str | None,
              region_id: str | None) -> tuple[str, list[dict]]:
    if topic == "current_run":
        if not run_id:
            raise ProblemError(422, "no_run", "No simulation run is selected.")
        r = owned(db, SimulationRun, run_id, p)
        if r.status != "succeeded":
            raise ProblemError(409, "run_not_ready", "That run has not finished.")
        d = run_out(r, include_metrics=True)
        return cmd.describe_run(d, scenario_out(db.get(Scenario, r.scenario_id)))
    if topic == "comparison":
        if not cmp_id:
            raise ProblemError(422, "no_comparison", "No comparison is selected.")
        c = owned(db, Comparison, cmp_id, p)
        if c.status != "succeeded":
            raise ProblemError(409, "comparison_not_ready", "That comparison has not finished.")
        return cmd.describe_comparison(cmp_out(db, c))
    region = db.get(Region, region_id) if region_id else None
    mask_src = source_ref(db.get(DataSource, region.source_id)) if region else None
    if topic == "assumptions":
        return cmd.describe_assumptions(mask_src)
    text = ("Data sources: lake outline from Natural Earth 10m lakes (public domain); western-basin observations from "
            "NOAA GLERL weekly monitoring (provisional, public domain); buoy wind/temperature from NDBC 45005; satellite "
            "true colour from NASA GIBS MODIS Aqua; chlorophyll-a grids from NASA OBPG via NOAA CoastWatch ERDDAP. "
            "All are cached snapshots; none are live feeds.")
    return text, ([{"type": "data_source", "id": mask_src["id"], "title": mask_src["title"]}] if mask_src else [])


@router.post("/command")
def command(body: CommandIn, request: Request, db: Session = Depends(get_db), p: Principal = Depends(writer("viewer"))):
    retry = ai_limiter.check(p.user.id)
    if retry:
        raise ProblemError(429, "rate_limited", "Too many commands; slow down.", headers={"Retry-After": str(int(retry) + 1)})
    ctx = body.context.model_dump()
    # validate context ownership up front (prevents cross-workspace references)
    if ctx.get("scenario_id"):
        owned(db, Scenario, ctx["scenario_id"], p)
    if ctx.get("run_id"):
        owned(db, SimulationRun, ctx["run_id"], p)
    if ctx.get("comparison_id"):
        owned(db, Comparison, ctx["comparison_id"], p)
    s = get_settings()
    provider = get_provider()
    mode, note, usage = "deterministic", "", None
    calls: list = []
    text = ""
    sess = db.merge(p.session)
    use_live = body.prefer == "auto" and not isinstance(provider, DisabledProvider)
    if use_live and sess.ai_requests_used >= s.ai_max_requests_per_session:
        use_live, note = False, "Live AI request quota for this session is used up; deterministic parser used."
    answered: dict = {"by": "rules", "provider": None, "model": None, "attempts": []}
    if use_live:
        sess.ai_requests_used += 1
        db.commit()
        try:
            calls, text, usage, res = cmd.live_plan(provider, body.message, ctx)
            mode = "live"
            answered = {"by": res.provider_label or "primary", "provider": res.provider_label or "primary",
                        "model": res.model, "attempts": res.attempts}
            if res.attempts:
                note = "Primary model unavailable (" + ", ".join(a["code"] for a in res.attempts) + "); fallback model answered."
        except ProviderError as e:
            answered["attempts"] = e.attempts
            tried = ", ".join(f"{a['provider']}: {a['code']}" for a in e.attempts) or e.code
            note = f"Live AI unavailable ({tried}); deterministic rule parser used."
            log.warning("ai fallback to rules codes=%s", [a.get("code") for a in e.attempts] or [e.code])
    if mode == "deterministic":
        calls, text = cmd.parse_command(body.message)
    actions = []
    for name, args in calls[:6]:
        a = cmd.validate_call(name, args, p.role)
        if a["tool"] == "describe_result" and a["status"] == "ready":
            try:
                rt, refs = _describe(db, p, a["args"]["topic"], ctx.get("run_id"), ctx.get("comparison_id"),
                                     ctx.get("region_id"))
                a["result_text"], a["references"] = rt, refs
                a["status"] = "done"
            except ProblemError as e:
                a["status"], a["errors"] = "invalid", [e.detail]
        actions.append(a)
    if mode == "live" and not actions and not text:
        text = "The model returned no actionable plan. Try rephrasing."
    audit(db, request, p, f"ai.command.{mode}", "ai", None,
          result="ok" if any(a["status"] in ("ready", "done") for a in actions) else "no_action")
    db.commit()
    return {"mode": mode, "text": text, "note": note or None, "actions": actions, "usage": usage,
            "ai_requests_used": sess.ai_requests_used, "ai_requests_limit": s.ai_max_requests_per_session,
            "answered_by": answered,
            "labels": {"mode": _label(answered)}}


def _label(a: dict) -> str:
    if a["by"] == "rules":
        return "Deterministic rule parser (no LLM)"
    who = "Primary model" if a["by"] == "primary" else "Fallback model"
    return f"{who}: {a['model'] or 'model id not reported'} (as reported by the provider)"


@router.post("/describe")
def describe(body: DescribeIn, request: Request, db: Session = Depends(get_db), p: Principal = Depends(writer("viewer"))):
    text, refs = _describe(db, p, body.topic, body.run_id, body.comparison_id, body.region_id)
    polished = False
    provider = get_provider()
    if body.polish and not isinstance(provider, DisabledProvider):
        sess = db.merge(p.session)
        if sess.ai_requests_used < get_settings().ai_max_requests_per_session:
            sess.ai_requests_used += 1
            db.commit()
            text, polished = cmd.polish(provider, text)
    return {"text": text, "references": refs, "source": "template + stored statistics",
            "ai_polished": polished, "classification": "simulated" if body.topic in ("current_run", "comparison")
            else "documentation"}
