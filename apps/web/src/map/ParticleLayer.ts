import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from 'maplibre-gl'
import { concToT } from '../lib/colormap'
import { mulberry32 } from '../lib/frames'

/**
 * GPU-drawn flow particles. Each particle is advected along the SAME effective current (u, v) the solver used,
 * on the same masked grid; particles never enter land cells. They are a visualisation of the flow field only:
 * seeded deterministically from the run seed and independent of the concentration computation. Colour comes from
 * the solver's concentration at the particle's cell (amber where the plume is above ~threshold, faint cyan otherwise).
 * Animation rate: 1 real second = DRIFT_HOURS_PER_SECOND hours of drift (disclosed in the legend).
 */
export const DRIFT_HOURS_PER_SECOND = 24

export interface ParticleConfig {
  mask: Uint8Array
  nx: number
  ny: number
  bounds: { lon_min: number; lat_min: number; lon_max: number; lat_max: number }
  dx: number
  dy: number
  u: number
  v: number
  seed: number
  count?: number
}

const VS = `#version 300 es
uniform mat4 u_matrix;
uniform float u_size;
in vec2 a_pos;
in vec2 a_style; // x = alpha, y = heat (0..1)
out vec2 v_style;
void main() {
  v_style = a_style;
  gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0);
  gl_PointSize = u_size * (0.7 + a_style.y);
}`
const FS = `#version 300 es
precision mediump float;
uniform float u_points;
in vec2 v_style;
out vec4 color;
void main() {
  vec3 cold = vec3(0.13, 0.83, 0.93);
  vec3 hot = mix(vec3(0.98, 0.55, 0.04), vec3(1.0, 0.95, 0.6), clamp(v_style.y * 1.2 - 0.2, 0.0, 1.0));
  vec3 c = mix(cold, hot, step(0.001, v_style.y));
  float a = v_style.x;
  if (u_points > 0.5) {
    vec2 d = gl_PointCoord - 0.5;
    a *= smoothstep(0.5, 0.15, length(d));
  }
  color = vec4(c * a, a);
}`

function mercX(lon: number) {
  return (lon + 180) / 360
}
function mercY(lat: number) {
  const s = Math.sin((lat * Math.PI) / 180)
  return 0.5 - (0.25 * Math.log((1 + s) / (1 - s))) / Math.PI
}

export class ParticleLayer implements CustomLayerInterface {
  id = 'particles'
  type = 'custom' as const
  renderingMode = '2d' as const
  private gl: WebGL2RenderingContext | null = null
  private prog: WebGLProgram | null = null
  private buf: WebGLBuffer | null = null
  private vao: WebGLVertexArrayObject | null = null
  private map: MlMap | null = null
  private px: Float32Array
  private py: Float32Array
  private age: Float32Array
  private verts: Float32Array
  private rand: () => number
  private water: Int32Array
  private last = 0
  private mx: Float64Array
  private my: Float64Array
  visible = true
  showFlow = true
  field: Float32Array | null = null
  playing = false
  /** Reduced motion: particles stay where they are (still drawn and coloured), no continuous repaint. */
  frozen = false
  /** Map off-screen or tab hidden: skip simulation and drawing entirely. */
  paused = false
  /** Number of particles drawn (<= allocated); lowered by the quality auto-degrade. */
  activeCount: number

  constructor(private cfg: ParticleConfig) {
    const n = cfg.count ?? 3500
    this.px = new Float32Array(n)
    this.py = new Float32Array(n)
    this.age = new Float32Array(n)
    this.verts = new Float32Array(n * 2 * 4)
    this.activeCount = n
    this.rand = mulberry32(cfg.seed || 1)
    const w: number[] = []
    for (let k = 0; k < cfg.mask.length; k++) if (cfg.mask[k]) w.push(k)
    this.water = Int32Array.from(w)
    // grid -> mercator lookup tables (grid is regular in lon/lat)
    this.mx = new Float64Array(cfg.nx + 1)
    this.my = new Float64Array(cfg.ny + 1)
    const b = cfg.bounds
    for (let i = 0; i <= cfg.nx; i++) this.mx[i] = mercX(b.lon_min + ((b.lon_max - b.lon_min) * i) / cfg.nx)
    for (let j = 0; j <= cfg.ny; j++) this.my[j] = mercY(b.lat_min + ((b.lat_max - b.lat_min) * j) / cfg.ny)
    for (let p = 0; p < n; p++) this.respawn(p, true)
  }

  setCount(n: number) {
    this.activeCount = Math.max(0, Math.min(this.px.length, Math.round(n)))
    this.map?.triggerRepaint()
  }

  /** Wake the render loop after a pause / freeze change or a field update while frozen. */
  wake() {
    this.last = performance.now()
    this.map?.triggerRepaint()
  }

  setFlow(u: number, v: number) {
    this.cfg.u = u
    this.cfg.v = v
  }

  private respawn(p: number, initial = false) {
    const k = this.water[Math.floor(this.rand() * this.water.length)]
    this.px[p] = (k % this.cfg.nx) + this.rand()
    this.py[p] = Math.floor(k / this.cfg.nx) + this.rand()
    this.age[p] = initial ? this.rand() * 3 : 0
  }

  private isWater(gx: number, gy: number) {
    const i = Math.floor(gx)
    const j = Math.floor(gy)
    if (i < 0 || j < 0 || i >= this.cfg.nx || j >= this.cfg.ny) return false
    return this.cfg.mask[j * this.cfg.nx + i] === 1
  }

  private toMerc(gx: number, gy: number): [number, number] {
    const i = Math.max(0, Math.min(this.cfg.nx - 1e-6, gx))
    const j = Math.max(0, Math.min(this.cfg.ny - 1e-6, gy))
    const i0 = Math.floor(i)
    const j0 = Math.floor(j)
    return [this.mx[i0] + (this.mx[i0 + 1] - this.mx[i0]) * (i - i0), this.my[j0] + (this.my[j0 + 1] - this.my[j0]) * (j - j0)]
  }

  onAdd(map: MlMap, gl: WebGL2RenderingContext) {
    this.map = map
    this.gl = gl
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error('particle shader:', gl.getShaderInfoLog(s))
      return s
    }
    const prog = gl.createProgram()!
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS))
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS))
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('particle program:', gl.getProgramInfoLog(prog))
      return
    }
    this.prog = prog
    this.buf = gl.createBuffer()
    this.vao = gl.createVertexArray()
    gl.bindVertexArray(this.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf)
    const aPos = gl.getAttribLocation(prog, 'a_pos')
    const aStyle = gl.getAttribLocation(prog, 'a_style')
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0)
    gl.enableVertexAttribArray(aStyle)
    gl.vertexAttribPointer(aStyle, 2, gl.FLOAT, false, 16, 8)
    gl.bindVertexArray(null)
    this.last = performance.now()
  }

  onRemove() {
    const gl = this.gl
    if (!gl) return
    if (this.buf) gl.deleteBuffer(this.buf)
    if (this.vao) gl.deleteVertexArray(this.vao)
    if (this.prog) gl.deleteProgram(this.prog)
    this.gl = null
  }

  private step(dtReal: number) {
    const hours = Math.min(dtReal, 0.1) * DRIFT_HOURS_PER_SECOND
    const ci = (this.cfg.u * 3600 * hours) / this.cfg.dx
    const cj = (this.cfg.v * 3600 * hours) / this.cfg.dy
    const n = this.activeCount
    const nx = this.cfg.nx
    const f = this.field
    const tailScale = 0.12 / Math.max(hours, 1e-6)
    for (let p = 0; p < n; p++) {
      // small deterministic jitter approximates the model's diffusion so particles do not move in lockstep
      const jx = dtReal > 0 ? (this.rand() - 0.5) * 0.08 : 0
      const jy = dtReal > 0 ? (this.rand() - 0.5) * 0.08 : 0
      let gx = this.px[p] + ci + jx
      let gy = this.py[p] + cj + jy
      if (!this.isWater(gx, gy)) {
        // slide along the coast (same no-penetration rule as the solver), else respawn
        if (this.isWater(gx, this.py[p])) gy = this.py[p]
        else if (this.isWater(this.px[p], gy)) gx = this.px[p]
        else {
          this.respawn(p)
          gx = this.px[p]
          gy = this.py[p]
        }
      }
      this.px[p] = gx
      this.py[p] = gy
      this.age[p] += dtReal
      if (this.age[p] > 3 + (p % 7) * 0.2) this.respawn(p)
      const life = Math.min(1, this.age[p] / 0.4) * Math.max(0, 1 - Math.max(0, this.age[p] - 2.6) / 0.8)
      const cell = Math.floor(this.py[p]) * nx + Math.floor(this.px[p])
      const heat = f ? concToT(f[cell] ?? 0) : 0
      const alpha = (heat > 0 ? 0.35 + heat * 0.65 : this.showFlow ? 0.4 : 0) * life
      const [hx, hy] = this.toMerc(this.px[p], this.py[p])
      const [tx, ty] = this.toMerc(this.px[p] - ci * tailScale * 6, this.py[p] - cj * tailScale * 6)
      const o = p * 8
      this.verts[o] = tx
      this.verts[o + 1] = ty
      this.verts[o + 2] = 0
      this.verts[o + 3] = heat
      this.verts[o + 4] = hx
      this.verts[o + 5] = hy
      this.verts[o + 6] = alpha
      this.verts[o + 7] = heat
    }
  }

  render(gl: WebGL2RenderingContext | WebGLRenderingContext, options: CustomRenderMethodInput) {
    const g = gl as WebGL2RenderingContext
    if (!this.prog || !this.visible || this.paused) return
    const now = performance.now()
    const dt = (now - this.last) / 1000
    this.last = now
    // frozen: recompute colours/alpha against the current field without moving particles (dt = 0 keeps ages)
    this.step(this.frozen ? 0 : dt)
    g.useProgram(this.prog)
    // mainMatrix maps 0..1 web-mercator coordinates to clip space (modelViewProjectionMatrix expects world pixels)
    g.uniformMatrix4fv(g.getUniformLocation(this.prog, 'u_matrix'), false, new Float32Array(options.defaultProjectionData.mainMatrix as ArrayLike<number>))
    g.bindVertexArray(this.vao)
    g.bindBuffer(g.ARRAY_BUFFER, this.buf)
    g.bufferData(g.ARRAY_BUFFER, this.verts, g.DYNAMIC_DRAW)
    g.enable(g.BLEND)
    g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA)
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    g.uniform1f(g.getUniformLocation(this.prog, 'u_size'), 3.2 * dpr)
    g.uniform1f(g.getUniformLocation(this.prog, 'u_points'), 0)
    const n = this.activeCount
    if (!this.frozen) g.drawArrays(g.LINES, 0, n * 2)
    g.uniform1f(g.getUniformLocation(this.prog, 'u_points'), 1)
    g.drawArrays(g.POINTS, 0, n * 2)
    g.bindVertexArray(null)
    if (!this.frozen) this.map?.triggerRepaint()
  }
}
