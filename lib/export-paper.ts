// 文轉圖的紙質背景:粗糙的紙紋,加上背面那一頁的字微微透過來。
//
// 預覽(CSS 疊圖層)與真正的轉圖(canvas 合成)共用這裡的紙紋與參數,兩邊才會像。
// 不用 canvas 的 filter 做模糊:Safari 不支援,改成縮小再放大。

import { EXPORT_IMAGE_SCALE, type ExportLayout } from "@/lib/export-layout";
import type { ExportPaper } from "@/lib/preferences";

export const EXPORT_PAPERS: { value: ExportPaper; label: string }[] = [
  { value: "none", label: "無" },
  { value: "grain", label: "粗紙" },
  { value: "ghost", label: "粗紙＋透字" },
];

/** 背面的字透過來的濃度 */
export const GHOST_OPACITY = 0.1;
/** 背面的字暈開的程度(CSS px,預覽用;轉圖用縮小再放大做出差不多的效果) */
export const GHOST_BLUR = 1.6;
/** 轉圖時背面那一層縮成幾分之一再放大 */
const GHOST_SHRINK = 4;

/** 紙紋一塊的邊長(輸出像素);四邊接得起來,可以一直重複鋪 */
export const PAPER_TILE = 512;

/**
 * 第 index 張(從 0 數)的背面是哪一張:像書一樣兩張一組、互為背面;
 * 最後落單的一張透出前一張,只有一張時透出自己。
 */
export function backPage(index: number, total: number): number {
  const other = index % 2 === 0 ? index + 1 : index - 1;
  if (other < total) return other;
  return Math.max(0, index - 1);
}

/** 背面的字放在哪裡(CSS px):往下錯開半行,落在正面的行與行之間;靠近底邊淡出,不會切到半個字 */
export function ghostPlacement(layout: ExportLayout, pageHeight: number) {
  const line = layout.fontSize * layout.lineHeight;
  const offset = line / 2;
  const fadeEnd = pageHeight - layout.paddingBottom + offset;
  return { offset, fadeStart: Math.max(0, fadeEnd - line), fadeEnd };
}

/** 固定種子的亂數:每次產生的紙紋都一樣,預覽跟下載的圖才會對得上 */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 紙紋的明暗(size × size,正的是亮、負的是暗,數值就是疊上去的不透明度)。
 * 先堆出一張高低起伏的紙面,再算左上打光時的明暗,摸起來才像粗糙的紙,不是電視雜訊。
 */
export function paperRelief(size: number, seed = 42): Float32Array {
  const random = seededRandom(seed);
  const heights = new Float32Array(size * size);

  // 幾種粗細的起伏疊在一起;格點頭尾相接,所以整塊接得起來
  for (const [cell, weight] of [[2, 0.7], [4, 1], [8, 1.1], [16, 0.8]]) {
    const n = size / cell;
    const grid = Float32Array.from({ length: n * n }, () => random() - 0.5);
    const ease = Array.from({ length: cell }, (_, i) => (i / cell) ** 2 * (3 - (2 * i) / cell));
    for (let y = 0; y < size; y += 1) {
      const gy = Math.floor(y / cell);
      const row = gy * n;
      const nextRow = ((gy + 1) % n) * n;
      const ty = ease[y % cell];
      for (let x = 0; x < size; x += 1) {
        const gx = Math.floor(x / cell);
        const nx = (gx + 1) % n;
        const tx = ease[x % cell];
        const top = grid[row + gx] * (1 - tx) + grid[row + nx] * tx;
        const bottom = grid[nextRow + gx] * (1 - tx) + grid[nextRow + nx] * tx;
        heights[y * size + x] += (top * (1 - ty) + bottom * ty) * weight;
      }
    }
  }

  // 紙漿纖維:短短彎彎、微微凸起的線
  const fibers = Math.round((size * size) / 3000);
  for (let i = 0; i < fibers; i += 1) {
    let x = random() * size;
    let y = random() * size;
    let angle = random() * Math.PI * 2;
    const bend = (random() - 0.5) * 0.08;
    const length = 14 + random() * 34;
    for (let step = 0; step < length; step += 1) {
      const px = ((Math.round(x) % size) + size) % size;
      const py = ((Math.round(y) % size) + size) % size;
      heights[py * size + px] += 0.45;
      x += Math.cos(angle);
      y += Math.sin(angle);
      angle += bend;
    }
  }

  const relief = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    const up = ((y + size - 1) % size) * size;
    const down = ((y + 1) % size) * size;
    for (let x = 0; x < size; x += 1) {
      const slope = heights[down + ((x + 1) % size)] - heights[up + ((x + size - 1) % size)];
      // 整體壓暗一點點:紙本來就接近白色,只加亮的話看不出來
      // 再加一點凹處的陰影,不然全是同一個方向的斜紋,會像灰泥牆
      const value = slope * 0.026 + heights[y * size + x] * 0.016 - 0.02;
      relief[y * size + x] = Math.max(-0.12, Math.min(0.08, value));
    }
  }
  return relief;
}

/** 紙紋的濃淡只分這麼細一階(0–255):肉眼看不出差別,PNG 會小三成 */
const TONE_STEP = 4;

let tileCache: HTMLCanvasElement | null = null;

/** 紙紋做成一塊可以重複鋪的透明圖:亮的地方疊白、暗的地方疊黑,深色淺色的紙都能用 */
function paperTile(): HTMLCanvasElement {
  if (tileCache) return tileCache;
  const canvas = document.createElement("canvas");
  canvas.width = PAPER_TILE;
  canvas.height = PAPER_TILE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("無法產生紙紋");
  const image = ctx.createImageData(PAPER_TILE, PAPER_TILE);
  paperRelief(PAPER_TILE).forEach((value, i) => {
    const tone = value > 0 ? 255 : 0;
    image.data.set([tone, tone, tone, Math.round((Math.abs(value) * 255) / TONE_STEP) * TONE_STEP], i * 4);
  });
  ctx.putImageData(image, 0, 0);
  tileCache = canvas;
  return canvas;
}

let tileUrlCache: string | null = null;

/** 預覽用的 CSS 背景圖網址 */
export function paperTileUrl(): string {
  tileUrlCache ??= paperTile().toDataURL("image/png");
  return tileUrlCache;
}

function smallCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width));
  canvas.height = Math.max(1, Math.ceil(height));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("無法產生紙質背景");
  return { canvas, ctx };
}

/** 從一張剛截好(透明底)的圖,做出它從背面透過來時用的縮小版;頁碼署名那一列不要 */
export function makeGhost(source: HTMLCanvasElement, layout: ExportLayout): HTMLCanvasElement {
  const height = Math.max(1, source.height - layout.paddingBottom * EXPORT_IMAGE_SCALE);
  // 一次縮一半,縮兩次:一口氣縮到四分之一會漏掉細筆畫
  const half = smallCanvas(source.width / 2, height / 2);
  half.ctx.drawImage(source, 0, 0, source.width, height, 0, 0, source.width / 2, height / 2);
  const { canvas, ctx } = smallCanvas(source.width / GHOST_SHRINK, height / GHOST_SHRINK);
  ctx.drawImage(half.canvas, 0, 0, source.width / GHOST_SHRINK, height / GHOST_SHRINK);
  half.canvas.width = 0;
  return canvas;
}

/**
 * 把透明底的文字圖變成印在紙上的樣子(直接改這張 canvas,手機記憶體不夠再開一張一樣大的)。
 * ghost 是背面那一頁(makeGhost 做的),null 就只有紙紋。
 */
export function applyPaper(canvas: HTMLCanvasElement, background: string, layout: ExportLayout, ghost: HTMLCanvasElement | null): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("無法產生紙質背景");
  const { width, height } = canvas;
  // html2canvas 畫完可能還留著裁切範圍與縮放,全部退回最初的狀態(多退幾次沒有影響)
  for (let i = 0; i < 64; i += 1) ctx.restore();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;

  // 往字的底下墊:先背面的字,再底色
  ctx.globalCompositeOperation = "destination-over";
  if (ghost) {
    const { offset, fadeStart, fadeEnd } = ghostPlacement(layout, height / EXPORT_IMAGE_SCALE);
    const unit = EXPORT_IMAGE_SCALE / GHOST_SHRINK;
    const layer = smallCanvas(width / GHOST_SHRINK, height / GHOST_SHRINK);
    layer.ctx.save();
    layer.ctx.translate(layer.canvas.width, 0);
    layer.ctx.scale(-1, 1);
    layer.ctx.drawImage(ghost, 0, offset * unit);
    layer.ctx.restore();
    const fade = layer.ctx.createLinearGradient(0, fadeStart * unit, 0, fadeEnd * unit);
    fade.addColorStop(0, "#000");
    fade.addColorStop(1, "transparent");
    layer.ctx.globalCompositeOperation = "destination-in";
    layer.ctx.fillStyle = fade;
    layer.ctx.fillRect(0, 0, layer.canvas.width, layer.canvas.height);

    ctx.globalAlpha = GHOST_OPACITY;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(layer.canvas, 0, 0, layer.canvas.width * GHOST_SHRINK, layer.canvas.height * GHOST_SHRINK);
    ctx.globalAlpha = 1;
    layer.canvas.width = 0;
  }
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);

  // 紙紋蓋在最上面:字也會跟著有一點斑駁,像印在紙上
  ctx.globalCompositeOperation = "source-over";
  const pattern = ctx.createPattern(paperTile(), "repeat");
  if (pattern) {
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, width, height);
  }
}
