import type { ReactNode } from 'react'
import { AlertCircle, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

// Shared outer frame and states of every card 问夹夹 can show (#1394, #1395): one look for loading,
// error and empty, so the cards differ only in their body.
export function ToolCard({ label, children }: { label: string; children: ReactNode }) {
  return <Card size="sm" role="group" aria-label={label} className="my-2 w-full max-w-full px-3">{children}</Card>
}
export function ToolCardLoading({ label }: { label: string }) {
  return <ToolCard label={label}><div role="status" aria-label="正在加载" className="space-y-2"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-2/3" /></div></ToolCard>
}
export function ToolCardError({ label, onRetry }: { label: string; onRetry: () => void }) {
  return (
    <ToolCard label={label}>
      <div role="alert" className="flex items-center gap-2 text-muted-foreground"><AlertCircle className="size-4 shrink-0" /><span className="flex-1">卡片加载失败</span>
        <Button type="button" size="sm" variant="outline" onClick={onRetry}><RotateCw className="size-3.5" />重试</Button></div>
    </ToolCard>
  )
}
export function ToolCardEmpty({ label, text }: { label: string; text: string }) {
  return <ToolCard label={label}><p className="text-muted-foreground">{text}</p></ToolCard>
}
