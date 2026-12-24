# CLAUDE.md

A personal Chess.com Firefox extension, built with a coding agent

## Project

A hobby **Firefox Manifest V3 extension** for Chess.com. On profile pages
(`https://www.chess.com/member/<user>`) and game history pages
(`.../member/<user>/games`) it finds games played against opponents whose
accounts are now **closed** due to fair-play ban.

## File layout

| File | Role |
| --- | --- |
| `manifest.json` | MV3 manifest. Permissions: `storage`, host `https://api.chess.com/*`. Content script matches `https://www.chess.com/member/*`. Firefox-only `background.scripts` (event page, not a service worker). Gecko id `closed-account-filter@mypark88`, min Firefox 115. |
| `background.js` | All network calls to the Chess.com API. Serial request queue, 429 retry with backoff, status cache in `browser.storage.local`. Answers messages from the content script. |
| `content.js` | Runs inside the Chess.com page. Builds the floating panel, runs the scan by messaging `background.js`, renders results, and highlights or hides matching rows in the page's own game list. Wrapped in an IIFE. |
| `content.css` | Panel and row-highlight styles. |
| `README.md` | User-facing install, usage and design notes. |

There is no build step, bundler, package.json, linter config, or test suite.
The files are loaded as-is.

## Development

There are no build, lint, or test commands. The dev loop is manual:

- **Load:** open `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → pick `manifest.json`.
- **After any edit:** click Reload next to the extension on `about:debugging`, then refresh the Chess.com tab. Temporary add-ons are removed when Firefox restarts.
- **Content script logs:** the normal page console (F12) on the Chess.com tab.
- **Background script logs:** click Inspect next to the extension on `about:debugging`.
- **Clear the status cache:** in the background Inspect console, run `browser.storage.local.clear()`.
- **Check the manifest:** if the extension fails to load, `about:debugging` shows the manifest error.

## Architecture

The big picture spans two files that must be read together.

- **Two contexts, one message channel.** `content.js` runs inside the Chess.com page and can't make cross-origin API calls. `background.js` has host permission for `api.chess.com`, so it owns all fetching and caching. They talk only through `browser.runtime.sendMessage` with four message types: `getArchives`, `getMonth`, `getPlayerStatus`, and `clearCache`. To add an API call, add a `case` in the router at the bottom of `background.js` and a `send()` call in `content.js`.
- **Scan pipeline** (`scan()` in `content.js`): `getArchives` for the profile user → `getMonth` for each monthly archive in range, newest first → collect unique opponents → `getPlayerStatus` for each → `summarize()` turns each game into a row → `render()` updates the panel.
- **Single request queue.** `enqueue()` in `background.js` runs every fetch one at a time, and `fetchJson()` retries on HTTP 429 with backoff. This is the one place to change if request pacing ever needs revisiting.
- **Status cache policy.** Closed statuses are kept forever. Other statuses are re-checked after 7 days (`OPEN_STATUS_TTL_MS`). A 404 is stored as `not_found` and is never counted as closed.
- **Page integration.** `GAME_ID_RE` pulls game IDs out of links in Chess.com's own game list. `applyPageFilter()` uses them to outline or hide rows. If Chess.com changes its markup, only this part breaks; the panel keeps working.
- **Single-page app handling.** A 1-second `setInterval` in `content.js` watches the URL and calls `reset()` when the profile changes.

## Conventions and rules

- **Be polite to the API.** Requests go one at a time through the queue in
  `background.js`. Do not add parallel fetching. Chess.com may block clients
  that send parallel requests.
- **Never use `innerHTML` with API data.** Build the DOM with the `el()`
  helper in `content.js`, so usernames can't inject HTML. This also keeps
  the extension passing AMO's linter.
- Prefix every CSS class and id with `caf-` so they can't clash with
  Chess.com's own styles.
- Use the `browser.*` namespace with Promises (Firefox), not `chrome.*`
  callbacks.
- Plain modern JavaScript. No frameworks and no dependencies unless the
  owner agrees.
- Comment generously in plain English. The comments are part of how the
  owner learns.
- Log errors with the `[closed-account-filter]` prefix.
- When behaviour changes, update `README.md`. Bump `version` in
  `manifest.json` for user-visible releases.

## GitHub and pull requests

- Repository: https://github.com/mypark88/chess-cheated-game-finder
  (owner `mypark88`, repo `chess-cheated-game-finder`, default branch `main`).
- The extension files live at the **root** of the repo, so `manifest.json`
  sits next to this file.
- **Always confirm with the owner before you push, open a PR, or merge.**
  Committing locally is fine without asking.
- Never commit directly to `main`. Make a branch for each change:
  - `feature/<short-description>` for new behaviour, e.g. `feature/csv-export`
  - `fix/<short-description>` for bug fixes, e.g. `fix/row-highlight-after-pagination`
  - `docs/<short-description>` for changes to README or CLAUDE.md only
- Commit messages: a short summary in the imperative mood ("Add CSV export",
  not "Added…"), 72 characters or fewer. If the reason isn't obvious, add a
  blank line and a few lines on *why*. Keep each commit focused on one thing.
- Never commit secrets, `node_modules/`, or build output (`web-ext-artifacts/`).
- PR description layout:
  - **What**: one or two sentences on the change.
  - **Why**: the problem it solves.
  - **How to test**: steps in Firefox (load the extension through `about:debugging`, then say which page to open, what to click, and what should happen).
  - **Notes**: anything not yet tested on live Chess.com, and any follow-ups.
- Before opening a PR, check three things:
  - The extension still loads with no manifest errors (see Development).
  - README.md and CLAUDE.md match the new behaviour (see Conventions).
  - `version` in `manifest.json` is bumped if the change is user-visible.
- Explain git steps in plain terms as you do them, since the owner is
  learning.
