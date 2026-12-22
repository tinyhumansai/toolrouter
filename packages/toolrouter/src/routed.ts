/**
 * Framework-neutral core of the ToolRouter adapters: hide a set of tools from the model, route a task
 * in plain words to the one tool call that does it, run it, and keep a running savings tally.
 * Shared by every framework subpath (`@tinyhumansai/toolrouter/<framework>`); imports no framework.
 */
import {
  RouterSession,
  ToolRouter,
  act,
  type Decision,
  type JsonSchema,
  type RouteRequest,
  type Tool,
} from "./index.js";
import { localNow } from "./time.js";

/** A tool the model no longer sees: the router's view of it plus how to run it. */
export interface HiddenTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters?: JsonSchema;
  integration?: string;
  kind?: "read" | "write";
  run(args: Record<string, unknown>): Promise<unknown>;
}

export interface RoutedOptions {
  /** `trk_…` key. Default `TOOLROUTER_API_KEY`. */
  apiKey?: string;
  /** API root. Default `TOOLROUTER_URL`, else the hosted router. */
  baseUrl?: string;
  /** Your own client; the `X-ToolRouter-Client` header is then yours to set. */
  client?: ToolRouter;
  /** Injected `fetch` (tests). */
  fetch?: typeof fetch;
  /** Which routed calls to run: `all` (default), `reads` (writes come back for you to confirm) or `none`. */
  execute?: "all" | "reads" | "none";
  /** Shortlist size the router decides over. */
  k?: number;
  /** Savings inputs, see https://toolrouter.tinyhumans.ai/docs/Savings. */
  frontierReads?: number;
  frontierModel?: string;
  inputUsdPerMtok?: number;
  /** Tokens of the router tools that replace the hidden ones. Default: measured from their definitions. */
  replacementTokens?: number;
  /** Called after every route with its outcome and the savings so far. */
  onRoute?: (r: RouteResult, totals: SavingsTotals) => void;
}

export interface SavingsTotals {
  routes: number;
  /** `call` and `clarify` decisions (the ones that count). */
  counted: number;
  /** Tokens of tool definitions kept out of the prompt, per frontier read. */
  contextTokens: number;
  tokensSaved: number;
  costSavedUsd: number;
}

export interface RouteResult {
  /** What to give the model. */
  text: string;
  status: "executed" | "failed" | "proposed" | "clarify" | "agent";
  tool?: string;
  decision: Decision;
  tokensSaved: number;
  costSavedUsd: number;
}

/** 4 characters per token over the JSON of each definition, the same estimate the router server uses. */
export function estimateTokens(tools: Array<{ name: string; description: string; parameters?: JsonSchema }>): number {
  const chars = tools.reduce(
    (n, t) => n + JSON.stringify({ name: t.name, description: t.description, input_schema: t.parameters ?? {} }).length,
    0,
  );
  return Math.ceil(chars / 4);
}

export const TASK_SCHEMA: JsonSchema = {
  type: "object",
  properties: { task: { type: "string" }, context: { type: "string" } },
  required: ["task"],
};
export const ROUTE_TASK_DESCRIPTION =
  "Do a task with your connected tools, described in plain words. Name the app (e.g. Google Calendar) and give " +
  "every value it needs: names, ids, dates, the full text of a message. Copy field, column and label names " +
  "exactly as earlier results show them. If a needed detail is unknown, ask the user first. " +
  "The router picks the right tool, fills its arguments and runs it. " +
  "If it answers with a question, ask the user. Call it once per task.";
export const FIND_TOOLS_DESCRIPTION =
  "List the connected tools that could do a task (names and descriptions), without running anything.";
export const FIND_SCHEMA: JsonSchema = {
  type: "object",
  properties: { query: { type: "string" } },
  required: ["query"],
};

export class RoutedToolset {
  readonly tools: Map<string, HiddenTool>;
  readonly session: RouterSession;
  /** Tokens of the hidden definitions (what the model no longer reads). */
  readonly contextTokens: number;
  readonly replacementTokens: number;
  private tally: SavingsTotals;

  constructor(
    tools: HiddenTool[],
    private readonly opts: RoutedOptions,
    private readonly clientName: string,
    clientVersion: string,
    withFind = true,
  ) {
    if (tools.length === 0) throw new Error("toolrouter: no tools to route");
    this.tools = new Map(tools.map((t) => [t.name, t]));
    const client =
      opts.client ??
      new ToolRouter({
        apiKey: opts.apiKey,
        baseUrl: opts.baseUrl,
        fetch: opts.fetch,
        headers: { "X-ToolRouter-Client": `${clientName}/${clientVersion}` },
      });
    const wire: Tool[] = tools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters ?? { type: "object", properties: {} },
      ...(t.integration ? { integration: t.integration } : {}),
      ...(t.kind ? { kind: t.kind } : {}),
    }));
    this.session = new RouterSession(client, wire, { metadata: { client: clientName } });
    this.contextTokens = estimateTokens(tools);
    this.replacementTokens =
      opts.replacementTokens ??
      estimateTokens([
        { name: "route_task", description: ROUTE_TASK_DESCRIPTION, parameters: TASK_SCHEMA },
        ...(withFind ? [{ name: "find_tools", description: FIND_TOOLS_DESCRIPTION, parameters: FIND_SCHEMA }] : []),
      ]);
    this.tally = { routes: 0, counted: 0, contextTokens: this.contextTokens, tokensSaved: 0, costSavedUsd: 0 };
  }

  /** Savings so far in this process (est.). */
  stats(): SavingsTotals {
    return { ...this.tally };
  }

  /** Route a task and run the tool the router picks. Router errors throw. */
  async route(task: string, context?: string): Promise<RouteResult> {
    const reads = this.opts.frontierReads ?? 2;
    const price = this.opts.inputUsdPerMtok ?? 3;
    const req: Record<string, unknown> = {
      task,
      ...(context ? { context } : {}),
      now: localNow(),
      ...(this.opts.k ? { options: { k: this.opts.k } } : {}),
      baseline: {
        client: this.clientName,
        context_tokens: this.contextTokens,
        replacement_tokens: this.replacementTokens,
        frontier_reads: reads,
        ...(this.opts.frontierModel ? { frontier_model: this.opts.frontierModel } : {}),
        input_usd_per_mtok: price,
      },
    };
    const decision = await this.session.route(req as unknown as RouteRequest);
    const outcome = await act(decision, {
      execute: (name, args) => this.tools.get(name)!.run(args),
      canExecute: (name) => this.tools.has(name),
      policy: this.opts.execute ?? "all",
    });
    // Server-computed savings when present (0.5+), else the same formula locally.
    const sv = (decision as { savings?: { tokens_saved?: number; cost_saved_usd?: number } }).savings;
    const counts = decision.decision !== "agent";
    const tokensSaved = sv?.tokens_saved ?? (counts ? Math.max(0, this.contextTokens - this.replacementTokens) * reads : 0);
    const costSavedUsd = sv?.cost_saved_usd ?? (tokensSaved * price) / 1e6;
    this.tally.routes++;
    if (counts) this.tally.counted++;
    this.tally.tokensSaved += tokensSaved;
    this.tally.costSavedUsd += costSavedUsd;

    let text: string;
    switch (outcome.status) {
      case "executed":
        text = stringify(outcome.result);
        break;
      case "failed":
        text = `Error running ${outcome.tool}: ${outcome.error}`;
        break;
      case "proposed":
        text = `Not run (${outcome.reason}). Ask the user to confirm, then do it yourself: ${outcome.tool} ${JSON.stringify(outcome.args)}`;
        break;
      case "clarify":
        text = `Need more information: ${outcome.question}`;
        break;
      default:
        text =
          "No single tool does this. Split the task into smaller steps, or use find_tools to see what is available" +
          (outcome.tools.length ? ` (closest: ${outcome.tools.join(", ")}).` : ".");
    }
    const result: RouteResult = {
      text,
      status: outcome.status,
      tool: "tool" in outcome ? outcome.tool : undefined,
      decision,
      tokensSaved,
      costSavedUsd,
    };
    this.opts.onRoute?.(result, this.stats());
    return result;
  }

  /** The tools that could do `query`: the router's ranking, no model call, no execution. */
  async find(query: string, k = 8): Promise<string> {
    const s = await this.session.shortlist({ task: query, k });
    return s.tools.map((t) => `${t.name}: ${t.description}`).join("\n") || "No matching tools.";
  }
}

function stringify(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === undefined) return "Done.";
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
