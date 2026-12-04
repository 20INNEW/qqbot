// Site icons, the share card (#276) and the login mail's mascot (#304) are published at fixed root
// paths: link-preview crawlers and mail clients fetch them by an absolute URL, and browsers ask for
// /favicon.ico on their own. The bot names mail-mascot.png in src/accounts/login-mail.ts. The Filo set
// lives under src/brand/filo (its own all-rights-reserved LICENSE); a fork or the open-source export
// that removes that directory publishes the neutral set in site-images/ instead. Both sets are
// regenerated with scripts/site-images.mjs.
import fs from 'node:fs'
import path from 'node:path'

export const SITE_IMAGES = ['favicon.ico', 'favicon.svg', 'apple-touch-icon.png', 'og.png', 'mail-mascot.png'] as const
export type SiteImage = typeof SITE_IMAGES[number]
export const DEFAULT_SITE_URL = 'https://example.com'

const FILO: Record<SiteImage, string> = { 'favicon.ico': 'site/favicon.ico', 'favicon.svg': 'calm.svg', 'apple-touch-icon.png': 'site/apple-touch-icon.png', 'og.png': 'site/og.png', 'mail-mascot.png': 'site/mail-mascot.png' }
const TYPES: Record<SiteImage, string> = { 'favicon.ico': 'image/x-icon', 'favicon.svg': 'image/svg+xml', 'apple-touch-icon.png': 'image/png', 'og.png': 'image/png', 'mail-mascot.png': 'image/png' }

/** The Filo set when every file of it is present, else the neutral set; never a mix of the two. */
export function siteImageSources(root: string, exists: (file: string) => boolean = fs.existsSync): Record<SiteImage, string> {
  const filo = Object.fromEntries(SITE_IMAGES.map(name => [name, path.join(root, 'src/brand/filo', FILO[name])])) as Record<SiteImage, string>
  if (SITE_IMAGES.every(name => exists(filo[name]))) return filo
  return Object.fromEntries(SITE_IMAGES.map(name => [name, path.join(root, 'site-images', name)])) as Record<SiteImage, string>
}

/** The public origin the share card's absolute og:image points at; set SITE_URL to override. */
export function siteUrl(raw: string | undefined = DEFAULT_SITE_URL): string {
  const url = new URL(raw || DEFAULT_SITE_URL)
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('SITE_URL must be a bare https origin')
  return url.origin
}

type EmitFile = (file: { type: 'asset'; fileName: string; source: Uint8Array }) => string
type Middleware = (req: { url?: string }, res: { setHeader(k: string, v: string): void; end(body: Uint8Array): void }, next: () => void) => void

export function siteImages({ root, url }: { root: string; url: string }) {
  const sources = siteImageSources(root)
  const named = (pathname: string) => SITE_IMAGES.find(name => pathname === `/${name}`)
  return {
    name: 'site-images',
    // Before Vite's own %ENV% replacement, which would warn about an unknown variable.
    transformIndexHtml: { order: 'pre' as const, handler: (html: string) => html.replaceAll('%SITE_URL%', url) },
    configureServer(server: { middlewares: { use(fn: Middleware): void } }) {
      server.middlewares.use((req, res, next) => {
        const name = named((req.url ?? '').split('?')[0])
        if (!name) return next()
        res.setHeader('Content-Type', TYPES[name])
        res.end(fs.readFileSync(sources[name]))
      })
    },
    generateBundle(this: { emitFile: EmitFile }) {
      for (const name of SITE_IMAGES) this.emitFile({ type: 'asset', fileName: name, source: fs.readFileSync(sources[name]) })
    },
  }
}
