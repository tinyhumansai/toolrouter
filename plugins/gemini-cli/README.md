# ToolRouter for Gemini CLI

Put the tool router in front of your MCP servers in Gemini CLI: instead of every server's tool definitions, the model sees four small tools and calls `route_task` with a plain-words task. The router picks the tool and fills the arguments.

Files: [`plugins/gemini-cli`](https://github.com/tinyhumansai/toolrouter/tree/main/plugins/gemini-cli).

## Install

This is a Gemini CLI **extension**: `gemini-extension.json` (the MCP server), `GEMINI.md` (the rules, loaded as context) and `commands/toolrouter/savings.toml` (`/toolrouter:savings`).

```sh
export TOOLROUTER_API_KEY=trk_…      # a `trk_…` key from https://toolrouter.tinyhumans.ai/dashboard
git clone https://github.com/tinyhumansai/toolrouter && cd toolrouter
gemini extensions install ./plugins/gemini-cli      # or: gemini extensions link ./plugins/gemini-cli
```

`gemini extensions install <github url>` needs the manifest at a repository's root, so install from a clone. Restart the CLI. Without an extension, merge [`settings.example.json`](https://github.com/tinyhumansai/toolrouter/tree/main/plugins/gemini-cli/settings.example.json) into `~/.gemini/settings.json` and put `GEMINI.md` in your project. Gemini CLI strips sensitive-looking variables from the inherited environment, which is why the key is listed explicitly in `env`.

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
days. The usage is attributed to the `gemini-cli` client in the dashboard's Analytics. Estimates; method:
https://toolrouter.tinyhumans.ai/docs/Savings.

> The `@^0.7.0` in the config is the gateway release that takes labelled values. If `npx` cannot find it yet, build
> it from [`packages/toolrouter`](https://github.com/tinyhumansai/toolrouter/tree/main/packages/toolrouter) and point `command`/`args` at
> `node …/packages/toolrouter/dist/cli.js`.

## Tested

Extension: `gemini extensions link` loaded the manifest, the context file and the MCP server, and `gemini mcp list` printed `toolrouter (from toolrouter) … Connected` (gemini 0.63.0; copy with the gateway command swapped for the local build; unlinked afterwards). A `gemini -p` model turn **failed on this machine**: the CLI's account is no longer eligible ("IneligibleTierError … migrate to the Antigravity suite"), so the model never saw the tools.

Offline checks: `node --test integrations/_test/validate.test.mjs`. Gateway smoke against a live router: `set -a; . live.env; set +a; node --test integrations/_test/smoke.test.mjs`.
