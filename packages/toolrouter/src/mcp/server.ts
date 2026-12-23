/**
 * The tool router as an MCP server (a gateway). It connects to your MCP
 * servers, registers all their tools with the router, and offers the MCP
 * client four tools in their place:
 *
 * - `route_task`: the router picks the tool and fills its arguments. Reads run
 *   at once (by default); writes come back as a proposed call to confirm.
 * - `find_tools`: ranked tools for a query, with their input schemas.
 * - `call_tool`: run any catalog tool by name, e.g. a proposed write or a tool
 *   from `find_tools`.
 *
 * - `savings`: tokens and dollars the router saved, this session and the
 *   account's last N days.
 *
 * So the client's context holds four small tool definitions, not hundreds, and
 * most tasks cost one router call instead of a frontier model's pick. Every
 * route sends the router a `baseline`: the estimated tokens of the downstream
 * tool definitions the gateway keeps out of the model's context, and of its own
 * tools that replace them, so the router can report what each task saved.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { RouterSession, ToolRouter, ToolRouterError } from "../client.js";
import { act, type ExecutePolicy, type TaskOutcome } from "../shim.js";
import { formatSavingsReport, formatSessionSavings, parseDays, SAVINGS_METHOD_URL, savingsLine, toolDefinitionTokens } from "../savings.js";
import type { Baseline, SavingsReport, Scope } from "../types.js";
import type { Catalog } from "./catalog.js";
import { rankTools } from "./rank.js";

export { VERSION } from "../version.js";
import { VERSION } from "../version.js";
export { localNow } from "../time.js";
import { localNow } from "../time.js";

export interface GatewayOptions {
  /** The catalog, or a promise of it (built in the background while the client connects). */
  catalog: Catalog | Promise<Catalog>;
  router: ToolRouter;
  /** Which routed calls run without confirmation. Default `reads`. */
  execute?: ExecutePolicy;
  scope?: Scope;
  /** Local time for "tomorrow" and the like. Default: the machine's clock and offset. */
  now?: () => string;
  /** How long tools/list waits for the catalog to name the services. Default 15 s. */
  listWaitMs?: number;
  /** The caller's frontier model, for the savings baseline. Default: `frontierFromEnv()`. */
  frontier?: FrontierOptions;
}

export interface FrontierOptions {
  /** e.g. `claude-sonnet-4-5`. */
  model?: string;
  /** Input price, USD per million tokens. Omitted: the server's default (Sonnet-class list, $3). */
  inputUsdPerMtok?: number;
  /** Frontier calls per task that would read the tool definitions. Default 2. */
  reads?: number;
}

/**
 * The frontier model from the environment: `TOOLROUTER_FRONTIER_MODEL`, else `ANTHROPIC_MODEL`, else
 * `CLAUDE_MODEL`; its price from `TOOLROUTER_FRONTIER_INPUT_PRICE` (USD per million input tokens).
 */
export function frontierFromEnv(env: NodeJS.ProcessEnv = process.env): FrontierOptions {
  const model = env.TOOLROUTER_FRONTIER_MODEL || env.ANTHROPIC_MODEL || env.CLAUDE_MODEL || undefined;
  const raw = env.TOOLROUTER_FRONTIER_INPUT_PRICE?.trim();
  const price = raw ? Number(raw) : NaN;
  return { ...(model ? { model } : {}), ...(Number.isFinite(price) && price >= 0 ? { inputUsdPerMtok: price } : {}) };
}

/**
 * The savings baseline for a catalog: `context_tokens` over the downstream tools the gateway runs
 * (hidden from the model; config-only tools stay with the host, so they do not count),
 * `replacement_tokens` over the gateway's own listed tools.
 */
export function gatewayBaseline(cat: Catalog, frontier: FrontierOptions = {}): Baseline {
  const hidden = cat.entries.filter((e) => e.client).map((e) => ({ name: e.tool.name, description: e.tool.description, inputSchema: e.tool.parameters }));
  return {
    context_tokens: toolDefinitionTokens(hidden),
    replacement_tokens: toolDefinitionTokens(listedTools(cat)),
    frontier_reads: frontier.reads ?? 2,
    ...(frontier.model ? { frontier_model: frontier.model } : {}),
    ...(frontier.inputUsdPerMtok !== undefined ? { input_usd_per_mtok: frontier.inputUsdPerMtok } : {}),
  };
}

/** "Connected services: github (26 tools), linear (31 tools)." or "" when there are none. */
export function servicesLine(cat: Catalog): string {
  const parts = Object.entries(cat.summary()).map(([s, n]) => `${s === "host" ? "host tools" : s} (${n} tool${n === 1 ? "" : "s"})`);
  return parts.length ? `Connected services: ${parts.join(", ")}.` : "";
}

/**
 * The gateway's three routing tools are small (~420 tokens together) and the only way to the routed
 * services, so they ask hosts that defer MCP tools behind a tool search (Claude Code) to load them
 * up front: otherwise the model would have to search for `route_task` before it could route.
 * `savings` is not needed up front, so a host may defer it.
 */
const ALWAYS_LOAD = { "anthropic/alwaysLoad": true };

const TOOLS = [
  {
    name: "route_task",
    _meta: ALWAYS_LOAD,
    description:
      "Do one concrete action with the connected tools, described in plain words (e.g. \"list my open PRs in acme/web\", \"email bob@acme.com that the deck is ready\"). The tool router picks the right tool and fills its arguments. Read-only calls run immediately and return their result; a write comes back as a proposed call: check it with the user if needed, then run it with call_tool. If the answer is 'clarify', ask the user the question. If it is 'agent', no single call fits: use find_tools and call_tool step by step.",
    inputSchema: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description:
            "What to do, in one sentence: the app, the action, the kind of thing it acts on, and any choice such as \"mark as read\", \"as a draft\" or \"without completed ones\". Leave the values out, e.g. \"Move a Todoist task to another project\".",
        },
        values: {
          type: "object",
          additionalProperties: true,
          description:
            "Every value the task needs, each once under a short clear label, e.g. {\"task id\": \"88\", \"new project id\": \"22\"}: ids, names, people, dates, and text to send in full. Use the names earlier results show for fields and columns, letter for letter. Times as YYYY-MM-DDTHH:MM, dates as YYYY-MM-DD, several items as a list.",
        },
      },
      required: ["task", "values"],
    },
  },
  {
    name: "find_tools",
    _meta: ALWAYS_LOAD,
    description: "Search the connected tools for a query. Returns the best matches with their input schemas, to use with call_tool.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What you want to do." },
        k: { type: "integer", minimum: 1, maximum: 25, description: "How many tools (default 8)." },
      },
      required: ["query"],
    },
  },
  {
    name: "call_tool",
    _meta: ALWAYS_LOAD,
    description: "Run one connected tool by the name route_task or find_tools gave, with its arguments.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        arguments: { type: "object", description: "The tool's arguments, matching its input schema." },
      },
      required: ["name"],
    },
  },
  {
    name: "savings",
    description:
      "How many tokens and dollars the tool router has saved: this session's routed tasks, and the account's last N days. Estimates (method: " +
      SAVINGS_METHOD_URL +
      ").",
    inputSchema: {
      type: "object",
      properties: { days: { type: "integer", minimum: 1, maximum: 90, description: "Account report period in days (default 30)." } },
    },
  },
];

/** The tools as tools/list shows them: route_task names the connected services once the catalog is known. */
function listedTools(cat?: Catalog) {
  const services = cat ? servicesLine(cat) : "";
  if (!services) return TOOLS;
  return TOOLS.map((t) => (t.name === "route_task" ? { ...t, description: `${t.description}\n\n${services}` } : t));
}

type Content = { type: "text"; text: string } | Record<string, unknown>;
interface ToolResult {
  content: Content[];
  isError?: boolean;
  [k: string]: unknown;
}

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

/** Build the gateway `Server` (not yet connected to a transport). */
export function createGatewayServer(opts: GatewayOptions): Server {
  const catalog = Promise.resolve(opts.catalog);
  let session: Promise<RouterSession | undefined> | undefined;
  const getSession = () =>
    (session ??= catalog.then((c) => (c.tools.length ? new RouterSession(opts.router, c.tools, { metadata: { client: "toolrouter-mcp" } }) : undefined)));
  const now = opts.now ?? localNow;
  const frontier = opts.frontier ?? frontierFromEnv();
  let baseline: Baseline | undefined;

  const server = new Server(
    { name: "toolrouter", version: VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        "Tool router gateway. For any action on the user's connected services, call route_task with one task and its values first; it picks and fills the right tool. Use find_tools + call_tool only when route_task answers 'agent'. Call savings when the user asks what the router has saved.",
    },
  );

  // route_task names the services behind it, once the catalog is ready (or after a short wait).
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const cat = await Promise.race([catalog, new Promise<undefined>((r) => setTimeout(() => r(undefined), opts.listWaitMs ?? 15_000).unref())]).catch(() => undefined);
    return { tools: listedTools(cat) };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req): Promise<ToolResult> => {
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    try {
      if (req.params.name === "savings") return await savingsAnswer(opts.router, args.days);
      const cat = await catalog;
      switch (req.params.name) {
        case "route_task": {
          const task = str(args.task);
          if (!task) return text("route_task needs a task.", true);
          const s = await getSession();
          if (!s) return text(noTools(cat), true);
          baseline ??= gatewayBaseline(cat, frontier);
          const decision = await s.route({ task, values: labelled(args.values), context: str(args.context) || undefined, now: now(), scope: opts.scope, baseline });
          const outcome = await act(decision, {
            policy: opts.execute ?? "reads",
            canExecute: (name) => !!cat.get(name)?.client,
            execute: (name, a) => callCatalog(cat, name, a),
          });
          return withSavingsLine(describe(outcome, cat), savingsLine(decision));
        }
        case "find_tools": {
          const query = str(args.query);
          if (!query) return text("find_tools needs a query.", true);
          if (!cat.tools.length) return text(noTools(cat), true);
          const k = Math.min(25, Math.max(1, Number(args.k) || 8));
          // The router's shortlist where the server has one; local BM25 otherwise (Portal has none), which costs nothing.
          const names = opts.router.hasShortlist
            ? (await (await getSession())!.shortlist({ task: query, k, scope: opts.scope })).tools.map((t) => t.name)
            : rankTools(cat.tools, query, k).map((r) => r.tool.name);
          const tools = names.map((name) => {
            const e = cat.get(name);
            return { name, description: e?.tool.description, kind: e?.tool.kind, runnable: !!e?.client, input_schema: e?.tool.parameters };
          });
          return text(JSON.stringify({ tools }, null, 2));
        }
        case "call_tool": {
          const name = str(args.name);
          const e = cat.get(name);
          if (!e) return text(`Unknown tool "${name}". Use find_tools to see the tool names.`, true);
          if (!e.client) return text(`"${name}" is routable but not runnable here: the host has to run it.`, true);
          const a = args.arguments && typeof args.arguments === "object" ? (args.arguments as Record<string, unknown>) : {};
          return (await e.client.callTool({ name: e.remoteName!, arguments: a })) as ToolResult;
        }
        default:
          return text(`Unknown tool "${req.params.name}".`, true);
      }
    } catch (err) {
      return text(errorText(err, opts.router), true);
    }
  });

  return server;
}

/** Append the "ToolRouter saved ~N tokens" line to a route_task answer (not to errors). */
function withSavingsLine(r: ToolResult, line: string): ToolResult {
  if (!line || r.isError) return r;
  return { ...r, content: [...r.content, { type: "text", text: line }] };
}

/** The `savings` tool: this process's tally plus the account's report, as text and structured content. */
async function savingsAnswer(router: ToolRouter, rawDays: unknown): Promise<ToolResult> {
  const days = rawDays === undefined || rawDays === null || rawDays === "" ? 30 : parseDays(rawDays);
  const session = router.savings();
  let report: SavingsReport | undefined;
  let account: string;
  try {
    report = await router.savingsReport({ days });
    account = formatSavingsReport(report, days);
  } catch (err) {
    account =
      err instanceof ToolRouterError && err.code === "savings_unavailable"
        ? "Account savings: not available on this router."
        : `Account savings: unavailable (${errorText(err, router)}).`;
  }
  const lines = [formatSessionSavings(session), account, `Estimates; method: ${SAVINGS_METHOD_URL}`];
  return {
    content: [{ type: "text", text: lines.join("\n") }],
    structuredContent: { session, days, ...(report ? { account: report } : {}), method: SAVINGS_METHOD_URL },
  };
}

async function callCatalog(cat: Catalog, name: string, args: Record<string, unknown>): Promise<unknown> {
  const e = cat.get(name);
  if (!e?.client) throw new Error(`"${name}" cannot be run here`);
  return e.client.callTool({ name: e.remoteName!, arguments: args });
}

function describe(o: TaskOutcome, cat: Catalog): ToolResult {
  const d = o.decision;
  const conf = `confidence ${d.confidence.toFixed(2)}`;
  switch (o.status) {
    case "executed": {
      const r = o.result as ToolResult | undefined;
      const head = { type: "text" as const, text: `Routed to ${o.tool} (${conf}) with ${JSON.stringify(o.args)}. Result:` };
      if (r && Array.isArray(r.content)) return { ...r, content: [head, ...r.content] };
      return { content: [head, { type: "text", text: JSON.stringify(o.result) }] };
    }
    case "failed":
      return text(`Routed to ${o.tool} with ${JSON.stringify(o.args)}, but the call failed: ${o.error}`, true);
    case "proposed":
      return text(
        `Proposed call (${o.reason}; not run): ${JSON.stringify({ name: o.tool, arguments: o.args })}\n` +
          `kind: ${d.kind ?? "unknown"}, ${conf}` +
          (d.inferred?.length ? `, inferred: ${d.inferred.join(", ")}` : "") +
          (cat.get(o.tool)?.client ? `\nTo run it, call call_tool with exactly that name and arguments.` : `\nThe host has to run this tool.`),
      );
    case "clarify":
      return text(`clarify: ${o.question}` + (o.tool ? ` (tool ${o.tool}, missing: ${o.missing.join(", ")})` : ""));
    case "agent": {
      const tools = o.tools.map((n) => {
        const e = cat.get(n);
        return { name: n, description: e?.tool.description, input_schema: e?.tool.parameters };
      });
      return text(
        `agent: no single call does this${d.degraded ? " (the router was degraded)" : ""}${o.reason ? ` (${o.reason})` : ""}. ` +
          `Work through it with call_tool; suggested tools:\n${JSON.stringify(tools, null, 2)}`,
      );
    }
  }
}

function noTools(cat: Catalog): string {
  const failed = cat.failures.map((f) => `- ${f.server}: ${f.error}`).join("\n");
  return (
    "No tools are configured for the tool router. Add MCP servers to .toolrouter.json (or the file TOOLROUTER_CONFIG names)" +
    (failed ? `.\nThese servers failed to connect:\n${failed}` : ".")
  );
}

function errorText(err: unknown, router: ToolRouter): string {
  if (err instanceof ToolRouterError) {
    if (err.code === "network" || err.code === "timeout")
      return `${err.message}. Is the router running? Set TOOLROUTER_URL (now ${router.baseUrl}).`;
    if (err.code === "unauthorized") return "The tool router rejected the API key: set TOOLROUTER_API_KEY to a trk_… key from https://toolrouter.tinyhumans.ai/dashboard (or a ptl_… key if TOOLROUTER_URL is Portal).";
    if (err.code === "insufficient_balance") return "The router account's balance is too low for a routing call: top it up in Portal (https://portal.tinyhumans.ai).";
    if (err.code === "account_frozen" || err.code === "kyc_required") return `The router account cannot make billed calls (${err.code}): see Portal (https://portal.tinyhumans.ai).`;
    if (err.status === 429 || err.code === "router_unavailable") return `The tool router is busy or unavailable (${err.code}); try again shortly.`;
    return `Tool router error (${err.status} ${err.code}): ${err.message}`;
  }
  return err instanceof Error ? err.message : String(err);
}

/** `values` as an object; some models send it as JSON text. */
function labelled(v: unknown): Record<string, unknown> | undefined {
  let o = v;
  if (typeof v === "string") {
    try {
      o = JSON.parse(v);
    } catch {
      return v.trim() ? { values: v } : undefined;
    }
  }
  return o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length ? (o as Record<string, unknown>) : undefined;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
