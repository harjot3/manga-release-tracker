// Small DOM + formatting helpers shared by the pages. No dependencies.

/**
 * Build an element. `attrs.class` sets className, `attrs.text` sets textContent,
 * an `onX` function attaches an `X` listener, anything else becomes an
 * attribute. `children` is an element, a string, null, or an array of those.
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2), value);
    } else {
      node.setAttribute(key, value);
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** "just now", "40 min ago", "6 hr ago", "yesterday", "3 days ago", "Aug 24". */
export function formatRelative(iso) {
  const then = new Date(iso);
  const minutes = Math.round((Date.now() - then.getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return then.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Groups a timestamp into the feed's day heading. */
export function dayBucket(iso) {
  const when = new Date(iso).getTime();
  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const DAY = 86400000;
  if (when >= startOfToday) return "Today";
  if (when >= startOfToday - DAY) return "Yesterday";
  if (when >= startOfToday - 6 * DAY) {
    return new Date(iso).toLocaleDateString(undefined, { weekday: "long" });
  }
  return new Date(iso).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
  });
}

/** Trailing-edge debounce. */
export function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}
