# ToolRouter for Windsurf

Put the tool router in front of your MCP servers in Windsurf: instead of every server's tool definitions, the model sees four small tools and calls `route_task` with a plain-words task. The router picks the tool and fills the arguments.

Files: [`integrations/windsurf`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/windsurf).

## Install

1. Merge [`mcp_config.json`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/windsurf/mcp_config.json) into `~/.codeium/windsurf/mcp_config.json` (Cascade > MCP > Configure opens it; Windsurf Next uses `~/.codeium/windsurf-next/`). `${env:TOOLROUTER_API_KEY}` is expanded from the environment Windsurf starts from.
2. Copy [`.windsurf/rules/toolrouter.md`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/windsurf/.windsurf/rules/toolrouter.md) into your project (`trigger: always_on`).
3. Refresh the MCP list in Cascade.

Windsurf's docs have moved under Devin's (docs.devin.ai), where the newer Devin Local client reads `.devin/mcp_config.json` and `~/.config/devin/mcp_config.json` with the same `mcpServers` shape and `${env:VAR}`; rules there live in `.devin/rules/` (the `.windsurf/rules/` files are imported). The file location for the Windsurf editor is from the Windsurf MCP docs and third-party guides; the docs disagree about whether the editor reads `~/.codeium/windsurf/mcp_config.json` itself or a managed copy.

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
days. The usage is attributed to the `windsurf` client in the dashboard's Analytics. Estimates; method:
https://toolrouter.tinyhumans.ai/docs/Savings.

> The `@^0.7.0` in the config is the gateway release that takes labelled values. If `npx` cannot find it yet, build
> it from [`packages/toolrouter`](https://github.com/tinyhumansai/toolrouter/tree/main/packages/toolrouter) and point `command`/`args` at
> `node …/packages/toolrouter/dist/cli.js`.

## Tested

Config: tested offline (schema shape from the docs). Gateway: launched from the config against the live router. Windsurf is **not installed** here; nothing was run in the app.

Offline checks: `node --test integrations/_test/validate.test.mjs`. Gateway smoke against a live router: `set -a; . live.env; set +a; node --test integrations/_test/smoke.test.mjs`.
