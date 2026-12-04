// Module shapes the group Worker bundles for PDF text (pdf-runtime.ts, pdf-cmaps.ts).
// .bcmap files are Data modules (group-agent/wrangler.jsonc rules): their default export is the file's bytes.
declare module "*.bcmap" {
  const data: ArrayBuffer;
  export default data;
}
// pdf.js ships no types for its worker entry; only its presence on globalThis.pdfjsWorker matters.
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: unknown;
}
