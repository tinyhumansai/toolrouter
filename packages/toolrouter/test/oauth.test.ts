import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { authFile, FileOAuthProvider } from "../src/mcp/oauth.js";

const dir = () => mkdtempSync(join(tmpdir(), "tr-oauth-"));

describe("preset OAuth client", () => {
  const preset = { clientId: "id-1", clientSecret: "shh", authParams: { access_type: "offline", scope: "a b" } };

  it("is used instead of registering one, and its secret is not written to disk", () => {
    const d = dir();
    const p = new FileOAuthProvider("gmail", undefined, d, preset);
    expect(p.clientInformation()).toEqual({ client_id: "id-1", client_secret: "shh" });
    expect(p.clientMetadata.token_endpoint_auth_method).toBe("client_secret_post");
    p.saveClientInformation({ client_id: "id-1", client_secret: "shh" });
    p.saveTokens({ access_token: "t", token_type: "Bearer" });
    expect(readFileSync(authFile("gmail", d), "utf8")).not.toContain("shh");
  });

  it("sets its parameters on the sign-in URL", async () => {
    let seen: URL | undefined;
    const p = new FileOAuthProvider("gmail", (u) => void (seen = u), dir(), preset);
    await p.redirectToAuthorization(new URL("https://accounts.example/auth?scope=x&state=1"));
    expect(seen?.searchParams.get("scope")).toBe("a b");
    expect(seen?.searchParams.get("access_type")).toBe("offline");
    expect(seen?.searchParams.get("state")).toBe("1");
  });

  it("refuses an empty client id", () => {
    expect(() => new FileOAuthProvider("gmail", undefined, dir(), { clientId: "" })).toThrow(/clientId is empty/);
  });

  it("without one, keeps the registered client", () => {
    const p = new FileOAuthProvider("linear", undefined, dir());
    expect(p.clientInformation()).toBeUndefined();
    p.saveClientInformation({ client_id: "dyn" });
    expect(p.clientInformation()).toEqual({ client_id: "dyn" });
  });
});
