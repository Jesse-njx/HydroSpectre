"""2-D advection-diffusion-source-decay solver on a masked lake grid.

    dC/dt = -u dC/dx - v dC/dy + D (d2C/dx2 + d2C/dy2) + S - k C

* C is a *relative* concentration (dimensionless "relative units", RU). It is an
  educational transport proxy for a conservative-ish nutrient/pollutant input,
  NOT a calibrated chlorophyll or algal-bloom growth model.
* Grid: regular cells of dx by dy metres (local projection, see region metadata),
  ``mask`` = 1 for water. Row 0 is the southernmost row, column 0 the westernmost.
* Advection: first-order upwind, written in flux form on cell faces. Faces that
  touch land (or the domain edge) carry zero flux -> no-flux coastline, nothing
  crosses into land, and the scheme conserves mass exactly when S = k = 0.
* Diffusion: explicit 5-point stencil, also in flux form with zero flux across
  land faces.
* Decay: exact exponential factor exp(-k dt) per step (operator splitting), with
  an optional per-cell extra decay field (used for wetland buffers).
* Sources: Gaussian footprint (sigma = radius_m) normalised over water cells;
  ``intensity`` is in mass-proxy units per hour (RU*km2/h), integrated per step.
* Time step: dt chosen so |u|dt/dx + |v|dt/dy + 2Ddt(1/dx2 + 1/dy2) <= cfl
  (default 0.9), which keeps the scheme monotone (no new negatives).
"""
from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass, field

import numpy as np

MODEL_VERSION = "hs-adr-1.2.0"


class NumericalError(RuntimeError):
    pass


class Cancelled(RuntimeError):
    pass


@dataclass(frozen=True)
class GridSource:
    i: int  # column
    j: int  # row
    intensity_per_h: float  # RU*km2 per hour
    radius_m: float
    id: str = "src"


@dataclass
class SolverInput:
    mask: np.ndarray  # (ny, nx) uint8/bool
    dx: float
    dy: float
    u: float  # m/s, +east
    v: float  # m/s, +north
    diffusion: float  # m2/s
    decay: float  # 1/s
    duration_s: float
    frame_interval_s: float
    sources: list[GridSource] = field(default_factory=list)
    initial: np.ndarray | None = None
    extra_decay: np.ndarray | None = None  # (ny, nx) 1/s, added to `decay`
    threshold: float = 1.0  # RU, for affected-area metric
    probes: dict[str, tuple[int, int]] = field(default_factory=dict)  # name -> (j, i)
    cfl: float = 0.9


@dataclass
class SolverOutput:
    frames: np.ndarray  # (T, ny, nx) float32
    times_h: list[float]
    metrics: dict
    diagnostics: dict


def source_weights(mask: np.ndarray, dx: float, dy: float, src: GridSource) -> np.ndarray:
    ny, nx = mask.shape
    jj, ii = np.mgrid[0:ny, 0:nx]
    r2 = ((ii - src.i) * dx) ** 2 + ((jj - src.j) * dy) ** 2
    sigma = max(src.radius_m, 0.5 * min(dx, dy))
    w = np.exp(-r2 / (2.0 * sigma * sigma)) * (mask > 0)
    w[r2 > (3.0 * sigma) ** 2] = 0.0
    if not mask[src.j, src.i]:
        raise ValueError("source cell is not water")
    w[src.j, src.i] = max(w[src.j, src.i], 1e-12)
    return w / w.sum()


def stable_dt(u: float, v: float, D: float, dx: float, dy: float, cfl: float) -> float:
    rate = abs(u) / dx + abs(v) / dy + 2.0 * D * (1.0 / dx**2 + 1.0 / dy**2)
    return math.inf if rate == 0 else cfl / rate


def solve(
    inp: SolverInput,
    progress: Callable[[int, int], None] | None = None,
    should_cancel: Callable[[], bool] | None = None,
) -> SolverOutput:
    mask = inp.mask.astype(bool)
    ny, nx = mask.shape
    dx, dy = float(inp.dx), float(inp.dy)
    if inp.duration_s <= 0 or inp.frame_interval_s <= 0:
        raise ValueError("duration and frame interval must be positive")
    n_frames = int(round(inp.duration_s / inp.frame_interval_s))
    if abs(n_frames * inp.frame_interval_s - inp.duration_s) > 1e-6 * inp.duration_s:
        raise ValueError("duration must be a whole number of frame intervals")

    dt_max = stable_dt(inp.u, inp.v, inp.diffusion, dx, dy, inp.cfl)
    substeps = max(1, math.ceil(inp.frame_interval_s / dt_max)) if math.isfinite(dt_max) else 1
    dt = inp.frame_interval_s / substeps
    courant = abs(inp.u) * dt / dx + abs(inp.v) * dt / dy + 2 * inp.diffusion * dt * (1 / dx**2 + 1 / dy**2)
    assert courant <= inp.cfl + 1e-9

    cell_area_km2 = dx * dy / 1e6
    # Face-open masks: a face carries flux only when both adjacent cells are water.
    open_x = mask[:, :-1] & mask[:, 1:]  # (ny, nx-1) face between i and i+1
    open_y = mask[:-1, :] & mask[1:, :]  # (ny-1, nx) face between j and j+1

    # Source rate field (RU / s added to C per cell)
    S = np.zeros((ny, nx), dtype=np.float64)
    for src in inp.sources:
        if src.intensity_per_h < 0:
            raise ValueError("source intensity must be >= 0")
        w = source_weights(mask, dx, dy, src)
        S += (src.intensity_per_h / 3600.0) * w / cell_area_km2
    k = np.full((ny, nx), float(inp.decay))
    if inp.extra_decay is not None:
        k = k + inp.extra_decay
    decay_factor = np.exp(-k * dt)

    C = np.zeros((ny, nx), dtype=np.float64)
    if inp.initial is not None:
        if inp.initial.shape != (ny, nx):
            raise ValueError("initial condition shape mismatch")
        C[:] = np.where(mask, inp.initial, 0.0)
    if not np.all(np.isfinite(C)) or C.min() < 0:
        raise NumericalError("initial condition must be finite and non-negative")

    u, v, D = float(inp.u), float(inp.v), float(inp.diffusion)
    frames = np.zeros((n_frames + 1, ny, nx), dtype=np.float64)
    frames[0] = C
    clipped_total = 0
    min_seen = 0.0
    input_mass = 0.0
    decay_loss = 0.0
    total_steps = n_frames * substeps

    for f in range(1, n_frames + 1):
        if should_cancel and should_cancel():
            raise Cancelled()
        for _ in range(substeps):
            # --- advection (upwind flux form) ---
            Fx = np.zeros((ny, nx - 1))
            if u != 0.0:
                upwind = C[:, :-1] if u > 0 else C[:, 1:]
                Fx = u * upwind * open_x  # RU*m/s through the face
            Fy = np.zeros((ny - 1, nx))
            if v != 0.0:
                upwind = C[:-1, :] if v > 0 else C[1:, :]
                Fy = v * upwind * open_y
            # --- diffusion (flux form) ---
            if D != 0.0:
                Fx = Fx - D * (C[:, 1:] - C[:, :-1]) / dx * open_x
                Fy = Fy - D * (C[1:, :] - C[:-1, :]) / dy * open_y
            div = np.zeros((ny, nx))
            div[:, :-1] += Fx / dx
            div[:, 1:] -= Fx / dx
            div[:-1, :] += Fy / dy
            div[1:, :] -= Fy / dy
            C = C - dt * div + dt * S
            before = C.sum()
            C = C * decay_factor
            decay_loss += (before - C.sum()) * cell_area_km2
            input_mass += S.sum() * dt * cell_area_km2
        C[~mask] = 0.0
        if not np.all(np.isfinite(C)):
            raise NumericalError(f"non-finite concentration at frame {f}")
        cmin = float(C.min())
        cmax = float(C.max())
        min_seen = min(min_seen, cmin)
        if cmin < 0:
            tol = 1e-9 * max(cmax, 1.0)
            if cmin < -tol:
                raise NumericalError(f"negative concentration {cmin:.3e} at frame {f}")
            clipped_total += int((C < 0).sum())
            C[C < 0] = 0.0
        frames[f] = C
        if progress:
            progress(f * substeps, total_steps)

    times_h = [round(t * inp.frame_interval_s / 3600.0, 6) for t in range(n_frames + 1)]
    metrics = compute_metrics(frames, mask, dx, dy, inp.threshold, times_h, inp.probes)
    frames = frames.astype(np.float32)
    diagnostics = {
        "model_version": MODEL_VERSION,
        "dt_s": dt,
        "substeps_per_frame": substeps,
        "total_steps": total_steps,
        "courant_number": round(courant, 6),
        "cfl_limit": inp.cfl,
        "negative_values_clipped": clipped_total,
        "min_value_before_clip": min_seen,
        "cumulative_source_input": input_mass,
        "cumulative_decay_loss": decay_loss,
        "final_mass_proxy": metrics["mass_proxy"][-1],
        "initial_mass_proxy": metrics["mass_proxy"][0],
        "budget_residual": metrics["mass_proxy"][-1]
        - (metrics["mass_proxy"][0] + input_mass - decay_loss),
        "boundary": "no-flux at coastline and domain edge (closed basin; outflow to the Niagara River is not modelled)",
    }
    return SolverOutput(frames=frames, times_h=times_h, metrics=metrics, diagnostics=diagnostics)


def compute_metrics(
    frames: np.ndarray,
    mask: np.ndarray,
    dx: float,
    dy: float,
    threshold: float,
    times_h: list[float],
    probes: dict[str, tuple[int, int]] | None = None,
) -> dict:
    mask = mask.astype(bool)
    area = dx * dy / 1e6
    ny, nx = mask.shape
    jj, ii = np.mgrid[0:ny, 0:nx]
    n_water = int(mask.sum())
    out: dict = {"time_h": times_h, "mass_proxy": [], "mean": [], "max": [], "affected_area_km2": [],
                 "centroid_ij": [], "threshold": threshold, "cell_area_km2": area, "water_cells": n_water,
                 "units": {"mass_proxy": "RU*km2", "mean": "RU", "max": "RU", "affected_area_km2": "km2"},
                 "probes": {k: [] for k in (probes or {})}}
    for fr in frames:
        f = fr.astype(np.float64)
        m = float(f.sum() * area)
        out["mass_proxy"].append(m)
        out["mean"].append(float(f[mask].mean()) if n_water else 0.0)
        out["max"].append(float(f.max()))
        out["affected_area_km2"].append(float((f >= threshold).sum() * area))
        tot = f.sum()
        out["centroid_ij"].append(
            [float((f * jj).sum() / tot), float((f * ii).sum() / tot)] if tot > 0 else None
        )
        for name, (j, i) in (probes or {}).items():
            out["probes"][name].append(float(f[j, i]))
    return out
