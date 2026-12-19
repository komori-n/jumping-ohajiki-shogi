import { TableWorld, initPhysics, type WorldSnapshot } from '../world/physics';
import { CPU } from '../world/layout';
import type { PlanRequest } from './cpu.worker';
import { DIFFICULTIES, jitterShot, mulberry32, planShot, quickShot, type DifficultyKey, type PlanResult, type Shot } from './planner';

/**
 * Longest wait (ms) for a plan before falling back to a quick shot. A normal device needs
 * well under 2 s; without a WebAssembly JIT planning can take a minute.
 */
const THINK_LIMIT_MS = 5000;
/** After this many timeouts in a row the CPU stops planning and only plays quick shots. */
const MAX_TIMEOUTS = 2;

export interface ThinkStats {
  ms: number;
  quick: boolean;
  evaluated: number;
}

/** Runs the CPU planner in a worker (falls back to the main thread if workers fail). */
export class CpuPlayer {
  private worker: Worker | null = null;
  private timeouts = 0;
  last: ThinkStats | null = null;

  constructor(public difficulty: DifficultyKey) {
    this.worker = CpuPlayer.spawn();
  }

  private static spawn(): Worker | null {
    try {
      return new Worker(new URL('./cpu.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      return null;
    }
  }

  async think(snapshot: WorldSnapshot): Promise<Shot | null> {
    const started = performance.now();
    const seed = Math.floor(Math.random() * 2 ** 31);
    const rand = mulberry32(seed ^ 0x5bd1e995);
    const result = this.timeouts >= MAX_TIMEOUTS ? null : await this.plan({ snapshot, difficulty: this.difficulty, seed });
    if (!result) {
      const shot = await this.quick(snapshot, rand);
      this.last = { ms: performance.now() - started, quick: true, evaluated: 0 };
      return shot;
    }
    this.last = { ms: performance.now() - started, quick: false, evaluated: result.evaluated };
    if (!result.shot) return null;
    return jitterShot(result.shot, DIFFICULTIES[this.difficulty], rand);
  }

  /** The planned result, or null when it did not arrive within the limit. */
  private plan(req: PlanRequest): Promise<PlanResult | null> {
    const worker = this.worker;
    if (!worker) return this.planLocally(req);
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        // The worker cannot be interrupted mid-plan: replace it.
        worker.terminate();
        this.worker = CpuPlayer.spawn();
        this.timeouts++;
        resolve(null);
      }, THINK_LIMIT_MS);
      worker.onmessage = (e: MessageEvent<PlanResult>) => {
        window.clearTimeout(timer);
        this.timeouts = 0;
        resolve(e.data);
      };
      worker.onerror = () => {
        window.clearTimeout(timer);
        this.worker = null;
        resolve(this.planLocally(req));
      };
      worker.postMessage(req);
    });
  }

  private async planLocally(req: PlanRequest): Promise<PlanResult> {
    const R = await initPhysics();
    return planShot(R, req.snapshot, DIFFICULTIES[req.difficulty], req.seed);
  }

  private async quick(snapshot: WorldSnapshot, rand: () => number): Promise<Shot | null> {
    const R = await initPhysics();
    const tw = TableWorld.fromSnapshot(R, snapshot);
    const shot = quickShot(tw, CPU, rand);
    tw.free();
    return shot;
  }

  dispose(): void {
    this.worker?.terminate();
  }
}
