"""Lake Erie grid, mask and model presets (loaded from committed offline fixtures)."""
from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache

import numpy as np

from ..config import get_settings


@dataclass(frozen=True)
class RegionGrid:
    meta: dict
    mask: np.ndarray  # (ny, nx) uint8, row 0 = south
    lon_c: np.ndarray
    lat_c: np.ndarray

    @property
    def nx(self) -> int:
        return int(self.mask.shape[1])

    @property
    def ny(self) -> int:
        return int(self.mask.shape[0])

    @property
    def dx(self) -> float:
        return float(self.meta["grid"]["dx_m"])

    @property
    def dy(self) -> float:
        return float(self.meta["grid"]["dy_m"])

    def lonlat_to_cell(self, lon: float, lat: float) -> tuple[int, int]:
        b = self.meta["bounds"]
        if not (b["lon_min"] <= lon <= b["lon_max"] and b["lat_min"] <= lat <= b["lat_max"]):
            raise ValueError("point outside region bounds")
        i = int((lon - b["lon_min"]) / (b["lon_max"] - b["lon_min"]) * self.nx)
        j = int((lat - b["lat_min"]) / (b["lat_max"] - b["lat_min"]) * self.ny)
        return min(j, self.ny - 1), min(i, self.nx - 1)

    def is_water(self, lon: float, lat: float) -> bool:
        try:
            j, i = self.lonlat_to_cell(lon, lat)
        except ValueError:
            return False
        return bool(self.mask[j, i])

    def cell_center(self, j: int, i: int) -> tuple[float, float]:
        return float(self.lon_c[i]), float(self.lat_c[j])


@lru_cache
def load_region_grid() -> RegionGrid:
    fx = get_settings().fixtures_dir
    meta = json.loads((fx / "region_lake_erie.json").read_text())
    npz = np.load(fx / "lake_erie_grid.npz")
    return RegionGrid(meta=meta, mask=npz["mask"].astype(np.uint8), lon_c=npz["lon_centers"], lat_c=npz["lat_centers"])


# Source presets: points chosen inside the water mask near real river mouths / outfalls.
SOURCE_PRESETS = [
    {"id": "maumee", "name": "Maumee River mouth (Toledo, OH)", "kind": "agricultural_tributary",
     "lat": 41.715, "lon": -83.40, "default_intensity": 120.0, "radius_m": 4000.0,
     "note": "Largest tributary phosphorus load to the western basin (mostly agricultural)."},
    {"id": "detroit", "name": "Detroit River mouth", "kind": "municipal_point",
     "lat": 42.02, "lon": -83.13, "default_intensity": 60.0, "radius_m": 4000.0,
     "note": "Includes treated municipal effluent from the Detroit metro area."},
    {"id": "sandusky", "name": "Sandusky River / Bay", "kind": "agricultural_tributary",
     "lat": 41.50, "lon": -82.73, "default_intensity": 40.0, "radius_m": 3000.0,
     "note": "Agricultural tributary entering Sandusky Bay."},
    {"id": "cuyahoga", "name": "Cuyahoga River (Cleveland, OH)", "kind": "municipal_point",
     "lat": 41.53, "lon": -81.72, "default_intensity": 30.0, "radius_m": 3000.0,
     "note": "Urban river with combined-sewer and treatment-plant inputs."},
]

# Wetland / riparian buffer zones (lon/lat boxes intersected with the water mask)
WETLAND_ZONES = [
    {"id": "maumee_bay", "name": "Maumee Bay nearshore wetlands",
     "bbox": {"lon_min": -83.50, "lat_min": 41.65, "lon_max": -83.25, "lat_max": 41.80}},
    {"id": "sandusky_bay", "name": "Sandusky Bay marshes",
     "bbox": {"lon_min": -82.95, "lat_min": 41.42, "lon_max": -82.65, "lat_max": 41.52}},
]
WETLAND_MAX_EXTRA_DECAY = 1.0 / 86400.0  # 1/s at reduction_fraction = 1 (illustrative)

REGIONAL_VIEWS = {
    "whole_lake": {"center": [-81.2, 42.15], "zoom": 6.6, "pitch": 40, "bearing": -8},
    "western_basin": {"center": [-82.95, 41.75], "zoom": 8.4, "pitch": 50, "bearing": -12},
    "central_basin": {"center": [-81.4, 41.95], "zoom": 7.6, "pitch": 45, "bearing": -10},
    "eastern_basin": {"center": [-79.8, 42.55], "zoom": 8.0, "pitch": 45, "bearing": -10},
}


def wetland_mask(zone_id: str) -> np.ndarray:
    g = load_region_grid()
    zone = next((z for z in WETLAND_ZONES if z["id"] == zone_id), None)
    if zone is None:
        raise ValueError("unknown wetland zone")
    b = zone["bbox"]
    LON, LAT = np.meshgrid(g.lon_c, g.lat_c)
    m = (LON >= b["lon_min"]) & (LON <= b["lon_max"]) & (LAT >= b["lat_min"]) & (LAT <= b["lat_max"])
    return m & g.mask.astype(bool)


def validate_presets() -> None:
    g = load_region_grid()
    for s in SOURCE_PRESETS:
        if not g.is_water(s["lon"], s["lat"]):
            raise RuntimeError(f"preset source {s['id']} is not on a water cell")
    for z in WETLAND_ZONES:
        if wetland_mask(z["id"]).sum() == 0:
            raise RuntimeError(f"wetland zone {z['id']} has no water cells")
