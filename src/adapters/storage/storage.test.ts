import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileStoreFromEnv, localDiskStore, type FileStore } from ".";

const text = async (s: ReadableStream<Uint8Array> | null) => (s ? new TextDecoder().decode(await new Response(s).arrayBuffer()) : null);
const bytes = (t: string) => new TextEncoder().encode(t);

describe("local disk file store", () => {
  let dir: string;
  let store: FileStore;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "balance-files-"));
    store = localDiskStore(dir);
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("stores and reads back files, including streamed ones", async () => {
    await store.put("receipts/b1/e1/r1.jpg", bytes("photo"), { contentType: "image/jpeg" });
    expect(await text(await store.get("receipts/b1/e1/r1.jpg"))).toBe("photo");
    await store.put("packages/b1/p.zip", new Response("zip bytes").body!, { contentType: "application/zip", overwrite: true });
    expect(await text(await store.get("packages/b1/p.zip"))).toBe("zip bytes");
  });

  it("returns null for a missing file", async () => {
    expect(await store.get("receipts/nope.jpg")).toBeNull();
  });

  it("refuses to overwrite unless asked", async () => {
    await store.put("a/b.txt", bytes("one"), { contentType: "text/plain" });
    await expect(store.put("a/b.txt", bytes("two"), { contentType: "text/plain" })).rejects.toThrow();
    await store.put("a/b.txt", bytes("two"), { contentType: "text/plain", overwrite: true });
    expect(await text(await store.get("a/b.txt"))).toBe("two");
  });

  it("removes a file and a whole prefix", async () => {
    await store.put("receipts/b1/x.jpg", bytes("x"), { contentType: "image/jpeg" });
    await store.put("receipts/b1/e/y.jpg", bytes("y"), { contentType: "image/jpeg" });
    await store.put("receipts/b2/z.jpg", bytes("z"), { contentType: "image/jpeg" });
    await store.remove("receipts/b1/x.jpg");
    expect(await store.get("receipts/b1/x.jpg")).toBeNull();
    await store.removePrefix("receipts/b1/");
    expect(await store.get("receipts/b1/e/y.jpg")).toBeNull();
    expect(await text(await store.get("receipts/b2/z.jpg"))).toBe("z");
    await store.removePrefix("receipts/missing/");
  });

  it("never reads or writes outside its folder", async () => {
    await expect(store.get("../etc/passwd")).rejects.toThrow("Bad file path");
    await expect(store.put("../../x", bytes("x"), { contentType: "text/plain" })).rejects.toThrow("Bad file path");
    await expect(store.removePrefix("../")).rejects.toThrow("Bad file path");
  });
});

describe("picking a store", () => {
  it("prefers Vercel Blob, then a folder, else none", () => {
    expect(fileStoreFromEnv({ BLOB_READ_WRITE_TOKEN: "t", FILE_STORAGE_DIR: "/data" })?.kind).toBe("vercel-blob");
    expect(fileStoreFromEnv({ FILE_STORAGE_DIR: "/data/files" })?.kind).toBe("local-disk");
    expect(fileStoreFromEnv({})).toBeNull();
  });
});
