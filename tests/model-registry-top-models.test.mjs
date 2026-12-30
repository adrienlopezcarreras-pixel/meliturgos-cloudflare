import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TOP_MODELS, topModelIds, preferTopModels, standardRegistry } from '../src/models/ModelRegistry.js';
import { runAugmentioStateOfPlay } from '../src/teachers/augmentio-council.js';

test('existing model preferences remain registered and free without restoring Council', async () => {
  assert.equal(TOP_MODELS.length, 2);
  for (const id of TOP_MODELS) {
    const model = standardRegistry.get(id);
    assert.ok(model, id);
    assert.equal(model.cost, 0, id + ' must stay free');
  }
  assert.deepEqual(topModelIds({ MEL_TOP_MODELS: ' a , b ' }), ['a', 'b'], 'MEL can override its own choice');
  assert.deepEqual(topModelIds({}), [...TOP_MODELS]);
  const providers = [{ id: 'weak-1', modelId: '@cf/zai-org/glm-4.7-flash' }, { id: 'p2', modelId: TOP_MODELS[1] }, { id: 'p1', modelId: TOP_MODELS[0] }];
  assert.deepEqual(preferTopModels(providers, {}, { min: 2 }).map(row => row.id), ['p1', 'p2'], 'top order, weak models dropped');
  assert.deepEqual(preferTopModels(providers.slice(0, 1), {}, { min: 2 }).map(row => row.id), ['weak-1'], 'never leave MEL with nothing');
  assert.match(fs.readFileSync('src/learning/mentor-engine.js', 'utf8'), /preferTopModels/);
  assert.deepEqual(await runAugmentioStateOfPlay(), { ok: false, code: 'COUNCIL_REMOVED', removed: true });
});
