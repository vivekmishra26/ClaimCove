import { useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import browser from 'webextension-polyfill';
// The card CSS is compiled to a string and injected into the shadow root.
// This avoids a separate CSS file that the page would have to be allowed to
// fetch (web_accessible_resources), which matters on Chrome MV3.
import cardCss from './style.css?inline';
import { defaultSettings, effectiveListOnly, emptyScan, initialRunState } from '../../lib/state';
import { getRunState, getScan, getSettings, subscribeStorage } from '../../lib/storage';
import { STORES } from '../../lib/stores';
import type { RunState, ScanResult, Settings, StoreId } from '../../lib/types';

/**
 * SURFACE 3 — IN-PAGE GLASS CARD (content script).
 *
 * Injected by the background only on enabled stores with host permission
 * (see lib/inject.ts). It reads the scan from storage and shows:
 *   "ClaimCove — 2 free games detected on this store"
 * with a "Check Now" button (read-only scan) and "Dismiss for this session".
 *
 * Rules kept here:
 *  - Floats bottom-right with a 24px margin; wrapper ignores pointer events so
 *    it never blocks the store's own UI.
 *  - Auto-hides while a checkout modal is open on the page.
 *  - In list-only mode it shows "Open ClaimCove to select games" instead of a
 *    claim button.
 */

/** Survives SPA navigations inside the page; resets on reload (this session). */
let dismissedForSession = false;

function storeForPage(): StoreId | null {
  const host = location.hostname.toLowerCase();
  for (const storeId of Object.keys(STORES) as StoreId[]) {
    if (STORES[storeId].hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) {
      return storeId;
    }
  }
  return null;
}

/** True when a checkout / purchase modal is visible on the page. */
function isCheckoutOpen(): boolean {
  const visible = (el: Element) => {
    const rect = el.getClientRects();
    if (rect.length === 0) return false;
    const style = window.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') return false;
    return rect[0].width > 40 && rect[0].height > 40;
  };

  // Store-specific checkout containers.
  const directSelectors = [
    '#webPurchaseContainer iframe',
    '#webPurchaseContainer',
    '[data-testid="purchase-modal"]',
    '[data-testid="checkout-modal"]',
    '[data-testid="offer-purchase-modal"]',
    '#purchase_modal',
    '#modal_dialog_container .newmodal',
    '.newmodal',
  ];
  for (const selector of directSelectors) {
    if (Array.from(document.querySelectorAll(selector)).some(visible)) return true;
  }

  // Generic dialogs only count when they look like a checkout.
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"], dialog[open], .ui-modal'));
  for (const dialog of dialogs) {
    if (!visible(dialog)) continue;
    const text = (dialog.textContent || '').toLowerCase();
    if (/place order|add to account|complete purchase|proceed to checkout|pay now|confirm purchase/.test(text)) {
      return true;
    }
  }
  return false;
}

async function sendToBackground(message: Record<string, unknown>): Promise<void> {
  try {
    await browser.runtime.sendMessage(message);
  } catch {
    // Background may be restarting; the next storage change will update the card.
  }
}

interface Snapshot {
  scan: ScanResult;
  settings: Settings;
  runState: RunState;
}

function CardApp({ storeId }: { storeId: StoreId }) {
  const store = STORES[storeId];
  const [snap, setSnap] = useState<Snapshot>({
    scan: emptyScan(),
    settings: defaultSettings(),
    runState: initialRunState(),
  });
  const [dismissed, setDismissed] = useState(dismissedForSession);
  const [checkoutOpen, setCheckoutOpen] = useState(false);

  // Read storage and follow changes (scan, settings, run state).
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const [scan, settings, runState] = await Promise.all([getScan(), getSettings(), getRunState()]);
        if (alive) setSnap({ scan, settings, runState });
      } catch {
        // Storage may be briefly unavailable; keep the last snapshot.
      }
    };
    void load();
    const unsubscribe = subscribeStorage(() => {
      void load();
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  // Auto-hide while a checkout modal is open.
  useEffect(() => {
    const check = () => setCheckoutOpen(isCheckoutOpen());
    check();
    let scheduled = false;
    const observer = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      window.requestAnimationFrame(() => {
        scheduled = false;
        check();
      });
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'open', 'aria-modal'],
    });
    window.addEventListener('popstate', check);
    return () => {
      observer.disconnect();
      window.removeEventListener('popstate', check);
    };
  }, []);

  if (dismissed || checkoutOpen) return null;

  const enabled = snap.settings.enabled[storeId];
  const games = (snap.scan.games[storeId] ?? []).filter((game) => game.claimable);
  if (!enabled || games.length === 0) return null;

  const count = games.length;
  const listOnly = effectiveListOnly(snap.settings, storeId);
  const checking = snap.runState.status === 'checking';
  const claiming = snap.runState.status === 'claiming';
  const titles = games.slice(0, 2).map((game) => game.title);
  const titleLine =
    `${titles.join(' · ')}${count > 2 ? ` · +${count - 2} more` : ''}`;

  const dismiss = () => {
    dismissedForSession = true;
    setDismissed(true);
  };

  return (
    <div className="cc-card-wrap">
      <section className="cc-card cc-root" aria-label="ClaimCove">
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 26,
              height: 26,
              flex: 'none',
              borderRadius: 8,
              background: 'linear-gradient(135deg, #7C5CFF, #4CC9F0)',
              boxShadow: '0 4px 12px rgba(124,92,255,0.4), inset 0 1px 0 rgba(255,255,255,0.35)',
            }}
            aria-hidden="true"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
              <path d="M5 12.5l4.2 4.2L19 7" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <div style={{ minWidth: 0, flex: 1 }}>
            <p className="cc-card-title">
              ClaimCove — {count} free {count === 1 ? 'game' : 'games'} detected on this store
            </p>
            <p className="cc-card-sub" title={titleLine}>
              {titleLine}
            </p>
          </div>
          <button type="button" className="cc-card-close" aria-label="Hide ClaimCove card" onClick={dismiss}>
            <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="cc-card-actions">
          {listOnly ? (
            <span className="cc-card-hint">Open ClaimCove to select games</span>
          ) : (
            <button
              type="button"
              className="cc-btn cc-btn-primary cc-btn-sm"
              disabled={checking || claiming}
              onClick={() => void sendToBackground({ type: 'CHECK_NOW' })}
            >
              {checking ? 'Checking…' : 'Check Now'}
            </button>
          )}
          <button type="button" className="cc-card-dismiss" onClick={dismiss}>
            Dismiss for this session
          </button>
        </div>
      </section>
    </div>
  );
}

export default defineContentScript({
  // Runtime registration only: this script is NOT in the manifest, so the
  // install asks for zero host permissions. The background injects it into
  // enabled store tabs after the user grants that store's access.
  registration: 'runtime',
  matches: [],

  async main(ctx) {
    // Guard against double injection (background injects on every page load).
    const flag = globalThis as unknown as { __claimcoveCardLoaded?: boolean };
    if (flag.__claimcoveCardLoaded) return;
    flag.__claimcoveCardLoaded = true;

    const storeId = storeForPage();
    if (!storeId) return;

    const ui = await createShadowRootUi(ctx, {
      name: 'claimcove-card',
      position: 'inline',
      anchor: 'body',
      append: 'last',
      css: cardCss,
      onMount(container) {
        const app = document.createElement('div');
        container.append(app);
        const root = createRoot(app);
        root.render(<CardApp storeId={storeId} />);
        return root;
      },
      onRemove(root: Root | null | undefined) {
        root?.unmount();
      },
    });
    ui.mount();
  },
});
