// Regenerates the site icons, the 1200×630 share card (#276) and the mail mascot (#304). The PNG/ICO output is committed,
// so this only runs when the artwork or the card text changes:
//
//   node dashboard-ui/scripts/site-images.mjs
//
// Needs Chrome or Edge (set CHROME to its path if it is not found) and sharp from the root workspace.
// Writes two sets: the Filo set into src/brand/filo/site/ (under that directory's own LICENSE) and
// the neutral set into site-images/, which site-images.ts falls back to when the Filo files are gone.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import sharp from 'sharp'

const ui = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const filo = path.join(ui, 'src/brand/filo')
const INK = '#252d6e', CREAM = '#fbf7ef', MUTED = '#f7f3ea', MUTED_INK = '#62678f', SKY = '#e3f0fb', SAND = '#f6e9d4', CORAL = '#fe6544'
const FOLDER = 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'

// The same neutral tile the Mascot component draws when the artwork is missing.
const placeholderSvg = (bg, ink) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="18" fill="${bg}"/><g transform="translate(17.6 17.6) scale(1.2)" fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${FOLDER}"/></g></svg>\n`

function chrome() {
  const candidates = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium']
  const found = candidates.find(p => p && fs.existsSync(p))
  if (!found) throw new Error('Chrome not found; set CHROME to its executable')
  return found
}

const fontCss = ['@fontsource-variable/noto-sans-sc/index.css', '@fontsource/zcool-kuaile/index.css', '@fontsource-variable/nunito/index.css']
  .map(p => `@import url("${pathToFileURL(path.join(ui, 'node_modules', p)).href}");`).join('\n')

function cardHtml(art) {
  const chips = ['上下文', '记忆', '评测', '面试'].map(t => `<span class="chip">${t}</span>`).join('')
  return `<!doctype html><meta charset="utf-8"><style>
${fontCss}
html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; background: ${CREAM}; color: ${INK}; }
body { position: relative; font-family: 'Noto Sans SC Variable', sans-serif; }
.text { position: absolute; left: 88px; top: 0; bottom: 0; width: 640px; display: flex; flex-direction: column; justify-content: center; }
.site { display: flex; align-items: center; gap: 14px; font: 700 30px 'Nunito Variable', sans-serif; color: ${MUTED_INK}; }
.dot { width: 16px; height: 16px; border-radius: 50%; background: ${CORAL}; }
h1 { margin: 26px 0 0; font: 400 94px/1.1 'Nunito Variable', 'ZCOOL KuaiLe', sans-serif; letter-spacing: 1px; }
h1 b { font-weight: 800; }
p { margin: 22px 0 0; font-size: 36px; font-weight: 500; color: ${MUTED_INK}; }
.chips { display: flex; gap: 14px; margin-top: 44px; }
.chip { padding: 10px 22px; border-radius: 16px; background: ${SAND}; font-size: 26px; font-weight: 700; }
.art { position: absolute; right: 64px; top: 105px; width: 420px; height: 420px; border-radius: 50%; background: ${SKY}; display: flex; align-items: center; justify-content: center; }
.art img { width: 340px; height: 340px; }
</style>
const SITE_LABEL = process.env.VITE_SITE_HOST || process.env.VITE_SITE_DOMAIN || 'example.com'
const BOT_LABEL = process.env.VITE_SITE_NAME || process.env.VITE_BOT_NAME || '夹夹'
const OG_HTML = `<div class="text"><div class="site"><span class="dot"></span>${SITE_LABEL}</div><h1><b>${BOT_LABEL}</b></h1><p>做 agent 卡住的时候，<br>先来看有没有人问过。</p><div class="chips">${chips}</div></div>`
<div class="art"><img src="${art}" alt=""></div>`
}

function screenshot(html, out) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-images-'))
  try {
    const page = path.join(dir, 'card.html')
    fs.writeFileSync(page, html)
    // The budget lets the unicode-range font subsets load before the shot is taken.
    execFileSync(chrome(), ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1200,630', '--virtual-time-budget=8000', `--user-data-dir=${path.join(dir, 'profile')}`, `--screenshot=${out}`, pathToFileURL(page).href], { stdio: 'ignore' })
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

/** An .ico holding PNG frames (supported by every current browser and by Windows). */
async function ico(svg, out) {
  const sizes = [16, 32, 48]
  const frames = await Promise.all(sizes.map(s => sharp(Buffer.from(svg), { density: 384 }).resize(s, s, { fit: 'contain', background: '#0000' }).png().toBuffer()))
  const header = Buffer.alloc(6 + 16 * sizes.length)
  header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4)
  let offset = header.length
  sizes.forEach((s, i) => {
    const at = 6 + 16 * i
    header.writeUInt8(s, at); header.writeUInt8(s, at + 1); header.writeUInt16LE(1, at + 4); header.writeUInt16LE(32, at + 6)
    header.writeUInt32LE(frames[i].length, at + 8); header.writeUInt32LE(offset, at + 12)
    offset += frames[i].length
  })
  fs.writeFileSync(out, Buffer.concat([header, ...frames]))
}

/** iOS fills transparency with black and rounds the corners itself, so the icon gets an opaque ground. */
async function touchIcon(svg, out, inset) {
  const art = await sharp(Buffer.from(svg), { density: 384 }).resize(180 - 2 * inset, 180 - 2 * inset, { fit: 'contain', background: '#0000' }).png().toBuffer()
  await sharp({ create: { width: 180, height: 180, channels: 4, background: CREAM } }).composite([{ input: art, left: inset, top: inset }]).png().toFile(out)
}

/** The login mail's header art (#304): 2x of its 112px slot, transparent so it sits on either theme. */
async function mailMascot(svg, out) {
  await sharp(Buffer.from(svg), { density: 384 }).resize(224, 224, { fit: 'contain', background: '#0000' }).png({ compressionLevel: 9, palette: true, quality: 90 }).toFile(out)
}

async function writeSet(dir, icon, cardArt, { inset, svgName, mascot }) {
  fs.mkdirSync(dir, { recursive: true })
  if (svgName) fs.writeFileSync(path.join(dir, svgName), icon)
  await ico(icon, path.join(dir, 'favicon.ico'))
  await touchIcon(icon, path.join(dir, 'apple-touch-icon.png'), inset)
  await mailMascot(mascot, path.join(dir, 'mail-mascot.png'))
  const raw = path.join(dir, 'og.raw.png')
  screenshot(cardHtml(cardArt), raw)
  await sharp(raw).png({ compressionLevel: 9, palette: true, quality: 90 }).toFile(path.join(dir, 'og.png'))
  fs.rmSync(raw)
  console.log(`wrote ${path.relative(ui, dir)}`)
}

const placeholderArt = `data:image/svg+xml,${encodeURIComponent(placeholderSvg(MUTED, MUTED_INK))}`
await writeSet(path.join(ui, 'site-images'), placeholderSvg(INK, CREAM), placeholderArt, { inset: 24, svgName: 'favicon.svg', mascot: placeholderSvg(MUTED, MUTED_INK) })
if (fs.existsSync(path.join(filo, 'calm.svg'))) {
  // favicon.svg is calm.svg itself (site-images.ts maps it), so only the raster files are written here.
  const calm = fs.readFileSync(path.join(filo, 'calm.svg'), 'utf8')
  await writeSet(path.join(filo, 'site'), calm, pathToFileURL(path.join(filo, 'happy.svg')).href, { inset: 12, mascot: fs.readFileSync(path.join(filo, 'happy.svg'), 'utf8') })
}
