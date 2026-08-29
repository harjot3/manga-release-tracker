import { beforeEach, describe, expect, it } from "vitest";

import {
  DedupeError,
  DedupeService,
  existingChapterKey,
  partitionBatch,
  resolvedChapterKey,
} from "../../src/dedupe/index.js";
import type {
  DedupeRepository,
  ExistingChapterRef,
  ResolvedChapter,
  SeriesRecord,
} from "../../src/dedupe/index.js";
import type { NormalizedChapter } from "../../src/sources/types.js";

// --- fixtures -----------------------------------------------------------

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

/** In-memory stand-in for the Supabase-backed repository. */
class FakeRepo implements DedupeRepository {
  readonly series = new Map<string, SeriesRecord>();
  readonly stored: ExistingChapterRef[] = [];
  readonly createdTitles: string[] = [];
  findOrCreateSeriesCalls = 0;
  findExistingChaptersCalls = 0;
  lastCandidates: readonly ResolvedChapter[] = [];
  #seq = 0;

  seedSeries(normalizedTitle: string, id = `series-${normalizedTitle}`): this {
    this.series.set(normalizedTitle, {
      id,
      title: normalizedTitle,
      normalizedTitle,
    });
    return this;
  }

  storeChapter(ref: ExistingChapterRef): this {
    this.stored.push(ref);
    return this;
  }

  async findOrCreateSeries(
    refs: ReadonlyArray<{ title: string; normalizedTitle: string }>,
  ): Promise<Map<string, SeriesRecord>> {
    this.findOrCreateSeriesCalls++;
    const out = new Map<string, SeriesRecord>();
    for (const ref of refs) {
      let record = this.series.get(ref.normalizedTitle);
      if (!record) {
        record = {
          id: `series-new-${++this.#seq}`,
          title: ref.title,
          normalizedTitle: ref.normalizedTitle,
        };
        this.series.set(ref.normalizedTitle, record);
        this.createdTitles.push(ref.normalizedTitle);
      }
      out.set(ref.normalizedTitle, record);
    }
    return out;
  }

  async findExistingChapters(
    candidates: ReadonlyArray<ResolvedChapter>,
  ): Promise<ExistingChapterRef[]> {
    this.findExistingChaptersCalls++;
    this.lastCandidates = candidates;
    const wanted = new Set(candidates.map(resolvedChapterKey));
    return this.stored.filter((ref) => wanted.has(existingChapterKey(ref)));
  }
}

// --- partitionBatch --------------------------------------------------

describe("partitionBatch", () => {
  const resolved = (over: Partial<NormalizedChapter>, seriesId = "s1"): ResolvedChapter => ({
    chapter: normalized(over),
    seriesId,
    sourceId: "mangadex",
  });

  it("keeps the first of each dedupe key and reports the rest as duplicates", () => {
    const first = resolved({ sourceChapterId: "a", rawTitle: "A" });
    const dupe = resolved({ sourceChapterId: "b", rawTitle: "B different title" });
    const other = resolved({ sourceChapterId: "c", chapterNumber: 13 });

    const { unique, duplicates } = partitionBatch([first, dupe, other]);

    expect(unique).toEqual([first, other]);
    expect(duplicates).toEqual([dupe]);
  });

  it("does not merge unnumbered chapters with different source ids", () => {
    const a = resolved({ chapterNumber: null, sourceChapterId: "os-a" });
    const b = resolved({ chapterNumber: null, sourceChapterId: "os-b" });

    const { unique, duplicates } = partitionBatch([a, b]);

    expect(unique).toHaveLength(2);
    expect(duplicates).toHaveLength(0);
  });
});

// --- DedupeService.resolve --------------------------------------------

describe("DedupeService.resolve", () => {
  let repo: FakeRepo;
  let service: DedupeService;

  beforeEach(() => {
    repo = new FakeRepo();
    service = new DedupeService(repo);
  });

  it("returns an empty plan for empty input without touching the repo", async () => {
    const result = await service.resolve([{ sourceId: "mangadex", chapters: [] }]);

    expect(result).toEqual({
      toInsert: [],
      alreadyKnown: [],
      batchDuplicates: [],
      series: new Map(),
    });
    expect(repo.findOrCreateSeriesCalls).toBe(0);
    expect(repo.findExistingChaptersCalls).toBe(0);
  });

  it("classifies every chapter as new when the DB is empty", async () => {
    const chapters = [
      normalized({ sourceChapterId: "md-12", chapterNumber: 12 }),
      normalized({ sourceChapterId: "md-13", chapterNumber: 13 }),
    ];

    const result = await service.resolve([
      { sourceId: "mangadex", chapters },
    ]);

    expect(result.toInsert).toHaveLength(2);
    expect(result.alreadyKnown).toHaveLength(0);
    expect(result.batchDuplicates).toHaveLength(0);
    expect(result.toInsert.every((c) => c.seriesId === repo.series.get("kagurabachi")!.id)).toBe(true);
    expect(repo.findOrCreateSeriesCalls).toBe(1);
  });

  it("resolves a distinct series only once even across many chapters", async () => {
    const chapters = Array.from({ length: 5 }, (_, i) =>
      normalized({ sourceChapterId: `md-${i}`, chapterNumber: i }),
    );

    await service.resolve([{ sourceId: "mangadex", chapters }]);

    expect(repo.createdTitles).toEqual(["kagurabachi"]);
  });

  it("skips chapters already stored, matched by series + number", async () => {
    repo.seedSeries("kagurabachi", "s1");
    // Stored copy came from a different source with a different id/title.
    repo.storeChapter({
      seriesId: "s1",
      sourceId: "weebcentral",
      chapterNumber: 12,
      sourceChapterId: "wc-999",
    });

    const result = await service.resolve([
      {
        sourceId: "mangadex",
        chapters: [
          normalized({ sourceChapterId: "md-12", chapterNumber: 12 }),
          normalized({ sourceChapterId: "md-14", chapterNumber: 14 }),
        ],
      },
    ]);

    expect(result.alreadyKnown.map((c) => c.chapter.chapterNumber)).toEqual([12]);
    expect(result.toInsert.map((c) => c.chapter.chapterNumber)).toEqual([14]);
  });

  it("collapses the same numbered chapter reported by two sources in one poll", async () => {
    repo.seedSeries("kagurabachi", "s1");

    const result = await service.resolve([
      {
        sourceId: "mangadex",
        chapters: [
          normalized({
            sourceChapterId: "md-12",
            chapterNumber: 12,
            rawTitle: "Chapter 12",
            releasedAt: "2026-08-02T00:00:00Z",
          }),
        ],
      },
      {
        sourceId: "weebcentral",
        chapters: [
          normalized({
            sourceChapterId: "wc-12",
            chapterNumber: 12,
            rawTitle: "Ch. 12 - The Duel",
            releasedAt: "2026-08-02T06:30:00Z",
          }),
        ],
      },
    ]);

    expect(result.toInsert).toHaveLength(1);
    expect(result.toInsert[0]!.sourceId).toBe("mangadex"); // first batch wins
    expect(result.batchDuplicates).toHaveLength(1);
    expect(result.batchDuplicates[0]!.sourceId).toBe("weebcentral");
    // The DB check only sees the survivor.
    expect(repo.lastCandidates).toHaveLength(1);
  });

  it("keeps two sources' unnumbered oneshots as separate inserts", async () => {
    repo.seedSeries("kagurabachi", "s1");

    const result = await service.resolve([
      {
        sourceId: "mangadex",
        chapters: [normalized({ chapterNumber: null, sourceChapterId: "md-os" })],
      },
      {
        sourceId: "weebcentral",
        chapters: [normalized({ chapterNumber: null, sourceChapterId: "wc-os" })],
      },
    ]);

    expect(result.toInsert).toHaveLength(2);
    expect(result.batchDuplicates).toHaveLength(0);
  });

  it("re-running the same poll produces no inserts once chapters are stored", async () => {
    repo.seedSeries("kagurabachi", "s1");
    const batch = {
      sourceId: "mangadex",
      chapters: [
        normalized({ sourceChapterId: "md-12", chapterNumber: 12 }),
        normalized({ chapterNumber: null, sourceChapterId: "md-os" }),
      ],
    };

    const first = await service.resolve([batch]);
    expect(first.toInsert).toHaveLength(2);

    // Simulate poll.ts persisting the plan.
    for (const c of first.toInsert) {
      repo.storeChapter({
        seriesId: c.seriesId,
        sourceId: c.sourceId,
        chapterNumber: c.chapter.chapterNumber,
        sourceChapterId: c.chapter.sourceChapterId,
      });
    }

    const second = await service.resolve([batch]);
    expect(second.toInsert).toHaveLength(0);
    expect(second.alreadyKnown).toHaveLength(2);
  });

  it("merges series that differ only by display title casing/punctuation", async () => {
    const result = await service.resolve([
      {
        sourceId: "mangadex",
        chapters: [
          normalized({
            seriesTitle: "Kagurabachi",
            normalizedSeriesTitle: "kagurabachi",
            sourceChapterId: "md-12",
            chapterNumber: 12,
          }),
        ],
      },
      {
        sourceId: "weebcentral",
        chapters: [
          normalized({
            seriesTitle: "KAGURABACHI!!",
            normalizedSeriesTitle: "kagurabachi",
            sourceChapterId: "wc-13",
            chapterNumber: 13,
          }),
        ],
      },
    ]);

    const seriesIds = new Set(result.toInsert.map((c) => c.seriesId));
    expect(seriesIds.size).toBe(1);
    expect(repo.createdTitles).toEqual(["kagurabachi"]);
  });

  it("throws DedupeError if the repository omits a referenced series", async () => {
    const brokenRepo: DedupeRepository = {
      findOrCreateSeries: async () => new Map(),
      findExistingChapters: async () => [],
    };

    await expect(
      new DedupeService(brokenRepo).resolve([
        { sourceId: "mangadex", chapters: [normalized()] },
      ]),
    ).rejects.toBeInstanceOf(DedupeError);
  });
});
