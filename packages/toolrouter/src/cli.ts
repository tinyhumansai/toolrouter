#!/usr/bin/env node
/**
 * `toolrouter-mcp`: the tool router gateway as an MCP server over stdio, plus
 * commands that move Claude Code's MCP servers behind it.
 *
 *   toolrouter-mcp [config.json]          run the gateway (stdio)
 *   toolrouter-mcp status                 what is routed, and what takeover would move
 *   toolrouter-mcp takeover [--yes] [--with-oauth] [--only a,b] [--include a,b] [--project dir]
 *                                         move Claude Code's servers behind the router
 *                                         (prints the plan and changes nothing without --yes)
 *   toolrouter-mcp login <server>         OAuth sign-in for a moved remote server
 *   toolrouter-mcp restore [name ...]     put moved servers back into Claude Code
 *   toolrouter-mcp savings [--days N] [--json]
 *                                         tokens and dollars the router saved the account (also `toolrouter savings`)
 *
 * Environment:
 * - `TOOLROUTER_URL` (default https://toolrouter.tinyhumans.ai/api) and `TOOLROUTER_API_KEY` (a `trk_…`
 *   key from https://toolrouter.tinyhumans.ai/dashboard): the router. Portal
 *   (https://portal.tinyhumans.ai, `ptl_…` keys) and a self-hosted router work too.
 * - `TOOLROUTER_CONFIG`: one config file instead of `~/.config/toolrouter/config.json` + `./.toolrouter.json`.
 * - `TOOLROUTER_EXECUTE`: `reads` (default), `all` or `none`; overrides the config's `execute`.
 * - `TOOLROUTER_CLIENT`: the client name sent as `X-ToolRouter-Client`. Default for the
 *   gateway: the name the app gives when it connects (`claude-code`, `codex`), else `mcp`; `cli` for commands.
 * - `TOOLROUTER_FRONTIER_MODEL` (else `ANTHROPIC_MODEL` / `CLAUDE_MODEL`) and
 *   `TOOLROUTER_FRONTIER_INPUT_PRICE` (USD per million input tokens): the savings baseline's model.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { defaultPaths, describePlan, plan, probe, restore, takeover } from "./claude.js";
import { ToolRouter } from "./client.js";
import { ActivityReporter } from "./mcp/activity.js";
import { buildCatalog, loadConfig, writeCatalogCache } from "./mcp/catalog.js";
import { login } from "./mcp/oauth.js";
import { serverOAuth } from "./mcp/providers.js";
import { createGatewayServer, nameClientAfterApp, VERSION } from "./mcp/server.js";
import { formatSavingsReport, parseSavingsArgs, SAVINGS_METHOD_URL } from "./savings.js";
import type { ExecutePolicy } from "./shim.js";

const [cmd, ...rest] = process.argv.slice(2);

/** `--name value` or `--name=value` as a comma-separated list. */
function listFlag(name: string): string[] | undefined {
  const i = rest.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  const v = rest[i]!.includes("=") ? rest[i]!.split("=")[1] : rest[i + 1];
  return v ? v.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

switch (cmd) {
  case "--version":
  case "-v":
    console.log(VERSION);
    break;
  case "--help":
  case "-h":
    console.log(
      "toolrouter-mcp [config.json] | status | takeover [--yes] [--with-oauth] [--only a,b] [--include a,b] [--project dir] | login <server> | restore [name ...] | savings [--days N] [--json]\n" +
        "Env: TOOLROUTER_URL (default https://toolrouter.tinyhumans.ai/api), TOOLROUTER_API_KEY (trk_… from https://toolrouter.tinyhumans.ai/dashboard),\n" +
        "     TOOLROUTER_CONFIG, TOOLROUTER_EXECUTE=reads|all|none",
    );
    break;
  case "status":
  case "takeover": {
    const paths = defaultPaths();
    const project = listFlag("project")?.[0];
    // Only takeover reads Claude Code's saved sign-ins, not status.
    const logins = cmd === "takeover" && !rest.includes("--no-logins") ? (await import("./claude-auth.js")).claudeLogins() : undefined;
    const items = await probe(plan({ paths, project, only: listFlag("only"), include: listFlag("include") }), {
      withOAuth: rest.includes("--with-oauth"),
      logins,
    });
    if (cmd === "status") {
      const { config, paths: files } = loadConfig();
      const { existsSync } = await import("node:fs");
      const { authFile } = await import("./mcp/oauth.js");
      const routed = Object.entries(config.mcpServers ?? {}).map(([n, c]) =>
        "url" in c && c.oauth && !existsSync(authFile(n)) ? `${n} (not signed in: toolrouter-mcp login ${n})` : n,
      );
      console.log(`Routed by the gateway (${files.join(", ") || "no config"}): ${routed.join(", ") || "none"}`);
      console.log(`Still in Claude Code:\n${describePlan(items)}`);
      break;
    }
    console.log(describePlan(items));
    if (!rest.includes("--yes")) {
      console.log("\nDry run: nothing changed. Run again with --yes to move the servers marked 'move'.");
      break;
    }
    const moved = await takeover(items, paths, undefined, logins);
    const signIns = items.filter((i) => i.needsLogin && i.gateway).map((i) => `  toolrouter-mcp login ${i.name}`);
    console.log(
      moved.length
        ? `\nMoved behind the router: ${moved.join(", ")}.\nGateway config: ${paths.gatewayConfig}\nBackup: ${paths.backup}\n` +
            (signIns.length ? `Sign in to these once:\n${signIns.join("\n")}\n` : "") +
            "Restart Claude Code to apply: new sessions then use the router for these by themselves. Undo with: toolrouter-mcp restore"
        : "\nNothing to move.",
    );
    break;
  }
  case "login": {
    const name = rest[0];
    const { config } = loadConfig();
    const cfg = name ? config.mcpServers?.[name] : undefined;
    if (!cfg || !("url" in cfg)) {
      const remote = Object.entries(config.mcpServers ?? {}).filter(([, c]) => "url" in c).map(([n]) => n);
      console.error(`usage: toolrouter-mcp login <server>  (remote servers in the gateway config: ${remote.join(", ") || "none"})`);
      process.exit(1);
    }
    const tools = await login(name!, cfg.url, cfg.type, serverOAuth(name!, cfg));
    console.log(`Signed in to ${name}: ${tools.length} tools.`);
    process.exit(0);
  }
  case "init": process.exit((await import("./init/index.js")).run(rest));
  case "restore": {
    const names = rest.filter((a) => !a.startsWith("--"));
    const { returnLogin } = await import("./claude-auth.js");
    const { restored, failed, signIn } = await restore(defaultPaths(), names.length ? names : undefined, undefined, (l) => returnLogin(l));
    if (restored.length) console.log(`Restored to Claude Code: ${restored.join(", ")}. Restart Claude Code to apply.`);
    else if (!failed.length) console.log("Nothing to restore.");
    if (signIn.length) console.log(`Sign in to these again in Claude Code:\n${signIn.map((n) => `  claude mcp login ${n}`).join("\n")}`);
    if (failed.length) {
      console.error(
        `Not restored, still behind the router:\n${failed.map((f) => `  ${f.name} (${f.scope}): ${f.error}`).join("\n")}\n` +
          "Fix these and run restore again. If the name is taken, remove that server first: claude mcp remove <name> -s <scope>",
      );
      process.exitCode = 1;
    }
    break;
  }
  case "savings": {
    let args: { days: number; json: boolean };
    try {
      args = parseSavingsArgs(rest);
    } catch (err) {
      console.error(`toolrouter savings: ${err instanceof Error ? err.message : err}\nusage: toolrouter savings [--days N] [--json]`);
      process.exit(2);
    }
    const router = new ToolRouter({ client: process.env.TOOLROUTER_CLIENT || "cli" });
    try {
      const report = await router.savingsReport({ days: args.days });
      console.log(args.json ? JSON.stringify(report, null, 2) : `${formatSavingsReport(report, args.days)}\nEstimates; method: ${SAVINGS_METHOD_URL}`);
    } catch (err) {
      console.error(`toolrouter savings: ${err instanceof Error ? err.message : err}${router.baseUrl ? ` (${router.baseUrl})` : ""}`);
      process.exit(1);
    }
    break;
  }
  default:
    await serve(cmd);
}

async function serve(configPath?: string): Promise<void> {
  const { config, paths } = loadConfig(configPath);
  const policy = (process.env.TOOLROUTER_EXECUTE || config.execute || "reads") as ExecutePolicy;
  if (!["reads", "all", "none"].includes(policy)) {
    console.error(`toolrouter-mcp: TOOLROUTER_EXECUTE must be reads, all or none (got ${policy})`);
    process.exit(2);
  }
  const catalog = buildCatalog(config);
  catalog.then(
    (c) => {
      console.error(`toolrouter-mcp: ${c.tools.length} tools from ${paths.join(", ") || "no config file"}`);
      for (const f of c.failures) console.error(`toolrouter-mcp: server ${f.server} failed: ${f.error}`);
      writeCatalogCache(c);
    },
    (err) => console.error(`toolrouter-mcp: catalog failed: ${err}`),
  );
  const services = Object.entries(config.mcpServers ?? {}).filter(([, c]) => !c.disabled).map(([n]) => n);
  const router = new ToolRouter({ client: process.env.TOOLROUTER_CLIENT || "mcp" });
  const activity = new ActivityReporter(router);
  const server = createGatewayServer({ catalog, router, execute: policy, scope: config.scope, services, activity });
  if (!process.env.TOOLROUTER_CLIENT) nameClientAfterApp(server, router);
  await server.connect(new StdioServerTransport());
  const shutdown = async () => {
    await Promise.race([activity.flush(), new Promise((r) => setTimeout(r, 1500))]);
    await (await catalog.catch(() => undefined))?.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
