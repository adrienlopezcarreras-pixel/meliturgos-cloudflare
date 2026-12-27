// The 101-recovery regression makes 408 dispatches against one durable
// SQLite fixture. Its previous successful CI run took 123s; a later run
// hit the old 170s nested deadline under hosted-runner load.
// Give only this file a bounded longer window, keeping the general hard cap.
export const MAX2_101_RECOVERY_CHILD_MS = 300_000;
export const DEFAULT_TEST_FILE_MS = 180_000;
// The complete local Teacher review exercises 394 cases including its explicitly
// separate 101-recovery scenario. On the integrated candidate the regular file
// was killed at 180s after 275 passing assertions; its bounded isolated replay
// finished in 191s (393 pass, 1 intentional skip). Reserve 240s only for this file;
// a hang or nonzero exit still fails the canonical runner.
export const MAX2_LOCAL_TEACHER_REVIEW_FILE_MS = 240_000;
const LONG_RECOVERY_FILE = 'tests/gen2/max2-101-retries.test.mjs';
export function testFileDeadlineMs(file) {
  const normalized = String(file).replaceAll('\\', '/');
  if (normalized === LONG_RECOVERY_FILE) return MAX2_101_RECOVERY_CHILD_MS + 15_000;
  if (normalized === 'tests/gen2/max2-local-teacher-review.test.mjs') return MAX2_LOCAL_TEACHER_REVIEW_FILE_MS;
  return DEFAULT_TEST_FILE_MS;
}
