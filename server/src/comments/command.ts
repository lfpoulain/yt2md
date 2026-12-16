import fs from "node:fs/promises";
import path from "node:path";
import { ZodError } from "zod";
import type { AppConfig } from "../config.js";
import { atomicWrite } from "../shared/files.js";
import { CommentsDocumentSchema, type CommentsDocument } from "../shared/schemas.js";
import { createCollectionStore } from "../api/collections.js";
import type { CollectionSummary } from "../shared/schemas.js";
import { collectVideoComments, readCommentCounts } from "./collect.js";
import { appendCommentsRun, type CommentsRun } from "./history.js";
import {
  requestRagatorUpdate,
  uploadToRagator,
  type RagatorTarget,
  type RagatorUploadStatus,
} from "./ragator.js";
import { commentsStatePath, readCommentsState, writeCommentsState, type VideoState } from "./state.js";
import { createYoutubeApi, YoutubeApiError } from "./youtubeApi.js";

/** A video whose counter did not move is read again after this long: edits and deletions keep the count. */
const RECHECK_DAYS = 30;
const VIDEO_FILE = /^video--([A-Za-z0-9_-]{11})\.json$/;
const COMMENTS_FILE = /^comments--([A-Za-z0-9_-]{11})\.json$/;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

const USAGE = [
  "Usage : npm run comments [-- options]",
  "  --channel <nom ou id>  seulement les vidéos de cette chaîne de la bibliothèque (répétable)",
  "  --video <id>   une seule vidéo, relue même si rien n’a changé",
  "  --dry-run      dit ce qui serait collecté, sans rien écrire ni envoyer",
  "  --send-all     renvoie à Ragator tous les fichiers de commentaires existants",
].join("\n");

const MISSING_KEY =
  "Clé absente : enregistrez la clé d’API « YouTube Data API v3 » dans la page Réglages de l’interface, " +
  "ou ajoutez YOUTUBE_API_KEY=… dans le fichier .env (voir la section « Commentaires YouTube » du README). " +
  "Aucun appel n’a été fait.";

export interface CommentsCommandDeps {
  config: Pick<
    AppConfig,
    | "outputDir"
    | "cacheDir"
    | "logsDir"
    | "youtubeApiKey"
    | "ragatorUrl"
    | "ragatorPassword"
    | "commentChannels"
  >;
  /** Who started the run, for the history; the command line when absent. */
  origin?: CommentsRun["origin"];
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  log?: (line: string) => void;
}

interface Options {
  channels: string[];
  video: string | null;
  dryRun: boolean;
  sendAll: boolean;
  help: boolean;
}

function parseOptions(argv: string[]): Options | string {
  const options: Options = { channels: [], video: null, dryRun: false, sendAll: false, help: false };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "--dry-run") options.dryRun = true;
    else if (argument === "--send-all") options.sendAll = true;
    else if (argument === "--help" || argument === "-h") options.help = true;
    else if (argument === "--channel" || argument.startsWith("--channel=")) {
      const value = argument === "--channel" ? argv[++index] : argument.slice("--channel=".length);
      if (!value?.trim()) return "--channel attend le nom ou l’identifiant d’une chaîne de la bibliothèque.";
      options.channels.push(value.trim());
    } else if (argument === "--video" || argument.startsWith("--video=")) {
      const value = argument === "--video" ? argv[++index] : argument.slice("--video=".length);
      if (!value || !VIDEO_ID.test(value))
        return "--video attend un identifiant de vidéo YouTube (11 caractères).";
      options.video = value;
    } else return "Option inconnue : " + argument;
  }
  return options;
}

async function listIds(directory: string, pattern: RegExp): Promise<string[]> {
  let names: string[];
  try {
    names = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names
    .map((name) => pattern.exec(name)?.[1])
    .filter((id): id is string => id !== undefined)
    .sort();
}

const plural = (count: number, singular: string, many = singular + "s") =>
  `${count} ${count > 1 ? many : singular}`;
const shownCount = (count: number | null) => (count === null ? "absent" : String(count));

/** Why a video must be read again, or null when nothing moved since its last collection. */
function reasonToCollect(
  entry: VideoState | undefined,
  count: number | null,
  hasFile: boolean,
  now: number,
): string | null {
  if (!entry) return hasFile ? "pas d’état local pour ce fichier" : "jamais collectée";
  if (entry.status === "collected" && !hasFile) return "fichier de commentaires absent";
  if (entry.commentCount !== count)
    return `compteur ${shownCount(entry.commentCount)} → ${shownCount(count)}`;
  if (now - Date.parse(entry.checkedAt) > RECHECK_DAYS * 86400000)
    return `dernière collecte de plus de ${RECHECK_DAYS} jours`;
  return null;
}

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

/** A library collection by its ID, its name, or a part of its name when only one matches. */
function findCollection(collections: CollectionSummary[], wanted: string): CollectionSummary | string {
  const exact = collections.filter((item) => item.id === wanted || fold(item.name) === fold(wanted));
  const matches = exact.length ? exact : collections.filter((item) => fold(item.name).includes(fold(wanted)));
  if (matches.length === 1) return matches[0];
  const known = collections.map((item) => `${item.name} (${item.id})`).join(", ") || "aucune";
  return matches.length
    ? `Plusieurs chaînes correspondent à « ${wanted} » : ${matches.map((item) => item.name).join(", ")}.`
    : `Chaîne « ${wanted} » absente de la bibliothèque. Chaînes connues : ${known}.`;
}

function describe(error: unknown): string {
  if (error instanceof ZodError)
    return (
      "fichier de commentaires invalide : " +
      error.issues
        .slice(0, 3)
        .map((issue) => (issue.path.length ? issue.path.join(".") + " " : "") + issue.message)
        .join(" ; ")
    );
  return error instanceof Error ? error.message : String(error);
}

const EMPTY_RUN = {
  channels: [],
  examined: 0,
  collected: 0,
  comments: 0,
  unchanged: 0,
  disabled: 0,
  unavailable: 0,
  failed: [],
  notReached: 0,
  quotaStopped: false,
  units: 0,
  sent: null,
  notSent: 0,
  exitCode: 1,
} satisfies Partial<CommentsRun>;

/**
 * `npm run comments`: collects the public YouTube comments of the exported videos into
 * outputs/comments--<id>.json, then hands the new files to Ragator. Returns the process exit code.
 */
export async function runCommentsCommand(argv: string[], deps: CommentsCommandDeps): Promise<number> {
  const { config } = deps;
  const log = deps.log ?? ((line: string) => console.log(line));
  const now = deps.now ?? (() => new Date());
  const options = parseOptions(argv);
  if (typeof options === "string") {
    log(options + "\n" + USAGE);
    return 1;
  }
  if (options.help) {
    log(USAGE);
    return 0;
  }
  const origin = deps.origin ?? "terminal";
  /** A run that could not even start still shows in the history, with its reason. */
  const refuse = async (error: string, startedAt = now().toISOString()) => {
    log(error);
    if (!options.dryRun)
      await appendCommentsRun(config.logsDir, {
        ...EMPTY_RUN,
        startedAt,
        finishedAt: now().toISOString(),
        origin,
        video: options.video,
        error,
      });
    return 1;
  };
  if (!config.youtubeApiKey && !options.dryRun) return refuse(MISSING_KEY);

  const api = createYoutubeApi({ apiKey: config.youtubeApiKey, fetch: deps.fetch, sleep: deps.sleep });
  try {
    return await run(options, { ...deps, origin }, api, log, now, refuse);
  } catch (error) {
    return refuse("Arrêt sur une erreur inattendue : " + api.redact(describe(error)));
  }
}

async function run(
  options: Options,
  { config, fetch: request, origin }: CommentsCommandDeps,
  api: ReturnType<typeof createYoutubeApi>,
  log: (line: string) => void,
  now: () => Date,
  refuse: (error: string, startedAt?: string) => Promise<number>,
): Promise<number> {
  const startedAt = now().toISOString();
  const exported = await listIds(config.outputDir, VIDEO_FILE);
  // Scope: the chosen library channels (every video listed for them, transcribed here or not),
  // otherwise every transcribed video.
  const collections = await createCollectionStore(config.outputDir).list();
  const chosen: CollectionSummary[] = [];
  for (const wanted of options.channels.length ? options.channels : config.commentChannels) {
    const found = findCollection(collections, wanted);
    if (typeof found === "string") return refuse(found, startedAt);
    if (!chosen.includes(found)) chosen.push(found);
  }
  for (const channel of chosen)
    log(
      `Chaîne : ${channel.name} (${plural(channel.videoIds.length, "vidéo listée", "vidéos listées")})` +
        (channel.complete
          ? ""
          : " — liste incomplète : ouvrez la chaîne dans l’interface et chargez-la en entier."),
    );
  const scope = chosen.length ? [...new Set(chosen.flatMap((item) => item.videoIds))].sort() : exported;
  if (
    options.video &&
    !exported.includes(options.video) &&
    !collections.some((item) => item.videoIds.includes(options.video!))
  ) {
    log(
      `La vidéo ${options.video} n’est ni transcrite dans ${config.outputDir} ni listée dans une chaîne de la bibliothèque.`,
    );
    return 1;
  }
  const videoIds = options.video ? [options.video] : scope;
  const withFile = new Set(await listIds(config.outputDir, COMMENTS_FILE));
  const stateFile = commentsStatePath(config.cacheDir);
  const { state, damaged } = await readCommentsState(stateFile);
  if (damaged) log("État des collectes illisible : toutes les vidéos seront relues.");

  if (!config.youtubeApiKey)
    return localEstimate(videoIds, withFile, state.videos, config.outputDir, log, now);
  if (videoIds.length === 0)
    log(
      chosen.length
        ? "Aucune vidéo listée pour ces chaînes."
        : "Aucune vidéo exportée dans " + config.outputDir + ".",
    );

  // 1. Counters: one cheap call per 50 videos tells which ones moved.
  let fatal: string | null = null;
  let quotaStopped = false;
  const counted = new Set<string>();
  const counts = new Map<string, number | null>();
  try {
    await readCommentCounts(api, videoIds, (batch, batchCounts) => {
      for (const id of batch) counted.add(id);
      for (const [id, count] of batchCounts) counts.set(id, count);
    });
  } catch (error) {
    if (error instanceof YoutubeApiError && error.kind === "quota") quotaStopped = true;
    else fatal = "Lecture des compteurs impossible : " + api.redact(describe(error));
  }

  // 2. Plan: never collected first, then the oldest collections, so an interrupted run resumes fairly.
  const queue: Array<{ id: string; reason: string; count: number | null; age: number }> = [];
  const unavailable: string[] = [];
  const disabled: string[] = [];
  let unchanged = 0;
  for (const id of videoIds) {
    if (!counted.has(id)) continue;
    if (!counts.has(id)) {
      unavailable.push(id);
      continue;
    }
    const count = counts.get(id) ?? null;
    const entry = state.videos[id];
    const reason = options.video
      ? "demandée par --video"
      : reasonToCollect(entry, count, withFile.has(id), now().getTime());
    if (reason !== null) queue.push({ id, reason, count, age: entry ? Date.parse(entry.checkedAt) : 0 });
    else if (entry?.status === "disabled") disabled.push(id);
    else unchanged++;
  }
  queue.sort((a, b) => a.age - b.age);
  let notReached = videoIds.length - counted.size;

  // 3. Collection.
  const collected: Array<{ id: string; comments: number }> = [];
  const failed: Array<{ id: string; error: string }> = [];
  if (options.dryRun) {
    for (const item of queue) log(`${item.id} : à collecter (${item.reason})`);
  } else if (!fatal) {
    for (const [index, item] of queue.entries()) {
      const { id } = item;
      const label = `[${index + 1}/${queue.length}] ${id}`;
      const unitsBefore = api.units();
      const fetchedAt = now().toISOString();
      try {
        const result = await collectVideoComments(api, id);
        // complete: true is only ever written here, after every page was read without error.
        const document: CommentsDocument = CommentsDocumentSchema.parse({
          schemaVersion: "1.0",
          videoId: id,
          fetchedAt,
          complete: true,
          comments: result.comments,
        });
        await atomicWrite(
          path.join(config.outputDir, `comments--${id}.json`),
          JSON.stringify(document, null, 2) + "\n",
        );
        state.videos[id] = {
          status: "collected",
          commentCount: item.count,
          checkedAt: fetchedAt,
          pendingSend: true,
        };
        await writeCommentsState(stateFile, state);
        withFile.add(id);
        collected.push({ id, comments: document.comments.length });
        log(
          `${label} : ${plural(document.comments.length, "commentaire")}, ` +
            `${plural(api.units() - unitsBefore, "unité")} (${item.reason})`,
        );
      } catch (error) {
        const kind = error instanceof YoutubeApiError ? error.kind : "other";
        if (kind === "quota") {
          // Nothing is written for this video: its previous file, if any, stays as it was.
          quotaStopped = true;
          notReached += queue.length - index;
          log(`${label} : quota épuisé, collecte interrompue.`);
          break;
        }
        if (kind === "key") {
          fatal = describe(error);
          notReached += queue.length - index;
          break;
        }
        if (kind === "commentsDisabled") {
          state.videos[id] = {
            status: "disabled",
            commentCount: item.count,
            checkedAt: fetchedAt,
            pendingSend: state.videos[id]?.pendingSend,
          };
          await writeCommentsState(stateFile, state);
          disabled.push(id);
          log(`${label} : commentaires désactivés, aucun fichier écrit.`);
        } else if (kind === "videoNotFound") {
          unavailable.push(id);
          log(`${label} : vidéo introuvable sur YouTube.`);
        } else {
          const message = api.redact(describe(error));
          failed.push({ id, error: message });
          log(`${label} : échec, fichier précédent conservé. ${message}`);
        }
      }
    }
  }

  // 4. Ragator: every file it has not accepted yet, including those of an earlier run whose send failed.
  const sent: Record<RagatorUploadStatus, number> = { nouvelle: 0, modifiée: 0, identique: 0 };
  const tooLarge: string[] = [];
  const refused: Array<{ id: string; issues: string[] }> = [];
  let sendError: string | null = null;
  let updateRequested = false;
  let pending: string[] = [];
  if (!options.dryRun) {
    pending = [...withFile].sort().filter((id) => options.sendAll || state.videos[id]?.pendingSend === true);
    // Only the videos of this run's scope: a comments file of another channel, or one whose video
    // was removed, is left alone.
    pending = pending.filter((id) => (options.video ? id === options.video : scope.includes(id)));
    if (!config.ragatorUrl) {
      if (options.sendAll)
        sendError = "--send-all demande l’adresse de Ragator (page Réglages, ou RAGATOR_URL dans .env).";
    } else if (pending.length > 0) {
      const target: RagatorTarget = {
        url: config.ragatorUrl,
        password: config.ragatorPassword,
        fetch: request,
      };
      const secret = (text: string) =>
        config.ragatorPassword ? text.split(config.ragatorPassword).join("***") : text;
      for (const id of pending) {
        const name = `comments--${id}.json`;
        const outcome = await uploadToRagator(
          target,
          name,
          await fs.readFile(path.join(config.outputDir, name), "utf8"),
        );
        if (outcome.kind === "unreachable") {
          sendError = secret(outcome.message);
          break;
        }
        if (outcome.kind === "tooLarge") {
          tooLarge.push(id);
          log(
            `${name} : trop gros pour Ragator (${Math.ceil(outcome.bytes / 1048576)} Mio, limite 16), non envoyé.`,
          );
        } else if (outcome.kind === "refused") {
          refused.push({ id, issues: outcome.issues });
          log(`${name} : refusé par Ragator. ${secret(outcome.issues.join(" ; "))}`);
        } else {
          sent[outcome.status]++;
          if (state.videos[id]) state.videos[id].pendingSend = false;
        }
      }
      await writeCommentsState(stateFile, state);
      if (sent.nouvelle + sent.modifiée > 0) {
        const error = await requestRagatorUpdate(target);
        if (error) sendError = sendError ?? "Mise à jour de Ragator non lancée : " + secret(error);
        else updateRequested = true;
      }
    }
  }

  // 5. Report.
  const sentTotal = sent.nouvelle + sent.modifiée + sent.identique;
  const lines = [
    "",
    options.dryRun ? "Bilan (essai à blanc : rien n’a été écrit ni envoyé)" : "Bilan des commentaires",
    `  Vidéos examinées : ${videoIds.length}`,
    options.dryRun
      ? `  À collecter : ${queue.length} (au moins ${plural(
          queue.reduce((total, item) => total + Math.max(1, Math.ceil((item.count ?? 0) / 100)), 0),
          "unité",
        )} de quota, plus une par fil de plus de 5 réponses)`
      : `  Recollectées : ${collected.length} (${plural(
          collected.reduce((total, item) => total + item.comments, 0),
          "commentaire",
        )})`,
    `  Inchangées : ${unchanged}`,
    `  Commentaires désactivés : ${disabled.length}` + (disabled.length ? ` (${disabled.join(", ")})` : ""),
    `  Introuvables sur YouTube : ${unavailable.length}` +
      (unavailable.length ? ` (${unavailable.join(", ")})` : ""),
    `  En échec : ${failed.length}` + (failed.length ? ` (${failed.map((item) => item.id).join(", ")})` : ""),
  ];
  if (quotaStopped)
    lines.push(
      `  Quota quotidien épuisé : ${plural(notReached, "vidéo")} non ${notReached > 1 ? "traitées" : "traitée"}, ` +
        "reprise au prochain lancement (le quota repart à minuit, heure du Pacifique).",
    );
  else if (notReached > 0) lines.push(`  Non traitées : ${notReached}`);
  lines.push(`  Unités de quota consommées : ${api.units()}`);
  if (!options.dryRun) {
    if (!config.ragatorUrl) lines.push("  Envoi à Ragator : non configuré (adresse de Ragator absente)");
    else {
      lines.push(
        `  Fichiers envoyés à Ragator : ${sentTotal}` +
          (sentTotal
            ? ` (${sent.nouvelle} nouveaux, ${sent.modifiée} modifiés, ${sent.identique} identiques)`
            : "") +
          (updateRequested ? ", mise à jour demandée" : ""),
      );
      if (tooLarge.length)
        lines.push(`  Trop gros pour Ragator (plus de 16 Mio), non envoyés : ${tooLarge.join(", ")}`);
      if (refused.length) lines.push(`  Refusés par Ragator : ${refused.map((item) => item.id).join(", ")}`);
      const waiting = pending.length - sentTotal - tooLarge.length - refused.length;
      if (waiting > 0) lines.push(`  En attente d’envoi : ${waiting} (repris au prochain lancement)`);
    }
  }
  if (sendError) lines.push("  Envoi à Ragator interrompu : " + sendError);
  if (fatal) lines.push("  Arrêt : " + fatal);
  log(lines.join("\n"));
  const exitCode = failed.length > 0 || refused.length > 0 || sendError !== null || fatal !== null ? 1 : 0;
  if (!options.dryRun)
    await appendCommentsRun(config.logsDir, {
      startedAt,
      finishedAt: now().toISOString(),
      origin: origin ?? "terminal",
      channels: chosen.map((item) => item.name),
      video: options.video,
      examined: videoIds.length,
      collected: collected.length,
      comments: collected.reduce((total, item) => total + item.comments, 0),
      unchanged,
      disabled: disabled.length,
      unavailable: unavailable.length,
      failed,
      notReached,
      quotaStopped,
      units: api.units(),
      sent: config.ragatorUrl ? sent : null,
      notSent: pending.length - sentTotal,
      error: fatal ?? sendError,
      exitCode,
    });
  return exitCode;
}

/**
 * Dry run without a key: no call is possible, so the plan comes from the local files alone, with
 * the comment counts noted when each video was transcribed as a rough measure of the quota needed.
 */
async function localEstimate(
  videoIds: string[],
  withFile: Set<string>,
  entries: Record<string, VideoState>,
  outputDir: string,
  log: (line: string) => void,
  now: () => Date,
): Promise<number> {
  let toCollect = 0;
  let toCheck = 0;
  let comments = 0;
  let units = Math.ceil(videoIds.length / 50);
  for (const id of videoIds) {
    const entry = entries[id];
    const stale = entry && now().getTime() - Date.parse(entry.checkedAt) > RECHECK_DAYS * 86400000;
    if (entry && !stale && (entry.status === "disabled" || withFile.has(id))) {
      toCheck++;
      continue;
    }
    toCollect++;
    let known = 0;
    try {
      const document = JSON.parse(await fs.readFile(path.join(outputDir, `video--${id}.json`), "utf8")) as {
        publicStats?: { comments?: unknown };
      };
      if (typeof document.publicStats?.comments === "number") known = document.publicStats.comments;
    } catch {
      // Unreadable export: counted as one call.
    }
    comments += known;
    units += Math.max(1, Math.ceil(known / 100));
  }
  log(
    [
      "Essai à blanc sans clé d’API YouTube : estimation locale, aucun appel à YouTube.",
      `  Vidéos exportées : ${videoIds.length}`,
      `  À collecter (jamais collectées, fichier absent ou collecte de plus de ${RECHECK_DAYS} jours) : ${toCollect}`,
      `  À vérifier par leur compteur : ${toCheck}`,
      `  Quota estimé pour ce lancement : de l’ordre de ${plural(units, "unité")} (environ ${plural(comments, "commentaire")} ` +
        "d’après les compteurs notés à la transcription), plus une unité par fil de plus de 5 réponses.",
      "  La collecte réelle demande la clé d’API YouTube (page Réglages ou .env, voir le README).",
    ].join("\n"),
  );
  return 0;
}
