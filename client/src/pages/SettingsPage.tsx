import React from "react";
import { Check, Loader2 } from "lucide-react";
import { fetchSettings, saveSettings, type SettingsUpdate, type SettingsView } from "../api";

const sourceLabels = { settings: "Dans les réglages", env: "Dans .env" };

function Source({ source }: { source: SettingsView["ragatorUrl"]["source"] }) {
  return (
    <span className={source ? "badge badge-done" : "badge"}>{source ? sourceLabels[source] : "Vide"}</span>
  );
}

/**
 * Settings of the comments collection (`npm run comments`). The key and the password are write-only:
 * the server tells whether they are set, and their fields always start empty.
 */
export function SettingsPage() {
  const [view, setView] = React.useState<SettingsView | null>(null);
  const [apiKey, setApiKey] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [saved, setSaved] = React.useState(false);

  const show = React.useCallback((next: SettingsView) => {
    setView(next);
    setUrl(next.ragatorUrl.value);
    setApiKey("");
    setPassword("");
  }, []);
  React.useEffect(() => {
    const controller = new AbortController();
    fetchSettings(controller.signal)
      .then(show)
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [show]);

  async function send(update: SettingsUpdate) {
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      show(await saveSettings(update));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Enregistrement impossible.");
    } finally {
      setBusy(false);
    }
  }
  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!view) return;
    const update: SettingsUpdate = {};
    if (apiKey.trim()) update.youtubeApiKey = apiKey.trim();
    if (password) update.ragatorPassword = password;
    const address = url.trim();
    if (address !== view.ragatorUrl.value) {
      if (address) update.ragatorUrl = address;
      // An emptied field removes the address saved here; one that comes from .env stays there.
      else if (view.ragatorUrl.source === "settings") update.ragatorUrl = null;
    }
    if (Object.keys(update).length) void send(update);
    else setUrl(view.ragatorUrl.value);
  }

  return (
    <section className="workbench settings">
      <div className="settings-head">
        <h2>Réglages</h2>
        <p className="muted">
          Clé et adresses de la collecte des commentaires YouTube ; les chaînes à collecter se choisissent
          dans la page Tâches ou sur la page de chaque chaîne. Ces valeurs restent sur cette machine, dans{" "}
          <code>settings.local.json</code>, et remplacent celles du fichier <code>.env</code>.
        </p>
      </div>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {!view ? (
        !error && (
          <div className="empty">
            <Loader2 className="spin" size={18} /> Chargement…
          </div>
        )
      ) : (
        <form onSubmit={submit} autoComplete="off">
          <div className="settings-field">
            <div className="settings-label">
              <label htmlFor="settings-api-key">Clé d’API YouTube</label>
              <Source source={view.youtubeApiKey.source} />
              {view.youtubeApiKey.source === "settings" && (
                <button
                  type="button"
                  className="link-button small"
                  disabled={busy}
                  onClick={() => void send({ youtubeApiKey: null })}
                >
                  Retirer
                </button>
              )}
            </div>
            <input
              id="settings-api-key"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              placeholder={
                view.youtubeApiKey.set ? "Saisir une nouvelle clé pour la remplacer" : "Coller la clé"
              }
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
            <p className="muted">
              Clé « YouTube Data API v3 » créée dans Google Cloud (étapes dans le README). Elle n’est jamais
              réaffichée.
            </p>
          </div>
          <div className="settings-field">
            <div className="settings-label">
              <label htmlFor="settings-ragator-url">Adresse de Ragator</label>
              <Source source={view.ragatorUrl.source} />
            </div>
            <input
              id="settings-ragator-url"
              type="url"
              inputMode="url"
              spellCheck={false}
              placeholder="http://adresse-du-nas:port"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
            <p className="muted">
              Les fichiers de commentaires y sont envoyés après chaque collecte. Sans adresse, rien n’est
              envoyé.
            </p>
          </div>
          <div className="settings-field">
            <div className="settings-label">
              <label htmlFor="settings-ragator-password">Mot de passe de Ragator</label>
              <Source source={view.ragatorPassword.source} />
              {view.ragatorPassword.source === "settings" && (
                <button
                  type="button"
                  className="link-button small"
                  disabled={busy}
                  onClick={() => void send({ ragatorPassword: null })}
                >
                  Retirer
                </button>
              )}
            </div>
            <input
              id="settings-ragator-password"
              type="password"
              autoComplete="new-password"
              placeholder={
                view.ragatorPassword.set ? "Saisir un nouveau mot de passe pour le remplacer" : "Facultatif"
              }
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <p className="muted">Seulement si Ragator en demande un.</p>
          </div>
          <div className="settings-actions">
            <button type="submit" className="primary-action" disabled={busy}>
              {busy ? <Loader2 className="spin" size={16} /> : <Check size={16} />} Enregistrer
            </button>
            {saved && (
              <span className="muted" role="status">
                Réglages enregistrés.
              </span>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
