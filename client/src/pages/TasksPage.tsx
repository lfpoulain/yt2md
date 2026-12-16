import React from "react";
import { CalendarClock, Loader2, Play, Trash2 } from "lucide-react";
import {
  commentsTaskAction,
  fetchCommentsTasks,
  fetchSettings,
  saveSettings,
  type CommentsRun,
  type CommentsTasks,
  type SettingsView,
} from "../api";
import { toggledChannels } from "../components/CommentsPanel";
import type { CollectionSummary } from "../../../server/src/shared/schemas";

const origins: Record<CommentsRun["origin"], string> = {
  scheduled: "Planifiée",
  terminal: "Ligne de commande",
  interface: "Interface",
};
const dateTime = new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short" });
const when = (value: string | null) => (value ? dateTime.format(new Date(value)) : "—");

function duration(run: CommentsRun): string {
  const seconds = Math.max(0, Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function Outcome({ run }: { run: CommentsRun }) {
  if (run.exitCode !== 0)
    return (
      <span className="badge badge-error" title={run.error ?? run.failed.map((item) => item.error).join(" ")}>
        Erreur
      </span>
    );
  if (run.quotaStopped) return <span className="badge badge-queued">Quota épuisé</span>;
  return <span className="badge badge-done">Réussie</span>;
}

/** The daily comments collection: its schedule, a run on demand, and every past run. */
export function TasksPage({ collections }: { collections: CollectionSummary[] }) {
  const [settings, setSettings] = React.useState<SettingsView | null>(null);
  const [data, setData] = React.useState<CommentsTasks | null>(null);
  const [time, setTime] = React.useState("09:30");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const running = data?.current.running ?? false;

  const show = React.useCallback((next: CommentsTasks) => {
    setData(next);
    if (next.schedule) setTime(next.schedule.time);
  }, []);
  React.useEffect(() => {
    const controller = new AbortController();
    Promise.all([fetchCommentsTasks(controller.signal), fetchSettings(controller.signal)])
      .then(([tasks, nextSettings]) => {
        show(tasks);
        setSettings(nextSettings);
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [show]);
  // While a run started here is going, its output and the history are refreshed.
  React.useEffect(() => {
    if (!running) return;
    const timer = setInterval(
      () =>
        void fetchCommentsTasks()
          .then(setData)
          .catch(() => {}),
      2000,
    );
    return () => clearInterval(timer);
  }, [running]);

  async function act(action: Parameters<typeof commentsTaskAction>[0], body?: object) {
    setBusy(true);
    setError("");
    try {
      show(await commentsTaskAction(action, body));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Opération impossible.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleChannel(id: string, included: boolean) {
    if (!settings) return;
    setBusy(true);
    setError("");
    try {
      setSettings(
        await saveSettings({ commentChannels: toggledChannels(settings.commentChannels, id, included) }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Enregistrement impossible.");
    } finally {
      setBusy(false);
    }
  }

  const schedule = data?.schedule ?? null;
  const chosen = settings?.commentChannels.value ?? [];
  return (
    <section className="workbench tasks">
      <h2>Tâches planifiées</h2>
      <p className="muted">
        La collecte des commentaires YouTube tourne sans les modèles. Planifiée, elle est lancée chaque jour
        par ce serveur, qui doit donc être en marche à l’heure choisie ; s’il était arrêté, elle part peu
        après son redémarrage.
      </p>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {!data ? (
        !error && (
          <div className="empty">
            <Loader2 className="spin" size={18} /> Chargement…
          </div>
        )
      ) : (
        <>
          <div className="task-card">
            <div className="task-row">
              <CalendarClock size={18} />
              <strong>Collecte des commentaires</strong>
              <span className={schedule ? "badge badge-done" : "badge"}>
                {schedule ? `Chaque jour à ${schedule.time}` : "Non planifiée"}
              </span>
              {schedule && <span className="muted">Prochain lancement : {when(schedule.nextRunAt)}</span>}
            </div>
            <div className="task-row">
              <label htmlFor="task-time">Heure</label>
              <input
                id="task-time"
                type="time"
                value={time}
                onChange={(event) => setTime(event.target.value)}
              />
              <button disabled={busy || !time} onClick={() => void act("schedule", { time })}>
                <CalendarClock size={16} /> {schedule ? "Changer l’heure" : "Planifier chaque jour"}
              </button>
              {schedule && (
                <button className="ghost" disabled={busy} onClick={() => void act("unschedule")}>
                  <Trash2 size={16} /> Retirer la planification
                </button>
              )}
            </div>
            <div className="task-channels">
              <span className="settings-title">Chaînes collectées</span>
              {collections.length ? (
                <div className="settings-channels">
                  {collections.map((item) => (
                    <label key={item.id} className="checkline">
                      <input
                        type="checkbox"
                        checked={chosen.includes(item.id)}
                        disabled={busy || !settings}
                        onChange={(event) => void toggleChannel(item.id, event.target.checked)}
                      />
                      <span>
                        {item.name}{" "}
                        <span className="muted">
                          · {item.videoIds.length} vidéo{item.videoIds.length > 1 ? "s" : ""} listée
                          {item.videoIds.length > 1 ? "s" : ""}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              ) : (
                <p className="muted">Aucune chaîne dans la bibliothèque.</p>
              )}
              <p className="muted">
                Toutes les vidéos listées pour les chaînes cochées sont collectées, même celles qui ne sont
                pas transcrites ici. Sans chaîne cochée : toutes les vidéos transcrites ici.
              </p>
            </div>
            <div className="task-row">
              <button className="primary-action" disabled={busy || running} onClick={() => void act("run")}>
                {running ? <Loader2 className="spin" size={16} /> : <Play size={16} />}{" "}
                {running ? "Collecte en cours…" : "Lancer maintenant"}
              </button>
              <span className="muted">
                Collecte les chaînes cochées, puis envoie les fichiers à Ragator si son adresse est
                renseignée.
              </span>
            </div>
            {data.current.lines.length > 0 && (
              <pre className="task-output" aria-label="Sortie du dernier lancement de ce serveur">
                {data.current.lines.join("\n")}
              </pre>
            )}
          </div>
          <h2>Historique</h2>
          {!data.history.length ? (
            <div className="empty">Aucun lancement pour l’instant.</div>
          ) : (
            <div className="history-scroll">
              <table className="history">
                <thead>
                  <tr>
                    <th>Début</th>
                    <th>Durée</th>
                    <th>Origine</th>
                    <th>Périmètre</th>
                    <th>Vidéos</th>
                    <th>Recollectées</th>
                    <th>Commentaires</th>
                    <th>Échecs</th>
                    <th>Quota</th>
                    <th>Envoi à Ragator</th>
                    <th>Résultat</th>
                  </tr>
                </thead>
                <tbody>
                  {data.history.map((run) => (
                    <tr key={run.startedAt + run.origin}>
                      <td className="number">{when(run.startedAt)}</td>
                      <td className="number">{duration(run)}</td>
                      <td>{origins[run.origin]}</td>
                      <td>{run.video ?? (run.channels.join(", ") || "Vidéos transcrites")}</td>
                      <td className="number">{run.examined}</td>
                      <td className="number">{run.collected}</td>
                      <td className="number">{run.comments}</td>
                      <td className="number">{run.failed.length}</td>
                      <td className="number">{run.units}</td>
                      <td>
                        {run.sent
                          ? `${run.sent.nouvelle + run.sent.modifiée + run.sent.identique} envoyé(s)` +
                            (run.notSent > 0 ? `, ${run.notSent} en attente` : "")
                          : "Non configuré"}
                      </td>
                      <td>
                        <Outcome run={run} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
