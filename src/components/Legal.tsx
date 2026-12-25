import { IntentLink as Link } from "@/components/IntentLink";
import { BrandMark } from "@/components/ui";
import type { LegalConfig } from "@/core/legal";

/** The frame around the terms and privacy pages: readable width, the brand, and a way to the other page. */
export function LegalPage({ title, legal, other, children }: { title: string; legal: LegalConfig | null; other: { href: string; label: string }; children: React.ReactNode }) {
  return (
    <main className="legal">
      <div className="brand standalone"><Link href="/"><BrandMark />two pans</Link></div>
      <h1>{title}</h1>
      {legal ? (
        <>
          <p className="hint">
            {legal.effective ? `In effect from ${legal.effective}. ` : ""}This copy of two pans is run by {legal.operator}. Questions: <a href={`mailto:${legal.contact}`}>{legal.contact}</a>.
          </p>
          {children}
        </>
      ) : (
        <section className="card">
          <p>Whoever runs this copy of two pans hasn&apos;t published this page. Ask the person who gave you its address.</p>
          <p className="hint">
            two pans is open-source software that anyone can run for their own books. A copy run for other people names who runs it
            (<code>LEGAL_OPERATOR_NAME</code> and <code>LEGAL_CONTACT_EMAIL</code>), and this page then shows their terms.
          </p>
        </section>
      )}
      <p className="hint"><Link href={other.href}>{other.label}</Link> · <Link href="/signin">Sign in</Link></p>
    </main>
  );
}

/** The line under a sign-in or sign-up form on a copy that has terms. Nothing on a copy that doesn't. */
export function LegalLine({ legal, verb = "continuing" }: { legal: LegalConfig | null; verb?: string }) {
  if (!legal) return null;
  return (
    <p className="hint legal-line">
      By {verb} you agree to the <Link href="/terms">terms</Link> and <Link href="/privacy">privacy policy</Link>. two pans keeps records and prepares reports; it doesn&apos;t give tax advice.
    </p>
  );
}
