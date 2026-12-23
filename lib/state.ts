import {
  STORE_ORDER,
  type ClaimRecord,
  type ClaimSummary,
  type Game,
  type LoginProbe,
  type LoginStatus,
  type RunState,
  type ScanResult,
  type ScheduleMode,
  type ScheduleSettings,
  type Selection,
  type Settings,
  type StoreId,
} from './types';

export const SCHEDULE_MODES: readonly ScheduleMode[] = [
  'startup',
  'hourly',
  'every6h',
  'every12h',
  'daily',
];

export const SCHEDULE_MODE_LABELS: Record<ScheduleMode, string> = {
  startup: 'When the browser starts',
  hourly: 'Every 1 hour',
  every6h: 'Every 6 hours',
  every12h: 'Every 12 hours',
  daily: 'Daily at a chosen time',
};

export const STORE_LABELS: Record<StoreId, string> = {
  epic: 'Epic Games Store',
  steam: 'Steam',
  gog: 'GOG',
  indiegala: 'IndieGala',
  prime: 'Prime Gaming',
};

/* ------------------------------------------------------------------ */
/* Defaults                                                            */
/* ------------------------------------------------------------------ */

export function defaultLoginMap(): Record<StoreId, LoginStatus> {
  return { epic: 'unknown', steam: 'unknown', gog: 'unknown', indiegala: 'unknown', prime: 'unknown' };
}

export function initialRunState(): RunState {
  return { status: 'idle', login: defaultLoginMap() };
}

export function emptyScan(): ScanResult {
  return { games: { epic: [], steam: [], gog: [], indiegala: [], prime: [] }, scannedAt: 0 };
}

export function defaultSchedule(): ScheduleSettings {
  return { mode: 'startup', hour: 9, minute: 0 };
}

/**
 * No store is enabled by default. Turning a store on is what asks the browser
 * for that store's host permission, so install time requests nothing.
 */
export function defaultSettings(): Settings {
  return {
    enabled: { epic: false, steam: false, gog: false, indiegala: false, prime: false },
    listOnly: {},
    listOnlyDefault: false,
    schedule: defaultSchedule(),
    steamMinReviewScore: 0,
  };
}

/* ------------------------------------------------------------------ */
/* Normalisation (input from storage / JSON import is untrusted)       */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : NaN;
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function normalizeSchedule(input: unknown): ScheduleSettings {
  const base = defaultSchedule();
  if (!isRecord(input)) return base;
  const mode = SCHEDULE_MODES.includes(input.mode as ScheduleMode) ? (input.mode as ScheduleMode) : base.mode;
  return {
    mode,
    hour: clampInt(input.hour, 0, 23, base.hour),
    minute: clampInt(input.minute, 0, 59, base.minute),
  };
}

export function normalizeSettings(input: unknown): Settings {
  const base = defaultSettings();
  if (!isRecord(input)) return base;

  const enabled = { ...base.enabled };
  if (isRecord(input.enabled)) {
    for (const storeId of STORE_ORDER) {
      const value = input.enabled[storeId];
      if (typeof value === 'boolean') enabled[storeId] = value;
    }
  }

  const listOnly: Partial<Record<StoreId, boolean>> = {};
  if (isRecord(input.listOnly)) {
    for (const storeId of STORE_ORDER) {
      const value = input.listOnly[storeId];
      if (typeof value === 'boolean') listOnly[storeId] = value;
    }
  }

  return {
    enabled,
    listOnly,
    listOnlyDefault: typeof input.listOnlyDefault === 'boolean' ? input.listOnlyDefault : base.listOnlyDefault,
    schedule: normalizeSchedule(input.schedule),
    steamMinReviewScore: clampInt(input.steamMinReviewScore, 0, 100, base.steamMinReviewScore),
  };
}

/* ------------------------------------------------------------------ */
/* Login probe mapping                                                 */
/* ------------------------------------------------------------------ */

export function loginStatusFromProbe(probe: LoginProbe): LoginStatus {
  if (probe.signedIn) return 'signed_in';
  const reason = (probe.reason ?? '').trim().toLowerCase();
  if (reason.startsWith('error:')) return 'error';
  if (reason.startsWith('unknown:')) return 'unknown';
  return 'signed_out';
}

/** Removes the internal "error:" / "unknown:" prefix before showing a reason. */
export function displayReason(reason: string | undefined): string {
  if (!reason) return '';
  return reason.replace(/^(error|unknown):\s*/i, '');
}

/* ------------------------------------------------------------------ */
/* Run-state reducer                                                   */
/* ------------------------------------------------------------------ */

export type RunEvent =
  | { type: 'CHECK_STARTED' }
  | { type: 'STORE_STARTED'; storeId: StoreId }
  | { type: 'LOGIN_SET'; storeId: StoreId; status: LoginStatus }
  | { type: 'CHECK_SUCCEEDED'; at: number }
  | { type: 'CHECK_FAILED'; error: string }
  | { type: 'CLAIM_STARTED'; total: number }
  | { type: 'CLAIM_PROGRESS'; storeId: StoreId; current: number; total: number }
  | { type: 'CLAIM_SUCCEEDED'; at: number; summary: ClaimSummary }
  | { type: 'CLAIM_FAILED'; error: string }
  | { type: 'ACK_DONE' }
  | { type: 'RESET_IDLE' };

export function isBusy(state: RunState): boolean {
  return state.status === 'checking' || state.status === 'claiming';
}

/**
 * The single reducer for the run state. The background is the only writer of
 * this state; the popup derives its UI from it.
 */
export function runStateReducer(state: RunState, event: RunEvent): RunState {
  switch (event.type) {
    case 'CHECK_STARTED':
      if (isBusy(state)) return state;
      return {
        ...state,
        status: 'checking',
        storeId: undefined,
        progress: undefined,
        error: undefined,
        claimSummary: undefined,
        doneKind: undefined,
      };

    case 'STORE_STARTED':
      if (state.status !== 'checking' && state.status !== 'claiming') return state;
      if (state.status === 'checking') return { ...state, storeId: event.storeId };
      return state;

    case 'LOGIN_SET':
      return { ...state, login: { ...state.login, [event.storeId]: event.status } };

    case 'CHECK_SUCCEEDED':
      if (state.status !== 'checking') return state;
      return {
        ...state,
        status: 'done',
        doneKind: 'check',
        storeId: undefined,
        progress: undefined,
        lastCheckedAt: event.at,
        error: undefined,
      };

    case 'CHECK_FAILED':
      if (state.status !== 'checking') return state;
      return {
        ...state,
        status: 'error',
        storeId: undefined,
        progress: undefined,
        error: event.error,
        claimSummary: undefined,
        doneKind: undefined,
      };

    case 'CLAIM_STARTED':
      if (isBusy(state)) return state;
      return {
        ...state,
        status: 'claiming',
        storeId: undefined,
        progress: { current: 0, total: event.total },
        error: undefined,
        claimSummary: undefined,
        doneKind: undefined,
      };

    case 'CLAIM_PROGRESS':
      if (state.status !== 'claiming') return state;
      return {
        ...state,
        storeId: event.storeId,
        progress: { current: event.current, total: event.total },
      };

    case 'CLAIM_SUCCEEDED':
      if (state.status !== 'claiming') return state;
      return {
        ...state,
        status: 'done',
        doneKind: 'claim',
        storeId: undefined,
        progress: undefined,
        lastClaimRunAt: event.at,
        claimSummary: event.summary,
        error: undefined,
      };

    case 'CLAIM_FAILED':
      if (state.status !== 'claiming') return state;
      return {
        ...state,
        status: 'error',
        storeId: undefined,
        progress: undefined,
        error: event.error,
        claimSummary: undefined,
        doneKind: undefined,
      };

    case 'ACK_DONE':
      if (state.status !== 'done') return state;
      return { ...state, status: 'idle', claimSummary: undefined, doneKind: undefined };

    case 'RESET_IDLE':
      if (isBusy(state)) return state;
      return {
        ...state,
        status: 'idle',
        storeId: undefined,
        progress: undefined,
        error: undefined,
        claimSummary: undefined,
        doneKind: undefined,
      };

    default:
      return state;
  }
}

/* ------------------------------------------------------------------ */
/* Selection helpers                                                   */
/* ------------------------------------------------------------------ */

export function effectiveListOnly(settings: Settings, storeId: StoreId): boolean {
  const override = settings.listOnly[storeId];
  return typeof override === 'boolean' ? override : settings.listOnlyDefault;
}

export function enabledStores(settings: Settings): StoreId[] {
  return STORE_ORDER.filter((id) => settings.enabled[id]);
}

/**
 * Rebuilds the selection after a scan.
 *  - default mode: every claimable game is selected.
 *  - list-only mode: nothing is selected automatically; earlier choices that
 *    are still claimable are kept.
 */
export function reconcileSelection(
  previous: Selection,
  scan: ScanResult,
  settings: Settings,
): Selection {
  const next: Selection = {};
  for (const storeId of STORE_ORDER) {
    const claimableIds = (scan.games[storeId] ?? []).filter((g) => g.claimable).map((g) => g.id);
    if (effectiveListOnly(settings, storeId)) {
      const claimableSet = new Set(claimableIds);
      next[storeId] = (previous[storeId] ?? []).filter((id) => claimableSet.has(id));
    } else {
      next[storeId] = claimableIds;
    }
  }
  return next;
}

/** Returns a new selection with one game toggled. Unknown ids are ignored. */
export function toggleGameSelection(
  previous: Selection,
  scan: ScanResult,
  storeId: StoreId,
  gameId: string,
  selected: boolean,
): Selection {
  const game = (scan.games[storeId] ?? []).find((g) => g.id === gameId);
  if (!game || !game.claimable) return previous;
  const current = new Set(previous[storeId] ?? []);
  if (selected) current.add(gameId);
  else current.delete(gameId);
  return { ...previous, [storeId]: Array.from(current) };
}

/** Claimable games in enabled stores, in store order, filtered by selection. */
export function selectedClaimableGames(
  scan: ScanResult,
  settings: Settings,
  selection: Selection,
): Array<{ storeId: StoreId; game: Game }> {
  const out: Array<{ storeId: StoreId; game: Game }> = [];
  for (const storeId of enabledStores(settings)) {
    const selected = new Set(selection[storeId] ?? []);
    for (const game of scan.games[storeId] ?? []) {
      if (game.claimable && selected.has(game.id)) out.push({ storeId, game });
    }
  }
  return out;
}

export function countClaimable(scan: ScanResult, settings: Settings, storeId: StoreId): number {
  if (!settings.enabled[storeId]) return 0;
  return (scan.games[storeId] ?? []).filter((g) => g.claimable).length;
}

/* ------------------------------------------------------------------ */
/* Derived button state (tooltip rules live here so tests cover them)  */
/* ------------------------------------------------------------------ */

export interface ButtonState {
  disabled: boolean;
  tooltip?: string;
}

export const TOOLTIP_NOTHING_TO_CLAIM = 'Nothing to claim — run Check Now first.';
export const TOOLTIP_SELECT_ONE = 'Select at least one game to claim.';
export const TOOLTIP_ENABLE_STORE = 'Turn on a store in settings first.';

export function deriveCheckButton(state: RunState, settings: Settings): ButtonState {
  if (isBusy(state)) return { disabled: true };
  if (enabledStores(settings).length === 0) return { disabled: true, tooltip: TOOLTIP_ENABLE_STORE };
  return { disabled: false };
}

export function deriveClaimButton(
  state: RunState,
  scan: ScanResult,
  settings: Settings,
  selection: Selection,
): ButtonState {
  if (isBusy(state)) return { disabled: true };
  const stores = enabledStores(settings);
  if (stores.length === 0) return { disabled: true, tooltip: TOOLTIP_ENABLE_STORE };
  const claimableCount = stores.reduce((sum, id) => sum + countClaimable(scan, settings, id), 0);
  if (scan.scannedAt === 0 || claimableCount === 0) {
    return { disabled: true, tooltip: TOOLTIP_NOTHING_TO_CLAIM };
  }
  if (selectedClaimableGames(scan, settings, selection).length === 0) {
    return { disabled: true, tooltip: TOOLTIP_SELECT_ONE };
  }
  return { disabled: false };
}

/** Header pill text: "3 stores ready · 1 needs login". */
export function summarizeLogin(settings: Settings, state: RunState): string {
  const stores = enabledStores(settings);
  if (stores.length === 0) return 'No stores enabled';
  const ready = stores.filter((id) => state.login[id] === 'signed_in').length;
  const needsLogin = stores.filter((id) => state.login[id] === 'signed_out' || state.login[id] === 'error').length;
  const unknown = stores.filter((id) => state.login[id] === 'unknown').length;
  const parts = [`${ready} ${ready === 1 ? 'store' : 'stores'} ready`];
  if (needsLogin > 0) parts.push(`${needsLogin} ${needsLogin === 1 ? 'needs' : 'need'} login`);
  if (unknown > 0) parts.push(`${unknown} unknown`);
  return parts.join(' · ');
}

export function summarizeClaims(records: ClaimRecord[]): ClaimSummary {
  const summary: ClaimSummary = { claimed: 0, alreadyOwned: 0, skipped: 0, failed: 0 };
  for (const record of records) {
    if (record.status === 'claimed') summary.claimed += 1;
    else if (record.status === 'already_owned') summary.alreadyOwned += 1;
    else if (record.status === 'skipped') summary.skipped += 1;
    else summary.failed += 1;
  }
  return summary;
}

function pluralGames(n: number): string {
  return `${n} ${n === 1 ? 'game' : 'games'}`;
}

/** Toast text: "Claimed 2 games · 1 skipped · 0 failed". */
export function formatClaimSummary(summary: ClaimSummary): string {
  const parts = [
    `Claimed ${pluralGames(summary.claimed)}`,
    `${summary.skipped} skipped`,
    `${summary.failed} failed`,
  ];
  if (summary.alreadyOwned > 0) parts.push(`${summary.alreadyOwned} already owned`);
  return parts.join(' · ');
}

/* ------------------------------------------------------------------ */
/* Messages: popup/options/content card -> background                 */
/* ------------------------------------------------------------------ */

/**
 * The popup and options page only READ state and dispatch these messages.
 * The background is the only writer of the run state.
 */
export type PopupRequest =
  | { type: 'CHECK_NOW' }
  | { type: 'CLAIM_NOW' }
  | { type: 'SELECT_GAME'; storeId: StoreId; gameId: string; selected: boolean }
  | { type: 'POPUP_OPENED' }
  | { type: 'TEST_CONNECTION'; storeId: StoreId }
  | { type: 'UPDATE_SETTINGS'; settings: Partial<Settings> }
  | { type: 'ACK_DONE' };

export interface MessageResponse {
  ok: boolean;
  error?: string;
  busy?: boolean;
}

const REQUEST_TYPES = new Set([
  'CHECK_NOW',
  'CLAIM_NOW',
  'SELECT_GAME',
  'POPUP_OPENED',
  'TEST_CONNECTION',
  'UPDATE_SETTINGS',
  'ACK_DONE',
]);

export function isPopupRequest(value: unknown): value is PopupRequest {
  if (!isRecord(value)) return false;
  return typeof value.type === 'string' && REQUEST_TYPES.has(value.type);
}

/** Relative time for the popup subtitle ("4 min ago"). */
export function relativeTime(timestamp: number | undefined, now: number = Date.now()): string {
  if (!timestamp) return 'never';
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}
