import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GATEWAY_ARGS, init, planInit, type InitEnv } from "../src/init/index.js";

const env = (files: Record<string, string> = {}): InitEnv => ({ cwd: "/proj", home: "/home/me", platform: "darwin", read: (p) => files[p] });

describe("toolrouter-mcp init", () => {
  it("cursor: project .cursor/mcp.json with an env-interpolated key, other servers kept", () => {
    const t = planInit("cursor", env({ "/proj/.cursor/mcp.json": JSON.stringify({ mcpServers: { other: { command: "x" } } }) }));
    const c = JSON.parse(t.content!);
    expect(t.file).toBe("/proj/.cursor/mcp.json");
    expect(c.mcpServers.other).toEqual({ command: "x" });
    expect(c.mcpServers.toolrouter).toEqual({ command: "npx", args: GATEWAY_ARGS, env: { TOOLROUTER_API_KEY: "${env:TOOLROUTER_API_KEY}", TOOLROUTER_CLIENT: "cursor" } });
  });
  it("vscode: `servers` root with a password input", () => {
    const c = JSON.parse(planInit("vscode", env()).content!);
    expect(c.servers.toolrouter.type).toBe("stdio");
    expect(c.inputs[0]).toMatchObject({ id: "toolrouter-api-key", password: true });
  });
  it("claude-desktop: macOS path", () => expect(planInit("claude-desktop", env()).file).toBe("/home/me/Library/Application Support/Claude/claude_desktop_config.json"));
  it("leaves an existing toolrouter entry alone", () => {
    const t = planInit("windsurf", env({ "/home/me/.codeium/windsurf/mcp_config.json": JSON.stringify({ mcpServers: { toolrouter: { command: "mine" } } }) }));
    expect(t.exists).toBe(true);
    expect(t.content).toBeUndefined();
  });
  it("does not rewrite a config that is not plain JSON", () => {
    const t = planInit("gemini", env({ "/proj/.gemini/settings.json": '{ // c\n "a": 1 }' }));
    expect(t.content).toBeUndefined();
    expect(t.notes.join("\n")).toContain("not plain JSON");
  });
  it("codex: appends the TOML block once", () => {
    const t = planInit("codex", env({ "/home/me/.codex/config.toml": 'model = "x"' }));
    expect(t.content).toContain('model = "x"\n');
    expect(t.content).toContain("[mcp_servers.toolrouter]");
    expect(planInit("codex", env({ "/home/me/.codex/config.toml": t.content! })).exists).toBe(true);
  });
  it("dry run by default; --yes writes", () => {
    const dir = mkdtempSync(join(tmpdir(), "tr-init-"));
    const e: InitEnv = { cwd: dir, home: dir, platform: "linux", read: () => undefined };
    expect(init(["cursor"], e).text).toContain("Dry run");
    expect(() => readFileSync(join(dir, ".cursor/mcp.json"))).toThrow();
    init(["cursor", "--yes"], e);
    expect(JSON.parse(readFileSync(join(dir, ".cursor/mcp.json"), "utf8")).mcpServers.toolrouter.env.TOOLROUTER_CLIENT).toBe("cursor");
  });
  it("starts the gateway in a project that only allows pnpm, also the first time", () => {
    const dir = mkdtempSync(join(tmpdir(), "tr-npx-"));
    const pkg = join(dir, "pkg");
    const project = join(dir, "project");
    for (const d of [pkg, project]) mkdirSync(d);
    // A stand-in for the published package, so nothing is downloaded.
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "stand-in", version: "1.0.0", bin: { "toolrouter-mcp": "cli.js" } }));
    writeFileSync(join(pkg, "cli.js"), '#!/usr/bin/env node\nconsole.log("started in " + require("node:path").basename(process.cwd()));\n', { mode: 0o755 });
    writeFileSync(join(project, "package.json"), JSON.stringify({ devEngines: { packageManager: { name: "pnpm", onFail: "error" } } }));
    // Without the npm_* variables pnpm sets for the scripts it runs, and with an empty cache.
    const outer = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)));
    const env = { ...outer, npm_config_cache: join(dir, "cache"), npm_config_offline: "true" };
    spawnSync("npm", ["pack", "./pkg"], { cwd: dir, env });
    const args = GATEWAY_ARGS.map((a) => (a.startsWith("@tinyhumansai/") ? join(dir, "stand-in-1.0.0.tgz") : a));
    const r = spawnSync("npx", args, { cwd: project, encoding: "utf8", env });
    expect(r.stdout, r.stderr).toBe("started in project\n");
  }, 60_000);
  it("unknown app is a usage error", () => expect(init(["nope"]).code).toBe(2));
});
