from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..errors import ProblemError
from ..models import AuditLog, Comparison, Report, SimulationRun
from ..schemas.scenario import ReportCreate
from ..security.auth import Principal, audit, current_principal, require_role, writer
from ..services.reports import build_report, checksum, render
from ..services.seed import reset_demo
from .sim import owned

router = APIRouter(prefix="/api/v1", tags=["reports"])
EXT = {"json": "json", "csv": "csv", "md": "md", "html": "html"}
MEDIA = {"json": "application/json", "csv": "text/csv", "md": "text/markdown", "html": "text/html; charset=utf-8"}
# The HTML decision brief is static: inline styles and an inline SVG chart only. No scripts, no remote loads.
HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'"


@router.post("/reports", status_code=201)
def create_report(body: ReportCreate, request: Request, db: Session = Depends(get_db),
                  p: Principal = Depends(writer("viewer"))):
    run = cmp = None
    if body.run_id:
        run = owned(db, SimulationRun, body.run_id, p)
        if run.status != "succeeded":
            raise ProblemError(409, "run_not_ready", "Run has not finished.")
    else:
        cmp = owned(db, Comparison, body.comparison_id, p)
        if cmp.status != "succeeded":
            raise ProblemError(409, "comparison_not_ready", "Comparison has not finished.")
    doc = build_report(db, run, cmp)
    content, _ = render(doc, body.format)
    rep = Report(workspace_id=p.workspace.id, run_id=body.run_id, comparison_id=body.comparison_id,
                 format=body.format, path="", checksum=checksum(content), created_by=p.user.id)
    db.add(rep)
    db.flush()
    d = get_settings().data_dir / "reports"
    d.mkdir(parents=True, exist_ok=True)
    rep.path = f"reports/{rep.id}.{EXT[body.format]}"
    (get_settings().data_dir / rep.path).write_bytes(content)
    audit(db, request, p, "report.create", "report", rep.id)
    db.commit()
    return {"id": rep.id, "format": rep.format, "sha256": rep.checksum, "bytes": len(content),
            "download_url": f"/api/v1/reports/{rep.id}/download"}


@router.get("/reports/{report_id}/download")
def download_report(report_id: str, inline: bool = Query(False), db: Session = Depends(get_db),
                    p: Principal = Depends(current_principal)):
    rep = owned(db, Report, report_id, p)
    content = (get_settings().data_dir / rep.path).read_bytes()
    kind = "comparison" if rep.comparison_id else "simulation"
    if rep.format == "html":
        kind = "decision-brief"
    fname = f"hydrospectre-{kind}-{(rep.comparison_id or rep.run_id)[:8]}.{EXT[rep.format]}"
    headers = {"Content-Disposition": f'{"inline" if inline else "attachment"}; filename="{fname}"',
               "X-Content-SHA256": rep.checksum}
    if rep.format == "html":  # allow the brief to be previewed in a same-origin frame and printed
        headers |= {"Content-Security-Policy": HTML_CSP, "X-Frame-Options": "SAMEORIGIN"}
    return Response(content, media_type=MEDIA[rep.format], headers=headers)


@router.post("/admin/reset-demo")
def admin_reset(request: Request, db: Session = Depends(get_db), p: Principal = Depends(writer("admin"))):
    out = reset_demo(db)
    audit(db, request, p, "admin.reset_demo", "workspace", p.workspace.id)
    db.commit()
    return out


@router.get("/admin/audit")
def audit_log(limit: int = Query(50, ge=1, le=100), db: Session = Depends(get_db),
              p: Principal = Depends(require_role("admin"))):
    rows = db.scalars(select(AuditLog).where(AuditLog.workspace_id == p.workspace.id)
                      .order_by(AuditLog.ts.desc()).limit(limit))
    return {"items": [{"id": a.id, "actor_id": a.actor_id, "action": a.action, "resource_type": a.resource_type,
                       "resource_id": a.resource_id, "result": a.result, "ts": a.ts.isoformat(),
                       "request_id": a.request_id} for a in rows], "next_cursor": None}
