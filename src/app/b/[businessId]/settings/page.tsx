import { notFound } from "next/navigation";
import { requireMembership } from "@/lib/session";
import { LinkList, PageHeader } from "@/components/ui";
import { settingsSections } from "./sections";

// The Settings hub: one entry in the side rail, one list of every settings screen here.
export default async function Settings({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  const sections = settingsSections(`/b/${businessId}`, m.role);
  if (sections.length === 0) notFound();
  return (
    <>
      <PageHeader title="Settings" description="How Balance is set up for this business. Most of it comes from your onboarding answers." />
      <section className="card">
        <LinkList items={sections} />
      </section>
    </>
  );
}
