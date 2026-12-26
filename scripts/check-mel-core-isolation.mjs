import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const disabledFlags = [
  'MEL_MAX2_RUNTIME_ENABLED',
  'MEL_MAX2_LOCAL_RUNTIME_ENABLED',
  'MEL_MAX2_LOCAL_TEACHER_ENABLED',
  'MAX3_ORCHESTRATOR_ENABLED',
  'MEL_LORA_CONTINUOUS_TRAINING',
  'MEL_SHARDVAULT_AUTONOMOUS',
];

export function assessMelCorePreview(config) {
  const preview = config?.env?.preview;
  if (!preview || typeof preview !== 'object' || Array.isArray(preview)) {
    throw new Error('PREVIEW_CONFIG_REQUIRED');
  }
  const vars = preview.vars && typeof preview.vars === 'object' ? preview.vars : {};
  const findings = [];
  if (vars.MEL_AUTONOMY_ENGINE !== 'DISABLED') findings.push('AUTONOMY_ENGINE_NOT_EXPLICITLY_DISABLED');
  for (const flag of disabledFlags) {
    if (vars[flag] !== 'false') findings.push(`${flag}_NOT_EXPLICITLY_DISABLED`);
  }
  if (preview.ai) findings.push('WORKERS_AI_BINDING_PRESENT');
  if (Array.isArray(preview.services) && preview.services.length) findings.push('SERVICE_BINDINGS_PRESENT');
  if (Array.isArray(preview.triggers?.crons) && preview.triggers.crons.length) findings.push('CRON_TRIGGERS_PRESENT');
  for (const [key, value] of Object.entries(vars)) {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) continue;
    try {
      if (new URL(value).hostname !== '127.0.0.1') findings.push(`EXTERNAL_URL_VAR:${key}`);
    } catch {
      findings.push(`INVALID_URL_VAR:${key}`);
    }
  }
  return {
    status: 'NO_GO',
    static_findings: findings.sort(),
    missing_proofs: [
      'RUNTIME_EGRESS_AND_COST_ISOLATION',
      'LOCAL_STORAGE_AND_CREDENTIAL_ISOLATION',
      'COMPANION_PHYSICAL_ISOLATION',
      'EXACT_SHA_CI_AND_OWNER_AUTHORIZATION',
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const configPath = process.argv[2] || new URL('../wrangler.jsonc', import.meta.url);
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    console.log(JSON.stringify(assessMelCorePreview(config), null, 2));
    process.exitCode = 1;
  } catch (error) {
    console.error(JSON.stringify({ status: 'NO_GO', code: error?.message === 'PREVIEW_CONFIG_REQUIRED'
      ? 'PREVIEW_CONFIG_REQUIRED' : 'PREVIEW_CONFIG_UNREADABLE_OR_INVALID' }));
    process.exitCode = 2;
  }
}
