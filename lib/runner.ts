import browser from 'webextension-polyfill';
import { hasStorePermission } from './permissions';
import {
  appendClaimLog,
  getLoginProbe,
  getRunState,
  getScan,
  getSelection,
  getSettings,
  saveLoginProbe,
  setRunState,
  setScan,
  setSelection,
} from './storage';
import {
  enabledStores,
  isBusy,
  loginStatusFromProbe,
  reconcileSelection,
  runStateReducer,
  selectedClaimableGames,
  summarizeClaims,
  toggleGameSelection,
} from './state';
import { STORES, type StoreModule } from './stores';
import { epicCooldownMs } from './stores/epic';
import { makeProbe } from './stores/shared';
import { sleep } from './tabs';
import {
  STORE_ORDER,
  readableError,
  type ClaimRecord,
  type ClaimResult,
  type ClaimSummary,
  type Game,
  type LoginProbe,
  type LoginStatus,
  type RunState,
  type ScanResult,
  type Selection,
  type StoreId,
} from './types';

/**
 * Background runner: owns Check Now and Claim Now.
 *
 *   Check Now  -> read-only. Scans enabled stores, updates login states, writes
 *                 the scan result and the selection. Never clicks a claim button.
 *   Claim Now  -> reads the latest scan, claims ONLY selected claimable games
 *                 from it, one at a time, and writes a claim record per game.
 *
 * The popup and options page never call store modules directly; they send
 * messages and read state from storage.
 */

export interface RunResult {
  ok: boolean;
  error?: string;
  busy?: boolean;
  summary?: ClaimSummary;
}

/** Login probes older than this are refreshed when the popup opens. */
export const LOGIN_FRESH_MS = 5 * 60 * 1000;

let activeRun: 'check' | 'claim' | null = null;

export function isRunActive(): boolean {
  return activeRun !== null;
}

/**
 * MV3 service workers can be stopped after ~30s idle. Epic's cooldown waits
 * 30-90s between checkouts, so a cheap extension API call every 20s keeps the
 * worker alive for the length of a run.
 */
function startKeepAlive(): () => void {
  const timer = setInterval(() => {
    try {
      void browser.runtime.getPlatformInfo().catch(() => undefined);
    } catch {
      // ignore
    }
  }, 20_000);
  return () => clearInterval(timer);
}

function cloneIdle(state: RunState): RunState {
  return {
    ...state,
    status: 'idle',
    storeId: undefined,
    progress: undefined,
    error: undefined,
    claimSummary: undefined,
    doneKind: undefined,
  };
}

/**
 * If the service worker stopped in the middle of a run (browser closed, update,
 * crash), the stored status can be stuck on "checking"/"claiming". On start we
 * move it back to "idle" so the buttons work again. Login state, timestamps and
 * the last scan are kept.
 */
export async function recoverStaleRunState(): Promise<void> {
  const state = await getRunState();
  if (state.status === 'checking' || state.status === 'claiming') {
    await setRunState(cloneIdle(state));
  }
}

async function probeStoreLogin(store: StoreModule, allowVerificationTab: boolean): Promise<LoginProbe> {
  try {
    const probe = await store.detectLogin({ allowVerificationTab });
    return {
      signedIn: probe.signedIn === true,
      ...(probe.reason ? { reason: String(probe.reason).slice(0, 200) } : {}),
      checkedAt: probe.checkedAt || Date.now(),
    };
  } catch (error) {
    return makeProbe(
      false,
      `error: ${store.label} could not be checked. ${readableError(error, '')}`.trim(),
    );
  }
}

/** Cleans data from a store module before it enters the scan result. */
function sanitizeGames(storeId: StoreId, found: Game[], store: StoreModule): Game[] {
  const out: Game[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(found) ? found : []) {
    if (!raw || typeof raw.id !== 'string' || !raw.id) continue;
    if (typeof raw.title !== 'string' || !raw.title.trim()) continue;
    if (seen.has(raw.id)) continue;
    let url = typeof raw.url === 'string' ? raw.url : '';
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') url = store.homeUrl;
    } catch {
      url = store.homeUrl;
    }
    seen.add(raw.id);
    const game: Game = {
      id: raw.id.slice(0, 200),
      store: storeId,
      title: raw.title.trim().slice(0, 200),
      url,
      claimable: raw.claimable === true,
    };
    if (typeof raw.note === 'string' && raw.note.trim()) game.note = raw.note.trim().slice(0, 160);
    out.push(game);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Check Now                                                           */
/* ------------------------------------------------------------------ */

/**
 * The check itself. Callers must hold the run lock (activeRun).
 * Never claims, never opens checkout tabs, never adds games to a library.
 */
async function performCheck(): Promise<RunResult> {
  let state = await getRunState();
  state = runStateReducer(state, { type: 'CHECK_STARTED' });
  await setRunState(state);

  const settings = await getSettings();
  const stores = enabledStores(settings);
  if (stores.length === 0) {
    const message = 'No stores are enabled. Turn on a store in Settings first.';
    state = runStateReducer(state, { type: 'CHECK_FAILED', error: message });
    await setRunState(state);
    return { ok: false, error: message };
  }

  const games: Record<StoreId, Game[]> = { epic: [], steam: [], gog: [], indiegala: [], prime: [] };
  const errors: Partial<Record<StoreId, string>> = {};

  for (const storeId of stores) {
    const store = STORES[storeId];
    state = runStateReducer(state, { type: 'STORE_STARTED', storeId });
    await setRunState(state);

    if (!(await hasStorePermission(storeId))) {
      const reason = `error: Store access not granted. Turn ${store.label} on in Settings to grant it.`;
      await saveLoginProbe(storeId, makeProbe(false, reason));
      state = runStateReducer(state, { type: 'LOGIN_SET', storeId, status: 'error' });
      errors[storeId] = `Store access is not granted for ${store.label}.`;
      await setRunState(state);
      continue;
    }

    // Login detection: cached status is already in state.login. This probe uses
    // an open store tab or the store's session endpoint, never a verification
    // tab, so a scan of five stores does not open five extra tabs.
    const probe = await probeStoreLogin(store, false);
    await saveLoginProbe(storeId, probe);
    state = runStateReducer(state, { type: 'LOGIN_SET', storeId, status: loginStatusFromProbe(probe) });
    await setRunState(state);

    try {
      const found = await store.checkFreeGames();
      games[storeId] = sanitizeGames(storeId, found, store);
    } catch (error) {
      games[storeId] = [];
      errors[storeId] = readableError(error, `${store.label} could not be checked.`);
    }
  }

  const now = Date.now();
  const scan: ScanResult = { games, scannedAt: now, errors };
  await setScan(scan);
  // Pre-select claimable games in default mode; keep list-only stores empty.
  const selection = reconcileSelection(await getSelection(), scan, settings);
  await setSelection(selection);

  const failedStores = stores.filter((id) => !!errors[id]);
  if (failedStores.length === stores.length) {
    const first = errors[failedStores[0]] ?? 'The check failed.';
    state = runStateReducer(state, { type: 'CHECK_FAILED', error: first });
    await setRunState(state);
    return { ok: false, error: first };
  }

  state = runStateReducer(state, { type: 'CHECK_SUCCEEDED', at: now });
  await setRunState(state);
  return { ok: true };
}

export async function runCheck(): Promise<RunResult> {
  if (activeRun) return { ok: false, busy: true, error: 'A run is already in progress.' };
  activeRun = 'check';
  const stopKeepAlive = startKeepAlive();
  try {
    return await performCheck();
  } catch (error) {
    const message = readableError(error, 'The check failed.');
    const current = await getRunState();
    if (current.status === 'checking') {
      await setRunState(runStateReducer(current, { type: 'CHECK_FAILED', error: message }));
    }
    return { ok: false, error: message };
  } finally {
    stopKeepAlive();
    activeRun = null;
  }
}

/* ------------------------------------------------------------------ */
/* Claim Now                                                           */
/* ------------------------------------------------------------------ */

export async function runClaim(): Promise<RunResult> {
  if (activeRun) return { ok: false, busy: true, error: 'A run is already in progress.' };
  activeRun = 'claim';
  const stopKeepAlive = startKeepAlive();
  try {
    let scan = await getScan();
    let state = await getRunState();
    const settings = await getSettings();

    // No scan yet: run Check Now first, then proceed with the fresh result.
    if (!scan.scannedAt) {
      const check = await performCheck();
      if (!check.ok) return check;
      scan = await getScan();
      state = await getRunState();
    }

    // The queue is built ONLY from the latest scan + the current selection.
    const selection = await getSelection();
    const queue = selectedClaimableGames(scan, settings, selection);
    if (queue.length === 0) {
      return { ok: false, error: 'Nothing to claim — run Check Now first.' };
    }

    state = runStateReducer(state, { type: 'CLAIM_STARTED', total: queue.length });
    await setRunState(state);

    const runId = `claim-${Date.now()}`;
    const records: ClaimRecord[] = [];
    let lastEpicClaimAt = 0;

    for (let index = 0; index < queue.length; index += 1) {
      const { storeId, game } = queue[index];
      const store = STORES[storeId];

      state = runStateReducer(state, {
        type: 'CLAIM_PROGRESS',
        storeId,
        current: index + 1,
        total: queue.length,
      });
      await setRunState(state);

      const recordBase = {
        id: `${runId}-${index}`,
        runId,
        storeId,
        gameId: game.id,
        title: game.title,
        url: game.url,
      };

      const loginStatus = state.login[storeId] ?? 'unknown';
      if (loginStatus === 'signed_out' || loginStatus === 'unknown') {
        records.push({
          ...recordBase,
          ok: false,
          status: 'skipped',
          reason: 'skipped: not signed in',
          at: Date.now(),
        });
        continue;
      }

      // Epic: one checkout at a time, with a 30-90 second cooldown between checkouts.
      if (storeId === 'epic' && lastEpicClaimAt > 0) {
        await sleep(epicCooldownMs());
      }

      let result: ClaimResult;
      try {
        result = await store.claimGame(game);
      } catch (error) {
        result = {
          ok: false,
          status: 'failed',
          reason: readableError(error, `${store.label} claim failed.`),
        };
      }
      if (storeId === 'epic') lastEpicClaimAt = Date.now();

      records.push({
        ...recordBase,
        ok: result.ok === true,
        status: result.status,
        ...(result.reason ? { reason: result.reason } : {}),
        at: Date.now(),
      });
    }

    await appendClaimLog(records);

    // Claimed games leave the selection so a second Claim Now does not retry them.
    const selectionNow = await getSelection();
    const nextSelection: Selection = { ...selectionNow };
    for (const record of records) {
      if (record.status === 'claimed' || record.status === 'already_owned') {
        nextSelection[record.storeId] = (nextSelection[record.storeId] ?? []).filter(
          (id) => id !== record.gameId,
        );
      }
    }
    await setSelection(nextSelection);

    const summary = summarizeClaims(records);
    state = runStateReducer(state, { type: 'CLAIM_SUCCEEDED', at: Date.now(), summary });
    await setRunState(state);
    return { ok: true, summary };
  } catch (error) {
    const message = readableError(error, 'The claim run failed.');
    const current = await getRunState();
    if (current.status === 'claiming') {
      await setRunState(runStateReducer(current, { type: 'CLAIM_FAILED', error: message }));
    }
    return { ok: false, error: message };
  } finally {
    stopKeepAlive();
    activeRun = null;
  }
}

/* ------------------------------------------------------------------ */
/* Login refresh, Test connection, selection                           */
/* ------------------------------------------------------------------ */

/**
 * Refreshes login status for enabled stores (or the given stores).
 * Uses the cache when it is fresh, unless `force` is set. Merges only the
 * login map into storage and never overwrites a run that is in progress.
 */
export async function refreshLogins(
  options: { storeIds?: StoreId[]; force?: boolean } = {},
): Promise<Partial<Record<StoreId, LoginStatus>>> {
  if (activeRun) return {};
  const settings = await getSettings();
  const ids: StoreId[] = options.storeIds
    ? STORE_ORDER.filter((id) => options.storeIds!.includes(id))
    : enabledStores(settings);

  const updates: Partial<Record<StoreId, LoginStatus>> = {};

  for (const storeId of ids) {
    if (activeRun) break;
    const store = STORES[storeId];
    const explicit = !!options.storeIds;

    if (!(await hasStorePermission(storeId))) {
      if (explicit) {
        const reason = `error: Store access not granted. Turn ${store.label} on in Settings to grant it.`;
        await saveLoginProbe(storeId, makeProbe(false, reason));
        updates[storeId] = 'error';
      }
      continue;
    }

    const cached = await getLoginProbe(storeId);
    if (!options.force && cached && Date.now() - cached.checkedAt < LOGIN_FRESH_MS) {
      updates[storeId] = loginStatusFromProbe(cached);
      continue;
    }

    const probe = await probeStoreLogin(store, true);
    await saveLoginProbe(storeId, probe);
    updates[storeId] = loginStatusFromProbe(probe);
  }

  if (Object.keys(updates).length > 0) {
    const latest = await getRunState();
    if (!isBusy(latest)) {
      let next = latest;
      for (const storeId of Object.keys(updates) as StoreId[]) {
        next = runStateReducer(next, { type: 'LOGIN_SET', storeId, status: updates[storeId]! });
      }
      await setRunState(next);
    }
  }
  return updates;
}

/** "Test connection" in Options: always probes for real. */
export async function testConnection(storeId: StoreId): Promise<RunResult> {
  if (activeRun) {
    return { ok: false, busy: true, error: 'A run is in progress. Try again when it finishes.' };
  }
  const updates = await refreshLogins({ storeIds: [storeId], force: true });
  const status = updates[storeId];
  if (!status) return { ok: false, error: 'The connection test did not finish.' };
  return { ok: status !== 'error', error: status === 'error' ? 'The store could not be reached.' : undefined };
}

/** SELECT_GAME: toggles one game in the selection. Only scanned, claimable games count. */
export async function selectGame(
  storeId: StoreId,
  gameId: string,
  selected: boolean,
): Promise<Selection | null> {
  const scan = await getScan();
  const current = await getSelection();
  const next = toggleGameSelection(current, scan, storeId, gameId, selected);
  if (next === current) return null;
  await setSelection(next);
  return next;
}
