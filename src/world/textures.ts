// Procedural canvas textures: wood grain, board grid, and piece faces.
import { CanvasTexture, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import { mulberry32 } from '../ai/planner';

export const FONT_FAMILY = '"Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", serif';

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas is not available');
  return [c, ctx];
}

function toTexture(c: HTMLCanvasElement, srgb = true): Texture {
  const t = new CanvasTexture(c);
  if (srgb) t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Paints wood grain over the whole context. */
function paintWood(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  light: string,
  dark: string,
  seed: number,
  lines = 70,
): void {
  const rand = mulberry32(seed);
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, light);
  g.addColorStop(1, dark);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.globalAlpha = 0.12;
  for (let i = 0; i < lines; i++) {
    const y0 = rand() * h;
    const amp = 2 + rand() * 6;
    const freq = 0.004 + rand() * 0.01;
    ctx.strokeStyle = rand() < 0.5 ? dark : '#5a3510';
    ctx.lineWidth = 0.6 + rand() * 2.2;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 8) {
      const y = y0 + Math.sin(x * freq + i) * amp;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

export function woodTexture(seed: number, light = '#f2c879', dark = '#c98d3e'): Texture {
  const [c, ctx] = canvas(512, 512);
  paintWood(ctx, 512, 512, light, dark, seed);
  const t = toTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  return t;
}

/**
 * Board top: wood with the 9x9 grid. Returns the color map and an emissive map so the grid
 * lines glow in the owner's neon color.
 */
export function boardTopTextures(
  seed: number,
  cellX: number,
  cellZ: number,
  width: number,
  depth: number,
): { map: Texture; emissive: Texture } {
  const scale = 1024 / depth;
  const W = Math.round(width * scale);
  const H = 1024;
  const [c, ctx] = canvas(W, H);
  paintWood(ctx, W, H, '#ffd98a', '#e0a24c', seed, 110);
  const [e, ectx] = canvas(W, H);
  ectx.fillStyle = '#000';
  ectx.fillRect(0, 0, W, H);
  const gx = cellX * 9 * scale;
  const gz = cellZ * 9 * scale;
  const x0 = (W - gx) / 2;
  const z0 = (H - gz) / 2;
  for (const [g, color, width] of [
    [ctx, '#3b2208', 3],
    [ectx, '#ffffff', 4],
  ] as const) {
    g.strokeStyle = color;
    g.lineWidth = width;
    for (let i = 0; i <= 9; i++) {
      g.beginPath();
      g.moveTo(x0 + i * cellX * scale, z0);
      g.lineTo(x0 + i * cellX * scale, z0 + gz);
      g.stroke();
      g.beginPath();
      g.moveTo(x0, z0 + i * cellZ * scale);
      g.lineTo(x0 + gx, z0 + i * cellZ * scale);
      g.stroke();
    }
    g.fillStyle = color;
    for (const [i, j] of [
      [3, 3],
      [6, 3],
      [3, 6],
      [6, 6],
    ]) {
      g.beginPath();
      g.arc(x0 + i * cellX * scale, z0 + j * cellZ * scale, 7, 0, Math.PI * 2);
      g.fill();
    }
  }
  return { map: toTexture(c), emissive: toTexture(e) };
}

export interface FaceStyle {
  light: string;
  dark: string;
  border: string;
  /** Piece outline in texture space (0..1, y down; tip at the top). */
  outline: { x: number; y: number }[];
}

/** Face of a piece: owner-tinted wood with the label written vertically; the top of the canvas is the tip. */
export function pieceFaceTexture(label: string, promoted: boolean, seed: number, style: FaceStyle): Texture {
  const S = 256;
  const [c, ctx] = canvas(S, S);
  paintWood(ctx, S, S, style.light, style.dark, seed, 30);
  // Thick owner-colored rim along the pentagon edges.
  ctx.strokeStyle = style.border;
  ctx.lineWidth = 34;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  style.outline.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x * S, p.y * S) : ctx.lineTo(p.x * S, p.y * S)));
  ctx.closePath();
  ctx.stroke();
  if (label.length > 0) {
    ctx.fillStyle = promoted ? '#d4001c' : '#140a02';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (label.length === 1) {
      ctx.font = `900 128px ${FONT_FAMILY}`;
      ctx.fillText(label, S / 2, S * 0.6);
    } else {
      ctx.font = `900 86px ${FONT_FAMILY}`;
      ctx.fillText(label[0], S / 2, S * 0.45);
      ctx.fillText(label[1], S / 2, S * 0.78);
    }
  } else {
    // Blank back: a small star so the side is still recognizable.
    ctx.fillStyle = style.border;
    ctx.font = `900 70px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('★', S / 2, S * 0.62);
  }
  return toTexture(c);
}

/** Soft round sprite used for particles. */
export function glowSprite(): Texture {
  const S = 64;
  const [c, ctx] = canvas(S, S);
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.3, 'rgba(255,255,255,0.8)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  return toTexture(c, false);
}

/** Gold crown on a transparent background, outlined in the owner colour (king marker). */
export function crownTexture(outline: string): Texture {
  const S = 128;
  const [c, ctx] = canvas(S, S);
  const pts: [number, number][] = [
    [14, 92], [8, 34], [38, 62], [64, 18], [90, 62], [120, 34], [114, 92],
  ];
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const [x, y] of pts.slice(1)) ctx.lineTo(x, y);
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  path();
  ctx.lineWidth = 16;
  ctx.strokeStyle = outline;
  ctx.stroke();
  const g = ctx.createLinearGradient(0, 18, 0, 108);
  g.addColorStop(0, '#fff6a8');
  g.addColorStop(0.5, '#ffd21f');
  g.addColorStop(1, '#ff9d00');
  path();
  ctx.fillStyle = g;
  ctx.fill();
  // Band and jewels.
  ctx.fillStyle = outline;
  ctx.fillRect(12, 92, 104, 18);
  ctx.fillStyle = '#ffd21f';
  ctx.fillRect(16, 95, 96, 12);
  for (const [x, y, r] of [[64, 18, 8], [8, 34, 7], [120, 34, 7], [64, 70, 9]] as const) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = outline;
    ctx.stroke();
  }
  return toTexture(c);
}
