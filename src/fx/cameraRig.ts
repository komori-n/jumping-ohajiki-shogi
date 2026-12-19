import { MOUSE, TOUCH, Vector3, type PerspectiveCamera } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export type ViewName = 'player' | 'side' | 'top' | 'enemy';

interface ViewSpec {
  /** Direction from the target toward the camera. */
  dir: Vector3;
  target: Vector3;
  /** World extent (cm) that must fit horizontally / vertically on screen. */
  fitW: number;
  fitH: number;
}

const VIEWS: Record<ViewName, ViewSpec> = {
  player: { dir: new Vector3(0, 124, 50).normalize(), target: new Vector3(0, 12, 8), fitW: 48, fitH: 112 },
  side: { dir: new Vector3(110, 50, 18).normalize(), target: new Vector3(0, 18, 0), fitW: 125, fitH: 70 },
  top: { dir: new Vector3(0, 150, 4).normalize(), target: new Vector3(0, 15, 0), fitW: 46, fitH: 96 },
  enemy: { dir: new Vector3(0, 124, -50).normalize(), target: new Vector3(0, 12, -8), fitW: 48, fitH: 112 },
};

/** Camera distance (cm) while chasing a flicked piece. */
const CHASE_DISTANCE = 62;

export const VIEW_ORDER: ViewName[] = ['player', 'side', 'top', 'enemy'];

/** Orbit camera with preset views, follow mode for flying pieces, zoom punches and shake. */
export class CameraRig {
  readonly controls: OrbitControls;
  private goalPos: Vector3 | null = null;
  private goalTarget: Vector3 | null = null;
  private follow: (() => Vector3 | null) | null = null;
  private shakeAmp = 0;
  private readonly followOffset = new Vector3();
  private readonly saved = new Vector3();
  view: ViewName = 'player';

  constructor(
    private readonly camera: PerspectiveCamera,
    dom: HTMLElement,
  ) {
    this.controls = new OrbitControls(camera, dom);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 20;
    this.controls.maxDistance = 260;
    this.controls.maxPolarAngle = Math.PI * 0.48;
    // One finger / left drag moves the camera; two fingers / right drag rotate and zoom.
    this.controls.enablePan = true;
    this.controls.screenSpacePanning = true;
    this.controls.mouseButtons = { LEFT: MOUSE.PAN, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE };
    this.controls.touches = { ONE: TOUCH.PAN, TWO: TOUCH.DOLLY_ROTATE };
    camera.position.copy(this.viewPosition('player'));
    this.controls.target.copy(VIEWS.player.target);
  }

  /** Camera position that fits the view's extent for the current aspect ratio and fov. */
  private viewPosition(name: ViewName): Vector3 {
    const v = VIEWS[name];
    const vfov = (this.camera.fov * Math.PI) / 180;
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect);
    const d = Math.max(v.fitW / 2 / Math.tan(hfov / 2), v.fitH / 2 / Math.tan(vfov / 2));
    return v.target.clone().addScaledVector(v.dir, d);
  }

  setView(name: ViewName): void {
    this.view = name;
    this.goalPos = this.viewPosition(name);
    this.goalTarget = VIEWS[name].target.clone();
  }

  nextView(): ViewName {
    const next = VIEW_ORDER[(VIEW_ORDER.indexOf(this.view) + 1) % VIEW_ORDER.length];
    this.setView(next);
    return next;
  }

  /**
   * Chase `source()` (the flicked piece) keeping the current viewing direction at a close
   * distance; pass null to stop following and return to the current preset view.
   */
  setFollow(source: (() => Vector3 | null) | null): void {
    this.follow = source;
    if (source) {
      const dir = this.camera.position.clone().sub(this.controls.target).normalize();
      dir.y = Math.max(dir.y, 0.55);
      this.followOffset.copy(dir.normalize()).multiplyScalar(CHASE_DISTANCE);
    } else {
      this.setView(this.view);
    }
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
        const kf = 1 - Math.exp(-dt * 6);
        this.controls.target.lerp(p, kf);
        this.camera.position.lerp(p.clone().add(this.followOffset), kf * 0.6);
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
