import { useCallback, useEffect, useState } from 'react';
import browser from 'webextension-polyfill';
import { Aurora } from '../../components/Aurora';
import { GlassButton } from '../../components/GlassButton';
import { GlassCard } from '../../components/GlassCard';
import { ProgressStrip } from '../../components/ProgressStrip';
import { StatusPill } from '../../components/StatusPill';
import { StoreBadge } from '../../components/StoreBadge';
import { Toggle } from '../../components/Toggle';
import { openTab, sendRequest, useExtensionStore } from '../../lib/client-store';
import {
  displayReason,
  deriveCheckButton,
  deriveClaimButton,
  effectiveListOnly,
  enabledStores,
  formatClaimSummary,
  relativeTime,
  selectedClaimableGames,
  summarizeLogin,
} from '../../lib/state';
import { STORES } from '../../lib/stores';
import type { Game, LoginStatus, StoreId } from '../../lib/types';

const VERSION = (() => {
  try {
    return browser.runtime.getManifest().version;
  } catch {
    return '1.0.0';
  }
})();

export default function App() {
  const ready = useExtensionStore((s) => s.ready);
  const runState = useExtensionStore((s) => s.runState);
  const settings = useExtensionStore((s) => s.settings);
  const scan = useExtensionStore((s) => s.scan);
  const selection = useExtensionStore((s) => s.selection);
  const loginCache = useExtensionStore((s) => s.loginCache);
  const init = useExtensionStore((s) => s.init);

  const [now, setNow] = useState(() => Date.now());
  const [toastDismissedRun, setToastDismissedRun] = useState<number | null>(null);

  // Read state, subscribe to storage, and let the background refresh stale login status.
  useEffect(() => {
    void init();
    void sendRequest({ type: 'POPUP_OPENED' });
    const tick = window.setInterval(() => setNow(Date.now()), 20_000);
    const onFocus = () => {
      setNow(Date.now());
      void sendRequest({ type: 'POPUP_OPENED' });
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener('focus', onFocus);
    };
  }, [init]);

  const checking = runState.status === 'checking';
  const claiming = runState.status === 'claiming';
  const busy = checking || claiming;
  const enabled = enabledStores(settings);
  const checkButton = deriveCheckButton(runState, settings);
  const claimButton = deriveClaimButton(runState, scan, settings, selection);
  const selectedGames = selectedClaimableGames(scan, settings, selection);
  const selectedTotal = selectedGames.length;
  const lastChecked = runState.lastCheckedAt ?? (scan.scannedAt || undefined);

  const showToast =
    runState.status === 'done' &&
    runState.doneKind === 'claim' &&
    !!runState.claimSummary &&
    toastDismissedRun !== (runState.lastClaimRunAt ?? 0);

  const dismissToast = useCallback(() => {
    setToastDismissedRun(runState.lastClaimRunAt ?? 0);
    void sendRequest({ type: 'ACK_DONE' });
  }, [runState.lastClaimRunAt]);

  useEffect(() => {
    if (!showToast) return;
    const timer = window.setTimeout(dismissToast, 8000);
    return () => window.clearTimeout(timer);
  }, [showToast, dismissToast]);

  const onCheckNow = () => {
    void sendRequest({ type: 'CHECK_NOW' });
  };
  const onClaimNow = () => {
    void sendRequest({ type: 'CLAIM_NOW' });
  };

  const setListOnly = async (storeId: StoreId, value: boolean) => {
    if (busy) return;
    const currentSettings = useExtensionStore.getState().settings;
    await sendRequest({
      type: 'UPDATE_SETTINGS',
      settings: { listOnly: { ...currentSettings.listOnly, [storeId]: value } },
    });
    const currentScan = useExtensionStore.getState().scan;
    const currentSelection = useExtensionStore.getState().selection[storeId] ?? [];
    const claimable = (currentScan.games[storeId] ?? []).filter((g) => g.claimable);
    if (value) {
      // List-only: deselect everything. The user picks games explicitly.
      for (const gameId of currentSelection) {
        await sendRequest({ type: 'SELECT_GAME', storeId, gameId, selected: false });
      }
    } else {
      // Default mode: all claimable games are pre-selected.
      for (const game of claimable) {
        await sendRequest({ type: 'SELECT_GAME', storeId, gameId: game.id, selected: true });
      }
    }
  };

  const subtitle = (() => {
    if (checking) return 'Checking stores for free games…';
    if (claiming) return 'Claiming selected games, one at a time…';
    if (!lastChecked) return 'Not checked yet · run Check Now to scan.';
    const gamesText =
      selectedTotal === 0
        ? 'no games waiting'
        : `${selectedTotal} ${selectedTotal === 1 ? 'game' : 'games'} waiting`;
    return `Last checked ${relativeTime(lastChecked, now)} · ${gamesText}.`;
  })();

  const readyCount = enabled.filter((id) => runState.login[id] === 'signed_in').length;
  const needsLoginCount = enabled.filter((id) => {
    const status = runState.login[id];
    return status === 'signed_out' || status === 'error';
  }).length;
  const headerTone =
    enabled.length === 0
      ? 'cc-pill-grey'
      : needsLoginCount > 0
        ? 'cc-pill-amber'
        : readyCount > 0
          ? 'cc-pill-green'
          : 'cc-pill-grey';

  const grouped = enabled
    .map((storeId) => ({ storeId, games: scan.games[storeId] ?? [] }))
    .filter((group) => group.games.length > 0);
  const totalListed = grouped.reduce((sum, group) => sum + group.games.length, 0);

  return (
    <div className="cc-root cc-bg cc-popup cc-popup-edge">
      <Aurora />
      <div className="cc-layer flex h-full min-h-0 flex-col">
        {/* 1. Glass header */}
        <header className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
          <div className="flex min-w-0 items-center gap-2">
            <LogoGlyph />
            <span className="text-[15px] font-semibold tracking-tight text-white/95">ClaimCove</span>
          </div>
          {checking ? (
            <span className="cc-pill cc-pill-cyan" aria-live="polite">
              <Spinner />
              Checking…
            </span>
          ) : (
            <span className={`cc-pill ${headerTone}`} title="Login status of your enabled stores">
              {summarizeLogin(settings, runState)}
            </span>
          )}
        </header>

        {/* 2. Action row */}
        <section className="px-4 pt-1">
          <div className="grid grid-cols-2 gap-2.5">
            <GlassButton
              variant="secondary"
              disabled={checkButton.disabled}
              tooltip={checkButton.tooltip}
              onClick={onCheckNow}
              aria-label="Check Now — scan enabled stores for free games"
            >
              {checking ? (
                <>
                  <Spinner />
                  Checking…
                </>
              ) : (
                'Check Now'
              )}
            </GlassButton>
            <GlassButton
              variant="primary"
              disabled={claimButton.disabled}
              tooltip={claimButton.tooltip}
              onClick={onClaimNow}
              aria-label="Claim Now — claim selected free games"
            >
              {claiming ? (
                <>
                  <Spinner />
                  Claiming…
                </>
              ) : (
                'Claim Now'
              )}
            </GlassButton>
          </div>
          <p className="mt-2 text-[11px] leading-4 text-white/55" aria-live="polite">
            {subtitle}
          </p>

          {claiming && runState.progress && runState.progress.total > 0 ? (
            <div className="mt-2">
              <ProgressStrip
                current={runState.progress.current}
                total={runState.progress.total}
                storeLabel={runState.storeId ? STORES[runState.storeId].shortLabel : undefined}
              />
            </div>
          ) : null}

          {runState.status === 'error' ? (
            <div className="cc-banner cc-banner-error cc-fade mt-2.5" role="alert">
              <span className="min-w-0 break-words">{displayReason(runState.error) || 'The last run failed.'}</span>
              <button type="button" className="cc-link shrink-0 text-[11px] font-semibold" onClick={onCheckNow}>
                Retry Check
              </button>
            </div>
          ) : null}
        </section>

        {/* 3. Store grid */}
        <section className="px-4 pt-3">
          {enabled.length === 0 ? (
            <GlassCard noise className="p-4 text-center">
              <p className="text-[13px] font-semibold text-white/90">No stores enabled yet</p>
              <p className="mt-1 text-[11px] leading-4 text-white/55">
                Turn on a store in settings. ClaimCove asks for that store&apos;s access only when you enable it.
              </p>
              <GlassButton
                variant="primary"
                size="sm"
                className="mt-3"
                onClick={() => void browser.runtime.openOptionsPage()}
              >
                Open settings
              </GlassButton>
            </GlassCard>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {enabled.map((storeId) => {
                const store = STORES[storeId];
                const loginStatus: LoginStatus = runState.login[storeId] ?? 'unknown';
                const probeReason = loginCache[storeId]?.reason;
                const storeGames = scan.games[storeId] ?? [];
                const freeCount = storeGames.filter((g) => g.claimable).length;
                const scanError = scan.errors?.[storeId];
                return (
                  <GlassCard
                    key={storeId}
                    noise
                    className={`cc-store-card p-2.5 ${checking ? 'cc-scanning' : ''}`}
                    data-store={storeId}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <StoreBadge storeId={storeId} />
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <StatusPill
                        status={loginStatus}
                        reason={probeReason}
                        onLogin={() => openTab(store.loginUrl)}
                      />
                    </div>

                    {loginStatus === 'unknown' ? (
                      <p className="mt-1 text-[10px] leading-[14px] text-white/45">
                        Status unavailable — run Check Now.{' '}
                        <button type="button" className="cc-link text-[10px]" onClick={() => openTab(store.homeUrl)}>
                          Open store
                        </button>
                      </p>
                    ) : null}

                    <div className="mt-1.5 flex items-center justify-between gap-1.5">
                      <span
                        className={`min-w-0 truncate text-[11px] font-medium ${
                          freeCount > 0 ? 'text-white/85' : 'text-white/45'
                        }`}
                        title={scanError ? displayReason(scanError) : undefined}
                      >
                        {checking
                          ? 'Scanning…'
                          : scanError && freeCount === 0
                            ? 'Scan failed'
                            : freeCount > 0
                              ? `${freeCount} free ${freeCount === 1 ? 'game' : 'games'}`
                              : scan.scannedAt
                                ? 'No free games'
                                : 'Not scanned yet'}
                      </span>
                      <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[10px] text-white/55">
                        <span>List only</span>
                        <Toggle
                          size="sm"
                          label={`List only mode for ${store.label}`}
                          checked={effectiveListOnly(settings, storeId)}
                          disabled={busy}
                          onChange={(value) => void setListOnly(storeId, value)}
                        />
                      </label>
                    </div>
                  </GlassCard>
                );
              })}
            </div>
          )}
        </section>

        {/* 4. Game list (scrollable), grouped by store */}
        <section className="cc-popup-scroll cc-scroll px-4 pt-3">
          {enabled.length === 0 ? null : !scan.scannedAt ? (
            <EmptyNote text="Run Check Now to see free games from your enabled stores." />
          ) : totalListed === 0 ? (
            <EmptyNote text="No free games found in the last scan." />
          ) : (
            grouped.map(({ storeId, games }) => {
              const selected = new Set(selection[storeId] ?? []);
              return (
                <div key={storeId} className="mb-2.5">
                  <div className="mb-1 flex items-center justify-between px-1">
                    <StoreBadge storeId={storeId} size="sm" />
                    <span className="cc-kbd text-[10px] text-white/45">
                      {games.filter((g) => g.claimable).length} claimable · {games.length} listed
                    </span>
                  </div>
                  <GlassCard className="overflow-hidden" style={{ borderRadius: 12 }}>
                    {games.map((game) => (
                      <GameRow
                        key={game.id}
                        game={game}
                        checked={selected.has(game.id)}
                        disabled={busy || !game.claimable}
                        onToggle={(next) => {
                          void sendRequest({
                            type: 'SELECT_GAME',
                            storeId,
                            gameId: game.id,
                            selected: next,
                          });
                        }}
                        onOpen={() => openTab(game.url)}
                      />
                    ))}
                  </GlassCard>
                </div>
              );
            })
          )}
        </section>

        {/* 5. Footer */}
        <footer className="flex items-center justify-between border-t border-white/[0.07] px-4 py-2.5">
          <button
            type="button"
            className="cc-link text-[11px]"
            onClick={() => void browser.runtime.openOptionsPage()}
          >
            Open settings
          </button>
          <span className="cc-kbd text-[10px] text-white/40">v{VERSION}</span>
        </footer>
      </div>

      {showToast && runState.claimSummary ? (
        <button
          type="button"
          className="cc-toast cc-toast-position"
          title="Click to dismiss"
          onClick={dismissToast}
        >
          {formatClaimSummary(runState.claimSummary)}
        </button>
      ) : null}

      {!ready ? (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-[#0B1220]/40">
          <Spinner size={18} />
        </div>
      ) : null}
    </div>
  );
}

function GameRow({
  game,
  checked,
  disabled,
  onToggle,
  onOpen,
}: {
  game: Game;
  checked: boolean;
  disabled: boolean;
  onToggle: (next: boolean) => void;
  onOpen: () => void;
}) {
  return (
    <div className="cc-game-row flex items-center gap-2 px-2.5 py-2">
      <input
        type="checkbox"
        className="cc-check"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onToggle(event.target.checked)}
        aria-label={`Select ${game.title}`}
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12px] font-medium text-white/90" title={game.title}>
          {game.title}
        </p>
        <p className="truncate text-[10px] text-white/45" title={game.note}>
          {game.claimable ? game.note || 'Ready to claim' : game.note || 'Not claimable right now'}
        </p>
      </div>
      <StoreBadge storeId={game.store} size="sm" withLabel={false} />
      <button type="button" className="cc-btn cc-btn-ghost cc-btn-sm !h-6 !px-1.5" onClick={onOpen}>
        Open
      </button>
    </div>
  );
}

function EmptyNote({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 px-4 py-5 text-center">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="mb-2 text-white/30">
        <path
          d="M12 3l7 3v5c0 4.5-2.9 8-7 10-4.1-2-7-5.5-7-10V6l7-3z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
      <p className="text-[11px] leading-4 text-white/50">{text}</p>
    </div>
  );
}

function Spinner({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="cc-spin shrink-0"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function LogoGlyph() {
  return (
    <span
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px]"
      style={{
        background: 'linear-gradient(135deg, #7C5CFF, #4CC9F0)',
        boxShadow: '0 4px 14px rgba(124,92,255,0.4), inset 0 1px 0 rgba(255,255,255,0.35)',
      }}
      aria-hidden="true"
    >
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
        <path
          d="M5 12.5l4.2 4.2L19 7"
          stroke="#fff"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
