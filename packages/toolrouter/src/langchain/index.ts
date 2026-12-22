/**
 * ToolRouter for LangChain.js: keep your tools out of the model's prompt. The model gets `route_task`
 * (and `find_tools`); the router picks the right LangChain tool, fills its arguments and runs it.
 */
import type { StructuredToolInterface } from "@langchain/core/tools";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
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

export const CLIENT_NAME = "langchain";
/** The package version, sent in `X-ToolRouter-Client` beside the client name. */
export { VERSION };

export interface RouterToolOptions extends RoutedOptions {
  /** Also expose `find_tools`. Default true (`routerTool` never does). */
  findTools?: boolean;
  /** Mark tools as `read` or `write` by name; writes get a stricter confidence cutoff. */
  kinds?: Record<string, "read" | "write">;
  /** Tool name given to the model. Default `route_task`. */
  name?: string;
}

export interface ToolRouterBundle {
  /** Give these to your model/agent instead of the original tools. */
  tools: StructuredToolInterface[];
  toolset: RoutedToolset;
  /** Savings so far in this process (est.). */
  stats(): SavingsTotals;
}

/** A LangChain tool as the router sees it. */
export function hide(tool: StructuredToolInterface, kinds: Record<string, "read" | "write"> = {}): HiddenTool {
  return {
    name: tool.name,
    description: tool.description,
    parameters: toJsonSchema(tool.schema as never) as Record<string, unknown>,
    kind: kinds[tool.name],
    run: (args) => tool.invoke(args),
  };
}

/** Wrap `tools` behind the router: returns `route_task` (and `find_tools`) plus the savings tally. */
export function createToolRouter(tools: StructuredToolInterface[], opts: RouterToolOptions = {}): ToolRouterBundle {
  const find = opts.findTools ?? true;
  const toolset = new RoutedToolset(tools.map((t) => hide(t, opts.kinds)), opts, CLIENT_NAME, VERSION, find);
  const route = new DynamicStructuredTool({
    name: opts.name ?? "route_task",
    description: ROUTE_TASK_DESCRIPTION,
    schema: z.object({
      task: z.string().describe("The task in plain words, with the app and every value it needs"),
      context: z.string().optional().describe("Recent conversation that helps fill arguments"),
    }),
    func: async ({ task, context }) => (await toolset.route(task, context)).text,
  });
  const out: StructuredToolInterface[] = [route];
  if (find) {
    out.push(
      new DynamicStructuredTool({
        name: "find_tools",
        description: FIND_TOOLS_DESCRIPTION,
        schema: z.object({ query: z.string().describe("What you want to do") }),
        func: async ({ query }) => toolset.find(query),
      }),
    );
  }
  return { tools: out, toolset, stats: () => toolset.stats() };
}

/** The single `route_task` tool over `tools`. */
export function routerTool(tools: StructuredToolInterface[], opts: RouterToolOptions = {}): StructuredToolInterface {
  return createToolRouter(tools, { ...opts, findTools: false }).tools[0]!;
}

/** `route_task` and `find_tools` over `tools`. */
export function routerTools(tools: StructuredToolInterface[], opts: RouterToolOptions = {}): StructuredToolInterface[] {
  return createToolRouter(tools, opts).tools;
}
