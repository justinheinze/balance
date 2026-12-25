# Receipts by email

**Email, as receipts arrive.**

Under **Expenses, Receipts by email**, your business gets a private email address. Forward a receipt to it, or give it to a vendor, and the attached PDF or photo (or the email itself, if it has no attachment) waits there. two pans reads the total, date and vendor where it can, offers to attach it to an expense with the same amount, or starts a new expense from it. Nothing is recorded until you say so.

## For whoever runs your copy

It's off until the person running your copy of two pans turns it on. It needs file storage, and receiving set up in [Resend](https://resend.com):

1. In Resend, turn on receiving for a domain (one of your own, or the `.resend.app` address Resend gives you).
2. Add a webhook for the `email.received` event pointing at `<your address>/api/inbound/email`.
3. Set `RECEIPTS_EMAIL_DOMAIN` and `RECEIPTS_WEBHOOK_SECRET`, and redeploy. `AUTH_RESEND_KEY` must be a full access key.

A copy running on one computer with Docker has no public address, so it can't receive mail.
