import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { maplibregl } from '../map/maplibre'
import type { Map as MlMap } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { useQueryClient } from '@tanstack/react-query'
import { apiPost, setCsrf, type SessionInfo } from '../lib/api'
import { useRegion, useSession } from '../lib/queries'
import { useDemo } from '../lib/demo'
import { buildStyle } from '../map/style'
import { webglAvailable } from '../map/MapView'
import { DemoLoginButtons } from '../components/DemoLogin'
import { Badge, Logo, fmt } from '../components/ui'
import { useMotion } from '../lib/motion'

const ERIE = { center: [-82.95, 41.78] as [number, number], zoom: 7.4, pitch: 48, bearing: -12 }
const reduced = () => useMotion.getState().reduceMotion

interface Snapshot {
  scenario: string
  seed: number
  model_version: string
  frame_hour: number
  peak_affected_area_km2: number
  threshold_ru: number
}

/** Real solver output for the public first screen: the precomputed baseline's final frame (static snapshot). */
function PlumeSnapshot() {
  const [meta, setMeta] = useState<Snapshot | null>(null)
  useEffect(() => {
    fetch('/img/baseline_plume.json')
      .then((r) => (r.ok ? r.json() : null))
      .then(setMeta)
      .catch(() => setMeta(null))
  }, [])
  return (
    <figure className="glass overflow-hidden" data-testid="landing-snapshot">
      <div className="flex items-start justify-between gap-3 px-4 pt-4">
        <div>
          <div className="eyebrow">Baseline peak affected area</div>
          <div className="num mt-1 text-[44px] font-medium leading-none tracking-tight text-white" data-testid="landing-kpi">
            {meta ? fmt(meta.peak_affected_area_km2, 0) : '...'}
            <span className="ml-1.5 text-base text-[var(--hs-dim)]">km²</span>
          </div>
        </div>
        <Badge kind="simulated" title="Output of the local advection-diffusion solver, not an observation" />
      </div>
      <div className="relative mx-4 mt-3 aspect-[576/264] rounded-lg bg-[#060d1c]">
        <img src="/img/baseline_plume.png" alt="Simulated nutrient plume in Lake Erie's western basin at the end of the 72-hour baseline run" className="absolute inset-0 h-full w-full object-contain" style={{ imageRendering: 'auto' }} />
        <span className="absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-[var(--hs-dim)]">Maumee plume, T+{meta?.frame_hour ?? 72}h</span>
      </div>
      <figcaption className="px-4 pb-3 pt-2 text-[11px] text-[var(--hs-faint)]">
        {meta ? `${meta.scenario} · seed ${meta.seed} · ${meta.model_version} · area with C ≥ ${meta.threshold_ru} RU` : 'Precomputed baseline run'} · static snapshot
      </figcaption>
    </figure>
  )
}

function Globe({ onReady, mapRef }: { onReady: () => void; mapRef: React.MutableRefObject<MlMap | null> }) {
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // outline of Lake Erie is not needed at globe scale; pass an empty geometry
    const map = new maplibregl.Map({
      container: el.current!,
      style: buildStyle({ type: 'Polygon', coordinates: [] }, { globe: true }),
      center: [-60, 28],
      zoom: 1.55,
      attributionControl: false,
      interactive: false,
      canvasContextAttributes: { antialias: true },
    })
    mapRef.current = map
    let raf = 0
    let spinning = true
    map.on('load', () => {
      onReady()
      const spin = () => {
        if (spinning && !map.isMoving() && !reduced()) {
          const c = map.getCenter()
          map.jumpTo({ center: [c.lng + 0.035, c.lat] })
        }
        raf = requestAnimationFrame(spin)
      }
      raf = requestAnimationFrame(spin)
    })
    map.on('movestart', (e) => {
      if ((e as { originalEvent?: unknown }).originalEvent === undefined && map.getZoom() > 2) spinning = false
    })
    return () => {
      cancelAnimationFrame(raf)
      map.remove()
      mapRef.current = null
    }
  }, [onReady, mapRef])
  return <div ref={el} className="absolute inset-0" aria-label="Rotating Earth (NASA Blue Marble)" role="img" />
}

export default function Landing({ intro = false }: { intro?: boolean }) {
  const session = useSession()
  // signed in and not replaying the intro: go straight to the data
  if (!intro && session.data) return <Navigate to="/home" replace />
  if (!intro && session.isLoading) return <div className="starfield h-full" />
  return intro ? <IntroLanding /> : <DataLanding />
}

/** Default public entry: data first. No WebGL, no waiting. */
function DataLanding() {
  const session = useSession()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [demoBusy, setDemoBusy] = useState(false)
  const [demoErr, setDemoErr] = useState<string | null>(null)
  const startDemo = async () => {
    setDemoBusy(true)
    setDemoErr(null)
    try {
      if (!session.data) {
        const s = await apiPost<SessionInfo>('/api/v1/auth/demo-login', { role: 'analyst' })
        setCsrf(s.csrf_token)
        qc.setQueryData(['session'], s)
      }
      useDemo.getState().start()
      nav('/home')
    } catch (e) {
      setDemoErr(e instanceof Error ? e.message : 'Sign-in failed')
    } finally {
      setDemoBusy(false)
    }
  }
  return (
    <div className="starfield relative h-full overflow-y-auto" data-testid="landing">
      <div className="mx-auto grid min-h-full max-w-6xl content-center items-center gap-8 p-6 sm:p-10 lg:grid-cols-[1.1fr_1fr]">
        <div>
          <div className="mb-3 flex items-center gap-3">
            <Logo size={40} />
            <div className="eyebrow">K-Dub Track 1 - SDG 6.3 water quality</div>
          </div>
          <h1 className="font-[family-name:var(--font-display)] text-5xl font-semibold tracking-tight sm:text-6xl">HydroSpectre</h1>
          <p className="mt-2 font-[family-name:var(--font-display)] text-xl text-cyan-200 sm:text-2xl">See the Invisible. Simulate the Future.</p>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-[var(--hs-dim)]">
            A geospatial digital twin of Lake Erie's harmful-algal-bloom nutrient problem: real NOAA and NASA observations, a verifiable advection-diffusion transport model, and side-by-side treatment scenarios.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button className="btn btn-primary !px-5 !py-3 text-base" onClick={startDemo} disabled={demoBusy} data-testid="start-demo">
              {demoBusy ? 'Signing in...' : 'Start live demo'}
            </button>
            <span className="text-[12px] text-[var(--hs-dim)]">Signs in as the Analyst sample role; a short guide walks you through the real app.</span>
          </div>
          {demoErr && <p className="mt-2 text-sm text-rose-300">{demoErr}</p>}
          <div className="mt-6 max-w-2xl">
            <div className="eyebrow mb-2">Or pick a sample role</div>
            <DemoLoginButtons onDone={() => nav('/home')} />
          </div>
          <p className="mt-6 text-[11px] text-[var(--hs-faint)]">
            Educational transport proxy, not a forecast or a drinking-water safety tool. Runs fully offline. <Link to="/intro" className="underline hover:text-white" data-testid="replay-intro">Play the intro</Link>
          </p>
        </div>
        <PlumeSnapshot />
      </div>
    </div>
  )
}

/** Optional cinematic intro (replay only: /intro). */
function IntroLanding() {
  const session = useSession()
  const region = useRegion(!!session.data)
  const nav = useNavigate()
  const [gl] = useState(webglAvailable)
  const [ready, setReady] = useState(false)
  const [flying, setFlying] = useState(false)
  const [readout, setReadout] = useState<{ lat: number; lon: number; alt: number } | null>(null)
  const mapRef = useRef<MlMap | null>(null)
  const onReady = useRef(() => setReady(true)).current
  const qc = useQueryClient()
  const [demoBusy, setDemoBusy] = useState(false)
  const [demoErr, setDemoErr] = useState<string | null>(null)
  // Start live demo: a real demo sign-in as the Analyst sample role (if needed), then the guided tour
  const startDemo = async () => {
    setDemoBusy(true)
    setDemoErr(null)
    try {
      if (!session.data) {
        const s = await apiPost<SessionInfo>('/api/v1/auth/demo-login', { role: 'analyst' })
        setCsrf(s.csrf_token)
        qc.setQueryData(['session'], s)
      }
      useDemo.getState().start()
      nav('/home')
    } catch (e) {
      setDemoErr(e instanceof Error ? e.message : 'Sign-in failed')
    } finally {
      setDemoBusy(false)
    }
  }

  const finish = () => nav(session.data ? '/mission' : '/')

  const enter = () => {
    const map = mapRef.current
    if (!gl || !map || reduced()) return finish()
    setFlying(true)
    map.on('move', () => {
      const c = map.getCenter()
      setReadout({ lat: c.lat, lon: c.lng, alt: 40075 / 2 ** map.getZoom() })
    })
    map.flyTo({ ...ERIE, duration: 4200, essential: true, curve: 1.6, easing: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2) })
    map.once('moveend', () => setTimeout(finish, 350))
  }

  return (
    <div className="starfield relative h-full overflow-hidden" data-testid="landing">
      {gl ? (
        <Globe onReady={onReady} mapRef={mapRef} />
      ) : (
        <div className="absolute inset-0 grid place-items-center">
          <img src="/img/world_bm_poster.webp" alt="NASA Blue Marble world mosaic (static fallback, no WebGL)" className="max-h-[80vh] rounded-full opacity-80 shadow-[0_0_120px_rgba(34,211,238,0.25)]" />
        </div>
      )}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_35%,rgba(3,7,17,0.85)_80%)]" />

      {!flying && (
        <div className="absolute inset-x-0 bottom-0 top-0 flex flex-col justify-end bg-gradient-to-t from-[rgba(3,7,17,0.96)] via-[rgba(3,7,17,0.75)] to-transparent p-6 sm:bg-none sm:p-10">
          <div className="max-w-3xl transition-opacity duration-1000" style={{ opacity: ready || !gl ? 1 : 0.0 }}>
            <div className="mb-3 flex items-center gap-3">
              <Logo size={44} />
              <div className="eyebrow">K-Dub Track 1 - SDG 6.3 water quality</div>
            </div>
            <h1 className="font-[family-name:var(--font-display)] text-5xl font-semibold tracking-tight sm:text-7xl">HydroSpectre</h1>
            <p className="mt-2 font-[family-name:var(--font-display)] text-xl text-cyan-200 sm:text-2xl">See the Invisible. Simulate the Future.</p>
            <p className="mt-3 max-w-xl text-sm leading-relaxed text-[var(--hs-dim)]">
              A geospatial digital twin of Lake Erie's harmful-algal-bloom nutrient problem: real NOAA and NASA observations, a verifiable advection-diffusion transport model, and side-by-side treatment scenarios. Educational - not a forecast or a drinking-water safety tool.
            </p>
            <div className="mt-6">
              {session.data ? (
                <div className="flex flex-wrap items-center gap-3">
                  <button className="btn btn-primary !px-5 !py-3 text-base" onClick={startDemo} disabled={demoBusy} data-testid="start-demo">
                    Start live demo
                  </button>
                  <button className="btn !px-4 !py-3" onClick={() => nav('/home')} data-testid="open-console">
                    Operator console
                  </button>
                  <button className="btn !px-4 !py-3" onClick={enter} disabled={!region.data && gl} data-testid="enter">
                    Enter Mission Control
                  </button>
                  <span className="text-xs text-[var(--hs-dim)]">Signed in as {session.data.user.role} (sample role)</span>
                </div>
              ) : (
                <div className="glass max-w-2xl p-4">
                  <div className="mb-3 flex flex-wrap items-center gap-3">
                    <button className="btn btn-primary !px-5 !py-2.5 text-base" onClick={startDemo} disabled={demoBusy} data-testid="start-demo">
                      {demoBusy ? 'Signing in...' : 'Start live demo'}
                    </button>
                    <span className="text-[11px] text-[var(--hs-dim)]">Signs in as the Analyst sample role and guides you through the real app, step by step.</span>
                  </div>
                  <div className="eyebrow mb-2">Or pick a sample role</div>
                  <DemoLoginButtons />
                </div>
              )}
            </div>
            {demoErr && <p className="mt-2 text-sm text-rose-300">{demoErr}</p>}
            <p className="mt-6 text-[10px] text-[var(--hs-faint)]">Earth imagery: NASA Blue Marble Next Generation via NASA GIBS (public domain). Runs fully offline.</p>
          </div>
        </div>
      )}

      {flying && (
        <div className="pointer-events-none absolute left-6 top-6 sm:left-10 sm:top-10">
          <div className="eyebrow">Case study</div>
          <div className="font-[family-name:var(--font-display)] text-2xl font-semibold">Lake Erie - Western Basin</div>
          <div className="text-sm text-cyan-200">Harmful algal blooms & nutrient loading</div>
          {readout && (
            <div className="num mt-2 text-xs text-[var(--hs-dim)]">
              {readout.lat.toFixed(3)} N {Math.abs(readout.lon).toFixed(3)} W - view width ~{readout.alt.toFixed(0)} km
            </div>
          )}
        </div>
      )}
      <button className="btn absolute right-4 top-4 !py-1 text-xs" onClick={finish} data-testid="skip" aria-label="Skip intro" title={session.data ? 'Go straight to Mission Control' : 'Back to the start page'}>
        Skip intro
      </button>
    </div>
  )
}
