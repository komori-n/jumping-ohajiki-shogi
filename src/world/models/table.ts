import {
  BoxGeometry,
  type BufferGeometry,
  Color,
  Group,
  LatheGeometry,
  Mesh,
  MeshStandardMaterial,
  TorusGeometry,
  Vector2,
  type Material,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {
  BOARD,
  BOARD_FRAMES,
  CELL,
  KOMADAI,
  KOMADAI_WAIST,
  komadaiPositions,
  legLocalPositions,
} from '../layout';
import { boardTopTextures, woodTexture } from '../textures';
import { OWNER_COLORS } from './piece';

function shadowed<T extends Mesh>(mesh: T): T {
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function neonMaterial(color: Color, intensity = 2.5): MeshStandardMaterial {
  return new MeshStandardMaterial({
    color: color.clone().multiplyScalar(0.3),
    emissive: color,
    emissiveIntensity: intensity,
  });
}

function buildBoard(index: 0 | 1): Group {
  const frame = BOARD_FRAMES[index];
  const group = new Group();
  const { map, emissive } = boardTopTextures(11 + index, CELL.x, CELL.z, BOARD.width, BOARD.depth);
  const side = new MeshStandardMaterial({ map: woodTexture(31 + index, '#e8b465', '#b87a30'), roughness: 0.6 });
  const top = new MeshStandardMaterial({
    map,
    emissiveMap: emissive,
    emissive: OWNER_COLORS[index],
    emissiveIntensity: 1.3,
    roughness: 0.45,
  });
  const materials: Material[] = [side, side, top, side, side, side];
  const board = shadowed(
    new Mesh(new BoxGeometry(BOARD.width, BOARD.thickness, BOARD.depth), materials),
  );
  board.position.y = -BOARD.thickness / 2;
  group.add(board);

  // Glowing strips along the top edges.
  const neon = neonMaterial(OWNER_COLORS[index], 1.1);
  const strip = 0.25;
  for (const [w, d, x, z] of [
    [BOARD.width + strip, strip, 0, -BOARD.depth / 2],
    [BOARD.width + strip, strip, 0, BOARD.depth / 2],
    [strip, BOARD.depth + strip, -BOARD.width / 2, 0],
    [strip, BOARD.depth + strip, BOARD.width / 2, 0],
  ]) {
    const m = new Mesh(new BoxGeometry(w, strip, d), neon);
    m.position.set(x, 0, z);
    group.add(m);
  }

  // Legs: "kuchinashi" (gardenia fruit) shaped posts with six ridges and a glowing collar.
  const legMat = new MeshStandardMaterial({ map: woodTexture(51 + index, '#d9a050', '#a8661f'), roughness: 0.5 });
  const legGeo = kuchinashiLeg(BOARD.legLength);
  const ringGeo = new TorusGeometry(2.35, 0.18, 8, 32);
  for (const p of legLocalPositions()) {
    const leg = shadowed(new Mesh(legGeo, legMat));
    leg.position.copy(p);
    group.add(leg);
    const ring = new Mesh(ringGeo, neon);
    ring.rotation.x = Math.PI / 2;
    ring.position.set(p.x, p.y + BOARD.legLength * 0.33, p.z);
    group.add(ring);
  }

  group.position.copy(frame.position);
  group.quaternion.copy(frame.quaternion);
  return group;
}

const KOMADAI_COLORS = ['#ffe600', '#7dff3a', '#ff7a00', '#b55cff'].map((c) => new Color(c));

/** Lathe profile helper: points are (radius, y) from bottom to top. */
function lathe(profile: [number, number][], segments: number, ridges = 0, ridgeDepth = 0): BufferGeometry {
  const geo = new LatheGeometry(
    profile.map(([r, y]) => new Vector2(r, y)),
    segments,
  );
  if (ridges > 0) {
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const a = Math.atan2(z, x);
      const k = 1 + ridgeDepth * Math.cos(a * ridges);
      pos.setX(i, x * k);
      pos.setZ(i, z * k);
    }
    geo.computeVertexNormals();
  }
  return geo;
}

/** Shogi board leg shaped like a gardenia fruit, centered on its middle. */
function kuchinashiLeg(length: number): BufferGeometry {
  const h = length / 2;
  const profile: [number, number][] = [
    [0, -h],
    [1.7, -h],
    [2.0, -h + 0.25],
    [1.6, -h + 0.7],
    [1.9, -h + 1.4],
    [2.6, -h + 2.6],
    [3.15, -h + 4.0],
    [3.25, -h + 4.8],
    [3.0, -h + 5.8],
    [2.3, -h + 6.7],
    [2.0, -h + 7.1],
    [2.6, -h + 7.5],
    [2.7, h],
    [0, h],
  ];
  return lathe(profile, 48, 6, 0.07);
}

/**
 * Komadai laid on its side: two square end plates joined by an hourglass column along x.
 * The board leg rests in the waist, at height KOMADAI.plateSize / 2 + KOMADAI_WAIST.
 */
function buildKomadai(index: number): Group {
  const group = new Group();
  const wood = new MeshStandardMaterial({ map: woodTexture(71 + index, '#e7ad5c', '#b06e28'), roughness: 0.45 });
  const size = KOMADAI.plateSize;
  const t = KOMADAI.plateThickness;
  const plateGeo = new RoundedBoxGeometry(t, size, size, 3, 0.4);
  const neon = neonMaterial(KOMADAI_COLORS[index % KOMADAI_COLORS.length], 2.2);
  const rimGeo = new TorusGeometry(size * 0.38, 0.14, 8, 48);
  for (const sign of [1, -1]) {
    const x = sign * (KOMADAI.length / 2 - t / 2);
    const plate = shadowed(new Mesh(plateGeo, wood));
    plate.position.set(x, size / 2, 0);
    group.add(plate);
    const rim = new Mesh(rimGeo, neon);
    rim.rotation.y = Math.PI / 2;
    rim.position.set(x + sign * (t / 2 + 0.05), size / 2, 0);
    group.add(rim);
  }
  // Hourglass column: flared ends, narrow waist in the middle where the leg sits.
  const span = KOMADAI.length - 2 * t;
  const w = KOMADAI_WAIST;
  const e = KOMADAI.endRadius;
  const profile: [number, number][] = [[0, -span / 2]];
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const y = -span / 2 + (span * i) / steps;
    const u = (2 * y) / span; // -1..1
    profile.push([w + (e - w) * Math.pow(Math.abs(u), 1.8), y]);
  }
  profile.push([0, span / 2]);
  const column = shadowed(new Mesh(lathe(profile, 40, 8, 0.03), wood));
  column.rotation.z = Math.PI / 2;
  column.position.y = size / 2;
  group.add(column);
  return group;
}

/** Static scenery: both boards and the four komadai. */
export function buildTable(): Group {
  const table = new Group();
  table.add(buildBoard(0), buildBoard(1));
  komadaiPositions().forEach((p, i) => {
    const k = buildKomadai(i);
    k.position.copy(p);
    table.add(k);
  });
  return table;
}
