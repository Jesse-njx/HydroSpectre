import { useRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { apiPost } from '../lib/api'
import { useComparison } from '../lib/queries'
import { signal } from '../lib/demo'
import { ErrorNote, Icon, Panel } from '../components/ui'

interface ReportOut {
  id: string
  format: string
  sha256: string
  bytes: number
  download_url: string
}

/**
 * Decision brief: the server renders a one-page HTML report (with a print stylesheet) from the finished
 * comparison and stores it with its sha256. This page previews it and offers download and print.
 */
export default function Brief() {
  const [sp] = useSearchParams()
  const cmpId = sp.get('cmp')
  const cmp = useComparison(cmpId)
  const ready = cmp.data?.status === 'succeeded'
  const report = useQuery({
    queryKey: ['brief', cmpId],
    enabled: !!cmpId && ready,
    staleTime: Infinity,
    retry: false,
    queryFn: () => apiPost<ReportOut>('/api/v1/reports', { comparison_id: cmpId, format: 'html' }),
  })
  const frame = useRef<HTMLIFrameElement>(null)

  if (!cmpId)
    return (
      <div className="grid h-full place-items-center p-6 text-center text-sm text-[var(--hs-dim)]">
        <div>
          <p>A decision brief is generated from a finished comparison.</p>
          <Link to="/interventions" className="btn mt-3">
            Open Intervention Studio
          </Link>
        </div>
      </div>
    )
  const err = cmp.error ?? report.error
  return (
    <div className="absolute inset-0 flex flex-col gap-2 p-2" data-testid="brief">
      <Panel className="flex flex-wrap items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="eyebrow">Decision brief</div>
          <div className="num truncate text-[11px] text-[var(--hs-faint)]">
            comparison {cmpId.slice(0, 8)}
            {report.data && ` - generated on the server from the stored runs - sha256 ${report.data.sha256.slice(0, 16)}... - ${(report.data.bytes / 1024).toFixed(1)} kB`}
          </div>
        </div>
        <Link to={`/interventions?cmp=${cmpId}`} className="btn !py-1 text-xs">
          Back to the comparison
        </Link>
        <button className="btn !py-1 text-xs" disabled={!report.data} onClick={() => frame.current?.contentWindow?.print()} data-testid="print-brief">
          Print / save as PDF
        </button>
        {report.data ? (
          <a className="btn btn-primary !py-1 text-xs" href={report.data.download_url} download data-testid="download-brief">
            <Icon name="download" size={12} /> Download brief (.html)
          </a>
        ) : (
          <button className="btn btn-primary !py-1 text-xs" disabled>
            <Icon name="download" size={12} /> Download brief (.html)
          </button>
        )}
      </Panel>
      {err ? (
        <ErrorNote error={err} onRetry={() => (cmp.error ? cmp.refetch() : report.refetch())} />
      ) : !ready ? (
        <p className="p-4 text-sm text-[var(--hs-dim)]">{cmp.data ? `Comparison is ${cmp.data.status}; the brief is generated when it has finished.` : 'Loading comparison...'}</p>
      ) : !report.data ? (
        <p className="p-4 text-sm text-[var(--hs-dim)]">Generating the brief from the stored results...</p>
      ) : (
        <iframe
          ref={frame}
          src={`${report.data.download_url}?inline=true`}
          title="Decision brief preview"
          className="min-h-0 w-full flex-1 rounded-lg border border-[var(--hs-line)] bg-white"
          onLoad={() => signal('brief-ready')}
          data-testid="brief-frame"
        />
      )}
    </div>
  )
}
