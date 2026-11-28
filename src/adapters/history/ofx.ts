// Reads OFX and QFX, the statement downloads most banks and card issuers
// offer (and that Quicken and Money read). Both the older SGML form, where
// leaf tags aren't closed, and the newer XML form are handled the same way:
// each statement block names its account, and each <STMTTRN> is one line.
//
// Statements carry no categories, so these come in as plain bank lines. The
// account number is never kept: accounts are told apart by a hash of it, and
// only the last four digits are shown.

import { createHash } from "node:crypto";
import type { HistoryAccountType } from "@/core/history";

export interface OfxTransaction {
  account: { key: string; name: string; type: HistoryAccountType };
  /** The bank's own id for the line, unique within the account. */
  fitId?: string;
  date: string; // YYYY-MM-DD
  amount: string;
  name?: string;
  memo?: string;
  number?: string;
}

const tag = (block: string, name: string): string | undefined => {
  const m = new RegExp(`<${name}>([^<\\r\\n]*)`, "i").exec(block);
  const v = m?.[1]?.trim();
  return v ? v.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">") : undefined;
};

const blocks = (text: string, name: string): string[] => {
  const re = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "gi");
  return [...text.matchAll(re)].map((m) => m[1]!);
};

const TYPES: Record<string, HistoryAccountType> = {
  CHECKING: "checking", SAVINGS: "savings", MONEYMRKT: "savings", CREDITLINE: "credit_card", CD: "savings",
};

export function looksLikeOfx(text: string): boolean {
  return /<OFX>/i.test(text) || /^\s*OFXHEADER:/i.test(text);
}

export function parseOfx(text: string): OfxTransaction[] {
  const org = tag(text, "ORG");
  const out: OfxTransaction[] = [];
  const statements = [
    ...blocks(text, "STMTRS").map((b) => ({ b, card: false })),
    ...blocks(text, "CCSTMTRS").map((b) => ({ b, card: true })),
  ];
  for (const { b, card } of statements) {
    const acctId = tag(b, "ACCTID") ?? "unknown";
    const type: HistoryAccountType = card ? "credit_card" : TYPES[(tag(b, "ACCTTYPE") ?? "").toUpperCase()] ?? "checking";
    const lastFour = acctId.replace(/\D/g, "").slice(-4);
    const kind = { checking: "checking", savings: "savings", credit_card: "card", cash_drawer: "cash", other: "account" }[type];
    const account = {
      key: `ofx:${createHash("sha256").update(acctId).digest("hex").slice(0, 16)}`,
      name: `${org ? `${org} ` : ""}${kind}${lastFour.length === 4 ? ` ending ${lastFour}` : ""}`.replace(/^./, (c) => c.toUpperCase()),
      type,
    };
    for (const t of blocks(b, "STMTTRN")) {
      const posted = tag(t, "DTPOSTED") ?? "";
      const d = /^(\d{4})(\d{2})(\d{2})/.exec(posted);
      out.push({
        account,
        fitId: tag(t, "FITID"),
        date: d ? `${d[1]}-${d[2]}-${d[3]}` : posted,
        amount: tag(t, "TRNAMT") ?? "",
        name: tag(t, "NAME") ?? tag(t, "PAYEEID"),
        memo: tag(t, "MEMO"),
        number: tag(t, "CHECKNUM"),
      });
    }
  }
  return out;
}
