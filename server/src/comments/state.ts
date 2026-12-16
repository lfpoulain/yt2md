import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { atomicWrite } from "../shared/files.js";

/**
 * What the last collection of each video saw, kept outside outputs/: the comments file itself
 * cannot carry it, Ragator's schema refuses any extra field. Losing this file is harmless, every
 * video is simply read again.
 */
const VideoStateSchema = z.object({
  /** `disabled`: YouTube answered that comments are turned off, no file was written. */
  status: z.enum(["collected", "disabled"]),
  /** YouTube's public counter when the video was last read; null when YouTube gave none. */
  commentCount: z.number().int().nonnegative().nullable(),
  checkedAt: z.string().datetime({ offset: true }),
  /** The current file has not been accepted by Ragator yet. */
  pendingSend: z.boolean().optional(),
});
const StateSchema = z.object({ version: z.literal(1), videos: z.record(VideoStateSchema) });

export type VideoState = z.infer<typeof VideoStateSchema>;
export type CommentsState = z.infer<typeof StateSchema>;

export function commentsStatePath(cacheDir: string): string {
  return path.join(cacheDir, "comments", "state.json");
}

/** `damaged` tells the caller the file existed but could not be used. */
export async function readCommentsState(file: string): Promise<{ state: CommentsState; damaged: boolean }> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { state: { version: 1, videos: {} }, damaged: false };
    throw error;
  }
  try {
    return { state: StateSchema.parse(JSON.parse(raw)), damaged: false };
  } catch {
    return { state: { version: 1, videos: {} }, damaged: true };
  }
}

export async function writeCommentsState(file: string, state: CommentsState): Promise<void> {
  await atomicWrite(file, JSON.stringify(StateSchema.parse(state), null, 2) + "\n");
}

/** Drops the videos whose exports were deleted; a missing or damaged state file is left as it is. */
export async function forgetCommentsState(cacheDir: string, videoIds: string[]): Promise<void> {
  const file = commentsStatePath(cacheDir);
  const { state, damaged } = await readCommentsState(file);
  const known = videoIds.filter((id) => id in state.videos);
  if (damaged || known.length === 0) return;
  for (const id of known) delete state.videos[id];
  await writeCommentsState(file, state);
}
