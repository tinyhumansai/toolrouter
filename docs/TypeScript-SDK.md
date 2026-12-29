# TypeScript SDK

`@tinyhumansai/toolrouter`: Node 20+, ESM only.

```sh
pnpm add @tinyhumansai/toolrouter
```

The framework adapters are subpaths of the same package; install the framework
beside it. The root entry and `./mcp` need no framework.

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

## Client

```ts
import { ToolRouter } from "@tinyhumansai/toolrouter";

const router = new ToolRouter({
  // default: TOOLROUTER_URL, else https://toolrouter.tinyhumans.ai/api
  apiKey: process.env.TOOLROUTER_API_KEY, // trk_… from the dashboard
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

const d = await router.route(session_id, {
  task: "email bob@example.com that the deck is ready",
  now: "2026-12-21T10:00:00+05:30", // the user's local time with its offset, for "tomorrow" and the like
});
// d.decision: "call" (d.tool, d.args) | "clarify" (d.question) | "agent" (d.tools)
// d.savings: what this answer saved, see below
```

Errors are `ToolRouterError` with `status`, `code` and `requestId`.

## Sessions and `doTask`

`RouterSession` is one session over a fixed tool set, created on first use
and recreated when it expires. `doTask` gives your harness one tool in place
of the catalog:

```ts
import { RouterSession, ToolRouter, doTask } from "@tinyhumansai/toolrouter";

const session = new RouterSession(new ToolRouter(), tools);
const outcome = await doTask("what's on my calendar tomorrow", {
  session,
  execute: (tool, args) => myToolRunner(tool, args),
  policy: "reads", // run reads, propose writes
});
// outcome.status: "executed" | "failed" | "proposed" | "clarify" | "agent"
```

### Labelled values

A task can carry its values beside it, under short labels of your own. The router
places them into the tool's arguments:

```ts
await session.route({ task: "Reply to an email thread", values: { "thread id": "18f3a1", message: "See you Monday" } });
```

`RouterSession` (so `doTask` too) writes them into the task when the server is too
old to read them.

## Savings

Every route answer carries a `savings` object (zeros for `agent`). Pass
`baseline` on `route()` when you know what your model would have read without
the router; otherwise the server estimates it from the session's tools (see
[[Savings]]).

```ts
await router.route(session_id, {
  task,
  baseline: { context_tokens: 18234, frontier_reads: 2, input_usd_per_mtok: 3.0 },
});

router.savings(); // this process's routes, summed: tokens_saved, baseline_tokens, pct_saved, cost_saved_usd, net_saved_usd…
await router.savingsReport({ days: 30 }); // the key's account, GET /savings
await router.activity({ runs: [{ source: "route", ok: true }] }); // report tools you ran, for the dashboard
```

`savingsLine(d)` formats one answer ("ToolRouter saved ~34.6K tokens (92%, ~$0.10
est.) on this task"). `pctSaved(x)` gives the percentage of any savings object, a
`/savings` total or the session tally: the server's `pct_saved`, else computed from
`tokens_saved` and the baseline (`undefined` when an older server's totals have
no baseline). The session's `pct_saved` is `sum(tokens_saved) / sum(baseline_tokens)`,
not an average of per-route percentages. Requests are tagged with a client name
(`X-ToolRouter-Client`, default `sdk/<version>`; set `client` or
`TOOLROUTER_CLIENT` to name yours) so the dashboard can break savings down per
client.

## CLI

```sh
npx --prefix=/ -y -p @tinyhumansai/toolrouter toolrouter savings [--days N] [--json]
```

Prints the account's savings over the last N days (default 30), per client, with the
percentage saved: "~38.4K tokens saved (92%), ~$0.12 est. …".

## MCP gateway

`toolrouter-mcp` is an MCP server over stdio that routes over your other MCP
servers; any MCP client sees a few tools instead of hundreds. See the
[package README](https://github.com/tinyhumansai/toolrouter/tree/main/packages/toolrouter)
for its config.
