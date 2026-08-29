import type { NormalizedChapter } from "../sources/types.js";
import { existingChapterKey, resolvedChapterKey } from "./key.js";
import {
  DedupeError,
  type DedupeRepository,
  type DedupeResult,
  type ResolvedChapter,
  type SeriesRecord,
  type SourceBatch,
} from "./types.js";

/**
 * Split chapters on their dedupe key, keeping the first occurrence of each key.
 *
 * Callers pass batches in source-preference order and adapters return chapters
 * newest-first, so "first seen" is the copy we want to keep when the same
 * numbered chapter shows up from more than one source.
 */
export function partitionBatch(chapters: ReadonlyArray<ResolvedChapter>): {
  unique: ResolvedChapter[];
  duplicates: ResolvedChapter[];
} {
  const seen = new Set<string>();
  const unique: ResolvedChapter[] = [];
  const duplicates: ResolvedChapter[] = [];

  for (const resolved of chapters) {
    const key = resolvedChapterKey(resolved);
    if (seen.has(key)) {
      duplicates.push(resolved);
    } else {
      seen.add(key);
      unique.push(resolved);
    }
  }

  return { unique, duplicates };
}

/** Distinct `(title, normalizedTitle)` refs, first display title per series wins. */
function distinctSeriesRefs(
  chapters: ReadonlyArray<NormalizedChapter>,
): Array<{ title: string; normalizedTitle: string }> {
  const byNormalized = new Map<
    string,
    { title: string; normalizedTitle: string }
  >();
  for (const chapter of chapters) {
    if (!byNormalized.has(chapter.normalizedSeriesTitle)) {
      byNormalized.set(chapter.normalizedSeriesTitle, {
        title: chapter.seriesTitle,
        normalizedTitle: chapter.normalizedSeriesTitle,
      });
    }
  }
  return [...byNormalized.values()];
}

/**
 * Turns one or more source adapters' normalized chapters into an insert/skip
 * plan: resolves each chapter's series, collapses duplicates across the merged
 * batches, and checks the rest against what's already stored.
 *
 * Passing every source's batch into a single {@link resolve} call is what lets
 * two sources reporting the same numbered chapter in one poll collapse to a
 * single insert — order `batches` by source preference.
 *
 * Stateless — one instance can serve every poll. All I/O goes through the
 * injected {@link DedupeRepository}.
 */
export class DedupeService {
  constructor(private readonly repo: DedupeRepository) {}

  async resolve(
    batches: ReadonlyArray<SourceBatch>,
  ): Promise<DedupeResult> {
    const allChapters = batches.flatMap((batch) => [...batch.chapters]);
    if (allChapters.length === 0) {
      return {
        toInsert: [],
        alreadyKnown: [],
        batchDuplicates: [],
        series: new Map(),
      };
    }

    // 1. Resolve (or create) every series the batches reference.
    const series = await this.repo.findOrCreateSeries(
      distinctSeriesRefs(allChapters),
    );

    // 2. Attach a series id (and its own source id) to each chapter.
    const resolved: ResolvedChapter[] = [];
    const unresolved: string[] = [];
    for (const batch of batches) {
      for (const chapter of batch.chapters) {
        const record = series.get(chapter.normalizedSeriesTitle);
        if (!record) {
          unresolved.push(chapter.normalizedSeriesTitle);
          continue;
        }
        resolved.push({ chapter, seriesId: record.id, sourceId: batch.sourceId });
      }
    }
    if (unresolved.length > 0) {
      throw new DedupeError(
        `findOrCreateSeries returned no record for: ${[
          ...new Set(unresolved),
        ].join(", ")}`,
      );
    }

    // 3. Collapse chapters that repeat across the merged batches.
    const { unique, duplicates } = partitionBatch(resolved);

    // 4. Ask the DB which survivors it already has.
    const existingKeys = new Set(
      (await this.repo.findExistingChapters(unique)).map(existingChapterKey),
    );

    const toInsert: ResolvedChapter[] = [];
    const alreadyKnown: ResolvedChapter[] = [];
    for (const resolvedChapter of unique) {
      if (existingKeys.has(resolvedChapterKey(resolvedChapter))) {
        alreadyKnown.push(resolvedChapter);
      } else {
        toInsert.push(resolvedChapter);
      }
    }

    return { toInsert, alreadyKnown, batchDuplicates: duplicates, series };
  }
}

export type {
  DedupeRepository,
  DedupeResult,
  ResolvedChapter,
  SeriesRecord,
  SourceBatch,
};
