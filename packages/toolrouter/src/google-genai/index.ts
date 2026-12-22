/**
 * ToolRouter for the Google Gen AI SDK (`@google/genai`): keep your function declarations out of the
 * model's prompt. The model gets `route_task` (and `find_tools`); the router picks the right function,
 * fills its arguments and your own code runs it.
 *
 * `bundle.tool` is a `CallableTool`: put it in `config.tools` and the SDK's automatic function calling
 * runs the loop. Or send `bundle.declarations` yourself and answer `functionCall`s with `bundle.handle`.
 */
import type { CallableTool, FunctionCall, FunctionDeclaration, Part, Tool } from "@google/genai";
import {
  FIND_SCHEMA,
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

export const CLIENT_NAME = "google-genai";
/** The package version, sent in `X-ToolRouter-Client` beside the client name. */
export { VERSION };

/** A function you would otherwise declare to the model: a `FunctionDeclaration` plus `run`. */
export interface GenAIFunction {
  name: string;
  description?: string;
  /** JSON Schema of the arguments (`parametersJsonSchema` is accepted as an alias). */
  parameters?: Record<string, unknown>;
  parametersJsonSchema?: Record<string, unknown>;
  run(args: Record<string, any>): unknown | Promise<unknown>;
}

export interface RouterToolsOptions extends RoutedOptions {
  /** Also expose `find_tools`. Default true. */
  findTools?: boolean;
  /** Mark functions as `read` or `write` by name; writes get a stricter confidence cutoff. */
  kinds?: Record<string, "read" | "write">;
}

export interface ToolRouterBundle {
  /** Pass in `config.tools` of `ai.models.generateContent` / `ai.chats.create` for automatic function calling. */
  tool: CallableTool;
  /** The same two functions as declarations, for a manual loop. */
  declarations: FunctionDeclaration[];
  /** `[{ functionDeclarations }]`, ready for `config.tools` in a manual loop. */
  tools: Tool[];
  toolset: RoutedToolset;
  /** Answer one `functionCall` with a `functionResponse` part. */
  handle(call: FunctionCall): Promise<Part>;
  /** Answer every `route_task` / `find_tools` call. */
  handleAll(calls: FunctionCall[]): Promise<Part[]>;
  /** Savings so far in this process (est.). */
  stats(): SavingsTotals;
}

/** A function as the router sees it. */
export function hide(f: GenAIFunction, kinds: Record<string, "read" | "write"> = {}): HiddenTool {
  return {
    name: f.name,
    description: f.description ?? f.name,
    parameters: f.parametersJsonSchema ?? f.parameters,
    kind: kinds[f.name],
    run: async (args) => f.run(args),
  };
}

/** Wrap `functions` behind the router: `route_task` (and `find_tools`) plus the savings tally. */
export function createToolRouter(functions: GenAIFunction[], opts: RouterToolsOptions = {}): ToolRouterBundle {
  const find = opts.findTools ?? true;
  const toolset = new RoutedToolset(functions.map((f) => hide(f, opts.kinds)), opts, CLIENT_NAME, VERSION, find);

  const declarations: FunctionDeclaration[] = [
    {
      name: "route_task",
      description: ROUTE_TASK_DESCRIPTION,
      parametersJsonSchema: {
        type: "object",
        properties: {
          task: { type: "string", description: "The task in plain words, with the app and every value it needs" },
          context: { type: "string", description: "Recent conversation that helps fill arguments" },
        },
        required: ["task"],
      },
    },
  ];
  if (find) declarations.push({ name: "find_tools", description: FIND_TOOLS_DESCRIPTION, parametersJsonSchema: FIND_SCHEMA });

  const handle = async (call: FunctionCall): Promise<Part> => {
    const args = (call.args ?? {}) as Record<string, any>;
    let response: Record<string, unknown>;
    try {
      if (call.name === "route_task") response = { output: (await toolset.route(String(args.task), args.context)).text };
      else if (call.name === "find_tools" && find) response = { output: await toolset.find(String(args.query)) };
      else response = { error: `Unknown function ${call.name}` };
    } catch (e) {
      response = { error: (e as Error).message };
    }
    return { functionResponse: { ...(call.id ? { id: call.id } : {}), name: call.name ?? "", response } };
  };
  const handleAll = (calls: FunctionCall[]) => Promise.all(calls.map(handle));
  const tools: Tool[] = [{ functionDeclarations: declarations }];
  const tool: CallableTool = { tool: async () => tools[0]!, callTool: handleAll };

  return { tool, declarations, tools, toolset, handle, handleAll, stats: () => toolset.stats() };
}

/** The `CallableTool` for `config.tools` (automatic function calling) over `functions`. */
export function routerTool(functions: GenAIFunction[], opts: RouterToolsOptions = {}): CallableTool {
  return createToolRouter(functions, opts).tool;
}
