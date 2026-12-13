/**
 * Antigravity 1.5.19 declares MCP tools eagerly and silently drops the largest
 * ones once their definitions pass roughly 40 kB in total. A standard Paperclip
 * catalog is about twice that, so paperclip_finish and paperclip_block (the two
 * largest) were always dropped and no Antigravity run could report completion.
 *
 * This serves such a client a catalog that fits: schemas lose keywords the
 * model does not need to form a call, long descriptions are shortened, and the
 * least essential tools are left out of tools/list. Calls are still validated
 * by the Runner against the original schema, and an unlisted tool stays
 * admitted, so nothing here changes what a call may do.
 */
import type { RunnerToolDefinition } from "./runner-tool-bridge.js";

/** Measured on Antigravity 1.5.19: 39 kB of definitions is kept whole, 42 kB is not. */
export const ANTIGRAVITY_SERVED_TOOL_BUDGET_BYTES = 37_000;

const VALIDATION_ONLY_KEYWORDS = new Set([
  "$schema", "pattern", "minLength", "maxLength", "minimum", "maximum", "default", "format",
  "uniqueItems", "minItems", "maxItems", "propertyNames", "examples", "title",
]);
const NESTED_DESCRIPTION_CHARS = 100;
const TOOL_DESCRIPTION_CHARS = 400;

/** Always served, in this order of importance; everything else fills what is left, smallest first. */
const ESSENTIAL_TOOLS: readonly string[] = [
  "paperclip_finish", "paperclip_block", "request_human_input", "report_progress", "comment_on_task",
  "get_task", "get_task_context", "read_current_wake_comments", "get_identity", "get_workspace", "set_task_title",
  "paperclip_search_assigned_tools", "paperclip_call_assigned_tool", "read_tool_result", "connections_search", "connection_request",
  "list_assigned_skills", "read_assigned_skill", "load_skill", "search_skills",
  "list_documents", "read_document", "write_document", "list_task_documents", "read_task_document", "write_task_document",
  "register_deliverable", "search_tasks", "create_task", "set_task_monitor", "submit_suggestion", "search_api", "call_api",
];
const UNTRIMMED_DESCRIPTIONS = new Set(["paperclip_finish", "paperclip_block"]);

function shorten(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 3)}...` : text;
}

function compactSchema(value: unknown, top: boolean, propertyNames: boolean): unknown {
  if (Array.isArray(value)) return value.map(item => compactSchema(item, false, false));
  if (value === null || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    // Inside `properties` every key is a property name, never a schema keyword.
    if (!propertyNames && VALIDATION_ONLY_KEYWORDS.has(key)) continue;
    if (!propertyNames && key === "description" && !top && typeof child === "string") {
      result[key] = shorten(child, NESTED_DESCRIPTION_CHARS);
      continue;
    }
    result[key] = compactSchema(child, false, key === "properties" && !propertyNames);
  }
  return result;
}

export function servedToolBytes(tool: RunnerToolDefinition): number {
  return Buffer.byteLength(JSON.stringify({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }), "utf8");
}

/** The catalog to list for a client with a total definition budget, in the original order. */
export function fitServedTools(tools: readonly RunnerToolDefinition[], budgetBytes: number): RunnerToolDefinition[] {
  const compacted = tools.map((tool): RunnerToolDefinition => ({
    ...tool,
    ...(tool.description === undefined ? {} : {
      description: UNTRIMMED_DESCRIPTIONS.has(tool.name) ? tool.description : shorten(tool.description, TOOL_DESCRIPTION_CHARS),
    }),
    inputSchema: compactSchema(tool.inputSchema, true, false) as Record<string, unknown>,
  }));
  const rank = new Map(ESSENTIAL_TOOLS.map((name, index) => [name, index]));
  const byImportance = [...compacted].sort((left, right) =>
    (rank.get(left.name) ?? Number.MAX_SAFE_INTEGER) - (rank.get(right.name) ?? Number.MAX_SAFE_INTEGER)
    || servedToolBytes(left) - servedToolBytes(right) || left.name.localeCompare(right.name));
  const kept = new Set<string>();
  let total = 0;
  for (const tool of byImportance) {
    const bytes = servedToolBytes(tool);
    if (!rank.has(tool.name) && total + bytes > budgetBytes) continue;
    kept.add(tool.name);
    total += bytes;
  }
  return compacted.filter(tool => kept.has(tool.name));
}
