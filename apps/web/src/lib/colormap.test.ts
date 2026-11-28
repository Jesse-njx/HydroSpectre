import { describe, expect, it } from 'vitest'
import { CONC_SCALE, LUT_INFERNO, buildLut, concToT, lerpFrames } from './colormap'
import { FrameStore, mulberry32 } from './frames'
import { effectiveCurrent } from '../components/ParamPanel'
import type { ScenarioParams } from './api'

describe('colour scale', () => {
  it('maps the fixed log scale onto [0, 1]', () => {
    expect(concToT(0)).toBe(0)
    expect(concToT(CONC_SCALE.min)).toBe(0)
    expect(concToT(CONC_SCALE.max)).toBeCloseTo(1, 9)
    expect(concToT(1e6)).toBe(1)
    // geometric midpoint of the scale sits at t = 0.5
    expect(concToT(Math.sqrt(CONC_SCALE.min * CONC_SCALE.max))).toBeCloseTo(0.5, 9)
  })

  it('builds a 256-entry RGB LUT that hits the end stops', () => {
    const lut = buildLut([
      [0, [0, 0, 0]],
      [1, [255, 128, 10]],
    ])
    expect(lut.length).toBe(256 * 3)
    expect([lut[0], lut[1], lut[2]]).toEqual([0, 0, 0])
    expect([lut[765], lut[766], lut[767]]).toEqual([255, 128, 10])
    expect(LUT_INFERNO.length).toBe(768)
  })
})

describe('frame interpolation', () => {
  it('lerps linearly and copies when there is no next frame', () => {
    const a = new Float32Array([0, 10, 20])
    const b = new Float32Array([10, 10, 0])
    const out = new Float32Array(3)
    expect(Array.from(lerpFrames(a, b, 0.25, out))).toEqual([2.5, 10, 15])
    expect(Array.from(lerpFrames(a, null, 0.7, out))).toEqual([0, 10, 20])
  })

  it('samples only frames that are actually loaded', () => {
    const s = new FrameStore((i) => `/f/${i}`, 4)
    expect(s.sample(1.5)).toBeNull()
    s.frames[0] = new Float32Array([1])
    s.frames[1] = new Float32Array([2])
    s.frames[2] = new Float32Array([3])
    const mid = s.sample(1.5)!
    expect(mid.a[0]).toBe(2)
    expect(mid.b![0]).toBe(3)
    expect(mid.f).toBeCloseTo(0.5)
    // frame 3 is missing: fall back to the last loaded frame, no extrapolation
    const late = s.sample(3.2)!
    expect(late.a[0]).toBe(3)
    expect(late.b).toBeNull()
    expect(late.ia).toBe(2)
    expect(s.bufferedCount).toBe(3)
  })

  it('particle PRNG is deterministic for a seed', () => {
    const r1 = mulberry32(42)
    const r2 = mulberry32(42)
    const xs = Array.from({ length: 5 }, () => r1())
    expect(Array.from({ length: 5 }, () => r2())).toEqual(xs)
    xs.forEach((x) => expect(x >= 0 && x < 1).toBe(true))
  })
})

describe('effective current preview', () => {
  const base = {
    wind: { speed_mps: 5, direction_deg: 225 },
    wind_drift_factor: 0.02,
    current: { u_mps: 0.02, v_mps: 0 },
  } as unknown as ScenarioParams

  it('matches the backend rule: drift points downwind (wind FROM 225 deg pushes to the north-east)', () => {
    const { u, v } = effectiveCurrent(base)
    const d = 0.02 * 5 * Math.SQRT1_2
    expect(u).toBeCloseTo(0.02 + d, 9)
    expect(v).toBeCloseTo(d, 9)
  })

  it('a westerly wind (from 270 deg) pushes east only', () => {
    const { u, v } = effectiveCurrent({ ...base, wind: { speed_mps: 10, direction_deg: 270 }, current: { u_mps: 0, v_mps: 0 } })
    expect(u).toBeCloseTo(0.2, 9)
    expect(v).toBeCloseTo(0, 9)
  })
})
