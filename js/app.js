import {Renderer} from './renderer.js';
import {Camera} from './camera.js';
import {load,makeWorker,getManifest} from './assets.js';

const $ = id => document.getElementById(id);
const fmt = value => Number(value).toLocaleString('ko-KR');
const paths = {
  link:'M10 13a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-2 2 M14 11a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l2-2',
  info:'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18 M12 11v5 M12 7v.2',
  route:'M5 18h8a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h9 M16 3l3 3-3 3',
  layers:'m3 8 9-5 9 5-9 5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  activity:'M2 12h5l3-8 4 16 3-8h5',focus:'M8 3H3v5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5 M15.5 12a3.5 3.5 0 1 0-7 0 3.5 3.5 0 0 0 7 0',
  cube:'m12 2 9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10',mouse:'M6 10a6 6 0 0 1 12 0v5a6 6 0 0 1-12 0z M12 5v5',
  close:'m6 6 12 12 M18 6 6 18',play:'m7 4 13 8-13 8z',pause:'M8 5v14 M16 5v14',
  sliders:'M3 6h7 M14 6h7 M3 12h12 M19 12h2 M3 18h3 M10 18h11 M10 3v6 M15 9v6 M6 15v6'
};
function icon(el,name){
  el.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[name]+'" fill="'+(name==='play'?'currentColor':'none')+'" stroke="currentColor" stroke-width="'+(name==='pause'?3:1.6)+'" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}
document.querySelectorAll('[data-icon]').forEach(el=>icon(el,el.dataset.icon));
function fail(error){
  $('failure').hidden=false;
  $('failure').textContent='장면을 불러올 수 없습니다. '+(error?.message || error);
}
function fill(el) {el.style.setProperty('--fill',(100*(Number(el.value)-Number(el.min))/(Number(el.max)-Number(el.min)))+'%');}
function dialog(title,rows,note='') {
  $('dialogTitle').textContent=title;
  const dl=document.createElement('dl');
  for(const [key,val] of rows){
    const row=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');
    dt.textContent=key;dd.textContent=val;row.append(dt,dd);dl.append(row);
  }
  const p=document.createElement('p');p.textContent=note;
  $('dialogBody').replaceChildren(dl,p);$('dialog').showModal();
}
$('dismiss').onclick=()=>$('dialog').close();
$('dialog').onclick=e=>{if(e.target===$('dialog'))$('dialog').close();};
$('mobileSettings').onclick=()=>$('panel').classList.toggle('open');
$('viewport').addEventListener('pointerdown',()=>$('panel').classList.remove('open'));
$('help').onclick=()=>dialog('카메라 조작',[
  ['회전','왼쪽 드래그'],['이동','오른쪽 또는 Shift + 드래그'],['커서 기준 줌','마우스 휠'],['자유 비행','W / A / S / D'],['상승 · 하강','Space / Shift'],['터치','한 손가락 회전 · 두 손가락 이동 및 줌']
],'키보드로 비행하려면 먼저 3D 화면을 클릭하세요.');
let toastTimer;
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,2600);}
function num(q,key,fallback,min,max) {
  const v=Number(q.get(key));return q.has(key)&&Number.isFinite(v)?Math.max(min,Math.min(max,v)):fallback;
}
async function start(){
  const m=await getManifest(), terrain=m.terrain, patterns=m.patterns, q=new URL(location.href).searchParams;
  const synthetic=m.graph.source.startsWith('procedural');
  $('sceneName').textContent=synthetic?'절차적 월드':'오버월드';
  $('worldMeta').textContent=fmt(m.nodes.count)+' 노드';
  for(const id of ['pattern','patternB']){
    $(id).replaceChildren(...patterns.map(p=>new Option(p.name,p.id)));
  }
  const byId=id=>patterns.find(p=>p.id===id);
  const current=()=>byId($('pattern').value);
  $('pattern').value=(byId(q.get('pattern'))||patterns[0]).id;
  $('patternB').value=(byId(q.get('compare'))||patterns.find(p=>p!==current())||patterns[0]).id;
  $('compare').checked=Boolean(byId(q.get('compare')))&&patterns.length>1;
  $('compare').disabled=patterns.length<2;
  const fixPair=()=>{
    if(patterns.length>1 && $('pattern').value===$('patternB').value) $('patternB').value=patterns.find(p=>p!==current()).id;
    for(const o of $('patternB').options)o.disabled=o.value===$('pattern').value;
  };
  fixPair();
  let t=num(q,'step',65535,0,65535), playing=false, ready=false, saveTimer=0;
  $('detail').value=14-num(q,'lod',6,2,12);
  $('opacity').value=num(q,'opacity',100,0,100);
  $('overlay').checked=q.get('overlay')!=='0';
  if([...$('speed').options].some(o=>o.value===q.get('speed')+'×'))$('speed').value=q.get('speed')+'×';
  const cam=new Camera($('viewport'),scheduleSave);
  let renderer, lastPinState;
  function save(){
    clearTimeout(saveTimer);saveTimer=0;
    if(!ready)return;
    const url=new URL(location.href), s=url.searchParams;
    s.set('pattern',current().id);s.set('step',String(Math.round(t)));
    s.set('cam',[...cam.eye,...cam.target].map(v=>v.toFixed(3)).join(','));
    if($('compare').checked)s.set('compare',$('patternB').value);else s.delete('compare');
    for(const [key,v,def] of [['lod',14-Number($('detail').value),6],['opacity',$('opacity').value,100],['overlay',Number($('overlay').checked),1],['speed',parseFloat($('speed').value),1]]){
      if(Number(v)===def)s.delete(key);else s.set(key,v);
    }
    try{history.replaceState(null,'',url);}catch{/* Some file viewers disallow history changes. */}
    return url.href;
  }
  function scheduleSave(){if(!saveTimer&&ready)saveTimer=setTimeout(save,450);}
  function focus(){
    const a=current(), b=$('compare').checked?byId($('patternB').value):a;
    const pts=[a.start,a.goal,b.start,b.goal];
    const lo=[0,1,2].map(k=>Math.min(...pts.map(p=>p[k]))),hi=[0,1,2].map(k=>Math.max(...pts.map(p=>p[k])));
    cam.frame([...lo,...hi],1.32);
    if(a.caveFloor && !$('compare').checked){
      cam.yaw=Math.atan2(a.goal[0]-a.start[0],a.goal[2]-a.start[2])+Math.PI/2;
      cam.radius*=.86;
    }
  }
  focus();cam.restore(q.get('cam')?.split(',').map(Number));
  $('focus').onclick=focus;
  $('home').onclick=()=>cam.frame(terrain.bounds,0.99);
  function updateTime(){
    $('step').value=Math.round(t);fill($('step'));
    $('stepText').textContent=fmt(Math.round(t))+' / 65,535';$('percent').textContent=(t/65535*100).toFixed(1).replace('.0','')+'%';
  }
  function setPlaying(value){
    playing=value;
    const name=value?'일시정지':'재생';
    $('play').title=name;$('play').setAttribute('aria-label',name);icon($('play').firstElementChild,value?'pause':'play');
    scheduleSave();
  }
  $('play').onclick=()=>{if(!playing&&t>=65535)t=0;setPlaying(!playing);updateTime();};
  $('step').oninput=()=>{setPlaying(false);t=Number($('step').value);updateTime();scheduleSave();};
  $('speed').onchange=scheduleSave;
  function controls(){
    fill($('detail'));fill($('opacity'));
    $('detailValue').textContent=(14-Number($('detail').value))+' px';
    $('opacityValue').textContent=$('opacity').value+'%';scheduleSave();
  }
  $('detail').oninput=$('opacity').oninput=controls;
  $('overlay').onchange=save;
  for(const key of ['detail','opacity','step','speed'])$(key).addEventListener('change',save);
  window.addEventListener('pagehide',save);
  controls();updateTime();
  function stats(){
    const a=current(),comp=$('compare').checked;
    $('elapsed').textContent=a.elapsedMs.toLocaleString('ko-KR',{maximumFractionDigits:2})+' ms';
    $('visited').textContent=fmt(a.visited);$('cost').textContent=fmt(a.cost);$('pathcount').textContent=fmt(a.pathNodes);
    $('sceneName').textContent=a.caveFloor && !comp?'지하 동굴':synthetic?'절차적 월드':'오버월드';
    $('secondary').hidden=!comp;
    const b=byId($('patternB').value);
    $('timelinePattern').textContent=comp?'A · '+a.name+'   /   B · '+b.name:a.name+'  ·  '+(synthetic?'합성 A*':'C++ '+(a.algorithm||'정렬 배열'));
    const legend=comp?[['k-open','A 전용'],['k-b','B 전용'],['k-path','중복']]:[['k-open','Open'],['k-closed','Closed'],['k-path','최종 경로']];
    if(!comp && a.caveFloor)legend.unshift(['k-floor','동굴 바닥']);
    $('legend').replaceChildren(...legend.map(([color,text])=>{const s=document.createElement('span'),i=document.createElement('i');i.className='key '+color;s.append(i,document.createTextNode(text));return s;}));
  }
  async function switchPattern(){
    fixPair();stats();focus();save();
    await renderer.setPatterns(current().id,$('compare').checked?$('patternB').value:null);
  }
  $('about').onclick=()=>{
    const a=current(),box=terrain.bounds;
    dialog(synthetic?'합성 월드 정보':'오버월드 정보',[
      ['공유 노드',fmt(m.nodes.count)],['방향 간선',fmt(m.graph.edgeCount)],['월드 범위',[box.slice(0,3).join(', '),box.slice(3).join(', ')].join(' → ')],
      ['LOD 0 표면 블록',fmt(terrain.lodCounts[0])],['패턴',a.name],['시작 (X, Y, Z)',a.start.join(', ')],['도착 (X, Y, Z)',a.goal.join(', ')],['방문 / Closed',fmt(a.visited)+' / '+fmt(a.closed)],
      ['타임라인',fmt(a.eventSteps)+' 이벤트 단계']
    ],a.timingsMs?a.algorithm+' A* 단독 실행 3회의 중앙값입니다. 측정값(ms) '+a.timingsMs.map(v=>v.toFixed(3)).join(', '):synthetic?'절차적으로 생성한 동일한 지형에서 두 휴리스틱을 실행해 기록했습니다.':'지형과 경로는 원본 그래프의 Y 좌표계를 사용합니다. 실측 시간은 C++ 성공 기록에서 가져왔고, 탐색 순서는 같은 시험을 재실행해 복원했습니다.');
  };
  $('share').onclick=async()=>{
    const link=save()||location.href;
    try{await navigator.clipboard.writeText(link);toast('현재 장면 링크를 복사했습니다.');}
    catch{const input=document.createElement('textarea');input.value=link;document.body.append(input);input.select();
      const ok=document.execCommand('copy');input.remove();if(ok)toast('현재 장면 링크를 복사했습니다.');else dialog('현재 장면 링크',[['URL',link]]);}
  };
  function updatePins(){
    const a=current(),canvas=$('viewport'),vp=renderer.vp;
    const state=[...cam.eye,...cam.target,canvas.width,canvas.height,a.id,$('overlay').checked,$('compare').checked].join(',');
    if(state===lastPinState)return;lastPinState=state;
    for(const [id,pos] of [['startPin',a.start],['goalPin',a.goal]]){
      const label=$(id),clip=globalThis.glMatrix.vec4.transformMat4([], [pos[0]+.5,pos[1]+1.4,pos[2]+.5,1],vp);
      const x=clip[0]/clip[3],y=clip[1]/clip[3];
      label.hidden=!$('overlay').checked||clip[3]<=0||Math.abs(x)>.96||Math.abs(y)>.93;
      label.textContent=($('compare').checked?'A · ':'')+(id==='startPin'?'출발':'도착');
      label.style.left=(x+1)*50+'%';label.style.top=(1-y)*50+'%';
    }
  }
  stats();
  renderer=new Renderer($('viewport'),m,{load,makeWorker,onError:fail});
  let prev=performance.now(),lastStats=prev,frames=0;
  function frame(now){
    const dt=(now-prev)/1000;prev=now;frames++;
    cam.tick(Math.min(dt,.06));
    if(playing){t=Math.min(65535,t+dt*65535/12*parseFloat($('speed').value));updateTime();scheduleSave();if(t>=65535)setPlaying(false);}
    renderer.draw({eye:cam.eye,target:cam.target,time:Math.round(t),detail:14-Number($('detail').value),opacity:Number($('opacity').value)/100,overlay:$('overlay').checked});
    updatePins();
    if(now-lastStats>=500){
      const s=renderer.stats;
      $('fps').textContent=Math.round(frames*1000/(now-lastStats))+' FPS';lastStats=now;frames=0;
      $('detailValue').textContent=(14-Number($('detail').value))+' px'+(s.effectiveDetail?' · 적용 '+s.effectiveDetail.toFixed(1):'');
      $('instances').textContent=fmt(s.instances);$('cameraCoord').textContent='XYZ  '+cam.eye.map(v=>Math.round(v)).join('  /  ');
      $('stream').textContent=s.pending?'상세 청크 로딩 · '+s.pending:ready?'장면 준비됨':'탐색 데이터 준비 중';
      const counts=Array.from(s.displayLods||s.lods||[]), total=counts.reduce((a,b)=>a+b,0);
      $('lodText').textContent=counts.map((v,i)=>v?'L'+i+' '+fmt(v):'').filter(Boolean).join(' · ');
      $('lodBars').replaceChildren(...counts.flatMap((v,i)=>{
        if(!v)return [];const bar=document.createElement('i');bar.style.width=100*v/total+'%';bar.style.background='hsl('+(155+i*13)+' 40% '+(58-i*2)+'%)';bar.title='LOD '+i+' · '+fmt(v);return [bar];}));
    }
    requestAnimationFrame(frame);
  }
  await renderer.init();
  requestAnimationFrame(frame);
  await renderer.setPatterns(current().id,$('compare').checked?$('patternB').value:null);
  ready=true; $('pattern').disabled=false;$('play').disabled=false;
  for(const el of ['pattern','patternB','compare'])$(el).onchange=()=>switchPattern().catch(fail);
  save();
}
start().catch(fail);
