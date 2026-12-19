import { Vector3, type PerspectiveCamera } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TABLE_CENTER } from '../world/layout';

export type ViewName = 'player' | 'side' | 'top' | 'enemy';

const VIEWS: Record<ViewName, { pos: Vector3; target: Vector3 }> = {
  player: { pos: new Vector3(0, 124, 50), target: new Vector3(0, 10, -6) },
  side: { pos: new Vector3(110, 50, 18), target: new Vector3(0, 20, 0) },
  top: { pos: new Vector3(0, 150, 4), target: new Vector3(0, 15, 0) },
  enemy: { pos: new Vector3(0, 124, -50), target: new Vector3(0, 10, 6) },
};

export const VIEW_ORDER: ViewName[] = ['player', 'side', 'top', 'enemy'];

/** Orbit camera with preset views, follow mode for flying pieces, zoom punches and shake. */
export class CameraRig {
  readonly controls: OrbitControls;
  private goalPos: Vector3 | null = null;
  private goalTarget: Vector3 | null = null;
  private follow: (() => Vector3 | null) | null = null;
  private shakeAmp = 0;
  private readonly saved = new Vector3();
  view: ViewName = 'player';

  constructor(
    private readonly camera: PerspectiveCamera,
    dom: HTMLElement,
  ) {
    this.controls = new OrbitControls(camera, dom);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 25;
    this.controls.maxDistance = 260;
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.enablePan = false;
    camera.position.copy(VIEWS.player.pos);
    this.controls.target.copy(VIEWS.player.target);
  }

  setView(name: ViewName): void {
    this.view = name;
    this.goalPos = VIEWS[name].pos.clone();
    this.goalTarget = VIEWS[name].target.clone();
  }

  nextView(): ViewName {
    const next = VIEW_ORDER[(VIEW_ORDER.indexOf(this.view) + 1) % VIEW_ORDER.length];
    this.setView(next);
    return next;
  }

  /** Smoothly keep `source()` in view; pass null to stop following. */
  setFollow(source: (() => Vector3 | null) | null): void {
    this.follow = source;
    if (!source) this.setView(this.view);
  }

  /** Swoop toward a point (used for dramatic moments). */
  focus(point: Vector3, distance = 45): void {
    this.follow = null;
    const dir = this.camera.position.clone().sub(point).normalize();
    dir.y = Math.max(dir.y, 0.35);
    dir.normalize();
    this.goalTarget = point.clone();
    this.goalPos = point.clone().addScaledVector(dir, distance);
  }

  shake(amount: number): void {
    this.shakeAmp = Math.min(3, this.shakeAmp + amount);
  }

  update(dt: number): void {
    const k = 1 - Math.exp(-dt * 3.5);
    if (this.follow) {
      const p = this.follow();
      if (p) {
        const blended = p.clone().lerp(TABLE_CENTER, 0.35);
        this.controls.target.lerp(blended, k);
      }
    } else if (this.goalTarget && this.goalPos) {
      this.controls.target.lerp(this.goalTarget, k);
      this.camera.position.lerp(this.goalPos, k);
      if (this.camera.position.distanceTo(this.goalPos) < 0.2) {
        this.goalPos = null;
        this.goalTarget = null;
      }
    }
    this.controls.update();
    this.shakeAmp *= Math.exp(-dt * 6);
  }

  /** Call around rendering to apply shake without disturbing the controls. */
  beginShake(): void {
    this.saved.copy(this.camera.position);
    if (this.shakeAmp > 0.01) {
      const a = this.shakeAmp;
      this.camera.position.x += (Math.random() - 0.5) * a;
      this.camera.position.y += (Math.random() - 0.5) * a;
      this.camera.position.z += (Math.random() - 0.5) * a;
    }
  }

  endShake(): void {
    this.camera.position.copy(this.saved);
  }

  /** User interaction cancels any automatic movement. */
  cancelAuto(): void {
    this.goalPos = null;
    this.goalTarget = null;
  }
}
