import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createThemeCss } from '../src/via-one/design-system.js';
import { VIA_THEME_CSS } from '../src/via-one/theme.generated.js';
import { renderWorkshopLanding } from '../src/pages/workshop-landing.js';
const tokens=JSON.parse(readFileSync(new URL('../docs/via-one/design-tokens.json',import.meta.url),'utf8'));
const preview=readFileSync(new URL('../docs/via-one/preview.html',import.meta.url),'utf8');
test('one theme source drives web and desktop preview',()=>{
  assert.equal(createThemeCss(tokens),VIA_THEME_CSS);
  assert.equal(preview.match(/\/\* VIA_THEME_START \*\/([\s\S]*?)\/\* VIA_THEME_END \*\//)?.[1],VIA_THEME_CSS);
  assert.match(VIA_THEME_CSS,/prefers-color-scheme:dark/);
  assert.match(VIA_THEME_CSS,/--target:44px/);
});
test('both palettes meet text contrast targets for the specified pairs',()=>{
  const luminance=hex=>hex.slice(1).match(/../g).map(x=>parseInt(x,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
  for(const palette of Object.values(tokens.colors))for(const [a,b] of [['text','background'],['text','surface'],['muted','surface'],['muted','accentSurface'],['accent','surface'],['accent','accentSurface'],['onAccent','accent'],['success','surface'],['warning','surface'],['danger','surface']]){
    const x=luminance(palette[a]),y=luminance(palette[b]);
    assert.ok((Math.max(x,y)+.05)/(Math.min(x,y)+.05)>=4.5,a+'/'+b);
  }
});
test('invalid theme colors fail closed',()=>{
  const bad=structuredClone(tokens);bad.colors.light.background='red;}body{';
  assert.throws(()=>createThemeCss(bad),/INVALID_COLOR/);
});
test('Workshop renders shared theme without changing existing navigation or claiming engine readiness',async()=>{
  const response=renderWorkshopLanding();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const html=await response.text();
  assert.ok(html.includes(VIA_THEME_CSS));
  assert.match(html,/<h1>Mode Workshop<\/h1>/);
  assert.match(html,/href="\/">Mode normal<\/a>/);
  assert.match(html,/href="\/professor">Mode complet<\/a>/);
  assert.equal((html.match(/Moteur non connecté/g)||[]).length,4);
  assert.match(html,/10 fonctions prévues/);
  assert.doesNotMatch(html,/<form|<iframe|window\.open|<script/i);
});
