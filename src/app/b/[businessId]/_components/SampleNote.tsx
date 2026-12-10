import { can, type Role } from "@/core/roles";
import { startDemoOver } from "./demo-actions";

/** The sample business's note: above the page on desktop, on the More screen on phones. */
export function SampleNote({ businessId, role }: { businessId: string; role: Role }) {
  return (
    <div className="notice sample-banner" role="note">
      <p><strong>Sample business</strong> with made-up data</p>
      {can(role, "manageMembers") && (
        <details>
          <summary>Start over</summary>
          <p>Deletes this sample business and everything in it, then opens onboarding so you can answer the questions again.</p>
          <form action={startDemoOver.bind(null, businessId)}>
            <button className="small danger" type="submit">Delete it and start over</button>
          </form>
        </details>
      )}
    </div>
  );
}
