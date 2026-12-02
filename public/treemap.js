// Squarified treemap (Bruls, Huizing, van Wijk): each item gets a rectangle
// whose area is its share of the box; rows are grown while that keeps the
// rectangles closer to squares.
//
// items: sorted by size, largest first, every size > 0.
// Returns [{ item, x, y, w, h }] in the items' order.
export function squarify(items, x, y, w, h) {
  const out = [];
  let total = 0;
  for (const it of items) total += it.size;
  if (!(total > 0) || !(w > 0) || !(h > 0)) return out;
  const scale = (w * h) / total;

  let i = 0;
  while (i < items.length) {
    const side = Math.min(w, h);
    const first = items[i].size * scale;
    let sum = first;
    let worst = ratio(sum, first, first, side);
    let j = i + 1;
    for (; j < items.length; j++) {
      const a = items[j].size * scale;
      const next = ratio(sum + a, first, a, side);
      if (next > worst) break;
      sum += a;
      worst = next;
    }
    if (j === items.length) sum = w * h; // the last row takes what is left, rounding and all
    const thick = sum / side;
    let along = 0;
    for (let k = i; k < j; k++) {
      const len = k === j - 1 ? side - along : (items[k].size * scale) / thick;
      if (w >= h) out.push({ item: items[k], x, y: y + along, w: thick, h: len });
      else out.push({ item: items[k], x: x + along, y, w: len, h: thick });
      along += len;
    }
    if (w >= h) { x += thick; w -= thick; } else { y += thick; h -= thick; }
    i = j;
  }
  return out;
}

// The worst aspect ratio in a row of total area `sum` laid along `side`.
function ratio(sum, max, min, side) {
  const s2 = side * side;
  const sum2 = sum * sum;
  return Math.max((s2 * max) / sum2, sum2 / (s2 * min));
}
