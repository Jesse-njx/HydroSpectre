// Perceptually ordered colour scales and field rasterisation. The scale is FIXED (not auto-normalised per frame),
// so two maps that use the same scale are directly comparable.

export type Stop = [number, [number, number, number]]

// Control points sampled from matplotlib's "inferno" (perceptually uniform, CC0)
const INFERNO: Stop[] = [
  [0.0, [0, 0, 4]],
  [0.13, [31, 12, 72]],
  [0.25, [85, 15, 109]],
  [0.38, [136, 34, 106]],
  [0.5, [186, 54, 85]],
  [0.63, [227, 89, 51]],
  [0.75, [249, 140, 10]],
  [0.88, [249, 201, 50]],
  [1.0, [252, 255, 164]],
]
// Diverging blue-white-red style (blue = less pollution than baseline)
const DIVERGING: Stop[] = [
  [0.0, [33, 102, 172]],
  [0.25, [103, 169, 207]],
  [0.5, [235, 235, 235]],
  [0.75, [239, 138, 98]],
  [1.0, [178, 24, 43]],
]

export function buildLut(stops: Stop[]): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256 * 3)
  for (let i = 0; i < 256; i++) {
    const t = i / 255
    let k = 0
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++
    const [t0, c0] = stops[k]
    const [t1, c1] = stops[k + 1]
    const f = (t - t0) / (t1 - t0 || 1)
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = c0[c] + (c1[c] - c0[c]) * f
  }
  return lut
}

export const LUT_INFERNO = buildLut(INFERNO)
export const LUT_DIVERGING = buildLut(DIVERGING)

/** Log scale used for concentration (relative units). */
export const CONC_SCALE = { min: 0.05, max: 100, label: 'Relative concentration (RU, log scale)' }

export function concToT(v: number): number {
  if (v <= CONC_SCALE.min) return 0
  const t = Math.log10(v / CONC_SCALE.min) / Math.log10(CONC_SCALE.max / CONC_SCALE.min)
  return Math.min(1, t)
}

export function lutCss(lut: Uint8ClampedArray, t: number): string {
  const i = Math.max(0, Math.min(255, Math.round(t * 255))) * 3
  return `rgb(${lut[i]},${lut[i + 1]},${lut[i + 2]})`
}

export function gradientCss(lut: Uint8ClampedArray, steps = 12): string {
  const parts = []
  for (let s = 0; s <= steps; s++) parts.push(`${lutCss(lut, s / steps)} ${(s / steps) * 100}%`)
  return `linear-gradient(90deg, ${parts.join(', ')})`
}

/** Linear interpolation between two frames (both Float32Array of equal length). */
export function lerpFrames(a: Float32Array, b: Float32Array | null, f: number, out: Float32Array): Float32Array {
  if (!b || f <= 0) {
    out.set(a)
    return out
  }
  for (let i = 0; i < a.length; i++) out[i] = a[i] + (b[i] - a[i]) * f
  return out
}

/**
 * Paint a (ny, nx) grid (row 0 = south) into an RGBA canvas upscaled by `scale` with bilinear smoothing.
 * mode 'conc': inferno + alpha ramp; mode 'diff': diverging around 0 with symmetric log-ish scale.
 */
export function paintField(
  ctx: CanvasRenderingContext2D,
  field: Float32Array,
  nx: number,
  ny: number,
  scale: number,
  mode: 'conc' | 'diff',
  diffRange = 5,
  image?: ImageData,
): ImageData {
  const W = nx * scale
  const H = ny * scale
  const img = image && image.width === W && image.height === H ? image : ctx.createImageData(W, H)
  const d = img.data
  const lut = mode === 'conc' ? LUT_INFERNO : LUT_DIVERGING
  for (let py = 0; py < H; py++) {
    // canvas row 0 = north; grid row 0 = south
    const gy = ny - 1 - ((py + 0.5) / scale - 0.5)
    const j0 = Math.max(0, Math.min(ny - 1, Math.floor(gy)))
    const j1 = Math.min(ny - 1, j0 + 1)
    const fy = Math.max(0, Math.min(1, gy - j0))
    for (let px = 0; px < W; px++) {
      const gx = (px + 0.5) / scale - 0.5
      const i0 = Math.max(0, Math.min(nx - 1, Math.floor(gx)))
      const i1 = Math.min(nx - 1, i0 + 1)
      const fx = Math.max(0, Math.min(1, gx - i0))
      const v00 = field[j0 * nx + i0]
      const v10 = field[j0 * nx + i1]
      const v01 = field[j1 * nx + i0]
      const v11 = field[j1 * nx + i1]
      const v = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy
      const o = (py * W + px) * 4
      if (mode === 'conc') {
        const t = concToT(v)
        if (t <= 0) {
          d[o + 3] = 0
          continue
        }
        const li = Math.round(0.18 * 255 + t * 0.82 * 255) * 3
        d[o] = lut[li]
        d[o + 1] = lut[li + 1]
        d[o + 2] = lut[li + 2]
        d[o + 3] = Math.round(255 * Math.min(0.92, 0.25 + t * 0.9))
      } else {
        if (Math.abs(v) < 0.01) {
          d[o + 3] = 0
          continue
        }
        const s = Math.sign(v) * Math.min(1, Math.log10(1 + Math.abs(v)) / Math.log10(1 + diffRange))
        const li = Math.round((0.5 + 0.5 * s) * 255) * 3
        d[o] = lut[li]
        d[o + 1] = lut[li + 1]
        d[o + 2] = lut[li + 2]
        d[o + 3] = Math.round(255 * Math.min(0.9, 0.3 + Math.abs(s) * 0.7))
      }
    }
  }
  ctx.putImageData(img, 0, 0)
  return img
}
