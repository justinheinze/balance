// Reads receipt text on Balance's own servers. Nothing here calls out:
// photos go through Tesseract (an open source OCR engine compiled to
// WebAssembly, with its English language data shipped in the package), and
// PDFs are read from their text layer.
//
// HEIC photos aren't supported by the OCR engine; the caller says so.

import os from "node:os";
import type { TextReader } from "@/core/assist";

type Worker = import("tesseract.js").Worker;
let worker: Promise<Worker> | undefined;

async function ocrWorker(): Promise<Worker> {
  worker ??= (async () => {
    const [{ createWorker }, eng] = await Promise.all([import("tesseract.js"), import("@tesseract.js-data/eng")]);
    const langPath = eng.default.langPath;
    // 1 = the LSTM engine. The language data is read from the package, and its unpacked copy is cached in /tmp.
    return createWorker("eng", 1, { langPath, gzip: true, cachePath: os.tmpdir() });
  })().catch((e) => {
    worker = undefined;
    throw e;
  });
  return worker;
}

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

export function receiptTextReader(): TextReader {
  return {
    types: [...IMAGE_TYPES, "application/pdf"],
    async read({ data, contentType }) {
      if (contentType === "application/pdf") {
        const { extractText, getDocumentProxy } = await import("unpdf");
        const pdf = await getDocumentProxy(new Uint8Array(data));
        const { text } = await extractText(pdf, { mergePages: true });
        return { text: String(text), confidence: null };
      }
      if (!(IMAGE_TYPES as readonly string[]).includes(contentType)) throw new Error(`Can't read ${contentType}`);
      const w = await ocrWorker();
      const { data: out } = await w.recognize(data);
      return { text: out.text, confidence: Math.max(0, Math.min(1, out.confidence / 100)) };
    },
  };
}
