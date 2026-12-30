export type Box = { x: number; y: number; width: number; height: number };

export function iou(a: Box, b: Box) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.width * a.height + b.width * b.height - inter + 1e-9);
}

/** Drop duplicates; returns biggest first. The biggest box wins, so a face cut by a tile edge never replaces the whole face. */
export function mergeBoxes(boxes: Box[], iouThresh = 0.3): Box[] {
  const kept: Box[] = [];
  const sorted = [...boxes].sort(
    (a, b) => b.width * b.height - a.width * a.height
  );
  for (const box of sorted)
    if (!kept.some(k => iou(k, box) > iouThresh)) kept.push(box);
  return kept;
}

/**
 * SSD output rows are [top, left, bottom, right], 0..1 of a square whose side is
 * the longer image edge. Returns pixel boxes clipped to the image, moved by offset.
 */
export function decodeSsd(
  coords: ArrayLike<number>,
  scores: ArrayLike<number>,
  w: number,
  h: number,
  minScore: number,
  offsetX = 0,
  offsetY = 0
): Box[] {
  const side = Math.max(w, h);
  const px = (v: number, max: number) =>
    Math.round(Math.min(max, Math.max(0, v * side)));
  const out: Box[] = [];
  for (let i = 0; i < scores.length; i++) {
    if (scores[i] <= minScore) continue;
    const top = px(coords[i * 4], h);
    const left = px(coords[i * 4 + 1], w);
    const height = px(coords[i * 4 + 2], h) - top;
    const width = px(coords[i * 4 + 3], w) - left;
    if (width > 0 && height > 0)
      out.push({ x: left + offsetX, y: top + offsetY, width, height });
  }
  return out;
}
