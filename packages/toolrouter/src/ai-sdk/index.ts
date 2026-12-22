/**
 * ToolRouter for the Vercel AI SDK: keep your `tool()` definitions out of the model's prompt. The model
 * gets `route_task` (and `find_tools`); the router picks the right tool, fills its arguments and runs it.
 */
import { asSchema, tool, type ToolSet } from "ai";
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

export const CLIENT_NAME = "vercel-ai";
/** The package version, sent in `X-ToolRouter-Client` beside the client name. */
export { VERSION };

export interface RouterToolsOptions extends RoutedOptions {
  /** Also expose `find_tools`. Default true. */
  findTools?: boolean;
  /** Mark tools as `read` or `write` by name; writes get a stricter confidence cutoff. */
  kinds?: Record<string, "read" | "write">;
}

export interface ToolRouterBundle {
  /** Pass as `tools` to `generateText` / `streamText` / `ToolLoopAgent` instead of the original set. */
  tools: ToolSet;
  toolset: RoutedToolset;
  /** Savings so far in this process (est.). */
  stats(): SavingsTotals;
}

/** The AI SDK tools as the router sees them (those without an `execute` are skipped). */
export async function hide(tools: ToolSet, kinds: Record<string, "read" | "write"> = {}): Promise<HiddenTool[]> {
  const out: HiddenTool[] = [];
  for (const [name, t] of Object.entries(tools)) {
    const exec = (t as { execute?: (input: any, options: any) => unknown }).execute;
    if (!exec) continue;
    const schema = (t as { inputSchema?: unknown }).inputSchema;
    const parameters = schema ? ((await asSchema(schema as never).jsonSchema) as Record<string, unknown>) : undefined;
    out.push({
      name,
      description: (t as { description?: string }).description ?? name,
      parameters,
      kind: kinds[name],
      run: async (args) => {
        const r = await exec(args, { toolCallId: `toolrouter-${name}`, messages: [] });
        return isAsyncIterable(r) ? lastOf(r) : r;
      },
    });
  }
  return out;
}

/**
 * Wrap `tools` behind the router: returns `{ route_task, find_tools }` as an AI SDK tool set, plus the
 * savings tally. Async because AI SDK schemas may resolve their JSON Schema lazily.
 */
export async function createToolRouter(tools: ToolSet, opts: RouterToolsOptions = {}): Promise<ToolRouterBundle> {
  const find = opts.findTools ?? true;
  const toolset = new RoutedToolset(await hide(tools, opts.kinds), opts, CLIENT_NAME, VERSION, find);
  const set: ToolSet = {
    route_task: tool({
      description: ROUTE_TASK_DESCRIPTION,
      inputSchema: z.object({
        task: z.string().describe("The task in plain words, with the app and every value it needs"),
        context: z.string().optional().describe("Recent conversation that helps fill arguments"),
      }),
      execute: async ({ task, context }) => (await toolset.route(task, context)).text,
    }),
  };
  if (find) {
    set.find_tools = tool({
      description: FIND_TOOLS_DESCRIPTION,
      inputSchema: z.object({ query: z.string().describe("What you want to do") }),
      execute: async ({ query }) => toolset.find(query),
    });
  }
  return { tools: set, toolset, stats: () => toolset.stats() };
}

/** `{ route_task, find_tools }` over `tools`. */
export async function routerTools(tools: ToolSet, opts: RouterToolsOptions = {}): Promise<ToolSet> {
  return (await createToolRouter(tools, opts)).tools;
}

/** Just `{ route_task }` over `tools`. */
export async function routerTool(tools: ToolSet, opts: RouterToolsOptions = {}): Promise<ToolSet> {
  return (await createToolRouter(tools, { ...opts, findTools: false })).tools;
}

function isAsyncIterable(v: unknown): v is AsyncIterable<unknown> {
  return typeof v === "object" && v !== null && Symbol.asyncIterator in v;
}
async function lastOf(it: AsyncIterable<unknown>): Promise<unknown> {
  let last: unknown;
  for await (const v of it) last = v;
  return last;
}
