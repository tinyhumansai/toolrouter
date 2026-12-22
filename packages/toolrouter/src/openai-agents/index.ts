/**
 * ToolRouter for the OpenAI Agents SDK (JS): keep your function tools out of the agent's prompt. The
 * agent gets `route_task` (and `find_tools`); the router picks the right tool, fills its arguments and
 * runs it. Only function tools are routed; hosted tools (web search, MCP, ...) stay as they are.
 */
import { RunContext, tool, type FunctionTool } from "@openai/agents";
import { z } from "zod";
import {
  FIND_TOOLS_DESCRIPTION,
  ROUTE_TASK_DESCRIPTION,
  RoutedToolset,
  type HiddenTool,
  type RoutedOptions,
  type SavingsTotals,
} from "../routed.js";
import { VERSION } from "../version.js";

export { RoutedToolset, estimateTokens } from "../routed.js";
export type { HiddenTool, RoutedOptions, RouteResult, SavingsTotals } from "../routed.js";

export const CLIENT_NAME = "openai-agents";
/** The package version, sent in `X-ToolRouter-Client` beside the client name. */
export { VERSION };

export interface RouterToolsOptions extends RoutedOptions {
  /** Also expose `find_tools`. Default true. */
  findTools?: boolean;
  /** Mark tools as `read` or `write` by name; writes get a stricter confidence cutoff. */
  kinds?: Record<string, "read" | "write">;
}

export interface ToolRouterBundle {
  /** Pass as `tools` of the `Agent` instead of the original function tools. */
  tools: FunctionTool<any, any, any>[];
  toolset: RoutedToolset;
  /** Savings so far in this process (est.). */
  stats(): SavingsTotals;
}

/** A function tool as the router sees it. */
export function hide(t: FunctionTool<any, any, any>, kinds: Record<string, "read" | "write"> = {}): HiddenTool {
  return {
    name: t.name,
    description: t.description,
    parameters: t.parameters as Record<string, unknown>,
    kind: kinds[t.name],
    run: async (args) => {
      const out = await t.invoke(new RunContext(), JSON.stringify(args));
      return out;
    },
  };
}

/** Wrap function tools behind the router: `route_task` (and `find_tools`) plus the savings tally. */
export function createToolRouter(tools: FunctionTool<any, any, any>[], opts: RouterToolsOptions = {}): ToolRouterBundle {
  const find = opts.findTools ?? true;
  const toolset = new RoutedToolset(tools.map((t) => hide(t, opts.kinds)), opts, CLIENT_NAME, VERSION, find);
  const out: FunctionTool<any, any, any>[] = [
    tool({
      name: "route_task",
      description: ROUTE_TASK_DESCRIPTION,
      parameters: z.object({
        task: z.string().describe("The task in plain words, with the app and every value it needs"),
        context: z.string().nullable().describe("Recent conversation that helps fill arguments, or null"),
      }),
      execute: async ({ task, context }) => (await toolset.route(task, context ?? undefined)).text,
    }),
  ];
  if (find) {
    out.push(
      tool({
        name: "find_tools",
        description: FIND_TOOLS_DESCRIPTION,
        parameters: z.object({ query: z.string().describe("What you want to do") }),
        execute: async ({ query }) => toolset.find(query),
      }),
    );
  }
  return { tools: out, toolset, stats: () => toolset.stats() };
}

/** `route_task` and `find_tools` over `tools`. */
export function routerTools(tools: FunctionTool<any, any, any>[], opts: RouterToolsOptions = {}): FunctionTool<any, any, any>[] {
  return createToolRouter(tools, opts).tools;
}

/** Just `route_task` over `tools`. */
export function routerTool(tools: FunctionTool<any, any, any>[], opts: RouterToolsOptions = {}): FunctionTool<any, any, any> {
  return createToolRouter(tools, { ...opts, findTools: false }).tools[0]!;
}
