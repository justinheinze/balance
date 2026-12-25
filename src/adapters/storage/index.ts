// Where private files live: receipt photos and year-end packages.
//
// Two stores, picked by environment:
//   BLOB_READ_WRITE_TOKEN  a private Vercel Blob store (the hosted setup)
//   FILE_STORAGE_DIR       a folder on the server's own disk (Docker, or any
//                          single machine you run two pans on)
// With neither set there's no store, and everything works except files.
//
// Nothing here is ever served directly: the app streams a file only after the
// database (with RLS) says the member may see it.

import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { del, get, list, put } from "@vercel/blob";

export interface FileStore {
  readonly kind: "vercel-blob" | "local-disk";
  /** Stores a file. Without `overwrite`, an existing file at the path is an error. */
  put(pathname: string, body: Uint8Array | ReadableStream<Uint8Array>, opts: { contentType: string; overwrite?: boolean; large?: boolean }): Promise<void>;
  /** The file's bytes as a stream, or null when there's no such file. */
  get(pathname: string): Promise<ReadableStream<Uint8Array> | null>;
  remove(pathname: string): Promise<void>;
  /** Deletes every file whose path starts with `prefix`. */
  removePrefix(prefix: string): Promise<void>;
}

export const vercelBlobStore: FileStore = {
  kind: "vercel-blob",
  async put(pathname, body, { contentType, overwrite, large }) {
    await put(pathname, body instanceof Uint8Array ? Buffer.from(body) : body, {
      access: "private", contentType, addRandomSuffix: false, ...(overwrite ? { allowOverwrite: true } : {}), ...(large ? { multipart: true } : {}),
    });
  },
  async get(pathname) {
    const blob = await get(pathname, { access: "private" });
    return blob && "stream" in blob && blob.stream ? blob.stream : null;
  },
  async remove(pathname) {
    await del(pathname);
  },
  async removePrefix(prefix) {
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, cursor, limit: 1000 });
      if (page.blobs.length) await del(page.blobs.map((b) => b.url));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  },
};

/** Files under `root` on this machine's disk, at the same paths the blob store uses. */
export function localDiskStore(root: string): FileStore {
  const base = path.resolve(root);
  // Paths come from the app, never from a request, but refuse anything that
  // could step outside the folder all the same.
  const resolve = (pathname: string) => {
    const full = path.resolve(base, pathname);
    if (!pathname || pathname.includes("\0") || !full.startsWith(base + path.sep)) throw new Error("Bad file path");
    return full;
  };
  const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";

  return {
    kind: "local-disk",
    async put(pathname, body, { overwrite }) {
      const full = resolve(pathname);
      await mkdir(path.dirname(full), { recursive: true });
      if (!overwrite) {
        const exists = await stat(full).then(() => true, (e) => (missing(e) ? false : Promise.reject(e)));
        if (exists) throw new Error("A file already exists at that path");
      }
      // Write beside it, then rename, so a reader never sees half a file.
      const tmp = `${full}.${randomUUID()}.part`;
      try {
        if (body instanceof Uint8Array) await writeFile(tmp, body);
        else await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream<Uint8Array>), createWriteStream(tmp));
        await rename(tmp, full);
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
    },
    async get(pathname) {
      const full = resolve(pathname);
      try {
        if (!(await stat(full)).isFile()) return null;
      } catch (e) {
        if (missing(e)) return null;
        throw e;
      }
      return Readable.toWeb(createReadStream(full)) as ReadableStream<Uint8Array>;
    },
    async remove(pathname) {
      await rm(resolve(pathname), { force: true });
    },
    async removePrefix(prefix) {
      // Prefixes are folders here ("receipts/<business>/"); a partial name
      // deletes the matching entries in its folder.
      const full = path.resolve(base, prefix);
      if (!full.startsWith(base + path.sep)) throw new Error("Bad file path");
      if (prefix.endsWith("/")) return rm(full, { recursive: true, force: true });
      const dir = path.dirname(full);
      const start = path.basename(full);
      const names = await readdir(dir).catch((e) => (missing(e) ? [] : Promise.reject(e)));
      await Promise.all(names.filter((n) => n.startsWith(start)).map((n) => rm(path.join(dir, n), { recursive: true, force: true })));
    },
  };
}

/** The store this copy of two pans is set up with, or null when it has none. */
export function fileStoreFromEnv(env: Record<string, string | undefined> = process.env): FileStore | null {
  if (env.BLOB_READ_WRITE_TOKEN) return vercelBlobStore;
  if (env.FILE_STORAGE_DIR?.trim()) return localDiskStore(env.FILE_STORAGE_DIR.trim());
  return null;
}
