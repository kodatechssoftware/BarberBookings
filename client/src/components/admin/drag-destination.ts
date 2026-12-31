import { flushSync } from "react-dom";

export type Point = { x: number; y: number };

// Keep one committed start cell for painting and dropping. No pending animation
// frame (or new scroll step) is used to choose a destination on release.
export function trackDestination<T extends string | number>(
  hit: (p: Point) => T | null,
  publish: (value: T | null) => void,
  scroll: (p: Point, elapsed: number) => boolean,
) {
  let shown: T | null = null;
  let point: Point | undefined;
  let frame = 0, last = 0;
  let stopped = false;
  function refresh() {
    if (stopped || !point) return;
    const value = hit(point);
    if (shown !== value) {
      shown = value;
      flushSync(() => publish(value));
    }
  }
  function tick(now: number) {
    frame = 0;
    if (!point || stopped) return;
    const moved = scroll(point, Math.min(32, Math.max(1, now - last)));
    last = now;
    if (moved) {
      refresh();
      frame = requestAnimationFrame(tick);
    }
  }
  return {
    move(p: Point) {
      point = p;
      refresh();
      if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    },
    refresh,
    // A changed layout, a lost pointer or a lift outside the grid may veto
    // the preview, but must never silently replace it with a different time.
    release(p: Point) {
      return !stopped && shown !== null && hit(p) === shown ? shown : null;
    },
    stop() {
      stopped = true;
      cancelAnimationFrame(frame);
    },
  };
}

export function edgeDelta(offset: number, height: number, elapsed: number) {
  const edge = Math.min(52, height / 3);
  if (offset < 0 || offset >= height || edge <= 0) return 0;
  const depth = offset < edge ? offset - edge : Math.max(0, offset - height + edge);
  return Math.sign(depth) * Math.ceil(Math.abs(depth) / edge * elapsed * 0.42);
}

// overflow-x on the grid does not make it the page's vertical scroller.
export function agendaScrollParent(element: HTMLElement) {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) return node;
  }
  return document.scrollingElement ?? document.documentElement;
}
