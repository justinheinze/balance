import { afterAll, describe, expect, it } from "vitest";
import { Ledger, manualConnection } from "@/core/ledger";
import { manualAdapter } from "@/adapters/manual";
import { app, closePools, hasDb, newBusiness, owner } from "../../tests/helpers/db";
import {
  addressFor, bodyText, dismissEmailedReceipt, emailAsText, fileEmailedReceipt, FilingError, guessFrom, keysFrom, mailboxKey,
  keepEmail, newAddressKey, receiptAttachments, replaceMailboxKey, senderName, waitingCount, waitingReceipts, type ArrivedEmail, type DownloadableAttachment,
} from "./emailed-receipts";

const KEY = "abcdefghjkmnpqrstuvwxyz2";
const email = (over: Partial<ArrivedEmail<DownloadableAttachment>> = {}): ArrivedEmail<DownloadableAttachment> => ({ to: [], from: "Owner <owner@example.test>", subject: "Receipt", text: null, html: null, attachments: [], ...over });

describe("addresses", () => {
  it("makes keys that fit the address and reads them back out of recipients", () => {
    const key = newAddressKey();
    expect(key).toMatch(/^[a-z0-9]{24}$/);
    expect(newAddressKey()).not.toBe(key);
    const addr = addressFor(KEY, "in.example.test");
    expect(addr).toBe(`receipts-${KEY}@in.example.test`);
    expect(keysFrom([`Books <${addr}>`, addr.toUpperCase(), "someone@else.test", `receipts-${KEY}@other.test`, "receipts-short@in.example.test"], "in.example.test")).toEqual([KEY]);
  });
});

describe("what to keep from an email", () => {
  it("keeps receipt-shaped files and drops logos, inline art, oversize files and other types", () => {
    const kept = receiptAttachments([
      { filename: "invoice.pdf", contentType: "application/pdf", size: 80_000 },
      { filename: "logo.png", contentType: "image/png", size: 4_000 },
      { filename: "banner.jpg", contentType: "image/jpeg", size: 90_000, inline: true },
      { filename: "IMG_0042.HEIC", contentType: "application/octet-stream", size: 2_000_000 },
      { filename: "notes.docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 30_000 },
      { filename: "huge.pdf", contentType: "application/pdf", size: 30_000_000 },
      { filename: "photo.jpg", contentType: "image/jpeg; name=photo.jpg", size: 400_000 },
    ]);
    expect(kept.map((a) => [a.filename, a.contentType])).toEqual([["invoice.pdf", "application/pdf"], ["IMG_0042.HEIC", "image/heic"], ["photo.jpg", "image/jpeg"]]);
    expect(receiptAttachments(Array.from({ length: 9 }, (_, i) => ({ filename: `${i}.pdf`, contentType: "application/pdf", size: 50_000 })))).toHaveLength(5);
  });
  it("turns an HTML email into text without running or keeping its markup", () => {
    const html = "<html><head><style>p{color:red}</style></head><body><p>Thanks &amp; welcome</p><script>alert(1)</script><table><tr><td>Total</td><td>$42.10</td></tr></table></body></html>";
    expect(bodyText({ text: null, html })).toBe("Thanks & welcome\nTotal $42.10");
    expect(bodyText({ text: "  Plain wins \r\n\r\n\r\n\r\nhere ", html })).toBe("Plain wins\n\nhere");
    expect(emailAsText(email({ subject: "Your order", html }))).toBe("From: Owner <owner@example.test>\nSubject: Your order\n\nThanks & welcome\nTotal $42.10");
  });
});

describe("reading the email's words", () => {
  const opts = { today: "2026-12-08", currency: "USD" };
  it("finds the total, the date and the shop that sent it", () => {
    const g = guessFrom(email({ from: '"Sample Hosting Co" <billing@hosting.example.test>', text: "Invoice date: December 2, 2026\nPlan  $29.00\nTax $2.39\nTotal paid: $31.39\n" }), opts);
    expect(g).toEqual({ totalMinor: 3139, on: "2026-12-02", vendor: "Sample Hosting Co" });
  });
  it("on a forwarded email, takes the vendor from the quoted From line, not the person who forwarded it", () => {
    const text = "---------- Forwarded message ---------\nFrom: Sample Linen Co <receipts@linen.example.test>\nDate: Tue, Dec 1, 2026\n\nAmount due $115.00";
    expect(guessFrom(email({ text }), opts).vendor).toBe("Sample Linen Co");
    expect(guessFrom(email({ text: "From: plain@linen.example.test\nTotal $5.00" }), opts).vendor).toBeNull();
  });
  it("guesses nothing from an empty email, and no name from a bare address", () => {
    expect(guessFrom(email(), opts)).toEqual({ totalMinor: null, on: null, vendor: null });
    expect(senderName("a@b.test")).toBeNull();
    expect(senderName("<a@b.test>")).toBeNull();
  });
});

describe.skipIf(!hasDb)("emailed receipts in the books", () => {
  afterAll(closePools);

  async function setup() {
    const biz = await newBusiness();
    const actor = { userId: biz.ownerUserId, businessId: biz.businessId };
    const ledger = new Ledger(app());
    const conn = manualConnection(biz.businessId);
    const expense = async (entryId: string, incurredOn: string, amountMinor: number, vendor: string) => {
      const inputs = await manualAdapter.handleWebhook!({ headers: {}, body: { entryType: "expense", entryId, incurredOn, vendor: { name: vendor }, lines: [{ amountMinor, businessUseBps: 10000 }] }, authenticatedUserId: actor.userId }, conn);
      const res = await ledger.ingest(actor, manualAdapter, conn, inputs);
      expect(res.failed).toEqual([]);
      return res.records.find((r) => r.type === "expense")!.id;
    };
    // What the mail route does: no member, only the address key.
    const arrive = async (key: string, n: number, total: number | null, on: string | null) => (await app().query(
      "SELECT app.save_emailed_receipt($1, $2, 'application/pdf', 1000, $3, 'Shop <shop@example.test>', 'Your receipt', 'receipt.pdf', $4, $5, 'Shop') AS id",
      [key, `receipts/${biz.businessId}/emailed/${n}.pdf`, Buffer.from(`file-${n}`), total, on],
    )).rows[0].id as string | null;
    return { biz, actor, ledger, expense, arrive };
  }

  it("gives a business one address, and replacing it cuts the old one off", async () => {
    const { biz, actor, ledger, arrive } = await setup();
    expect(await ledger.tx(actor, (db) => mailboxKey(db, biz.businessId, false))).toBeNull();
    const key = (await ledger.tx(actor, (db) => mailboxKey(db, biz.businessId, true)))!;
    expect(await ledger.tx(actor, (db) => mailboxKey(db, biz.businessId, true))).toBe(key);
    expect(await arrive(key, 1, null, null)).toBeTruthy();
    expect(await arrive(key, 1, null, null)).toBeNull(); // the same file again
    expect(await arrive("zzzzzzzzzzzzzzzzzzzzzzzz", 2, null, null)).toBeNull();
    const next = await ledger.tx(actor, (db) => replaceMailboxKey(db, biz.businessId));
    expect(next).not.toBe(key);
    expect(await arrive(key, 3, null, null)).toBeNull();
    expect(await arrive(next, 3, null, null)).toBeTruthy();
    expect(await ledger.tx(actor, (db) => waitingCount(db, biz.businessId))).toBe(2);
  });

  it("offers the expense with the same amount near the same day, attaches the file as its receipt, and takes it off the list", async () => {
    const { biz, actor, ledger, expense, arrive } = await setup();
    const key = (await ledger.tx(actor, (db) => mailboxKey(db, biz.businessId, true)))!;
    const near = await expense("11111111-1111-4111-8111-111111111111", "2026-11-28", 11500, "Sample Linen Co");
    await expense("22222222-2222-4222-8222-222222222222", "2026-09-01", 11500, "Sample Linen Co"); // too long ago
    await expense("33333333-3333-4333-8333-333333333333", "2026-11-29", 9900, "Someone Else");     // another amount
    const id = (await arrive(key, 1, 11500, "2026-12-01"))!;
    const other = (await arrive(key, 2, null, null))!;

    const [first, second] = await ledger.tx(actor, (db) => waitingReceipts(db, biz.businessId));
    expect(first).toMatchObject({ id, fileName: "receipt.pdf", guess: { totalMinor: 11500, on: "2026-12-01", vendor: "Shop" } });
    expect(first!.matches).toEqual([{ expenseId: near, vendor: "Sample Linen Co", on: "2026-11-28", amountMinor: 11500 }]);
    expect(second!.matches).toEqual([]);

    const receiptId = await ledger.tx(actor, (db) => fileEmailedReceipt(db, actor, id, near));
    const r = (await owner().query("SELECT expense_id, blob_pathname FROM receipts WHERE id = $1", [receiptId])).rows[0];
    expect(r).toEqual({ expense_id: near, blob_pathname: `receipts/${biz.businessId}/emailed/1.pdf` });
    await expect(ledger.tx(actor, (db) => fileEmailedReceipt(db, actor, id, near))).rejects.toBeInstanceOf(FilingError);

    await ledger.tx(actor, (db) => dismissEmailedReceipt(db, actor, other));
    expect(await ledger.tx(actor, (db) => waitingReceipts(db, biz.businessId))).toEqual([]);
  });

  it("keeps an arrived email's attachment, or the email itself when it has none, once", async () => {
    const { biz, actor, ledger } = await setup();
    const key = (await ledger.tx(actor, (db) => mailboxKey(db, biz.businessId, true)))!;
    const stored = new Map<string, { bytes: Uint8Array; type: string }>();
    const deps = {
      query: (sql: string, params: unknown[]) => app().query(sql, params),
      put: async (p: string, bytes: Uint8Array, type: string) => { stored.set(p, { bytes, type }); },
      remove: async (p: string) => { stored.delete(p); },
    };
    const to = [`receipts-${key}@in.example.test`];
    const pdf = { filename: "invoice.pdf", contentType: "application/pdf", size: 60_000, download: async () => new Uint8Array([37, 80, 68, 70]) };
    const logo = { filename: "logo.png", contentType: "image/png", size: 2_000, download: async () => new Uint8Array([1]) };
    const withFile = email({ to, from: "Sample Hosting Co <billing@hosting.example.test>", subject: "Invoice", text: "Total paid: $31.39\nDecember 2, 2026", attachments: [logo, pdf] });

    expect(await keepEmail(deps, withFile, "in.example.test")).toBe(1);
    expect(await keepEmail(deps, withFile, "in.example.test")).toBe(0); // forwarded twice
    expect(await keepEmail(deps, email({ to: ["receipts-zzzzzzzzzzzzzzzzzzzzzzzz@in.example.test"], attachments: [pdf] }), "in.example.test")).toBe(0);
    expect(await keepEmail(deps, email({ to, subject: "Your order", html: "<p>Order total $12.00</p>" }), "in.example.test")).toBe(1);

    const waiting = await ledger.tx(actor, (db) => waitingReceipts(db, biz.businessId));
    expect(waiting.map((w) => [w.contentType, w.fileName, w.subject, w.guess])).toEqual([
      ["application/pdf", "invoice.pdf", "Invoice", { totalMinor: 3139, on: "2026-12-02", vendor: "Sample Hosting Co" }],
      ["text/plain", null, "Your order", { totalMinor: 1200, on: null, vendor: "Owner" }],
    ]);
    // Only the two kept files are in the store, under this business's own folder.
    expect([...stored.keys()].every((p) => p.startsWith(`receipts/${biz.businessId}/emailed/`))).toBe(true);
    expect([...stored.values()].map((v) => v.type).sort()).toEqual(["application/pdf", "text/plain"]);
    expect(new TextDecoder().decode([...stored.values()].find((v) => v.type === "text/plain")!.bytes)).toContain("Order total $12.00");
  });

  it("keeps one business's mail away from another's members", async () => {
    const a = await setup(), b = await setup();
    const key = (await a.ledger.tx(a.actor, (db) => mailboxKey(db, a.biz.businessId, true)))!;
    const id = (await a.arrive(key, 1, 500, null))!;
    expect(await b.ledger.tx(b.actor, (db) => waitingReceipts(db, a.biz.businessId))).toEqual([]);
    expect((await b.ledger.tx(b.actor, (db) => db.query("SELECT address_key FROM receipt_mailboxes"))).rows).toEqual([]);
    const theirs = await b.expense("44444444-4444-4444-8444-444444444444", "2026-12-01", 500, "Shop");
    await expect(b.ledger.tx(b.actor, (db) => fileEmailedReceipt(db, b.actor, id, theirs))).rejects.toBeInstanceOf(FilingError);
  });
});
