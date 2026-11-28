"""Strict request schemas for scenarios, simulations, comparisons and reports."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

LAT_RANGE = (41.35, 42.95)
LON_RANGE = (-83.55, -78.85)


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SourceIn(Strict):
    id: str = Field(default="src-1", pattern=r"^[a-z0-9_-]{1,32}$")
    name: str = Field(default="Custom source", max_length=80)
    kind: Literal["agricultural_tributary", "municipal_point", "generic"] = "generic"
    lat: float = Field(ge=LAT_RANGE[0], le=LAT_RANGE[1])
    lon: float = Field(ge=LON_RANGE[0], le=LON_RANGE[1])
    intensity: float = Field(ge=0, le=1000, description="Load in mass-proxy units per hour (RU*km2/h)")
    radius_m: float = Field(default=4000, ge=500, le=20000)


class WindIn(Strict):
    speed_mps: float = Field(ge=0, le=25)
    direction_deg: float = Field(ge=0, le=360, description="Meteorological: direction the wind blows FROM")


class CurrentIn(Strict):
    u_mps: float = Field(ge=-1, le=1, description="Eastward background current")
    v_mps: float = Field(ge=-1, le=1, description="Northward background current")


class WetlandZoneIn(Strict):
    zone_id: Literal["maumee_bay", "sandusky_bay"]
    removal_fraction: float = Field(ge=0, le=1)


class ScenarioCreate(Strict):
    region_id: str = Field(max_length=64)
    name: str = Field(default="Untitled scenario", min_length=1, max_length=120)
    source: SourceIn
    additional_sources: list[SourceIn] = Field(default_factory=list, max_length=4)
    initial_condition_id: str | None = Field(default=None, pattern=r"^modis-chl-\d{4}-\d{2}-\d{2}$")
    wind: WindIn
    wind_drift_factor: float = Field(default=0.02, ge=0, le=0.05)
    current: CurrentIn
    diffusion_m2s: float = Field(ge=1, le=1000)
    decay_per_s: float = Field(ge=0, le=1e-4)
    duration_hours: int = Field(ge=1, le=168)
    frame_interval_hours: Literal[1, 2, 3, 6] = 2
    threshold_ru: float = Field(default=1.0, ge=0.01, le=100)
    wetland_zones: list[WetlandZoneIn] = Field(default_factory=list, max_length=2)
    seed: int = Field(default=42, ge=0, le=2**31 - 1)

    @model_validator(mode="after")
    def _check(self):
        if self.duration_hours % self.frame_interval_hours:
            raise ValueError("duration_hours must be a multiple of frame_interval_hours")
        ids = [self.source.id] + [s.id for s in self.additional_sources]
        if len(set(ids)) != len(ids):
            raise ValueError("source ids must be unique")
        return self


class SimulationCreate(Strict):
    scenario_id: str = Field(max_length=64)


InterventionKind = Literal["agricultural_runoff_reduction", "wastewater_treatment_upgrade", "wetland_buffer",
                           "source_reduction"]


class InterventionIn(Strict):
    kind: InterventionKind
    reduction_fraction: float = Field(ge=0, le=0.95)
    source_ids: list[str] | None = Field(default=None, max_length=5)
    area_id: Literal["maumee_bay", "sandusky_bay"] | None = None


class ComparisonCreate(Strict):
    baseline_scenario_id: str = Field(max_length=64)
    interventions: list[InterventionIn] = Field(min_length=1, max_length=4)
    name: str | None = Field(default=None, max_length=120)


class ReportCreate(Strict):
    run_id: str | None = Field(default=None, max_length=64)
    comparison_id: str | None = Field(default=None, max_length=64)
    format: Literal["json", "csv", "md", "html"] = "json"

    @model_validator(mode="after")
    def _one(self):
        if bool(self.run_id) == bool(self.comparison_id):
            raise ValueError("provide exactly one of run_id or comparison_id")
        if self.format == "html" and not self.comparison_id:
            raise ValueError("the html decision brief is generated from a comparison (comparison_id)")
        return self


class DemoLogin(Strict):
    role: Literal["viewer", "analyst", "admin"]


class DataSourceCreate(Strict):
    external_id: str = Field(pattern=r"^[a-z0-9:_.-]{3,120}$")
    title: str = Field(min_length=3, max_length=300)
    url: str = Field(pattern=r"^https://[^\s]{4,500}$")
    license: str = Field(min_length=2, max_length=300)
    kind: Literal["vector", "raster", "observations", "photo", "satellite", "buoy"]
