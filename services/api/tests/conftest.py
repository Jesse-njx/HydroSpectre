"""Test fixtures: a temporary SQLite database migrated with Alembic and seeded deterministically.

Differences from production: SQLite instead of PostgreSQL, AI_MODE=disabled (no network), and a
fresh data directory per test session.
"""
from __future__ import annotations

import os
import tempfile
import time
from pathlib import Path

_tmp = Path(tempfile.mkdtemp(prefix="hs-test-"))
os.environ.update({
    "DATABASE_URL": f"sqlite:///{_tmp / 'test.db'}",
    "DATA_DIR": str(_tmp / "data"),
    "AI_MODE": "disabled",
    "AI_API_KEY": "",
    "SESSION_SECRET": "test-secret-0123456789abcdef",
    "APP_ENV": "test",
    "PUBLIC_APP_ORIGIN": "http://localhost:5173",
    "MAX_ACTIVE_JOBS_PER_WORKSPACE": "50",
    "WEATHER_LIVE": "false",  # no network in tests; weather tests inject a mock transport
})

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

ORIGIN = "http://localhost:5173"


@pytest.fixture(scope="session")
def app():
    from alembic import command
    from alembic.config import Config

    from app.db import SessionLocal, init_engine
    from app.main import create_app
    from app.services.seed import seed_all

    cfg = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    command.upgrade(cfg, "head")
    init_engine()
    with SessionLocal() as db:
        seed_all(db)
    return create_app()


class Api:
    def __init__(self, client: TestClient, csrf: str | None):
        self.c, self.csrf = client, csrf

    def h(self, extra=None):
        h = {"Origin": ORIGIN}
        if self.csrf:
            h["X-CSRF-Token"] = self.csrf
        h.update(extra or {})
        return h

    def get(self, url, **kw):
        return self.c.get(url, **kw)

    def post(self, url, json=None, headers=None):
        return self.c.post(url, json=json, headers=self.h(headers))

    def wait_job(self, job_id, timeout=60):
        t0 = time.time()
        while time.time() - t0 < timeout:
            j = self.get(f"/api/v1/jobs/{job_id}").json()
            if j["status"] in ("succeeded", "failed", "cancelled"):
                return j
            time.sleep(0.1)
        raise AssertionError("job did not finish")


def login(app, role: str, handle: str | None = None) -> Api:
    from app.security.auth import ai_limiter, login_limiter

    login_limiter.hits.clear()  # tests sign in far more often than a person would
    ai_limiter.hits.clear()
    c = TestClient(app)
    if handle:  # sign in a non-demo-role identity (other workspace) directly through the session service
        from sqlalchemy import select

        from app.db import SessionLocal
        from app.models import User, Workspace, WorkspaceMember
        from app.security.auth import COOKIE_NAME, create_session, csrf_for

        with SessionLocal() as db:
            u = db.scalar(select(User).where(User.handle == handle))
            m = db.scalar(select(WorkspaceMember).where(WorkspaceMember.user_id == u.id))
            token, row = create_session(db, u, db.get(Workspace, m.workspace_id))
            db.commit()
            c.cookies.set(COOKIE_NAME, token)
            return Api(c, csrf_for(row.token_hash))
    r = c.post("/api/v1/auth/demo-login", json={"role": role}, headers={"Origin": ORIGIN})
    assert r.status_code == 200, r.text
    return Api(c, r.json()["csrf_token"])


@pytest.fixture
def analyst(app):
    return login(app, "analyst")


@pytest.fixture
def viewer(app):
    return login(app, "viewer")


@pytest.fixture
def admin(app):
    return login(app, "admin")


@pytest.fixture
def outsider(app):
    return login(app, "analyst", handle="other-analyst")


@pytest.fixture
def region_id(analyst):
    return analyst.get("/api/v1/regions").json()["items"][0]["id"]


def scenario_body(region_id, **over):
    from app.services.seed import DEFAULT_PARAMS

    b = {k: v for k, v in DEFAULT_PARAMS.items()}
    b["region_id"] = region_id
    b.update(over)
    return b
