import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const tts=await readFile(new URL('../android-companion/app/src/main/java/fr/veriteinterdite/mel/MelVoicePlayer.kt',import.meta.url),'utf8');
const vm=await readFile(new URL('../android-companion/app/src/main/java/fr/veriteinterdite/mel/MelViewModel.kt',import.meta.url),'utf8');

test('voice answers honor same persisted manual FR/ES/PT language as Android recognition',()=>{
 assert.match(vm,/getSharedPreferences\("mel_voice", Context\.MODE_PRIVATE\)/);
 assert.match(vm,/getString\("recognition_language", "fr-FR"\)/);
 for(const lang of ['es-ES','pt-PT','pt-BR'])
  assert.ok(vm.includes('"'+lang+'" -> "'+lang+'"'),lang+' selection not routed');
 assert.match(vm,/MelVoicePlayer\.playSystemVoice\(appContext, answer, spokenLanguage, replyGeneration\)/);
 assert.match(vm,/else -> "fr-FR" \/\/ AUTO cannot assert a detected response language/);
});
test('TTS selects exact language before playback and fails closed without installed language',()=>{
 const system=tts.slice(tts.indexOf('fun playSystemVoice('),tts.indexOf('private fun speakSystemFrenchChunk('));
 for(const lang of ['fr-FR','es-ES','pt-PT','pt-BR'])assert.ok(system.includes('"'+lang+'"'));
 assert.match(system,/selectSystemVoice\(tts, main, Locale\.forLanguageTag\(tag\), myGeneration\)/);
 assert.match(system,/tts\.isLanguageAvailable\(locale\)/);
 assert.match(system,/tts\.setLanguage\(locale\)/);
 assert.match(system,/TextToSpeech\.LANG_MISSING_DATA/);
 assert.match(system,/TextToSpeech\.LANG_NOT_SUPPORTED/);
 assert.match(system,/if \(!it\.isNetworkConnectionRequired\) score \+= 10_000/);
 assert.match(system,/playbackGeneration != generation\) throw MelPlaybackInterruptedException/);
});
test('original French voice entrypoint remains backward compatible',()=>{
 assert.match(tts,/fun playSystemFrench\(context: Context, text: String\): Long =\s*playSystemVoice\(context, text, "fr-FR"\)/);
});

test('an interrupted system utterance cannot clear a newer generation using the same engine',()=>{
 const system=tts.slice(tts.indexOf('fun playSystemVoice('),tts.indexOf('private fun selectSystemVoice('));
 assert.match(system,/if \(playbackGeneration == myGeneration && activeTts === tts\) activeTts = null/);
});
test('delayed main-thread speech callbacks check ownership before replacing listeners or speaking',()=>{
 const chunk=tts.slice(tts.indexOf('private fun speakSystemFrenchChunk('),tts.indexOf('private fun cancelSystemVoiceGeneration('));
 assert.match(chunk,/synchronized\(lock\)\s*\{\s*if \(playbackGeneration != generation \|\| activeTts !== tts\) throw MelPlaybackInterruptedException\(\)\s*tts\.setOnUtteranceProgressListener/);
 assert.match(chunk,/tts\.speak\(text, TextToSpeech\.QUEUE_FLUSH, params, utteranceId\)/);
});
test('TTS start, selection and playback timeouts cancel only the owning generation',()=>{
 assert.match(tts,/if \(!ready\.await\(5L, TimeUnit\.SECONDS\)\) \{\s*cancelSystemVoiceGeneration\(tts, generation\)/);
 assert.match(tts,/if \(!ready\.await\(4, TimeUnit\.SECONDS\)\) \{\s*cancelSystemVoiceGeneration\(tts, generation\)/);
 assert.match(tts,/if \(!completed\) \{\s*cancelSystemVoiceGeneration\(tts, generation\)\s*throw IllegalStateException\("ANDROID_TTS_TIMEOUT"\)/);
 assert.match(tts,/private fun cancelSystemVoiceGeneration[\s\S]*?synchronized\(lock\)\s*\{\s*if \(playbackGeneration == generation && activeTts === tts\) \{\s*playbackGeneration \+= 1L\s*stopLocked\(\)/);
});

test('STOP during lazy Android TTS initialization cancels playback before registration',()=>{
 const system=tts.slice(tts.indexOf('fun playSystemVoice('),tts.indexOf('private fun selectSystemVoice('));
 const reserve=system.indexOf('val myGeneration = synchronized(lock)');
 const init=system.indexOf('ensureSystemFrench(context.applicationContext)');
 const register=system.indexOf('activeTts = tts');
 assert.ok(reserve>=0 && reserve<init && init<register);
 assert.match(system.slice(reserve,init),/playbackGeneration \+= 1L/);
 assert.match(system.slice(init,register),/synchronized\(lock\)\s*\{\s*if \(playbackGeneration != myGeneration\) throw MelPlaybackInterruptedException\(\)/);
});
test('failed initialization after STOP is an interruption, not a request for cloud TTS fallback',()=>{
 const system=tts.slice(tts.indexOf('fun playSystemVoice('),tts.indexOf('private fun selectSystemVoice('));
 assert.match(system,/val tts = try \{\s*ensureSystemFrench\(context\.applicationContext\)\s*\} catch \(error: Throwable\) \{\s*if \(playbackGeneration != myGeneration\) throw MelPlaybackInterruptedException\(\)\s*throw error/);
});


test('a stopped reply cannot start a late network PCM or MP3 fallback',()=>{
 const speak=vm.slice(vm.indexOf('private fun speakAnswer('),vm.indexOf('fun sendFile(',vm.indexOf('private fun speakAnswer(')));
 assert.match(speak,/val replyGeneration = MelVoicePlayer\.beginVoiceReply\(\)/);
 for(const format of ['pcm','mp3']) {
  const fetch=speak.indexOf('format = "'+format+'"');
  assert.ok(fetch>=0);
  assert.match(speak.slice(fetch),/if \(!MelVoicePlayer\.withVoiceReply\(replyGeneration\)/);
 }
 assert.match(speak,/playPcm48kMono\(pcm, replyGeneration\)/);
 assert.match(speak,/playMp3\(appContext, audio, replyGeneration\)/);
 assert.match(speak,/if \(!MelVoicePlayer\.stopForFallback\(replyGeneration\)\) return/);
 assert.doesNotMatch(speak,/MelVoicePlayer\.stop\(\)/);
 const pcm=tts.slice(tts.indexOf('fun playPcm48kMono('),tts.indexOf('private fun isLikelyMp3('));
 const mp3=tts.slice(tts.indexOf('fun playMp3('),tts.indexOf('fun playSystemFrench('));
 for(const section of [pcm,mp3]) {
  const reserve=section.indexOf('val myGeneration = synchronized(lock)');
  const guard=section.indexOf('requireVoiceReplyLocked(replyGeneration)',reserve);
  const play=section.search(/(?:track\.play|player\.start)\(\)/);
  assert.ok(reserve>=0 && guard>reserve && play>guard);
 }
 assert.match(tts,/fun stop\(\) \{\s*synchronized\(lock\) \{\s*voiceReplyGeneration \+= 1L/);
});
