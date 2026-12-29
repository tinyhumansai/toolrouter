/**
 * The gateway's tool catalog: the tools of downstream MCP servers (which it
 * can run) plus plain tool definitions from the config (which it can only
 * route, never run).
 *
 * Config: `TOOLROUTER_CONFIG` alone, or else `~/.config/toolrouter/config.json`
 * merged with the project's `./.toolrouter.json`, in the same
 * shape as Claude's `.mcp.json` plus a few keys:
 *
 * ```json
 * {
 *   "mcpServers": {
 *     "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_TOKEN": "${GITHUB_TOKEN}" } },
 *     "linear": { "url": "https://mcp.linear.app/mcp", "headers": { "Authorization": "Bearer ${LINEAR_KEY}" } }
 *   },
 *   "tools": [{ "name": "crm_find_contact", "description": "Find a contact", "parameters": { "type": "object" } }],
 *   "execute": "reads"
 * }
 * ```
 *
 * `${VAR}` in any string is replaced from the environment.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ExecutePolicy } from "../shim.js";
import type { Scope, Tool } from "../types.js";
import type { OAuthPreset } from "./oauth.js";
import { serverOAuth } from "./providers.js";

export type ServerConfig =
  | { command: string; args?: string[]; env?: Record<string, string>; cwd?: string; disabled?: boolean }
  /**
   * `oauth`: sign in with `toolrouter-mcp login <name>`; tokens in `~/.config/toolrouter/auth/`.
   * `true` registers a client with the server, or uses the built-in one (`providers.ts`) where it cannot;
   * an object uses one you created.
   */
  | { url: string; type?: "http" | "sse"; headers?: Record<string, string>; oauth?: boolean | OAuthPreset; disabled?: boolean };

export interface GatewayConfig {
  mcpServers?: Record<string, ServerConfig>;
  /** Tools to route over that the gateway cannot run (the host runs them). */
  tools?: Tool[];
  execute?: ExecutePolicy;
  scope?: Scope;
}

/** The part of an MCP `Client` the gateway uses (tests pass in-memory clients). */
export interface McpClientLike {
  listTools(params?: { cursor?: string }): Promise<{ tools: McpTool[]; nextCursor?: string }>;
  callTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<unknown>;
  getInstructions?(): string | undefined;
  close?(): Promise<void>;
}

export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean };
  _meta?: Record<string, unknown>;
}

/** A catalog entry: the tool as the router sees it, and how to run it, if the gateway can. */
export interface CatalogEntry {
  tool: Tool;
  server?: string;
  client?: McpClientLike;
  /** The tool's name on its server. */
  remoteName?: string;
  /** The server asks hosts that defer tools to load this one in full. */
  alwaysLoad?: boolean;
}

export class Catalog {
  private readonly byName = new Map<string, CatalogEntry>();
  /** Servers that failed to connect, with why. */
  readonly failures: Array<{ server: string; error: string }> = [];
  private readonly clients: McpClientLike[] = [];
  /** What each server tells a client when it connects, for the savings baseline. */
  readonly instructions: string[] = [];

  get entries(): CatalogEntry[] {
    return [...this.byName.values()];
  }
  get tools(): Tool[] {
    return this.entries.map((e) => e.tool);
  }
  get(name: string): CatalogEntry | undefined {
    return this.byName.get(name);
  }

  /** Add a plain tool (routable, not runnable). Replaces one with the same name. */
  addTool(tool: Tool): void {
    this.byName.set(tool.name, { tool });
  }

  /** Add every tool of a connected MCP server as `<server>_<tool>`. */
  async addServer(server: string, client: McpClientLike): Promise<number> {
    this.clients.push(client);
    const said = client.getInstructions?.();
    if (said) this.instructions.push(said);
    let cursor: string | undefined;
    let n = 0;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      for (const t of page.tools) {
        const name = this.uniqueName(toolName(server, t.name));
        this.byName.set(name, { tool: fromMcp(name, server, t), server, client, remoteName: t.name, ...(t._meta?.["anthropic/alwaysLoad"] === true ? { alwaysLoad: true } : {}) });
        n++;
      }
      cursor = page.nextCursor;
    } while (cursor);
    return n;
  }

  /** Tool counts per server (and `host` for config-only tools), for descriptions and the cache. */
  summary(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const e of this.byName.values()) {
      const k = e.server ?? "host";
      out[k] = (out[k] ?? 0) + 1;
    }
    return out;
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.clients.map((c) => c.close?.()));
  }

  private uniqueName(name: string): string {
    if (!this.byName.has(name)) return name;
    for (let i = 2; ; i++) {
      const suffix = `_${i}`;
      const candidate = name.slice(0, 128 - suffix.length) + suffix;
      if (!this.byName.has(candidate)) return candidate;
    }
  }
}

/** `<server>_<tool>`, limited to the router's name charset and length. */
export function toolName(server: string, tool: string): string {
  return `${server}_${tool}`.replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 128);
}

/** An MCP tool as a router tool. Read/write comes from the MCP annotations when they say. */
export function fromMcp(name: string, server: string, t: McpTool): Tool {
  const a = t.annotations ?? {};
  const kind = a.readOnlyHint === true ? "read" : a.readOnlyHint === false || a.destructiveHint === true ? "write" : undefined;
  const title = t.title ?? a.title;
  const description = (t.description?.trim() || title || t.name).slice(0, 16_000);
  return { name, description, parameters: t.inputSchema, integration: server, ...(kind ? { kind } : {}) };
}

/** The user config: `$XDG_CONFIG_HOME/toolrouter/config.json` (default `~/.config/…`). */
export function userConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "toolrouter", "config.json");
}

/**
 * Read the config: `path` or `TOOLROUTER_CONFIG` alone when given (a missing file throws); otherwise
 * the user config (`~/.config/toolrouter/config.json`, where `takeover` moves Claude Code's servers)
 * merged with the project's `./.toolrouter.json`, which wins on a name clash. No file → empty config.
 * `path` is the last file read; `paths` all of them.
 */
export function loadConfig(path?: string, env: NodeJS.ProcessEnv = process.env): { config: GatewayConfig; path?: string; paths: string[] } {
  const explicit = path || env.TOOLROUTER_CONFIG || undefined;
  if (explicit && !existsSync(resolve(explicit))) throw new Error(`toolrouter config not found: ${resolve(explicit)}`);
  const files = (explicit ? [resolve(explicit)] : [userConfigPath(env), resolve(".toolrouter.json")]).filter(
    (f, i, all) => existsSync(f) && all.indexOf(f) === i,
  );
  const config: GatewayConfig = {};
  for (const f of files) {
    const c = expandEnv(JSON.parse(readFileSync(f, "utf8")), env) as GatewayConfig;
    if (c.mcpServers) config.mcpServers = { ...config.mcpServers, ...c.mcpServers };
    if (c.tools) config.tools = [...(config.tools ?? []).filter((t) => !c.tools!.some((x) => x.name === t.name)), ...c.tools];
    if (c.execute) config.execute = c.execute;
    if (c.scope) config.scope = c.scope;
  }
  return { config, path: files.at(-1), paths: files };
}

/** Replace `${VAR}` (and `${VAR:-default}`) in every string. */
export function expandEnv(v: unknown, env: NodeJS.ProcessEnv): unknown {
  if (typeof v === "string") return v.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, k, d) => env[k] ?? d ?? "");
  if (Array.isArray(v)) return v.map((x) => expandEnv(x, env));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expandEnv(x, env)]));
  return v;
}

/** Connect to one configured server over stdio or Streamable HTTP. */
export async function connectServer(name: string, cfg: ServerConfig): Promise<McpClientLike> {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const client = new Client({ name: `toolrouter-gateway/${name}`, version: "0.1.0" });
  if ("command" in cfg) {
    const { StdioClientTransport, getDefaultEnvironment } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    await client.connect(
      new StdioClientTransport({
        command: cfg.command,
        args: cfg.args ?? [],
        env: { ...getDefaultEnvironment(), ...cfg.env },
        cwd: cfg.cwd,
        stderr: "ignore",
      }),
    );
  } else {
    const preset = serverOAuth(name, cfg);
    const authProvider = cfg.oauth ? new (await import("./oauth.js")).FileOAuthProvider(name, undefined, undefined, preset) : undefined;
    // Google's servers list their tools without a sign-in: do not offer tools that every call would refuse.
    if (preset && !authProvider?.tokens()) throw new Error(`not signed in to "${name}": run \`toolrouter-mcp login ${name}\``);
    const init = { requestInit: { headers: cfg.headers ?? {} }, authProvider };
    if (cfg.type === "sse") {
      const { SSEClientTransport } = await import("@modelcontextprotocol/sdk/client/sse.js");
      await client.connect(new SSEClientTransport(new URL(cfg.url), init));
    } else {
      const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
      await client.connect(new StreamableHTTPClientTransport(new URL(cfg.url), init));
    }
  }
  return client;
}

/** Build the catalog from a config: connect every enabled server (failures are recorded, not thrown). */
export async function buildCatalog(
  config: GatewayConfig,
  connect: (name: string, cfg: ServerConfig) => Promise<McpClientLike> = connectServer,
): Promise<Catalog> {
  const catalog = new Catalog();
  const servers = Object.entries(config.mcpServers ?? {}).filter(([, c]) => !c.disabled);
  const clients = await Promise.allSettled(servers.map(([name, cfg]) => connect(name, cfg)));
  for (const [i, r] of clients.entries()) {
    const name = servers[i]![0];
    try {
      if (r.status === "rejected") throw r.reason;
      await catalog.addServer(name, r.value);
    } catch (err) {
      catalog.failures.push({ server: name, error: err instanceof Error ? err.message : String(err) });
    }
  }
  for (const t of config.tools ?? []) catalog.addTool(t);
  return catalog;
}

/** Where the gateway notes what it is serving, for the plugin's session hook. */
export function catalogCachePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "toolrouter", "catalog.json");
}

/** Write server names and tool counts (no schemas, no secrets) to the cache. Best effort. */
export function writeCatalogCache(catalog: Catalog, path = catalogCachePath()): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const body = { updated_at: new Date().toISOString(), servers: catalog.summary(), failures: catalog.failures.map((f) => f.server) };
    writeFileSync(path, JSON.stringify(body, null, 2) + "\n");
  } catch {
    // The cache only improves the hook's note; never fail the gateway over it.
  }
}
