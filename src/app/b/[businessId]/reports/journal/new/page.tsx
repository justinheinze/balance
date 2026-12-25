import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { postableAccounts } from "@/core/journal";
import { can } from "@/core/roles";
import { reportPage } from "@/lib/reports";
import { keptRead } from "@/lib/session";
import { BackLink, PageHeader } from "@/components/ui";
import { EntryForm } from "./EntryForm";

// Post a journal entry by hand: opening balances, or an adjustment the
// records can't know about (depreciation, a loan payment's split, a transfer
// between accounts).
export default async function NewEntry({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ opening?: string }>;
}) {
  const { businessId } = await params;
  const opening = (await searchParams).opening === "1";
  const { m, ctx } = await reportPage(businessId, {});
  if (!can(m.role, "postJournal")) notFound();
  const accounts = await keptRead(m, "/reports/journal/new#1", [businessId], (db) => postableAccounts(db, businessId));
  const today = DateTime.now().setZone(ctx.timeZone).toISODate()!;

  return (
    <>
      <BackLink href={`/b/${businessId}/reports/journal`}>Journal</BackLink>
      <PageHeader
        title={opening ? "Opening balances" : "New journal entry"}
        description={opening
          ? "What each account held when your books start in two pans, so the balance sheet lines up with your statements."
          : "For what the records can't know: depreciation, a loan payment's interest and principal, money moved between accounts."}
      />
      <section className="card">
        {opening && (
          <p className="hint">
            Read each figure off the statement for the day before your first record here. A bank balance, cash or equipment goes under Debit.
            A credit card balance or a loan goes under Credit. Add a line for anything else the business had or owed.
          </p>
        )}
        <EntryForm businessId={businessId} accounts={accounts} currency={ctx.currency} today={today} opening={opening} />
      </section>
    </>
  );
}
