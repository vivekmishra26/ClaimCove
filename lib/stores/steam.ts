import { executeInPageWorld, executeInTab, getTab, sleep, withTempTab } from '../tabs';
import type { ClaimResult, Game, LoginState } from '../types';
import { readableError } from '../types';
import { getSettings } from '../storage';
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
 * Steam module.
 *
 * Decisions (Steam's markup is not a public contract; these selectors are
 * best-effort and kept in one place):
 *
 * 1. Free-games list — `checkFreeGames` opens Steam's store search in a hidden
 *    tab with `maxprice=free&specials=1` (100%-off specials), reads the result
 *    rows, and closes the tab. A row counts as a giveaway only when the
 *    discount badge is "-100%" (free-to-play games have no discount badge and
 *    are skipped). Nothing is clicked.
 * 2. Review filter — when "Steam minimum review score" is above 0, each game's
 *    public review summary is read (no credentials). Games below the minimum
 *    stay listed but are NOT claimable, with a note that says why.
 * 3. Login probe — DOM probe on an open Steam tab (account pulldown when
 *    signed in, a "login" link when signed out), then a hidden verification
 *    tab (when allowed), then `/account/` with the session: Steam redirects to
 *    `/login` when signed out and returns the account page when signed in.
 * 4. Claim — open the app page in a hidden tab, pass the age gate if present
 *    (best effort), click "Add to Account"/"Add to Library", confirm the
 *    modal if one appears, and report success only when Steam's page confirms
 *    the game was added (or the button becomes "Play Now").
 *    Steam's add button is `<a href="javascript:addToCart(id)">`. A click from
 *    the extension's isolated script world does not run that link (verified in
 *    Chrome), so the click runs in the page's own JS context (MAIN world,
 *    MV3). When signed out, Steam sends the tab to `/login/?redir=...`; the
 *    poll checks the tab URL and stops with a clear "Not signed in" message.
 */

const FREE_SEARCH_URL = 'https://store.steampowered.com/search/?maxprice=free&specials=1';
const REVIEW_URL = (appid: string) =>
  `https://store.steampowered.com/appreviews/${appid}?json=1&num_per_page=0&language=all&purchase_type=all`;

/* ---------------------------- free games list ---------------------------- */

interface SteamRow {
  appid: string;
  title: string;
  discount: string;
  original: string;
  href: string;
}

/** Runs in the Steam search page. Self-contained. */
async function steamExtractRows(): Promise<SteamRow[]> {
  const sleepLocal = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const end = Date.now() + 20000;
  let rows: Element[] = [];
  for (;;) {
    rows = Array.from(document.querySelectorAll('#search_resultsRows a.search_result_row, a.search_result_row'));
    if (rows.length > 0 || Date.now() > end) break;
    await sleepLocal(400);
  }
  const clean = (value: string | null | undefined) => (value || '').replace(/\s+/g, ' ').trim();
  return rows.map((row) => {
    const href = row.getAttribute('href') || (row as HTMLAnchorElement).href || '';
    const appid =
      row.getAttribute('data-ds-appid') || (href.match(/\/app\/(\d+)/) || [])[1] || '';
    return {
      appid,
      title: clean(row.querySelector('.title')?.textContent),
      discount: clean(row.querySelector('.discount_pct')?.textContent),
      original: clean(row.querySelector('.discount_original_price')?.textContent),
      href,
    };
  });
}

interface ReviewInfo {
  pct: number | null;
  desc: string | null;
}

async function fetchReviewInfo(appid: string): Promise<ReviewInfo> {
  try {
    const json = await fetchPublicJson<{
      query_summary?: { total_review?: number; total_positive?: number; review_score_desc?: string };
    }>(REVIEW_URL(appid));
    const summary = json?.query_summary;
    const total = Number(summary?.total_review ?? 0);
    const positive = Number(summary?.total_positive ?? 0);
    if (!total) return { pct: null, desc: summary?.review_score_desc ?? null };
    return { pct: Math.round((positive / total) * 100), desc: summary?.review_score_desc ?? null };
  } catch {
    return { pct: null, desc: null };
  }
}

async function checkFreeGames(): Promise<Game[]> {
  const settings = await getSettings();
  const rows = await withTempTab(
    FREE_SEARCH_URL,
    async (tabId) => {
      const extracted = await executeInTab<SteamRow[]>(tabId, steamExtractRows, []);
      return extracted ?? [];
    },
    { timeoutMs: 35000, settleMs: 1200 },
  );

  const seen = new Set<string>();
  const candidates: Game[] = [];
  for (const row of rows) {
    if (!row.appid || !row.title || seen.has(row.appid)) continue;
    // "-100%" is the free-to-keep signal. Free-to-play rows have no discount.
    if (row.discount !== '-100%') continue;
    seen.add(row.appid);
    candidates.push({
      id: row.appid,
      store: 'steam',
      title: row.title,
      url: `https://store.steampowered.com/app/${row.appid}/`,
      claimable: true,
    });
  }

  const minScore = settings.steamMinReviewScore;
  // Reviews are only needed when a minimum is set, or to show a helpful note.
  const reviews = await Promise.all(candidates.map((game) => fetchReviewInfo(game.id)));
  return candidates.map((game, index) => {
    const review = reviews[index];
    if (review.pct === null) {
      if (minScore > 0) {
        return {
          ...game,
          claimable: false,
          note: `Not enough Steam reviews to meet your minimum of ${minScore}%.`,
        };
      }
      return game;
    }
    if (minScore > 0 && review.pct < minScore) {
      return {
        ...game,
        claimable: false,
        note: `Review score ${review.pct}% is below your minimum of ${minScore}%.`,
      };
    }
    return { ...game, note: `Positive reviews: ${review.pct}%` };
  });
}

/* ------------------------------ login probe ------------------------------ */

/** Runs inside a Steam page. Self-contained. */
function steamProbeDom(): DomProbeResult {
  const href = location.href.split('#')[0];
  if (/\/(login|join)\/?(\?|$)/i.test(href)) return { signedIn: false };

  if (document.querySelector('#account_pulldown, .accountDropdown, #global_action_menu .userAvatar')) {
    return { signedIn: true };
  }
  const controls = Array.from(document.querySelectorAll('#global_action_menu a, #global_action_menu button'));
  const signIn = controls.find((el) => /^\s*(login|sign in)\s*$/i.test(el.textContent || ''));
  if (signIn) return { signedIn: false };
  return { signedIn: null };
}

const page: ProbePage = {
  hosts: ['store.steampowered.com', 'steamcommunity.com'],
  loginCheckUrl: 'https://store.steampowered.com/',
  probeDom: steamProbeDom,
};

function fromDom(result: DomProbeResult): LoginState {
  if (result.signedIn === true) return makeProbe(true);
  return makeProbe(false, 'Steam session not found.');
}

async function checkSteamSessionEndpoint(): Promise<LoginState> {
  try {
    const res = await sessionFetch('https://store.steampowered.com/account/', {
      headers: { Accept: 'text/html' },
    });
    if (res.redirected && /\/login\b|\/login\//i.test(res.url)) {
      return makeProbe(false, 'Steam session not found.');
    }
    if (res.status === 401 || res.status === 403) return makeProbe(false, 'Steam session not found.');
    if (res.ok) {
      const url = res.url || '';
      if (/\/login\b|\/login\//i.test(url)) return makeProbe(false, 'Steam session not found.');
      return makeProbe(true);
    }
    return makeProbe(false, `error: Steam returned an unexpected page (HTTP ${res.status}).`);
  } catch {
    return makeProbe(false, 'error: Could not reach Steam. Check your connection and try again.');
  }
}

async function detectLogin(options: DetectLoginOptions = {}): Promise<LoginState> {
  try {
    const open = await probeOpenStoreTab(page);
    if (open && open.signedIn !== null) return fromDom(open);

    if (options.allowVerificationTab !== false) {
      const verified = await probeVerificationTab(page);
      if (verified && verified.signedIn !== null) return fromDom(verified);
    }
  } catch {
    // Fall through to the session endpoint.
  }
  return checkSteamSessionEndpoint();
}

/* --------------------------------- claim --------------------------------- */

type SteamStep =
  | { state: 'owned' }
  | { state: 'done' }
  | { state: 'ready'; label: string }
  | { state: 'failed'; reason: string };

interface SteamAfter {
  added: boolean;
  loginPage: boolean;
  owned: boolean;
  modalConfirm: boolean;
}

const NOT_SIGNED_IN = 'Not signed in to Steam. Log in, then run Claim Now again.';

/**
 * Runs in the TOP frame of the Steam app page. Passes the age gate when it can,
 * waits for the add button and reports whether it is ready to click. It does
 * NOT click the add button (that must happen in the page's own JS context).
 * Self-contained.
 */
async function steamClaimInPage(): Promise<SteamStep> {
  const sleepLocal = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const textOf = (el: Element | null | undefined) =>
    ((el as HTMLElement | null)?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const onLoginPage = () => /\/login\b|\/login\//i.test(location.href);
  const waitFor = async <T,>(fn: () => T | null, timeout: number): Promise<T | null> => {
    const end = Date.now() + timeout;
    for (;;) {
      const value = fn();
      if (value) return value;
      if (Date.now() > end) return null;
      await sleepLocal(400);
    }
  };
  const visible = (el: Element) => {
    const rect = el.getClientRects();
    const style = window.getComputedStyle(el);
    return rect.length > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const bodyText = () => ((document.body as HTMLElement | null)?.innerText || '').toLowerCase();
  const isAdded = () =>
    /added to your account|is now available in your library|now in your library|added to your library|thanks for your purchase/.test(
      bodyText(),
    );
  const findPurchaseButton = (): HTMLElement | null => {
    const area = document.querySelector('#game_area_purchase');
    if (!area) return null;
    const buttons = Array.from(
      area.querySelectorAll(
        'a.btn_green_steamui, button.btn_green_steamui, a.btn_green, button.btn_green, a.btn_addtocart',
      ),
    ).filter(
      (el) =>
        visible(el) &&
        !(el as HTMLButtonElement).disabled &&
        !el.classList.contains('disabled') &&
        el.getAttribute('aria-disabled') !== 'true',
    );
    return (buttons[0] as HTMLElement | undefined) ?? null;
  };

  if (onLoginPage()) return { state: 'failed', reason: NOT_SIGNED_IN };

  // Age gate (best effort). Pick the oldest option in each dropdown, then continue.
  const ageGate = document.querySelector('#app_agegate, .agegate_birthday_selector, #age_gate_btn_continue');
  if (ageGate) {
    for (const selector of ['#age_gate_age', '#age_gate_month', '#age_gate_day', 'select[name="ageDay"]', 'select[name="ageMonth"]', 'select[name="ageYear"]']) {
      const select = document.querySelector(selector) as HTMLSelectElement | null;
      if (select && select.options.length > 0) {
        const options = Array.from(select.options).filter((o) => o.value !== '' && !o.disabled);
        if (options.length > 0) select.value = options[0].value;
      }
    }
    const continueBtn = document.querySelector('#age_gate_btn_continue, #app_agegate a.btn_green, .agegate_birthday_selector ~ * .btn_green') as HTMLElement | null;
    if (continueBtn) {
      continueBtn.click();
      await sleepLocal(2500);
    }
    if (document.querySelector('#age_gate_btn_continue') && !document.querySelector('#game_area_purchase')) {
      return {
        state: 'failed',
        reason: 'Steam showed an age check that could not be completed automatically. Confirm it in your browser, then try again.',
      };
    }
  }

  const button = await waitFor(findPurchaseButton, 15000);
  if (!button) {
    if (onLoginPage()) return { state: 'failed', reason: NOT_SIGNED_IN };
    if (isAdded()) return { state: 'done' };
    return { state: 'failed', reason: 'Steam did not show an add-to-account button. The offer may have ended.' };
  }

  const label = textOf(button).toLowerCase();
  if (/^play|play now|play game/.test(label)) return { state: 'owned' };
  if (!/add to account|add to library|claim|get it free|^add$/.test(label)) {
    return { state: 'failed', reason: `Unexpected Steam button label: "${textOf(button)}".` };
  }
  return { state: 'ready', label: textOf(button) };
}

/**
 * Clicks the add button. Runs in the PAGE's own JS context (MAIN world):
 * Steam's button is `<a href="javascript:addToCart(id)">`, which does not run
 * when clicked from the extension's isolated world. Self-contained: every page
 * function must carry its own helpers.
 */
function steamClickAddButton(): { clicked: boolean; label: string } {
  const textOf = (el: Element | null | undefined) =>
    ((el as HTMLElement | null)?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const visible = (el: Element) => {
    const rect = el.getClientRects();
    const style = window.getComputedStyle(el);
    return rect.length > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const area = document.querySelector('#game_area_purchase');
  if (!area) return { clicked: false, label: '' };
  const buttons = Array.from(
    area.querySelectorAll('a.btn_green_steamui, button.btn_green_steamui, a.btn_green, button.btn_green, a.btn_addtocart'),
  ).filter(
    (el) =>
      visible(el) &&
      !(el as HTMLButtonElement).disabled &&
      !el.classList.contains('disabled') &&
      el.getAttribute('aria-disabled') !== 'true',
  );
  const button = (buttons[0] as HTMLElement | undefined) ?? null;
  if (!button) return { clicked: false, label: '' };
  const label = textOf(button);
  if (!/add to account|add to library|claim|get it free|^add$/i.test(label)) {
    return { clicked: false, label };
  }
  button.click();
  return { clicked: true, label };
}

/** Clicks the confirmation button in Steam's modal, if one is visible. Self-contained. */
function steamClickModalConfirm(): boolean {
  const textOf = (el: Element) => ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  const visible = (el: Element) => {
    const rect = el.getClientRects();
    const style = window.getComputedStyle(el);
    return rect.length > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const buttons = Array.from(
    document.querySelectorAll(
      '#modal_dialog_container .btn_green_steamui, #modal_dialog_container .btn_green, .newmodal .btn_green_steamui, .newmodal_content .btn_green, .ui-modal .btn_green_steamui, [role="dialog"] .btn_green_steamui',
    ),
  ).filter((el) => visible(el) && /^(add to account|add to library|ok|continue|confirm|yes|add)$/i.test(textOf(el)));
  const button = buttons[0] as HTMLElement | undefined;
  if (!button) return false;
  button.click();
  return true;
}

/** Reports what the app page shows after the click. Self-contained. */
function steamCheckAfterClick(): SteamAfter {
  const textOf = (el: Element | null | undefined) =>
    ((el as HTMLElement | null)?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const visible = (el: Element) => {
    const rect = el.getClientRects();
    const style = window.getComputedStyle(el);
    return rect.length > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const bodyText = ((document.body as HTMLElement | null)?.innerText || '').toLowerCase();
  const loginPage = /\/login\b|\/login\//i.test(location.href);
  const added = /added to your account|is now available in your library|now in your library|added to your library|thanks for your purchase/.test(
    bodyText,
  );
  const area = document.querySelector('#game_area_purchase');
  const addButton = area
    ? (Array.from(
        area.querySelectorAll('a.btn_green_steamui, button.btn_green_steamui, a.btn_green, button.btn_green, a.btn_addtocart'),
      ).find(
        (el) =>
          visible(el) &&
          !(el as HTMLButtonElement).disabled &&
          !el.classList.contains('disabled') &&
          el.getAttribute('aria-disabled') !== 'true',
      ) as HTMLElement | undefined) ?? null
    : null;
  const owned = !!addButton && /^play|in library/i.test(textOf(addButton));
  const modal = Array.from(
    document.querySelectorAll(
      '#modal_dialog_container .btn_green_steamui, #modal_dialog_container .btn_green, .newmodal .btn_green_steamui, .newmodal_content .btn_green, .ui-modal .btn_green_steamui, [role="dialog"] .btn_green_steamui',
    ),
  ).find((el) => visible(el) && /^(add to account|add to library|ok|continue|confirm|yes|add)$/i.test(textOf(el)));
  return { added, loginPage, owned, modalConfirm: !!modal };
}

function isLoginUrl(url: string | undefined): boolean {
  return !!url && /\/login\b|\/login\//i.test(url);
}

async function claimGame(game: Game): Promise<ClaimResult> {
  if (game.store !== 'steam') {
    return { ok: false, status: 'failed', reason: 'This game is not a Steam game.' };
  }
  try {
    return await withTempTab(game.url, async (tabId) => {
      const step = await executeInTab<SteamStep>(tabId, steamClaimInPage, []);
      if (!step) return { ok: false, status: 'failed', reason: 'Steam did not respond on the app page.' };
      if (step.state === 'owned') {
        return { ok: true, status: 'already_owned', reason: 'Steam says you already own this game.' };
      }
      if (step.state === 'done') return { ok: true, status: 'claimed' };
      if (step.state === 'failed') return { ok: false, status: 'failed', reason: step.reason };

      // Click in the page's own JS context. Fall back to the isolated world on
      // MV2 (Firefox) where the MAIN world call is not available.
      await executeInPageWorld<{ clicked: boolean; label: string }>(tabId, steamClickAddButton, []);
      if (!isLoginUrl((await getTab(tabId))?.url)) {
        const tab = await getTab(tabId);
        const stillThere = await executeInTab<SteamAfter>(tabId, steamCheckAfterClick, []).catch(() => undefined);
        if (stillThere && !stillThere.added && !stillThere.owned && !stillThere.loginPage && tab) {
          await executeInTab(tabId, steamClickAddButton, []).catch(() => undefined);
        }
      }

      let clicks = 0;
      const deadline = Date.now() + 45000;
      while (Date.now() < deadline) {
        await sleep(800);
        const tab = await getTab(tabId);
        if (isLoginUrl(tab?.url)) return { ok: false, status: 'failed', reason: NOT_SIGNED_IN };

        const status = await executeInTab<SteamAfter>(tabId, steamCheckAfterClick, []).catch(() => undefined);
        if (!status) continue;
        if (status.loginPage) return { ok: false, status: 'failed', reason: NOT_SIGNED_IN };
        if (status.added || status.owned) return { ok: true, status: 'claimed' };

        if (status.modalConfirm && clicks < 5) {
          clicks += 1;
          const clicked = await executeInPageWorld<boolean>(tabId, steamClickModalConfirm, []);
          if (!clicked) await executeInTab(tabId, steamClickModalConfirm, []).catch(() => undefined);
          await sleep(1200);
        }
      }
      const last = await getTab(tabId);
      if (isLoginUrl(last?.url)) return { ok: false, status: 'failed', reason: NOT_SIGNED_IN };
      return { ok: false, status: 'failed', reason: 'Steam did not confirm the game was added. Check your library.' };
    });
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      reason: readableError(error, 'Could not claim this game on Steam.'),
    };
  }
}

/* --------------------------------- module -------------------------------- */

export const steamStore: StoreModule = {
  id: 'steam',
  label: 'Steam',
  shortLabel: 'Steam',
  brand: '#1B2838',
  hosts: ['store.steampowered.com', 'steamcommunity.com'],
  origins: ['https://store.steampowered.com/*', 'https://steamcommunity.com/*'],
  homeUrl: 'https://store.steampowered.com/specials/',
  loginUrl: 'https://store.steampowered.com/login/',
  loginCheckUrl: page.loginCheckUrl,
  checkFreeGames,
  claimGame,
  detectLogin,
};
