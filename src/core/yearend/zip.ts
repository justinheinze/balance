// A zip written as a stream, one file at a time, so a year of receipts never
// has to sit in memory at once. Text files are compressed; receipts (already
// compressed images and PDFs) are stored as they are.

import { Zip, ZipDeflate, ZipPassThrough } from "fflate";

export interface ZipEntry {
  path: string;
  data: Uint8Array;
  /** Store without compressing (for images and PDFs from outside). */
  store?: boolean;
}

/** Streams the entries as one zip. Pulls the next entry only when the reader wants more. */
export function zipStream(entries: AsyncIterable<ZipEntry>, mtime: Date): ReadableStream<Uint8Array> {
  const it = entries[Symbol.asyncIterator]();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let failed = false;
  const zip = new Zip((err, chunk, final) => {
    if (err) {
      failed = true;
      controller.error(err);
      return;
    }
    if (chunk.length) controller.enqueue(chunk);
    if (final) controller.close();
  });
  return new ReadableStream<Uint8Array>({
    start(c) { controller = c; },
    async pull() {
      if (failed) return;
      try {
        const next = await it.next();
        if (next.done) {
          zip.end();
          return;
        }
        const e = next.value;
        const file = e.store ? new ZipPassThrough(e.path) : new ZipDeflate(e.path, { level: 6 });
        file.mtime = mtime;
        zip.add(file);
        file.push(e.data, true);
      } catch (err) {
        failed = true;
        zip.terminate();
        controller.error(err);
      }
    },
    async cancel() {
      zip.terminate();
      await it.return?.();
    },
  });
}

/** Reads a whole stream, for tests and small files. */
export async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
