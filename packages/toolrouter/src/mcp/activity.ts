import { type ToolRouter, ToolRouterError } from "../client.js";
import type { ActivityRun, ActivitySearch } from "../types.js";

/** The server takes at most this many of each in one report. */
const MAX_PER_REPORT = 100;
/** Kept while the router cannot be reached. */
const MAX_WAITING = 1000;

/**
 * Tells the router which tools ran and what was searched, for the account's dashboard. It works in the
 * background and never fails a call. A report the router did not take goes with the next one.
 */
export class ActivityReporter {
  private runs: ActivityRun[] = [];
  private searches: ActivitySearch[] = [];
  private sending?: Promise<void>;
  private off: boolean;

  constructor(private readonly router: Pick<ToolRouter, "activity"> & Partial<Pick<ToolRouter, "hasShortlist">>) {
    this.off = router.hasShortlist === false; // Portal, which has neither endpoint
  }

  run(r: ActivityRun): void {
    if (this.off) return;
    this.runs.push(r);
    void this.flush();
  }

  search(s: ActivitySearch): void {
    if (this.off) return;
    this.searches.push(s);
    void this.flush();
  }

  /** Send what is waiting. Resolves when it is sent, or cannot be for now; never rejects. */
  flush(): Promise<void> {
    return (this.sending ??= this.send().finally(() => (this.sending = undefined)));
  }

  private async send(): Promise<void> {
    await Promise.resolve(); // calls made together go in one report
    while (!this.off && this.runs.length + this.searches.length > 0) {
      const runs = this.runs.splice(0, MAX_PER_REPORT);
      const searches = this.searches.splice(0, MAX_PER_REPORT);
      try {
        await this.router.activity({ runs, searches });
      } catch (err) {
        const status = err instanceof ToolRouterError ? err.status : 400;
        // An older router has no such endpoint, and one without accounts has nobody to count for.
        if (status === 401 || status === 404 || status === 405) this.off = true;
        // Not after a timeout: the router may have counted it.
        const retry = status === 429 || status >= 500 || (err instanceof ToolRouterError && err.code === "network");
        if (retry) {
          this.runs = [...runs, ...this.runs].slice(-MAX_WAITING);
          this.searches = [...searches, ...this.searches].slice(-MAX_WAITING);
          return;
        }
      }
    }
    if (this.off) this.runs = this.searches = [];
  }
}
