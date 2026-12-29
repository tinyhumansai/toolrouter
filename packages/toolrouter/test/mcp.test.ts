import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { ToolRouter } from "../src/client.js";
import { buildCatalog, expandEnv, toolName } from "../src/mcp/catalog.js";
import { clientNameOf, createGatewayServer, gatewayInstructions, localNow, nameClientAfterApp } from "../src/mcp/server.js";
import { VERSION } from "../src/version.js";
import { clientFor, demoServer, fakeFetch, type Call } from "./fakes.js";

const NOW = "2026-12-19T10:00:00+05:30";

async function gateway(route: (c: Call) => object, accepts?: string[]) {
  const demo = await demoServer();
  const catalog = await buildCatalog(
    { mcpServers: { gh: { command: "unused" } }, tools: [{ name: "crm_find", description: "Find a CRM contact" }] },
    async () => demo.client,
  );
  const f = fakeFetch((c) => {
    if (c.path === "/v1/sessions") return { status: 201, body: { session_id: "ses_1", accepts } };
    if (c.path === "/v1/sessions/ses_1/route") return { body: { confidence: 0.9, backend: "decider", route_id: "rt", ...route(c) } };
    if (c.path === "/v1/sessions/ses_1/shortlist")
      return { body: { session_id: "ses_1", tools: [{ name: "gh_list_issues", description: "List open issues in a repository.", score: 1 }] } };
  });
  const server = createGatewayServer({ catalog, router: new ToolRouter({ baseUrl: "http://r", fetch: f.fetch }), now: () => NOW });
  const client = await clientFor(server);
  const call = async (name: string, args: object) => (await client.callTool({ name, arguments: args as Record<string, unknown> })) as any;
  return { call, client, demo, f, catalog };
}

describe("catalog", () => {
  it("names tools <server>_<tool> in the router charset and keeps read/write from annotations", async () => {
    const demo = await demoServer();
    const c = await buildCatalog({ mcpServers: { gh: { command: "x" } } }, async () => demo.client);
    expect(c.tools.map((t) => [t.name, t.kind, t.integration])).toEqual([
      ["gh_list_issues", "read", "gh"],
      ["gh_create_issue", "write", "gh"],
    ]);
    expect(c.get("gh_create_issue")?.remoteName).toBe("create issue");
    expect(toolName("my server", "a/b")).toBe("my_server_a_b");
  });

  it("records a server that fails to connect and keeps the others", async () => {
    const c = await buildCatalog({ mcpServers: { bad: { command: "x" } }, tools: [{ name: "t", description: "d" }] }, async () => {
      throw new Error("spawn ENOENT");
    });
    expect(c.failures).toEqual([{ server: "bad", error: "spawn ENOENT" }]);
    expect(c.tools.map((t) => t.name)).toEqual(["t"]);
  });

  it("expands ${VAR} and ${VAR:-default}", () => {
    expect(expandEnv({ a: ["${X}", "${Y:-d}"], b: 1 }, { X: "x" })).toEqual({ a: ["x", "d"], b: 1 });
  });
});

describe("gateway server", () => {
  it("passes on the task's labelled values, also when a model sends them as JSON text", async () => {
    const g = await gateway(() => ({ decision: "agent" }), ["values"]);
    const values = { "issue number": 12, repository: "a/b" };
    await g.call("route_task", { task: "Close an issue", values });
    await g.call("route_task", { task: "Close an issue", values: JSON.stringify(values) });
    await g.call("route_task", { task: "List my issues", values: {} });
    const sent = g.f.calls.filter((c) => c.path.endsWith("/route")).map((c) => c.body);
    expect(sent.map((b) => b.values)).toEqual([values, values, undefined]);
    expect(sent[0].task).toBe("Close an issue");
  });

  it("sends the name of the app that connected with every request", async () => {
    const demo = await demoServer();
    const catalog = await buildCatalog({ mcpServers: { gh: { command: "unused" } } }, async () => demo.client);
    const f = fakeFetch((c) => (c.path === "/v1/sessions" ? { status: 201, body: { session_id: "ses_1" } } : { body: { decision: "agent", route_id: "rt" } }));
    const router = new ToolRouter({ baseUrl: "http://r", fetch: f.fetch, client: "mcp" });
    const server = createGatewayServer({ catalog, router });
    nameClientAfterApp(server, router);
    const [near, far] = InMemoryTransport.createLinkedPair();
    const app = new Client({ name: "codex-mcp-client", version: "0.180.0" });
    await Promise.all([server.connect(far), app.connect(near)]);
    await app.callTool({ name: "route_task", arguments: { task: "List my issues", values: {} } });
    expect(f.calls.length).toBeGreaterThan(1);
    expect(new Set(f.calls.map((c) => c.headers["x-toolrouter-client"]))).toEqual(new Set([`codex/${VERSION}`]));
  });

  it("turns any app name into a client name the server keeps as it is", () => {
    expect(clientNameOf("claude-code")).toBe("claude-code");
    expect(clientNameOf("codex-mcp-client")).toBe("codex");
    expect(clientNameOf(" Visual Studio\nCode/1 é")).toBe("visual-studio-code-1");
    expect(clientNameOf("x".repeat(99))).toBe("x".repeat(32));
    for (const none of [undefined, "", "é"]) expect(clientNameOf(none)).toBe("mcp");
  });

  it("offers route_task, find_tools, call_tool and savings", async () => {
    const { client } = await gateway(() => ({}));
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name)).toEqual(["route_task", "find_tools", "call_tool", "savings"]);
    // Hosts that defer MCP tools behind a tool search load the routing tools up front.
    expect(tools.filter((t) => t.name !== "savings").every((t) => t._meta?.["anthropic/alwaysLoad"] === true)).toBe(true);
  });

  it("names the configured services to every client that connects, before the catalog is ready", async () => {
    const server = createGatewayServer({ catalog: new Promise(() => {}), router: new ToolRouter({ baseUrl: "http://r" }), services: ["github", "notion"] });
    const client = await clientFor(server);
    const said = client.getInstructions();
    expect(said).toContain("the user's connected services: github, notion.");
    expect(gatewayInstructions([])).not.toContain("command-line");
    // Nor does tools/list wait for it: this catalog never comes.
    const tools = (await client.listTools(undefined, { timeout: 1000 })).tools;
    expect(tools.find((t) => t.name === "route_task")?.description).toContain("Connected services: github, notion.");
  });

  it("asks for route_task before a service's command-line client, which Claude Code's own prompt prefers for GitHub", () => {
    expect(gatewayInstructions(["github"])).toContain("call route_task first, not the command-line tool");
    expect(gatewayInstructions([])).not.toContain("command-line tool");
  });

  it("says which services and to call route_task first within 250 characters, where Codex cuts the note", () => {
    const many = ["github", "notion", ...Array.from({ length: 1000 }, (_, i) => `service-number-${i}`)];
    for (const services of [["github", "notion"], many]) {
      const start = gatewayInstructions(services).slice(0, 250);
      expect(start).toContain("github, notion");
      expect(start).toContain("call route_task first, not a command-line tool.");
    }
    // Names left out of the start are listed further down, once.
    expect(gatewayInstructions(many)).toContain("service-number-20,");
    expect(gatewayInstructions(["github", "notion"]).match(/notion/g)).toHaveLength(1);
  });

  it("keeps the instructions under Claude Code's limit with a thousand services", () => {
    const names = Array.from({ length: 1000 }, (_, i) => `service-number-${i}`);
    const said = gatewayInstructions(names);
    expect(said.length).toBeLessThan(2048);
    expect(said).toMatch(/service-number-0, .* and \d+ more \(find_tools searches them\)/);
    expect(gatewayInstructions(["x".repeat(3000)]).length).toBeLessThan(2048);
  });

  it("registers the catalog once and runs a routed read on its server", async () => {
    const g = await gateway(() => ({ decision: "call", tool: "gh_list_issues", args: { repo: "a/b" }, kind: "read" }));
    const r = await g.call("route_task", { task: "list issues in a/b" });
    expect(r.isError).toBeFalsy();
    expect(r.content.map((c: any) => c.text).join("\n")).toContain("list_issues ok");
    expect(g.demo.calls).toEqual([{ name: "list_issues", args: { repo: "a/b" } }]);
    const create = g.f.calls.find((c) => c.path === "/v1/sessions")!;
    expect(create.body.tools.map((t: any) => t.name)).toEqual(["gh_list_issues", "gh_create_issue", "crm_find"]);
    expect(g.f.calls.find((c) => c.path.endsWith("/route"))!.body).toMatchObject({ task: "list issues in a/b", now: NOW });
  });

  it("proposes a write instead of running it, and call_tool runs it", async () => {
    const g = await gateway(() => ({ decision: "call", tool: "gh_create_issue", args: { repo: "a/b", title: "t" }, kind: "write" }));
    const r = await g.call("route_task", { task: "open an issue" });
    expect(r.content[0].text).toContain("Proposed call");
    expect(g.demo.calls).toEqual([]);
    const done = await g.call("call_tool", { name: "gh_create_issue", arguments: { repo: "a/b", title: "t" } });
    expect(done.content[0].text).toBe("create issue ok");
  });

  it("does not run a config-only tool", async () => {
    const g = await gateway(() => ({ decision: "call", tool: "crm_find", args: {}, kind: "read" }));
    expect((await g.call("route_task", { task: "find ann" })).content[0].text).toContain("The host has to run this tool");
    expect((await g.call("call_tool", { name: "crm_find" })).isError).toBe(true);
  });

  it("returns clarify and agent answers as text", async () => {
    const c = await gateway(() => ({ decision: "clarify", tool: "gh_create_issue", missing: ["title"], question: "What title?" }));
    expect((await c.call("route_task", { task: "open an issue" })).content[0].text).toContain("clarify: What title?");
    const a = await gateway(() => ({ decision: "agent", tools: ["gh_list_issues"] }));
    const text = (await a.call("route_task", { task: "triage everything" })).content[0].text;
    expect(text).toContain("agent:");
    expect(text).toContain('"repo"');
  });

  it("find_tools returns ranked tools with schemas", async () => {
    const g = await gateway(() => ({}));
    const out = JSON.parse((await g.call("find_tools", { query: "issues" })).content[0].text);
    expect(out.tools[0]).toMatchObject({ name: "gh_list_issues", kind: "read", runnable: true, input_schema: { required: ["repo"] } });
  });

  it("explains an unreachable router as a tool error, not a crash", async () => {
    const demo = await demoServer();
    const catalog = await buildCatalog({ mcpServers: { gh: { command: "x" } } }, async () => demo.client);
    const router = new ToolRouter({
      baseUrl: "http://nowhere",
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    const client = await clientFor(createGatewayServer({ catalog, router }));
    const r = (await client.callTool({ name: "route_task", arguments: { task: "x" } })) as any;
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("TOOLROUTER_URL");
  });

  it("says how to configure tools when there are none", async () => {
    const client = await clientFor(createGatewayServer({ catalog: await buildCatalog({}), router: new ToolRouter({ baseUrl: "http://r" }) }));
    const r = (await client.callTool({ name: "route_task", arguments: { task: "x" } })) as any;
    expect(r.content[0].text).toContain(".toolrouter.json");
  });
});

describe("localNow", () => {
  it("formats RFC 3339 with an offset", () => {
    expect(localNow(new Date())).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  });
});

describe("loadConfig", () => {
  it("treats an empty TOOLROUTER_CONFIG as unset and finds the user config", async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const { loadConfig } = await import("../src/mcp/catalog.js");
    const home = mkdtempSync(join(tmpdir(), "toolrouter-test-"));
    mkdirSync(join(home, "toolrouter"));
    writeFileSync(join(home, "toolrouter", "config.json"), JSON.stringify({ execute: "none", tools: [{ name: "t", description: "${D}" }] }));
    const { config, path } = loadConfig(undefined, { TOOLROUTER_CONFIG: "", XDG_CONFIG_HOME: home, D: "desc" });
    expect(path).toBe(join(home, "toolrouter", "config.json"));
    expect(config).toEqual({ execute: "none", tools: [{ name: "t", description: "desc" }] });
    expect(() => loadConfig("/nope/missing.json", {})).toThrow("not found");
  });
});

describe("services in route_task", () => {
  it("names the connected services and their tool counts", async () => {
    const { client } = await gateway(() => ({}));
    const route = (await client.listTools()).tools.find((t) => t.name === "route_task")!;
    expect(route.description).toContain("Connected services: gh (2 tools), host tools (1 tool).");
  });

  it("asks for a task without its values, and for every value under a label", async () => {
    const { client } = await gateway(() => ({}));
    const route = (await client.listTools()).tools.find((t) => t.name === "route_task")!;
    const { task, values } = route.inputSchema.properties as Record<string, { description: string }>;
    expect(route.inputSchema.required).toEqual(["task", "values"]);
    expect(task!.description).toMatch(/the app, the action/);
    expect(task!.description).toMatch(/Leave the values out/);
    expect(values!.description).toMatch(/Every value the task needs/);
    expect(values!.description).toMatch(/fields and columns, letter for letter/);
  });
});

describe("loadConfig merge", () => {
  it("merges the user config with the project's, the project winning", async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const { loadConfig } = await import("../src/mcp/catalog.js");
    const root = mkdtempSync(join(tmpdir(), "toolrouter-merge-"));
    mkdirSync(join(root, "xdg", "toolrouter"), { recursive: true });
    writeFileSync(join(root, "xdg", "toolrouter", "config.json"), JSON.stringify({ mcpServers: { a: { command: "user-a" }, b: { command: "b" } } }));
    writeFileSync(join(root, ".toolrouter.json"), JSON.stringify({ mcpServers: { a: { command: "project-a" } }, execute: "all" }));
    const cwd = process.cwd();
    process.chdir(root);
    try {
      const { config, paths } = loadConfig(undefined, { XDG_CONFIG_HOME: join(root, "xdg") });
      expect(config).toEqual({ mcpServers: { a: { command: "project-a" }, b: { command: "b" } }, execute: "all" });
      expect(paths).toHaveLength(2);
    } finally {
      process.chdir(cwd);
    }
  });
});
