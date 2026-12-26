import { useEffect, useRef, useSyncExternalStore } from 'react';
import { APP_NAME } from '@/lib/utils';

/** `value` while open, then the last open value, so an overlay keeps its content through its exit animation. */
export function useWhileOpen<T>(open: boolean, value: T): T {
  const last = useRef(value);
  if (open) last.current = value;
  return last.current;
}

/** Names the browser tab while the page is open. Public pages pass the institute's name as `brand`. */
export function usePageTitle(title: string, brand: string = APP_NAME): void {
  useEffect(() => {
    document.title = `${title} · ${brand || APP_NAME}`;
    return () => {
      document.title = APP_NAME;
    };
  }, [title, brand]);
}

/* ── Toast store ────────────────────────────────────────────────────────── */

export type ToastTone = 'ok' | 'info' | 'warn' | 'danger';

export interface ToastItem {
  id: number;
  title: string;
  detail?: string;
  tone: ToastTone;
  durationMs: number;
}

let toastSeq = 1;
let toastItems: ToastItem[] = [];
let toastAnnouncement = '';
const toastListeners = new Set<() => void>();

function emitToast() {
  toastListeners.forEach((l) => l());
}

export function pushToast(input: { title: string; detail?: string; tone?: ToastTone; durationMs?: number }): number {
  const id = toastSeq++;
  const next: ToastItem = {
    id,
    title: input.title,
    detail: input.detail,
    tone: input.tone ?? 'ok',
    durationMs: input.durationMs ?? 2800,
  };
  toastItems = [...toastItems.slice(-3), next];
  toastAnnouncement = input.detail ? `${input.title}. ${input.detail}` : input.title;
  emitToast();
  return id;
}

export function dismissToast(id: number): void {
  const next = toastItems.filter((t) => t.id !== id);
  if (next.length !== toastItems.length) {
    toastItems = next;
    emitToast();
  }
}

function subscribeToasts(listener: () => void) {
  toastListeners.add(listener);
  return () => toastListeners.delete(listener);
}

const getToasts = () => toastItems;
const getToastAnnouncement = () => toastAnnouncement;

export function useToasts(): ToastItem[] {
  return useSyncExternalStore(subscribeToasts, getToasts, getToasts);
}

export function useToastAnnouncement(): string {
  return useSyncExternalStore(subscribeToasts, getToastAnnouncement, getToastAnnouncement);
}

/* ── Command palette store ──────────────────────────────────────────────── */

let paletteOpen = false;
const paletteListeners = new Set<() => void>();

export function setCommandPaletteOpen(next: boolean): void {
  if (paletteOpen === next) return;
  paletteOpen = next;
  paletteListeners.forEach((l) => l());
}

export function toggleCommandPalette(): void {
  setCommandPaletteOpen(!paletteOpen);
}

export function openCommandPalette(): void {
  setCommandPaletteOpen(true);
}

export function useCommandPaletteOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      paletteListeners.add(l);
      return () => paletteListeners.delete(l);
    },
    () => paletteOpen,
    () => false,
  );
}

/** Custom event dispatched when selecting a machine while inside Exam Mode. */
export const EXAM_SELECT_MACHINE_EVENT = 'examlab:select-machine';
