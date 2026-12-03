import test from 'node:test';
import assert from 'node:assert/strict';
import {planMax2QuotaLab} from '../../src/evolution/max2-neuron-contract-lab.js';
import {DEFAULT_DAILY_NEURON_CAP,BACKGROUND_NEURON_SHARE,estimateNeurons} from '../../src/augmentio/neuron-budget.js';
const model='@cf/openai/gpt-oss-120b', bound={schema:'mel.max2.synthetic-token-bound/v1',inputTokens:1000,outputTokens:1000};
const operation={model,bound}, input={lane:'background',operation};
test('lab estimate uses existing canonical rate table and background share',()=>{
 const x=planMax2QuotaLab(input);assert.equal(x.kind,'SYNTHETIC_QUOTA_PLAN');
 assert.equal(x.cap,Math.floor(DEFAULT_DAILY_NEURON_CAP*BACKGROUND_NEURON_SHARE));assert.equal(x.estimate,Math.ceil(estimateNeurons(model,{}, {usage:{prompt_tokens:1000,completion_tokens:1000}})));
});
test('owner lane retains canonical daily cap',()=>assert.equal(planMax2QuotaLab({...input,lane:'owner'}).cap,DEFAULT_DAILY_NEURON_CAP));
test('configured lower cap applies both lanes without granting a bonus',()=>{assert.equal(planMax2QuotaLab({...input,configuredCap:1000}).cap,600);assert.equal(planMax2QuotaLab({...input,configuredCap:1000,lane:'owner'}).cap,1000);});
test('remaining steps reserve their canonical estimated cost',()=>{const x=planMax2QuotaLab({...input,remaining:[operation,operation]});assert.equal(x.reserve,200);assert.equal(x.estimate,100);});
test('cap cannot be inflated or supplied by the operation',()=>{for(const configuredCap of [9001,0,-1,'9000',NaN])assert.equal(planMax2QuotaLab({...input,configuredCap}).kind,'WAIT');assert.equal(planMax2QuotaLab({...input,operation:{...operation,cap:100000}}).cap,5400);});
test('unknown model, nontext model and missing or untrusted bounds refused',()=>{for(const op of [{model:'unknown',bound},{model:'@cf/image',bound},{model},{model,bound:{...bound,schema:'provider'}},{model,bound:{...bound,inputTokens:0}},{model,bound:{...bound,outputTokens:0}}])assert.equal(planMax2QuotaLab({...input,operation:op}).kind,'WAIT');});
test('unknown future cost or insufficient whole mission cap refuses planning',()=>{assert.equal(planMax2QuotaLab({...input,remaining:[{}]}).kind,'WAIT');assert.equal(planMax2QuotaLab({...input,configuredCap:200,remaining:[operation]}).kind,'WAIT');});
test('unknown lane and overly long plan refused',()=>{assert.equal(planMax2QuotaLab({...input,lane:'unknown'}).kind,'WAIT');assert.equal(planMax2QuotaLab({...input,remaining:Array(17).fill(operation)}).kind,'WAIT');});
