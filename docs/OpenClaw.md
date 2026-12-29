# ToolRouter for OpenClaw

[OpenClaw](https://docs.openclaw.ai) is an open-source personal AI agent that uses MCP servers and
skills. ToolRouter fits it as an **MCP server** (the `toolrouter-mcp` gateway, which routes over your
other MCP servers) plus a **skill** that tells the agent to use it. Configuration only.

## 1. Add the gateway as an MCP server

Export your key (a `trk_…` key from https://toolrouter.tinyhumans.ai/dashboard) in the environment
OpenClaw runs in, then:

```sh
export TOOLROUTER_API_KEY=trk_…
openclaw mcp set toolrouter '{
  "command": "npx",
  "args": ["--prefix=/", "-y", "-p", "@tinyhumansai/toolrouter@^0.8.0", "toolrouter-mcp"],
  "env": { "TOOLROUTER_API_KEY": "${TOOLROUTER_API_KEY}", "TOOLROUTER_CLIENT": "openclaw" }
}'
openclaw mcp doctor toolrouter --probe
```

Or flag by flag: `openclaw mcp add toolrouter --command npx --arg --prefix=/ --arg -y --arg -p --arg
@tinyhumansai/toolrouter@^0.8.0 --arg toolrouter-mcp --env TOOLROUTER_CLIENT=openclaw --env
TOOLROUTER_API_KEY=…` (that writes the key into the config as a literal; `mcp set` with the `${…}`
form keeps it out of the file). The same entry as config is in
[`openclaw.config.json`](https://github.com/tinyhumansai/toolrouter/tree/main/integrations/openclaw/openclaw.config.json): merge it into `openclaw.json`.

Put the other MCP servers you want routed in the gateway's own config (`~/.config/toolrouter/config.json`
or `TOOLROUTER_CONFIG`, `.mcp.json` format; see the
[gateway docs](https://github.com/tinyhumansai/toolrouter/tree/main/packages/toolrouter#mcp-gateway)) and remove them from OpenClaw's
`mcp.servers`, so the agent sees four tools (`route_task`, `find_tools`, `call_tool`, `savings`)
instead of all of theirs.

## 2. Keep the router's tools visible

OpenClaw hides MCP tools behind its own tool search. The model then tends to try a built-in tool first,
such as `github_search`, and give up without reaching `route_task`. Keep the four router tools visible:

```sh
openclaw config set tools.toolSearch.exclude '[{"source":"mcp","name":"toolrouter__*"}]' --strict-json
```

This replaces any `exclude` list you already have, so add the entry to yours instead if you do. The example
config above includes it. It has no effect while OpenClaw's Code Mode is engaged, which hides all tools.

## 3. Add the skill

```sh
openclaw skills install ./skills/toolrouter     # copies it into <workspace>/skills/
openclaw skills info toolrouter
```

## Savings

A `route_task` answer ends with `ToolRouter saved ~34.6K tokens (92%, ~$0.10 est.) on this task`; the
`savings` tool reports the session and the account's last N days. Method:
https://toolrouter.tinyhumans.ai/docs/Savings.

## Verified (OpenClaw 2026.9.8, isolated profile via `OPENCLAW_STATE_DIR` / `OPENCLAW_CONFIG_PATH`)

- `mcp.servers.<name>` takes `command`, `args` and `env`; `${VAR}` in `env` is read from the environment
  (the config keeps the placeholder). `openclaw mcp set` and `add --env` both write that shape.
- `openclaw mcp doctor toolrouter --probe` is `ok` and `openclaw mcp probe` lists the four tools
  (`toolrouter__route_task` and the rest), with the gateway running against the live router.
  `doctor` still warns "literal sensitive value" for an env-backed key; that is its static check.
- `openclaw skills install ./skills/toolrouter` installs and `skills info` reports it ready and visible
  to the model.
- Agent turns with OpenClaw 2026.12.17 (`openclaw agent --local`, shell and file tools denied), asked "Get my
  open issues in acme/web and list them in one line" with the demo server behind the gateway. With the
  tools visible (step 2), `gpt-oss-20b` and `glm-5.3-flash` called `route_task` and answered correctly in
  6 of 6 runs. Without step 2 they never reached the router in 6 runs, and `kimi-k3.1-pro` did in 2 of 3.
