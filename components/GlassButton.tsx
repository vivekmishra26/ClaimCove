import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

interface GlassButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: 'sm' | 'md';
  /** Shown as a native tooltip. Recommended when the button is disabled. */
  tooltip?: string;
  fullWidth?: boolean;
  children: ReactNode;
}

/**
 * Button hierarchy:
 *  - primary   : gradient fill + glass border + glow on hover (Claim Now)
 *  - secondary : transparent glass fill, 1px glass border, no glow (Check Now)
 *  - ghost     : text-like button for secondary actions
 *  - danger    : red-tinted glass for destructive actions
 */
export function GlassButton({
  variant = 'secondary',
  size = 'md',
  tooltip,
  fullWidth = false,
  disabled,
  className = '',
  children,
  type = 'button',
  ...rest
}: GlassButtonProps) {
  const button = (
    <button
      type={type}
      disabled={disabled}
      className={`cc-btn cc-btn-${variant} cc-btn-${size} ${fullWidth ? 'w-full' : ''} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
  if (tooltip) {
    // Disabled buttons do not fire hover events in every browser, so the
    // tooltip lives on a wrapper that can still show it.
    return (
      <span className={`inline-flex ${fullWidth ? 'w-full' : ''}`} title={tooltip}>
        {button}
      </span>
    );
  }
  return button;
}
