import type { HTMLAttributes, ReactNode } from 'react';

interface GlassCardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  /** Adds the SVG noise overlay (2-3% opacity) to prevent banding. */
  noise?: boolean;
  className?: string;
}

/** Glass surface: rgba(255,255,255,0.08) + blur(24px) saturate(160%) + 16px radius. */
export function GlassCard({ children, noise = false, className = '', style, ...rest }: GlassCardProps) {
  return (
    <div className={`glass-card ${noise ? 'noise' : ''} ${className}`} style={style} {...rest}>
      {children}
    </div>
  );
}
