#!/usr/bin/env bash
# End-to-end check of the Claude Code plugin against a live router, with the demo MCP server behind the gateway.
# Loads a COPY of the plugin from a local path (--plugin-dir) whose .mcp.json runs the local gateway build,
# so unpublished changes are tested; everything else (skill, commands, hooks) is the real plugin.
#
#   TOOLROUTER_API_KEY=... TOOLROUTER_URL=... plugins/claude-code/test/e2e.sh    (needs `claude`, node, a built packages/toolrouter/dist)
# Costs a few tenths of a cent (haiku, one route).
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
cp -r "$root/plugins/claude-code" "$tmp/plugin"
cat > "$tmp/gateway.json" <<JSON
{ "mcpServers": { "demo": { "command": "node", "args": ["$root/integrations/_test/demo-mcp-server.mjs"] } }, "execute": "reads" }
JSON
node -e '
const fs=require("fs"),f=process.argv[1]+"/plugin/.mcp.json",j=JSON.parse(fs.readFileSync(f));
j.mcpServers.toolrouter.command="node";j.mcpServers.toolrouter.args=[process.argv[2]+"/packages/toolrouter/dist/cli.js"];
fs.writeFileSync(f,JSON.stringify(j,null,2))' "$tmp" "$root"
mkdir -p "$tmp/work"; cd "$tmp/work"
TOOLROUTER_CONFIG="$tmp/gateway.json" claude -p "I need my open issues in acme/web. Use the available tools to fetch them, then in one line tell me what ToolRouter saved on that task." \
  --plugin-dir "$tmp/plugin" --setting-sources project --model haiku --max-budget-usd 0.5 \
  --allowedTools "mcp__plugin_toolrouter_toolrouter" --output-format stream-json --verbose > "$tmp/run.ndjson"
node -e '
const L=require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n").map(l=>{try{return JSON.parse(l)}catch{}}).filter(Boolean);
const uses=[],results=[];
for(const m of L){const c=m.message?.content;if(!Array.isArray(c))continue;for(const x of c){if(x.type==="tool_use")uses.push(x.name);if(x.type==="tool_result")results.push(JSON.stringify(x.content))}}
const ok=uses.includes("mcp__plugin_toolrouter_toolrouter__route_task")&&results.some(r=>/ToolRouter saved ~/.test(r));
console.log("tools used:",uses.join(", "));console.log(ok?"PASS: route_task used and the savings line appeared":"FAIL");process.exit(ok?0:1)' "$tmp/run.ndjson"
