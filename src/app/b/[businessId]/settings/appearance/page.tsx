import { requireMembership } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { ThemeToggle } from "@/components/ThemeToggle";

export const metadata = { title: "Appearance" };

// Light, dark, or follow the device. It's about this device, not the business,
// so every member sees it and nothing is saved to the books.
export default async function AppearanceSettings({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  await requireMembership(businessId);
  return (
    <>
      <PageHeader title="Appearance" description="How two pans looks on this device. It changes right away and is remembered here, not on your other devices." />
      <section className="card">
        <h2>Light or dark</h2>
        <p className="hint">Auto follows your phone or computer, so two pans turns dark when it does.</p>
        <ThemeToggle />
      </section>
    </>
  );
}
