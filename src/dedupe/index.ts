export { DedupeService, partitionBatch } from "./dedupe.js";
export {
  dedupeKey,
  existingChapterKey,
  resolvedChapterKey,
  type DedupeKeyParts,
} from "./key.js";
export {
  DedupeError,
  type DedupeRepository,
  type DedupeResult,
  type ExistingChapterRef,
  type ResolvedChapter,
  type SeriesRecord,
  type SourceBatch,
} from "./types.js";
