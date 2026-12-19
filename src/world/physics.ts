import RAPIER from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';
import { INITIAL_PLACEMENT, PIECE_SPECS, type PieceKind, type PieceSpec } from '../game/pieces';
import { nextFlipped } from '../game/rules';
import {
  BOARD,
  BOARD_FRAMES,
  FLOOR_Y,
  KOMADAI,
  KOMADAI_HEIGHT,
  boardUnder,
  komadaiPositions,
  legLocalPositions,
  squareLocal,
  type Side,
} from './layout';
import { pieceHullPoints } from './pieceShape';

export type Rapier = typeof RAPIER;

let ready: Promise<Rapier> | null = null;

export function initPhysics(): Promise<Rapier> {
  ready ??= RAPIER.init().then(() => RAPIER);
  return ready;
}

export const PHYSICS = {
  gravity: 981,
  timestep: 1 / 120,
  pieceFriction: 0.8,
  surfaceFriction: 0.8,
  restitution: 0.2,
  density: 0.6,
  /** Launch speed (cm/s) at full power. */
  maxFlickSpeed: 450,
  /** Pieces whose center drops below this height have hit the floor. */
  floorHitY: FLOOR_Y + 2.2,
  farLimit: 400,
} as const;

export interface PieceState {
  id: number;
  kind: PieceKind;
  initialOwner: Side;
  flipped: boolean;
  out: boolean;
}

export interface PieceSnapshot extends PieceState {
  handle: number;
}

export interface WorldSnapshot {
  data: Uint8Array;
  pieces: PieceSnapshot[];
}

/** Rigid-body world holding the static table and the 40 pieces. */
export class TableWorld {
  readonly world: RAPIER.World;
  readonly pieces: PieceState[];
  private readonly bodies = new Map<number, RAPIER.RigidBody>();

  private constructor(
    private readonly R: Rapier,
    world: RAPIER.World,
    pieces: PieceState[],
  ) {
    this.world = world;
    this.pieces = pieces;
  }

  static create(R: Rapier): TableWorld {
    const world = new R.World({ x: 0, y: -PHYSICS.gravity, z: 0 });
    configure(world);
    buildTable(R, world);
    const pieces: PieceState[] = [];
    const tw = new TableWorld(R, world, pieces);
    for (const frame of BOARD_FRAMES) {
      for (const placement of INITIAL_PLACEMENT) {
        const spec = PIECE_SPECS[placement.kind];
        const local = squareLocal(placement.file, placement.rank);
        local.y = spec.thickness / 2 + 0.01;
        const pos = local.applyMatrix4(frame.matrix);
        const state: PieceState = {
          id: pieces.length,
          kind: placement.kind,
          initialOwner: frame.side,
          flipped: false,
          out: false,
        };
        pieces.push(state);
        tw.addPieceBody(state, pos, frame.quaternion);
      }
    }
    return tw;
  }

  static fromSnapshot(R: Rapier, snap: WorldSnapshot): TableWorld {
    const world = R.World.restoreSnapshot(snap.data);
    configure(world);
    const pieces = snap.pieces.map(({ handle: _h, ...rest }) => ({ ...rest }));
    const tw = new TableWorld(R, world, pieces);
    for (const p of snap.pieces) {
      if (p.out) continue;
      const body = world.getRigidBody(p.handle);
      if (body) tw.bodies.set(p.id, body);
    }
    return tw;
  }

  snapshot(): WorldSnapshot {
    return {
      data: this.world.takeSnapshot(),
      pieces: this.pieces.map((p) => ({ ...p, handle: this.bodies.get(p.id)?.handle ?? -1 })),
    };
  }

  private addPieceBody(state: PieceState, pos: Vector3, rot: Quaternion): void {
    const R = this.R;
    const spec = PIECE_SPECS[state.kind];
    const desc = R.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z)
      .setRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w })
      .setCcdEnabled(true)
      .setLinearDamping(0.05)
      .setAngularDamping(0.2)
      .setUserData({ pieceId: state.id });
    const body = this.world.createRigidBody(desc);
    this.world.createCollider(pieceCollider(R, spec), body);
    this.bodies.set(state.id, body);
  }

  body(id: number): RAPIER.RigidBody | undefined {
    return this.bodies.get(id);
  }

  step(): void {
    this.world.step();
  }

  /**
   * Launches a piece along `dir` (projected onto the surface the piece lies on) with
   * power in [0, 1].
   */
  flick(id: number, dir: Vector3, power: number): void {
    const body = this.bodies.get(id);
    if (!body) return;
    const speed = PHYSICS.maxFlickSpeed * Math.min(Math.max(power, 0), 1);
    const m = body.mass();
    body.wakeUp();
    body.applyImpulse({ x: dir.x * speed * m, y: dir.y * speed * m, z: dir.z * speed * m }, true);
  }

  /** Marks pieces that have fallen to the floor or flown away as out; returns their ids. */
  collectFallen(): number[] {
    const fallen: number[] = [];
    for (const p of this.pieces) {
      if (p.out) continue;
      const body = this.bodies.get(p.id);
      if (!body) continue;
      const t = body.translation();
      const far = Math.abs(t.x) > PHYSICS.farLimit || Math.abs(t.z) > PHYSICS.farLimit;
      if (t.y < PHYSICS.floorHitY || far) {
        this.removePiece(p.id);
        fallen.push(p.id);
      }
    }
    return fallen;
  }

  removePiece(id: number): void {
    const p = this.pieces[id];
    p.out = true;
    const body = this.bodies.get(id);
    if (body) {
      this.world.removeRigidBody(body);
      this.bodies.delete(id);
    }
  }

  isSettled(linThreshold = 1.0, angThreshold = 0.5): boolean {
    for (const body of this.bodies.values()) {
      if (body.isSleeping()) continue;
      const v = body.linvel();
      const w = body.angvel();
      if (Math.hypot(v.x, v.y, v.z) > linThreshold || Math.hypot(w.x, w.y, w.z) > angThreshold) {
        return false;
      }
    }
    return true;
  }

  /**
   * Resolves a settled position: pieces not resting on a board leave the game, and face
   * states are updated. Returns ids that newly went out and ids whose face changed.
   */
  resolve(): { out: number[]; turned: number[] } {
    const out: number[] = [];
    const turned: number[] = [];
    const up = new Vector3();
    for (const p of this.pieces) {
      if (p.out) continue;
      const body = this.bodies.get(p.id);
      if (!body) continue;
      const pos = vec(body.translation());
      const side = boardUnder(pos);
      if (side === null) {
        this.removePiece(p.id);
        out.push(p.id);
        continue;
      }
      up.set(0, 1, 0).applyQuaternion(quat(body.rotation()));
      const flipped = nextFlipped(p.flipped, up.dot(BOARD_FRAMES[side].normal));
      if (flipped !== p.flipped) {
        p.flipped = flipped;
        turned.push(p.id);
      }
    }
    return { out, turned };
  }

  position(id: number): Vector3 | null {
    const body = this.bodies.get(id);
    return body ? vec(body.translation()) : null;
  }

  free(): void {
    this.world.free();
  }
}

export function configure(world: RAPIER.World): void {
  world.timestep = PHYSICS.timestep;
  world.lengthUnit = 100;
  world.numSolverIterations = 6;
}

export function pieceCollider(R: Rapier, spec: PieceSpec): RAPIER.ColliderDesc {
  const collider = R.ColliderDesc.convexHull(pieceHullPoints(spec));
  if (!collider) throw new Error('failed to build piece hull');
  return collider.setDensity(PHYSICS.density).setFriction(PHYSICS.pieceFriction).setRestitution(PHYSICS.restitution);
}

export function vec(v: { x: number; y: number; z: number }): Vector3 {
  return new Vector3(v.x, v.y, v.z);
}

export function quat(q: { x: number; y: number; z: number; w: number }): Quaternion {
  return new Quaternion(q.x, q.y, q.z, q.w);
}

function addBox(
  R: Rapier,
  world: RAPIER.World,
  half: Vector3,
  center: Vector3,
  rot: Quaternion,
  friction: number,
): void {
  const desc = R.ColliderDesc.cuboid(half.x, half.y, half.z)
    .setTranslation(center.x, center.y, center.z)
    .setRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w })
    .setFriction(friction)
    .setRestitution(PHYSICS.restitution);
  world.createCollider(desc);
}

export function buildTable(R: Rapier, world: RAPIER.World): void {
  const identity = new Quaternion();
  // Floor.
  addBox(R, world, new Vector3(500, 5, 500), new Vector3(0, FLOOR_Y - 5, 0), identity, 0.6);
  for (const frame of BOARD_FRAMES) {
    const boardCenter = new Vector3(0, -BOARD.thickness / 2, 0).applyMatrix4(frame.matrix);
    addBox(
      R,
      world,
      new Vector3(BOARD.width / 2, BOARD.thickness / 2, BOARD.depth / 2),
      boardCenter,
      frame.quaternion,
      PHYSICS.surfaceFriction,
    );
    for (const leg of legLocalPositions()) {
      addBox(
        R,
        world,
        new Vector3(BOARD.legSize / 2, BOARD.legLength / 2, BOARD.legSize / 2),
        leg.clone().applyMatrix4(frame.matrix),
        frame.quaternion,
        PHYSICS.surfaceFriction,
      );
    }
  }
  for (const base of komadaiPositions()) {
    const half = KOMADAI.top / 2;
    addBox(
      R,
      world,
      new Vector3(half, KOMADAI.plate / 2, half),
      new Vector3(base.x, KOMADAI_HEIGHT - KOMADAI.plate / 2, base.z),
      identity,
      PHYSICS.surfaceFriction,
    );
    const legH = KOMADAI_HEIGHT - KOMADAI.plate;
    const off = half - KOMADAI.legSize;
    for (const [dx, dz] of [
      [off, off],
      [-off, off],
      [off, -off],
      [-off, -off],
    ]) {
      addBox(
        R,
        world,
        new Vector3(KOMADAI.legSize / 2, legH / 2, KOMADAI.legSize / 2),
        new Vector3(base.x + dx, legH / 2, base.z + dz),
        identity,
        PHYSICS.surfaceFriction,
      );
    }
  }
}

/** Direction on the surface of `side`'s board for a given in-plane angle (0 = straight uphill). */
export function surfaceDirection(side: Side, angle: number): Vector3 {
  const frame = BOARD_FRAMES[side];
  const local = new Vector3(Math.sin(angle), 0, -Math.cos(angle));
  return local.applyQuaternion(frame.quaternion);
}
