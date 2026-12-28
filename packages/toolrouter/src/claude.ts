/**
 * Move Claude Code's MCP servers behind the tool router, and back.
 *
 * `takeover` copies servers from Claude Code's config (`~/.claude.json`: the
 * user scope, and the local scope of one project) into the gateway's config
 * (`~/.config/toolrouter/config.json`), then removes them from Claude Code
 * with `claude mcp remove`. Claude then sees the gateway's four tools instead
 * of every server's tools, and the gateway runs the servers. Each moved entry
 * is kept, as it was, in `takeover.json` beside the config, so `restore` can
 * put it back with `claude mcp add-json`.
 *
 * A server Claude Code is signed in to moves with that sign-in (`claude-auth.ts`), unless the
 * caller gives no `logins`. Any other HTTP server with no static headers is probed (`probe`): one that answers
 * without sign-in moves as is; one that asks for OAuth sign-in moves only with
 * `withOAuth` (or when named in `include`), marked `oauth: true`, and needs
 * `toolrouter-mcp login <name>` once; one that cannot be reached stays. Google's servers look
 * open but refuse every call, so they are known by address, not by the probe. So does a stdio
 * server whose command is not installed.
 * claude.ai connectors and plugin servers are not in `~/.claude.json`, so they
 * cannot move. But one for the same address as a moved server would leave
 * Claude with two ways to it, so takeover hides it (`hideDirect`), and
 * `restore` shows it again.
 */
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import type { GatewayConfig, ServerConfig } from "./mcp/catalog.js";
import type { LoginFinder } from "./claude-auth.js";
import { forgetLogin, importLogin, readLogin, type StoredLogin } from "./mcp/oauth.js";
import { missingClient, needsPresetClient } from "./mcp/providers.js";

export type Scope = "user" | "local";

/** A server entry as Claude Code stores it. */
export type ClaudeServer = Record<string, unknown> & {
  type?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
};

export interface PlanItem {
  name: string;
  scope: Scope;
  /** The project a local-scope server belongs to. */
  project?: string;
  entry: ClaudeServer;
  /** What the gateway runs, when it can. */
  gateway?: ServerConfig;
  /** Why it stays in Claude Code. */
  skip?: string;
  /** An HTTP server without static headers, not probed yet. */
  unprobed?: boolean;
  /** It needs `toolrouter-mcp login <name>` once moved. */
  needsLogin?: boolean;
  /** Claude Code's saved sign-in moves with it. */
  movesLogin?: boolean;
}

export interface Paths {
  /** Claude Code's config, default `~/.claude.json` (or `$CLAUDE_CONFIG_DIR/.claude.json`). */
  claudeJson: string;
  /** The gateway's config, default `~/.config/toolrouter/config.json`. */
  gatewayConfig: string;
  /** The backup of moved entries, beside the gateway config. */
  backup: string;
  /** Claude Code's user settings, default `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`). */
  settings: string;
}

export function defaultPaths(env: NodeJS.ProcessEnv = process.env): Paths {
  const home = homedir();
  const claudeJson = env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, ".claude.json") : join(home, ".claude.json");
  const gatewayConfig = env.TOOLROUTER_CONFIG || join(env.XDG_CONFIG_HOME || join(home, ".config"), "toolrouter", "config.json");
  const settings = join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json");
  return { claudeJson, gatewayConfig, backup: join(dirname(gatewayConfig), "takeover.json"), settings };
}

/** True for an entry that runs the gateway itself. */
function isGateway(name: string, e: ClaudeServer): boolean {
  return name === "toolrouter" || JSON.stringify([e.command, e.args]).includes("toolrouter-mcp");
}

/** What the gateway would run for a Claude Code entry, or why it cannot. */
export function toGateway(name: string, e: ClaudeServer, include: string[] = []): Pick<PlanItem, "gateway" | "skip" | "unprobed" | "needsLogin"> {
  if (isGateway(name, e)) return { skip: "the tool router itself" };
  const type = e.type ?? (e.command ? "stdio" : e.url ? "http" : undefined);
  if (type === "stdio" && e.command) {
    return { gateway: { command: e.command, args: e.args ?? [], ...(e.env && Object.keys(e.env).length ? { env: e.env } : {}) } };
  }
  if ((type === "http" || type === "sse") && e.url) {
    const headers = e.headers && Object.keys(e.headers).length ? e.headers : undefined;
    const gateway: ServerConfig = { url: e.url, ...(type === "sse" ? { type: "sse" as const } : {}), ...(headers ? { headers } : {}) };
    if (!headers && !include.includes(name)) return { gateway, unprobed: true, skip: "not probed yet: it may need an OAuth sign-in" };
    if (!headers && needsPresetClient(e.url)) return signIn(gateway);
    return { gateway };
  }
  return { skip: `transport ${type ?? "unknown"} is not supported by the gateway` };
}

/** Move a server that needs a sign-in, unless there is no client to sign in with. */
function signIn(gateway: ServerConfig): Pick<PlanItem, "gateway" | "skip" | "needsLogin"> {
  const missing = "url" in gateway ? missingClient(gateway.url) : undefined;
  return missing ? { skip: missing } : { gateway: { ...gateway, oauth: true } as ServerConfig, needsLogin: true };
}

/** The servers in Claude Code's config, and what takeover would do with each. */
export function plan(opts: { paths: Paths; project?: string; only?: string[]; include?: string[] }): PlanItem[] {
  if (!existsSync(opts.paths.claudeJson)) return [];
  const cfg = JSON.parse(readFileSync(opts.paths.claudeJson, "utf8"));
  const project = resolve(opts.project ?? process.cwd());
  const items: PlanItem[] = [];
  const add = (scope: Scope, servers: Record<string, ClaudeServer> | undefined, proj?: string) => {
    for (const [name, entry] of Object.entries(servers ?? {})) {
      if (opts.only && !opts.only.includes(name)) continue;
      items.push({ name, scope, ...(proj ? { project: proj } : {}), entry, ...toGateway(name, entry, opts.include) });
    }
  };
  add("user", cfg.mcpServers);
  add("local", cfg.projects?.[project]?.mcpServers, project);
  return items;
}

/** What a server answers without credentials. */
export type ProbeResult = "open" | "oauth" | "unreachable";
export type Prober = (gateway: ServerConfig) => Promise<ProbeResult>;

/** Connect without credentials and list tools: `open` if that works, `oauth` on a 401. */
export const probeServer: Prober = async (g) => {
  if (!("url" in g)) return "open";
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const client = new Client({ name: "toolrouter-probe", version: "0" });
  const signal = AbortSignal.timeout(10_000);
  try {
    const transport =
      g.type === "sse"
        ? new (await import("@modelcontextprotocol/sdk/client/sse.js")).SSEClientTransport(new URL(g.url), { requestInit: { signal } })
        : new (await import("@modelcontextprotocol/sdk/client/streamableHttp.js")).StreamableHTTPClientTransport(new URL(g.url), { requestInit: { signal } });
    await client.connect(transport, { signal });
    await client.listTools(undefined, { signal });
    return "open";
  } catch (err) {
    // The SDK reports the HTTP status in `code` (its message can be empty), or as an UnauthorizedError.
    const code = (err as { code?: unknown })?.code;
    const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
    return code === 401 || code === 403 || /401|unauthori[sz]ed|invalid_token|www-authenticate/i.test(msg) ? "oauth" : "unreachable";
  } finally {
    await client.close().catch(() => undefined);
  }
};

/** True when a stdio command is certainly not there: an absolute path or a bare name that no PATH folder has. */
function commandMissing(g: ServerConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!("command" in g) || g.command.includes("${") || process.platform === "win32") return false;
  if (isAbsolute(g.command)) return !existsSync(g.command);
  if (g.command.includes("/")) return false; // relative to a folder we do not know
  const path = g.env?.PATH ?? env.PATH;
  return !!path && !path.includes("${") && !path.split(delimiter).some((d) => existsSync(join(d || ".", g.command)));
}

/**
 * Probe the unprobed items (in parallel) and settle each: `open` moves; `oauth` moves with
 * `withOAuth` (or when named in `include`, already settled) marked `oauth: true`; else it stays.
 */
export async function probe(items: PlanItem[], opts: { withOAuth?: boolean; prober?: Prober; logins?: LoginFinder } = {}): Promise<PlanItem[]> {
  const prober = opts.prober ?? probeServer;
  return Promise.all(
    items.map(async (i): Promise<PlanItem> => {
      if (i.gateway && commandMissing(i.gateway)) return { ...i, gateway: undefined, skip: `its command was not found: ${i.entry.command}` };
      if (!i.gateway) return i;
      const { unprobed: _u, skip: _s, ...rest } = i;
      if (opts.logins && "url" in i.gateway && !i.gateway.headers && opts.logins(i.name, i.gateway.url)) {
        return { ...rest, gateway: { ...i.gateway, oauth: true }, movesLogin: true };
      }
      if (!i.unprobed) return i;
      const known = "url" in i.gateway && needsPresetClient(i.gateway.url);
      const r = known ? "oauth" : await prober(i.gateway).catch((): ProbeResult => "unreachable");
      if (r === "open") return rest;
      if (r === "unreachable") return { ...rest, gateway: undefined, skip: "could not reach it without Claude Code's credentials" };
      return opts.withOAuth
        ? { ...rest, gateway: undefined, ...signIn(i.gateway) }
        : { ...rest, gateway: undefined, skip: "needs an OAuth sign-in: move it with --with-oauth, then run toolrouter-mcp login " + i.name };
    }),
  );
}

/** Runs `claude` with arguments in a folder; tests pass a fake. */
export type ClaudeRunner = (args: string[], cwd?: string) => Promise<void>;

export const runClaude: ClaudeRunner = (args, cwd) =>
  new Promise((ok, fail) => {
    // Node reports a missing cwd as "spawn claude ENOENT", as if claude were not installed.
    if (cwd && !existsSync(cwd)) return fail(new Error(`the project folder ${cwd} does not exist`));
    execFile("claude", args, { cwd, timeout: 60_000 }, (err, _out, stderr) =>
      // Not err.message: it can repeat the whole command, and add-json's holds the server's secrets.
      err ? fail(new Error(`claude ${args.slice(0, 3).join(" ")} failed: ${stderr.trim() || (err.killed ? "timed out" : err.code)}`)) : ok(),
    );
  });

interface Backup {
  /** `hid`: takeover hid Claude Code's direct servers at this address, so restore shows them again. */
  moved: Array<{ name: string; scope: Scope; project?: string; entry: ClaudeServer; gatewayName: string; at: string; hid?: string }>;
}

function readJson<T>(path: string, empty: T): T {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : empty;
}

function writePrivate(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600); // entries can hold tokens, as they did in ~/.claude.json
}

interface ClaudeSettings {
  deniedMcpServers?: Array<{ serverUrl?: string; serverName?: string }>;
}

/** Read, change and write Claude Code's settings. False, and nothing written, when they cannot be read or `change` says no. */
function editSettings(path: string, change: (s: ClaudeSettings) => boolean): boolean {
  try {
    const settings = readJson<ClaudeSettings>(path, {});
    if (!change(settings)) return false;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(settings, null, 2) + "\n");
    return true;
  } catch {
    return false; // not worth failing a takeover: Claude only keeps a second way to the service
  }
}

/**
 * Hide other direct servers at a moved server's address, such as the claude.ai connector for the same service.
 * `deniedMcpServers` keeps them out of the session. A `permissions.deny` rule would not do: Claude reads it as
 * "the user blocked this service" and then avoids the router too.
 */
function hideDirect(paths: Paths, url: string): boolean {
  // A project's own entry for this address (say, for another account) did not move, so it must keep working.
  const projects = readJson<{ projects?: Record<string, { mcpServers?: Record<string, ClaudeServer> }> }>(paths.claudeJson, {}).projects ?? {};
  if (Object.values(projects).some((p) => Object.values(p.mcpServers ?? {}).some((e) => e.url === url))) return false;
  return editSettings(paths.settings, (s) => {
    if (s.deniedMcpServers?.some((d) => d.serverUrl === url)) return false; // the user's own rule: not ours to undo
    s.deniedMcpServers = [...(s.deniedMcpServers ?? []), { serverUrl: url }];
    return true;
  });
}

function showDirect(paths: Paths, url: string): void {
  editSettings(paths.settings, (s) => {
    const left = (s.deniedMcpServers ?? []).filter((d) => d.serverUrl !== url);
    if (left.length === s.deniedMcpServers?.length) return false;
    if (left.length) s.deniedMcpServers = left;
    else delete s.deniedMcpServers;
    return true;
  });
}

/**
 * Move the movable items: write them to the gateway config and the backup
 * first, then remove each from Claude Code. Returns the names moved.
 */
export async function takeover(items: PlanItem[], paths: Paths, run: ClaudeRunner = runClaude, logins?: LoginFinder, authDir?: string): Promise<string[]> {
  const movable = items.filter((i) => i.gateway && !i.unprobed);
  if (!movable.length) return [];
  const gw = readJson<GatewayConfig>(paths.gatewayConfig, {});
  const backup = readJson<Backup>(paths.backup, { moved: [] });
  gw.mcpServers ??= {};
  const names = new Map<PlanItem, string>();
  for (const i of movable) {
    // A local server whose name is taken in the gateway gets a suffix.
    let n = i.name;
    if (gw.mcpServers[n] && JSON.stringify(gw.mcpServers[n]) !== JSON.stringify(i.gateway)) n = `${i.name}-${i.scope}`;
    gw.mcpServers[n] = i.gateway!;
    names.set(i, n);
    backup.moved = backup.moved.filter((m) => !(m.name === i.name && m.scope === i.scope && m.project === i.project));
    backup.moved.push({ name: i.name, scope: i.scope, project: i.project, entry: i.entry, gatewayName: n, at: new Date().toISOString() });
  }
  writePrivate(paths.gatewayConfig, gw);
  writePrivate(paths.backup, backup);
  const moved: string[] = [];
  for (const i of movable) {
    // Before the removal, which deletes Claude Code's copy.
    if (i.movesLogin && "url" in i.gateway!) {
      const found = logins?.(i.name, i.gateway.url);
      if (found) importLogin(names.get(i)!, found, authDir);
      else i.needsLogin = true;
    }
    await run(["mcp", "remove", i.name, "-s", i.scope], i.project);
    moved.push(names.get(i)!);
    if (i.scope === "user" && i.entry.url && hideDirect(paths, i.entry.url)) {
      backup.moved.find((m) => m.scope === "user" && m.name === i.name)!.hid = i.entry.url;
      writePrivate(paths.backup, backup);
    }
  }
  return moved;
}

export interface RestoreResult {
  restored: string[];
  /** Servers Claude Code did not take back. They stay behind the router and in the backup. */
  failed: Array<{ name: string; scope: Scope; error: string }>;
  /** Restored, but its sign-in could not go back: sign in again in Claude Code. */
  signIn: string[];
}

/** Put moved servers back into Claude Code (all, or those named) and out of the gateway config, with its sign-in (`giveBack`). One failure does not stop the rest. */
export async function restore(paths: Paths, only?: string[], run: ClaudeRunner = runClaude, giveBack?: (login: StoredLogin) => boolean, authDir?: string): Promise<RestoreResult> {
  const backup = readJson<Backup>(paths.backup, { moved: [] });
  const gw = readJson<GatewayConfig>(paths.gatewayConfig, {});
  const back = backup.moved.filter((m) => !only || only.includes(m.name) || only.includes(m.gatewayName));
  const restored: string[] = [];
  const failed: RestoreResult["failed"] = [];
  const signIn: string[] = [];
  for (const m of back) {
    // First: Claude Code refuses to add a server its settings hide.
    if (m.hid) showDirect(paths, m.hid);
    try {
      await run(["mcp", "add-json", m.name, JSON.stringify(m.entry), "-s", m.scope], m.project);
    } catch (err) {
      failed.push({ name: m.name, scope: m.scope, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    if (gw.mcpServers) delete gw.mcpServers[m.gatewayName];
    backup.moved = backup.moved.filter((x) => x !== m);
    restored.push(m.name);
    // After add-json, which Claude Code needs first; then the gateway keeps no copy.
    const login = readLogin(m.gatewayName, authDir);
    if (login) {
      if (!giveBack?.(login)) signIn.push(m.name);
      forgetLogin(m.gatewayName, authDir);
    }
    // Saved after each one, so a failure part-way leaves both files true.
    writePrivate(paths.gatewayConfig, gw);
    writePrivate(paths.backup, backup);
  }
  return { restored, failed, signIn };
}

/** One line per item, for the CLI. */
export function describePlan(items: PlanItem[]): string {
  if (!items.length) return "No MCP servers in Claude Code's user or local config.";
  return items
    .map((i) => {
      const verb = i.gateway && !i.unprobed ? "move" : "keep";
      const note = i.skip ?? (i.movesLogin ? "with Claude Code's sign-in" : i.needsLogin ? `then sign in: toolrouter-mcp login ${i.name}` : "");
      return `${verb}  ${i.name} (${i.scope}${i.project ? ` ${i.project}` : ""})${note ? `: ${note}` : ""}`;
    })
    .join("\n");
}
