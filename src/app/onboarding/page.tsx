import { requireUserId } from "@/lib/session";
import { BrandMark, PageHeader } from "@/components/ui";
import { sourceChoices } from "@/lib/sources";
import { OnboardingForm } from "./OnboardingForm";

export default async function Onboarding() {
  await requireUserId();
  return (
    <main>
      <div className="brand standalone"><BrandMark />Balance</div>
      <PageHeader
        title="Set up your business"
        description={'A few short steps so the books match how your business works, about three minutes. Not sure about something? Pick "Not sure yet" or "Ask my preparer" and change it later in Settings.'}
      />
      <OnboardingForm defaultTimeZone="America/Chicago" sources={sourceChoices()} />
    </main>
  );
}
