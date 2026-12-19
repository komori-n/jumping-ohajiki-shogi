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

/** Drag distance (cm on the board plane) that gives full power. */
export const MAX_PULL = 14;
const MIN_POWER = 0.04;

export interface AimTarget {
  pieceId: number;
  mesh: PieceMesh;
  side: Side;
}

export interface SlingshotHooks {
  /** Pieces that may currently be picked; empty when it is not the player's turn. */
  selectable(): AimTarget[];
  onAim(power: number): void;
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
      new CylinderGeometry(2.2, 2.2, 0.15, 32),
      new MeshBasicMaterial({ color: '#ffe600', transparent: true, opacity: 0.7, blending: AdditiveBlending }),
    );
    this.guide.add(this.arrow, this.band, this.landing);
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
    const rect = this.dom.getBoundingClientRect();
    this.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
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
    let bestD = 0.07;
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
    this.updateGuide(target.mesh.position.clone());
  };

  private readonly onMove = (e: PointerEvent): void => {
    if (!this.active) {
      if (e.pointerType === 'mouse') this.updateHover(e);
      return;
    }
    this.setPointer(e);
    const hit = new Vector3();
    if (!this.raycaster.ray.intersectPlane(this.plane, hit)) return;
    this.updateGuide(hit);
  };

  private readonly onUp = (): void => {
    if (!this.active) return;
    const target = this.active;
    this.active = null;
    this.guide.visible = false;
    this.hooks.setOrbitEnabled(true);
    target.mesh.setHighlight(0);
    if (this.power >= MIN_POWER) this.hooks.onFire(target.pieceId, this.dir.clone(), this.power);
    else this.hooks.onCancel();
  };

  private readonly onCancel = (): void => {
    if (!this.active) return;
    this.active.mesh.setHighlight(0);
    this.active = null;
    this.guide.visible = false;
    this.hooks.setOrbitEnabled(true);
    this.hooks.onCancel();
  };

  private updateHover(e: PointerEvent): void {
    const t = this.pick(e);
    if (this.hovered && this.hovered !== t) this.hovered.mesh.setHighlight(0);
    this.hovered = t;
    this.dom.style.cursor = t ? 'grab' : '';
  }

  private updateGuide(pointer: Vector3): void {
    const target = this.active;
    if (!target) return;
    const center = target.mesh.position;
    const pull = center.clone().sub(pointer);
    const n = BOARD_FRAMES[target.side].normal;
    pull.addScaledVector(n, -pull.dot(n));
    const len = pull.length();
    this.power = Math.min(1, len / MAX_PULL);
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
    const back = center.clone().addScaledVector(this.dir, -Math.min(len, MAX_PULL)).add(lift);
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
      d.visible = p !== undefined && i + 1 < path.length - 1;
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
    this.hooks.onAim(this.power);
  }
}
