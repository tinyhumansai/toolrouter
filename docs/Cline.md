# ToolRouter for Cline

Put the tool router in front of your MCP servers in Cline: instead of every server's tool definitions, the model sees four small tools and calls `route_task` with a plain-words task. The router picks the tool and fills the arguments.

Files: [`integrations/cline`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/cline).

## Install

1. In the Cline panel: MCP Servers > Configure > Configure MCP Servers opens `cline_mcp_settings.json` (the CLI keeps it at `~/.cline/data/settings/cline_mcp_settings.json`; `CLINE_MCP_SETTINGS_PATH` overrides). Merge [`cline_mcp_settings.json`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/cline/cline_mcp_settings.json) into it and put your key in place of `trk_REPLACE_ME` (a `trk_…` key from https://toolrouter.tinyhumans.ai/dashboard).
2. Copy [`.clinerules/toolrouter.md`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/cline/.clinerules/toolrouter.md) into your project (Cline reads `.clinerules/`).
`autoApprove` lists `route_task`, `find_tools` and `savings`; `call_tool` (which can run any tool) still asks.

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
days. The usage is attributed to the `cline` client in the dashboard's Analytics. Estimates; method:
https://toolrouter.tinyhumans.ai/docs/Savings.

> The `@^0.7.0` in the config is the gateway release that takes labelled values. If `npx` cannot find it yet, build
> it from [`packages/toolrouter`](https://github.com/tinyhumansai/toolrouter/tree/main/packages/toolrouter) and point `command`/`args` at
> `node …/packages/toolrouter/dist/cli.js`.

## Tested

Config: tested offline. Gateway: launched from the config against the live router. Cline is **not installed** here; nothing was run in the app. `.clinerules/` handling was not covered by the docs page we read.

Offline checks: `node --test integrations/_test/validate.test.mjs`. Gateway smoke against a live router: `set -a; . live.env; set +a; node --test integrations/_test/smoke.test.mjs`.
