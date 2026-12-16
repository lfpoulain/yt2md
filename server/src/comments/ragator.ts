/**
 * Hands comments files to a Ragator instance through its existing upload route, then asks it to
 * ingest them. No `Origin` header is ever set: Ragator treats a request that announces an origin
 * as coming from a web page.
 */

/** Ragator refuses an upload body above 16 MiB. */
export const RAGATOR_MAX_BODY_BYTES = 16 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 120000;
const UPLOAD_STATUSES = ["nouvelle", "modifiée", "identique"] as const;
export type RagatorUploadStatus = (typeof UPLOAD_STATUSES)[number];

export interface RagatorTarget {
  url: string;
  password: string;
  fetch?: typeof fetch;
}

export type RagatorUploadOutcome =
  | { kind: "sent"; status: RagatorUploadStatus }
  /** The body would exceed Ragator's limit: nothing was sent. */
  | { kind: "tooLarge"; bytes: number }
  /** Ragator read the file and rejected its content. */
  | { kind: "refused"; issues: string[] }
  /** Ragator could not be reached or refused the request itself: the next files would fail too. */
  | { kind: "unreachable"; message: string };

function headers(target: RagatorTarget): Record<string, string> {
  return {
    "Content-Type": "application/json",
    // Ragator checks the password only; the user name is free.
    ...(target.password
      ? { Authorization: "Basic " + Buffer.from("yt2md:" + target.password, "utf8").toString("base64") }
      : {}),
  };
}

async function post(target: RagatorTarget, route: string, body: string): Promise<Response> {
  return (target.fetch ?? fetch)(target.url + route, {
    method: "POST",
    headers: headers(target),
    body,
    // A redirect would turn the POST into a GET: report it instead of following it.
    redirect: "manual",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
}

async function failureMessage(response: Response): Promise<string> {
  if (response.status === 401)
    return "Ragator refuse le mot de passe (page Réglages, ou RAGATOR_PASSWORD dans .env).";
  if (response.status >= 300 && response.status < 400)
    return `Ragator redirige la requête (${response.status}) : indiquez son adresse finale dans les réglages.`;
  let detail = "";
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string") detail = " : " + body.error.slice(0, 200);
  } catch {
    // Not JSON: the status alone is reported.
  }
  return `Ragator a répondu ${response.status}${detail}.`;
}

const unreachable = (error: unknown): RagatorUploadOutcome => ({
  kind: "unreachable",
  message: `Ragator est injoignable (${error instanceof Error ? error.message : String(error)}).`,
});

export async function uploadToRagator(
  target: RagatorTarget,
  name: string,
  content: string,
): Promise<RagatorUploadOutcome> {
  const body = JSON.stringify({ name, content });
  const bytes = Buffer.byteLength(body, "utf8");
  if (bytes > RAGATOR_MAX_BODY_BYTES) return { kind: "tooLarge", bytes };
  let response: Response;
  try {
    response = await post(target, "/api/admin/upload", body);
  } catch (error) {
    return unreachable(error);
  }
  if (response.status === 413) return { kind: "tooLarge", bytes };
  if (response.status !== 200) return { kind: "unreachable", message: await failureMessage(response) };
  let result: { ok?: unknown; kind?: unknown; status?: unknown; issues?: unknown };
  try {
    result = (await response.json()) as typeof result;
  } catch {
    return { kind: "unreachable", message: "Réponse de Ragator illisible." };
  }
  if (result.ok !== true) {
    const issues = Array.isArray(result.issues)
      ? result.issues.filter((issue): issue is string => typeof issue === "string").slice(0, 8)
      : [];
    return { kind: "refused", issues: issues.length ? issues : ["fichier refusé sans explication"] };
  }
  // A Ragator that predates comments files would file this one as a video: never report it as sent.
  if (result.kind !== "comments")
    return {
      kind: "refused",
      issues: ["cette version de Ragator ne reconnaît pas les fichiers de commentaires"],
    };
  const status = UPLOAD_STATUSES.find((value) => value === result.status);
  if (!status) return { kind: "unreachable", message: "Réponse de Ragator inattendue." };
  return { kind: "sent", status };
}

/** Asks Ragator to ingest what was uploaded, after the update in progress if there is one. */
export async function requestRagatorUpdate(target: RagatorTarget): Promise<string | null> {
  try {
    const response = await post(target, "/api/admin/update", JSON.stringify({ afterCurrent: true }));
    return response.status === 202 ? null : await failureMessage(response);
  } catch (error) {
    return `Ragator est injoignable (${error instanceof Error ? error.message : String(error)}).`;
  }
}
