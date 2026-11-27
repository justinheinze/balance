import "server-only";
import { manualAdapter } from "@/adapters/manual";
import type { AskDeps } from "@/core/ask";
import { manualConnection, type Actor } from "@/core/ledger";
import type { Role } from "@/core/roles";
import { aiDeps } from "./assistance";
import { ledger } from "./db";
import { planFor, PROFILE_SOURCE_COLUMNS } from "./sources";

/** What "Ask your books" needs: the AI providers and the report tools' context for this person. */
export function askDeps(actor: Actor, role: Role): AskDeps {
  return {
    ...aiDeps(),
    toolCtx: {
      businessId: actor.businessId, userId: actor.userId, grantId: "", role, scope: "read", ledger,
      entry: { adapter: manualAdapter, connection: manualConnection(actor.businessId) },
      inboxOptions: async (db, businessId) => {
        const p = (await db.query(`SELECT ${PROFILE_SOURCE_COLUMNS} FROM business_profiles WHERE business_id = $1`, [businessId])).rows[0];
        const { features } = planFor(p);
        return { bank: features.bank, deposits: features.deposits };
      },
    },
  };
}
