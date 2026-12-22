// The whole `login` flow against a local server that, like Google's Gmail MCP, lists tools without a token.
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  process.env.TOOLROUTER_OAUTH_PORT = "18977";
  return { signInUrl: undefined as URL | undefined };
});
// The "browser": follows the sign-in URL back to the loopback callback.
vi.mock("node:child_process", () => ({
  execFile: (_cmd: string, [url]: string[]) => {
    env.signInUrl = new URL(url!);
    setTimeout(() => void fetch(`${env.signInUrl!.searchParams.get("redirect_uri")}?code=the-code`), 50);
  },
}));

const { authFile, login } = await import("../src/mcp/oauth.js");

let server: Server;
let base: string;
let tokenRequest: URLSearchParams | undefined;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const send = (status: number, json?: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(json ? JSON.stringify(json) : "");
    const path = req.url!.split("?")[0]!;
    if (path.startsWith("/.well-known/oauth-protected-resource")) return send(200, { resource: `${base}/mcp`, authorization_servers: [base] });
    if (path.startsWith("/.well-known/")) {
      return send(200, { issuer: base, authorization_endpoint: `${base}/auth`, token_endpoint: `${base}/token`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] });
    }
    if (path === "/token") {
      tokenRequest = new URLSearchParams(body);
      return send(200, { access_token: "at", refresh_token: "rt", token_type: "Bearer" });
    }
    if (path !== "/mcp" || req.method !== "POST") return send(405);
    const m = JSON.parse(body) as { id?: number; method: string; params?: { protocolVersion?: string } };
    if (m.id === undefined) return send(202);
    const result =
      m.method === "initialize"
        ? { protocolVersion: m.params!.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "0" } }
        : { tools: [{ name: "search_threads", inputSchema: { type: "object" } }] };
    return send(200, { jsonrpc: "2.0", id: m.id, result });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());

describe("login with a preset client", () => {
  it("signs in even though the server never answers 401", async () => {
    process.env.TOOLROUTER_AUTH_DIR = mkdtempSync(join(tmpdir(), "tr-login-"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const tools = await login("gmail", `${base}/mcp`, "http", { clientId: "id-1", clientSecret: "shh", authParams: { access_type: "offline" } });
    expect(tools).toEqual(["search_threads"]);
    expect(env.signInUrl?.searchParams.get("client_id")).toBe("id-1");
    expect(env.signInUrl?.searchParams.get("access_type")).toBe("offline");
    expect(tokenRequest?.get("code")).toBe("the-code");
    const saved = readFileSync(authFile("gmail"), "utf8");
    expect(saved).toContain('"refresh_token": "rt"');
    expect(saved).not.toContain("shh");
  });
});
