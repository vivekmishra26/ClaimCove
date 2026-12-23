import { create } from 'zustand';
import browser from 'webextension-polyfill';
import { emptyScan, initialRunState, normalizeSettings, type MessageResponse, type PopupRequest } from './state';
import { getItem, subscribeStorage } from './storage';
import { readableError, type LoginCache, type RunState, type ScanResult, type Selection, type Settings } from './types';

/**
 * Zustand store for the popup and options pages.
 *
 * It is a READ-ONLY mirror of browser.storage.local plus helpers to dispatch
 * messages to the background. It never writes run state itself.
 */

export interface ExtensionClientState {
  ready: boolean;
  runState: RunState;
  settings: Settings;
  scan: ScanResult;
  selection: Selection;
  loginCache: LoginCache;
  init: () => Promise<void>;
  reload: () => Promise<void>;
}

let initPromise: Promise<void> | null = null;

export const useExtensionStore = create<ExtensionClientState>((set) => ({
  ready: false,
  runState: initialRunState(),
  settings: normalizeSettings(undefined),
  scan: emptyScan(),
  selection: {},
  loginCache: {},

  reload: async () => {
    const [runState, settings, scan, selection, loginCache] = await Promise.all([
      getItem('runState', initialRunState()),
      getItem('settings', normalizeSettings(undefined)),
      getItem('scan', emptyScan()),
      getItem('selection', {}),
      getItem('loginCache', {}),
    ]);
    const base = initialRunState();
    set({
      runState: { ...base, ...runState, login: { ...base.login, ...(runState?.login ?? {}) } },
      settings: normalizeSettings(settings),
      scan: {
        games: { ...emptyScan().games, ...(scan?.games ?? {}) },
        scannedAt: typeof scan?.scannedAt === 'number' ? scan.scannedAt : 0,
        errors: scan?.errors,
      },
      selection: selection ?? {},
      loginCache: loginCache ?? {},
    });
  },

  init: async () => {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      subscribeStorage(() => {
        void useExtensionStore.getState().reload();
      });
      await useExtensionStore.getState().reload();
      set({ ready: true });
    })();
    return initPromise;
  },
}));

/** Sends a request to the background. Never throws; returns { ok: false, error }. */
export async function sendRequest(message: PopupRequest): Promise<MessageResponse> {
  try {
    const response = (await browser.runtime.sendMessage(message)) as MessageResponse | undefined;
    if (!response || typeof response.ok !== 'boolean') {
      return { ok: false, error: 'No response from the background. Try again.' };
    }
    return response;
  } catch (error) {
    return { ok: false, error: readableError(error, 'Could not reach the background. Try again.') };
  }
}

/** Opens a URL in a new tab. Safe to call from the popup and the options page. */
export function openTab(url: string): void {
  try {
    void browser.tabs.create({ url });
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}
