import { describe, expect, it } from 'vitest';
import {
  TOOLTIP_ENABLE_STORE,
  TOOLTIP_NOTHING_TO_CLAIM,
  TOOLTIP_SELECT_ONE,
  deriveCheckButton,
  deriveClaimButton,
  displayReason,
  emptyScan,
  formatClaimSummary,
  initialRunState,
  isBusy,
  loginStatusFromProbe,
  normalizeSettings,
  reconcileSelection,
  relativeTime,
  runStateReducer,
  selectedClaimableGames,
  summarizeClaims,
  summarizeLogin,
  toggleGameSelection,
  effectiveListOnly,
} from '../lib/state';
import type { ClaimRecord, Game, ScanResult, Settings, StoreId } from '../lib/types';

const STORE_IDS: StoreId[] = ['epic', 'steam', 'gog', 'indiegala', 'prime'];

function settingsWith(enabled: Partial<Record<StoreId, boolean>>, extra: Partial<Settings> = {}): Settings {
  const base = normalizeSettings(undefined);
  return normalizeSettings({ ...base, enabled: { ...base.enabled, ...enabled }, ...extra });
}

function game(id: string, store: StoreId, claimable = true): Game {
  return { id, store, title: `Game ${id}`, url: `https://example.test/${store}/${id}`, claimable };
}

function scanWith(games: Partial<Record<StoreId, Game[]>>, scannedAt = 1_700_000_000_000): ScanResult {
  const base = emptyScan();
  return { games: { ...base.games, ...games }, scannedAt };
}

function record(status: ClaimRecord['status']): ClaimRecord {
  return {
    id: `id-${status}`,
    runId: 'run-1',
    storeId: 'steam',
    gameId: '1',
    title: 'Game',
    url: 'https://example.test',
    ok: status === 'claimed' || status === 'already_owned',
    status,
    at: 1,
  };
}

describe('run state reducer', () => {
  it('starts idle with every store unknown', () => {
    const state = initialRunState();
    expect(state.status).toBe('idle');
    for (const id of STORE_IDS) expect(state.login[id]).toBe('unknown');
  });

  it('runs a full Check Now cycle without touching claim fields', () => {
    let state = initialRunState();
    state = runStateReducer(state, { type: 'CHECK_STARTED' });
    expect(state.status).toBe('checking');
    state = runStateReducer(state, { type: 'STORE_STARTED', storeId: 'steam' });
    expect(state.storeId).toBe('steam');
    state = runStateReducer(state, { type: 'LOGIN_SET', storeId: 'steam', status: 'signed_in' });
    expect(state.login.steam).toBe('signed_in');
    state = runStateReducer(state, { type: 'CHECK_SUCCEEDED', at: 1234 });
    expect(state.status).toBe('done');
    expect(state.doneKind).toBe('check');
    expect(state.lastCheckedAt).toBe(1234);
    expect(state.storeId).toBeUndefined();
    expect(state.claimSummary).toBeUndefined();
    expect(state.lastClaimRunAt).toBeUndefined();
  });

  it('runs a full Claim Now cycle and records progress + summary', () => {
    let state = initialRunState();
    state = runStateReducer(state, { type: 'CLAIM_STARTED', total: 5 });
    expect(state.status).toBe('claiming');
    expect(state.progress).toEqual({ current: 0, total: 5 });
    state = runStateReducer(state, { type: 'CLAIM_PROGRESS', storeId: 'steam', current: 2, total: 5 });
    expect(state.storeId).toBe('steam');
    expect(state.progress).toEqual({ current: 2, total: 5 });
    const summary = { claimed: 2, alreadyOwned: 0, skipped: 1, failed: 0 };
    state = runStateReducer(state, { type: 'CLAIM_SUCCEEDED', at: 9999, summary });
    expect(state.status).toBe('done');
    expect(state.doneKind).toBe('claim');
    expect(state.lastClaimRunAt).toBe(9999);
    expect(state.claimSummary).toEqual(summary);
    expect(state.progress).toBeUndefined();
  });

  it('ignores events that do not fit the current state', () => {
    const idle = initialRunState();
    expect(runStateReducer(idle, { type: 'CHECK_SUCCEEDED', at: 1 })).toBe(idle);
    expect(runStateReducer(idle, { type: 'CLAIM_PROGRESS', storeId: 'epic', current: 1, total: 1 })).toBe(idle);

    const checking = runStateReducer(idle, { type: 'CHECK_STARTED' });
    // A second run cannot start while checking.
    expect(runStateReducer(checking, { type: 'CHECK_STARTED' })).toBe(checking);
    expect(runStateReducer(checking, { type: 'CLAIM_STARTED', total: 1 })).toBe(checking);
    expect(isBusy(checking)).toBe(true);

    const claiming = runStateReducer(idle, { type: 'CLAIM_STARTED', total: 2 });
    expect(runStateReducer(claiming, { type: 'CHECK_STARTED' })).toBe(claiming);
    expect(runStateReducer(claiming, { type: 'CHECK_FAILED', error: 'x' })).toBe(claiming);
  });

  it('turns a failed check into error with a readable message', () => {
    let state = runStateReducer(initialRunState(), { type: 'CHECK_STARTED' });
    state = runStateReducer(state, { type: 'CHECK_FAILED', error: 'Epic returned an unexpected page.' });
    expect(state.status).toBe('error');
    expect(state.error).toBe('Epic returned an unexpected page.');
    expect(state.storeId).toBeUndefined();
    // Retry works from error.
    expect(runStateReducer(state, { type: 'CHECK_STARTED' }).status).toBe('checking');
  });

  it('ACK_DONE returns to idle only from done', () => {
    const idle = initialRunState();
    expect(runStateReducer(idle, { type: 'ACK_DONE' })).toBe(idle);
    const done = runStateReducer(idle, { type: 'CHECK_SUCCEEDED', at: 1 });
    expect(done.status).toBe('idle'); // not in checking, so the event was ignored
    const checking = runStateReducer(idle, { type: 'CHECK_STARTED' });
    const finished = runStateReducer(checking, { type: 'CHECK_SUCCEEDED', at: 5 });
    const acked = runStateReducer(finished, { type: 'ACK_DONE' });
    expect(acked.status).toBe('idle');
    expect(acked.lastCheckedAt).toBe(5);
    expect(acked.claimSummary).toBeUndefined();
  });
});

describe('login probe mapping', () => {
  it('maps signed in, signed out, unknown and error', () => {
    expect(loginStatusFromProbe({ signedIn: true, checkedAt: 1 })).toBe('signed_in');
    expect(loginStatusFromProbe({ signedIn: false, checkedAt: 1 })).toBe('signed_out');
    expect(loginStatusFromProbe({ signedIn: false, reason: 'Session not found.', checkedAt: 1 })).toBe('signed_out');
    expect(loginStatusFromProbe({ signedIn: false, reason: 'unknown: not implemented', checkedAt: 1 })).toBe('unknown');
    expect(loginStatusFromProbe({ signedIn: false, reason: 'error: HTTP 500', checkedAt: 1 })).toBe('error');
  });

  it('strips internal prefixes for display', () => {
    expect(displayReason('error: Epic returned an unexpected page')).toBe('Epic returned an unexpected page');
    expect(displayReason('unknown: not implemented yet')).toBe('not implemented yet');
    expect(displayReason(undefined)).toBe('');
  });
});

describe('settings normalisation', () => {
  it('returns safe defaults for garbage input', () => {
    const settings = normalizeSettings('not an object');
    for (const id of STORE_IDS) expect(settings.enabled[id]).toBe(false);
    expect(settings.listOnlyDefault).toBe(false);
    expect(settings.steamMinReviewScore).toBe(0);
    expect(settings.schedule.mode).toBe('startup');
  });

  it('clamps numbers and drops unknown fields', () => {
    const settings = normalizeSettings({
      enabled: { epic: true, steam: 'yes', unknown: true },
      listOnly: { steam: true, gog: 'no' },
      listOnlyDefault: true,
      schedule: { mode: 'weekly', hour: 99, minute: -5 },
      steamMinReviewScore: 250,
      evil: 'ignored',
    });
    expect(settings.enabled.epic).toBe(true);
    expect(settings.enabled.steam).toBe(false);
    expect(settings.listOnly).toEqual({ steam: true });
    expect(settings.schedule).toEqual({ mode: 'startup', hour: 23, minute: 0 });
    expect(settings.steamMinReviewScore).toBe(100);
    expect((settings as unknown as Record<string, unknown>).evil).toBeUndefined();
  });
});

describe('selection', () => {
  it('pre-selects every claimable game in default mode', () => {
    const settings = settingsWith({ epic: true, steam: true });
    const scan = scanWith({
      epic: [game('e1', 'epic'), game('e2', 'epic', false)],
      steam: [game('s1', 'steam')],
    });
    const selection = reconcileSelection({ epic: ['stale-id'] }, scan, settings);
    expect(selection.epic).toEqual(['e1']);
    expect(selection.steam).toEqual(['s1']);
  });

  it('pre-selects nothing in list-only mode and keeps only valid earlier choices', () => {
    const settings = settingsWith({ epic: true, steam: true }, { listOnly: { steam: true } });
    const scan = scanWith({
      epic: [game('e1', 'epic')],
      steam: [game('s1', 'steam'), game('s2', 'steam')],
    });
    const selection = reconcileSelection({ steam: ['s2', 'gone'] }, scan, settings);
    expect(selection.epic).toEqual(['e1']);
    expect(selection.steam).toEqual(['s2']);
  });

  it('honours the list-only default and per-store override', () => {
    const settings = settingsWith({ epic: true, steam: true }, { listOnlyDefault: true, listOnly: { steam: false } });
    expect(effectiveListOnly(settings, 'epic')).toBe(true);
    expect(effectiveListOnly(settings, 'steam')).toBe(false);
  });

  it('toggles only scanned, claimable games', () => {
    const scan = scanWith({ epic: [game('e1', 'epic'), game('e2', 'epic', false)] });
    const added = toggleGameSelection({}, scan, 'epic', 'e1', true);
    expect(added.epic).toEqual(['e1']);
    const same = toggleGameSelection(added, scan, 'epic', 'e2', true);
    expect(same).toBe(added);
    const unknownStore = toggleGameSelection(added, scan, 'steam', 'x', true);
    expect(unknownStore).toBe(added);
    const removed = toggleGameSelection(added, scan, 'epic', 'e1', false);
    expect(removed.epic).toEqual([]);
  });

  it('selects claimable games only from enabled stores', () => {
    const settings = settingsWith({ epic: true });
    const scan = scanWith({
      epic: [game('e1', 'epic'), game('e2', 'epic', false)],
      steam: [game('s1', 'steam')],
    });
    const picked = selectedClaimableGames(scan, settings, { epic: ['e1', 'e2'], steam: ['s1'] });
    expect(picked.map((item) => item.game.id)).toEqual(['e1']);
    expect(picked[0].storeId).toBe('epic');
  });
});

describe('button rules and tooltips', () => {
  const idle = initialRunState();

  it('disables Check Now while busy and when no store is enabled', () => {
    expect(deriveCheckButton(idle, settingsWith({}))).toEqual({ disabled: true, tooltip: TOOLTIP_ENABLE_STORE });
    expect(deriveCheckButton(idle, settingsWith({ epic: true }))).toEqual({ disabled: false });
    expect(deriveCheckButton({ ...idle, status: 'checking' }, settingsWith({ epic: true }))).toEqual({ disabled: true });
    expect(deriveCheckButton({ ...idle, status: 'claiming' }, settingsWith({ epic: true }))).toEqual({ disabled: true });
  });

  it('disables Claim Now on an empty scan with the Check Now tooltip', () => {
    const settings = settingsWith({ epic: true });
    expect(deriveClaimButton(idle, emptyScan(), settings, {})).toEqual({
      disabled: true,
      tooltip: TOOLTIP_NOTHING_TO_CLAIM,
    });
    const scan = scanWith({ epic: [game('e1', 'epic', false)] });
    expect(deriveClaimButton(idle, scan, settings, {})).toEqual({
      disabled: true,
      tooltip: TOOLTIP_NOTHING_TO_CLAIM,
    });
  });

  it('disables Claim Now when list-only mode has nothing selected', () => {
    const settings = settingsWith({ epic: true }, { listOnly: { epic: true } });
    const scan = scanWith({ epic: [game('e1', 'epic')] });
    expect(deriveClaimButton(idle, scan, settings, { epic: [] })).toEqual({
      disabled: true,
      tooltip: TOOLTIP_SELECT_ONE,
    });
    expect(deriveClaimButton(idle, scan, settings, { epic: ['e1'] })).toEqual({ disabled: false });
  });

  it('enables Claim Now when games are selected in default mode', () => {
    const settings = settingsWith({ epic: true });
    const scan = scanWith({ epic: [game('e1', 'epic'), game('e2', 'epic')] });
    const selection = reconcileSelection({}, scan, settings);
    expect(deriveClaimButton(idle, scan, settings, selection)).toEqual({ disabled: false });
    // Unchecking all turns it off again.
    expect(deriveClaimButton(idle, scan, settings, { epic: [] }).tooltip).toBe(TOOLTIP_SELECT_ONE);
  });

  it('disables both buttons while a run is active', () => {
    const settings = settingsWith({ epic: true });
    const scan = scanWith({ epic: [game('e1', 'epic')] });
    const claiming = { ...idle, status: 'claiming' as const, progress: { current: 2, total: 5 }, storeId: 'steam' as const };
    expect(deriveCheckButton(claiming, settings)).toEqual({ disabled: true });
    expect(deriveClaimButton(claiming, scan, settings, { epic: ['e1'] })).toEqual({ disabled: true });
  });
});

describe('summaries', () => {
  it('counts claimed, already owned, skipped and failed', () => {
    const summary = summarizeClaims([
      record('claimed'),
      record('claimed'),
      record('skipped'),
      record('failed'),
    ]);
    expect(summary).toEqual({ claimed: 2, alreadyOwned: 0, skipped: 1, failed: 1 });
    expect(formatClaimSummary(summary)).toBe('Claimed 2 games · 1 skipped · 1 failed');
    expect(formatClaimSummary({ claimed: 2, alreadyOwned: 0, skipped: 1, failed: 0 })).toBe(
      'Claimed 2 games · 1 skipped · 0 failed',
    );
  });

  it('uses singular wording and mentions already-owned games', () => {
    expect(formatClaimSummary({ claimed: 1, alreadyOwned: 1, skipped: 0, failed: 0 })).toBe(
      'Claimed 1 game · 0 skipped · 0 failed · 1 already owned',
    );
  });

  it('summarises the header login pill', () => {
    const settings = settingsWith({ epic: true, steam: true, gog: true, prime: true });
    const state = initialRunState();
    state.login = { ...state.login, epic: 'signed_in', steam: 'signed_in', gog: 'signed_in', prime: 'signed_out' };
    expect(summarizeLogin(settings, state)).toBe('3 stores ready · 1 needs login');
    expect(summarizeLogin(settingsWith({}), state)).toBe('No stores enabled');
    const unknownState = initialRunState();
    unknownState.login = { ...unknownState.login, epic: 'signed_in', steam: 'unknown' };
    expect(summarizeLogin(settingsWith({ epic: true, steam: true }), unknownState)).toBe('1 store ready · 1 unknown');
  });

  it('formats relative time', () => {
    const now = 10_000_000;
    expect(relativeTime(undefined, now)).toBe('never');
    expect(relativeTime(now - 10_000, now)).toBe('just now');
    expect(relativeTime(now - 4 * 60_000, now)).toBe('4 min ago');
    expect(relativeTime(now - 2 * 3_600_000, now)).toBe('2 hr ago');
    expect(relativeTime(now - 3 * 86_400_000, now)).toBe('3 days ago');
  });
});
