import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/**
 * One line per run of the comments collection, whoever started it (terminal, scheduled task or
 * the interface): the tasks page shows them. Messages stored here were already cleared of secrets.
 */
export const CommentsRunSchema = z.object({
  startedAt: z.string(),
  finishedAt: z.string(),
  /** `scheduled`: started by the server at its daily hour; `interface`: the "run now" button. */
  origin: z.enum(["terminal", "scheduled", "interface"]),
  /** Names of the channels the run was limited to; empty: every transcribed video. */
  channels: z.array(z.string()),
  video: z.string().nullable(),
  examined: z.number(),
  collected: z.number(),
  comments: z.number(),
  unchanged: z.number(),
  disabled: z.number(),
  unavailable: z.number(),
  failed: z.array(z.object({ id: z.string(), error: z.string() })),
  notReached: z.number(),
  quotaStopped: z.boolean(),
  units: z.number(),
  /** Null when no Ragator address is set. */
  sent: z.object({ nouvelle: z.number(), modifiée: z.number(), identique: z.number() }).nullable(),
  notSent: z.number(),
  /** Why the run or the sending stopped early, if it did. */
  error: z.string().nullable(),
  exitCode: z.number(),
});
export type CommentsRun = z.infer<typeof CommentsRunSchema>;

const historyPath = (logsDir: string) => path.join(logsDir, "comments-runs.jsonl");

export async function appendCommentsRun(logsDir: string, run: CommentsRun): Promise<void> {
  await fs.mkdir(logsDir, { recursive: true });
  await fs.appendFile(historyPath(logsDir), JSON.stringify(CommentsRunSchema.parse(run)) + "\n", "utf8");
}

/** The latest runs, most recent first; an unreadable line is skipped. */
export async function readCommentsRuns(logsDir: string, limit = 100): Promise<CommentsRun[]> {
  let raw: string;
  try {
    raw = await fs.readFile(historyPath(logsDir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const runs: CommentsRun[] = [];
  for (const line of raw.split("\n").reverse()) {
    if (!line.trim()) continue;
    try {
      const parsed = CommentsRunSchema.safeParse(JSON.parse(line));
      if (parsed.success) runs.push(parsed.data);
    } catch {
      // A line cut by a crash: the other runs are still shown.
    }
    if (runs.length >= limit) break;
  }
  return runs;
}
