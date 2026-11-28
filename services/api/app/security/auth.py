"""Server-side sessions, role checks, CSRF/Origin checks and audit logging."""
from __future__ import annotations

import hashlib
import hmac
import secrets
import threading
import time
from dataclasses import dataclass
from datetime import timedelta

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db, utcnow
from ..errors import ProblemError
from ..models import AuditLog, SessionRow, User, Workspace

COOKIE_NAME = "hs_session"
ROLE_RANK = {"viewer": 0, "analyst": 1, "admin": 2}


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def csrf_for(token_hash: str) -> str:
    key = get_settings().session_secret.encode()
    return hmac.new(key, f"csrf:{token_hash}".encode(), hashlib.sha256).hexdigest()


@dataclass
class Principal:
    user: User
    workspace: Workspace
    session: SessionRow

    @property
    def role(self) -> str:
        return self.user.role


def create_session(db: Session, user: User, workspace: Workspace) -> tuple[str, SessionRow]:
    token = secrets.token_urlsafe(32)
    row = SessionRow(user_id=user.id, workspace_id=workspace.id, token_hash=hash_token(token),
                     expires_at=utcnow() + timedelta(hours=get_settings().session_ttl_hours))
    db.add(row)
    db.flush()
    return token, row


def _load(db: Session, request: Request) -> Principal | None:
    token = request.cookies.get(COOKIE_NAME)
    if not token or len(token) > 200:
        return None
    row = db.scalar(select(SessionRow).where(SessionRow.token_hash == hash_token(token)))
    if row is None or row.revoked_at is not None or row.expires_at <= utcnow():
        return None
    user = db.get(User, row.user_id)
    ws = db.get(Workspace, row.workspace_id)
    if user is None or ws is None:
        return None
    return Principal(user=user, workspace=ws, session=row)


def optional_principal(request: Request, db: Session = Depends(get_db)) -> Principal | None:
    return _load(db, request)


def current_principal(request: Request, db: Session = Depends(get_db)) -> Principal:
    p = _load(db, request)
    if p is None:
        raise ProblemError(401, "unauthenticated", "Sign in with a demo identity to continue.")
    request.state.principal = p
    return p


def require_role(min_role: str):
    def dep(request: Request, p: Principal = Depends(current_principal)) -> Principal:
        if ROLE_RANK[p.role] < ROLE_RANK[min_role]:
            raise ProblemError(403, "forbidden", f"This action requires the '{min_role}' role.")
        return p

    return dep


def check_csrf(request: Request, p: Principal) -> None:
    """Called for every state-changing request made with a session cookie."""
    origin = request.headers.get("origin")
    if origin and origin.rstrip("/") not in get_settings().allowed_origins:
        raise ProblemError(403, "bad_origin", "Cross-origin request rejected.")
    sent = request.headers.get("x-csrf-token", "")
    if not hmac.compare_digest(sent, csrf_for(p.session.token_hash)):
        raise ProblemError(403, "csrf_failed", "Missing or invalid CSRF token.")


def writer(min_role: str):
    """Dependency for mutating endpoints: role check + CSRF/Origin check."""
    role_dep = require_role(min_role)

    def dep(request: Request, p: Principal = Depends(role_dep)) -> Principal:
        check_csrf(request, p)
        return p

    return dep


def audit(db: Session, request: Request | None, actor: Principal | None, action: str, resource_type: str = "",
          resource_id: str | None = None, result: str = "ok") -> None:
    db.add(AuditLog(actor_id=actor.user.id if actor else None, workspace_id=actor.workspace.id if actor else None,
                    action=action, resource_type=resource_type, resource_id=resource_id, result=result,
                    request_id=getattr(request.state, "request_id", None) if request else None))


class RateLimiter:
    """Small in-memory sliding-window limiter (single instance demo)."""

    def __init__(self, limit: int, window_s: float):
        self.limit, self.window = limit, window_s
        self.hits: dict[str, list[float]] = {}
        self.lock = threading.Lock()

    def check(self, key: str) -> float | None:
        now = time.monotonic()
        with self.lock:
            h = [t for t in self.hits.get(key, []) if now - t < self.window]
            if len(h) >= self.limit:
                self.hits[key] = h
                return self.window - (now - h[0])
            h.append(now)
            self.hits[key] = h
            return None


login_limiter = RateLimiter(limit=20, window_s=60)
ai_limiter = RateLimiter(limit=12, window_s=60)
