// Fontsource static fonts list a .woff fallback after each .woff2. Every browser we target reads
// woff2, and the gateway's static allowlist only publishes hashed js/css/woff2/svg (#222), so
// the fallback is removed from the emitted stylesheets and the .woff files are never written.
// This runs on the final bundle because @import inlining (Tailwind's or Vite's) bypasses
// per-file transforms.
export function stripWoffFallback(css: string): string {
  return css.replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, '')
}

type Asset = { type: 'asset'; fileName: string; source: string | Uint8Array }
type Chunk = { type: 'chunk'; fileName: string }

export function woff2Only() {
  return {
    name: 'woff2-only',
    enforce: 'post' as const,
    generateBundle(_options: unknown, bundle: Record<string, Asset | Chunk>) {
      for (const [key, file] of Object.entries(bundle)) {
        if (file.type !== 'asset') continue
        if (file.fileName.endsWith('.woff')) delete bundle[key]
        else if (file.fileName.endsWith('.css') && typeof file.source === 'string') file.source = stripWoffFallback(file.source)
      }
    },
  }
}
