/**
 * OAuth for remote MCP servers that the gateway runs (`"oauth": true` in its
 * config): an `OAuthClientProvider` for the MCP SDK that keeps the dynamically
 * registered client, the tokens and the PKCE verifier in one private JSON file
 * per server (`~/.config/toolrouter/auth/<server>.json`, mode 600).
 *
 * `toolrouter-mcp login <server>` runs the browser sign-in once (interactive
 * provider + a loopback callback). After that the gateway connects with a
 * non-interactive provider: the SDK sends the stored access token and refreshes
 * it; with nothing usable it fails with a hint to log in, never opening a browser.
 *
 * Servers without dynamic client registration (Google's, for one) need a client
 * you create yourself: `"oauth": { "clientId": "…", "clientSecret": "…" }`.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

/** Fixed loopback callback, registered with the server at dynamic client registration. */
export const OAUTH_CALLBACK_PORT = Number(process.env.TOOLROUTER_OAUTH_PORT || 8977);
export const OAUTH_REDIRECT = `http://127.0.0.1:${OAUTH_CALLBACK_PORT}/callback`;

/** A client registered by hand, for a server that cannot register one itself. */
export interface OAuthPreset {
  clientId: string;
  clientSecret?: string;
  /** Set on the sign-in URL, over what is there: `scope`, or Google's `access_type=offline` for a refresh token. */
  authParams?: Record<string, string>;
}

interface Stored {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  verifier?: string;
}

/** A sign-in made elsewhere (Claude Code's), as `importLogin` takes it. */
export interface StoredLogin {
  client: { client_id: string; client_secret?: string; redirect_uris: string[] };
  tokens: OAuthTokens;
  /** Claude Code's own record of it, without the tokens, for `restore`. */
  claude?: { key: string; entry: Record<string, unknown> };
}

/** A server's saved sign-in, and when it was saved. */
export function readLogin(server: string, dir?: string): (StoredLogin & { savedAt: number }) | undefined {
  const file = authFile(server, dir);
  if (!existsSync(file)) return undefined;
  try {
    return { ...(JSON.parse(readFileSync(file, "utf8")) as StoredLogin), savedAt: statSync(file).mtimeMs };
  } catch {
    return undefined;
  }
}

/** Delete a server's saved sign-in. */
export function forgetLogin(server: string, dir?: string): void {
  rmSync(authFile(server, dir), { force: true });
}

/** Save a sign-in for a server, as if `login` had made it. */
export function importLogin(server: string, login: StoredLogin, dir?: string): void {
  const file = authFile(server, dir);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(login, null, 2), { mode: 0o600 });
}

/** The client saved with a server's sign-in, if any. */
export function storedClient(server: string, dir?: string): { clientId: string; clientSecret?: string } | undefined {
  const file = authFile(server, dir);
  const c = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Stored).client : undefined;
  return c ? { clientId: c.client_id, ...(c.client_secret ? { clientSecret: c.client_secret } : {}) } : undefined;
}

export function authDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.TOOLROUTER_AUTH_DIR || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "toolrouter", "auth");
}

export function authFile(server: string, dir = authDir()): string {
  return join(dir, `${server.replace(/[^\w.-]/g, "_")}.json`);
}

export class FileOAuthProvider implements OAuthClientProvider {
  private readonly file: string;

  /** @param onAuthorize called with the sign-in URL; omit it (the gateway) to fail with a hint instead. */
  constructor(
    readonly server: string,
    private readonly onAuthorize?: (url: URL) => void | Promise<void>,
    dir?: string,
    private readonly preset?: OAuthPreset,
  ) {
    // An unset ${VAR} expands to "": say so here, not as an error page from the sign-in server.
    if (preset && !preset.clientId) throw new Error(`"${server}": oauth.clientId is empty (is its environment variable set?)`);
    this.file = authFile(server, dir);
  }

  private read(): Stored {
    return existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as Stored) : {};
  }

  private write(s: Stored): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileSync(this.file, JSON.stringify(s, null, 2), { mode: 0o600 });
  }

  get redirectUrl(): string {
    return OAUTH_REDIRECT;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "toolrouter",
      redirect_uris: [OAUTH_REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: this.preset?.clientSecret ? "client_secret_post" : "none",
    };
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    const p = this.preset;
    // A preset client is read from the config every time, so its secret is never copied into the auth file.
    if (p) return { client_id: p.clientId, ...(p.clientSecret ? { client_secret: p.clientSecret } : {}) };
    const c = this.read().client;
    // An imported client can refresh, but its redirect is another app's: a new sign-in registers its own.
    const redirects = c && "redirect_uris" in c ? c.redirect_uris : undefined;
    return this.onAuthorize && redirects && !redirects.includes(OAUTH_REDIRECT) ? undefined : c;
  }
  saveClientInformation(client: OAuthClientInformationMixed): void {
    if (this.preset) return;
    this.write({ ...this.read(), client });
  }
  tokens(): OAuthTokens | undefined {
    return this.read().tokens;
  }
  saveTokens(tokens: OAuthTokens): void {
    this.write({ ...this.read(), tokens });
  }
  async redirectToAuthorization(url: URL): Promise<void> {
    if (!this.onAuthorize) throw new Error(`not signed in to "${this.server}": run \`toolrouter-mcp login ${this.server}\``);
    for (const [k, v] of Object.entries(this.preset?.authParams ?? {})) url.searchParams.set(k, v);
    await this.onAuthorize(url);
  }
  saveCodeVerifier(verifier: string): void {
    this.write({ ...this.read(), verifier });
  }
  codeVerifier(): string {
    const v = this.read().verifier;
    if (!v) throw new Error("no PKCE code verifier saved");
    return v;
  }
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    const s = this.read();
    if (scope === "all" || scope === "client") delete s.client;
    if (scope === "all" || scope === "tokens") delete s.tokens;
    if (scope === "all" || scope === "verifier") delete s.verifier;
    this.write(s);
  }
}

/** Resolves with the authorization code from the loopback redirect (5 minutes at most). */
function waitForCode(): Promise<string> {
  return new Promise((ok, fail) => {
    const srv = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname !== "/callback") return void res.writeHead(404).end();
      const code = u.searchParams.get("code");
      const err = u.searchParams.get("error");
      res.writeHead(200, { "content-type": "text/html" }).end(code ? "<p>Signed in. You can close this tab.</p>" : "<p>Sign-in failed.</p>");
      srv.close();
      clearTimeout(timer);
      code ? ok(code) : fail(new Error(`authorization failed: ${err ?? "no code"}`));
    });
    const timer = setTimeout(() => {
      srv.close();
      fail(new Error("sign-in timed out after 5 minutes"));
    }, 300_000);
    srv.listen(OAUTH_CALLBACK_PORT, "127.0.0.1");
  });
}

/** Browser sign-in for one server; returns its tool names. Prints the URL (and tries to open it). */
export async function login(server: string, url: string, type?: "http" | "sse", preset?: OAuthPreset): Promise<string[]> {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { UnauthorizedError } = await import("@modelcontextprotocol/sdk/client/auth.js");
  const provider = new FileOAuthProvider(server, (authUrl) => {
    console.log(`Sign in to ${server}:\n  ${authUrl}\n`);
    const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
    execFile(opener, [authUrl.toString()], () => {});
  }, undefined, preset);
  const transport = async () => {
    if (type === "sse") {
      const { SSEClientTransport } = await import("@modelcontextprotocol/sdk/client/sse.js");
      return new SSEClientTransport(new URL(url), { authProvider: provider });
    }
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
    return new StreamableHTTPClientTransport(new URL(url), { authProvider: provider });
  };
  // Waiting for a 401 to start the sign-in is not enough for every server: Google's lists its
  // tools without one, so a preset client signs in first.
  if (preset) {
    const { auth } = await import("@modelcontextprotocol/sdk/client/auth.js");
    if ((await auth(provider, { serverUrl: url })) === "REDIRECT") {
      await auth(provider, { serverUrl: url, authorizationCode: await waitForCode() });
    }
  }
  let client = new Client({ name: "toolrouter-login", version: "0" });
  const t = await transport();
  try {
    await client.connect(t);
  } catch (err) {
    if (!(err instanceof UnauthorizedError)) throw err;
    await t.finishAuth(await waitForCode());
    client = new Client({ name: "toolrouter-login", version: "0" });
    await client.connect(await transport());
  }
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((x) => x.name);
}
