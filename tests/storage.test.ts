import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendClaimLog,
  getClaimLog,
  getLoginCache,
  getLoginProbe,
  getRunState,
  getScan,
  getSelection,
  getSettings,
  getItem,
  removeItem,
  saveLoginProbe,
  saveSettings,
  setGameSelected,
  setRunState,
  setScan,
  setSelection,
  setItem,
  subscribeStorage,
  type StorageChangeListener,
} from '../lib/storage';
import { emptyScan, initialRunState } from '../lib/state';
import { __resetBrowserMock, browserMock } from './mocks/browser';
import type { ClaimRecord } from '../lib/types';

beforeEach(() => {
  __resetBrowserMock();
});

describe('typed getItem / setItem / removeItem', () => {
  it('returns the fallback when the key is missing', async () => {
    await expect(getItem('selection', { epic: ['a'] })).resolves.toEqual({ epic: ['a'] });
  });

  it('round-trips a value and isolates it from later mutation', async () => {
    const state = initialRunState();
    state.login.steam = 'signed_in';
    await setItem('runState', state);
    const loaded = await getItem('runState', initialRunState());
    expect(loaded.login.steam).toBe('signed_in');
    // Mutating the returned object must not change what is stored.
    loaded.login.steam = 'signed_out';
    const again = await getItem('runState', initialRunState());
    expect(again.login.steam).toBe('signed_in');
  });

  it('removes a key', async () => {
    await setItem('selection', { epic: ['x'] });
    await removeItem('selection');
    await expect(getItem('selection', {})).resolves.toEqual({});
  });
});

describe('settings', () => {
  it('returns full defaults on first run', async () => {
    const settings = await getSettings();
    expect(settings.enabled).toEqual({ epic: false, steam: false, gog: false, indiegala: false, prime: false });
    expect(settings.listOnly).toEqual({});
    expect(settings.listOnlyDefault).toBe(false);
    expect(settings.schedule.mode).toBe('startup');
    expect(settings.steamMinReviewScore).toBe(0);
  });

  it('merges a partial patch into stored settings', async () => {
    await saveSettings({ enabled: { epic: true } as never });
    await saveSettings({ listOnly: { epic: true } });
    const settings = await saveSettings({ steamMinReviewScore: 75 });
    expect(settings.enabled.epic).toBe(true);
    expect(settings.enabled.steam).toBe(false);
    expect(settings.listOnly.epic).toBe(true);
    expect(settings.steamMinReviewScore).toBe(75);
  });

  it('deep-merges a schedule patch and clamps bad values', async () => {
    await saveSettings({ schedule: { mode: 'daily', hour: 8, minute: 15 } });
    const settings = await saveSettings({ schedule: { mode: 'daily', hour: 99, minute: 15 } });
    expect(settings.schedule).toEqual({ mode: 'daily', hour: 23, minute: 15 });
  });

  it('normalises corrupt stored settings instead of throwing', async () => {
    await browserMock.storage.local.set({ settings: { enabled: 'nope', schedule: 42 } });
    const settings = await getSettings();
    expect(settings.enabled.epic).toBe(false);
    expect(settings.schedule.mode).toBe('startup');
  });
});

describe('run state', () => {
  it('returns the initial state when nothing is stored', async () => {
    await expect(getRunState()).resolves.toEqual(initialRunState());
  });

  it('round-trips and fills missing login keys from defaults', async () => {
    await setRunState({ ...initialRunState(), status: 'checking' });
    // Simulate an older stored object with only one login key.
    await browserMock.storage.local.set({ runState: { status: 'done', login: { epic: 'signed_in' } } });
    const loaded = await getRunState();
    expect(loaded.status).toBe('done');
    expect(loaded.login.epic).toBe('signed_in');
    expect(loaded.login.prime).toBe('unknown');
  });
});

describe('scan and selection', () => {
  it('returns an empty scan with all stores when missing', async () => {
    const scan = await getScan();
    expect(scan.scannedAt).toBe(0);
    expect(Object.keys(scan.games).sort()).toEqual(['epic', 'gog', 'indiegala', 'prime', 'steam']);
  });

  it('stores a scan and fills any missing store lists on read', async () => {
    const scan = emptyScan();
    scan.scannedAt = 123;
    scan.games.epic = [{ id: 'e1', store: 'epic', title: 'E', url: 'https://store.epicgames.com/p/e', claimable: true }];
    scan.errors = { steam: 'Steam did not load.' };
    await setScan(scan);
    const loaded = await getScan();
    expect(loaded.scannedAt).toBe(123);
    expect(loaded.games.epic).toHaveLength(1);
    expect(loaded.games.steam).toEqual([]);
    expect(loaded.errors?.steam).toBe('Steam did not load.');
  });

  it('adds and removes a selected game without touching other stores', async () => {
    await setSelection({ steam: ['1'] });
    await setGameSelected('epic', 'e1', true);
    await setGameSelected('epic', 'e2', true);
    await setGameSelected('epic', 'e1', false);
    const selection = await getSelection();
    expect(selection).toEqual({ steam: ['1'], epic: ['e2'] });
    // Selecting twice does not duplicate the id.
    await setGameSelected('epic', 'e2', true);
    expect((await getSelection()).epic).toEqual(['e2']);
  });
});

describe('login cache', () => {
  it('stores only signedIn, reason and checkedAt', async () => {
    await saveLoginProbe('epic', {
      signedIn: true,
      checkedAt: 555,
      // A hostile caller tries to smuggle secret fields in.
      token: 'secret-token',
      cookie: 'session=abc',
    } as never);
    const probe = await getLoginProbe('epic');
    expect(probe).toEqual({ signedIn: true, checkedAt: 555 });
    const cache = await getLoginCache();
    expect(Object.keys(cache.epic ?? {}).sort()).toEqual(['checkedAt', 'signedIn']);
    expect(JSON.stringify(cache)).not.toContain('secret');
  });

  it('keeps a reason when one is given and truncates long text', async () => {
    await saveLoginProbe('steam', { signedIn: false, reason: 'x'.repeat(500), checkedAt: 10 });
    const probe = await getLoginProbe('steam');
    expect(probe?.reason?.length).toBe(200);
  });
});

describe('claim log', () => {
  function rec(index: number): ClaimRecord {
    return {
      id: `r-${index}`,
      runId: 'run',
      storeId: 'epic',
      gameId: String(index),
      title: `Game ${index}`,
      url: 'https://store.epicgames.com/p/x',
      ok: true,
      status: 'claimed',
      at: index,
    };
  }

  it('appends records in order', async () => {
    await appendClaimLog([rec(1), rec(2)]);
    await appendClaimLog([rec(3)]);
    expect((await getClaimLog()).map((r) => r.gameId)).toEqual(['1', '2', '3']);
  });

  it('keeps only the newest 200 records', async () => {
    const many = Array.from({ length: 205 }, (_, i) => rec(i));
    await appendClaimLog(many);
    const log = await getClaimLog();
    expect(log).toHaveLength(200);
    expect(log[0].gameId).toBe('5');
    expect(log[199].gameId).toBe('204');
  });

  it('does nothing for an empty batch', async () => {
    await appendClaimLog([]);
    await expect(getClaimLog()).resolves.toEqual([]);
  });
});

describe('subscribeStorage', () => {
  it('delivers ClaimCove keys and ignores unknown ones', async () => {
    const calls: Parameters<StorageChangeListener>[0][] = [];
    const unsubscribe = subscribeStorage((changes) => calls.push(changes));
    await setItem('selection', { epic: ['a'] });
    await browserMock.storage.local.set({ somethingElse: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ selection: { epic: ['a'] } });
    unsubscribe();
  });

  it('stops delivering events after unsubscribe', async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeStorage(listener);
    await setItem('settings', (await getSettings()));
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    await setItem('selection', {});
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
