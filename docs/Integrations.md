# Integrations

ToolRouter fits wherever an agent gets a list of tools: the list leaves the
model's prompt, the router picks the call, and your own code runs it. Every
integration below is tested offline against the real framework package and
with a live agent run through the hosted router (results in the repository's
`bench/results/2026-12-20-integrations-*.md` of toolrouter-backend).

Every integration sends its name as the client (`X-ToolRouter-Client`), so
the dashboard's Analytics page shows tokens and cost saved per framework. All
figures are estimates; see [[Savings]].

## Agent apps and MCP clients

The [[Claude Code plugin|Claude-Code-Plugin]] is a full plugin. The others run
`toolrouter-mcp`, the MCP gateway, in front of the MCP servers you already use
(`npx --prefix=/ @tinyhumansai/toolrouter init <app>` writes the config).

| App | What leaves the prompt |
|---|---|
| [[Codex CLI|Codex]] | Every MCP server's tool definitions in Codex's context. |
| [[Cursor|Cursor]] | Every MCP server's tool definitions in Cursor's context. |
| [[Claude Desktop|Claude-Desktop]] | Every MCP server's tool definitions in Claude Desktop's context. |
| [[VS Code / Copilot|VS-Code]] | Every MCP server's tool definitions in Copilot agent mode. |
| [[Gemini CLI|Gemini-CLI]] | Every MCP server's tool definitions in Gemini CLI's context. |
| [[Windsurf|Windsurf]] | Every MCP server's tool definitions in Cascade's context. |
| [[Cline|Cline]] | Every MCP server's tool definitions in Cline's context. |
| [[Continue|Continue]] | Every MCP server's tool definitions in Continue's agent mode. |
| [[Zed|Zed]] | Every MCP server's tool definitions in Zed's agent. |
| [[OpenClaw|OpenClaw]] | Every MCP server's tool definitions in OpenClaw's prompt. |
| [[n8n|n8n]] | The tool list you hand an n8n AI Agent node. |
| [[Zapier|Zapier]] | Hand-written action routing in a Zap. |

## TypeScript

Core client: [[TypeScript SDK|TypeScript-SDK]]. Every adapter ships in the same npm package, as a
subpath: `@tinyhumansai/toolrouter/<framework>` (`pnpm add @tinyhumansai/toolrouter` plus the framework).

| Framework | What leaves the prompt |
|---|---|
| [[LangChain.js and LangGraph.js|LangChain-JS]] | Your LangChain tool list in the agent's prompt, read on every step. |
| [[Vercel AI SDK|Vercel-AI-SDK]] | Every tool() definition in each generateText step. |
| [[OpenAI Agents SDK|OpenAI-Agents-JS]] | Every function tool in the agent's prompt. |
| [[Mastra|Mastra]] | Every createTool() definition in your agent's prompt, re-read on each step of the tool loop. |
| [[LlamaIndex.TS|LlamaIndex-TS]] | Every FunctionTool definition in your agent's prompt, re-read on each step of the agent loop. |
| [[Anthropic SDK|Anthropic-SDK]] | Passing every tool definition to client.messages.create or toolRunner on every turn. |
| [[Google Gen AI SDK|Google-Gen-AI-SDK]] | Declaring every function to generateContent on every turn. |
| [[Genkit|Genkit]] | Passing every Genkit tool definition to ai.generate on every step. |

## Python

`pip install tinyhumansai-toolrouter`, with one extra per framework (`tinyhumansai-toolrouter[langchain]`, …).

| Framework | What leaves the prompt |
|---|---|
| [[LangChain and LangGraph (Python)|LangChain-Python]] | Your LangChain tool list in the agent's prompt, read on every step. |
| [[CrewAI|CrewAI]] | Your CrewAI agent's tool list, described in every task prompt. |
| [[OpenAI Agents SDK (Python)|OpenAI-Agents-Python]] | Your Agent(tools=[...]) list, sent to the model on every turn. |
| [[Pydantic AI|Pydantic-AI]] | Your Agent's tool and toolset definitions, sent with every model request. |
| [[LlamaIndex|LlamaIndex]] | Your FunctionAgent / AgentWorkflow tool list, in every LLM call. |
| [[AutoGen (AgentChat)|AutoGen]] | Your AssistantAgent(tools=[...]) schemas, sent on every model call. |
| [[Google ADK|Google-ADK]] | Your LlmAgent tools list, declared to the model on every call. |
| [[smolagents|smolagents]] | Your agent's tool descriptions, in every step's system prompt. |
| [[Agno|Agno]] | Your Agent(tools=[...]) function definitions, sent with every model call. |
| [[DSPy|DSPy]] | The tool list in your dspy.ReAct signature and trajectory prompt. |
| [[OpenAI Python SDK|OpenAI-SDK-Python]] | The tools=[...] array you send with every Chat Completions or Responses request. |
| [[Anthropic Python SDK|Anthropic-SDK-Python]] | The tools=[...] array you send with every Messages request. |

## Anything else

Call the [[HTTP API|HTTP-API]] directly.
