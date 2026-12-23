import type { Key, useT } from "./i18n";

const ERRORS: Record<string, Key> = {
  skill_changed: "skErrChanged", skill_header: "skErrHeader", skill_name: "skErrName", skill_exists: "skErrExists",
  mcp_name: "mcpErrName", mcp_taken: "mcpErrTaken", mcp_other_side: "mcpErrSide", mcp_sse: "mcpErrSse", mcp_unknown: "mcpErrUnknown",
  mcp_agents: "mcpErrAgents", mcp_target: "mcpErrTarget", mcp_quote: "mcpErrQuote", mcp_value: "mcpErrValue", mcp_field: "mcpErrField",
};

/** An error of the skills and MCP commands, in words when it is a known one ("code" or "code:detail"). */
export function toolError(error: string, t: ReturnType<typeof useT>): string {
  const [code, detail = ""] = error.split(":", 2);
  return ERRORS[code] ? t(ERRORS[code], { x: detail }) : error;
}
