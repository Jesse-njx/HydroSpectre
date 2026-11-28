"""Model acceptance tests (spec section 2). These run the real solver; nothing is mocked."""
from __future__ import annotations

import hashlib

import numpy as np
import pytest

from app.model.solver import GridSource, NumericalError, SolverInput, solve, stable_dt
from app.services.region import load_region_grid

DX = DY = 1000.0


def box_mask(ny=41, nx=41):
    return np.ones((ny, nx), dtype=np.uint8)


def base(mask, **kw):
    params = dict(mask=mask, dx=DX, dy=DY, u=0.0, v=0.0, diffusion=0.0, decay=0.0,
                  duration_s=6 * 3600, frame_interval_s=3600)
    params.update(kw)
    return SolverInput(**params)


def point_initial(mask, j, i, value=100.0):
    c = np.zeros(mask.shape)
    c[j, i] = value
    return c


def test_zero_source_zero_initial_stays_zero():
    out = solve(base(box_mask(), u=0.3, v=-0.2, diffusion=50.0, decay=1e-5))
    assert np.all(out.frames == 0.0)
    assert out.metrics["mass_proxy"] == [0.0] * len(out.times_h)


def test_still_water_point_diffusion_is_symmetric():
    m = box_mask()
    out = solve(base(m, diffusion=40.0, initial=point_initial(m, 20, 20)))
    f = out.frames[-1].astype(np.float64)
    assert f[20, 20] < 100.0  # it spread
    np.testing.assert_allclose(f, f[::-1, :], rtol=0, atol=1e-6 * f.max())
    np.testing.assert_allclose(f, f[:, ::-1], rtol=0, atol=1e-6 * f.max())
    np.testing.assert_allclose(f, f.T, rtol=0, atol=1e-6 * f.max())  # dx == dy -> 90 degree symmetry


def test_constant_velocity_moves_centroid_by_u_times_t():
    m = box_mask(41, 81)
    u, v = 0.5, 0.25  # m/s
    hours = 6
    inp = base(m, u=u, v=v, diffusion=5.0, initial=point_initial(m, 10, 15), duration_s=hours * 3600)
    out = solve(inp)
    j0, i0 = out.metrics["centroid_ij"][0]
    j1, i1 = out.metrics["centroid_ij"][-1]
    expected_di = u * hours * 3600 / DX  # 10.8 cells
    expected_dj = v * hours * 3600 / DY  # 5.4 cells
    assert abs((i1 - i0) - expected_di) < 0.05 * expected_di
    assert abs((j1 - j0) - expected_dj) < 0.05 * expected_dj
    # mass did not leave the (far-away) walls
    assert abs(out.metrics["mass_proxy"][-1] - out.metrics["mass_proxy"][0]) < 1e-9 * out.metrics["mass_proxy"][0]


def test_mass_conserved_without_decay_on_real_lake_mask():
    g = load_region_grid()
    mask = g.mask
    j, i = g.lonlat_to_cell(-83.30, 41.75)  # western basin
    init = np.zeros(mask.shape)
    init[mask.astype(bool)] = 0.5
    init[j, i] = 500.0
    inp = SolverInput(mask=mask, dx=g.dx, dy=g.dy, u=0.6, v=-0.4, diffusion=200.0, decay=0.0,
                      duration_s=48 * 3600, frame_interval_s=6 * 3600, initial=init)
    out = solve(inp)
    m0 = out.metrics["mass_proxy"][0]
    for m in out.metrics["mass_proxy"]:
        assert abs(m - m0) / m0 < 1e-9


def test_mass_budget_with_sources_and_decay():
    g = load_region_grid()
    j, i = g.lonlat_to_cell(-83.30, 41.75)
    src = GridSource(i=i, j=j, intensity_per_h=100.0, radius_m=4000.0)
    no_decay = solve(SolverInput(mask=g.mask, dx=g.dx, dy=g.dy, u=0.05, v=0.02, diffusion=50.0, decay=0.0,
                                 duration_s=24 * 3600, frame_interval_s=3600, sources=[src]))
    # continuous input integrated over time: 100 RU*km2/h * 24 h
    assert no_decay.metrics["mass_proxy"][-1] == pytest.approx(2400.0, rel=1e-9)
    decayed = solve(SolverInput(mask=g.mask, dx=g.dx, dy=g.dy, u=0.05, v=0.02, diffusion=50.0, decay=5e-6,
                                duration_s=24 * 3600, frame_interval_s=3600, sources=[src]))
    assert decayed.metrics["mass_proxy"][-1] < no_decay.metrics["mass_proxy"][-1]
    assert abs(decayed.diagnostics["budget_residual"]) < 1e-6 * decayed.metrics["mass_proxy"][-1]


def test_decay_reduces_total_exponentially_without_sources():
    m = box_mask()
    k = 1e-5
    out = solve(base(m, decay=k, diffusion=20.0, initial=point_initial(m, 20, 20)))
    t = out.times_h[-1] * 3600
    assert out.metrics["mass_proxy"][-1] == pytest.approx(out.metrics["mass_proxy"][0] * np.exp(-k * t), rel=1e-9)
    assert all(b < a for a, b in zip(out.metrics["mass_proxy"], out.metrics["mass_proxy"][1:]))


def test_source_reduction_scales_result_linearly():
    g = load_region_grid()
    j, i = g.lonlat_to_cell(-83.30, 41.75)

    def run(intensity):
        return solve(SolverInput(mask=g.mask, dx=g.dx, dy=g.dy, u=0.08, v=0.03, diffusion=60.0, decay=2e-6,
                                 duration_s=24 * 3600, frame_interval_s=6 * 3600,
                                 sources=[GridSource(i=i, j=j, intensity_per_h=intensity, radius_m=3000)]))

    full, reduced = run(100.0), run(70.0)
    # linear PDE + zero initial state => a 30% source cut gives exactly 30% less everywhere
    np.testing.assert_allclose(reduced.frames, 0.7 * full.frames, rtol=1e-5, atol=1e-7)
    assert reduced.metrics["mass_proxy"][-1] < full.metrics["mass_proxy"][-1]


def test_frames_finite_nonnegative_and_land_masked():
    g = load_region_grid()
    j, i = g.lonlat_to_cell(-83.30, 41.75)
    out = solve(SolverInput(mask=g.mask, dx=g.dx, dy=g.dy, u=-0.9, v=0.7, diffusion=500.0, decay=1e-6,
                            duration_s=72 * 3600, frame_interval_s=3 * 3600,
                            sources=[GridSource(i=i, j=j, intensity_per_h=300.0, radius_m=6000)]))
    assert np.all(np.isfinite(out.frames))
    assert out.frames.min() >= 0.0
    land = ~g.mask.astype(bool)
    assert np.all(out.frames[:, land] == 0.0)
    assert out.diagnostics["courant_number"] <= 0.9 + 1e-9
    assert out.diagnostics["negative_values_clipped"] == 0


def test_same_inputs_reproduce_bit_identical_output():
    g = load_region_grid()
    j, i = g.lonlat_to_cell(-83.30, 41.75)

    def run():
        return solve(SolverInput(mask=g.mask, dx=g.dx, dy=g.dy, u=0.1, v=0.05, diffusion=50.0, decay=2e-6,
                                 duration_s=12 * 3600, frame_interval_s=3600,
                                 sources=[GridSource(i=i, j=j, intensity_per_h=120.0, radius_m=4000)]))

    a, b = run(), run()
    assert hashlib.sha256(a.frames.tobytes()).hexdigest() == hashlib.sha256(b.frames.tobytes()).hexdigest()


def test_nothing_crosses_a_land_barrier():
    m = box_mask(21, 41)
    m[:, 20] = 0  # wall of land down the middle
    out = solve(base(m, u=0.8, diffusion=100.0, initial=point_initial(m, 10, 15), duration_s=12 * 3600))
    assert np.all(out.frames[:, :, 20:] == 0.0)


def test_timestep_respects_stability_limit():
    dt = stable_dt(0.5, 0.2, 100.0, 2000.0, 2000.0, 0.9)
    assert 0.5 * dt / 2000 + 0.2 * dt / 2000 + 2 * 100 * dt * (2 / 2000**2) == pytest.approx(0.9)


def test_negative_initial_condition_rejected():
    m = box_mask()
    bad = np.zeros(m.shape)
    bad[5, 5] = -1.0
    with pytest.raises(NumericalError):
        solve(base(m, initial=bad))


def test_source_on_land_rejected():
    m = box_mask()
    m[5, 5] = 0
    with pytest.raises(ValueError):
        solve(base(m, sources=[GridSource(i=5, j=5, intensity_per_h=10, radius_m=1000)]))
