# ToolRouter for n8n

n8n has two ways to use the tool router. Pick by what you want the router for.

## A. In a workflow: the HTTP API (works on any n8n)

Import [`toolrouter-route-task.workflow.json`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/n8n/toolrouter-route-task.workflow.json)
(Workflows > Import from file). It is a manual trigger, a Code node holding your tools and the task, two HTTP Request
nodes (`POST /sessions`, then `POST /sessions/{id}/route`, with retry for the short "indexing" window) and a Code node
that turns the answer into `decision` (`call` | `clarify` | `agent`), `tool`, `args` and a savings line. Follow it with
a Switch on `decision` and run the picked tool with your own nodes. Set `TOOLROUTER_API_KEY` (a `trk_…` key from
https://toolrouter.tinyhumans.ai/dashboard) in n8n's environment; if your instance blocks `$env` in nodes
(`N8N_BLOCK_ENV_ACCESS_IN_NODE`), create a Header Auth credential (`Authorization: Bearer trk_…`) on the two HTTP nodes
instead. Requests carry `X-ToolRouter-Client: n8n`, so the dashboard shows tokens saved per client. API: [[HTTP API|HTTP-API]].

## B. For an AI Agent node: the MCP gateway

`toolrouter-mcp` is a stdio server. n8n's built-in **MCP Client Tool** node connects to an SSE endpoint (the transport its docs describe), so bridge the gateway to HTTP next to n8n:

```sh
export TOOLROUTER_API_KEY=trk_… TOOLROUTER_CLIENT=n8n
npx -y supergateway --stdio "npx --prefix=/ -y -p @tinyhumansai/toolrouter@^0.8.0 toolrouter-mcp" \
  --outputTransport sse --host 127.0.0.1 --port 8767
```

In the MCP Client Tool node set the SSE endpoint to `http://127.0.0.1:8767/sse` (use the container's host name if n8n runs
in Docker). The agent then sees `route_task`, `find_tools`, `call_tool` and `savings`; add the system-message text from
[`integrations/claude-desktop/instructions.md`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/claude-desktop/instructions.md) to the AI Agent node so it
calls `route_task` first. Keep the bridge on loopback or behind your own auth: it has none. The community node
`n8n-nodes-mcp` runs stdio servers directly (self-hosted, needs `N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE=true`); we did not test it.

## Savings

`route_task` answers end with `ToolRouter saved ~N tokens (P%, ~$X est.) on this task`; in route A the Code node builds the same
line from the response's `savings` object. Estimates; method: https://toolrouter.tinyhumans.ai/docs/Savings.

## Tested

- A: the workflow JSON passes a structure check (unique node names, valid connections). The two HTTP calls it makes were
  run against the live router through the equivalent Zapier code step (same API calls): `call` to `gmail_send` with the
  right arguments and a savings line. n8n is **not installed** here, so the workflow was not imported or executed in n8n.
- B: `supergateway --outputTransport sse` wrapped the local gateway build; an SSE client got `initialize` and `tools/list`
  (the four tools) back through it. The streamable-HTTP output of `supergateway` returned empty replies in our attempt
  (not investigated), and the n8n MCP Client Tool node itself was not run.
