---
description: Show how many tokens and dollars the tool router has saved (this session and the last N days)
---

Show the user what the tool router has saved them.

1. Call the toolrouter MCP server's `savings` tool. If `$ARGUMENTS` holds a
   number of days (1-90), pass it as `days`; otherwise leave it out (30 days).
2. Present the answer briefly: this session's routed tasks and tokens saved and the percentage saved,
   then the account's total for the period (tokens saved, the percentage saved,
   estimated cost
   saved, net of what the router charged, and the decision mix), and the
   per-client lines if there are several. Keep the numbers as the tool gave
   them and say they are estimates; the method is at
   https://toolrouter.tinyhumans.ai/docs/Savings.
3. If the `savings` tool is not available (an older gateway), run
   `npx --prefix "$HOME" -y -p @tinyhumansai/toolrouter@^0.7.0 toolrouter savings --days <N>`
   instead. If it says savings are not available on this router (Portal or an
   older self-hosted server) or the API key is missing, say so and point the
   user at `/toolrouter:setup`.
