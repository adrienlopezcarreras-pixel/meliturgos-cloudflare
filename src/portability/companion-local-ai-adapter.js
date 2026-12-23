function clean(v,max=4000){return String(v??'').trim().slice(0,max);}
function error(code,status=503){const e=new Error(code);e.code=code;e.status=status;return e;}

export function normalizeOllamaPerformanceEvidence(raw){
  if(!raw||typeof raw!=='object')return null;
  const safeInteger=(v)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:null;
  const output_tokens=safeInteger(raw.output_tokens);
  const eval_duration_ns=safeInteger(raw.eval_duration_ns);
  const gpu_vram_bytes=safeInteger(raw.gpu_vram_bytes);
  const tps=typeof raw.tokens_per_second==='number'&&Number.isFinite(raw.tokens_per_second)&&raw.tokens_per_second>=0&&raw.tokens_per_second<=1e6?raw.tokens_per_second:null;
  const gpu_evidence=raw.gpu_evidence==='OLLAMA_VRAM_RESIDENCY_REPORTED'&&gpu_vram_bytes>0
    ?'OLLAMA_VRAM_RESIDENCY_REPORTED':'UNVERIFIED';
  // Preserve old receipt shape when no prompt counters were supplied.
  // Evaluated tokens may reflect truncation/caching and never authorize admission.
  const hasPromptEvidence=['evaluated_prompt_tokens','prompt_eval_duration_ns','prompt_token_evidence']
    .some(key=>Object.prototype.hasOwnProperty.call(raw,key));
  const promptCount=safeInteger(raw.evaluated_prompt_tokens);
  const promptObserved=raw.prompt_token_evidence==='OLLAMA_POST_INFERENCE_EVAL_COUNT'&&promptCount!==null;
  const promptEvidence=hasPromptEvidence?{
    evaluated_prompt_tokens:promptObserved?promptCount:null,
    prompt_eval_duration_ns:promptObserved?safeInteger(raw.prompt_eval_duration_ns):null,
    prompt_token_evidence:promptObserved?'OLLAMA_POST_INFERENCE_EVAL_COUNT':'UNKNOWN'
  }:{};
  return {output_tokens,eval_duration_ns,tokens_per_second:tps,
    ...promptEvidence,
    gpu_vram_bytes:gpu_evidence==='OLLAMA_VRAM_RESIDENCY_REPORTED'?gpu_vram_bytes:null,
    gpu_evidence};
}

function messagesFor(input,context={}){
  const rows=[];
  if(context?.system)rows.push({role:'system',content:clean(context.system,12000)});
  if(Array.isArray(input)){
    for(const row of input.slice(0,16)){
      const role=['system','user','assistant'].includes(String(row?.role||''))?String(row.role):'user';
      const content=clean(row?.content,12000);
      if(content)rows.push({role,content});
    }
  }else{
    const content=typeof input==='string'?input:JSON.stringify(input??{});
    if(clean(content,12000))rows.push({role:'user',content:clean(content,12000)});
  }
  if(!rows.length)throw error('LOCAL_AI_INPUT_REQUIRED',400);
  return rows;
}

export function createCompanionLocalAiAdapter({execute,model=null,clock=Date.now,requireStrictLocalProof=false}={}){
  if(typeof execute!=='function')throw new TypeError('COMPANION_AI_EXECUTOR_REQUIRED');
  const selectedModel=clean(model,240)||null;
  return Object.freeze({
    id:'companion-local-ai',
    providerId:'local-companion-ai',
    modelId:selectedModel||'auto-local',
    estimatedCost:0,
    costProvenance:Object.freeze({
      verified:true,
      addedCost:0,
      source:'existing-owner-windows-hardware',
      authorization:Object.freeze({approved:true,policy:'ZERO_EURO',authority:'owner'}),
    }),
    async invoke({input,context={},signal}={}){
      signal?.throwIfAborted();
      // This opt-in belongs to the proof caller, not prompt-supplied context.
      if(requireStrictLocalProof===true&&(!selectedModel||/cloud/i.test(selectedModel)))throw error('LOCAL_AI_STRICT_MODEL_REQUIRED');
      const settings=context?.inference_settings||{};
      const startedAt=typeof clock==='function'?clock():Date.now();
      const result=await execute({
        capability:'sovereignty.ai',
        action:'invoke',
        ...(signal ? {signal} : {}),
        payload:{
          messages:messagesFor(input,context),
          ...(requireStrictLocalProof===true?{local_only:true,required_compute_profile:'light'}:{}),
          ...(selectedModel?{model:selectedModel}:{}),
          temperature:Number.isFinite(Number(settings.temperature))?Math.max(0,Math.min(2,Number(settings.temperature))):0,
          max_tokens:Number.isFinite(Number(settings.max_tokens))?Math.max(1,Math.min(512,Math.trunc(Number(settings.max_tokens)))):180,
        },
      });
      signal?.throwIfAborted();
      const completedAt=typeof clock==='function'?clock():Date.now();
      const elapsed=Number.isFinite(startedAt)&&Number.isFinite(completedAt)&&completedAt>=startedAt
        ?Math.min(120000,Math.round(completedAt-startedAt)):null;
      if(result?.ok!==true)throw error(clean(result?.code,180)||'COMPANION_LOCAL_AI_FAILED');
      if(requireStrictLocalProof===true&&(result.backend!=='ollama-localhost'||
        result.network_scope!=='localhost-only'||result.ollama_cloud_disabled!==true||
        result.model!==selectedModel||Boolean(result.remote_host)||Boolean(result.remote_model)))
        throw error('LOCAL_AI_STRICT_RESULT_UNVERIFIED');
      const text=clean(result?.text,32000);
      if(!text)throw error('COMPANION_LOCAL_AI_EMPTY_RESPONSE',502);
      return{
        text,
        provenance:{
          provider:'local-companion-ai',
          model:clean(result?.model,240)||selectedModel||'auto-local',
          transport:'paired-windows-companion',
          backend:clean(result?.backend,120)||'local-ai',
          performance:{
            ...(normalizeOllamaPerformanceEvidence(result?.inference_metrics)||{gpu_evidence:'UNVERIFIED'}),
            round_trip_latency_ms:elapsed,
            // From request dispatch to the result received by MEL, including
            // device queueing and transport: not equal to GPU execution time.
            latency_scope:'companion-command-round-trip'
          },
        },
      };
    },
  });
}
