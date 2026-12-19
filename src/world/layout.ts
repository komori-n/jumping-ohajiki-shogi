// Shared geometry of the table: two tilted shogi boards ("ハ" shape) on four komadai.
// Units are centimeters; y is up. The player's board (side 0) sits at +z, the CPU's board
// (side 1) at -z. Each board's local frame has its origin at the center of the top surface,
// local -z pointing to the raised center edge (toward the opponent) and local +z to the
// lowered outer edge (the owner's camp).
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';

export type Side = 0 | 1;
export const PLAYER: Side = 0;
export const CPU: Side = 1;

export const BOARD = {
  width: 33.3,
  depth: 36.4,
  thickness: 10,
  legLength: 8,
  /** Radius of the round foot at the bottom of each leg. */
  footRadius: 1.7,
  legInset: 6,
  tiltDeg: 24,
  gap: 10,
} as const;

export const CELL = {
  x: 3.5,
  z: 3.85,
} as const;

/**
 * Komadai laid on its side: two square end plates joined by an hourglass column along x.
 * The board's raised leg rests in the narrow waist of the column.
 */
export const KOMADAI = {
  plateSize: 13,
  plateThickness: 1.4,
  length: 10,
  /** Radius of the column where it meets the plates. */
  endRadius: 5.4,
} as const;

export const FLOOR_Y = 0;

const tilt = (BOARD.tiltDeg * Math.PI) / 180;
const legX = BOARD.width / 2 - BOARD.legInset;
const legZ = BOARD.depth / 2 - BOARD.legInset;
const footR = BOARD.footRadius;

/** Height at which the raised legs must be supported to give the board its tilt. */
export const SUPPORT_HEIGHT = 2 * legZ * Math.sin(tilt);
/** Radius of the komadai column at its waist (the leg rests on top of it). */
export const KOMADAI_WAIST = SUPPORT_HEIGHT - KOMADAI.plateSize / 2;

// The lowest point of each outer leg's foot touches the floor.
const boardCenterY =
  (BOARD.thickness + BOARD.legLength) * Math.cos(tilt) + (legZ + footR) * Math.sin(tilt);
const boardCenterZ =
  BOARD.gap / 2 + BOARD.thickness * Math.sin(tilt) + (BOARD.depth / 2) * Math.cos(tilt);

export interface BoardFrame {
  side: Side;
  position: Vector3;
  quaternion: Quaternion;
  matrix: Matrix4;
  inverse: Matrix4;
  normal: Vector3;
  /** Direction along the surface pointing up the slope (toward the center gap). */
  uphill: Vector3;
}

function makeFrame(side: Side): BoardFrame {
  const q = new Quaternion().setFromEuler(new Euler(tilt, side === PLAYER ? 0 : Math.PI, 0, 'YXZ'));
  const position = new Vector3(0, boardCenterY, side === PLAYER ? boardCenterZ : -boardCenterZ);
  const matrix = new Matrix4().compose(position, q, new Vector3(1, 1, 1));
  return {
    side,
    position,
    quaternion: q,
    matrix,
    inverse: matrix.clone().invert(),
    normal: new Vector3(0, 1, 0).applyQuaternion(q),
    uphill: new Vector3(0, 0, -1).applyQuaternion(q),
  };
}

export const BOARD_FRAMES: readonly [BoardFrame, BoardFrame] = [makeFrame(PLAYER), makeFrame(CPU)];

/** Local leg center positions (relative to the board top-center frame). */
export function legLocalPositions(): Vector3[] {
  const y = -BOARD.thickness - BOARD.legLength / 2;
  return [
    new Vector3(legX, y, -legZ),
    new Vector3(-legX, y, -legZ),
    new Vector3(legX, y, legZ),
    new Vector3(-legX, y, legZ),
  ];
}

/**
 * World positions of the komadai, two per board: x/z at the contact point under each raised
 * leg, y on the floor. The column axis runs along x, so the leg sits in its waist.
 */
export function komadaiPositions(): Vector3[] {
  const result: Vector3[] = [];
  for (const frame of BOARD_FRAMES) {
    for (const x of [legX, -legX]) {
      // Lowest point of the raised leg's foot.
      const p = new Vector3(x, -BOARD.thickness - BOARD.legLength, -legZ + footR).applyMatrix4(frame.matrix);
      result.push(new Vector3(p.x, FLOOR_Y, p.z));
    }
  }
  return result;
}

/** Local (board frame) center of a square. file 1..9 (1 = right from the owner), rank 1..9 (9 = owner's back rank). */
export function squareLocal(file: number, rank: number): Vector3 {
  return new Vector3((5 - file) * CELL.x, 0, (rank - 5) * CELL.z);
}

export function toLocal(frame: BoardFrame, world: Vector3, out = new Vector3()): Vector3 {
  return out.copy(world).applyMatrix4(frame.inverse);
}

/** Margin around the top rectangle within which a piece center still counts as on the board. */
const ON_BOARD_MAX_HEIGHT = 4;

/** Returns the side of the board a world point rests on, or null if it is not on any board. */
export function boardUnder(world: Vector3): Side | null {
  const tmp = new Vector3();
  for (const frame of BOARD_FRAMES) {
    toLocal(frame, world, tmp);
    if (
      Math.abs(tmp.x) <= BOARD.width / 2 &&
      Math.abs(tmp.z) <= BOARD.depth / 2 &&
      tmp.y >= -0.5 &&
      tmp.y <= ON_BOARD_MAX_HEIGHT
    ) {
      return frame.side;
    }
  }
  return null;
}

export const TABLE_CENTER = new Vector3(0, boardCenterY, 0);
