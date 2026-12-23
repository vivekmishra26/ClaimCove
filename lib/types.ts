/**
 * Shared data types for ClaimCove.
 *
 * Privacy rule: nothing in here holds a password, a cookie value or a session
 * token. Login probes carry a boolean and a short human-readable reason only.
 */

export type StoreId = 'epic' | 'steam' | 'gog' | 'indiegala' | 'prime';

/** Stable display / execution order of stores. */
export const STORE_ORDER: readonly StoreId[] = ['epic', 'steam', 'gog', 'indiegala', 'prime'];

export type LoginStatus = 'signed_in' | 'signed_out' | 'unknown' | 'error';

/**
 * Result of a login probe. This is the ONLY shape a probe may return.
 * `reason` convention (used by loginStatusFromProbe):
 *   - starts with "error:"   -> status "error"
 *   - starts with "unknown:" -> status "unknown"
 *   - anything else / absent -> status "signed_out" when signedIn is false
 */
export interface LoginProbe {
  signedIn: boolean;
  reason?: string;
  checkedAt: number;
}

/** Alias kept for the store-module interface (`detectLogin(): Promise<LoginState>`). */
export type LoginState = LoginProbe;

export interface Game {
  /** Store-specific stable id (offer id, appid, ...). */
  id: string;
  store: StoreId;
  title: string;
  url: string;
  /** True when the game can be added to the account right now. */
  claimable: boolean;
  /** Short note such as "Free until Dec 25" or a review score. */
  note?: string;
}

export type ClaimOutcome = 'claimed' | 'already_owned' | 'failed' | 'skipped';

export interface ClaimResult {
  ok: boolean;
  status: ClaimOutcome;
  reason?: string;
}

export interface ClaimRecord {
  id: string;
  runId: string;
  storeId: StoreId;
  gameId: string;
  title: string;
  url: string;
  ok: boolean;
  status: ClaimOutcome;
  reason?: string;
  at: number;
}

export interface ClaimSummary {
  claimed: number;
  alreadyOwned: number;
  skipped: number;
  failed: number;
}

/** Result of the last Check Now. Claim Now reads ONLY from this object. */
export interface ScanResult {
  games: Record<StoreId, Game[]>;
  /** 0 means "no scan has run yet". */
  scannedAt: number;
  /** Per-store readable error from the last scan, when a store failed. */
  errors?: Partial<Record<StoreId, string>>;
}

export type RunStatus = 'idle' | 'checking' | 'claiming' | 'done' | 'error';

export interface RunState {
  status: RunStatus;
  storeId?: StoreId;
  progress?: { current: number; total: number };
  lastCheckedAt?: number;
  lastClaimRunAt?: number;
  login: Record<StoreId, LoginStatus>;
  /** Readable message for status "error". */
  error?: string;
  /** Counts for the toast after a claim run. */
  claimSummary?: ClaimSummary;
  /** Which run reached "done": a check or a claim. */
  doneKind?: 'check' | 'claim';
}

export type ScheduleMode = 'startup' | 'hourly' | 'every6h' | 'every12h' | 'daily';

export interface ScheduleSettings {
  mode: ScheduleMode;
  /** Local time of day for "daily". Ignored for other modes. */
  hour: number;
  minute: number;
}

export interface Settings {
  enabled: Record<StoreId, boolean>;
  /**
   * Per-store "list only" override. When a store has no entry here, the
   * default (`listOnlyDefault`) applies.
   */
  listOnly: Partial<Record<StoreId, boolean>>;
  listOnlyDefault: boolean;
  schedule: ScheduleSettings;
  /** 0 turns the Steam review filter off. Otherwise 1..100 (percent positive). */
  steamMinReviewScore: number;
}

/** Selected game ids per store. Only claimable games present in the scan count. */
export type Selection = Partial<Record<StoreId, string[]>>;

export type LoginCache = Partial<Record<StoreId, LoginProbe>>;

/** Readable error helper used by background code and UI. */
export function readableError(error: unknown, fallback = 'Something went wrong.'): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return fallback;
}
