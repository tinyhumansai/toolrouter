/**
 * Savings: what the router saves the caller's frontier model, in tokens and dollars. The server
 * computes each request's `savings`; this module tallies them per process and formats them.
 * Every figure is an estimate. Method: https://toolrouter.tinyhumans.ai/docs/Savings
 */
import type { Decision, Savings, SavingsReport } from "./types.js";

export const SAVINGS_METHOD_URL = "https://toolrouter.tinyhumans.ai/docs/Savings";

/** Savings of the routes and searches made by one client (one process), summed. */
export interface SessionSavings {
  routes: number;
  calls: number;
  clarify: number;
  agent: number;
  /** Searches (`find_tools`) reported with `ToolRouter.activity`. */
  searches: number;
  tokens_saved: number;
  /** What the frontier model would have read without the router: `context_tokens * frontier_reads`, summed over the routes. */
  baseline_tokens: number;
  /** `tokens_saved / baseline_tokens * 100` (one decimal): the sums' ratio, not an average of per-route percentages. Undefined until a route reports a baseline. */
  pct_saved?: number;
  /** Gross. */
  cost_saved_usd: number;
  router_cost_usd: number;
  net_saved_usd: number;
}

export const emptySavings = (): SessionSavings => ({
  routes: 0,
  calls: 0,
  clarify: 0,
  agent: 0,
  searches: 0,
  tokens_saved: 0,
  baseline_tokens: 0,
  cost_saved_usd: 0,
  router_cost_usd: 0,
  net_saved_usd: 0,
});

/** Add one route answer to a tally (in place). */
export function addDecision(t: SessionSavings, d: Decision): void {
  t.routes++;
  if (d.decision === "call") t.calls++;
  else if (d.decision === "clarify") t.clarify++;
  else t.agent++;
  if (d.savings) addSavings(t, d.savings);
}

/** Add one search's savings to a tally (in place). They can be negative. */
export function addSearch(t: SessionSavings, s: Savings): void {
  t.searches++;
  addSavings(t, s);
}

function addSavings(t: SessionSavings, s: Savings): void {
  t.tokens_saved += num(s.tokens_saved);
  t.baseline_tokens += num(s.context_tokens) * num(s.frontier_reads);
  t.pct_saved = pctSaved({ tokens_saved: t.tokens_saved, baseline_tokens: t.baseline_tokens });
  t.cost_saved_usd += num(s.cost_saved_usd);
  t.router_cost_usd += num(s.router_cost_usd);
  t.net_saved_usd += num(s.net_saved_usd);
}

/** Anything that carries savings figures: a route's `savings`, a `/savings` total, a client's share, a tally. */
export interface PctInput {
  tokens_saved?: number;
  pct_saved?: number;
  baseline_tokens?: number;
  context_tokens?: number;
  frontier_reads?: number;
}

/**
 * The share of the baseline tokens that were saved, 0-100 with one decimal. Uses the server's
 * `pct_saved` when present; otherwise `tokens_saved / baseline * 100`, the baseline being
 * `baseline_tokens` or `context_tokens * frontier_reads`. 0 when the baseline is 0; `undefined`
 * when there is no baseline to compute from (an older server's totals).
 */
export function pctSaved(s: PctInput | undefined | null): number | undefined {
  if (!s) return undefined;
  if (typeof s.pct_saved === "number" && Number.isFinite(s.pct_saved)) return s.pct_saved;
  const baseline =
    typeof s.baseline_tokens === "number" && Number.isFinite(s.baseline_tokens)
      ? s.baseline_tokens
      : typeof s.context_tokens === "number" && typeof s.frontier_reads === "number"
        ? s.context_tokens * s.frontier_reads
        : undefined;
  if (baseline === undefined) return undefined;
  if (!(baseline > 0)) return 0;
  return Math.round((1000 * num(s.tokens_saved)) / baseline) / 10;
}

/** `92%`, `8.4%`, `0%`: whole percent from 10 up, one decimal below. Empty for `undefined`. */
export function formatPct(p: number | undefined): string {
  if (p === undefined || !Number.isFinite(p)) return "";
  return `${p >= 10 ? Math.round(p) : Number(p.toFixed(1))}%`;
}

/** Estimated tokens of a value as a model sees it: its JSON, 4 characters per token. */
export function estimateTokens(value: unknown): number {
  return Math.round((JSON.stringify(value) ?? "").length / 4);
}

/** A tool definition as a model sees it (MCP shape). */
export interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

/** Estimated tokens of a set of tool definitions: the JSON of each one's name, description and input schema. */
export function toolDefinitionTokens(tools: ToolDefinition[]): number {
  return tools.reduce((n, t) => n + estimateTokens({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema ?? { type: "object" } }), 0);
}

/** `950`, `13.6K`, `150K`, `1.2M`. */
export function formatTokens(n: number): string {
  const v = Math.round(n);
  if (Math.abs(v) < 1000) return String(v);
  const [d, unit] = Math.abs(v) < 1e6 ? [1e3, "K"] : Math.abs(v) < 1e9 ? [1e6, "M"] : [1e9, "B"];
  const x = v / d;
  return `${Math.abs(x) >= 100 ? Math.round(x) : Number(x.toFixed(1))}${unit}`;
}

/** `$12.34`, `$0.10`, `$0.0042`, `$0.00`. */
export function formatUsd(v: number): string {
  if (!v) return "$0.00";
  const a = Math.abs(v);
  const s = a >= 0.01 ? a.toFixed(2) : Number(a.toPrecision(2)).toString();
  return `${v < 0 ? "-" : ""}$${s}`;
}

/** "ToolRouter saved ~34.6K tokens (92%, ~$0.10 est.) on this task", or "" when nothing was saved. */
export function savingsLine(d: Pick<Decision, "savings">): string {
  const s = d.savings;
  if (!s || !(s.tokens_saved > 0)) return "";
  const pct = formatPct(pctSaved(s));
  return `ToolRouter saved ~${formatTokens(s.tokens_saved)} tokens (${pct ? `${pct}, ` : ""}~${formatUsd(s.cost_saved_usd)} est.) on this task`;
}

/** "This session: 3 routes, ~41.2K tokens saved (68%, ~$0.12 est.)." */
export function formatSessionSavings(t: SessionSavings): string {
  if (!t.routes && !t.searches) return "This session: no routed tasks yet.";
  return (
    `This session: ${t.routes} route${t.routes === 1 ? "" : "s"} (${t.calls} call, ${t.clarify} clarify, ${t.agent} agent)${t.searches ? ` and ${t.searches} find_tools search${t.searches === 1 ? "" : "es"}` : ""}, ` +
    `~${formatTokens(t.tokens_saved)} tokens saved (${withPct(t.baseline_tokens > 0 ? pctSaved({ tokens_saved: t.tokens_saved, baseline_tokens: t.baseline_tokens }) : undefined)}~${formatUsd(t.cost_saved_usd)} est.` +
    (t.router_cost_usd ? `, ~${formatUsd(t.net_saved_usd)} net of ${formatUsd(t.router_cost_usd)} router cost` : "") +
    `).`
  );
}

/** A `GET /savings` report as a few lines of text. */
export function formatSavingsReport(r: SavingsReport, days: number): string {
  const t = r.total;
  const pct = formatPct(pctSaved(t));
  const lines = [
    `Last ${days} day${days === 1 ? "" : "s"} (${day(r.from)} to ${day(r.to)}): ~${formatTokens(t.tokens_saved)} tokens saved${pct ? ` (${pct})` : ""}, ` +
      `~${formatUsd(t.cost_saved_usd)} est. (${formatUsd(t.net_saved_usd)} net of ${formatUsd(t.router_cost_usd)} router cost), ` +
      `over ${t.routes} route${t.routes === 1 ? "" : "s"} (${t.calls} call, ${t.clarify} clarify, ${t.agent} agent)${t.searches ? ` and ${t.searches} search${t.searches === 1 ? "" : "es"}` : ""}.` +
      (t.runs ? ` Tools run: ${t.runs}${t.runs_failed ? ` (${t.runs_failed} failed)` : ""}.` : ""),
  ];
  const clients = Object.entries(r.clients ?? {}).sort((a, b) => b[1].tokens_saved - a[1].tokens_saved);
  for (const [name, c] of clients)
    lines.push(`  ${name}: ${c.routes} route${c.routes === 1 ? "" : "s"}, ~${formatTokens(c.tokens_saved)} tokens (${withPct(pctSaved(c))}~${formatUsd(c.cost_saved_usd)} est.)`);
  return lines.join("\n");
}

/** `toolrouter savings [--days N] [--json]`. Throws on a bad flag. */
export function parseSavingsArgs(args: string[]): { days: number; json: boolean } {
  let days = 30;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--json") json = true;
    else if (a === "--days" || a.startsWith("--days=")) {
      const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : args[++i];
      days = parseDays(v);
    } else throw new Error(`unknown argument: ${a}`);
  }
  return { days, json };
}

/** A day count for `/savings`: an integer 1-90. Throws otherwise. */
export function parseDays(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 90) throw new Error(`--days must be a whole number from 1 to 90 (got ${v ?? "nothing"})`);
  return n;
}

/** `92%, ` or nothing. */
const withPct = (p: number | undefined) => (p === undefined ? "" : `${formatPct(p)}, `);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const day = (iso: string) => (typeof iso === "string" ? iso.slice(0, 10) : "?");
