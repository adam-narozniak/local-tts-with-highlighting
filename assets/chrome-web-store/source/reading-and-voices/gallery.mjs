import {createFloatingPlayer} from '../product/floating-player-ui.mjs';
import {VOICES} from '../product/kokoro-assets.mjs';
const slide = new URLSearchParams(location.search).get('slide') || '1';
document.querySelector(`[data-slide="${slide}"]`).classList.add('selected');
function player(root, speed=1) {
  const p=createFloatingPlayer({root});
  p.show(); p.setSpeed(speed); p.setPlaybackButton({icon:'pause',disabled:false});
  p.setProgress({elapsedSeconds:24,totalSeconds:156,currentWords:68,totalWords:442});
  p.setFollow({enabled:true,active:true});p.setSession({visible:false});p.setStatus('Reading','reading');
  return p;
}
player(document.querySelector('#hero-player'));
const [optionsHtml,optionsCss]=await Promise.all([fetch('../product/options.html').then(r=>r.text()),fetch('../product/options.css').then(r=>r.text())]);
const doc=new DOMParser().parseFromString(optionsHtml,'text/html');
const voiceSection=[...doc.querySelectorAll('section')].find(el=>el.querySelector('h2')?.textContent==='Voice');
const voices=VOICES.filter(v=>v.locale==='en-US');
document.querySelector('.voice-count').textContent=`${VOICES.length} voices.`;
function voiceDOM(rootId,name,full) {
  const root=document.querySelector(rootId).attachShadow({mode:'open'});
  const style=document.createElement('style');style.textContent=optionsCss+' :host{display:block;color:#111827;font-family:Arial,Helvetica,sans-serif}.card{margin:0;box-shadow:none;padding:26px;gap:22px;border-radius:20px}.grid{grid-template-columns:1fr}h2{font-size:23px}label,.voice-field{font-size:17px}.voice-card{min-height:84px}.voice-card strong{font-size:24px}.voice-card span{font-size:15px}select{height:48px}';
  const card=voiceSection.cloneNode(true);
  const i=voices.findIndex(v=>v.name===name);
  card.querySelector('#voiceCurrentName').textContent=name;
  card.querySelector('#voiceCurrentMeta').textContent=`${i+1} of ${voices.length}`;
  card.querySelector('#language').innerHTML='<option>English (United States)</option>';
  root.append(style,full?card:card.querySelector('.voice-carousel'));
}
voiceDOM('#voice-card-stage','Heart',true);voiceDOM('#voice-example-1','Bella',false);voiceDOM('#voice-example-2','Michael',false);
await document.fonts.ready;
document.body.dataset.ready='true';
