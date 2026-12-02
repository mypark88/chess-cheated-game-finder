// content.js
// ------------------------------------------------------------------
// A content script runs inside the Chess.com web page itself, so it can
// read and change the page. Firefox injects it on every page that
// matches "https://www.chess.com/member/*" (see manifest.json).
//
// What it does:
//   1. Works out whose profile we're on from the URL.
//   2. Adds a small floating panel with a "Scan" button.
//   3. On scan, asks background.js for that player's games (via the
//      public API) and for each opponent's account status.
//   4. Lists games against closed accounts in the panel, and (optionally)
//      highlights / filters matching games in the page's own game list.
//
// We use a floating panel rather than editing Chess.com's layout because
// their page structure changes often; a self-contained panel keeps
// working even when their HTML does not look like it used to.
// ------------------------------------------------------------------

(() => {
  // Results codes that mean the game was drawn (from the API docs).
  const DRAW_CODES = new Set([
    "agreed", "repetition", "stalemate", "insufficient",
    "50move", "timevsinsufficient",
  ]);

  // Matches game links such as /game/live/123456 or /game/daily/789.
  const GAME_ID_RE = /\/game\/(live|daily)\/(\d+)/;

  const state = {
    username: null,      // profile we're looking at
    scanning: false,
    stopRequested: false,
    results: [],         // games vs. closed accounts
    matchedIds: new Set(), // game ids for page highlighting
  };

  // ---------- small helpers ----------

  // Tiny element builder. We build DOM nodes instead of using innerHTML
  // so usernames from the API can never be interpreted as HTML.
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") node.className = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    for (const c of children) node.append(c);
    return node;
  }

  function usernameFromUrl() {
    // /member/<user> or /member/<user>/games
    const parts = location.pathname.split("/").filter(Boolean);
    if (parts[0] !== "member" || !parts[1]) return null;
    return decodeURIComponent(parts[1]);
  }

  function gameIdFromUrl(url) {
    const m = GAME_ID_RE.exec(url || "");
    return m ? `${m[1]}/${m[2]}` : null;
  }

  function send(msg) {
    return browser.runtime.sendMessage(msg);
  }

  // ---------- the panel ----------

  let panel, statusLine, list, scanBtn, monthsSel, fairPlayOnly, filterPage;

  function buildPanel() {
    monthsSel = el("select", { title: "How far back to scan" },
      el("option", { value: "1" }, "Last month"),
      el("option", { value: "3" }, "Last 3 months"),
      el("option", { value: "6" }, "Last 6 months"),
      el("option", { value: "12" }, "Last 12 months"),
      el("option", { value: "0" }, "All time (slow)"),
    );
    monthsSel.value = "3";

    fairPlayOnly = el("input", { type: "checkbox", onchange: render });
    filterPage = el("input", { type: "checkbox", onchange: applyPageFilter });

    scanBtn = el("button", { class: "caf-btn", onclick: onScanClick }, "Scan");
    statusLine = el("div", { class: "caf-status" }, "Ready.");
    list = el("ol", { class: "caf-list" });

    const collapseBtn = el("button", {
      class: "caf-icon-btn", title: "Collapse / expand",
      onclick: () => panel.classList.toggle("caf-collapsed"),
    }, "–");

    panel = el("div", { id: "caf-panel" },
      el("div", { class: "caf-header" },
        el("span", { class: "caf-title" }, "Closed-account games"),
        collapseBtn,
      ),
      el("div", { class: "caf-body" },
        el("div", { class: "caf-row" }, monthsSel, scanBtn),
        el("label", { class: "caf-row" }, fairPlayOnly, " Fair-play closures only"),
        el("label", { class: "caf-row" }, filterPage, " Filter games on this page"),
        statusLine,
        list,
      ),
    );
    document.body.append(panel);
  }

  function setStatus(text) {
    statusLine.textContent = text;
  }

  // Which results to show, given the "fair-play only" checkbox.
  function visibleResults() {
    return fairPlayOnly.checked
      ? state.results.filter((g) => g.status === "closed:fair_play_violations")
      : state.results;
  }

  function render() {
    list.replaceChildren();
    const shown = visibleResults();
    state.matchedIds = new Set(shown.map((g) => g.id));

    for (const g of shown) {
      const badge = g.status === "closed:fair_play_violations" ? "fair play" : "closed";
      list.append(
        el("li", { class: `caf-item caf-${g.outcome}` },
          el("span", { class: "caf-outcome" }, g.outcome.toUpperCase()),
          el("a", { href: g.url, target: "_blank", rel: "noopener" },
            `vs ${g.opponent}`),
          el("span", { class: `caf-badge caf-badge-${badge.replace(" ", "-")}` }, badge),
          el("span", { class: "caf-meta" }, `${g.date} · ${g.timeClass}`),
        ),
      );
    }
    applyPageFilter();
  }

  // ---------- scanning ----------

  function onScanClick() {
    if (state.scanning) {
      state.stopRequested = true;
      setStatus("Stopping…");
    } else {
      scan().catch((err) => {
        console.error("[closed-account-filter]", err);
        setStatus(`Error: ${err.message}`);
        finishScan();
      });
    }
  }

  function finishScan() {
    state.scanning = false;
    scanBtn.textContent = "Scan";
  }

  // Turn one API game object into the summary we display, from the point
  // of view of the profile owner.
  function summarize(game, me) {
    const meIsWhite = game.white.username.toLowerCase() === me.toLowerCase();
    const mine = meIsWhite ? game.white : game.black;
    const theirs = meIsWhite ? game.black : game.white;
    const outcome = mine.result === "win" ? "w"
      : DRAW_CODES.has(mine.result) ? "d" : "l";
    return {
      id: gameIdFromUrl(game.url),
      url: game.url,
      opponent: theirs.username,
      outcome,
      timeClass: game.time_class || "",
      date: new Date(game.end_time * 1000).toLocaleDateString(),
      endTime: game.end_time,
    };
  }

  async function scan() {
    const me = state.username;
    state.scanning = true;
    state.stopRequested = false;
    state.results = [];
    render();
    scanBtn.textContent = "Stop";

    // 1) Which months exist?
    setStatus("Fetching game archive list…");
    let archives = await send({ type: "getArchives", username: me });
    const months = Number(monthsSel.value);
    if (months > 0) archives = archives.slice(0, months);
    if (archives.length === 0) {
      setStatus("No games found for this player.");
      return finishScan();
    }

    // 2) Download those months and group games by opponent.
    const byOpponent = new Map(); // opponent (lowercase) -> [summaries]
    let gameCount = 0;
    for (let i = 0; i < archives.length; i++) {
      if (state.stopRequested || state.username !== me) break;
      setStatus(`Downloading month ${i + 1} of ${archives.length}…`);
      const games = await send({ type: "getMonth", url: archives[i] });
      for (const g of games) {
        const s = summarize(g, me);
        const key = s.opponent.toLowerCase();
        if (!byOpponent.has(key)) byOpponent.set(key, []);
        byOpponent.get(key).push(s);
        gameCount++;
      }
    }

    // 3) Check each unique opponent's account status, one at a time.
    const opponents = [...byOpponent.keys()];
    let checked = 0;
    let notFound = 0;
    for (const opp of opponents) {
      if (state.stopRequested || state.username !== me) break;
      checked++;
      setStatus(`Checking opponents: ${checked} / ${opponents.length} ` +
        `(${gameCount} games, ${state.results.length} vs closed so far)`);
      const status = await send({ type: "getPlayerStatus", username: opp });
      if (state.username !== me) break; // user navigated to another profile
      if (status === "not_found") notFound++;
      if (status.startsWith("closed")) {
        for (const s of byOpponent.get(opp)) state.results.push({ ...s, status });
        state.results.sort((a, b) => b.endTime - a.endTime);
        render(); // update the list live as we find matches
      }
    }

    if (state.username !== me) return finishScan();
    const stopped = state.stopRequested ? " (stopped early)" : "";
    const nf = notFound ? ` ${notFound} opponent(s) not found in the API.` : "";
    setStatus(`Done${stopped}: ${state.results.length} of ${gameCount} games ` +
      `were against closed accounts.${nf}`);
    finishScan();
  }

  // ---------- highlighting / filtering the page's own game list ----------

  // Chess.com shows games as rows containing a link to /game/live/<id>.
  // We find those links, mark the rows that match, and (if the checkbox
  // is ticked) hide the rest. This is "best effort": if Chess.com changes
  // its markup, the panel list above still works.
  function applyPageFilter() {
    if (!panel) return;
    const rows = new Map(); // row element -> matched?
    for (const a of document.querySelectorAll('a[href*="/game/"]')) {
      if (panel.contains(a)) continue;
      const id = gameIdFromUrl(a.getAttribute("href"));
      if (!id) continue;
      const row = a.closest("tr") || a;
      rows.set(row, rows.get(row) || state.matchedIds.has(id));
    }
    const hasResults = state.matchedIds.size > 0;
    for (const [row, matched] of rows) {
      row.classList.toggle("caf-match", matched);
      row.classList.toggle("caf-hidden",
        filterPage.checked && hasResults && !matched);
    }
  }

  // Chess.com loads parts of its pages after the fact (and paginates
  // without reloading), so re-apply highlighting when the page changes.
  let pending = false;
  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; applyPageFilter(); }, 300);
  }).observe(document.body, { childList: true, subtree: true });

  // ---------- start up & follow in-page navigation ----------

  function reset() {
    state.username = usernameFromUrl();
    state.results = [];
    state.stopRequested = true; // stop any scan for the previous profile
    if (panel) {
      panel.hidden = !state.username;
      render();
      setStatus(state.username ? `Ready to scan ${state.username}.` : "");
    }
  }

  buildPanel();
  reset();

  // Chess.com is a single-page app: clicking around can change the URL
  // without loading a new page. Check once a second and reset if the
  // profile we're looking at changed.
  let lastUser = state.username;
  setInterval(() => {
    const u = usernameFromUrl();
    if (u !== lastUser) {
      lastUser = u;
      reset();
    }
  }, 1000);
})();
