// The 101-recovery regression makes 408 dispatches against one durable
// SQLite fixture. Its previous successful CI run took 123s; a later run
// hit the old 170s nested deadline under hosted-runner load.
// Give only this file a bounded longer window, keeping the general hard cap.
export const MAX2_101_RECOVERY_CHILD_MS = 300_000;
export const DEFAULT_TEST_FILE_MS = 180_000;
const LONG_RECOVERY_FILE = 'tests/gen2/max2-101-retries.test.mjs';
export function testFileDeadlineMs(file) {
  return String(file).replaceAll('\\', '/') === LONG_RECOVERY_FILE
    ? MAX2_101_RECOVERY_CHILD_MS + 15_000
    : DEFAULT_TEST_FILE_MS;
}
