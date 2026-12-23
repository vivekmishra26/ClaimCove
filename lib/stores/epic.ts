import { executeInAllFrames, executeInTab, sleep, withTempTab } from '../tabs';
import type { ClaimResult, Game, LoginState } from '../types';
import { readableError } from '../types';
import {
  fetchPublicJson,
  makeProbe,
  probeOpenStoreTab,
  probeVerificationTab,
  sessionFetch,
  type DomProbeResult,
  type ProbePage,
} from './shared';
import type { DetectLoginOptions, StoreModule } from './types';

/**
 * Epic Games Store module.
 *
 * Decisions (page structure is not documented by Epic, so these are
 * best-effort and kept in one place):
 *
 * 1. Free-games list — `checkFreeGames` reads Epic's public promotions feed
 *    (`freeGamesPromotions`) with NO credentials. It is read-only. A game
 *    counts as a current giveaway when its promotional offer has
 *    `discountPercentage === 0` inside an active date window and the price is
 *    0. Holiday giveaways can report `originalPrice: 0` in the feed, so the
 *    original price is NOT used as a filter; the dated promotion is the
 *    signal. Permanently free-to-play titles have no dated 100% promotion.
 *    We do not open a tab for this read because the feed is a plain public
 *    JSON document; the tab flow is used for login probes and claims.
 * 2. Login probe — DOM probe on an open Epic tab, then a hidden verification
 *    tab (when allowed), then Epic's account endpoint
 *    (`/id/api/account`: 200 JSON = signed in, 401 JSON = signed out), then
 *    the order-history endpoint (redirect to /login or 401/403 = signed out,
 *    200 JSON = signed in) as a second fallback. `/id/api/authenticate` is
 *    not used: it answers 204 even with no session. Only "signed in or not"
 *    is returned.
 * 3. Claim — open the game page in a hidden tab, click the "Get" call-to-action,
 *    then look for Epic's order confirmation ("Place Order") in EVERY frame of
 *    the tab (the checkout modal is a cross-origin iframe under
 *    *.epicgames.com, which our optional host permission covers). Success is
 *    only reported when the page confirms the order or the CTA changes to
 *    "In Library". If Epic changes the flow, the claim fails with a readable
 *    message and the user can finish manually.
 */

const FREE_GAMES_FEED =
  'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=US&allowCountries=US';

/** Cooldown between two Epic checkouts (random, inclusive). */
export const EPIC_COOLDOWN_MIN_MS = 30_000;
export const EPIC_COOLDOWN_MAX_MS = 90_000;

export function epicCooldownMs(random: () => number = Math.random): number {
  const span = EPIC_COOLDOWN_MAX_MS - EPIC_COOLDOWN_MIN_MS;
  return Math.round(EPIC_COOLDOWN_MIN_MS + random() * span);
}

/* ------------------------------ feed types ------------------------------ */

interface EpicPromotion {
  startDate?: string;
  endDate?: string;
  discountSetting?: { discountType?: string; discountPercentage?: number };
}

interface EpicElement {
  id?: string;
  title?: string;
  offerType?: string;
  productSlug?: string | null;
  urlSlug?: string;
  offerMappings?: Array<{ pageSlug?: string; pageType?: string }>;
  catalogNs?: { mappings?: Array<{ pageSlug?: string; pageType?: string }> };
  price?: { totalPrice?: { originalPrice?: number; discountPrice?: number } };
  promotions?: {
    promotionalOffers?: Array<{ promotionalOffers?: EpicPromotion[] }>;
  };
}

interface EpicFeed {
  data?: { Catalog?: { searchStore?: { elements?: EpicElement[] } } };
}

function flattenOffers(groups: Array<{ promotionalOffers?: EpicPromotion[] }> | undefined): EpicPromotion[] {
  if (!Array.isArray(groups)) return [];
  return groups.flatMap((group) => (Array.isArray(group.promotionalOffers) ? group.promotionalOffers : []));
}

function withinWindow(offer: EpicPromotion, now: number): boolean {
  const start = offer.startDate ? Date.parse(offer.startDate) : NaN;
  const end = offer.endDate ? Date.parse(offer.endDate) : NaN;
  if (!Number.isNaN(start) && start > now) return false;
  if (!Number.isNaN(end) && end <= now) return false;
  return true;
}

function formatFreeUntil(endDate: string | undefined): string | undefined {
  if (!endDate) return undefined;
  const end = Date.parse(endDate);
  if (Number.isNaN(end)) return undefined;
  try {
    return `Free until ${new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(new Date(end))}`;
  } catch {
    return undefined;
  }
}

/* ---------------------------- free games list ---------------------------- */

async function checkFreeGames(): Promise<Game[]> {
  const feed = await fetchPublicJson<EpicFeed>(FREE_GAMES_FEED);
  const elements = feed?.data?.Catalog?.searchStore?.elements;
  if (!Array.isArray(elements)) {
    throw new Error('Epic returned an unexpected page: no free-games list.');
  }
  const now = Date.now();
  const games: Game[] = [];
  const seen = new Set<string>();

  for (const element of elements) {
    const offers = flattenOffers(element.promotions?.promotionalOffers);
    // Epic encodes a 100% discount as discountPercentage 0.
    const active = offers.find(
      (offer) => Number(offer.discountSetting?.discountPercentage ?? -1) === 0 && withinWindow(offer, now),
    );
    if (!active) continue;

    const price = element.price?.totalPrice;
    // The dated 100% promotion above is the giveaway signal. The price must be 0.
    // Do not skip on originalPrice === 0: Epic's holiday giveaways report it.
    if (typeof price?.discountPrice === 'number' && price.discountPrice !== 0) continue;

    const slug =
      element.offerMappings?.[0]?.pageSlug ??
      element.catalogNs?.mappings?.[0]?.pageSlug ??
      (element.productSlug ? element.productSlug.replace(/\/home$/i, '') : undefined) ??
      element.urlSlug;
    const id = element.id ?? (slug ? `slug:${slug}` : undefined);
    const title = (element.title ?? '').trim();
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);

    const section = element.offerType === 'BUNDLE' ? 'bundles' : 'p';
    const url = slug
      ? `https://store.epicgames.com/en-US/${section}/${slug}`
      : 'https://store.epicgames.com/en-US/free-games';

    games.push({
      id,
      store: 'epic',
      title,
      url,
      claimable: true,
      note: formatFreeUntil(active.endDate),
    });
  }
  return games;
}

/* ------------------------------ login probe ------------------------------ */

/** Runs inside the Epic page. Self-contained. */
function epicProbeDom(): DomProbeResult {
  const href = location.href;
  if (/\/id\/login|\/login(\?|$|\/)/i.test(href)) return { signedIn: false };

  const signedInSelector = [
    '[data-testid="user-avatar"]',
    '[data-testid="account-avatar"]',
    '[data-testid="account-menu-button"]',
    '[data-testid="account-menu"]',
    '[data-testid="account-nav"]',
    'epic-account-navigation',
    'a[href*="/account/logout"]',
    'a[href*="/logout"]',
  ].join(', ');
  if (document.querySelector(signedInSelector)) return { signedIn: true };

  const text = (document.body?.innerText || '').toLowerCase();
  if (/\bsign out\b|\blog out\b/.test(text)) return { signedIn: true };
  if (/\bsign in\b|\blog in\b/.test(text)) return { signedIn: false };
  return { signedIn: null };
}

const page: ProbePage = {
  hosts: ['store.epicgames.com', 'www.epicgames.com', 'accounts.epicgames.com', 'epicgames.com'],
  loginCheckUrl: 'https://www.epicgames.com/account/personal',
  probeDom: epicProbeDom,
};

function fromDom(result: DomProbeResult): LoginState {
  if (result.signedIn === true) return makeProbe(true);
  return makeProbe(false, 'Epic session not found.');
}

async function checkEpicSessionEndpoint(): Promise<LoginState> {
  // 1. Account endpoint. 200 JSON = signed in; 401/403 JSON = signed out.
  //    `/id/api/authenticate` is NOT used: it answers 204 even with no session.
  try {
    const res = await sessionFetch('https://www.epicgames.com/id/api/account', {
      headers: { Accept: 'application/json' },
    });
    const type = res.headers.get('content-type') ?? '';
    const isJson = /json/i.test(type);
    if (res.status === 200 && isJson) {
      const data = (await res.json().catch(() => null)) as { errorCode?: unknown } | null;
      if (data && !data.errorCode) return makeProbe(true);
      return makeProbe(false, 'Epic session not found.');
    }
    if ((res.status === 401 || res.status === 403) && isJson) {
      return makeProbe(false, 'Epic session not found.');
    }
    if (res.status >= 500) {
      return makeProbe(false, `error: Epic returned an unexpected page (HTTP ${res.status}).`);
    }
    // Anything else (for example a security-check HTML page): use the fallback.
  } catch {
    return makeProbe(false, 'error: Could not reach Epic. Check your connection and try again.');
  }

  // 2. Order history. Signed out: redirect to /login or 401/403. Signed in: 200 JSON.
  try {
    const res = await sessionFetch('https://accounts.epicgames.com/account/v2/payment/ajaxGetOrderHistory', {
      headers: { Accept: 'application/json' },
    });
    const finalUrl = res.url || '';
    if (res.redirected && /\/login\b|\/auth\/login/i.test(finalUrl)) {
      return makeProbe(false, 'Epic session not found.');
    }
    if (/\/login\b|\/auth\/login/i.test(finalUrl)) return makeProbe(false, 'Epic session not found.');
    if (res.status === 401 || res.status === 403) return makeProbe(false, 'Epic session not found.');
    const type = res.headers.get('content-type') ?? '';
    if (res.ok && /json/i.test(type)) {
      const text = (await res.text()).toLowerCase();
      if (/not authenticated|unauthorized|"errorcode"/.test(text) && !/"orders"/.test(text)) {
        return makeProbe(false, 'Epic session not found.');
      }
      return makeProbe(true);
    }
    return makeProbe(false, `unknown: Epic did not answer the login check (HTTP ${res.status}).`);
  } catch {
    return makeProbe(false, 'error: Could not reach Epic. Check your connection and try again.');
  }
}

async function detectLogin(options: DetectLoginOptions = {}): Promise<LoginState> {
  try {
    // 1. Existing Epic tab.
    const open = await probeOpenStoreTab(page);
    if (open && open.signedIn !== null) return fromDom(open);

    // 2. Hidden verification tab (only when the caller allows it).
    if (options.allowVerificationTab !== false) {
      const verified = await probeVerificationTab(page);
      if (verified && verified.signedIn !== null) return fromDom(verified);
    }
  } catch {
    // Fall through to the endpoint check.
  }

  // 3. Public endpoint that answers 200 JSON vs 401 JSON.
  return checkEpicSessionEndpoint();
}

/* --------------------------------- claim --------------------------------- */

type EpicStep =
  | { state: 'owned' }
  | { state: 'done' }
  | { state: 'needs_confirm' }
  | { state: 'failed'; reason: string };

/**
 * Runs in the TOP frame of the Epic game page: waits for the CTA, clicks
 * "Get", and reports what happened. Self-contained.
 */
async function epicClickGet(): Promise<EpicStep> {
  const sleepLocal = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const textOf = (el: Element | null | undefined) =>
    ((el as HTMLElement | null)?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const onLoginPage = () => /\/login|\/id\/login/i.test(location.href);

  const waitFor = async <T,>(fn: () => T | null, timeout: number): Promise<T | null> => {
    const end = Date.now() + timeout;
    for (;;) {
      const value = fn();
      if (value) return value;
      if (Date.now() > end) return null;
      await sleepLocal(400);
    }
  };

  const isConfirmed = () => {
    const body = ((document.body as HTMLElement | null)?.innerText || '').toLowerCase();
    if (/thanks for your order|order confirmation|receipt sent|you own this game|added to your library/.test(body)) {
      return true;
    }
    const cta = document.querySelector('[data-testid="purchase-cta-button"]');
    return !!cta && /in library|owned|installed/i.test(textOf(cta));
  };

  if (onLoginPage()) return { state: 'failed', reason: 'Not signed in to Epic. Log in, then run Claim Now again.' };

  const cta = await waitFor(
    () => document.querySelector('[data-testid="purchase-cta-button"]'),
    25000,
  );
  if (!cta) {
    if (onLoginPage()) return { state: 'failed', reason: 'Not signed in to Epic. Log in, then run Claim Now again.' };
    if (isConfirmed()) return { state: 'done' };
    return { state: 'failed', reason: 'Epic did not show a claim button on the game page.' };
  }

  const label = textOf(cta).toLowerCase();
  if (/in library|owned|installed|^play/.test(label)) return { state: 'owned' };
  if (/(add to cart|buy now|pre-?purchase)/.test(label) && !/get|claim|free/.test(label)) {
    return { state: 'failed', reason: 'This game is no longer free on Epic.' };
  }
  if (!/get|claim|free|add to library/.test(label)) {
    return { state: 'failed', reason: `Unexpected Epic button label: "${textOf(cta)}".` };
  }

  (cta as HTMLElement).click();
  await sleepLocal(1800);
  if (onLoginPage()) return { state: 'failed', reason: 'Not signed in to Epic. Log in, then run Claim Now again.' };

  // Give the checkout modal / confirmation a moment to appear.
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    if (isConfirmed()) return { state: 'done' };
    if (onLoginPage()) return { state: 'failed', reason: 'Not signed in to Epic. Log in, then run Claim Now again.' };
    // If the CTA itself changed to "Working…"/spinner, keep waiting.
    await sleepLocal(500);
  }
  return { state: 'needs_confirm' };
}

/**
 * Runs in EVERY frame: clicks the EULA / "Place Order" button inside Epic's
 * checkout modal and reports confirmation text if present. Self-contained.
 */
function epicClickOrderFrame(): { clicked?: string; confirmed?: boolean } {
  const textOf = (el: Element) => ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  const bodyText = ((document.body as HTMLElement | null)?.innerText || '').toLowerCase();
  if (/thanks for your order|order confirmation|receipt sent/.test(bodyText)) return { confirmed: true };

  const visible = (el: Element) => {
    const rect = el.getClientRects();
    const style = window.getComputedStyle(el);
    return rect.length > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const candidates = Array.from(document.querySelectorAll('button, a, [role="button"]')).filter(
    (el) => visible(el) && !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true',
  );
  const find = (pattern: RegExp) => candidates.find((el) => pattern.test(textOf(el)));

  const agree = find(/^(i agree|agree|i accept|accept|accept all)$/i);
  if (agree) {
    (agree as HTMLElement).click();
    return { clicked: textOf(agree) };
  }
  const order = find(/^(place order|order now|confirm order|complete order|submit order|pay now)$/i);
  if (order) {
    (order as HTMLElement).click();
    return { clicked: textOf(order) };
  }
  return {};
}

/** Runs in the TOP frame: is the order confirmed now? Self-contained. */
function epicCheckConfirmed(): boolean {
  const textOf = (el: Element | null) => ((el as HTMLElement | null)?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const body = ((document.body as HTMLElement | null)?.innerText || '').toLowerCase();
  if (/thanks for your order|order confirmation|receipt sent|added to your library/.test(body)) return true;
  const cta = document.querySelector('[data-testid="purchase-cta-button"]');
  return !!cta && /in library|owned|installed/i.test(textOf(cta));
}

async function claimGame(game: Game): Promise<ClaimResult> {
  if (game.store !== 'epic') {
    return { ok: false, status: 'failed', reason: 'This game is not an Epic game.' };
  }
  try {
    return await withTempTab(game.url, async (tabId) => {
      const step = await executeInTab<EpicStep>(tabId, epicClickGet, []);
      if (!step) return { ok: false, status: 'failed', reason: 'Epic did not respond on the game page.' };
      if (step.state === 'owned') {
        return { ok: true, status: 'already_owned', reason: 'Epic says this game is already in your library.' };
      }
      if (step.state === 'done') return { ok: true, status: 'claimed' };
      if (step.state === 'failed') return { ok: false, status: 'failed', reason: step.reason };

      // Checkout modal: click "Place Order" in whichever frame has it.
      let framesWithClicks = 0;
      let lastFrameError = '';
      const deadline = Date.now() + 90_000;
      while (Date.now() < deadline) {
        await sleep(1500);
        try {
          const results = await executeInAllFrames<{ clicked?: string; confirmed?: boolean }>(
            tabId,
            epicClickOrderFrame,
            [],
          );
          if (results.some((r) => r.confirmed)) {
            await sleep(1500);
            const confirmed = await executeInTab<boolean>(tabId, epicCheckConfirmed, []);
            return confirmed
              ? { ok: true, status: 'claimed' }
              : { ok: true, status: 'claimed', reason: 'Order placed. Epic did not show a confirmation in time.' };
          }
          for (const r of results) {
            if (r.clicked) framesWithClicks += 1;
          }
        } catch (error) {
          lastFrameError = readableError(error, '');
        }
        if (framesWithClicks > 0 && framesWithClicks % 3 === 0) {
          const confirmed = await executeInTab<boolean>(tabId, epicCheckConfirmed, []);
          if (confirmed) return { ok: true, status: 'claimed' };
        }
        // Do not keep clicking forever.
        if (framesWithClicks > 8) {
          return {
            ok: false,
            status: 'failed',
            reason: 'Epic did not confirm the order. Open Epic and check your library.',
          };
        }
      }
      return {
        ok: false,
        status: 'failed',
        reason: lastFrameError
          ? `Epic checkout did not respond: ${lastFrameError}`
          : 'Epic did not confirm the order in time. Open Epic and check your library.',
      };
    });
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      reason: readableError(error, 'Could not claim this game on Epic.'),
    };
  }
}

/* --------------------------------- module -------------------------------- */

export const epicStore: StoreModule = {
  id: 'epic',
  label: 'Epic Games Store',
  shortLabel: 'Epic',
  brand: '#2F6BFF',
  hosts: ['store.epicgames.com', 'www.epicgames.com', 'accounts.epicgames.com', 'epicgames.com'],
  origins: [
    'https://*.epicgames.com/*',
    'https://store-site-backend-static.ak.epicgames.com/*',
  ],
  homeUrl: 'https://store.epicgames.com/en-US/free-games',
  loginUrl: 'https://www.epicgames.com/id/login?redirectUrl=https%3A%2F%2Fstore.epicgames.com%2Fen-US%2Ffree-games',
  loginCheckUrl: page.loginCheckUrl,
  checkFreeGames,
  claimGame,
  detectLogin,
};
