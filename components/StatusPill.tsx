import { displayReason } from '../lib/state';
import type { LoginStatus } from '../lib/types';

interface StatusPillProps {
  status: LoginStatus;
  /** Probe reason, used as the tooltip for error/unknown states. */
  reason?: string;
  /** Called when the inline "Log in" link is clicked (signed_out only). */
  onLogin?: () => void;
  className?: string;
}

const TONE: Record<LoginStatus, string> = {
  signed_in: 'cc-pill-green',
  signed_out: 'cc-pill-amber',
  unknown: 'cc-pill-grey',
  error: 'cc-pill-red',
};

const LABEL: Record<LoginStatus, string> = {
  signed_in: 'Signed in',
  signed_out: 'Sign in needed',
  unknown: 'Unknown',
  error: 'Error',
};

function shorten(text: string, max = 30): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Login-state pills:
 *  signed_in  -> green-tinted glass, "Signed in"
 *  signed_out -> amber-tinted glass, "Sign in needed" + inline "Log in"
 *  unknown    -> neutral grey glass, "Unknown"
 *  error      -> red-tinted glass with a short message
 */
export function StatusPill({ status, reason, onLogin, className = '' }: StatusPillProps) {
  const clean = displayReason(reason);
  const title = clean || undefined;
  let label: string = LABEL[status];
  if (status === 'error' && clean) label = shorten(clean, 34);

  return (
    <span className={`cc-pill ${TONE[status]} ${className}`} title={title}>
      <span className="cc-dot" aria-hidden="true" />
      <span className="truncate">{label}</span>
      {status === 'signed_out' && onLogin ? (
        <button
          type="button"
          className="cc-pill-link"
          onClick={(event) => {
            event.stopPropagation();
            onLogin();
          }}
        >
          Log in
        </button>
      ) : null}
    </span>
  );
}
