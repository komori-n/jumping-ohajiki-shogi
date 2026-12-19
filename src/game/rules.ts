import type { Side } from '../world/layout';

/** |cos| below this means the piece rests on its edge; its face state is kept unchanged. */
export const EDGE_THRESHOLD = 0.3;

/**
 * Updates the flipped flag from the dot product between the piece's local up axis and the
 * normal of the surface it rests on (world up when it is not on a board).
 */
export function nextFlipped(prevFlipped: boolean, upDot: number): boolean {
  if (upDot <= -EDGE_THRESHOLD) return true;
  if (upDot >= EDGE_THRESHOLD) return false;
  return prevFlipped;
}

/** A piece turned face-down defects to the opponent. */
export function ownerOf(initialOwner: Side, flipped: boolean): Side {
  return (flipped ? 1 - initialOwner : initialOwner) as Side;
}

export interface KingState {
  out: boolean;
  flipped: boolean;
}

export type Outcome = { kind: 'win'; winner: Side } | { kind: 'draw' };

/** A side loses when its king has fallen off the boards or ended face-down. */
export function kingLost(king: KingState): boolean {
  return king.out || king.flipped;
}

/** Decides the game after a shot has settled; null while both kings survive. */
export function decideOutcome(kings: readonly [KingState, KingState]): Outcome | null {
  const lost0 = kingLost(kings[0]);
  const lost1 = kingLost(kings[1]);
  if (lost0 && lost1) return { kind: 'draw' };
  if (lost0) return { kind: 'win', winner: 1 };
  if (lost1) return { kind: 'win', winner: 0 };
  return null;
}
