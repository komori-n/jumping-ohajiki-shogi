import { beforeAll, describe, expect, it } from 'vitest';
import { DIFFICULTIES, planShot } from '../src/ai/planner';
import { CPU } from '../src/world/layout';
import { TableWorld, initPhysics, type Rapier } from '../src/world/physics';

let R: Rapier;

beforeAll(async () => {
  R = await initPhysics();
});

describe('CPU planner', () => {
  it('returns a shot with one of its own pieces', () => {
    const tw = TableWorld.create(R);
    const snap = tw.snapshot();
    const result = planShot(R, snap, DIFFICULTIES.normal, 42);
    expect(result.shot).not.toBeNull();
    expect(tw.pieces[result.shot!.pieceId].owner).toBe(CPU);
    const d = DIFFICULTIES.normal;
    expect(result.evaluated).toBe(d.candidates + d.robustTop * d.robustSamples);
    tw.free();
  });

  it('is deterministic for the same seed', () => {
    const tw = TableWorld.create(R);
    const snap = tw.snapshot();
    const a = planShot(R, snap, DIFFICULTIES.easy, 7);
    const b = planShot(R, snap, DIFFICULTIES.easy, 7);
    expect(a).toEqual(b);
    tw.free();
  });
});

describe('CPU tactics (つよい)', () => {
  it('in the endgame it rescues exposed pieces or strikes with the king only', async () => {
    const { Vector3 } = await import('three');
    const { BOARD_FRAMES } = await import('../src/world/layout');
    const tw = TableWorld.create(R);
    for (let i = 0; i < 90; i++) tw.step();
    const cpuPieces = tw.pieces.filter((p) => p.owner === CPU && p.kind !== 'K');
    const pawn = cpuPieces.find((p) => p.kind === 'P')!;
    const keep = new Set([pawn.id, cpuPieces.find((p) => p.kind === 'R')!.id, cpuPieces.find((p) => p.kind === 'G')!.id]);
    for (const p of cpuPieces) if (!keep.has(p.id)) tw.removePiece(p.id);
    tw.body(pawn.id)!.setTranslation(new Vector3(-9, 0.6, 17).applyMatrix4(BOARD_FRAMES[CPU].matrix), true);
    for (let i = 0; i < 120; i++) tw.step();
    const snap = tw.snapshot();
    for (let seed = 100; seed < 104; seed++) {
      const { shot } = planShot(R, snap, DIFFICULTIES.hard, seed);
      const piece = tw.pieces[shot!.pieceId];
      // Attacks use the king; any other piece is moved only to get it away from an edge.
      if (piece.kind !== 'K') expect(shot!.power).toBeLessThan(0.45);
    }
    tw.free();
  });
});
