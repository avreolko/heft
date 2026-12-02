import assert from 'node:assert/strict';
import { test } from 'node:test';
import { squarify } from '../public/treemap.js';

function random(n, seed) {
  let s = seed;
  const next = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  return Array.from({ length: n }, () => ({ size: Math.floor(next() ** 4 * 1e9) + 1 })).sort((a, b) => b.size - a.size);
}

test('each area is its share of the box', () => {
  for (const [n, w, h] of [[1, 300, 200], [7, 800, 500], [60, 1440, 780], [200, 333, 999]]) {
    const items = random(n, n);
    const total = items.reduce((s, it) => s + it.size, 0);
    const rects = squarify(items, 10, 20, w, h);
    assert.equal(rects.length, n);
    for (const r of rects) {
      const want = (r.item.size / total) * w * h;
      assert.ok(Math.abs(r.w * r.h - want) <= want * 1e-6 + 1e-6, `${r.w * r.h} vs ${want}`);
    }
  }
});

test('rectangles stay in the box and do not overlap', () => {
  const items = random(40, 3);
  const rects = squarify(items, 0, 0, 640, 480);
  const eps = 1e-6;
  for (const a of rects) {
    assert.ok(a.x >= -eps && a.y >= -eps && a.x + a.w <= 640 + eps && a.y + a.h <= 480 + eps);
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      assert.ok(ox <= eps || oy <= eps, `${i} overlaps ${j}`);
    }
  }
});

test('nothing to lay out gives nothing', () => {
  assert.deepEqual(squarify([], 0, 0, 100, 100), []);
  assert.deepEqual(squarify([{ size: 5 }], 0, 0, 0, 100), []);
});
