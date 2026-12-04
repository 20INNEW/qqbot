/**
 * PDF text for the group Worker's read_document (#880): pdf.js 6.3.289, the bot's pinned version, text only.
 * Same options and join rule as the bot's src/document-worker.mjs; test/group-agent-documents.ts runs both on the
 * same fixtures. pdf.js is passed in: the Worker loads it lazily (pdf-runtime.ts), Node tests load it directly.
 * Only the bytes given are parsed: no URL, font, script or external resource is fetched. CMaps come from `cmap`.
 */
import { DOCUMENT_LIMITS, PDF_ERRORS } from "../documents-shared.js";

interface TextItem { str?: string; hasEOL?: boolean }
interface PdfPage { getTextContent(): Promise<{ items: TextItem[] }>; cleanup(): void }
interface PdfDocument { numPages: number; getPage(n: number): Promise<PdfPage> }
export interface PdfJs {
  getDocument(src: Record<string, unknown>): { promise: Promise<PdfDocument>; destroy(): Promise<void> };
}

// CJK has no inter-word spaces: never insert one between two CJK characters when joining items.
const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\u3000-\\u303f\\uff00-\\uffef";
const cjkGap = new RegExp(`([${CJK}]) (?=[${CJK}])`, "gu");

/**
 * Pages of text, or an Error whose message is one of PDF_ERRORS' sentences.
 * `cmap` returns a bundled .bcmap by file name; standard font data is not bundled (text extraction does not need it).
 */
export async function extractPdfPages(bytes: Uint8Array, pdfjs: PdfJs, cmap: (name: string) => Uint8Array | undefined,
  limits: { pages: number; textChars: number } = DOCUMENT_LIMITS): Promise<string[]> {
  class BundledData {
    async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
      const data = kind === "cMapUrl" ? cmap(filename) : undefined;
      if (!data) throw new Error("not bundled");
      return data;
    }
  }
  // The copy: pdf.js transfers the buffer to its worker side.
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, disableFontFace: true,
    useWorkerFetch: false, verbosity: 0, cMapUrl: "bundled/", cMapPacked: true, standardFontDataUrl: "bundled/", BinaryDataFactory: BundledData,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false, useWasm: false });
  try {
    const doc = await task.promise;
    if (doc.numPages > limits.pages) throw new Error("PAGE_LIMIT");
    const pages: string[] = [];
    let total = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const text = content.items.map(i => "str" in i ? `${i.str}${i.hasEOL ? "\n" : " "}` : "").join("").replace(cjkGap, "$1").trim();
      total += text.length;
      if (total > limits.textChars) throw new Error("TEXT_LIMIT");
      pages.push(text);
      page.cleanup();
    }
    return pages;
  } catch (error) {
    const e = error as { name?: string; message?: string };
    const code = e?.name === "PasswordException" ? "PASSWORD" : e?.message === "PAGE_LIMIT" || e?.message === "TEXT_LIMIT" ? e.message : "CORRUPT";
    throw new Error(PDF_ERRORS[code]);
  } finally {
    await task.destroy().catch(() => undefined);
  }
}
