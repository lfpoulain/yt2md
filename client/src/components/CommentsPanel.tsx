import React from "react";
import { Loader2, MessageSquare, Play } from "lucide-react";
import {
  commentsTaskAction,
  fetchCommentsTasks,
  fetchSettings,
  saveSettings,
  type CommentsTasks,
  type SettingsView,
} from "../api";
import { routeHref } from "../router";

/** The setting to save when one channel joins or leaves the daily collection. */
export function toggledChannels(view: SettingsView["commentChannels"], id: string, included: boolean) {
  const next = included ? [...new Set([...view.value, id])] : view.value.filter((item) => item !== id);
  // Emptying a choice saved here removes it; emptying one that comes from .env must override it.
  return next.length || view.source !== "settings" ? next : null;
}

/**
 * Comments collection of one channel, on its page: how many of its videos have their comments,
 * whether it is part of the daily collection, and a run limited to it.
 */
export function CommentsPanel({ collectionId, videoIds }: { collectionId: string; videoIds: string[] }) {
  const [tasks, setTasks] = React.useState<CommentsTasks | null>(null);
  const [settings, setSettings] = React.useState<SettingsView | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const running = tasks?.current.running ?? false;

  React.useEffect(() => {
    const controller = new AbortController();
    Promise.all([fetchCommentsTasks(controller.signal), fetchSettings(controller.signal)])
      .then(([nextTasks, nextSettings]) => {
        setTasks(nextTasks);
        setSettings(nextSettings);
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [collectionId]);
  React.useEffect(() => {
    if (!running) return;
    const timer = setInterval(
      () =>
        void fetchCommentsTasks()
          .then(setTasks)
          .catch(() => {}),
      2000,
    );
    return () => clearInterval(timer);
  }, [running]);

  async function act<T>(work: () => Promise<T>, apply: (value: T) => void) {
    setBusy(true);
    setError("");
    try {
      apply(await work());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Opération impossible.");
    } finally {
      setBusy(false);
    }
  }

  const covered = React.useMemo(() => {
    const commented = new Set(tasks?.commented ?? []);
    return videoIds.filter((id) => commented.has(id)).length;
  }, [tasks, videoIds]);
  const daily = settings?.commentChannels.value.includes(collectionId) ?? false;
  const lastLine = tasks?.current.lines.filter((line) => line.trim()).at(-1);

  return (
    <section className="workbench comments-panel">
      <div className="task-row">
        <MessageSquare size={18} />
        <strong>Commentaires YouTube</strong>
        <span className="muted">
          {tasks
            ? `${covered} vidéo${covered > 1 ? "s" : ""} sur ${videoIds.length} avec leurs commentaires`
            : "Chargement…"}
        </span>
        <span className="comments-panel-actions">
          <label className="checkline">
            <input
              type="checkbox"
              checked={daily}
              disabled={busy || !settings}
              onChange={(event) =>
                settings &&
                void act(
                  () =>
                    saveSettings({
                      commentChannels: toggledChannels(
                        settings.commentChannels,
                        collectionId,
                        event.target.checked,
                      ),
                    }),
                  setSettings,
                )
              }
            />
            Collecte quotidienne
          </label>
          <button
            disabled={busy || running || !tasks || !videoIds.length}
            onClick={() => void act(() => commentsTaskAction("run", { channels: [collectionId] }), setTasks)}
          >
            {running ? <Loader2 className="spin" size={16} /> : <Play size={16} />}
            {running ? "Collecte en cours…" : "Collecter maintenant"}
          </button>
        </span>
      </div>
      {error && <div className="failure">{error}</div>}
      {running && lastLine && <p className="muted comments-panel-line">{lastLine}</p>}
      {daily && tasks && (
        <p className="muted comments-panel-line">
          {tasks.schedule
            ? `Collectée chaque jour à ${tasks.schedule.time}. `
            : "Aucune heure n’est planifiée pour l’instant. "}
          <a href={routeHref({ page: "tasks" })}>Planification et historique</a>
        </p>
      )}
    </section>
  );
}
