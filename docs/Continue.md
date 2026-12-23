# ToolRouter for Continue

Put the tool router in front of your MCP servers in Continue: instead of every server's tool definitions, the model sees four small tools and calls `route_task` with a plain-words task. The router picks the tool and fills the arguments.

Files: [`integrations/continue`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/continue).

## Install

1. Copy [`.continue/mcpServers/toolrouter.yaml`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/continue/.continue/mcpServers/toolrouter.yaml) into your workspace's `.continue/mcpServers/` (top level of the workspace). The key comes from a Continue secret: add `TOOLROUTER_API_KEY` (a `trk_…` key from https://toolrouter.tinyhumans.ai/dashboard) to your Continue secrets (`${{ secrets.TOOLROUTER_API_KEY }}`).
2. Copy [`.continue/rules/toolrouter.md`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/continue/.continue/rules/toolrouter.md) next to it.
3. MCP tools work in **Agent** mode only.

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
days. The usage is attributed to the `continue` client in the dashboard's Analytics. Estimates; method:
https://toolrouter.tinyhumans.ai/docs/Savings.

> The `@^0.7.0` in the config is the gateway release that takes labelled values. If `npx` cannot find it yet, build
> it from [`packages/toolrouter`](https://github.com/tinyhumansai/toolrouter/tree/main/packages/toolrouter) and point `command`/`args` at
> `node …/packages/toolrouter/dist/cli.js`.

## Tested

Config: tested offline (the YAML header `name`/`version`/`schema: v1` and `mcpServers` list follow the docs; checked with a small parser, not Continue's own). Gateway: launched from the config against the live router. Continue is **not installed** here; nothing was run in the app. The `.continue/rules/` frontmatter is from memory of Continue's rules format, not re-read from its docs.

Offline checks: `node --test integrations/_test/validate.test.mjs`. Gateway smoke against a live router: `set -a; . live.env; set +a; node --test integrations/_test/smoke.test.mjs`.
