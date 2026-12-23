---
name: toolrouter
description: Use when the user asks for an action on one of their connected services (email, calendar, issues, CRM, chat, files, any MCP server behind the toolrouter gateway) and the toolrouter MCP tools (route_task, find_tools, call_tool, savings) are available, or when the user asks what the tool router has saved. Covers how to phrase a task, what to do with each kind of answer, and the savings report.
---

# Using the tool router

The `toolrouter` MCP server stands in for the user's other MCP servers. Their
tools are not in your context; the router picks one for you. `route_task`'s
description, and a note at session start, name the services behind it. A
service listed there is available even though none of its tools are loaded.

## One action → `route_task`

Call `route_task` with **one task and every value it needs** (names, ids,
repositories, dates, text to send), the way its description asks. Resolve
"this", "him" or "the last one" from the conversation first.

- Good: list the open PRs in acme/web assigned to me
- Good: email bob@acme.com that the deck is ready
- Bad: `do the thing from before` (no values)
- Bad: `find the PR and comment on it` (two steps: route each step separately)

## Reading the answer

- **Result** (`Routed to <tool> … Result:`): the read ran. Use the result.
- **Proposed call**: a write that was not run. If the user clearly asked for
  exactly this, run it with `call_tool` using the given name and arguments
  unchanged; if an argument was inferred or anything is uncertain, confirm with
  the user first.
- **clarify**: a required value is missing. Ask the user the question; do not
  guess.
- **agent**: no single call does it. Work through it step by step: use the
  suggested tools (their schemas are included) with `call_tool`, and
  `find_tools` to search for others.

## Savings

The router keeps the services' tool definitions out of your context, so each
task costs fewer prompt tokens. A `route_task` answer may end with a line like
`ToolRouter saved ~34.6K tokens (92%, ~$0.10 est.) on this task`: leave it out of
your reply unless the user asks about cost or savings.

When the user asks what the router saved (tokens, money, this session, this
month), call the `savings` tool (optional `days`, 1-90, default 30). It
returns this session's routed tasks and the account's report for the period.
The figures are estimates: say so, and link the method,
https://toolrouter.tinyhumans.ai/docs/Savings. `/toolrouter:savings` does the
same.

## Errors

If the router is unreachable or no tools are configured, say so and point the
user at `/toolrouter:setup`. Do not invent tool names: only use names that
`route_task` or `find_tools` returned.
