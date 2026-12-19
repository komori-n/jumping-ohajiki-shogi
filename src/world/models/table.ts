import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  type Material,
} from 'three';
import {
  BOARD,
  BOARD_FRAMES,
  CELL,
  KOMADAI,
  KOMADAI_HEIGHT,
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
    emissiveIntensity: 0.9,
    roughness: 0.5,
  });
  const materials: Material[] = [side, side, top, side, side, side];
  const board = shadowed(
    new Mesh(new BoxGeometry(BOARD.width, BOARD.thickness, BOARD.depth), materials),
  );
  board.position.y = -BOARD.thickness / 2;
  group.add(board);

  // Glowing strips along the top edges.
  const neon = neonMaterial(OWNER_COLORS[index]);
  const strip = 0.35;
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

  // Legs: tapered "kuchinashi"-like posts with a glowing ring.
  const legMat = new MeshStandardMaterial({ map: woodTexture(51 + index, '#d9a050', '#a8661f'), roughness: 0.6 });
  const legGeo = new CylinderGeometry(BOARD.legSize / 2, BOARD.legSize / 2.8, BOARD.legLength, 12);
  const ringGeo = new CylinderGeometry(BOARD.legSize / 2 + 0.15, BOARD.legSize / 2 + 0.15, 0.6, 16);
  for (const p of legLocalPositions()) {
    const leg = shadowed(new Mesh(legGeo, legMat));
    leg.position.copy(p);
    group.add(leg);
    const ring = new Mesh(ringGeo, neon);
    ring.position.set(p.x, p.y + BOARD.legLength * 0.25, p.z);
    group.add(ring);
  }

  group.position.copy(frame.position);
  group.quaternion.copy(frame.quaternion);
  return group;
}

const KOMADAI_COLORS = ['#ffe600', '#7dff3a', '#ff7a00', '#b55cff'].map((c) => new Color(c));

function buildKomadai(index: number): Group {
  const group = new Group();
  const wood = new MeshStandardMaterial({ map: woodTexture(71 + index, '#e7ad5c', '#b06e28'), roughness: 0.6 });
  const plate = shadowed(new Mesh(new BoxGeometry(KOMADAI.top, KOMADAI.plate, KOMADAI.top), wood));
  plate.position.y = KOMADAI_HEIGHT - KOMADAI.plate / 2;
  group.add(plate);
  const neon = neonMaterial(KOMADAI_COLORS[index % KOMADAI_COLORS.length], 3);
  const edge = new Mesh(new BoxGeometry(KOMADAI.top + 0.3, 0.3, KOMADAI.top + 0.3), neon);
  edge.position.y = KOMADAI_HEIGHT - KOMADAI.plate - 0.1;
  group.add(edge);
  const legH = KOMADAI_HEIGHT - KOMADAI.plate;
  const legGeo = new CylinderGeometry(KOMADAI.legSize / 2, KOMADAI.legSize / 2, legH, 10);
  const off = KOMADAI.top / 2 - KOMADAI.legSize;
  for (const [dx, dz] of [
    [off, off],
    [-off, off],
    [off, -off],
    [-off, -off],
  ]) {
    const leg = shadowed(new Mesh(legGeo, wood));
    leg.position.set(dx, legH / 2, dz);
    group.add(leg);
  }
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
