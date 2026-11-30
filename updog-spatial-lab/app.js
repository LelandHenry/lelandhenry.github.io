import { SpatialAudioEngine, generateDemoTracks, resampleForSeparation } from './audio-engine.js';
import { SpatialScene } from './spatial-scene.js';

const $ = id => document.getElementById(id);
const icons = {
  upload:'<path d="M12 16V3m-4 4 4-4 4 4M4 15v5h16v-5"/>',
  download:'<path d="M12 3v13m-4-4 4 4 4-4M4 16v5h16v-5"/>',
  headphones:'<path d="M4 14v-3a8 8 0 0 1 16 0v3M4 13H2v8h5v-8Zm16 0h2v8h-5v-8Z"/>',
  sparkles:'<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3ZM20 2v4m-2-2h4"/>',
  refresh:'<path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5"/>',
  expand:'<path d="M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5"/>',
  wave:'<path d="M3 10v4m4-8v12m5-16v20m5-17v14m4-10v6"/>',
  drums:'<ellipse cx="12" cy="9" rx="8" ry="4"/><path d="M4 9v8c0 5 16 5 16 0V9M4 9l4 11 4-7 4 7 4-11M5 2l14 5M18 2 6 7"/>',
  bass:'<path d="M15 4v11a4 4 0 1 1-3-4V5l8-2v5l-5 1"/>',
  keys:'<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M9 5v15m6-15v15M7 5v8m6-8v8m6-8v8"/>',
  guitar:'<path d="m14 8 6-6 2 2-6 6m-2-2c-3-3-3 1-5 1-2 0-4-1-6 2-2 4 3 9 7 7 3-1 2-4 2-5 0-2 5-2 2-5ZM8 12l3 3"/>',
  atmosphere:'<path d="M3 9c3-7 6 7 9 0s6 7 9 0M3 15c3-7 6 7 9 0s6 7 9 0"/>',
  mic:'<rect x="8" y="2" width="8" height="13" rx="4"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/>',
  volume:'<path d="m11 4-6 5H2v6h3l6 5V4Zm4 4a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',
  restart:'<path d="M5 4v16M20 5l-12 7 12 7V5Z"/>',
  play:'<path d="m7 4 13 8-13 8V4Z" fill="currentColor" stroke="none"/>',
  pause:'<path d="M6 4h4v16H6zm8 0h4v16h-4z" fill="currentColor" stroke="none"/>',
  repeat:'<path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',
  lock:'<rect x="5" y="10" width="14" height="12" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4m-4 5v3"/>',
};
function svg(name){return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||icons.wave}</svg>`;}
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=svg(el.dataset.icon));
const COLORS=['#ff9c85','#f2cd74','#c2a1ff','#89dee4','#8db9ff','#d3ff85'];
const POSITIONS=[{x:0,y:0,z:-2.7},{x:-2.5,y:-.3,z:-1.1},{x:2.6,y:.5,z:-.8},{x:-2.7,y:.4,z:1.7},{x:2.3,y:1.4,z:2.1},{x:0,y:.5,z:-1.5}];
const engine=new SpatialAudioEngine();
const state={tracks:[],selected:null,title:'After Hours',kind:'demo',spatial:true,loop:true,sourceBuffer:null,sourceTitle:'After Hours',worker:null,busy:false,exporting:false,loadToken:0,activePreset:'surround',yaw:0,clipStart:0,progressStarted:0};
let wavePeaks=new Float32Array(180),toastTimer,progressTimer,lastPlaying=null,lastWaveTime=-1;
const scene=new SpatialScene($('scene'),{
  onSelect:selectTrack,
  onMove(id,position){const t=state.tracks.find(t=>t.id===id);if(!t)return;t.position={...position};engine.setPosition(id,position);selectTrack(id);clearPreset();updatePositionLabels();},
});

// Decorative motion is independent of audio transport and actual progress.
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let motionPreference = true, motionEnabled = true, smoothedMusicLevel = 0, lastMusicFrame = 0;
try { motionPreference = localStorage.getItem('updog-ui-motion') !== 'off'; } catch { /* Storage may be unavailable. */ }
function updateMotionPreference() {
  motionEnabled = motionPreference && !reducedMotion.matches;
  document.body.dataset.motion = motionEnabled ? 'on' : 'off';
  scene.setMotionEnabled(motionEnabled);
  const button = $('motion-toggle');
  button.setAttribute('aria-pressed', String(motionEnabled));
  button.disabled = reducedMotion.matches;
  button.querySelector('.motion-label').textContent = reducedMotion.matches ? 'Motion reduced' : motionEnabled ? 'Motion on' : 'Motion off';
  button.title = reducedMotion.matches ? 'Your device has reduced motion enabled' : 'Turn decorative breathing motion on or off';
  if (!motionEnabled) document.body.style.setProperty('--music-level', '0');
}
$('motion-toggle').addEventListener('click', () => {
  motionPreference = !motionPreference;
  try { localStorage.setItem('updog-ui-motion', motionPreference ? 'on' : 'off'); } catch { /* Optional preference only. */ }
  updateMotionPreference();
});
reducedMotion.addEventListener('change', updateMotionPreference);
document.addEventListener('visibilitychange', () => { document.body.dataset.visibility = document.hidden ? 'hidden' : 'visible'; });
document.body.dataset.visibility = document.hidden ? 'hidden' : 'visible';
updateMotionPreference();
function playMarkup(playing) {
  return `<span class="play-core" aria-hidden="true">${svg(playing ? 'pause' : 'play')}</span><span class="button-hover-label" aria-hidden="true">${playing ? 'Pause' : 'Play'}</span>`;
}
function setLoaderWord(word) {
  const el = $('loader-word');
  if (el.dataset.word === word) return;
  el.dataset.word = word;
  el.replaceChildren(...Array.from(word, (letter, index) => {
    const span = document.createElement('span');
    span.className = 'loader-letter'; span.textContent = letter;
    span.style.setProperty('--letter-index', index);
    return span;
  }));
}
setLoaderWord('Preparing');

function time(seconds){const v=Math.max(0,Math.floor(seconds||0));return `${Math.floor(v/60)}:${String(v%60).padStart(2,'0')}`;}
function esc(text){return String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function trackIcon(name){const n=name.toLowerCase();return /drum|perc/.test(n)?'drums':/bass/.test(n)?'bass':/piano|key/.test(n)?'keys':/guitar/.test(n)?'guitar':/vocal/.test(n)?'mic':/atmos|other|pad/.test(n)?'atmosphere':'wave';}
function toast(message,error=false){clearTimeout(toastTimer);const el=$('toast');el.textContent=message;el.classList.toggle('error',error);el.hidden=false;toastTimer=setTimeout(()=>el.hidden=true,error?11000:5500);}
function report(error){console.error(error);toast(error?.message||String(error),true);$('status-text').textContent='Something needs your attention';}
function setStatus(text){$('status-text').textContent=text;}
function selected(){return state.tracks.find(t=>t.id===state.selected);}
function fillRange(el){const value=Number(el.value),min=Number(el.min||0),max=Number(el.max||100);el.style.setProperty('--fill',`${100*(value-min)/(max-min)}%`);}
document.querySelectorAll('input[type=range]').forEach(fillRange);
function clearPreset(){state.activePreset=null;document.querySelectorAll('[data-preset]').forEach(el=>el.classList.remove('active'));}

function miniPeaks(buffer){const data=buffer.getChannelData(0);const peaks=[];for(let j=0;j<10;j++){let peak=0;const start=Math.floor(j*data.length/10),end=Math.floor((j+1)*data.length/10),stride=Math.max(1,Math.floor((end-start)/160));for(let i=start;i<end;i+=stride)peak=Math.max(peak,Math.abs(data[i]));peaks.push(peak);}const mx=Math.max(.001,...peaks);return peaks.map(v=>Math.round(3+14*v/mx));}

function renderTracks(){
  $('stem-list').innerHTML=state.tracks.map(t=>`<div class="stem-row ${t.id===state.selected?'selected':''} ${t.muted?'muted':''}" data-id="${esc(t.id)}" style="--stem-color:${t.color}"><span class="stem-symbol" aria-hidden="true">${svg(trackIcon(t.name))}</span><button class="stem-select" data-select="${esc(t.id)}" aria-label="Select ${esc(t.name)}" aria-pressed="${t.id===state.selected}"><strong>${esc(t.name)}</strong><small>${state.kind==='demo'?'Original synth track':state.kind==='ai'?'Estimated AI stem':state.kind==='song'?'Unseparated stereo mix':'Imported stem'}</small></button><span class="stem-mini-wave" aria-hidden="true">${t.mini.map(h=>`<i style="height:${h}px"></i>`).join('')}</span><button class="stem-action ${t.muted?'active':''}" data-mute="${esc(t.id)}" aria-label="Mute ${esc(t.name)}" aria-pressed="${t.muted}">M</button><button class="stem-action ${t.solo?'active':''}" data-solo="${esc(t.id)}" aria-label="Solo ${esc(t.name)}" aria-pressed="${t.solo}">S</button></div>`).join('');
  $('source-count').textContent=state.tracks.length;
  scene.setSources(state.tracks);
  scene.setSelected(state.selected);
  updateInspector();
}

function selectTrack(id){
  if(!state.tracks.some(t=>t.id===id))return;
  state.selected=id;
  document.querySelectorAll('.stem-row').forEach(el=>{el.classList.toggle('selected',el.dataset.id===id);el.querySelector('.stem-select').setAttribute('aria-pressed',el.dataset.id===id);});
  scene.setSelected(id);updateInspector();
}
function updatePositionLabels(){
  const t=selected();if(!t)return;
  for(const axis of ['x','y','z']){const el=$(`position-${axis}`);el.value=t.position[axis];$(`value-${axis}`).textContent=`${t.position[axis]>0?'+':''}${t.position[axis].toFixed(1)} m`;fillRange(el);}
}
function updateInspector(){
  const t=selected();if(!t)return;
  document.documentElement.style.setProperty('--selected',t.color);
  $('selected-name').textContent=t.name;$('selected-icon').innerHTML=svg(trackIcon(t.name));
  $('mute-button').classList.toggle('active',t.muted);$('mute-button').setAttribute('aria-pressed',t.muted);
  $('solo-button').classList.toggle('active',t.solo);$('solo-button').setAttribute('aria-pressed',t.solo);
  const db=20*Math.log10(Math.max(.0001,t.gain));$('source-level').value=db;$('value-level').textContent=`${db>0?'+':''}${db.toFixed(1)} dB`;fillRange($('source-level'));updatePositionLabels();
}
function toggleMute(id){const t=state.tracks.find(t=>t.id===id);if(!t)return;t.muted=!t.muted;engine.setMute(id,t.muted);renderTracks();}
function toggleSolo(id){const t=state.tracks.find(t=>t.id===id);if(!t)return;t.solo=!t.solo;engine.setSolo(id,t.solo);renderTracks();}
$('stem-list').addEventListener('click',e=>{const mute=e.target.closest('[data-mute]'),solo=e.target.closest('[data-solo]'),row=e.target.closest('[data-id]');if(mute)toggleMute(mute.dataset.mute);else if(solo)toggleSolo(solo.dataset.solo);else if(row)selectTrack(row.dataset.id);});
$('mute-button').addEventListener('click',()=>toggleMute(state.selected));
$('solo-button').addEventListener('click',()=>toggleSolo(state.selected));
for(const axis of ['x','y','z'])$('position-'+axis).addEventListener('input',e=>{const t=selected();if(!t)return;t.position[axis]=Number(e.target.value);engine.setPosition(t.id,t.position);scene.setSources(state.tracks);updatePositionLabels();clearPreset();});
$('source-level').addEventListener('input',e=>{const t=selected();if(!t)return;const db=Number(e.target.value);t.gain=Math.pow(10,db/20);engine.setTrackGain(t.id,t.gain);$('value-level').textContent=`${db>0?'+':''}${db.toFixed(1)} dB`;fillRange(e.target);});
function setYaw(degrees){state.yaw=degrees;engine.setListenerYaw(degrees);scene.setListenerYaw(degrees);$('listener-yaw').value=degrees;$('value-yaw').textContent=`${degrees}°`;fillRange($('listener-yaw'));}
$('listener-yaw').addEventListener('input',e=>setYaw(Number(e.target.value)));
$('face-front').addEventListener('click',()=>setYaw(0));

function applyPreset(name){state.tracks.forEach((t,index)=>{const n=state.tracks.length;let position;if(name==='stage')position={x:n===1?0:-3+6*index/(n-1),y:0,z:-2.6-(index%2)*.5};else if(name==='overhead'){const a=index/n*Math.PI*2;position={x:2.5*Math.sin(a),y:1.8+(index%2)*.6,z:2.5*Math.cos(a)};}else if(n<=6)position={...POSITIONS[index]};else {const a=index/n*Math.PI*2;position={x:3*Math.sin(a),y:index%3*.4,z:-3*Math.cos(a)};}t.position=position;engine.setPosition(t.id,position);});state.activePreset=name;document.querySelectorAll('[data-preset]').forEach(el=>el.classList.toggle('active',el.dataset.preset===name));scene.setSources(state.tracks);updateInspector();}
document.querySelectorAll('[data-preset]').forEach(el=>el.addEventListener('click',()=>applyPreset(el.dataset.preset)));
function setView(view){scene.setView(view);$('view-3d').classList.toggle('active',view==='perspective');$('view-top').classList.toggle('active',view==='top');$('view-3d').setAttribute('aria-pressed',view==='perspective');$('view-top').setAttribute('aria-pressed',view==='top');}
$('view-3d').addEventListener('click',()=>setView('perspective'));$('view-top').addEventListener('click',()=>setView('top'));$('reset-camera').addEventListener('click',()=>{scene.resetCamera();setView('perspective');});
$('spatial-toggle').addEventListener('click',()=>{state.spatial=!state.spatial;engine.setSpatialEnabled(state.spatial);$('spatial-toggle').classList.toggle('on',state.spatial);$('spatial-toggle').setAttribute('aria-checked',state.spatial);$('render-mode').textContent=state.spatial?'BINAURAL':'STEREO';document.querySelectorAll('.bypass>span').forEach((s,i)=>s.classList.toggle('active',state.spatial?i===1:i===0));toast(state.spatial?'Spatial mode: each source has its own 3D position.':'Stereo mode: original channels, with your source levels and mute/solo settings.');});

function updateSessionUI(detail,notice){
  $('session-name').textContent=state.title;$('session-detail').textContent=detail;$('source-notice').textContent=notice;
  $('session-badge').textContent=({demo:'DEMO',song:'MIX',stems:'STEMS',ai:'AI'})[state.kind];
  const title=$('playing-title');title.textContent=state.title.toUpperCase();const suffix=document.createElement('span');suffix.textContent=state.kind==='demo'?' · ORIGINAL DEMO':state.kind==='ai'?' · AI STEMS':state.kind==='stems'?' · IMPORTED STEMS':' · FULL MIX';title.append(suffix);
  $('total-time').textContent=time(engine.duration);$('seek').max=engine.duration;$('seek').value=0;
  $('separate-button').disabled=!state.sourceBuffer||state.busy;$('export-button').disabled=state.tracks.length===0||state.exporting;
  $('separate-button').title=state.kind==='demo'?'Try real AI separation on the demo mix':'Separate the loaded song into six estimated instrument groups';
}
async function installTracks(tracks,{title,kind,detail,notice,sourceBuffer=state.sourceBuffer,sourceTitle=state.sourceTitle}){
  const prepared=tracks.map((t,i)=>({...t,id:t.id||`track-${i}`,name:t.name||`Source ${i+1}`,color:t.color||COLORS[i%COLORS.length],position:t.position||{...POSITIONS[i%POSITIONS.length]},gain:t.gain??1,muted:false,solo:false,mini:miniPeaks(t.buffer)}));
  await engine.loadTracks(prepared);state.tracks=prepared;state.title=title;state.kind=kind;state.sourceBuffer=sourceBuffer;state.sourceTitle=sourceTitle;state.selected=prepared.at(-1).id;state.clipStart=0;
  renderTracks();applyPreset('surround');updateSessionUI(detail,notice);buildWaveform();lastPlaying=null;setStatus('Ready to explore');
}
async function loadDemo(){
  if(state.busy)return;
  const token=++state.loadToken;$('scene-loading').hidden=false;
  try{
    const AudioOffline=globalThis.OfflineAudioContext||globalThis.webkitOfflineAudioContext;if(!AudioOffline)throw new Error('Use a current browser with Web Audio to run this demo.');
    const context=new AudioOffline(2,1,44100);const tracks=await generateDemoTracks(context);if(token!==state.loadToken)return;
    const mix=context.createBuffer(2,tracks[0].buffer.length,tracks[0].buffer.sampleRate);let peak=0;
    for(let c=0;c<2;c++){const out=mix.getChannelData(c);for(const t of tracks){const data=t.buffer.getChannelData(Math.min(c,t.buffer.numberOfChannels-1));for(let i=0;i<out.length;i++)out[i]+=data[i];}for(let i=0;i<out.length;i++)peak=Math.max(peak,Math.abs(out[i]));}
    if(peak>.98)for(let c=0;c<2;c++){const data=mix.getChannelData(c);for(let i=0;i<data.length;i++)data[i]*=.98/peak;}
    await installTracks(tracks,{title:'After Hours',kind:'demo',detail:'Original synth demo · 6 stems',notice:'Six original synth tracks. AI separation is optional.',sourceBuffer:mix,sourceTitle:'After Hours'});
  }catch(error){report(error);}finally{$('scene-loading').hidden=true;}
}

function validateFile(file){if(!file)throw new Error('Choose an audio file.');if(file.size>100*1024*1024)throw new Error('This demo accepts files up to 100 MB. Try a shorter or compressed audio file.');if(file.size===0)throw new Error('That file is empty. Choose another audio file.');}
function stemName(filename){return filename.replace(/\.[^.]+$/,'').replace(/[_-]/g,' ').trim()||'Untitled';}
async function loadSong(file){
  if(state.busy)return;const token=++state.loadToken;
  try{validateFile(file);setStatus('Decoding your song…');$('upload-button').disabled=true;const buffer=await engine.decodeFile(file);if(token!==state.loadToken)return;if(buffer.duration>1200)throw new Error('Use a song under 20 minutes for this demo.');
    const title=stemName(file.name);await installTracks([{id:'full-mix',name:'Full mix',buffer}],{title,kind:'song',detail:`${time(buffer.duration)} · ${buffer.numberOfChannels===1?'Mono':'Stereo'} · ready to separate`,notice:'This is the full song. Use Separate instruments for individual AI stems.',sourceBuffer:buffer,sourceTitle:title});state.tracks[0].position={x:0,y:0,z:-1.5};engine.setPosition('full-mix',state.tracks[0].position);scene.setSources(state.tracks);updateInspector();toast('Song loaded. Play it now, or separate its instruments.');
  }catch(error){report(error);}finally{$('upload-button').disabled=false;$('song-input').value='';}
}
async function loadStems(files){
  if(state.busy||!files.length)return;const token=++state.loadToken;
  try{if(files.length>12)throw new Error('Import up to 12 aligned stem files at a time.');if(files.reduce((n,f)=>n+f.size,0)>250*1024*1024)throw new Error('Keep imported stems under 250 MB combined for this demo.');files.forEach(validateFile);setStatus(`Decoding ${files.length} stems…`);$('import-button').disabled=true;const tracks=[];
    for(const [i,file] of files.entries()){const buffer=await engine.decodeFile(file);if(token!==state.loadToken)return;if(buffer.duration>600)throw new Error('Use stems under 10 minutes for this demo.');tracks.push({id:`import-${i}`,name:stemName(file.name),buffer});}
    await installTracks(tracks,{title:'Your stem session',kind:'stems',detail:`${tracks.length} imported sources · aligned at 0:00`,notice:'All stems start at 0:00. Export aligned stems from your DAW.',sourceBuffer:null,sourceTitle:''});toast(`${tracks.length} stems loaded. Each one is now a movable sound source.`);
  }catch(error){report(error);}finally{$('import-button').disabled=false;$('stems-input').value='';}
}
$('upload-button').addEventListener('click',()=>$('song-input').click());$('song-input').addEventListener('change',e=>{if(e.target.files[0])loadSong(e.target.files[0]);});$('import-button').addEventListener('click',()=>$('stems-input').click());$('stems-input').addEventListener('change',e=>loadStems(Array.from(e.target.files)));$('demo-button').addEventListener('click',loadDemo);
for(const event of ['dragenter','dragover'])$('upload-button').addEventListener(event,e=>{e.preventDefault();$('upload-button').classList.add('drag-over');});
for(const event of ['dragleave','drop'])$('upload-button').addEventListener(event,e=>{e.preventDefault();$('upload-button').classList.remove('drag-over');if(event==='drop'&&e.dataTransfer.files[0])loadSong(e.dataTransfer.files[0]);});
document.addEventListener('dragover',e=>e.preventDefault());document.addEventListener('drop',e=>e.preventDefault());

async function togglePlay(){try{if(engine.isPlaying)engine.pause();else await engine.play();}catch(error){report(error);}}
$('play-button').addEventListener('click',togglePlay);$('restart-button').addEventListener('click',()=>engine.seek(0));$('loop-button').addEventListener('click',()=>{state.loop=!state.loop;engine.setLoop(state.loop);$('loop-button').classList.toggle('active',state.loop);$('loop-button').setAttribute('aria-pressed',state.loop);});
$('seek').addEventListener('input',e=>engine.seek(Number(e.target.value)));
$('master-volume').addEventListener('input',e=>{const gain=Number(e.target.value);engine.setMasterGain(gain);$('master-value').textContent=`${Math.round(gain*100)}%`;fillRange(e.target);});engine.setMasterGain(.8);
document.addEventListener('keydown',e=>{if(e.code==='Space'&&!e.repeat&&!document.querySelector('dialog[open]')&&!['INPUT','SELECT','BUTTON','TEXTAREA','CANVAS'].includes(document.activeElement?.tagName)){e.preventDefault();togglePlay();}});

function buildWaveform(){
  const length=180;wavePeaks=new Float32Array(length);const duration=engine.duration;
  for(let bar=0;bar<length;bar++){let sum=0;for(const track of state.tracks){const data=track.buffer.getChannelData(0),start=Math.floor(bar/length*duration*track.buffer.sampleRate),end=Math.min(data.length,Math.ceil((bar+1)/length*duration*track.buffer.sampleRate));let peak=0;for(let j=start;j<end;j+=Math.max(1,Math.floor((end-start)/70)))peak=Math.max(peak,Math.abs(data[j]));sum+=peak;}wavePeaks[bar]=sum;}
  let max=.0001;for(const v of wavePeaks)max=Math.max(max,v);wavePeaks=wavePeaks.map(v=>v/max);lastWaveTime=-1;drawWaveform(engine.getTime());
}
function drawWaveform(current){const canvas=$('waveform'),rect=canvas.getBoundingClientRect(),dpr=window.devicePixelRatio||1;if(rect.width===0)return;const w=Math.floor(rect.width*dpr),h=Math.floor(rect.height*dpr);if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}const ctx=canvas.getContext('2d');ctx.clearRect(0,0,w,h);const spacing=w/wavePeaks.length,progress=engine.duration?current/engine.duration:0;for(let i=0;i<wavePeaks.length;i++){const height=(.13+wavePeaks[i]*.87)*h*.85;ctx.fillStyle=i/wavePeaks.length<=progress?'#d3ff85':'#425341';ctx.fillRect(i*spacing,h/2-height/2,Math.max(dpr,spacing*.46),height);}ctx.fillStyle='#d3ff85';ctx.fillRect(progress*w,0,1*dpr,h);}
new ResizeObserver(()=>drawWaveform(engine.getTime())).observe($('waveform'));
function animate(){const current=engine.getTime(),playing=engine.isPlaying;if(lastPlaying!==playing){$('play-button').innerHTML=playMarkup(playing);document.body.classList.toggle('is-playing',playing);$('play-button').setAttribute('aria-label',playing?'Pause':'Play');lastPlaying=playing;if(!state.busy)setStatus(playing?'Playing · move a sound to hear the space':'Ready to explore');}if(Math.abs(current-lastWaveTime)>.025||lastWaveTime<0){$('current-time').textContent=time(current);if(document.activeElement!==$('seek'))$('seek').value=current;drawWaveform(current);lastWaveTime=current;}const meter=engine.getStereoMeter(),level=Math.max(meter.left,meter.right);$('meter-left').style.height=`${Math.min(100,Math.max(3,meter.left*120))}%`;$('meter-right').style.height=`${Math.min(100,Math.max(3,meter.right*120))}%`;scene.setActivity(playing?level:0);const now=performance.now();if(motionEnabled&&now-lastMusicFrame>40){const target=playing?Math.min(1,level*1.7):0;smoothedMusicLevel+=(target-smoothedMusicLevel)*.14;document.body.style.setProperty('--music-level',smoothedMusicLevel.toFixed(3));lastMusicFrame=now;}requestAnimationFrame(animate);}

$('how-button').addEventListener('click',()=>$('how-dialog').showModal());
$('separate-button').addEventListener('click',()=>{if(!state.sourceBuffer)return;$('clip-start').max=Math.max(0,Math.floor(state.sourceBuffer.duration)-1);$('clip-start').value=Math.min(Math.floor(engine.getTime()+(state.kind==='ai'?state.clipStart:0)),Number($('clip-start').max));const full=$('separation-range').querySelector('option[value=full]');full.disabled=state.sourceBuffer.duration>300;if(full.disabled&&$('separation-range').value==='full')$('separation-range').value='30';$('separate-dialog').showModal();});
$('separation-range').addEventListener('change',e=>{$('clip-start').disabled=e.target.value==='full';});
function separationCleanup(){if(state.worker)state.worker.terminate();state.worker=null;state.busy=false;clearInterval(progressTimer);if($('progress-dialog').open)$('progress-dialog').close();$('separate-button').disabled=!state.sourceBuffer;}
function cancelSeparation(){if(!state.busy)return;state.loadToken++;separationCleanup();setStatus('Separation cancelled · your current mix is intact');toast('Separation cancelled. Your current mix is still here.');}
$('cancel-separation').addEventListener('click',cancelSeparation);$('progress-dialog').addEventListener('cancel',e=>{e.preventDefault();cancelSeparation();});
async function runSeparation(){
  if(!state.sourceBuffer||state.busy)return;
  const choice=$('separation-range').value,start=choice==='full'?0:Number($('clip-start').value),duration=choice==='full'?state.sourceBuffer.duration:Number(choice);
  if(!Number.isFinite(start)||start<0||start>=state.sourceBuffer.duration){toast('Choose a preview start within your song.',true);return;}
  if(choice==='full'&&duration>300){toast('Whole-song AI separation is limited to 5 minutes in this demo. Choose a preview.',true);return;}
  $('separate-dialog').close();state.busy=true;const token=++state.loadToken;engine.pause();state.progressStarted=performance.now();setLoaderWord('Preparing');$('progress-title').textContent='Preparing your audio…';$('progress-message').textContent='Resampling the selected section to stereo 44.1 kHz.';$('separation-progress').value=0;$('progress-percent').textContent='0%';$('progress-elapsed').textContent='0:00 elapsed';$('progress-dialog').showModal();$('separate-button').disabled=true;
  progressTimer=setInterval(()=>$('progress-elapsed').textContent=`${time((performance.now()-state.progressStarted)/1000)} elapsed`,500);
  try{
    const clip=await resampleForSeparation(state.sourceBuffer,{start,duration});if(token!==state.loadToken||!state.busy)return;
    const worker=new Worker(new URL('./separation-worker.js',import.meta.url),{type:'module'});state.worker=worker;
    worker.onmessage=async e=>{if(token!==state.loadToken)return;const message=e.data;if(message.type==='progress'){setLoaderWord(message.phase==='separating'?'Separating':'Loading');$('progress-title').textContent=({download:'Loading the separation model…',loading:'Starting the separation engine…',separating:'Finding your instruments…'})[message.phase]||'Working…';$('progress-message').textContent=message.message;$('separation-progress').value=message.progress;$('progress-percent').textContent=`${Math.round(message.progress*100)}%`;setStatus(message.message);}else if(message.type==='complete'){
        worker.terminate();state.worker=null;
        try{const tracks=message.stems.map((stem,i)=>{const buffer=new AudioBuffer({length:stem.channels[0].length,numberOfChannels:2,sampleRate:message.sampleRate});buffer.copyToChannel(stem.channels[0],0);buffer.copyToChannel(stem.channels[1],1);return{id:`ai-${i}`,name:stem.name,buffer};});const title=state.sourceTitle+(choice==='full'?'':` · ${time(start)}–${time(start+clip.duration)}`);separationCleanup();await installTracks(tracks,{title,kind:'ai',detail:`6 Demucs stems · ${time(clip.duration)}`,notice:'Real AI estimates: some bleed and artifacts are expected.'});state.clipStart=start;setStatus(`Separated ${time(clip.duration)} into six instrument groups`);toast('Six AI stems are ready. Press Play and move them around.');}catch(error){separationCleanup();report(error);}
      }else if(message.type==='error'){separationCleanup();report(new Error(message.message));}};
    worker.onerror=e=>{if(token!==state.loadToken)return;separationCleanup();report(new Error(e.message||'The separation worker stopped. Try a shorter clip or import stems.'));};
    worker.postMessage({type:'separate',channels:clip.channels,sampleRate:clip.sampleRate},clip.channels.map(c=>c.buffer));
  }catch(error){if(token!==state.loadToken)return;separationCleanup();report(error);}
}
$('start-separation').addEventListener('click',runSeparation);

$('export-button').addEventListener('click',async()=>{if(state.exporting||!state.tracks.length)return;const exportTitle=state.title,exportSpatial=state.spatial;state.exporting=true;$('export-button').disabled=true;$('export-button').innerHTML=svg('download')+' Rendering…';setStatus('Rendering the current arrangement to WAV…');try{const blob=await engine.exportWav({spatial:exportSpatial});const a=document.createElement('a'),url=URL.createObjectURL(blob);a.href=url;a.download=`${exportTitle.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'updog'}-${exportSpatial?'spatial':'stereo'}.wav`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);toast('WAV rendered. Your browser will save the current static mix.');setStatus('Mix exported');}catch(error){report(error);}finally{state.exporting=false;$('export-button').disabled=false;$('export-button').innerHTML=svg('download')+' Export mix';}});

window.addEventListener('beforeunload',()=>{state.worker?.terminate();engine.stop();scene.dispose();});
loadDemo();requestAnimationFrame(animate);
