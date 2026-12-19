import { Group, Vector3 } from 'three';
import { CpuPlayer } from '../ai/cpu';
import { DIFFICULTIES, flickablePieces, shotDirection, type DifficultyKey } from '../ai/planner';
import type { Sfx } from '../fx/audio';
import type { CameraRig } from '../fx/cameraRig';
import { Particles, RAINBOW } from '../fx/particles';
import type { Popups } from '../fx/popups';
import type { AimTarget } from '../input/slingshot';
import type { Hud } from '../ui/hud';
import { CPU, PLAYER, TABLE_CENTER, boardUnder, type Side } from '../world/layout';
import { OWNER_COLORS, PieceMesh } from '../world/models/piece';
import { PHYSICS, TableWorld, quat, vec, type Rapier } from '../world/physics';
import type { Stage } from '../world/scene';
import { TrajectoryProbe } from './predict';
import { decideOutcome, type Outcome } from './rules';

/** `?debug` in the URL shows CPU timing on screen. */
const DEBUG = new URLSearchParams(location.search).has('debug');

type Phase = 'idle' | 'aim' | 'cpu' | 'flying' | 'resolving' | 'over';

const MAX_SHOT_SECONDS = 9;
const SETTLE_HOLD = 0.35;
const IMPACT_THRESHOLD = 140;

interface ShotState {
  shooter: Side;
  pieceId: number;
  elapsed: number;
  settledFor: number;
}

/** Who plays the far side, and who moves first. */
export interface MatchConfig {
  /** A CPU difficulty, or 'human' for two players sharing one screen. */
  opponent: DifficultyKey | 'human';
  first: Side;
}

/** Orchestrates turns, physics, rendering sync and effects for one match. */
export class Game {
  private tw: TableWorld | null = null;
  private meshes: PieceMesh[] = [];
  private readonly pieceGroup = new Group();
  private phase: Phase = 'idle';
  private turn: Side = PLAYER;
  private shot: ShotState | null = null;
  private cpu: CpuPlayer | null = null;
  private config: MatchConfig = { opponent: 'normal', first: PLAYER };
  private accumulator = 0;
  private timeScale = 1;
  private slowTimer = 0;
  private readonly prevVel = new Map<number, Vector3>();
  private readonly particles: Particles;
  private time = 0;
  private matchId = 0;
  /** Shots fired by each side this match (the drag hint shows before a side's first). */
  private shots = [0, 0];
  private readonly probe: TrajectoryProbe;

  constructor(
    private readonly R: Rapier,
    stage: Stage,
    private readonly rig: CameraRig,
    private readonly hud: Hud,
    private readonly sfx: Sfx,
    private readonly popups: Popups,
  ) {
    stage.scene.add(this.pieceGroup);
    this.particles = new Particles(stage.scene);
    this.probe = new TrajectoryProbe(R);
  }

  // ----- Match lifecycle -----

  start(config: MatchConfig): void {
    this.dispose();
    this.matchId++;
    this.config = config;
    this.shots = [0, 0];
    this.tw = TableWorld.create(this.R);
    // Let the pieces settle onto the slope before play.
    for (let i = 0; i < 90; i++) this.tw.step();
    this.meshes = this.tw.pieces.map((p) => new PieceMesh(p.id, p.kind, p.owner));
    this.pieceGroup.add(...this.meshes);
    for (const m of this.meshes) if (m.crown) this.pieceGroup.add(m.crown);
    this.syncMeshes();
    this.cpu = config.opponent === 'human' ? null : new CpuPlayer(config.opponent);
    this.hud.showGame();
    this.hud.setLabels(this.versus ? ['1P', '2P'] : ['YOU', 'CPU']);
    this.rig.setView('player');
    this.updateCounts();
    this.beginTurn(config.first);
  }

  /** Builds a static table with pieces for the title screen background. */
  showcase(): void {
    this.dispose();
    this.tw = TableWorld.create(this.R);
    this.meshes = this.tw.pieces.map((p) => new PieceMesh(p.id, p.kind, p.owner));
    this.pieceGroup.add(...this.meshes);
    for (const m of this.meshes) if (m.crown) this.pieceGroup.add(m.crown);
    this.syncMeshes();
    this.phase = 'idle';
  }

  get currentConfig(): MatchConfig {
    return this.config;
  }

  /** Two players on one screen. */
  private get versus(): boolean {
    return this.config.opponent === 'human';
  }

  private isHuman(side: Side): boolean {
    return side === PLAYER || this.versus;
  }

  dispose(): void {
    this.matchId++;
    this.cpu?.dispose();
    this.cpu = null;
    this.tw?.free();
    this.tw = null;
    for (const m of this.meshes) {
      this.pieceGroup.remove(m);
      if (m.crown) this.pieceGroup.remove(m.crown);
      m.dispose();
    }
    this.meshes = [];
    this.prevVel.clear();
    this.shot = null;
    this.phase = 'idle';
    this.timeScale = 1;
    this.rig.setFollow(null);
  }

  private beginTurn(side: Side): void {
    this.turn = side;
    this.shot = null;
    if (this.isHuman(side)) {
      this.phase = 'aim';
      const color = side === PLAYER ? 'ピンク' : '水色';
      this.hud.setTurn(this.versus ? `${side === PLAYER ? '1P' : '2P'}(${color})の番!` : 'あなたの番!', side !== PLAYER);
      // The hint covers the camp, so show it only until that side's first shot.
      this.hud.setHint(this.shots[side] === 0 ? `${color}に光る自分の駒を<b>うしろへ引っぱって</b>はなせ!` : null);
      this.rig.setView(side === PLAYER ? 'player' : 'enemy');
      this.sfx.turn();
    } else {
      this.phase = 'cpu';
      this.hud.setTurn('CPUの番', true);
      this.hud.setHint(null);
      void this.runCpu();
    }
  }

  private async runCpu(): Promise<void> {
    const tw = this.tw;
    const cpu = this.cpu;
    if (!tw || !cpu) return;
    const match = this.matchId;
    this.hud.thinking(true);
    const started = performance.now();
    const shot = await cpu.think(tw.snapshot());
    if (DEBUG && cpu.last) {
      const { ms, quick, evaluated } = cpu.last;
      this.hud.setDebug(`CPU ${Math.round(ms)} ms ${quick ? '(quick shot)' : `evaluated ${evaluated}`}`);
    }
    const wait = Math.max(0, 600 - (performance.now() - started));
    await new Promise((r) => setTimeout(r, wait));
    if (match !== this.matchId || this.phase !== 'cpu') return;
    this.hud.thinking(false);
    if (!shot) {
      this.popups.show('パス…', 'info');
      this.beginTurn(PLAYER);
      return;
    }
    const mesh = this.meshes[shot.pieceId];
    // Wind-up: make the chosen piece glow before firing.
    for (let i = 0; i <= 10; i++) {
      mesh.setHighlight(i / 10);
      await new Promise((r) => setTimeout(r, 30));
      if (match !== this.matchId) return;
    }
    mesh.setHighlight(0);
    const dir = shotDirection(tw, shot);
    if (!dir) {
      this.beginTurn(PLAYER);
      return;
    }
    this.fire(shot.pieceId, dir, shot.power);
  }

  // ----- Input hooks -----

  selectable(): AimTarget[] {
    if (this.phase !== 'aim' || !this.tw) return [];
    const tw = this.tw;
    return flickablePieces(tw, this.turn).map((id) => ({
      pieceId: id,
      mesh: this.meshes[id],
      side: boardUnder(tw.position(id)!) as Side,
    }));
  }

  predict(pieceId: number, dir: Vector3, power: number): Vector3[] {
    const tw = this.tw;
    const body = tw?.body(pieceId);
    if (!tw || !body) return [];
    const pos = vec(body.translation());
    const side = boardUnder(pos);
    if (side === null) return [];
    return this.probe.predict(tw.pieces[pieceId].kind, pos, quat(body.rotation()), side, dir, power);
  }

  aimPower(p: number | null, charging = false): void {
    this.hud.setPower(p, charging);
  }

  fire(pieceId: number, dir: Vector3, power: number): void {
    const tw = this.tw;
    if (!tw || (this.phase !== 'aim' && this.phase !== 'cpu')) return;
    this.hud.setPower(null);
    this.hud.setHint(null);
    this.shots[this.turn]++;
    tw.flick(pieceId, dir, power);
    this.sfx.flick(power);
    const at = tw.position(pieceId)!;
    this.particles.burst(at, { count: 40 + power * 60, colors: [OWNER_COLORS[this.turn], '#ffffff', '#ffe600'], speed: 30, size: 1.4, life: 0.5 });
    if (power > 0.8) this.popups.show('フルパワー!!', 'info', at);
    this.shot = { shooter: this.turn, pieceId, elapsed: 0, settledFor: 0 };
    this.phase = 'flying';
    this.rig.setFollow(() => this.tw?.position(pieceId) ?? null);
  }

  // ----- Frame update -----

  update(dt: number): void {
    this.time += dt;
    const tw = this.tw;
    if (tw) {
      if (this.slowTimer > 0) {
        this.slowTimer -= dt;
        if (this.slowTimer <= 0) this.timeScale = 1;
      }
      this.accumulator += Math.min(dt, 0.1) * this.timeScale;
      let steps = 0;
      while (this.accumulator >= PHYSICS.timestep && steps < 16) {
        tw.step();
        this.handleFallen(tw.collectFallen());
        this.accumulator -= PHYSICS.timestep;
        steps++;
      }
      this.syncMeshes();
      this.detectImpacts(dt);
      this.updateHighlights();
      if (this.phase === 'flying') this.checkSettled(dt * this.timeScale);
    }
    this.particles.update(dt);
  }

  private syncMeshes(): void {
    const tw = this.tw;
    if (!tw) return;
    for (const p of tw.pieces) {
      const body = tw.body(p.id);
      const mesh = this.meshes[p.id];
      if (!body) continue;
      const t = body.translation();
      const r = body.rotation();
      mesh.position.set(t.x, t.y, t.z);
      mesh.quaternion.set(r.x, r.y, r.z, r.w);
      mesh.updateMarker(this.time);
    }
  }

  private detectImpacts(dt: number): void {
    const tw = this.tw;
    if (!tw || dt <= 0) return;
    for (const p of tw.pieces) {
      const body = tw.body(p.id);
      if (!body) continue;
      const v = vec(body.linvel());
      const prev = this.prevVel.get(p.id);
      if (prev) {
        const dv = v.distanceTo(prev);
        if (dv > IMPACT_THRESHOLD && this.timeScale > 0) {
          const s = Math.min(1, dv / 500);
          this.sfx.hit(s);
          this.particles.burst(vec(body.translation()), {
            count: Math.round(8 + s * 30),
            colors: ['#ffffff', '#ffe600', OWNER_COLORS[p.owner]],
            speed: 20 + s * 40,
            size: 1.1,
            life: 0.35,
          });
          if (s > 0.5) this.rig.shake(s * 0.8);
        }
      }
      const speed = v.length();
      if (speed > 120) {
        this.particles.burst(vec(body.translation()), {
          count: 1,
          colors: [OWNER_COLORS[p.owner]],
          speed: 2,
          size: 1.6,
          life: 0.45,
          drag: 4,
        });
      }
      this.prevVel.set(p.id, v);
    }
  }

  private updateHighlights(): void {
    if (this.phase !== 'aim') return;
    const pulse = 0.22 + 0.18 * Math.sin(this.time * 5);
    const selectable = new Set(this.selectable().map((t) => t.pieceId));
    for (const m of this.meshes) {
      if (m.highlight > 0.55) continue; // being aimed
      m.setHighlight(selectable.has(m.pieceId) ? pulse : 0);
    }
  }

  clearHighlights(): void {
    for (const m of this.meshes) m.setHighlight(0);
  }

  private handleFallen(ids: number[]): void {
    for (const id of ids) {
      const mesh = this.meshes[id];
      this.knockOut(id, mesh.position.clone());
    }
  }

  private knockOut(id: number, at: Vector3): void {
    const tw = this.tw!;
    const piece = tw.pieces[id];
    const mesh = this.meshes[id];
    mesh.visible = false;
    if (mesh.crown) mesh.crown.visible = false;
    const owner = piece.owner;
    at.y = Math.max(at.y, 1);
    this.particles.burst(at, { count: 160, colors: RAINBOW, speed: 70, size: 2.2, life: 1.3, gravity: 60, drag: 1.2, bias: new Vector3(0, 30, 0) });
    this.particles.burst(at, { count: 60, colors: ['#ffffff', OWNER_COLORS[owner]], speed: 110, size: 1.4, life: 0.5 });
    this.sfx.knockout();
    this.rig.shake(1.5);
    if (piece.kind === 'K') {
      this.popups.show(owner === PLAYER ? '王将 ダウン!' : '玉将 ダウン!', 'info', at);
    } else if (tw.remaining()[owner] === 0) {
      this.popups.show(owner === PLAYER && !this.versus ? '全滅…!!' : 'ラスト撃破!!', 'danger', at);
      this.popups.flash('#ffe600');
      this.dramaticMoment(at);
    } else {
      this.popups.show(owner === PLAYER && !this.versus ? 'やられた!' : 'KNOCK OUT!', 'ko', at);
    }
    this.updateCounts();
  }

  private dramaticMoment(at: Vector3): void {
    this.timeScale = 0.25;
    this.slowTimer = 1.4;
    this.rig.focus(at, 40);
  }

  /** Brings fallen kings back to their camps. */
  private respawnKings(): boolean {
    const tw = this.tw!;
    let any = false;
    for (const side of [PLAYER, CPU]) {
      if (!tw.respawnKing(side)) continue;
      any = true;
      const id = tw.pieces.findIndex((p) => p.kind === 'K' && p.owner === side);
      const mesh = this.meshes[id];
      mesh.visible = true;
      this.syncMeshes();
      const at = mesh.position.clone();
      this.particles.burst(at, { count: 120, colors: [OWNER_COLORS[side], '#ffffff', '#ffe600'], speed: 40, size: 1.8, life: 1.0, bias: new Vector3(0, 30, 0) });
      this.popups.show(side === PLAYER ? '王将 再臨!!' : '玉将 再臨!!', 'flip', at, 300);
      this.sfx.flip();
    }
    return any;
  }

  private checkSettled(dt: number): void {
    const tw = this.tw!;
    const shot = this.shot!;
    shot.elapsed += dt;
    if (shot.elapsed > 0.6 && tw.isSettled()) shot.settledFor += dt;
    else shot.settledFor = 0;
    if (shot.settledFor >= SETTLE_HOLD || shot.elapsed > MAX_SHOT_SECONDS) this.resolveShot();
  }

  private resolveShot(): void {
    const tw = this.tw!;
    const shot = this.shot!;
    this.phase = 'resolving';
    this.rig.setFollow(null);
    const out = tw.resolve();
    for (const id of out) this.knockOut(id, this.meshes[id].position.clone());
    const outcome = decideOutcome(tw.remaining());
    const respawned = outcome ? false : this.respawnKings();
    this.updateCounts();

    const match = this.matchId;
    const delay = out.length > 0 || respawned ? 1300 : 600;
    window.setTimeout(() => {
      if (match !== this.matchId) return;
      if (outcome) this.finish(outcome);
      else this.beginTurn(shot.shooter === PLAYER ? CPU : PLAYER);
    }, outcome ? 1600 : delay);
  }

  private finish(outcome: Outcome): void {
    this.phase = 'over';
    this.hud.setHint(null);
    const match = this.matchId;
    if (outcome.kind === 'draw') {
      this.sfx.draw();
      this.hud.showResult('draw', '両者同時に全滅…!', this.versus ? 'ふたりで対戦して相打ちで引き分け!' : `CPU(${this.difficultyLabel()})と相打ちで引き分け!`);
      return;
    }
    // Two players: whoever won gets the winner's screen.
    const won = this.versus || outcome.winner === PLAYER;
    if (this.versus) {
      const who = outcome.winner === PLAYER ? '1P(ピンク)' : '2P(水色)';
      this.hud.showResult('win', `${who}の勝ち!`, `ふたりで対戦して${who}が勝った!🎉`);
    } else this.hud.showResult(
      won ? 'win' : 'lose',
      won ? `CPU(${this.difficultyLabel()})をやっつけた!` : 'つぎこそ全部落としてやれ!',
      won
        ? `CPU(${this.difficultyLabel()})に勝った!🎉`
        : `CPU(${this.difficultyLabel()})に負けた…つぎはリベンジ!`,
    );
    if (won) {
      this.sfx.win();
      let n = 0;
      const fire = () => {
        if (match !== this.matchId || n++ > 14) return;
        const at = TABLE_CENTER.clone().add(new Vector3((Math.random() - 0.5) * 80, 25 + Math.random() * 30, (Math.random() - 0.5) * 60));
        this.particles.burst(at, { count: 200, colors: [RAINBOW[n % RAINBOW.length], '#ffffff', RAINBOW[(n + 2) % RAINBOW.length]], speed: 60, size: 2, life: 1.6, gravity: 25, drag: 0.8 });
        this.sfx.hit(0.8);
        window.setTimeout(fire, 260);
      };
      fire();
    } else {
      this.sfx.lose();
    }
  }

  private difficultyLabel(): string {
    const o = this.config.opponent;
    return o === 'human' ? 'ふたりで' : DIFFICULTIES[o].label;
  }

  private updateCounts(): void {
    const tw = this.tw;
    if (!tw) return;
    const [player, cpu] = tw.remaining();
    this.hud.setCounts(player, cpu);
  }

  meshId(pieceId: number): number {
    return this.meshes[pieceId]?.id ?? -1;
  }

  /** Exposed for debugging in the browser console. */
  debugState(): unknown {
    const tw = this.tw;
    return {
      phase: this.phase,
      turn: this.turn,
      pieces: tw?.pieces.map((p) => ({ ...p, pos: tw.position(p.id)?.toArray(), rot: tw.body(p.id) ? quat(tw.body(p.id)!.rotation()).toArray() : null })),
    };
  }
}
