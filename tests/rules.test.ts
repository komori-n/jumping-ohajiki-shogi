import { describe, expect, it } from 'vitest';
import { decideOutcome, nextFlipped, ownerOf } from '../src/game/rules';
import { CPU, PLAYER } from '../src/world/layout';

const alive = { out: false, flipped: false };

describe('rules', () => {
  it('flips only when clearly face-down and keeps state on edge', () => {
    expect(nextFlipped(false, -0.9)).toBe(true);
    expect(nextFlipped(true, 0.9)).toBe(false);
    expect(nextFlipped(true, 0.1)).toBe(true);
    expect(nextFlipped(false, -0.1)).toBe(false);
  });

  it('gives a flipped piece to the opponent', () => {
    expect(ownerOf(PLAYER, false)).toBe(PLAYER);
    expect(ownerOf(PLAYER, true)).toBe(CPU);
    expect(ownerOf(CPU, true)).toBe(PLAYER);
  });

  it('continues while both kings survive', () => {
    expect(decideOutcome([alive, alive])).toBeNull();
  });

  it('loses when the own king falls, even by own shot', () => {
    expect(decideOutcome([{ out: true, flipped: false }, alive])).toEqual({ kind: 'win', winner: CPU });
    expect(decideOutcome([alive, { out: true, flipped: false }])).toEqual({ kind: 'win', winner: PLAYER });
  });

  it('loses when the own king is turned face-down', () => {
    expect(decideOutcome([alive, { out: false, flipped: true }])).toEqual({ kind: 'win', winner: PLAYER });
  });

  it('is a draw when both kings are lost in one shot', () => {
    expect(decideOutcome([{ out: true, flipped: false }, { out: false, flipped: true }])).toEqual({ kind: 'draw' });
  });
});
