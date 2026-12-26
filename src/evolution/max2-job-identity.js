/** Historical MAX2 identity is the persisted receipt, not a mutable owner label. */
export const hasReceiptHistory = value => value != null && (!Array.isArray(value) || value.length > 0);

export function isMax2ReceiptMission(job) {
  const j = job?.result_json, dag = j?.work_dag;
  return Boolean(j?.max2_repair_revision != null || hasReceiptHistory(j?.max2_repair_archive) || dag?.max2_authority ||
    ['LOCAL_ONLY','METERED_CLOUD'].includes(dag?.max2_execution_policy) ||
    (Array.isArray(dag?.nodes) && dag.nodes.some(n => n?.local_receipt || n?.payload?.schema === 'mel.max2.receipt-step/v1')) ||
    j?.implementation_proposal?.max2_receipt_proof || j?.bridge_preparation?.max2_receipt_proof || j?.max2_implementation_intent ||
    hasReceiptHistory(j?.max2_local_journal) || hasReceiptHistory(j?.max2_provider_journal));
}

export function isLegacyMax2Job(job) {
  return String(job?.requested_by ?? '').trim().toLowerCase() === 'mel-autonomy' || isMax2ReceiptMission(job);
}

// Static SQL only, for the dev_jobs table. Match JS truthiness on JSON values;
// malformed/non-object metadata is not eligible for new work after retirement.
function truthy(column, path) {
  return `(CASE json_type(${column},'${path}')
    WHEN 'object' THEN 1 WHEN 'array' THEN 1 WHEN 'true' THEN 1
    WHEN 'integer' THEN json_extract(${column},'${path}')<>0
    WHEN 'real' THEN json_extract(${column},'${path}')<>0
    WHEN 'text' THEN hex(json_extract(${column},'${path}'))<>'' ELSE 0 END)`;
}
const history = path => `(CASE json_type(result_json,'${path}')
  WHEN 'array' THEN json_array_length(result_json,'${path}')>0
  WHEN 'null' THEN 0 ELSE json_type(result_json,'${path}') IS NOT NULL END)`;
const receipt = `(
  COALESCE(json_type(result_json,'$.max2_repair_revision'),'null')<>'null'
  OR ${history('$.max2_repair_archive')}
  OR ${truthy('result_json','$.work_dag.max2_authority')}
  OR COALESCE(json_extract(result_json,'$.work_dag.max2_execution_policy') IN ('LOCAL_ONLY','METERED_CLOUD'),0)
  OR (json_type(result_json,'$.work_dag.nodes')='array' AND EXISTS (
    SELECT 1 FROM json_each(result_json,'$.work_dag.nodes') AS node
    WHERE CASE WHEN node.type='object' THEN
      ${truthy('node.value','$.local_receipt')} OR COALESCE(json_extract(node.value,'$.payload.schema')='mel.max2.receipt-step/v1',0)
    ELSE 0 END))
  OR ${truthy('result_json','$.implementation_proposal.max2_receipt_proof')}
  OR ${truthy('result_json','$.bridge_preparation.max2_receipt_proof')}
  OR ${truthy('result_json','$.max2_implementation_intent')}
  OR ${history('$.max2_local_journal')}
  OR ${history('$.max2_provider_journal')}
)`;
export const NON_RETIRED_MAX2_JOB_SQL = `(
  LOWER(TRIM(COALESCE(requested_by,''),char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)))<>'mel-autonomy'
  AND CASE WHEN result_json IS NULL THEN 1
    WHEN json_valid(result_json) THEN CASE json_type(result_json)
      WHEN 'null' THEN 1 WHEN 'object' THEN NOT COALESCE(${receipt},0) ELSE 0 END
    ELSE 0 END
)`;
