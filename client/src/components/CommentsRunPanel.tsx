import React from "react";
import { Loader2, MessageSquare } from "lucide-react";
import type { CommentsTasks } from "../api";
import { commentsProgress } from "../commentsProgress";
import { routeHref } from "../router";

const origins = { scheduled: "planifiée", terminal: "ligne de commande", interface: "lancée ici" };

/** The comments collection in progress (or the last one this server ran), with its journal. */
export function CommentsRunPanel({ current }: { current: CommentsTasks["current"] }) {
  const progress = commentsProgress(current.lines);
  const output = React.useRef<HTMLPreElement>(null);
  // Like a terminal: the journal follows its last line.
  React.useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [current.lines.length]);
  return (
    <section className="workbench">
      <div className="run-panel">
        <div className="run-heading">
          {current.running ? <Loader2 className="spin" size={18} /> : <MessageSquare size={18} />}
          <strong>
            {current.running ? "Collecte des commentaires en cours" : "Dernière collecte des commentaires"}
            {progress ? ` · ${progress.done}/${progress.total}` : ""}
          </strong>
          {current.origin && <span>{origins[current.origin]}</span>}
          <a className="button" href={routeHref({ page: "tasks" })}>
            Planification et historique
          </a>
        </div>
        {current.running && <progress max={Math.max(1, progress?.total ?? 1)} value={progress?.done ?? 0} />}
      </div>
      <pre ref={output} className="task-output comments-journal" aria-label="Journal de la collecte">
        {current.lines.join("\n")}
      </pre>
    </section>
  );
}
