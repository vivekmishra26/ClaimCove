import { STORES } from '../lib/stores';
import type { StoreId } from '../lib/types';

const INITIAL: Record<StoreId, string> = {
  epic: 'E',
  steam: 'S',
  gog: 'G',
  indiegala: 'I',
  prime: 'P',
};

interface StoreBadgeProps {
  storeId: StoreId;
  size?: 'sm' | 'md';
  withLabel?: boolean;
}

/** Store badge: brand-tinted glass tile with the store initial (+ short label). */
export function StoreBadge({ storeId, size = 'md', withLabel = true }: StoreBadgeProps) {
  const store = STORES[storeId];
  const tile = size === 'sm' ? 'h-5 w-5 text-[10px] rounded-md' : 'h-7 w-7 text-xs rounded-[9px]';
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span
        className={`inline-flex shrink-0 items-center justify-center font-bold text-white ${tile}`}
        style={{
          background: `linear-gradient(135deg, ${store.brand}, rgba(255,255,255,0.22))`,
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), 0 2px 8px rgba(0,0,0,0.25)',
          textShadow: '0 1px 2px rgba(0,0,0,0.35)',
        }}
        aria-hidden="true"
      >
        {INITIAL[storeId]}
      </span>
      {withLabel ? <span className="truncate text-[13px] font-medium text-white/90">{store.shortLabel}</span> : null}
    </span>
  );
}
