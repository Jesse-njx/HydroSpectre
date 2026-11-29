import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import gsap from 'gsap'
import { quality, watchQuality, QUALITY } from '../lib/quality'

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
const TEST = import.meta.env.MODE === 'test'

/** A number that counts to its value on load and on every change. Final value at once under reduced motion. */
export function CountUp({ value, format }: { value: number; format: (v: number) => string }) {
  const el = useRef<HTMLSpanElement>(null)
  const shown = useRef(TEST || reduced() ? value : 0)
  useEffect(() => {
    if (TEST || reduced()) {
      shown.current = value
      if (el.current) el.current.textContent = format(value)
      return
    }
    const o = { v: shown.current }
    const tw = gsap.to(o, { v: value, duration: 1.1, ease: 'power3.out', onUpdate: () => ((shown.current = o.v), el.current && (el.current.textContent = format(o.v))) })
    return () => void tw.kill()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  return <span ref={el}>{format(shown.current)}</span>
}

/** Live frame-rate readout with the governor's current quality level. */
export function FpsChip({ className }: { className?: string }) {
  const [q, setQ] = useState({ fps: quality.fps, level: quality.level })
  useEffect(() => watchQuality((x) => setQ({ fps: x.fps, level: x.level })), [])
  return (
    <span className={`chip num ${className ?? ''}`} title={`Renderer frame rate. Quality: ${QUALITY[q.level].label}. The governor steps quality down if 30 fps cannot be held.`} data-testid="fps">
      {Math.round(q.fps)} fps{q.level > 0 ? ` · Q${q.level}` : ''}
    </span>
  )
}

const FS = `
precision mediump float;
uniform vec2 u_res;
uniform float u_time;
// light moving through water: two layers of warped cells, kept very dim
float caustic(vec2 p, float t) {
  float c = 0.0;
  vec2 q = p;
  for (int i = 0; i < 3; i++) {
    q += vec2(sin(q.y * 1.7 + t * 0.6 + float(i)), cos(q.x * 1.5 - t * 0.5 + float(i) * 1.3)) * 0.55;
    c += 1.0 / (0.6 + abs(sin(q.x * 1.3) + cos(q.y * 1.1)));
  }
  return c / 3.0;
}
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 p = (gl_FragCoord.xy / u_res.y) * 5.0;
  float c = caustic(p, u_time) * caustic(p * 1.6 + 4.0, u_time * 0.8 + 2.0);
  float depth = uv.y;                       // brighter near the surface (top), black in the abyss
  float a = pow(c, 2.2) * 0.34 * (0.25 + depth);
  gl_FragColor = vec4(vec3(0.35, 0.85, 1.0) * a, a);
}`

/**
 * The abyss behind every non-map screen: a deep-sea gradient with a barely visible caustics shader.
 * Rendered at half resolution and ~30 fps, paused while the tab is hidden or a full-bleed map covers it,
 * and a single still frame under reduced motion.
 */
export function Caustics() {
  const ref = useRef<HTMLCanvasElement>(null)
  const { pathname } = useLocation()
  const covered = /\/(mission|interventions)$/.test(pathname)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas || covered) return
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false })
    if (!gl) return
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      return s
    }
    const prog = gl.createProgram()!
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }'))
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS))
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return
    gl.useProgram(prog)
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(prog, 'p')
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
    const uRes = gl.getUniformLocation(prog, 'u_res')
    const uTime = gl.getUniformLocation(prog, 'u_time')
    const size = () => {
      canvas.width = Math.max(2, Math.floor(innerWidth / 2))
      canvas.height = Math.max(2, Math.floor(innerHeight / 2))
      gl.viewport(0, 0, canvas.width, canvas.height)
    }
    size()
    addEventListener('resize', size)
    let raf = 0
    let last = 0
    const draw = (now: number) => {
      gl.uniform2f(uRes, canvas.width, canvas.height)
      gl.uniform1f(uTime, now / 1000)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      if (document.hidden || now - last < 33) return
      last = now
      draw(now)
    }
    if (reduced()) draw(12000)
    else raf = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(raf)
      removeEventListener('resize', size)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }, [covered])
  return covered ? null : <canvas ref={ref} className="hs-caustics" aria-hidden="true" />
}

/** Cursor-follow light on glass panels and magnetic nav tabs. Desktop pointers only; nothing under reduced motion. */
export function PointerFx() {
  useEffect(() => {
    if (reduced() || !window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return
    let lit: HTMLElement | null = null
    let pulled: HTMLElement | null = null
    const move = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null
      const g = t?.closest?.<HTMLElement>('.glass') ?? null
      if (lit && lit !== g) {
        lit.style.removeProperty('--mx')
        lit.style.removeProperty('--my')
      }
      lit = g
      if (g) {
        const r = g.getBoundingClientRect()
        g.style.setProperty('--mx', `${e.clientX - r.left}px`)
        g.style.setProperty('--my', `${e.clientY - r.top}px`)
      }
      const n = t?.closest?.<HTMLElement>('.hs-magnetic') ?? null
      if (pulled && pulled !== n) pulled.style.removeProperty('translate')
      pulled = n
      if (n) {
        const r = n.getBoundingClientRect()
        n.style.translate = `${((e.clientX - r.left) / r.width - 0.5) * 6}px ${((e.clientY - r.top) / r.height - 0.5) * 4}px`
      }
    }
    document.addEventListener('pointermove', move, { passive: true })
    return () => document.removeEventListener('pointermove', move)
  }, [])
  return null
}
