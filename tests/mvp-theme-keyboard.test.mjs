import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { onRequestGet } from '../src/pages/mvp-interface-v3.js';
import { NORMAL_RUNTIME_SOURCE } from '../src/pages/mvp-runtime.js';

// Exercise the real normal runtime against a focus-event fixture, without
// network, media APIs, storage credentials or browser layout assumptions.
async function mount() {
  const html = await (await onRequestGet()).text();
  const storage = new Map(), elements = new Map();
  const target = () => {
    const listeners = new Map();
    return {
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      emit(type, e) { for (const f of listeners.get(type) || []) f(e); },
    };
  };
  const doc = { ...target(), documentElement: { dataset: {} },
    getElementById: id => elements.get(id) || null,
    querySelectorAll: selector => selector === '[data-mel-theme-choice]' ? choices : [] };
  function element(id, inside = false) {
    const attributes = new Map(), classes = new Set();
    return { ...target(), id, value: '', dataset: {}, style: {setProperty() {}},
      classList: { contains: k => classes.has(k), remove: k => classes.delete(k),
        toggle: (k, on) => on ? classes.add(k) : classes.delete(k) },
      closest: selector => inside && selector === '.theme-switch' ? {} : null,
      getAttribute: name => attributes.get(name) ?? null,
      setAttribute: (name, value) => attributes.set(name, String(value)),
      focus() { doc.activeElement = this; doc.emit('focusin', {target: this}); },
      click() { this.focus(); this.emit('click', {target: this}); doc.emit('click', {target: this}); },
    };
  }
  for (const [, id] of html.matchAll(/\bid="([^"]+)"/g))
    elements.set(id, element(id, id === 'themeTrigger'));
  const choices = [...html.matchAll(/data-mel-theme-choice="([^"]+)" data-mel-avatar="([^"]+)"/g)]
    .map(([,melThemeChoice,melAvatar]) => ({...element('',true), dataset:{melThemeChoice,melAvatar}}));
  assert.equal(choices.length, 8);
  const localStorage = {getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v)};
  const runtime = {...target(), document:doc, navigator:{}, localStorage, sessionStorage:localStorage,
    crypto, CustomEvent, dispatchEvent() {}, matchMedia: () => ({matches:true})};
  runtime.window = runtime;
  vm.runInNewContext(NORMAL_RUNTIME_SOURCE, runtime, {timeout: 2000});
  const trigger = elements.get('themeTrigger'), panel = elements.get('themePanelV3');
  const expectOpen = value => {
    assert.equal(trigger.getAttribute('aria-expanded'), String(value));
    assert.equal(panel.classList.contains('open'), value);
  };
  trigger.click();
  expectOpen(true);
  return {doc, choices, trigger, elements, expectOpen};
}

for (const destination of ['melAvatar','promptInput','previousMessage','full']) {
  test('theme popup closes without redirecting focus to the trigger when moving to '+destination, async () => {
    const {doc,choices,elements,expectOpen} = await mount();
    for (const choice of choices) { choice.focus(); expectOpen(true); }
    const next = elements.get(destination);
    next.focus();
    expectOpen(false);
    assert.equal(doc.activeElement, next);
  });
}

test('backward focus stays inside the switch and Escape returns to its trigger', async () => {
  const {doc,choices,trigger,expectOpen} = await mount();
  choices[0].focus(); trigger.focus(); expectOpen(true);
  choices[0].focus();
  let handled = false;
  doc.emit('keydown',{target:choices[0],key:'Escape',preventDefault(){handled=true;}});
  assert.equal(handled, true);
  expectOpen(false);
  assert.equal(doc.activeElement,trigger);
});

test('theme selection still updates the active choice and returns to the trigger', async () => {
  const {doc,choices,trigger,expectOpen} = await mount();
  choices[1].click();
  expectOpen(false);
  assert.equal(doc.activeElement,trigger);
  assert.equal(doc.documentElement.dataset.theme,choices[1].dataset.melThemeChoice);
  assert.deepEqual(choices.filter(x=>x.getAttribute('aria-pressed')==='true'), [choices[1]]);
});
