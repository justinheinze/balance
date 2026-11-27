// Everything Balance's MCP server offers, in the order assistants see it.
import { PROMPTS } from "./prompts";
import { READ_TOOLS, SERVER_INFO, type McpCtx } from "./tools";
import { READ_ENTRY_TOOL, WRITE_TOOLS } from "./write-tools";
import type { Tool } from "./server";

export const TOOLS: Tool<McpCtx>[] = [...READ_TOOLS, READ_ENTRY_TOOL, ...WRITE_TOOLS];
export { PROMPTS, SERVER_INFO, type McpCtx };
