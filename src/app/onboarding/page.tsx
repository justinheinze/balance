import { requireUserId } from "@/lib/session";
import { BrandMark, PageHeader } from "@/components/ui";
import { sourceChoices } from "@/lib/sources";
import { OnboardingForm } from "./OnboardingForm";

export default async function Onboarding() {
  await requireUserId();
  return (
    <main>
      <div className="brand standalone"><BrandMark />Balance</div>
      <PageHeader title="Set up your business" description="A few questions so the books match how your business works. About two minutes." />
      <OnboardingForm defaultTimeZone="America/Chicago" sources={sourceChoices()} />
    </main>
  );
}
