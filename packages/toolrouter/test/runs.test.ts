import { describe, expect, it } from "vitest";
import { formatRuns, RunLog } from "../src/mcp/runs.js";
import type { TaskOutcome } from "../src/shim.js";

const decision = (route_id: string) => ({ route_id }) as TaskOutcome["decision"];
const ran = (tool: string, id: string, result: unknown = {}): TaskOutcome => ({ status: "executed", tool, args: {}, result, decision: decision(id) });
const proposed = (tool: string, id: string, args: Record<string, unknown>): TaskOutcome => ({ status: "proposed", tool, args, reason: "", decision: decision(id) });

describe("run log", () => {
  it("links call_tool to the search that found the tool, then counts repeats against the same search", () => {
    const log = new RunLog();
    log.found(["other"]);
    log.found(["pages", "fetch"]);
    expect(log.called("pages", {}, true)).toEqual({ tool: "pages", source: "search", search_id: "search_2", ok: true });
    expect(log.called("pages", { a: 1 }, true)).toMatchObject({ source: "repeat", search_id: "search_2" });
    log.found(["pages"]); // found again, but it already ran
    expect(log.called("pages", {}, true)).toMatchObject({ source: "repeat", search_id: "search_2" });
    expect(log.summary()).toMatchObject({ tools_run: 3, by_source: { search: 1, repeat: 2 }, searches: 3, searches_used: 1 });
    expect(formatRuns(log.summary())).toBe("Tools run: 3 (1 found with find_tools; 2 repeats). find_tools: 3 searches, 1 led to a run.");
  });

  it("links call_tool to the proposal it runs, whatever the key order, and notes changed values", () => {
    const log = new RunLog();
    log.routed(proposed("create", "rt_1", { repo: "a/b", labels: { x: 1, y: 2 } }));
    log.routed(proposed("create", "rt_2", { repo: "c/d" }));
    log.found(["create"]); // a search in between does not take the proposal's place
    expect(log.called("create", { labels: { y: 2, x: 1 }, repo: "a/b" }, true)).toEqual({ tool: "create", source: "route", route_id: "rt_1", ok: true });
    expect(log.summary().proposed_not_run).toBe(1);
    expect(log.called("create", { repo: "e/f" }, false)).toEqual({ tool: "create", source: "route", route_id: "rt_2", changed_values: true, ok: false });
    expect(log.summary()).toMatchObject({ proposed_not_run: 0, changed_values: 1, failed: 1 });
  });

  it("counts reads the router ran, its agent suggestions and direct calls", () => {
    const log = new RunLog();
    log.routed(ran("list", "rt_1"));
    log.routed(ran("list", "rt_2", { isError: true }));
    expect(log.called("list", {}, true)).toMatchObject({ source: "repeat", route_id: "rt_1" });
    log.routed({ status: "agent", tools: ["merge", "list"], decision: decision("rt_3") } as TaskOutcome);
    expect(log.called("merge", {}, true)).toMatchObject({ source: "agent", route_id: "rt_3" });
    expect(log.called("list", {}, true)).toMatchObject({ source: "agent", route_id: "rt_3" });
    expect(log.called("unknown", {}, true)).toEqual({ tool: "unknown", source: "direct", ok: true });
    expect(log.summary()).toMatchObject({ tools_run: 6, failed: 1, by_source: { route: 2, agent: 2, search: 0, repeat: 1, direct: 1 } });
  });

  it("says what came before a search for the same task", () => {
    const log = new RunLog();
    expect(log.found(["a"])).toBeUndefined();
    expect(log.found(["b"])).toBe("search");
    log.called("b", {}, true);
    expect(log.found(["a"])).toBeUndefined(); // a tool ran: a new task
    log.routed({ status: "agent", tools: ["a"], decision: decision("rt_1") } as TaskOutcome);
    expect(log.found(["a"])).toBe("agent");
    log.routed(proposed("create", "rt_2", {}));
    expect(log.found(["a"])).toBeUndefined();
  });

  it("keeps no argument values in its runs", () => {
    const log = new RunLog();
    log.routed(proposed("create", "rt_1", { title: "secret" }));
    log.called("create", { title: "secret two" }, true);
    expect(JSON.stringify([log.runs, log.summary()])).not.toContain("secret");
  });
});
