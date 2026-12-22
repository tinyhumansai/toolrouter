/**
 * ToolRouter for Genkit: keep your Genkit tools out of the model's prompt. The model gets `route_task`
 * (and `find_tools`); the router picks the right tool, fills its arguments and runs it with your code.
 */
import type { Genkit } from "genkit";
import { toToolDefinition, type ToolAction } from "genkit/tool";
import { z } from "genkit";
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

export const CLIENT_NAME = "genkit";
/** The package version, sent in `X-ToolRouter-Client` beside the client name. */
export { VERSION };

export interface RouterToolOptions extends RoutedOptions {
  /** Also expose `find_tools`. Default true. */
  findTools?: boolean;
  /** Mark tools as `read` or `write` by name; writes get a stricter confidence cutoff. */
  kinds?: Record<string, "read" | "write">;
}

export interface ToolRouterBundle {
  /** Pass as `tools` to `ai.generate` instead of the original tools. */
  tools: ToolAction[];
  toolset: RoutedToolset;
  /** Savings so far in this process (est.). */
  stats(): SavingsTotals;
}

/** A Genkit tool as the router sees it. */
export function hide(tool: ToolAction, kinds: Record<string, "read" | "write"> = {}): HiddenTool {
  const def = toToolDefinition(tool);
  return {
    name: def.name,
    description: def.description,
    parameters: (def.inputSchema ?? undefined) as Record<string, unknown> | undefined,
    kind: kinds[def.name],
    run: (args) => tool(args),
  };
}

/**
 * Wrap `tools` behind the router: defines `route_task` (and `find_tools`) on `ai` and returns them with
 * the savings tally. Give `bundle.tools` to `ai.generate` instead of `tools`.
 */
export function createToolRouter(ai: Genkit, tools: ToolAction[], opts: RouterToolOptions = {}): ToolRouterBundle {
  const find = opts.findTools ?? true;
  const toolset = new RoutedToolset(tools.map((t) => hide(t, opts.kinds)), opts, CLIENT_NAME, VERSION, find);
  const out: ToolAction[] = [
    ai.defineTool(
      {
        name: "route_task",
        description: ROUTE_TASK_DESCRIPTION,
        inputSchema: z.object({
          task: z.string().describe("The task in plain words, with the app and every value it needs"),
          context: z.string().optional().describe("Recent conversation that helps fill arguments"),
        }),
        outputSchema: z.string(),
      },
      async ({ task, context }) => (await toolset.route(task, context)).text,
    ),
  ];
  if (find) {
    out.push(
      ai.defineTool(
        {
          name: "find_tools",
          description: FIND_TOOLS_DESCRIPTION,
          inputSchema: z.object({ query: z.string().describe("What you want to do") }),
          outputSchema: z.string(),
        },
        async ({ query }) => toolset.find(query),
      ),
    );
  }
  return { tools: out, toolset, stats: () => toolset.stats() };
}

/** `route_task` and `find_tools` over `tools`. */
export function routerTools(ai: Genkit, tools: ToolAction[], opts: RouterToolOptions = {}): ToolAction[] {
  return createToolRouter(ai, tools, opts).tools;
}

/** Just `route_task` over `tools`. */
export function routerTool(ai: Genkit, tools: ToolAction[], opts: RouterToolOptions = {}): ToolAction {
  return createToolRouter(ai, tools, { ...opts, findTools: false }).tools[0]!;
}
