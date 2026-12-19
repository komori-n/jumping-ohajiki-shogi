import { Vector3 } from 'three';
import { PIECE_SPECS } from '../game/pieces';
import { decideOutcome } from '../game/rules';
import { BOARD, BOARD_FRAMES, CPU, PLAYER, boardUnder, toLocal, type Side } from '../world/layout';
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
  /** Lookahead: the best finalists are checked against `replies` simulated enemy replies. */
  replyTop: number;
  replies: number;
  /** Time budget (ms) for the robust and lookahead stages; past it the best so far is played. */
  budgetMs: number;
  /** Execution noise applied after planning. */
  angleNoise: number;
  powerNoise: number;
}

export const DIFFICULTIES: Record<DifficultyKey, Difficulty> = {
  easy: { label: 'よわい', candidates: 6, robustTop: 0, robustSamples: 0, replyTop: 0, replies: 0, budgetMs: Infinity, angleNoise: 0.2, powerNoise: 0.06 },
  normal: { label: 'ふつう', candidates: 22, robustTop: 3, robustSamples: 2, replyTop: 0, replies: 0, budgetMs: Infinity, angleNoise: 0.05, powerNoise: 0.015 },
  hard: { label: 'つよい', candidates: 36, robustTop: 5, robustSamples: 1, replyTop: 5, replies: 10, budgetMs: 1500, angleNoise: 0.005, powerNoise: 0.0015 },
};

export interface Shot {
  pieceId: number;
  /** In-plane angle on the board the piece rests on; 0 = straight uphill. */
  angle: number;
  power: number;
  /** Plan that produced the shot (for inspection and tests). */
  category?: Category;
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
 * Finds a power that makes the piece come to rest (or touch down) `shortBy` cm before
 * `target`, measured along the horizontal shot direction, using the single-piece probe.
 * A negative `shortBy` aims past the target so the piece still has speed when it arrives.
 */
function aimPower(
  tw: TableWorld,
  probe: TrajectoryProbe,
  pieceId: number,
  angle: number,
  target: Vector3,
  shortBy: number,
  lo = 0.3,
  hi = 1.0,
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

/** Smallest power (by the probe) at which the piece touches down on the `target` board. */
function minCrossingPower(
  tw: TableWorld,
  probe: TrajectoryProbe,
  pieceId: number,
  angle: number,
  target: Side,
  cache: Map<string, number | null>,
): number | null {
  // Nearby angles need nearly the same power: reuse the result per 0.05 rad bucket.
  const key = `${pieceId}:${Math.round(angle * 20)}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const result = searchCrossingPower(tw, probe, pieceId, angle, target);
  cache.set(key, result);
  return result;
}

function searchCrossingPower(tw: TableWorld, probe: TrajectoryProbe, pieceId: number, angle: number, target: Side): number | null {
  const body = tw.body(pieceId);
  if (!body) return null;
  const pos = vec(body.translation());
  const side = boardUnder(pos);
  if (side === null) return null;
  const dir = surfaceDirection(side, angle);
  const rot = quat(body.rotation());
  const kind = tw.pieces[pieceId].kind;
  const lands = (power: number) => {
    const path = probe.predict(kind, pos, rot, side, dir, power);
    return boardUnder(path[path.length - 1]) === target;
  };
  // Landing happens in a window of powers (stronger jumps overshoot the board): find the
  // first landing power on a coarse scan, then refine below it.
  let lo = 0.4;
  let hi = -1;
  for (let p = 0.45; p <= 0.9; p += 0.05) {
    if (lands(p)) {
      hi = p;
      break;
    }
    lo = p;
  }
  if (hi < 0) return null;
  for (let i = 0; i < 5; i++) {
    const mid = (lo + hi) / 2;
    if (lands(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** Board-local position of a piece, or null when it is not on a board. */
function localOn(tw: TableWorld, id: number): { side: Side; l: Vector3 } | null {
  const pos = tw.position(id);
  if (!pos) return null;
  const side = boardUnder(pos);
  if (side === null) return null;
  return { side, l: toLocal(BOARD_FRAMES[side], pos) };
}

/** Lanes the king is launched along (in-plane angles; 0 = straight uphill). */
const KING_LANES = [-0.3, -0.15, 0, 0.15, 0.3];
const LANE_HALF_WIDTH = 2.9;

/** Own pieces sitting in a lane uphill of the king (fewest over all lanes, and who they are). */
function laneBlockers(tw: TableWorld, side: Side): { count: number; ids: number[]; straight: number[] } {
  const king = tw.pieces.find((p) => p.owner === side && p.kind === 'K' && !p.out);
  const k = king ? localOn(tw, king.id) : null;
  if (!king || !k || k.side !== side) return { count: 0, ids: [], straight: [] };
  let best: number[] | null = null;
  let straight: number[] = [];
  const all = new Set<number>();
  for (const a of KING_LANES) {
    const ids: number[] = [];
    for (const p of tw.pieces) {
      if (p.out || p.owner !== side || p.id === king.id) continue;
      const o = localOn(tw, p.id);
      if (!o || o.side !== side) continue;
      const dx = o.l.x - k.l.x;
      const dz = o.l.z - k.l.z;
      const along = dx * Math.sin(a) - dz * Math.cos(a);
      const lateral = Math.abs(dx * Math.cos(a) + dz * Math.sin(a));
      if (along > 1 && lateral < LANE_HALF_WIDTH) ids.push(p.id);
    }
    ids.forEach((id) => all.add(id));
    if (a === 0) straight = ids;
    if (!best || ids.length < best.length) best = ids;
  }
  const blocked = best !== null && best.length > 0;
  return { count: best?.length ?? 0, ids: blocked ? [...all] : [], straight: blocked ? straight : [] };
}

/** Whether another own piece already sits in the `sx` (-1 left, 1 right) safe corner. */
function cornerTaken(tw: TableWorld, side: Side, sx: number, except: number): boolean {
  return tw.pieces.some((p) => {
    if (p.out || p.owner !== side || p.id === except || p.kind === 'K') return false;
    const at = localOn(tw, p.id);
    return at !== null && at.side === side && at.l.z < SAFE_ROWS_Z && Math.sign(at.l.x) === sx && Math.abs(at.l.x) > 5;
  });
}

/** World point on `side`'s board for board-local x/z. */
function boardPoint(side: Side, x: number, z: number): Vector3 {
  return new Vector3(x, 0, z).applyMatrix4(BOARD_FRAMES[side].matrix);
}

/** Enemy pieces on `board` (any kind unless `nonKing`). */
function piecesOn(tw: TableWorld, owner: Side, board: Side, nonKing: boolean): number[] {
  return tw.pieces
    .filter((p) => !p.out && p.owner === owner && (!nonKing || p.kind !== 'K'))
    .filter((p) => localOn(tw, p.id)?.side === board)
    .map((p) => p.id);
}

/**
 * Angles from a piece on the enemy board that sweep through the most targets, weighted by
 * the square of the number of targets in a piece-wide lane ahead.
 */
function sweepAngles(tw: TableWorld, pieceId: number, targets: number[]): { angle: number; weight: number }[] {
  const o = localOn(tw, pieceId);
  if (!o) return [];
  const lines: { angle: number; weight: number }[] = [];
  for (const t of targets) {
    const tl = localOn(tw, t);
    if (!tl || tl.side !== o.side) continue;
    const angle = Math.atan2(tl.l.x - o.l.x, -(tl.l.z - o.l.z));
    let n = 0;
    for (const u of targets) {
      const ul = localOn(tw, u);
      if (!ul || ul.side !== o.side) continue;
      const dx = ul.l.x - o.l.x;
      const dz = ul.l.z - o.l.z;
      const along = dx * Math.sin(angle) - dz * Math.cos(angle);
      const lateral = Math.abs(dx * Math.cos(angle) + dz * Math.sin(angle));
      if (along > 0 && lateral < LANE_HALF_WIDTH) n++;
    }
    lines.push({ angle, weight: n * n });
  }
  return lines;
}

function pickWeighted<T extends { weight: number }>(items: T[], rand: () => number): T | null {
  const total = items.reduce((a, b) => a + b.weight, 0);
  let r = rand() * total;
  for (const it of items) {
    r -= it.weight;
    if (r <= 0) return it;
  }
  return items[items.length - 1] ?? null;
}

type Category = 'kingSlide' | 'slide' | 'kingJump' | 'perch' | 'opener' | 'evict' | 'retreat' | 'jump';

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
  const kingOnEnemy = king !== undefined && onEnemy.includes(king);
  const kingOnOwn = king !== undefined && onOwn.includes(king);
  const pick = (ids: number[]) => ids[Math.floor(rand() * ids.length)];
  const remaining = tw.remaining()[side];
  const guard = guardFactor(remaining);
  const shooters = onOwn.filter((id) => tw.pieces[id].kind !== 'K');
  // Own pieces in the low half of their board: candidates for a retreat to the top rows.
  const exposed = shooters.filter((id) => danger(tw.position(id)!, side) > 0.3);
  const lane = kingOnOwn ? laneBlockers(tw, side) : null;
  const blockers = lane?.ids ?? [];
  // Joseki: the piece right in front of the king (the 5-7 pawn at the start) jumps first.
  const openers = lane && lane.straight.length > 0 ? lane.straight : blockers;
  const intruders = piecesOn(tw, enemy, side, false);
  const enemyTargets = piecesOn(tw, enemy, enemy, true);

  const weights: [Category, number][] = [];
  if (kingOnEnemy && enemyTargets.length > 0) weights.push(['kingSlide', 0.5]);
  if (onEnemy.some((id) => id !== king) && enemyTargets.length > 0) weights.push(['slide', 0.25]);
  if (kingOnOwn && enemyTargets.length > 0) weights.push(['kingJump', blockers.length > 0 ? 0.2 : 0.45]);
  // Land the king softly in the top of the enemy board, above their pieces, to sweep next turn.
  const race = tw.remaining()[enemy] <= 3;
  // Pieces in the top rows of the enemy board cannot be hit by a jump (it flies over them):
  // perch first, sweep next turn. In the endgame race other pieces may perch too.
  const topTargets = enemyTargets.filter((id) => localOn(tw, id)!.l.z < -6).length;
  const perchWeight = (blockers.length > 0 ? 0.08 : 0.2) + (topTargets / Math.max(1, enemyTargets.length)) * 0.3;
  if ((kingOnOwn || (race && shooters.length > 0)) && enemyTargets.length > 0) weights.push(['perch', perchWeight]);
  // Opening book: with the army intact, jump the piece in front of the king first.
  const book = remaining === 19 && openers === lane?.straight;
  // Still early with a single piece in front of the king: clearing it stays the main plan.
  const earlyOpener = remaining >= 14 && lane !== null && lane.straight.length === 1;
  if (blockers.length > 0 && enemyTargets.length > 0) weights.push(['opener', book || earlyOpener ? 1.2 : 0.25]);
  const kingIntrudes = intruders.some((id) => tw.pieces[id].kind === 'K');
  // Endgame race: with the enemy nearly wiped out, tempo spent on defense is mostly wasted.
  if (intruders.length > 0 && onOwn.length > 0) weights.push(['evict', kingIntrudes ? (race ? 0.3 : 0.55) : 0.15]);
  // With the enemy king already inside, a retreat only wastes the move.
  if (exposed.length > 0 && !kingIntrudes) weights.push(['retreat', (0.08 + 0.4 * guard) * (race ? 0.35 : 1)]);
  if (shooters.length > 0 && enemyTargets.length > 0) weights.push(['jump', 0.1]);
  if (book && enemyTargets.length > 0) weights.splice(0, weights.length, ['opener', 1]);
  const total = weights.reduce((a, [, w]) => a + w, 0);
  const choose = (): Category | null => {
    let r = rand() * total;
    for (const [c, w] of weights) {
      r -= w;
      if (r <= 0) return c;
    }
    return weights.length > 0 ? weights[weights.length - 1][0] : null;
  };
  const target = () => pickTarget(tw, enemy, rand);

  const tags: (Category | null)[] = [];
  const crossingCache = new Map<string, number | null>();
  for (let i = 0; i < count; i++) {
    const category = choose();
    const add = (shot: Shot) => {
      shots.push(category ? { ...shot, category } : shot);
      tags.push(category);
    };
    if (category === 'kingSlide' || category === 'slide') {
      // A piece in the enemy camp (above all the king) bulldozes pieces off the low edge.
      const pieceId = category === 'kingSlide' ? king! : pick(onEnemy.filter((id) => id !== king));
      // Mostly a full-power sweep along the line through the most pieces: taking three or
      // more down at once beats picking them off one by one.
      const line = rand() < 0.65 ? pickWeighted(sweepAngles(tw, pieceId, enemyTargets), rand) : null;
      if (line) {
        add({ pieceId, angle: line.angle + (rand() - 0.5) * 0.1, power: 0.75 + rand() * 0.25 });
        continue;
      }
      const t = target()!;
      const angle = (angleToward(tw, pieceId, t) ?? 0) + (rand() - 0.5) * 0.12;
      const power = rand() < 0.6 ? (aimPower(tw, probe, pieceId, angle, t, -4 - rand() * 14, 0.05, 0.8) ?? 0.4) : 0.15 + rand() * 0.5;
      add({ pieceId, angle, power });
      continue;
    }
    if (category === 'kingJump' || category === 'opener' || category === 'jump') {
      // Jump into the enemy camp; the opener also clears the king's launch lane.
      const pieceId = category === 'kingJump' ? king! : category === 'opener' ? pick(book || rand() < 0.75 ? openers : blockers) : pick(shooters);
      const t = target()!;
      const angle = (angleToward(tw, pieceId, t) ?? 0) + (rand() - 0.5) * 0.08;
      // Usually touch down just short of the target and slide into it; pieces in the top rows
      // (where a jump arrives) are better hit in passing by aiming a little past them.
      const tl = toLocal(BOARD_FRAMES[enemy], t);
      const shortBy = tl.z < -6 && rand() < 0.6 ? -1 - rand() * 4 : 1 + rand() * 7;
      const power = aimPower(tw, probe, pieceId, angle, t, shortBy) ?? 0.65;
      add({ pieceId, angle, power });
      continue;
    }
    if (category === 'perch') {
      // Only a jump that barely clears the gap lands softly enough to stay on the slope.
      const pieceId = kingOnOwn && (rand() < 0.7 || shooters.length === 0) ? king! : pick(shooters);
      // Mostly land in line with an enemy piece, so the piece slides down into it and stays
      // on the board; otherwise just settle high up for a sweep next turn.
      const hit = rand() < 0.6;
      const goal = hit ? tw.position(pick(enemyTargets))! : boardPoint(enemy, (rand() - 0.5) * 22, -10);
      const angle = (angleToward(tw, pieceId, goal) ?? 0) + (rand() - 0.5) * 0.04;
      const min = minCrossingPower(tw, probe, pieceId, angle, enemy, crossingCache);
      add({ pieceId, angle, power: min === null ? 0.62 : min + rand() * (hit ? 0.04 : 0.015) });
      continue;
    }
    if (category === 'evict') {
      // An enemy piece (e.g. its king) sits on our board: shoot it off.
      const t = tw.position(pick(intruders))!;
      // Our king risks only tempo, so it does most of the evicting.
      const pieceId = kingOnOwn && rand() < 0.65 ? king! : pick(onOwn);
      const angle = (angleToward(tw, pieceId, t) ?? 0) + (rand() - 0.5) * 0.1;
      // Pushing a piece off the top edge from below takes a hard shot: about 0.65 for the
      // king, 0.9 for a pawn. A weaker one only nudges it and wastes the move.
      const min = tw.pieces[pieceId].kind === 'K' ? 0.7 : 0.88;
      const aimed = aimPower(tw, probe, pieceId, angle, t, -8 - rand() * 12, 0.05, 1);
      const power = rand() < 0.5 || aimed === null ? min + rand() * (1 - min) : Math.max(min, aimed);
      add({ pieceId, angle, power });
      continue;
    }
    if (category === 'retreat') {
      // Park the piece 1.5 squares below the top edge in an upper corner, clear of the
      // king's centre lane: incoming pieces slide downhill and miss it there. Each corner
      // holds one piece; prefer the free one (the nearer one when both are free).
      const pieceId = pick(exposed);
      const o = localOn(tw, pieceId)!;
      const free = [-1, 1].filter((sx) => !cornerTaken(tw, side, sx, pieceId));
      const near = o.l.x === 0 ? (rand() < 0.5 ? -1 : 1) : Math.sign(o.l.x);
      const sx = free.length === 1 ? free[0] : near;
      const goal = boardPoint(side, sx * (SAFE_X + (rand() - 0.5) * 2), SAFE_Z + (rand() - 0.5) * 1.5);
      const angle = (angleToward(tw, pieceId, goal) ?? 0) + (rand() - 0.5) * 0.06;
      const power = aimPower(tw, probe, pieceId, angle, goal, 0, 0.05, 0.7) ?? 0.3;
      add({ pieceId, angle, power });
      continue;
    }
    add({ pieceId: pick(mine), angle: (rand() - 0.5) * 0.6, power: 0.3 + rand() * 0.6 });
  }
  return interleave(shots, tags);
}

/** Categories in evaluation order: attacks first, so a time-limited plan still sees them. */
const CATEGORY_ORDER: (Category | null)[] = ['kingSlide', 'kingJump', 'opener', 'perch', 'slide', 'evict', 'jump', 'retreat', null];

/** Round-robin over categories in priority order (keeps variety when the list is cut short). */
function interleave(shots: Shot[], tags: (Category | null)[]): Shot[] {
  const queues = CATEGORY_ORDER.map((c) => shots.filter((_, i) => tags[i] === c));
  const out: Shot[] = [];
  while (out.length < shots.length) {
    for (const q of queues) {
      const s = q.shift();
      if (s) out.push(s);
    }
  }
  return out;
}

interface Summary {
  out: boolean;
}

function summarize(tw: TableWorld): Summary[] {
  return tw.pieces.map((p) => ({ out: p.out }));
}

/** Simulates a shot to rest (or a time limit) and resolves outs and flips. */
export function simulateShot(tw: TableWorld, shot: Shot, maxSeconds = 3.5): void {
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

/** Board-local z of a safe spot: 1.5 squares below the top edge (between ranks 1 and 2). */
const SAFE_Z = -13.5;
/** Board-local |x| of the two safe corners (files 2 to 3 from either side). */
const SAFE_X = 11;
/** Pieces above this z (the top two ranks) are out of reach of pieces sliding downhill. */
const SAFE_ROWS_Z = -11.5;

/**
 * How likely a piece of `owner` at `pos` is to be knocked off (0 = safe, 1 = on the brink).
 * On its own board only the top two ranks are safe: incoming pieces land near the top and
 * slide downhill through everything below, so a piece on rank 3 lasts hardly longer than one
 * on rank 7. The top centre is where an enemy king lands, so the upper corners are safest.
 * A piece stranded on the enemy board is always fairly exposed.
 */
function danger(pos: Vector3, owner: Side): number {
  const side = boardUnder(pos);
  if (side === null) return 1;
  const l = toLocal(BOARD_FRAMES[side], pos);
  const toOuter = BOARD.depth / 2 - l.z;
  const toSide = BOARD.width / 2 - Math.abs(l.x);
  const toInner = l.z + BOARD.depth / 2;
  if (side !== owner) {
    const d = Math.min(toOuter, toSide, toInner + 4);
    return Math.max(0.6, Math.max(0, 9 - d) / 9);
  }
  const below = l.z - SAFE_ROWS_Z;
  const row = below <= 0 ? 0 : below < 3 ? (below / 3) * 0.7 : 0.7 + 0.3 * Math.min(1, (below - 3) / 18);
  const edge = (Math.max(0, 3.5 - toSide) / 3.5) * 0.6;
  const inner = (Math.max(0, 2 - toInner) / 2) * 0.5;
  const centre = below <= 0 ? (Math.max(0, 6 - Math.abs(l.x)) / 6) * 0.3 : 0;
  return Math.max(row, edge, inner, centre);
}

/** How much protecting exposed pieces matters: little in the opening, a lot when few remain. */
function guardFactor(remaining: number): number {
  return Math.min(1, Math.max(0.2, (12 - remaining) / 9));
}

/** Bonus for having the king in the enemy camp, from where it bulldozes pieces downhill. */
const KING_RAID = 35;
/** Penalty per own piece blocking every launch lane of the king. */
const LANE_BLOCK = 8;

/** Own pieces within this distance (cm) of each other can be swept off together. */
const CLUSTER_RADIUS = 7;
/** Own pieces closer than this sideways (cm) and this far apart along the slope share a file. */
const COLUMN_WIDTH = 3.2;
const COLUMN_LENGTH = 20;
/**
 * Risk of each own piece while the enemy king sits on our board: it can sweep from anywhere,
 * so moving a piece around the board does not delay its loss.
 */
const INVADED_RISK = 0.6;

/**
 * Extra risk (in piece-value units): own pieces bunched together or lined up along the slope,
 * where one shot takes several.
 */
function exposurePenalty(tw: TableWorld, side: Side): number {
  const own = tw.pieces
    .filter((p) => !p.out && p.owner === side && p.kind !== 'K')
    .map((p) => ({ v: PIECE_SPECS[p.kind].value + 3, at: localOn(tw, p.id) }))
    .filter((o): o is { v: number; at: { side: Side; l: Vector3 } } => o.at !== null && o.at.side === side);
  let penalty = 0;
  for (let i = 0; i < own.length; i++) {
    for (let j = i + 1; j < own.length; j++) {
      const d = Math.hypot(own[i].at.l.x - own[j].at.l.x, own[i].at.l.z - own[j].at.l.z);
      if (d < CLUSTER_RADIUS) penalty += Math.min(own[i].v, own[j].v) * 0.25 * (1 - d / CLUSTER_RADIUS);
      // Lined up along the slope: one piece sliding down the file takes both.
      const dx = Math.abs(own[i].at.l.x - own[j].at.l.x);
      const dz = Math.abs(own[i].at.l.z - own[j].at.l.z);
      if (dx < COLUMN_WIDTH && dz < COLUMN_LENGTH) penalty += Math.min(own[i].v, own[j].v) * 0.3 * (1 - dx / COLUMN_WIDTH);
    }
  }
  return penalty;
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
  const guard = guardFactor(remaining[side]);
  const enemyWeight = 1 + 6 / Math.max(1, remaining[enemy]);
  const invaded = after.pieces.some((p) => !p.out && p.owner === enemy && p.kind === 'K' && localOn(after, p.id)?.side === side);
  let score = 0;
  for (const p of after.pieces) {
    if (before[p.id].out) continue;
    const mine = p.owner === side;
    if (p.kind === 'K') {
      // A fallen king only costs tempo: it respawns at home.
      if (p.out) {
        score += mine ? -4 : 6;
        continue;
      }
      const at = localOn(after, p.id);
      if (!at || at.side === p.owner) continue;
      // A king raiding the other camp: worth more the more victims lie below it.
      // A raiding king can sweep any piece on that board (pieces on the top row go off
      // the inner edge). It is worth more as the victims dwindle, less on the brink.
      const victims = piecesOn(after, at.side, at.side, true).length;
      const pos = after.position(p.id)!;
      const brink = Math.max(0, 3 - edgeDistance(pos)) / 3;
      const base = (KING_RAID + 5 * Math.min(victims, 8)) * (1 - 0.5 * brink);
      if (mine) score += base * (1 + 3 / Math.max(1, remaining[enemy]));
      else score -= base;
      continue;
    }
    const v = PIECE_SPECS[p.kind].value + 3;
    const pos = after.position(p.id);
    const homeInvaded = mine && invaded && pos !== null && boardUnder(pos) === side;
    const risk = p.out || !pos ? 1 : homeInvaded ? INVADED_RISK : danger(pos, p.owner);
    if (mine) {
      // An exposed piece is likely to be knocked off next turn: count it as nearly lost.
      score -= v * ownWeight * 12 * (p.out ? 1 : risk * guard);
    } else {
      score += v * enemyWeight * (p.out ? 10 : 2.5 * risk);
    }
  }
  score -= LANE_BLOCK * Math.min(2, laneBlockers(after, side).count);
  // With the enemy king inside, rearranging the formation only wastes the move.
  if (!invaded) score -= exposurePenalty(after, side) * ownWeight * 12 * guard;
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
/** Candidates always simulated, however slow the device. */
const MIN_FIRST_PASS = 20;

export function planShot(
  R: Rapier,
  snap: WorldSnapshot,
  difficulty: Difficulty,
  seed: number,
  side: Side = CPU,
): PlanResult {
  const rand = mulberry32(seed);
  const start = performance.now();
  const overBudget = () => performance.now() - start > difficulty.budgetMs;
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
  // First pass: on slow devices stop after half the budget (but always try a dozen shots).
  let scored: { shot: Shot; score: number }[] = [];
  for (const shot of candidates) {
    if (scored.length >= MIN_FIRST_PASS && performance.now() - start > difficulty.budgetMs / 2) break;
    scored.push({ shot, score: evaluate(shot) });
  }
  let evaluated = scored.length;
  scored.sort((a, b) => b.score - a.score);
  const ranked = scored.slice();
  if (difficulty.robustTop > 0 && difficulty.robustSamples > 0) {
    // Finalists are visited best first; past the budget the rest are dropped.
    const top: { shot: Shot; score: number }[] = [];
    for (const { shot, score } of distinctTop(scored, difficulty.robustTop)) {
      if (top.length > 0 && overBudget()) break;
      let total = score;
      for (let i = 0; i < difficulty.robustSamples; i++) {
        total += evaluate(jitterShot(shot, difficulty, rand));
        evaluated++;
      }
      top.push({ shot, score: total / (difficulty.robustSamples + 1) });
    }
    scored = top.sort((a, b) => b.score - a.score);
  }
  if (difficulty.replyTop > 0 && difficulty.replies > 0 && !overBudget()) {
    const enemy = (1 - side) as Side;
    const lookahead = ({ shot, score }: { shot: Shot; score: number }) => {
      const tw = TableWorld.fromSnapshot(R, snap);
      simulateShot(tw, shot);
      if (decideOutcome(tw.remaining())) {
        tw.free();
        return { shot, score };
      }
      tw.respawnKing(PLAYER);
      tw.respawnKing(CPU);
      const after = tw.snapshot();
      const replyProbe = new TrajectoryProbe(R);
      const replies = generateCandidates(tw, replyProbe, enemy, difficulty.replies, rand);
      replyProbe.free();
      tw.free();
      const results = replies.map((reply) => {
        const w = TableWorld.fromSnapshot(R, after);
        simulateShot(w, reply);
        const s = scoreOutcome(before, w, side);
        w.free();
        return s;
      });
      evaluated += results.length;
      if (results.length === 0) return { shot, score };
      // Assume a fairly good reply: average of the three worst outcomes for us.
      results.sort((a, b) => a - b);
      const worst = results.slice(0, 3);
      const reply = worst.reduce((a, b) => a + b, 0) / worst.length;
      return { shot, score: 0.25 * score + 0.75 * reply };
    };
    const checked: { shot: Shot; score: number }[] = [];
    for (const finalist of distinctTop(scored, difficulty.replyTop)) {
      if (checked.length > 0 && overBudget()) break;
      checked.push(lookahead(finalist));
    }
    scored = checked.sort((a, b) => b.score - a.score);
  }
  const best = scored[0];
  return { shot: best?.shot ?? null, score: best?.score ?? -Infinity, evaluated, ranked };
}

/**
 * A shot chosen without any simulation, for devices too slow to plan in time. Jump powers
 * come from a linear fit of the probe: about 0.49 lands mid-board from local z = -5, and
 * each cm further down the slope needs 0.0083 more.
 */
export function quickShot(tw: TableWorld, side: Side, rand: () => number): Shot | null {
  const mine = flickablePieces(tw, side);
  if (mine.length === 0) return null;
  const enemy = (1 - side) as Side;
  const targets = piecesOn(tw, enemy, enemy, true);
  const pick = (ids: number[]) => ids[Math.floor(rand() * ids.length)];
  const king = mine.find((id) => tw.pieces[id].kind === 'K');
  const onEnemy = mine.filter((id) => localOn(tw, id)?.side === enemy);
  if (targets.length === 0) return { pieceId: pick(mine), angle: (rand() - 0.5) * 0.4, power: 0.5 };
  const t = tw.position(pick(targets))!;
  if (onEnemy.length > 0) {
    // Already in the enemy camp: bulldoze downhill at full speed.
    const pieceId = king !== undefined && onEnemy.includes(king) ? king : pick(onEnemy);
    return { pieceId, angle: angleToward(tw, pieceId, t) ?? 0, power: 0.85 };
  }
  const lane = king !== undefined ? laneBlockers(tw, side) : null;
  const shooters = mine.filter((id) => id !== king);
  const pieceId =
    king !== undefined && (lane?.count === 0 || shooters.length === 0)
      ? king
      : lane && lane.straight.length > 0
        ? pick(lane.straight)
        : pick(shooters);
  const from = localOn(tw, pieceId);
  const angle = angleToward(tw, pieceId, t) ?? 0;
  if (!from) return { pieceId, angle, power: 0.6 };
  const tz = toLocal(BOARD_FRAMES[enemy], t).z;
  // Distance to the jump edge grows with the slant of the shot.
  const z = (from.l.z + BOARD.depth / 2) / Math.max(0.5, Math.cos(angle)) - BOARD.depth / 2;
  const power = 0.49 + 0.0083 * (z + 5) + 0.0028 * (tz - 3);
  return { pieceId, angle, power: Math.min(0.95, Math.max(0.3, power)) };
}

/** The best `n` shots, skipping near-duplicates of an already chosen one. */
function distinctTop<T extends { shot: Shot }>(sorted: T[], n: number): T[] {
  const chosen: T[] = [];
  for (const c of sorted) {
    if (chosen.length >= n) break;
    const dup = chosen.some(
      (o) =>
        o.shot.pieceId === c.shot.pieceId &&
        Math.abs(o.shot.angle - c.shot.angle) < 0.12 &&
        Math.abs(o.shot.power - c.shot.power) < 0.06,
    );
    if (!dup) chosen.push(c);
  }
  return chosen;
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

