"use client";
// What a person sees when a page or a save fails. In production the browser
// gets only the error's `digest`, so the two failures worth explaining (an
// entry dated in a locked period, and a business that is read-only until it's
// paid for) are recognized by it.
import { IntentLink as Link } from "@/components/IntentLink";
import { useParams } from "next/navigation";
import { BOOKS_LOCKED_DIGEST, READ_ONLY_DIGEST } from "@/core/books-lock";

export default function BusinessError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { businessId } = useParams<{ businessId: string }>();
  const locked = error.digest === BOOKS_LOCKED_DIGEST;
  if (error.digest === READ_ONLY_DIGEST) {
    return (
      <section className="card">
        <h1>This business is read-only</h1>
        <p>
          That wasn&apos;t saved, and nothing else changed. The business is read-only until its subscription is sorted out;
          an owner can do that under <Link href={`/b/${businessId}/settings/billing`}>Billing</Link>.
        </p>
        <p><button type="button" className="primary" onClick={reset}>Go back</button></p>
      </section>
    );
  }
  return (
    <section className="card">
      <h1>{locked ? "That date is locked" : "Something went wrong"}</h1>
      {locked ? (
        <p>
          The books are locked through a date on or after this entry&apos;s, so it wasn&apos;t saved. Nothing else changed.
          An owner can unlock them under <Link href={`/b/${businessId}/export#lock`}>Export</Link>.
        </p>
      ) : (
        <p>That didn&apos;t work, and nothing was changed. Try again; if it keeps happening, check your connection.</p>
      )}
      <p><button type="button" className="primary" onClick={reset}>Go back and try again</button></p>
    </section>
  );
}
