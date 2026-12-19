import { beforeAll, describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { mulberry32 } from '../src/ai/planner';
import { INITIAL_PLACEMENT, PIECE_SPECS, type PieceKind } from '../src/game/pieces';
import { pieceOutline, restHeight, restRotation } from '../src/world/pieceShape';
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

describe('collisions', () => {
  // Places a lone shooter and target side by side (with yaw) on the player's board.
  const pair = (shooter: 'K' | 'P', target: 'K' | 'P', gap: number, yawS: number, yawT: number, z: number) => {
    const tw = TableWorld.create(R);
    const s = tw.pieces.find((p) => p.owner === PLAYER && p.kind === shooter)!;
    const t = tw.pieces.find((p) => p.owner === PLAYER && p.kind === target && p.id !== s.id)!;
    for (const p of tw.pieces) if (p.id !== s.id && p.id !== t.id) tw.removePiece(p.id);
    const f = BOARD_FRAMES[PLAYER];
    const place = (id: number, kind: 'K' | 'P', x: number, yaw: number) => {
      const q = f.quaternion.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw)).multiply(restRotation(PIECE_SPECS[kind]));
      tw.body(id)!.setTranslation(new Vector3(x, restHeight(PIECE_SPECS[kind]) + 0.02, z).applyMatrix4(f.matrix), true);
      tw.body(id)!.setRotation(q, true);
    };
    place(s.id, shooter, -6, yawS);
    place(t.id, target, -6 + (PIECE_SPECS[shooter].width + PIECE_SPECS[target].width) / 2 + gap, yawT);
    simulate(tw, 2.5);
    return { tw, s: s.id, t: t.id, f };
  };

  it('a full-power flick into a neighbour never passes through it', () => {
    // Cases that tunnelled with a 2 cm soft-CCD distance (a full-power piece moves 3.75 cm
    // per step).
    for (const [shooter, target, gap, yawS, yawT, z, power] of [
      ['K', 'P', 1.92, -0.53, 0.11, 13.1, 0.85],
      ['K', 'P', 1.94, -0.07, 0.15, -5.3, 0.85],
      ['P', 'K', 2.14, -0.22, 0.51, -7.6, 1],
      ['P', 'P', 2.19, 0.09, -0.06, -4.6, 0.85],
    ] as const) {
      const { tw, s, t, f } = pair(shooter, target, gap, yawS, yawT, z);
      const sp = tw.position(s)!;
      const tp = tw.position(t)!.clone();
      const dir = tp.clone().sub(sp);
      dir.addScaledVector(f.normal, -dir.dot(f.normal)).normalize();
      tw.flick(s, dir, power);
      simulate(tw, 0.5);
      const moved = tw.position(t) ? tw.position(t)!.distanceTo(tp) : Infinity;
      expect(moved).toBeGreaterThan(0.3);
      tw.free();
    }
  });

  it('a full-power flick at a touching neighbour hits it from any heading and yaw', () => {
    // Furthest extent of a yawed piece outline along the unit board direction (dx, dz).
    const support = (kind: PieceKind, yaw: number, dx: number, dz: number) =>
      Math.max(
        ...pieceOutline(PIECE_SPECS[kind]).map(
          (p) => (p.x * Math.cos(yaw) + p.z * Math.sin(yaw)) * dx + (-p.x * Math.sin(yaw) + p.z * Math.cos(yaw)) * dz,
        ),
      );
    const kinds: PieceKind[] = ['K', 'R', 'G', 'S', 'N', 'L', 'P'];
    const rand = mulberry32(77);
    const f = BOARD_FRAMES[PLAYER];
    const misses: string[] = [];
    for (let trial = 0; trial < 120; trial++) {
      const sk = kinds[Math.floor(rand() * kinds.length)];
      const tk = kinds[Math.floor(rand() * kinds.length)];
      const yawS = rand() * Math.PI * 2;
      const yawT = rand() * Math.PI * 2;
      const heading = rand() * Math.PI * 2;
      const gap = 0.1 + rand() * 1.4;
      const z = -10 + rand() * 22;
      const tw = TableWorld.create(R);
      const s = tw.pieces.find((p) => p.owner === PLAYER && p.kind === sk)!;
      const t = tw.pieces.find((p) => p.kind === tk && p.id !== s.id)!;
      for (const p of tw.pieces) if (p.id !== s.id && p.id !== t.id) tw.removePiece(p.id);
      const dx = Math.sin(heading);
      const dz = -Math.cos(heading);
      const reach = support(sk, yawS, dx, dz) + support(tk, yawT, -dx, -dz) + gap;
      const place = (id: number, kind: PieceKind, x: number, zz: number, yaw: number) => {
        const q = f.quaternion
          .clone()
          .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw))
          .multiply(restRotation(PIECE_SPECS[kind]));
        tw.body(id)!.setTranslation(new Vector3(x, restHeight(PIECE_SPECS[kind]) + 0.01, zz).applyMatrix4(f.matrix), true);
        tw.body(id)!.setRotation(q, true);
      };
      place(s.id, sk, 0, z, yawS);
      place(t.id, tk, dx * reach, z + dz * reach, yawT);
      for (let i = 0; i < 60; i++) tw.step();
      const sp = tw.position(s.id);
      const tp = tw.position(t.id)?.clone();
      if (sp && tp) {
        const dir = tp.clone().sub(sp);
        dir.addScaledVector(f.normal, -dir.dot(f.normal)).normalize();
        tw.flick(s.id, dir, 1);
        for (let i = 0; i < 60; i++) tw.step();
        const moved = tw.position(t.id)?.distanceTo(tp) ?? Infinity;
        if (moved < 0.3) misses.push(`#${trial} ${sk}->${tk}`);
      }
      tw.free();
    }
    expect(misses).toEqual([]);
  });

  it('a piece sliding past with a small clearance does not drag its neighbour', () => {
    for (const gap of [0.3, 1.0]) {
      const { tw, s, t, f } = pair('P', 'P', gap, 0, 0, 0);
      const before = tw.position(t)!.clone();
      // Slide uphill from below, passing the target on its side.
      tw.body(s)!.setTranslation(tw.position(s)!.clone().add(new Vector3(0, 0, 10).applyQuaternion(f.quaternion)), true);
      tw.body(t)!.setTranslation(before, true);
      simulate(tw, 0.25);
      const start = tw.position(t)!.clone();
      tw.flick(s, surfaceDirection(PLAYER, 0), 1);
      simulate(tw, 2);
      expect(tw.position(t)!.distanceTo(start)).toBeLessThan(0.1);
      tw.free();
    }
  });
});
