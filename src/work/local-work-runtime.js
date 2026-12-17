import { WorkDagRunner } from './work-dag.js';
import { AutonomousWorkLoop } from './autonomous-work-loop.js';

// Trusted local host supplies its persistent store, local executors and stop guard.
export function createLocalWorkRuntime({ store, executors, teacherChannel, assertActive, expectedCandidateSha } = {}) {
  if (typeof assertActive !== 'function') throw new Error('LOCAL_STOP_GUARD_REQUIRED');
  if (!store || typeof store.save !== 'function') throw new Error('LOCAL_CHECKPOINT_STORE_REQUIRED');
  if (!executors || typeof executors !== 'object') throw new Error('LOCAL_EXECUTORS_REQUIRED');
  const runner = new WorkDagRunner({ store, executors, expectedCandidateSha });
  return new AutonomousWorkLoop({ runner, store, teacherChannel, assertActive, local: true });
}