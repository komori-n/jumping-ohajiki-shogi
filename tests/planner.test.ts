import { beforeAll, describe, expect, it } from 'vitest';
import { DIFFICULTIES, mulberry32, planShot, quickShot, scoreOutcome, simulateShot } from '../src/ai/planner';
import { CPU, PLAYER } from '../src/world/layout';
import { TableWorld, initPhysics, type Rapier } from '../src/world/physics';

let R: Rapier;
// No time budget, so results do not depend on machine speed.
const HARD = { ...DIFFICULTIES.hard, budgetMs: Infinity };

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
    // Near-duplicate finalists are merged, so the robust stage may check fewer.
    expect(result.evaluated).toBeGreaterThan(d.candidates);
    expect(result.evaluated).toBeLessThanOrEqual(d.candidates + d.robustTop * d.robustSamples);
    tw.free();
  });

  it('つよい also simulates enemy replies to its best candidates', () => {
    const tw = TableWorld.create(R);
    for (let i = 0; i < 90; i++) tw.step();
    const d = HARD;
    const result = planShot(R, tw.snapshot(), d, 3);
    expect(result.evaluated).toBeGreaterThan(d.candidates + d.robustTop * d.robustSamples);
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

describe('quick shot (slow devices)', () => {
  it('jumps an own piece into the enemy camp without simulating', () => {
    const base = TableWorld.create(R);
    for (let i = 0; i < 90; i++) base.step();
    const snap = base.snapshot();
    base.free();
    let taken = 0;
    for (let seed = 0; seed < 10; seed++) {
      const tw = TableWorld.fromSnapshot(R, snap);
      const shot = quickShot(tw, CPU, mulberry32(seed))!;
      expect(tw.pieces[shot.pieceId].owner).toBe(CPU);
      expect(shot.power).toBeGreaterThanOrEqual(0.3);
      expect(shot.power).toBeLessThanOrEqual(0.95);
      const before = tw.remaining()[PLAYER];
      simulateShot(tw, shot);
      taken += before - tw.remaining()[PLAYER];
      tw.free();
    }
    // About one piece every other shot from the opening position.
    expect(taken).toBeGreaterThanOrEqual(2);
  });
});

describe('CPU tactics (つよい)', () => {
  const setup = async () => {
    const { Vector3 } = await import('three');
    const { BOARD_FRAMES, boardUnder, toLocal } = await import('../src/world/layout');
    const tw = TableWorld.create(R);
    for (let i = 0; i < 90; i++) tw.step();
    return { Vector3, BOARD_FRAMES, boardUnder, toLocal, tw };
  };

  it('opens the king lane on the first move or launches the king', async () => {
    const { tw, BOARD_FRAMES, toLocal } = await setup();
    const snap = tw.snapshot();
    for (let seed = 1; seed < 4; seed++) {
      const { shot } = planShot(R, snap, HARD, seed);
      const piece = tw.pieces[shot!.pieceId];
      const l = toLocal(BOARD_FRAMES[CPU], tw.position(piece.id)!);
      // The king (centre file) or the piece in front of it (the 5-7 pawn).
      expect(Math.abs(l.x)).toBeLessThan(1);
    }
    tw.free();
  });

  it('in the endgame it retreats exposed pieces to the top rows or strikes with the king', async () => {
    const { tw, Vector3, BOARD_FRAMES, boardUnder, toLocal } = await setup();
    const cpuPieces = tw.pieces.filter((p) => p.owner === CPU && p.kind !== 'K');
    const pawn = cpuPieces.find((p) => p.kind === 'P')!;
    const keep = new Set([pawn.id, cpuPieces.find((p) => p.kind === 'R')!.id, cpuPieces.find((p) => p.kind === 'G')!.id]);
    for (const p of cpuPieces) if (!keep.has(p.id)) tw.removePiece(p.id);
    tw.body(pawn.id)!.setTranslation(new Vector3(-9, 0.6, 17).applyMatrix4(BOARD_FRAMES[CPU].matrix), true);
    for (let i = 0; i < 120; i++) tw.step();
    const snap = tw.snapshot();
    for (let seed = 100; seed < 104; seed++) {
      const { shot } = planShot(R, snap, HARD, seed);
      if (tw.pieces[shot!.pieceId].kind === 'K') continue;
      // Any other piece is moved only to safety in the top two ranks of its own board (a
      // move to the middle ranks gains nothing), away from the centre lane.
      const sim = TableWorld.fromSnapshot(R, snap);
      simulateShot(sim, shot!);
      const pos = sim.position(shot!.pieceId)!;
      expect(boardUnder(pos)).toBe(CPU);
      const l = toLocal(BOARD_FRAMES[CPU], pos);
      expect(l.z).toBeLessThan(-10.5);
      expect(Math.abs(l.x)).toBeGreaterThan(6);
      sim.free();
    }
    tw.free();
  });

  it('does not count a retreat as defence while the enemy king is already inside', async () => {
    const { tw, Vector3, BOARD_FRAMES } = await setup();
    const cpuPieces = tw.pieces.filter((p) => p.owner === CPU && p.kind !== 'K');
    const pawn = cpuPieces.find((p) => p.kind === 'P')!;
    const keep = new Set([pawn.id, cpuPieces.find((p) => p.kind === 'R')!.id, cpuPieces.find((p) => p.kind === 'G')!.id]);
    for (const p of cpuPieces) if (!keep.has(p.id)) tw.removePiece(p.id);
    const f = BOARD_FRAMES[CPU];
    // The player's king sits in the top rows of the CPU board.
    const raider = tw.body(tw.pieces.find((p) => p.owner === PLAYER && p.kind === 'K')!.id)!;
    raider.setTranslation(new Vector3(8, 1, -12).applyMatrix4(f.matrix), true);
    raider.setRotation(f.quaternion, true);
    const place = (z: number) => {
      tw.body(pawn.id)!.setTranslation(new Vector3(-12, 0.6, z).applyMatrix4(f.matrix), true);
      tw.body(pawn.id)!.setRotation(f.quaternion, true);
      for (let i = 0; i < 120; i++) tw.step();
      return scoreOutcome(tw.pieces.map((p) => ({ out: p.out })), tw, CPU);
    };
    // Low in the camp versus tucked into the top rows: the same score.
    expect(place(-11)).toBeCloseTo(place(14), 3);
    const snap = tw.snapshot();
    for (let seed = 200; seed < 203; seed++) expect(planShot(R, snap, HARD, seed).shot!.category).not.toBe('retreat');
    tw.free();
  });

  it('pushes an invading king off its board instead of passing', async () => {
    const { tw, Vector3, BOARD_FRAMES } = await setup();
    const f = BOARD_FRAMES[CPU];
    const cpuPieces = tw.pieces.filter((p) => p.owner === CPU && p.kind !== 'K');
    const pawns = cpuPieces.filter((p) => p.kind === 'P').slice(0, 3);
    for (const p of cpuPieces) if (!pawns.includes(p)) tw.removePiece(p.id);
    // Two pawns stacked on one file, one more on the side.
    [[-3, 0], [-3, 6], [10, 2]].forEach(([x, z], i) => {
      tw.body(pawns[i].id)!.setTranslation(new Vector3(x, 0.6, z).applyMatrix4(f.matrix), true);
      tw.body(pawns[i].id)!.setRotation(f.quaternion, true);
    });
    for (const p of tw.pieces.filter((p) => p.owner === PLAYER && p.kind !== 'K').slice(4)) tw.removePiece(p.id);
    const raider = tw.pieces.find((p) => p.owner === PLAYER && p.kind === 'K')!;
    tw.body(raider.id)!.setTranslation(new Vector3(0, 1, -12).applyMatrix4(f.matrix), true);
    tw.body(raider.id)!.setRotation(f.quaternion, true);
    for (let i = 0; i < 150; i++) tw.step();
    const snap = tw.snapshot();
    for (let seed = 300; seed < 303; seed++) {
      const { shot } = planShot(R, snap, HARD, seed);
      const sim = TableWorld.fromSnapshot(R, snap);
      const before = sim.remaining()[PLAYER];
      simulateShot(sim, shot!);
      // Either the intruder is gone or the shot took pieces: never a quiet move.
      expect(sim.pieces[raider.id].out || sim.remaining()[PLAYER] < before).toBe(true);
      sim.free();
    }
    tw.free();
  });

  it('keeps raiding with its king once it sits in the enemy camp', async () => {
    const { tw, Vector3, BOARD_FRAMES } = await setup();
    const king = tw.pieces.find((p) => p.owner === CPU && p.kind === 'K')!;
    const body = tw.body(king.id)!;
    body.setTranslation(new Vector3(0, 1, -12).applyMatrix4(BOARD_FRAMES[PLAYER].matrix), true);
    body.setRotation(BOARD_FRAMES[PLAYER].quaternion, true);
    for (let i = 0; i < 120; i++) tw.step();
    const snap = tw.snapshot();
    const { shot } = planShot(R, snap, HARD, 5);
    expect(shot!.pieceId).toBe(king.id);
    tw.free();
  });
});
