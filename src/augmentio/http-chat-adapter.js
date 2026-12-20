import { fetchWithoutRedirect } from '../core/fetch-without-redirect.js';
import { finiteCost } from './zero-euro-governor.js';
import { ProviderAdapter } from './provider-adapter.js';
import { requiresLocalInference, assertRemoteInferenceAllowed } from './inference-policy.js';

function cleanUrl(value, { credentialsConfigured = false } = {}) {
  const url = new URL(String(value || ''));
  if (!['https:', 'http:'].includes(url.protocol)
    || url.username || url.password || url.hash) {
    throw new TypeError('HTTP_CHAT_ENDPOINT_INVALID');
  }
  // Do not transmit private prompts or a bearer token over public plaintext
  // HTTP. Permit local development only without configured credentials.
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase());
  if (url.protocol !== 'https:' && (!loopback || credentialsConfigured)) {
    throw new TypeError('HTTP_CHAT_ENDPOINT_TLS_REQUIRED');
  }
  return url.toString();
}

function normalizeMessages(input, context = {}) {
  if (Array.isArray(input)) return input.map(row=>({role:String(row?.role||'user'),content:String(row?.content||'')}));
  const messages=[];
  if(context?.system) messages.push({role:'system',content:String(context.system)});
  messages.push({role:'user',content:typeof input==='string'?input:JSON.stringify(input)});
  return messages;
}

function extractText(body) {
  return body?.choices?.[0]?.message?.content
    ?? body?.choices?.[0]?.text
    ?? body?.response
    ?? body?.text
    ?? null;
}

function normalizeGeminiContents(input) {
  if(Array.isArray(input)){
    return input.map(row=>({
      role:String(row?.role||'user').toLowerCase()==='assistant'?'model':'user',
      parts:[{text:String(row?.content||'')}],
    }));
  }
  return [{role:'user',parts:[{text:typeof input==='string'?input:JSON.stringify(input)}]}];
}

function extractGeminiText(body) {
  const parts=body?.candidates?.[0]?.content?.parts;
  if(!Array.isArray(parts)) return null;
  const text=parts.map(part=>typeof part?.text==='string'?part.text:'').join('').trim();
  return text||null;
}

function secretFromEnv(env, secretName) {
  const key=String(secretName||'').trim();
  if(!key || !/^[A-Z0-9_]{3,120}$/.test(key)) return '';
  return String(env?.[key]||'').trim();
}

export function createGeminiChatAdapter({
  env = {},
  id='gemini:free-tier',
  providerId='google-gemini',
  modelId='gemini-3.1-flash-lite',
  secretEnv='GEMINI_API_KEY',
  capabilities=['GENERAL','REASONING','STEERABLE','FALLBACK'],
  priority=-50,
  estimatedCost=0,
  costProvenance=null,
  concurrency=1,
  fetchImpl=fetch,
}={}) {
  const adapterId=String(id||'').trim();
  const provider=String(providerId||'google-gemini').trim();
  const model=String(modelId||'gemini-3.1-flash-lite').trim();
  const secret=secretFromEnv(env,secretEnv);
  if(!adapterId||!provider||!model) throw new TypeError('GEMINI_DESCRIPTOR_INVALID');

  return new ProviderAdapter({
    id:adapterId,
    providerId:provider,
    modelId:model,
    capabilities,
    priority,
    estimatedCost,
    costProvenance,
    concurrency,
    authRequired:true,
    terms:'Google Gemini Developer API adapter using generateContent. Free-tier use remains quota-limited.',
    healthCheck:async()=>!requiresLocalInference(env)&&secret?'UNKNOWN':'UNAVAILABLE',
    quotaSnapshot:async()=>({known:false,source:'google-gemini-free-tier'}),
    invoke:async({input,context={},signal}={})=>{
      if(signal?.aborted) throw Object.assign(new Error('PROVIDER_ABORTED'),{code:'PROVIDER_ABORTED'});
      assertRemoteInferenceAllowed(env,context);
      if(!secret) throw Object.assign(new Error('GEMINI_API_KEY_REQUIRED'),{code:'GEMINI_API_KEY_REQUIRED',status:503});
      const target='https://generativelanguage.googleapis.com/v1beta/models/'
        +encodeURIComponent(model)+':generateContent';
      const maxTokens=Number(context?.inference_settings?.max_tokens||0);
      const payload={
        contents:normalizeGeminiContents(input),
        ...(context?.system?{systemInstruction:{parts:[{text:String(context.system)}]}}:{}),
        ...(maxTokens>0?{generationConfig:{maxOutputTokens:Math.max(1,Math.min(8192,maxTokens))}}:{}),
      };
      const response=await fetchWithoutRedirect(fetchImpl, target,{
        method:'POST',
        // Redirects can silently forward prompts or bearer credentials to a
        // different origin (or downgrade to plaintext). Fail closed.
        headers:{'content-type':'application/json','x-goog-api-key':secret},
        body:JSON.stringify(payload),
        signal,
      });
      if(!response.ok) throw Object.assign(new Error('GEMINI_PROVIDER_ERROR'),{code:'GEMINI_PROVIDER_ERROR',status:response.status});
      const body=await response.json();
      assertRemoteInferenceAllowed(env,context);
      const text=extractGeminiText(body);
      if(!text) throw Object.assign(new Error('GEMINI_EMPTY_RESPONSE'),{code:'GEMINI_EMPTY_RESPONSE',status:502});
      return {
        text,
        provenance:{provider,model,transport:'gemini-generate-content'},
        raw:body,
      };
    },
  });
}

export function createHttpChatAdapter({
  env = {},
  id,
  providerId,
  modelId,
  endpoint,
  secretEnv,
  capabilities=['GENERAL'],
  priority=0,
  estimatedCost=null,
  costProvenance=null,
  concurrency=1,
  fetchImpl=fetch,
}={}) {
  const adapterId=String(id||'').trim();
  const provider=String(providerId||'').trim();
  const model=String(modelId||'').trim();
  if(!adapterId || !provider || !model) throw new TypeError('HTTP_CHAT_DESCRIPTOR_INVALID');
  const target=cleanUrl(endpoint,{credentialsConfigured:Boolean(secretEnv)});
  const secret=secretFromEnv(env,secretEnv);

  return new ProviderAdapter({
    id:adapterId,
    providerId:provider,
    modelId:model,
    capabilities,
    priority,
    estimatedCost,
    costProvenance,
    concurrency,
    authRequired:Boolean(secretEnv),
    terms:'Provider-neutral HTTP chat adapter. No provider-specific behavior is assumed.',
    healthCheck:async()=>{
      if(requiresLocalInference(env) || (secretEnv && !secret)) return 'UNAVAILABLE';
      return 'UNKNOWN';
    },
    quotaSnapshot:async()=>({known:false,source:'provider-neutral-http'}),
    invoke:async({input,context={},signal}={})=>{
      if(signal?.aborted) throw Object.assign(new Error('PROVIDER_ABORTED'),{code:'PROVIDER_ABORTED'});
      assertRemoteInferenceAllowed(env,context);
      if(secretEnv && !secret) throw Object.assign(new Error('HTTP_CHAT_SECRET_REQUIRED'),{code:'HTTP_CHAT_SECRET_REQUIRED',status:503});
      const response=await fetchWithoutRedirect(fetchImpl, target,{
        method:'POST',
        // Redirects can silently forward prompts or bearer credentials to a
        // different origin (or downgrade to plaintext). Fail closed.
        headers:{
          'content-type':'application/json',
          ...(secret?{authorization:`Bearer ${secret}`}:{}),
        },
        body:JSON.stringify({
          ...(context?.inference_settings||{}),
          // Options never select another model or replace the reviewed request.
          model,
          messages:normalizeMessages(input,context),
        }),
        signal,
      });
      if(!response.ok) throw Object.assign(new Error('HTTP_CHAT_PROVIDER_ERROR'),{code:'HTTP_CHAT_PROVIDER_ERROR',status:response.status});
      const body=await response.json();
      assertRemoteInferenceAllowed(env,context);
      const text=extractText(body);
      if(typeof text!=='string'||!text.trim()) throw Object.assign(new Error('HTTP_CHAT_EMPTY_RESPONSE'),{code:'HTTP_CHAT_EMPTY_RESPONSE',status:502});
      return {
        text:text.trim(),
        provenance:{provider,model,transport:'provider-neutral-http'},
        raw:body,
      };
    },
  });
}

function geminiFreeTierDescriptor(env={}) {
  if(!String(env?.GEMINI_API_KEY||'').trim()) return null;
  const model=String(env?.MEL_GEMINI_MODEL||'gemini-3.1-flash-lite').trim();
  return {
    id:'gemini:free-tier',
    providerId:'google-gemini',
    modelId:model,
    endpoint:'https://generativelanguage.googleapis.com/v1beta/models/'+model+':generateContent',
    secretEnv:'GEMINI_API_KEY',
    transport:'gemini-generate-content',
    capabilities:['GENERAL','REASONING','STEERABLE','FALLBACK'],
    priority:-50,
    estimatedCost:0,
    costProvenance:{
      verified:true,
      addedCost:0,
      source:'google-gemini-developer-api-free-tier',
      authorization:{
        approved:true,
        policy:'ZERO_EURO',
        authority:'owner-explicit-free-tier-selection',
        adapter_id:'gemini:free-tier',
        provider:'google-gemini',
        model,
      },
    },
    concurrency:1,
    policyProfile:'LOW_REFUSAL',
    lowRefusal:true,
  };
}

function legacyNinjaChatDescriptor(env={}) {
  const endpoint=String(env?.NINJACHAT_ENDPOINT||env?.NINJACHAT_API_URL||'').trim();
  const secretEnv=['NINJACHAT_API_KEY','NINJACHAT_TOKEN','NINJACHAT_SECRET']
    .find(name=>String(env?.[name]||'').trim())||'';
  if(!endpoint||!secretEnv)return null;

  const zeroCostVerified=String(env?.MEL_NINJACHAT_ZERO_COST_VERIFIED||'')==='1';
  const authority=String(env?.MEL_NINJACHAT_ZERO_COST_AUTHORITY||'').trim();
  const costProvenance=zeroCostVerified&&authority?{
    verified:true,
    addedCost:0,
    source:'legacy-ninjachat-explicit-owner-proof',
    authorization:{
      approved:true,
      policy:'ZERO_EURO',
      authority,
      adapter_id:'ninjachat:default',
      provider:'ninjachat',
      model:String(env?.NINJACHAT_MODEL||'ninjachat-default'),
    },
  }:null;

  return {
    id:'ninjachat:default',
    providerId:'ninjachat',
    modelId:String(env?.NINJACHAT_MODEL||'ninjachat-default').trim(),
    endpoint,
    secretEnv,
    capabilities:['GENERAL','REASONING','STEERABLE','FALLBACK'],
    priority:-100,
    estimatedCost:costProvenance?0:null,
    costProvenance,
    concurrency:1,
    policyProfile:String(env?.MEL_NINJACHAT_POLICY_PROFILE||'STANDARD').trim().toUpperCase(),
    lowRefusal:String(env?.MEL_NINJACHAT_LOW_REFUSAL_CANDIDATE||'')==='1',
  };
}

export function parseHttpChatProviderDescriptors(env={}) {
  const raw=String(env?.MEL_ALT_AI_PROVIDERS_JSON||'').trim();
  let parsed=[];
  if(raw){
    try{
      parsed=JSON.parse(raw,(key,value,context)=>{
        // Preserve a nonzero JSON literal that rounded to 0 before the governor.
        // Only the numeric amount fields need access to the original token.
        if(value===0 && context?.source &&
          (key==='estimated_cost'||key==='addedCost'||key==='added_cost') &&
          finiteCost(context.source)===null) return context.source;
        return value;
      });
    }catch{throw Object.assign(new Error('ALT_AI_PROVIDERS_JSON_INVALID'),{code:'ALT_AI_PROVIDERS_JSON_INVALID'});}
    if(!Array.isArray(parsed)) throw Object.assign(new Error('ALT_AI_PROVIDERS_JSON_INVALID'),{code:'ALT_AI_PROVIDERS_JSON_INVALID'});
  }
  const descriptors=parsed.slice(0,8).map((row,index)=>({
    id:String(row?.id||`http-ai-${index+1}`).trim(),
    providerId:String(row?.provider||'http-ai').trim(),
    modelId:String(row?.model||'').trim(),
    endpoint:String(row?.endpoint||'').trim(),
    secretEnv:String(row?.secret_env||'').trim(),
    capabilities:Array.isArray(row?.capabilities)?row.capabilities.map(String):['GENERAL'],
    priority:Number(row?.priority||0),
    estimatedCost:finiteCost(row?.estimated_cost),
    costProvenance:row?.cost_provenance&&typeof row.cost_provenance==='object'?row.cost_provenance:null,
    concurrency:Number(row?.concurrency||1),
    policyProfile:String(row?.policy_profile||'STANDARD').trim().toUpperCase(),
    lowRefusal:row?.low_refusal===true,
    transport:String(row?.transport||'provider-neutral-http').trim(),
  }));

  const gemini=geminiFreeTierDescriptor(env);
  if(gemini&&!descriptors.some(row=>row.id===gemini.id||row.providerId==='google-gemini')){
    descriptors.push(gemini);
  }

  const legacy=legacyNinjaChatDescriptor(env);
  if(legacy&&!descriptors.some(row=>row.id===legacy.id||row.providerId==='ninjachat')){
    descriptors.push(legacy);
  }
  return descriptors.slice(0,8);
}

export function createConfiguredAiAdapter(options={}) {
  return String(options?.transport||'').trim()==='gemini-generate-content'
    ? createGeminiChatAdapter(options)
    : createHttpChatAdapter(options);
}
