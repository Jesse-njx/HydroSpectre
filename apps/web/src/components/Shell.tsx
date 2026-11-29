import { useEffect, useState, type ReactNode } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { apiPost, setCsrf } from '../lib/api'
import { useApiReachable, useCapabilities, useSession } from '../lib/queries'
import { useApp } from '../lib/store'
import { Icon, Logo } from './ui'
import { DemoLogin } from './DemoLogin'
import { Commander } from './Commander'
import { Coach } from './Coach'
import { useDemo } from '../lib/demo'

const NAV = [
  { to: '/home', label: 'Console', short: 'Home' },
  { to: '/mission', label: 'Mission Control', short: 'Mission' },
  { to: '/interventions', label: 'Intervention Studio', short: 'Studio' },
  { to: '/satellite', label: 'Satellite Intel', short: 'Sat' },
  { to: '/field', label: 'Field Ops', short: 'Field' },
]

function Clock() {
  const [utc, setUtc] = useState(true)
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(t)
  }, [])
  const s = utc ? now.toISOString().slice(11, 19) + ' UTC' : now.toLocaleTimeString('en-US', { hour12: false }) + ' local'
  return (
    <button className="num hidden rounded-md px-2 py-1 text-xs text-[var(--hs-dim)] hover:text-white xl:block" onClick={() => setUtc(!utc)} title="Toggle UTC / local time">
      {s}
    </button>
  )
}

export function Shell({ children }: { children: ReactNode }) {
  const session = useSession()
  const caps = useCapabilities()
  const qc = useQueryClient()
  const nav = useNavigate()
  const loc = useLocation()
  const ping = useApiReachable()
  const apiUp = !ping.isError
  const setCommanderOpen = useApp((s) => s.setCommanderOpen)
  const commanderOpen = useApp((s) => s.commanderOpen)

  useEffect(() => {
    const h = () => qc.invalidateQueries({ queryKey: ['session'] })
    window.addEventListener('hs:unauthorized', h)
    return () => window.removeEventListener('hs:unauthorized', h)
  }, [qc])

  const [resetting, setResetting] = useState(false)
  const resetDemo = async () => {
    if (!window.confirm('Reset the demo workspace? This removes every scenario, run, comparison and report created in it and restores the precomputed baseline. Other workspaces are not touched.')) return
    setResetting(true)
    try {
      await apiPost('/api/v1/admin/reset-demo', {})
      useApp.getState().setActive({ runId: null, scenarioId: null, comparisonId: null })
      await qc.invalidateQueries()
      nav('/mission')
      useDemo.getState().stop()
    } catch (e) {
      window.alert(`Reset failed: ${e instanceof Error ? e.message : 'unknown error'}. Try again.`)
    } finally {
      setResetting(false)
    }
  }

  const logout = async () => {
    try {
      await apiPost('/api/v1/auth/logout')
    } finally {
      setCsrf(null)
      qc.clear()
      useDemo.getState().stop()
      nav('/')
    }
  }

  if (session.isLoading) return <div className="grid h-full place-items-center text-[var(--hs-dim)]">Connecting to HydroSpectre API...</div>
  if (session.isError)
    return (
      <div className="grid h-full place-items-center p-6 text-center">
        <div>
          <p className="text-lg">The HydroSpectre API is not reachable.</p>
          <p className="mt-1 text-sm text-[var(--hs-dim)]">Start it with ./scripts/dev.sh, then retry.</p>
          <button className="btn mt-4" onClick={() => session.refetch()}>
            Try again
          </button>
        </div>
      </div>
    )
  if (!session.data) return <DemoLogin />
  const me = session.data
  const ai = caps.data?.ai
  return (
    <div className="flex h-full flex-col">
      <header className="hs-header hs-chrome z-30 flex h-12 shrink-0 items-center gap-1.5 sm:gap-3 border-b border-[var(--hs-line)] px-3">
        <NavLink to="/home" className="flex items-center gap-2" aria-label="HydroSpectre home">
          <Logo size={24} />
          <span className="hidden font-[family-name:var(--font-display)] text-[15px] font-semibold tracking-wide sm:inline">HydroSpectre</span>
        </NavLink>
        <nav className="flex min-w-0 items-center gap-0.5 overflow-x-auto" aria-label="Main">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              aria-label={n.label}
              className={({ isActive }) =>
                clsx('hs-magnetic whitespace-nowrap rounded-md px-1.5 py-1 text-[12px] sm:px-2.5 sm:text-[13px]', isActive ? 'bg-cyan-400/15 text-cyan-200' : 'text-[var(--hs-dim)] hover:text-white')
              }
            >
              <span className="hidden xl:inline">{n.label}</span>
              <span className="xl:hidden" aria-hidden="true">{n.short}</span>
            </NavLink>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <span className="chip badge-cached hidden 2xl:inline-flex" title="All observational data are bundled snapshots; simulations are computed live by the local solver.">
            Data: cached snapshots + live solver
          </span>
          <span className={clsx('chip hidden lg:inline-flex', apiUp ? 'badge-measured' : 'badge-illustrative')} title="Polls the HydroSpectre API every 20 s; the demo itself needs no internet">
            <span className={clsx('h-1.5 w-1.5 rounded-full', apiUp ? 'bg-emerald-400' : 'bg-rose-400')} />
            {apiUp ? 'API connected' : 'API unreachable'}
          </span>
          <Clock />
          <button
            className={clsx('btn !py-1', commanderOpen && '!border-cyan-400/60')}
            onClick={() => setCommanderOpen(!commanderOpen)}
            data-testid="open-commander"
            title={ai ? (ai.live_available ? `AI Commander (live LLM: ${ai.model})` : 'AI Commander (deterministic parser)') : 'AI Commander'}
          >
            <Icon name="mic" />
            <span className="hidden sm:inline">AI Commander</span>
          </button>
          <button className="btn hidden !p-1.5 md:inline-flex" aria-label="Toggle fullscreen" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())}>
            <Icon name="expand" />
          </button>
          <button className="btn !p-1.5 md:hidden" aria-label={`Sign out (${me.user.role})`} title={`Sign out (${me.user.role})`} onClick={logout}>
            <Icon name="close" />
          </button>
          <div className="hidden items-center gap-2 text-xs md:flex">
            {me.user.role === 'admin' && (
              <button className="btn !px-2 !py-1 text-xs" onClick={resetDemo} disabled={resetting} data-testid="reset-demo" title="Admin: restore the deterministic demo state">
                {resetting ? 'Resetting...' : 'Reset demo'}
              </button>
            )}
            <span className="chip" title={me.user.display_name}>
              {me.user.role}
            </span>
            <button className="text-[var(--hs-dim)] hover:text-white" onClick={logout}>
              Sign out
            </button>
          </div>
        </div>
      </header>
      <main className="hs-view relative min-h-0 flex-1" key={loc.pathname}>{children}</main>
      <Commander session={me} />
      <Coach />
    </div>
  )
}
