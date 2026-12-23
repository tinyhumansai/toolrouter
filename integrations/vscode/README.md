# ToolRouter for VS Code / GitHub Copilot

Put the tool router in front of your MCP servers in VS Code / GitHub Copilot: instead of every server's tool definitions, the model sees four small tools and calls `route_task` with a plain-words task. The router picks the tool and fills the arguments.

Files: [`integrations/vscode`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/vscode).

## Install

VS Code's MCP docs now treat `.vscode/mcp.json` (root key `servers`) as the deprecated editor-managed format and point new setups at the portable files (root key `mcpServers`, `${VAR}` from the environment). Both are here.

**Portable** (recommended): copy [`.mcp.json`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/vscode/.mcp.json) to the workspace root (or `~/.copilot/mcp-config.json`), and export `TOOLROUTER_API_KEY` (a `trk_…` key from https://toolrouter.tinyhumans.ai/dashboard) in the environment VS Code starts from.

**Editor-managed**: copy [`.vscode/mcp.json`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/vscode/.vscode/mcp.json). It declares a password `promptString` input, so VS Code asks for the key once and keeps it out of the file.

Then copy [`.github/copilot-instructions.md`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/vscode/.github/copilot-instructions.md) into the repo, open Copilot Chat in **Agent** mode, and enable the `toolrouter` tools in the tools picker (MCP: List Servers shows its status).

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
days. The usage is attributed to the `vscode` client in the dashboard's Analytics. Estimates; method:
https://toolrouter.tinyhumans.ai/docs/Savings.

> The `@^0.7.0` in the config is the gateway release that takes labelled values. If `npx` cannot find it yet, build
> it from [`packages/toolrouter`](https://github.com/tinyhumansai/toolrouter/tree/main/packages/toolrouter) and point `command`/`args` at
> `node …/packages/toolrouter/dist/cli.js`.

## Tested

Config: tested offline (both files; the `servers`/`inputs` and `mcpServers` shapes follow VS Code's MCP configuration reference). Gateway: launched from both configs against the live router. VS Code is **not installed** on this machine, so Copilot Chat was not run.

Offline checks: `node --test integrations/_test/validate.test.mjs`. Gateway smoke against a live router: `set -a; . live.env; set +a; node --test integrations/_test/smoke.test.mjs`.
