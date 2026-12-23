// Geometry of the canvas. Tested by scripts/canvas-test.mjs.

export type Rect = { x: number; y: number; w: number; h: number };
export type View = { x: number; y: number; k: number }; // screen = world * k + (x, y)
export type Guide = { axis: "x" | "y"; at: number };

export const GAP = 24;
export const GRID = 8;
export const MIN_SIZE = { w: 220, h: 120 };
const ZOOM = { min: 0.15, max: 2 };

/** Zoom to `k` with the world under the screen point (px, py) standing still. */
export function zoomAt(v: View, k: number, px: number, py: number): View {
  const to = Math.min(ZOOM.max, Math.max(ZOOM.min, k));
  return { k: to, x: px - ((px - v.x) / v.k) * to, y: py - ((py - v.y) / v.k) * to };
}

/** The view that shows all of `rects` in the middle of the screen, `bottom` pixels being taken by the bar. */
export function fit(rects: Rect[], width: number, height: number, bottom = 0, pad = 24, max = 1): View {
  if (!rects.length) return { x: width / 2, y: (height - bottom) / 2, k: 1 };
  const { x, y, w, h } = around(rects);
  const k = Math.min(max, Math.max(ZOOM.min, Math.min((width - 2 * pad) / w, (height - bottom - 2 * pad) / h)));
  return { k, x: (width - w * k) / 2 - x * k, y: Math.max(pad, (height - bottom - h * k) / 2) - y * k };
}

/** The edge being dragged on each axis: -1 left or top, 1 right or bottom, 0 none. */
export type Side = { x: -1 | 0 | 1; y: -1 | 0 | 1 };

/** Move (or resize) a module: its edges stick to those of the others, or one gap away from them; else to the grid. */
export function snap(r: Rect, others: Rect[], reach: number, side?: Side): { rect: Rect; guides: Guide[] } {
  const rect = { ...r };
  const guides: Guide[] = [];
  for (const [axis, size] of [["x", "w"], ["y", "h"]] as const) {
    if (side && !side[axis]) continue;
    const start = r[axis], end = start + r[size];
    const ends = side?.[axis] === -1 ? [] : others.flatMap((o) => [o[axis] + o[size], o[axis] - GAP]).map((at) => ({ by: at - end, at }));
    const starts = side?.[axis] === 1 ? [] : others.flatMap((o) => [o[axis], o[axis] + o[size] + GAP]).map((at) => ({ by: at - start, at }));
    const best = [...ends, ...starts].sort((a, b) => Math.abs(a.by) - Math.abs(b.by))[0];
    const near = best && Math.abs(best.by) <= reach;
    if (side?.[axis] === 1) rect[size] = Math.max(MIN_SIZE[size], near ? r[size] + best.by : Math.round(r[size] / GRID) * GRID);
    else {
      rect[axis] = near ? start + best.by : Math.round(start / GRID) * GRID;
      if (side) {
        rect[axis] = Math.min(rect[axis], end - MIN_SIZE[size]); // the other edge does not move
        rect[size] = end - rect[axis];
      }
    }
    if (near) guides.push({ axis, at: best.at });
  }
  return { rect, guides };
}

/** The smallest rectangle around all of `rects` (one at least). */
export function around(rects: Rect[], pad = 0): Rect {
  const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y));
  return { x: x - pad, y: y - pad, w: Math.max(...rects.map((r) => r.x + r.w)) - x + 2 * pad, h: Math.max(...rects.map((r) => r.y + r.h)) - y + 2 * pad };
}

/** Size modules together, from the box around them to another; none gets under the minimum. */
export function stretch(rects: Rect[], from: Rect, to: Rect, side: Side): Rect[] {
  const out = rects.map((r) => ({ ...r }));
  for (const [axis, size] of [["x", "w"], ["y", "h"]] as const) {
    if (!side[axis]) continue;
    const by = Math.max(to[size] / from[size], ...rects.map((r) => Math.min(1, MIN_SIZE[size] / r[size])));
    const still = side[axis] === 1 ? from[axis] : from[axis] + from[size]; // the edge that stays
    rects.forEach((r, i) => {
      const start = Math.round(still + (r[axis] - still) * by);
      out[i][axis] = start;
      out[i][size] = Math.max(MIN_SIZE[size], Math.round(still + (r[axis] + r[size] - still) * by) - start);
    });
  }
  return out;
}

export const touches = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** A module belongs to the scene its middle is in. */
export const inside = (r: Rect, scene: Rect) => touches({ x: r.x + r.w / 2, y: r.y + r.h / 2, w: 0.001, h: 0.001 }, scene);
