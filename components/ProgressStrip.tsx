interface ProgressStripProps {
  current: number;
  total: number;
  /** Short store label for the current game, e.g. "Steam". */
  storeLabel?: string;
}

/** "Claiming 2 of 5 — Steam" with a gradient progress bar. */
export function ProgressStrip({ current, total, storeLabel }: ProgressStripProps) {
  const safeTotal = Math.max(total, 1);
  const shown = Math.min(Math.max(current, 1), safeTotal);
  const pct = Math.round((shown / safeTotal) * 100);
  return (
    <div className="cc-progress cc-fade" role="status" aria-live="polite">
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
        <span className="truncate font-semibold text-white/90">
          Claiming {shown} of {safeTotal}
          {storeLabel ? ` — ${storeLabel}` : ''}
        </span>
        <span className="cc-kbd text-white/55">{pct}%</span>
      </div>
      <div className="cc-progress-track">
        <div className="cc-progress-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
