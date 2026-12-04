/** Offline tests for the site icons and share card (#276). */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_SITE_URL, SITE_IMAGES, siteImageSources, siteImages, siteUrl } from '../site-images.ts'

const root = path.resolve(import.meta.dirname, '..')
const pngSize = (file: string) => { const b = fs.readFileSync(file); assert.equal(b.toString('latin1', 1, 4), 'PNG'); return [b.readUInt32BE(16), b.readUInt32BE(20)] }

test('site images: the Filo set is used only when complete, otherwise the neutral set', () => {
  const filo = siteImageSources(root, () => true)
  for (const name of SITE_IMAGES) assert.ok(filo[name].includes(path.join('src', 'brand', 'filo')), name)
  assert.ok(filo['favicon.svg'].endsWith(path.join('filo', 'calm.svg')))
  const partial = siteImageSources(root, file => !file.endsWith('og.png'))
  for (const name of SITE_IMAGES) assert.equal(partial[name], path.join(root, 'site-images', name))
})

test('site images: both committed sets exist with the sizes the tags declare', () => {
  for (const sources of [siteImageSources(root), siteImageSources(root, () => false)]) {
    assert.deepEqual(pngSize(sources['og.png']), [1200, 630])
    assert.deepEqual(pngSize(sources['apple-touch-icon.png']), [180, 180])
    assert.deepEqual(pngSize(sources['mail-mascot.png']), [224, 224])
    const ico = fs.readFileSync(sources['favicon.ico'])
    assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)], [0, 1, 3])
    assert.match(fs.readFileSync(sources['favicon.svg'], 'utf8'), /^<svg /)
  }
})

test('site url: defaults to the public domain and accepts only a bare https origin', () => {
  assert.equal(siteUrl(), DEFAULT_SITE_URL)
  assert.equal(siteUrl(''), DEFAULT_SITE_URL)
  assert.equal(siteUrl('https://example.test/'), 'https://example.test')
  for (const bad of ['http://example.test', 'https://example.test/sub', 'https://example.test/?a=1', 'https://u:p@example.test']) assert.throws(() => siteUrl(bad), bad)
})

test('index.html: one share card with an absolute image, plus the icon links', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  const out = siteImages({ root, url: 'https://example.test' }).transformIndexHtml.handler(html)
  assert.match(out, /<meta property="og:image" content="https:\/\/example\.test\/og\.png" \/>/)
  assert.doesNotMatch(out, /%SITE_URL%/)
  for (const tag of ['og:title', 'og:description', 'og:site_name', 'og:image:width', 'og:image:height']) assert.match(out, new RegExp(`property="${tag}"`))
  assert.match(out, /name="twitter:card" content="summary_large_image"/)
  for (const href of ['/favicon.ico', '/favicon.svg', '/apple-touch-icon.png']) assert.ok(out.includes(`href="${href}"`), href)
})
