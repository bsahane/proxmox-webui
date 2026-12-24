/** @type {import('tailwindcss').Config} */
// `bg-ok` stays a plain variable; `bg-ok/40` needs color-mix, because Tailwind can't put an alpha into var().
const v =
  (name) =>
  ({ opacityValue: a } = {}) =>
    a === undefined || String(a).startsWith('var(') ? `var(--${name})` : `color-mix(in oklab, var(--${name}) ${a * 100}%, transparent)`;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: Object.fromEntries(
        [
          'canvas', 'surface', 'surface-2', 'line', 'field-line', 'ink', 'ink-2',
          'accent', 'accent-hover', 'accent-soft', 'accent-ink', 'on-accent',
          'ok', 'warn', 'warn-ink', 'warn-soft',
          'danger', 'danger-fill', 'danger-hover', 'danger-soft', 'on-danger', 'idle',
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
        'slide-in': { from: { transform: 'translateX(calc(100% + 5rem))' } },
        rise: { from: { opacity: '0', transform: 'translate(-50%, calc(-50% + 8px)) scale(0.97)' } },
        pop: { from: { opacity: '0', transform: 'scale(0.96)' } },
        'toast-in': { from: { opacity: '0', transform: 'translateY(8px) scale(0.97)' } },
        'digit-up': { from: { opacity: '0', transform: 'translateY(55%)' } },
        'digit-down': { from: { opacity: '0', transform: 'translateY(-55%)' } },
        'check-pop': { '0%': { opacity: '0', transform: 'scale(0.65)' }, '100%': { opacity: '1', transform: 'scale(1)' } },
      },
      animation: {
        fade: 'fade 150ms cubic-bezier(0.16, 1, 0.3, 1)',
        'slide-in': 'slide-in 240ms cubic-bezier(0.16, 1, 0.3, 1)',
        rise: 'rise 200ms cubic-bezier(0.16, 1, 0.3, 1)',
        pop: 'pop 160ms cubic-bezier(0.16, 1, 0.3, 1)',
        'toast-in': 'toast-in 200ms cubic-bezier(0.16, 1, 0.3, 1)',
        'digit-up': 'digit-up 160ms cubic-bezier(0.16, 1, 0.3, 1)',
        'digit-down': 'digit-down 160ms cubic-bezier(0.16, 1, 0.3, 1)',
        'check-pop': 'check-pop 180ms cubic-bezier(0.16, 1, 0.3, 1)',
      },
      boxShadow: {
        panel: 'var(--shadow-panel)',
        pop: 'var(--shadow-pop)',
      },
    },
  },
  plugins: [],
};
