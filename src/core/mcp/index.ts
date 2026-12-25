// Everything two pans' MCP server offers, in the order assistants see it.
import { PROMPTS } from "./prompts";
import { READ_TOOLS, SERVER_INFO, type McpCtx } from "./tools";
import { READ_ENTRY_TOOL, WRITE_TOOLS } from "./write-tools";
import { INVOICE_READ_TOOLS, INVOICE_WRITE_TOOLS } from "./invoice-tools";
import { RECEIPT_TOOLS } from "./receipt-tools";
import type { Tool } from "./server";

export const TOOLS: Tool<McpCtx>[] = [...READ_TOOLS, ...INVOICE_READ_TOOLS, READ_ENTRY_TOOL, ...INVOICE_WRITE_TOOLS, ...RECEIPT_TOOLS, ...WRITE_TOOLS];
export { PROMPTS, SERVER_INFO, type McpCtx };
