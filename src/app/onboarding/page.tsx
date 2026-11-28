import { requireUserId } from "@/lib/session";
import { sourceChoices } from "@/lib/sources";
import { demoModeOn } from "@/lib/demo";
import { OnboardingForm } from "./OnboardingForm";

// Filling a sample business with a year of books takes a few seconds.
export const maxDuration = 60;

export default async function Onboarding() {
  await requireUserId();
  return (
    <main className="onboarding">
      <h1 className="visually-hidden">Set up your business</h1>
      <OnboardingForm defaultTimeZone="America/Chicago" sources={sourceChoices()} demoMode={demoModeOn()} />
    </main>
  );
}
