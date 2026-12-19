import RAPIER from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';
import { INITIAL_PLACEMENT, PIECE_SPECS, type PieceKind, type PieceSpec } from '../game/pieces';
import {
  BOARD,
  BOARD_FRAMES,
  FLOOR_Y,
  KOMADAI,
  KOMADAI_WAIST,
  boardUnder,
  komadaiPositions,
  legLocalPositions,
  squareLocal,
  toLocal,
  type Side,
} from './layout';
import { pieceHullPoints, restHeight, restRotation } from './pieceShape';

export type Rapier = typeof RAPIER;

let ready: Promise<Rapier> | null = null;

export function initPhysics(): Promise<Rapier> {
  ready ??= RAPIER.init().then(() => RAPIER);
  return ready;
}

export const PHYSICS = {
  gravity: 981,
  timestep: 1 / 120,
  pieceFriction: 0.55,
  surfaceFriction: 0.55,
  restitution: 0.2,
  density: 0.6,
  /** Launch speed (cm/s) at full power. */
  maxFlickSpeed: 450,
  /** Fraction of the top speed even the lightest flick gets, so a tap reaches a neighbour. */
  minFlickFraction: 0.08,
  softCcdPrediction: 6,
  /** Normalized (× lengthUnit) distance for predictive contacts. */
  predictionDistance: 0.002,
  /** Pieces whose center drops below this height have hit the floor. */
  floorHitY: FLOOR_Y + 2.2,
  farLimit: 400,
} as const;

export interface PieceState {
  id: number;
  kind: PieceKind;
  owner: Side;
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
  /** The piece just flicked, held on its board for a few steps (see holdOnSurface). */
  private launch: { id: number; side: Side; steps: number } | null = null;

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
        local.y = restHeight(spec) + 0.01;
        const pos = local.applyMatrix4(frame.matrix);
        const state: PieceState = {
          id: pieces.length,
          kind: placement.kind,
          owner: frame.side,
          out: false,
        };
        pieces.push(state);
        tw.addPieceBody(state, pos, frame.quaternion.clone().multiply(restRotation(spec)));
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
      // Velocity-scaled predictive contacts for this body only: fast pieces still hit their
      // neighbours although the global prediction distance is tiny.
      .setSoftCcdPrediction(PHYSICS.softCcdPrediction)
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
    if (this.launch) {
      const { id, side } = this.launch;
      const body = this.bodies.get(id);
      if (!body || --this.launch.steps <= 0 || !holdOnSurface(body, side, this.pieces[id].kind)) this.launch = null;
    }
    let fastest = 0;
    for (const body of this.bodies.values()) {
      if (body.isSleeping()) continue;
      const v = body.linvel();
      fastest = Math.max(fastest, v.x * v.x + v.y * v.y + v.z * v.z);
    }
    stepWorld(this.world, Math.sqrt(fastest));
  }

  /**
   * Launches a piece along `dir` (projected onto the surface the piece lies on) with
   * power in [0, 1].
   */
  flick(id: number, dir: Vector3, power: number): void {
    const body = this.bodies.get(id);
    if (!body) return;
    const speed = flickSpeed(power);
    const m = body.mass();
    body.wakeUp();
    body.applyImpulse({ x: dir.x * speed * m, y: dir.y * speed * m, z: dir.z * speed * m }, true);
    const side = boardUnder(vec(body.translation()));
    this.launch = side === null ? null : { id, side, steps: LAUNCH_HOLD_STEPS };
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

  /** Removes pieces that came to rest off the boards (e.g. on a komadai); returns their ids. */
  resolve(): number[] {
    const out: number[] = [];
    for (const p of this.pieces) {
      if (p.out) continue;
      const pos = this.position(p.id);
      if (pos && boardUnder(pos) === null) {
        this.removePiece(p.id);
        out.push(p.id);
      }
    }
    return out;
  }

  /** Non-king pieces of each side still in play. */
  remaining(): [number, number] {
    const counts: [number, number] = [0, 0];
    for (const p of this.pieces) if (!p.out && p.kind !== 'K') counts[p.owner]++;
    return counts;
  }

  /**
   * Puts a fallen king back on its starting square, or the nearest free square of its camp.
   * Returns false if the king is still in play.
   */
  respawnKing(side: Side): boolean {
    const king = this.pieces.find((p) => p.kind === 'K' && p.owner === side);
    if (!king || !king.out) return false;
    const frame = BOARD_FRAMES[side];
    const others = this.pieces.filter((p) => !p.out).map((p) => this.position(p.id)!);
    const spec = PIECE_SPECS.K;
    let best: Vector3 | null = null;
    let bestScore = Infinity;
    for (let rank = 9; rank >= 1; rank--) {
      for (let file = 1; file <= 9; file++) {
        const score = Math.abs(file - 5) + (9 - rank) * 1.1;
        if (score >= bestScore) continue;
        const local = squareLocal(file, rank);
        local.y = restHeight(spec) + 0.3;
        const pos = local.applyMatrix4(frame.matrix);
        if (others.every((o) => o.distanceTo(pos) > 3.4)) {
          best = pos;
          bestScore = score;
        }
      }
    }
    if (!best) return false;
    king.out = false;
    this.addPieceBody(king, best, frame.quaternion.clone().multiply(restRotation(spec)));
    return true;
  }

  position(id: number): Vector3 | null {
    const body = this.bodies.get(id);
    return body ? vec(body.translation()) : null;
  }

  free(): void {
    this.world.free();
  }
}

/** Launch speed (cm/s) for a power in 0..1. */
export function flickSpeed(power: number): number {
  const p = Math.min(Math.max(power, 0), 1);
  return PHYSICS.maxFlickSpeed * (PHYSICS.minFlickFraction + (1 - PHYSICS.minFlickFraction) * p);
}

/**
 * Advances one fixed timestep, split into substeps while something moves fast. A full-power
 * piece covers 3.75 cm per step, and with CCD alone it sometimes rides over or slips past a
 * neighbour it was flicked straight at.
 */
export function stepWorld(world: RAPIER.World, fastestSpeed: number): void {
  const n = fastestSpeed > 300 ? 8 : fastestSpeed > 150 ? 4 : fastestSpeed > 60 ? 2 : 1;
  if (n === 1) {
    world.step();
    return;
  }
  world.timestep = PHYSICS.timestep / n;
  for (let i = 0; i < n; i++) world.step();
  world.timestep = PHYSICS.timestep;
}

/** Steps after a flick during which the shooter is kept from hopping off its board. */
export const LAUNCH_HOLD_STEPS = 30;

/**
 * Cancels velocity away from the board while a freshly flicked piece still slides on it
 * (`side`, near the surface). A full-power flick otherwise tends to hop and sail over the
 * neighbour it was aimed at. Returns false once the piece has left the surface (e.g. jumped
 * off the edge), after which it flies freely.
 */
export function holdOnSurface(body: RAPIER.RigidBody, side: Side, kind: PieceKind): boolean {
  const pos = vec(body.translation());
  if (boardUnder(pos) !== side) return false;
  const frame = BOARD_FRAMES[side];
  if (toLocal(frame, pos).y > restHeight(PIECE_SPECS[kind]) + 0.5) return false;
  const v = body.linvel();
  const n = frame.normal;
  const vn = v.x * n.x + v.y * n.y + v.z * n.z;
  if (vn > 0) body.setLinvel({ x: v.x - n.x * vn, y: v.y - n.y * vn, z: v.z - n.z * vn }, true);
  return true;
}

export function configure(world: RAPIER.World): void {
  world.timestep = PHYSICS.timestep;
  world.lengthUnit = 100;
  world.numSolverIterations = 6;
  // The default predictive-contact distance (2 cm here) lets a passing piece drag neighbours it never touches.
  world.integrationParameters.normalizedPredictionDistance = PHYSICS.predictionDistance;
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
      const c = leg.clone().applyMatrix4(frame.matrix);
      world.createCollider(
        R.ColliderDesc.cylinder(BOARD.legLength / 2, 2.6)
          .setTranslation(c.x, c.y, c.z)
          .setRotation(frame.quaternion)
          .setFriction(PHYSICS.surfaceFriction)
          .setRestitution(PHYSICS.restitution),
      );
    }
  }
  // Komadai lie on their side: two square plates joined by an hourglass column along x.
  const half = KOMADAI.plateSize / 2;
  const alongX = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
  for (const base of komadaiPositions()) {
    for (const sign of [1, -1]) {
      addBox(
        R,
        world,
        new Vector3(KOMADAI.plateThickness / 2, half, half),
        new Vector3(base.x + sign * (KOMADAI.length / 2 - KOMADAI.plateThickness / 2), half, base.z),
        identity,
        PHYSICS.surfaceFriction,
      );
    }
    world.createCollider(
      R.ColliderDesc.cylinder(KOMADAI.length / 2 - KOMADAI.plateThickness, KOMADAI_WAIST)
        .setTranslation(base.x, half, base.z)
        .setRotation(alongX)
        .setFriction(PHYSICS.surfaceFriction)
        .setRestitution(PHYSICS.restitution),
    );
  }
}

/** Direction on the surface of `side`'s board for a given in-plane angle (0 = straight uphill). */
export function surfaceDirection(side: Side, angle: number): Vector3 {
  const frame = BOARD_FRAMES[side];
  const local = new Vector3(Math.sin(angle), 0, -Math.cos(angle));
  return local.applyQuaternion(frame.quaternion);
}
