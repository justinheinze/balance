import { requireUserId } from "@/lib/session";
import { OnboardingForm } from "./OnboardingForm";

export default async function Onboarding() {
  await requireUserId();
  return (
    <main>
      <h1>Set up your business</h1>
      <p>A few questions so the books match how your business works. About two minutes.</p>
      <OnboardingForm defaultTimeZone="America/Chicago" />
    </main>
  );
}
