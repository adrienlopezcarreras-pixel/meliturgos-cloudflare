// Feed a local evidence bundle on stdin. Never print raw reports or diffs.
import { readFileSync } from 'node:fs';
import { inspectCloudDelivery } from '../src/max3/cloud-delivery.js';
try {
  const verdict = inspectCloudDelivery(JSON.parse(readFileSync(0,'utf8')));
  console.log(JSON.stringify(verdict));
  if (!verdict.delivered) process.exitCode = 1;
} catch {
  console.error('INVALID_EVIDENCE_BUNDLE');
  process.exitCode = 2;
}
