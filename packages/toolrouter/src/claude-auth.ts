/**
 * The MCP sign-ins Claude Code has saved on this machine, so `takeover` can move them along with the servers,
 * and `restore` can put them back.
 *
 * Claude Code keeps them in the macOS keychain, or in `.credentials.json` in its config folder elsewhere. Its
 * `mcp remove` deletes its copy without revoking it, so after a takeover only the gateway holds the sign-in:
 * the two never race to refresh one token. This format is Claude Code's own and may change; anything
 * unexpected reads as "no sign-in", and the user signs in with `toolrouter-mcp login` as before.
 *
 * Only `takeover` and `restore` touch these, tokens stay on this machine, and nothing here ever prints one.
 *
 * All of Claude Code's sign-ins, its own account's included, share one entry. So putting one back changes only
 * that server's part, writes nothing when the entry does not look as expected, and checks what was written.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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

/** Where Claude Code keeps its credentials: the text as it is, and a way to replace it. */
export interface CredentialStore {
  read(): string | undefined;
  /** Throws, having changed nothing, when it cannot. */
  write(text: string): void;
}

const account = (env: NodeJS.ProcessEnv) => env.USER || userInfo().username;

function keychain(env: NodeJS.ProcessEnv): CredentialStore {
  return {
    read() {
      try {
        const args = ["find-generic-password", "-a", account(env), "-s", keychainService(env), "-w"];
        return execFileSync("security", args, { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] }).replace(/\n$/, "");
      } catch {
        return undefined;
      }
    },
    write(text) {
      // On stdin, so that no secret shows in the process list. `security` reads lines of up to 4096 bytes there.
      const quote = (s: string) => `"${s.replace(/[\\"]/g, "\\$&")}"`;
      const ascii = text.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
      const line = `add-generic-password -U -a ${quote(account(env))} -s ${quote(keychainService(env))} -w ${quote(ascii)}\n`;
      if (line.length > 4000) throw new Error("the keychain entry is too large to change safely");
      execFileSync("security", ["-i"], { input: line, timeout: 30_000, stdio: ["pipe", "ignore", "ignore"] });
    },
  };
}

function credentialsFile(env: NodeJS.ProcessEnv): CredentialStore {
  const file = join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), ".credentials.json");
  return {
    read: () => (existsSync(file) ? readFileSync(file, "utf8") : undefined),
    write(text) {
      const tmp = `${file}.toolrouter-${process.pid}`;
      writeFileSync(tmp, text, { mode: 0o600 });
      renameSync(tmp, file);
    },
  };
}

/** The keychain on macOS when it has the entry (Claude Code falls back to the file too), else the file. */
export function credentialStore(env: NodeJS.ProcessEnv = process.env): CredentialStore {
  if (process.platform === "darwin") {
    const k = keychain(env);
    if (k.read() !== undefined) return k;
  }
  return credentialsFile(env);
}

type Section = Record<string, Record<string, unknown>>;
type Credentials = Record<string, unknown> & { mcpOAuth?: Section; mcpOAuthClientConfig?: Section };

function parse(text: string | undefined): Credentials | undefined {
  try {
    const v = text ? JSON.parse(text) : undefined;
    return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Fields that go stale once the gateway refreshes; `returnLogin` writes them anew. */
const TOKEN_FIELDS = ["accessToken", "refreshToken", "expiresAt", "receivedAt"];

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** Pick a server's sign-in out of Claude Code's credentials. */
export function findLogin(credentials: unknown, name: string, url: string, now = Date.now()): StoredLogin | undefined {
  const all = (credentials as { mcpOAuth?: Record<string, Record<string, unknown>> } | undefined)?.mcpOAuth;
  // The exact URL, so a token only ever goes to the server that issued it.
  const [key, e] = Object.entries(all ?? {}).find(([, x]) => x?.serverName === name && x.serverUrl === url) ?? [];
  const access = str(e?.accessToken);
  const clientId = str(e?.clientId);
  if (!key || !e || !access || !clientId) return undefined;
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
    claude: { key, entry: Object.fromEntries(Object.entries(e).filter(([k]) => !TOKEN_FIELDS.includes(k))) },
  };
}

/** Looks in Claude Code's store, fresh each time: it may refresh a token between the plan and the move. */
export function claudeLogins(env: NodeJS.ProcessEnv = process.env): LoginFinder {
  return (name, url) => findLogin(parse(credentialStore(env).read()), name, url);
}

/**
 * Put a moved sign-in back in Claude Code's store. False when it cannot be done: the user then signs in there
 * again. Call it once Claude Code has the server back.
 */
export function returnLogin(login: StoredLogin & { savedAt?: number }, store: CredentialStore = credentialStore()): boolean {
  const { claude, client, tokens } = login;
  // Signed in again behind the gateway: those tokens belong to the gateway's own client, not Claude Code's.
  if (!claude || !tokens?.access_token || client?.client_id !== claude.entry.clientId) return false;
  try {
    const before = store.read();
    const all = parse(before);
    // No entry at all, or one we cannot read: leave it to Claude Code.
    if (!before || !all) return false;
    if (all.mcpOAuth?.[claude.key]?.accessToken) return true; // Signed in there since: keep that one.
    const entry = {
      ...claude.entry,
      accessToken: tokens.access_token,
      ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
      ...(tokens.expires_in !== undefined ? { expiresAt: (login.savedAt ?? Date.now()) + tokens.expires_in * 1000 } : {}),
    };
    const next: Credentials = { ...all, mcpOAuth: { ...all.mcpOAuth, [claude.key]: entry } };
    const secret = claude.entry.clientSecret;
    if (secret && !all.mcpOAuthClientConfig?.[claude.key]) {
      next.mcpOAuthClientConfig = { ...all.mcpOAuthClientConfig, [claude.key]: { clientSecret: secret } };
    }
    const text = JSON.stringify(next);
    if (store.read() !== before) return false; // Claude Code changed it just now.
    store.write(text);
    const after = parse(store.read());
    if (JSON.stringify(after) === text) return true;
    store.write(before);
    return false;
  } catch {
    return false;
  }
}
