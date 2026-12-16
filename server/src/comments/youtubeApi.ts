/**
 * Minimal client for the official YouTube Data API v3, read with a plain API key.
 * Comments are read here rather than through yt-dlp: thousands of comment requests a day would
 * get the machine throttled for video downloads too.
 *
 * The key travels as a query parameter, so no URL is ever logged or put in an error message, and
 * every message built from a response or an exception goes through `redact`.
 */

const API_ROOT = "https://www.googleapis.com/youtube/v3/";
/** Waits before the second, third and fourth attempt of a call answered by 5xx, 429 or a rate limit. */
const RETRY_DELAYS_MS = [1000, 2000, 4000];
const REQUEST_TIMEOUT_MS = 30000;

/** Daily quota spent: nothing more will be answered before the reset (midnight, Pacific time). */
const QUOTA_REASONS = new Set(["quotaExceeded", "dailyLimitExceeded"]);
/** Short-term rate limits, answered 403 as well as 429: worth a short retry. */
const RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "userRequestsExceedRateLimit"]);
/** The key itself is refused: no other call can succeed. */
const KEY_REASONS: Record<string, string> = {
  keyInvalid: "YouTube refuse la clé d’API YouTube : elle n’est pas valide.",
  API_KEY_INVALID: "YouTube refuse la clé d’API YouTube : elle n’est pas valide.",
  keyExpired: "YouTube refuse la clé d’API YouTube : elle a expiré.",
  accessNotConfigured:
    "L’API « YouTube Data API v3 » n’est pas activée dans le projet Google Cloud de la clé d’API YouTube.",
  SERVICE_DISABLED:
    "L’API « YouTube Data API v3 » n’est pas activée dans le projet Google Cloud de la clé d’API YouTube.",
  API_KEY_SERVICE_BLOCKED:
    "Les restrictions de la clé d’API YouTube n’autorisent pas l’API « YouTube Data API v3 ».",
  ipRefererBlocked:
    "Les restrictions de la clé d’API YouTube (adresse IP ou site référent) refusent cette machine.",
  API_KEY_IP_ADDRESS_BLOCKED: "Les restrictions de la clé d’API YouTube (adresse IP) refusent cette machine.",
  API_KEY_HTTP_REFERRER_BLOCKED:
    "La clé d’API YouTube est réservée à des sites web (restriction par référent) : créez une clé sans cette restriction.",
};

export type YoutubeFailureKind =
  /** Daily quota spent: stop the run, the next one resumes. */
  | "quota"
  /** Key refused: stop the run. */
  | "key"
  | "commentsDisabled"
  | "videoNotFound"
  /** Anything else: this video failed, the others can go on. */
  | "other";

export class YoutubeApiError extends Error {
  constructor(
    public readonly kind: YoutubeFailureKind,
    message: string,
  ) {
    super(message);
    this.name = "YoutubeApiError";
  }
}

export type YoutubeResource = "videos" | "commentThreads" | "comments";

export interface YoutubeApi {
  /** One list call (1 quota unit per attempt). Returns the parsed JSON body. */
  get(resource: YoutubeResource, params: Record<string, string>): Promise<unknown>;
  /** Quota units spent so far: every attempt sent counts, as YouTube bills failed requests too. */
  units(): number;
  /** Removes the key from any text bound for a log or an error message. */
  redact(text: string): string;
}

export function createYoutubeApi(options: {
  apiKey: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}): YoutubeApi {
  const { apiKey } = options;
  const request = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let units = 0;

  const redact = (text: string) =>
    apiKey ? text.split(apiKey).join("***").split(encodeURIComponent(apiKey)).join("***") : text;

  async function get(resource: YoutubeResource, params: Record<string, string>): Promise<unknown> {
    const url = new URL(API_ROOT + resource);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    url.searchParams.set("key", apiKey);
    for (let attempt = 0; ; attempt++) {
      const retry = attempt < RETRY_DELAYS_MS.length;
      units++;
      let response: Response;
      try {
        response = await request(url, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        if (retry) {
          await sleep(RETRY_DELAYS_MS[attempt]);
          continue;
        }
        throw new YoutubeApiError(
          "other",
          redact(`YouTube est injoignable (${error instanceof Error ? error.message : String(error)}).`),
        );
      }
      if (response.ok) {
        try {
          return await response.json();
        } catch {
          throw new YoutubeApiError("other", "Réponse de YouTube illisible (" + resource + ").");
        }
      }
      const failure = await readFailure(response);
      const rateLimited =
        response.status === 429 || failure.reasons.some((reason) => RATE_REASONS.has(reason));
      const quota = failure.reasons.some((reason) => QUOTA_REASONS.has(reason));
      if (!quota && (response.status >= 500 || rateLimited) && retry) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      if (quota)
        throw new YoutubeApiError("quota", "Quota quotidien de l’API YouTube épuisé pour cette clé.");
      const keyReason = failure.reasons.find((reason) => reason in KEY_REASONS);
      if (keyReason) throw new YoutubeApiError("key", KEY_REASONS[keyReason]);
      if (failure.reasons.includes("commentsDisabled"))
        throw new YoutubeApiError("commentsDisabled", "Commentaires désactivés.");
      if (failure.reasons.includes("videoNotFound"))
        throw new YoutubeApiError("videoNotFound", "Vidéo introuvable sur YouTube.");
      throw new YoutubeApiError(
        "other",
        redact(
          `YouTube a répondu ${response.status}` +
            (failure.reasons.length ? ` (${failure.reasons.join(", ")})` : "") +
            (failure.message ? ` : ${failure.message.slice(0, 300)}` : "") +
            ` [${resource}]`,
        ),
      );
    }
  }

  return { get, units: () => units, redact };
}

/** Reasons and message of a Google API error body; an unreadable body gives none. */
async function readFailure(response: Response): Promise<{ reasons: string[]; message: string }> {
  try {
    const body = (await response.json()) as {
      error?: {
        message?: unknown;
        errors?: Array<{ reason?: unknown }>;
        details?: Array<{ reason?: unknown }>;
      };
    };
    const entries = [...(body.error?.errors ?? []), ...(body.error?.details ?? [])];
    return {
      reasons: [
        ...new Set(entries.map((entry) => entry?.reason).filter((reason) => typeof reason === "string")),
      ] as string[],
      message: typeof body.error?.message === "string" ? body.error.message : "",
    };
  } catch {
    return { reasons: [], message: "" };
  }
}
