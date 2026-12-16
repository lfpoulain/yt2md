import fs from "node:fs/promises";
import type { AppConfig } from "../config.js";
import { runCommentsCommand } from "./command.js";
import { readCommentsRuns, type CommentsRun } from "./history.js";
import { effectiveCommentsSettings, readStoredSettings } from "./settings.js";

const KEPT_LINES = 200;
const CHECK_EVERY_MS = 30000;
const DAY_MS = 86400000;

/** The instant `time` (HH:MM, server local time) falls on the day of `from`. */
function at(time: string, from: Date): Date {
  const [hours, minutes] = time.split(":").map(Number);
  const date = new Date(from);
  date.setHours(hours, minutes, 0, 0);
  return date;
}
/** The most recent daily occurrence of `time` that is not after `now`. */
export function lastDue(time: string, now: Date): Date {
  const today = at(time, now);
  return today.getTime() <= now.getTime() ? today : at(time, new Date(now.getTime() - DAY_MS));
}
export function nextDue(time: string, now: Date): Date {
  const today = at(time, now);
  return today.getTime() > now.getTime() ? today : at(time, new Date(now.getTime() + DAY_MS));
}

/**
 * Runs the comments collection inside the server: once a day at the hour saved from the tasks
 * page, and on demand. The server must be running at that hour; if it was stopped, the missed
 * run starts shortly after it comes back. The collection is the same code as `npm run comments`.
 */
export function createCommentsScheduler(options: {
  config: AppConfig;
  /** Replaces the real collection in tests. */
  run?: typeof runCommentsCommand;
  now?: () => Date;
  /** False in tests: `tick` is then called by hand. */
  timer?: boolean;
}) {
  const { config } = options;
  const run = options.run ?? runCommentsCommand;
  const now = options.now ?? (() => new Date());
  const current: {
    running: boolean;
    startedAt: string | null;
    origin: CommentsRun["origin"] | null;
    lines: string[];
  } = { running: false, startedAt: null, origin: null, lines: [] };
  /** The daily occurrence already handled by this process, whatever its outcome. */
  let attempted = 0;
  let work: Promise<void> = Promise.resolve();

  /** `argv`: the command's own options, for a run limited to some channels. */
  function start(origin: CommentsRun["origin"], argv: string[] = []): boolean {
    if (current.running) return false;
    current.running = true;
    current.startedAt = now().toISOString();
    current.origin = origin;
    current.lines = [];
    const log = (line: string) => {
      current.lines.push(...line.split("\n"));
      if (current.lines.length > KEPT_LINES) current.lines.splice(0, current.lines.length - KEPT_LINES);
    };
    work = (async () => {
      try {
        const settings = await effectiveCommentsSettings(config);
        await run(argv, { config: { ...config, ...settings }, origin, log });
      } catch (error) {
        log("Arrêt : " + (error instanceof Error ? error.message : String(error)));
      } finally {
        current.running = false;
      }
    })();
    return true;
  }

  async function schedule() {
    return (await readStoredSettings(config.projectRoot)).commentsSchedule ?? null;
  }

  /** Starts the daily run when its hour has come and it has not run since. */
  async function tick(): Promise<void> {
    if (current.running) return;
    const planned = await schedule();
    if (!planned) return;
    const due = lastDue(planned.time, now()).getTime();
    if (due <= attempted) return;
    const last = (await readCommentsRuns(config.logsDir, 50)).find((item) => item.origin === "scheduled");
    // Setting the schedule at 15:00 for 09:30 must wait for tomorrow, not run at once.
    const since = Math.max(Date.parse(planned.since), last ? Date.parse(last.startedAt) : 0);
    attempted = due;
    if (since < due) start("scheduled");
  }

  const timer =
    options.timer === false ? null : setInterval(() => void tick().catch(() => {}), CHECK_EVERY_MS);
  timer?.unref();

  return {
    current,
    start,
    tick,
    /** Resolves when the run in progress, if any, is over. */
    settle: () => work,
    async state() {
      const planned = await schedule().catch(() => null);
      return {
        schedule: planned
          ? { time: planned.time, nextRunAt: nextDue(planned.time, now()).toISOString() }
          : null,
        current,
        history: await readCommentsRuns(config.logsDir),
        /** Videos that have a comments file: the channel pages show their coverage. */
        commented: (await fs.readdir(config.outputDir).catch(() => [] as string[]))
          .map((name) => /^comments--([A-Za-z0-9_-]{11})\.json$/.exec(name)?.[1])
          .filter((id): id is string => id !== undefined),
      };
    },
    close() {
      if (timer) clearInterval(timer);
    },
  };
}
export type CommentsScheduler = ReturnType<typeof createCommentsScheduler>;
