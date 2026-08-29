import { describe, expect, it } from "vitest";

import {
  dedupeKey,
  existingChapterKey,
  resolvedChapterKey,
} from "../../src/dedupe/index.js";
import type {
  ExistingChapterRef,
  ResolvedChapter,
} from "../../src/dedupe/index.js";
import type { NormalizedChapter } from "../../src/sources/types.js";

function normalized(over: Partial<NormalizedChapter> = {}): NormalizedChapter {
  return {
    sourceChapterId: "sc-1",
    sourceSeriesId: "ss-1",
    seriesTitle: "Kagurabachi",
    normalizedSeriesTitle: "kagurabachi",
    chapterNumber: 12,
    rawTitle: "The Duel",
    releasedAt: "2026-08-02T00:00:00Z",
    ...over,
  };
}

describe("dedupeKey", () => {
  it("keys numbered chapters on series + number, ignoring source and title", () => {
    const a = dedupeKey({
      seriesId: "series-1",
      sourceId: "mangadex",
      chapterNumber: 12,
      sourceChapterId: "md-aaa",
    });
    const b = dedupeKey({
      seriesId: "series-1",
      sourceId: "weebcentral",
      chapterNumber: 12,
      sourceChapterId: "wc-zzz",
    });
    expect(a).toBe(b);
  });

  it("separates different numbers and different series", () => {
    const base = {
      seriesId: "series-1",
      sourceId: "mangadex",
      sourceChapterId: "x",
    };
    expect(dedupeKey({ ...base, chapterNumber: 12 })).not.toBe(
      dedupeKey({ ...base, chapterNumber: 13 }),
    );
    expect(dedupeKey({ ...base, chapterNumber: 12 })).not.toBe(
      dedupeKey({ ...base, seriesId: "series-2", chapterNumber: 12 }),
    );
  });

  it("treats 12 and 12.0 as the same chapter but 12 and 12.5 as different", () => {
    const base = {
      seriesId: "s",
      sourceId: "md",
      sourceChapterId: "x",
    };
    expect(dedupeKey({ ...base, chapterNumber: 12 })).toBe(
      dedupeKey({ ...base, chapterNumber: 12.0 }),
    );
    expect(dedupeKey({ ...base, chapterNumber: 12 })).not.toBe(
      dedupeKey({ ...base, chapterNumber: 12.5 }),
    );
  });

  it("keys unnumbered chapters on source + source_chapter_id", () => {
    const oneshot = {
      seriesId: "series-1",
      sourceId: "mangadex",
      chapterNumber: null,
      sourceChapterId: "md-oneshot",
    };
    // Same source + id => same key even if we pretend the series differs.
    expect(dedupeKey(oneshot)).toBe(
      dedupeKey({ ...oneshot, seriesId: "series-2" }),
    );
    // Different source => different key: two sources' oneshots stay distinct.
    expect(dedupeKey(oneshot)).not.toBe(
      dedupeKey({ ...oneshot, sourceId: "weebcentral" }),
    );
  });

  it("never collides a numbered key with an unnumbered one", () => {
    expect(
      dedupeKey({
        seriesId: "x",
        sourceId: "x",
        chapterNumber: 1,
        sourceChapterId: "x",
      }),
    ).not.toBe(
      dedupeKey({
        seriesId: "x",
        sourceId: "x",
        chapterNumber: null,
        sourceChapterId: "x",
      }),
    );
  });
});

describe("resolvedChapterKey / existingChapterKey", () => {
  it("agree for the same logical chapter coming from each side", () => {
    const resolved: ResolvedChapter = {
      chapter: normalized({ chapterNumber: 40, sourceChapterId: "md-40" }),
      seriesId: "series-9",
      sourceId: "mangadex",
    };
    const existing: ExistingChapterRef = {
      seriesId: "series-9",
      sourceId: "mangadex",
      chapterNumber: 40,
      sourceChapterId: "md-40",
    };
    expect(resolvedChapterKey(resolved)).toBe(existingChapterKey(existing));
  });

  it("agree for an unnumbered chapter via source + id", () => {
    const resolved: ResolvedChapter = {
      chapter: normalized({ chapterNumber: null, sourceChapterId: "md-os" }),
      seriesId: "series-9",
      sourceId: "mangadex",
    };
    const existing: ExistingChapterRef = {
      seriesId: "series-DIFFERENT",
      sourceId: "mangadex",
      chapterNumber: null,
      sourceChapterId: "md-os",
    };
    expect(resolvedChapterKey(resolved)).toBe(existingChapterKey(existing));
  });
});
