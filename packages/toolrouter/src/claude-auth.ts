/**
 * The MCP sign-ins Claude Code has saved on this machine, so `takeover` can move them along with the servers.
 *
 * Claude Code keeps them in the macOS keychain, or in `.credentials.json` in its config folder elsewhere. Its
 * `mcp remove` deletes its copy without revoking it, so after a takeover only the gateway holds the sign-in:
 * the two never race to refresh one token. This format is Claude Code's own and may change; anything
 * unexpected reads as "no sign-in", and the user signs in with `toolrouter-mcp login` as before.
 *
 * Only `takeover` reads these, tokens stay on this machine, and nothing here ever prints one.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import type { StoredLogin } from "./mcp/oauth.js";

/** Finds the saved sign-in of a server, by name and exact URL. */
export type LoginFinder = (name: string, url: string) => StoredLogin | undefined;

/** The keychain entry's name: a config folder of its own gets a suffix. */
export function keychainService(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.CLAUDE_CONFIG_DIR;
  return "Claude Code-credentials" + (dir ? `-${createHash("sha256").update(dir.normalize("NFC")).digest("hex").slice(0, 8)}` : "");
}

function readCredentials(env: NodeJS.ProcessEnv): unknown {
  if (process.platform === "darwin") {
    try {
      const args = ["find-generic-password", "-a", env.USER || userInfo().username, "-s", keychainService(env), "-w"];
      return JSON.parse(execFileSync("security", args, { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] }));
    } catch {
      // Not in the keychain: Claude Code falls back to the file too.
    }
  }
  const file = join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), ".credentials.json");
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  } catch {
    return undefined;
  }
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** Pick a server's sign-in out of Claude Code's credentials. */
export function findLogin(credentials: unknown, name: string, url: string, now = Date.now()): StoredLogin | undefined {
  const all = (credentials as { mcpOAuth?: Record<string, Record<string, unknown>> } | undefined)?.mcpOAuth;
  // The exact URL, so a token only ever goes to the server that issued it.
  const e = Object.values(all ?? {}).find((x) => x?.serverName === name && x.serverUrl === url);
  const access = str(e?.accessToken);
  const clientId = str(e?.clientId);
  if (!e || !access || !clientId) return undefined;
  const refresh = str(e.refreshToken);
  const left = typeof e.expiresAt === "number" ? Math.floor((e.expiresAt - now) / 1000) : undefined;
  if (!refresh && left !== undefined && left <= 0) return undefined;
  const secret = str(e.clientSecret);
  const redirect = str(e.redirectUri);
  const scope = str(e.scope);
  // Which sign-in server issued them: the MCP SDK checks it before it uses either.
  const issuer = str(e.issuer) ? { issuer: str(e.issuer) } : {};
  return {
    client: { client_id: clientId, ...(secret ? { client_secret: secret } : {}), redirect_uris: redirect ? [redirect] : [], ...issuer },
    tokens: {
      access_token: access,
      token_type: "Bearer",
      ...(refresh ? { refresh_token: refresh } : {}),
      ...(left !== undefined ? { expires_in: Math.max(0, left) } : {}),
      ...(scope ? { scope } : {}),
      ...issuer,
    },
  };
}

/** Looks in Claude Code's store, fresh each time: it may refresh a token between the plan and the move. */
export function claudeLogins(env: NodeJS.ProcessEnv = process.env): LoginFinder {
  return (name, url) => findLogin(readCredentials(env), name, url);
}
