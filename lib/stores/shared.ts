import {
  executeInTab,
  fetchWithSession,
  findTabsForHosts,
  sleep,
  waitForTabComplete,
  withTempTab,
} from '../tabs';
import type { LoginProbe } from '../types';

/** What a DOM probe returns. `null` means "could not tell". */
export interface DomProbeResult {
  signedIn: boolean | null;
  reason?: string;
}

export interface ProbePage {
  hosts: string[];
  loginCheckUrl: string;
  /** Self-contained function that runs in the store page. */
  probeDom: () => DomProbeResult;
}

export function makeProbe(signedIn: boolean, reason?: string): LoginProbe {
  const probe: LoginProbe = { signedIn, checkedAt: Date.now() };
  if (reason) probe.reason = reason;
  return probe;
}

/** Probe a store tab the user already has open. Returns null if none worked. */
export async function probeOpenStoreTab(page: ProbePage): Promise<DomProbeResult | null> {
  const tabs = await findTabsForHosts(page.hosts);
  for (const tab of tabs) {
    if (typeof tab.id !== 'number') continue;
    try {
      if (tab.status !== 'complete') {
        const loaded = await waitForTabComplete(tab.id, 8000);
        if (!loaded) continue;
        await sleep(600);
      }
      const result = await executeInTab<DomProbeResult>(tab.id, page.probeDom, []);
      if (result && typeof result.signedIn === 'boolean') return result;
    } catch {
      // Tab may be closed, discarded, or a page we cannot script. Try the next.
    }
  }
  return null;
}

/** Open a hidden verification tab, probe it, close it. Best effort. */
export async function probeVerificationTab(page: ProbePage): Promise<DomProbeResult | null> {
  try {
    return await withTempTab(
      page.loginCheckUrl,
      async (tabId) => {
        const result = await executeInTab<DomProbeResult>(tabId, page.probeDom, []);
        return result && typeof result.signedIn === 'boolean' ? result : null;
      },
      { timeoutMs: 30000, settleMs: 1500 },
    );
  } catch {
    return null;
  }
}

/** Public JSON fetch with NO credentials. Used for read-only catalogue reads. */
export async function fetchPublicJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: 'omit',
    cache: 'no-store',
    ...init,
    headers: { Accept: 'application/json', ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`The store returned an unexpected page (HTTP ${res.status}).`);
  return (await res.json()) as T;
}

/** Session fetch from the background. Returns the response or throws. */
export async function sessionFetch(url: string, init: RequestInit = {}): Promise<Response> {
  return fetchWithSession(url, init);
}
