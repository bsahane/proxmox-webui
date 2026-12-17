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
          'night-accent', 'night-danger', 'night-danger-soft', 'night-danger-ink', 'scrim',
        ].map((n) => [n, v(n)]),
      ),
      fontFamily: {
        mono: ['"Red Hat Mono"', 'ui-monospace', 'monospace'],
        sans: ['"Red Hat Text"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['var(--font-display)', '"Red Hat Text"', 'ui-sans-serif', 'sans-serif'],
      },
      // Theme tokens (see styles/index.css): radii and shadows change with the theme.
      borderRadius: {
        md: 'var(--r-md)',
        lg: 'var(--r-lg)',
        control: 'var(--r-control)',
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
        panel: 'var(--shadow-panel)',
        pop: 'var(--shadow-pop)',
      },
    },
  },
  plugins: [],
};
