"""Scenario -> solver translation, artifact storage, intervention rules, comparison maths."""
from __future__ import annotations

import copy
import hashlib
import json
import math
from pathlib import Path

import numpy as np

from ..config import get_settings
from ..errors import ProblemError
from ..model.solver import MODEL_VERSION, GridSource, SolverInput, SolverOutput
from .region import SOURCE_PRESETS, WETLAND_MAX_EXTRA_DECAY, load_region_grid, wetland_mask

FRAME_DTYPE = "<f4"


def effective_current(params: dict) -> tuple[float, float]:
    """Background current + wind drift (simplified: drift = factor * wind speed, downwind)."""
    w = params["wind"]
    to_rad = math.radians((w["direction_deg"] + 180.0) % 360.0)
    k = params.get("wind_drift_factor", 0.02)
    u = params["current"]["u_mps"] + k * w["speed_mps"] * math.sin(to_rad)
    v = params["current"]["v_mps"] + k * w["speed_mps"] * math.cos(to_rad)
    return round(u, 9), round(v, 9)


def all_sources(params: dict) -> list[dict]:
    return [params["source"], *params.get("additional_sources", [])]


def validate_scenario_geometry(params: dict) -> None:
    g = load_region_grid()
    if params.get("initial_condition_id"):
        initial_condition(params["initial_condition_id"])  # 422 unknown_initial_condition at creation, not in the job
    for s in all_sources(params):
        if not g.is_water(s["lon"], s["lat"]):
            raise ProblemError(422, "source_not_in_water",
                               f"Source '{s['id']}' at ({s['lat']:.4f}, {s['lon']:.4f}) is not on a water cell of the lake mask.")


def initial_condition(ic_id: str | None) -> np.ndarray | None:
    """Optional initial state from a historical MODIS chl-a grid: C0 = chl / 10 mg m-3 (relative units)."""
    if not ic_id:
        return None
    date = ic_id.removeprefix("modis-chl-")
    events = json.loads((get_settings().fixtures_dir / "imagery" / "events.json").read_text())["events"]
    ev = next((e for e in events if e["date"] == date), None)
    if ev is None:
        raise ProblemError(422, "unknown_initial_condition", "No cached MODIS chlorophyll grid for that date.")
    g = load_region_grid()
    chl = ev["chl_8day"]
    lats, lons = np.array(chl["lats"]), np.array(chl["lons"])
    vals = np.array([[np.nan if v is None else v for v in row] for row in chl["values"]], dtype=float)
    out = np.zeros((g.ny, g.nx))
    for j, lat in enumerate(g.lat_c):
        jj = int(np.abs(lats - lat).argmin())
        for i, lon in enumerate(g.lon_c):
            ii = int(np.abs(lons - lon).argmin())
            v = vals[jj, ii]
            out[j, i] = 0.0 if not np.isfinite(v) else max(v, 0.0) / 10.0
    return out * g.mask


def build_solver_input(params: dict) -> SolverInput:
    g = load_region_grid()
    u, v = effective_current(params)
    sources = []
    for s in all_sources(params):
        j, i = g.lonlat_to_cell(s["lon"], s["lat"])
        sources.append(GridSource(i=i, j=j, intensity_per_h=float(s["intensity"]), radius_m=float(s["radius_m"]),
                                  id=s["id"]))
    extra = None
    for z in params.get("wetland_zones", []):
        extra = np.zeros(g.mask.shape) if extra is None else extra
        extra += wetland_mask(z["zone_id"]) * z["removal_fraction"] * WETLAND_MAX_EXTRA_DECAY
    probes = {}
    from .stations_cache import station_cells  # local import to avoid cycles

    probes.update(station_cells())
    return SolverInput(mask=g.mask, dx=g.dx, dy=g.dy, u=u, v=v, diffusion=float(params["diffusion_m2s"]),
                       decay=float(params["decay_per_s"]), duration_s=params["duration_hours"] * 3600.0,
                       frame_interval_s=params["frame_interval_hours"] * 3600.0, sources=sources,
                       initial=initial_condition(params.get("initial_condition_id")), extra_decay=extra,
                       threshold=float(params.get("threshold_ru", 1.0)), probes=probes)


def input_hash(params: dict, seed: int) -> str:
    g = load_region_grid()
    params = {k: v for k, v in params.items() if k != "name"}  # cosmetic name does not change results
    canon = json.dumps({"params": params, "seed": seed, "model": MODEL_VERSION,
                        "mask": g.meta["mask_checksum_sha256"]}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canon.encode()).hexdigest()


# ---------------------------------------------------------------- artifacts
def run_dir(run_id: str) -> Path:
    # path is generated server-side from a UUID; never from client input
    return get_settings().data_dir / "runs" / run_id


def write_artifacts(run_id: str, out: SolverOutput) -> tuple[str, dict]:
    d = run_dir(run_id)
    d.mkdir(parents=True, exist_ok=True)
    arr = np.ascontiguousarray(out.frames.astype(FRAME_DTYPE))
    raw = arr.tobytes()
    (d / "frames.f32").write_bytes(raw)
    manifest = {"shape": list(arr.shape), "dtype": "float32", "endianness": "little", "order": "C (frame, row, col)",
                "row_order": "south_to_north", "unit": "relative units (RU)", "sha256": hashlib.sha256(raw).hexdigest(),
                "times_h": out.times_h}
    (d / "manifest.json").write_text(json.dumps(manifest))
    return str(d.relative_to(get_settings().data_dir)), manifest


def read_frame(artifact_path: str, index: int) -> tuple[bytes, dict]:
    d = get_settings().data_dir / artifact_path
    manifest = json.loads((d / "manifest.json").read_text())
    t, ny, nx = manifest["shape"]
    if not 0 <= index < t:
        raise ProblemError(404, "frame_not_found", "Frame index out of range.")
    mm = np.memmap(d / "frames.f32", dtype=FRAME_DTYPE, mode="r", shape=(t, ny, nx))
    return bytes(np.ascontiguousarray(mm[index]).tobytes()), manifest


def read_all_frames(artifact_path: str) -> np.ndarray:
    d = get_settings().data_dir / artifact_path
    manifest = json.loads((d / "manifest.json").read_text())
    return np.fromfile(d / "frames.f32", dtype=FRAME_DTYPE).reshape(manifest["shape"])


# ---------------------------------------------------------------- interventions
INTERVENTION_CATALOG = [
    {"kind": "agricultural_runoff_reduction", "name": "Agricultural Runoff Reduction",
     "targets": "sources with kind = agricultural_tributary (or listed source_ids)",
     "effect": "load *= (1 - reduction_fraction)",
     "description": "Represents field practices (4R nutrient stewardship, cover crops, drainage water management) "
                    "as a fractional cut in tributary load. The fraction is a user assumption, not a measured efficiency.",
     "media_key": "farm_paulding_oh"},
    {"kind": "wastewater_treatment_upgrade", "name": "Wastewater Treatment Upgrade",
     "targets": "sources with kind = municipal_point (or listed source_ids)",
     "effect": "load *= (1 - reduction_fraction)",
     "description": "Represents tighter effluent phosphorus limits at municipal plants as a fractional cut "
                    "in point-source load.", "media_key": "wastewater_plant"},
    {"kind": "wetland_buffer", "name": "Wetland / Riparian Buffer",
     "targets": "water cells inside the chosen nearshore zone (area_id)",
     "effect": f"extra first-order removal k_w = reduction_fraction * {WETLAND_MAX_EXTRA_DECAY:.3e} 1/s in the zone",
     "description": "Represents nutrient retention by restored coastal wetlands as extra removal in a nearshore zone. "
                    "Illustrative rate; not calibrated.", "media_key": "constructed_wetland"},
    {"kind": "source_reduction", "name": "Generic Source Reduction",
     "targets": "all sources (or listed source_ids)", "effect": "load *= (1 - reduction_fraction)",
     "description": "Uniform fractional cut used by the AI Commander's 'X% source reduction' command.",
     "media_key": None},
]

COMBINATION_RULE = ("Load reductions on the same source combine multiplicatively: L_eff = L * PRODUCT(1 - r_i). "
                    "Wetland removal rates add to the background decay: k_eff = k + SUM(k_w).")


def apply_interventions(params: dict, interventions: list[dict]) -> tuple[dict, list[dict]]:
    new = copy.deepcopy(params)
    log = []
    sources = all_sources(new)
    for iv in interventions:
        r = float(iv["reduction_fraction"])
        kind = iv["kind"]
        if kind == "wetland_buffer":
            zone = iv.get("area_id") or "maumee_bay"
            zones = new.setdefault("wetland_zones", [])
            existing = next((z for z in zones if z["zone_id"] == zone), None)
            if existing:
                existing["removal_fraction"] = min(1.0, existing["removal_fraction"] + r)
            else:
                zones.append({"zone_id": zone, "removal_fraction": r})
            log.append({"kind": kind, "area_id": zone, "extra_decay_per_s": r * WETLAND_MAX_EXTRA_DECAY,
                        "reduction_fraction": r})
            continue
        if iv.get("source_ids"):
            targets = [s for s in sources if s["id"] in iv["source_ids"]]
        elif kind == "agricultural_runoff_reduction":
            targets = [s for s in sources if s["kind"] == "agricultural_tributary"]
        elif kind == "wastewater_treatment_upgrade":
            targets = [s for s in sources if s["kind"] == "municipal_point"]
        else:
            targets = sources
        if not targets:
            raise ProblemError(422, "intervention_targets_nothing",
                               f"'{kind}' does not apply to any source in this scenario.")
        for s in targets:
            before = s["intensity"]
            s["intensity"] = round(before * (1.0 - r), 9)
            log.append({"kind": kind, "source_id": s["id"], "intensity_before": before,
                        "intensity_after": s["intensity"], "reduction_fraction": r})
    return new, log


def compare_metrics(base: dict, inter: dict) -> dict:
    def pct(b, i):
        return None if b <= 0 else (i - b) / b * 100.0

    rows = []
    for k, t in enumerate(base["time_h"]):
        b_m, i_m = base["mass_proxy"][k], inter["mass_proxy"][k]
        b_a, i_a = base["affected_area_km2"][k], inter["affected_area_km2"][k]
        b_x, i_x = base["max"][k], inter["max"][k]
        rows.append({"time_h": t, "baseline_mass": b_m, "intervention_mass": i_m, "mass_diff": i_m - b_m,
                     "mass_pct_change": pct(b_m, i_m), "baseline_area_km2": b_a, "intervention_area_km2": i_a,
                     "area_diff_km2": i_a - b_a, "area_pct_change": pct(b_a, i_a), "baseline_max": b_x,
                     "intervention_max": i_x, "max_diff": i_x - b_x, "max_pct_change": pct(b_x, i_x)})
    final = rows[-1]
    peak_b = max(base["affected_area_km2"])
    peak_i = max(inter["affected_area_km2"])
    return {"aligned": rows, "threshold_ru": base["threshold"],
            "summary": {"final_time_h": final["time_h"], "final_mass_pct_change": final["mass_pct_change"],
                        "final_area_pct_change": final["area_pct_change"],
                        "final_max_pct_change": final["max_pct_change"],
                        "peak_area_baseline_km2": peak_b, "peak_area_intervention_km2": peak_i,
                        "peak_area_pct_change": pct(peak_b, peak_i)},
            "note": "Percent change is reported only where the baseline value is > 0. These are modelled "
                    "differences of a simplified transport proxy, not real-world treatment efficiency."}


def source_presets_public() -> list[dict]:
    return SOURCE_PRESETS
