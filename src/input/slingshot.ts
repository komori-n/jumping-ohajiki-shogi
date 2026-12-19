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
export const FULL_PULL_SCREEN = 0.4;
/** Same for a mouse: the pointer can leave the window, so a longer pull gives finer power. */
export const FULL_PULL_MOUSE = 0.5;
/** A mouse drag this close to the window edge switches to pointer lock. */
const EDGE_LOCK_PX = 6;
/** Power change per mouse-wheel notch while aiming (Shift: a quarter of it). */
const WHEEL_STEP = 0.02;
/** Length (cm) of the rubber band drawn at full power. */
const BAND_LENGTH = 12;
/** A finger within this fraction of the shorter screen side from an edge counts as at the edge. */
const EDGE_MARGIN = 0.06;
/** Seconds of holding at the edge to charge from zero to full power. */
const CHARGE_SECONDS = 1.0;
const MIN_POWER = 0.04;
/** Gain while Shift is held (mouse fine adjustment). */
const SHIFT_GAIN = 0.25;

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
  /** Screen position of the grabbed piece; the aim point is this plus the drag vector. */
  private readonly grab = new Vector2();
  /** Where the drag started: power comes from the drag distance from here, so touching a
   * piece off-centre does not add power. */
  private readonly touch = new Vector2();
  private readonly cancelZone: HTMLElement;
  private overCancel = false;
  /** Latest finger position (client px) and the virtual offset added while charging at an edge. */
  private readonly finger = new Vector2();
  /** Real pointer position; `finger` is the virtual one (slower while Shift is held). */
  private readonly real = new Vector2();
  /** The current drag uses a mouse: no edge charge (the pointer may leave the window). */
  private mouse = false;
  /** Pointer lock is active (mouse drags): movement is unbounded by the screen edges. */
  private locked = false;
  private lockRequested = false;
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
    this.cancelZone.innerHTML =
      '<span class="cz-mark">✕</span><span class="cz-touch"><span class="cz-long"> ここで離すと</span><span>キャンセル</span></span>' +
      '<span class="cz-mouse"> 右クリック / Esc でキャンセル</span>';
    document.body.appendChild(this.cancelZone);
    this.guide.visible = false;
    scene.add(this.guide);

    dom.addEventListener('pointerdown', this.onDown, { capture: true });
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('pointercancel', this.onCancel);
    window.addEventListener('wheel', this.onWheel, { passive: false });
    document.addEventListener('pointerlockchange', this.onLockChange);
    dom.addEventListener('contextmenu', (e) => {
      if (this.active) e.preventDefault();
    });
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

  private screenOf(world: Vector3): Vector2 {
    const p = world.clone().project(this.camera);
    const rect = this.dom.getBoundingClientRect();
    return new Vector2(rect.left + (p.x * 0.5 + 0.5) * rect.width, rect.top + (-p.y * 0.5 + 0.5) * rect.height);
  }

  private fullPullPx(): number {
    const rect = this.dom.getBoundingClientRect();
    return (this.mouse ? FULL_PULL_MOUSE : FULL_PULL_SCREEN) * Math.min(rect.width, rect.height);
  }

  /** Recomputes aim from the finger position plus the edge-charge offset. */
  private refresh(): void {
    if (!this.active) return;
    // The camera may move while aiming: keep the grab point on the piece.
    this.grab.copy(this.screenOf(this.active.mesh.position));
    const pull = this.finger.clone().sub(this.touch);
    const len = pull.length();
    if (len > 1) {
      // Keep the charge/wheel offset aligned with the current pull direction; it may shorten
      // the pull (wheel down) but never past zero.
      const dir = pull.divideScalar(len);
      this.extra.copy(dir.multiplyScalar(Math.max(-len, this.extra.dot(dir))));
    }
    const x = this.grab.x + this.finger.x - this.touch.x + this.extra.x;
    const y = this.grab.y + this.finger.y - this.touch.y + this.extra.y;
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
    // Follow camera motion (e.g. the aim nudge) while the pointer rests.
    if (this.active) this.refresh();
    const wasCharging = this.charging;
    this.charging = false;
    if (this.active && !this.mouse && !this.overCancel && this.power < 1) {
      const rect = this.dom.getBoundingClientRect();
      const margin = EDGE_MARGIN * Math.min(rect.width, rect.height);
      const pull = this.finger.clone().sub(this.touch);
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
    if (this.active && e.pointerType === 'mouse' && e.button === 2) {
      e.preventDefault();
      this.onCancel();
      return;
    }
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
    this.grab.copy(this.screenOf(target.mesh.position));
    this.overCancel = false;
    this.finger.set(e.clientX, e.clientY);
    this.real.set(e.clientX, e.clientY);
    this.touch.set(e.clientX, e.clientY);
    this.mouse = e.pointerType === 'mouse';
    this.lockRequested = false;
    try {
      this.dom.setPointerCapture(e.pointerId);
    } catch {
      // Capture is best effort; window listeners still track the drag.
    }
    this.extra.set(0, 0);
    this.charging = false;
    this.cancelZone.classList.remove('hidden', 'active');
    this.cancelZone.classList.toggle('mouse', this.mouse);
    this.updateGuide(target.mesh.position.clone(), 0);
  };

  private isOverCancel(e: PointerEvent): boolean {
    if (this.locked) return false;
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
    if (this.locked || document.pointerLockElement === this.dom) {
      this.locked = false;
      document.exitPointerLock();
    }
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
    const gain = e.shiftKey ? SHIFT_GAIN : 1;
    const dx = this.locked ? e.movementX : e.clientX - this.real.x;
    const dy = this.locked ? e.movementY : e.clientY - this.real.y;
    this.finger.x += dx * gain;
    this.finger.y += dy * gain;
    if (!this.locked) this.real.set(e.clientX, e.clientY);
    if (this.mouse && !this.locked && !this.lockRequested && this.nearEdge(e)) this.requestLock();
    this.refresh();
  };

  private nearEdge(e: PointerEvent): boolean {
    return (
      e.clientX < EDGE_LOCK_PX ||
      e.clientY < EDGE_LOCK_PX ||
      e.clientX > window.innerWidth - EDGE_LOCK_PX ||
      e.clientY > window.innerHeight - EDGE_LOCK_PX
    );
  }

  /**
   * Pointer lock once a mouse drag reaches the window edge: the hidden pointer keeps
   * reporting movement past the screen edge, so any pull length is reachable. Locking only
   * then keeps the browser's "press Esc" notice off the screen for ordinary shots. Falls back
   * to plain tracking if refused.
   */
  private requestLock(): void {
    this.lockRequested = true;
    const request = this.dom.requestPointerLock?.() as Promise<void> | undefined;
    request?.catch?.(() => undefined);
  }

  private readonly onUp = (e: PointerEvent): void => {
    if (!this.active) return;
    const cancel = this.isOverCancel(e) || this.power < MIN_POWER;
    const target = this.endAim()!;
    if (cancel) this.hooks.onCancel();
    else this.hooks.onFire(target.pieceId, this.dir.clone(), this.power);
  };

  /** Mouse wheel while aiming: up = more power, down = less, along the current pull. */
  private readonly onWheel = (e: WheelEvent): void => {
    if (!this.active) return;
    e.preventDefault();
    const pull = this.finger.clone().sub(this.touch).add(this.extra);
    const len = pull.length();
    if (len < 1) return;
    // Shift+wheel arrives as horizontal scroll in some browsers.
    const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
    const notches = Math.max(-3, Math.min(3, -delta / 100));
    const step = notches * WHEEL_STEP * (e.shiftKey ? 0.25 : 1) * this.fullPullPx();
    // Never shrink the pull below zero: at most remove what is there.
    this.extra.addScaledVector(pull.divideScalar(len), Math.max(step, -len));
    this.refresh();
  };

  /** Losing the lock mid-aim (Esc) cancels the shot. */
  private readonly onLockChange = (): void => {
    if (document.pointerLockElement === this.dom) {
      this.locked = !!this.active;
      if (!this.active) document.exitPointerLock();
      return;
    }
    const was = this.locked;
    this.locked = false;
    if (was && this.active) this.onCancel();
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
