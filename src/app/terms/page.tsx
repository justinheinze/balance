import { LegalPage } from "@/components/Legal";
import { legalConfig } from "@/core/legal";
import { billing, subscriptionPrice } from "@/lib/billing";

export const metadata = { title: "Terms" };
export const dynamic = "force-dynamic";

// The terms for using a hosted copy, in plain language (src/core/legal.ts).
// The paying section appears only on a copy that charges, with its own trial length and price.
export default async function Terms() {
  const legal = legalConfig();
  const price = legal && billing ? await subscriptionPrice().catch(() => null) : null;
  const who = legal?.operator ?? "";
  return (
    <LegalPage title="Terms" legal={legal} other={{ href: "/privacy", label: "Privacy policy" }}>
      <section className="card">
        <h2>The short version</h2>
        <ul>
          <li>Your books are yours. You can download all of them, and delete all of them, whenever you like.</li>
          <li>two pans keeps records and prepares reports. It doesn&apos;t give tax, legal or accounting advice, and you are responsible for what you file.</li>
          {billing && <li>You can cancel at any time. If you stop paying, your business becomes read-only; nothing is held back and nothing is deleted without warning.</li>}
          <li>We run the service with care, but we can&apos;t promise it will never be down or never be wrong.</li>
        </ul>
      </section>
      <section className="card">
        <h2>1. Who this is between</h2>
        <p>These terms are an agreement between you and {who}, who runs this copy of two pans (&quot;we&quot;). By creating an account or using the service you agree to them. If you use it for a business, you agree on that business&apos;s behalf and confirm you are allowed to.</p>
        <h2>2. Your account</h2>
        <p>You need an email address you control. Keep your ways of signing in to yourself: you are responsible for what is done under your account, including by people you add to your business and assistants you connect to it. You must be old enough to enter a contract where you live. Tell us if you think someone else has got into your account.</p>
        <h2>3. Your data</h2>
        <p>Everything you enter, import or upload stays yours. You give us permission to store and process it only to run the service for you. We don&apos;t sell it, we don&apos;t use it for advertising, and we don&apos;t use it to train AI models. How we handle it is set out in the privacy policy.</p>
        <p>Your books often hold details of other people, such as clients and vendors. You are responsible for having the right to keep those details and for answering to those people about them.</p>
        <p>You can download every record under Export and delete a business, or your account, under Settings. Deleting is for good.</p>
        <h2>4. Not tax, legal or accounting advice</h2>
        <p>two pans organizes what you give it and adds it up the way you set it up. The reports, tax lines, categories, reminders and any suggestions, including those from optional AI helpers, are there to help you and your preparer, and they can be wrong or incomplete. Nothing in the service is tax, legal, accounting or financial advice. You are responsible for checking your books and for every return and payment you make. Talk to a qualified professional about your own situation.</p>
        {billing && (
          <>
            <h2>5. Paying</h2>
            <p>
              Each business gets {billing.trialDays > 0 ? `${billing.trialDays} days free` : "no free trial"}{price ? `, then costs ${price}` : ", then needs a subscription at the price shown when you subscribe"}.
              Tax may be added where the law requires it. Payment is taken in advance by our payment processor, each period, until you cancel.
            </p>
            <p>You can cancel at any time from Settings, then Billing. The business stays open until the time you have paid for runs out. We don&apos;t refund part of a period, except where the law says we must.</p>
            <p>If the trial ends without a subscription, or a payment fails and isn&apos;t put right after we have retried it, the business becomes read-only: you can still read, download and delete everything, and subscribing opens it again as it was. We may delete a business that has been read-only for twelve months, after writing to its owners at least thirty days before.</p>
            <p>If we change the price, we will tell you by email at least thirty days before it applies to you, and you can cancel before it does.</p>
          </>
        )}
        <h2>{billing ? 6 : 5}. Using it fairly</h2>
        <p>Use the service for your own lawful bookkeeping. Don&apos;t use it to break the law, to send email people didn&apos;t ask for, to try to reach other people&apos;s data, to disrupt the service, or to resell it without our agreement. There are fair-use limits on things that cost us each time, such as reading receipts and sending invoices by email; the current ones are shown in the app.</p>
        <h2>{billing ? 7 : 6}. Services you connect and AI you turn on</h2>
        <p>If you connect a bank, a payment processor, a store or another source, we fetch your data from it on your instruction, and your dealings with that service stay under its own terms. AI helpers are off unless you turn them on with your own key from an AI provider; what they are sent then goes to that provider under your agreement with it, and what they suggest is yours to check.</p>
        <h2>{billing ? 8 : 7}. Changes and availability</h2>
        <p>We work to keep the service running and your data safe, and we keep backups. We may add, change or remove features, and we may need to take the service down for maintenance. We don&apos;t promise it will always be available or free of errors, so keep your own copy of anything you can&apos;t afford to lose: Export is there for that.</p>
        <h2>{billing ? 9 : 8}. Ending</h2>
        <p>You can stop at any time by deleting your business or your account. We may suspend or close an account that breaks these terms, puts the service or other people at risk, or goes unpaid. Unless the law or an emergency prevents it, we will tell you first and give you the chance to download your books.</p>
        <h2>{billing ? 10 : 9}. What we are responsible for</h2>
        <p>The service is provided as it is. To the extent the law allows, we give no warranties about it, and we are not liable for indirect or consequential losses, lost profits, lost data, or tax penalties and interest. Our total liability to you for anything connected with the service is limited to what you paid us in the twelve months before the claim, or one hundred US dollars if that is more. Nothing here limits liability that the law doesn&apos;t allow to be limited, or rights you have as a consumer that can&apos;t be waived.</p>
        <h2>{billing ? 11 : 10}. The software</h2>
        <p>two pans is open-source software under the MIT licence, and anyone may run their own copy. These terms cover this hosted copy only; they don&apos;t take away anything the licence gives you.</p>
        <h2>{billing ? 12 : 11}. Changes to these terms</h2>
        <p>If we change these terms in a way that matters, we will tell you by email or in the app at least thirty days before the change applies. Carrying on after that means you accept the new terms; if you don&apos;t, you can download your books and leave.</p>
        {legal?.law && (
          <>
            <h2>{billing ? 13 : 12}. Which law applies</h2>
            <p>These terms are governed by the laws of {legal.law}, without regard to its rules on conflicts of law, and disputes go to the courts there. If you are a consumer, the protections of the law where you live still apply to you.</p>
          </>
        )}
      </section>
    </LegalPage>
  );
}
