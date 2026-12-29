/**
 * `ToolRouter`: a typed client for the tool router's HTTP API, and
 * `RouterSession`, which owns one session for a fixed tool set and recreates
 * it when it expires.
 */
import type {
  CreateSessionRequest,
  Decision,
  RouteRecord,
  RouteRequest,
  SavingsReport,
  SessionCreated,
  SessionInfo,
  SessionTools,
  Shortlist,
  ShortlistRequest,
  Tool,
  Usage,
  ActivityRequest,
  Savings,
} from "./types.js";
import { addDecision, addSearch, emptySavings, type SessionSavings } from "./savings.js";
import { VERSION } from "./version.js";

/**
 * The hosted router at toolrouter.tinyhumans.ai: its `/api` is the router server's `/v1` (shortlist and
 * route records included). API keys (`trk_…`) come from https://toolrouter.tinyhumans.ai/dashboard.
 */
export const DEFAULT_BASE_URL = "https://toolrouter.tinyhumans.ai/api";

/**
 * The API root for a URL. A URL with a path is used as given (`https://toolrouter.tinyhumans.ai/api`,
 * `http://localhost:8080/v1`). A bare origin gets `/api` on `toolrouter.tinyhumans.ai`, Portal's
 * `/api/router` on any other `*.tinyhumans.ai` (`portal.tinyhumans.ai`), and the router server's own
 * `/v1` anywhere else (a self-hosted `routerd`).
 */
export function resolveBaseUrl(url: string): string {
  const u = new URL(url);
  let path = u.pathname.replace(/\/+$/, "");
  if (!path) {
    if (u.hostname === "toolrouter.tinyhumans.ai") path = "/api";
    else if (/(^|\.)tinyhumans\.ai$/.test(u.hostname)) path = "/api/router";
    else path = "/v1";
  }
  return u.origin + path;
}

export interface ToolRouterOptions {
  /**
   * API root (see `resolveBaseUrl`). Default `TOOLROUTER_URL`, else the hosted router:
   * `https://toolrouter.tinyhumans.ai/api`. A self-hosted router is `http://host:8080` (or `…/v1`);
   * Portal, still supported, is `https://portal.tinyhumans.ai` (or `…/api/router`).
   */
  baseUrl?: string;
  /**
   * Sent as `Authorization: Bearer …`: a toolrouter.tinyhumans.ai API key (`trk_…`, from
   * https://toolrouter.tinyhumans.ai/dashboard), a Portal key (`ptl_…`) or a router service token.
   * Default `TOOLROUTER_API_KEY`.
   */
  apiKey?: string;
  /**
   * Whether the server has `POST …/sessions/{id}/shortlist` and `GET …/routes/{id}`. The router server
   * (self-hosted or toolrouter.tinyhumans.ai) does; Portal does not. Default: false for an `/api/router` root, true otherwise.
   */
  shortlist?: boolean;
  /**
   * Who is calling, sent as `X-ToolRouter-Client` (`name/version`, e.g. `claude-code/0.5.0`) so the
   * account's savings are broken down per client. Default: `TOOLROUTER_CLIENT` (a name, or
   * `name/version`), else `sdk/<package version>`. A header of the same name in `headers` wins.
   */
  client?: string;
  /** Extra headers on every request. */
  headers?: Record<string, string>;
  /** Per-request timeout in ms (default 30 000). */
  timeoutMs?: number;
  /** Injected `fetch`, for tests or custom agents. */
  fetch?: typeof fetch;
}

/** An error answer from the router (`{"error": {code, message, request_id}}`) or a transport failure. */
export class ToolRouterError extends Error {
  override name = "ToolRouterError";
  constructor(
    message: string,
    /** HTTP status; 0 for a network error or timeout. */
    readonly status: number,
    /**
     * Server error code: `invalid_request`, `unauthorized`, `not_found`, `indexing`, `no_tools_in_scope`;
     * on Portal also `insufficient_balance`, `account_frozen`, `kyc_required`, `rate_limited`, `busy`,
     * `router_unavailable`; `network` / `timeout` for transport failures; `savings_unavailable` from
     * `savingsReport` on a router without `/savings`.
     */
    readonly code: string,
    readonly requestId?: string,
    readonly usage?: Usage,
    /** Seconds from a `Retry-After` header (429, 503). */
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

export class ToolRouter {
  readonly baseUrl: string;
  /** Whether `shortlist` and `getRoute` exist on this server (see `ToolRouterOptions.shortlist`). */
  readonly hasShortlist: boolean;
  /** The `X-ToolRouter-Client` value sent with every request. The gateway sets it once it knows the connected app. */
  client: string;
  private readonly apiKey?: string;
  private readonly tally = emptySavings();
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: ToolRouterOptions = {}) {
    const env = typeof process === "undefined" ? {} : process.env;
    this.baseUrl = resolveBaseUrl(opts.baseUrl || env.TOOLROUTER_URL || DEFAULT_BASE_URL);
    this.hasShortlist = opts.shortlist ?? !this.baseUrl.endsWith("/api/router");
    this.apiKey = opts.apiKey ?? (env.TOOLROUTER_API_KEY || undefined);
    this.headers = opts.headers ?? {};
    this.client = clientId(opts.client || env.TOOLROUTER_CLIENT || "sdk");
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
  }

  /** Register a tool set. Identical tools are cached server-side and shared across sessions. */
  createSession(req: CreateSessionRequest): Promise<SessionCreated> {
    return this.request("POST", "/sessions", req);
  }

  getSession(id: string): Promise<SessionInfo> {
    return this.request("GET", `/sessions/${enc(id)}`);
  }

  async deleteSession(id: string): Promise<void> {
    await this.request("DELETE", `/sessions/${enc(id)}`);
  }

  /** Add tools to a session, replacing any with the same name. */
  addTools(id: string, tools: Tool[]): Promise<SessionCreated> {
    return this.request("POST", `/sessions/${enc(id)}/tools`, { tools });
  }

  listTools(id: string): Promise<SessionTools> {
    return this.request("GET", `/sessions/${enc(id)}/tools`);
  }

  /** Rank the session's tools for a task (BM25 + embeddings). No model picks. Not on Portal (see `hasShortlist`). */
  shortlist(id: string, req: ShortlistRequest): Promise<Shortlist> {
    return this.request("POST", `/sessions/${enc(id)}/shortlist`, req);
  }

  /**
   * Turn a task into a `call`, `clarify` or `agent` decision. Pass `req.baseline` to say what the
   * caller's model would have read without the router; the answer's `savings` is what it saved, and
   * is added to `savings()`.
   */
  async route(id: string, req: RouteRequest): Promise<Decision> {
    const d = await this.request<Decision>("POST", `/sessions/${enc(id)}/route`, req);
    if (d && typeof d === "object") addDecision(this.tally, d);
    return d;
  }

  /**
   * Report what the caller did with the router's answers: the tools it ran, and the searches it read.
   * Free of charge, and needs an API key. The searches' savings are added to `savings()`. A router
   * without the endpoint answers 404.
   */
  async activity(req: ActivityRequest): Promise<Savings[]> {
    const saved = (await this.request<{ savings?: Savings[] }>("POST", "/activity", req))?.savings ?? [];
    for (const s of saved) addSearch(this.tally, s);
    return saved;
  }

  /** Savings of every route this client made in this process, and the searches it reported, summed (estimates). */
  savings(): SessionSavings {
    return { ...this.tally };
  }

  /**
   * The API key's account savings over the last `days` days (1-90, default 30): `GET /savings`.
   * A router without the endpoint (Portal, older servers) answers 404: that throws a
   * `ToolRouterError` with code `savings_unavailable`.
   */
  async savingsReport(opts: { days?: number } = {}): Promise<SavingsReport> {
    const days = opts.days ?? 30;
    try {
      return await this.request<SavingsReport>("GET", `/savings?days=${encodeURIComponent(String(days))}`);
    } catch (err) {
      if (err instanceof ToolRouterError && (err.status === 404 || err.status === 405))
        throw new ToolRouterError("savings not available on this router", err.status, "savings_unavailable", err.requestId);
      throw err;
    }
  }

  /** The audit record of a past route. Not on Portal. */
  getRoute(routeId: string): Promise<RouteRecord> {
    return this.request("GET", `/routes/${enc(routeId)}`);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json", "x-toolrouter-client": this.client };
    for (const [k, v] of Object.entries(this.headers)) {
      if (k.toLowerCase() === "x-toolrouter-client") delete headers["x-toolrouter-client"];
      headers[k] = v;
    }
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    let res: Response;
    try {
      res = await this.fetchImpl(this.baseUrl + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new ToolRouterError(
        timeout ? `tool router timed out after ${this.timeoutMs} ms` : `tool router unreachable at ${this.baseUrl}: ${errText(err)}`,
        0,
        timeout ? "timeout" : "network",
      );
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let json: any;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const e = json?.error;
      const header = res.headers.get("retry-after");
      const retry = header === null || header.trim() === "" ? NaN : Number(header);
      throw new ToolRouterError(
        e?.message ?? `HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`,
        res.status,
        e?.code ?? "http_error",
        e?.request_id ?? res.headers.get("x-request-id") ?? undefined,
        json?.usage,
        Number.isFinite(retry) && retry >= 0 ? retry : undefined,
      );
    }
    return json as T;
  }
}

export interface RouterSessionOptions {
  metadata?: Record<string, string>;
  ttlSeconds?: number;
  /** Retries while the session's index is still building (409 `indexing`). Default 5. */
  indexingRetries?: number;
  /** Delay between those retries in ms. Default 200. */
  retryDelayMs?: number;
  /** Retries of a 429 (`busy`, `rate_limited`) or 503, after `Retry-After` (at most 5 s). Default 2. */
  busyRetries?: number;
}

/**
 * One router session over a fixed tool set, created on first use. If the
 * session has expired (404), it is created again once and the call retried.
 */
export class RouterSession {
  private id?: Promise<string>;
  /** Optional route fields the server said it reads. */
  private accepts: string[] = [];

  constructor(
    readonly client: ToolRouter,
    readonly tools: Tool[],
    private readonly opts: RouterSessionOptions = {},
  ) {}

  /** The session id, creating the session if needed. */
  sessionId(): Promise<string> {
    if (!this.id) {
      const p = this.client
        .createSession({ tools: this.tools, metadata: this.opts.metadata, ttl_seconds: this.opts.ttlSeconds })
        .then((s) => {
          this.accepts = s.accepts ?? [];
          return s.session_id;
        });
      p.catch(() => {
        if (this.id === p) this.id = undefined;
      });
      this.id = p;
    }
    return this.id;
  }

  route(req: RouteRequest): Promise<Decision> {
    return this.withSession((id) => this.client.route(id, this.accepts.includes("values") ? req : withoutValues(req)));
  }

  shortlist(req: ShortlistRequest): Promise<Shortlist> {
    return this.withSession((id) => this.client.shortlist(id, req));
  }

  /** Delete the server-side session. The next call creates a new one. */
  async close(): Promise<void> {
    const p = this.id;
    this.id = undefined;
    if (!p) return;
    const id = await p.catch(() => undefined);
    if (id) await this.client.deleteSession(id).catch(() => undefined);
  }

  private async withSession<T>(fn: (id: string) => Promise<T>): Promise<T> {
    const retries = this.opts.indexingRetries ?? 5;
    const delay = this.opts.retryDelayMs ?? 200;
    let recreated = false;
    let busy = 0;
    for (let attempt = 0; ; attempt++) {
      const id = await this.sessionId();
      try {
        return await fn(id);
      } catch (err) {
        if (!(err instanceof ToolRouterError)) throw err;
        if (err.code === "not_found" && !recreated) {
          recreated = true;
          this.id = undefined;
          continue;
        }
        if (err.code === "indexing" && attempt < retries) {
          await sleep(delay);
          continue;
        }
        if ((err.status === 429 || err.status === 503) && busy < (this.opts.busyRetries ?? 2)) {
          busy++;
          await sleep(Math.min(5_000, (err.retryAfter ?? 1) * 1000));
          continue;
        }
        throw err;
      }
    }
  }
}

/** The most bytes of `task` a router takes. */
const MAX_TASK_BYTES = 8192;

/** The request with its `values` written out as text, for a server that would ignore them. */
export function withoutValues(req: RouteRequest): RouteRequest {
  const { values, ...rest } = req;
  const lines = Object.entries(values ?? {}).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  if (!lines.length) return rest;
  const task = [rest.task, ...lines].join("\n");
  if (new TextEncoder().encode(task).length <= MAX_TASK_BYTES) return { ...rest, task };
  return { ...rest, context: [...lines, ...(rest.context ? [rest.context] : [])].join("\n") };
}

/** `name/version` for `X-ToolRouter-Client`: a bare name gets this package's version. */
export function clientId(name: string): string {
  return name.includes("/") ? name : `${name}/${VERSION}`;
}

const enc = encodeURIComponent;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errText = (e: unknown) => (e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e));
