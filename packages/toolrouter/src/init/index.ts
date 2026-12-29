/**
 * `toolrouter-mcp init <app>`: write the gateway into an app's MCP config.
 *
 *   toolrouter-mcp init <cursor|claude-desktop|vscode|windsurf|cline|gemini|codex|zed|continue> [--global] [--yes]
 *
 * Prints what it would write and changes nothing without `--yes`. JSON configs are merged (other servers
 * are kept, an existing `toolrouter` entry is left alone); a config that is not plain JSON (Zed's settings
 * may hold comments) or is YAML/TOML is never rewritten: the snippet is printed instead (Codex: appended
 * only when it has no `[mcp_servers.toolrouter]` table yet).
 *
 * The entries are the same as the ready-to-copy files under `integrations/` and `plugins/`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * `--prefix=/` keeps npx from reading the project it starts in: npm refuses to run in one whose `devEngines` asks
 * for pnpm. The gateway still runs in that folder. Not `-g`: it fails when the package is not in npm's cache yet.
 */
export const GATEWAY_ARGS = ["--prefix=/", "-y", "-p", "@tinyhumansai/toolrouter@^0.8.0", "toolrouter-mcp"];

export interface InitTarget {
  /** Config file to write; undefined when the app has no file to edit (print only). */
  file?: string;
  /** Resulting file text, or undefined when it cannot be merged safely. */
  content?: string;
  /** What to tell the user: the entry to add, notes, and what was skipped. */
  notes: string[];
  /** The file already has a `toolrouter` entry. */
  exists: boolean;
}

export interface InitEnv {
  cwd: string;
  home: string;
  platform: NodeJS.Platform;
  /** Reads a file's text, or undefined when it does not exist. */
  read: (path: string) => string | undefined;
}

export const defaultEnv = (): InitEnv => ({
  cwd: process.cwd(),
  home: homedir(),
  platform: process.platform,
  read: (p) => (existsSync(p) ? readFileSync(p, "utf8") : undefined),
});

const entry = (client: string, key: string, extra: Record<string, unknown> = {}) => ({
  command: "npx",
  args: GATEWAY_ARGS,
  env: { TOOLROUTER_API_KEY: key, TOOLROUTER_CLIENT: client },
  ...extra,
});

interface JsonApp {
  root: string;
  client: string;
  key: string;
  extra?: Record<string, unknown>;
  top?: Record<string, unknown>;
  file: (env: InitEnv, global: boolean) => string;
  notes: string[];
}

const JSON_APPS: Record<string, JsonApp> = {
  cursor: {
    root: "mcpServers", client: "cursor", key: "${env:TOOLROUTER_API_KEY}",
    file: (e, g) => join(g ? e.home : e.cwd, ".cursor", "mcp.json"),
    notes: ["Export TOOLROUTER_API_KEY where Cursor starts from. Rules file: integrations/cursor/.cursor/rules/toolrouter.mdc"],
  },
  "claude-desktop": {
    root: "mcpServers", client: "claude-desktop", key: "trk_REPLACE_ME",
    file: (e) =>
      e.platform === "darwin" ? join(e.home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
      : e.platform === "win32" ? join(process.env.APPDATA ?? join(e.home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json")
      : join(e.home, ".config", "Claude", "claude_desktop_config.json"),
    notes: ["Replace trk_REPLACE_ME with your key, then restart Claude Desktop."],
  },
  vscode: {
    root: "servers", client: "vscode", key: "${input:toolrouter-api-key}", extra: { type: "stdio" },
    top: { inputs: [{ type: "promptString", id: "toolrouter-api-key", description: "ToolRouter API key (trk_…)", password: true }] },
    file: (e) => join(e.cwd, ".vscode", "mcp.json"),
    notes: ["VS Code asks for the key once. Copilot instructions: integrations/vscode/.github/copilot-instructions.md"],
  },
  windsurf: {
    root: "mcpServers", client: "windsurf", key: "${env:TOOLROUTER_API_KEY}",
    file: (e) => join(e.home, ".codeium", "windsurf", "mcp_config.json"),
    notes: ["Export TOOLROUTER_API_KEY where Windsurf starts from."],
  },
  cline: {
    root: "mcpServers", client: "cline", key: "trk_REPLACE_ME", extra: { disabled: false, autoApprove: ["route_task", "find_tools", "savings"] },
    file: (e) => join(e.home, ".cline", "data", "settings", "cline_mcp_settings.json"),
    notes: ["This is the Cline CLI's settings file; in the IDE extension use MCP Servers > Configure. Replace trk_REPLACE_ME with your key."],
  },
  gemini: {
    root: "mcpServers", client: "gemini-cli", key: "$TOOLROUTER_API_KEY", extra: { timeout: 120000 },
    file: (e, g) => join(g ? e.home : e.cwd, ".gemini", "settings.json"),
    notes: ["Export TOOLROUTER_API_KEY. For the rules, use the extension in plugins/gemini-cli."],
  },
};

const CODEX_BLOCK = `
[mcp_servers.toolrouter]
command = "npx"
args = ["--prefix=/", "-y", "-p", "@tinyhumansai/toolrouter@^0.8.0", "toolrouter-mcp"]
env_vars = ["TOOLROUTER_API_KEY"]
startup_timeout_sec = 60
tool_timeout_sec = 120

[mcp_servers.toolrouter.env]
TOOLROUTER_CLIENT = "codex"

[mcp_servers.toolrouter.tools.route_task]
approval_mode = "approve"

[mcp_servers.toolrouter.tools.find_tools]
approval_mode = "approve"

[mcp_servers.toolrouter.tools.savings]
approval_mode = "approve"
`;

export const APP_NAMES = [...Object.keys(JSON_APPS), "codex", "zed", "continue"];

/** What `init <app>` would write. Pure apart from `env.read`. */
export function planInit(app: string, env: InitEnv, opts: { global?: boolean } = {}): InitTarget {
  const j = JSON_APPS[app];
  if (j) {
    const file = j.file(env, !!opts.global);
    const raw = env.read(file);
    let doc: Record<string, any> = {};
    if (raw?.trim()) {
      try {
        doc = JSON.parse(raw);
      } catch {
        return { file, exists: false, notes: [`${file} is not plain JSON (comments?); not rewriting it. Add this under "${j.root}":`, JSON.stringify({ toolrouter: { ...entry(j.client, j.key, j.extra) } }, null, 2)] };
      }
    }
    const servers = (doc[j.root] ??= {});
    if (servers.toolrouter) return { file, exists: true, notes: [`${file} already has a toolrouter entry; left alone.`] };
    servers.toolrouter = entry(j.client, j.key, j.extra);
    for (const [k, v] of Object.entries(j.top ?? {})) if (!doc[k]) doc[k] = v;
    return { file, exists: false, content: JSON.stringify(doc, null, 2) + "\n", notes: j.notes };
  }
  if (app === "codex") {
    const file = join(env.home, ".codex", "config.toml");
    const raw = env.read(file) ?? "";
    if (/^\[mcp_servers\.toolrouter\]/m.test(raw)) return { file, exists: true, notes: [`${file} already has [mcp_servers.toolrouter]; left alone.`] };
    return { file, exists: false, content: raw + (raw && !raw.endsWith("\n") ? "\n" : "") + CODEX_BLOCK, notes: ["Export TOOLROUTER_API_KEY. Copy integrations/codex/AGENTS.md into your repo."] };
  }
  if (app === "zed")
    return { notes: ['Add to Zed settings.json (context_servers):', JSON.stringify({ context_servers: { toolrouter: entry("zed", "trk_REPLACE_ME") } }, null, 2)], exists: false };
  if (app === "continue")
    return {
      exists: false,
      notes: [
        "Save as .continue/mcpServers/toolrouter.yaml (the key from a Continue secret named TOOLROUTER_API_KEY):",
        `name: ToolRouter\nversion: 0.0.1\nschema: v1\nmcpServers:\n  - name: toolrouter\n    type: stdio\n    command: npx\n    args:\n${GATEWAY_ARGS.map((a) => `      - "${a}"`).join("\n")}\n    env:\n      TOOLROUTER_API_KEY: \${{ secrets.TOOLROUTER_API_KEY }}\n      TOOLROUTER_CLIENT: continue`,
      ],
    };
  throw new Error(`unknown app "${app}" (one of: ${APP_NAMES.join(", ")})`);
}

/** The `init` command. Returns the text to print; writes only with `yes`. */
export function init(args: string[], env: InitEnv = defaultEnv()): { text: string; code: number } {
  const app = args.find((a) => !a.startsWith("--"));
  if (!app) return { text: `usage: toolrouter-mcp init <${APP_NAMES.join("|")}> [--global] [--yes]`, code: 2 };
  let t: InitTarget;
  try {
    t = planInit(app, env, { global: args.includes("--global") });
  } catch (e) {
    return { text: (e as Error).message, code: 2 };
  }
  const lines: string[] = [];
  if (t.file) lines.push(`${app}: ${t.file}${t.exists ? " (already configured)" : ""}`);
  lines.push(...t.notes);
  if (t.content !== undefined && t.file) {
    if (args.includes("--yes")) {
      mkdirSync(dirname(t.file), { recursive: true });
      writeFileSync(t.file, t.content);
      lines.push(`\nWrote ${t.file}.`);
    } else lines.push(`\nDry run: nothing changed. Run again with --yes to write it.`);
  }
  return { text: lines.join("\n"), code: 0 };
}

/** CLI entry: print the result, return the exit code. */
export function run(args: string[]): number {
  const r = init(args);
  (r.code ? console.error : console.log)(r.text);
  return r.code;
}
