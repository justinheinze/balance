"use server";
import { redirect } from "next/navigation";
import { BillingError, billingOn, checkoutUrl, portalUrl } from "@/lib/billing";
import { appOrigin } from "@/lib/feeds";
import { requireMembership } from "@/lib/session";

const page = (businessId: string, q = "") => `/b/${businessId}/settings/billing${q ? `?${q}` : ""}`;

/** Sends the owner to the payment service's checkout page. Asked by the role they hold: a read-only business must still be able to pay. */
export async function subscribe(businessId: string) {
  const m = await requireMembership(businessId);
  if (!billingOn() || m.realRole !== "owner") return;
  let url: string;
  try {
    url = await checkoutUrl(m.actor, { name: m.name }, await appOrigin());
  } catch (e) {
    if (!(e instanceof BillingError)) throw e;
    redirect(page(businessId, "problem=1"));
  }
  redirect(url);
}

/** Sends the owner to the payment service's own page for the card, past invoices and cancelling. */
export async function manageBilling(businessId: string) {
  const m = await requireMembership(businessId);
  if (!billingOn() || m.realRole !== "owner") return;
  let url: string;
  try {
    url = await portalUrl(m.actor, await appOrigin());
  } catch (e) {
    if (!(e instanceof BillingError)) throw e;
    redirect(page(businessId, "problem=1"));
  }
  redirect(url);
}
