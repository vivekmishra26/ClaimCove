import browser from 'webextension-polyfill';
import { injectCardIntoMatchingTabs, injectCardIntoTab } from '@/lib/inject';
import { removeStorePermission } from '@/lib/permissions';
import {
  recoverStaleRunState,
  refreshLogins,
  runCheck,
  runClaim,
  selectGame,
  testConnection,
} from '@/lib/runner';
import { isScheduleAlarm, registerSchedule } from '@/lib/scheduler';
import {
  enabledStores,
  isPopupRequest,
  runStateReducer,
  type MessageResponse,
  type PopupRequest,
} from '@/lib/state';
import { getRunState, getSettings, saveSettings, setRunState } from '@/lib/storage';
import { STORE_ORDER, readableError } from '@/lib/types';

/**
 * ClaimCove background (MV3 service worker on Chromium, MV2 background script
 * on Firefox).
 *
 * This is the ONLY context that:
 *   - writes the run state (status: idle | checking | claiming | done | error),
 *   - calls store modules (scan, login probe, claim),
 *   - fetches with session cookies (`credentials: "include"`).
 *
 * The popup and options page read storage and send messages; the content card
 * reads the scan and sends CHECK_NOW.
 */

export default defineBackground(() => {
  void init();

  browser.runtime.onInstalled.addListener((details) => {
    void handleInstalled(details?.reason);
  });

  browser.runtime.onStartup.addListener(() => {
    void handleStartup();
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (isScheduleAlarm(alarm.name)) void handleScheduledCheck();
  });

  browser.runtime.onMessage.addListener((message: unknown) => {
    if (!isPopupRequest(message)) return undefined;
    return handleMessage(message);
  });

  // Inject the in-page glass card when a store tab finishes loading.
  browser.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete') void injectCardIntoTab(tab);
  });
});

async function init(): Promise<void> {
  try {
    await recoverStaleRunState();
    const settings = await getSettings();
    await registerSchedule(settings.schedule);
  } catch (error) {
    console.warn('[ClaimCove] init failed', error);
  }
}

async function handleInstalled(reason: string | undefined): Promise<void> {
  try {
    const settings = await getSettings();
    await registerSchedule(settings.schedule);
    if (enabledStores(settings).length === 0) {
      // First run: open Settings so the user can pick stores (and grant access).
      try {
        await browser.runtime.openOptionsPage();
      } catch {
        // Some browsers do not allow this; the popup links to settings too.
      }
    }
    await injectCardIntoMatchingTabs();
    if (reason === 'install') await refreshLogins();
  } catch (error) {
    console.warn('[ClaimCove] onInstalled failed', error);
  }
}

async function handleStartup(): Promise<void> {
  try {
    const settings = await getSettings();
    await registerSchedule(settings.schedule);
    await injectCardIntoMatchingTabs();
    if (settings.schedule.mode === 'startup' && enabledStores(settings).length > 0) {
      await runCheck();
    }
  } catch (error) {
    console.warn('[ClaimCove] onStartup failed', error);
  }
}

/** Scheduled runs are read-only scans. They never claim games. */
async function handleScheduledCheck(): Promise<void> {
  try {
    const settings = await getSettings();
    if (enabledStores(settings).length === 0) return;
    await runCheck();
  } catch (error) {
    console.warn('[ClaimCove] scheduled check failed', error);
  }
}

async function handleMessage(message: PopupRequest): Promise<MessageResponse> {
  try {
    switch (message.type) {
      case 'CHECK_NOW': {
        const result = await runCheck();
        return { ok: result.ok, error: result.error, busy: result.busy };
      }

      case 'CLAIM_NOW': {
        const result = await runClaim();
        return { ok: result.ok, error: result.error, busy: result.busy };
      }

      case 'SELECT_GAME': {
        const next = await selectGame(message.storeId, message.gameId, message.selected);
        return next
          ? { ok: true }
          : { ok: false, error: 'That game is not in the latest scan result.' };
      }

      case 'POPUP_OPENED': {
        // Refresh stale login status for enabled stores. Cached status is
        // already on screen; this updates it in the background.
        await refreshLogins();
        return { ok: true };
      }

      case 'TEST_CONNECTION': {
        const result = await testConnection(message.storeId);
        return { ok: result.ok, error: result.error, busy: result.busy };
      }

      case 'UPDATE_SETTINGS': {
        const before = await getSettings();
        const next = await saveSettings(message.settings);
        await registerSchedule(next.schedule);
        for (const storeId of STORE_ORDER) {
          if (next.enabled[storeId] && !before.enabled[storeId]) {
            await injectCardIntoMatchingTabs(storeId);
          }
          if (!next.enabled[storeId] && before.enabled[storeId]) {
            await removeStorePermission(storeId);
          }
        }
        return { ok: true };
      }

      case 'ACK_DONE': {
        const state = await getRunState();
        const next = runStateReducer(state, { type: 'ACK_DONE' });
        if (next !== state) await setRunState(next);
        return { ok: true };
      }

      default:
        return { ok: false, error: 'Unknown request.' };
    }
  } catch (error) {
    return { ok: false, error: readableError(error, 'The request failed.') };
  }
}
