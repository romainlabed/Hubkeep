// node scripts/canvas-test.mjs
import assert from "node:assert/strict";
import { around, fit, inside, snap, stretch, zoomAt } from "../src/lib/canvas.ts";

const world = (v, px) => (px - v.x) / v.k;
const z = zoomAt({ x: 30, y: 0, k: 1 }, 1.7, 200, 90);
assert.ok(Math.abs(world(z, 200) - 170) < 1e-9, "the point under the pointer stands still");
assert.equal(zoomAt({ x: 0, y: 0, k: 1 }, 99, 0, 0).k, 2);

const v = fit([{ x: -100, y: 0, w: 1000, h: 500 }, { x: 1000, y: 600, w: 1000, h: 400 }], 1050, 800, 100);
assert.ok(-100 * v.k + v.x >= 23 && 2000 * v.k + v.x <= 1027 && 1000 * v.k + v.y <= 700, "everything is in view, above the bar");
assert.equal(fit([{ x: 0, y: 0, w: 100, h: 100 }], 1000, 1000).k, 1, "never larger than life");
assert.equal(fit([], 100, 100).k, 1);
assert.equal(fit([{ x: 0, y: 0, w: 100, h: 100 }], 1000, 1000, 0, 0, 1.5).k, 1.5, "a scene may be enlarged");

const other = { x: 0, y: 0, w: 300, h: 200 };
const moved = snap({ x: 329, y: 3, w: 400, h: 300 }, [other], 8);
assert.deepEqual([moved.rect.x, moved.rect.y], [324, 0], "one gap to the right, same top");
assert.equal(moved.guides.length, 2);
assert.equal(snap({ x: 1003, y: 1003, w: 50, h: 50 }, [other], 8).rect.x, 1000, "the grid when nothing is near");
const sized = snap({ x: 0, y: 300, w: 295, h: 10 }, [other], 8, { x: 1, y: 1 }).rect;
assert.deepEqual([sized.x, sized.w, sized.h], [0, 300, 120], "sized like the module above, not under the minimum");
const left = snap({ x: 330, y: 0, w: 270, h: 200 }, [other], 8, { x: -1, y: 0 }).rect;
assert.deepEqual([left.x, left.x + left.w], [324, 600], "from the left: the right edge stands still");
const thin = snap({ x: 590, y: 0, w: 10, h: 200 }, [], 8, { x: -1, y: 0 }).rect;
assert.deepEqual([thin.x, thin.w], [380, 220], "not under the minimum from the left either");

const two = [{ x: 0, y: 0, w: 300, h: 200 }, { x: 324, y: 0, w: 600, h: 200 }];
const box = around(two);
assert.deepEqual(box, { x: 0, y: 0, w: 924, h: 200 });
const half = stretch(two, box, { ...box, w: 1848 }, { x: 1, y: 0 });
assert.deepEqual(half.map((r) => [r.x, r.w, r.h]), [[0, 600, 200], [648, 1200, 200]], "sized together");
const small = stretch(two, box, { ...box, x: 900, w: 24 }, { x: -1, y: 0 });
assert.ok(small[0].w >= 220 && small[1].x + small[1].w === 924 && small[0].x + small[0].w < small[1].x, "the smallest one stops them all, without overlap");
assert.ok(inside(two[0], { x: 0, y: 0, w: 200, h: 200 }) && !inside(two[1], { x: 0, y: 0, w: 400, h: 200 }), "a module is in the scene that holds its middle");
console.log("canvas: ok");
