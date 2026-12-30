'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import * as faceapi from 'face-api.js';
import { decodeSsd, mergeBoxes, type Box } from '@/lib/boxes';

export type Mode = 'blur' | 'pixelate' | 'box';

const MAX_DIM = 1600; // cap giant phone photos
const MIN_SCORE = 0.15; // low on purpose: an extra blurred spot beats a missed face
const TILE = 0.57; // 2x2 tiles, each 57% of the image, so neighbours overlap

const nextFrame = () =>
  new Promise<void>(r => requestAnimationFrame(() => r()));

function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

let modelsPromise: Promise<void> | null = null;
function ensureModelsLoaded() {
  if (!modelsPromise) {
    modelsPromise = Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri('/models/tiny_face_detector'),
      faceapi.nets.ssdMobilenetv1.loadFromUri('/models/ssd_mobilenetv1'),
    ]).then(async () => {
      // The first run compiles GPU shaders (seconds), so do it behind the loader
      const blank = makeCanvas(64, 64);
      blank.getContext('2d')!.fillRect(0, 0, 64, 64);
      await detectTiny(blank);
      await detectSsd(blank);
    });
  }
  return modelsPromise;
}

async function detectTiny(src: HTMLCanvasElement): Promise<Box[]> {
  const found = await faceapi.detectAllFaces(
    src,
    new faceapi.TinyFaceDetectorOptions({ inputSize: 512, scoreThreshold: 0.1 })
  );
  return found.map(({ box }) => ({
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height),
  }));
}

/**
 * Runs the SSD net directly. detectAllFaces() re-reads every box for each pair it
 * compares (600ms+ on crowds) and stops at 100 faces.
 */
async function detectSsd(
  src: HTMLCanvasElement,
  offsetX = 0,
  offsetY = 0
): Promise<Box[]> {
  const input = await faceapi.toNetInput(src);
  const { boxes, scores } = faceapi.nets.ssdMobilenetv1.forwardInput(input);
  try {
    const [b, s] = await Promise.all([boxes[0].data(), scores[0].data()]);
    return decodeSsd(b, s, src.width, src.height, MIN_SCORE, offsetX, offsetY);
  } finally {
    [...boxes, ...scores].forEach(t => t.dispose());
  }
}

/** Both nets on the whole image, plus SSD on overlapping tiles for small faces. */
async function detectFaces(src: HTMLCanvasElement): Promise<Box[]> {
  const found = [...(await detectTiny(src)), ...(await detectSsd(src))];
  const w = Math.ceil(src.width * TILE);
  const h = Math.ceil(src.height * TILE);
  for (const x of [0, src.width - w]) {
    for (const y of [0, src.height - h]) {
      const tile = makeCanvas(w, h);
      tile.getContext('2d')!.drawImage(src, x, y, w, h, 0, 0, w, h);
      found.push(...(await detectSsd(tile, x, y)));
    }
  }
  return mergeBoxes(found);
}

/** Blur one face by shrinking it to a few cells, so strength follows the face size. */
function blurFace(
  ctx: CanvasRenderingContext2D,
  src: HTMLCanvasElement,
  box: Box,
  intensity: number
) {
  const pad = Math.max(4, Math.round(Math.min(box.width, box.height) * 0.2));
  const x = Math.max(0, box.x - pad);
  const y = Math.max(0, box.y - pad);
  const w = Math.min(src.width, box.x + box.width + pad) - x;
  const h = Math.min(src.height, box.y + box.height + pad) - y;
  if (w <= 0 || h <= 0) return;

  // cells across the face: 10 at the lowest intensity, 6 by default, 3 at the highest
  const cells = Math.max(3, Math.round(100 / (intensity + 6)));
  const k = Math.max(1, Math.min(box.width, box.height) / cells);
  const small = makeCanvas(
    Math.max(1, Math.round(w / k)),
    Math.max(1, Math.round(h / k))
  );
  const sctx = small.getContext('2d')!;
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(src, x, y, w, h, 0, 0, small.width, small.height);

  const patch = makeCanvas(w, h);
  const pctx = patch.getContext('2d')!;
  pctx.imageSmoothingQuality = 'high';
  pctx.drawImage(small, 0, 0, w, h);

  // Fade out only inside the padding; the face itself stays fully covered
  pctx.globalCompositeOperation = 'destination-in';
  const fade = (g: CanvasGradient, from: number, to: number) => {
    const at = (v: number) => Math.min(1, Math.max(0, v));
    g.addColorStop(0, 'transparent');
    g.addColorStop(at(from), '#000');
    g.addColorStop(at(to), '#000');
    g.addColorStop(1, 'transparent');
    pctx.fillStyle = g;
    pctx.fillRect(0, 0, w, h);
  };
  fade(
    pctx.createLinearGradient(0, 0, w, 0),
    (box.x - x) / w,
    (box.x + box.width - x) / w
  );
  fade(
    pctx.createLinearGradient(0, 0, 0, h),
    (box.y - y) / h,
    (box.y + box.height - y) / h
  );

  ctx.drawImage(patch, x, y);
}

export function useFaceAnonymizer() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLCanvasElement | null>(null);
  const boxesRef = useRef<Box[] | null>(null);

  const [modelsReady, setModelsReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('box');
  const [blurPx, setBlurPx] = useState(12);
  const [pixelSize, setPixelSize] = useState(16);

  const hasImage = !!imgRef.current;

  useEffect(() => {
    ensureModelsLoaded().then(
      () => setModelsReady(true),
      e => {
        console.error(e);
        setNotice('Could not load the face models. Please reload the page.');
      }
    );
  }, []);

  useEffect(() => {
    if (!imgRef.current || !boxesRef.current) return;
    drawWithMode(imgRef.current, boxesRef.current);
  }, [mode, blurPx, pixelSize]);

  const handleFile = useCallback(async (file: File | null) => {
    if (!file) return;
    setBusy(true);
    setNotice(null);
    await nextFrame();

    const url = URL.createObjectURL(file);
    try {
      const raw = new Image();
      raw.src = url;
      await raw.decode();
      const s = Math.min(
        1,
        MAX_DIM / Math.max(raw.naturalWidth, raw.naturalHeight)
      );
      const img = makeCanvas(
        Math.max(1, Math.round(raw.naturalWidth * s)),
        Math.max(1, Math.round(raw.naturalHeight * s))
      );
      const ictx = img.getContext('2d')!;
      ictx.fillStyle = '#fff'; // transparent PNGs
      ictx.fillRect(0, 0, img.width, img.height);
      ictx.drawImage(raw, 0, 0, img.width, img.height);

      const boxes = await detectFaces(img);
      imgRef.current = img;
      boxesRef.current = boxes;
      drawWithMode(img, boxes);
      setMode('box'); // reset
      if (boxes.length === 0)
        setNotice('No faces found. This image has NOT been anonymized.');
    } catch (e) {
      console.error(e);
      setNotice('Could not process this image. Please try a JPG or PNG.');
    } finally {
      URL.revokeObjectURL(url);
      setBusy(false);
    }
  }, []);

  function drawWithMode(img: HTMLCanvasElement, boxes: Box[]) {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;

    // base sharp
    c.width = img.width;
    c.height = img.height;
    ctx.drawImage(img, 0, 0);

    // Biggest last: a small false hit inside a face (an eye) has a finer blur and
    // would otherwise be painted over the strong one.
    for (const box of [...boxes].reverse()) {
      const { x, y, width, height } = box;
      if (mode === 'blur') {
        blurFace(ctx, img, box, blurPx);
      } else if (mode === 'pixelate') {
        const block = Math.max(4, pixelSize);
        const wBlocks = Math.max(1, Math.floor(width / block));
        const hBlocks = Math.max(1, Math.floor(height / block));
        const tmp = makeCanvas(wBlocks, hBlocks);
        const tctx = tmp.getContext('2d')!;
        tctx.imageSmoothingEnabled = false;
        tctx.drawImage(c, x, y, width, height, 0, 0, wBlocks, hBlocks);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tmp, 0, 0, wBlocks, hBlocks, x, y, width, height);
      } else {
        ctx.fillStyle = '#000';
        ctx.fillRect(x, y, width, height);
      }
    }
  }

  function downloadPNG() {
    const c = canvasRef.current;
    if (!c) return;
    const a = document.createElement('a');
    a.download = 'anonymized.png';
    a.href = c.toDataURL('image/png');
    a.click();
  }

  return {
    modelsReady,
    busy,
    notice,
    hasImage,
    mode,
    blurPx,
    pixelSize,
    canvasRef,
    setMode,
    setBlurPx,
    setPixelSize,
    handleFile,
    downloadPNG,
  };
}
