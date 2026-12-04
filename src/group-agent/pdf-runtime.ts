/**
 * pdf.js inside the group Worker (#880). Loaded with dynamic imports on the first PDF read, so a turn without a PDF
 * never evaluates pdf.js or the CMaps. pdf.js runs its "fake worker" in this isolate: workerd has no Worker threads,
 * and `globalThis.pdfjsWorker` is how pdf.js finds the worker code without fetching a URL.
 * Checked in local workerd (wrangler dev) on 2026-10-19: Latin, multi-page, UniGB-UCS2-H Chinese and encrypted PDFs.
 */
import { extractPdfPages, type PdfJs } from "./pdf-text.js";

let loaded: Promise<(bytes: Uint8Array) => Promise<string[]>> | undefined;

export function workerPdfParser(): Promise<(bytes: Uint8Array) => Promise<string[]>> {
  loaded ??= (async () => {
    const [worker, pdfjs] = await Promise.all([
      import("pdfjs-dist/legacy/build/pdf.worker.mjs"),
      import("pdfjs-dist/legacy/build/pdf.mjs"),
    ]);
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    let cmap: (name: string) => Uint8Array | undefined;
    try {
      const [{ readFileSync, existsSync }, pathMod, { createRequire }] = await Promise.all([
        import("node:fs"),
        import("node:path"),
        import("node:module"),
      ]);
      const req = createRequire(import.meta.url);
      const cmapDir = pathMod.join(pathMod.dirname(req.resolve("pdfjs-dist/package.json")), "cmaps");
      if (!existsSync(cmapDir)) throw new Error("no disk cmaps");
      cmap = (name: string) => {
        const safe = pathMod.basename(name);
        if (!safe || safe !== name) return undefined;
        const target = pathMod.join(cmapDir, safe);
        try { return new Uint8Array(readFileSync(target)); } catch { return undefined; }
      };
    } catch {
      const { CMAPS } = await import("./pdf-cmaps.js");
      cmap = (name: string) => Object.hasOwn(CMAPS, name) ? new Uint8Array(CMAPS[name]) : undefined;
    }
    return (bytes: Uint8Array) => extractPdfPages(bytes, pdfjs as unknown as PdfJs, cmap);
  })();
  loaded.catch(() => { loaded = undefined; });
  return loaded;
}
