import type RAPIER from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';
import { BOARD_FRAMES, boardUnder, toLocal, type Side } from '../world/layout';
import { LAUNCH_HOLD_STEPS, PHYSICS, buildTable, flickSpeed, configure, holdOnSurface, pieceCollider, stepWorld, type Rapier } from '../world/physics';
import { PIECE_SPECS, type PieceKind } from './pieces';

const MAX_SECONDS = 3;
const SAMPLE_SPACING = 1.6;
/** Center height above a board at which a falling piece counts as touching down. */
const TOUCHDOWN_HEIGHT = 1.3;

/**
 * Predicts a flick by simulating the piece alone on the empty table with the real physics
 * engine. Other pieces are ignored. With `untilTakeoff` the path stops where the piece
 * leaves its board, so the guide shows the aim without revealing the landing point.
 */
export class TrajectoryProbe {
  private readonly world: RAPIER.World;
  private readonly bodies = new Map<PieceKind, RAPIER.RigidBody>();

  constructor(private readonly R: Rapier) {
    this.world = new R.World({ x: 0, y: -PHYSICS.gravity, z: 0 });
    configure(this.world);
    buildTable(R, this.world);
  }

  private body(kind: PieceKind): RAPIER.RigidBody {
    let body = this.bodies.get(kind);
    if (!body) {
      body = this.world.createRigidBody(this.R.RigidBodyDesc.dynamic().setCcdEnabled(true).setSoftCcdPrediction(PHYSICS.softCcdPrediction).setLinearDamping(0.05).setAngularDamping(0.2));
      this.world.createCollider(pieceCollider(this.R, PIECE_SPECS[kind]), body);
      body.setEnabled(false);
      this.bodies.set(kind, body);
    }
    return body;
  }

  free(): void {
    this.world.free();
  }

  predict(
    kind: PieceKind,
    pos: Vector3,
    rot: Quaternion,
    side: Side,
    dir: Vector3,
    power: number,
    untilTakeoff = false,
  ): Vector3[] {
    const body = this.body(kind);
    body.setEnabled(true);
    body.setTranslation(pos, true);
    body.setRotation(rot, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    const speed = flickSpeed(power);
    const m = body.mass();
    body.applyImpulse({ x: dir.x * speed * m, y: dir.y * speed * m, z: dir.z * speed * m }, true);

    const points: Vector3[] = [pos.clone()];
    const local = new Vector3();
    let airborne = false;
    let travelled = 0;
    let last = pos.clone();
    const steps = Math.round(MAX_SECONDS / PHYSICS.timestep);
    let holding = true;
    for (let i = 0; i < steps; i++) {
      // Same launch hold as TableWorld.flick, so predictions match the real shot.
      if (holding) holding = i < LAUNCH_HOLD_STEPS && holdOnSurface(body, side, kind);
      const lv = body.linvel();
      stepWorld(this.world, Math.hypot(lv.x, lv.y, lv.z));
      const t = body.translation();
      const p = new Vector3(t.x, t.y, t.z);
      travelled += p.distanceTo(last);
      last = p;
      if (travelled > SAMPLE_SPACING) {
        points.push(p.clone());
        travelled = 0;
      }
      if (p.y < PHYSICS.floorHitY) break;
      const under = boardUnder(p);
      const height = under === null ? Infinity : toLocal(BOARD_FRAMES[under], p, local).y;
      if (!airborne) {
        if (under !== side || height > TOUCHDOWN_HEIGHT + 0.6) {
          airborne = true;
          if (untilTakeoff) break;
        }
        const v = body.linvel();
        if (!airborne && i > 4 && Math.hypot(v.x, v.y, v.z) < 2) break;
      } else if (under !== null && height < TOUCHDOWN_HEIGHT) {
        break;
      }
    }
    points.push(last.clone());
    body.setEnabled(false);
    return points;
  }
}
