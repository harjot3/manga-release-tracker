import { describe, expect, it, vi } from "vitest";

import { HttpError } from "../../src/lib/http.js";
import {
  MangaDexAdapter,
  MangaDexError,
  parseChapterNumber,
  pickSeriesTitle,
  type MangaDexChapter,
} from "../../src/sources/mangadex.js";

// --- fixtures ---------------------------------------------------------------

type ChapterOverrides = {
  id?: string;
  attributes?: Partial<MangaDexChapter["attributes"]>;
  relationships?: MangaDexChapter["relationships"];
};

function makeChapter(over: ChapterOverrides = {}): MangaDexChapter {
  return {
    id: over.id ?? "chap-1",
    type: "chapter",
    attributes: {
      chapter: "12",
      title: "The Duel",
      translatedLanguage: "en",
      externalUrl: null,
      publishAt: "2026-08-01T00:00:00+00:00",
      readableAt: "2026-08-02T00:00:00+00:00",
      ...over.attributes,
    },
    relationships: over.relationships ?? [
      {
        id: "manga-1",
        type: "manga",
        attributes: { title: { en: "Kagurabachi" } },
      },
      { id: "grp-1", type: "scanlation_group" },
    ],
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function okList(
  data: MangaDexChapter[],
  extra: Record<string, unknown> = {},
): Response {
  return jsonResponse({
    result: "ok",
    response: "collection",
    data,
    limit: data.length,
    offset: 0,
    total: data.length,
    ...extra,
  });
}

/** Build an adapter whose fetch is driven by `handler`, with retry sleeps stubbed out. */
function adapterWith(
  handler: (url: URL, callIndex: number) => Response | Promise<Response>,
) {
  const urls: URL[] = [];
  const fetchImpl = vi.fn(async (url: string) => {
    const parsed = new URL(url);
    urls.push(parsed);
    return handler(parsed, urls.length - 1);
  });
  const adapter = new MangaDexAdapter({
    baseUrl: "https://api.test",
    fetch: fetchImpl as unknown as typeof fetch,
    retry: { sleep: () => Promise.resolve(), random: () => 0 },
  });
  return { adapter, fetchImpl, urls };
}

// --- normalizeChapter -----------------------------------------------------

describe("MangaDexAdapter.normalizeChapter", () => {
  const adapter = new MangaDexAdapter();

  it("maps a well-formed chapter onto the normalized shape", () => {
    expect(adapter.normalizeChapter(makeChapter())).toEqual({
      sourceChapterId: "chap-1",
      sourceSeriesId: "manga-1",
      seriesTitle: "Kagurabachi",
      normalizedSeriesTitle: "kagurabachi",
      chapterNumber: 12,
      rawTitle: "The Duel",
      releasedAt: "2026-08-02T00:00:00+00:00",
    });
  });

  it("parses decimal chapter numbers", () => {
    const out = adapter.normalizeChapter(
      makeChapter({ attributes: { chapter: "10.5" } }),
    );
    expect(out.chapterNumber).toBe(10.5);
  });

  it("leaves chapterNumber null for unnumbered releases", () => {
    for (const chapter of [null, "", "  ", "Extra", "Oneshot"]) {
      const out = adapter.normalizeChapter(
        makeChapter({ attributes: { chapter } }),
      );
      expect(out.chapterNumber, `chapter=${JSON.stringify(chapter)}`).toBeNull();
    }
  });

  it("normalizes rawTitle to null when the source title is blank", () => {
    expect(
      adapter.normalizeChapter(makeChapter({ attributes: { title: "" } }))
        .rawTitle,
    ).toBeNull();
    expect(
      adapter.normalizeChapter(makeChapter({ attributes: { title: null } }))
        .rawTitle,
    ).toBeNull();
  });

  it("prefers readableAt, falls back to publishAt, then null", () => {
    expect(
      adapter.normalizeChapter(
        makeChapter({ attributes: { readableAt: null } }),
      ).releasedAt,
    ).toBe("2026-08-01T00:00:00+00:00");

    expect(
      adapter.normalizeChapter(
        makeChapter({ attributes: { readableAt: null, publishAt: null } }),
      ).releasedAt,
    ).toBeNull();
  });

  it("derives normalized_title by stripping case and punctuation", () => {
    const out = adapter.normalizeChapter(
      makeChapter({
        relationships: [
          {
            id: "m",
            type: "manga",
            attributes: { title: { en: "JoJo's Bizarre Adventure!!" } },
          },
        ],
      }),
    );
    expect(out.seriesTitle).toBe("JoJo's Bizarre Adventure!!");
    expect(out.normalizedSeriesTitle).toBe("jojo s bizarre adventure");
  });

  it("throws when the chapter has no manga relationship", () => {
    expect(() =>
      adapter.normalizeChapter(
        makeChapter({ relationships: [{ id: "g", type: "scanlation_group" }] }),
      ),
    ).toThrow(MangaDexError);
  });

  it("throws when the manga relationship was not expanded via includes[]", () => {
    expect(() =>
      adapter.normalizeChapter(
        makeChapter({ relationships: [{ id: "manga-1", type: "manga" }] }),
      ),
    ).toThrow(/includes\[\]=manga/);
  });

  it("throws when no usable series title can be resolved", () => {
    expect(() =>
      adapter.normalizeChapter(
        makeChapter({
          relationships: [{ id: "m", type: "manga", attributes: { title: {} } }],
        }),
      ),
    ).toThrow(MangaDexError);
  });
});

// --- fetchLatestChapters ------------------------------------------------

describe("MangaDexAdapter.fetchLatestChapters", () => {
  it("requests /chapter ordered by readableAt with the expected query params", async () => {
    const { adapter, urls } = adapterWith(() => okList([makeChapter()]));

    await adapter.fetchLatestChapters();

    expect(urls).toHaveLength(1);
    const url = urls[0]!;
    expect(url.pathname).toBe("/chapter");
    expect(url.searchParams.get("limit")).toBe("100");
    expect(url.searchParams.get("offset")).toBe("0");
    expect(url.searchParams.get("order[readableAt]")).toBe("desc");
    expect(url.searchParams.getAll("includes[]")).toContain("manga");
    expect(url.searchParams.getAll("translatedLanguage[]")).toEqual(["en"]);
    expect(url.searchParams.getAll("contentRating[]")).toEqual([
      "safe",
      "suggestive",
      "erotica",
    ]);
  });

  it("honours a per-call language override", async () => {
    const { adapter, urls } = adapterWith(() => okList([makeChapter()]));

    await adapter.fetchLatestChapters({ languages: ["fr", "en"] });

    expect(urls[0]!.searchParams.getAll("translatedLanguage[]")).toEqual([
      "fr",
      "en",
    ]);
  });

  it("returns the raw chapter payloads unchanged", async () => {
    const chapters = [makeChapter({ id: "a" }), makeChapter({ id: "b" })];
    const { adapter } = adapterWith(() => okList(chapters));

    await expect(adapter.fetchLatestChapters()).resolves.toEqual(chapters);
  });

  it("paginates when more chapters are requested than one page holds", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) =>
      makeChapter({ id: `p1-${i}` }),
    );
    const page2 = Array.from({ length: 50 }, (_, i) =>
      makeChapter({ id: `p2-${i}` }),
    );

    const { adapter, urls } = adapterWith((url) => {
      const offset = Number(url.searchParams.get("offset"));
      const data = offset === 0 ? page1 : page2;
      return okList(data, { total: 150, offset });
    });

    const result = await adapter.fetchLatestChapters({ limit: 150 });

    expect(result).toHaveLength(150);
    expect(urls.map((u) => u.searchParams.get("offset"))).toEqual(["0", "100"]);
    expect(urls.map((u) => u.searchParams.get("limit"))).toEqual(["100", "50"]);
  });

  it("stops paginating on a short page and slices to the requested limit", async () => {
    const { adapter, urls } = adapterWith(() =>
      okList([makeChapter({ id: "x" }), makeChapter({ id: "y" })], {
        total: 999,
      }),
    );

    const result = await adapter.fetchLatestChapters({ limit: 50 });

    expect(result).toHaveLength(2);
    expect(urls).toHaveLength(1);
  });

  it("retries on a 5xx and then resolves", async () => {
    const { adapter, fetchImpl } = adapterWith((_url, call) =>
      call === 0
        ? jsonResponse({ result: "error" }, 503)
        : okList([makeChapter()]),
    );

    await expect(adapter.fetchLatestChapters()).resolves.toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("throws HttpError on a 4xx without retrying", async () => {
    const { adapter, fetchImpl } = adapterWith(() =>
      jsonResponse({ result: "error" }, 400),
    );

    await expect(adapter.fetchLatestChapters()).rejects.toBeInstanceOf(
      HttpError,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("throws MangaDexError when the API responds 200 with result=error", async () => {
    const { adapter } = adapterWith(() =>
      jsonResponse({
        result: "error",
        errors: [{ status: 400, title: "bad", detail: "bad request" }],
      }),
    );

    await expect(adapter.fetchLatestChapters()).rejects.toBeInstanceOf(
      MangaDexError,
    );
  });
});

// --- pure helpers ------------------------------------------------------

describe("parseChapterNumber", () => {
  it.each([
    ["12", 12],
    ["10.5", 10.5],
    ["0", 0],
    [" 7 ", 7],
  ])("parses %j -> %j", (input, expected) => {
    expect(parseChapterNumber(input)).toBe(expected);
  });

  it.each([[null], [undefined], [""], ["   "], ["Extra"], ["1a"], ["NaN"]])(
    "returns null for %j",
    (input) => {
      expect(parseChapterNumber(input as string | null | undefined)).toBeNull();
    },
  );
});

describe("pickSeriesTitle", () => {
  it("prefers the first configured language that has a value", () => {
    expect(
      pickSeriesTitle({ title: { en: "English", fr: "Français" } }, ["fr", "en"]),
    ).toBe("Français");
  });

  it("falls back to English, then any main title, then alt titles", () => {
    expect(pickSeriesTitle({ title: { en: "English", ja: "日本語" } }, ["de"])).toBe(
      "English",
    );
    expect(pickSeriesTitle({ title: { ja: "日本語" } }, ["de"])).toBe("日本語");
    expect(
      pickSeriesTitle(
        { title: {}, altTitles: [{ "pt-br": "Título" }] },
        ["de"],
      ),
    ).toBe("Título");
  });

  it("returns null when nothing usable is present", () => {
    expect(pickSeriesTitle({}, ["en"])).toBeNull();
    expect(pickSeriesTitle({ title: { en: "  " } }, ["en"])).toBeNull();
  });
});
