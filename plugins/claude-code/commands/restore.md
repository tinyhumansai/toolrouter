---
description: Put MCP servers moved by /toolrouter:takeover back into Claude Code
---

Put servers that `/toolrouter:takeover` moved behind the router back into
Claude Code, all of them or the ones the user names in `$ARGUMENTS`.

1. Show what is routed: `npx --prefix "$HOME" -y -p @tinyhumansai/toolrouter@^0.7.0 toolrouter-mcp status`
2. Run: `npx --prefix "$HOME" -y -p @tinyhumansai/toolrouter@^0.7.0 toolrouter-mcp restore $ARGUMENTS`
   (no names restores all). It re-adds each server with `claude mcp add-json`
   in its original scope and removes it from the gateway config.
   A sign-in that takeover moved goes back too; if the output lists servers
   under "Sign in to these again", tell the user to run those commands.
3. Tell the user to restart Claude Code.
