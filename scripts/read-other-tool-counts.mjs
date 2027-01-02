// Fixed aggregate columns only. No raw capability, text, ID, argument or result
// leaves D1. A retained window cannot prove historical event identity.
import {toolAreas} from '../src/diagnostics/core-tool-incidents.js';

const known=toolAreas.filter(area=>area!=='other');
if (!known.every(area=>/^[a-z]+$/.test(area))) throw Error('INVALID_TOOL_AREA');
const families={
  quota:['QUOTA','RATE_LIMIT','RATE_LIMITED','429'],
  timeout:['TIMEOUT','TIMED_OUT','ETIMEDOUT'],
  access:['FORBIDDEN','UNAUTHORIZED','DENIED','401','403'],
  unavailable:['UNAVAILABLE','NOT_CONFIGURED','503','ECONNRESET'],
  invalid_input:['INVALID_INPUT','INVALID_ARGUMENT','VALIDATION_FAILED'],
};
const cases=Object.entries(families).map(([name,codes])=>
  'WHEN '+codes.map(code=>"instr('_'||reason||'_', '_"+code+"_')>0").join(' OR ')+" THEN '"+name+"'").join('\n');
const counters=[...Object.keys(families),'no_code','unclassified'].map(name=>
  "count(CASE WHEN family='"+name+"' THEN 1 END) AS "+name).join(',\n');

export const OTHER_TOOL_SQL=`WITH checkpoint AS (
  SELECT CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json,'$.tools.cursor') END AS pos
  FROM dev_bridge_state WHERE bridge_id='runtime-watchdog:core:minute'
), sample AS (
  SELECT CASE WHEN json_valid(details_json) THEN details_json ELSE '{}' END AS doc
  FROM audit_logs WHERE id>max(0,(SELECT pos FROM checkpoint)-20000) AND id<=(SELECT pos FROM checkpoint)
    AND action='capability_bus'
), events AS (
  SELECT coalesce(json_extract(doc,'$.capability'),'') AS cap,
    json_extract(doc,'$.error_code') AS reason FROM sample WHERE json_extract(doc,'$.status')='FAILED'
), classified AS (
  SELECT CASE
    WHEN reason IS NULL OR typeof(reason)<>'text' OR reason='' THEN 'no_code'
    WHEN length(reason)>120 OR reason GLOB '*[^A-Z0-9_]*' THEN 'unclassified'
    ${cases} ELSE 'unclassified' END AS family
  FROM events WHERE substr(cap,1,instr(cap||'.','.')-1) NOT IN (${known.map(x=>"'"+x+"'").join(',')})
)
SELECT (SELECT count FROM mel_error_ledger WHERE fingerprint='core/tool|TOOL_OTHER_FAILED') AS ledger_total,
  (SELECT repairs FROM mel_error_ledger WHERE fingerprint='core/tool|TOOL_OTHER_FAILED') AS repair_attempts,
  (SELECT CASE WHEN status IN ('OPEN','QUEUED','COVERED') THEN status ELSE 'UNKNOWN' END
   FROM mel_error_ledger WHERE fingerprint='core/tool|TOOL_OTHER_FAILED') AS repair_state,
  (SELECT typeof(pos)='integer' AND pos>=0 FROM checkpoint) AS cursor_valid,
  20000 AS max_audit_ids, 0 AS event_identity_verified,count(*) AS observed_in_window,
  ${counters}
FROM classified`;
