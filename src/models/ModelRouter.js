import { responsesText } from './visible-output.js';
import { ModelRegistry, standardRegistry } from './ModelRegistry.js';
import { categorize, retryable } from './fallback.js';
import { DomainError } from '../core/contracts.js';
import { analyzeRefusal } from './refusal-analyzer.js';

export const TASK_TYPES = Object.freeze(['GENERAL','FAST','REASONING','CODE','VISION','AUDIO','STEERABLE','FALLBACK']);

export function classifyTask(text) {
  const value = String(text || '');
  if (/function |class |code|\.js\b|python/i.test(value)) return 'coding';

  const casualFrenchHow = /\bcomment\s+(?:vas[- ]tu|allez[- ]vous|[cç]a va|va|vas|allez)(?:\s+(?:aujourd['’]hui|ce matin|ce soir|bien|toi|vous))*\s*[?!.]*\s*$/i.test(value);
  const reasoning = /raisonne|reason|démontr|explique|explain|\b(?:pourquoi|why|how)\b/i.test(value)
    || (/\bcomment\b/i.test(value) && !casualFrenchHow);
  return reasoning ? 'reasoning' : 'conversation';
}

export function extractModelText(result) {
  if (typeof result === 'string') return result;
  const candidates = [
    responsesText(result),
    result?.response,
    result?.result?.response,
    result?.text,
    result?.message?.content,
    result?.choices?.[0]?.message?.content,
    result?.choices?.[0]?.text,
  ];
  return candidates.find(value => typeof value === 'string' && value.trim()) ?? null;
}

export function extractFinishReason(result) {
  if (!result || typeof result === 'string') return null;
  const value = result.finish_reason
    ?? result.incomplete_details?.reason
    ?? result.finishReason
    ?? result.stop_reason
    ?? result.stopReason
    ?? result.message?.finish_reason
    ?? result.message?.finishReason
    ?? result.choices?.[0]?.finish_reason
    ?? result.choices?.[0]?.stop_reason
    ?? null;
  return value == null ? null : String(value).trim().toLowerCase();
}

export function isTruncationFinishReason(reason) {
  const value = String(reason || '').trim().toLowerCase();
  if (!value) return false;
  return [
    'length',
    'max_tokens',
    'max_token',
    'max_output_tokens',
    'token_limit',
    'context_length',
    'max_length',
  ].includes(value) || /(?:max|token|length).*(?:limit|length|tokens?)/i.test(value);
}

function completionMetadata(result) {
  const finishReason = extractFinishReason(result);
  return {
    finish_reason: finishReason,
    truncated: isTruncationFinishReason(finishReason),
    usage: result && typeof result === 'object' ? (result.usage || null) : null,
  };
}

export class ModelRouter {
  constructor({registry=null, invoke, finalFallback, timeoutMs=120000, maxCalls=2, augmentio=null, performanceStore=null, deadlineAt=null}={}) {
    this.registry=registry || new ModelRegistry(standardRegistry.list());
    this.invoke=invoke;
    this.finalFallback=finalFallback;
    this.timeoutMs=timeoutMs;
    this.maxCalls=Math.max(1,Number(maxCalls)||2);
    // Absolute epoch-ms deadline shared by every sequential attempt. Without it each
    // candidate gets the full per-call timeout, so N fallbacks can outlast the caller.
    this.deadlineAt=Number.isFinite(Number(deadlineAt))&&Number(deadlineAt)>0?Number(deadlineAt):null;
    this.augmentio=augmentio;
    this.performanceStore=performanceStore;
    this.stats={calls:0,failures:0,augmentioCalls:0};
  }

  classifyTask(text) { return classifyTask(text); }

  normalizeTask(task) {
    return ({chat:'GENERAL',general:'GENERAL',conversation:'GENERAL',coding:'CODE',code:'CODE',reasoning:'REASONING',vision:'VISION',audio:'AUDIO',fast:'FAST',steerable:'STEERABLE',fallback:'FALLBACK'})[String(task).toLowerCase()] || String(task).toUpperCase();
  }

  selectModel(task, {model}={}) {
    const capability=this.normalizeTask(task);
    let candidates=this.registry.modelsByCapability(capability);
    if (!candidates.length && capability==='GENERAL') candidates=this.registry.modelsByCapability('FALLBACK');
    const selected=model ? candidates.find(m=>m.id===model) : candidates[0];
    if (!selected) throw new DomainError('capability_missing',422);
    return selected;
  }

  fallback(task, excluded=[]) {
    const capability=this.normalizeTask(task);
    return this.registry.modelsByCapability(capability).filter(m=>!excluded.includes(m.id));
  }

  async orderedCandidates(task, {model}={}) {
    const capability=this.normalizeTask(task);
    let candidates=this.registry.modelsByCapability(capability);
    if (!candidates.length && capability==='GENERAL') candidates=this.registry.modelsByCapability('FALLBACK');
    if (model) {
      const selected=candidates.find(m=>m.id===model);
      if (!selected) throw new DomainError('capability_missing',422);
      return [selected,...candidates.filter(m=>m.id!==selected.id)];
    }
    if (!this.performanceStore?.rank) return candidates;
    try {
      const ranked=await this.performanceStore.rank(candidates,capability);
      return Array.isArray(ranked) && ranked.length ? ranked : candidates;
    } catch {
      return candidates;
    }
  }

  async recordPerformance(selected, task, ok, latencyMs) {
    if (!this.performanceStore?.recordAttempt || !selected?.id) return false;
    try {
      return await this.performanceStore.recordAttempt({
        modelId:selected.id,
        task:this.normalizeTask(task),
        ok:Boolean(ok),
        latencyMs,
      });
    } catch {
      return false;
    }
  }

  async withinExecutionBudget(operation) {
    // The shared chat deadline must also guard the parallel fan-out and
    // final provider fallback, not only sequential model invocations.
    const remaining = this.deadlineAt == null ? Infinity : this.deadlineAt - Date.now();
    if (remaining <= 0) throw new DomainError('CHAT_DEADLINE_EXCEEDED', 504);
    const configuredTimeout = Math.max(1, Number(this.timeoutMs) || 120000);
    const timeout = Math.min(configuredTimeout, remaining);
    const deadlineIsLimit = this.deadlineAt != null && remaining <= configuredTimeout;
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => operation(controller.signal)),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const error = new DomainError(deadlineIsLimit ? 'CHAT_DEADLINE_EXCEEDED' : 'timeout', 504);
            reject(error);
            controller.abort(error);
          }, timeout);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async executeParallel({task='GENERAL',messages,maxCandidates=this.maxCalls},context={}) {
    if (!this.augmentio?.fanOut) throw new DomainError('AUGMENTIO_UNCONFIGURED',503);
    this.stats.augmentioCalls++;
    const input=Array.isArray(messages) ? messages.map(m=>({role:m.role||'user',content:String(m.content||'')})) : String(messages||'');
    const result=await this.withinExecutionBudget(signal => this.augmentio.fanOut({signal,capability:this.normalizeTask(task),input,context,maxCandidates}));
    const best = result?.best || {};
    const text = extractModelText(best);
    if (typeof text !== 'string' || !text.trim()) throw new DomainError('EMPTY_MODEL_RESPONSE', 502);
    const finishReason = extractFinishReason(best);
    return {
      text: text.trim(),
      model: best.model,
      provider: best.provider,
      task,
      attempts: result.providersAttempted?.length || result.candidates?.length || 1,
      fallback_used: (result.failures||0)>0,
      augmentio_used: true,
      candidates: result.candidates,
      provenance: best.provenance,
      provider_health: result.providerHealth,
      cache_hit: result.cacheHit===true,
      tool_succeeded: true,
      finish_reason: finishReason,
      truncated: isTruncationFinishReason(finishReason),
      usage: best.usage || null,
    };
  }

  async execute({task='GENERAL',messages,model,parallel=false,maxCandidates},context={}) {
    if (parallel && this.augmentio?.fanOut) return this.executeParallel({task,messages,maxCandidates},context);
    if (!this.invoke) throw new DomainError('MODEL_PROVIDER_UNCONFIGURED',503);
    const candidates=(await this.orderedCandidates(task,{model})).slice(0,this.maxCalls);
    if (!candidates.length) throw new DomainError('capability_missing',422);
    let failure;
    let attemptedModels = 0;
    const reasons=[];
    for (let i=0;i<candidates.length;i++) {
      const selected=candidates[i];
      const startedAt=Date.now();
      const remainingMs=this.deadlineAt==null?Infinity:this.deadlineAt-startedAt;
      if (remainingMs<=0) {
        failure=new DomainError('CHAT_DEADLINE_EXCEEDED',504);
        reasons.push('CHAT_DEADLINE_EXCEEDED');
        break;
      }
      this.stats.calls++;
      attemptedModels++;
      try {
        const result=await this.withinExecutionBudget(signal => this.invoke(selected,messages,context,signal));
        const text=extractModelText(result);
        if (typeof text!=='string' || !text.trim()) throw new DomainError('EMPTY_MODEL_RESPONSE',502);
        // Metrics are best-effort and must never delay the response.
        void this.recordPerformance(selected,task,true,Date.now()-startedAt);
        return {
          text:text.trim(),
          model:selected.id,
          provider:selected.provider,
          task,
          attempts:i+1,
          fallback_used:i>0,
          tool_succeeded:true,
          ...completionMetadata(result),
        };
      } catch(error) {
        this.stats.failures++;
        // Do not stall the next model candidate on telemetry storage.
        void this.recordPerformance(selected,task,false,Date.now()-startedAt);
        failure=error;
        reasons.push(error.reason||error.code||error.message||'unknown');
        if (error?.code === 'CHAT_DEADLINE_EXCEEDED' || (this.deadlineAt != null && Date.now() >= this.deadlineAt)) break;
        if (!retryable(categorize(error))) break;
      }
    }

    const refusal=analyzeRefusal(failure);
    const deadlineExceeded=this.deadlineAt!=null && Date.now()>=this.deadlineAt;
    if (this.finalFallback && refusal.useFinalFallback && !deadlineExceeded) {
      try {
        const result=await this.withinExecutionBudget(signal => this.finalFallback({signal,messages,task,reason:refusal.reason,previousModels:candidates.slice(0, attemptedModels).map(c=>c.id),previousFailureReasons:reasons,context}));
        const text=extractModelText(result);
        if (typeof text !== 'string' || !text.trim()) throw new DomainError('EMPTY_MODEL_RESPONSE', 502);
        return {
          text:String(text).trim(),
          model:result?.model||'ninjachat-default',
          provider:'ninjachat',
          task,
          attempts:attemptedModels+1,
          fallback_used:true,
          ninjachat_used:true,
          ninjachat_reason:refusal.reason,
          previous_models:candidates.slice(0, attemptedModels).map(c=>c.id),
          previous_failure_reasons:reasons,
          tool_succeeded:true,
          ...completionMetadata(result),
        };
      } catch(error) {
        failure=error;
      }
    }
    throw failure;
  }

  listModels(task) { return this.registry.modelsByCapability(this.normalizeTask(task)); }
  estimateCost(task) { return this.selectModel(task).cost || 0; }
  callModel(task, request, options={}) { return this.execute({task,messages:request.messages || request,model:options.model,parallel:options.parallel,maxCandidates:options.maxCandidates}); }
  getStats() { return {...this.stats,totalModels:this.registry.size(),capabilities:this.registry.list().flatMap(m=>m.capabilities)}; }
}
