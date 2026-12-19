import { Vector3 } from 'three';
import { PIECE_SPECS } from '../game/pieces';
import { decideOutcome } from '../game/rules';
import { BOARD, BOARD_FRAMES, CPU, boardUnder, toLocal, type Side } from '../world/layout';
import { TableWorld, quat, surfaceDirection, vec, type Rapier, type WorldSnapshot } from '../world/physics';
import { TrajectoryProbe } from '../game/predict';

export type DifficultyKey = 'easy' | 'normal' | 'hard';

export interface Difficulty {
  label: string;
  /** Number of candidate shots simulated. */
  candidates: number;
  /** The best `robustTop` candidates are re-simulated `robustSamples` times with noise. */
  robustTop: number;
  robustSamples: number;
  /** Execution noise applied after planning. */
  angleNoise: number;
  powerNoise: number;
}

export const DIFFICULTIES: Record<DifficultyKey, Difficulty> = {
  easy: { label: 'よわい', candidates: 6, robustTop: 0, robustSamples: 0, angleNoise: 0.2, powerNoise: 0.06 },
  normal: { label: 'ふつう', candidates: 22, robustTop: 3, robustSamples: 2, angleNoise: 0.05, powerNoise: 0.015 },
  hard: { label: 'つよい', candidates: 44, robustTop: 6, robustSamples: 3, angleNoise: 0.015, powerNoise: 0.005 },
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

/** Pieces `side` may flick: currently owned and resting on a board. */
export function flickablePieces(tw: TableWorld, side: Side): number[] {
  return tw.pieces
    .filter((p) => !p.out && p.owner === side)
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

/** Random enemy non-king piece, preferring ones close to an edge (easy to knock off). */
function pickTarget(tw: TableWorld, enemy: Side, rand: () => number): Vector3 | null {
  const targets = tw.pieces
    .filter((p) => !p.out && p.owner === enemy && p.kind !== 'K')
    .map((p) => tw.position(p.id))
    .filter((p): p is Vector3 => p !== null && boardUnder(p) !== null);
  if (targets.length === 0) return null;
  const weights = targets.map((p) => 1 / (1 + edgeDistance(p)));
  let r = rand() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < targets.length; i++) {
    r -= weights[i];
    if (r <= 0) return targets[i];
  }
  return targets[targets.length - 1];
}

/**
 * Finds a power that makes the piece touch down `shortBy` cm before `target` (measured along
 * the horizontal shot direction), using the single-piece trajectory probe.
 */
function aimPower(
  tw: TableWorld,
  probe: TrajectoryProbe,
  pieceId: number,
  angle: number,
  target: Vector3,
  shortBy: number,
): number | null {
  const body = tw.body(pieceId);
  if (!body) return null;
  const pos = vec(body.translation());
  const side = boardUnder(pos);
  if (side === null) return null;
  const dir = surfaceDirection(side, angle);
  const flat = new Vector3(dir.x, 0, dir.z).normalize();
  const rot = quat(body.rotation());
  const kind = tw.pieces[pieceId].kind;
  let lo = 0.3;
  let hi = 1.0;
  for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) / 2;
    const path = probe.predict(kind, pos, rot, side, dir, mid);
    const end = path[path.length - 1];
    const d = end.clone().sub(target).dot(flat) + shortBy;
    if (d < 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function generateCandidates(
  tw: TableWorld,
  probe: TrajectoryProbe,
  side: Side,
  count: number,
  rand: () => number,
): Shot[] {
  const mine = flickablePieces(tw, side);
  const enemy = (1 - side) as Side;
  const shots: Shot[] = [];
  if (mine.length === 0) return shots;
  const onOwn = mine.filter((id) => boardUnder(tw.position(id)!) === side);
  const onEnemy = mine.filter((id) => boardUnder(tw.position(id)!) !== side);
  const king = mine.find((id) => tw.pieces[id].kind === 'K');
  const pick = (ids: number[]) => ids[Math.floor(rand() * ids.length)];
  // Own pieces that could easily be knocked off.
  const exposed = onOwn.filter((id) => tw.pieces[id].kind !== 'K' && danger(tw.position(id)!, side) > 0.2);
  const defenseShare = exposed.length > 0 ? Math.min(0.55, 0.2 + 0.08 * exposed.length) : 0;
  const center = BOARD_FRAMES[side].position;

  for (let i = 0; i < count; i++) {
    const roll = rand();
    const target = pickTarget(tw, enemy, rand);
    if (roll < defenseShare) {
      // Defense: move an exposed piece toward the middle of its board.
      const pieceId = pick(exposed);
      const angle = (angleToward(tw, pieceId, center) ?? 0) + (rand() - 0.5) * 0.6;
      shots.push({ pieceId, angle, power: 0.15 + rand() * 0.25 });
      continue;
    }
    if (roll < defenseShare + 0.15 && onEnemy.length > 0 && target) {
      // A piece already in the enemy camp (preferably the king): slide it into a target.
      const pieceId = king !== undefined && onEnemy.includes(king) && rand() < 0.7 ? king : pick(onEnemy);
      const angle = (angleToward(tw, pieceId, target) ?? 0) + (rand() - 0.5) * 0.15;
      shots.push({ pieceId, angle, power: 0.15 + rand() * 0.4 });
      continue;
    }
    if (onOwn.length === 0 || !target) {
      shots.push({ pieceId: pick(mine), angle: (rand() - 0.5) * 0.6, power: 0.3 + rand() * 0.6 });
      continue;
    }
    // Attack: mostly with the king, which respawns and so risks nothing but tempo.
    const shooters = onOwn.filter((id) => tw.pieces[id].kind !== 'K');
    const kingReady = king !== undefined && onOwn.includes(king);
    const pieceId = kingReady && (rand() < 0.85 || shooters.length === 0) ? king : pick(shooters.length > 0 ? shooters : onOwn);
    const angle = (angleToward(tw, pieceId, target) ?? 0) + (rand() - 0.5) * 0.08;
    const power = aimPower(tw, probe, pieceId, angle, target, 1 + rand() * 6) ?? 0.65;
    shots.push({ pieceId, angle, power });
  }
  return shots;
}

interface Summary {
  out: boolean;
}

function summarize(tw: TableWorld): Summary[] {
  return tw.pieces.map((p) => ({ out: p.out }));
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

/**
 * How likely a piece of `owner` at `pos` is to be knocked off (0 = safe, 1 = on the brink).
 * Pieces near the low outer edge or the sides of their own board are at risk; a piece
 * stranded on the enemy board is always fairly exposed.
 */
function danger(pos: Vector3, owner: Side): number {
  const side = boardUnder(pos);
  if (side === null) return 1;
  const l = toLocal(BOARD_FRAMES[side], pos);
  const toOuter = BOARD.depth / 2 - l.z;
  const toSide = BOARD.width / 2 - Math.abs(l.x);
  const toInner = l.z + BOARD.depth / 2;
  const d = Math.min(toOuter, toSide, toInner + 4);
  const edge = Math.max(0, 9 - d) / 9;
  return side === owner ? edge : Math.max(0.6, edge);
}

export function scoreOutcome(before: Summary[], after: TableWorld, side: Side): number {
  const remaining = after.remaining();
  const outcome = decideOutcome(remaining);
  if (outcome) {
    if (outcome.kind === 'draw') return -500;
    return outcome.winner === side ? 100000 : -100000;
  }
  const enemy = (1 - side) as Side;
  // Every piece matters more as the army shrinks.
  const ownWeight = 1 + 12 / Math.max(1, remaining[side]);
  // Guarding exposed pieces matters little in the opening (the back rank always sits near
  // the edge) and becomes critical as the army shrinks.
  const guard = Math.min(1, Math.max(0.12, (12 - remaining[side]) / 9));
  const enemyWeight = 1 + 6 / Math.max(1, remaining[enemy]);
  let score = 0;
  for (const p of after.pieces) {
    if (before[p.id].out) continue;
    const mine = p.owner === side;
    if (p.kind === 'K') {
      // A fallen king only costs tempo: it respawns.
      if (p.out) score += mine ? -8 : 6;
      continue;
    }
    const v = PIECE_SPECS[p.kind].value + 3;
    const pos = after.position(p.id);
    const risk = p.out || !pos ? 1 : danger(pos, p.owner);
    if (mine) {
      // An exposed piece is likely to be knocked off next turn: count it as nearly lost.
      score -= v * ownWeight * 12 * (p.out ? 1 : risk * guard);
    } else {
      score += v * enemyWeight * (p.out ? 10 : 2.5 * risk);
    }
  }
  return score;
}

export interface PlanResult {
  shot: Shot | null;
  score: number;
  evaluated: number;
  /** All first-pass candidates with their scores, best first (for inspection and tests). */
  ranked: { shot: Shot; score: number }[];
}

/**
 * Picks a shot: simulates candidates from `snap`, then re-simulates the best ones with the
 * difficulty's execution noise and keeps the most reliable.
 */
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
  const probe = new TrajectoryProbe(R);
  const candidates = generateCandidates(base, probe, side, difficulty.candidates, rand);
  probe.free();
  base.free();
  const evaluate = (shot: Shot): number => {
    const tw = TableWorld.fromSnapshot(R, snap);
    simulateShot(tw, shot);
    const s = scoreOutcome(before, tw, side);
    tw.free();
    return s;
  };
  let scored = candidates.map((shot) => ({ shot, score: evaluate(shot) }));
  let evaluated = scored.length;
  scored.sort((a, b) => b.score - a.score);
  const ranked = scored.slice();
  if (difficulty.robustTop > 0 && difficulty.robustSamples > 0) {
    const top = scored.slice(0, difficulty.robustTop).map(({ shot, score }) => {
      let total = score;
      for (let i = 0; i < difficulty.robustSamples; i++) {
        total += evaluate(jitterShot(shot, difficulty, rand));
        evaluated++;
      }
      return { shot, score: total / (difficulty.robustSamples + 1) };
    });
    scored = top.sort((a, b) => b.score - a.score);
  }
  const best = scored[0];
  return { shot: best?.shot ?? null, score: best?.score ?? -Infinity, evaluated, ranked };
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

