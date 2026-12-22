/**
 * Servers whose sign-in cannot register a client for the gateway, and the client it uses there instead.
 *
 * With `"oauth": true` such a server uses ToolRouter's own client (`clientId` below), so the user only runs
 * `toolrouter-mcp login <name>`. `TOOLROUTER_GOOGLE_CLIENT_ID` / `_SECRET` replace it, and an `oauth` object
 * in the config wins over both.
 */
import { type OAuthPreset, storedClient } from "./oauth.js";

interface Provider {
  label: string;
  /** Environment variables that hold a client of your own. */
  env: { id: string; secret: string };
  /**
   * ToolRouter's own client. Only one whose secret may be public can go here (Google's "Desktop app" type);
   * a confidential one must never ship in this package. Unset until it is registered.
   */
  clientId?: string;
  clientSecret?: string;
  authParams: Record<string, string>;
  /** The permissions asked for, by server host. Without these the server's whole list would be requested. */
  scopes: Record<string, string[]>;
}

const G = "https://www.googleapis.com/auth/";

const GOOGLE: Provider = {
  label: "Google",
  env: { id: "TOOLROUTER_GOOGLE_CLIENT_ID", secret: "TOOLROUTER_GOOGLE_CLIENT_SECRET" },
  // Google returns a refresh token only for offline access, and only with a fresh consent.
  authParams: { access_type: "offline", prompt: "consent" },
  scopes: {
    "gmailmcp.googleapis.com": [`${G}gmail.readonly`, `${G}gmail.compose`],
    "calendarmcp.googleapis.com": [`${G}calendar.readonly`, `${G}calendar.events`],
    "drivemcp.googleapis.com": [`${G}drive.readonly`, `${G}drive.file`],
  },
};

const PROVIDERS = [GOOGLE];

/** The provider of a server, by exact host over https, so a look-alike address never gets the client. */
function find(url: string): { provider: Provider; scopes: string[] } | undefined {
  if (!URL.canParse(url)) return undefined;
  const u = new URL(url);
  if (u.protocol !== "https:") return undefined;
  for (const provider of PROVIDERS) if (Object.hasOwn(provider.scopes, u.host)) return { provider, scopes: provider.scopes[u.host]! };
  return undefined;
}

function client(p: Provider, env: NodeJS.ProcessEnv): { clientId: string; clientSecret?: string } | undefined {
  // Never pair an id from one place with a secret from the other.
  if (env[p.env.id]) return { clientId: env[p.env.id]!, ...(env[p.env.secret] ? { clientSecret: env[p.env.secret] } : {}) };
  if (p.clientId) return { clientId: p.clientId, ...(p.clientSecret ? { clientSecret: p.clientSecret } : {}) };
  return undefined;
}

/**
 * True for a server that needs a sign-in with a preset client. These cannot be told by asking: Google's
 * list their tools to anyone and refuse only the calls.
 */
export function needsPresetClient(url: string): boolean {
  return !!find(url);
}

/** Why a server cannot be signed in to yet, or undefined when there is a client for it (or it needs none). */
export function missingClient(url: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const f = find(url);
  if (!f || client(f.provider, env)) return undefined;
  const { label, env: e } = f.provider;
  return `${label} needs an OAuth client: create one and set ${e.id} and ${e.secret}`;
}

/**
 * `resolveOAuth` for a named server. A sign-in `takeover` moved keeps the client the user made for it: tokens
 * can be refreshed only by the client they were issued to, and it can sign in again.
 */
export function serverOAuth(name: string, server: { url: string; oauth?: boolean | OAuthPreset }, env: NodeJS.ProcessEnv = process.env, dir?: string): OAuthPreset | undefined {
  const own = server.oauth === true && needsPresetClient(server.url) ? storedClient(name, dir) : undefined;
  return resolveOAuth(own ? { ...server, oauth: own } : server, env);
}

/** The client to sign in with, for a server's `oauth` setting; undefined registers one with the server. */
export function resolveOAuth(
  server: { url: string; oauth?: boolean | OAuthPreset },
  env: NodeJS.ProcessEnv = process.env,
): OAuthPreset | undefined {
  if (!server.oauth) return undefined;
  const f = find(server.url);
  const defaults = f ? { ...f.provider.authParams, scope: f.scopes.join(" ") } : undefined;
  if (typeof server.oauth === "object") {
    const authParams = { ...defaults, ...server.oauth.authParams };
    return { ...server.oauth, ...(Object.keys(authParams).length ? { authParams } : {}) };
  }
  if (!f) return undefined;
  const c = client(f.provider, env);
  if (!c) throw new Error(missingClient(server.url, env));
  return { ...c, authParams: defaults };
}
