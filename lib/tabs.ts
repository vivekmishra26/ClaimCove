import browser from 'webextension-polyfill';

/**
 * Low-level tab helpers shared by store modules and the background runner.
 *
 * MV3 (Chrome, Edge, Brave): browser.scripting.executeScript.
 * MV2 (Firefox): browser.tabs.executeScript (the scripting API is MV3 only in
 * this project's builds).
 *
 * Page functions passed to executeInTab / executeInAllFrames MUST be
 * self-contained: they are serialized and run inside the store page, so they
 * cannot reference imports or module-scope variables.
 */

export interface TabInfo {
  id?: number;
  url?: string;
  windowId?: number;
  active?: boolean;
  status?: string;
}

interface BrowserApi {
  tabs: {
    query(query: Record<string, unknown>): Promise<TabInfo[]>;
    get(tabId: number): Promise<TabInfo>;
    create(props: { url: string; active: boolean }): Promise<TabInfo>;
    remove(tabId: number): Promise<void>;
    update(tabId: number, props: Record<string, unknown>): Promise<TabInfo>;
    onUpdated: {
      addListener(cb: (tabId: number, change: { status?: string; url?: string }, tab: TabInfo) => void): void;
      removeListener(cb: (tabId: number, change: { status?: string; url?: string }, tab: TabInfo) => void): void;
    };
    onRemoved: {
      addListener(cb: (tabId: number) => void): void;
      removeListener(cb: (tabId: number) => void): void;
    };
    executeScript?: (tabId: number, details: { code?: string; file?: string; allFrames?: boolean }) => Promise<unknown[]>;
  };
  scripting?: {
    executeScript(details: {
      target: { tabId: number; allFrames?: boolean };
      func?: (...args: unknown[]) => unknown;
      args?: unknown[];
      files?: string[];
      world?: 'MAIN' | 'ISOLATED';
    }): Promise<Array<{ result?: unknown; frameId?: number }> | undefined>;
  };
}

function api(): BrowserApi {
  return browser as unknown as BrowserApi;
}

/** This project builds MV3 for Chromium and MV2 for Firefox. */
export function isManifestV3(): boolean {
  try {
    return (import.meta.env?.MANIFEST_VERSION ?? 3) === 3;
  } catch {
    return true;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ----------------------------- tab lookup ----------------------------- */

export function hostMatches(host: string, hosts: string[]): boolean {
  const h = host.toLowerCase();
  return hosts.some((allowed) => {
    const a = allowed.toLowerCase();
    return h === a || h.endsWith(`.${a}`);
  });
}

export function urlMatchesHosts(url: string | undefined, hosts: string[]): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return hostMatches(parsed.hostname, hosts);
  } catch {
    return false;
  }
}

export async function queryTabs(): Promise<TabInfo[]> {
  try {
    return await api().tabs.query({});
  } catch {
    return [];
  }
}

/**
 * Tabs that are already open on one of `hosts`.
 * `tabs.query` returns `url` only for hosts the extension has permission for,
 * so this works without the "tabs" permission (host permission is enough).
 */
export async function findTabsForHosts(hosts: string[]): Promise<TabInfo[]> {
  const tabs = await queryTabs();
  return tabs.filter((tab) => typeof tab.id === 'number' && urlMatchesHosts(tab.url, hosts));
}

export async function getTab(tabId: number): Promise<TabInfo | undefined> {
  try {
    return await api().tabs.get(tabId);
  } catch {
    return undefined;
  }
}

/* ----------------------------- tab loading ---------------------------- */

/**
 * Resolves true when the tab reports status "complete", false on timeout or
 * when the tab is closed.
 */
export async function waitForTabComplete(tabId: number, timeoutMs = 30000): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      api().tabs.onUpdated.removeListener(onUpdated);
      api().tabs.onRemoved.removeListener(onRemoved);
      resolve(ok);
    };
    const onUpdated = (id: number, change: { status?: string }) => {
      if (id === tabId && change.status === 'complete') finish(true);
    };
    const onRemoved = (id: number) => {
      if (id === tabId) finish(false);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    api().tabs.onUpdated.addListener(onUpdated);
    api().tabs.onRemoved.addListener(onRemoved);
    // Re-check after subscribing so we cannot miss an early "complete".
    void getTab(tabId).then((tab) => {
      if (settled) return;
      if (!tab) finish(false);
      else if (tab.status === 'complete' && tab.url && !tab.url.startsWith('about:')) finish(true);
    });
  });
}

export async function closeTab(tabId: number): Promise<void> {
  try {
    await api().tabs.remove(tabId);
  } catch {
    // Tab may already be closed.
  }
}

export async function openBackgroundTab(url: string): Promise<number> {
  const tab = await api().tabs.create({ url, active: false });
  if (typeof tab.id !== 'number') throw new Error('Could not open a background tab.');
  return tab.id;
}

/**
 * Opens a hidden (inactive) tab, waits for it to load, runs `fn`, and always
 * closes the tab afterwards.
 */
export async function withTempTab<T>(
  url: string,
  fn: (tabId: number) => Promise<T>,
  opts: { timeoutMs?: number; settleMs?: number } = {},
): Promise<T> {
  const tabId = await openBackgroundTab(url);
  try {
    const loaded = await waitForTabComplete(tabId, opts.timeoutMs ?? 35000);
    if (!loaded) throw new Error('The store page did not finish loading.');
    await sleep(opts.settleMs ?? 900);
    return await fn(tabId);
  } finally {
    await closeTab(tabId);
  }
}

/* --------------------------- script execution ------------------------- */

/**
 * Runs a self-contained function in the top frame of a tab and returns its
 * result.
 */
export async function executeInTab<T = unknown>(
  tabId: number,
  func: (...args: never[]) => T | Promise<T>,
  args: unknown[] = [],
): Promise<T | undefined> {
  const b = api();
  if (isManifestV3() && b.scripting) {
    const results = await b.scripting.executeScript({
      target: { tabId },
      func: func as (...args: unknown[]) => unknown,
      args,
    });
    return results?.[0]?.result as T | undefined;
  }
  if (!b.tabs.executeScript) throw new Error('Script injection is not available in this browser.');
  const code = `(${func.toString()})(...${JSON.stringify(args)})`;
  const results = (await b.tabs.executeScript(tabId, { code })) as unknown[] | undefined;
  return results?.[0] as T | undefined;
}

/**
 * Runs a self-contained function in the PAGE's own JS context (MAIN world).
 * Needed for controls that are `<a href="javascript:...">` links: a click from
 * the isolated extension world does not run a javascript: link (Steam's
 * "Add to Account" button is one). MV3 only; returns undefined on MV2.
 */
export async function executeInPageWorld<T = unknown>(
  tabId: number,
  func: (...args: never[]) => T | Promise<T>,
  args: unknown[] = [],
): Promise<T | undefined> {
  const b = api();
  if (!isManifestV3() || !b.scripting) return undefined;
  try {
    const results = await b.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: func as (...args: unknown[]) => unknown,
      args,
    });
    return results?.[0]?.result as T | undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs a self-contained function in every frame of a tab that the extension
 * has host permission for, and returns all defined results.
 */
export async function executeInAllFrames<T = unknown>(
  tabId: number,
  func: (...args: never[]) => T | Promise<T>,
  args: unknown[] = [],
): Promise<T[]> {
  const b = api();
  if (isManifestV3() && b.scripting) {
    const results = await b.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: func as (...args: unknown[]) => unknown,
      args,
    });
    return (results ?? [])
      .map((r) => r?.result)
      .filter((r): r is T => r !== undefined && r !== null);
  }
  if (!b.tabs.executeScript) throw new Error('Script injection is not available in this browser.');
  const code = `(${func.toString()})(...${JSON.stringify(args)})`;
  const results = (await b.tabs.executeScript(tabId, { code, allFrames: true })) as unknown[] | undefined;
  return (results ?? []).filter((r): r is T => r !== undefined && r !== null);
}

/* --------------------------- session fetch ---------------------------- */

/**
 * Fetch WITH the user's session cookies, from the background only.
 * Never call this from the popup or the options page.
 */
export async function fetchWithSession(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, {
    credentials: 'include',
    redirect: 'follow',
    cache: 'no-store',
    ...init,
  });
}
