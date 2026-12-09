// Synthetic test data only. No Cloudflare account read, no real provider call.
// The production MAX2 gate uses the existing runtime proof validator.
import {WORKERS_AI_ZERO_COST_PROOF_SCHEMA,WORKERS_AI_ZERO_COST_PRICING_POLICY,
 WORKERS_FREE_STATIC_ASSET_LIMIT_KEY,WORKERS_FREE_STATIC_ASSET_LIMIT,
 WORKERS_FREE_AI_ALLOCATION_NEURONS} from '../../src/augmentio/workers-ai-zero-cost-proof.js';
export function max2ZeroCostFixture(now,models){
 return {schema:WORKERS_AI_ZERO_COST_PROOF_SCHEMA,provider:'workers-ai',account_plan:'WORKERS_FREE',
 billing_path:'direct-workers-ai-binding',pricing_policy:WORKERS_AI_ZERO_COST_PRICING_POLICY,
 free_allocation_neurons_per_day:WORKERS_FREE_AI_ALLOCATION_NEURONS,free_overage_behavior:'FAIL_NOT_BILL',
 plan_evidence:{source:'cloudflare-account-entitlements-api',account_type:'standard',
 entitlement_key:WORKERS_FREE_STATIC_ASSET_LIMIT_KEY,entitlement_value:WORKERS_FREE_STATIC_ASSET_LIMIT,
 workers_free_reference_value:WORKERS_FREE_STATIC_ASSET_LIMIT},models,
 verified_at:new Date(now-60000).toISOString(),expires_at:new Date(now+1200000).toISOString()};
}
