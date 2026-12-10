import { notFound } from "next/navigation";
import { listMembers, ROLES } from "@/core/members";
import { can, ROLE_LABELS } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { AddMember, MemberRow } from "./MemberForms";
import { PageHeader } from "@/components/ui";

const WHAT_ROLES_DO: [string, string][] = [
  ["owner", "Everything, including tax settings and managing members."],
  ["bookkeeper", "Record payments and expenses, import files, match bank lines and see reports."],
  ["staff", "Record payments, and see only the payments they entered today."],
  ["accountant", "See everything; change nothing."],
];

export default async function Members({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "manageMembers")) notFound();
  const members = await keptRead(m, "/settings/members#1", [await params], (db) => listMembers(db, businessId));
  const roles: [string, string][] = ROLES.map((r) => [r, ROLE_LABELS[r]]);
  return (
    <>
      <PageHeader
        title="Members"
        description={`Who can get into ${m.name}, and what they can do. Removing someone ends their access right away; nothing they entered is deleted.`}
      />
      <section className="card members">
        {members.map((mem) => (
          <MemberRow key={mem.userId} businessId={businessId} member={mem} roles={roles} isYou={mem.userId === m.actor.userId} />
        ))}
      </section>
      <section className="card">
        <h2>Add a member</h2>
        <AddMember businessId={businessId} roles={roles} />
      </section>
      <section className="card">
        <h2>What each role can do</h2>
        <table>
          <tbody>
            {WHAT_ROLES_DO.map(([r, text]) => <tr key={r}><td><strong>{ROLE_LABELS[r as keyof typeof ROLE_LABELS]}</strong></td><td>{text}</td></tr>)}
          </tbody>
        </table>
      </section>
    </>
  );
}
