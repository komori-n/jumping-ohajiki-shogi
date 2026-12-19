import { Vector3 } from 'three';
import { PIECE_SPECS } from '../game/pieces';
import { decideOutcome, ownerOf } from '../game/rules';
import { BOARD, BOARD_FRAMES, CPU, boardUnder, toLocal, type Side } from '../world/layout';
import { TableWorld, surfaceDirection, type PieceState, type Rapier, type WorldSnapshot } from '../world/physics';

export type DifficultyKey = 'easy' | 'normal' | 'hard';

export interface Difficulty {
  label: string;
  candidates: number;
  /** Execution noise applied after planning. */
  angleNoise: number;
  powerNoise: number;
}

export const DIFFICULTIES: Record<DifficultyKey, Difficulty> = {
  easy: { label: 'よわい', candidates: 8, angleNoise: 0.16, powerNoise: 0.05 },
  normal: { label: 'ふつう', candidates: 28, angleNoise: 0.05, powerNoise: 0.02 },
  hard: { label: 'つよい', candidates: 72, angleNoise: 0.012, powerNoise: 0.006 },
};

export interface Shot {
  pieceId: number;
  /** In-plane angle on the board the piece rests on; 0 = straight uphill. */
  angle: number;
  power: number;
}

/** Small deterministic PRNG so plans are reproducible for a given seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function currentOwner(p: PieceState): Side {
  return ownerOf(p.initialOwner, p.flipped);
}

/** Pieces `side` may flick: currently owned and resting on a board. */
export function flickablePieces(tw: TableWorld, side: Side): number[] {
  return tw.pieces
    .filter((p) => !p.out && currentOwner(p) === side)
    .filter((p) => {
      const pos = tw.position(p.id);
      return pos !== null && boardUnder(pos) !== null;
    })
    .map((p) => p.id);
}

/** World direction for a shot on the board the piece rests on. */
export function shotDirection(tw: TableWorld, shot: Shot): Vector3 | null {
  const pos = tw.position(shot.pieceId);
  if (!pos) return null;
  const side = boardUnder(pos);
  if (side === null) return null;
  return surfaceDirection(side, shot.angle);
}

function kingId(tw: TableWorld, side: Side): number {
  return tw.pieces.findIndex((p) => p.kind === 'K' && p.initialOwner === side);
}

/** In-plane angle from a piece toward a world target, measured on the piece's board. */
function angleToward(tw: TableWorld, pieceId: number, target: Vector3): number | null {
  const pos = tw.position(pieceId);
  if (!pos) return null;
  const side = boardUnder(pos);
  if (side === null) return null;
  const frame = BOARD_FRAMES[side];
  const a = toLocal(frame, pos);
  const b = toLocal(frame, target);
  return Math.atan2(b.x - a.x, -(b.z - a.z));
}

function generateCandidates(tw: TableWorld, side: Side, count: number, rand: () => number): Shot[] {
  const mine = flickablePieces(tw, side);
  const nonKing = mine.filter((id) => tw.pieces[id].kind !== 'K');
  const pool = nonKing.length > 0 ? nonKing : mine;
  const enemyKing = tw.position(kingId(tw, (1 - side) as Side));
  const shots: Shot[] = [];
  if (pool.length === 0) return shots;
  for (let i = 0; i < count; i++) {
    const pieceId = pool[Math.floor(rand() * pool.length)];
    const pos = tw.position(pieceId)!;
    const onOwnBoard = boardUnder(pos) === side;
    let angle = enemyKing ? (angleToward(tw, pieceId, enemyKing) ?? 0) : 0;
    angle += (rand() - 0.5) * 0.5;
    let power: number;
    if (onOwnBoard) {
      // Most shots aim at the jump window; a few try wild power.
      power = rand() < 0.8 ? 0.6 + rand() * 0.14 : 0.4 + rand() * 0.6;
    } else {
      power = 0.12 + rand() * 0.45;
    }
    shots.push({ pieceId, angle, power });
  }
  return shots;
}

interface Summary {
  out: boolean;
  owner: Side;
  pos: Vector3 | null;
}

function summarize(tw: TableWorld): Summary[] {
  return tw.pieces.map((p) => ({
    out: p.out,
    owner: currentOwner(p),
    pos: tw.position(p.id),
  }));
}

/** Simulates a shot to rest (or a time limit) and resolves outs and flips. */
export function simulateShot(tw: TableWorld, shot: Shot, maxSeconds = 5): void {
  const dir = shotDirection(tw, shot);
  if (!dir) return;
  tw.flick(shot.pieceId, dir, shot.power);
  const steps = Math.round(maxSeconds * 120);
  for (let i = 0; i < steps; i++) {
    tw.step();
    tw.collectFallen();
    if (i > 60 && i % 10 === 0 && tw.isSettled()) break;
  }
  tw.resolve();
}

/** Distance (cm) from a world point to the nearest edge of the board it is on. */
function edgeDistance(pos: Vector3): number {
  const side = boardUnder(pos);
  if (side === null) return 0;
  const l = toLocal(BOARD_FRAMES[side], pos);
  return Math.min(BOARD.width / 2 - Math.abs(l.x), BOARD.depth / 2 - Math.abs(l.z));
}

export function scoreOutcome(before: Summary[], after: TableWorld, side: Side): number {
  const enemy = (1 - side) as Side;
  const kings: [{ out: boolean; flipped: boolean }, { out: boolean; flipped: boolean }] = [
    { out: false, flipped: false },
    { out: false, flipped: false },
  ];
  for (const p of after.pieces) {
    if (p.kind === 'K') kings[p.initialOwner] = { out: p.out, flipped: p.flipped };
  }
  const outcome = decideOutcome(kings);
  if (outcome) {
    if (outcome.kind === 'draw') return -500;
    return outcome.winner === side ? 100000 : -100000;
  }
  let score = 0;
  for (const p of after.pieces) {
    if (p.kind === 'K') continue;
    const b = before[p.id];
    if (b.out) continue;
    const v = PIECE_SPECS[p.kind].value + 2;
    const owner = currentOwner(p);
    if (b.owner === enemy) {
      if (p.out) score += v * 10;
      else if (owner === side) score += v * 14;
    } else {
      if (p.out) score -= v * 6;
      else if (owner === enemy) score -= v * 12;
    }
  }
  const enemyKing = after.position(kingId(after, enemy));
  const enemyKingBefore = before[kingId(after, enemy)].pos;
  if (enemyKing) {
    score += Math.max(0, 8 - edgeDistance(enemyKing)) * 6;
    if (enemyKingBefore) score += Math.min(enemyKing.distanceTo(enemyKingBefore), 10) * 3;
  }
  const myKing = after.position(kingId(after, side));
  if (myKing) score -= Math.max(0, 8 - edgeDistance(myKing)) * 8;
  return score;
}

export interface PlanResult {
  shot: Shot | null;
  score: number;
  evaluated: number;
}

/** Picks the best of `difficulty.candidates` random shots by simulating each from `snap`. */
export function planShot(
  R: Rapier,
  snap: WorldSnapshot,
  difficulty: Difficulty,
  seed: number,
  side: Side = CPU,
): PlanResult {
  const rand = mulberry32(seed);
  const base = TableWorld.fromSnapshot(R, snap);
  const before = summarize(base);
  const candidates = generateCandidates(base, side, difficulty.candidates, rand);
  base.free();
  let best: Shot | null = null;
  let bestScore = -Infinity;
  for (const shot of candidates) {
    const tw = TableWorld.fromSnapshot(R, snap);
    simulateShot(tw, shot);
    const s = scoreOutcome(before, tw, side);
    tw.free();
    if (s > bestScore) {
      bestScore = s;
      best = shot;
    }
  }
  return { shot: best, score: bestScore, evaluated: candidates.length };
}

/** Applies execution noise according to difficulty. */
export function jitterShot(shot: Shot, difficulty: Difficulty, rand: () => number): Shot {
  const gauss = () => (rand() + rand() + rand() - 1.5) / 1.5;
  return {
    pieceId: shot.pieceId,
    angle: shot.angle + gauss() * difficulty.angleNoise,
    power: Math.min(1, Math.max(0.05, shot.power + gauss() * difficulty.powerNoise)),
  };
}

