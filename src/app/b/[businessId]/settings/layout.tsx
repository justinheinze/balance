import { SettingsBack } from "./SettingsBack";

// Every settings screen gets a way back to the Settings hub, like reports do to Reports.
export default async function SettingsLayout({ children, params }: { children: React.ReactNode; params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  return (
    <>
      <SettingsBack href={`/b/${businessId}/settings`} />
      {children}
    </>
  );
}
