// background.js
// ------------------------------------------------------------------
// The background script is the extension's "back office". It has no
// page of its own. The content script (content.js) sends it small
// requests with browser.runtime.sendMessage, and it answers them.
//
// Why fetch from here instead of from content.js?
//   * Our manifest grants this script "host_permissions" for
//     https://api.chess.com/*, so it can call the API without worrying
//     about the web page's cross-origin (CORS) rules.
//   * It keeps a cache of player statuses in browser.storage.local, so
//     repeat scans are fast and we don't hammer Chess.com's API.
//
// Each message is handled quickly and independently. That matters in
// Manifest V3, where Firefox may put an idle background script to sleep;
// short request/response messages wake it up as needed.
// ------------------------------------------------------------------

const API = "https://api.chess.com/pub";

// How long to trust a cached "this account is open" answer before
// asking again. Closed accounts are cached forever (they rarely reopen).
const OPEN_STATUS_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// Chess.com asks API clients not to send many requests at once. We make
// every request wait its turn in a single queue (one at a time).
let queue = Promise.resolve();
function enqueue(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {}); // keep the queue alive if a task fails
  return run;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Fetch JSON from the API, one request at a time, retrying politely if
// Chess.com says "429 Too Many Requests".
async function fetchJson(url) {
  return enqueue(async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (res.status === 429) {
        await sleep(1000 * (attempt + 1)); // back off: 1s, 2s, 3s...
        continue;
      }
      if (res.status === 404) return { notFound: true };
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return { data: await res.json() };
    }
    throw new Error(`Rate limited too many times for ${url}`);
  });
}

// Returns the list of monthly archive URLs for a player, newest first.
async function getArchives(username) {
  const { data, notFound } = await fetchJson(
    `${API}/player/${encodeURIComponent(username)}/games/archives`
  );
  if (notFound) return [];
  return (data.archives || []).slice().reverse();
}

// Returns all games in one monthly archive.
async function getMonth(archiveUrl) {
  const { data, notFound } = await fetchJson(archiveUrl);
  if (notFound) return [];
  return data.games || [];
}

// Returns a player's account status, e.g. "basic", "premium",
// "closed", "closed:fair_play_violations". Uses the cache when it can.
async function getPlayerStatus(username) {
  const key = `status:${username.toLowerCase()}`;
  const stored = (await browser.storage.local.get(key))[key];
  if (stored) {
    const isClosed = stored.status.startsWith("closed");
    const fresh = Date.now() - stored.checkedAt < OPEN_STATUS_TTL_MS;
    if (isClosed || fresh) return stored.status;
  }

  const { data, notFound } = await fetchJson(
    `${API}/player/${encodeURIComponent(username)}`
  );
  // A 404 means the API has no such username any more. We record it as
  // "not_found" so the UI can show it separately; it is NOT counted as
  // closed, because we can't tell why it's missing.
  const status = notFound ? "not_found" : data.status || "unknown";
  await browser.storage.local.set({ [key]: { status, checkedAt: Date.now() } });
  return status;
}

// Message router: content.js calls browser.runtime.sendMessage({type, ...})
// and whatever we return (a Promise) becomes its answer.
browser.runtime.onMessage.addListener((msg) => {
  switch (msg.type) {
    case "getArchives":
      return getArchives(msg.username);
    case "getMonth":
      return getMonth(msg.url);
    case "getPlayerStatus":
      return getPlayerStatus(msg.username);
    case "clearCache":
      return browser.storage.local.clear().then(() => true);
    default:
      return undefined; // not ours
  }
});
