# ClaimCove

ClaimCove is a browser extension that checks and claims free games from the
Epic Games Store, Steam, GOG, IndieGala and Prime Gaming. It runs entirely in
your browser, uses the sessions you already have, never stores passwords, and
has no backend server.

- **WXT** extension framework, **React 18** + **TypeScript**, **Tailwind CSS**
  with custom glass utilities, **Zustand** for popup/options state,
  **webextension-polyfill**, **Vitest**.
- One codebase, two builds: **Chrome / Edge / Brave (Manifest V3)** and
  **Firefox (Manifest V2)**.

> **Status:** Epic Games Store and Steam are implemented end to end (login
> detection, free-game scan, claiming). GOG, IndieGala and Prime Gaming use the
> same store interface as stubs: they can be enabled, report login state
> `unknown`, and return a readable "not implemented yet" message on scan.
> Store page markup is not a public contract, so selectors are best-effort and
> kept in one place per store.

---

## Install

### Requirements

- Node.js 20 or newer (tested on Node 24) and npm.

### Build

```sh
npm install            # also runs `wxt prepare`
npm run build          # builds both targets
# or separately:
npm run build:chrome   # -> .output/chrome-mv3
npm run build:firefox  # -> .output/firefox-mv2
```

Other scripts:

| Command | What it does |
| --- | --- |
| `npm run dev` | WXT dev server for Chrome (loads the extension automatically) |
| `npm run dev:firefox` | WXT dev server for Firefox |
| `npm run typecheck` | `wxt prepare` + `tsc --noEmit` |
| `npm test` | Vitest unit tests (state machine, scheduler, storage) |
| `npm run icons` | Regenerates `public/icon/*.png` |

### Load in Chrome / Edge / Brave

1. Run `npm run build:chrome`.
2. Open `chrome://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose `.output/chrome-mv3`.
5. Open ClaimCove from the toolbar. On first install the Settings page opens so
   you can turn on a store (this is when the browser asks for that store's
   access).

### Load in Firefox

1. Run `npm run build:firefox`.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and choose `.output/firefox-mv2/manifest.json`.
4. Open ClaimCove from the toolbar and enable a store in Settings.

### Load from a zip (no build needed)

1. Unzip the build for your browser:
   - Chrome / Edge / Brave: `claimcove-chrome-mv3.zip`
   - Firefox: `claimcove-firefox-mv2.zip`
2. Chrome / Edge / Brave: open `chrome://extensions`, turn on **Developer
   mode**, click **Load unpacked**, and choose the unzipped folder (the one with
   `manifest.json`).
3. Firefox: open `about:debugging#/runtime/this-firefox`, click **Load
   Temporary Add-on…**, and choose `manifest.json` in the unzipped folder.
4. Open ClaimCove from the toolbar (pin it from the extensions menu if it is
   hidden). The Settings page opens on first install.
5. Sign in to the store in your normal browser window first (Epic or Steam),
   then come back to Settings and turn that store on. The browser asks for
   access to that store's site; allow it.

Firefox temporary add-ons are removed when the browser closes. Load it again
after a restart.

---

## No data leaves your browser

ClaimCove has no server, no account, no analytics and no telemetry. Nothing is
uploaded anywhere.

- Everything ClaimCove knows lives in `browser.storage.local` in your own
  browser profile: settings, the last scan result, your selection, claim
  records, and a tiny login cache.
- Login detection returns **only** `{ signedIn, reason?, checkedAt }`. ClaimCove
  never reads, stores, logs or transmits passwords, cookies or session tokens.
  Token values are never read, even to check whether they exist.
- Store requests go directly from your browser to the store's own site, using
  the session cookies your browser already has for that store. Requests that
  need your session are made from the background worker only, with
  `credentials: "include"`. The popup never fetches with credentials.
- Export/import files contain preferences only. They have no secrets.
- Website contents are never sent to any AI service or third party.

---

## Check Now vs Claim Now

They are two separate actions with separate message types, separate background
handlers and different powers.

| | **Check Now** (`CHECK_NOW`) | **Claim Now** (`CLAIM_NOW`) |
| --- | --- | --- |
| Question it answers | "What is out there right now?" | "Add these games to my account." |
| Can change a store account? | **No. Read-only.** | **Yes. The only action allowed to.** |
| Opens checkout tabs? | No | Yes, one hidden tab per claim, closed afterwards |
| Adds games to a library? | No | Yes |
| Opens tabs to scan free games? | Yes (hidden, read-only; closed afterwards) | Only if no scan exists yet (it runs Check Now first) |
| What it writes | Scan result (per store: title, store, URL, `claimable`), login states, `lastCheckedAt`, selection | Claim records (success/failure/skipped), `lastClaimRunAt`, claim summary |
| Which games it uses | Every enabled store | **Only** games present in the latest scan result **and** selected by you |
| Button enabled when | Idle (or after a finished run) and at least one store is on | Scan has claimable games, at least one is selected, no run is active |
| Runs on a schedule? | Yes (browser start, every 1/6/12 hours, or daily) | No. Always manual. |

Button rules you will see:

- No claimable games in the scan → Claim Now is disabled with the tooltip
  **"Nothing to claim — run Check Now first."**
- List-only mode is on and you selected 0 games → Claim Now is disabled with
  **"Select at least one game to claim."**
- While Check Now runs, both buttons are disabled and the header shows
  **"Checking…"**.
- While Claim Now runs, both buttons are disabled and a progress strip shows
  **"Claiming 2 of 5 — Steam"**.

How Claim Now behaves:

- It claims one game at a time, store by store, in a hidden tab. The tab is
  closed after each claim.
- Epic get a random **30–90 second cooldown between checkouts**.
- Stores whose login state is `signed_out` or `unknown` are skipped and get a
  claim record with reason `skipped: not signed in`.
- Claim Now never invents games. If a game is not in the latest scan, it cannot
  be claimed, even if it is still selected in storage.
- After a game is claimed (or found already owned), it is removed from your
  selection so a second Claim Now does not retry it.

---

## Three glass surfaces

1. **Toolbar popup** — 420 px wide, max height 600 px. Glass header with the
   wordmark and a status pill ("3 stores ready · 1 needs login"), Check Now /
   Claim Now buttons with a "Last checked 4 min ago · 3 games waiting." line,
   a store grid (badge, login pill, free-game count, per-store "List only"
   switch), a scrollable game list grouped by store with checkboxes and an
   "Open" ghost button, and a footer with "Open settings" and the version.
2. **Options page** (full tab) — three stacked glass panels:
   - **Stores**: per-store toggle, login state, "Test connection", host-access
     status, "Grant access" when needed, "Log in" link when signed out.
   - **Schedule**: radio rows for browser start / every 1 hour / every 6 hours /
     every 12 hours / daily at a chosen time.
   - **Advanced**: list-only default, Steam minimum review score, export/import
     settings JSON.
3. **In-page glass card** (content script) — a dismissible card at the
   bottom-right (24 px margin) on enabled store pages: "ClaimCove — 2 free games
   detected on this store" with a "Check Now" button and "Dismiss for this
   session". It ignores pointer events outside the card, auto-hides while a
   checkout modal is open, and shows "Open ClaimCove to select games" in
   list-only mode.

The design tokens are defined once in `assets/glass.css` (navy-to-indigo
gradient, animated aurora blobs behind the glass, `rgba(255,255,255,0.08)` +
`blur(24px) saturate(160%)`, `1px rgba(255,255,255,0.12)` border with a
`rgba(255,255,255,0.22)` top highlight, `0 8px 32px rgba(0,0,0,0.35)` shadow,
inner glow, 16/12/20 px radii, primary gradient `#7C5CFF → #4CC9F0`, SVG noise
at ~3% opacity). Motion respects `prefers-reduced-motion`.

---

## Login / session detection

Each enabled store has a login state: `signed_in`, `signed_out`, `unknown` or
`error`. The popup shows the cached state immediately so it never blocks on a
network call. Detection runs in this order:

1. **Cached status** from the last probe (shown at once).
2. **Session probe via an existing tab**: if a tab is open on the store's
   domain, a small self-contained function runs in that tab through
   `scripting.executeScript` (MV3) or `tabs.executeScript` (MV2 Firefox). It
   reads only DOM indicators.
3. **Background verification tab**: if no store tab is open and the caller
   allows it (popup open with a stale cache, or "Test connection"), a hidden
   tab is opened, probed and closed. A scan of every store never opens these
   extra tabs.
4. **Store endpoint fallback**: a background `fetch` with
   `credentials: "include"` reads only the HTTP status.

| Store | Login probe | Endpoint fallback |
| --- | --- | --- |
| Epic | DOM indicators on an Epic tab / account page | `GET /id/api/account` (200 JSON = signed in, 401/403 JSON = signed out), then order history (redirect to `/login` or 401/403 = signed out, 200 JSON = signed in). `/id/api/authenticate` is not used: it answers 204 even with no session |
| Steam | DOM indicators on a Steam tab (`#account_pulldown` vs a "login" link) | `GET /account/`: redirect to `/login` = signed out, account page = signed in |
| GOG, IndieGala, Prime | stub → `unknown` | — |

Popup pills: green **"Signed in"**, amber **"Sign in needed"** with an inline
**"Log in"** link, grey **"Unknown"** (card: "Status unavailable — run Check
Now" + "Open store"), red for an error with a short readable message such as
"Epic returned an unexpected page (HTTP 500)."

---

## Run state machine

One object in storage (`runState`) drives the UI. The **background is the only
writer**; the popup and options page read it and dispatch messages
(`CHECK_NOW`, `CLAIM_NOW`, `SELECT_GAME`, `POPUP_OPENED`, `TEST_CONNECTION`,
`UPDATE_SETTINGS`, `ACK_DONE`) with `browser.runtime.sendMessage`.

```ts
{
  status: "idle" | "checking" | "claiming" | "done" | "error",
  storeId?: StoreId,
  progress?: { current: number, total: number },
  lastCheckedAt?: number,
  lastClaimRunAt?: number,
  login: { epic: "signed_in", steam: "signed_out", ... },
  error?: string,
  claimSummary?: { claimed, alreadyOwned, skipped, failed },
  doneKind?: "check" | "claim"
}
```

| Status | Popup behaviour |
| --- | --- |
| `idle` | Check Now enabled; Claim Now enabled only with claimable, selected games |
| `checking` | Both buttons disabled, header spinner "Checking…", store cards show a scan pulse |
| `claiming` | Both buttons disabled, progress strip visible, "Claiming 2 of 5 — Steam" |
| `done` (claim) | Glass toast: "Claimed 2 games · 1 skipped · 0 failed" |
| `error` | Glass banner with a "Retry Check" action |

The reducer and the button/tooltip rules are pure functions in `lib/state.ts`
and are covered by unit tests.

---

## Permissions

Nothing is requested at install time. Host access is **optional** and requested
one store at a time, only when you switch that store on in Settings. Switching
a store off releases that access again.

| Permission | Why |
| --- | --- |
| `storage` | Save settings, scan results, selection, claim records, login cache locally |
| `alarms` | Run scheduled Check Now scans |
| `scripting` (MV3 only) | Run the read-only probes and claim steps in store tabs; inject the in-page card |
| Optional host access, per store | Read free games and claim in that store with your existing session |

Optional host origins and what they cover:

| Store | Origins | Used for |
| --- | --- | --- |
| Epic | `https://*.epicgames.com/*`, `https://store-site-backend-static.ak.epicgames.com/*` | Store pages, account probe, checkout iframe, public free-games feed |
| Steam | `https://store.steampowered.com/*`, `https://steamcommunity.com/*` | Search page scan, app page claim, session probe, public review summary |
| GOG | `https://www.gog.com/*` | Stub (card only) |
| IndieGala | `https://www.indiegala.com/*` | Stub (card only) |
| Prime Gaming | `https://gaming.amazon.com/*`, `https://www.amazon.com/*` | Stub (card only) |

ClaimCove does **not** request the `tabs` permission. Tab URLs are read only
for stores you granted access to (the host permission covers that).

---

## Implementation notes and decisions

- **Epic free-games list**: read from Epic's public promotions feed
  (`freeGamesPromotions`) with no credentials. A game counts as a current
  giveaway when an active promotional offer has `discountPercentage === 0`
  (Epic's encoding of 100% off) and the price is 0. Holiday giveaways can
  report `originalPrice: 0` in the feed, so the original price is not used as a
  filter; the dated promotion is the signal. This is read-only.
- **Epic claim**: opens the game page in a hidden tab, clicks the "Get"
  call-to-action, then looks for "I Agree" / "Place Order" in **every frame**
  of the tab, because Epic's checkout modal is a cross-origin iframe under
  `*.epicgames.com`. Success is reported only when the page shows an order
  confirmation or the CTA changes to "In Library". If Epic changes the flow,
  the claim fails with a readable message instead of guessing.
- **Epic cooldown**: a random 30–90 s wait between two Epic checkouts (never
  before the first). During long waits the background makes a cheap API call
  every 20 s to keep the MV3 service worker alive.
- **Steam free-games list**: opens `search/?maxprice=free&specials=1` in a
  hidden tab, reads result rows whose discount badge is exactly `-100%`, closes
  the tab. Free-to-play titles have no discount badge and are not included.
- **Steam review filter**: when "Steam minimum review score" is above 0, each
  game's public review summary is read. Games below the minimum stay listed but
  are not claimable and carry a note that says why.
- **Steam claim**: opens the app page, passes the age gate when possible (best
  effort), clicks "Add to Account" / "Add to Library", confirms the modal if one
  appears, and reports success only when Steam's page confirms the add or the
  button becomes "Play Now". Steam's button is `<a href="javascript:addToCart(id)">`,
  and a click from the extension's isolated script world does not run that link,
  so the click runs in the page's own JS context (`world: "MAIN"`, MV3). When
  signed out, Steam sends the tab to `/login/?redir=...`; the claim stops there
  with "Not signed in to Steam. Log in, then run Claim Now again."
- **Firefox MV2**: `scripting` is MV3-only in these builds, so script injection
  uses `tabs.executeScript` with a serialized self-contained function. All page
  functions are written to be self-contained for this reason.
- **In-page card styling**: the card CSS is compiled to a string (`?inline`) and
  placed in the shadow root. No `web_accessible_resources` file is needed.
- **Interrupted runs**: if the background stops mid-run (browser closed, update,
  crash), the stored `checking`/`claiming` status is moved back to `idle` on the
  next start. Login state, timestamps and the last scan are kept.
- **Scheduled runs** are scans only. Claiming stays manual.
- **Stubs**: GOG, IndieGala and Prime Gaming implement the same three
  functions; scan throws a readable "coming soon" error, login returns
  `unknown`, and claim returns a failed result. No account is touched.

---

## Project layout

```
entrypoints/
  background.ts              service worker / background: state machine owner, alarms, messages
  popup/                     React glass popup (420 x 600)
  options/                   React glass settings page (full tab)
  store-card.content/        content script: in-page glass card (shadow DOM)
lib/
  types.ts                   shared types (StoreId, Game, LoginProbe, RunState, Settings, ...)
  state.ts                   defaults, normalisation, reducer, button/tooltip rules, messages
  storage.ts                 typed browser.storage.local wrapper + subscriptions
  scheduler.ts               alarm planning/registration (pure functions + thin wrapper)
  runner.ts                  Check Now / Claim Now / login refresh orchestration
  tabs.ts                    tab helpers, script execution (MV3 + MV2), session fetch
  permissions.ts             optional host permission helpers
  inject.ts                  injects the in-page card into enabled store tabs
  client-store.ts            Zustand store for popup + options (read-only mirror of storage)
  stores/
    types.ts                 StoreModule interface
    shared.ts                tab probes, public fetch, probe helpers
    epic.ts                  Epic Games Store (implemented)
    steam.ts                 Steam (implemented)
    stubs.ts                 GOG, IndieGala, Prime Gaming (stubs)
    index.ts                 store registry
components/                  GlassCard, GlassButton, GlassModal, StoreBadge, StatusPill,
                             ProgressStrip, Toggle, Aurora
assets/glass.css             glass tokens + primitives (shared by all three surfaces)
tests/                       Vitest tests for state, scheduler, storage (+ browser mock)
scripts/make-icons.mjs       generates public/icon/*.png
```

---

## Tests

```sh
npm test
```

- `tests/state.test.ts` — reducer transitions, login probe mapping, settings
  normalisation, selection rules, Claim Now button/tooltip rules, summaries.
- `tests/scheduler.test.ts` — interval parsing, next daily run (including
  rollover), alarm plans, alarm registration/replacement with a fake
  `browser.alarms`.
- `tests/storage.test.ts` — typed storage wrapper, deep-merge settings patch,
  scan/selection round trips, login cache field whitelist, claim log cap,
  storage subscriptions. `tests/mocks/browser.ts` provides the in-memory
  `webextension-polyfill` fake.

The automated checks are unit tests only. The built extension was also loaded
in real Chrome (fresh profile, headless) against the live Epic and Steam sites
to test the signed-out paths: login probe, Check Now, Claim Now skipping stores
that are not signed in, the Steam claim login-redirect handling, "Test
connection" and the in-page card. A claim with a signed-in account was not
verified (no test accounts), Epic's checkout could not be observed (its store
pages answered with a bot check from the test machine), and Firefox was not
run.

---

## Known limitations

- Epic and Steam page structures change without notice. A failed claim records
  a readable reason instead of retrying blindly.
- Cross-origin checkout frames are only scriptable when their host is covered by
  the Epic host permission (`*.epicgames.com`). A frame on another domain cannot
  be reached; the claim then fails with a clear message.
- Claiming uses your existing browser session. If you are signed out, or a store
  shows a captcha / 2FA / age check that needs a human, the claim stops with a
  message; finish it manually in the store tab.
- GOG, IndieGala and Prime Gaming are stubs (see above).
- A scheduled scan needs the browser to be running; if it was closed at the
  scheduled time, the next alarm fires after start.

## License

Private project. Use at your own risk and respect each store's terms of service.
