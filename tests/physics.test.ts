import { beforeAll, describe, expect, it } from 'vitest';
import { INITIAL_PLACEMENT } from '../src/game/pieces';
import { BOARD_FRAMES, CPU, PLAYER, boardUnder, toLocal } from '../src/world/layout';
import { TableWorld, initPhysics, quat, surfaceDirection, type Rapier } from '../src/world/physics';

let R: Rapier;

beforeAll(async () => {
  R = await initPhysics();
});

function simulate(tw: TableWorld, seconds: number): void {
  const steps = Math.round(seconds * 120);
  for (let i = 0; i < steps; i++) {
    tw.step();
    tw.collectFallen();
  }
}

/** Id of the player's piece on the given square. */
function pieceAt(file: number, rank: number, side = PLAYER): number {
  const index = INITIAL_PLACEMENT.findIndex((p) => p.file === file && p.rank === rank);
  return side * INITIAL_PLACEMENT.length + index;
}

describe('table physics', () => {
  it('keeps the initial position at rest on the 30 degree slope', () => {
    const tw = TableWorld.create(R);
    const before = tw.pieces.map((p) => tw.position(p.id)!.clone());
    simulate(tw, 3);
    for (const p of tw.pieces) {
      expect(p.out).toBe(false);
      const moved = tw.position(p.id)!.distanceTo(before[p.id]);
      expect(moved).toBeLessThan(0.3);
    }
    expect(tw.isSettled()).toBe(true);
    expect(tw.resolve()).toEqual([]);
    expect(tw.remaining()).toEqual([19, 19]);
    tw.free();
  });

  it('launches a pawn off the ramp onto the opponent board', () => {
    const tw = TableWorld.create(R);
    simulate(tw, 0.5);
    // 5th-file pawn would hit nothing but the opponent's camp; use the 1st-file pawn.
    const id = pieceAt(1, 7);
    tw.flick(id, surfaceDirection(PLAYER, 0), 0.65);
    let landedOnCpuBoard = false;
    for (let i = 0; i < 120 * 4; i++) {
      tw.step();
      tw.collectFallen();
      const pos = tw.position(id);
      if (pos && boardUnder(pos) === CPU) landedOnCpuBoard = true;
    }
    expect(landedOnCpuBoard).toBe(true);
    tw.free();
  });

  it('restores a snapshot deterministically', () => {
    const tw = TableWorld.create(R);
    simulate(tw, 0.2);
    const snap = tw.snapshot();
    const run = (w: TableWorld) => {
      w.flick(pieceAt(5, 7), surfaceDirection(PLAYER, 0.1), 0.9);
      simulate(w, 2);
      return w.position(pieceAt(5, 7))?.toArray() ?? null;
    };
    const a = TableWorld.fromSnapshot(R, snap);
    const b = TableWorld.fromSnapshot(R, snap);
    expect(run(a)).toEqual(run(b));
    a.free();
    b.free();
    tw.free();
  });
});

describe('king respawn', () => {
  it('returns a fallen king to its starting square', () => {
    const tw = TableWorld.create(R);
    simulate(tw, 0.3);
    const king = pieceAt(5, 9);
    const start = tw.position(king)!.clone();
    tw.removePiece(king);
    expect(tw.respawnKing(PLAYER)).toBe(true);
    expect(tw.pieces[king].out).toBe(false);
    expect(tw.position(king)!.distanceTo(start)).toBeLessThan(0.5);
    expect(tw.respawnKing(PLAYER)).toBe(false);
    tw.free();
  });

  it('uses the nearest free square when the start square is taken', () => {
    const tw = TableWorld.create(R);
    simulate(tw, 0.3);
    const king = pieceAt(5, 9);
    const start = tw.position(king)!.clone();
    tw.removePiece(king);
    // Move a pawn onto the king's square.
    tw.body(pieceAt(5, 7))!.setTranslation(start, true);
    expect(tw.respawnKing(PLAYER)).toBe(true);
    const pos = tw.position(king)!;
    expect(pos.distanceTo(start)).toBeGreaterThan(3);
    expect(boardUnder(pos)).toBe(PLAYER);
    tw.free();
  });
});

describe('trajectory guide', () => {
  it('predicts the landing point of a jump within a few centimeters', async () => {
    const { TrajectoryProbe } = await import('../src/game/predict');
    const tw = TableWorld.create(R);
    simulate(tw, 0.5);
    const id = pieceAt(1, 7);
    const dir = surfaceDirection(PLAYER, 0);
    const body = tw.body(id)!;
    const path = new TrajectoryProbe(R).predict('P', tw.position(id)!, quat(body.rotation()), PLAYER, dir, 0.62);
    const predicted = path[path.length - 1];
    tw.flick(id, dir, 0.62);
    let landing = null;
    for (let i = 0; i < 120 * 3 && !landing; i++) {
      tw.step();
      const pos = tw.position(id);
      if (pos && boardUnder(pos) === CPU && toLocal(BOARD_FRAMES[CPU], pos).y < 1.2) landing = pos;
    }
    expect(landing).not.toBeNull();
    expect(landing!.distanceTo(predicted)).toBeLessThan(3);
    tw.free();
  });
});
