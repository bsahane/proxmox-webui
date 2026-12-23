import { useCallback, useEffect, useRef, useState } from 'react';

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 4;
const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return 1;
  // Keep 4 decimal places so high-refresh (60-120Hz) pinch frames never hit a rounding dead-zone.
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 10000) / 10000));
}

function isCoarsePointer(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
}

/**
 * Track the live visualViewport height so mobile virtual keyboards (Android Chrome & iOS Safari)
 * shrink the Console shell cleanly above the keyboard instead of burying the zoomed area and toolbar.
 */
export function useVisualViewportHeight(): number | null {
  const [height, setHeight] = useState<number | null>(null);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () => {
      const h = Math.round(vv.height);
      setHeight(h > 0 ? h : null);
      // Prevent iOS Safari from shifting the outer layout viewport upward when an iframe input focuses.
      if (window.scrollY !== 0 || window.scrollX !== 0) {
        window.scrollTo(0, 0);
      }
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
    };
  }, []);

  return height;
}

/** Toggle or focus the on-screen keyboard inside the same-origin Proxmox noVNC / xterm.js iframe. */
export function toggleConsoleKeyboard(iframe: HTMLIFrameElement | null): void {
  const doc = iframe?.contentDocument;
  if (!doc) return;
  const novncBtn = doc.getElementById('noVNC_keyboard_button') as HTMLElement | null;
  if (novncBtn) {
    novncBtn.click();
    return;
  }
  const novncInput = doc.getElementById('noVNC_keyboardinput') as HTMLTextAreaElement | null;
  if (novncInput) {
    novncInput.focus({ preventScroll: true });
    return;
  }
  const xtermInput = doc.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea');
  if (xtermInput) {
    xtermInput.focus({ preventScroll: true });
    return;
  }
  iframe?.contentWindow?.focus();
}

export interface ConsoleZoomController {
  zoom: number;
  panMode: boolean;
  canZoomIn: boolean;
  canZoomOut: boolean;
  isZoomed: boolean;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  setZoom: (next: number | ((prev: number) => number)) => void;
  togglePanMode: () => void;
  setPanMode: (next: boolean) => void;
}

export function useConsoleZoom(): ConsoleZoomController {
  const [zoom, setZoomRaw] = useState(1);
  const [panMode, setPanModeState] = useState(false);
  const manualPanChoiceRef = useRef<boolean | null>(null);

  const setZoom = useCallback((next: number | ((prev: number) => number)) => {
    setZoomRaw((prev) => {
      const value = clampZoom(typeof next === 'function' ? next(prev) : next);
      if (value <= 1.01) {
        manualPanChoiceRef.current = null;
        setPanModeState(false);
      } else if (prev <= 1.01 && manualPanChoiceRef.current === null && isCoarsePointer()) {
        // On phones/tablets, automatically enable 1-finger drag-to-pan as soon as the user zooms in.
        setPanModeState(true);
      }
      return value;
    });
  }, []);

  const zoomIn = useCallback(() => {
    setZoom((prev) => ZOOM_PRESETS.find((p) => p > prev + 0.02) ?? ZOOM_MAX);
  }, [setZoom]);

  const zoomOut = useCallback(() => {
    setZoom((prev) => [...ZOOM_PRESETS].reverse().find((p) => p < prev - 0.02) ?? ZOOM_MIN);
  }, [setZoom]);

  const resetZoom = useCallback(() => {
    manualPanChoiceRef.current = null;
    setZoom(1);
    setPanModeState(false);
  }, [setZoom]);

  const setPanMode = useCallback((next: boolean) => {
    manualPanChoiceRef.current = next;
    setPanModeState(next);
  }, []);

  const togglePanMode = useCallback(() => {
    setPanModeState((prev) => {
      const next = !prev;
      manualPanChoiceRef.current = next;
      return next;
    });
  }, []);

  return {
    zoom,
    panMode,
    canZoomIn: zoom < ZOOM_MAX - 0.005,
    canZoomOut: zoom > ZOOM_MIN + 0.005,
    isZoomed: zoom > 1.01,
    zoomIn,
    zoomOut,
    resetZoom,
    setZoom,
    togglePanMode,
    setPanMode,
  };
}
