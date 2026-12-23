import type { ClaimResult, Game, LoginState, StoreId } from '../types';
import type { StoreModule } from './types';

/**
 * Stub store modules.
 *
 * GOG, IndieGala and Prime Gaming expose the SAME interface as Epic and Steam
 * (checkFreeGames / claimGame / detectLogin) so they appear in the UI, the
 * in-page card works on their pages, and adding real logic later is a change
 * to one file. Today they:
 *   - are selectable in Settings (host permission is requested normally),
 *   - report a readable "not implemented yet" error on scan,
 *   - report login state "unknown" with a readable reason,
 *   - never touch the store account.
 *
 * See CONTRIBUTING.md for how to replace a stub with a real implementation.
 */
export interface StubMeta {
  id: StoreId;
  label: string;
  shortLabel: string;
  brand: string;
  hosts: string[];
  origins: string[];
  homeUrl: string;
  loginUrl: string;
  loginCheckUrl: string;
}

export function createStubStore(meta: StubMeta): StoreModule {
  return {
    ...meta,
    async checkFreeGames(): Promise<Game[]> {
      throw new Error(`${meta.label} support is coming soon. Scanning is not implemented yet.`);
    },
    async claimGame(): Promise<ClaimResult> {
      return {
        ok: false,
        status: 'failed',
        reason: `${meta.label} claiming is not implemented yet.`,
      };
    },
    async detectLogin(): Promise<LoginState> {
      return {
        signedIn: false,
        reason: `unknown: ${meta.label} login detection is not implemented yet.`,
        checkedAt: Date.now(),
      };
    },
  };
}

export const gogStore: StoreModule = createStubStore({
  id: 'gog',
  label: 'GOG',
  shortLabel: 'GOG',
  brand: '#86328A',
  hosts: ['www.gog.com', 'gog.com'],
  origins: ['https://www.gog.com/*'],
  homeUrl: 'https://www.gog.com/en/games?priceRange=0,0',
  loginUrl: 'https://www.gog.com/en/login',
  loginCheckUrl: 'https://www.gog.com/',
});

export const indieGalaStore: StoreModule = createStubStore({
  id: 'indiegala',
  label: 'IndieGala',
  shortLabel: 'IndieGala',
  brand: '#D7263D',
  hosts: ['www.indiegala.com', 'indiegala.com'],
  origins: ['https://www.indiegala.com/*'],
  homeUrl: 'https://www.indiegala.com/store',
  loginUrl: 'https://www.indiegala.com/login',
  loginCheckUrl: 'https://www.indiegala.com/store',
});

export const primeStore: StoreModule = createStubStore({
  id: 'prime',
  label: 'Prime Gaming',
  shortLabel: 'Prime',
  brand: '#00A8E1',
  hosts: ['gaming.amazon.com', 'www.amazon.com', 'amazon.com'],
  origins: ['https://gaming.amazon.com/*', 'https://www.amazon.com/*'],
  homeUrl: 'https://gaming.amazon.com/home',
  loginUrl:
    'https://www.amazon.com/ap/signin?openid.return_to=https%3A%2F%2Fgaming.amazon.com%2Fhome',
  loginCheckUrl: 'https://gaming.amazon.com/home',
});
