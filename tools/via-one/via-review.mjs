// Local, one case per process. No shell, API key, installation or open port.
import { inspectEvidence } from './via-review-evidence.mjs';
import { beginReview, collectReview } from './via-review-session.mjs';

function output(value) {
  process.stdout.write(JSON.stringify(value) + '\n');
}

async function workerReply() {
  const chunks = [];
  let size = 0;
  // One bounded reply, delimited by EOF. Reject trailing messages.
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 2050) throw new Error('VIA_INVALID_MESSAGE');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(Buffer.concat(chunks)).replace(/\r?\n$/, '');
}

async function main(args) {
  const worker = args[0] === '--worker';
  if (worker) args = args.slice(1);
  if (args.length < 1 || args.length > 2 || args.some(path => !path || path.startsWith('-'))) {
    throw new Error('VIA_USAGE');
  }
  const readFacts = () => inspectEvidence(...args);
  if (!worker) return output(beginReview(readFacts).snapshot());
  const timeout = setTimeout(() => {
    process.stdin.destroy(new Error('VIA_SESSION_EXPIRED'));
  }, 15 * 60 * 1000);
  try {
    output(await collectReview(readFacts, task => {
      output(task);
      return workerReply();
    }));
  } finally { clearTimeout(timeout); }
}

try { await main(process.argv.slice(2)); }
catch (error) {
  const allowed = ['VIA_USAGE', 'VIA_SESSION_EXPIRED', 'VIA_INVALID_MESSAGE',
    'VIA_WORKER_SCOPE', 'VIA_EVIDENCE_CHANGED', 'VIA_EVIDENCE_INVALID'];
  output({ status: 'HOLD', error: allowed.includes(error.message) ? error.message : 'VIA_INPUT_ERROR',
    signing_authorized: false, release_authorized: false, activation_authorized: false });
  process.exitCode = 2;
}
