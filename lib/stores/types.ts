import type { ClaimResult, Game, LoginState, StoreId } from '../types';

export interface DetectLoginOptions {
  /**
   * When true, the module may open a hidden verification tab if no store tab
   * is open. The background sets this only for popup-open refreshes and the
   * "Test connection" button, never during a scan of every store.
   */
  allowVerificationTab?: boolean;
}

/**
 * Every store module implements exactly these three functions.
 * See CONTRIBUTING.md for a step-by-step guide to adding a store.
 */
export interface StoreModule {
  id: StoreId;
  label: string;
  shortLabel: string;
  /** Brand colour for the store badge. */
  brand: string;

  /** Hostnames of the store's own pages (used for tab probes and the in-page card). */
  hosts: string[];
  /** Match patterns requested as optional host permissions. */
  origins: string[];

  homeUrl: string;
  loginUrl: string;
  /** Page opened for the login probe when no store tab is open. */
  loginCheckUrl: string;

  /** READ-ONLY. Lists free games. Must never click a claim button. */
  checkFreeGames(): Promise<Game[]>;

  /** The ONLY function allowed to change a store account. */
  claimGame(game: Game): Promise<ClaimResult>;

  /** Returns at most { signedIn, reason?, checkedAt }. */
  detectLogin(options?: DetectLoginOptions): Promise<LoginState>;
}
