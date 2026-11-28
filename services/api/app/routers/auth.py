from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db, utcnow
from ..errors import ProblemError
from ..models import User, Workspace
from ..schemas.scenario import DemoLogin
from ..security.auth import (COOKIE_NAME, Principal, audit, check_csrf, create_session, csrf_for, current_principal,
                             login_limiter)
from ..services.seed import DEMO_USERS, DEMO_WS

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])

ROLE_BLURB = {
    "viewer": "Read public data and runs in the demo workspace. Cannot run simulations.",
    "analyst": "Create scenarios, run simulations and comparisons, use AI Commander.",
    "admin": "Everything an analyst can do, plus register data sources and Reset Demo.",
}


@router.get("/demo-identities")
def demo_identities():
    s = get_settings()
    return {"enabled": s.demo_login_enabled,
            "items": [{"role": r, "display_name": DEMO_USERS[r][2], "description": ROLE_BLURB[r]}
                      for r in ("analyst", "viewer", "admin")],
            "note": "Sample roles for judging. No passwords; a server-side session is created on click."}


def _session_body(p_user: User, ws: Workspace, token_hash: str, expires) -> dict:
    return {"user": {"id": p_user.id, "display_name": p_user.display_name, "role": p_user.role},
            "workspace": {"id": ws.id, "name": ws.name},
            "csrf_token": csrf_for(token_hash), "expires_at": expires.isoformat()}


@router.post("/demo-login")
def demo_login(body: DemoLogin, request: Request, response: Response, db: Session = Depends(get_db)):
    s = get_settings()
    if not s.demo_login_enabled:
        raise ProblemError(403, "demo_login_disabled", "Demo login is disabled on this deployment.")
    origin = request.headers.get("origin")
    if origin and origin.rstrip("/") not in s.allowed_origins:
        raise ProblemError(403, "bad_origin", "Cross-origin request rejected.")
    ip = request.client.host if request.client else "unknown"
    retry = login_limiter.check(ip)
    if retry:
        raise ProblemError(429, "rate_limited", "Too many sign-in attempts.", headers={"Retry-After": str(int(retry) + 1)})
    user = db.get(User, DEMO_USERS[body.role][0])
    ws = db.get(Workspace, DEMO_WS)
    if user is None or ws is None:
        raise ProblemError(503, "not_seeded", "Demo data has not been seeded yet.")
    token, row = create_session(db, user, ws)
    audit(db, request, Principal(user, ws, row), "auth.demo_login", "session", row.id)
    db.commit()
    response.set_cookie(COOKIE_NAME, token, httponly=True, samesite="lax", secure=s.cookie_secure,
                        max_age=s.session_ttl_hours * 3600, path="/")
    return _session_body(user, ws, row.token_hash, row.expires_at)


@router.get("/session")
def session(p: Principal = Depends(current_principal)):
    return _session_body(p.user, p.workspace, p.session.token_hash, p.session.expires_at) | {
        "ai_requests_used": p.session.ai_requests_used,
        "ai_requests_limit": get_settings().ai_max_requests_per_session}


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, p: Principal = Depends(current_principal),
           db: Session = Depends(get_db)):
    check_csrf(request, p)
    row = db.merge(p.session)
    row.revoked_at = utcnow()
    audit(db, request, p, "auth.logout", "session", row.id)
    db.commit()
    response.delete_cookie(COOKIE_NAME, path="/")
    response.status_code = 204
    return response
