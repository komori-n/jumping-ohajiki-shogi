import { Quaternion, Vector3 } from 'three';
import type { PieceSpec } from '../game/pieces';

export interface Point2 {
  x: number;
  z: number;
}

/** Thickness at the tip relative to the base: pieces are wedges, thick at the back. */
export const TIP_RATIO = 0.55;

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

/** Half thickness at local z: both faces slope symmetrically toward the tip. */
export function halfThickness(spec: PieceSpec, z: number): number {
  const t = (z + spec.length / 2) / spec.length;
  return (spec.thickness / 2) * (TIP_RATIO + (1 - TIP_RATIO) * t);
}

/** Slope of each face along z (dy/dz). */
export function faceSlope(spec: PieceSpec): number {
  return ((spec.thickness / 2) * (1 - TIP_RATIO)) / spec.length;
}

/** Local rotation that lays the piece flat on its bottom face. */
export function restRotation(spec: PieceSpec): Quaternion {
  return new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.atan(faceSlope(spec)));
}

/** Height of the piece center above the surface when lying flat. */
export function restHeight(spec: PieceSpec): number {
  const b = faceSlope(spec);
  return halfThickness(spec, 0) / Math.sqrt(1 + b * b);
}

/** Flat vertex list (x, y, z, ...) of the convex wedge used for collision. */
export function pieceHullPoints(spec: PieceSpec): Float32Array {
  const pts: number[] = [];
  for (const sign of [1, -1]) {
    for (const p of pieceOutline(spec)) pts.push(p.x, sign * halfThickness(spec, p.z), p.z);
  }
  return new Float32Array(pts);
}
