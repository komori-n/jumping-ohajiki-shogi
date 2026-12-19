import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  Plane,
  Quaternion,
  Raycaster,
  SphereGeometry,
  Vector2,
  Vector3,
  type PerspectiveCamera,
  type Scene,
} from 'three';
import { BOARD_FRAMES, type Side } from '../world/layout';
import type { PieceMesh } from '../world/models/piece';

/** Screen drag distance, as a fraction of the shorter screen side, that gives full power. */
export const FULL_PULL_SCREEN = 0.3;
/** Length (cm) of the rubber band drawn at full power. */
const BAND_LENGTH = 12;
/** A finger within this fraction of the shorter screen side from an edge counts as at the edge. */
const EDGE_MARGIN = 0.06;
/** Seconds of holding at the edge to charge from zero to full power. */
const CHARGE_SECONDS = 1.0;
const MIN_POWER = 0.04;
/** Slow drags move the aim less than the finger (precision), down to this gain. */
const MIN_GAIN = 0.35;
/** Finger speed (px/ms) at and above which the aim follows the finger 1:1. */
const FULL_GAIN_SPEED = 0.8;
/** Gain while Shift is held (mouse fine adjustment). */
const SHIFT_GAIN = 0.2;

export interface AimTarget {
  pieceId: number;
  mesh: PieceMesh;
  side: Side;
}

export interface SlingshotHooks {
  /** Pieces that may currently be picked; empty when it is not the player's turn. */
  selectable(): AimTarget[];
  /** `charging` is true while the finger rests at a screen edge and power keeps rising. */
  onAim(power: number, charging: boolean): void;
  onFire(pieceId: number, dir: Vector3, power: number): void;
  onCancel(): void;
  /** Predicted path of a flick (world points; the last one is the touchdown point). */
  predict(pieceId: number, dir: Vector3, power: number): Vector3[];
  setOrbitEnabled(enabled: boolean): void;
}

const powerColor = new Color();

function colorFor(power: number): Color {
  // Rainbow sweep from cyan to yellow to hot pink as power grows.
  return powerColor.setHSL((0.5 - power * 0.55 + 1) % 1, 1, 0.55);
}

/** Slingshot-style aiming: drag a piece back and release to flick it. */
export class Slingshot {
  private readonly raycaster = new Raycaster();
  private readonly ndc = new Vector2();
  private active: AimTarget | null = null;
  private plane = new Plane();
  private dir = new Vector3();
  private power = 0;
  private hovered: AimTarget | null = null;
  private lastPullSound = 0;
  private lastPredict = 0;
  private path: Vector3[] = [];
  /** Screen position of the grabbed piece; power comes from the drag distance from here. */
  private readonly grab = new Vector2();
  private readonly cancelZone: HTMLElement;
  private overCancel = false;
  /** Latest finger position (client px) and the virtual offset added while charging at an edge. */
  private readonly finger = new Vector2();
  /** Real pointer position and time of the last move; `finger` is the damped virtual one. */
  private readonly real = new Vector2();
  private lastMoveTime = 0;
  private readonly extra = new Vector2();
  private charging = false;

  private readonly guide = new Group();
  private readonly arrow: Group;
  private readonly arrowMat = new MeshBasicMaterial({ color: '#fff', transparent: true, opacity: 0.95 });
  private readonly band: Line;
  private readonly dots: Mesh[] = [];
  private readonly landing: Mesh;

  constructor(
    private readonly dom: HTMLElement,
    private readonly camera: PerspectiveCamera,
    scene: Scene,
    private readonly hooks: SlingshotHooks,
    private readonly sound: { pull(power: number): void },
  ) {
    this.arrow = new Group();
    const shaft = new Mesh(new CylinderGeometry(0.35, 0.35, 1, 10), this.arrowMat);
    shaft.position.y = 0.5;
    shaft.name = 'shaft';
    const head = new Mesh(new ConeGeometry(1.1, 2.2, 14), this.arrowMat);
    head.name = 'head';
    this.arrow.add(shaft, head);
    this.band = new Line(
      new BufferGeometry().setFromPoints([new Vector3(), new Vector3()]),
      new LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.8 }),
    );
    const dotGeo = new SphereGeometry(0.38, 10, 8);
    for (let i = 0; i < 70; i++) {
      const d = new Mesh(
        dotGeo,
        new MeshBasicMaterial({ color: '#fff', transparent: true, blending: AdditiveBlending, depthWrite: false }),
      );
      d.visible = false;
      this.dots.push(d);
      this.guide.add(d);
    }
    this.landing = new Mesh(
      new CylinderGeometry(1.8, 1.8, 0.12, 32),
      new MeshBasicMaterial({ color: '#ffe600', transparent: true, opacity: 0.75, blending: AdditiveBlending }),
    );
    this.guide.add(this.arrow, this.band, this.landing);
    this.cancelZone = document.createElement('div');
    this.cancelZone.className = 'cancel-zone hidden';
    this.cancelZone.innerHTML = '<span class="cz-mark">✕</span><span class="cz-long"> ここで離すと</span><span>キャンセル</span>';
    document.body.appendChild(this.cancelZone);
    this.guide.visible = false;
    scene.add(this.guide);

    dom.addEventListener('pointerdown', this.onDown, { capture: true });
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('pointercancel', this.onCancel);
  }

  get aiming(): boolean {
    return this.active !== null;
  }

  private setPointer(e: PointerEvent): void {
    this.setPointerXY(e.clientX, e.clientY);
  }

  private setPointerXY(x: number, y: number): void {
    const rect = this.dom.getBoundingClientRect();
    this.ndc.set(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
  }

  private fullPullPx(): number {
    const rect = this.dom.getBoundingClientRect();
    return FULL_PULL_SCREEN * Math.min(rect.width, rect.height);
  }

  /** Recomputes aim from the finger position plus the edge-charge offset. */
  private refresh(): void {
    if (!this.active) return;
    const pull = this.finger.clone().sub(this.grab);
    const len = pull.length();
    if (len > 1) {
      // Keep the charge offset aligned with the current pull direction.
      const dir = pull.divideScalar(len);
      this.extra.copy(dir.multiplyScalar(Math.max(0, this.extra.dot(dir))));
    }
    const x = this.finger.x + this.extra.x;
    const y = this.finger.y + this.extra.y;
    this.setPointerXY(x, y);
    const hit = new Vector3();
    if (!this.raycaster.ray.intersectPlane(this.plane, hit)) return;
    const screenDist = Math.hypot(x - this.grab.x, y - this.grab.y);
    this.updateGuide(hit, screenDist / this.fullPullPx());
  }

  /**
   * Per-frame update: while the finger is pressed against a screen edge in the pull direction,
   * the pull keeps growing as if the finger continued past the edge.
   */
  tick(dt: number): void {
    const wasCharging = this.charging;
    this.charging = false;
    if (this.active && !this.overCancel && this.power < 1) {
      const rect = this.dom.getBoundingClientRect();
      const margin = EDGE_MARGIN * Math.min(rect.width, rect.height);
      const pull = this.finger.clone().sub(this.grab);
      if (pull.length() > 12) {
        pull.normalize();
        const atEdge =
          (pull.x > 0.35 && this.real.x > rect.right - margin) ||
          (pull.x < -0.35 && this.real.x < rect.left + margin) ||
          (pull.y > 0.35 && this.real.y > rect.bottom - margin) ||
          (pull.y < -0.35 && this.real.y < rect.top + margin);
        if (atEdge) {
          this.charging = true;
          this.extra.addScaledVector(pull, (this.fullPullPx() / CHARGE_SECONDS) * dt);
          this.refresh();
        }
      }
    }
    if (wasCharging && !this.charging && this.active) this.hooks.onAim(this.power, false);
  }

  private pick(e: PointerEvent): AimTarget | null {
    const targets = this.hooks.selectable();
    if (targets.length === 0) return null;
    this.setPointer(e);
    const hits = this.raycaster.intersectObjects(
      targets.map((t) => t.mesh),
      false,
    );
    if (hits.length > 0) return targets.find((t) => t.mesh === hits[0].object) ?? null;
    // Generous touch target: nearest piece within a small screen radius.
    let best: AimTarget | null = null;
    let bestD = 0.035;
    for (const t of targets) {
      const p = t.mesh.position.clone().project(this.camera);
      const d = Math.hypot(p.x - this.ndc.x, (p.y - this.ndc.y) * 0.6);
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    }
    return best;
  }

  private readonly onDown = (e: PointerEvent): void => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const target = this.pick(e);
    if (!target) return;
    e.stopPropagation();
    e.preventDefault();
    this.hooks.setOrbitEnabled(false);
    this.active = target;
    this.plane.setFromNormalAndCoplanarPoint(BOARD_FRAMES[target.side].normal, target.mesh.position);
    this.power = 0;
    this.path = [];
    this.lastPredict = 0;
    this.guide.visible = true;
    const p = target.mesh.position.clone().project(this.camera);
    const rect = this.dom.getBoundingClientRect();
    this.grab.set(rect.left + (p.x * 0.5 + 0.5) * rect.width, rect.top + (-p.y * 0.5 + 0.5) * rect.height);
    this.overCancel = false;
    this.finger.set(e.clientX, e.clientY);
    this.real.set(e.clientX, e.clientY);
    this.lastMoveTime = e.timeStamp;
    this.extra.set(0, 0);
    this.charging = false;
    this.cancelZone.classList.remove('hidden', 'active');
    this.updateGuide(target.mesh.position.clone(), 0);
  };

  private isOverCancel(e: PointerEvent): boolean {
    const r = this.cancelZone.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  }

  private endAim(): AimTarget | null {
    const target = this.active;
    this.active = null;
    this.charging = false;
    this.guide.visible = false;
    this.cancelZone.classList.add('hidden');
    this.hooks.setOrbitEnabled(true);
    target?.mesh.setHighlight(0);
    return target;
  }

  private readonly onMove = (e: PointerEvent): void => {
    if (!this.active) {
      if (e.pointerType === 'mouse') this.updateHover(e);
      return;
    }
    this.overCancel = this.isOverCancel(e);
    this.cancelZone.classList.toggle('active', this.overCancel);
    // Precision: slow movements are scaled down so the aim can be nudged finely; fast
    // movements follow the finger 1:1.
    const dx = e.clientX - this.real.x;
    const dy = e.clientY - this.real.y;
    const dt = Math.max(1, e.timeStamp - this.lastMoveTime);
    const speed = Math.hypot(dx, dy) / dt;
    const gain = e.shiftKey ? SHIFT_GAIN : Math.min(1, MIN_GAIN + ((1 - MIN_GAIN) * speed) / FULL_GAIN_SPEED);
    this.finger.x += dx * gain;
    this.finger.y += dy * gain;
    this.real.set(e.clientX, e.clientY);
    this.lastMoveTime = e.timeStamp;
    this.refresh();
  };

  private readonly onUp = (e: PointerEvent): void => {
    if (!this.active) return;
    const cancel = this.isOverCancel(e) || this.power < MIN_POWER;
    const target = this.endAim()!;
    if (cancel) this.hooks.onCancel();
    else this.hooks.onFire(target.pieceId, this.dir.clone(), this.power);
  };

  private readonly onCancel = (): void => {
    if (!this.active) return;
    this.endAim();
    this.hooks.onCancel();
  };

  private updateHover(e: PointerEvent): void {
    const t = this.pick(e);
    if (this.hovered && this.hovered !== t) this.hovered.mesh.setHighlight(0);
    this.hovered = t;
    this.dom.style.cursor = t ? 'grab' : '';
  }

  /** `pull` is the drag length relative to a full-power drag. */
  private updateGuide(pointer: Vector3, pull01: number): void {
    const target = this.active;
    if (!target) return;
    const center = target.mesh.position;
    const pull = center.clone().sub(pointer);
    const n = BOARD_FRAMES[target.side].normal;
    pull.addScaledVector(n, -pull.dot(n));
    const len = pull.length();
    this.power = this.overCancel ? 0 : Math.min(1, pull01);
    if (len > 1e-3) this.dir.copy(pull).divideScalar(len);
    const color = colorFor(this.power);
    this.arrowMat.color.copy(color);
    target.mesh.setHighlight(0.6 + this.power * 0.4);

    // Arrow from the piece along the shot direction.
    const lift = n.clone().multiplyScalar(1.2);
    const arrowLen = 3 + this.power * 12;
    this.arrow.position.copy(center).add(lift);
    this.arrow.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), this.dir));
    const shaft = this.arrow.getObjectByName('shaft')!;
    shaft.scale.set(1, arrowLen, 1);
    shaft.position.y = arrowLen / 2;
    this.arrow.getObjectByName('head')!.position.y = arrowLen + 1;
    this.arrow.visible = this.power >= MIN_POWER;

    // Rubber band back to the pointer.
    const back = center.clone().addScaledVector(this.dir, -this.power * BAND_LENGTH).add(lift);
    (this.band.geometry as BufferGeometry).setFromPoints([center.clone().add(lift), back]);
    (this.band.material as LineBasicMaterial).color.copy(color);

    // Predicted trajectory.
    const now = performance.now();
    if (this.power < MIN_POWER) this.path = [];
    else if (now - this.lastPredict > 40) {
      this.lastPredict = now;
      this.path = this.hooks.predict(target.pieceId, this.dir.clone(), this.power);
    }
    const path = this.path;
    this.dots.forEach((d, i) => {
      const p = path[i + 1];
      d.visible = p !== undefined;
      if (p) {
        d.position.copy(p);
        const m = d.material as MeshBasicMaterial;
        m.color.copy(colorFor(i / 40));
        m.opacity = 0.9 - (i / this.dots.length) * 0.5;
      }
    });
    const end = path[path.length - 1];
    this.landing.visible = end !== undefined && path.length > 2;
    if (end) this.landing.position.copy(end);

    if (now - this.lastPullSound > 70) {
      this.lastPullSound = now;
      this.sound.pull(this.power);
    }
    this.hooks.onAim(this.power, this.charging);
  }
}
