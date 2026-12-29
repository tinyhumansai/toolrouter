# ToolRouter for OpenAI Codex CLI

Put the tool router in front of your MCP servers in OpenAI Codex CLI: instead of every server's tool definitions, the model sees four small tools and calls `route_task` with a plain-words task. The router picks the tool and fills the arguments.

Files: [`integrations/codex`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/codex).

## Install

1. Merge [`config.toml`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/codex/config.toml) into `~/.codex/config.toml` (or a trusted project's `.codex/config.toml`). `env_vars = ["TOOLROUTER_API_KEY"]` forwards the key from your shell; export it (a `trk_…` key from https://toolrouter.tinyhumans.ai/dashboard).
   Or add it from the CLI (no key forwarding, no approvals): `codex mcp add toolrouter --env TOOLROUTER_CLIENT=codex -- npx --prefix=/ -y -p @tinyhumansai/toolrouter@^0.8.0 toolrouter-mcp`.
2. Copy [`AGENTS.md`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/codex/AGENTS.md) into your repo (or append to `~/.codex/AGENTS.md`).
3. `codex mcp list` shows the server. `route_task`, `find_tools` and `savings` are set to `approval_mode = "approve"` (so `codex exec` can use them; `route_task` only runs reads); `call_tool` keeps Codex's default prompt.

Scripts: run `codex exec "…" < /dev/null` (otherwise it waits on stdin).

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
days. The usage is attributed to the `codex` client in the dashboard's Analytics. Estimates; method:
https://toolrouter.tinyhumans.ai/docs/Savings.

> The `@^0.8.0` in the config is the gateway release that counts tool runs. If `npx` cannot find it yet, build
> it from [`packages/toolrouter`](https://github.com/tinyhumansai/toolrouter/tree/main/packages/toolrouter) and point `command`/`args` at
> `node …/packages/toolrouter/dist/cli.js`.

## Tested

**Real run, passed.** `CODEX_HOME=<tmp> codex exec --skip-git-repo-check --json -s read-only "Get my open issues in acme/web using the available tools, then in one line say what ToolRouter saved on that task."` with codex-cli 0.177.4, this `config.toml` (gateway command swapped for the local build, plus `TOOLROUTER_CONFIG`/`TOOLROUTER_URL`), `AGENTS.md` in the working directory and the demo MCP server behind the gateway. Codex called `route_task`, got `Routed to demo_tracker_list_issues … ToolRouter saved ~1.7K tokens (~$0.005 est.) on this task`, and reported it. Without the `approval_mode` lines the same run failed: "interactive approval is unavailable in exec mode". `codex mcp list --json` parses the unmodified file.

Offline checks: `node --test integrations/_test/validate.test.mjs`. Gateway smoke against a live router: `set -a; . live.env; set +a; node --test integrations/_test/smoke.test.mjs`.
