import { useCallback, useEffect, useMemo, useState } from 'react';
import browser from 'webextension-polyfill';
import { Aurora } from '../../components/Aurora';
import { GlassButton } from '../../components/GlassButton';
import { GlassCard } from '../../components/GlassCard';
import { GlassModal } from '../../components/GlassModal';
import { StatusPill } from '../../components/StatusPill';
import { StoreBadge } from '../../components/StoreBadge';
import { Toggle } from '../../components/Toggle';
import { openTab, sendRequest, useExtensionStore } from '../../lib/client-store';
import { hasStorePermission, requestStorePermission } from '../../lib/permissions';
import { describeSchedule } from '../../lib/scheduler';
import {
  SCHEDULE_MODE_LABELS,
  SCHEDULE_MODES,
  enabledStores,
  normalizeSettings,
} from '../../lib/state';
import { STORES } from '../../lib/stores';
import { STORE_ORDER, type ScheduleMode, type Settings, type StoreId } from '../../lib/types';

type PermMap = Record<StoreId, boolean>;
type Notice = { tone: 'ok' | 'warn' | 'info'; text: string };
type ModalKind = null | 'export' | 'import';

const ALL_FALSE: PermMap = { epic: false, steam: false, gog: false, indiegala: false, prime: false };

export default function App() {
  const init = useExtensionStore((s) => s.init);
  const settings = useExtensionStore((s) => s.settings);
  const runState = useExtensionStore((s) => s.runState);
  const loginCache = useExtensionStore((s) => s.loginCache);
  const scan = useExtensionStore((s) => s.scan);

  const [perms, setPerms] = useState<PermMap>(ALL_FALSE);
  const [permsLoaded, setPermsLoaded] = useState(false);
  const [pendingStore, setPendingStore] = useState<StoreId | null>(null);
  const [testingStore, setTestingStore] = useState<StoreId | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [modal, setModal] = useState<ModalKind>(null);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const [copyNote, setCopyNote] = useState('');

  const refreshPermissions = useCallback(async () => {
    const entries = await Promise.all(
      STORE_ORDER.map(async (storeId) => [storeId, await hasStorePermission(storeId)] as const),
    );
    const next = { ...ALL_FALSE };
    for (const [storeId, granted] of entries) next[storeId] = granted;
    setPerms(next);
    setPermsLoaded(true);
    return next;
  }, []);

  useEffect(() => {
    void init();
    void refreshPermissions();
    const onFocus = () => void refreshPermissions();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [init, refreshPermissions]);

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    const result = await sendRequest({ type: 'UPDATE_SETTINGS', settings: patch });
    if (!result.ok) setNotice({ tone: 'warn', text: result.error ?? 'Could not save settings.' });
    return result;
  }, []);

  const testConnection = useCallback(
    async (storeId: StoreId) => {
      setTestingStore(storeId);
      setNotice(null);
      const result = await sendRequest({ type: 'TEST_CONNECTION', storeId });
      setTestingStore(null);
      if (!result.ok && result.error) setNotice({ tone: 'warn', text: result.error });
    },
    [],
  );

  const onToggleStore = async (storeId: StoreId, next: boolean) => {
    if (pendingStore) return;
    const store = STORES[storeId];
    setPendingStore(storeId);
    setNotice(null);
    try {
      if (next) {
        // Must be requested from this click (user gesture). One store at a time.
        const granted = await requestStorePermission(storeId);
        if (!granted) {
          await refreshPermissions();
          setNotice({
            tone: 'warn',
            text: `${store.label} access was not granted. The browser needs it to read free games and use your existing login there.`,
          });
          return;
        }
        const result = await updateSettings({ enabled: { ...settings.enabled, [storeId]: true } });
        await refreshPermissions();
        if (result.ok) {
          setNotice({
            tone: 'info',
            text: `${store.label} is on. Its free games will show after the next Check Now.`,
          });
          // Probe login right away so the card shows a real state.
          void testConnection(storeId);
        }
      } else {
        await updateSettings({ enabled: { ...settings.enabled, [storeId]: false } });
        await refreshPermissions();
        setNotice({
          tone: 'info',
          text: `${store.label} is off. Its access permission was released.`,
        });
      }
    } finally {
      setPendingStore(null);
    }
  };

  const onGrantAccess = async (storeId: StoreId) => {
    if (pendingStore) return;
    const store = STORES[storeId];
    setPendingStore(storeId);
    setNotice(null);
    try {
      const granted = await requestStorePermission(storeId);
      await refreshPermissions();
      if (granted) {
        void testConnection(storeId);
      } else {
        setNotice({
          tone: 'warn',
          text: `${store.label} access was not granted. ClaimCove cannot read or claim from this store without it.`,
        });
      }
    } finally {
      setPendingStore(null);
    }
  };

  const onScheduleMode = (mode: ScheduleMode) => {
    void updateSettings({ schedule: { ...settings.schedule, mode } });
  };

  const onDailyTime = (value: string) => {
    const [hh, mm] = value.split(':').map((part) => Number.parseInt(part, 10));
    const hour = Number.isFinite(hh) ? Math.min(23, Math.max(0, hh)) : settings.schedule.hour;
    const minute = Number.isFinite(mm) ? Math.min(59, Math.max(0, mm)) : settings.schedule.minute;
    void updateSettings({ schedule: { mode: 'daily', hour, minute } });
  };

  const exportJson = useMemo(() => JSON.stringify(settings, null, 2), [settings]);

  const copyExport = async () => {
    try {
      await navigator.clipboard.writeText(exportJson);
      setCopyNote('Copied');
    } catch {
      setCopyNote('Copy failed — select the text');
    }
  };

  const openModal = (kind: ModalKind) => {
    setCopyNote('');
    setImportError('');
    if (kind === 'import') setImportText(exportJson);
    setModal(kind);
  };

  const applyImport = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText);
    } catch {
      setImportError('That is not valid JSON. Paste the full settings file.');
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setImportError('Settings must be a JSON object.');
      return;
    }
    const next = normalizeSettings(parsed);
    const result = await updateSettings(next);
    if (!result.ok) {
      setImportError(result.error ?? 'Could not save settings.');
      return;
    }
    await refreshPermissions();
    setModal(null);
    setImportText('');
    setImportError('');
    setNotice({ tone: 'ok', text: 'Settings imported. Grant access below for any enabled store that needs it.' });
  };

  const enabled = enabledStores(settings);
  const missingAccess = enabled.filter((id) => !perms[id]);
  const dailyValue = `${String(settings.schedule.hour).padStart(2, '0')}:${String(settings.schedule.minute).padStart(2, '0')}`;

  return (
    <div className="cc-root cc-bg cc-page">
      <Aurora />
      <div className="cc-layer cc-shell">
        {/* Header */}
        <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl"
                style={{
                  background: 'linear-gradient(135deg, #7C5CFF, #4CC9F0)',
                  boxShadow: '0 6px 18px rgba(124,92,255,0.4), inset 0 1px 0 rgba(255,255,255,0.35)',
                }}
                aria-hidden="true"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path d="M5 12.5l4.2 4.2L19 7" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <h1 className="text-2xl font-semibold tracking-tight text-white/95">ClaimCove Settings</h1>
            </div>
            <p className="mt-2 max-w-xl text-[13px] leading-5 text-white/55">
              Pick the stores to watch. ClaimCove uses the sessions you already have in this browser, and
              never sends data to a server.
            </p>
          </div>
          <span className="cc-pill cc-pill-green" title="All scanning and claiming happens in this browser">
            <span className="cc-dot" aria-hidden="true" />
            No data leaves your browser
          </span>
        </header>

        {notice ? (
          <div
            className={`cc-banner cc-fade mb-4 ${
              notice.tone === 'warn' ? 'cc-banner-error' : 'cc-banner-info'
            }`}
            role="status"
          >
            <span className="min-w-0 break-words">{notice.text}</span>
            <button type="button" className="cc-link shrink-0 text-[11px]" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </div>
        ) : null}

        <div className="flex flex-col gap-5">
          {/* ------------------------------ Stores ------------------------------ */}
          <GlassCard noise className="cc-panel">
            <PanelHeading
              title="Stores"
              subtitle="Turning a store on asks your browser for access to that store only. Turning it off releases that access."
            />
            <div className="mt-2">
              {STORE_ORDER.map((storeId) => {
                const store = STORES[storeId];
                const isEnabled = settings.enabled[storeId];
                const isPermitted = perms[storeId];
                const loginStatus = runState.login[storeId] ?? 'unknown';
                const freeCount = isEnabled
                  ? (scan.games[storeId] ?? []).filter((g) => g.claimable).length
                  : 0;
                const pending = pendingStore === storeId;
                const testing = testingStore === storeId;
                return (
                  <div key={storeId} className="cc-row flex flex-wrap items-start gap-3 sm:flex-nowrap">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <StoreBadge storeId={storeId} />
                        <StatusPill
                          status={loginStatus}
                          reason={loginCache[storeId]?.reason}
                          onLogin={loginStatus === 'signed_out' ? () => openTab(store.loginUrl) : undefined}
                        />
                        {isEnabled && freeCount > 0 ? (
                          <span className="cc-pill cc-pill-cyan">{freeCount} free</span>
                        ) : null}
                      </div>
                      <p className="mt-1.5 text-[11px] leading-4 text-white/45">
                        {isEnabled
                          ? isPermitted
                            ? 'Host access: granted'
                            : 'Host access: not granted — ClaimCove cannot read this store yet.'
                          : 'Off. No access is requested.'}
                        {storeId === 'gog' || storeId === 'indiegala' || storeId === 'prime'
                          ? ' · Scanning and claiming for this store are not implemented yet.'
                          : ''}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                        {isEnabled && isPermitted ? (
                          <GlassButton
                            variant="secondary"
                            size="sm"
                            disabled={testing || pending || runState.status === 'claiming' || runState.status === 'checking'}
                            onClick={() => void testConnection(storeId)}
                          >
                            {testing ? 'Testing…' : 'Test connection'}
                          </GlassButton>
                        ) : null}
                        {isEnabled && !isPermitted && permsLoaded ? (
                          <GlassButton
                            variant="secondary"
                            size="sm"
                            disabled={pending}
                            onClick={() => void onGrantAccess(storeId)}
                          >
                            Grant access
                          </GlassButton>
                        ) : null}
                        {loginStatus === 'signed_out' ? (
                          <button type="button" className="cc-link text-[11px]" onClick={() => openTab(store.loginUrl)}>
                            Log in to {store.shortLabel}
                          </button>
                        ) : null}
                        {isEnabled && isPermitted ? (
                          <button
                            type="button"
                            className="cc-link text-[11px]"
                            onClick={() => openTab(store.homeUrl)}
                          >
                            Open store
                          </button>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 pt-1">
                      <span className="text-[11px] text-white/45">{isEnabled ? 'On' : 'Off'}</span>
                      <Toggle
                        label={`Enable ${store.label}`}
                        checked={isEnabled}
                        disabled={pending || !permsLoaded}
                        onChange={(value) => void onToggleStore(storeId, value)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            {missingAccess.length > 0 ? (
              <div className="cc-banner cc-banner-info mt-2">
                <span>
                  {missingAccess.map((id) => STORES[id].shortLabel).join(', ')}{' '}
                  {missingAccess.length === 1 ? 'is' : 'are'} on but {missingAccess.length === 1 ? 'needs' : 'need'} host
                  access. Use “Grant access” to allow it.
                </span>
              </div>
            ) : null}
          </GlassCard>

          {/* ----------------------------- Schedule ----------------------------- */}
          <GlassCard noise className="cc-panel">
            <PanelHeading
              title="Schedule"
              subtitle="Scheduled runs only scan for free games. They never claim games for you."
            />
            <div className="mt-3 flex flex-col gap-2" role="radiogroup" aria-label="Scan schedule">
              {SCHEDULE_MODES.map((mode) => {
                const active = settings.schedule.mode === mode;
                return (
                  <label key={mode} className={`cc-radio-row glass-card noise ${active ? 'cc-radio-row-active' : ''}`}>
                    <input
                      type="radio"
                      name="claimcove-schedule"
                      className="sr-only"
                      checked={active}
                      onChange={() => onScheduleMode(mode)}
                    />
                    <span className={`cc-radio-dot ${active ? 'cc-radio-dot-active' : ''}`} aria-hidden="true" />
                    <span className="flex-1 text-[13px] font-medium text-white/90">
                      {SCHEDULE_MODE_LABELS[mode]}
                    </span>
                    {mode === 'daily' ? (
                      <input
                        type="time"
                        className="cc-input cc-time cc-kbd"
                        aria-label="Daily scan time"
                        value={dailyValue}
                        onChange={(event) => onDailyTime(event.target.value)}
                        onClick={(event) => event.stopPropagation()}
                      />
                    ) : null}
                  </label>
                );
              })}
            </div>
            <p className="mt-3 text-[11px] leading-4 text-white/45">
              Current schedule: <span className="text-white/70">{describeSchedule(settings.schedule)}</span>
            </p>
          </GlassCard>

          {/* ----------------------------- Advanced ----------------------------- */}
          <GlassCard noise className="cc-panel">
            <PanelHeading
              title="Advanced"
              subtitle="Defaults for how games are picked, the Steam review filter, and settings backup."
            />

            <div className="mt-2">
              <div className="cc-row flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-white/90">List-only mode by default</p>
                  <p className="mt-1 text-[11px] leading-4 text-white/50">
                    When on, new scans pre-select nothing: you tick each game in the popup. Per-store switches in
                    the popup override this default.
                  </p>
                </div>
                <div className="pt-0.5">
                  <Toggle
                    label="List-only mode by default"
                    checked={settings.listOnlyDefault}
                    onChange={(value) => void updateSettings({ listOnlyDefault: value })}
                  />
                </div>
              </div>

              <div className="cc-row">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-white/90">Steam minimum review score</p>
                    <p className="mt-1 text-[11px] leading-4 text-white/50">
                      Free Steam games below this percentage of positive reviews stay listed but are not
                      claimable. 0 turns the filter off.
                    </p>
                  </div>
                  <span className="cc-pill cc-pill-grey cc-kbd shrink-0">
                    {settings.steamMinReviewScore === 0 ? 'Off' : `${settings.steamMinReviewScore}%`}
                  </span>
                </div>
                <input
                  type="range"
                  className="cc-range mt-3"
                  min={0}
                  max={100}
                  step={5}
                  value={settings.steamMinReviewScore}
                  aria-label="Steam minimum review score percentage"
                  onChange={(event) =>
                    void updateSettings({ steamMinReviewScore: Number(event.target.value) })
                  }
                />
                <div className="mt-1 flex justify-between text-[10px] text-white/35">
                  <span>0 · Off</span>
                  <span>50 · Mixed</span>
                  <span>80 · Positive</span>
                  <span>100</span>
                </div>
              </div>

              <div className="cc-row flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-white/90">Export or import settings</p>
                  <p className="mt-1 text-[11px] leading-4 text-white/50">
                    A settings file holds preferences only. It has no passwords, cookies or tokens.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <GlassButton variant="secondary" size="sm" onClick={() => openModal('export')}>
                    Export settings
                  </GlassButton>
                  <GlassButton variant="secondary" size="sm" onClick={() => openModal('import')}>
                    Import settings
                  </GlassButton>
                </div>
              </div>
            </div>

            <p className="mt-2 text-[11px] leading-4 text-white/40">
              No accounts, no sync, no analytics. Everything ClaimCove knows is in this browser&apos;s local
              storage.
            </p>
          </GlassCard>
        </div>

        <footer className="mt-8 flex items-center justify-between">
          <span className="text-[11px] text-white/40">ClaimCove · settings are stored only in this browser</span>
          <span className="cc-version cc-kbd">v{browser.runtime.getManifest().version}</span>
        </footer>
      </div>

      {/* Modals */}
      <GlassModal
        open={modal === 'export'}
        title="Export settings"
        onClose={() => setModal(null)}
        footer={
          <>
            <GlassButton variant="ghost" size="sm" onClick={() => setModal(null)}>
              Close
            </GlassButton>
            <GlassButton variant="primary" size="sm" onClick={() => void copyExport()}>
              {copyNote || 'Copy JSON'}
            </GlassButton>
          </>
        }
      >
        <p className="mb-2 text-[12px] leading-4 text-white/55">
          Copy this JSON or save it as a file. It contains preferences only.
        </p>
        <pre className="cc-code cc-scroll" aria-label="Exported settings JSON">
          {exportJson}
        </pre>
      </GlassModal>

      <GlassModal
        open={modal === 'import'}
        title="Import settings"
        onClose={() => setModal(null)}
        footer={
          <>
            <GlassButton variant="ghost" size="sm" onClick={() => setModal(null)}>
              Cancel
            </GlassButton>
            <GlassButton variant="primary" size="sm" onClick={() => void applyImport()}>
              Apply settings
            </GlassButton>
          </>
        }
      >
        <p className="mb-2 text-[12px] leading-4 text-white/55">
          Paste a settings JSON file. Unknown fields are ignored and values are checked before they are
          saved.
        </p>
        <textarea
          className="cc-input cc-scroll h-56 resize-none font-mono text-[11.5px] leading-5"
          value={importText}
          spellCheck={false}
          onChange={(event) => {
            setImportText(event.target.value);
            setImportError('');
          }}
          aria-label="Settings JSON"
        />
        {importError ? (
          <p className="mt-2 text-[11px] font-medium text-red-300" role="alert">
            {importError}
          </p>
        ) : null}
      </GlassModal>
    </div>
  );
}

function PanelHeading({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div>
      <h2 className="text-[15px] font-semibold tracking-tight text-white/95">{title}</h2>
      <p className="mt-1 text-[12px] leading-4 text-white/50">{subtitle}</p>
    </div>
  );
}
