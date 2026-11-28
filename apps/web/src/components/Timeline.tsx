import { useEffect, type ReactNode } from 'react'
import clsx from 'clsx'
import { useApp, SIM_HOURS_PER_SECOND } from '../lib/store'
import { Icon } from './ui'

/** RAF playback driver. Pauses (buffering) when the next frame has not arrived yet. */
export function usePlayback(duration: number, frameInterval: number, isReady: (frameIndex: number) => boolean) {
  useEffect(() => {
    let raf = 0
    let last = performance.now()
    const loop = (now: number) => {
      const dt = (now - last) / 1000
      last = now
      const s = useApp.getState()
      if (s.playing) {
        const next = Math.min(duration, s.hour + dt * SIM_HOURS_PER_SECOND * s.speed)
        const need = Math.min(Math.ceil(next / frameInterval), Math.round(duration / frameInterval))
        if (!isReady(need)) {
          if (!s.buffering) s.setBuffering(true)
        } else {
          if (s.buffering) s.setBuffering(false)
          s.setHour(next)
          if (next >= duration) s.setPlaying(false)
        }
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [duration, frameInterval, isReady])

  // keyboard: space = play/pause, arrows = frame step
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      const s = useApp.getState()
      if (e.code === 'Space') {
        e.preventDefault()
        if (!s.playing && s.hour >= duration) s.setHour(0)
        s.setPlaying(!s.playing)
      } else if (e.key === 'ArrowRight') {
        s.setPlaying(false)
        s.setHour(Math.min(duration, (Math.floor(s.hour / frameInterval + 1e-6) + 1) * frameInterval))
      } else if (e.key === 'ArrowLeft') {
        s.setPlaying(false)
        s.setHour(Math.max(0, (Math.ceil(s.hour / frameInterval - 1e-6) - 1) * frameInterval))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [duration, frameInterval])
}

export function Timeline({
  duration,
  frameInterval,
  buffered,
  frameCount,
  right,
}: {
  duration: number
  frameInterval: number
  buffered: number
  frameCount: number
  right?: ReactNode
}) {
  const hour = useApp((s) => s.hour)
  const playing = useApp((s) => s.playing)
  const speed = useApp((s) => s.speed)
  const buffering = useApp((s) => s.buffering)
  const { setHour, setPlaying, setSpeed } = useApp.getState()
  const pctDone = (hour / duration) * 100
  const bufPct = (buffered / Math.max(1, frameCount)) * 100
  const step = (d: number) => {
    setPlaying(false)
    const idx = d > 0 ? Math.floor(hour / frameInterval + 1e-6) + 1 : Math.ceil(hour / frameInterval - 1e-6) - 1
    setHour(Math.max(0, Math.min(duration, idx * frameInterval)))
  }
  const ticks = []
  for (let t = 0; t <= duration; t += duration > 96 ? 24 : 12) ticks.push(t)
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 sm:flex-nowrap" data-testid="timeline">
      <div className="flex items-center gap-1">
        <button className="btn !p-2" onClick={() => step(-1)} aria-label="Previous frame">
          <Icon name="stepb" />
        </button>
        <button
          className="btn btn-primary !p-2.5"
          data-testid="play"
          onClick={() => {
            if (!playing && hour >= duration) setHour(0)
            setPlaying(!playing)
          }}
          aria-label={playing ? 'Pause' : 'Play'}
        >
          <Icon name={playing ? 'pause' : 'play'} size={18} />
        </button>
        <button className="btn !p-2" onClick={() => step(1)} aria-label="Next frame">
          <Icon name="stepf" />
        </button>
      </div>
      <div className="flex rounded-lg border border-[var(--hs-line)] p-0.5" role="group" aria-label="Playback speed">
        {([0.5, 1, 2] as const).map((s) => (
          <button key={s} className={clsx('num rounded-md px-2 py-0.5 text-xs', speed === s ? 'bg-cyan-400/20 text-cyan-200' : 'text-[var(--hs-dim)]')} onClick={() => setSpeed(s)} aria-pressed={speed === s}>
            {s}x
          </button>
        ))}
      </div>
      <div className="relative order-last w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
        <div className="relative h-8">
          <div className="absolute inset-x-0 top-3 h-2 rounded-full bg-white/5" />
          <div className="absolute left-0 top-3 h-2 rounded-full bg-white/10" style={{ width: `${bufPct}%` }} title="Frames buffered" />
          <div className="absolute left-0 top-3 h-2 rounded-full bg-gradient-to-r from-cyan-500/60 to-cyan-300" style={{ width: `${pctDone}%` }} />
          {ticks.map((t) => (
            <div key={t} className="absolute top-0 h-2 w-px bg-white/25" style={{ left: `${(t / duration) * 100}%` }}>
              <span className="num absolute -translate-x-1/2 -top-0.5 hidden text-[9px] text-[var(--hs-faint)] sm:block" style={{ top: 22 }}>
                {t}h
              </span>
            </div>
          ))}
          <input
            type="range"
            aria-label="Simulation time (hours)"
            data-testid="scrub"
            min={0}
            max={duration}
            step={0.25}
            value={hour}
            onChange={(e) => {
              setPlaying(false)
              setHour(Number(e.target.value))
            }}
            className="absolute inset-x-0 top-1 h-6 w-full cursor-pointer opacity-0"
          />
          <div className="pointer-events-none absolute top-1.5 h-5 w-1 -translate-x-1/2 rounded bg-white shadow-[0_0_10px_#22d3ee]" style={{ left: `${pctDone}%` }} />
        </div>
      </div>
      <div className="num ml-auto w-[92px] text-right text-sm sm:ml-0">
        T+{hour.toFixed(1)}h
        <div className="text-[10px] text-[var(--hs-dim)]">{buffering ? 'buffering...' : `${buffered}/${frameCount} frames`}</div>
      </div>
      {right}
    </div>
  )
}
