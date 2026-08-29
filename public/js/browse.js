// Browse the catalog (browse.html): a title search over the tracked series,
// each with a Follow toggle. Follow state is browser-local for now (see
// data.js).

import { searchSeries, getFollowing, setFollowing } from "./data.js";
import { el, formatRelative, debounce } from "./util.js";

const listEl = document.querySelector("#series-list");
const formEl = document.querySelector("#search-form");
const inputEl = document.querySelector("#search-input");

let following = getFollowing();

function followButton(series) {
  const isFollowed = following.has(series.id);
  const button = el("button", {
    class: isFollowed ? "follow is-following" : "follow",
    type: "button",
    "aria-pressed": String(isFollowed),
    text: isFollowed ? "Following" : "Follow",
  });

  button.addEventListener("click", async () => {
    const next = !following.has(series.id);
    button.disabled = true;
    await setFollowing(series.id, next);
    following = getFollowing();
    button.disabled = false;
    button.classList.toggle("is-following", next);
    button.setAttribute("aria-pressed", String(next));
    button.textContent = next ? "Following" : "Follow";
  });

  return button;
}

function seriesRow(series) {
  const summary = [
    `Latest Ch. ${series.latestChapter}`,
    formatRelative(series.latestAt),
    series.sources.join(", "),
  ].join(" · ");

  return el("li", { class: "series-row" }, [
    el("div", { class: "series-info" }, [
      el("span", { class: "series-title", text: series.title }),
      el("p", { class: "series-sub", text: summary }),
    ]),
    followButton(series),
  ]);
}

function render(rows) {
  listEl.replaceChildren();
  if (rows.length === 0) {
    listEl.append(
      el("li", {}, el("p", { class: "empty", text: "No series match that search." })),
    );
    return;
  }
  for (const series of rows) listEl.append(seriesRow(series));
}

function runSearch() {
  searchSeries(inputEl.value)
    .then(render)
    .catch(() => {
      listEl.replaceChildren(
        el("li", {}, el("p", { class: "empty", text: "Could not load the catalog." })),
      );
    });
}

formEl.addEventListener("submit", (event) => {
  event.preventDefault();
  runSearch();
});
inputEl.addEventListener("input", debounce(runSearch, 200));

runSearch();
