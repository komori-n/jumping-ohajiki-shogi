import { describe, expect, it } from 'vitest';
import { decideOutcome } from '../src/game/rules';
import { CPU, PLAYER } from '../src/world/layout';

describe('rules', () => {
  it('continues while both sides keep non-king pieces', () => {
    expect(decideOutcome([19, 1])).toBeNull();
  });

  it('wins when all opposing non-king pieces are gone', () => {
    expect(decideOutcome([3, 0])).toEqual({ kind: 'win', winner: PLAYER });
    expect(decideOutcome([0, 5])).toEqual({ kind: 'win', winner: CPU });
  });

  it('is a draw when both sides are wiped out in one shot', () => {
    expect(decideOutcome([0, 0])).toEqual({ kind: 'draw' });
  });
});
