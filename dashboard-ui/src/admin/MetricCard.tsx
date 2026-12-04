import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { formatMelbourne } from './melbourne-time'
import { downloadCsv, emptyCopy, type MetricsEmpty } from './metrics-client'

/** One admin data card: its own loading, error, empty copy and CSV export (#1091).
 * The shell is the existing Card, Button and Skeleton. */
export function MetricCard({
  title, asOf, loading, error, onRetry, empty, csv, children,
}: {
  title: string
  asOf: string | null
  loading: boolean
  error: string | null
  onRetry: () => void
  empty: MetricsEmpty | null
  csv: { filename: string; text: string } | null
  children?: ReactNode
}) {
  const stamp = asOf && !Number.isNaN(Date.parse(asOf)) ? formatMelbourne(new Date(asOf)) : null
  return (
    <Card aria-label={title} className="min-w-0">
      <CardContent className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="font-semibold">{title}</h2>
          {csv && !loading && !error && !empty && (
            <Button variant="outline" size="sm" aria-label={`导出${title}`} onClick={() => downloadCsv(csv.filename, csv.text)}>导出</Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground mt-2 min-w-0">数据截至 {stamp ?? '…'} · <span className="whitespace-nowrap">墨尔本时间</span></p>
        {loading ? <Skeleton className="h-16 mt-5" />
          : error ? <p className="text-sm text-muted-foreground mt-5">{error}<Button variant="link" size="sm" className="h-auto p-0 ml-2 text-xs" onClick={onRetry}>重试</Button></p>
          : empty ? <p className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">{emptyCopy(empty)}</p>
          : children}
      </CardContent>
    </Card>
  )
}
