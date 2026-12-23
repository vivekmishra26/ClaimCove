# Contributing to ClaimCove

Thanks for helping. This guide covers local setup, the rules that keep the
extension safe, and how to add a new store module.

---

## Local setup

```sh
npm install          # installs dependencies and runs `wxt prepare`
npm run dev          # Chrome dev build
npm run dev:firefox  # Firefox dev build
npm test             # Vitest unit tests
npm run typecheck    # wxt prepare + tsc --noEmit
npm run build        # both production builds (.output/chrome-mv3, .output/firefox-mv2)
```

Before you open a pull request, make sure `npm run typecheck`,
`npm test` and `npm run build` pass.

---

## Ground rules

1. **Check Now is read-only.** `checkFreeGames()` must never click a claim
   button, add to cart, or change an account. It opens a page (or reads a public
   feed), reads the free-games list, and closes the tab.
2. **Claim Now is the only action allowed to mutate a store account.**
   `claimGame(game)` is the only function that may click through a checkout, and
   it must use the exact `Game` object it was given from the latest scan.
3. **Login probes return at most `{ signedIn, reason?, checkedAt }`.** Never
   read, store, log or transmit passwords, cookies or token values. Do not read
   a token value "just to check it exists" — use DOM indicators or an endpoint's
   HTTP status.
4. **No backend.** Never add a server, analytics, remote logging or telemetry.
   Settings export files must contain preferences only.
5. **Session fetches run in the background only**, with
   `credentials: "include"`. Never call a credentialed fetch from the popup or
   the options page.
6. **Request host access only for enabled stores.** Add new origins to the
   optional list in `wxt.config.ts`; never add static `host_permissions`.
7. **Page functions must be self-contained.** Functions passed to
   `executeInTab` / `executeInAllFrames` are serialized and run inside the store
   page. They cannot use imports or module-scope variables (Firefox MV2 uses
   `tabs.executeScript` with a serialized function). Define small helpers
   (`sleep`, `textOf`, ...) inside the function.
8. **Readable errors.** Throw or return short human sentences
   ("Steam did not show an add-to-account button…"), never raw exceptions. Use
   the `reason` prefixes: `error: ...` maps to login status `error`,
   `unknown: ...` maps to `unknown`, anything else with `signedIn: false` maps
   to `signed_out`.

---

## Adding a new store module

A store is one file that implements three functions. The rest of the extension
(UI, state machine, selection, login gating, in-page card) works from the
`StoreModule` interface.

### 1. Pick the id and add it to the types

In `lib/types.ts`:

- Add the id to `StoreId` and to `STORE_ORDER` (this order is used for display
  and for claiming).
- Add the store to `emptyScan().games` in `emptyScan()` (`lib/state.ts`) and to
  `defaultLoginMap()`.
- Add its display name to `STORE_LABELS` and its disabled default to
  `defaultSettings().enabled`.

### 2. Create `lib/stores/<id>.ts`

Implement `StoreModule` (see `lib/stores/types.ts`):

```ts
import type { StoreModule } from './types';
import type { ClaimResult, Game, LoginState } from '../types';

export const myStore: StoreModule = {
  id: 'myStore',
  label: 'My Store',
  shortLabel: 'Mine',
  brand: '#3366FF',

  // Hostnames of the store's own pages. Used to find open store tabs for the
  // login probe and to decide where the in-page card may appear.
  hosts: ['www.mystore.example'],
  // Match patterns requested as optional host permissions (keep in sync with
  // the optional permission list in wxt.config.ts).
  origins: ['https://www.mystore.example/*'],

  homeUrl: 'https://www.mystore.example/free',
  loginUrl: 'https://www.mystore.example/login',
  loginCheckUrl: 'https://www.mystore.example/account',

  async checkFreeGames(): Promise<Game[]> {
    // READ-ONLY. Example: hidden tab + DOM read.
    return withTempTab(this.homeUrl, async (tabId) => {
      const rows = await executeInTab<Row[]>(tabId, extractRowsInPage, []);
      return (rows ?? []).map((row) => ({
        id: row.id,
        store: 'myStore',
        title: row.title,
        url: row.url,
        claimable: true,
        note: 'Free to keep',
      }));
    });
  },

  async claimGame(game: Game): Promise<ClaimResult> {
    // The ONLY function allowed to change the account.
    return withTempTab(game.url, async (tabId) => {
      const step = await executeInTab<Step>(tabId, claimInPage, []);
      // Map the page result to claimed / already_owned / failed.
      return toClaimResult(step);
    });
  },

  async detectLogin(options = {}): Promise<LoginState> {
    // 1. Existing tab, 2. optional verification tab, 3. endpoint status.
    // Return only { signedIn, reason?, checkedAt }.
  },
};
```

Checklist for the three functions:

- **`checkFreeGames()`** — must return `Game[]` with `id`, `store`, `title`,
  `url` and `claimable`. Set `claimable: false` (with a `note`) for anything
  listed but not claimable right now. It must be safe to run while the user is
  signed out. Throw a readable `Error` if the store page or feed does not look
  as expected.
- **`claimGame(game)`** — validate `game.store === '<id>'`, open the game URL in
  a hidden tab with `withTempTab`, run self-contained page functions, and return
  `{ ok: true, status: 'claimed' }`, `{ ok: true, status: 'already_owned' }` or
  `{ ok: false, status: 'failed', reason }`. Only report success when the page
  confirms it. Never throw raw errors; catch and return
  `{ ok: false, status: 'failed', reason: readableError(error) }`.
- **`detectLogin(options)`** — follow the shared priority order with the helpers
  in `lib/stores/shared.ts`:
  1. `probeOpenStoreTab({ hosts, loginCheckUrl, probeDom })` — an existing store
     tab.
  2. `probeVerificationTab(...)` — only when `options.allowVerificationTab !== false`.
  3. A session endpoint via `sessionFetch(url)` from the background: treat
     401/403 as signed out, 200 as signed in, anything else as
     `error: <Store> returned an unexpected page (HTTP xxx)`.
  The DOM probe (`probeDom`) returns `{ signedIn: true | false | null }`;
  `null` means "could not tell" and moves on to the next step.

### 3. Register the module

In `lib/stores/index.ts`:

```ts
import { myStore } from './myStore';

export const STORES: Record<StoreId, StoreModule> = {
  // ...
  myStore: myStore,
};
```

### 4. Declare the optional host permission

Add every origin from `origins` to `OPTIONAL_HOST_PERMISSIONS` in
`wxt.config.ts`. Do **not** add static `host_permissions`. The Options page
requests each store's origins only when the user enables that store.

### 5. Nothing else is needed

- The popup store grid, login pills, list-only toggles and game rows are driven
  by the registry and the scan result.
- Claim Now reads only from the latest scan and the selection, claims one game
  at a time, skips `signed_out` / `unknown` stores with
  `skipped: not signed in`, and writes claim records.
- The in-page card is injected on `hosts` pages once the store is enabled and
  its permission is granted.
- If the store needs special pacing (like Epic's 30–90 s cooldown between
  checkouts), add it in `lib/runner.ts` keyed by the store id, next to the Epic
  cooldown.
- If a store needs a custom login mapping, keep the convention: `reason`
  starting with `error:` or `unknown:`; otherwise false means `signed_out`.

### 6. Tests

Add pure-logic tests where it makes sense. Page-scraping code depends on live
pages and is kept small and separate; helpers such as parsers, selection
echoing or login mapping should be exported and covered by `tests/*.test.ts`.
Run `npm test`.

### 7. Replace an existing stub

GOG, IndieGala and Prime Gaming are created with `createStubStore()` in
`lib/stores/stubs.ts`. To make one real:

1. Create `lib/stores/gog.ts` (or the matching file) that exports the real
   module.
2. Import it instead of the stub in `lib/stores/index.ts`.
3. Remove the store from `stubs.ts` (and its "not implemented yet" note in the
   Options page).
4. Update the store table in `README.md`.

---

## Project conventions

- TypeScript strict mode; WXT `verbatimModuleSyntax` is on, so use
  `import type` for types.
- UI: shared glass primitives live in `components/`; design tokens live in
  `assets/glass.css`. Reuse them instead of adding new colours or shadows.
- State: the background is the only writer of `runState`; UI code reads from
  the Zustand mirror (`lib/client-store.ts`) and sends messages through
  `sendRequest()`. Button/tooltip rules belong in `lib/state.ts` so tests cover
  them.
- Storage: always go through `lib/storage.ts`; never call
  `browser.storage.local` directly from UI code.
- No new runtime dependencies without a clear reason.
- Keep user-facing text short and plain.
