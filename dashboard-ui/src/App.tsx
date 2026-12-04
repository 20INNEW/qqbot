import { lazy, Suspense } from 'react'
import { ThemeProvider } from './theme'
import { Toaster } from '@/components/ui/sonner'
import { AdminLoading } from './AdminLoading'
import { ChunkErrorBoundary } from '@/components/site/ChunkErrorBoundary'
import { PublicSite } from './public/PublicSite'
import { isAdminPath } from './adminPath'

export type { Stats } from './types'

// #1341: the admin workspace (login, dashboard and every admin page) is its own chunk. Visitors on
// public routes never request it; /admin loads it on first render, with a skeleton meanwhile.
// Keep the dynamic import here: a static import of AdminApp puts it back in the public bundle
// (test/admin-chunk-split.test.ts guards this).
const AdminApp = lazy(() => import('./AdminApp'))

function AppRoot() {
  if (!isAdminPath(window.location.pathname)) return <PublicSite />
  return <ChunkErrorBoundary page><Suspense fallback={<AdminLoading />}><AdminApp /></Suspense></ChunkErrorBoundary>
}
export default function App() { return <ThemeProvider><AppRoot /><Toaster richColors position="bottom-right" /></ThemeProvider> }
