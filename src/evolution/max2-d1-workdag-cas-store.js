// MAX2-only CAS adapter over the canonical D1DevJobRepository.update(expected).
// Does not create another table, lease, scheduler or dispatcher.
import { DevJobWorkDagStore, verifyWorkDag, signWorkDagCheckpoint } from '../work/work-dag.js';

const fail = code => { throw Object.assign(new Error(code), { code }); };
export class Max2D1WorkDagCasStore {
  constructor(repository, jobId) {
    if (!repository || typeof repository.get !== 'function' || typeof repository.update !== 'function')
      fail('MAX2_CANONICAL_REPOSITORY_REQUIRED');
    if (!jobId) fail('MAX2_MISSION_ID_REQUIRED');
    this.repository = repository;
    this.jobId = jobId;
    this.atomicCompareAndSwap = true;
    this.legacy = new DevJobWorkDagStore(repository, jobId);
  }
  async load() {
    return this.legacy.load();
  }
  async saveIfUnchanged(next, expected) {
    if (!expected || next?.job_id !== this.jobId || expected.job_id !== this.jobId)
      fail('MAX2_WORK_DAG_BINDING_MISMATCH');
    await verifyWorkDag(expected);
    const current = await this.repository.get(this.jobId);
    if (!current || current.status === 'CANCELLED') fail('MAX2_MISSION_CANCELLED');
    const stored = current.result_json?.work_dag;
    if (!stored || stored.integrity_sha256 !== expected.integrity_sha256)
      fail('WORK_DAG_LEASE_LOST');
    // DevJobWorkDagStore.save signs the DAG, but cannot atomically write it.
    // Instead use the existing signing path only after the canonical repository
    // supports an expected-row CAS in the same mutation.
    const signed = await this.sign(next);
    const result = { ...(current.result_json || {}), work_dag: signed };
    try {
      const updated = await this.repository.update(this.jobId, { result_json: result }, { expected: current });
      if (updated?.status === 'CANCELLED') fail('MAX2_MISSION_CANCELLED');
      const persisted = updated?.result_json?.work_dag;
      if (!persisted || persisted.integrity_sha256 !== signed.integrity_sha256)
        fail('MAX2_DURABLE_WRITE_UNVERIFIED');
      await verifyWorkDag(persisted);
      return persisted;
    } catch (error) {
      if (error?.code === 'JOB_UPDATE_CONFLICT') fail('WORK_DAG_LEASE_LOST');
      throw error;
    }
  }
  async sign(next) {
    return signWorkDagCheckpoint(next);
  }
}
