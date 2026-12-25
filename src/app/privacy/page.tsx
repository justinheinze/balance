import { LegalPage } from "@/components/Legal";
import { dataHandlers } from "@/adapters/services";
import { legalConfig } from "@/core/legal";
import { billingOn } from "@/lib/billing";

export const metadata = { title: "Privacy policy" };
export const dynamic = "force-dynamic";

// What a hosted copy does with people's data, in plain language. The list of
// outside services is worked out from how this copy is set up (src/core/legal.ts),
// so it can't drift from what the copy actually uses.
export default function Privacy() {
  const legal = legalConfig();
  const handlers = dataHandlers(process.env, { billing: billingOn() });
  return (
    <LegalPage title="Privacy policy" legal={legal} other={{ href: "/terms", label: "Terms" }}>
      <section className="card">
        <h2>The short version</h2>
        <ul>
          <li>We keep what you put in so you can keep your books, and for nothing else.</li>
          <li>We don&apos;t sell your data, show you ads, track you across other sites, or train AI models on your books.</li>
          <li>You can download everything and delete everything yourself, at any time.</li>
        </ul>
      </section>
      <section className="card">
        <h2>What we keep</h2>
        <ul>
          <li><strong>Your account:</strong> your email address, your name if your sign-in provider gives it to us, and how you sign in (the public half of any passkey; which Google account, if you use one). We never have a password for you.</li>
          <li><strong>Your books:</strong> everything you enter, import or bring in from a source you connect: payments, expenses, clients and vendors, invoices, bank lines, tax settings, and the receipts and files you add.</li>
          <li><strong>Connections:</strong> when you connect a bank or another source, the keys that let us fetch your data from it, stored encrypted.</li>
          <li><strong>A record of changes:</strong> who changed what in a business and when, so mistakes can be traced and put right.</li>
          <li><strong>Devices:</strong> if you turn on notifications, the address your browser gives us for sending them.</li>
          {billingOn() && <li><strong>Billing:</strong> a customer number from our payment processor, and whether your subscription is paid. We never see or store your card number.</li>}
          <li><strong>Technical records:</strong> like any web service, our servers log requests, including the internet address they came from, to keep the service running and to stop abuse. When something fails we record the error and the page it happened on.</li>
        </ul>
        <h2>Cookies</h2>
        <p>We set a cookie that keeps you signed in, one that remembers light or dark mode if you choose it, and short-lived ones while you sign in or connect a source. There are no advertising or analytics cookies.</p>
        <h2>What we use it for</h2>
        <p>To run the service for you: to show and add up your books, sign you in, send the emails you ask for (sign-in links, invoices to your clients, summaries), bring in data from sources you connect{billingOn() ? ", take payment" : ""}, and keep the service secure. We rely on our agreement with you to do this, and on our legitimate interest in keeping the service safe and working.</p>
        <h2>Who else handles it</h2>
        {handlers.length > 0 ? (
          <>
            <p>These services work for us to run this copy of two pans, and handle your data only to do that:</p>
            <table>
              <tbody>
                {handlers.map((h) => <tr key={h.name}><td><strong>{h.name}</strong></td><td>{h.does}</td></tr>)}
              </tbody>
            </table>
          </>
        ) : (
          <p>This copy of two pans runs on its operator&apos;s own servers and uses no outside services to handle your data.</p>
        )}
        <p>Sources you connect yourself, such as a payment processor or a store, send us your data because you asked them to. We don&apos;t send your books to them.</p>
        <p>We may also disclose data when the law requires it, and if this service is ever passed to someone else to run, your data goes with it under the same commitments; we would tell you first.</p>
        <h2>AI helpers</h2>
        <p>AI helpers are off unless an owner turns them on and adds their own key from an AI provider. Then the text a helper needs, such as a receipt&apos;s wording or a bank line&apos;s description, is sent to that provider under the owner&apos;s own agreement with it. Each helper says what it sends before you turn it on. Reading a receipt&apos;s text otherwise happens on our own servers.</p>
        <h2>The people in your books</h2>
        <p>Your books hold details of your clients, vendors and the people you pay. You decide what goes in, and we handle those details only on your instructions. If one of those people asks us about their data, we will pass the request to you.</p>
        <h2>How long we keep it</h2>
        <p>Until you delete it. Deleting a business removes its records and files; deleting your account removes your email, name and ways of signing in. What you entered in a business that still exists stays in that business&apos;s books without your name, because the books belong to the business. Backups may hold a copy for a short time after that, until they roll over. Server logs and error records are kept for up to thirty days.</p>
        <h2>Your choices and rights</h2>
        <p>You can see, correct, download and delete your data yourself in the app: Export has every record, and Settings, then Your data, has the ways to delete. Depending on where you live you may also have the right to ask us for a copy, to have something corrected or deleted, to object to or restrict how we use it, and to complain to your data protection authority. Write to us at the address above and we will answer within a month.</p>
        <h2>Security</h2>
        <p>Connections to the service are encrypted. Each business&apos;s data is kept apart from every other&apos;s by rules in the database itself, the keys to the sources you connect are encrypted, and sign-in uses emailed links, Google or passkeys rather than passwords. No service can promise perfect security; if a breach affects your data we will tell you without undue delay.</p>
        <h2>Children</h2>
        <p>The service is for running a business and isn&apos;t meant for children. We don&apos;t knowingly keep data about anyone under sixteen.</p>
        <h2>Changes</h2>
        <p>If we change this policy in a way that matters, we will tell you by email or in the app before the change applies.</p>
      </section>
    </LegalPage>
  );
}
