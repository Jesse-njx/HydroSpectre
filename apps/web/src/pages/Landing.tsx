import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { maplibregl } from '../map/maplibre'
import 'maplibre-gl/dist/maplibre-gl.css'
import { useQueryClient } from '@tanstack/react-query'
import { apiPost, setCsrf, type SessionInfo } from '../lib/api'
import { useMetrics, useRegion, useRun, useRuns, useSession } from '../lib/queries'
import { useRunFrames } from '../lib/useFrames'
import { useApp } from '../lib/store'
import { useDemo } from '../lib/demo'
import { buildStyle } from '../map/style'
import { MapView, webglAvailable } from '../map/MapView'
import { usePlayback } from '../components/Timeline'
import { effectiveCurrent } from '../components/ParamPanel'
import { DemoLoginButtons } from '../components/DemoLogin'
import { Badge, Logo, fmt } from '../components/ui'

const ERIE = { center: [-82.95, 41.78] as [number, number], zoom: 7.4, pitch: 48, bearing: -12 }
const INTRO_KEY = 'hs.introSeen'
const INTRO_MS = 2500
const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** The rotating-Earth intro. It is no longer a gate: at most 2.5 s, first visit only, and always skippable. */
function Intro({ onDone }: { onDone: () => void }) {
  const el = useRef<HTMLDivElement>(null)
  const [leaving, setLeaving] = useState(false)
  useEffect(() => {
    const map = new maplibregl.Map({
      container: el.current!,
      style: buildStyle({ type: 'Polygon', coordinates: [] }, { globe: true }),
      center: [-95, 36],
      zoom: 1.7,
      attributionControl: false,
      interactive: false,
      canvasContextAttributes: { antialias: true },
    })
    let raf = 0
    const spin = () => {
      const c = map.getCenter()
      map.jumpTo({ center: [c.lng + 0.12, c.lat] })
      raf = requestAnimationFrame(spin)
    }
    map.on('load', () => (raf = requestAnimationFrame(spin)))
    const fade = window.setTimeout(() => setLeaving(true), INTRO_MS - 500)
    const done = window.setTimeout(onDone, INTRO_MS)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(fade)
      window.clearTimeout(done)
      map.remove()
    }
  }, [onDone])
  return (
    <div className="starfield absolute inset-0 z-40 transition-opacity duration-500" style={{ opacity: leaving ? 0 : 1 }} data-testid="intro">
      <div ref={el} className="absolute inset-0" aria-label="Rotating Earth (NASA Blue Marble)" role="img" />
      <div className="pointer-events-none absolute inset-x-0 bottom-10 text-center">
        <div className="eyebrow">Earth observation · Lake Erie · SDG 6.3</div>
      </div>
      <button className="btn absolute right-4 top-4 !py-1 text-xs" onClick={onDone} data-testid="skip" aria-label="Skip intro">
        Skip intro
      </button>
    </div>
  )
}

/** The lake at dusk for a visitor who has not signed in yet: the bundled offline basemap, no data layers. */
function LakeBackdrop() {
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const map = new maplibregl.Map({ container: el.current!, style: buildStyle({ type: 'Polygon', coordinates: [] }), ...ERIE, attributionControl: false, interactive: false, canvasContextAttributes: { antialias: true } })
    let raf = 0
    let last = performance.now()
    const drift = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      if (!reduced() && !document.hidden) map.jumpTo({ bearing: map.getBearing() + 0.8 * dt })
      raf = requestAnimationFrame(drift)
    }
    map.on('load', () => (raf = requestAnimationFrame(drift)))
    return () => {
      cancelAnimationFrame(raf)
      map.remove()
    }
  }, [])
  return <div ref={el} className="absolute inset-0" role="img" aria-label="Lake Erie western basin (offline basemap)" />
}

export default function Landing() {
  const session = useSession()
  const signedIn = !!session.data
  const region = useRegion(signedIn)
  const runs = useRuns(signedIn)
  const seed = runs.data?.find((r) => r.is_seed) ?? null
  const run = useRun(seed?.id)
  const ready = run.data?.status === 'succeeded'
  const metrics = useMetrics(seed?.id, ready)
  const params = run.data?.scenario?.params
  const frameInterval = params?.frame_interval_hours ?? 2
  const duration = params?.duration_hours ?? 72
  const frames = useRunFrames(ready ? seed!.id : null, ready ? run.data!.frame_count : 0, frameInterval)
  usePlayback(duration, frameInterval, frames.isReady)
  const hour = useApp((s) => s.hour)
  const playing = useApp((s) => s.playing)
  const nav = useNavigate()
  const [gl] = useState(webglAvailable)
  const qc = useQueryClient()
  const [demoBusy, setDemoBusy] = useState(false)
  const [demoErr, setDemoErr] = useState<string | null>(null)
  const [intro, setIntro] = useState(() => gl && !reduced() && !localStorage.getItem(INTRO_KEY))
  const endIntro = useRef(() => {
    localStorage.setItem(INTRO_KEY, '1')
    setIntro(false)
  }).current

  // The plume is the intro: the precomputed baseline run plays on a loop behind the headline.
  const live = signedIn && !!region.data && ready && frames.buffered > 0
  useEffect(() => {
    if (!live) return
    const s = useApp.getState()
    s.setHour(0)
    s.setPlaying(!reduced())
    if (reduced()) s.setHour(duration)
    return () => useApp.getState().setPlaying(false)
  }, [live, duration])
  useEffect(() => {
    if (!live || playing || reduced() || hour < duration) return
    const t = window.setTimeout(() => {
      useApp.getState().setHour(0)
      useApp.getState().setPlaying(true)
    }, 1800)
    return () => window.clearTimeout(t)
  }, [live, playing, hour, duration])

  const flow = useMemo(() => {
    if (!params || !run.data?.scenario) return undefined
    const c = effectiveCurrent(params)
    return { u: c.u, v: c.v, seed: run.data.scenario.seed }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.data?.scenario?.id])
  const sources = useMemo(() => (params ? [params.source, ...params.additional_sources] : []), [params])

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
      localStorage.setItem(INTRO_KEY, '1')
      useDemo.getState().start()
      nav('/home')
    } catch (e) {
      setDemoErr(e instanceof Error ? e.message : 'Sign-in failed')
    } finally {
      setDemoBusy(false)
    }
  }

  const m = metrics.data
  const k = m ? Math.min(m.time_h.length - 1, Math.round(hour / frameInterval)) : 0
  const area = m ? m.affected_area_km2[k] : null

  return (
    <div className="relative h-full overflow-hidden" data-testid="landing">
      {gl ? (
        live ? (
          <MapView region={region.data!} sources={sources} getField={frames.getField} flow={flow} initialView="western_basin" readoutClass="right-4 top-4 hidden md:block" label="Lake Erie western basin with the baseline simulated plume" />
        ) : (
          <LakeBackdrop />
        )
      ) : (
        <div className="absolute inset-0 grid place-items-center">
          <img src="/img/erie_bm.webp" alt="Lake Erie, NASA Blue Marble (static fallback, no WebGL)" className="h-full w-full object-cover opacity-60" />
        </div>
      )}
      <div className="hs-dusk absolute inset-0" />

      <div className="pointer-events-none absolute inset-0 flex flex-col justify-between p-5 sm:p-10">
        <div className="flex items-center gap-3">
          <Logo size={34} />
          <div>
            <div className="font-[family-name:var(--font-display)] text-lg font-semibold tracking-wide">HydroSpectre</div>
            <div className="eyebrow !text-[9px]">Lake Erie observatory · SDG 6.3 water quality</div>
          </div>
          {gl && !reduced() && (
            <button className="pointer-events-auto ml-3 text-[11px] text-[var(--hs-dim)] underline-offset-4 hover:text-white hover:underline" onClick={() => setIntro(true)} data-testid="replay-intro">
              Intro
            </button>
          )}
        </div>

        <div className="pointer-events-auto max-w-4xl">
          {/* data is the intro: the modelled extent of the plume, live from the baseline run playing behind it */}
          <div className="eyebrow mb-1 flex flex-wrap items-center gap-2" data-testid="hero-kpi-label">
            Modelled affected area
            {area !== null ? (
              <>
                <span className="num text-cyan-200">
                  T+{hour.toFixed(0)}h / {duration}h
                </span>
                <Badge kind="derived" />
              </>
            ) : (
              <span className="text-[var(--hs-faint)]">{signedIn ? 'loading the baseline run...' : 'sign in to load the live baseline run'}</span>
            )}
          </div>
          {area !== null ? (
            <div className="hs-hero-kpi" data-testid="hero-kpi">
              {fmt(area, 0)}
              <span className="ml-3 align-top font-[family-name:var(--font-mono)] text-[0.16em] font-normal tracking-[0.12em] text-cyan-200">KM2</span>
            </div>
          ) : (
            <h1 className="hs-hero-kpi !text-[clamp(48px,9vw,128px)]">Lake Erie</h1>
          )}
          <p className="mt-3 max-w-xl font-[family-name:var(--font-display)] text-lg text-cyan-100 sm:text-xl">See the Invisible. Simulate the Future.</p>
          <p className="mt-1 max-w-xl text-[13px] leading-relaxed text-[var(--hs-dim)]">
            A digital twin of Lake Erie's nutrient-loading problem behind its harmful algal blooms: NOAA and NASA observations, a verifiable advection-diffusion transport model, and side-by-side treatment scenarios. {area !== null && m ? `Area is water cells at or above ${m.threshold} RU in the precomputed baseline simulation. ` : ''}Educational - not a forecast or a drinking-water safety tool.
          </p>
          <div className="mt-5">
            {session.data ? (
              <div className="flex flex-wrap items-center gap-3">
                <button className="btn btn-primary !px-5 !py-3 text-base" onClick={startDemo} disabled={demoBusy} data-testid="start-demo">
                  Start live demo
                </button>
                <button className="btn !px-4 !py-3" onClick={() => nav('/home')} data-testid="open-console">
                  Operator console
                </button>
                <button className="btn !px-4 !py-3" onClick={() => nav('/mission')} data-testid="enter">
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
          <p className="mt-4 text-[10px] text-[var(--hs-faint)]">Basemap: Natural Earth + NASA Blue Marble NG via GIBS (public domain), bundled offline. The plume is simulated; observations are cached snapshots.</p>
        </div>
      </div>

      {intro && <Intro onDone={endIntro} />}
    </div>
  )
}
