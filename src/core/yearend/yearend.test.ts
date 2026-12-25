import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { Ledger, manualConnection, type Actor } from "@/core/ledger";
import { manualAdapter } from "@/adapters/manual";
import { app, closePools, hasDb, newBusiness, owner } from "../../../tests/helpers/db";
import { buildPackage, hashToken, listPackages, requestPackage, retryPackage, sharePackage, unsharePackage, type PackageStorage } from "./build";
import { safeName } from "./package";
import { decimal, tableCsv } from "./table";
import { tablePdf } from "./pdf";
import { readAll, zipStream } from "./zip";

const opts = { salesTax: true, practitioners: true, deposits: true };

function memoryStorage(initial: Record<string, Uint8Array> = {}) {
  const files = new Map(Object.entries(initial));
  const storage: PackageStorage = {
    async read(p) { return files.get(p) ?? null; },
    async write(p, body) { files.set(p, await readAll(body)); },
    async remove(p) { files.delete(p); },
  };
  return { files, storage };
}

describe("package pieces", () => {
  it("writes amounts as plain decimals and guards formulas in CSV", () => {
    expect(decimal(-123450, "USD")).toBe("-1234.50");
    expect(decimal(5, "USD")).toBe("0.05");
    const csv = tableCsv({ file: "x", title: "T", subtitle: "S", notes: [], sections: [{ columns: [{ label: "A" }, { label: "B", num: true }], rows: [["=SUM(1)", { minor: 1999 }], ["a, b", null]] }] }, "USD");
    expect(csv).toContain("'=SUM(1),19.99");
    expect(csv).toContain('"a, b",');
  });
  it("draws a PDF, including characters the standard fonts lack", async () => {
    const pdf = await tablePdf({
      file: "x", title: "Profit and loss", subtitle: "Jan–Dec 2026 ✓", notes: ["A note"],
      sections: [{ heading: "Income", columns: [{ label: "Category" }, { label: "Amount", num: true }], rows: Array.from({ length: 80 }, (_, i) => [`Row ${i}`, { minor: i * 100 }]), total: ["Total", { minor: 316000 }] }],
    }, { business: "Willow (fake)", currency: "USD", generated: "2027-01-05T12:00:00.000Z" });
    expect(strFromU8(pdf.slice(0, 5))).toBe("%PDF-");
    expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThan(1); // 80 rows run onto more pages
  });
  it("makes safe file names", () => {
    expect(safeName('Lotion: "Supply"/Co')).toBe("Lotion Supply Co");
    expect(safeName("   ")).toBe("untitled");
  });
  it("streams a zip", async () => {
    async function* files() { yield { path: "a.txt", data: new TextEncoder().encode("hello") }; yield { path: "b/c.bin", data: new Uint8Array([1, 2, 3]), store: true }; }
    const out = unzipSync(await readAll(zipStream(files(), new Date("2027-01-05T00:00:00Z"))));
    expect(strFromU8(out["a.txt"]!)).toBe("hello");
    expect([...out["b/c.bin"]!]).toEqual([1, 2, 3]);
  });
});

describe.skipIf(!hasDb)("year-end package", () => {
  afterAll(closePools);

  async function member(businessId: string, role: "bookkeeper" | "accountant"): Promise<Actor> {
    const id = randomUUID();
    await owner().query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, `${role}-${id}@example.test`]);
    await owner().query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, $3)", [businessId, id, role]);
    return { userId: id, businessId };
  }

  async function seeded() {
    const biz = await newBusiness();
    const b = biz.businessId;
    const actor = { userId: biz.ownerUserId, businessId: b };
    const ledger = new Ledger(app());
    const conn = manualConnection(b);
    const supplies = (await owner().query("SELECT id FROM categories WHERE business_id = $1 AND template_key = 'exp_supplies'", [b])).rows[0].id;
    const expenseId = randomUUID();
    const inputs = [];
    for (const body of [
      { entryType: "payment", entryId: randomUUID(), occurredAt: "2026-03-10T10:00:00-06:00", lines: [{ kind: "service", amountMinor: 9000 }], tenders: [{ tender: "card", amountMinor: 9000 }] },
      { entryType: "expense", entryId: expenseId, incurredOn: "2026-03-12", vendor: { name: "Lotion Supply Co (fake)" }, lines: [{ categoryId: supplies, amountMinor: 4250 }] },
      { entryType: "expense", entryId: randomUUID(), incurredOn: "2025-12-30", lines: [{ categoryId: supplies, amountMinor: 1000 }] },
    ]) inputs.push(...(await manualAdapter.handleWebhook!({ headers: {}, body, authenticatedUserId: actor.userId }, conn)));
    expect((await ledger.ingest(actor, manualAdapter, conn, inputs)).failed).toEqual([]);
    const exp = (await owner().query("SELECT id FROM expenses WHERE business_id = $1 AND external_id = $2", [b, expenseId])).rows[0].id;
    const blob = `receipts/${b}/${exp}/r1.jpg`;
    await owner().query(
      "INSERT INTO receipts (business_id, expense_id, blob_pathname, content_type, byte_size, sha256) VALUES ($1, $2, $3, 'image/jpeg', 4, $4)",
      [b, exp, blob, Buffer.alloc(32)],
    );
    return { b, actor, ledger, blob };
  }

  it("builds a zip with reports, questions, exports and the year's receipts", async () => {
    const { b, actor, ledger, blob } = await seeded();
    const { files, storage } = memoryStorage({ [blob]: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) });
    const id = await requestPackage(ledger, actor, 2026);
    expect(await requestPackage(ledger, actor, 2026)).toBe(id); // already queued
    const built = await buildPackage(ledger, actor, id, storage, opts);
    expect(built).toBe("ready");
    expect(await buildPackage(ledger, actor, id, storage, opts)).toBe("skipped");

    const zip = unzipSync(files.get(`packages/${b}/${id}.zip`)!);
    const names = Object.keys(zip);
    expect(names).toContain("README.txt");
    expect(names).toContain("reports/01 Profit and loss.pdf");
    expect(names).toContain("reports/01 Profit and loss.csv");
    expect(names).toContain("Questions for the preparer.pdf");
    expect(names).toContain("data/expenses.csv");
    expect(names.filter((n) => n.startsWith("receipts/"))).toEqual([expect.stringMatching(/^receipts\/2026-03\/2026-03-12 Lotion Supply Co \(fake\) 42\.50 [0-9a-f]{8}\.jpg$/)]);
    expect(strFromU8(zip["reports/01 Profit and loss.csv"]!)).toContain("Net profit,47.50");
    // The books at year end come last, and they balance.
    const csv = (ending: string) => strFromU8(zip[names.find((n) => n.endsWith(ending))!]!);
    const figure = (text: string, label: string) => text.split(/\r?\n/).filter((l) => l.startsWith(`${label},`)).map((l) => l.split(",")[1]);
    const sheet = csv(" Balance sheet.csv");
    expect(figure(sheet, "Liabilities and equity")).toEqual([figure(sheet, "Total assets")[0]]);
    expect(sheet).toContain("No opening balances have been entered");
    const totals = csv(" Trial balance.csv").split(/\r?\n/).find((l) => l.startsWith("Total,"))!.split(",");
    expect(totals[2]).toBe(totals[3]);
    expect(Number(totals[2])).toBeGreaterThan(0);
    expect(names.some((n) => n.includes("Journal entries posted by hand"))).toBe(false);

    const [row] = await listPackages(ledger, actor);
    expect(row).toMatchObject({ id, status: "ready", receiptCount: 1 });
    expect(row!.byteSize).toBe(files.get(`packages/${b}/${id}.zip`)!.length);
  });

  it("notes receipts storage couldn't read, and replaces the older package", async () => {
    const { b, actor, ledger } = await seeded();
    const { files, storage } = memoryStorage();
    const first = await requestPackage(ledger, actor, 2026);
    await buildPackage(ledger, actor, first, storage, opts);
    const second = await requestPackage(ledger, actor, 2026);
    expect(second).not.toBe(first);
    expect(await buildPackage(ledger, actor, second, storage, opts)).toBe("ready");
    expect(Object.keys(unzipSync(files.get(`packages/${b}/${second}.zip`)!))).toContain("receipts/MISSING.txt");
    expect(files.has(`packages/${b}/${first}.zip`)).toBe(false);
    expect((await listPackages(ledger, actor)).map((p) => p.id)).toEqual([second]);
  });

  it("records a failure, and can be tried again", async () => {
    const { actor, ledger } = await seeded();
    const broken: PackageStorage = { read: async () => null, write: async () => { throw new Error("Storage is unavailable"); }, remove: async () => {} };
    const id = await requestPackage(ledger, actor, 2026);
    expect(await buildPackage(ledger, actor, id, broken, opts)).toBe("failed");
    expect((await listPackages(ledger, actor))[0]).toMatchObject({ status: "failed", error: "Storage is unavailable" });
    expect(await retryPackage(ledger, actor, id)).toBe(true);
    expect(await buildPackage(ledger, actor, id, memoryStorage().storage, opts)).toBe("ready");
  });

  it("is for owners and accountants only", async () => {
    const { b, actor, ledger } = await seeded();
    const id = await requestPackage(ledger, actor, 2026);
    const bookkeeper = await member(b, "bookkeeper");
    await expect(requestPackage(ledger, bookkeeper, 2026)).rejects.toThrow();
    expect(await listPackages(ledger, bookkeeper)).toEqual([]);
    const accountant = await member(b, "accountant");
    expect((await listPackages(ledger, accountant)).map((p) => p.id)).toEqual([id]);
    expect(await requestPackage(ledger, accountant, 2025)).toBeTruthy();
  });

  it("shares by a link that expires and can be withdrawn", async () => {
    const { actor, ledger } = await seeded();
    const id = await requestPackage(ledger, actor, 2026);
    expect(await sharePackage(ledger, actor, id)).toBeNull(); // not built yet
    await buildPackage(ledger, actor, id, memoryStorage().storage, opts);
    const share = (await sharePackage(ledger, actor, id))!;
    const lookup = async (token: string) => (await app().query("SELECT * FROM app.shared_package($1)", [hashToken(token)])).rows;
    expect(await lookup(share.token)).toHaveLength(1);
    expect(await lookup("not-the-token")).toHaveLength(0);
    await owner().query("UPDATE year_end_packages SET share_expires_at = now() - interval '1 minute' WHERE id = $1", [id]);
    expect(await lookup(share.token)).toHaveLength(0);
    const again = (await sharePackage(ledger, actor, id))!;
    await unsharePackage(ledger, actor, id);
    expect(await lookup(again.token)).toHaveLength(0);
  });
});
