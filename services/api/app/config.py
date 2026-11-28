"""Application settings, read from environment variables (and the repo-root .env)."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]
API_ROOT = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=str(REPO_ROOT / ".env"), extra="ignore", env_ignore_empty=True)

    app_env: Literal["dev", "test", "prod"] = "dev"
    database_url: str = f"sqlite:///{REPO_ROOT / 'var' / 'hydrospectre.db'}"
    data_dir: Path = REPO_ROOT / "var" / "data"
    fixtures_dir: Path = REPO_ROOT / "fixtures"
    public_app_origin: str = "http://localhost:5173"
    extra_allowed_origins: str = "http://127.0.0.1:5173"
    session_secret: str = Field(default="dev-insecure-session-secret-change-me", min_length=16)
    session_ttl_hours: int = 12
    demo_login_enabled: bool = True

    # AI provider (OpenAI-compatible). Key is server-side only.
    ai_mode: Literal["live", "demo", "disabled"] = "disabled"
    ai_base_url: str = ""
    ai_api_key: str = ""
    ai_model: str = ""
    ai_max_tokens: int = 2000
    ai_timeout_seconds: float = 40.0
    ai_max_requests_per_session: int = 40
    ai_max_concurrent: int = 2
    # Chain used by the AI Commander: primary (short timeout, no retries) -> fallback once -> rule parser
    ai_primary_timeout_seconds: float = 12.0
    ai_fallback_base_url: str = ""
    ai_fallback_api_key: str = ""
    ai_fallback_model: str = ""
    ai_fallback_timeout_seconds: float = 12.0
    # Backup model on the PRIMARY base URL and key, tried last (labelled "fallback"). Keeps failover working when the
    # separate fallback provider has no credit or is down.
    ai_backup_model: str = ""
    # Sent as reasoning_effort to the primary provider ("" = omit). "low" stops the model spending seconds on hidden
    # reasoning for what is a tool-selection task. Dropped automatically if the provider rejects the parameter.
    ai_reasoning_effort: str = "low"
    ai_fallback_reasoning_effort: str = ""
    # Seconds between background health probes of the primary endpoint (0 = off). See providers.ai.EndpointMonitor.
    ai_health_probe_seconds: float = 20.0

    # Job limits
    job_workers: int = 2
    job_timeout_seconds: float = 120.0
    max_active_jobs_per_workspace: int = 4
    max_jobs_per_user_per_day: int = 300
    max_request_bytes: int = 256_000
    max_sse_per_user: int = 8

    # Live wind from Open-Meteo (keyless, fetched server-side, cached). false = always "unavailable".
    weather_live: bool = True

    redis_url: str = ""  # optional; not required by the in-process executor

    @model_validator(mode="after")
    def _no_default_secret_in_prod(self) -> "Settings":
        if self.app_env == "prod" and self.session_secret.startswith("dev-insecure"):
            raise ValueError("SESSION_SECRET must be set to a random value when APP_ENV=prod")
        return self

    @property
    def allowed_origins(self) -> set[str]:
        extra = {o.strip() for o in self.extra_allowed_origins.split(",") if o.strip()}
        return {self.public_app_origin.rstrip("/")} | extra

    @property
    def cookie_secure(self) -> bool:
        return self.public_app_origin.startswith("https://")

    @property
    def ai_fallback_configured(self) -> bool:
        return self.ai_mode == "live" and bool(self.ai_fallback_base_url and self.ai_fallback_api_key
                                                and self.ai_fallback_model)

    @property
    def ai_backup_configured(self) -> bool:
        return self.ai_configured and bool(self.ai_backup_model) and self.ai_backup_model != self.ai_model

    @property
    def ai_configured(self) -> bool:
        return self.ai_mode == "live" and bool(self.ai_base_url and self.ai_api_key and self.ai_model)


@lru_cache
def get_settings() -> Settings:
    return Settings()
