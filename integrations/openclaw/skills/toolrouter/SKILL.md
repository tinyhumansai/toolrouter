---
name: toolrouter
description: Do tasks with connected tools through ToolRouter's route_task instead of picking among hundreds of tools.
---

# ToolRouter

You have a `toolrouter` MCP server. It stands in front of the user's other MCP servers, so you see a
few tools instead of every tool they expose.

1. To do something with a connected app (email, calendar, issues, files, chat), call `route_task`
   with the task in plain words and every detail the user gave: names, ids, dates, text to send.
   The router picks the tool, fills its arguments and runs it. Call it once per task.
2. If the answer is a question, ask the user and call `route_task` again with their answer added.
3. If it says no single tool fits, split the task into smaller steps, or call `find_tools` to see what
   exists.
4. Read-only calls run straight away. A write comes back as a **Proposed call** that was not run: if the
   user asked for exactly this, run it with `call_tool` using the given name and arguments; otherwise
   confirm with the user first. Repeating the task only proposes it again.
5. The `savings` tool shows tokens and cost saved (est.) for this session and the last 30 days.

Do not call the downstream tools directly when `route_task` can do it.
