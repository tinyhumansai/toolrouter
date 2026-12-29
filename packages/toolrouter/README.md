# @tinyhumansai/toolrouter

TypeScript SDK for the tool router: send a task and your tools, get back the
one tool call that does it. Your frontier model no longer reads every tool
definition on every call, which cuts its prompt tokens and your bill:

| | Without the router | With ToolRouter |
|---|---|---|
| Prompt per frontier call | 13.6K tokens | 3.7K tokens (measured on a 43-tool benchmark) |
| Prompt per frontier call, 320 tools | 76.1K tokens | 3.7K tokens: **up to 95% fewer** (modelled, same per-tool size) |
| Cost per 1,000 turns | $25.02 | $5.16 (modelled at Sonnet-class list prices) |

Every route answer carries what it saved, the client keeps a running tally,
and `savingsReport()` / `toolrouter savings` give the account's total. The
figures are estimates; [method](https://toolrouter.tinyhumans.ai/docs/Savings).

It talks to the hosted router at
[toolrouter.tinyhumans.ai](https://toolrouter.tinyhumans.ai) by default: sign
in at [the dashboard](https://toolrouter.tinyhumans.ai/dashboard) and create
an API key (`trk_…`). A self-hosted router server works too, and so does
[Portal](https://portal.tinyhumans.ai) (see [Servers](#servers)).

- **`ToolRouter`**: typed client for the router API (sessions, tools, route,
  shortlist and route records; Portal has no shortlist or route records).
- **`RouterSession`**: one session over a fixed tool set, created on first use,
  recreated when it expires, retried while its index builds.
- **`doTask`**: the direct-call shim. Give your harness one `do_task` tool in
  place of the catalog; reads run through your executor, writes come back for
  confirmation.
- **`toolrouter-mcp`**: an MCP server (gateway) that routes over your other MCP
  servers. Any MCP client sees four small tools instead of hundreds, and each
  routed task reports the tokens it saved.
- **`toolrouter savings`**: the account's savings from the command line.
- **Framework adapters**: `@tinyhumansai/toolrouter/<framework>` for
  LangChain.js, the Vercel AI SDK, OpenAI Agents, the Anthropic SDK, Google
  Gen AI, Genkit, LlamaIndex.TS and Mastra (see [Subpaths](#subpaths)).

Node 20+, ESM only.

## Install

```sh
pnpm add @tinyhumansai/toolrouter   # or npm i / yarn add
```

## Subpaths

Everything is in this one package. The root entry and `./mcp` need nothing
else; each framework adapter is its own subpath, and its framework is an
optional peer dependency you install yourself. Importing the root never loads a
framework.

| Import | For | Install beside it |
|---|---|---|
| `@tinyhumansai/toolrouter` | The client, `RouterSession`, `doTask`, savings | nothing |
| `@tinyhumansai/toolrouter/mcp` | The `toolrouter-mcp` gateway as a library | nothing |
| `@tinyhumansai/toolrouter/langchain` | LangChain.js and LangGraph.js | `@langchain/core zod` |
| `@tinyhumansai/toolrouter/ai-sdk` | Vercel AI SDK | `ai zod` |
| `@tinyhumansai/toolrouter/openai-agents` | OpenAI Agents SDK | `@openai/agents zod` |
| `@tinyhumansai/toolrouter/anthropic` | Anthropic SDK | `@anthropic-ai/sdk` |
| `@tinyhumansai/toolrouter/google-genai` | Google Gen AI SDK | `@google/genai` |
| `@tinyhumansai/toolrouter/genkit` | Genkit | `genkit` |
| `@tinyhumansai/toolrouter/llamaindex` | LlamaIndex.TS | `@llamaindex/core` (and `@llamaindex/workflow` for its agents) |
| `@tinyhumansai/toolrouter/mastra` | Mastra | `@mastra/core zod` |

Each adapter exports `createToolRouter`, which takes your tools in the
framework's own form and gives back framework tools for `route_task` (and
`find_tools`) in their place, with the savings so far. Arguments and return
shapes differ per framework; see the per-framework guides in
[the docs](https://toolrouter.tinyhumans.ai/docs/Integrations).

```ts
import { createToolRouter } from "@tinyhumansai/toolrouter/langchain";

const { tools, stats } = createToolRouter(myTools); // hand `tools` to your agent
```

## Client

```ts
import { ToolRouter } from "@tinyhumansai/toolrouter";

const router = new ToolRouter({
  // default: TOOLROUTER_URL, else https://toolrouter.tinyhumans.ai/api
  apiKey: process.env.TOOLROUTER_API_KEY, // a trk_… key from the dashboard; sent as a bearer token
});

const { session_id } = await router.createSession({
  tools: [
    {
      name: "gmail_send",
      description: "Send an email",
      kind: "write",
      parameters: { type: "object", properties: { to: { type: "string" }, body: { type: "string" } }, required: ["to"] },
    },
    { name: "gmail_search", description: "Search the inbox", kind: "read" },
  ],
});

const d = await router.route(session_id, { task: "email bob@example.com that the deck is ready", now: new Date().toISOString() });
// d.decision: "call" (d.tool, d.args, d.confidence) | "clarify" (d.question, d.missing) | "agent" (d.tools)
```

Errors are `ToolRouterError` with `status`, `code`, `requestId`, `usage` and
`retryAfter`. Codes: `invalid_request`, `unauthorized`, `not_found`,
`indexing`, `no_tools_in_scope`; on Portal also `insufficient_balance` (402),
`account_frozen` / `kyc_required` (403), `rate_limited` / `busy` (429) and
`router_unavailable` (503); `network` and `timeout` for transport failures.
Model trouble on the server is not an error: it comes back as an `agent`
decision with `degraded: true`.

## Savings

Without the router, the frontier model reads every tool definition at least
twice per tool task (to pick the tool, then to read the result). With it,
those definitions leave the prompt. For one routed request the server reports:

```
tokens_saved   = max(0, context_tokens - replacement_tokens) * frontier_reads
cost_saved_usd = tokens_saved * input_usd_per_mtok / 1e6
net_saved_usd  = cost_saved_usd - router_cost_usd
```

Only `call` and `clarify` count; an `agent` hand-off counts zero. Defaults:
`replacement_tokens` 800, `frontier_reads` 2, `input_usd_per_mtok` 3.00
(Sonnet-class list). Full method: https://toolrouter.tinyhumans.ai/docs/Savings.

```ts
const d = await router.route(session_id, {
  task: "list my open PRs",
  // optional: what your model would read without the router (else the server estimates it from the session's tools)
  baseline: { context_tokens: 18_234, replacement_tokens: 910, frontier_reads: 2, frontier_model: "claude-sonnet-4-5", input_usd_per_mtok: 3 },
});
d.savings; // { basis, tokens_saved, pct_saved, cost_saved_usd, router_cost_usd, net_saved_usd, … }

router.savings(); // this process: { routes, calls, clarify, agent, tokens_saved, baseline_tokens, pct_saved, cost_saved_usd, router_cost_usd, net_saved_usd }
await router.savingsReport({ days: 30 }); // GET /savings: the API key's account, 1-90 days
```

`savingsReport()` throws a `ToolRouterError` with code `savings_unavailable`
on a router without `/savings` (Portal, older servers). `estimateTokens`,
`toolDefinitionTokens`, `formatTokens`, `formatUsd`, `pctSaved`, `formatPct` and `savingsLine` are
exported for your own reporting.

Every request carries `X-ToolRouter-Client: <name>/<version>` so the account's
savings are split per client: `sdk/0.8.1` by default, `TOOLROUTER_CLIENT` or the
`client` option to change it. The gateway uses the name of the app that connected
to it (`claude-code`, `codex`), unless `TOOLROUTER_CLIENT` is set.

```sh
toolrouter savings              # last 30 days
toolrouter savings --days 7 --json
```

`RouterSession` retries a 409 `indexing`, a 429 or a 503 (after `Retry-After`)
a few times, and recreates an expired session once.

## Servers

`baseUrl` (or `TOOLROUTER_URL`) is the API root:

| Server | `baseUrl` | Key | Shortlist |
|---|---|---|---|
| toolrouter.tinyhumans.ai (default) | `https://toolrouter.tinyhumans.ai/api` | API key from [the dashboard](https://toolrouter.tinyhumans.ai/dashboard), `trk_…` | yes |
| Self-hosted router server | `http://host:8080` (becomes `…/v1`) | its service token, if set | yes |
| Portal | `https://portal.tinyhumans.ai/api/router` | Portal API key, `ptl_…` (billed per call) | no |

A bare origin gets `/api` on `toolrouter.tinyhumans.ai`, `/api/router` on any
other `*.tinyhumans.ai` (Portal), and `/v1` anywhere else. A `trk_…` key's
requests run as the key's account (`X-Tenant-ID` is ignored). `shortlist()` and
`getRoute()` exist on the router server and toolrouter.tinyhumans.ai, not on
Portal; `router.hasShortlist` says which you have (override with
`shortlist: true|false`).

On Portal, `usage` is what the call was charged (`charged_micros`, in
micro-USDC) rather than the model cost, and a `degraded` answer is never
charged.

## Direct-call shim

```ts
import { RouterSession, ToolRouter, doTask } from "@tinyhumansai/toolrouter";

const session = new RouterSession(new ToolRouter(), tools);
const outcome = await doTask("what's on my calendar tomorrow", {
  session,
  execute: (tool, args) => myToolRunner(tool, args),
  policy: "reads", // "reads" (default) | "all" | "none"
});

switch (outcome.status) {
  case "executed": // outcome.result
  case "failed": // outcome.error
  case "proposed": // a write (or a call it may not run): confirm, then run outcome.tool with outcome.args
  case "clarify": // ask the user outcome.question
  case "agent": // fall back to your agent loop, seeded with outcome.tools
}
```

## MCP gateway

`toolrouter-mcp` is an MCP server over stdio. It connects to the MCP servers in
its config, registers all their tools with the router as `<server>_<tool>`, and
exposes:

| Tool | What it does |
|---|---|
| `route_task` | Route one task. Reads run at once and return their result; writes come back as a proposed call |
| `find_tools` | Ranked tools for a query, with input schemas |
| `call_tool` | Run any catalog tool by name |
| `savings` | Tokens and dollars saved: this session, and the account's last N days (`days`, default 30) |

`route_task` takes a `task` that says what to do and the task's `values`, each
under a short label (`{"thread id": "18f3a1", "message": "See you Monday"}`), and
the router places them into the tool's arguments. With a server too old to read
`values`, the gateway writes them into the task.

Every `route_task` sends a `baseline`: `context_tokens` is what your app would
read of the downstream tools without the gateway, `replacement_tokens` what it
reads of the gateway's own. Most apps look tools up instead of loading them all,
and the gateway counts them that way; set `TOOLROUTER_TOOL_LOADING=all` if yours
puts every definition in the prompt ([how it is counted](https://toolrouter.tinyhumans.ai/docs/Savings)).
Set `TOOLROUTER_FRONTIER_MODEL` (else `ANTHROPIC_MODEL` / `CLAUDE_MODEL`) and
`TOOLROUTER_FRONTIER_INPUT_PRICE` (USD per million input tokens; default
$0.10, or the server's $3 with `all`) to describe your model. A `route_task` answer that saved something
ends with `ToolRouter saved ~34.6K tokens (92%, ~$0.10 est.) on this task`.

```sh
TOOLROUTER_API_KEY=trk_… npx --prefix=/ -y -p @tinyhumansai/toolrouter toolrouter-mcp
```

`find_tools` uses the router's shortlist where the server has one, and a
local BM25 ranking otherwise (Portal), which is free. On Portal only
`route_task` (and registering tools on the first one) is billed.

### Config

The gateway reads `~/.config/toolrouter/config.json` (the user config) merged
with the project's `./.toolrouter.json`, which wins on a name clash; or only
`TOOLROUTER_CONFIG` when that is set. It uses the `.mcp.json` format plus a
few keys. `${VAR}` and `${VAR:-default}` are filled in from the environment.

```json
{
  "mcpServers": {
    "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "${GITHUB_PERSONAL_ACCESS_TOKEN}" } },
    "linear": { "url": "https://mcp.linear.app/mcp", "headers": { "Authorization": "Bearer ${LINEAR_API_KEY}" } }
  },
  "tools": [{ "name": "crm_find_contact", "description": "Find a CRM contact by name", "parameters": { "type": "object" } }],
  "execute": "reads",
  "scope": { "deny": ["github_delete_*"] }
}
```

- `mcpServers`: stdio (`command`, `args`, `env`, `cwd`), Streamable HTTP
  (`url`, `headers`) or SSE (`"type": "sse"`). `"oauth": true` signs in with
  OAuth: run `toolrouter-mcp login <name>` once (tokens in
  `~/.config/toolrouter/auth/`, mode 600). A server that fails to connect is
  skipped and reported on stderr and in the tool answers.
- Google's servers (Gmail, Calendar, Drive) cannot register a client for the
  gateway. Create an OAuth client of type "Desktop app" in Google Cloud, set
  `TOOLROUTER_GOOGLE_CLIENT_ID` and `TOOLROUTER_GOOGLE_CLIENT_SECRET`, and use
  `"oauth": true` as usual:

  ```json
  "gmail": { "url": "https://gmailmcp.googleapis.com/mcp/v1", "oauth": true }
  ```

  For any other server like that, or to ask for fewer permissions, give the
  client in the config: `"oauth": { "clientId": "…", "clientSecret": "…",
  "authParams": { "scope": "…" } }`. `authParams` are set on the sign-in URL.
  The redirect is `http://127.0.0.1:8977/callback` (`TOOLROUTER_OAUTH_PORT`).
- `tools`: extra tools to route over that the gateway cannot run. Calls to them
  come back as proposed calls for the host.
- `execute`: `reads` (default), `all` or `none`. `TOOLROUTER_EXECUTE`
  overrides it. Read/write comes from the MCP `readOnlyHint` /
  `destructiveHint` annotations, and otherwise the router infers it from the
  tool name.
- `scope`: limits which tools may be routed (`integrations`, `allow`, `deny`;
  a trailing `*` matches a prefix).

The session is created on the first `route_task` or `find_tools`, not at
start-up, so a router that is down does not stop the MCP client from starting.

`route_task`'s description names the connected services and their tool
counts, so the model knows what is reachable without seeing every tool. The
gateway also writes those counts (no schemas, no secrets) to
`~/.cache/toolrouter/catalog.json` for the Claude Code plugin's session hook.

### Moving Claude Code's servers behind the router

```sh
toolrouter-mcp status                     # what is routed, what is still in Claude Code
toolrouter-mcp takeover                   # dry run: the plan, nothing changed
toolrouter-mcp takeover --yes             # move the servers marked "move"
toolrouter-mcp takeover --yes --with-oauth   # also move servers that need an OAuth sign-in
toolrouter-mcp login notion               # sign in once, for each of those
toolrouter-mcp restore [name ...]         # put them back
```

`takeover` reads Claude Code's user-scope servers and the current project's
local-scope servers from `~/.claude.json`. It writes the movable ones to
`~/.config/toolrouter/config.json` and a backup to `takeover.json` beside it
(both mode 600), then removes them from Claude Code with `claude mcp remove`.
Claude Code then loads only the gateway's four tools. `restore` re-adds them
with `claude mcp add-json`.

- **stdio** servers and HTTP servers with static headers move as they are,
  except a stdio server whose command is not installed: it stays.
- An **HTTP server without headers** is probed. If it answers without
  credentials, it moves. If it asks for OAuth (401), it moves only with
  `--with-oauth`, and you then run `login` for it. If it can't be reached, it
  stays.
- A server **Claude Code is signed in to** moves with that sign-in, so there is
  nothing to do afterwards. `takeover` reads it from Claude Code's store on this
  machine (the macOS keychain, or `~/.claude/.credentials.json`) and saves it in
  `~/.config/toolrouter/auth/` (mode 600); it is sent only to that service.
  Claude Code's copy goes when the server is removed; `restore` puts the sign-in
  back and deletes the gateway's, or says when you must sign in again. Close other Claude Code sessions first: one still running can
  renew the token and leave the gateway's copy void. `--no-logins` leaves saved
  sign-ins alone. This includes Google's servers, signed in to with a client of
  your own (`claude mcp add --client-id …`).
- **claude.ai connectors** and other plugins' servers are not in
  `~/.claude.json`, so they cannot move. When one has the same address as a
  moved user-scope server, Claude Code would have two ways to that service, so
  takeover hides it in Claude Code only (`deniedMcpServers` in
  `~/.claude/settings.json`); `restore` shows it again. Do not block it with a
  `permissions.deny` rule instead: Claude takes that as "do not use this
  service" and avoids the router too.

Nothing else is needed for Claude to use the router: each new or restarted
session is told which services are behind it when the gateway connects.

### Library use

```ts
import { ToolRouter } from "@tinyhumansai/toolrouter";
import { buildCatalog, createGatewayServer } from "@tinyhumansai/toolrouter/mcp";

const server = createGatewayServer({ catalog: buildCatalog(config), router: new ToolRouter() });
await server.connect(transport);
```

## Limitations

- One task per request: multi-step chains are not routed yet. They come back
  as `agent`.
- Each gateway process creates its own router session. Identical tools are
  cached on the server, so this does not embed them again.
- MCP OAuth sign-in for downstream servers is not supported yet. Use header
  tokens.
