import { notFound } from "next/navigation";
import { EXPORTS, type ExportName } from "@/core/export";
import { can } from "@/core/roles";
import { requireMembership } from "@/lib/session";
import { Download } from "lucide-react";
import { PageHeader } from "@/components/ui";

export default async function Export({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "exportData")) notFound();
  return (
    <>
      <PageHeader
        title="Export your data"
        description={`Everything in ${m.name}, as CSV files you can open in a spreadsheet or hand to your preparer. Each file covers all dates. Voided entries are included and marked. Receipt files are not in the export; open them from each expense.`}
      />
      <section className="card">
        <table>
          <tbody>
            {(Object.keys(EXPORTS) as ExportName[]).map((name) => (
              <tr key={name}>
                <td>{EXPORTS[name]}</td>
                <td className="num"><a className="button small" href={`/b/${businessId}/export/${name}`} download><Download size={16} aria-hidden />Download</a></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
