"use server";
import { revalidatePath } from "next/cache";
import { setComplimentary } from "@/lib/billing";
import { requireOperator } from "@/lib/operator";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Makes a business free for good, or starts charging it again. Operators only. */
export async function setFree(businessId: string, free: boolean) {
  const who = await requireOperator();
  if (!UUID.test(businessId)) return;
  await setComplimentary(businessId, free);
  console.info(`[balance] operator ${who.userId} set business ${businessId} ${free ? "free" : "to be charged"}`);
  revalidatePath("/operator");
}
