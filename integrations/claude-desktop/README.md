# ToolRouter for Claude Desktop

Put the tool router in front of your MCP servers in Claude Desktop: instead of every server's tool definitions, the model sees four small tools and calls `route_task` with a plain-words task. The router picks the tool and fills the arguments.

Files: [`integrations/claude-desktop`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/claude-desktop).

## Install

1. Open the config: Claude menu > Settings > Developer > Edit Config, or edit
   - macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
   - Windows: `%APPDATA%\Claude\claude_desktop_config.json`
   - Linux: `~/.config/Claude/claude_desktop_config.json`
2. Merge [`claude_desktop_config.json`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/claude-desktop/claude_desktop_config.json) into it and replace `trk_REPLACE_ME` with a `trk_…` key from https://toolrouter.tinyhumans.ai/dashboard. Claude Desktop documents no `${VAR}` expansion in this file, so the key sits in the file; keep it private.
3. Quit and reopen Claude Desktop. The server shows under the connectors indicator in the chat box.
4. Claude Desktop has no rules file. Paste [`instructions.md`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/claude-desktop/instructions.md) into a Project's instructions (or your custom instructions) so Claude reaches for `route_task`.

If you run Node through nvm or Volta, Claude Desktop (started from the Dock) may not find `npx`: put its absolute path in `command`. Logs: `~/Library/Logs/Claude/mcp*.log`.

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
days. The usage is attributed to the `claude-desktop` client in the dashboard's Analytics. Estimates; method:
https://toolrouter.tinyhumans.ai/docs/Savings.

> The `@^0.7.0` in the config is the gateway release that takes labelled values. If `npx` cannot find it yet, build
> it from [`packages/toolrouter`](https://github.com/tinyhumansai/toolrouter/tree/main/packages/toolrouter) and point `command`/`args` at
> `node …/packages/toolrouter/dist/cli.js`.

## Tested

Config and gateway: tested (offline schema check; gateway launched from the config's command/args/env against the live router). The Claude Desktop app itself was **not** driven (a GUI app; we did not touch your real config).

Offline checks: `node --test integrations/_test/validate.test.mjs`. Gateway smoke against a live router: `set -a; . live.env; set +a; node --test integrations/_test/smoke.test.mjs`.
