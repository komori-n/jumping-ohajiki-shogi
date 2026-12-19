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
