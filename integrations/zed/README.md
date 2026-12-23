# ToolRouter for Zed

Put the tool router in front of your MCP servers in Zed: instead of every server's tool definitions, the model sees four small tools and calls `route_task` with a plain-words task. The router picks the tool and fills the arguments.

Files: [`integrations/zed`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/zed).

## Install

1. Merge [`settings.json`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/zed/settings.json) into Zed's settings (`zed: open settings`; `~/.config/zed/settings.json`). MCP servers live under `context_servers`. Put your key in place of `trk_REPLACE_ME` (a `trk_…` key from https://toolrouter.tinyhumans.ai/dashboard).
2. Copy [`.rules`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/zed/.rules) to the project root (Zed's Agent panel reads project rules files).
3. Open the Agent panel > settings: the `toolrouter` server shows a green dot when it is up.

## Which servers it routes over

The gateway routes over the MCP servers in `~/.config/toolrouter/config.json` (or `./.toolrouter.json`, or the
file `TOOLROUTER_CONFIG` names), in `.mcp.json` format:

```json
{ "mcpServers": { "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] } }, "execute": "reads" }
```

Move the servers you want routed out of the app's own MCP config and into that file: the app then loads four
small tools (`route_task`, `find_tools`, `call_tool`, `savings`) instead of every server's definitions. Reads
run at once; writes come back as a proposed call (`execute`: `reads` | `all` | `none`). Details:
[gateway docs](https://github.com/tinyhumansai/toolrouter/tree/main/packages/toolrouter#mcp-gateway).

## Savings

Each `route_task` answer ends with a line like

```text
ToolRouter saved ~34.6K tokens (92%, ~$0.10 est.) on this task
```

and the `savings` tool (ask "what has the tool router saved?") reports this session and the account's last N
days. The usage is attributed to the `zed` client in the dashboard's Analytics. Estimates; method:
https://toolrouter.tinyhumans.ai/docs/Savings.

> The `@^0.7.0` in the config is the gateway release that takes labelled values. If `npx` cannot find it yet, build
> it from [`packages/toolrouter`](https://github.com/tinyhumansai/toolrouter/tree/main/packages/toolrouter) and point `command`/`args` at
> `node …/packages/toolrouter/dist/cli.js`.

## Tested

Config: tested offline. Gateway: launched from the config against the live router. Zed is **not installed** here; nothing was run in the app. That Zed reads a `.rules` file is from memory, not from the MCP docs page we read.

Offline checks: `node --test integrations/_test/validate.test.mjs`. Gateway smoke against a live router: `set -a; . live.env; set +a; node --test integrations/_test/smoke.test.mjs`.
