# ToolRouter for Cursor

Put the tool router in front of your MCP servers in Cursor: instead of every server's tool definitions, the model sees four small tools and calls `route_task` with a plain-words task. The router picks the tool and fills the arguments.

Files: [`integrations/cursor`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/cursor).

## Install

1. Copy [`.cursor/mcp.json`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/cursor/.cursor/mcp.json) to your project's `.cursor/mcp.json` (or `~/.cursor/mcp.json` for every project).
2. Copy [`.cursor/rules/toolrouter.mdc`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/cursor/.cursor/rules/toolrouter.mdc) to `.cursor/rules/` (it is `alwaysApply`).
3. Export `TOOLROUTER_API_KEY` (a `trk_…` key from https://toolrouter.tinyhumans.ai/dashboard) where Cursor starts from. The config reads it with `${env:TOOLROUTER_API_KEY}`, which Cursor resolves in `command`, `args`, `env`, `url` and `headers`. A GUI launch does not see your shell profile: start Cursor from a terminal (`cursor .`), or on macOS `launchctl setenv TOOLROUTER_API_KEY trk_…`.
4. Settings > Tools & MCP (or MCP): enable `toolrouter`. CLI: `agent mcp enable toolrouter`, then `agent mcp list-tools toolrouter`.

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
days. The usage is attributed to the `cursor` client in the dashboard's Analytics. Estimates; method:
https://toolrouter.tinyhumans.ai/docs/Savings.

> The `@^0.7.0` in the config is the gateway release that takes labelled values. If `npx` cannot find it yet, build
> it from [`packages/toolrouter`](https://github.com/tinyhumansai/toolrouter/tree/main/packages/toolrouter) and point `command`/`args` at
> `node …/packages/toolrouter/dist/cli.js`.

## Tested

Config: tested offline. With the Cursor CLI (`agent`) in a project holding the config: `agent mcp enable toolrouter` and `agent mcp list-tools toolrouter` loaded the gateway and listed the four tools. An agent turn through Cursor's model was **not** run (the CLI's login had expired: "Authentication required"). The Cursor editor GUI was not driven.

Offline checks: `node --test integrations/_test/validate.test.mjs`. Gateway smoke against a live router: `set -a; . live.env; set +a; node --test integrations/_test/smoke.test.mjs`.
