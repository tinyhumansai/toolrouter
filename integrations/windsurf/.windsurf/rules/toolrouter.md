---
trigger: always_on
description: Route actions on connected services through the toolrouter MCP server
---

# Use the ToolRouter tools for connected services

The `toolrouter` MCP server stands in for the services the user connected (issues, mail, calendar, chat, files, anything behind its gateway). Their tools are not in your context; the router picks one for you.

- For any action on a connected service, call `route_task` with ONE task and every value it needs (names, ids, repositories, dates), the way its description asks. Resolve "this" or "the last one" first. Do not look for the service's own tools.
- Good: `list open PRs in acme/web assigned to me`. Bad: `do the thing from before`, or two steps in one task (route each step on its own).
- A result (`Routed to <tool> ... Result:`) means the read ran: use it. A **Proposed call** is a write that was not run: if the user asked for exactly this, run it with `call_tool` using the given name and arguments unchanged; otherwise confirm first. A **clarify** answer needs a value from the user: ask, do not guess. An **agent** answer means no single call does it: use the suggested tools with `call_tool`, and `find_tools` to search for others.
- Only use tool names that `route_task` or `find_tools` returned.
- A `route_task` answer may end with `ToolRouter saved ~N tokens (P%, ~$X est.) on this task`. Leave it out of your reply unless the user asks about cost. When the user asks what the router saved, call the `savings` tool (optional `days`, 1-90) and report the figures as estimates (method: https://toolrouter.tinyhumans.ai/docs/Savings).
- If the router is unreachable or no services are configured, say so and point the user at the setup steps in the ToolRouter README.
