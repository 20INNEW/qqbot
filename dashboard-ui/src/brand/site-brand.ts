const viteEnv: Record<string, string | undefined> =
  typeof import.meta !== 'undefined' && (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ? (import.meta as unknown as { env: Record<string, string | undefined> }).env
    : {}
const nodeEnv: Record<string, string | undefined> =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}
const env = (key: string): string => (viteEnv[key] ?? nodeEnv[key] ?? '').trim()

const ownerName = env('VITE_OWNER_NAME') || env('BOT_OWNER_NAME') || 'Owner'
const botName = env('VITE_SITE_NAME') || env('VITE_BOT_NAME') || env('BOT_NAME') || '夹夹'
const siteUrl = (env('VITE_SITE_URL') || env('SITE_URL') || 'https://example.com').replace(/\/+$/, '')
const siteDomain = env('VITE_SITE_HOST') || env('VITE_SITE_DOMAIN') || (() => {
  try { return new URL(siteUrl).host } catch { return 'example.com' }
})()

export const SITE_BRAND = {
  botName,
  ownerName,
  ownerGlyph: ownerName.slice(0, 1).toUpperCase(),
  siteUrl,
  siteDomain,
  blogUrl: env('VITE_OWNER_BLOG_URL') || env('VITE_BLOG_URL') || env('BLOG_ORIGIN'),
  blogLabel: env('VITE_BLOG_LABEL'),
} as const
