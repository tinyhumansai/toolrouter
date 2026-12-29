---
description: Move Claude Code's MCP servers behind the tool router, so their tools leave the context
---

Move the user's MCP servers behind the tool router. Claude Code then loads only
the router's four tools (route_task, find_tools, call_tool, savings) and the gateway
runs the servers. `/toolrouter:restore` undoes it.

1. **Plan (changes nothing).** Run:

   ```sh
   npx --prefix "$HOME" -y -p @tinyhumansai/toolrouter@^0.7.0 toolrouter-mcp takeover --with-oauth --project "$PWD"
   ```

   Each server is marked `move` or `keep`, with a note. Explain it briefly:
   - stdio servers, and HTTP servers that answer without sign-in or carry
     static headers, move as they are;
   - servers marked "with Claude Code's sign-in" move together with the sign-in
     saved on this machine: say so, since it is a credential (`--no-logins`
     leaves it alone). Other Claude Code sessions should be closed first;
   - other servers that need an OAuth sign-in move too, but the user must sign
     in to each once afterwards (`login`);
   - unreachable servers, and ones whose command is not installed, stay; claude.ai connectors and other plugins' servers
     never move. One for the same address as a moved server is hidden in Claude
     Code (`deniedMcpServers` in `~/.claude/settings.json`) until restore.

2. **Confirm.** Ask whether to move all `move` servers, only some
   (`--only a,b`), or none of the OAuth ones (drop `--with-oauth`). Do not
   continue without a yes.

3. **Move.** Run the same command with `--yes` and the user's choices. It
   writes `~/.config/toolrouter/config.json` and a backup
   (`~/.config/toolrouter/takeover.json`), both mode 600, then removes the
   servers from Claude Code with `claude mcp remove`.

4. **Sign in.** For each server the output lists under "Sign in to these
   once", run `npx --prefix "$HOME" -y -p @tinyhumansai/toolrouter@^0.7.0 toolrouter-mcp login <name>`
   in the background. It prints a sign-in URL (and tries to open a browser):
   give the URL to the user and wait for it to finish. One at a time: they
   share a loopback port.

5. **Check.** `TOOLROUTER_API_KEY` must be set (a `trk_…` key from
   https://toolrouter.tinyhumans.ai/dashboard; never print it).
   Run `… toolrouter-mcp status`, then tell the user to restart Claude Code.

$ARGUMENTS
