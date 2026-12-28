/**
 * Wire types of the tool router's HTTP API: the router server's `/v1` (served
 * at https://toolrouter.tinyhumans.ai/api) and Portal's `/api/router`, which
 * share their shapes. Field names are the
 * server's JSON names (snake_case), so a value can go to or come from the API
 * without mapping.
 */

/** JSON Schema for a tool's arguments (an object schema). */
export type JsonSchema = Record<string, unknown>;

/** A tool as the router sees it: what it does and what arguments it takes. */
export interface Tool {
  /** Unique within a session; 1-128 characters of `[a-zA-Z0-9_.:-]`. */
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters?: JsonSchema;
  /** The app or service the tool belongs to (e.g. `gmail`). Inferred from the name when absent. */
  integration?: string;
  /** `read` or `write`. Writes get a stricter confidence cutoff. Inferred from the name when absent. */
  kind?: "read" | "write";
  /** Never returned as a direct `call`, only as an agent seed tool. */
  agent_only?: boolean;
  /** Always offered to the router, whatever the shortlist says. */
  always_offered?: boolean;
}

/** Narrows the tools a request may use. Entries match exactly, or by prefix when they end in `*`. */
export interface Scope {
  integrations?: string[];
  allow?: string[];
  deny?: string[];
}

export interface RouteOptions {
  /** Shortlist size the router decides over. */
  k?: number;
  /** A server-defined routing backend name. The server picks when absent. */
  backend?: string;
  /** Include the router's trace in the answer. */
  explain?: boolean;
}

export interface RouteRequest {
  /** What to do, in plain words. At most 8 KB. */
  task: string;
  /** Recent conversation or other text that helps fill arguments. */
  context?: string;
  /**
   * The task's values under short labels of your own, e.g. `{ "thread id": "18f3", "message": "On my way" }`.
   * The router places them into the tool's arguments, so `task` only has to say what to do. `RouterSession`
   * writes them into the task for a server that does not read them; with `ToolRouter.route`, check that the
   * session's `accepts` has `values`.
   */
  values?: Record<string, unknown>;
  /** The user's local time as RFC 3339, for "tomorrow", "next week" and the like. */
  now?: string;
  scope?: Scope;
  options?: RouteOptions;
  /** What this request saves the caller's frontier model (see `Baseline`). The server estimates it when absent. */
  baseline?: Baseline;
}

/**
 * What the caller's frontier model would read without the router: the tool definitions kept out of
 * its prompt, and what replaces them. Every field is optional; the server fills defaults
 * (`replacement_tokens` 800, `frontier_reads` 2, `input_usd_per_mtok` 3.00) and, without
 * `context_tokens`, estimates it from the session's tools. Method: https://toolrouter.tinyhumans.ai/docs/Savings
 */
export interface Baseline {
  /** Client name (`[a-z0-9-]`, at most 32), e.g. `claude-code`. Wins over the `X-ToolRouter-Client` header. */
  client?: string;
  /** Tokens of the tool definitions kept out of the prompt. */
  context_tokens?: number;
  /** Tokens of the router tools that replace them. */
  replacement_tokens?: number;
  /** Frontier calls per task that would read them (pick the tool, read the result). */
  frontier_reads?: number;
  /** The frontier model, for the record (e.g. `claude-sonnet-4-5`). */
  frontier_model?: string;
  /** The frontier model's input price, USD per million tokens. */
  input_usd_per_mtok?: number;
}

/**
 * What one routed request saved, as the server computed it. Estimates, not measurements:
 * `tokens_saved = max(0, context_tokens - replacement_tokens) * frontier_reads`, zero for `agent`.
 */
export interface Savings {
  /** `client` when the request's baseline gave `context_tokens`, `estimated` when the server did. */
  basis: "client" | "estimated" | string;
  context_tokens: number;
  replacement_tokens: number;
  frontier_reads: number;
  input_usd_per_mtok: number;
  tokens_saved: number;
  /**
   * `tokens_saved / (context_tokens * frontier_reads) * 100`, one decimal; 0 when that baseline is 0.
   * Older servers omit it: use `pctSaved()`.
   */
  pct_saved?: number;
  /** Gross: `tokens_saved * input_usd_per_mtok / 1e6`. */
  cost_saved_usd: number;
  /** What the router charged for the request. */
  router_cost_usd: number;
  /** `cost_saved_usd - router_cost_usd`. */
  net_saved_usd: number;
}

/** One tool the client ran, for the account's counts. It names no tool and holds no value. */
export interface ActivityRun {
  /** How the tool was found: by `route`, an `agent` answer's suggestion, `search`, a `repeat` of an earlier run, or `direct`. */
  source: "route" | "agent" | "search" | "repeat" | "direct";
  ok: boolean;
  /** A routed call was run with other values than the router's. */
  changed_values?: boolean;
}

/** One search (`find_tools`), for the savings estimate. */
export interface ActivitySearch {
  /** As in a route request; `context_tokens` is required. */
  baseline: Baseline;
  /** Tokens of the answer the frontier model read. */
  answer_tokens: number;
  /** What came before it for the same task. */
  after?: "agent" | "search";
}

export interface ActivityRequest {
  runs?: ActivityRun[];
  searches?: ActivitySearch[];
}

/** Savings summed over a period (`GET /savings`) for the whole account. */
export interface SavingsTotals {
  requests: number;
  routes: number;
  calls: number;
  clarify: number;
  agent: number;
  tokens_saved: number;
  cost_saved_usd: number;
  net_saved_usd: number;
  router_cost_usd: number;
  /** What the frontier model would have read: `context_tokens * frontier_reads`, summed. Older servers omit it. */
  baseline_tokens?: number;
  /** `tokens_saved / baseline_tokens * 100`, one decimal. Older servers omit it: use `pctSaved()`. */
  pct_saved?: number;
  /** The part of `tokens_saved` that came from searches (`find_tools`). Older servers omit this and the counts below. */
  search_tokens_saved?: number;
  searches?: number;
  /** Tools the account's clients ran, and how many of them failed. */
  runs?: number;
  runs_failed?: number;
}

/** One client's share of a savings report. */
export interface ClientSavings {
  requests: number;
  routes: number;
  tokens_saved: number;
  cost_saved_usd: number;
  baseline_tokens?: number;
  pct_saved?: number;
}

/** `GET /savings?days=N`: the API key's account over the last N days. */
export interface SavingsReport {
  from: string;
  to: string;
  total: SavingsTotals;
  clients?: Record<string, ClientSavings>;
}

/** One model call a request paid for. */
export interface UsageCall {
  role: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost: number;
  ms: number;
  hedged?: boolean;
  error?: string;
  cost_source?: string;
}

/**
 * What a request spent. Every body carries one, errors included. The router server reports model
 * cost (`cost_usd`, `calls`); Portal reports what it charged the account (`charged_micros`, in
 * micro-USDC) instead.
 */
export interface Usage {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  /** Router server: model cost in USD. */
  cost_usd?: number;
  unpriced?: string[];
  calls?: UsageCall[];
  /** Portal: what this call was charged, in micro-USDC. */
  charged_micros?: number;
}

/**
 * The router's answer.
 * - `call`: run `tool` with `args`.
 * - `clarify`: the tool is clear but a required argument is missing; ask `question`.
 * - `agent`: no single call does it; hand the task to an agent seeded with `tools`.
 */
export interface Decision {
  decision: "call" | "clarify" | "agent";
  tool?: string;
  args?: Record<string, unknown>;
  /** Argument names stated in the task. */
  given?: string[];
  /** Argument names the router inferred. */
  inferred?: string[];
  /** Required argument names it could not fill (`clarify`). */
  missing?: string[];
  question?: string;
  confidence: number;
  cutoff?: number;
  kind?: "read" | "write";
  integration?: string;
  needs?: string[];
  /** Seed tools for an `agent` hand-off (up to 6). */
  tools?: string[];
  /** True when model trouble forced an `agent` answer. */
  degraded?: boolean;
  reason?: string;
  backend: string;
  route_id: string;
  /** Milliseconds per stage. */
  ms?: Record<string, number>;
  trace?: unknown;
  usage?: Usage;
  /** What this request saved (router server; absent on Portal and older servers). */
  savings?: Savings;
}

export interface CreateSessionRequest {
  tools: Tool[];
  metadata?: Record<string, string>;
  ttl_seconds?: number;
}

export interface SessionCreated {
  session_id: string;
  fingerprint: string;
  /** Number of tools in the session. */
  tools: number;
  /** Tools already cached server-side (not embedded again). */
  reused: number;
  added: number;
  created_at: string;
  expires_at: string;
  /** Optional route fields the server reads, e.g. `values`. Older servers omit it, and ignore those fields. */
  accepts?: string[];
  usage?: Usage;
}

export interface SessionInfo {
  session_id: string;
  fingerprint: string;
  metadata?: Record<string, string>;
  tool_count: number;
  tools: string[];
  integrations?: Record<string, number>;
  kinds?: Record<string, number>;
  created_at: string;
  expires_at: string;
  usage?: Usage;
}

export interface SessionTools {
  session_id: string;
  fingerprint: string;
  tools: Array<{ hash: string; tool: Tool }>;
  usage?: Usage;
}

export interface ShortlistRequest {
  task: string;
  k?: number;
  scope?: Scope;
}

export interface ScoredTool {
  name: string;
  integration: string;
  description: string;
  score: number;
  bm25: number;
  vector: number;
}

export interface Shortlist {
  session_id: string;
  tools: ScoredTool[];
  usage?: Usage;
}

export interface RouteRecord {
  id: string;
  session_id: string;
  request: RouteRequest;
  shortlist: ScoredTool[];
  decision: Decision;
  usage: Usage;
  created_at: string;
}
