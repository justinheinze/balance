import { notFound } from "next/navigation";
import { EXPORTS, type ExportName } from "@/core/export";
import { can } from "@/core/roles";
import { requireMembership } from "@/lib/session";

export default async function Export({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "exportData")) notFound();
  return (
    <>
      <h1>Export your data</h1>
      <p className="hint">
        Everything in {m.name}, as CSV files you can open in a spreadsheet or hand to your preparer. Each file covers all
        dates. Voided entries are included and marked. Receipt files are not in the export; open them from each expense.
      </p>
      <section className="card">
        <table>
          <tbody>
            {(Object.keys(EXPORTS) as ExportName[]).map((name) => (
              <tr key={name}>
                <td>{EXPORTS[name]}</td>
                <td className="num"><a href={`/b/${businessId}/export/${name}`} download>Download</a></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
