# toolrouter for Claude Code

Spend fewer tokens on tools. This Claude Code plugin puts the tool router in
front of your MCP servers, so Claude stops carrying every server's tool
definitions in its prompt:

| | Without the router | With ToolRouter |
|---|---|---|
| Prompt per frontier call | 13.6K tokens | 3.7K tokens (measured on a 43-tool benchmark) |
| Prompt per frontier call, 320 tools | 76.1K tokens | 3.7K tokens: **up to 95% fewer** (modelled, same per-tool size) |
| Cost per 1,000 turns | $25.02 | $5.16 (modelled at Sonnet-class list prices) |

Each routed task tells you what it saved (`ToolRouter saved ~34.6K tokens
(92%, ~$0.10 est.) on this task`), `/toolrouter:savings` shows this session and the
last 30 days (tokens, percent, dollars), and the session-start note mentions the 30-day total. Estimates;
[method](https://toolrouter.tinyhumans.ai/docs/Savings).

Claude gets four small tools in place of every server's tool list:

| Tool | What it does |
|---|---|
| `route_task` | One plain-words task → the router picks the tool and fills its arguments. Reads run at once; writes come back as a proposed call |
| `find_tools` | Ranked tools for a query, with input schemas |
| `call_tool` | Run any routed tool by name (a proposed write, or a tool from `find_tools`) |
| `savings` | Tokens and dollars saved: this session and the account's last N days |

It also adds:

- `/toolrouter:takeover`: moves your Claude Code MCP servers behind the router,
  so their tool definitions leave Claude's context (with a dry run and your
  confirmation first; `/toolrouter:restore` undoes it);
- a session-start hook that tells Claude which services sit behind the router,
  so it reaches them through `route_task`, and (with `TOOLROUTER_API_KEY` set)
  what the router saved over the last 30 days;
- `/toolrouter:savings [days]`: what the router saved, this session and the
  account's last N days;
- a `toolrouter` skill (how to phrase tasks and read answers) and
  `/toolrouter:setup`.

## Install

```
/plugin marketplace add tinyhumansai/toolrouter
/plugin install toolrouter@tinyhumans
```

The MCP server runs `toolrouter-mcp` from the
[`@tinyhumansai/toolrouter`](../../packages/toolrouter) npm package through
`npx`, so Node 20+ is required.

## Configure

1. Sign in at [the ToolRouter dashboard](https://toolrouter.tinyhumans.ai/dashboard),
   create an API key (`trk_…`), and export it as `TOOLROUTER_API_KEY` in the
   shell you start Claude Code from. For a self-hosted router, also set
   `TOOLROUTER_URL` (e.g. `http://localhost:8080`); for Portal, set it to
   `https://portal.tinyhumans.ai` and use a Portal key (`ptl_…`).
2. List the MCP servers to route over in `.toolrouter.json` (project) or
   `~/.config/toolrouter/config.json` (user), in `.mcp.json` format. `${VAR}`
   is read from the environment. See
   [the package README](../../packages/toolrouter/README.md#config).
3. Optional: `TOOLROUTER_EXECUTE=reads|all|none` (default `reads`).
4. Optional, for the savings figures: `TOOLROUTER_FRONTIER_MODEL` (your Claude
   model, else `ANTHROPIC_MODEL`) and `TOOLROUTER_FRONTIER_INPUT_PRICE` (USD per
   million input tokens; default $3, Sonnet-class list). The plugin's requests
   are labelled `claude-code` in your dashboard's per-client breakdown.

Or run `/toolrouter:setup` and let Claude walk you through it.

## Notes

The server starts with `npx --prefix "$HOME"`. Without the prefix, npm refuses
to run inside a project whose `package.json` names another package manager
under `devEngines` (pnpm or yarn projects). The gateway still runs in the
project folder, so it finds `.toolrouter.json` there.

## Test

`plugins/claude-code/test/e2e.sh` loads a copy of the plugin with `claude -p --plugin-dir` against a live router, with
a demo MCP server behind the gateway, and checks that Claude calls `route_task` and the `ToolRouter saved ~N tokens`
line appears. The copy swaps the gateway command for the local build, so
unpublished changes are tested. Needs `TOOLROUTER_API_KEY` and `TOOLROUTER_URL`.
