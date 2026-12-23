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
