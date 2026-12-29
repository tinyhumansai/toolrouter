// Gateway smoke test against the LIVE router: launch toolrouter-mcp the way each app would (its config's
// command/args/env, with that app's variable syntax resolved), speak MCP over stdio, list tools, route a task
// with the demo MCP server behind it. Skipped without TOOLROUTER_API_KEY.
//   set -a; . live.env; set +a; node --test integrations/_test/smoke.test.mjs
// SMOKE_NPX=1 runs the configs' real `npx` command instead of the local build (needs @tinyhumansai/toolrouter@^0.8.0 published).
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { APPS, launch, ROOT } from "./apps.mjs";
import { startMcp } from "./mcp-client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const live = !!process.env.TOOLROUTER_API_KEY;
// Where an app may start the gateway: a project that only allows pnpm, which plain npx refuses to run in.
const project = mkdtempSync(join(tmpdir(), "tr-smoke-"));
writeFileSync(join(project, "package.json"), JSON.stringify({ devEngines: { packageManager: { name: "pnpm", onFail: "error" } } }));
const vars = { TOOLROUTER_API_KEY: process.env.TOOLROUTER_API_KEY, TOOLROUTER_URL: process.env.TOOLROUTER_URL };

for (const id of Object.keys(APPS)) {
  test(`${id}: gateway lists 4 tools and routes a task over the demo server`, { skip: !live && "no TOOLROUTER_API_KEY", timeout: 120_000 }, async () => {
    const l = launch(id, vars, {
      useNpx: !!process.env.SMOKE_NPX,
      demoServer: join(here, "demo-mcp-server.mjs"),
      gatewayConfig: join(here, "gateway-config.json"),
      localCli: join(ROOT, "packages/toolrouter/dist/cli.js"),
    });
    assert.equal(l.env.TOOLROUTER_CLIENT, APPS[id].id ?? id);
    assert.ok(l.env.TOOLROUTER_API_KEY && !l.env.TOOLROUTER_API_KEY.includes("${") && !l.env.TOOLROUTER_API_KEY.includes("REPLACE"), "key resolved");
    const c = startMcp(l.command, l.args, l.env, { cwd: project });
    try {
      const init = await c.initialize();
      assert.equal(init.serverInfo.name, "toolrouter");
      const tools = (await c.listTools()).tools;
      assert.deepEqual(tools.map((t) => t.name).sort(), ["call_tool", "find_tools", "route_task", "savings"]);
      assert.match(tools.find((t) => t.name === "route_task").description, /demo/, "route_task names the service behind it");
      const r = await c.callTool("route_task", { task: "list my open issues in acme/web" });
      const text = r.content.map((x) => x.text).join("\n");
      assert.ok(!r.isError, text);
      assert.match(text, /Routed to demo_tracker_list_issues/);
      assert.match(text, /#41 \[open\] Checkout button misaligned/);
      const { session } = (await c.callTool("savings", {})).structuredContent;
      assert.ok(session.routes >= 1);
      // The line is there only when something was saved, which 12 small tools may not do.
      if (session.tokens_saved > 0) assert.match(text, /ToolRouter saved ~[\d.]+K? tokens \((\d+(\.\d)?%, )?~\$[\d.]+ est\.\) on this task/);
      else assert.doesNotMatch(text, /ToolRouter saved/);
    } finally {
      c.close();
    }
  });
}

test("zapier code step (code-by-zapier.js) routes against the live router over the HTTP API", { skip: !live && "no TOOLROUTER_API_KEY", timeout: 60_000 }, async () => {
  const { readFileSync } = await import("node:fs");
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction("inputData", "fetch", readFileSync(join(ROOT, "integrations/zapier/code-by-zapier.js"), "utf8").replace('"https://toolrouter.tinyhumans.ai/api"', JSON.stringify(process.env.TOOLROUTER_URL)));
  const out = await run(
    {
      apiKey: process.env.TOOLROUTER_API_KEY,
      task: "email bob@acme.com that the deck is ready",
      toolsJson: JSON.stringify([
        { name: "gmail_send", description: "Send an email", kind: "write", parameters: { type: "object", properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } }, required: ["to", "subject", "body"] } },
        { name: "gmail_search", description: "Search the mailbox", kind: "read", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
      ]),
    },
    fetch,
  );
  assert.equal(out.decision, "call");
  assert.equal(out.tool, "gmail_send");
  assert.equal(JSON.parse(out.argsJson).to, "bob@acme.com");
  assert.match(out.savings_line, /^ToolRouter saved ~\d+ tokens \(\d+(\.\d)?%, /);
});
