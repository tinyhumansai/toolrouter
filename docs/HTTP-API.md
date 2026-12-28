# HTTP API

## Basics

- Base URL: `https://toolrouter.tinyhumans.ai/api` (a self-hosted router
  serves the same API under `/v1`).
- Auth: `Authorization: Bearer trk_…`, a key from the
  [dashboard](https://toolrouter.tinyhumans.ai/dashboard). A key's requests run
  as its account.
- Bodies are JSON. Errors are `{"error": {"code", "message", "request_id"}}`.
- Optional: `X-ToolRouter-Client: <name>/<version>` (for example
  `claude-code/0.5.0`, `sdk/0.5.0`) names the client for the per-client
  savings breakdown. Names are lower case `[a-z0-9-]`, at most 32; unknown
  clients are `other`.

## Sessions

`POST /sessions` with your tools creates a session and returns its
`session_id`. The router indexes the tools; a route before the index is ready
answers 409 `indexing` (retry shortly).

```sh
curl -s https://toolrouter.tinyhumans.ai/api/sessions \
  -H "Authorization: Bearer $TOOLROUTER_API_KEY" -H "Content-Type: application/json" \
  -d '{"tools":[{"name":"gmail_send","description":"Send an email","kind":"write",
       "parameters":{"type":"object","properties":{"to":{"type":"string"}},"required":["to"]}}]}'
```

## Route

`POST /sessions/{id}/route` turns a task into a decision: `call` (`tool`,
`args`), `clarify` (`question`, `missing`) or `agent` (`tools`).

```json
{
  "task": "email bob@example.com that the deck is ready",
  "now": "2026-12-20T10:00:00Z",
  "baseline": {
    "client": "claude-code",
    "context_tokens": 18234,
    "replacement_tokens": 910,
    "frontier_reads": 2,
    "frontier_model": "claude-sonnet-4-5",
    "input_usd_per_mtok": 3.0
  }
}
```

`values` is optional: the task's values under short labels of your own. The
router places them into the picked tool's arguments, so the task only has to say
what to do. Labels need not be argument names:

```json
{
  "task": "Reply to an email thread",
  "values": { "thread id": "18f3a1", "message": "Thanks, see you Monday" }
}
```

Send it only when the session's answer has `"accepts": ["values"]`. An older
server ignores the field without an error: write the values into the task there.

`baseline` is optional: what your frontier model would have read without the
router. Leave it out and the server estimates it from the session's tools. See
[[Savings]] for each field and its default.

Every route response carries `savings` (zeros for `agent`):

```json
"savings": {
  "basis": "client",
  "context_tokens": 18234, "replacement_tokens": 910, "frontier_reads": 2,
  "input_usd_per_mtok": 3.0,
  "tokens_saved": 34648, "pct_saved": 95.0, "cost_saved_usd": 0.103944,
  "router_cost_usd": 0.0004, "net_saved_usd": 0.103544
}
```

## Savings report

`GET /savings?days=N` (1–90, default 30), with an API key: the account's
savings over the window.

```json
{
  "from": "2026-11-21", "to": "2026-12-20",
  "total": { "requests": 0, "routes": 0, "calls": 0, "clarify": 0, "agent": 0,
             "tokens_saved": 0, "cost_saved_usd": 0, "net_saved_usd": 0,
             "router_cost_usd": 0, "baseline_tokens": 0, "pct_saved": 0 },
  "clients": { "claude-code": { "requests": 0, "routes": 0, "tokens_saved": 0, "cost_saved_usd": 0,
                                "baseline_tokens": 0, "pct_saved": 0 } }
}
```

`pct_saved` is `tokens_saved / baseline_tokens * 100` (one decimal, 0 when the
baseline is 0); on a total it is the ratio of the sums. See [[Savings]].

Newer servers add `search_tokens_saved`, `searches`, `runs`, `runs_failed` and
the runs by how the tool was found (`runs_route`, `runs_agent`, `runs_search`,
`runs_repeat`, `runs_direct`) to the total, and `runs` to each client.

## Activity

`POST /activity`, with an API key: what your client did that the router cannot
see. Free of charge. At most 100 of each per report.

```json
{
  "runs": [{ "source": "route", "ok": true }],
  "searches": [{ "baseline": { "context_tokens": 18234, "replacement_tokens": 910 }, "answer_tokens": 2100 }]
}
```

`source` is `route`, `agent`, `search`, `repeat` or `direct`; add
`"changed_values": true` when a routed call ran with other values. A search's
`after` is `agent` or `search` when one of those came before it for the same
task. The answer has the savings of each search: `{ "savings": [...] }`. The MCP
gateway does this for you.

## Billing errors

A request on an account with no credit left answers 402. Top up on the
dashboard; see [[Billing]].
