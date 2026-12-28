import type { TaskOutcome } from "../shim.js";

/**
 * How a tool came to run through the gateway:
 * - `route`: `route_task` ran it, or proposed it and `call_tool` ran the proposal;
 * - `agent`: the router answered `agent` and named it among its suggestions;
 * - `search`: `find_tools` returned it;
 * - `repeat`: it had already run in this session, and nothing newer proposed it;
 * - `direct`: none of these.
 */
export type RunSource = "route" | "agent" | "search" | "repeat" | "direct";

/** One tool run. It never holds argument values or results. */
export interface ToolRun {
  tool: string;
  source: RunSource;
  /** The route it came from; for a repeat, the first run's. */
  route_id?: string;
  /** The `find_tools` call it came from (`search_1`, …); for a repeat, the first run's. */
  search_id?: string;
  /** A proposed call was run with other arguments than the router's. */
  changed_values?: boolean;
  ok: boolean;
}

export interface RunSummary {
  tools_run: number;
  failed: number;
  by_source: Record<RunSource, number>;
  changed_values: number;
  /** Proposed calls that have not been run. */
  proposed_not_run: number;
  searches: number;
  /** Searches that led to at least one run. */
  searches_used: number;
}

/** What came before a search for the same task: a hand-back, another search, or nothing. */
export type SearchAfter = "agent" | "search" | undefined;

type Link = Pick<ToolRun, "route_id" | "search_id">;
type Offer = Link & { source: "route" | "agent" | "search"; args?: string };

/** Ties each tool run to the `route_task` or `find_tools` call it came from. One per gateway session, in memory. */
export class RunLog {
  readonly runs: ToolRun[] = [];
  /** Per tool, the latest call that offered it and has not been followed yet. */
  private readonly offers = new Map<string, Offer>();
  private readonly proposals = new Map<string, Offer[]>();
  private readonly first = new Map<string, Link>();
  private searches = 0;
  /** The latest hand-back or search, until a tool runs or a route picks one. */
  private open: SearchAfter;

  /** `onRun` is told of each run as it is logged. */
  constructor(private readonly onRun?: (run: ToolRun) => void) {}

  /** After `route_task`: a run, a proposal, or suggestions. */
  routed(o: TaskOutcome): void {
    const route_id = o.decision.route_id;
    this.open = o.status === "agent" ? "agent" : undefined;
    if (o.status === "executed") this.add({ tool: o.tool, source: "route", route_id, ok: !failed(o.result) });
    else if (o.status === "failed") this.add({ tool: o.tool, source: "route", route_id, ok: false });
    else if (o.status === "proposed") {
      const list = this.proposals.get(o.tool) ?? [];
      list.push({ source: "route", route_id, args: canonical(o.args) });
      this.proposals.set(o.tool, list);
    } else if (o.status === "agent") for (const t of o.tools) this.offers.set(t, { source: "agent", route_id });
  }

  /** After `find_tools`: the tools it returned. Says what came before the search for the same task. */
  found(tools: string[]): SearchAfter {
    const search_id = `search_${++this.searches}`;
    for (const t of tools) this.offers.set(t, { source: "search", search_id });
    const after = this.open;
    this.open = "search";
    return after;
  }

  /** After `call_tool`. */
  called(tool: string, args: Record<string, unknown>, ok: boolean): ToolRun {
    const proposals = this.proposals.get(tool);
    if (proposals?.length) {
      // The proposal with the same arguments, else the latest one, run with changed arguments.
      const given = canonical(args);
      const same = proposals.findIndex((p) => p.args === given);
      const [p] = proposals.splice(same >= 0 ? same : proposals.length - 1, 1);
      return this.add({ tool, source: "route", route_id: p!.route_id, ...(same < 0 ? { changed_values: true } : {}), ok });
    }
    const before = this.first.get(tool);
    const offer = this.offers.get(tool);
    this.offers.delete(tool);
    if (offer?.source === "agent" || (offer && !before)) {
      const { source, route_id, search_id } = offer;
      return this.add({ tool, source, ...(route_id ? { route_id } : {}), ...(search_id ? { search_id } : {}), ok });
    }
    return this.add({ tool, source: before ? "repeat" : "direct", ...before, ok });
  }

  summary(): RunSummary {
    const by_source: Record<RunSource, number> = { route: 0, agent: 0, search: 0, repeat: 0, direct: 0 };
    for (const r of this.runs) by_source[r.source]++;
    return {
      tools_run: this.runs.length,
      failed: this.runs.filter((r) => !r.ok).length,
      by_source,
      changed_values: this.runs.filter((r) => r.changed_values).length,
      proposed_not_run: [...this.proposals.values()].reduce((n, p) => n + p.length, 0),
      searches: this.searches,
      searches_used: new Set(this.runs.map((r) => r.search_id).filter(Boolean)).size,
    };
  }

  private add(run: ToolRun): ToolRun {
    this.runs.push(run);
    this.open = undefined;
    this.onRun?.(run);
    if (!this.first.has(run.tool)) {
      this.first.set(run.tool, { ...(run.route_id ? { route_id: run.route_id } : {}), ...(run.search_id ? { search_id: run.search_id } : {}) });
    }
    return run;
  }
}

/** "Tools run: 5 (2 routed, 1 found with find_tools, 2 repeats). find_tools: 1 search, 1 led to a run." */
export function formatRuns(s: RunSummary): string {
  const n = s.by_source;
  const repeats = `${n.repeat} repeat${n.repeat === 1 ? "" : "s"}`;
  const parts = [
    n.route && `${n.route} routed${s.changed_values ? `, ${s.changed_values} with changed values` : ""}`,
    n.agent && `${n.agent} suggested by the router`,
    n.search && `${n.search} found with find_tools`,
    n.repeat && repeats,
    n.direct && `${n.direct} direct`,
    s.failed && `${s.failed} failed`,
  ].filter(Boolean);
  return [
    `Tools run: ${s.tools_run}${parts.length ? ` (${parts.join("; ")})` : ""}.`,
    s.proposed_not_run ? `Proposed but not run: ${s.proposed_not_run}.` : "",
    s.searches ? `find_tools: ${s.searches} search${s.searches === 1 ? "" : "es"}, ${s.searches_used} led to a run.` : "",
  ].filter(Boolean).join(" ");
}

function failed(result: unknown): boolean {
  return (result as { isError?: boolean } | undefined)?.isError === true;
}

/** JSON with sorted keys, so that argument order does not count as a change. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_, x) =>
    x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x,
  );
}
