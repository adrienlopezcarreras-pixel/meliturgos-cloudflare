// Pure validation of a future native Windows quiescence report.
// This does not authenticate a signature, establish freshness from a trusted
// clock, verify persisted receipts or authorize lease release. Those checks
// must be performed by the Worker with a device-bound signing key and D1.
const HEX64=/^[0-9a-f]{64}$/;
const HEX32=/^[0-9a-f]{32}$/;
const ID=/^[a-zA-Z0-9_-]{1,128}$/;
export function validateNativeQuiescenceShape(report, { deviceId, leaseId, minStoppedAt, nowMs } = {}) {
 const errors=[];
 if (!report || typeof report!=='object' || Array.isArray(report)) {
  return { valid:false, errors:['INVALID_REPORT'] };
 }
 const fields=['device_id','lease_id','nonce','schema','stopped_at_ms','active_commands','last_receipt_digest','signature'];
 if (Object.keys(report).sort().join(',')!==fields.slice().sort().join(',')) errors.push('UNEXPECTED_FIELDS');
 if(report.schema!=='vi.companion.native-quiescence.v1') errors.push('INVALID_SCHEMA');
 if(typeof report.device_id!=='string'||!ID.test(report.device_id)||report.device_id!==deviceId) errors.push('DEVICE_MISMATCH');
 if(typeof report.lease_id!=='string'||!ID.test(report.lease_id)||report.lease_id!==leaseId) errors.push('LEASE_MISMATCH');
 if(typeof report.nonce!=='string'||!HEX32.test(report.nonce)) errors.push('INVALID_NONCE');
 if(!Number.isSafeInteger(report.stopped_at_ms)||!Number.isSafeInteger(minStoppedAt)
    ||!Number.isSafeInteger(nowMs)||report.stopped_at_ms<minStoppedAt
    ||report.stopped_at_ms>nowMs||nowMs-report.stopped_at_ms>30000) errors.push('STALE_OR_INVALID_STOP_TIME');
 if(report.active_commands!==0) errors.push('ACTIVE_COMMANDS_NOT_ZERO');
 if(typeof report.last_receipt_digest!=='string'||!HEX64.test(report.last_receipt_digest)) errors.push('INVALID_RECEIPT_DIGEST');
 if(typeof report.signature!=='string'||!HEX64.test(report.signature)) errors.push('INVALID_SIGNATURE_SHAPE');
 return {valid:errors.length===0,errors};
}
