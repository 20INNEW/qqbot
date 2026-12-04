import { Skeleton } from '@/components/ui/skeleton'

// #1357, #1437: the Suspense fallback for /admin and every deep link under it. It follows the real shell
// (app.css): from 1024 wide a 230px sidebar plus the content column, below that one column. A bare muted bar is
// nearly the page background and reads as a blank page, so the blocks keep an outline and a contrasting fill.
// The spinner stops for people who ask for reduced motion; the text label still says what is happening.
// Lives outside AdminApp: App.tsx renders it before the admin chunk loads.
const block = 'border border-border bg-muted-foreground/20'

export function AdminLoading() {
  return (
    <div role="status" aria-label="加载中" data-slot="admin-loading" className="min-h-svh lg:flex">
      <aside aria-hidden="true" data-slot="admin-loading-sidebar" className="hidden lg:flex w-[230px] shrink-0 flex-col gap-3 border-r border-border bg-card px-5 pt-8 pb-5">
        <Skeleton className={`h-10 w-full ${block}`} />
        {Array.from({ length: 7 }, (_, i) => <Skeleton key={i} className={`h-9 w-full ${block}`} />)}
      </aside>
      <main data-slot="admin-loading-main" className="min-w-0 flex-1">
        <div aria-hidden="true" className="h-[58px] lg:h-[69px] border-b border-border" />
        <div className="grid gap-6 px-5 pt-8 lg:px-11">
          <div className="flex items-center gap-3 text-sm font-medium text-foreground">
            <span aria-hidden="true" className="size-5 shrink-0 animate-spin motion-reduce:animate-none rounded-full border-2 border-muted-foreground/30 border-t-primary" />
            正在加载管理后台…
          </div>
          <div aria-hidden="true" className="grid gap-4">
            <Skeleton className={`h-8 w-1/2 ${block}`} />
            <div className="grid gap-4 sm:grid-cols-3">
              <Skeleton className={`h-24 ${block}`} />
              <Skeleton className={`h-24 ${block}`} />
              <Skeleton className={`h-24 ${block}`} />
            </div>
            <Skeleton className={`h-40 w-full ${block}`} />
          </div>
        </div>
      </main>
    </div>
  )
}
