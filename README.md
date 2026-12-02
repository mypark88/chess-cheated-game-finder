# Chess.com Closed-Account Game Filter (Firefox, Manifest V3)

A small Firefox extension that finds the games a Chess.com player has played
against opponents whose accounts are now **closed**. A closed account is often
(but not always) a fair-play ban, so this is a quick first pass at spotting
games against cheaters.

It works on:

- Profile pages: `https://www.chess.com/member/<username>`
- Game history pages: `https://www.chess.com/member/<username>/games`

## Load it in Firefox (temporary install)

1. Download this whole folder (`closed-account-filter`) to your computer.
2. In Firefox, open the address `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and pick the `manifest.json` file in the folder.
4. Firefox shows a permissions prompt for `api.chess.com`. If it doesn't, open
   `about:addons`, click the extension, go to **Permissions**, and turn on
   access to `api.chess.com`. (Firefox treats MV3 host permissions as
   optional by default, so this step is sometimes needed.)
5. Open any `chess.com/member/<username>` page. A dark panel appears in the
   bottom-right corner.

A temporary add-on is removed when Firefox restarts; just load it again. After
you edit any file, click **Reload** next to the extension on the
`about:debugging` page, then refresh the Chess.com tab.

## Using it

1. Pick how far back to look (default: last 3 months) and click **Scan**.
2. The panel lists every game against a closed account, newest first, with
   your result (W/L/D), the opponent, and a badge:
   - **fair play**: the API reports `closed:fair_play_violations`
   - **closed**: closed for another or unstated reason
3. **Fair-play closures only** hides the plain "closed" ones.
4. **Filter games on this page** hides every row in Chess.com's own game
   list that isn't a match (matches get a red outline either way). This only
   affects games already shown on the page; the panel list covers everything
   that was scanned.

Click **Stop** during a scan to end it early and keep what was found.

## How it works (and why)

### API instead of scraping

Chess.com has a free, public, read-only
[Published-Data API](https://www.chess.com/news/view/published-data-api).
Two endpoints do all the work:

| Endpoint | What we get |
| --- | --- |
| `/pub/player/{user}/games/archives` then `/pub/player/{user}/games/{YYYY}/{MM}` | Every game in each month, with both players' usernames and results |
| `/pub/player/{user}` | That player's `status`: `basic`, `premium`, `staff`, `mod`, `closed` or `closed:fair_play_violations` |

Scraping the web page instead would be fragile: Chess.com changes its HTML
often, only shows one page of games at a time, and doesn't show an opponent's
account status in the game list. The API is stable and documented.

The page is still used a little: the extension looks for links like
`/game/live/123456` on the page to outline and filter matching rows. If
Chess.com changes its markup, that part may stop working, but the panel
keeps working.

### Being polite to the API

Chess.com says one request at a time never gets rate-limited, but parallel
requests can be blocked. So `background.js` puts every request in a single
queue and retries with a short wait if it gets `429 Too Many Requests`.

Each opponent's status is cached in `browser.storage.local`. Closed accounts
stay cached for good; open accounts are re-checked after 7 days. A second
scan of the same profile is therefore almost instant.

A first scan of a busy player can take a minute or two, since every unique
opponent needs its own request. That's why the default is 3 months.

### The files

| File | Role |
| --- | --- |
| `manifest.json` | Tells Firefox what the extension is, what it may access (`storage`, `api.chess.com`), and which pages get the content script. |
| `background.js` | The "back office". Calls the API, queues requests, caches statuses. Has no visible page. |
| `content.js` | Runs inside the Chess.com page. Builds the panel, runs the scan by asking `background.js` for data, and highlights rows. |
| `content.css` | Panel styles. Every class starts with `caf-` so it can't clash with Chess.com's CSS. |

The content script and background script talk with
`browser.runtime.sendMessage({ type: "getPlayerStatus", username })`, and the
background answers with a Promise. Each message is short, which suits
Manifest V3: Firefox can put an idle background script to sleep, and a new
message simply wakes it up.

Chess.com is a single-page app (clicking around can change the URL without
loading a new page), so `content.js` checks the URL once a second and resets
the panel when you move to a different profile.

## Debugging tips

- **Content script logs:** open the normal web console on the Chess.com tab
  (F12). Errors are prefixed with `[closed-account-filter]`.
- **Background script logs:** on `about:debugging`, click **Inspect** next
  to the extension.
- **Clear the cache:** in that Inspect console, run
  `browser.storage.local.clear()`.

## Known limits / ideas for later

- "Closed" is only a proxy. Some accounts close voluntarily, and the API only
  marks fair-play closures specifically. Abuse closures show as plain `closed`.
- A username that the API returns 404 for is counted as "not found", not
  closed, since we can't tell why it's missing.
- Ideas: a toolbar popup, export results to CSV, filter by time class, show
  rating changes that were refunded, or use the opponent's join date and
  game count as extra signals.
