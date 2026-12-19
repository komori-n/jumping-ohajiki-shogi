import type { Side } from '../world/layout';

export type Outcome = { kind: 'win'; winner: Side } | { kind: 'draw' };

/**
 * Decides the game from the number of non-king pieces each side still has on the boards.
 * Kings never decide the game: a fallen king respawns in its camp.
 */
export function decideOutcome(remaining: readonly [number, number]): Outcome | null {
  const empty0 = remaining[0] === 0;
  const empty1 = remaining[1] === 0;
  if (empty0 && empty1) return { kind: 'draw' };
  if (empty0) return { kind: 'win', winner: 1 };
  if (empty1) return { kind: 'win', winner: 0 };
  return null;
}
