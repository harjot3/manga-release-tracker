import type { NormalizedChapter } from "../sources/types.js";

/** A row from `series`. */
export interface SeriesRecord {
  id: string;
  title: string;
  normalizedTitle: string;
}

/** One source adapter's normalized output for a single poll. */
export interface SourceBatch {
  /** The source's `sources.id`. */
  sourceId: string;
  chapters: ReadonlyArray<NormalizedChapter>;
}

/** A {@link NormalizedChapter} with its series resolved to a `series.id`. */
export interface ResolvedChapter {
  chapter: NormalizedChapter;
  seriesId: string;
  sourceId: string;
}

/**
 * The subset of a `chapters` row the dedupe check needs back from the
 * repository to recognise a chapter we already store.
 */
export interface ExistingChapterRef {
  seriesId: string;
  sourceId: string;
  chapterNumber: number | null;
  sourceChapterId: string;
}

/** Outcome of running a batch of normalized chapters through the dedupe pass. */
export interface DedupeResult {
  /** New, unique chapters — `poll.ts` inserts these and enqueues notifications. */
  toInsert: ResolvedChapter[];
  /** Chapters already present in `chapters` (matched by dedupe key). */
  alreadyKnown: ResolvedChapter[];
  /** Rows dropped because an earlier row in the same batch has the same key. */
  batchDuplicates: ResolvedChapter[];
  /** Every series touched by the batch, keyed by normalized title. */
  series: Map<string, SeriesRecord>;
}

/**
 * Everything the {@link DedupeService} needs from the database. Implemented
 * against Supabase in `src/db/`; a fake stands in for it in tests.
 */
export interface DedupeRepository {
  /**
   * Resolve every referenced series, creating any that don't exist yet, and
   * return them keyed by `normalizedTitle`. Must be safe to call concurrently
   * (upsert on `series.normalized_title`).
   */
  findOrCreateSeries(
    refs: ReadonlyArray<{ title: string; normalizedTitle: string }>,
  ): Promise<Map<string, SeriesRecord>>;

  /**
   * Return the candidates that already exist in `chapters`, matched on
   * `(series_id, chapter_number)` or `(source_id, source_chapter_id)`.
   */
  findExistingChapters(
    candidates: ReadonlyArray<ResolvedChapter>,
  ): Promise<ExistingChapterRef[]>;
}

/** Thrown when the repository returns data the service can't reconcile. */
export class DedupeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DedupeError";
  }
}
