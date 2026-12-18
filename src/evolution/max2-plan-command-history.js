// For archival only. Never expires a device command, frees a lease, or
// authorizes an invocation. Check every step, including a nested second call.
// All SQL fragments are static. Clocks are in milliseconds since epoch.
const independent = (created, now) => `CASE
 WHEN c.status <> 'RUNNING' OR typeof(c.created_at)<>'integer' OR c.created_at<1000000000000
   OR c.created_at>=${created} OR c.created_at>${now}-600000 THEN 0
 WHEN NOT json_valid(c.plan_json) THEN 0
 WHEN json_type(c.plan_json,'$.steps')='array' AND json_array_length(c.plan_json,'$.steps') BETWEEN 1 AND 64
   AND NOT EXISTS (SELECT 1 FROM json_each(c.plan_json,'$.steps') s WHERE
    CASE WHEN s.type<>'object' THEN 1
     WHEN json_type(s.value,'$.action')='text' AND length(trim(json_extract(s.value,'$.action'))) BETWEEN 1 AND 100
       AND lower(trim(json_extract(s.value,'$.action'))) NOT LIKE 'sovereignty.ai.%'
       AND json_type(s.value,'$.payload.model_digest') IS NULL
       AND json_type(s.value,'$.payload.owner_inference_deadline_ms') IS NULL THEN 0
     ELSE 1 END)
 THEN 1 ELSE 0 END`;

export const planCommandConflictSql = `SELECT 1 AS found FROM computer_commands c
 WHERE c.device_id=? AND (
 (c.status IN ('PENDING','CLAIMED','RUNNING') AND (${independent('?','?')})=0)
 OR (c.created_at>=? AND c.created_at<=? AND
   CASE WHEN json_valid(c.plan_json) THEN json_extract(c.plan_json,'$.steps[0].payload.model_digest') IS NOT NULL ELSE 1 END)
 ) LIMIT 1`;

// Same read-only classification for the bounded active-mission diagnostic.
export const historicalDeviceCommandSql = independent(
 "json_extract(dev_jobs.result_json,'$.work_dag.created_at')", "(unixepoch('now')*1000)");
