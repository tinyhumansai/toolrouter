/**
 * ToolRouter for Mastra: keep your tools out of the agent's prompt. The agent gets `route_task`
 * (and `find_tools`) as Mastra tools; the router picks the right Mastra tool, fills its arguments and
 * the adapter runs it with your own code.
 */
import { createTool } from "@mastra/core/tools";
import { standardSchemaToJSONSchema } from "@mastra/core/schema";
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

export const CLIENT_NAME = "mastra";
/** The package version, sent in `X-ToolRouter-Client` beside the client name. */
export { VERSION };

/** A Mastra tool map (what `Agent({ tools })` takes). */
export type MastraTools = Record<string, any>;

export interface RouterToolOptions extends RoutedOptions {
  /** Also expose `find_tools`. Default true (`routerTool` never does). */
  findTools?: boolean;
  /** Mark tools as `read` or `write` by name; writes get a stricter confidence cutoff. */
  kinds?: Record<string, "read" | "write">;
}

export interface ToolRouterBundle {
  /** Pass as `tools` of the Mastra `Agent` instead of the original set. */
  tools: MastraTools;
  toolset: RoutedToolset;
  /** Savings so far in this process (est.). */
  stats(): SavingsTotals;
}

/** The Mastra tools as the router sees them (tools without an `execute` are skipped). */
export function hide(tools: MastraTools, kinds: Record<string, "read" | "write"> = {}): HiddenTool[] {
  const out: HiddenTool[] = [];
  for (const [name, t] of Object.entries(tools)) {
    if (typeof t?.execute !== "function") continue;
    out.push({
      name,
      description: t.description ?? name,
      parameters: t.inputSchema ? (standardSchemaToJSONSchema(t.inputSchema) as Record<string, unknown>) : undefined,
      kind: kinds[name],
      run: async (args) => {
        const r = await t.execute(args, {});
        // Mastra returns a ValidationError object (not a throw) when the arguments fail the schema.
        if (r && typeof r === "object" && (r as { error?: boolean }).error === true) {
          throw new Error((r as { message?: string }).message ?? "invalid arguments");
        }
        return r;
      },
    });
  }
  return out;
}

/** Wrap `tools` behind the router: `route_task` (and `find_tools`) as Mastra tools, plus the savings tally. */
export function createToolRouter(tools: MastraTools, opts: RouterToolOptions = {}): ToolRouterBundle {
  const find = opts.findTools ?? true;
  const toolset = new RoutedToolset(hide(tools, opts.kinds), opts, CLIENT_NAME, VERSION, find);
  const set: MastraTools = {
    route_task: createTool({
      id: "route_task",
      description: ROUTE_TASK_DESCRIPTION,
      inputSchema: z.object({
        task: z.string().describe("The task in plain words, with the app and every value it needs"),
        context: z.string().optional().describe("Recent conversation that helps fill arguments"),
      }),
      execute: async ({ task, context }) => (await toolset.route(task, context)).text,
    }),
  };
  if (find) {
    set.find_tools = createTool({
      id: "find_tools",
      description: FIND_TOOLS_DESCRIPTION,
      inputSchema: z.object({ query: z.string().describe("What you want to do") }),
      execute: async ({ query }) => toolset.find(query),
    });
  }
  return { tools: set, toolset, stats: () => toolset.stats() };
}

/** `{ route_task, find_tools }` over `tools`. */
export function routerTools(tools: MastraTools, opts: RouterToolOptions = {}): MastraTools {
  return createToolRouter(tools, opts).tools;
}

/** Just `{ route_task }` over `tools`. */
export function routerTool(tools: MastraTools, opts: RouterToolOptions = {}): MastraTools {
  return createToolRouter(tools, { ...opts, findTools: false }).tools;
}
