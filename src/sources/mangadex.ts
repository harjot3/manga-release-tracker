import { HttpError, isRetryableError } from "../lib/http.js";
import { withRetry, type RetryOptions } from "../lib/backoff.js";
import {
  normalizeTitle,
  type FetchLatestOptions,
  type NormalizedChapter,
  type SourceAdapter,
} from "./types.js";

/**
 * MangaDex source adapter.
 *
 * Talks to the public MangaDex API (https://api.mangadex.org). The only
 * endpoint we need is `GET /chapter`, ordered by `readableAt` descending, which
 * gives us the newest releases across every series in one call.
 *
 * @see https://api.mangadex.org/docs/
 */

const DEFAULT_BASE_URL = "https://api.mangadex.org";
const MAX_PAGE_SIZE = 100; // MangaDex hard-caps `limit` at 100.
const USER_AGENT =
  "manga-release-tracker (+https://github.com/harjot3/manga-release-tracker)";

/** Raised when MangaDex returns something we can't map onto our schema. */
export class MangaDexError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MangaDexError";
  }
}

// --- Raw API shapes (only the fields we actually read) ---------------------

export interface MangaDexRelationship {
  id: string;
  type: string;
  /** Present only when the field is requested via `includes[]`. */
  attributes?: Record<string, unknown>;
}

export interface MangaDexChapter {
  id: string;
  type: "chapter";
  attributes: {
    chapter: string | null;
    title: string | null;
    translatedLanguage: string | null;
    externalUrl: string | null;
    publishAt: string | null;
    readableAt: string | null;
  };
  relationships: MangaDexRelationship[];
}

interface MangaDexChapterList {
  result: "ok" | "error";
  data?: MangaDexChapter[];
  limit?: number;
  offset?: number;
  total?: number;
  errors?: Array<{ status: number; title: string; detail: string }>;
}

interface MangaDexMangaAttributes {
  title?: Record<string, string>;
  altTitles?: Array<Record<string, string>>;
}

// --- Options -------------------------------------------------------------

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface MangaDexAdapterOptions {
  /** Override the API base URL (e.g. for a mock server in tests). */
  baseUrl?: string;
  /** Injectable `fetch`. Defaults to the global. */
  fetch?: FetchFn;
  /** Preferred translated languages, most-preferred first. Default: `["en"]`. */
  languages?: string[];
  /**
   * MangaDex omits some content ratings unless asked. Default includes
   * everything except `pornographic`.
   */
  contentRatings?: string[];
  /** Backoff config forwarded to {@link withRetry}. */
  retry?: RetryOptions;
}

// --- Adapter -----------------------------------------------------------

export class MangaDexAdapter implements SourceAdapter<MangaDexChapter> {
  readonly name = "MangaDex";
  readonly baseUrl: string;

  readonly #fetch: FetchFn;
  readonly #languages: string[];
  readonly #contentRatings: string[];
  readonly #retry: RetryOptions;

  constructor(options: MangaDexAdapterOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.#languages = options.languages ?? ["en"];
    this.#contentRatings = options.contentRatings ?? [
      "safe",
      "suggestive",
      "erotica",
    ];
    this.#retry = { isRetryable: isRetryableError, ...options.retry };
  }

  async fetchLatestChapters(
    options: FetchLatestOptions = {},
  ): Promise<MangaDexChapter[]> {
    const languages = options.languages ?? this.#languages;
    const wanted = Math.max(1, options.limit ?? MAX_PAGE_SIZE);

    const chapters: MangaDexChapter[] = [];
    let offset = 0;

    while (chapters.length < wanted) {
      const pageSize = Math.min(MAX_PAGE_SIZE, wanted - chapters.length);
      const url = this.#buildChapterUrl({ languages, limit: pageSize, offset });

      const body = await withRetry(() => this.#getJson(url), this.#retry);
      const page = this.#extractChapters(body, url.toString());

      chapters.push(...page);
      offset += page.length;

      // Stop on a short page (no more full pages upstream) or once we've walked
      // past MangaDex's reported total.
      const total = typeof body.total === "number" ? body.total : offset;
      if (page.length < pageSize || offset >= total) break;
    }

    return chapters.slice(0, wanted);
  }

  normalizeChapter(raw: MangaDexChapter): NormalizedChapter {
    const attrs = raw?.attributes;
    if (!raw?.id || !attrs) {
      throw new MangaDexError("chapter payload is missing `id` or `attributes`");
    }

    const mangaRel = raw.relationships?.find((rel) => rel.type === "manga");
    if (!mangaRel) {
      throw new MangaDexError(`chapter ${raw.id} has no manga relationship`);
    }
    if (!mangaRel.attributes) {
      throw new MangaDexError(
        `chapter ${raw.id}: manga relationship has no attributes — ` +
          "fetch with `includes[]=manga`",
      );
    }

    const seriesTitle = pickSeriesTitle(
      mangaRel.attributes as MangaDexMangaAttributes,
      this.#languages,
    );
    if (!seriesTitle) {
      throw new MangaDexError(
        `chapter ${raw.id}: could not resolve a series title from the manga relationship`,
      );
    }

    return {
      sourceChapterId: raw.id,
      sourceSeriesId: mangaRel.id ?? null,
      seriesTitle,
      normalizedSeriesTitle: normalizeTitle(seriesTitle),
      chapterNumber: parseChapterNumber(attrs.chapter),
      rawTitle: nonEmpty(attrs.title),
      releasedAt: attrs.readableAt ?? attrs.publishAt ?? null,
    };
  }

  // --- internals ------------------------------------------------------

  #buildChapterUrl(params: {
    languages: string[];
    limit: number;
    offset: number;
  }): URL {
    const url = new URL(`${this.baseUrl}/chapter`);
    url.searchParams.set("limit", String(params.limit));
    url.searchParams.set("offset", String(params.offset));
    url.searchParams.set("order[readableAt]", "desc");
    url.searchParams.append("includes[]", "manga");
    for (const lang of params.languages) {
      url.searchParams.append("translatedLanguage[]", lang);
    }
    for (const rating of this.#contentRatings) {
      url.searchParams.append("contentRating[]", rating);
    }
    return url;
  }

  async #getJson(url: URL): Promise<MangaDexChapterList> {
    const res = await this.#fetch(url.toString(), {
      headers: { accept: "application/json", "user-agent": USER_AGENT },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new HttpError(res.status, url.toString(), body);
    }
    return (await res.json()) as MangaDexChapterList;
  }

  #extractChapters(
    body: MangaDexChapterList,
    url: string,
  ): MangaDexChapter[] {
    if (!body || body.result !== "ok" || !Array.isArray(body.data)) {
      const detail =
        body?.errors?.map((e) => e.detail).filter(Boolean).join("; ") ||
        "unexpected response shape";
      throw new MangaDexError(`MangaDex request failed (${url}): ${detail}`);
    }
    return body.data;
  }
}

// --- pure helpers (exported for direct unit testing) ---------------------

/**
 * Parse MangaDex's stringy `chapter` field into a number for dedup.
 * Returns null for absent, blank, or non-numeric values ("Extra", "Oneshot").
 */
export function parseChapterNumber(
  raw: string | null | undefined,
): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/**
 * Resolve a display title from a MangaDex manga's localized title maps,
 * preferring the adapter's configured languages, then English, then any
 * main title, then any alt title.
 */
export function pickSeriesTitle(
  manga: MangaDexMangaAttributes,
  languages: string[],
): string | null {
  const localized = manga.title ?? {};
  for (const lang of [...languages, "en"]) {
    const value = nonEmpty(localized[lang]);
    if (value) return value;
  }
  for (const value of Object.values(localized)) {
    const hit = nonEmpty(value);
    if (hit) return hit;
  }
  for (const alt of manga.altTitles ?? []) {
    for (const value of Object.values(alt)) {
      const hit = nonEmpty(value);
      if (hit) return hit;
    }
  }
  return null;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}
