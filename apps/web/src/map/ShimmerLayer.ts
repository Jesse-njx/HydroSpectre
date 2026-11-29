import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from 'maplibre-gl'

/**
 * A light pass over the plume's edge so the bloom reads as living water rather than a static heat blob.
 * It reads the alpha of the SAME field raster the map draws (nothing is invented or moved): where that
 * alpha changes, i.e. along the plume's edge, it adds a faint travelling glint. The concentration colours
 * underneath are untouched. Switched off by the quality governor on slow machines and under reduced motion.
 */
const VS = `#version 300 es
uniform mat4 u_matrix;
in vec2 a_pos;
in vec2 a_uv;
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0);
}`
const FS = `#version 300 es
precision mediump float;
uniform sampler2D u_field;
uniform float u_time;
uniform vec2 u_texel;
in vec2 v_uv;
out vec4 color;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  // a slow flow distortion of where the edge is sampled, a few texels at most
  vec2 flow = vec2(noise(v_uv * 26.0 + u_time * 0.21), noise(v_uv * 26.0 - u_time * 0.17 + 7.3)) - 0.5;
  vec2 uv = v_uv + flow * u_texel * 5.0;
  float a = texture(u_field, uv).a;
  float ax = texture(u_field, uv + vec2(u_texel.x * 3.0, 0.0)).a - texture(u_field, uv - vec2(u_texel.x * 3.0, 0.0)).a;
  float ay = texture(u_field, uv + vec2(0.0, u_texel.y * 3.0)).a - texture(u_field, uv - vec2(0.0, u_texel.y * 3.0)).a;
  float edge = clamp(length(vec2(ax, ay)) * 2.2, 0.0, 1.0);
  float band = 0.5 + 0.5 * sin((v_uv.x * 1.3 + v_uv.y) * 150.0 + noise(v_uv * 40.0) * 6.0 - u_time * 1.6);
  float g = edge * (0.25 + 0.75 * band) * 0.5 + a * 0.035 * noise(v_uv * 90.0 + u_time * 0.5);
  color = vec4(vec3(0.62, 0.93, 1.0) * g, g);
}`

const mercX = (lon: number) => (lon + 180) / 360
const mercY = (lat: number) => {
  const s = Math.sin((lat * Math.PI) / 180)
  return 0.5 - (0.25 * Math.log((1 + s) / (1 - s))) / Math.PI
}

export class ShimmerLayer implements CustomLayerInterface {
  id = 'shimmer'
  type = 'custom' as const
  renderingMode = '2d' as const
  enabled = true
  /** Set whenever the field canvas was repainted. */
  dirty = true
  private prog: WebGLProgram | null = null
  private vao: WebGLVertexArrayObject | null = null
  private buf: WebGLBuffer | null = null
  private tex: WebGLTexture | null = null
  private map: MlMap | null = null
  private t0 = performance.now()

  constructor(
    private canvas: HTMLCanvasElement,
    private bounds: { lon_min: number; lat_min: number; lon_max: number; lat_max: number },
  ) {}

  onAdd(map: MlMap, gl: WebGL2RenderingContext) {
    this.map = map
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error('shimmer shader:', gl.getShaderInfoLog(s))
      return s
    }
    const prog = gl.createProgram()!
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS))
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS))
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return
    this.prog = prog
    const b = this.bounds
    const x0 = mercX(b.lon_min), x1 = mercX(b.lon_max), y0 = mercY(b.lat_max), y1 = mercY(b.lat_min)
    // x, y (mercator 0..1), u, v
    const verts = new Float32Array([x0, y0, 0, 0, x1, y0, 1, 0, x0, y1, 0, 1, x1, y1, 1, 1])
    this.vao = gl.createVertexArray()
    this.buf = gl.createBuffer()
    gl.bindVertexArray(this.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf)
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW)
    const aPos = gl.getAttribLocation(prog, 'a_pos')
    const aUv = gl.getAttribLocation(prog, 'a_uv')
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0)
    gl.enableVertexAttribArray(aUv)
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 16, 8)
    gl.bindVertexArray(null)
    this.tex = gl.createTexture()
  }

  onRemove(_map: MlMap, gl: WebGL2RenderingContext) {
    if (this.buf) gl.deleteBuffer(this.buf)
    if (this.vao) gl.deleteVertexArray(this.vao)
    if (this.tex) gl.deleteTexture(this.tex)
    if (this.prog) gl.deleteProgram(this.prog)
    this.prog = null
  }

  render(gl: WebGL2RenderingContext | WebGLRenderingContext, options: CustomRenderMethodInput) {
    const g = gl as WebGL2RenderingContext
    if (!this.prog || !this.enabled || !this.tex) return
    g.useProgram(this.prog)
    g.activeTexture(g.TEXTURE0)
    g.bindTexture(g.TEXTURE_2D, this.tex)
    if (this.dirty) {
      this.dirty = false
      g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, false)
      g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, this.canvas)
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR)
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR)
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE)
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE)
    }
    g.uniformMatrix4fv(g.getUniformLocation(this.prog, 'u_matrix'), false, new Float32Array(options.defaultProjectionData.mainMatrix as ArrayLike<number>))
    g.uniform1i(g.getUniformLocation(this.prog, 'u_field'), 0)
    g.uniform1f(g.getUniformLocation(this.prog, 'u_time'), (performance.now() - this.t0) / 1000)
    g.uniform2f(g.getUniformLocation(this.prog, 'u_texel'), 1 / this.canvas.width, 1 / this.canvas.height)
    g.bindVertexArray(this.vao)
    g.enable(g.BLEND)
    g.blendFunc(g.ONE, g.ONE)
    g.drawArrays(g.TRIANGLE_STRIP, 0, 4)
    g.bindVertexArray(null)
    this.map?.triggerRepaint()
  }
}
