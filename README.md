# manga-release-tracker

Polls multiple manga sources on a schedule, deduplicates new chapter releases
across sources, stores them, and notifies subscribed users. See `CLAUDE.md` for
architecture and status.

## Frontend

Static, hand-written pages under `public/` — no framework, no build step. Vercel
serves the directory at the site root alongside the `api/` functions.

```
public/
├── index.html        latest releases feed
├── browse.html       title search over the tracked catalog, with follow toggles
├── css/styles.css    one stylesheet — warm paper, hairline rules, one muted accent
└── js/
    ├── data.js       the only module that fetches data (mock-backed for now)
    ├── mock-data.js  placeholder catalog + feed until api/ serves real data
    ├── releases.js   feed page
    ├── browse.js     browse page
    └── util.js       DOM + date helpers
```

`js/data.js` is the seam: every function there resolves from `mock-data.js`
today and has the real endpoint noted above it (`GET /api/releases`,
`GET /api/series`, `/api/subscriptions`). Swapping to the live API is a
one-file change once those endpoints exist. Follow state is stored in
`localStorage` until auth is wired up.

Run it locally with any static server from `public/`, e.g.
`python3 -m http.server` or `npx serve`, or `vercel dev` from the repo root to
get the API routes too.
