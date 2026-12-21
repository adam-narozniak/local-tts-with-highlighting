import {createFloatingPlayer} from '../product/floating-player-ui.mjs';
const slide=new URLSearchParams(location.search).get('slide')||'2';
document.querySelector(`[data-slide="${slide}"]`).classList.add('selected');
function player(id,elapsed,current){const p=createFloatingPlayer({root:document.getElementById(id)});p.show();p.setSpeed(1);p.setPlaybackButton({icon:'pause',disabled:false});p.setProgress({elapsedSeconds:elapsed,totalSeconds:156,currentWords:current,totalWords:442});p.setFollow({enabled:true,active:true});p.setSession({visible:false});p.setStatus('Reading','reading');return p;}
player('seek-player',72,204);player('coverage-player',24,68);player('local-player',24,68);
await document.fonts.ready;document.body.dataset.ready='true';
