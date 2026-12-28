# Savings: how we estimate tokens and cost saved

Every savings figure on the site, in the dashboard, the SDK, the CLI and the
Claude Code plugin is an **estimate**, labelled "est.". This page is the
method.

## What is saved

Without the router, the frontier model (your own agent model, e.g. Claude)
carries every tool definition in its prompt and reads it on each call of a
tool turn: once to pick the tool, again to read the result. With the router,
those definitions leave the prompt and a few small router tools take their
place.

## Formula

For one routed request:

```text
context_tokens      tokens of the tool definitions kept out of the prompt
replacement_tokens  tokens of the router tools that replace them (default 800)
frontier_reads      frontier calls per task that would read them (default 2)
input_usd_per_mtok  the frontier model's input price (default 3.00, Sonnet-class list)

tokens_saved   = max(0, context_tokens - replacement_tokens) * frontier_reads
cost_saved_usd = tokens_saved * input_usd_per_mtok / 1e6          (gross)
net_saved_usd  = cost_saved_usd - router_cost_usd                 (what we charged)
```

## Percentage saved

Next to the tokens and dollars, every report shows the share of the baseline
that was saved:

```text
baseline_tokens = context_tokens * frontier_reads      what the frontier would have read
pct_saved       = tokens_saved / baseline_tokens * 100  one decimal; 0 when baseline_tokens is 0
```

For one route, the baseline is that route's `context_tokens * frontier_reads`
(so a route that kept 18,234 tokens out of the prompt, replaced by 910, over 2
reads saves 34,648 of 36,468 baseline tokens: 95.0%). An `agent` hand-back saves
nothing but still has a baseline, so it pulls the percentage down.

A total (a session, 30 days, one client, one day) is **the ratio of the sums**,
`sum(tokens_saved) / sum(baseline_tokens)`, never an average of the per-route
percentages: a big route weighs more than a small one. The server sends
`savings.pct_saved` on route answers and `baseline_tokens` and `pct_saved` on
the totals, days and per-client entries of `GET /savings`. Older servers do not:
the SDKs and the plugin work it out from `tokens_saved`, `context_tokens` and
`frontier_reads` (or `baseline_tokens`), and leave the percentage out when none
of those is there. The SDK line reads "ToolRouter saved ~34.6K tokens (95%,
~$0.10 est.) on this task".

## What counts

Only `call` and `clarify` decisions count. An `agent` decision (the router
handed the task back) counts zero: conservative by design. Output tokens and
accuracy are not counted.

## Who supplies the inputs

1. **The client** (preferred, `basis: "client"`): the SDK and the MCP gateway
   know exactly which tool definitions they keep out of the model's context.
   They send them in the route request's `baseline`.
2. **The server** (fallback, `basis: "estimated"`): when the request carries no
   `context_tokens`, the router estimates it from the session's tool catalog:
   the JSON of each tool's name, description and input schema, 4 characters
   per token. Defaults fill the rest.

### How your app loads tools

Most agent apps no longer put every tool definition in the prompt. They list
little up front, look a tool up when they need one, and then read its
definition. Counting every definition for them would claim savings on text they
never read. So the gateway counts what the app reads with the same servers
connected directly, and takes away what it reads with ToolRouter:

- directly, a task takes three calls (search, call, answer). Each reads what is
  listed up front; the last two also read the definitions the search returned,
  each counted as the catalog's median size;
- with ToolRouter it takes two calls where the gateway's tools are always
  loaded (Claude Code), else the same three.

| App | Listed up front | Definitions per search | Source |
|---|---|---|---|
| Claude Code | tool names, server instructions (2,048 characters), always-load tools | 1 | measured |
| Codex | server instructions (250 characters), no tool names | 8 | read from its requests (0.142.5 and 0.180.0) |
| Any other app | tool names | 1 | how Cursor describes it; the lowest estimate |

The app is recognised by the name it gives when it connects. No app says how it
loads tools, so you can set it: `TOOLROUTER_TOOL_LOADING=all` for an app that
puts every definition in the prompt (the formula above then applies as it
stands), `search` for one that does not. `ENABLE_TOOL_SEARCH=false` does the
same as `all` in Claude Code.

Tokens are counted at 4 characters each (2.6 in Claude Code, as measured) and
priced at $0.10 per million (Sonnet's cached input) unless you set
`TOOLROUTER_FRONTIER_INPUT_PRICE`. A skipped call also saves reading your whole
conversation once more; the gateway cannot see how long that is, so it is left
out and the estimate is low.

Up to 0.7.0 the gateway counted every definition for every app, so older totals
are much higher.

Inputs are clamped: `context_tokens` 0–2,000,000; `replacement_tokens`
0–200,000; `frontier_reads` 1–10; `input_usd_per_mtok` 0–100.

### Searches (`find_tools`)

A `find_tools` search saves too: the definitions stay out of the prompt. It
saves less than a routed task, because one more call reads the router's tools
and the search's answer stays in the prompt. Only the first search of a task
counts the saving; later ones only cost, so a search can lower the total.
Running a tool with `call_tool` saves nothing by itself: the saving was counted
when the tool was found.

The gateway reports searches, and each tool it runs, in the background. It sends
how the tool was found and whether it worked: no tool names, values or results.

## In the dashboard

- **Tokens saved**: `tokens_saved`, summed.
- **Cost saved (net, est.)**: `net_saved_usd`, summed: the gross saving minus
  what the router charged.
- **Savings rate** (`pct_saved`): `tokens_saved / baseline_tokens`, where `baseline_tokens`
  is what the frontier would have read (`context_tokens * frontier_reads`,
  summed).
- **Tools run**: every tool the gateway ran, by how it was found, from version
  0.8.0. Needs an API key.
- **Router spend**: the model cost the router charged ([[Billing]]).

The request shapes are in [[HTTP API|HTTP-API]].
