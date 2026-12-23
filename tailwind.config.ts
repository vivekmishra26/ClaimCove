import type { Config } from 'tailwindcss';

/**
 * ClaimCove design tokens. Values match assets/glass.css so Tailwind classes
 * and plain CSS share one source of truth.
 */
export default {
  content: [
    './entrypoints/**/*.{html,ts,tsx}',
    './components/**/*.{ts,tsx}',
    './lib/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        navy: '#0B1220',
        indigo: '#1B1F3B',
        brand: {
          violet: '#7C5CFF',
          cyan: '#4CC9F0',
        },
        glass: {
          DEFAULT: 'rgba(255,255,255,0.08)',
          strong: 'rgba(255,255,255,0.14)',
          border: 'rgba(255,255,255,0.12)',
          top: 'rgba(255,255,255,0.22)',
        },
        ink: {
          DEFAULT: 'rgba(255,255,255,0.92)',
          soft: 'rgba(255,255,255,0.55)',
        },
      },
      borderRadius: {
        card: '16px',
        btn: '12px',
        modal: '20px',
        cardSm: '14px',
      },
      boxShadow: {
        glass: '0 8px 32px rgba(0,0,0,0.35)',
        glow: '0 8px 28px rgba(124,92,255,0.35), 0 0 0 1px rgba(255,255,255,0.14)',
        'inner-glow': 'inset 0 1px 0 rgba(255,255,255,0.08)',
      },
      fontFamily: {
        sans: [
          'Inter',
          'ui-sans-serif',
          'system-ui',
          '-apple-system',
          'Segoe UI',
          'Roboto',
          'Helvetica Neue',
          'Arial',
          'sans-serif',
        ],
      },
      keyframes: {
        aurora: {
          '0%, 100%': { transform: 'translate3d(0, 0, 0) scale(1)' },
          '33%': { transform: 'translate3d(6%, -4%, 0) scale(1.08)' },
          '66%': { transform: 'translate3d(-5%, 5%, 0) scale(0.96)' },
        },
        'fade-scale': {
          from: { opacity: '0', transform: 'scale(0.96) translateY(4px)' },
          to: { opacity: '1', transform: 'scale(1) translateY(0)' },
        },
        'slide-up': {
          from: { opacity: '0', transform: 'translateY(10px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        spin: { to: { transform: 'rotate(360deg)' } },
      },
      animation: {
        aurora: 'aurora 18s ease-in-out infinite',
        'fade-scale': 'fade-scale 180ms ease-out',
        'slide-up': 'slide-up 220ms ease-out',
        shimmer: 'shimmer 1.6s linear infinite',
      },
    },
  },
  plugins: [],
} satisfies Config;
