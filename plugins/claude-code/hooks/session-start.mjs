#!/usr/bin/env node
// SessionStart hook: tell Claude which services sit behind the tool router, so it
// reaches them through route_task instead of looking for their tools. Reads the
// gateway's configs for the server names, and the gateway's cache for tool
// counts. With TOOLROUTER_API_KEY set, it also asks the router what it saved
// over the last 30 days (2 s timeout) and mentions it. Prints nothing when there
// is nothing to say. Never fails or slows the session over an error.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const env = process.env;
const read = (p) => {
  try {
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : undefined;
  } catch {
    return undefined;
  }
};

/** The API root, as the SDK's resolveBaseUrl does it. */
export function resolveBaseUrl(url) {
  const u = new URL(url);
  let path = u.pathname.replace(/\/+$/, "");
  if (!path) {
    if (u.hostname === "toolrouter.tinyhumans.ai") path = "/api";
    else if (/(^|\.)tinyhumans\.ai$/.test(u.hostname)) path = "/api/router";
    else path = "/v1";
  }
  return u.origin + path;
}

/** `950`, `13.6K`, `1.2M`. */
export function formatTokens(n) {
  const v = Math.round(n);
  if (Math.abs(v) < 1000) return String(v);
  const [d, unit] = Math.abs(v) < 1e6 ? [1e3, "K"] : Math.abs(v) < 1e9 ? [1e6, "M"] : [1e9, "B"];
  const x = v / d;
  return `${Math.abs(x) >= 100 ? Math.round(x) : Number(x.toFixed(1))}${unit}`;
}

/** `$12.34`, `$0.0042`. */
export function formatUsd(v) {
  if (!v) return "$0.00";
  const a = Math.abs(v);
  return `${v < 0 ? "-" : ""}$${a >= 0.01 ? a.toFixed(2) : Number(a.toPrecision(2)).toString()}`;
}

/** The share of baseline tokens saved (0-100, one decimal): the server's `pct_saved`, else `tokens_saved / baseline_tokens`; undefined without either. */
export function pctSaved(t) {
  if (typeof t?.pct_saved === "number" && Number.isFinite(t.pct_saved)) return t.pct_saved;
  if (typeof t?.baseline_tokens !== "number" || !Number.isFinite(t.baseline_tokens)) return undefined;
  return t.baseline_tokens > 0 ? Math.round((1000 * (t.tokens_saved ?? 0)) / t.baseline_tokens) / 10 : 0;
}

/** `92%`, `8.4%`: whole percent from 10 up, one decimal below. */
export function formatPct(p) {
  return p === undefined || !Number.isFinite(p) ? "" : `${p >= 10 ? Math.round(p) : Number(p.toFixed(1))}%`;
}

/** "ToolRouter saved ~N tokens (P%, ~$X est.) over the last 30 days", or "" (no key, no endpoint, error, nothing saved). */
export async function savingsNote({ env, fetchImpl = globalThis.fetch, timeoutMs = 2000, version = "0" }) {
  if (!env.TOOLROUTER_API_KEY || typeof fetchImpl !== "function") return "";
  try {
    const base = resolveBaseUrl(env.TOOLROUTER_URL || "https://toolrouter.tinyhumans.ai/api");
    const res = await fetchImpl(`${base}/savings?days=30`, {
      headers: { accept: "application/json", authorization: `Bearer ${env.TOOLROUTER_API_KEY}`, "x-toolrouter-client": `claude-code/${version}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return "";
    const t = (await res.json())?.total;
    if (!t || !(t.tokens_saved > 0)) return "";
    const pct = formatPct(pctSaved(t));
    return `ToolRouter saved ~${formatTokens(t.tokens_saved)} tokens (${pct ? `${pct}, ` : ""}~${formatUsd(t.cost_saved_usd ?? 0)} est.) over the last 30 days.`;
  } catch {
    return "";
  }
}

async function main() {
  const parts = [];
  try {
    const files = env.TOOLROUTER_CONFIG
      ? [resolve(env.TOOLROUTER_CONFIG)]
      : [join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "toolrouter", "config.json"), resolve(env.CLAUDE_PROJECT_DIR || ".", ".toolrouter.json")];
    const names = new Set();
    for (const f of files) for (const [n, c] of Object.entries(read(f)?.mcpServers ?? {})) if (!c?.disabled) names.add(n);
    if (names.size) {
      const counts = read(join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "toolrouter", "catalog.json"))?.servers ?? {};
      const list = [...names].map((n) => (counts[n] ? `${n} (${counts[n]} tools)` : n)).join(", ");
      parts.push(
        `Tool router: these services are connected through the toolrouter MCP server, and their own tools are not loaded in this session: ${list}. ` +
          `For any action on them, call the toolrouter route_task tool with one task and every value it needs, the way its description asks; it picks the tool and fills its arguments. ` +
          `If it answers 'agent', use find_tools and call_tool. Do not tell the user these services are unavailable because their tools are missing.`,
      );
    }
  } catch {
    // Never block a session over this note.
  }
  const version = read(join(dirname(fileURLToPath(import.meta.url)), "..", ".claude-plugin", "plugin.json"))?.version ?? "0";
  const saved = await savingsNote({ env, version });
  if (saved) parts.push(`${saved} (The toolrouter savings tool and /toolrouter:savings show details.)`);
  if (parts.length) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: parts.join(" ") } }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main().catch(() => undefined);
