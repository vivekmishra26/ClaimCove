import browser from 'webextension-polyfill';
import { hasStorePermission } from './permissions';
import { STORES } from './stores';
import { STORE_ORDER } from './types';
import { getSettings } from './storage';
import { isManifestV3, queryTabs, urlMatchesHosts, type TabInfo } from './tabs';
import type { StoreId } from './types';

/**
 * The in-page glass card is NOT listed in the manifest (so the install asks
 * for no host access). The background injects `content-scripts/store-card.js`
 * into a store tab only when:
 *   - the store is enabled in settings, AND
 *   - the user granted that store's optional host permission.
 *
 * The card guards against double mounting itself.
 */
export const STORE_CARD_SCRIPT = 'content-scripts/store-card.js';

export function storeForUrl(url: string | undefined): StoreId | null {
  if (!url) return null;
  for (const storeId of STORE_ORDER) {
    if (urlMatchesHosts(url, STORES[storeId].hosts)) return storeId;
  }
  return null;
}

interface ScriptingApi {
  scripting?: {
    executeScript(details: { target: { tabId: number }; files: string[] }): Promise<unknown>;
  };
  tabs: {
    executeScript(tabId: number, details: { file: string }): Promise<unknown>;
  };
}

async function injectCard(tabId: number): Promise<void> {
  const api = browser as unknown as ScriptingApi;
  try {
    if (isManifestV3() && api.scripting) {
      await api.scripting.executeScript({ target: { tabId }, files: [STORE_CARD_SCRIPT] });
    } else {
      await api.tabs.executeScript(tabId, { file: STORE_CARD_SCRIPT });
    }
  } catch {
    // The tab may be closed, loading, or a page we cannot script. Try later.
  }
}

export async function injectCardIntoTab(tab: TabInfo): Promise<void> {
  if (typeof tab.id !== 'number' || !tab.url) return;
  const storeId = storeForUrl(tab.url);
  if (!storeId) return;
  const settings = await getSettings();
  if (!settings.enabled[storeId]) return;
  if (!(await hasStorePermission(storeId))) return;
  await injectCard(tab.id);
}

/** Injects the card into all open tabs of one store, or of every enabled store. */
export async function injectCardIntoMatchingTabs(onlyStoreId?: StoreId): Promise<void> {
  const settings = await getSettings();
  const tabs = await queryTabs();
  for (const tab of tabs) {
    if (typeof tab.id !== 'number' || !tab.url) continue;
    const storeId = storeForUrl(tab.url);
    if (!storeId || (onlyStoreId && storeId !== onlyStoreId)) continue;
    if (!settings.enabled[storeId]) continue;
    if (!(await hasStorePermission(storeId))) continue;
    await injectCard(tab.id);
  }
}
