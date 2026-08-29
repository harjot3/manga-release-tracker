/**
 * Shared contract every manga source implements.
 *
 * Design decision #1 in CLAUDE.md: adding a new source should never require
 * touching polling or notification code — they only ever see {@link SourceAdapter}
 * and {@link NormalizedChapter}.
 */

/** A chapter release from any source, mapped onto our own schema's vocabulary. */
export interface NormalizedChapter {
  /**
   * Stable identifier for this chapter *within the source*. Used to skip
   * re-processing chapters we've already ingested from the same source.
   */
  sourceChapterId: string;

  /** The source's own identifier for the series, when it exposes one. */
  sourceSeriesId: string | null;

  /** Canonical series title as reported by the source (goes to `series.title`). */
  seriesTitle: string;

  /**
   * Lowercased / punctuation-stripped series title used to match the same work
   * across sources (goes to `series.normalized_title`). See
   * {@link normalizeTitle}.
   */
  normalizedSeriesTitle: string;

  /**
   * Numeric chapter number for cross-source dedup, or null for unnumbered
   * releases (oneshots, specials). Matches `chapters.chapter_number`.
   */
  chapterNumber: number | null;

  /** The source's unmodified chapter title (goes to `chapters.raw_title`). */
  rawTitle: string | null;

  /**
   * When the chapter became publicly readable, as an ISO 8601 string, or null
   * if the source doesn't say. Matches `chapters.released_at`.
   */
  releasedAt: string | null;
}

export interface FetchLatestOptions {
  /** Max chapters to return. Adapters may cap this at the source's page size. */
  limit?: number;
  /** Restrict to these translated languages (e.g. `["en"]`). */
  languages?: string[];
}

/**
 * @typeParam TRaw - the source's own chapter payload shape, passed straight
 * from {@link SourceAdapter.fetchLatestChapters} to
 * {@link SourceAdapter.normalizeChapter}.
 */
export interface SourceAdapter<TRaw = unknown> {
  /** Human-readable name; must match `sources.name` in the DB. */
  readonly name: string;

  /** API base URL; must match `sources.base_url` in the DB. */
  readonly baseUrl: string;

  /**
   * Fetch the most recently released chapters, newest first. Wraps its network
   * calls in {@link withRetry} so a rate-limited upstream doesn't fail the run.
   */
  fetchLatestChapters(options?: FetchLatestOptions): Promise<TRaw[]>;

  /** Map one raw chapter payload onto {@link NormalizedChapter}. Pure. */
  normalizeChapter(raw: TRaw): NormalizedChapter;
}

/**
 * Canonicalize a title for cross-source matching: lowercase, strip diacritics,
 * drop punctuation, collapse whitespace.
 *
 * This is deliberately shared so every adapter derives `normalized_title` the
 * same way — otherwise "Kagurabachi" and "KAGURABACHI!" become different series.
 */
export function normalizeTitle(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // combining diacritical marks
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}
