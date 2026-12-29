import { ActivityReporter } from "../src/mcp/activity.js";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RouterSession, ToolRouter, ToolRouterError } from "../src/client.js";
import {
  addDecision,
  emptySavings,
  estimateTokens,
  formatPct,
  formatSavingsReport,
  formatSessionSavings,
  formatTokens,
  formatUsd,
  parseSavingsArgs,
  pctSaved,
  savingsLine,
  toolDefinitionTokens,
} from "../src/savings.js";
import { buildCatalog } from "../src/mcp/catalog.js";
import { createGatewayServer, frontierFromEnv, gatewayBaseline, searchBaseline, toolSearchOf } from "../src/mcp/server.js";
import { VERSION } from "../src/version.js";
import { clientFor, demoServer, fakeFetch, type Call } from "./fakes.js";

const savings = (tokens: number, usd: number) => ({
  basis: "client",
  context_tokens: 18_234,
  replacement_tokens: 910,
  frontier_reads: 2,
  input_usd_per_mtok: 3,
  tokens_saved: tokens,
  cost_saved_usd: usd,
  router_cost_usd: 0.0004,
  net_saved_usd: usd - 0.0004,
});

const report = {
  from: "2026-11-21T00:00:00Z",
  to: "2026-12-20T00:00:00Z",
  total: {
    requests: 50,
    routes: 40,
    calls: 30,
    clarify: 4,
    agent: 6,
    tokens_saved: 1_234_567,
    cost_saved_usd: 3.7,
    net_saved_usd: 3.5,
    router_cost_usd: 0.2,
    baseline_tokens: 1_600_000,
    pct_saved: 77.2,
  },
  clients: {
    "claude-code": { requests: 45, routes: 36, tokens_saved: 1_200_000, cost_saved_usd: 3.6, baseline_tokens: 1_500_000, pct_saved: 80 },
    sdk: { requests: 5, routes: 4, tokens_saved: 34_567, cost_saved_usd: 0.1, baseline_tokens: 100_000, pct_saved: 34.6 },
  },
};
/** What an older server sends: no pct_saved anywhere, and no per-client baseline. */
const oldReport = {
  ...report,
  total: { ...report.total, pct_saved: undefined },
  clients: { "claude-code": { requests: 45, routes: 36, tokens_saved: 1_200_000, cost_saved_usd: 3.6 } },
};

describe("client savings", () => {
  it("sends X-ToolRouter-Client: sdk/<version> by default", async () => {
    const f = fakeFetch(() => ({ body: {} }));
    await new ToolRouter({ baseUrl: "http://r", fetch: f.fetch }).getSession("s");
    expect(f.calls[0]!.headers["x-toolrouter-client"]).toBe(`sdk/${VERSION}`);
    expect(VERSION).toBe(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  });

  it("takes the client name from the option, and a header of the same name wins", async () => {
    const f = fakeFetch(() => ({ body: {} }));
    await new ToolRouter({ baseUrl: "http://r", client: "claude-code", fetch: f.fetch }).getSession("s");
    await new ToolRouter({ baseUrl: "http://r", client: "x/1", headers: { "X-ToolRouter-Client": "mine/2" }, fetch: f.fetch }).getSession("s");
    expect(f.calls[0]!.headers["x-toolrouter-client"]).toBe(`claude-code/${VERSION}`);
    expect(f.calls[1]!.headers["x-toolrouter-client"]).toBeUndefined();
    expect(f.calls[1]!.headers["X-ToolRouter-Client"]).toBe("mine/2");
  });

  it("passes the baseline, returns the savings and tallies them", async () => {
    let n = 0;
    const f = fakeFetch((c) =>
      c.path.endsWith("/route")
        ? { body: { decision: ++n === 3 ? "agent" : "call", tool: "t", confidence: 0.9, backend: "d", route_id: "rt", savings: n === 3 ? savings(0, 0) : savings(1800, 0.0054) } }
        : undefined,
    );
    const r = new ToolRouter({ baseUrl: "http://r", fetch: f.fetch });
    const baseline = { context_tokens: 1000, replacement_tokens: 100, frontier_reads: 2, input_usd_per_mtok: 3 };
    const d = await r.route("s", { task: "a", baseline });
    expect(f.calls[0]!.body.baseline).toEqual(baseline);
    expect(d.savings?.tokens_saved).toBe(1800);
    await r.route("s", { task: "b" });
    await r.route("s", { task: "c" });
    const t = r.savings();
    expect(t).toMatchObject({ routes: 3, calls: 2, agent: 1, clarify: 0, tokens_saved: 3600, baseline_tokens: 3 * 36_468, pct_saved: 3.3 }); // no pct_saved from the server: computed from the sums
    expect(t.cost_saved_usd).toBeCloseTo(0.0108);
    expect(t.router_cost_usd).toBeCloseTo(0.0012);
  });

  it("tallies a route without savings (Portal) as a route with nothing saved", async () => {
    const f = fakeFetch(() => ({ body: { decision: "call", tool: "t", confidence: 1, backend: "d", route_id: "rt" } }));
    const r = new ToolRouter({ baseUrl: "http://r", fetch: f.fetch });
    await r.route("s", { task: "a" });
    expect(r.savings()).toMatchObject({ routes: 1, calls: 1, tokens_saved: 0 });
  });

  it("reads GET /savings?days=N", async () => {
    const f = fakeFetch((c) => (c.path === "/api/savings" ? { body: report } : undefined));
    const r = new ToolRouter({ baseUrl: "https://toolrouter.tinyhumans.ai", apiKey: "trk_x", fetch: f.fetch });
    await expect(r.savingsReport({ days: 7 })).resolves.toEqual(report);
    expect(f.calls[0]).toMatchObject({ method: "GET", path: "/api/savings", search: "?days=7" });
    expect(f.calls[0]!.headers.authorization).toBe("Bearer trk_x");
  });

  it("turns a 404 from /savings into savings_unavailable", async () => {
    const f = fakeFetch(() => undefined);
    const err = await new ToolRouter({ baseUrl: "https://portal.tinyhumans.ai", fetch: f.fetch }).savingsReport().catch((e) => e);
    expect(f.calls[0]!.path).toBe("/api/router/savings");
    expect(err).toBeInstanceOf(ToolRouterError);
    expect(err).toMatchObject({ code: "savings_unavailable", message: "savings not available on this router" });
  });

  it("RouterSession routes add to the client's tally", async () => {
    const f = fakeFetch((c) => {
      if (c.path === "/v1/sessions") return { status: 201, body: { session_id: "ses_1" } };
      return { body: { decision: "call", tool: "t", confidence: 1, backend: "d", route_id: "rt", savings: savings(500, 0.0015) } };
    });
    const r = new ToolRouter({ baseUrl: "http://r", fetch: f.fetch });
    await new RouterSession(r, [{ name: "t", description: "d" }]).route({ task: "a" });
    expect(r.savings().tokens_saved).toBe(500);
  });
});

describe("formatting", () => {
  it("formats token counts compactly", () => {
    expect([0, 950, 1000, 13_600, 34_648, 150_000, 999_499, 1_234_567].map(formatTokens)).toEqual(["0", "950", "1K", "13.6K", "34.6K", "150K", "999K", "1.2M"]);
  });

  it("formats dollars", () => {
    expect([0, 0.103944, 25.02, 0.0042, 0.00041, -0.5].map(formatUsd)).toEqual(["$0.00", "$0.10", "$25.02", "$0.0042", "$0.00041", "-$0.50"]);
  });

  it("writes the per-task savings line only when something was saved", () => {
    expect(savingsLine({ savings: savings(34_648, 0.103944) })).toBe("ToolRouter saved ~34.6K tokens (95%, ~$0.10 est.) on this task");
    expect(savingsLine({ savings: savings(0, 0) })).toBe("");
    expect(savingsLine({})).toBe("");
  });

  it("formats a report with the savings rate and clients, biggest first", () => {
    const text = formatSavingsReport(report, 30);
    expect(text).toContain("Last 30 days (2026-11-21 to 2026-12-20): ~1.2M tokens saved (77%), ~$3.70 est. ($3.50 net of $0.20 router cost)");
    expect(text).toContain("~1.2M tokens saved (77%), ~$3.70 est.");
    expect(text).toContain("over 40 routes (30 call, 4 clarify, 6 agent).");
    expect(text.split("\n").slice(1)).toEqual(["  claude-code: 36 routes, ~1.2M tokens (80%, ~$3.60 est.)", "  sdk: 4 routes, ~34.6K tokens (35%, ~$0.10 est.)"]);
  });

  it("works the percentage out from baseline_tokens when the server omits pct_saved, and leaves it out with no baseline", () => {
    const text = formatSavingsReport({ ...oldReport, total: { ...oldReport.total } }, 30);
    expect(text).toContain("~1.2M tokens saved (77%), ~$3.70 est.");
    expect(text.split("\n").slice(1)).toEqual(["  claude-code: 36 routes, ~1.2M tokens (~$3.60 est.)"]);
    const { baseline_tokens: _b, ...noBaseline } = oldReport.total;
    const bare = formatSavingsReport({ ...oldReport, total: noBaseline }, 30);
    expect(bare).toContain("~1.2M tokens saved, ~$3.70 est.");
    expect(bare).not.toContain("%");
  });

  it("estimates tokens as JSON characters / 4", () => {
    expect(estimateTokens("abcdef")).toBe(2); // "\"abcdef\"" is 8 chars
    const t = { name: "a", description: "b", inputSchema: { type: "object" } };
    expect(toolDefinitionTokens([t, t])).toBe(2 * Math.round(JSON.stringify(t).length / 4));
  });
});

describe("pctSaved", () => {
  it("prefers the server's pct_saved", () => {
    expect(pctSaved({ pct_saved: 12.3, tokens_saved: 1, baseline_tokens: 1 })).toBe(12.3);
  });

  it("computes tokens_saved / baseline * 100 to one decimal from baseline_tokens or context_tokens * frontier_reads", () => {
    expect(pctSaved({ tokens_saved: 34_648, baseline_tokens: 36_468 })).toBe(95);
    expect(pctSaved({ tokens_saved: 34_648, context_tokens: 18_234, frontier_reads: 2 })).toBe(95);
    expect(pctSaved({ tokens_saved: 1, baseline_tokens: 3 })).toBe(33.3);
    expect(pctSaved(savings(1800, 0.0054))).toBe(4.9);
  });

  it("is 0 for a zero baseline and undefined without one", () => {
    expect(pctSaved({ tokens_saved: 0, baseline_tokens: 0 })).toBe(0);
    expect(pctSaved({ tokens_saved: 0, context_tokens: 0, frontier_reads: 2 })).toBe(0);
    expect(pctSaved({ tokens_saved: 500 })).toBeUndefined();
    expect(pctSaved(undefined)).toBeUndefined();
  });

  it("formats whole percent from 10 up and one decimal below", () => {
    expect([95, 77.2, 9.96, 4.9, 0, 100].map(formatPct)).toEqual(["95%", "77%", "10%", "4.9%", "0%", "100%"]);
    expect(formatPct(undefined)).toBe("");
  });

  it("session tally is the ratio of sums, not the mean of per-route percentages", () => {
    const t = emptySavings();
    const route = (context: number, saved: number) =>
      addDecision(t, { decision: "call", confidence: 1, backend: "d", route_id: "r", savings: { ...savings(saved, 0), context_tokens: context, frontier_reads: 1, pct_saved: Math.round((1000 * saved) / context) / 10 } } as any);
    route(100, 100); // 100%
    route(900, 0); // 0%, e.g. an agent hand-back with a big baseline
    expect(t).toMatchObject({ tokens_saved: 100, baseline_tokens: 1000, pct_saved: 10 }); // not (100 + 0) / 2 = 50
    expect(formatSessionSavings(t)).toContain("~100 tokens saved (10%, ~$0.00 est.");
  });

  it("session line has no percentage when no route reported savings (Portal)", () => {
    const t = emptySavings();
    addDecision(t, { decision: "call", confidence: 1, backend: "d", route_id: "r" } as any);
    expect(t.baseline_tokens).toBe(0);
    expect(formatSessionSavings(t)).not.toContain("%");
  });
});

describe("toolrouter savings args", () => {
  it("parses --days and --json", () => {
    expect(parseSavingsArgs([])).toEqual({ days: 30, json: false });
    expect(parseSavingsArgs(["--days", "7", "--json"])).toEqual({ days: 7, json: true });
    expect(parseSavingsArgs(["--days=90"])).toEqual({ days: 90, json: false });
  });

  it("rejects bad days and unknown flags", () => {
    expect(() => parseSavingsArgs(["--days", "0"])).toThrow("1 to 90");
    expect(() => parseSavingsArgs(["--days", "91"])).toThrow();
    expect(() => parseSavingsArgs(["--days"])).toThrow();
    expect(() => parseSavingsArgs(["--days", "2.5"])).toThrow();
    expect(() => parseSavingsArgs(["--weeks", "2"])).toThrow("unknown argument");
  });
});

describe("gateway savings", () => {
  afterEach(() => vi.unstubAllEnvs());
  async function gateway(route: (c: Call) => object, savingsAnswer: (c: Call) => { status?: number; body?: unknown } | undefined = () => undefined, activity: (c: Call) => { status?: number; body?: unknown } | undefined = () => undefined) {
    const demo = await demoServer();
    const catalog = await buildCatalog(
      { mcpServers: { gh: { command: "unused" } }, tools: [{ name: "crm_find", description: "Find a CRM contact" }] },
      async () => demo.client,
    );
    const f = fakeFetch((c) => {
      if (c.path === "/v1/sessions") return { status: 201, body: { session_id: "ses_1" } };
      if (c.path === "/v1/sessions/ses_1/route") return { body: { confidence: 0.9, backend: "decider", route_id: "rt", ...route(c) } };
      if (c.path === "/v1/savings") return savingsAnswer(c);
      if (c.path === "/v1/activity") return activity(c);
      if (c.path.endsWith("/shortlist")) return { body: { session_id: "ses_1", tools: [{ name: "gh_create_issue", score: 1 }] } };
    });
    const router = new ToolRouter({ baseUrl: "http://r", client: "claude-code", fetch: f.fetch });
    const server = createGatewayServer({ catalog, router, now: () => "2026-12-20T10:00:00Z", frontier: { model: "claude-sonnet-4-5", inputUsdPerMtok: 3 } });
    const client = await clientFor(server);
    const call = async (name: string, args: object) => (await client.callTool({ name, arguments: args as Record<string, unknown> })) as any;
    return { call, client, catalog, f };
  }

  it("counts every hidden definition for an app that loads them all", async () => {
    vi.stubEnv("TOOLROUTER_TOOL_LOADING", "all");
    const g = await gateway(() => ({ decision: "call", tool: "gh_list_issues", args: { repo: "a/b" }, kind: "read" }));
    const listed = (await g.client.listTools()).tools;
    const hidden = g.catalog.entries.filter((e) => e.client).map((e) => ({ name: e.tool.name, description: e.tool.description, inputSchema: e.tool.parameters }));
    expect(hidden.map((t) => t.name)).toEqual(["gh_list_issues", "gh_create_issue"]); // the host's own crm_find is not hidden
    const b = gatewayBaseline(g.catalog, { model: "claude-sonnet-4-5", inputUsdPerMtok: 3 });
    expect(b).toEqual({
      context_tokens: toolDefinitionTokens(hidden),
      replacement_tokens: toolDefinitionTokens(listed.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))),
      frontier_reads: 2,
      frontier_model: "claude-sonnet-4-5",
      input_usd_per_mtok: 3,
    });
    await g.call("route_task", { task: "list issues in a/b" });
    const routed = g.f.calls.find((c) => c.path.endsWith("/route"))!;
    expect(routed.body.baseline).toEqual(b);
    expect(routed.headers["x-toolrouter-client"]).toBe(`claude-code/${VERSION}`);
  });

  it("counts for Claude Code what it reads without the router: names, instructions and always-loaded tools, not every definition", async () => {
    const big = "x".repeat(26_000);
    const catalogOf = (alwaysLoad: boolean, instructions?: string) =>
      buildCatalog({ mcpServers: { a: { command: "x" } } }, async () => ({
        listTools: async () => ({
          tools: Array.from({ length: 21 }, (_, i) => ({
            name: `t${i}`,
            description: i === 0 ? big : "short",
            inputSchema: { type: "object" },
            ...(alwaysLoad && i === 0 ? { _meta: { "anthropic/alwaysLoad": true } } : {}),
          })),
        }),
        callTool: async () => ({}),
        getInstructions: () => instructions,
      }));
    const claude = (cat: Awaited<ReturnType<typeof catalogOf>>, frontier = {}) => searchBaseline(cat, toolSearchOf("claude-code", {})!, [], frontier);
    const base = claude(await catalogOf(false));
    expect(base.context_tokens!).toBeLessThan(300); // the big definition is deferred, and not the median one
    expect(base).toMatchObject({ frontier_reads: 2, input_usd_per_mtok: 0.1 });
    expect(claude(await catalogOf(false), { inputUsdPerMtok: 2 }).input_usd_per_mtok).toBe(2);
    // Read on three calls, folded over two: the catalog keeps 16,000 characters of it, 6,150 tokens, so about 9,200.
    expect(claude(await catalogOf(true)).context_tokens! - base.context_tokens!).toBeGreaterThan(9_000);
    // Claude Code cuts instructions at 2,048 characters.
    expect(Math.abs(claude(await catalogOf(false, big)).context_tokens! - base.context_tokens! - (1.5 * 2048) / 2.6)).toBeLessThan(1.5);
  });

  it("knows how each app finds tools, takes the low estimate for others, and lets the environment decide", () => {
    expect(toolSearchOf("claude-code", {})).toMatchObject({ alwaysLoad: true, found: 1 });
    expect(toolSearchOf("codex-mcp-client", {})).toMatchObject({ names: false, found: 8 });
    expect(toolSearchOf("some-app", {})).toEqual(toolSearchOf(undefined, {}));
    expect(toolSearchOf("claude-code", { ENABLE_TOOL_SEARCH: "false" })).toBeUndefined();
    expect(toolSearchOf("codex-mcp-client", { ENABLE_TOOL_SEARCH: "false" })).toBeDefined(); // Claude Code's switch only
    expect(toolSearchOf("some-app", { TOOLROUTER_TOOL_LOADING: "all" })).toBeUndefined();
    expect(toolSearchOf("claude-code", { TOOLROUTER_TOOL_LOADING: "search", ENABLE_TOOL_SEARCH: "false" })).toBeDefined();
  });

  it("counts for Codex the server notes and the eight definitions a lookup returns, on both sides", async () => {
    const catalog = await buildCatalog({ mcpServers: { a: { command: "x" } } }, async () => ({
      listTools: async () => ({ tools: Array.from({ length: 20 }, (_, i) => ({ name: `t${i}`, description: "d".repeat(4000), inputSchema: { type: "object" } })) }),
      callTool: async () => ({}),
      getInstructions: () => "n".repeat(5000),
    }));
    const b = searchBaseline(catalog, toolSearchOf("codex-mcp-client", {})!);
    // Three calls with 250 characters of the note, two with eight definitions of about 4,060, over two reads and 4 characters a token.
    expect(Math.abs(b.context_tokens! - (3 * 250 + 2 * 8 * 4060) / 8)).toBeLessThan(40);
    const other = searchBaseline(catalog, toolSearchOf("some-app", {})!);
    expect(other.context_tokens!).toBeLessThan(b.context_tokens! / 6); // one definition per lookup
    expect(other.replacement_tokens!).toBeLessThan(b.replacement_tokens!);
  });

  it("appends the savings line to a route_task answer", async () => {
    const g = await gateway(() => ({ decision: "call", tool: "gh_list_issues", args: { repo: "a/b" }, kind: "read", savings: savings(34_648, 0.103944) }));
    const r = await g.call("route_task", { task: "list issues in a/b" });
    expect(r.content.at(-1).text).toBe("ToolRouter saved ~34.6K tokens (95%, ~$0.10 est.) on this task");
    const agent = await gateway(() => ({ decision: "agent", tools: [], savings: savings(0, 0) }));
    const a = await agent.call("route_task", { task: "x" });
    expect(a.content.map((c: any) => c.text).join("\n")).not.toContain("ToolRouter saved");
  });

  it("the savings tool reports this session and the account", async () => {
    const g = await gateway(
      () => ({ decision: "call", tool: "gh_list_issues", args: { repo: "a/b" }, kind: "read", savings: savings(34_648, 0.103944) }),
      (c) => (c.search === "?days=7" ? { body: report } : undefined),
    );
    await g.call("route_task", { task: "list issues in a/b" });
    const r = await g.call("savings", { days: 7 });
    expect(r.isError).toBeFalsy();
    expect(r.content[0].text).toContain("This session: 1 route (1 call, 0 clarify, 0 agent), ~34.6K tokens saved (95%, ~$0.10 est.");
    expect(r.content[0].text).toContain("Last 7 days");
    expect(r.content[0].text).toContain("https://toolrouter.tinyhumans.ai/docs/Savings");
    expect(r.structuredContent).toMatchObject({ days: 7, session: { routes: 1, tokens_saved: 34_648 }, account: { total: { routes: 40 } } });
  });

  it("the savings tool says how this session's tool runs came about", async () => {
    const g = await gateway((c) =>
      c.body.task === "write" ? { decision: "call", tool: "gh_create_issue", args: { repo: "a/b", title: "t" }, kind: "write" } : { decision: "call", tool: "gh_list_issues", args: { repo: "a/b" }, kind: "read" },
    );
    await g.call("route_task", { task: "read" });
    await g.call("route_task", { task: "write" });
    await g.call("call_tool", { name: "gh_create_issue", arguments: { title: "t", repo: "a/b" } });
    const r = await g.call("savings", {});
    expect(r.structuredContent.runs).toMatchObject({ tools_run: 2, failed: 0, by_source: { route: 2 }, changed_values: 0, proposed_not_run: 0 });
    expect(r.content[0].text).toContain("Tools run: 2 (2 routed).");
  });

  it("reports searches and tool runs to the account, and adds a search's savings to the session", async () => {
    const reports: any[] = [];
    const g = await gateway(
      () => ({ decision: "call", tool: "gh_list_issues", args: { repo: "a/b" }, kind: "read" }),
      undefined,
      (c) => {
        reports.push(c.body);
        return { body: { savings: (c.body.searches ?? []).map(() => savings(900, 0.0027)) } };
      },
    );
    await g.call("route_task", { task: "read" });
    const found = await g.call("find_tools", { query: "issues" });
    await g.call("find_tools", { query: "issues again" });
    await g.call("call_tool", { name: "gh_create_issue", arguments: { title: "secret", repo: "a/b" } });
    const r = await g.call("savings", {});
    expect(reports.flatMap((b) => b.runs)).toEqual([{ source: "route", ok: true }, { source: "search", ok: true }]);
    const b = searchBaseline(g.catalog, toolSearchOf("test")!, [], { model: "claude-sonnet-4-5", inputUsdPerMtok: 3 });
    const searches = reports.flatMap((x) => x.searches);
    expect(searches).toEqual([
      { baseline: b, answer_tokens: Math.round(found.content[0].text.length / 4) },
      { baseline: b, answer_tokens: expect.any(Number), after: "search" },
    ]);
    expect(JSON.stringify(reports)).not.toMatch(/secret|gh_/); // no values and no tool names
    expect(r.structuredContent.session).toMatchObject({ routes: 1, searches: 2, tokens_saved: 1800 });
    expect(r.content[0].text).toContain("and 2 find_tools searches");
  });

  it("keeps a report the router could not take, and stops on a router without the endpoint", async () => {
    const seen: any[] = [];
    let fail: ToolRouterError | undefined = new ToolRouterError("down", 503, "unavailable");
    const reporter = new ActivityReporter({ activity: async (r) => (seen.push(r), fail ? Promise.reject(fail) : []) });
    reporter.run({ source: "route", ok: true });
    await reporter.flush();
    fail = undefined;
    reporter.run({ source: "repeat", ok: false });
    await reporter.flush();
    expect(seen.at(-1).runs).toEqual([{ source: "route", ok: true }, { source: "repeat", ok: false }]);
    fail = new ToolRouterError("late", 0, "timeout");
    reporter.run({ source: "direct", ok: true });
    await reporter.flush();
    await reporter.flush();
    expect(seen).toHaveLength(3); // it may have been counted, so not again
    fail = new ToolRouterError("no", 404, "not_found");
    for (let i = 0; i < 3; i++) (reporter.run({ source: "direct", ok: true }), await reporter.flush());
    expect(seen).toHaveLength(4);
  });

  it("the savings tool degrades when the router has no /savings", async () => {
    const g = await gateway(() => ({}));
    const r = await g.call("savings", {});
    expect(r.isError).toBeFalsy();
    expect(r.content[0].text).toContain("This session: no routed tasks yet.");
    expect(r.content[0].text).toContain("Account savings: not available on this router.");
    expect(r.structuredContent.account).toBeUndefined();
  });

  it("reads the frontier model and price from the environment", () => {
    expect(frontierFromEnv({ ANTHROPIC_MODEL: "claude-opus", TOOLROUTER_FRONTIER_INPUT_PRICE: "15" })).toEqual({ model: "claude-opus", inputUsdPerMtok: 15 });
    expect(frontierFromEnv({ TOOLROUTER_FRONTIER_MODEL: "m", CLAUDE_MODEL: "c", TOOLROUTER_FRONTIER_INPUT_PRICE: "" })).toEqual({ model: "m" });
    expect(frontierFromEnv({ TOOLROUTER_FRONTIER_INPUT_PRICE: "cheap" })).toEqual({});
  });
});

describe("plugin session hook", () => {
  const hook = new URL("../../../plugins/claude-code/hooks/session-start.mjs", import.meta.url).href;
  it("mentions the 30-day savings, and says nothing without a key, on a 404 or on an error", async () => {
    const { savingsNote } = await import(/* @vite-ignore */ hook);
    const f = fakeFetch((c) => (c.path === "/api/savings" && c.search === "?days=30" ? { body: report } : undefined));
    const env = { TOOLROUTER_API_KEY: "trk_x" };
    expect(await savingsNote({ env, fetchImpl: f.fetch, version: "0.5.1" })).toBe("ToolRouter saved ~1.2M tokens (77%, ~$3.70 est.) over the last 30 days.");
    expect(f.calls[0]!.headers["x-toolrouter-client"]).toBe("claude-code/0.5.1");
    // an older server: pct_saved missing, so it comes from baseline_tokens; with no baseline either, no percentage
    const old = fakeFetch((c) => (c.path === "/api/savings" ? { body: { total: { ...report.total, pct_saved: undefined } } } : undefined));
    expect(await savingsNote({ env, fetchImpl: old.fetch })).toBe("ToolRouter saved ~1.2M tokens (77%, ~$3.70 est.) over the last 30 days.");
    const bare = fakeFetch((c) => (c.path === "/api/savings" ? { body: { total: { tokens_saved: 5000, cost_saved_usd: 0.0042 } } } : undefined));
    expect(await savingsNote({ env, fetchImpl: bare.fetch })).toBe("ToolRouter saved ~5K tokens (~$0.0042 est.) over the last 30 days.");
    expect(await savingsNote({ env: {}, fetchImpl: f.fetch })).toBe("");
    expect(await savingsNote({ env: { ...env, TOOLROUTER_URL: "http://localhost:8080" }, fetchImpl: f.fetch })).toBe("");
    const boom = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await savingsNote({ env, fetchImpl: boom })).toBe("");
  });
});
