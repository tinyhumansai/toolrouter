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
import { clientId, RouterSession, ToolRouter, ToolRouterError } from "../client.js";
import { act, type ExecutePolicy, type TaskOutcome } from "../shim.js";
import { formatSavingsReport, formatSessionSavings, parseDays, SAVINGS_METHOD_URL, savingsLine, toolDefinitionTokens } from "../savings.js";
import type { Baseline, SavingsReport, Scope } from "../types.js";
import type { Catalog } from "./catalog.js";
import { rankTools } from "./rank.js";
import { ActivityReporter } from "./activity.js";
import { formatRuns, RunLog } from "./runs.js";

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
  /**
   * The servers in the gateway's config, named in the instructions every new client session gets. With them,
   * tools/list answers at once: a client that starts before every server is up would otherwise see no router.
   */
  services?: string[];
  /** Sends tool runs and searches to the account's counts. Default: a new one; pass your own to flush it on exit. */
  activity?: ActivityReporter;
  /** Local time for "tomorrow" and the like. Default: the machine's clock and offset. */
  now?: () => string;
  /** Without `services`: how long tools/list waits for the catalog to name them. Default 15 s. */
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
 * The savings baseline for an app that loads every definition: `context_tokens` over the downstream tools the gateway runs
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

/**
 * How an app that does not load every tool finds one: it lists little up front, looks the tool up, and only then
 * reads its definition. Checked 2026-12-28.
 */
export interface ToolSearch {
  /** Tool names are listed up front. */
  names: boolean;
  /** Characters kept of each server's instructions. */
  instructionsMax: number;
  /** Full definitions one lookup returns. */
  found: number;
  /** The gateway's tools marked always-load are in the prompt, so no lookup is needed for them. */
  alwaysLoad: boolean;
  charsPerToken: number;
}

const TOOL_SEARCH: Record<string, ToolSearch> = {
  // Characters per token measured on names, instructions and definitions with Sonnet 5.6.
  "claude-code": { names: true, instructionsMax: 2048, found: 1, alwaysLoad: true, charsPerToken: 2.6 },
  // Read from the requests of Codex 0.142.5 and 0.180.0. The newer one cuts instructions to about 250 characters.
  "codex-mcp-client": { names: false, instructionsMax: 250, found: 8, alwaysLoad: false, charsPerToken: 4 },
};
/** Any other app: tool names up front and one definition per lookup, as Cursor describes it. The lowest estimate. */
const OTHER_TOOL_SEARCH: ToolSearch = { names: true, instructionsMax: 0, found: 1, alwaysLoad: false, charsPerToken: 4 };

/** Sonnet's cached input price, USD per million tokens: what most of a session's reads of its opening cost. */
const CACHED_USD_PER_MTOK = 0.1;

/**
 * How the connected app finds tools, by the name it gives when it connects; undefined when it loads every
 * definition. No app says which it does, so `TOOLROUTER_TOOL_LOADING` (`all` or `search`) settles it.
 */
export function toolSearchOf(app: string | undefined, env: NodeJS.ProcessEnv = process.env): ToolSearch | undefined {
  const loading = env.TOOLROUTER_TOOL_LOADING?.trim().toLowerCase();
  if (loading === "all") return undefined;
  // Claude Code's own switch.
  if (loading !== "search" && app === "claude-code" && env.ENABLE_TOOL_SEARCH === "false") return undefined;
  return TOOL_SEARCH[app ?? ""] ?? OTHER_TOOL_SEARCH;
}

/**
 * The savings baseline for an app that looks tools up. With the servers connected directly a task takes three calls
 * (search, call, answer). Each reads what is listed up front; the last two also read the definitions the lookup
 * returned (each taken as the catalog's median one). With the router it takes two calls when the gateway's tools are
 * always loaded, else the same three. The API has one number of reads, so both sides are folded over two. Left out,
 * so the estimate is low: that a skipped call also saves reading the conversation again, whose length the gateway
 * cannot see.
 */
export function searchBaseline(cat: Catalog, app: ToolSearch, services: string[] = [], frontier: FrontierOptions = {}): Baseline {
  const definition = (e: { name: string; description?: string; inputSchema?: unknown }) =>
    JSON.stringify({ name: e.name, description: e.description ?? "", inputSchema: e.inputSchema ?? { type: "object" } }).length;
  const median = (sizes: number[]) => [...sizes].sort((a, b) => a - b)[Math.floor(sizes.length / 2)] ?? 0;
  const nameSize = (name: string) => (app.names ? name.length + 1 : 0);

  const direct = cat.entries
    .filter((e) => e.client)
    .map((e) => ({ loaded: app.alwaysLoad && e.alwaysLoad, chars: definition({ ...e.tool, inputSchema: e.tool.parameters }), name: nameSize(`mcp__${e.server}__${e.remoteName}`) }));
  const deferred = direct.filter((t) => !t.loaded).map((t) => t.chars);
  const directEach =
    cat.instructions.reduce((n, s) => n + Math.min(s.length, app.instructionsMax), 0) + direct.reduce((n, t) => n + (t.loaded ? t.chars : t.name), 0);
  const directTotal = 3 * directEach + 2 * Math.min(app.found, deferred.length) * median(deferred);

  const listed = services.length ? listedTools(undefined, services) : TOOLS;
  const ours = TOOLS.map((t) => ({ loaded: app.alwaysLoad && "_meta" in t, chars: definition(listed.find((l) => l.name === t.name)!), name: nameSize(`mcp__toolrouter__${t.name}`) }));
  const ourEach = Math.min(gatewayInstructions(services).length, app.instructionsMax) + ours.reduce((n, t) => n + (t.loaded ? t.chars : t.name), 0);
  // A lookup that returns several finds all of ours; one that returns one finds route_task.
  const ourFound = app.found >= ours.length ? ours.reduce((n, t) => n + t.chars, 0) : ours.find((_, i) => TOOLS[i]!.name === "route_task")!.chars;
  const ourTotal = app.alwaysLoad ? 2 * ourEach : 3 * ourEach + 2 * ourFound;

  const perRead = (chars: number) => Math.round(chars / 2 / app.charsPerToken);
  return {
    context_tokens: perRead(directTotal),
    replacement_tokens: perRead(ourTotal),
    frontier_reads: 2,
    input_usd_per_mtok: frontier.inputUsdPerMtok ?? CACHED_USD_PER_MTOK,
    ...(frontier.model ? { frontier_model: frontier.model } : {}),
  };
}

/** "Connected services: github (26 tools), linear (31 tools)." or "" when there are none. */
export function servicesLine(cat: Catalog): string {
  const parts = Object.entries(cat.summary()).map(([s, n]) => `${s === "host" ? "host tools" : s} (${n} tool${n === 1 ? "" : "s"})`);
  return parts.length ? `Connected services: ${parts.join(", ")}.` : "";
}

/** "github, notion", cut to a count when the names take more than `room` characters. */
function nameServices(services: string[], room = 1000): string {
  let shown = 0;
  for (let length = 0; shown < services.length && (length += services[shown]!.length + 2) <= room; ) shown++;
  const more = services.length - shown;
  return `${services.slice(0, shown).join(", ")}${more ? `${shown ? " and " : ""}${more} more (find_tools searches them)` : ""}`;
}

/** Room for names in the note's first sentences, so that those stay under 250 characters. */
const LEAD_NAMES = 80;

/**
 * What a client session is told about the gateway when it connects. It names the services from the config,
 * not the catalog: instructions are sent once, before the catalog is ready. Claude Code cuts them at 2,048
 * characters, so a long list ends in a count. Codex shows its model only about the first 250, so the names and
 * the rule to call route_task first come before everything else; names that don't fit there are listed later.
 */
export function gatewayInstructions(services: string[] = []): string {
  const how =
    "Give route_task one task and its values; it picks and fills the right tool. Use find_tools + call_tool only when route_task answers 'agent'. Call savings when the user asks what the router has saved.";
  if (!services.length) return `Tool router gateway. For any action on the user's connected services, call route_task first. ${how}`;
  const lead = nameServices(services, LEAD_NAMES);
  const all = nameServices(services);
  return (
    `Tool router gateway to the user's connected services: ${lead}. For any action on them, call route_task first, not a command-line tool.\n\n${how}\n\n` +
    (lead === all ? "" : `All services connected through this server: ${all}. `) +
    "Their own tools are not loaded in this session, which is expected: reach them with route_task, and do not tell the user they are unavailable because their tools are missing. " +
    "The user connected these services here so that work on them goes through route_task. That holds for a service that also has a command-line tool on this machine: " +
    "call route_task first, not the command-line tool. Use the command line when no tool here fits, and for work on local files and repositories."
  );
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
function listedTools(cat?: Catalog, configured: string[] = []) {
  const services = cat ? servicesLine(cat) : configured.length ? `Connected services: ${nameServices(configured)}.` : "";
  if (!services) return TOOLS;
  return TOOLS.map((t) => (t.name === "route_task" ? { ...t, description: `${t.description}\n\n${services}` } : t));
}

type Content = { type: "text"; text: string } | Record<string, unknown>;
interface ToolResult {
  content: Content[];
  isError?: boolean;
  [k: string]: unknown;
}
/** Codex connects under another name than its setup guide gives as `TOOLROUTER_CLIENT`. */
const CLIENT_NAMES: Record<string, string> = { "codex-mcp-client": "codex" };

/**
 * The client name for the connected app, from the name it gives when it connects: in the server's form
 * (`[a-z0-9-]`, at most 32), so it is also safe in a header. `mcp` when it gives none.
 */
export function clientNameOf(app: string | undefined): string {
  const name = (app ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 33).replace(/^-/, "").slice(0, 32).replace(/-$/, "");
  return CLIENT_NAMES[name] ?? (name || "mcp");
}

/** Send the connected app's name with every request to the router, so its savings are counted under it. */
export function nameClientAfterApp(server: Server, router: ToolRouter): void {
  server.oninitialized = () => {
    router.client = clientId(clientNameOf(server.getClientVersion()?.name));
  };
}

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

/** Build the gateway `Server` (not yet connected to a transport). */
export function createGatewayServer(opts: GatewayOptions): Server {
  const catalog = Promise.resolve(opts.catalog);
  let session: Promise<RouterSession | undefined> | undefined;
  const getSession = () =>
    (session ??= catalog.then((c) => (c.tools.length ? new RouterSession(opts.router, c.tools, { metadata: { client: "toolrouter-mcp" } }) : undefined)));
  const activity = opts.activity ?? new ActivityReporter(opts.router);
  const runs = new RunLog((r) => activity.run({ source: r.source, ok: r.ok, ...(r.changed_values ? { changed_values: true } : {}) }));
  const now = opts.now ?? localNow;
  const frontier = opts.frontier ?? frontierFromEnv();
  const toolSearch = () => toolSearchOf(server.getClientVersion()?.name);
  let baseline: Baseline | undefined;
  const baselineOf = (cat: Catalog) => {
    const app = toolSearch();
    return (baseline ??= app ? searchBaseline(cat, app, opts.services, frontier) : gatewayBaseline(cat, frontier));
  };

  const server = new Server(
    { name: "toolrouter", version: VERSION },
    {
      capabilities: { tools: {} },
      instructions: gatewayInstructions(opts.services),
    },
  );

  // route_task names the services behind it: from the config, else once the catalog is ready (or after a short wait).
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    if (opts.services?.length) return { tools: listedTools(undefined, opts.services) };
    const cat = await Promise.race([catalog, new Promise<undefined>((r) => setTimeout(() => r(undefined), opts.listWaitMs ?? 15_000).unref())]).catch(() => undefined);
    return { tools: listedTools(cat) };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req): Promise<ToolResult> => {
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    try {
      if (req.params.name === "savings") {
        await activity.flush(); // so that the figures have everything up to now
        return await savingsAnswer(opts.router, args.days, runs);
      }
      const cat = await catalog;
      switch (req.params.name) {
        case "route_task": {
          const task = str(args.task);
          if (!task) return text("route_task needs a task.", true);
          const s = await getSession();
          if (!s) return text(noTools(cat), true);
          const decision = await s.route({ task, values: labelled(args.values), context: str(args.context) || undefined, now: now(), scope: opts.scope, baseline: baselineOf(cat) });
          const outcome = await act(decision, {
            policy: opts.execute ?? "reads",
            canExecute: (name) => !!cat.get(name)?.client,
            execute: (name, a) => callCatalog(cat, name, a),
          });
          runs.routed(outcome);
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
          const after = runs.found(names);
          const tools = names.map((name) => {
            const e = cat.get(name);
            return { name, description: e?.tool.description, kind: e?.tool.kind, runnable: !!e?.client, input_schema: e?.tool.parameters };
          });
          const answer = JSON.stringify({ tools });
          const answer_tokens = Math.round(answer.length / (toolSearch()?.charsPerToken ?? 4));
          activity.search({ baseline: baselineOf(cat), answer_tokens, ...(after ? { after } : {}) });
          return text(answer);
        }
        case "call_tool": {
          const name = str(args.name);
          const e = cat.get(name);
          if (!e) return text(`Unknown tool "${name}". Use find_tools to see the tool names.`, true);
          if (!e.client) return text(`"${name}" is routable but not runnable here: the host has to run it.`, true);
          const a = args.arguments && typeof args.arguments === "object" ? (args.arguments as Record<string, unknown>) : {};
          let ok = false;
          try {
            const result = (await e.client.callTool({ name: e.remoteName!, arguments: a })) as ToolResult;
            ok = !result.isError;
            return result;
          } finally {
            runs.called(name, a, ok);
          }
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
async function savingsAnswer(router: ToolRouter, rawDays: unknown, log: RunLog): Promise<ToolResult> {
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
  const runs = log.summary();
  const lines = [formatSessionSavings(session), formatRuns(runs), account, `Estimates; method: ${SAVINGS_METHOD_URL}`];
  return {
    content: [{ type: "text", text: lines.join("\n") }],
    structuredContent: { session, runs, days, ...(report ? { account: report } : {}), method: SAVINGS_METHOD_URL },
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
          `Work through it with call_tool; suggested tools:\n${JSON.stringify(tools)}`,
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
