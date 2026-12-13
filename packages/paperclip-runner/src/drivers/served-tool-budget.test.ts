import { afterEach, expect, it } from "vitest";
import { startRunnerToolBridge, type RunnerToolBridge, type RunnerToolDefinition } from "./runner-tool-bridge.js";
import { ANTIGRAVITY_SERVED_TOOL_BUDGET_BYTES, fitServedTools, servedToolBytes } from "./served-tool-budget.js";

const bridges: RunnerToolBridge[] = [];
afterEach(async () => { await Promise.all(bridges.splice(0).map(bridge => bridge.close())); });

async function rpc(bridge: RunnerToolBridge, body: Record<string, unknown>) {
  const response = await fetch(bridge.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${bridge.secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", ...body }),
  });
  return await response.json() as { result: { tools?: RunnerToolDefinition[]; isError?: boolean; content?: Array<{ text: string }> } };
}

function bulky(name: string, bytes: number): RunnerToolDefinition {
  return { name, description: `${name} tool`, inputSchema: { type: "object", additionalProperties: false,
    properties: { value: { type: "string", enum: ["x".repeat(bytes)] } } } };
}

it("drops validation-only keywords and long nested descriptions but keeps property names and structure", () => {
  const [tool] = fitServedTools([{ name: "get_task", description: "d".repeat(900), inputSchema: {
    $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", required: ["pattern"],
    properties: {
      pattern: { type: "string", pattern: "^[a-z]+$", minLength: 1, maxLength: 9, description: "n".repeat(300) },
      default: { type: ["integer", "null"], minimum: 1, maximum: 5, default: 2 },
    },
  } }], 10_000);
  expect(tool.description).toHaveLength(400);
  expect(tool.inputSchema).toEqual({ type: "object", required: ["pattern"], properties: {
    pattern: { type: "string", description: `${"n".repeat(97)}...` },
    default: { type: ["integer", "null"] },
  } });
});

it("keeps the completion tools and leaves out the least essential ones when the catalog is too large", () => {
  const catalog = [bulky("hire_agent", 9_000), bulky("update_routine", 9_000), bulky("list_people", 200),
    bulky("get_task", 2_000), bulky("paperclip_block", 6_000), bulky("paperclip_finish", 6_000)];
  const served = fitServedTools(catalog, 16_000);
  // Original order, essentials first in, then the smallest extras that still fit.
  expect(served.map(tool => tool.name)).toEqual(["list_people", "get_task", "paperclip_block", "paperclip_finish"]);
  expect(served.reduce((total, tool) => total + servedToolBytes(tool), 0)).toBeLessThanOrEqual(16_000);
  // A catalog that already fits is listed whole.
  expect(fitServedTools(catalog, 100_000).map(tool => tool.name)).toEqual(catalog.map(tool => tool.name));
});

it("lists a fitted catalog for a budgeted client while still admitting and validating unlisted tools", async () => {
  const tools = [bulky("hire_agent", ANTIGRAVITY_SERVED_TOOL_BUDGET_BYTES), { name: "get_task", description: "Read a task",
    inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string", minLength: 3 } } } }];
  const calls: string[] = [];
  const bridge = await startRunnerToolBridge({ tools, servedToolBudgetBytes: ANTIGRAVITY_SERVED_TOOL_BUDGET_BYTES,
    handler: async call => { calls.push(call.tool); return { ok: true }; } });
  bridges.push(bridge);
  const listed = (await rpc(bridge, { id: 1, method: "tools/list" })).result.tools!;
  expect(listed.map(tool => tool.name)).toEqual(["get_task", "paperclip_finish", "paperclip_block"]);
  expect(listed[0]!.inputSchema).toEqual({ type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" } } });
  // The stripped minLength is still enforced by the Runner.
  const refused = await rpc(bridge, { id: 2, method: "tools/call", params: { name: "get_task", arguments: { id: "x" } } });
  expect(refused.result.isError).toBe(true);
  const accepted = await rpc(bridge, { id: 3, method: "tools/call", params: { name: "get_task", arguments: { id: "task-1" } } });
  expect(accepted.result.isError).not.toBe(true);
  expect(calls).toEqual(["get_task"]);

  const unbudgeted = await startRunnerToolBridge({ tools, handler: async () => ({ ok: true }) });
  bridges.push(unbudgeted);
  expect((await rpc(unbudgeted, { id: 1, method: "tools/list" })).result.tools!.map(tool => tool.name)).toContain("hire_agent");
});
