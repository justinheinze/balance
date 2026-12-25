import { IntentLink as Link } from "@/components/IntentLink";
import { ChevronRight } from "lucide-react";
import { formatMoney } from "@/core/money";
import type { MoneyOwed } from "@/core/invoices";

/** One line on Today: what clients owe on invoices, and how much of it is late. */
export function OwedLink({ base, owed }: { base: string; owed: Pick<MoneyOwed, "totalMinor" | "lateMinor" | "count" | "lateCount" | "currency"> }) {
  const money = (v: number) => formatMoney(v, owed.currency);
  return (
    <Link href={`${base}/invoices`}>
      <span><strong>Owed to you: {money(owed.totalMinor)}</strong>
        <span className="hint block">{owed.lateMinor > 0 ? `${money(owed.lateMinor)} late on ${owed.lateCount} ${owed.lateCount === 1 ? "invoice" : "invoices"}` : `On ${owed.count} ${owed.count === 1 ? "invoice" : "invoices"}, none late`}</span></span>
      {owed.lateCount > 0 && <span className="badge warn">{owed.lateCount}</span>}<ChevronRight size={18} aria-hidden />
    </Link>
  );
}
