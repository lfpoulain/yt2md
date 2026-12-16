import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Ajv } from "ajv";
import addFormats from "ajv-formats";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { zodToJsonSchema } from "zod-to-json-schema";
import { runCommentsCommand } from "../src/comments/command.js";
import { RAGATOR_MAX_BODY_BYTES, requestRagatorUpdate, uploadToRagator } from "../src/comments/ragator.js";
import { effectiveCommentsSettings, settingsPath } from "../src/comments/settings.js";
import { commentsStatePath, readCommentsState, writeCommentsState } from "../src/comments/state.js";
import { readCommentsRuns } from "../src/comments/history.js";
import { createCommentsScheduler, lastDue, nextDue } from "../src/comments/scheduler.js";
import { createApp } from "../src/app.js";
import type { YtDlpCatalogService } from "../src/catalog/ytDlp.js";
import type { LocalWorker } from "../src/local/worker.js";
import { getConfig, PROJECT_ROOT } from "../src/config.js";
import { CommentsDocumentSchema, type CommentsDocument } from "../src/shared/schemas.js";
import { temporaryDirectory } from "./helpers.js";

const KEY = "CLE-SECRETE-AIza-0123456789";
const PASSWORD = "mot-de-passe-du-nas";
const RAGATOR = "http://ragator.test:3000";
const OWNER = "UCproprietaire0000000000";
const A = "AAAAAAAAAAA";
const B = "BBBBBBBBBBB";

const ragatorSchema = JSON.parse(
  await fs.readFile(path.join(PROJECT_ROOT, "docs/comments.schema.json"), "utf8"),
) as Record<string, unknown>;
const ragatorExample = JSON.parse(
  await fs.readFile(
    path.join(PROJECT_ROOT, "server/test/fixtures/comments/comments--Gu8bnHQaG5s.json"),
    "utf8",
  ),
) as CommentsDocument;
const ajv = new Ajv({ allErrors: true });
addFormats.default(ajv);
const acceptedByRagatorSchema = ajv.compile(ragatorSchema);

// ── A fake YouTube Data API ──────────────────────────────────────────────────────────────────────

type ApiComment = { id: string; snippet: Record<string, unknown> };
type Thread = { top: ApiComment; replies: ApiComment[] };
type FakeVideo = { count: number | null; threads: Thread[]; disabled?: boolean };
type Call = { host: string; resource: string; params: Record<string, string>; init?: RequestInit };

function apiComment(id: string, minute: number, author = "UCspectateur000000000001"): ApiComment {
  const at = new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString().replace(".000Z", "Z");
  return {
    id,
    snippet: {
      channelId: OWNER,
      textDisplay: "texte brut de " + id,
      textOriginal: "original de " + id,
      authorDisplayName: "@" + author.slice(-4),
      authorChannelId: { value: author },
      likeCount: minute,
      publishedAt: at,
      updatedAt: at,
    },
  };
}

function thread(id: string, replies = 0, ownerReplies: number[] = []): Thread {
  return {
    top: apiComment(id, 1),
    replies: Array.from({ length: replies }, (_, index) =>
      apiComment(`${id}.r${index}`, 2 + index, ownerReplies.includes(index) ? OWNER : undefined),
    ),
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const apiError = (status: number, reason: string, message = reason) =>
  json(status, { error: { code: status, message, errors: [{ reason, domain: "youtube", message }] } });

function fakeWorld(videos: Record<string, FakeVideo>, pageSize = 2) {
  const calls: Call[] = [];
  /** Returns a response (or throws) to replace the normal answer of one call. */
  let intercept: (call: Call, index: number) => Response | undefined = () => undefined;
  let ragator: (call: Call) => Response = (call) =>
    call.resource === "upload"
      ? json(200, { ok: true, kind: "comments", status: "nouvelle", videoId: A, comments: 0 })
      : json(202, { started: true });
  const page = <T>(items: T[], token: string | undefined) => {
    const start = Number(token ?? 0);
    const next = start + pageSize < items.length ? String(start + pageSize) : undefined;
    return { items: items.slice(start, start + pageSize), ...(next ? { nextPageToken: next } : {}) };
  };
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    const call: Call = {
      host: url.host,
      resource: url.pathname.split("/").pop() ?? "",
      params: Object.fromEntries(url.searchParams),
      init,
    };
    calls.push(call);
    const replaced = intercept(call, calls.length - 1);
    if (replaced) return replaced;
    if (url.host === "ragator.test:3000") return ragator(call);
    if (call.params.key !== KEY) return apiError(400, "keyInvalid");
    if (call.resource === "videos")
      return json(200, {
        items: call.params.id
          .split(",")
          .filter((id) => videos[id])
          .map((id) => ({
            id,
            statistics: videos[id].count === null ? {} : { commentCount: String(videos[id].count) },
          })),
      });
    if (call.resource === "commentThreads") {
      const video = videos[call.params.videoId];
      if (!video) return apiError(404, "videoNotFound");
      if (video.disabled) return apiError(403, "commentsDisabled");
      return json(
        200,
        page(
          video.threads.map((item) => ({
            id: item.top.id,
            snippet: {
              channelId: OWNER,
              videoId: call.params.videoId,
              topLevelComment: item.top,
              totalReplyCount: item.replies.length,
            },
            // Like YouTube: at most the 5 latest replies come with the thread.
            ...(item.replies.length ? { replies: { comments: item.replies.slice(-5) } } : {}),
          })),
          call.params.pageToken,
        ),
      );
    }
    if (call.resource === "comments") {
      const found = Object.values(videos)
        .flatMap((video) => video.threads)
        .find((item) => item.top.id === call.params.parentId);
      return found ? json(200, page(found.replies, call.params.pageToken)) : apiError(404, "commentNotFound");
    }
    return apiError(404, "notFound");
  }) as typeof fetch;
  return {
    calls,
    fetch: fetchImpl,
    youtube: () => calls.filter((call) => call.host === "www.googleapis.com"),
    uploads: () => calls.filter((call) => call.resource === "upload"),
    updates: () => calls.filter((call) => call.resource === "update"),
    setIntercept: (next: typeof intercept) => (intercept = next),
    setRagator: (next: typeof ragator) => (ragator = next),
  };
}

async function workspace(videoIds: string[]) {
  const root = await temporaryDirectory();
  const outputDir = path.join(root, "outputs");
  const cacheDir = path.join(root, "cache");
  const logsDir = path.join(root, "logs");
  await fs.mkdir(outputDir, { recursive: true });
  for (const id of videoIds)
    await fs.writeFile(path.join(outputDir, `video--${id}.json`), JSON.stringify({ videoId: id }));
  const logs: string[] = [];
  const sleeps: number[] = [];
  let clock = Date.parse("2026-12-16T03:00:00Z");
  const run = (
    world: ReturnType<typeof fakeWorld>,
    argv: string[] = [],
    config: {
      youtubeApiKey?: string;
      ragatorUrl?: string;
      ragatorPassword?: string;
      commentChannels?: string[];
    } = {},
  ) =>
    runCommentsCommand(argv, {
      config: {
        outputDir,
        cacheDir,
        logsDir,
        youtubeApiKey: KEY,
        ragatorUrl: "",
        ragatorPassword: "",
        commentChannels: [],
        ...config,
      },
      fetch: world.fetch,
      sleep: async (ms) => void sleeps.push(ms),
      now: () => new Date(clock),
      log: (line) => logs.push(line),
    });
  return {
    outputDir,
    cacheDir,
    logsDir,
    logs,
    sleeps,
    run,
    advanceDays: (days: number) => (clock += days * 86400000),
    file: (id: string) => path.join(outputDir, `comments--${id}.json`),
    read: async (id: string) =>
      JSON.parse(await fs.readFile(path.join(outputDir, `comments--${id}.json`), "utf8")) as CommentsDocument,
    exists: (file: string) =>
      fs.access(file).then(
        () => true,
        () => false,
      ),
    output: () => logs.join("\n"),
  };
}

// ── The contract with Ragator ────────────────────────────────────────────────────────────────────

describe("comments file contract", () => {
  it("is the JSON schema Ragator validates against", () => {
    const { $schema: _draft, ...generated } = zodToJsonSchema(CommentsDocumentSchema, {
      $refStrategy: "none",
    }) as Record<string, unknown>;
    expect(generated).toEqual(ragatorSchema);
  });

  it("accepts Ragator's example file", () => {
    expect(CommentsDocumentSchema.parse(ragatorExample)).toEqual(ragatorExample);
    expect(acceptedByRagatorSchema(ragatorExample)).toBe(true);
  });

  it("refuses what Ragator refuses", () => {
    const [top, reply] = ragatorExample.comments;
    const broken: Array<[string, unknown]> = [
      ["an extra field", { ...ragatorExample, source: "yt2md" }],
      ["an extra comment field", { ...ragatorExample, comments: [{ ...top, replies: 2 }] }],
      ["a duplicated id", { ...ragatorExample, comments: [top, top] }],
      ["a reply without its top-level comment", { ...ragatorExample, comments: [reply] }],
      [
        "a reply to a reply",
        { ...ragatorExample, comments: [top, reply, { ...reply, id: "x", parentId: reply.id }] },
      ],
      ["negative likes", { ...ragatorExample, comments: [{ ...top, likes: -1 }] }],
      ["fractional likes", { ...ragatorExample, comments: [{ ...top, likes: 1.5 }] }],
      ["a date without time", { ...ragatorExample, comments: [{ ...top, publishedAt: "2025-06-14" }] }],
      ["a missing updatedAt", { ...ragatorExample, comments: [{ ...top, updatedAt: undefined }] }],
      ["another schema version", { ...ragatorExample, schemaVersion: "2.0" }],
      ["a malformed video id", { ...ragatorExample, videoId: "trop-court" }],
    ];
    for (const [label, document] of broken)
      expect(CommentsDocumentSchema.safeParse(document).success, label).toBe(false);
  });
});

// ── Collection ───────────────────────────────────────────────────────────────────────────────────

describe("npm run comments: collection", () => {
  it("reads every page of threads and of overflowing replies into one complete file", async () => {
    const world = fakeWorld({
      [A]: {
        count: 14,
        threads: [thread("t1"), thread("t2", 7, [3]), thread("t3", 2), thread("t4"), thread("t5")],
      },
    });
    const space = await workspace([A]);
    expect(await space.run(world)).toBe(0);

    const document = await space.read(A);
    expect(CommentsDocumentSchema.safeParse(document).success).toBe(true);
    expect(acceptedByRagatorSchema(document), JSON.stringify(acceptedByRagatorSchema.errors)).toBe(true);
    expect(document).toMatchObject({ schemaVersion: "1.0", videoId: A, complete: true });
    expect(document.fetchedAt).toBe("2026-12-16T03:00:00.000Z");
    expect(document.comments).toHaveLength(5 + 7 + 2);
    expect(new Set(document.comments.map((comment) => comment.id)).size).toBe(14);
    // Top-level comments carry null; every reply carries its thread's top-level comment.
    expect(document.comments.filter((comment) => comment.parentId === null).map((c) => c.id)).toEqual([
      "t1",
      "t2",
      "t3",
      "t4",
      "t5",
    ]);
    expect(document.comments.filter((comment) => comment.parentId === "t2")).toHaveLength(7);
    expect(document.comments.filter((comment) => comment.parentId === "t3")).toHaveLength(2);
    expect(document.comments.filter((comment) => comment.byChannelOwner).map((c) => c.id)).toEqual(["t2.r3"]);
    expect(document.comments.find((comment) => comment.id === "t2.r3")).toEqual({
      id: "t2.r3",
      parentId: "t2",
      author: "@0000",
      authorChannelId: OWNER,
      byChannelOwner: true,
      text: "texte brut de t2.r3",
      likes: 5,
      publishedAt: "2026-01-01T00:05:00Z",
      updatedAt: "2026-01-01T00:05:00Z",
    });

    const youtube = world.youtube();
    expect(youtube.map((call) => call.resource)).toEqual([
      "videos",
      "commentThreads", // t1, t2
      "comments", // t2 has 7 replies, 5 came with the thread: 4 pages of 2
      "comments",
      "comments",
      "comments",
      "commentThreads", // t3 (its 2 replies came with it), t4
      "commentThreads", // t5
    ]);
    expect(youtube[0].params).toMatchObject({ part: "statistics", id: A });
    expect(youtube[1].params).toMatchObject({
      part: "snippet,replies",
      videoId: A,
      maxResults: "100",
      textFormat: "plainText",
    });
    expect(youtube[2].params).toMatchObject({
      part: "snippet",
      parentId: "t2",
      maxResults: "100",
      textFormat: "plainText",
    });
    expect(space.output()).toContain("Vidéos examinées : 1");
    expect(space.output()).toContain("Recollectées : 1 (14 commentaires)");
    expect(space.output()).toContain("Unités de quota consommées : 8");
    expect(space.output()).toContain("Envoi à Ragator : non configuré");

    // The state lives outside outputs/, which holds nothing but the export and the comments file.
    expect((await fs.readdir(space.outputDir)).sort()).toEqual([`comments--${A}.json`, `video--${A}.json`]);
    expect(await space.exists(commentsStatePath(space.cacheDir))).toBe(true);
  });

  it("asks for 50 counters per call and skips videos YouTube no longer returns", async () => {
    const ids = Array.from({ length: 120 }, (_, index) => "v" + String(index).padStart(10, "0"));
    const world = fakeWorld(
      Object.fromEntries(ids.slice(1).map((id) => [id, { count: 0, threads: [] }])),
      100,
    );
    const space = await workspace(ids);
    expect(await space.run(world)).toBe(0);
    const counters = world.youtube().filter((call) => call.resource === "videos");
    expect(counters.map((call) => call.params.id.split(",").length)).toEqual([50, 50, 20]);
    expect(space.output()).toContain(`Introuvables sur YouTube : 1 (${ids[0]})`);
    expect(space.output()).toContain("Recollectées : 119 (0 commentaire)");
    expect(await space.exists(space.file(ids[0]))).toBe(false);
    expect((await space.read(ids[1])).comments).toEqual([]);
  });

  it("does not read an unchanged video again, until its counter moves or 30 days pass", async () => {
    const videos = { [A]: { count: 1, threads: [thread("t1")] } };
    const world = fakeWorld(videos);
    const space = await workspace([A]);
    expect(await space.run(world)).toBe(0);
    const first = await fs.readFile(space.file(A), "utf8");

    world.calls.length = 0;
    space.advanceDays(1);
    expect(await space.run(world)).toBe(0);
    expect(world.youtube().map((call) => call.resource)).toEqual(["videos"]);
    expect(space.output()).toContain("Recollectées : 0 (0 commentaire)\n  Inchangées : 1");
    expect(await fs.readFile(space.file(A), "utf8")).toBe(first);

    world.calls.length = 0;
    videos[A] = { count: 2, threads: [thread("t1"), thread("t2")] };
    expect(await space.run(world)).toBe(0);
    expect(world.youtube().map((call) => call.resource)).toEqual(["videos", "commentThreads"]);
    expect(space.output()).toContain("compteur 1 → 2");
    expect((await space.read(A)).comments).toHaveLength(2);

    // Same counter, but a comment was replaced: only the periodic full read can see it.
    world.calls.length = 0;
    videos[A] = { count: 2, threads: [thread("t1"), thread("t3")] };
    space.advanceDays(29);
    expect(await space.run(world)).toBe(0);
    expect(world.youtube().map((call) => call.resource)).toEqual(["videos"]);
    space.advanceDays(2);
    expect(await space.run(world)).toBe(0);
    expect(space.output()).toContain("dernière collecte de plus de 30 jours");
    expect((await space.read(A)).comments.map((comment) => comment.id)).toEqual(["t1", "t3"]);
  });

  it("stops on a quota refusal without writing a partial file, and resumes at the next run", async () => {
    const world = fakeWorld({
      [A]: { count: 1, threads: [thread("a1")] },
      [B]: { count: 4, threads: [thread("b1"), thread("b2"), thread("b3"), thread("b4")] },
    });
    const space = await workspace([A, B]);
    const previous = JSON.stringify({ ...ragatorExample, videoId: B }) + "\n";
    await fs.writeFile(space.file(B), previous);
    // The second page of B is refused: its first page was read, the rest was not.
    world.setIntercept((call) =>
      call.resource === "commentThreads" && call.params.videoId === B && call.params.pageToken
        ? apiError(
            403,
            "quotaExceeded",
            "The request cannot be completed because you have exceeded your quota.",
          )
        : undefined,
    );
    expect(await space.run(world)).toBe(0);
    expect((await space.read(A)).comments).toHaveLength(1);
    expect(await fs.readFile(space.file(B), "utf8")).toBe(previous);
    expect((await fs.readdir(space.outputDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    // A refused quota is not retried: it will not come back before the daily reset.
    expect(space.sleeps).toEqual([]);
    expect(space.output()).toContain("Recollectées : 1 (1 commentaire)");
    expect(space.output()).toContain(
      "Quota quotidien épuisé : 1 vidéo non traitée, reprise au prochain lancement",
    );
    expect(space.output()).toContain("Unités de quota consommées : 4");

    world.setIntercept(() => undefined);
    world.calls.length = 0;
    expect(await space.run(world)).toBe(0);
    expect(world.youtube().filter((call) => call.resource === "commentThreads")).toHaveLength(2);
    expect(world.youtube().every((call) => call.params.videoId !== A)).toBe(true);
    expect((await space.read(B)).comments.map((comment) => comment.id)).toEqual(["b1", "b2", "b3", "b4"]);
  });

  it("keeps the counters already read when the quota runs out during videos.list", async () => {
    const ids = Array.from({ length: 60 }, (_, index) => "q" + String(index).padStart(10, "0"));
    const world = fakeWorld(Object.fromEntries(ids.map((id) => [id, { count: 0, threads: [] }])), 100);
    world.setIntercept((call, index) =>
      call.resource === "videos" && index > 0 ? apiError(403, "quotaExceeded") : undefined,
    );
    const space = await workspace(ids);
    expect(await space.run(world)).toBe(0);
    expect(space.output()).toContain("Recollectées : 50");
    expect(space.output()).toContain("Quota quotidien épuisé : 10 vidéos non traitées");
  });

  it("writes nothing for a video whose comments are disabled, and says so", async () => {
    const world = fakeWorld({ [A]: { count: null, threads: [], disabled: true } });
    const space = await workspace([A]);
    expect(await space.run(world)).toBe(0);
    expect(await space.exists(space.file(A))).toBe(false);
    expect(space.output()).toContain(`Commentaires désactivés : 1 (${A})`);
    expect(space.output()).toContain("En échec : 0");

    // Already known: the next run does not spend a call on it.
    world.calls.length = 0;
    expect(await space.run(world)).toBe(0);
    expect(world.youtube().map((call) => call.resource)).toEqual(["videos"]);
    expect(space.output()).toContain(`Commentaires désactivés : 1 (${A})`);
  });

  it("retries 5xx and 429 answers shortly, then goes on", async () => {
    const world = fakeWorld({ [A]: { count: 1, threads: [thread("t1")] } });
    world.setIntercept((call, index) =>
      index === 0
        ? json(503, { error: { code: 503, message: "backendError" } })
        : index === 2
          ? apiError(429, "rateLimitExceeded")
          : index === 3
            ? apiError(403, "rateLimitExceeded")
            : undefined,
    );
    const space = await workspace([A]);
    expect(await space.run(world)).toBe(0);
    expect(space.sleeps).toEqual([1000, 1000, 2000]);
    expect((await space.read(A)).comments).toHaveLength(1);
    // Every attempt is billed.
    expect(space.output()).toContain("Unités de quota consommées : 5");
  });

  it("fails one video without stopping the others, and keeps its previous file", async () => {
    const world = fakeWorld({
      [A]: { count: 1, threads: [thread("a1")] },
      [B]: { count: 1, threads: [thread("b1")] },
    });
    world.setIntercept((call) =>
      call.params.videoId === A ? json(500, { error: { message: "Internal error" } }) : undefined,
    );
    const space = await workspace([A, B]);
    expect(await space.run(world)).toBe(1);
    expect(await space.exists(space.file(A))).toBe(false);
    expect((await space.read(B)).comments).toHaveLength(1);
    expect(space.sleeps).toEqual([1000, 2000, 4000]);
    expect(space.output()).toContain(`En échec : 1 (${A})`);
  });

  it("refuses a malformed answer instead of writing a file it cannot vouch for", async () => {
    const world = fakeWorld({ [A]: { count: 1, threads: [thread("t1")] } });
    world.setIntercept((call) =>
      call.resource === "commentThreads"
        ? json(200, { items: [{ snippet: { topLevelComment: { id: "t1", snippet: {} } } }] })
        : undefined,
    );
    const space = await workspace([A]);
    expect(await space.run(world)).toBe(1);
    expect(await space.exists(space.file(A))).toBe(false);
    expect(space.output()).toContain("Réponse de YouTube inattendue");
  });

  it("stops at once when the key is refused", async () => {
    const world = fakeWorld({ [A]: { count: 1, threads: [thread("t1")] } });
    world.setIntercept(() =>
      json(400, {
        error: {
          code: 400,
          message: "API key not valid. Please pass a valid API key.",
          errors: [{ reason: "badRequest", domain: "global" }],
          details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" }],
        },
      }),
    );
    const space = await workspace([A]);
    expect(await space.run(world)).toBe(1);
    expect(world.calls).toHaveLength(1);
    expect(space.output()).toContain("YouTube refuse la clé d’API YouTube");
  });

  it("limits --video to one exported video and reads it even when nothing changed", async () => {
    const world = fakeWorld({
      [A]: { count: 1, threads: [thread("a1")] },
      [B]: { count: 1, threads: [thread("b1")] },
    });
    const space = await workspace([A, B]);
    expect(await space.run(world, ["--video", A])).toBe(0);
    expect(await space.run(world, ["--video=" + A])).toBe(0);
    expect(world.youtube().map((call) => call.params.id ?? call.params.videoId)).toEqual([A, A, A, A]);
    expect(await space.exists(space.file(B))).toBe(false);

    world.calls.length = 0;
    expect(await space.run(world, ["--video", "CCCCCCCCCCC"])).toBe(1);
    expect(await space.run(world, ["--video", "pas-un-id"])).toBe(1);
    expect(await space.run(world, ["--inconnue"])).toBe(1);
    expect(world.calls).toEqual([]);
  });

  it("says what a dry run would collect without writing or sending anything", async () => {
    const world = fakeWorld({ [A]: { count: 1, threads: [thread("t1")] } });
    const space = await workspace([A]);
    expect(await space.run(world, ["--dry-run"], { ragatorUrl: RAGATOR })).toBe(0);
    expect(world.calls.map((call) => call.resource)).toEqual(["videos"]);
    expect(space.output()).toContain(`${A} : à collecter (jamais collectée)`);
    expect(space.output()).toContain("À collecter : 1");
    expect(await fs.readdir(space.outputDir)).toEqual([`video--${A}.json`]);
    expect(await space.exists(space.cacheDir)).toBe(false);
  });
});

// ── The key ──────────────────────────────────────────────────────────────────────────────────────

describe("npm run comments: the API key", () => {
  it("stops with a clear message and no network call when the key is missing", async () => {
    const world = fakeWorld({ [A]: { count: 1, threads: [thread("t1")] } });
    const space = await workspace([A]);
    expect(await space.run(world, [], { youtubeApiKey: "", ragatorUrl: RAGATOR })).toBe(1);
    expect(world.calls).toEqual([]);
    expect(space.output()).toContain("YOUTUBE_API_KEY");
    expect(space.output()).toContain(".env");
    expect(await fs.readdir(space.outputDir)).toEqual([`video--${A}.json`]);
  });

  it("only estimates locally in a dry run without a key", async () => {
    const world = fakeWorld({});
    const space = await workspace([A, B]);
    await fs.writeFile(
      path.join(space.outputDir, `video--${A}.json`),
      JSON.stringify({ videoId: A, publicStats: { comments: 250 } }),
    );
    expect(await space.run(world, ["--dry-run"], { youtubeApiKey: "" })).toBe(0);
    expect(world.calls).toEqual([]);
    expect(space.output()).toContain("aucun appel à YouTube");
    expect(space.output()).toContain("jours) : 2");
    // 1 counter call, 3 pages for A, 1 for B.
    expect(space.output()).toContain("de l’ordre de 5 unités");
  });

  it("never lets the key reach a log, a message or a file", async () => {
    const world = fakeWorld({
      [A]: { count: 1, threads: [thread("a1")] },
      [B]: { count: 1, threads: [thread("b1")] },
      CCCCCCCCCCC: { count: 1, threads: [thread("c1")] },
    });
    world.setIntercept((call) => {
      const url = `https://www.googleapis.com/youtube/v3/commentThreads?videoId=x&key=${call.params.key}`;
      if (call.params.videoId === A) throw new TypeError("fetch failed: " + url);
      if (call.params.videoId === B) return apiError(400, "invalidRequest", "Bad request for " + url);
      if (call.params.videoId === "CCCCCCCCCCC")
        return apiError(403, "forbidden", "Denied: " + encodeURIComponent(call.params.key));
      return undefined;
    });
    const space = await workspace([A, B, "CCCCCCCCCCC"]);
    expect(await space.run(world)).toBe(1);
    expect(space.output()).toContain("En échec : 3");
    expect(space.output()).toContain("fetch failed");
    expect(space.output()).not.toContain(KEY);
    expect(space.output()).not.toContain(encodeURIComponent(KEY));

    // And on a run where everything works, with the files it leaves behind.
    world.setIntercept(() => undefined);
    expect(await space.run(world, [], { ragatorUrl: RAGATOR, ragatorPassword: PASSWORD })).toBe(0);
    expect(space.output()).not.toContain(KEY);
    expect(space.output()).not.toContain(PASSWORD);
    for (const directory of [space.outputDir, path.dirname(commentsStatePath(space.cacheDir))])
      for (const name of await fs.readdir(directory)) {
        const content = await fs.readFile(path.join(directory, name), "utf8");
        expect(content, name).not.toContain(KEY);
        expect(content, name).not.toContain(PASSWORD);
      }
    for (const call of world.calls.filter((item) => item.host === "ragator.test:3000"))
      expect(JSON.stringify(call.init), call.resource).not.toContain(KEY);
  });

  it("reads the three settings from the environment and refuses a Ragator address with credentials", () => {
    expect(getConfig({})).toMatchObject({
      youtubeApiKey: "",
      ragatorUrl: "",
      ragatorPassword: "",
      commentChannels: [],
    });
    expect(
      getConfig({
        YOUTUBE_API_KEY: " " + KEY + " ",
        RAGATOR_URL: "http://nas.local:3000/",
        RAGATOR_PASSWORD: PASSWORD,
      }),
    ).toMatchObject({ youtubeApiKey: KEY, ragatorUrl: "http://nas.local:3000", ragatorPassword: PASSWORD });
    for (const url of [
      "nas.local:3000",
      "ftp://nas.local",
      "http://moi:secret@nas.local",
      "http://nas.local/?a=1",
    ]) {
      expect(() => getConfig({ RAGATOR_URL: url })).toThrow("RAGATOR_URL");
      try {
        getConfig({ RAGATOR_URL: url });
      } catch (error) {
        expect((error as Error).message).not.toContain("secret");
      }
    }
  });
});

// ── Ragator ──────────────────────────────────────────────────────────────────────────────────────

describe("npm run comments: sending to Ragator", () => {
  const target = { ragatorUrl: RAGATOR, ragatorPassword: PASSWORD };

  it("uploads each written file, then asks for an update", async () => {
    const world = fakeWorld({
      [A]: { count: 1, threads: [thread("a1")] },
      [B]: { count: 1, threads: [thread("b1")] },
    });
    const space = await workspace([A, B]);
    expect(await space.run(world, [], target)).toBe(0);

    const uploads = world.uploads();
    expect(uploads).toHaveLength(2);
    const first = uploads[0];
    expect(first.host + "/" + first.resource).toBe("ragator.test:3000/upload");
    expect(first.init?.method).toBe("POST");
    const headers = first.init?.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(Object.keys(headers).map((name) => name.toLowerCase())).not.toContain("origin");
    expect(Buffer.from(headers.Authorization.replace("Basic ", ""), "base64").toString("utf8")).toMatch(
      new RegExp(`^[^:]+:${PASSWORD}$`),
    );
    expect(JSON.parse(String(first.init?.body))).toEqual({
      name: `comments--${A}.json`,
      content: await fs.readFile(space.file(A), "utf8"),
    });
    expect(world.updates()).toHaveLength(1);
    expect(JSON.parse(String(world.updates()[0].init?.body))).toEqual({ afterCurrent: true });
    // The update is asked once, after the last upload.
    expect(world.calls.at(-1)?.resource).toBe("update");
    expect(space.output()).toContain(
      "Fichiers envoyés à Ragator : 2 (2 nouveaux, 0 modifiés, 0 identiques), mise à jour demandée",
    );

    // Nothing new: nothing is sent again.
    world.calls.length = 0;
    expect(await space.run(world, [], target)).toBe(0);
    expect(world.uploads()).toEqual([]);
    expect(world.updates()).toEqual([]);
    expect(space.output()).toContain("Fichiers envoyés à Ragator : 0");
  });

  it("sends no password header when none is set", async () => {
    const world = fakeWorld({ [A]: { count: 0, threads: [] } });
    const space = await workspace([A]);
    expect(await space.run(world, [], { ragatorUrl: RAGATOR })).toBe(0);
    expect(Object.keys(world.uploads()[0].init?.headers as object)).toEqual(["Content-Type"]);
  });

  it("sends every existing file again with --send-all, and asks for no update when all are identical", async () => {
    const world = fakeWorld({
      [A]: { count: 1, threads: [thread("a1")] },
      [B]: { count: 1, threads: [thread("b1")] },
    });
    const space = await workspace([A, B]);
    expect(await space.run(world, [], target)).toBe(0);
    world.calls.length = 0;
    world.setRagator((call) =>
      call.resource === "upload"
        ? json(200, { ok: true, kind: "comments", status: "identique", videoId: A, comments: 1 })
        : json(202, { started: true }),
    );
    expect(await space.run(world, ["--send-all"], target)).toBe(0);
    expect(world.uploads()).toHaveLength(2);
    expect(world.updates()).toEqual([]);
    expect(space.output()).toContain("(0 nouveaux, 0 modifiés, 2 identiques)");

    expect(await space.run(world, ["--send-all"], {})).toBe(1);
    expect(space.output()).toContain("--send-all demande l’adresse de Ragator");
  });

  it("reports a refused file with a non-zero exit code and offers it again at the next run", async () => {
    const world = fakeWorld({
      [A]: { count: 1, threads: [thread("a1")] },
      [B]: { count: 1, threads: [thread("b1")] },
    });
    world.setRagator((call) =>
      call.resource === "update"
        ? json(202, { started: true })
        : String(call.init?.body).includes(`comments--${A}.json`)
          ? json(200, { name: `comments--${A}.json`, ok: false, issues: ["/comments/0 : champ inconnu"] })
          : json(200, { ok: true, kind: "comments", status: "modifiée", videoId: B, comments: 1 }),
    );
    const space = await workspace([A, B]);
    expect(await space.run(world, [], target)).toBe(1);
    expect(space.output()).toContain("refusé par Ragator. /comments/0 : champ inconnu");
    expect(space.output()).toContain(`Refusés par Ragator : ${A}`);
    expect(space.output()).toContain("(0 nouveaux, 1 modifiés, 0 identiques), mise à jour demandée");

    world.calls.length = 0;
    world.setRagator(() =>
      json(200, { ok: true, kind: "comments", status: "nouvelle", videoId: A, comments: 1 }),
    );
    expect(await space.run(world, [], target)).toBe(1); // the update answer is not a 202 here
    expect(world.uploads().map((call) => JSON.parse(String(call.init?.body)).name)).toEqual([
      `comments--${A}.json`,
    ]);
  });

  it("stops sending when Ragator cannot be reached or refuses the password, and keeps the files pending", async () => {
    const world = fakeWorld({
      [A]: { count: 1, threads: [thread("a1")] },
      [B]: { count: 1, threads: [thread("b1")] },
    });
    world.setRagator(() => new Response("Mot de passe requis.", { status: 401 }));
    const space = await workspace([A, B]);
    expect(await space.run(world, [], target)).toBe(1);
    expect(world.uploads()).toHaveLength(1);
    expect(world.updates()).toEqual([]);
    expect(space.output()).toContain("Ragator refuse le mot de passe");
    expect(space.output()).toContain("En attente d’envoi : 2");
    expect(space.output()).not.toContain(PASSWORD);

    world.calls.length = 0;
    world.setRagator(() => {
      throw new TypeError("fetch failed");
    });
    expect(await space.run(world, [], target)).toBe(1);
    expect(world.uploads()).toHaveLength(1);
    expect(space.output()).toContain("Ragator est injoignable (fetch failed)");

    world.calls.length = 0;
    world.setRagator((call) =>
      call.resource === "upload"
        ? json(200, { ok: true, kind: "comments", status: "nouvelle", videoId: A, comments: 1 })
        : json(202, { started: true }),
    );
    expect(await space.run(world, [], target)).toBe(0);
    expect(world.uploads()).toHaveLength(2);
    expect(world.updates()).toHaveLength(1);
  });

  it("does not send a file above Ragator's 16 MiB limit, and says so", async () => {
    const world = fakeWorld({ [A]: { count: 1, threads: [thread("a1")] } });
    world.setRagator((call) =>
      call.resource === "upload"
        ? json(200, { ok: true, kind: "comments", status: "nouvelle", videoId: A, comments: 1 })
        : json(202, { started: true }),
    );
    const space = await workspace([A, B]);
    const huge: CommentsDocument = {
      ...ragatorExample,
      videoId: B,
      comments: [{ ...ragatorExample.comments[0], text: "x".repeat(RAGATOR_MAX_BODY_BYTES) }],
    };
    await fs.writeFile(space.file(B), JSON.stringify(huge));
    expect(await space.run(world, ["--video", A, "--send-all"], target)).toBe(0);
    expect(world.uploads()).toHaveLength(1);
    world.calls.length = 0;
    world.setIntercept((call) =>
      call.resource === "videos"
        ? json(200, { items: [{ id: A, statistics: { commentCount: "1" } }] })
        : undefined,
    );
    expect(await space.run(world, ["--send-all"], target)).toBe(0);
    expect(world.uploads().map((call) => JSON.parse(String(call.init?.body)).name)).toEqual([
      `comments--${A}.json`,
    ]);
    expect(space.output()).toContain(
      `comments--${B}.json : trop gros pour Ragator (17 Mio, limite 16), non envoyé.`,
    );
    expect(space.output()).toContain(`Trop gros pour Ragator (plus de 16 Mio), non envoyés : ${B}`);
  });

  it("reaches a real HTTP server without an Origin header", async () => {
    const received: Array<{ url?: string; headers: http.IncomingHttpHeaders; body: string }> = [];
    const server = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        received.push({
          url: request.url,
          headers: request.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        const upload = request.url === "/api/admin/upload";
        response.writeHead(upload ? 200 : 202, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify(
            upload
              ? { ok: true, kind: "comments", status: "modifiée", videoId: A, comments: 6 }
              : { started: true },
          ),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const fake = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, password: PASSWORD };
      const content = JSON.stringify(ragatorExample, null, 2) + "\n";
      expect(await uploadToRagator(fake, `comments--${A}.json`, content)).toEqual({
        kind: "sent",
        status: "modifiée",
      });
      expect(await requestRagatorUpdate(fake)).toBeNull();
      expect(received.map((request) => request.url)).toEqual(["/api/admin/upload", "/api/admin/update"]);
      for (const request of received) {
        expect(request.headers.origin).toBeUndefined();
        expect(request.headers["content-type"]).toBe("application/json");
        expect(request.headers.authorization).toMatch(/^Basic /);
      }
      expect(JSON.parse(received[0].body)).toEqual({ name: `comments--${A}.json`, content });
      expect(JSON.parse(received[1].body)).toEqual({ afterCurrent: true });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

// ── The web interface ────────────────────────────────────────────────────────────────────────────

const apps: Array<ReturnType<typeof createApp>> = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.locals.close();
});
async function localApp(
  env: NodeJS.ProcessEnv = {},
  scheduler?: (config: ReturnType<typeof getConfig>) => ReturnType<typeof createCommentsScheduler>,
) {
  const directory = await temporaryDirectory();
  const config = getConfig(
    { OUTPUT_DIR: "outputs", CACHE_DIR: "cache", MODELS_DIR: "models", LOGS_DIR: "logs", ...env },
    directory,
  );
  const worker = {
    busy: false,
    health: async () => ({ ready: true, issues: [] }),
    cleanup: async () => {},
    close: async () => {},
  } as unknown as LocalWorker;
  const app = createApp({
    config,
    worker,
    catalog: {} as YtDlpCatalogService,
    commentsScheduler: scheduler?.(config),
  });
  apps.push(app);
  return { app, config, directory };
}

describe("settings page", () => {
  it("saves the key, the address and the password without ever sending a secret back", async () => {
    const { app, config } = await localApp();
    const empty = await request(app).get("/api/settings").expect(200);
    expect(empty.body).toEqual({
      youtubeApiKey: { set: false, source: null },
      ragatorUrl: { value: "", source: null },
      ragatorPassword: { set: false, source: null },
      commentChannels: { value: [], source: null },
      commentsSchedule: null,
    });

    const saved = await request(app)
      .post("/api/settings")
      .send({
        youtubeApiKey: ` ${KEY} `,
        ragatorUrl: "http://nas.local:3000/",
        ragatorPassword: PASSWORD,
        commentChannels: ["UCchaine", "UCchaine"],
      })
      .expect(200);
    expect(saved.body).toEqual({
      youtubeApiKey: { set: true, source: "settings" },
      ragatorUrl: { value: "http://nas.local:3000", source: "settings" },
      ragatorPassword: { set: true, source: "settings" },
      commentChannels: { value: ["UCchaine"], source: "settings" },
      commentsSchedule: null,
    });
    const read = await request(app).get("/api/settings").expect(200);
    for (const response of [saved, read]) {
      expect(response.text).not.toContain(KEY);
      expect(response.text).not.toContain(PASSWORD);
    }
    // The command reads what the page saved.
    expect(JSON.parse(await fs.readFile(settingsPath(config.projectRoot), "utf8"))).toEqual({
      youtubeApiKey: KEY,
      ragatorUrl: "http://nas.local:3000",
      ragatorPassword: PASSWORD,
      commentChannels: ["UCchaine"],
    });
    expect(await effectiveCommentsSettings(config)).toEqual({
      youtubeApiKey: KEY,
      ragatorUrl: "http://nas.local:3000",
      ragatorPassword: PASSWORD,
      commentChannels: ["UCchaine"],
    });

    // An absent field is left alone; null removes the saved value; an empty file is deleted.
    await request(app).post("/api/settings").send({ ragatorPassword: null }).expect(200);
    expect(await effectiveCommentsSettings(config)).toMatchObject({
      youtubeApiKey: KEY,
      ragatorPassword: "",
    });
    const cleared = await request(app)
      .post("/api/settings")
      .send({ youtubeApiKey: null, ragatorUrl: null, commentChannels: null })
      .expect(200);
    expect(cleared.body).toEqual(empty.body);
    await expect(fs.access(settingsPath(config.projectRoot))).rejects.toThrow();
  });

  it("replaces .env values, and falls back to them when a saved value is removed", async () => {
    const { app, config } = await localApp({
      YOUTUBE_API_KEY: "cle-du-fichier-env",
      RAGATOR_URL: "http://env.local:3000",
      RAGATOR_PASSWORD: "mot-de-passe-env",
      COMMENTS_CHANNELS: "UCenv1, UCenv2",
    });
    const fromEnv = await request(app).get("/api/settings").expect(200);
    expect(fromEnv.body).toEqual({
      youtubeApiKey: { set: true, source: "env" },
      ragatorUrl: { value: "http://env.local:3000", source: "env" },
      ragatorPassword: { set: true, source: "env" },
      commentChannels: { value: ["UCenv1", "UCenv2"], source: "env" },
      commentsSchedule: null,
    });
    expect(fromEnv.text).not.toContain("cle-du-fichier-env");
    expect(fromEnv.text).not.toContain("mot-de-passe-env");

    await request(app).post("/api/settings").send({ youtubeApiKey: KEY }).expect(200);
    expect(await effectiveCommentsSettings(config)).toEqual({
      youtubeApiKey: KEY,
      ragatorUrl: "http://env.local:3000",
      ragatorPassword: "mot-de-passe-env",
      commentChannels: ["UCenv1", "UCenv2"],
    });
    const back = await request(app).post("/api/settings").send({ youtubeApiKey: null }).expect(200);
    expect(back.body.youtubeApiKey).toEqual({ set: true, source: "env" });
    expect((await effectiveCommentsSettings(config)).youtubeApiKey).toBe("cle-du-fichier-env");
  });

  it("refuses invalid values without echoing them, and a request from another site", async () => {
    const { app, config } = await localApp();
    const refusals = [
      { ragatorUrl: "http://moi:secret-en-clair@nas.local" },
      { ragatorUrl: "nas.local:3000" },
      { youtubeApiKey: "une cle avec des espaces" },
      { youtubeApiKey: "" },
      { inconnu: "x" },
    ];
    for (const body of refusals) {
      const response = await request(app).post("/api/settings").send(body).expect(400);
      expect(response.text).not.toContain("secret-en-clair");
    }
    await request(app)
      .post("/api/settings")
      .set("Origin", "https://exemple.invalid")
      .send({ youtubeApiKey: KEY })
      .expect(403);
    await expect(fs.access(settingsPath(config.projectRoot))).rejects.toThrow();

    // A hand-edited file that cannot be read is reported, never shown.
    await fs.writeFile(settingsPath(config.projectRoot), `{"youtubeApiKey": "${KEY}", `);
    const broken = await request(app).get("/api/settings").expect(500);
    expect(broken.body.error).toContain("settings.local.json est illisible");
    expect(broken.text).not.toContain(KEY);
    await expect(effectiveCommentsSettings(config)).rejects.toThrow("illisible");
  });
});

describe("deleting a video from the library", () => {
  it("removes its comments file and its collection state with its exports", async () => {
    const { app, config } = await localApp();
    await fs.mkdir(config.outputDir, { recursive: true });
    const files = [
      `video--${A}.json`,
      `video--${A}.md`,
      `video--${A}.local.json`,
      `comments--${A}.json`,
      `video--${B}.json`,
      `comments--${B}.json`,
    ];
    for (const name of files) await fs.writeFile(path.join(config.outputDir, name), "{}");
    const checkedAt = "2026-12-16T03:00:00.000Z";
    const entry = { status: "collected" as const, commentCount: 1, checkedAt, pendingSend: true };
    await writeCommentsState(commentsStatePath(config.cacheDir), {
      version: 1,
      videos: { [A]: entry, [B]: entry },
    });

    const response = await request(app)
      .post("/api/outputs/delete")
      .send({ videoIds: [A] })
      .expect(200);
    expect(response.body.deleted.sort()).toEqual(files.filter((name) => name.includes(A)).sort());
    expect((await fs.readdir(config.outputDir)).sort()).toEqual([`comments--${B}.json`, `video--${B}.json`]);
    const { state } = await readCommentsState(commentsStatePath(config.cacheDir));
    expect(Object.keys(state.videos)).toEqual([B]);
  });
});

// ── Channels, history and the daily schedule ─────────────────────────────────────────────────────

const LFP = "UCchaine-des-freres";
async function library(outputDir: string) {
  const video = (id: string) => ({
    id,
    title: "Vidéo " + id,
    url: "https://www.youtube.com/watch?v=" + id,
    channel: "Les Freres Poulain",
    publishedAt: null,
    durationSeconds: null,
    description: "",
    publicStats: { views: null, likes: null, comments: null },
  });
  const collection = (id: string, name: string, ids: string[], complete = true) => ({
    id,
    kind: "channel",
    name,
    url: "https://www.youtube.com/channel/" + id,
    videos: ids.map(video),
    nextOffset: null,
    complete,
    updatedAt: "2026-10-15T14:10:54.404Z",
  });
  await fs.writeFile(
    path.join(outputDir, ".collections.json"),
    JSON.stringify([
      collection(LFP, "Les Freres Poulain", ["LLLLLLLLLL1", "LLLLLLLLLL2"]),
      collection("UCautre", "Scilabus", [A], false),
    ]),
  );
}

describe("npm run comments: channels", () => {
  it("collects every video listed for the chosen channel, transcribed here or not, and nothing else", async () => {
    const world = fakeWorld({
      [A]: { count: 1, threads: [thread("a1")] },
      LLLLLLLLLL1: { count: 1, threads: [thread("l1")] },
      LLLLLLLLLL2: { count: 2, threads: [thread("l2"), thread("l3")] },
    });
    // Only A is transcribed here; the channel's videos are known from the library alone.
    const space = await workspace([A]);
    await library(space.outputDir);
    await fs.writeFile(space.file(A), JSON.stringify({ ...ragatorExample, videoId: A }));

    expect(
      await space.run(world, ["--channel", "freres poulain", "--send-all"], { ragatorUrl: RAGATOR }),
    ).toBe(0);
    expect(space.output()).toContain("Chaîne : Les Freres Poulain (2 vidéos listées)");
    expect(space.output()).toContain("Vidéos examinées : 2");
    expect((await space.read("LLLLLLLLLL2")).comments).toHaveLength(2);
    expect(world.youtube().some((call) => (call.params.id ?? call.params.videoId).includes(A))).toBe(false);
    // The other channel's file is not sent either, even with --send-all.
    expect(world.uploads().map((call) => JSON.parse(String(call.init?.body)).name)).toEqual([
      "comments--LLLLLLLLLL1.json",
      "comments--LLLLLLLLLL2.json",
    ]);

    // The saved setting does the same, by collection ID; --video accepts a listed video.
    world.calls.length = 0;
    expect(await space.run(world, [], { commentChannels: [LFP] })).toBe(0);
    expect(world.youtube().map((call) => call.params.id)).toEqual(["LLLLLLLLLL1,LLLLLLLLLL2"]);
    expect(await space.run(world, ["--video", "LLLLLLLLLL1"])).toBe(0);
    expect(await space.run(world, ["--channel", "Scilabus", "--dry-run"])).toBe(0);
    expect(space.output()).toContain("liste incomplète");
    expect(space.output()).toContain("À collecter : 1 (au moins 1 unité de quota");

    world.calls.length = 0;
    expect(await space.run(world, ["--channel", "inconnue"])).toBe(1);
    expect(space.output()).toContain("Chaîne « inconnue » absente de la bibliothèque");
    expect(await space.run(world, ["--channel", "s"])).toBe(1);
    expect(space.output()).toContain("Plusieurs chaînes correspondent");
    expect(world.calls).toEqual([]);
  });
});

describe("history of the runs", () => {
  it("keeps one line per real run, with its outcome, and none for a dry run", async () => {
    const world = fakeWorld({
      [A]: { count: 1, threads: [thread("a1")] },
      [B]: { count: 1, threads: [thread("b1")] },
    });
    world.setIntercept((call) =>
      call.params.videoId === B ? apiError(400, "invalidRequest", "key=" + call.params.key) : undefined,
    );
    const space = await workspace([A, B]);
    expect(await space.run(world, ["--dry-run"])).toBe(0);
    expect(await readCommentsRuns(space.logsDir)).toEqual([]);

    expect(await space.run(world, [], { ragatorUrl: RAGATOR })).toBe(1);
    space.advanceDays(1);
    expect(await space.run(world, [], { youtubeApiKey: "" })).toBe(1);
    const [refused, first] = await readCommentsRuns(space.logsDir);
    expect(first).toMatchObject({
      origin: "terminal",
      startedAt: "2026-12-16T03:00:00.000Z",
      channels: [],
      video: null,
      examined: 2,
      collected: 1,
      comments: 1,
      quotaStopped: false,
      units: 3,
      sent: { nouvelle: 1, modifiée: 0, identique: 0 },
      notSent: 0,
      exitCode: 1,
    });
    expect(first.failed).toEqual([{ id: B, error: expect.stringContaining("YouTube a répondu 400") }]);
    expect(refused).toMatchObject({
      examined: 0,
      exitCode: 1,
      error: expect.stringContaining("Clé absente"),
    });
    expect(await fs.readFile(path.join(space.logsDir, "comments-runs.jsonl"), "utf8")).not.toContain(KEY);
  });
});

describe("daily schedule run by the server", () => {
  it("computes the last and the next daily occurrence in local time", () => {
    const now = new Date(2026, 11, 16, 15, 0);
    expect(lastDue("09:30", now)).toEqual(new Date(2026, 11, 16, 9, 30));
    expect(nextDue("09:30", now)).toEqual(new Date(2026, 11, 17, 9, 30));
    expect(lastDue("18:00", now)).toEqual(new Date(2026, 11, 15, 18, 0));
    expect(nextDue("18:00", now)).toEqual(new Date(2026, 11, 16, 18, 0));
  });

  it("starts the collection once a day at the saved hour, and catches up after a stop", async () => {
    let clock = new Date(2026, 11, 16, 15, 0).getTime();
    const started: string[] = [];
    const { app, config } = await localApp({}, (appConfig) =>
      createCommentsScheduler({
        config: appConfig,
        timer: false,
        now: () => new Date(clock),
        run: async (_argv, deps) => {
          started.push(deps.origin + " " + new Date(clock).getHours() + "h");
          deps.log?.("Bilan des commentaires");
          return 0;
        },
      }),
    );
    const scheduler = createCommentsScheduler({
      config,
      timer: false,
      now: () => new Date(clock),
      run: async (_argv, deps) => {
        started.push(String(deps.origin));
        return 0;
      },
    });
    // Nothing planned: nothing starts.
    await scheduler.tick();
    expect(started).toEqual([]);

    const planned = await request(app).post("/api/comments/schedule").send({ time: "09:30" }).expect(200);
    expect(planned.body.schedule.time).toBe("09:30");
    expect(new Date(planned.body.schedule.nextRunAt)).toEqual(new Date(2026, 11, 17, 9, 30));
    await request(app).post("/api/comments/schedule").send({ time: "9h30" }).expect(400);

    // Planned at 15:00 for 09:30: today's hour is past, nothing starts before tomorrow.
    await scheduler.tick();
    clock = new Date(2026, 11, 17, 9, 29).getTime();
    await scheduler.tick();
    expect(started).toEqual([]);
    clock = new Date(2026, 11, 17, 9, 30, 20).getTime();
    await scheduler.tick();
    await scheduler.settle();
    await scheduler.tick();
    expect(started).toEqual(["scheduled"]);

    // The server was stopped over the next day's hour: the run starts when it is back.
    clock = new Date(2026, 11, 18, 14, 0).getTime();
    await scheduler.tick();
    await scheduler.settle();
    expect(started).toEqual(["scheduled", "scheduled"]);

    await request(app).post("/api/comments/unschedule").send({}).expect(200);
    clock = new Date(2026, 11, 19, 10, 0).getTime();
    await scheduler.tick();
    expect(started).toHaveLength(2);
  });

  it("runs the collection on demand from the tasks page and shows its output", async () => {
    let release = () => {};
    const asked: string[][] = [];
    const { app, config } = await localApp({}, (config) =>
      createCommentsScheduler({
        config,
        timer: false,
        run: async (argv, deps) => {
          asked.push(argv);
          deps.log?.("Chaîne : Les Freres Poulain (2 vidéos listées)");
          await new Promise<void>((resolve) => (release = resolve));
          deps.log?.("Bilan des commentaires\n  Vidéos examinées : 2");
          return 0;
        },
      }),
    );
    const empty = await request(app).get("/api/comments/tasks").expect(200);
    expect(empty.body).toEqual({
      schedule: null,
      current: { running: false, startedAt: null, origin: null, lines: [] },
      history: [],
      commented: [],
    });
    const running = await request(app).post("/api/comments/run").send({}).expect(202);
    expect(running.body.current).toMatchObject({ running: true, origin: "interface" });
    await request(app).post("/api/comments/run").send({}).expect(409);
    await vi.waitFor(() => expect(release).not.toBe(undefined));
    await vi.waitFor(async () => {
      release();
      const done = await request(app).get("/api/comments/tasks").expect(200);
      expect(done.body.current.running).toBe(false);
      expect(done.body.current.lines).toEqual([
        "Chaîne : Les Freres Poulain (2 vidéos listées)",
        "Bilan des commentaires",
        "  Vidéos examinées : 2",
      ]);
    });

    // From a channel page: the run is limited to that channel, and the page sees which videos
    // already have their comments.
    await fs.mkdir(config.outputDir, { recursive: true });
    await fs.writeFile(path.join(config.outputDir, `comments--${A}.json`), "{}");
    await fs.writeFile(path.join(config.outputDir, `video--${B}.json`), "{}");
    const limited = await request(app)
      .post("/api/comments/run")
      .send({ channels: [LFP] })
      .expect(202);
    expect(limited.body.commented).toEqual([A]);
    await request(app).post("/api/comments/run").send({ channels: "tout" }).expect(400);
    await vi.waitFor(() => expect(asked).toEqual([[], ["--channel=" + LFP]]));
    release();
  });
});
