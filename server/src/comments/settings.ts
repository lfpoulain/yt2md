import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import { atomicWrite } from "../shared/files.js";
import {
  CommentChannelsSchema,
  ScheduleTimeSchema,
  type SettingSource,
  type SettingsUpdate,
  type SettingsView,
} from "../shared/schemas.js";

/**
 * Settings of the comments collection saved from the web interface's settings page, next to .env.
 * A value saved here replaces the one of .env; a value absent here falls back to .env. The file
 * holds secrets like .env does: it is ignored by git and never leaves this machine, and the API
 * only ever tells whether the key and the password are set.
 */
const SETTINGS_FILE = "settings.local.json";

const StoredSettingsSchema = z
  .object({
    youtubeApiKey: z.string().min(1).max(200).optional(),
    ragatorUrl: z.string().min(1).max(500).optional(),
    ragatorPassword: z.string().min(1).max(500).optional(),
    commentChannels: CommentChannelsSchema.optional(),
    /** `since`: when the schedule was set, so that turning it on never starts a run for a past hour. */
    commentsSchedule: z
      .object({ time: ScheduleTimeSchema, since: z.string().datetime() })
      .strict()
      .optional(),
  })
  .strict();
export type StoredSettings = z.infer<typeof StoredSettingsSchema>;
export type SettingName = keyof StoredSettings;

/** Address of a Ragator instance, without trailing slash. The refused value is never echoed. */
export function normalizeRagatorUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  let parsed: URL | null = null;
  try {
    parsed = new URL(trimmed);
  } catch {
    parsed = null;
  }
  if (
    !parsed ||
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  )
    throw new Error(
      "L’adresse de Ragator doit être une adresse http(s) sans identifiants ni paramètres, par exemple " +
        "http://nas.local:3000 (le mot de passe se donne à part).",
    );
  return trimmed;
}

export function settingsPath(projectRoot: string): string {
  return path.join(projectRoot, SETTINGS_FILE);
}

export async function readStoredSettings(projectRoot: string): Promise<StoredSettings> {
  let raw: string;
  try {
    raw = await fs.readFile(settingsPath(projectRoot), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  try {
    const stored = StoredSettingsSchema.parse(JSON.parse(raw));
    if (stored.ragatorUrl !== undefined) stored.ragatorUrl = normalizeRagatorUrl(stored.ragatorUrl);
    return stored;
  } catch {
    // Neither the content nor the parser's message is shown: both could carry a secret.
    throw new Error(
      `${SETTINGS_FILE} est illisible : corrigez-le ou supprimez-le, puis enregistrez de nouveau les réglages.`,
    );
  }
}

type CommentsSettings = Pick<
  AppConfig,
  "youtubeApiKey" | "ragatorUrl" | "ragatorPassword" | "commentChannels"
>;

/** What `npm run comments` uses: the settings page first, .env otherwise. */
export async function effectiveCommentsSettings(
  config: CommentsSettings & Pick<AppConfig, "projectRoot">,
): Promise<CommentsSettings> {
  const stored = await readStoredSettings(config.projectRoot);
  return {
    youtubeApiKey: stored.youtubeApiKey ?? config.youtubeApiKey,
    ragatorUrl: stored.ragatorUrl ?? config.ragatorUrl,
    ragatorPassword: stored.ragatorPassword ?? config.ragatorPassword,
    commentChannels: stored.commentChannels ?? config.commentChannels,
  };
}

/** What the settings page may see: never the key, never the password. */
export async function settingsView(
  config: CommentsSettings & Pick<AppConfig, "projectRoot">,
): Promise<SettingsView> {
  const stored = await readStoredSettings(config.projectRoot);
  const source = (name: Exclude<SettingName, "commentsSchedule">): SettingSource =>
    stored[name] !== undefined ? "settings" : config[name].length > 0 ? "env" : null;
  return {
    youtubeApiKey: { set: source("youtubeApiKey") !== null, source: source("youtubeApiKey") },
    ragatorUrl: { value: stored.ragatorUrl ?? config.ragatorUrl, source: source("ragatorUrl") },
    ragatorPassword: { set: source("ragatorPassword") !== null, source: source("ragatorPassword") },
    commentChannels: {
      value: stored.commentChannels ?? config.commentChannels,
      source: source("commentChannels"),
    },
    commentsSchedule: stored.commentsSchedule ? { time: stored.commentsSchedule.time } : null,
  };
}

export async function saveSettings(projectRoot: string, update: SettingsUpdate): Promise<void> {
  const next: StoredSettings = await readStoredSettings(projectRoot);
  if (update.youtubeApiKey !== undefined) next.youtubeApiKey = update.youtubeApiKey ?? undefined;
  if (update.ragatorPassword !== undefined) next.ragatorPassword = update.ragatorPassword ?? undefined;
  if (update.commentChannels !== undefined) next.commentChannels = update.commentChannels ?? undefined;
  if (update.commentsSchedule !== undefined)
    next.commentsSchedule = update.commentsSchedule
      ? { time: update.commentsSchedule.time, since: new Date().toISOString() }
      : undefined;
  if (update.ragatorUrl !== undefined)
    next.ragatorUrl = update.ragatorUrl === null ? undefined : normalizeRagatorUrl(update.ragatorUrl);
  const kept = StoredSettingsSchema.parse(JSON.parse(JSON.stringify(next)));
  const file = settingsPath(projectRoot);
  if (Object.keys(kept).length === 0) await fs.rm(file, { force: true });
  else await atomicWrite(file, JSON.stringify(kept, null, 2) + "\n");
}
