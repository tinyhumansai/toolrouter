import { describe, expect, it } from "vitest";
import { RouterSession, ToolRouter, ToolRouterError, withoutValues } from "../src/client.js";
import { fakeFetch } from "./fakes.js";

const tools = [{ name: "gmail_send", description: "Send an email" }];

describe("ToolRouter", () => {
  it("sends the bearer token and JSON body to the right path", async () => {
    const f = fakeFetch((c) =>
      c.path === "/v1/sessions/ses_1/route" ? { body: { decision: "call", tool: "gmail_send", confidence: 0.9, backend: "decider", route_id: "rt_1" } } : undefined,
    );
    const r = new ToolRouter({ baseUrl: "http://router.test/", apiKey: "k", fetch: f.fetch });
    const d = await r.route("ses_1", { task: "email bob" });
    expect(d.tool).toBe("gmail_send");
    expect(f.calls[0]).toMatchObject({ method: "POST", body: { task: "email bob" } });
    expect(f.calls[0]!.headers.authorization).toBe("Bearer k");
    expect(f.calls[0]!.headers["content-type"]).toBe("application/json");
  });

  it("turns the error shape into a ToolRouterError with code, request id and usage", async () => {
    const f = fakeFetch(() => ({
      status: 422,
      body: { error: { code: "no_tools_in_scope", message: "scope leaves no tools", request_id: "req_9" }, usage: { total_tokens: 0 } },
    }));
    const r = new ToolRouter({ baseUrl: "http://router.test", fetch: f.fetch });
    const err = await r.route("ses_1", { task: "x" }).catch((e) => e);
    expect(err).toBeInstanceOf(ToolRouterError);
    expect(err).toMatchObject({ status: 422, code: "no_tools_in_scope", requestId: "req_9", message: "scope leaves no tools" });
    expect(err.usage).toEqual({ total_tokens: 0 });
  });

  it("reports a network failure as code network", async () => {
    const r = new ToolRouter({
      baseUrl: "http://router.test",
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    await expect(r.getSession("s")).rejects.toMatchObject({ status: 0, code: "network" });
  });

  it("returns undefined for 204 on delete", async () => {
    const f = fakeFetch((c) => (c.method === "DELETE" ? { status: 204 } : undefined));
    await expect(new ToolRouter({ baseUrl: "http://r", fetch: f.fetch }).deleteSession("s")).resolves.toBeUndefined();
  });
});

describe("RouterSession", () => {
  it("creates the session once and reuses it", async () => {
    let n = 0;
    const f = fakeFetch((c) => {
      if (c.path === "/v1/sessions") return { status: 201, body: { session_id: `ses_${++n}` } };
      if (c.path.endsWith("/shortlist")) return { body: { session_id: "x", tools: [] } };
    });
    const s = new RouterSession(new ToolRouter({ baseUrl: "http://r", fetch: f.fetch }), tools);
    await Promise.all([s.shortlist({ task: "a" }), s.shortlist({ task: "b" })]);
    expect(f.calls.filter((c) => c.path === "/v1/sessions")).toHaveLength(1);
    expect(f.calls[0]!.body).toEqual({ tools });
  });

  it("sends values to a server that reads them, and writes them into the task for one that does not", async () => {
    const req = { task: "Reply to an email", values: { "thread id": "18f3", to: ["a@b.co"] } };
    const sent = async (accepts?: string[]) => {
      const f = fakeFetch((c) =>
        c.path === "/v1/sessions"
          ? { status: 201, body: { session_id: "ses_1", accepts } }
          : { body: { decision: "agent", confidence: 0, backend: "decider", route_id: "rt" } },
      );
      await new RouterSession(new ToolRouter({ baseUrl: "http://r", fetch: f.fetch }), tools).route(req);
      return f.calls[1]!.body;
    };
    expect(await sent(["values"])).toEqual(req);
    expect(await sent()).toEqual({ task: 'Reply to an email\nthread id: 18f3\nto: ["a@b.co"]' });
  });

  it("keeps the task within its limit when the values are long", () => {
    const body = "x".repeat(9000);
    expect(withoutValues({ task: "Send it", context: "c", values: { body } })).toEqual({ task: "Send it", context: `body: ${body}\nc` });
    expect(withoutValues({ task: "Send it", values: {} })).toEqual({ task: "Send it" });
  });

  it("recreates an expired session and retries the call", async () => {
    let n = 0;
    const f = fakeFetch((c) => {
      if (c.path === "/v1/sessions") return { status: 201, body: { session_id: `ses_${++n}` } };
      if (c.path === "/v1/sessions/ses_2/route") return { body: { decision: "agent", confidence: 0, backend: "v7", route_id: "rt" } };
    });
    const s = new RouterSession(new ToolRouter({ baseUrl: "http://r", fetch: f.fetch }), tools);
    const d = await s.route({ task: "a" });
    expect(d.decision).toBe("agent");
    expect(f.calls.map((c) => c.path)).toEqual(["/v1/sessions", "/v1/sessions/ses_1/route", "/v1/sessions", "/v1/sessions/ses_2/route"]);
  });

  it("retries while the index is building", async () => {
    let tries = 0;
    const f = fakeFetch((c) => {
      if (c.path === "/v1/sessions") return { status: 201, body: { session_id: "ses_1" } };
      if (++tries < 3) return { status: 409, body: { error: { code: "indexing", message: "building" } } };
      return { body: { decision: "agent", confidence: 0, backend: "v7", route_id: "rt" } };
    });
    const s = new RouterSession(new ToolRouter({ baseUrl: "http://r", fetch: f.fetch }), tools, { retryDelayMs: 1 });
    await expect(s.route({ task: "a" })).resolves.toMatchObject({ decision: "agent" });
    expect(tries).toBe(3);
  });

  it("does not cache a failed create", async () => {
    let fail = true;
    const f = fakeFetch((c) => {
      if (c.path === "/v1/sessions") return fail ? { status: 500, body: { error: { code: "internal", message: "boom" } } } : { status: 201, body: { session_id: "ses_ok" } };
    });
    const s = new RouterSession(new ToolRouter({ baseUrl: "http://r", fetch: f.fetch }), tools);
    await expect(s.sessionId()).rejects.toMatchObject({ code: "internal" });
    fail = false;
    await expect(s.sessionId()).resolves.toBe("ses_ok");
  });
});
