import type { Side } from '../world/layout';

export type PieceKind = 'K' | 'R' | 'B' | 'G' | 'S' | 'N' | 'L' | 'P';

export interface PieceSpec {
  /** Front-face label (two characters stacked vertically). */
  front: string;
  /** Back-face label; empty for pieces with a blank back. */
  back: string;
  width: number;
  length: number;
  /** Thickness at the base; the piece tapers toward the tip (see pieceShape.ts). */
  thickness: number;
  /** Rough value used by the CPU evaluation. */
  value: number;
}

export const PIECE_SPECS: Record<PieceKind, PieceSpec> = {
  K: { front: '王将', back: '', width: 2.9, length: 3.2, thickness: 0.78, value: 0 },
  R: { front: '飛車', back: '龍王', width: 2.75, length: 3.05, thickness: 0.74, value: 10 },
  B: { front: '角行', back: '龍馬', width: 2.75, length: 3.05, thickness: 0.74, value: 9 },
  G: { front: '金将', back: '', width: 2.6, length: 2.9, thickness: 0.7, value: 6 },
  S: { front: '銀将', back: '成銀', width: 2.6, length: 2.9, thickness: 0.7, value: 5 },
  N: { front: '桂馬', back: '成桂', width: 2.38, length: 2.7, thickness: 0.65, value: 4 },
  L: { front: '香車', back: '成香', width: 2.28, length: 2.65, thickness: 0.63, value: 3 },
  P: { front: '歩兵', back: 'と', width: 2.12, length: 2.45, thickness: 0.6, value: 1 },
};

/** The CPU's king uses the traditional 玉将 label. */
export function frontLabel(kind: PieceKind, side: Side): string {
  return kind === 'K' && side === 1 ? '玉将' : PIECE_SPECS[kind].front;
}

export interface Placement {
  kind: PieceKind;
  file: number;
  rank: number;
}

/** Standard initial placement from the owner's point of view (ranks 7..9). */
export const INITIAL_PLACEMENT: readonly Placement[] = (() => {
  const back: PieceKind[] = ['L', 'N', 'S', 'G', 'K', 'G', 'S', 'N', 'L'];
  const list: Placement[] = [];
  for (let file = 1; file <= 9; file++) {
    list.push({ kind: back[file - 1], file, rank: 9 });
    list.push({ kind: 'P', file, rank: 7 });
  }
  list.push({ kind: 'R', file: 2, rank: 8 });
  list.push({ kind: 'B', file: 8, rank: 8 });
  return list;
})();
