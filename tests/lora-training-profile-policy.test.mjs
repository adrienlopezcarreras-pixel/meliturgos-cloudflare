import test from 'node:test';
import assert from 'node:assert/strict';
import {legacyLoraTrainingProfileRefusal, assertLegacyLoraTrainingProfile, loraTrainingProfileStatus} from '../src/learning/lora-training-profile.js';
import {loraProfileView, LORA_TRAINING_PROFILE_UI_SOURCE} from '../src/pages/lora-training-profile-ui.js';

test('one profile rule handles default legacy, explicit legacy, MiMo and unsupported without leaking arbitrary config',()=>{
  for(const env of [{},{MEL_LORA_TRAINING_PROFILE:'legacy-kaggle'}]){
    assert.equal(legacyLoraTrainingProfileRefusal(env),null);
    assert.doesNotThrow(()=>assertLegacyLoraTrainingProfile(env));
    const status=loraTrainingProfileStatus(env);
    assert.equal(status.legacy_actions_allowed,true);
    assert.equal(status.status,'LEGACY_TRAINING_PROFILE_SELECTED');
  }
  for(const [profile,code] of [['mimo','MIMO_LOCAL_TRAINING_REQUIRED'],['unexpected','LORA_TRAINING_PROFILE_UNSUPPORTED'],['','LORA_TRAINING_PROFILE_UNSUPPORTED']]){
    const env={MEL_LORA_TRAINING_PROFILE:profile};
    const status=loraTrainingProfileStatus(env);
    assert.equal(status.status,code);
    assert.equal(status.legacy_actions_allowed,false);
    assert.equal(status.qualification_status,'UNPROVEN');
    assert.equal(status.dispatched,false);
    assert.throws(()=>assertLegacyLoraTrainingProfile(env),{code});
    for(const key of ['adapter','checkpoint','benchmark','activated','trained','gpu_ready'])assert.equal(Object.hasOwn(status,key),false);
  }
});

test('browser consumes observed exact legacy selection only; lack of evidence cannot expose historical commands',()=>{
  const legacy={ok:true,training_profile:loraTrainingProfileStatus({})};
  const mimo={ok:true,training_profile:loraTrainingProfileStatus({MEL_LORA_TRAINING_PROFILE:'mimo'})};
  const unsupported={ok:true,training_profile:loraTrainingProfileStatus({MEL_LORA_TRAINING_PROFILE:'bad'})};
  assert.equal(loraProfileView(legacy).legacy,true);
  assert.match(loraProfileView(mimo).message,/MiMo local.*non qualifié/);
  assert.match(loraProfileView(unsupported).message,/non pris en charge/);
  for(const snapshot of [null,{}, {ok:false,training_profile:legacy.training_profile},mimo,unsupported,
    {ok:true,training_profile:{...legacy.training_profile,legacy_actions_allowed:false}},
    {ok:true,training_profile:{...mimo.training_profile,legacy_actions_allowed:true}},
    {ok:true,training_profile:{...legacy.training_profile,status:'UNKNOWN'}}]){
    assert.equal(loraProfileView(snapshot).legacy,false);
  }
  // The actual function source embedded in the page has identical behaviour.
  const browser=new Function(LORA_TRAINING_PROFILE_UI_SOURCE+';return loraProfileView;')();
  for(const snapshot of [legacy,mimo,unsupported,null])assert.deepEqual(browser(snapshot),loraProfileView(snapshot));
});
