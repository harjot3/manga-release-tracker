// Latest releases feed (index.html): a reverse-chronological list of new
// chapters, split under "Today / Yesterday / <weekday> / <date>" headings.

import { getLatestReleases } from "./data.js";
import { el, formatRelative, dayBucket } from "./util.js";

const feed = document.querySelector("#feed");

function releaseItem(release) {
  const meta = [];
  if (release.title) {
    meta.push(el("span", { class: "chapter-name", text: release.title }));
    meta.push(" — ");
  }
  meta.push(release.source);
  meta.push(" · ");
  meta.push(formatRelative(release.releasedAt));

  return el("li", { class: "release" }, [
    el("div", { class: "release-line" }, [
      el("span", { class: "series-title", text: release.seriesTitle }),
      el("span", { class: "chapter", text: `Ch. ${release.chapter}` }),
    ]),
    el("div", { class: "release-meta" }, meta),
  ]);
}

function render(releases) {
  feed.replaceChildren();

  if (releases.length === 0) {
    feed.append(
      el("p", { class: "empty", text: "Nothing new right now. Check back later." }),
    );
    return;
  }

  let bucket = null;
  let list = null;
  for (const release of releases) {
    const label = dayBucket(release.releasedAt);
    if (label !== bucket) {
      bucket = label;
      feed.append(el("h2", { class: "day-heading", text: label }));
      list = el("ul", { class: "releases" });
      feed.append(list);
    }
    list.append(releaseItem(release));
  }
}

getLatestReleases()
  .then(render)
  .catch(() => {
    feed.replaceChildren(
      el("p", { class: "empty", text: "Could not load releases just now." }),
    );
  });
