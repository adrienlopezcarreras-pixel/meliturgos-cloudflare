export function max2ContextEvidenceFor(payload) {
 const requestedContextTokens={light:1024,balanced:2048,performance:4096}[payload?.required_compute_profile];
 if(!requestedContextTokens||!Array.isArray(payload?.messages))
  throw new Error('MAX2_CONTEXT_TEST_FIXTURE_INVALID');
 const promptBytes=payload.messages.reduce((total,message)=>
  total+new TextEncoder().encode(message.content).length,0);
 const evidence={status:'OBSERVED',source:'ollama-localhost/api/ps',
  model:payload.model,model_digest:payload.model_digest,requested_context_tokens:requestedContextTokens,
  observed_context_tokens:8192,observed_at:new Date(Date.now()).toISOString()};
 return {done_reason:'stop',inference_metrics:{evaluated_prompt_tokens:Math.max(1,Math.ceil(promptBytes/4)),
 prompt_eval_duration_ns:1,prompt_token_evidence:'OLLAMA_POST_INFERENCE_EVAL_COUNT',
 output_tokens:1,eval_duration_ns:1,tokens_per_second:1},
  pre_inference_context_evidence:{...evidence},context_evidence:{...evidence}};
}

export function max2ContextualTeacherReply(payload,text,extra={}) {
 return {action:'sovereignty.ai.invoke',backend:'ollama-localhost',network_scope:'localhost-only',
  ...max2ContextEvidenceFor(payload),ollama_cloud_disabled:true,model:payload.model,
  model_digest:payload.model_digest,text,...extra};
}

// Simulates the separate Companion preflight command, not real tokenization.
export function installSyntheticContextPreflight(db) {
 const prepare=db.prepare.bind(db),rows=new Map();
 db.prepare=sql=>{
  if(sql.includes('INSERT OR IGNORE INTO computer_commands')&&sql.includes("'PENDING'")){
   let values;
   return {bind(...args){values=args;return this;},async run(){
    const [id,deviceId,planJson,createdAt]=values;
    if(!id.startsWith('max2ctx-'))return prepare(sql).bind(...values).run();
    if(!rows.has(id)){
     const payload=JSON.parse(planJson).steps[0].payload;
     const observedAt=new Date(createdAt).toISOString();
     const requested={light:1024,balanced:2048,performance:4096}[payload.profile];
     if(!requested)throw Error('MAX2_CONTEXT_TEST_FIXTURE_INVALID');
     const output={action:'sovereignty.ai.context-preflight',backend:'ollama-localhost',
      network_scope:'localhost-only',ollama_cloud_disabled:true,preflight_id:payload.preflight_id,
      request_digest:payload.request_digest,device_id:deviceId,model:payload.model,
      model_digest:payload.model_digest,profile:payload.profile,template_digest:'a'.repeat(64),
      options_digest:'b'.repeat(64),prompt_digest:'c'.repeat(64),prompt_bytes:100,prompt_tokens:32,observed_at:observedAt,
      pre_inference_context_evidence:{status:'OBSERVED',source:'ollama-localhost/api/ps',
       model:payload.model,model_digest:payload.model_digest,requested_context_tokens:requested,
       observed_context_tokens:requested,observed_at:observedAt}};
     rows.set(id,{status:'SUCCEEDED',session_id:'',plan_json:planJson,
      result_json:JSON.stringify({outputs:[output]}),error_code:null,
      created_at:createdAt,claimed_at:createdAt,finished_at:createdAt,deviceId});
    }
    return {success:true,meta:{changes:1}};
   }};
  }
  if(sql.includes('SELECT status,session_id,plan_json,result_json,error_code,\n')&&sql.includes('FROM computer_commands WHERE id=? AND device_id=?')){
   let values;
   return {bind(...args){values=args;return this;},async first(){
    if(!values[0].startsWith('max2ctx-'))return prepare(sql).bind(...values).first();
    const row=rows.get(values[0]);
    return row?.deviceId===values[1]?row:null;
   }};
  }
  return prepare(sql);
 };
 return rows;
}
