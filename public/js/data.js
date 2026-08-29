// The only place the frontend talks to for data.
//
// Right now every function resolves from the bundled fixtures in
// `mock-data.js`. When the serverless API in `api/` is live, replace each
// body with the matching `fetch(...)` call noted above it — the pages import
// only from here, so nothing else has to change.

import { MOCK_RELEASES, MOCK_SERIES } from "./mock-data.js";

const FOLLOW_KEY = "mrt.following";
const NET_DELAY = 160; // ms — mimic a round-trip so loading states get exercised

const settle = (value) =>
  new Promise((resolve) => setTimeout(() => resolve(value), NET_DELAY));

/**
 * Newest chapter releases across every series and source, newest first.
 * API: GET /api/releases?limit=<n>
 */
export async function getLatestReleases({ limit = 50 } = {}) {
  const rows = [...MOCK_RELEASES]
    .sort((a, b) => new Date(b.releasedAt) - new Date(a.releasedAt))
    .slice(0, limit);
  return settle(rows);
}

/**
 * Series whose title contains `query` (case-insensitive), A–Z. Empty query
 * returns the whole catalog.
 * API: GET /api/series?q=<query>
 */
export async function searchSeries(query = "") {
  const needle = query.trim().toLowerCase();
  const rows = MOCK_SERIES.filter(
    (s) => needle === "" || s.title.toLowerCase().includes(needle),
  ).sort((a, b) => a.title.localeCompare(b.title));
  return settle(rows);
}

/**
 * Series ids the visitor follows. Browser-local until auth lands; then this
 * becomes GET /api/subscriptions.
 */
export function getFollowing() {
  try {
    return new Set(JSON.parse(localStorage.getItem(FOLLOW_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
}

/**
 * Follow (`followed = true`) or unfollow a series.
 * API: POST / DELETE /api/subscriptions  { seriesId }
 */
export async function setFollowing(seriesId, followed) {
  const current = getFollowing();
  if (followed) current.add(seriesId);
  else current.delete(seriesId);
  try {
    localStorage.setItem(FOLLOW_KEY, JSON.stringify([...current]));
  } catch {
    // storage unavailable (private mode, etc.) — follow state stays in-memory
  }
  return settle(followed);
}
