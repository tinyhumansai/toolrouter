import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describePlan, plan, probe, restore, runClaude, takeover, toGateway, type ClaudeServer, type Paths } from "../src/claude.js";
import { loadConfig } from "../src/mcp/catalog.js";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "toolrouter-claude-"));
  const paths: Paths = { claudeJson: join(dir, ".claude.json"), gatewayConfig: join(dir, "tr", "config.json"), backup: join(dir, "tr", "takeover.json"), settings: join(dir, "settings.json") };
  writeFileSync(
    paths.claudeJson,
    JSON.stringify({
      mcpServers: {
        github: { type: "stdio", command: "npx", args: ["-y", "gh-mcp"], env: { GITHUB_TOKEN: "t" } },
        linear: { type: "http", url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer x" } },
        notion: { type: "http", url: "https://mcp.notion.com/mcp" },
        legacy: { type: "sse", url: "https://old.example/sse", headers: { k: "v" } },
        toolrouter: { command: "npx", args: ["-p", "@tinyhumansai/toolrouter", "toolrouter-mcp"] },
      },
      projects: { "/work/app": { mcpServers: { db: { command: "db-mcp" } } } },
    }),
  );
  const calls: Array<{ args: string[]; cwd?: string }> = [];
  const run = async (args: string[], cwd?: string) => void calls.push({ args, cwd });
  return { dir, paths, calls, run };
}

describe("takeover plan", () => {
  it("moves stdio and header-auth servers, keeps OAuth-style HTTP servers and itself", () => {
    const { paths } = setup();
    const items = plan({ paths, project: "/work/app" });
    expect(items.map((i) => [i.name, i.scope, i.gateway && !i.unprobed ? "move" : "keep"])).toEqual([
      ["github", "user", "move"],
      ["linear", "user", "move"],
      ["notion", "user", "keep"],
      ["legacy", "user", "move"],
      ["toolrouter", "user", "keep"],
      ["db", "local", "move"],
    ]);
    expect(plan({ paths, project: "/work/app", include: ["notion"] }).find((i) => i.name === "notion")?.gateway).toEqual({
      url: "https://mcp.notion.com/mcp",
    });
    expect(toGateway("legacy", { type: "sse", url: "u", headers: { a: "b" } }).gateway).toEqual({ url: "u", type: "sse", headers: { a: "b" } });
    expect(toGateway("w", { type: "ws", url: "ws://x" }).skip).toContain("not supported");
  });

  it("writes the gateway config and backup before removing, privately, and restore undoes it", async () => {
    const { paths, calls, run } = setup();
    const items = plan({ paths, project: "/work/app", only: ["github", "db"] });
    expect(await takeover(items, paths, run)).toEqual(["github", "db"]);
    const gw = JSON.parse(readFileSync(paths.gatewayConfig, "utf8"));
    expect(gw.mcpServers).toEqual({ github: { command: "npx", args: ["-y", "gh-mcp"], env: { GITHUB_TOKEN: "t" } }, db: { command: "db-mcp", args: [] } });
    expect(statSync(paths.gatewayConfig).mode & 0o777).toBe(0o600);
    expect(calls).toEqual([
      { args: ["mcp", "remove", "github", "-s", "user"], cwd: undefined },
      { args: ["mcp", "remove", "db", "-s", "local"], cwd: "/work/app" },
    ]);
    // The gateway reads the moved servers from the user config.
    expect(Object.keys(loadConfig(undefined, { TOOLROUTER_CONFIG: paths.gatewayConfig }).config.mcpServers ?? {})).toEqual(["github", "db"]);

    calls.length = 0;
    expect(await restore(paths, ["github"], run)).toEqual({ restored: ["github"], failed: [], signIn: [] });
    expect(calls[0]!.args.slice(0, 3)).toEqual(["mcp", "add-json", "github"]);
    expect(JSON.parse(calls[0]!.args[3]!)).toEqual({ type: "stdio", command: "npx", args: ["-y", "gh-mcp"], env: { GITHUB_TOKEN: "t" } });
    expect(Object.keys(JSON.parse(readFileSync(paths.gatewayConfig, "utf8")).mcpServers)).toEqual(["db"]);
    expect(JSON.parse(readFileSync(paths.backup, "utf8")).moved.map((m: any) => m.name)).toEqual(["db"]);
  });

  it("hides the direct servers at a moved address, and restore shows them again", async () => {
    const { paths, run } = setup();
    const url = "https://mcp.linear.app/mcp";
    const before = { theme: "dark", permissions: { deny: ["Bash(rm *)"] }, deniedMcpServers: [{ serverName: "theirs" }] };
    writeFileSync(paths.settings, JSON.stringify(before));
    const settings = () => JSON.parse(readFileSync(paths.settings, "utf8"));
    await takeover(plan({ paths, only: ["github", "linear"] }), paths, run);
    expect(settings()).toEqual({ ...before, deniedMcpServers: [{ serverName: "theirs" }, { serverUrl: url }] });
    await restore(paths, undefined, run);
    expect(settings()).toEqual(before);
  });

  it("does not hide an address the user already hides, one a project still uses, or anything when the settings cannot be read", async () => {
    const url = "https://mcp.linear.app/mcp";
    const mine = setup();
    writeFileSync(mine.paths.settings, JSON.stringify({ deniedMcpServers: [{ serverUrl: url }] }));
    await takeover(plan({ paths: mine.paths, only: ["linear"] }), mine.paths, mine.run);
    await restore(mine.paths, undefined, mine.run);
    expect(JSON.parse(readFileSync(mine.paths.settings, "utf8"))).toEqual({ deniedMcpServers: [{ serverUrl: url }] });

    const project = setup();
    const cfg = JSON.parse(readFileSync(project.paths.claudeJson, "utf8"));
    cfg.projects["/work/other"] = { mcpServers: { linear2: { type: "http", url } } };
    writeFileSync(project.paths.claudeJson, JSON.stringify(cfg));
    await takeover(plan({ paths: project.paths, only: ["linear"] }), project.paths, project.run);
    expect(existsSync(project.paths.settings)).toBe(false);

    const broken = setup();
    writeFileSync(broken.paths.settings, "{ not json");
    expect(await takeover(plan({ paths: broken.paths, only: ["linear"] }), broken.paths, broken.run)).toEqual(["linear"]);
    expect(readFileSync(broken.paths.settings, "utf8")).toBe("{ not json");
  });

  it("restores the others when Claude Code refuses one, and keeps that one for another try", async () => {
    const { paths, run } = setup();
    await takeover(plan({ paths, project: "/work/app", only: ["github", "legacy", "db"] }), paths, run);
    const refuse = async (args: string[]) => {
      if (args[2] === "github") throw new Error("MCP server github already exists in user config");
    };
    expect(await restore(paths, undefined, refuse)).toEqual({
      signIn: [],
      restored: ["legacy", "db"],
      failed: [{ name: "github", scope: "user", error: "MCP server github already exists in user config" }],
    });
    expect(Object.keys(JSON.parse(readFileSync(paths.gatewayConfig, "utf8")).mcpServers)).toEqual(["github"]);
    expect(await restore(paths, undefined, run)).toEqual({ restored: ["github"], failed: [], signIn: [] });
  });

  it("says when a project folder is gone", async () => {
    await expect(runClaude(["mcp", "list"], "/no/such/folder")).rejects.toThrow("the project folder /no/such/folder does not exist");
  });

  it("leaves Claude Code alone when writing the gateway config fails", async () => {
    const { paths, calls, run } = setup();
    writeFileSync(join(paths.gatewayConfig, "..").replace(/tr$/, "tr"), "not a dir"); // a file where the folder should be
    await expect(takeover(plan({ paths, only: ["github"] }), paths, run)).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe("probe", () => {
  it("moves an open server, keeps or moves an OAuth one by --with-oauth, keeps an unreachable one", async () => {
    const { paths } = setup();
    const items = plan({ paths, only: ["notion", "github"] });
    const open = await probe(items, { prober: async () => "open" });
    expect(open.find((i) => i.name === "notion")).toMatchObject({ gateway: { url: "https://mcp.notion.com/mcp" } });
    expect(open.find((i) => i.name === "notion")!.unprobed).toBeUndefined();

    const oauth = await probe(items, { prober: async () => "oauth" });
    expect(oauth.find((i) => i.name === "notion")!.gateway).toBeUndefined();
    expect(describePlan(oauth)).toContain("keep  notion (user): needs an OAuth sign-in");
    const withOAuth = await probe(items, { prober: async () => "oauth", withOAuth: true });
    expect(withOAuth.find((i) => i.name === "notion")).toMatchObject({ gateway: { url: "https://mcp.notion.com/mcp", oauth: true }, needsLogin: true });
    expect(describePlan(withOAuth)).toContain("move  notion (user): then sign in: toolrouter-mcp login notion");

    const down = await probe(items, { prober: async () => { throw new Error("boom"); } });
    expect(down.find((i) => i.name === "notion")).toMatchObject({ skip: expect.stringContaining("could not reach") });
    // stdio servers are never connected to
    expect(down.find((i) => i.name === "github")!.gateway).toBeDefined();
  });

  it("keeps a stdio server whose command is not installed", async () => {
    const item = (name: string, entry: ClaudeServer) => ({ name, scope: "user" as const, entry, ...toGateway(name, entry) });
    const out = await probe([
      item("bare", { command: "no-such-command-xyz" }),
      item("path", { command: "/no/such/server" }),
      item("ok", { command: process.execPath }),
      item("variable", { command: "${HOME}/bin/server" }),
      item("ownpath", { command: "no-such-command-xyz", env: { PATH: "${HOME}/bin" } }),
    ]);
    expect(out.filter((i) => i.gateway).map((i) => i.name)).toEqual(["ok", "variable", "ownpath"]);
    expect(describePlan(out)).toContain("keep  bare (user): its command was not found: no-such-command-xyz");
  });

  it("never moves an unprobed server", async () => {
    const { paths, calls, run } = setup();
    expect(await takeover(plan({ paths, only: ["notion"] }), paths, run)).toEqual([]);
    expect(calls).toEqual([]);
  });
});
