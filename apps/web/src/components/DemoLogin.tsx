import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiGet, apiPost, setCsrf, type Role, type SessionInfo } from '../lib/api'
import { Logo } from './ui'

interface Identity {
  role: Role
  display_name: string
  description: string
}

/** One-click sample-role sign-in. Creates a real server-side session (HttpOnly cookie). */
export function DemoLoginButtons({ onDone, compact }: { onDone?: () => void; compact?: boolean }) {
  const qc = useQueryClient()
  const ids = useQuery({ queryKey: ['demo-ids'], queryFn: () => apiGet<{ enabled: boolean; items: Identity[]; note: string }>('/api/v1/auth/demo-identities') })
  const [busy, setBusy] = useState<Role | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const go = async (role: Role) => {
    setBusy(role)
    setErr(null)
    try {
      const s = await apiPost<SessionInfo>('/api/v1/auth/demo-login', { role })
      setCsrf(s.csrf_token)
      qc.setQueryData(['session'], s)
      onDone?.()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Sign-in failed')
    } finally {
      setBusy(null)
    }
  }
  if (ids.isError) return <p className="text-sm text-rose-300">API not reachable. Start it with ./scripts/dev.sh.</p>
  if (ids.data && !ids.data.enabled) return <p className="text-sm text-[var(--hs-dim)]">Demo sign-in is disabled on this deployment.</p>
  return (
    <div>
      <div className={compact ? 'flex flex-wrap gap-2' : 'grid gap-2 sm:grid-cols-3'}>
        {(ids.data?.items ?? []).map((i) => (
          <button
            key={i.role}
            className={`btn ${i.role === 'analyst' ? 'btn-primary' : ''} ${compact ? '' : '!flex-col !items-start !py-3 text-left'}`}
            onClick={() => go(i.role)}
            disabled={!!busy}
            data-testid={`login-${i.role}`}
          >
            <span className="capitalize">{busy === i.role ? 'Signing in...' : `${i.role} (sample role)`}</span>
            {!compact && <span className="text-[11px] font-normal opacity-80">{i.description}</span>}
          </button>
        ))}
      </div>
      {ids.data && <p className="mt-2 text-[11px] text-[var(--hs-faint)]">{ids.data.note}</p>}
      {err && <p className="mt-2 text-sm text-rose-300">{err}</p>}
    </div>
  )
}

export function DemoLogin() {
  return (
    <div className="starfield grid h-full place-items-center p-4">
      <div className="glass w-full max-w-2xl p-6">
        <div className="mb-4 flex items-center gap-3">
          <Logo size={36} />
          <div>
            <h1 className="font-[family-name:var(--font-display)] text-2xl font-semibold">Sign in to HydroSpectre</h1>
            <p className="text-sm text-[var(--hs-dim)]">Pick a sample role. Permissions are enforced by the API, not just hidden in the UI.</p>
          </div>
        </div>
        <DemoLoginButtons />
      </div>
    </div>
  )
}
