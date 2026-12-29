// Offline config validation, no network: node --test integrations/_test/
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { APPS, parseContinueYaml, parseToml, read, readJson, ROOT } from "./apps.mjs";

const GATEWAY_ARGS = ["--prefix=/", "-y", "-p", "@tinyhumansai/toolrouter@^0.8.0", "toolrouter-mcp"];

for (const [id, app] of Object.entries(APPS)) {
  test(`${id}: ${app.file} launches the gateway`, () => {
    assert.ok(existsSync(join(ROOT, app.file)), "config file exists");
    const s = app.server(app.parse());
    assert.equal(s.command, "npx");
    assert.deepEqual(s.args, GATEWAY_ARGS);
    const client = app.id ?? id;
    assert.equal(s.env.TOOLROUTER_CLIENT, client);
    assert.match(client, /^[a-z0-9-]{1,32}$/, "client name charset (savings.md)");
    const key = s.env.TOOLROUTER_API_KEY;
    assert.ok(key, "an API key entry");
    assert.ok(!/^trk_(?!REPLACE_ME)/.test(key), "no real key committed");
    if (app.literalKey) assert.equal(key, "trk_REPLACE_ME");
    else assert.match(key, /\$|\{/, "key comes from the environment or a prompt, not a literal");
  });
  if (app.rules)
    test(`${id}: rules file tells the model to use route_task`, () => {
      const t = read(app.rules);
      for (const w of ["route_task", "call_tool", "find_tools", "savings", "ToolRouter saved"]) assert.ok(t.includes(w), w);
    });
}

test("cursor: rule is always applied, mcp.json uses ${env:}", () => {
  assert.match(read("integrations/cursor/.cursor/rules/toolrouter.mdc"), /^---\n[\s\S]*alwaysApply: true[\s\S]*---/);
  assert.match(read("integrations/cursor/.cursor/mcp.json"), /\$\{env:TOOLROUTER_API_KEY\}/);
});

test("vscode: editor-managed file uses `servers` + a declared promptString input; portable file uses `mcpServers`", () => {
  const c = readJson("integrations/vscode/.vscode/mcp.json");
  assert.equal(c.mcpServers, undefined);
  assert.equal(c.servers.toolrouter.type, "stdio");
  const input = c.inputs.find((i) => i.id === "toolrouter-api-key");
  assert.equal(input.type, "promptString");
  assert.equal(input.password, true);
  assert.equal(readJson("integrations/vscode/.mcp.json").mcpServers.toolrouter.type, "stdio");
});

test("codex: [mcp_servers.toolrouter] with env_vars forwarding and timeouts", () => {
  const t = parseToml(read("integrations/codex/config.toml")).mcp_servers.toolrouter;
  assert.deepEqual(t.env_vars, ["TOOLROUTER_API_KEY"]);
  assert.ok(t.startup_timeout_sec >= 30);
  assert.equal(t.env.TOOLROUTER_CLIENT, "codex");
});

test("gemini-cli: extension manifest", () => {
  const m = readJson("plugins/gemini-cli/gemini-extension.json");
  assert.equal(m.name, "toolrouter"); // lowercase, matches the directory's extension name
  assert.match(m.name, /^[a-z0-9-]+$/);
  assert.equal(m.contextFileName, "GEMINI.md");
  assert.ok(existsSync(join(ROOT, "plugins/gemini-cli", m.contextFileName)));
  assert.ok(!("trust" in m.mcpServers.toolrouter), "trust is not supported in extensions");
  assert.ok(existsSync(join(ROOT, "plugins/gemini-cli/commands/toolrouter/savings.toml")));
  assert.match(read("plugins/gemini-cli/commands/toolrouter/savings.toml"), /^description = ".+"\nprompt = """/);
});

test("windsurf: rule trigger frontmatter", () => assert.match(read("integrations/windsurf/.windsurf/rules/toolrouter.md"), /^---\ntrigger: always_on\n/));

test("cline: write-capable call_tool is not auto-approved", () => {
  const s = readJson("integrations/cline/cline_mcp_settings.json").mcpServers.toolrouter;
  assert.equal(s.disabled, false);
  assert.ok(!s.autoApprove.includes("call_tool"));
});

test("continue: yaml header and rule frontmatter", () => {
  const y = parseContinueYaml(read("integrations/continue/.continue/mcpServers/toolrouter.yaml"));
  assert.equal(y.schema, "v1");
  assert.ok(y.name && y.version);
  assert.equal(y.mcpServers[0].type, "stdio");
  assert.match(read("integrations/continue/.continue/rules/toolrouter.md"), /^---\nname: ToolRouter\nalwaysApply: true\n---/);
});

test("claude-code plugin: manifest, marketplace, .mcp.json, hooks, commands", () => {
  const p = readJson("plugins/claude-code/.claude-plugin/plugin.json");
  assert.equal(p.name, "toolrouter");
  const mk = readJson(".claude-plugin/marketplace.json");
  assert.ok(mk.plugins.some((x) => x.name === "toolrouter" && existsSync(join(ROOT, x.source, ".claude-plugin/plugin.json"))));
  const s = readJson("plugins/claude-code/.mcp.json").mcpServers.toolrouter;
  assert.equal(s.env.TOOLROUTER_CLIENT, "claude-code");
  assert.ok(s.args.includes("toolrouter-mcp"));
  for (const f of ["savings", "setup", "takeover", "restore"]) assert.ok(existsSync(join(ROOT, `plugins/claude-code/commands/${f}.md`)), f);
  assert.ok(existsSync(join(ROOT, "plugins/claude-code/skills/toolrouter/SKILL.md")));
});

test("openclaw: config and skill", () => {
  const skill = read("integrations/openclaw/skills/toolrouter/SKILL.md");
  assert.match(skill, /^---\nname: toolrouter\ndescription: .+\n---/);
  assert.ok(existsSync(join(ROOT, "integrations/openclaw/openclaw.config.json")));
  const c = readJson("integrations/openclaw/openclaw.config.json");
  assert.equal(c.mcp.servers.toolrouter.command, "npx");
  // Hidden behind OpenClaw's tool search, route_task loses to built-in tools.
  assert.deepEqual(c.tools.toolSearch.exclude, [{ source: "mcp", name: "toolrouter__*" }]);
});

test("n8n: workflow JSON is importable (nodes + connections) and calls the HTTP API", () => {
  const w = readJson("integrations/n8n/toolrouter-route-task.workflow.json");
  assert.ok(Array.isArray(w.nodes) && w.nodes.length >= 4);
  const names = new Set(w.nodes.map((n) => n.name));
  assert.equal(names.size, w.nodes.length, "unique node names");
  for (const [from, c] of Object.entries(w.connections)) {
    assert.ok(names.has(from));
    for (const branch of c.main) for (const t of branch) assert.ok(names.has(t.node), `connection to ${t.node}`);
  }
  assert.ok(w.nodes.every((n) => n.type && n.typeVersion && n.position?.length === 2 && n.parameters));
  assert.match(JSON.stringify(w), /\/sessions/);
});

test("gemini-cli: settings.json example matches the extension's server", () => {
  const a = readJson("plugins/gemini-cli/settings.example.json").mcpServers.toolrouter;
  const b = readJson("plugins/gemini-cli/gemini-extension.json").mcpServers.toolrouter;
  assert.deepEqual(a, b);
});

test("zapier: code step is plain async JS using fetch and the sessions/route API", () => {
  const src = read("integrations/zapier/code-by-zapier.js");
  assert.match(src, /\/sessions/);
  assert.match(src, /inputData\./);
  assert.doesNotMatch(src, /trk_[A-Za-z0-9]/);
});
