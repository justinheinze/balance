import { notFound } from "next/navigation";
import { listCategories, type CategoryType } from "@/core/categories";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { AddCategory, CategoryEditor } from "./CategoryForms";
import { PageHeader } from "@/components/ui";

const GROUPS: [CategoryType, string, string][] = [
  ["income", "Income", ""],
  ["expense", "Expenses", ""],
  ["liability", "Money held for others", "Tips owed, sales tax collected, gift cards and packages sold but not yet used."],
  ["equity", "Owner money", "Draws and contributions. Not income or expense."],
  ["asset", "Transfers and equipment", "Moves between your own accounts, and larger purchases your preparer may treat differently."],
];

export default async function Categories({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const categories = await keptRead(m, "/settings/categories#1", [await params], (db) => listCategories(db, businessId, true));
  const canEdit = can(m.role, "editCategories");
  const unconfirmed = categories.filter((c) => !c.archived && c.taxLineIsPlaceholder && (c.taxLineCode || c.taxLineLabel)).length;
  return (
    <>
      <PageHeader
        title="Categories"
        description="Each category can point at a line on your tax form. The lines filled in here are suggestions for a typical service business, not advice. Go through them with your preparer, then change or confirm each one."
      />
      {unconfirmed > 0 && <p className="notice">{unconfirmed} tax {unconfirmed === 1 ? "line is" : "lines are"} still a suggestion nobody has confirmed.</p>}
      {GROUPS.map(([type, title, hint]) => {
        const rows = categories.filter((c) => c.type === type);
        if (rows.length === 0) return null;
        return (
          <section className="card" key={type}>
            <h2>{title}</h2>
            {hint && <p className="hint">{hint}</p>}
            {rows.map((c) => <CategoryEditor key={c.id} businessId={businessId} category={c} canEdit={canEdit} />)}
          </section>
        );
      })}
      {canEdit && (
        <section className="card">
          <h2>Add a category</h2>
          <AddCategory businessId={businessId} />
        </section>
      )}
    </>
  );
}
