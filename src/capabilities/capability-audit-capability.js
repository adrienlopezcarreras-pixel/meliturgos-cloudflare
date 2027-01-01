import { auditRuntimeCapabilities } from '../diagnostics/capability-truth-audit.js';
import { readPersistentCapabilityStress, startPersistentCapabilityStress } from '../diagnostics/persistent-capability-stress.js';

export function registerCapabilityAuditCapability(bus, env = {}) {
  bus.discover({
    id: 'capability.audit',
    name: 'Audit vérité des capacités MEL',
    category: 'diagnostic',
    version: '1.0.0',
    provider: 'core',
    description: 'Inventories every registered runtime capability and optionally executes only bounded LOW-risk smoke samples.',
    input_schema: {
      type: 'object',
      properties: {
        deep: { type: 'boolean' },
        strict: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    output_schema: { type: 'object', additionalProperties: true },
    risk: 'LOW',
    permissions: [],
    health: 'HEALTHY',
    enabled: true,
  }, async (input, context = {}) => {
    const auditContext = {
      owner: context.owner || 'capability-audit',
      permissions: context.permissions || [],
      approvedCapabilities: context.approvedCapabilities || [],
      requestId: context.requestId || crypto.randomUUID(),
      waitUntil: context.waitUntil,
    };
    // No executable samples, health probes or durable jobs in read-only mode.
    // The inventory gets no reference to execute(), refreshHealth() or DB.
    if (env?.READ_ONLY) {
      const inventory = { list: () => bus.list() };
      if (typeof bus.contract === 'function') inventory.contract = id => bus.contract(id);
      const report = await auditRuntimeCapabilities({ bus: inventory }, { deep: false, strict: input.strict === true });
      if (input.deep !== true) return report;
      const counts = {};
      for (const row of report.capabilities) {
        row.truth_status = row.contract_valid === true && row.truth_status === 'EXISTANT_NON_TESTE'
          ? 'VERIF_DECLARATIVE' : 'REFUSEE';
        row.auto_execution_blocked = 'READ_ONLY';
        counts[row.truth_status] = (counts[row.truth_status] || 0) + 1;
      }
      return { ...report, counts, read_only: true };
    }
    if (input.deep === true && env?.DB) {
      const starter = env._startPersistentCapabilityStress || startPersistentCapabilityStress;
      return starter({ bus, db: env.DB, context: auditContext, strict: input.strict === true });
    }
    const auditor = env._auditRuntimeCapabilities || auditRuntimeCapabilities;
    return auditor(
      { bus },
      {
        deep: input.deep === true,
        strict: input.strict === true,
        context: auditContext,
      }
    );
  });

  bus.discover({
    id: 'capability.audit.status',
    name: 'Statut du stress test global des capacités MEL',
    category: 'diagnostic',
    version: '1.0.0',
    provider: 'core',
    description: 'Reads the latest durable global capability stress-test job or one exact job_id without executing another audit.',
    input_schema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', minLength: 1, maxLength: 200 },
      },
      additionalProperties: false,
    },
    output_schema: { type: 'object', additionalProperties: true },
    risk: 'LOW',
    permissions: [],
    health: env?.DB ? 'HEALTHY' : 'UNAVAILABLE',
    enabled: true,
  }, async (input) => {
    if (!env?.DB) throw Object.assign(new Error('CAPABILITY_STRESS_DB_REQUIRED'), { code: 'CAPABILITY_STRESS_DB_REQUIRED' });
    return readPersistentCapabilityStress({ db: env.DB, jobId: input.job_id || null });
  });
}
