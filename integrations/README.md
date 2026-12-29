# Integrations

Ready-to-copy configs that put the tool router (the `toolrouter-mcp` gateway) into agent apps and MCP clients.
Each directory has the config, a rules file that tells the model to call `route_task`, and a README with install
steps, the savings line and what was tested. Real plugin formats are under [`../plugins`](../plugins)
(`claude-code`, `gemini-cli`).

| App | Where | Config |
|---|---|---|
| Claude Code | [`../plugins/claude-code`](../plugins/claude-code) | plugin (`.mcp.json`, hooks, commands, skill) |
| Claude Desktop | [`claude-desktop`](claude-desktop) | `claude_desktop_config.json` |
| Cursor | [`cursor`](cursor) | `.cursor/mcp.json` + rule |
| VS Code / Copilot | [`vscode`](vscode) | `.vscode/mcp.json`, `.mcp.json` |
| Codex CLI | [`codex`](codex) | `~/.codex/config.toml` + `AGENTS.md` |
| Gemini CLI | [`../plugins/gemini-cli`](../plugins/gemini-cli) | extension |
| Windsurf | [`windsurf`](windsurf) | `mcp_config.json` + rule |
| Cline | [`cline`](cline) | `cline_mcp_settings.json` + `.clinerules` |
| Continue | [`continue`](continue) | `.continue/mcpServers/toolrouter.yaml` + rule |
| Zed | [`zed`](zed) | `context_servers` + `.rules` |
| OpenClaw | [`openclaw`](openclaw) | `mcp.servers` + skill |
| n8n | [`n8n`](n8n) | workflow (HTTP API) or MCP bridge |
| Zapier | [`zapier`](zapier) | Code step (HTTP API) |

`npx --prefix=/ -p @tinyhumansai/toolrouter toolrouter-mcp init <app>` writes the entry into the app's config (dry run unless `--yes`).

## Tests

```sh
node --test integrations/_test/validate.test.mjs          # offline: every config parses and has the documented shape
set -a; . live.env; set +a                                 # TOOLROUTER_URL, TOOLROUTER_API_KEY
node --test integrations/_test/smoke.test.mjs              # launches the gateway as each app would, routes a task live
```

`_test/demo-mcp-server.mjs` is a dependency-free demo MCP server (12 tracker, mail and calendar tools) used behind
the gateway. The smoke test runs the local `packages/toolrouter/dist/cli.js` in place of `npx` (set `SMOKE_NPX=1` to use
the configs' real command once `@tinyhumansai/toolrouter@^0.8.0` is published).
