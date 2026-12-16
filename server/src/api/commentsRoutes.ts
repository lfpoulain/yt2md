import { Router } from "express";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { CommentsScheduler } from "../comments/scheduler.js";
import { saveSettings } from "../comments/settings.js";
import { HttpError } from "../shared/errors.js";
import { CommentChannelsSchema, ScheduleTimeSchema } from "../shared/schemas.js";

/** The tasks page: the daily schedule, a run started from the interface, and the history. */
export function createCommentsRouter(input: { config: AppConfig; scheduler: CommentsScheduler }) {
  const { config, scheduler } = input;
  const router = Router();
  router.get("/comments/tasks", async (_req, res) => res.json(await scheduler.state()));
  router.post("/comments/run", async (req, res) => {
    // Without channels: the ones chosen for the daily collection. With: these only, from a channel page.
    const { channels } = z
      .object({ channels: CommentChannelsSchema.optional() })
      .strict()
      .parse(req.body ?? {});
    if (
      !scheduler.start(
        "interface",
        (channels ?? []).map((id) => "--channel=" + id),
      )
    )
      throw new HttpError(409, "Une collecte des commentaires est déjà en cours.");
    res.status(202).json(await scheduler.state());
  });
  router.post("/comments/schedule", async (req, res) => {
    const { time } = z.object({ time: ScheduleTimeSchema }).strict().parse(req.body);
    await saveSettings(config.projectRoot, { commentsSchedule: { time } });
    res.json(await scheduler.state());
  });
  router.post("/comments/unschedule", async (_req, res) => {
    await saveSettings(config.projectRoot, { commentsSchedule: null });
    res.json(await scheduler.state());
  });
  return router;
}
