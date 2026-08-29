import type { ExistingChapterRef, ResolvedChapter } from "./types.js";

export interface DedupeKeyParts {
  seriesId: string;
  sourceId: string;
  chapterNumber: number | null;
  sourceChapterId: string;
}

// uuids and decimal numbers contain none of these, so it's an unambiguous join.
const SEP = "|";

/**
 * The cross-source dedup key — decision #3 in CLAUDE.md.
 *
 * Numbered chapters key on `series + chapter_number`: two sources reporting
 * "chapter 12" of the same series produce the same key regardless of their raw
 * titles or timestamps, so we store and notify once.
 *
 * Unnumbered chapters (oneshots, specials) have no comparable number, so they
 * key on `source + source_chapter_id` instead — matching the
 * `chapters_source_chapter_key` unique index. We still never re-ingest the same
 * chapter from the same source, but two different sources' oneshots for a series
 * stay distinct.
 */
export function dedupeKey(parts: DedupeKeyParts): string {
  if (parts.chapterNumber !== null) {
    return ["n", parts.seriesId, String(parts.chapterNumber)].join(SEP);
  }
  return ["s", parts.sourceId, parts.sourceChapterId].join(SEP);
}

export function resolvedChapterKey(resolved: ResolvedChapter): string {
  return dedupeKey({
    seriesId: resolved.seriesId,
    sourceId: resolved.sourceId,
    chapterNumber: resolved.chapter.chapterNumber,
    sourceChapterId: resolved.chapter.sourceChapterId,
  });
}

export function existingChapterKey(row: ExistingChapterRef): string {
  return dedupeKey(row);
}
