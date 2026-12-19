/// <reference lib="webworker" />
import { initPhysics, type WorldSnapshot } from '../world/physics';
import { DIFFICULTIES, planShot, type DifficultyKey } from './planner';

export interface PlanRequest {
  snapshot: WorldSnapshot;
  difficulty: DifficultyKey;
  seed: number;
}

self.onmessage = async (e: MessageEvent<PlanRequest>) => {
  const R = await initPhysics();
  const { snapshot, difficulty, seed } = e.data;
  const result = planShot(R, snapshot, DIFFICULTIES[difficulty], seed);
  (self as unknown as Worker).postMessage(result);
};
