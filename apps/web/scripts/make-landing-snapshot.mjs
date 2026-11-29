#!/usr/bin/env node
// Renders the precomputed baseline run's final frame to public/img/baseline_plume.png (+ a provenance JSON) so
// the public landing page can show real solver output before anyone signs in. Run with the API up:
//   node scripts/make-landing-snapshot.mjs [http://127.0.0.1:8101]
// The baseline is deterministic (fixed seed and inputs), so re-running reproduces the same image and numbers.
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const API = process.argv[2] ?? 'http://127.0.0.1:8101'
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'img')

let cookie = ''
async function get(path, binary = false) {
  const r = await fetch(API + path, { headers: { cookie } })
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`)
  return binary ? r : r.json()
}
const login = await fetch(API + '/api/v1/auth/demo-login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'viewer' }) })
if (!login.ok) throw new Error(`demo login failed: HTTP ${login.status}`)
cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')

const regions = await get('/api/v1/regions')
const region = await get(`/api/v1/regions/${(regions.items ?? regions)[0].id}`)
const runs = await get('/api/v1/simulations')
const seed = (runs.items ?? runs).find((r) => r.is_seed && r.status === 'succeeded')
if (!seed) throw new Error('no succeeded baseline run; run `python -m app.cli seed` first')
const scenario = await get(`/api/v1/scenarios/${seed.scenario_id}`)
const last = seed.frame_count - 1
const frame = new Float32Array(await (await get(`/api/v1/simulations/${seed.id}/frames/${last}`, true)).arrayBuffer())
const { nx, ny } = region.grid
const mask = Buffer.from(region.mask.data, 'base64')

// same colour mapping as src/lib/colormap.ts (inferno, log 0.05-100 RU)
const INFERNO = [
  [0.0, [0, 0, 4]], [0.13, [31, 12, 72]], [0.25, [85, 15, 109]], [0.38, [136, 34, 106]], [0.5, [186, 54, 85]],
  [0.63, [227, 89, 51]], [0.75, [249, 140, 10]], [0.88, [249, 201, 50]], [1.0, [252, 255, 164]],
]
const lut = (t) => {
  let k = 0
  while (k < INFERNO.length - 2 && t > INFERNO[k + 1][0]) k++
  const [t0, c0] = INFERNO[k]
  const [t1, c1] = INFERNO[k + 1]
  const f = (t - t0) / (t1 - t0 || 1)
  return c0.map((c, i) => Math.round(c + (c1[i] - c) * f))
}
const concToT = (v) => (v <= 0.05 ? 0 : Math.min(1, Math.log10(v / 0.05) / Math.log10(100 / 0.05)))

// upsample 3x, rows flipped (grid row 0 = south)
const S = 3
const W = nx * S
const H = ny * S
const px = Buffer.alloc((W * 4 + 1) * H)
for (let y = 0; y < H; y++) {
  px[y * (W * 4 + 1)] = 0
  const j = ny - 1 - Math.floor(y / S)
  for (let x = 0; x < W; x++) {
    const i = Math.floor(x / S)
    const k = j * nx + i
    const o = y * (W * 4 + 1) + 1 + x * 4
    if (!mask[k]) continue // land: transparent
    const t = concToT(frame[k])
    const [r, g, b] = t > 0 ? lut(0.18 + 0.82 * t) : [12, 42, 66]
    px[o] = r
    px[o + 1] = g
    px[o + 2] = b
    px[o + 3] = t > 0 ? 255 : 210
  }
}

// minimal PNG encoder
const crcTable = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
const crc = (buf) => {
  let c = -1
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const c = Buffer.alloc(4)
  c.writeUInt32BE(crc(td))
  return Buffer.concat([len, td, c])
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(W, 0)
ihdr.writeUInt32BE(H, 4)
ihdr[8] = 8
ihdr[9] = 6
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(px, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
writeFileSync(join(OUT, 'baseline_plume.png'), png)

const meta = {
  run_id: seed.id,
  scenario: scenario.name,
  seed: scenario.seed,
  model_version: seed.model_version,
  input_hash: seed.input_hash,
  frame_hour: (scenario.params?.frame_interval_hours ?? 2) * last,
  peak_affected_area_km2: Math.round(seed.stats.peak_affected_area_km2),
  threshold_ru: seed.stats.threshold_ru,
  final_mass_proxy: Math.round(seed.stats.final_mass_proxy),
  bounds: region.bounds,
  generated_by: 'apps/web/scripts/make-landing-snapshot.mjs',
}
writeFileSync(join(OUT, 'baseline_plume.json'), JSON.stringify(meta, null, 2) + '\n')
console.log(`wrote ${W}x${H} baseline_plume.png (${png.length} bytes) and baseline_plume.json`, meta)
