/**
 * ToolRouter for the Anthropic SDK (`@anthropic-ai/sdk`): keep your tool definitions out of the
 * model's prompt. The model gets `route_task` (and `find_tools`); the router picks the right tool,
 * fills its arguments and your own code runs it.
 *
 * Three ways to use the bundle: pass `bundle.tools` to `client.beta.messages.toolRunner`, send
 * `bundle.definitions` to `messages.create` and answer tool_use blocks with `bundle.handle`, or let
 * `runAgent` do that loop.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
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

export const CLIENT_NAME = "anthropic";
/** The package version, sent in `X-ToolRouter-Client` beside the client name. */
export { VERSION };

/**
 * A tool you would otherwise give the model: an Anthropic tool definition plus `run`. This is also the
 * shape of `betaTool(...)` / `betaZodTool(...)` results, which can be passed as they are.
 */
export interface AnthropicToolDef {
  name: string;
  description?: string;
  input_schema?: Record<string, unknown>;
  /** camelCase alias for `input_schema`. */
  inputSchema?: Record<string, unknown>;
  run(args: any, context?: unknown): unknown | Promise<unknown>;
}

export interface RouterToolsOptions extends RoutedOptions {
  /** Also expose `find_tools`. Default true. */
  findTools?: boolean;
  /** Mark tools as `read` or `write` by name; writes get a stricter confidence cutoff. */
  kinds?: Record<string, "read" | "write">;
}

/** A `tool_use` content block (or anything with an id, name and input). */
export interface ToolUseLike {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

export interface ToolRouterBundle {
  /** Runnable tools for `client.beta.messages.toolRunner({ tools })`. */
  tools: BetaRunnableTool[];
  /** Plain tool definitions (`name`, `description`, `input_schema`) for `messages.create({ tools })`. */
  definitions: Array<{ name: string; description: string; input_schema: { type: "object"; [k: string]: unknown } }>;
  toolset: RoutedToolset;
  /** Answer one `tool_use` block of the model with a `tool_result` block. */
  handle(use: ToolUseLike): Promise<ToolResultBlock>;
  /** Answer every `route_task` / `find_tools` tool_use block in a message's `content`. */
  handleAll(content: ReadonlyArray<{ type: string }>): Promise<ToolResultBlock[]>;
  /** Savings so far in this process (est.). */
  stats(): SavingsTotals;
}

/** An Anthropic tool as the router sees it. */
export function hide(t: AnthropicToolDef, kinds: Record<string, "read" | "write"> = {}): HiddenTool {
  return {
    name: t.name,
    description: t.description ?? t.name,
    parameters: t.input_schema ?? t.inputSchema,
    kind: kinds[t.name],
    run: async (args) => t.run(args),
  };
}

/** Wrap `tools` behind the router: `route_task` (and `find_tools`) plus the savings tally. */
export function createToolRouter(tools: AnthropicToolDef[], opts: RouterToolsOptions = {}): ToolRouterBundle {
  const find = opts.findTools ?? true;
  const toolset = new RoutedToolset(tools.map((t) => hide(t, opts.kinds)), opts, CLIENT_NAME, VERSION, find);

  const routeTask = betaTool({
    name: "route_task",
    description: ROUTE_TASK_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "The task in plain words, with the app and every value it needs" },
        context: { type: "string", description: "Recent conversation that helps fill arguments" },
      },
      required: ["task"],
    },
    run: async (a) => (await toolset.route(String(a.task), a.context)).text,
  });
  const out: BetaRunnableTool[] = [routeTask];
  if (find) {
    out.push(
      betaTool({
        name: "find_tools",
        description: FIND_TOOLS_DESCRIPTION,
        inputSchema: {
          type: "object",
          properties: { query: { type: "string", description: "What you want to do" } },
          required: ["query"],
        },
        run: async (a) => toolset.find(String(a.query)),
      }),
    );
  }
  const byName = new Map(out.map((t) => [t.name, t]));
  const definitions = out.map((t) => ({
    name: t.name,
    description: (t as { description?: string }).description ?? t.name,
    input_schema: (t as { input_schema: any }).input_schema,
  }));

  const handle = async (use: ToolUseLike): Promise<ToolResultBlock> => {
    const tool = byName.get(use.name);
    if (!tool) return { type: "tool_result", tool_use_id: use.id, content: `Unknown tool ${use.name}`, is_error: true };
    try {
      const content = await tool.run(use.input as never);
      return { type: "tool_result", tool_use_id: use.id, content: typeof content === "string" ? content : JSON.stringify(content) };
    } catch (e) {
      return { type: "tool_result", tool_use_id: use.id, content: `Error: ${(e as Error).message}`, is_error: true };
    }
  };
  const handleAll = (content: ReadonlyArray<{ type: string }>) =>
    Promise.all(content.filter((b) => b.type === "tool_use").map((b) => handle(b as unknown as ToolUseLike)));

  return { tools: out, definitions, toolset, handle, handleAll, stats: () => toolset.stats() };
}

/** `route_task` and `find_tools` over `tools`, as runnable tools. */
export function routerTools(tools: AnthropicToolDef[], opts: RouterToolsOptions = {}): BetaRunnableTool[] {
  return createToolRouter(tools, opts).tools;
}

/** Just `route_task` over `tools`. */
export function routerTool(tools: AnthropicToolDef[], opts: RouterToolsOptions = {}): BetaRunnableTool {
  return createToolRouter(tools, { ...opts, findTools: false }).tools[0]!;
}

export interface RunAgentParams {
  model: string;
  max_tokens?: number;
  system?: string;
  /** The conversation so far (a string is one user message). */
  messages: string | Array<{ role: "user" | "assistant"; content: any }>;
  /** Give up after this many model calls. Default 6. */
  maxTurns?: number;
}

/**
 * A small tool-use loop over `client.messages.create`: send the router tools, answer each tool_use with
 * the bundle, repeat until the model stops asking. Returns the final message and the whole conversation.
 */
export async function runAgent(client: Anthropic, bundle: ToolRouterBundle, params: RunAgentParams) {
  const messages: Array<{ role: "user" | "assistant"; content: any }> =
    typeof params.messages === "string" ? [{ role: "user", content: params.messages }] : [...params.messages];
  let last: Anthropic.Message | undefined;
  for (let turn = 0; turn < (params.maxTurns ?? 6); turn++) {
    last = await client.messages.create({
      model: params.model,
      max_tokens: params.max_tokens ?? 1024,
      ...(params.system ? { system: params.system } : {}),
      tools: bundle.definitions as Anthropic.Tool[],
      messages: messages as Anthropic.MessageParam[],
    });
    messages.push({ role: "assistant", content: last.content });
    const results = await bundle.handleAll(last.content);
    if (results.length === 0) break;
    messages.push({ role: "user", content: results });
  }
  const text = (last?.content ?? []).flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  return { message: last!, messages, text };
}
