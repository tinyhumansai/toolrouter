# Getting started

## 1. Create a key

Sign in at [toolrouter.tinyhumans.ai/dashboard](https://toolrouter.tinyhumans.ai/dashboard)
(email code or Google) and create a key on the **API keys** page. The secret
(`trk_…`) is shown once: copy it then. New accounts start with a small credit;
see [[Billing]].

## 2. Set the key

```sh
export TOOLROUTER_API_KEY=trk_…
```

Every client reads `TOOLROUTER_API_KEY` and sends it as a bearer token.
`TOOLROUTER_URL` points them at another router (a self-hosted one); the
default is `https://toolrouter.tinyhumans.ai/api`.

## 3. Pick an integration

**Claude Code**: install the plugin (details in [[Claude Code plugin|Claude-Code-Plugin]]).

```text
/plugin marketplace add tinyhumansai/toolrouter
/plugin install toolrouter@tinyhumans
```

**TypeScript**: install the package (details in [[TypeScript SDK|TypeScript-SDK]]).

```sh
pnpm add @tinyhumansai/toolrouter   # or npm i / yarn add
```

**Any MCP client**: run the gateway over your other MCP servers.

```sh
TOOLROUTER_API_KEY=trk_… npx --prefix=/ -y -p @tinyhumansai/toolrouter toolrouter-mcp
```

Other frameworks: [[Integrations]]. Plain HTTP: [[HTTP API|HTTP-API]].

## 4. Watch the savings

Send a few tasks through the router, then open the dashboard's **Analytics**
page: tokens saved, cost saved (net of what the router charged) and the
savings rate, per day and per client. Or from a shell:

```sh
npx --prefix=/ -y -p @tinyhumansai/toolrouter toolrouter savings --days 30
```

All of these are estimates; [[Savings]] has the method.
