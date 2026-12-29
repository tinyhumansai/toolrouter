<p align="center">
  <a href="https://toolrouter.tinyhumans.ai"><img src=".github/assets/og.png" alt="ToolRouter: up to 95% fewer tokens on every frontier call" width="820"></a>
</p>

<h1 align="center">ToolRouter</h1>

<p align="center"><b>Up to 95% fewer tokens on every frontier call.</b></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@tinyhumansai/toolrouter"><img alt="npm" src="https://img.shields.io/npm/v/@tinyhumansai/toolrouter?color=3fb27f&label=npm"></a>
  <a href="https://www.npmjs.com/package/@tinyhumansai/toolrouter"><img alt="npm downloads" src="https://img.shields.io/npm/dm/@tinyhumansai/toolrouter?color=3fb27f"></a>
  <a href="https://github.com/tinyhumansai/toolrouter/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/tinyhumansai/toolrouter/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/orgs/tinyhumansai/packages?repo_name=toolrouter"><img alt="GitHub Packages" src="https://img.shields.io/badge/GitHub_Packages-%40tinyhumansai%2Ftoolrouter-24292f?logo=github"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <br>
  <a href="https://toolrouter.tinyhumans.ai/docs/Home"><img alt="Docs" src="https://img.shields.io/badge/docs-toolrouter.tinyhumans.ai-3fb27f"></a>
  <a href="https://toolrouter.tinyhumans.ai/docs/Claude-Code-Plugin"><img alt="Claude Code plugin" src="https://img.shields.io/badge/Claude_Code-plugin-d97757"></a>
  <a href="https://toolrouter.tinyhumans.ai/docs/Integrations"><img alt="30+ integrations" src="https://img.shields.io/badge/integrations-30%2B-8b5cf6"></a>
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-ready-3178c6?logo=typescript&logoColor=white">
  <img alt="Python 3.10+" src="https://img.shields.io/badge/python-3.10%2B-3776ab?logo=python&logoColor=white">
</p>

<p align="center">
  <a href="https://toolrouter.tinyhumans.ai">Website</a> ·
  <a href="https://toolrouter.tinyhumans.ai/docs/Home">Docs</a> ·
  <a href="https://toolrouter.tinyhumans.ai/dashboard">Dashboard</a> ·
  <a href="https://toolrouter.tinyhumans.ai/docs/Integrations">Integrations</a>
</p>

Your agent stops reading every tool definition on every call. ToolRouter picks
the one tool call a task needs and fills its arguments; you keep the
credentials and run the tool. Every answer tells you what it saved: tokens,
**% saved** and estimated dollars. One package, `@tinyhumansai/toolrouter`,
covers Claude Code, any MCP client and 30+ agent frameworks.

| | Without the router | With ToolRouter | |
|---|---|---|---|
| Prompt per frontier call, 43 tools | 13.6K tokens | 3.7K tokens | **−73%** (measured) |
| Prompt per frontier call, 320 tools | 76.1K tokens | 3.7K tokens | **−95%** (modelled, same per-tool size) |
| Cost per 1,000 turns | $25.02 | $5.16 | **−79%** (modelled, Sonnet-class list prices) |

The more tools your agent has, the more it saves: the router's own tools stay
the same size however large the catalog grows.

## How it works

1. Your agent gets a few small router tools in place of your whole catalog.
2. When it needs a tool, it sends ToolRouter the task.
3. ToolRouter shortlists your tools, picks one and fills its arguments. It
   answers with that tool call, a question when a required value is missing,
   or a hand-off back to your agent with the tools to start from.
4. You run the call with your own code and credentials. Nothing of yours runs
   on our side.

Every answer reports what it saved: tokens, **% saved** and estimated dollars.
Your account keeps the running total, shown in
[the dashboard](https://toolrouter.tinyhumans.ai/dashboard), by
`toolrouter savings`, and by `/toolrouter:savings` in Claude Code.
[How savings are estimated](https://toolrouter.tinyhumans.ai/docs/Savings).

## Get started

Sign in at [toolrouter.tinyhumans.ai](https://toolrouter.tinyhumans.ai/dashboard)
(new accounts start with $1 of credit), create an API key and set it as
`TOOLROUTER_API_KEY=trk_…`.

### Claude Code

```
/plugin marketplace add tinyhumansai/toolrouter
/plugin install toolrouter@tinyhumans
```

`/toolrouter:setup` moves the MCP servers you already use behind the router.
After each routed task you see a line like
`ToolRouter saved ~34.6K tokens (95%, ~$0.10 est.)`.

### Any MCP client

`toolrouter-mcp` is an MCP gateway: it sits in front of your MCP servers and
gives the app four small tools instead of every server's tool list. Write the
config for your app with:

```sh
npx --prefix=/ -y -p @tinyhumansai/toolrouter toolrouter-mcp init cursor   # or claude-desktop, vscode, windsurf, cline, gemini, codex, zed, continue
```

### TypeScript

```sh
pnpm add @tinyhumansai/toolrouter
```

```ts
import { RouterSession, ToolRouter, doTask } from "@tinyhumansai/toolrouter";

const session = new RouterSession(new ToolRouter(), tools); // reads TOOLROUTER_API_KEY
const outcome = await doTask("email bob@acme.com that the deck is ready", { session, execute: runTool });

session.client.savings();                          // this process: tokens, % and cost saved
await session.client.savingsReport({ days: 30 });  // your account, last 30 days
```

### Python

```python
from toolrouter.langchain import create_tool_router

tools, router = create_tool_router([get_weather, send_email], kinds={"send_email": "write"})
agent = create_agent(model, tools)  # the agent sees the router tools, not your catalog
```

## Integrations

Each one is tested against the real framework and in a live agent run through
the hosted router. Every integration reports its client name, so the dashboard
shows savings per framework.

| | |
|---|---|
| **Agent apps** | [Claude Code](https://toolrouter.tinyhumans.ai/docs/Claude-Code-Plugin) · [Codex CLI](https://toolrouter.tinyhumans.ai/docs/Codex) · [Cursor](https://toolrouter.tinyhumans.ai/docs/Cursor) · [Claude Desktop](https://toolrouter.tinyhumans.ai/docs/Claude-Desktop) · [VS Code / Copilot](https://toolrouter.tinyhumans.ai/docs/VS-Code) · [Gemini CLI](https://toolrouter.tinyhumans.ai/docs/Gemini-CLI) · [Windsurf](https://toolrouter.tinyhumans.ai/docs/Windsurf) · [Cline](https://toolrouter.tinyhumans.ai/docs/Cline) · [Continue](https://toolrouter.tinyhumans.ai/docs/Continue) · [Zed](https://toolrouter.tinyhumans.ai/docs/Zed) · [OpenClaw](https://toolrouter.tinyhumans.ai/docs/OpenClaw) · [n8n](https://toolrouter.tinyhumans.ai/docs/n8n) · [Zapier](https://toolrouter.tinyhumans.ai/docs/Zapier) |
| **TypeScript** | [LangChain.js / LangGraph.js](https://toolrouter.tinyhumans.ai/docs/LangChain-JS) · [Vercel AI SDK](https://toolrouter.tinyhumans.ai/docs/Vercel-AI-SDK) · [OpenAI Agents](https://toolrouter.tinyhumans.ai/docs/OpenAI-Agents-JS) · [Mastra](https://toolrouter.tinyhumans.ai/docs/Mastra) · [LlamaIndex.TS](https://toolrouter.tinyhumans.ai/docs/LlamaIndex-TS) · [Anthropic SDK](https://toolrouter.tinyhumans.ai/docs/Anthropic-SDK) · [Google Gen AI](https://toolrouter.tinyhumans.ai/docs/Google-Gen-AI-SDK) · [Genkit](https://toolrouter.tinyhumans.ai/docs/Genkit) |
| **Python** | [LangChain / LangGraph](https://toolrouter.tinyhumans.ai/docs/LangChain-Python) · [CrewAI](https://toolrouter.tinyhumans.ai/docs/CrewAI) · [OpenAI Agents](https://toolrouter.tinyhumans.ai/docs/OpenAI-Agents-Python) · [Pydantic AI](https://toolrouter.tinyhumans.ai/docs/Pydantic-AI) · [LlamaIndex](https://toolrouter.tinyhumans.ai/docs/LlamaIndex) · [AutoGen](https://toolrouter.tinyhumans.ai/docs/AutoGen) · [Google ADK](https://toolrouter.tinyhumans.ai/docs/Google-ADK) · [smolagents](https://toolrouter.tinyhumans.ai/docs/smolagents) · [Agno](https://toolrouter.tinyhumans.ai/docs/Agno) · [DSPy](https://toolrouter.tinyhumans.ai/docs/DSPy) · [OpenAI SDK](https://toolrouter.tinyhumans.ai/docs/OpenAI-SDK-Python) · [Anthropic SDK](https://toolrouter.tinyhumans.ai/docs/Anthropic-SDK-Python) |
| **Anything else** | The [HTTP API](https://toolrouter.tinyhumans.ai/docs/HTTP-API) |

The whole TypeScript SDK is one package,
[`@tinyhumansai/toolrouter`](https://www.npmjs.com/package/@tinyhumansai/toolrouter),
on npm and on
[GitHub Packages](https://github.com/orgs/tinyhumansai/packages?repo_name=toolrouter).
Each framework adapter is a subpath of it (`@tinyhumansai/toolrouter/langchain`,
`/ai-sdk`, `/openai-agents`, `/anthropic`, `/google-genai`, `/genkit`,
`/llamaindex`, `/mastra`); the frameworks are optional peer dependencies, so
install the one you use beside it:

```sh
pnpm add @tinyhumansai/toolrouter @langchain/core zod
```

To install from GitHub Packages instead of npm, add this to your project's
`.npmrc`, with a GitHub token that has `read:packages`:

```
@tinyhumansai:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

The Python SDK (`tinyhumansai-toolrouter`, imported as `toolrouter`) is not on
PyPI yet; until it is, install it from this repository.

## What's in this repo

| Path | What |
|---|---|
| [`packages/toolrouter`](packages/toolrouter) | The TypeScript SDK, one npm package: the client and the `doTask` shim (`.`), the `toolrouter-mcp` gateway (`./mcp`), the `toolrouter` CLI, and one subpath per framework adapter (`./langchain`, `./ai-sdk`, `./openai-agents`, `./anthropic`, `./google-genai`, `./genkit`, `./llamaindex`, `./mastra`) |
| [`python`](python) | Python SDK with one extra per framework |
| [`plugins/claude-code`](plugins/claude-code), [`plugins/gemini-cli`](plugins/gemini-cli) | The Claude Code plugin and the Gemini CLI extension |
| [`integrations`](integrations) | Configs for the other agent apps and automation tools |
| [`examples`](examples) | A runnable example per framework |
| [`docs`](docs) | The docs, as served at [toolrouter.tinyhumans.ai/docs](https://toolrouter.tinyhumans.ai/docs/Home) |

Routing runs on the hosted router at `https://toolrouter.tinyhumans.ai/api`.
A self-hosted router server works too, and so does
[Portal](https://portal.tinyhumans.ai) (`/api/router`, `ptl_…` keys).

## Develop

```sh
pnpm install
pnpm typecheck && pnpm test   # builds the package first
pnpm build
cd python && python -m pytest -q
```

Pushing a `v*` tag publishes `@tinyhumansai/toolrouter` to npm (`publish.yml`)
and to GitHub Packages (`publish-github-packages.yml`; also runnable by hand). A `py-v*` tag publishes the Python SDK to PyPI (`publish-python.yml`).

Unit tests never touch the network: the router is a fake `fetch` and MCP
servers run in memory.

## Status

Early (0.x). The API follows the router server's `/v1` sessions API and may
change with it.
