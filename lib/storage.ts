import browser from 'webextension-polyfill';
import { emptyScan, initialRunState, normalizeSettings } from './state';
import type {
  ClaimRecord,
  LoginCache,
  LoginProbe,
  RunState,
  ScanResult,
  Selection,
  Settings,
  StoreId,
} from './types';

/**
 * Typed wrapper around browser.storage.local.
 *
 * Nothing here stores secrets: no passwords, no cookies, no tokens. The only
 * "login" data is a LoginProbe ({ signedIn, reason?, checkedAt }).
 */

export interface StorageSchema {
  runState: RunState;
  settings: Settings;
  scan: ScanResult;
  selection: Selection;
  loginCache: LoginCache;
  claimLog: ClaimRecord[];
}

export type StorageKey = keyof StorageSchema;

export const STORAGE_KEYS: readonly StorageKey[] = [
  'runState',
  'settings',
  'scan',
  'selection',
  'loginCache',
  'claimLog',
] as const;

const MAX_CLAIM_LOG = 200;

/* ---------------------------- raw helpers ---------------------------- */

export async function getItem<K extends StorageKey>(
  key: K,
  fallback: StorageSchema[K],
): Promise<StorageSchema[K]> {
  const result = (await browser.storage.local.get(key)) as Record<string, unknown>;
  const value = result[key];
  return value === undefined ? fallback : (value as StorageSchema[K]);
}

export async function setItem<K extends StorageKey>(key: K, value: StorageSchema[K]): Promise<void> {
  await browser.storage.local.set({ [key]: value });
}

export async function removeItem(key: StorageKey): Promise<void> {
  await browser.storage.local.remove(key);
}

/* ---------------------------- run state ------------------------------ */

export async function getRunState(): Promise<RunState> {
  const stored = await getItem('runState', initialRunState());
  const base = initialRunState();
  // Tolerate older/partial objects.
  return {
    ...base,
    ...stored,
    login: { ...base.login, ...(stored?.login ?? {}) },
  };
}

export async function setRunState(state: RunState): Promise<void> {
  await setItem('runState', state);
}

/* ----------------------------- settings ------------------------------ */

export async function getSettings(): Promise<Settings> {
  const stored = await getItem('settings', normalizeSettings(undefined));
  return normalizeSettings(stored);
}

/** Merges a partial patch into the stored settings and returns the result. */
export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await getSettings();
  const merged: Settings = {
    ...current,
    ...patch,
    enabled: { ...current.enabled, ...(patch.enabled ?? {}) },
    listOnly: { ...current.listOnly, ...(patch.listOnly ?? {}) },
    schedule: { ...current.schedule, ...(patch.schedule ?? {}) },
  };
  const next = normalizeSettings(merged);
  await setItem('settings', next);
  return next;
}

/* ------------------------------- scan -------------------------------- */

export async function getScan(): Promise<ScanResult> {
  const stored = await getItem('scan', emptyScan());
  return {
    games: { ...emptyScan().games, ...(stored?.games ?? {}) },
    scannedAt: typeof stored?.scannedAt === 'number' ? stored.scannedAt : 0,
    errors: stored?.errors,
  };
}

export async function setScan(scan: ScanResult): Promise<void> {
  await setItem('scan', scan);
}

/* ----------------------------- selection ----------------------------- */

export async function getSelection(): Promise<Selection> {
  return getItem('selection', {});
}

export async function setSelection(selection: Selection): Promise<void> {
  await setItem('selection', selection);
}

export async function setGameSelected(
  storeId: StoreId,
  gameId: string,
  selected: boolean,
): Promise<Selection> {
  const selection = await getSelection();
  const ids = new Set(selection[storeId] ?? []);
  if (selected) ids.add(gameId);
  else ids.delete(gameId);
  const next: Selection = { ...selection, [storeId]: Array.from(ids) };
  await setSelection(next);
  return next;
}

/* ----------------------------- login cache --------------------------- */

export async function getLoginCache(): Promise<LoginCache> {
  return getItem('loginCache', {});
}

export async function getLoginProbe(storeId: StoreId): Promise<LoginProbe | undefined> {
  const cache = await getLoginCache();
  return cache[storeId];
}

export async function saveLoginProbe(storeId: StoreId, probe: LoginProbe): Promise<void> {
  const cache = await getLoginCache();
  // Store only the allowed fields. Never widen this with tokens or cookies.
  const safe: LoginProbe = { signedIn: !!probe.signedIn, checkedAt: probe.checkedAt || Date.now() };
  if (probe.reason) safe.reason = String(probe.reason).slice(0, 200);
  await setItem('loginCache', { ...cache, [storeId]: safe });
}

/* ----------------------------- claim log ----------------------------- */

export async function getClaimLog(): Promise<ClaimRecord[]> {
  const log = await getItem('claimLog', []);
  return Array.isArray(log) ? log : [];
}

export async function appendClaimLog(records: ClaimRecord[]): Promise<ClaimRecord[]> {
  if (records.length === 0) return getClaimLog();
  const current = await getClaimLog();
  const next = [...current, ...records].slice(-MAX_CLAIM_LOG);
  await setItem('claimLog', next);
  return next;
}

/* --------------------------- subscriptions --------------------------- */

export type StorageChangeListener = (changes: Partial<StorageSchema>) => void;

/**
 * Subscribes to local-storage changes for ClaimCove keys only.
 * Returns an unsubscribe function.
 */
export function subscribeStorage(listener: StorageChangeListener): () => void {
  const wrapped = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => {
    if (areaName !== 'local') return;
    const mapped: Partial<StorageSchema> = {};
    let any = false;
    for (const key of STORAGE_KEYS) {
      if (key in changes) {
        (mapped as Record<string, unknown>)[key] = changes[key].newValue;
        any = true;
      }
    }
    if (any) listener(mapped);
  };
  browser.storage.onChanged.addListener(wrapped);
  return () => browser.storage.onChanged.removeListener(wrapped);
}
