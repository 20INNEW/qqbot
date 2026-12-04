import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const MAX_INPUT_BYTES = 128 * 1024;
const MAX_HTML_CHARS = 64 * 1024;
const MERMAID_JS = '/opt/renderer/node_modules/mermaid/dist/mermaid.min.js';
const KATEX_DIR = '/opt/renderer/node_modules/katex/dist';
const KATEX_CSS = path.join(KATEX_DIR, 'katex.min.css');
const KATEX_JS = path.join(KATEX_DIR, 'katex.min.js');
const KATEX_AUTO_RENDER_JS = path.join(KATEX_DIR, 'contrib/auto-render.min.js');

const FONT_SANS = '"Inter", "Noto Sans CJK SC", "Noto Sans SC", "Noto Color Emoji", "DejaVu Sans", system-ui, -apple-system, sans-serif';
const FONT_MONO = '"JetBrains Mono", "Noto Sans Mono CJK SC", "DejaVu Sans Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

// Zero-specificity safety reset for full HTML documents so custom/dark LLM styles are NEVER overridden.
const FULL_DOC_RESET = `
  :where(*, *::before, *::after) { box-sizing: border-box; }
  :where(html, body) {
    margin: 0;
    padding: 0;
    font-family: ${FONT_SANS};
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
    word-break: break-word;
  }
  :where(code, pre) { font-family: ${FONT_MONO}; }
  :where(img, svg) { max-width: 100%; height: auto; }
  :where(.mermaid) { display: flex; justify-content: center; margin: 14px 0; }
  :where(.mermaid svg) { max-width: 100%; height: auto; }
`;

// Curated editorial card design system for HTML fragments (default light theme + optional .qqbot-dark).
const FRAGMENT_STYLES = `
  *, *::before, *::after { box-sizing: border-box; }
  :root {
    --canvas-bg: linear-gradient(160deg, #eef2f7 0%, #e5ecf4 100%);
    --card-bg: #ffffff;
    --card-border: rgba(15, 23, 42, 0.08);
    --card-shadow: 0 1px 2px rgba(15, 23, 42, 0.04), 0 14px 34px -10px rgba(15, 23, 42, 0.09);
    --surface: #f8fafc;
    --surface-border: #e2e8f0;
    --divider: #eef2f6;
    --ink: #0f172a;
    --ink-body: #334155;
    --ink-muted: #64748b;
    --accent: #2563eb;
    --accent-soft: #eff6ff;
    --accent-border: #bfdbfe;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: #eef2f7;
    color: var(--ink-body);
    font-family: ${FONT_SANS};
    font-size: 14.5px;
    line-height: 1.65;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
    word-break: break-word;
  }
  #qqbot-card-root {
    width: 100%;
    padding: 22px;
    background: var(--canvas-bg);
  }
  .qqbot-card {
    background: var(--card-bg);
    border: 1px solid var(--card-border);
    border-radius: 20px;
    padding: 26px 28px;
    box-shadow: var(--card-shadow);
    position: relative;
    overflow: hidden;
  }
  .qqbot-card::before {
    content: "";
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 4px;
    background: linear-gradient(90deg, #2563eb 0%, #4f46e5 55%, #06b6d4 100%);
  }
  .qqbot-card > :last-child { margin-bottom: 0; }

  /* Optional dark card opt-in when caller wraps fragment in .qqbot-dark */
  #qqbot-card-root:has(.qqbot-dark) {
    --canvas-bg: linear-gradient(160deg, #0b1120 0%, #111827 100%);
    --card-bg: #111827;
    --card-border: rgba(148, 163, 184, 0.16);
    --card-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    --surface: #1e293b;
    --surface-border: #334155;
    --divider: rgba(148, 163, 184, 0.14);
    --ink: #f8fafc;
    --ink-body: #cbd5e1;
    --ink-muted: #94a3b8;
    --accent: #60a5fa;
    --accent-soft: rgba(59, 130, 246, 0.14);
    --accent-border: rgba(96, 165, 250, 0.35);
    color: var(--ink-body);
  }

  /* Header & typography */
  .card-header {
    padding-bottom: 16px;
    margin-bottom: 18px;
    border-bottom: 1px solid var(--divider);
  }
  .card-header > :last-child { margin-bottom: 0; }
  .eyebrow, .kicker {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--accent);
    background: var(--accent-soft);
    border: 1px solid var(--accent-border);
    padding: 2px 9px;
    border-radius: 999px;
    margin: 0 0 10px;
  }
  h1, h2, h3, h4 {
    margin: 0 0 8px;
    color: var(--ink);
    font-weight: 700;
    letter-spacing: -0.018em;
    line-height: 1.32;
  }
  h1 { font-size: 22px; }
  h2 { font-size: 16px; margin-top: 20px; margin-bottom: 10px; }
  h3 { font-size: 14.5px; font-weight: 600; margin-top: 14px; margin-bottom: 6px; }
  h2:first-child, h3:first-child { margin-top: 0; }
  .subtitle, .lead {
    font-size: 13.5px;
    color: var(--ink-muted);
    line-height: 1.55;
    margin: 0 0 14px;
  }
  p { margin: 0 0 10px; color: var(--ink-body); }
  strong, b { color: var(--ink); font-weight: 600; }
  ul, ol { margin: 0 0 12px; padding-left: 20px; }
  li { margin: 5px 0; color: var(--ink-body); }
  li::marker { color: var(--accent); font-weight: 600; }
  hr { border: 0; border-top: 1px solid var(--divider); margin: 16px 0; }

  /* Multi-column grids & panels */
  .grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    margin: 14px 0;
  }
  .grid-3 {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
    margin: 14px 0;
  }
  .panel, .item-card {
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: 14px;
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .panel > :last-child, .item-card > :last-child { margin-bottom: 0; }
  .panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 2px;
  }
  .panel-title {
    font-size: 14.5px;
    font-weight: 700;
    color: var(--ink);
    line-height: 1.35;
    margin: 0;
  }
  .panel-meta, .muted {
    font-size: 12.5px;
    color: var(--ink-muted);
    line-height: 1.5;
  }
  .panel p { font-size: 13.5px; line-height: 1.58; margin: 0; }
  .panel ul { margin: 2px 0 0; padding-left: 17px; }
  .panel li { font-size: 13.2px; margin: 3px 0; }

  .accent-blue { border-top: 3px solid #3b82f6; }
  .accent-green { border-top: 3px solid #10b981; }
  .accent-amber { border-top: 3px solid #f59e0b; }
  .accent-purple { border-top: 3px solid #8b5cf6; }
  .accent-red { border-top: 3px solid #ef4444; }
  .accent-slate { border-top: 3px solid #64748b; }

  /* Pill tags / badges */
  .tag, .badge {
    display: inline-flex;
    align-items: center;
    white-space: nowrap;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1.45;
    background: #f1f5f9;
    color: #475569;
    border: 1px solid #e2e8f0;
  }
  .tag-blue, .badge-blue { background: #eff6ff; color: #1d4ed8; border-color: #bfdbfe; }
  .tag-green, .badge-green { background: #ecfdf5; color: #047857; border-color: #a7f3d0; }
  .tag-amber, .badge-amber { background: #fffbeb; color: #b45309; border-color: #fde68a; }
  .tag-red, .badge-red { background: #fef2f2; color: #b91c1c; border-color: #fecaca; }
  .tag-purple, .badge-purple { background: #f5f3ff; color: #6d28d9; border-color: #ddd6fe; }

  /* KPI row */
  .kpi-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
    gap: 10px;
    margin: 14px 0;
  }
  .kpi {
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: 12px;
    padding: 12px 14px;
  }
  .kpi-value {
    font-size: 21px;
    font-weight: 700;
    color: var(--ink);
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    line-height: 1.25;
  }
  .kpi-label {
    font-size: 12px;
    color: var(--ink-muted);
    margin-top: 3px;
  }

  /* Numbered steps / flow */
  .steps {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin: 14px 0;
  }
  .step {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: 12px;
    padding: 12px 14px;
  }
  .step-num {
    flex: 0 0 24px;
    height: 24px;
    border-radius: 999px;
    background: #2563eb;
    color: #ffffff;
    font-size: 12px;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-top: 1px;
  }
  .step-body { flex: 1; min-width: 0; }
  .step-body > :last-child { margin-bottom: 0; }

  /* Modern rounded table */
  table {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    margin: 14px 0;
    font-size: 13.2px;
    border: 1px solid var(--surface-border);
    border-radius: 12px;
    overflow: hidden;
    font-variant-numeric: tabular-nums;
  }
  th, td {
    padding: 9px 12px;
    text-align: left;
    vertical-align: top;
    border-bottom: 1px solid var(--divider);
  }
  th {
    background: var(--surface);
    font-size: 12.2px;
    font-weight: 600;
    color: var(--ink-muted);
    letter-spacing: 0.01em;
    border-bottom: 1px solid var(--surface-border);
  }
  tr:last-child td { border-bottom: none; }
  tbody tr:nth-child(even) td { background: rgba(248, 250, 252, 0.55); }
  #qqbot-card-root:has(.qqbot-dark) tbody tr:nth-child(even) td { background: rgba(30, 41, 59, 0.45); }

  /* Code & Pre */
  code {
    font-family: ${FONT_MONO};
    font-size: 0.87em;
    background: var(--surface);
    color: var(--ink);
    border: 1px solid var(--surface-border);
    padding: 1px 5px;
    border-radius: 6px;
  }
  pre {
    margin: 12px 0;
    padding: 14px 16px;
    background: #0f172a;
    color: #e2e8f0;
    border: 1px solid rgba(148, 163, 184, 0.16);
    border-radius: 12px;
    overflow-x: hidden;
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 12.5px;
    line-height: 1.55;
  }
  pre code { background: transparent; border: none; padding: 0; color: inherit; font-size: inherit; }

  /* Callout / verdict */
  blockquote, .callout, .takeaway {
    margin: 16px 0 0;
    padding: 13px 16px;
    border: 1px solid #dbeafe;
    border-left: 4px solid #2563eb;
    background: linear-gradient(135deg, #eff6ff 0%, #f8fafc 100%);
    border-radius: 12px;
    color: #1e3a8a;
    font-size: 13.5px;
    line-height: 1.6;
  }
  blockquote p, .callout p, .takeaway p { color: inherit; margin: 0; }
  blockquote strong, .callout strong, .takeaway strong { color: #0f172a; }
  .callout-green {
    border-color: #a7f3d0;
    border-left-color: #10b981;
    background: linear-gradient(135deg, #ecfdf5 0%, #f8fafc 100%);
    color: #065f46;
  }
  .callout-amber {
    border-color: #fde68a;
    border-left-color: #f59e0b;
    background: linear-gradient(135deg, #fffbeb 0%, #f8fafc 100%);
    color: #92400e;
  }
  #qqbot-card-root:has(.qqbot-dark) blockquote,
  #qqbot-card-root:has(.qqbot-dark) .callout,
  #qqbot-card-root:has(.qqbot-dark) .takeaway {
    border-color: rgba(96, 165, 250, 0.3);
    border-left-color: #60a5fa;
    background: rgba(30, 58, 138, 0.24);
    color: #dbeafe;
  }
  #qqbot-card-root:has(.qqbot-dark) .callout strong { color: #ffffff; }

  /* Mermaid framed box */
  .mermaid {
    display: flex;
    justify-content: center;
    align-items: center;
    margin: 14px 0;
    padding: 16px 14px;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: 14px;
    overflow: hidden;
  }
  .mermaid svg { max-width: 100%; height: auto; display: block; }

  /* Footer */
  .card-footer {
    margin-top: 18px;
    padding-top: 12px;
    border-top: 1px solid var(--divider);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    font-size: 11.8px;
    color: var(--ink-muted);
  }
  img, svg { max-width: 100%; height: auto; }
`;

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function readStdin(maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    process.stdin.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('input_too_large'));
        process.stdin.destroy();
        return;
      }
      chunks.push(chunk);
    });
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', reject);
  });
}

function buildInlineKatexCss() {
  let css = fs.readFileSync(KATEX_CSS, 'utf8');
  // Strip legacy .woff and .ttf fallbacks, then inline .woff2 font files as data URLs so offline rendering uses real KaTeX glyphs.
  css = css.replace(/,\s*url\(fonts\/[^)]+\.(?:woff|ttf)\)[^,;}\n]*/g, '');
  css = css.replace(/url\(fonts\/([^)]+\.woff2)\)/g, (match, filename) => {
    const full = path.join(KATEX_DIR, 'fonts', filename);
    if (!fs.existsSync(full)) return match;
    const b64 = fs.readFileSync(full).toString('base64');
    return `url(data:font/woff2;base64,${b64})`;
  });
  return css;
}

function buildDocument(rawHtml) {
  const trimmed = rawHtml.trim();
  const isFullDoc = /^<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed);
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:;">`;
  if (isFullDoc) {
    // Only inject strict CSP + zero-specificity font/layout safety reset so full documents keep full visual control.
    const inject = `${csp}<style>${FULL_DOC_RESET}</style>`;
    if (/<head[\s>]/i.test(trimmed)) {
      return trimmed.replace(/<head([\s>])/i, `<head$1${inject}`);
    }
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">${inject}</head><body>${trimmed}</body></html>`;
  }
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  ${csp}
  <style>${FRAGMENT_STYLES}</style>
</head>
<body>
  <div id="qqbot-card-root">
    <div class="qqbot-card">${trimmed}</div>
  </div>
</body>
</html>`;
}

async function main() {
  const raw = await readStdin(MAX_INPUT_BYTES);
  const req = JSON.parse(raw);
  const html = typeof req?.html === 'string' ? req.html : '';
  if (!html.trim() || html.length > MAX_HTML_CHARS) {
    throw new Error('invalid_html');
  }
  const width = clampInt(req.width, 480, 900, 720);
  const maxHeight = clampInt(req.maxHeight, 320, 2800, 2400);
  const deviceScaleFactor = clampInt(req.deviceScaleFactor, 1, 2, 2);

  const needsMermaid = /class=["'][^"']*\bmermaid\b/i.test(html);
  const needsKatex = /class=["'][^"']*\bkatex\b|\$\$|\\\(|\\\[/i.test(html);
  const doc = buildDocument(html);

  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-software-rasterizer',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-default-apps',
      '--disable-translate',
      '--no-first-run',
      '--mute-audio',
      '--disable-breakpad',
      '--disable-crash-reporter',
      '--js-flags=--max-old-space-size=256',
    ],
  });

  try {
    const context = await browser.newContext({
      viewport: { width, height: 120 },
      deviceScaleFactor,
      offline: true,
      javaScriptEnabled: true,
    });
    const page = await context.newPage();
    page.on('dialog', dialog => { void dialog.dismiss().catch(() => {}); });
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url === 'about:blank' || url.startsWith('data:image/') || url.startsWith('data:font/')) {
        return route.continue();
      }
      return route.abort('blockedbyclient');
    });

    await page.setContent(doc, { waitUntil: 'load', timeout: 6000 });

    if (needsMermaid) {
      await page.addScriptTag({ path: MERMAID_JS });
      await page.evaluate(async fontSans => {
        if (!globalThis.mermaid) return;

        // Detect effective surface brightness around .mermaid so dark cards get a harmonious dark diagram palette.
        const parseRgb = bg => {
          const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)/i.exec(bg || '');
          if (!m) return null;
          const a = m[4] === undefined ? 1 : Number(m[4]);
          if (a < 0.15) return null;
          return [Number(m[1]), Number(m[2]), Number(m[3])];
        };
        const detectDark = el => {
          let cur = el;
          while (cur && cur.nodeType === 1) {
            const rgb = parseRgb(getComputedStyle(cur).backgroundColor);
            if (rgb) {
              const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
              return lum < 128;
            }
            cur = cur.parentElement;
          }
          return false;
        };

        const firstMermaid = document.querySelector('.mermaid');
        const isDark = detectDark(firstMermaid || document.body);

        const themeVariables = isDark
          ? {
              darkMode: true,
              background: 'transparent',
              fontFamily: fontSans,
              fontSize: '13.5px',
              primaryColor: '#1e293b',
              primaryTextColor: '#f1f5f9',
              primaryBorderColor: '#60a5fa',
              secondaryColor: '#172554',
              secondaryTextColor: '#e2e8f0',
              secondaryBorderColor: '#3b82f6',
              tertiaryColor: '#0f172a',
              tertiaryTextColor: '#cbd5e1',
              tertiaryBorderColor: '#475569',
              lineColor: '#94a3b8',
              textColor: '#e2e8f0',
              mainBkg: '#1e293b',
              nodeBorder: '#60a5fa',
              clusterBkg: '#0f172a',
              clusterBorder: '#334155',
              edgeLabelBackground: '#0f172a',
              actorBkg: '#1e293b',
              actorBorder: '#60a5fa',
              actorTextColor: '#f1f5f9',
              signalColor: '#94a3b8',
              signalTextColor: '#e2e8f0',
            }
          : {
              darkMode: false,
              background: 'transparent',
              fontFamily: fontSans,
              fontSize: '13.5px',
              primaryColor: '#ffffff',
              primaryTextColor: '#0f172a',
              primaryBorderColor: '#3b82f6',
              secondaryColor: '#eff6ff',
              secondaryTextColor: '#1e3a8a',
              secondaryBorderColor: '#93c5fd',
              tertiaryColor: '#f8fafc',
              tertiaryTextColor: '#334155',
              tertiaryBorderColor: '#cbd5e1',
              lineColor: '#64748b',
              textColor: '#1e293b',
              mainBkg: '#ffffff',
              nodeBorder: '#3b82f6',
              clusterBkg: '#f8fafc',
              clusterBorder: '#cbd5e1',
              edgeLabelBackground: '#ffffff',
              actorBkg: '#ffffff',
              actorBorder: '#3b82f6',
              actorTextColor: '#0f172a',
              signalColor: '#64748b',
              signalTextColor: '#0f172a',
            };

        const themeCSS = isDark
          ? `
            .edgeLabel, .edgeLabel span, .edgeLabel p, .edgeLabel foreignObject div {
              color: #e2e8f0 !important;
              fill: #e2e8f0 !important;
              background-color: #1e293b !important;
              font-size: 12.5px !important;
              font-weight: 600 !important;
            }
            .labelBkg {
              background-color: #1e293b !important;
              border-radius: 6px;
            }
            .edgeLabel rect {
              fill: #1e293b !important;
              opacity: 1 !important;
              rx: 6;
              ry: 6;
            }
            .node rect, .node polygon, .node circle, .node path {
              stroke-width: 1.5px !important;
            }
            .flowchart-link {
              stroke-width: 1.6px !important;
            }
          `
          : `
            .edgeLabel, .edgeLabel span, .edgeLabel p, .edgeLabel foreignObject div {
              color: #334155 !important;
              fill: #334155 !important;
              background-color: #eef2ff !important;
              font-size: 12.5px !important;
              font-weight: 600 !important;
            }
            .labelBkg {
              background-color: #eef2ff !important;
              border-radius: 6px;
            }
            .edgeLabel rect {
              fill: #eef2ff !important;
              opacity: 1 !important;
              rx: 6;
              ry: 6;
            }
            .node rect, .node polygon, .node circle, .node path {
              stroke-width: 1.5px !important;
            }
            .flowchart-link {
              stroke-width: 1.6px !important;
            }
          `;

        globalThis.mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'base',
          themeCSS,
          flowchart: {
            curve: 'basis',
            nodeSpacing: 36,
            rankSpacing: 46,
            padding: 15,
            htmlLabels: true,
          },
          themeVariables,
        });
        await globalThis.mermaid.run({ querySelector: '.mermaid' });

        // Refine Mermaid node corner radii without altering foreignObject layout widths.
        for (const rect of document.querySelectorAll('.mermaid svg .node rect, .mermaid svg .cluster rect')) {
          if (!rect.getAttribute('rx')) {
            rect.setAttribute('rx', '10');
            rect.setAttribute('ry', '10');
          }
        }
      }, FONT_SANS);
    }

    if (needsKatex) {
      await page.addStyleTag({ content: buildInlineKatexCss() });
      await page.addScriptTag({ path: KATEX_JS });
      await page.addScriptTag({ path: KATEX_AUTO_RENDER_JS });
      await page.evaluate(() => {
        if (typeof globalThis.renderMathInElement === 'function') {
          globalThis.renderMathInElement(document.body, {
            delimiters: [
              { left: '$$', right: '$$', display: true },
              { left: '\\[', right: '\\]', display: true },
              { left: '\\(', right: '\\)', display: false },
            ],
            throwOnError: false,
          });
        }
      });
    }

    await page.evaluate(async () => {
      await document.fonts?.ready;
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    });

    const measured = await page.evaluate(() => {
      const root = document.getElementById('qqbot-card-root');
      if (root) {
        return Math.max(root.getBoundingClientRect().height, root.scrollHeight);
      }
      const rect = document.body.getBoundingClientRect();
      return Math.max(rect.height, document.body.scrollHeight, document.documentElement.scrollHeight);
    });
    const finalHeight = clampInt(Math.ceil(measured), 120, maxHeight, 600);
    await page.setViewportSize({ width, height: finalHeight });

    const png = await page.screenshot({
      type: 'png',
      clip: { x: 0, y: 0, width, height: finalHeight },
    });
    process.stdout.write(png);
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  process.stderr.write(`render_error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
