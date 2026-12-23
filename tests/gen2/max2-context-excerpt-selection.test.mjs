import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectMax2RelevantExcerpts } from '../../src/evolution/max2-context-decomposition.js';

test('selects highest priority excerpts that fit the budget', () => {
  const excerpts = [
    { path: 'src/a.js', priority: 1, promptTokens: 100, promptBytes: 500, content: 'a' },
    { path: 'src/b.js', priority: 3, promptTokens: 50, promptBytes: 200, content: 'b' },
    { path: 'src/c.js', priority: 2, promptTokens: 80, promptBytes: 300, content: 'c' },
  ];
  const limits = { contextTokens: 200, promptTokens: 0, outputTokens: 20, overheadTokens: 10, promptBytes: 0, transportLimitBytes: 1000 };
  const result = selectMax2RelevantExcerpts(excerpts, limits);
  assert.equal(result.kind, 'SELECTED');
  assert.deepEqual(result.selected.map(s => s.path), ['src/b.js', 'src/c.js']);
  assert.equal(result.totalTokens, 130);
});

test('returns WAIT when no excerpt fits', () => {
  const excerpts = [{ path: 'src/big.js', priority: 1, promptTokens: 1000, promptBytes: 5000, content: 'big' }];
  const limits = { contextTokens: 100, promptTokens: 0, outputTokens: 20, overheadTokens: 10, promptBytes: 0, transportLimitBytes: 100 };
  const result = selectMax2RelevantExcerpts(excerpts, limits);
  assert.equal(result.kind, 'WAIT');
  assert.equal(result.code, 'MAX2_NO_EXCERPT_FITS');
});

test('rejects invalid measurements', () => {
  const result = selectMax2RelevantExcerpts([{ path: 'bad' }], {});
  assert.equal(result.kind, 'WAIT');
  assert.equal(result.code, 'MAX2_EXCERPT_MEASUREMENTS_INVALID');
});
