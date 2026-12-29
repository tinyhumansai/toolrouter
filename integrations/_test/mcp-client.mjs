// Minimal MCP stdio client (newline-delimited JSON-RPC), no dependencies.
import { spawn } from "node:child_process";

export function startMcp(command, args, env, { cwd } = {}) {
  const child = spawn(command, args, { env, cwd, stdio: ["pipe", "pipe", "pipe"] });
  let id = 0, buf = "", stderr = "";
  const pending = new Map();
  child.stderr.on("data", (d) => (stderr += d));
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      try { const m = JSON.parse(line); pending.get(m.id)?.(m); } catch {}
    }
  });
  // A server that never starts fails now, with its own error, instead of after the timeout.
  child.on("exit", (code) => {
    for (const settle of pending.values()) settle({ error: { message: `server exited (${code}): ${stderr.slice(0, 500)}` } });
  });
  const request = (method, params, timeoutMs = 60_000) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      const t = setTimeout(() => reject(new Error(`${method} timed out; stderr: ${stderr.slice(-500)}`)), timeoutMs);
      pending.set(n, (m) => { clearTimeout(t); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n");
    });
  return {
    async initialize() {
      const r = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "integration-smoke", version: "0" } });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      return r;
    },
    listTools: () => request("tools/list", {}),
    callTool: (name, args) => request("tools/call", { name, arguments: args }, 120_000),
    stderr: () => stderr,
    close: () => { child.kill(); },
  };
}
