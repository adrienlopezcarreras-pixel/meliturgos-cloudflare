import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
const probe = await readFile(new URL('./windows/companion-global-mutex.ps1', import.meta.url), 'utf8');
const mainStart = source.indexOf('static void Main(string[] args)');
const main = source.slice(mainStart);

test('desktop Companion uses one global mutex shared by Windows sessions', () => {
  assert.match(source, /@"Global\\MEL\.Companion\.Desktop\.v2"/);
  assert.match(main, /new Mutex\(true,\s*MelApp\.ExecutionContext\.DesktopMutexName,\s*out created\)/);
  assert.doesNotMatch(main, /new Mutex\(true,\s*"(?:Local\\)?MEL\.Companion\.Desktop\.v2"/);
});

test('second Companion instance exits before starting UI, engine or supervisor', () => {
  const duplicate = main.indexOf('if (!created)');
  const duplicateReturn = main.indexOf('return;', duplicate);
  const enableUi = main.indexOf('Application.EnableVisualStyles()', duplicate);
  const loadConfig = main.indexOf('MelApp.LoadConfig()', duplicate);
  assert.ok(duplicate >= 0 && duplicateReturn > duplicate);
  assert.ok(enableUi > duplicateReturn);
  assert.ok(loadConfig > duplicateReturn);
  assert.match(main.slice(duplicate, duplicateReturn), /MessageBox\.Show/);
  assert.match(main.slice(duplicate, duplicateReturn), /--background/);
});

test('global mutex is released when the owning desktop instance exits', () => {
  const acquire = main.indexOf('new Mutex(true,');
  const release = main.indexOf('mutex.ReleaseMutex()', acquire);
  const finallyBlock = main.lastIndexOf('finally', release);
  assert.ok(acquire >= 0 && release > acquire && finallyBlock > acquire);
});

test('self-test mode remains independent and does not contend for the desktop mutex', () => {
  const selfTest = main.indexOf('if (selfTest)');
  const acquire = main.indexOf('new Mutex(true,');
  assert.ok(selfTest >= 0 && acquire > selfTest);
  assert.ok(main.indexOf('return;', selfTest) < acquire);
});

test('mutex probe explicitly acquires ownership in owner and contender processes', () => {
  const owner = probe.slice(probe.indexOf('args[0] == "owner"'), probe.indexOf('args[0] == "recover"'));
  const contender = probe.slice(probe.indexOf('try { owns = mutex.WaitOne(0); }', probe.indexOf('args[0] == "recover"') + 1));
  assert.match(owner, /mutex\.WaitOne\(0\)/);
  assert.match(owner, /owns \? "OWNER" : "BLOCKED"/);
  assert.match(probe, /owns \? "UNEXPECTED_OWNER" : "BLOCKED"/);
  assert.match(probe, /new Mutex\(false,/);
});

test('abandoned global mutex recovery explicitly waits and handles abandonment', () => {
  const recover = probe.slice(probe.indexOf('args[0] == "recover"'), probe.indexOf('Console.WriteLine(created ? "UNEXPECTED_OWNER"'));
  assert.match(recover, /mutex\.WaitOne\(0\)/);
  assert.match(recover, /catch \(AbandonedMutexException\)/);
  assert.match(recover, /mutex\.ReleaseMutex\(\)/);
  assert.match(probe, /Stop-Process -Id \$owner\.Id -Force/);
  assert.match(probe, /GLOBAL_MUTEX_ABANDONED_OWNER_RECOVERY_OK/);
});
