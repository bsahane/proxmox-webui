import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { Hand, MousePointer, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { clampZoom, type ConsoleZoomController } from '@/lib/console-zoom';
import { cn } from '@/lib/utils';
import type { Machine } from '@/types/proxmox';

export function ConsoleZoomControls({
  controller,
  disabled,
  showPan = true,
  className,
}: {
  controller: ConsoleZoomController;
  disabled?: boolean;
  showPan?: boolean;
  className?: string;
}) {
  const pct = Math.round(controller.zoom * 100);
  const atDefault = Math.abs(controller.zoom - 1) < 0.01;

  return (
    <div className={cn('flex items-center gap-1.5', className)} role="group" aria-label="Console zoom">
      {showPan && controller.isZoomed && (
        <Button
          size="icon"
          variant={controller.panMode ? 'night-active' : 'night'}
          disabled={disabled}
          onClick={controller.togglePanMode}
          aria-pressed={controller.panMode}
          aria-label={controller.panMode ? 'Switch to cursor touch mode' : 'Switch to pan drag mode'}
          title={controller.panMode ? 'Pan drag active — click for cursor mode' : 'Pan zoomed console'}
        >
          {controller.panMode ? <Hand /> : <MousePointer />}
        </Button>
      )}
      <div className="inline-flex h-8 items-stretch divide-x divide-night-line overflow-hidden rounded-control border border-night-line bg-night-2 [@media(pointer:coarse)]:h-9">
        <button
          type="button"
          disabled={disabled || !controller.canZoomOut}
          onClick={controller.zoomOut}
          aria-label="Zoom out"
          title="Zoom out"
          className="inline-flex w-8 items-center justify-center text-night-ink-2 transition-colors hover:bg-night-3 hover:text-night-ink disabled:pointer-events-none disabled:opacity-40 [@media(pointer:coarse)]:w-9"
        >
          <ZoomOut className="h-4 w-4" aria-hidden />
        </button>
        <button
          type="button"
          disabled={disabled || atDefault}
          onClick={controller.resetZoom}
          title={atDefault ? '100% (fit)' : 'Reset zoom to 100%'}
          aria-label={`Zoom ${pct} percent${atDefault ? '' : ', tap to reset to 100 percent'}`}
          className={cn(
            'data inline-flex min-w-[3.25rem] items-center justify-center px-2 text-xs font-medium transition-colors',
            atDefault ? 'text-night-ink-2' : 'bg-night-3/60 text-night-ink hover:bg-night-3',
            'disabled:cursor-default',
          )}
        >
          {pct}%
        </button>
        <button
          type="button"
          disabled={disabled || !controller.canZoomIn}
          onClick={controller.zoomIn}
          aria-label="Zoom in"
          title="Zoom in"
          className="inline-flex w-8 items-center justify-center text-night-ink-2 transition-colors hover:bg-night-3 hover:text-night-ink disabled:pointer-events-none disabled:opacity-40 [@media(pointer:coarse)]:w-9"
        >
          <ZoomIn className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}

interface ConsoleGestureMessage {
  type: 'examlab-console-gesture';
  phase?: 'start' | 'move' | 'end' | 'pan' | 'wheel';
  fx?: number;
  fy?: number;
  totalScale?: number;
  totalDx?: number;
  totalDy?: number;
  panDx?: number;
  panDy?: number;
  wheelDelta?: number;
}

function clamp01(n: number | undefined, fallback = 0.5): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}

/**
 * Compute exact pixel dimensions for the QEMU console wrapper:
 * Ensures at least a 4:3 (0.78) height-to-width floor so opening a mobile on-screen keyboard
 * (which shrinks `vh` while keeping `vw` constant) NEVER shrinks the zoomed VNC canvas or loses scroll coordinates,
 * and portrait phones never get an oversized vertical void below the VM display.
 */
function computeQemuStageSize(vw: number, vh: number, zoom: number): { w: number; h: number } | null {
  if (vw <= 0 || vh <= 0) return null;
  const w = Math.round(vw * zoom);
  if (zoom <= 1.01) {
    // Even at 100%, keep at least 4:3 height when a mobile keyboard opens so the VM text doesn't squash vertically
    // and can be scrolled smoothly up/down above the keyboard!
    const minKeyboardFloor = vw < 640 ? Math.round(vw * 0.76) : vh;
    return { w, h: Math.max(vh, minKeyboardFloor) };
  }
  const aspectHeight = Math.round(w * 0.78);
  const h = vw < vh ? Math.max(vh, aspectHeight) : Math.max(Math.round(vh * zoom), aspectHeight);
  return { w, h };
}

export function ConsoleViewport({
  m,
  src,
  frameKey,
  frameRef,
  controller,
}: {
  m: Machine;
  src: string;
  frameKey: string;
  frameRef?: RefObject<HTMLIFrameElement>;
  controller: ConsoleZoomController;
}) {
  const internalFrameRef = useRef<HTMLIFrameElement>(null);
  const iframeRef = frameRef ?? internalFrameRef;
  const viewportRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(controller.zoom);
  zoomRef.current = controller.zoom;
  const prevZoomRef = useRef(controller.zoom);
  const lastSavedScrollRef = useRef({ left: 0, top: 0 });
  const pendingPinchScrollRef = useRef<{ left: number; top: number } | null>(null);
  const pinchAnchorRef = useRef<{
    startZoom: number;
    fx: number;
    fy: number;
    vx0: number;
    vy0: number;
  } | null>(null);
  const dragRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [viewportSize, setViewportSize] = useState({ w: 0, h: 0 });

  // Push zoom/pan state AND current visible scroll offset into the same-origin console iframe.
  // The iframe parks #noVNC_keyboardinput inside (scrollLeft, scrollTop) so Android Chrome NEVER
  // yanks the scroll container away from the user's zoomed cursor area on focus or typing!
  const pushStateToIframe = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    const el = viewportRef.current;
    if (!win) return;
    try {
      win.postMessage(
        {
          type: 'examlab-console-state',
          isZoomed: controller.isZoomed,
          oneFingerPan: controller.panMode && controller.isZoomed,
          scrollLeft: el ? Math.round(el.scrollLeft) : 0,
          scrollTop: el ? Math.round(el.scrollTop) : 0,
        },
        window.location.origin,
      );
    } catch {
      /* ignore before iframe load */
    }
  }, [controller.isZoomed, controller.panMode, iframeRef]);

  useEffect(() => {
    pushStateToIframe();
  }, [pushStateToIframe]);

  // Measure viewport and preserve exact zoomed scroll position when a mobile virtual keyboard opens or closes.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    let prevW = el.clientWidth;
    let prevH = el.clientHeight;
    setViewportSize({ w: prevW, h: prevH });

    const ro = new ResizeObserver(() => {
      const nextW = el.clientWidth;
      const nextH = el.clientHeight;
      const saved = lastSavedScrollRef.current;
      const keyboardToggle = Math.abs(nextW - prevW) < 20 && Math.abs(nextH - prevH) > 80;
      prevW = nextW;
      prevH = nextH;
      setViewportSize({ w: nextW, h: nextH });

      if (keyboardToggle) {
        requestAnimationFrame(() => {
          if (!viewportRef.current) return;
          viewportRef.current.scrollLeft = saved.left;
          viewportRef.current.scrollTop = saved.top;
          pushStateToIframe();
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [pushStateToIframe]);

  const onViewportScroll = () => {
    const el = viewportRef.current;
    if (!el) return;
    lastSavedScrollRef.current = { left: el.scrollLeft, top: el.scrollTop };
    pushStateToIframe();
  };

  // Apply focal-point scroll synchronously with DOM resize so pinch-to-zoom never jitters.
  useLayoutEffect(() => {
    const el = viewportRef.current;
    const prev = prevZoomRef.current;
    const next = controller.zoom;
    prevZoomRef.current = next;
    if (!el) return;

    if (pendingPinchScrollRef.current) {
      const target = pendingPinchScrollRef.current;
      pendingPinchScrollRef.current = null;
      el.scrollLeft = Math.max(0, target.left);
      el.scrollTop = Math.max(0, target.top);
      lastSavedScrollRef.current = { left: el.scrollLeft, top: el.scrollTop };
      pushStateToIframe();
      return;
    }

    if (Math.abs(next - prev) < 0.0005) return;

    if (next <= 1.01) {
      el.scrollLeft = 0;
      el.scrollTop = 0;
      lastSavedScrollRef.current = { left: 0, top: 0 };
      pushStateToIframe();
      return;
    }

    const vw = el.clientWidth;
    const vh = el.clientHeight;
    if (vw === 0 || vh === 0) return;

    const ratio = next / prev;
    if (prev <= 1.01) {
      const isPortrait = vh > vw;
      el.scrollLeft = 0;
      el.scrollTop = isPortrait ? 0 : Math.max(0, (vh * next - vh) / 2);
    } else {
      el.scrollLeft = Math.max(0, (el.scrollLeft + vw / 2) * ratio - vw / 2);
      el.scrollTop = Math.max(0, (el.scrollTop + vh / 2) * ratio - vh / 2);
    }
    lastSavedScrollRef.current = { left: el.scrollLeft, top: el.scrollTop };
    pushStateToIframe();
  }, [controller.zoom, pushStateToIframe]);

  // Receive screen-coordinate 2-finger pinch, 1/2-finger pan, and Ctrl+wheel zoom from our same-origin iframe bridge.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;
      const data = event.data as ConsoleGestureMessage | null;
      if (!data || data.type !== 'examlab-console-gesture') return;

      const el = viewportRef.current;

      if (data.phase === 'start') {
        if (!el) return;
        const vw = el.clientWidth;
        const vh = el.clientHeight;
        const startZoom = zoomRef.current;
        const stage = m.type === 'lxc'
          ? { w: vw * Math.max(1, startZoom), h: vh * Math.max(1, startZoom) }
          : (computeQemuStageSize(vw, vh, Math.max(1, startZoom)) ?? { w: vw, h: vh });
        const fx = clamp01(data.fx, 0.5);
        const fy = clamp01(data.fy, 0.5);
        pinchAnchorRef.current = {
          startZoom,
          fx,
          fy,
          vx0: fx * stage.w - el.scrollLeft,
          vy0: fy * stage.h - el.scrollTop,
        };
        return;
      }

      if (data.phase === 'move') {
        const anchor = pinchAnchorRef.current;
        if (!anchor || !el) return;
        const scale = typeof data.totalScale === 'number' && Number.isFinite(data.totalScale) ? data.totalScale : 1;
        const nextZoom = clampZoom(anchor.startZoom * scale);
        const vw = el.clientWidth;
        const vh = el.clientHeight;
        const newStage = m.type === 'lxc'
          ? { w: vw * Math.max(1, nextZoom), h: vh * Math.max(1, nextZoom) }
          : (computeQemuStageSize(vw, vh, Math.max(1, nextZoom)) ?? { w: vw, h: vh });
        const dx = typeof data.totalDx === 'number' && Number.isFinite(data.totalDx) ? data.totalDx : 0;
        const dy = typeof data.totalDy === 'number' && Number.isFinite(data.totalDy) ? data.totalDy : 0;
        const nextScroll = {
          left: nextZoom <= 1.01 ? 0 : Math.max(0, anchor.fx * newStage.w - (anchor.vx0 + dx)),
          top: nextZoom <= 1.01 ? 0 : Math.max(0, anchor.fy * newStage.h - (anchor.vy0 + dy)),
        };
        if (Math.abs(nextZoom - zoomRef.current) >= 0.001) {
          pendingPinchScrollRef.current = nextScroll;
          controller.setZoom(nextZoom);
        } else {
          el.scrollLeft = nextScroll.left;
          el.scrollTop = nextScroll.top;
          lastSavedScrollRef.current = nextScroll;
          pushStateToIframe();
        }
        return;
      }

      if (data.phase === 'end') {
        pinchAnchorRef.current = null;
        return;
      }

      if (data.phase === 'pan') {
        if (!el) return;
        if (typeof data.panDx === 'number' && Number.isFinite(data.panDx)) el.scrollLeft -= data.panDx;
        if (typeof data.panDy === 'number' && Number.isFinite(data.panDy)) el.scrollTop -= data.panDy;
        lastSavedScrollRef.current = { left: el.scrollLeft, top: el.scrollTop };
        pushStateToIframe();
        return;
      }

      if (typeof data.wheelDelta === 'number' && Number.isFinite(data.wheelDelta)) {
        const factor = data.wheelDelta < 0 ? 1.12 : 1 / 1.12;
        controller.setZoom((prev) => prev * factor);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [controller, iframeRef, m.type, pushStateToIframe]);

  // Desktop mouse drag-to-pan when Pan mode is explicitly toggled on a desktop browser.
  const onMouseOverlayPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || !viewportRef.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      x: e.clientX,
      y: e.clientY,
      left: viewportRef.current.scrollLeft,
      top: viewportRef.current.scrollTop,
    };
  };

  const onMouseOverlayPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || !viewportRef.current) return;
    viewportRef.current.scrollLeft = dragRef.current.left - (e.clientX - dragRef.current.x);
    viewportRef.current.scrollTop = dragRef.current.top - (e.clientY - dragRef.current.y);
  };

  const onMouseOverlayPointerUp = () => {
    dragRef.current = null;
  };

  const { zoom, panMode, isZoomed } = controller;
  const pct = `${(zoom * 100).toFixed(2)}%`;
  const isLxc = m.type === 'lxc';
  const zoomOutCentered = zoom < 0.995;
  const qemuStage = !isLxc ? computeQemuStageSize(viewportSize.w, viewportSize.h, zoom) : null;
  const needsScroll = isZoomed || Boolean(qemuStage && viewportSize.h > 0 && qemuStage.h > viewportSize.h + 2);

  return (
    <div
      ref={viewportRef}
      onScroll={onViewportScroll}
      className={cn(
        'relative h-full w-full bg-black',
        needsScroll ? 'overflow-auto' : 'overflow-hidden',
        zoomOutCentered && !needsScroll && 'flex items-center justify-center',
      )}
    >
      {isLxc ? (
        <div
          className="relative shrink-0"
          style={
            viewportSize.w > 0 && viewportSize.h > 0
              ? { width: `${Math.round(viewportSize.w * zoom)}px`, height: `${Math.round(viewportSize.h * zoom)}px` }
              : { width: pct, height: pct }
          }
        >
          <iframe
            ref={iframeRef}
            key={frameKey}
            src={src}
            onLoad={pushStateToIframe}
            title={`Console: ${m.name}`}
            className="block border-0"
            style={
              viewportSize.w > 0 && viewportSize.h > 0
                ? {
                    width: `${viewportSize.w}px`,
                    height: `${viewportSize.h}px`,
                    transform: `scale(${zoom})`,
                    transformOrigin: 'top left',
                  }
                : { width: '100%', height: '100%' }
            }
            allow="fullscreen; clipboard-read; clipboard-write"
          />
          {panMode && isZoomed && (
            <div
              className="pointer-events-none absolute inset-0 z-10 cursor-grab active:cursor-grabbing [@media(hover:hover)_and_(pointer:fine)]:pointer-events-auto"
              aria-hidden
              onPointerDown={onMouseOverlayPointerDown}
              onPointerMove={onMouseOverlayPointerMove}
              onPointerUp={onMouseOverlayPointerUp}
              onPointerCancel={onMouseOverlayPointerUp}
            />
          )}
        </div>
      ) : (
        <div
          className="relative shrink-0"
          style={
            qemuStage
              ? { width: `${qemuStage.w}px`, height: `${qemuStage.h}px` }
              : { width: pct, height: pct }
          }
        >
          <iframe
            ref={iframeRef}
            key={frameKey}
            src={src}
            onLoad={pushStateToIframe}
            title={`Console: ${m.name}`}
            className="block h-full w-full border-0"
            allow="fullscreen; clipboard-read; clipboard-write"
          />
          {panMode && isZoomed && (
            <div
              className="pointer-events-none absolute inset-0 z-10 cursor-grab active:cursor-grabbing [@media(hover:hover)_and_(pointer:fine)]:pointer-events-auto"
              aria-hidden
              onPointerDown={onMouseOverlayPointerDown}
              onPointerMove={onMouseOverlayPointerMove}
              onPointerUp={onMouseOverlayPointerUp}
              onPointerCancel={onMouseOverlayPointerUp}
            />
          )}
        </div>
      )}
    </div>
  );
}
