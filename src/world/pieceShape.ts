import type { PieceSpec } from '../game/pieces';

export interface Point2 {
  x: number;
  z: number;
}

/**
 * Pentagon outline of a shogi piece in its local xz plane. The tip points to -z.
 * Vertices are in counter-clockwise order when seen from +y.
 */
export function pieceOutline(spec: PieceSpec): Point2[] {
  const w = spec.width;
  const l = spec.length;
  return [
    { x: 0, z: -l / 2 },
    { x: -0.42 * w, z: -l / 2 + 0.3 * l },
    { x: -0.5 * w, z: l / 2 },
    { x: 0.5 * w, z: l / 2 },
    { x: 0.42 * w, z: -l / 2 + 0.3 * l },
  ];
}

/** Flat vertex list (x, y, z, ...) of the convex prism used for collision. */
export function pieceHullPoints(spec: PieceSpec): Float32Array {
  const outline = pieceOutline(spec);
  const half = spec.thickness / 2;
  const pts: number[] = [];
  for (const y of [half, -half]) {
    for (const p of outline) pts.push(p.x, y, p.z);
  }
  return new Float32Array(pts);
}
