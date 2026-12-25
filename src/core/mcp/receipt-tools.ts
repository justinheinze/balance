// Attaching a receipt to an expense. A photo or PDF doesn't fit in a tool
// call, so the tool hands back an address to send the file to: it works once,
// for one expense, for fifteen minutes (receipt_upload_tickets). The upload
// itself is handled by /api/mcp/receipts/<key>, which lists the receipt in
// assistant_changes so a person can take it off again.

import { z } from "zod";
import { newToken, sha256 } from "../grants";
import { MAX_RECEIPT_BYTES, RECEIPT_TYPES } from "../receipt-type";
import { can } from "../roles";
import { tool, ToolError, type Tool } from "./server";
import { db, type McpCtx } from "./tools";

export const UPLOAD_SECONDS = 15 * 60;

export const RECEIPT_TOOLS: Tool<McpCtx>[] = [
  tool({
    name: "attach_receipt",
    title: "Attach a receipt to an expense",
    description:
      "Starts attaching a receipt (a photo or PDF) to an expense. Returns upload_url: send the file there as the body of an HTTP PUT, " +
      "for example `curl -T receipt.jpg \"<upload_url>\"`. The address works once, for 15 minutes; ask again for another file. " +
      "The upload's answer has a change_id for undo_change, which takes the receipt off the expense.",
    input: z.object({ expense_id: z.guid().describe("The expense, from record_expense, get_missing_receipts or get_report_entries.") }),
    write: true,
    available: (c) => c.scope === "read write" && can(c.role, "recordExpense"),
    run: async (c, a) => {
      if (!c.receiptUploadUrl) throw new ToolError("This copy of two pans has no file storage set up, so receipts can't be attached.");
      const e = (await db(c).query("SELECT voided_at FROM expenses WHERE id = $1 AND business_id = $2", [a.expense_id, c.businessId])).rows[0];
      if (!e) throw new ToolError("No expense with that id.");
      if (e.voided_at) throw new ToolError("That expense was voided.");
      const token = newToken("ru");
      await db(c).query(
        "INSERT INTO receipt_upload_tickets (token_hash, business_id, grant_id, user_id, expense_id) VALUES ($1, $2, $3, $4, $5)",
        [sha256(token), c.businessId, c.grantId, c.userId, a.expense_id],
      );
      const url = c.receiptUploadUrl(token);
      return {
        upload_url: url, method: "PUT", expires_in_seconds: UPLOAD_SECONDS,
        accepts: Object.keys(RECEIPT_TYPES), max_bytes: MAX_RECEIPT_BYTES,
        how: `Send the file itself as the request body, not a form: curl -T <file> "${url}"`,
      };
    },
  }),
];
