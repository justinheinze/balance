import { notFound } from "next/navigation";
import { can } from "@/core/roles";
import { skillsZip } from "@/core/skills";
import { requireMembership } from "@/lib/session";

// The skills pack, for people who can connect an assistant.
export async function GET(_req: Request, { params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const m = await requireMembership(businessId);
  if (!can(m.role, "connectAssistants")) notFound();
  return new Response(Buffer.from(skillsZip()), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="balance-skills.zip"',
      "Cache-Control": "private, no-store",
    },
  });
}
