import { afterEach, describe, expect, it } from "vitest";
import { RoutedToolset } from "../src/routed.js";
import { fakeFetch } from "./fakes.js";

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

describe("the clock an adapter sends", () => {
  // In UTC, "tomorrow at 9" is resolved against the wrong day or hour for anyone far from it.
  it("is local time with its offset, not UTC", async () => {
    process.env.TZ = "Asia/Kolkata";
    const f = fakeFetch((c) => (c.path.endsWith("/sessions") ? { body: { session_id: "s1", tools: 1 } } : { body: { decision: "agent", tools: [], confidence: 0.1 } }));
    const before = Date.now();
    const ts = new RoutedToolset([{ name: "list_events", description: "List events", run: async () => "none" }], { apiKey: "trk_x", baseUrl: "http://r", fetch: f.fetch }, "test", "0");
    await ts.route("what is on tomorrow");
    const now = f.calls.find((c) => c.path.endsWith("/route"))!.body.now as string;
    expect(now).toMatch(/\+05:30$/);
    expect(Math.abs(Date.parse(now) - before)).toBeLessThan(5_000);
  });
});
