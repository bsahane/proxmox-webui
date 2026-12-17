/** @type {import('tailwindcss').Config} */
const v = (name) => `var(--${name})`;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: Object.fromEntries(
        [
          'canvas', 'surface', 'surface-2', 'line', 'ink', 'ink-2',
          'accent', 'accent-hover', 'accent-soft', 'on-accent',
          'ok', 'warn', 'warn-ink', 'warn-soft', 'danger', 'danger-hover', 'danger-soft', 'idle',
          'night', 'night-2', 'night-3', 'night-line', 'night-ink', 'night-ink-2',
        ].map((n) => [n, v(n)]),
      ),
      fontFamily: {
        mono: ['"Red Hat Mono"', 'ui-monospace', 'monospace'],
      },
      keyframes: {
        fade: { from: { opacity: '0' } },
        rise: { from: { opacity: '0', transform: 'translate(-50%, calc(-50% + 6px))' } },
      },
      animation: {
        fade: 'fade 150ms cubic-bezier(0.16, 1, 0.3, 1)',
        rise: 'rise 200ms cubic-bezier(0.16, 1, 0.3, 1)',
      },
      boxShadow: {
        panel: '0 1px 2px oklch(0.2 0.02 255 / 0.06), 0 2px 8px oklch(0.2 0.02 255 / 0.04)',
        pop: '0 4px 12px oklch(0.2 0.02 255 / 0.12), 0 12px 32px oklch(0.2 0.02 255 / 0.12)',
      },
    },
  },
  plugins: [],
};
