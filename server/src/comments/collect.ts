import { z } from "zod";
import type { Comment } from "../shared/schemas.js";
import type { YoutubeApi } from "./youtubeApi.js";

/** videos.list accepts up to 50 IDs per call. */
const VIDEOS_PER_CALL = 50;
const MAX_LIKES = 2147483647;
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

// Only the fields read here, as documented for the `comments` and `commentThreads` resources.
const ApiCommentSchema = z.object({
  id: z.string().min(1),
  snippet: z.object({
    /** Channel that owns the video the comment is about. */
    channelId: z.string().optional(),
    /** Plain text when the request sets textFormat=plainText. */
    textDisplay: z.string().optional(),
    textOriginal: z.string().optional(),
    authorDisplayName: z.string().optional(),
    authorChannelId: z.object({ value: z.string().optional() }).optional(),
    likeCount: z.number().optional(),
    publishedAt: z.string(),
    updatedAt: z.string().optional(),
  }),
});
type ApiComment = z.infer<typeof ApiCommentSchema>;

const ThreadPageSchema = z.object({
  nextPageToken: z.string().min(1).optional(),
  items: z
    .array(
      z.object({
        snippet: z.object({
          channelId: z.string().optional(),
          topLevelComment: ApiCommentSchema,
          totalReplyCount: z.number().optional(),
        }),
        /** At most 5 replies: a subset whenever the thread has more. */
        replies: z.object({ comments: z.array(ApiCommentSchema).optional() }).optional(),
      }),
    )
    .default([]),
});

const ReplyPageSchema = z.object({
  nextPageToken: z.string().min(1).optional(),
  items: z.array(ApiCommentSchema).default([]),
});

const VideoPageSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        statistics: z.object({ commentCount: z.union([z.string(), z.number()]).optional() }).optional(),
      }),
    )
    .default([]),
});

function parsePage<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, body: unknown, resource: string): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new Error(
      `Réponse de YouTube inattendue (${resource}) : ` +
        parsed.error.issues
          .slice(0, 3)
          .map((issue) => issue.path.join(".") + " " + issue.message)
          .join(" ; "),
    );
  return parsed.data;
}

/**
 * Public comment counter of each video, read 50 IDs per call and handed over batch by batch, so a
 * run stopped by the quota keeps the counters already read. A video YouTube does not return
 * (private, deleted) is absent from the map; `null` means YouTube returned the video without a
 * counter, which is what it does when comments are disabled.
 */
export async function readCommentCounts(
  api: YoutubeApi,
  videoIds: string[],
  onBatch: (batch: string[], counts: Map<string, number | null>) => void,
): Promise<void> {
  for (let offset = 0; offset < videoIds.length; offset += VIDEOS_PER_CALL) {
    const batch = videoIds.slice(offset, offset + VIDEOS_PER_CALL);
    const page = parsePage(
      VideoPageSchema,
      await api.get("videos", { part: "statistics", id: batch.join(",") }),
      "videos",
    );
    const counts = new Map<string, number | null>();
    for (const item of page.items) {
      const count = item.statistics?.commentCount === undefined ? NaN : Number(item.statistics.commentCount);
      counts.set(item.id, Number.isSafeInteger(count) && count >= 0 ? count : null);
    }
    onBatch(batch, counts);
  }
}

function isoInstant(value: string, field: string, commentId: string): string {
  if (RFC3339.test(value) && Number.isFinite(Date.parse(value))) return value;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new Error(`Commentaire ${commentId} : ${field} illisible.`);
  return new Date(time).toISOString();
}

function toComment(source: ApiComment, parentId: string | null, ownerChannelId: string | null): Comment {
  const { snippet } = source;
  const authorChannelId = snippet.authorChannelId?.value || null;
  const likes = Math.trunc(snippet.likeCount ?? 0);
  return {
    id: source.id,
    parentId,
    author: snippet.authorDisplayName ?? "",
    authorChannelId,
    byChannelOwner: authorChannelId !== null && authorChannelId === ownerChannelId,
    // textOriginal is the raw text too, but only textDisplay is documented as always returned.
    text: snippet.textDisplay ?? snippet.textOriginal ?? "",
    likes: Number.isFinite(likes) ? Math.min(Math.max(likes, 0), MAX_LIKES) : 0,
    publishedAt: isoInstant(snippet.publishedAt, "publishedAt", source.id),
    updatedAt: snippet.updatedAt === undefined ? null : isoInstant(snippet.updatedAt, "updatedAt", source.id),
  };
}

/** Follows nextPageToken to the end; a token seen twice would loop forever, so it is an error. */
async function everyPage<T extends { nextPageToken?: string }>(
  read: (pageToken: string | undefined) => Promise<T>,
  onPage: (page: T) => Promise<void> | void,
): Promise<void> {
  const seen = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await read(pageToken);
    await onPage(page);
    pageToken = page.nextPageToken;
    if (pageToken !== undefined) {
      if (seen.has(pageToken)) throw new Error("YouTube a rendu deux fois la même page de commentaires.");
      seen.add(pageToken);
    }
  } while (pageToken !== undefined);
}

export interface CollectedComments {
  comments: Comment[];
  threads: number;
  /** Threads whose replies had to be read with comments.list. */
  expandedThreads: number;
}

/**
 * Every public comment of a video. It returns only once every page of threads and of overflowing
 * replies was read: any failure throws, so a caller never holds a partial list it could mistake for
 * the complete one.
 */
export async function collectVideoComments(api: YoutubeApi, videoId: string): Promise<CollectedComments> {
  const comments = new Map<string, Comment>();
  // A comment posted during the listing shifts the pages: the same thread can come back twice.
  const add = (comment: Comment) => {
    if (!comments.has(comment.id)) comments.set(comment.id, comment);
  };
  let threads = 0;
  let expandedThreads = 0;

  await everyPage(
    async (pageToken) =>
      parsePage(
        ThreadPageSchema,
        await api.get("commentThreads", {
          part: "snippet,replies",
          videoId,
          maxResults: "100",
          textFormat: "plainText",
          order: "time",
          ...(pageToken ? { pageToken } : {}),
        }),
        "commentThreads",
      ),
    async (page) => {
      for (const thread of page.items) {
        const top = thread.snippet.topLevelComment;
        if (comments.has(top.id)) continue;
        threads++;
        const owner = thread.snippet.channelId ?? top.snippet.channelId ?? null;
        add(toComment(top, null, owner));
        const replies = new Map<string, ApiComment>();
        const embedded = thread.replies?.comments ?? [];
        if ((thread.snippet.totalReplyCount ?? 0) > embedded.length) {
          expandedThreads++;
          await everyPage(
            async (pageToken) =>
              parsePage(
                ReplyPageSchema,
                await api.get("comments", {
                  part: "snippet",
                  parentId: top.id,
                  maxResults: "100",
                  textFormat: "plainText",
                  ...(pageToken ? { pageToken } : {}),
                }),
                "comments",
              ),
            (replyPage) => {
              for (const reply of replyPage.items) if (!replies.has(reply.id)) replies.set(reply.id, reply);
            },
          );
        }
        // The replies returned with the thread are kept even when the full listing was read: a reply
        // dropped here would be deleted from Ragator's database.
        for (const reply of embedded) if (!replies.has(reply.id)) replies.set(reply.id, reply);
        const ordered = [...replies.values()]
          .filter((reply) => reply.id !== top.id)
          .map((reply) => toComment(reply, top.id, owner))
          .sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
        for (const reply of ordered) add(reply);
      }
    },
  );
  return { comments: [...comments.values()], threads, expandedThreads };
}
