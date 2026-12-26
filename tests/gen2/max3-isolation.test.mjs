import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertWritableRef, assertPathInScope, missionWorktreePath } from '../../src/max3/isolation.js';

const id = 'MEL-AUDIT-03';
test('only the mission result ref is writable; protected branches refused', () => {
  assert.equal(assertWritableRef(`refs/max3/${id}`, id), `refs/max3/${id}`);
  for (const r of ['refs/heads/main', 'main', 'release/mel-2026', 'candidate/mel-clean-autonomy', 'refs/max3/OTHER-MISSION'])
    assert.throws(() => assertWritableRef(r, id), /MAX3_ISOLATION/);
});
test('paths must be exactly in the authorized scope and never traverse', () => {
  const scope = ['src/diagnostics/domain-audit.js'];
  assert.equal(assertPathInScope(scope[0], scope), scope[0]);
  for (const p of ['../x', '/etc/passwd', 'C:\\x', 'src//a', 'src/diagnostics/other.js'])
    assert.throws(() => assertPathInScope(p, scope), /MAX3_ISOLATION_PATH/);
});
test('worktrees are per mission and mission ids cannot traverse', () => {
  assert.equal(missionWorktreePath('C:/MEL/wt/', id), `C:/MEL/wt/${id}`);
  assert.throws(() => missionWorktreePath('C:/MEL/wt', '../evil'), /MISSION_ID/);
});
