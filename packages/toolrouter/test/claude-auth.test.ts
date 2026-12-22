import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findLogin, keychainService, type LoginFinder } from "../src/claude-auth.js";
import { describePlan, plan, probe, takeover } from "../src/claude.js";
import { FileOAuthProvider } from "../src/mcp/oauth.js";
import { serverOAuth } from "../src/mcp/providers.js";

const URL_ = "https://mcp.example/mcp";
const NOW = 1_000_000_000_000;
const entry = { serverName: "ex", serverUrl: URL_, accessToken: "acc", refreshToken: "ref", clientId: "cid", redirectUri: "http://localhost:5/callback", expiresAt: NOW + 60_000 };
const creds = (e: object) => ({ mcpOAuth: { "ex|abc": { ...entry, ...e } } });

describe("Claude Code's saved sign-ins", () => {
  it("reads one by name and exact URL", () => {
    const l = findLogin(creds({}), "ex", URL_, NOW)!;
    expect(l.client).toEqual({ client_id: "cid", redirect_uris: ["http://localhost:5/callback"] });
    expect(l.tokens).toEqual({ access_token: "acc", refresh_token: "ref", token_type: "Bearer", expires_in: 60 });
    expect(findLogin(creds({}), "ex", "https://evil.example/mcp", NOW)).toBeUndefined();
    expect(findLogin(creds({}), "other", URL_, NOW)).toBeUndefined();
  });

  it("takes an expired one only if it can be refreshed, and nothing from a format it does not know", () => {
    expect(findLogin(creds({ expiresAt: NOW - 1 }), "ex", URL_, NOW)?.tokens.expires_in).toBe(0);
    expect(findLogin(creds({ expiresAt: NOW - 1, refreshToken: undefined }), "ex", URL_, NOW)).toBeUndefined();
    for (const c of [undefined, {}, { mcpOAuth: { x: null } }, creds({ accessToken: 5 }), creds({ clientId: "" })]) expect(findLogin(c, "ex", URL_, NOW)).toBeUndefined();
  });

  it("names the keychain entry as Claude Code does", () => {
    expect(keychainService({})).toBe("Claude Code-credentials");
    expect(keychainService({ CLAUDE_CONFIG_DIR: "/x" })).toMatch(/^Claude Code-credentials-[0-9a-f]{8}$/);
  });
});

describe("takeover with a saved sign-in", () => {
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), "tr-logins-"));
    const paths = { claudeJson: join(dir, "claude.json"), gatewayConfig: join(dir, "config.json"), backup: join(dir, "takeover.json") };
    writeFileSync(paths.claudeJson, JSON.stringify({ mcpServers: { ex: { type: "http", url: URL_ } } }));
    return { dir, paths, auth: join(dir, "auth"), items: plan({ paths, project: dir }) };
  }
  const logins: LoginFinder = (n, u) => findLogin(creds({}), n, u, NOW);
  const prober = async () => "oauth" as const;

  it("moves it before Claude Code's copy is deleted, privately, with no sign-in left to do", async () => {
    const { paths, auth, items } = setup();
    const planned = await probe(items, { prober, logins });
    expect(planned[0]).toMatchObject({ gateway: { url: URL_, oauth: true }, movesLogin: true });
    expect(planned[0]!.needsLogin).toBeUndefined();
    expect(describePlan(planned)).toContain("with Claude Code's sign-in");
    const file = join(auth, "ex.json");
    await takeover(planned, paths, async () => expect(existsSync(file)).toBe(true), logins, auth);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(new FileOAuthProvider("ex", undefined, auth).tokens()?.access_token).toBe("acc");
    // Neither the config, the backup nor the plan holds a token.
    expect(readFileSync(paths.gatewayConfig, "utf8") + readFileSync(paths.backup, "utf8") + JSON.stringify(planned)).not.toMatch(/"acc"|"ref"/);
  });

  it("asks for a sign-in when it is gone by the time of the move", async () => {
    const { paths, auth, items } = setup();
    const planned = await probe(items, { prober, logins });
    await takeover(planned, paths, async () => {}, () => undefined, auth);
    expect(planned[0]!.needsLogin).toBe(true);
    expect(existsSync(join(auth, "ex.json"))).toBe(false);
  });

  it("moves a Google sign-in made with the user's own client, and keeps using that client", async () => {
    const gmail = "https://gmailmcp.googleapis.com/mcp/v1";
    const { dir, paths, auth } = setup();
    writeFileSync(paths.claudeJson, JSON.stringify({ mcpServers: { gmail: { type: "http", url: gmail, oauth: { clientId: "mine" } } } }));
    const google: LoginFinder = (n, u) => findLogin(creds({ serverName: "gmail", serverUrl: gmail, clientId: "mine", clientSecret: "shh" }), n, u, NOW);
    const planned = await probe(plan({ paths, project: dir }), { prober: async () => "open", logins: google });
    expect(planned[0]).toMatchObject({ gateway: { url: gmail, oauth: true }, movesLogin: true });
    await takeover(planned, paths, async () => {}, google, auth);
    const cfg = JSON.parse(readFileSync(paths.gatewayConfig, "utf8")).mcpServers.gmail;
    // No TOOLROUTER_GOOGLE_CLIENT_ID anywhere, and one that is set does not replace the client the tokens belong to.
    for (const env of [{}, { TOOLROUTER_GOOGLE_CLIENT_ID: "other" }]) {
      const p = new FileOAuthProvider("gmail", undefined, auth, serverOAuth("gmail", cfg, env, auth));
      expect(p.clientInformation()).toEqual({ client_id: "mine", client_secret: "shh" });
      expect(p.tokens()?.refresh_token).toBe("ref");
    }
    expect(readFileSync(paths.gatewayConfig, "utf8") + readFileSync(paths.backup, "utf8")).not.toContain("shh");
  });

  it("leaves the server alone without one", async () => {
    const planned = await probe(setup().items, { prober, logins: () => undefined });
    expect(planned[0]!.gateway).toBeUndefined();
  });

  it("refreshes with the moved client, but a new sign-in does not reuse its redirect", async () => {
    const { paths, auth, items } = setup();
    await takeover(await probe(items, { prober, logins }), paths, async () => {}, logins, auth);
    expect(new FileOAuthProvider("ex", undefined, auth).clientInformation()?.client_id).toBe("cid");
    expect(new FileOAuthProvider("ex", () => {}, auth).clientInformation()).toBeUndefined();
  });
});
