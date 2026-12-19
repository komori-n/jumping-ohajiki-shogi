import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RingGeometry,
  Sprite,
  SpriteMaterial,
  type Texture,
} from 'three';
import { PIECE_SPECS, frontLabel, type PieceKind } from '../../game/pieces';
import type { Side } from '../layout';
import { faceSlope, halfThickness, pieceOutline } from '../pieceShape';
import { crownTexture, pieceFaceTexture } from '../textures';

export const OWNER_COLORS: Record<Side, Color> = {
  0: new Color('#ff2fa8'),
  1: new Color('#19e6ff'),
};

const geometryCache = new Map<PieceKind, BufferGeometry>();
const textureCache = new Map<string, Texture>();

const FACE_TINTS: Record<Side, { light: string; dark: string; border: string }> = {
  0: { light: '#ffd9ee', dark: '#ff9fcf', border: '#ff2fa8' },
  1: { light: '#d6f7ff', dark: '#8fdcff', border: '#0bb8e0' },
};

function faceTexture(kind: PieceKind, label: string, promoted: boolean, owner: Side): Texture {
  const key = `${kind}/${label}/${promoted}/${owner}`;
  let t = textureCache.get(key);
  if (!t) {
    const spec = PIECE_SPECS[kind];
    const outline = pieceOutline(spec).map((p) => ({
      x: (p.x + spec.width / 2) / spec.width,
      y: (p.z + spec.length / 2) / spec.length,
    }));
    t = pieceFaceTexture(label, promoted, key.length * 977 + label.charCodeAt(0), { ...FACE_TINTS[owner], outline });
    textureCache.set(key, t);
  }
  return t;
}

/** Tapered wedge geometry with groups: 0 = sides, 1 = top (front face), 2 = bottom (back face). */
export function pieceGeometry(kind: PieceKind): BufferGeometry {
  const cached = geometryCache.get(kind);
  if (cached) return cached;
  const spec = PIECE_SPECS[kind];
  const outline = pieceOutline(spec);
  const slope = faceSlope(spec);
  const faceNormalLen = Math.sqrt(1 + slope * slope);
  const w = spec.width;
  const l = spec.length;
  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const geo = new BufferGeometry();
  let start = 0;
  const n = outline.length;
  // Sides.
  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    // Outward normal for a CCW (seen from +y) loop in the xz plane.
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const len = Math.hypot(ex, ez);
    const nx = -ez / len;
    const nz = ex / len;
    const ha = halfThickness(spec, a.z);
    const hb = halfThickness(spec, b.z);
    const quad = [
      [a.x, ha, a.z, 0, 1],
      [a.x, -ha, a.z, 0, 0],
      [b.x, -hb, b.z, 1, 0],
      [a.x, ha, a.z, 0, 1],
      [b.x, -hb, b.z, 1, 0],
      [b.x, hb, b.z, 1, 1],
    ];
    for (const [x, y, z, u, v] of quad) {
      pos.push(x, y, z);
      nrm.push(nx, 0, nz);
      uv.push(u, v);
    }
  }
  geo.addGroup(start, n * 6, 0);
  start = n * 6;
  // Top and bottom faces (fan from vertex 0; the pentagon is convex).
  for (const [sign, group] of [
    [1, 1],
    [-1, 2],
  ] as const) {
    let count = 0;
    for (let i = 1; i < n - 1; i++) {
      const tri = sign > 0 ? [0, i, i + 1] : [0, i + 1, i];
      for (const k of tri) {
        const p = outline[k];
        pos.push(p.x, sign * halfThickness(spec, p.z), p.z);
        nrm.push(0, sign / faceNormalLen, -slope / faceNormalLen);
        const u = sign > 0 ? (p.x + w / 2) / w : (w / 2 - p.x) / w;
        uv.push(u, (l / 2 - p.z) / l);
        count++;
      }
    }
    geo.addGroup(start, count, group);
    start += count;
  }
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geo.computeBoundingSphere();
  geometryCache.set(kind, geo);
  return geo;
}

export class PieceMesh extends Mesh<BufferGeometry, MeshStandardMaterial[]> {
  readonly pieceId: number;
  private readonly sideMat: MeshStandardMaterial;
  private readonly faceMats: MeshStandardMaterial[];
  private glow = 0;
  /** King only: a floating crown kept upright above the piece (add it to the scene). */
  readonly crown: Sprite | null = null;
  private readonly aura: Mesh<RingGeometry, MeshBasicMaterial> | null = null;

  constructor(pieceId: number, kind: PieceKind, owner: Side) {
    const spec = PIECE_SPECS[kind];
    const sideMat = new MeshStandardMaterial({
      color: OWNER_COLORS[owner].clone().multiplyScalar(0.6),
      roughness: 0.4,
      emissive: OWNER_COLORS[owner].clone(),
      emissiveIntensity: 0.9,
    });
    const top = new MeshStandardMaterial({
      map: faceTexture(kind, frontLabel(kind, owner), false, owner),
      roughness: 0.45,
      emissive: new Color('#000000'),
    });
    const bottom = new MeshStandardMaterial({
      map: faceTexture(kind, spec.back, true, owner),
      roughness: 0.45,
      emissive: new Color('#000000'),
    });
    super(pieceGeometry(kind), [sideMat, top, bottom]);
    this.pieceId = pieceId;
    this.sideMat = sideMat;
    this.faceMats = [top, bottom];
    this.castShadow = true;
    this.receiveShadow = true;
    if (kind === 'K') {
      this.crown = new Sprite(
        new SpriteMaterial({ map: crownTexture(`#${OWNER_COLORS[owner].getHexString()}`), depthWrite: false }),
      );
      this.crown.scale.set(3.4, 3.4, 1);
      // Drawn above its anchor in screen space, so it never covers the piece's face.
      this.crown.center.set(0.5, -0.45);
      this.crown.renderOrder = 2;
      // Gold ring around the base, in the piece's own frame so it lies on the board.
      this.aura = new Mesh(
        new RingGeometry(spec.width * 0.75, spec.width * 1.05, 40),
        new MeshBasicMaterial({ color: '#ffd21f', transparent: true, opacity: 0.8, blending: AdditiveBlending, depthWrite: false, side: DoubleSide }),
      );
      this.aura.rotation.x = -Math.PI / 2;
      this.aura.position.y = -halfThickness(spec, 0) + 0.05;
      this.add(this.aura);
    }
  }

  /** Animates the king marker; call after the piece transform is updated. */
  updateMarker(time: number): void {
    if (!this.crown || !this.aura) return;
    const pulse = 0.5 + 0.5 * Math.sin(time * 4);
    this.crown.visible = this.visible;
    this.crown.position.copy(this.position);
    this.crown.position.y += 1.2;
    this.crown.center.y = -0.45 - Math.sin(time * 2.5) * 0.12;
    const s = 2.8 + pulse * 0.35;
    this.crown.scale.set(s, s, 1);
    this.aura.material.opacity = 0.45 + pulse * 0.45;
    this.aura.scale.setScalar(1 + pulse * 0.12);
  }

  dispose(): void {
    for (const mat of this.material) mat.dispose();
    this.crown?.material.dispose();
    this.aura?.geometry.dispose();
    this.aura?.material.dispose();
  }

  /** 0..1 highlight for selectable / selected pieces. */
  setHighlight(level: number): void {
    this.glow = level;
    for (const m of this.faceMats) {
      m.emissive.setRGB(level * 0.35, level * 0.3, level * 0.1);
    }
    this.sideMat.emissiveIntensity = 0.9 + level * 2.5;
  }

  get highlight(): number {
    return this.glow;
  }
}
