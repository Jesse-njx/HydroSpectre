"""Grid cells of monitoring stations, used as simulated 'probes' (clearly labelled simulated)."""
from __future__ import annotations

import json
from functools import lru_cache

from ..config import get_settings
from .region import load_region_grid


@lru_cache
def station_cells() -> dict[str, tuple[int, int]]:
    g = load_region_grid()
    data = json.loads((get_settings().fixtures_dir / "stations_glerl.json").read_text())
    out = {}
    for s in data["stations"]:
        try:
            j, i = g.lonlat_to_cell(s["lon"], s["lat"])
        except ValueError:
            continue
        if g.mask[j, i]:
            out[s["external_id"]] = (j, i)
    return out
