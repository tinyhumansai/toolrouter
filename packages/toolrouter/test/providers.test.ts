import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { probe, toGateway } from "../src/claude.js";
import { connectServer } from "../src/mcp/catalog.js";
import { needsPresetClient, resolveOAuth } from "../src/mcp/providers.js";

const GMAIL = "https://gmailmcp.googleapis.com/mcp/v1";
const ENV = { TOOLROUTER_GOOGLE_CLIENT_ID: "id-1", TOOLROUTER_GOOGLE_CLIENT_SECRET: "shh" };
const withClient = () => Object.entries(ENV).forEach(([k, v]) => vi.stubEnv(k, v));
const noClient = () => Object.keys(ENV).forEach((k) => vi.stubEnv(k, ""));
afterEach(() => vi.unstubAllEnvs());

describe("built-in OAuth clients", () => {
  it("signs in to Google with its client, offline, for that server's permissions only", () => {
    const p = resolveOAuth({ url: GMAIL, oauth: true }, ENV)!;
    expect(p).toMatchObject({ clientId: "id-1", clientSecret: "shh" });
    expect(p.authParams).toMatchObject({ access_type: "offline", prompt: "consent" });
    expect(p.authParams!.scope).toContain("gmail.readonly");
    expect(p.authParams!.scope).not.toContain("drive");
  });

  it("lets the config's client and permissions win", () => {
    const p = resolveOAuth({ url: GMAIL, oauth: { clientId: "mine", authParams: { scope: "only-this" } } }, ENV)!;
    expect(p.clientId).toBe("mine");
    expect(p.clientSecret).toBeUndefined();
    expect(p.authParams).toEqual({ access_type: "offline", prompt: "consent", scope: "only-this" });
  });

  it("says what to set when there is no client", () => {
    expect(() => resolveOAuth({ url: GMAIL, oauth: true }, {})).toThrow(/TOOLROUTER_GOOGLE_CLIENT_ID/);
  });

  it("leaves other servers to register their own, and never matches a look-alike", () => {
    expect(resolveOAuth({ url: "https://mcp.linear.app/mcp", oauth: true }, ENV)).toBeUndefined();
    expect(resolveOAuth({ url: GMAIL }, ENV)).toBeUndefined();
    for (const u of ["https://gmailmcp.googleapis.com.evil.example/mcp", "http://gmailmcp.googleapis.com/mcp/v1", "nonsense"]) {
      expect(needsPresetClient(u)).toBe(false);
    }
  });

  it("keeps a server that is not signed in out of the catalog, with the command to run", async () => {
    withClient();
    vi.stubEnv("TOOLROUTER_AUTH_DIR", mkdtempSync(join(tmpdir(), "tr-auth-")));
    await expect(connectServer("gmail", { url: GMAIL, oauth: true })).rejects.toThrow(/toolrouter-mcp login gmail/);
  });
});

describe("takeover of a server that looks open but needs a sign-in", () => {
  const entry = { type: "http", url: GMAIL };
  const item = () => ({ name: "gmail", scope: "user" as const, entry, ...toGateway("gmail", entry) });
  const open = async () => "open" as const;

  it("moves it only with --with-oauth, marked for login", async () => {
    withClient();
    const [stays] = await probe([item()], { prober: open });
    expect(stays!.gateway).toBeUndefined();
    expect(stays!.skip).toMatch(/--with-oauth/);
    const [moves] = await probe([item()], { prober: open, withOAuth: true });
    expect(moves).toMatchObject({ gateway: { url: GMAIL, oauth: true }, needsLogin: true });
    expect(moves!.skip).toBeUndefined();
  });

  it("also when it is named in --include", () => {
    withClient();
    expect(toGateway("gmail", entry, ["gmail"])).toEqual({ gateway: { url: GMAIL, oauth: true }, needsLogin: true });
  });

  it("leaves it in Claude Code when there is no client to sign in with", async () => {
    noClient();
    const [i] = await probe([item()], { prober: open, withOAuth: true });
    expect(i!.gateway).toBeUndefined();
    expect(i!.skip).toMatch(/TOOLROUTER_GOOGLE_CLIENT_ID/);
    expect(toGateway("gmail", entry, ["gmail"]).gateway).toBeUndefined();
  });
});
