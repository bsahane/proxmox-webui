import { useSyncExternalStore } from 'react';

/** Looks the whole app can wear. Tokens live in styles/index.css under html[data-theme]. */
export const THEMES = [
  { id: 'skynet', name: 'SkyNet', note: 'Dark, electric, rounded', swatch: ['oklch(0.155 0.028 272)', 'oklch(0.82 0.14 205)', 'oklch(0.76 0.18 345)'] },
  { id: 'aesthetic', name: 'Aesthetic', note: 'Soft light pastels', swatch: ['oklch(0.975 0.012 320)', 'oklch(0.54 0.2 292)', 'oklch(0.82 0.12 345)'] },
  { id: 'classic', name: 'Classic', note: 'The original lab look', swatch: ['oklch(0.972 0.004 250)', 'oklch(0.47 0.15 256)', 'oklch(0.17 0.012 255)'] },
] as const;

export type ThemeId = (typeof THEMES)[number]['id'];

// Keep in sync with the pre-paint script in index.html.
const KEY = 'examlab-theme';
export const DEFAULT_THEME: ThemeId = 'skynet';
const isTheme = (v: unknown): v is ThemeId => THEMES.some((t) => t.id === v);

const listeners = new Set<() => void>();

function current(): ThemeId {
  const v = document.documentElement.dataset.theme;
  return isTheme(v) ? v : DEFAULT_THEME;
}

export function setTheme(id: ThemeId): void {
  document.documentElement.dataset.theme = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* private mode: the choice lasts for this tab only */
  }
  listeners.forEach((l) => l());
}

export function useTheme(): ThemeId {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    current,
    () => DEFAULT_THEME,
  );
}
