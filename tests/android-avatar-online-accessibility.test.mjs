import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src=readFileSync('android-companion/app/src/main/java/fr/veriteinterdite/mel/MainActivity.kt','utf8');

test('Compose avatar exposes current online/offline state to accessibility services',()=>{
  const start=src.indexOf('private fun MelAvatar(');
  assert.ok(start>=0, 'MelAvatar composable missing');
  const avatar=src.slice(start,start+3200);
  assert.match(avatar,/online:\s*Boolean/);
  assert.match(avatar,/\.semantics\s*\{\s*contentDescription\s*=\s*if\s*\(online\)/);
  assert.match(avatar,/Avatar MEL, connecté/);
  assert.match(avatar,/Avatar MEL, déconnecté/);
  assert.doesNotMatch(avatar,/\.semantics\s*\{\s*contentDescription\s*=\s*"Avatar MEL"\s*\}/);
});

test('voice home exposes last verified phone session without claiming MINI link readiness',()=>{
  const start=src.indexOf('private fun MiniHomePanel(');
  const end=src.indexOf('private fun ReferenceVoiceButton(',start);
  assert.ok(start>=0 && end>start);
  const home=src.slice(start,end);
  assert.match(home,/val sessionVerified = state\.session == SessionStage\.CONNECTED && state\.error\.isNullOrBlank\(\)/);
  assert.match(home,/val sessionAccent = if \(sessionVerified\) MelSuccess else MelMuted/);
  assert.match(home,/testTag\("home-phone-session-status"\)/);
  assert.match(home,/if \(sessionVerified\) "Session MEL vérifiée" else "Session MEL à vérifier"/);
  assert.doesNotMatch(home,/MINI connectée|SESSION_OK/);
});
