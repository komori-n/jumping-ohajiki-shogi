import type { WorldSnapshot } from '../world/physics';
import type { PlanRequest } from './cpu.worker';
import { DIFFICULTIES, jitterShot, mulberry32, planShot, type DifficultyKey, type PlanResult, type Shot } from './planner';
import { initPhysics } from '../world/physics';

/** Runs the CPU planner in a worker (falls back to the main thread if workers fail). */
export class CpuPlayer {
  private worker: Worker | null = null;

  constructor(public difficulty: DifficultyKey) {
    try {
      this.worker = new Worker(new URL('./cpu.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      this.worker = null;
    }
  }

  async think(snapshot: WorldSnapshot): Promise<Shot | null> {
    const seed = Math.floor(Math.random() * 2 ** 31);
    const result = await this.plan({ snapshot, difficulty: this.difficulty, seed });
    if (!result.shot) return null;
    return jitterShot(result.shot, DIFFICULTIES[this.difficulty], mulberry32(seed ^ 0x5bd1e995));
  }

  private plan(req: PlanRequest): Promise<PlanResult> {
    const worker = this.worker;
    if (!worker) return this.planLocally(req);
    return new Promise((resolve) => {
      worker.onmessage = (e: MessageEvent<PlanResult>) => resolve(e.data);
      worker.onerror = () => {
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

  dispose(): void {
    this.worker?.terminate();
  }
}
