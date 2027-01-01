import * as T from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import Controller from './UVCFighterRigController.js?v=271';
import {bind} from './retarget.js?v=25';
import {dress} from './dress.js?v=270';
import {headProfile} from './hairMesh.js?v=270';
import {womensCut} from './womensHair.js?v=270';
import {cloth} from './tailoring.js';
import {eventPlan,celebrationFor,positionFor} from './fight-moves.js';

const $=id=>document.getElementById(id);
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const lerp=(a,b,t)=>a+(b-a)*t;
function textSprite(lines,accent='#c8102e'){
 const c=document.createElement('canvas');c.width=1024;c.height=256;
 const x=c.getContext('2d');x.fillStyle='#07080c';x.fillRect(0,0,1024,256);
 x.fillStyle=accent;x.fillRect(0,0,1024,18);x.fillRect(0,238,1024,18);
 x.textAlign='center';x.fillStyle='#fff';x.font='900 72px Arial';
 x.fillText(String(lines[0]||'UVC').toUpperCase().slice(0,28),512,112);
 x.fillStyle='#c0c6cc';x.font='700 42px Arial';
 x.fillText(String(lines[1]||'').slice(0,42),512,182);
 const tex=new T.CanvasTexture(c);tex.colorSpace=T.SRGBColorSpace;
 return new T.Mesh(new T.PlaneGeometry(3.4,.85),
  new T.MeshBasicMaterial({map:tex,transparent:false,side:T.DoubleSide}));}
function buildOctagon(scene,cfg){
 const floor=new T.Mesh(new T.CylinderGeometry(4.35,4.35,.12,8),
  new T.MeshStandardMaterial({color:0x23272c,roughness:.85}));
 floor.rotation.y=Math.PI/8;floor.position.y=-.06;scene.add(floor);
 const ring=new T.Mesh(new T.RingGeometry(3.55,3.72,8),
  new T.MeshBasicMaterial({color:0xc8102e,side:T.DoubleSide}));
 ring.rotation.x=-Math.PI/2;ring.rotation.z=Math.PI/8;ring.position.y=.012;scene.add(ring);
 // Centered round mat logo, readable from the broadcast camera.
 const lc=document.createElement('canvas');lc.width=lc.height=512;
 const lx=lc.getContext('2d');lx.fillStyle='#101216';lx.beginPath();
 lx.arc(256,256,250,0,Math.PI*2);lx.fill();
 lx.strokeStyle='#c8102e';lx.lineWidth=14;lx.beginPath();
 lx.arc(256,256,232,0,Math.PI*2);lx.stroke();
 lx.strokeStyle='#c0c6cc';lx.lineWidth=4;lx.beginPath();
 lx.arc(256,256,206,0,Math.PI*2);lx.stroke();
 lx.textAlign='center';lx.fillStyle='#fff';lx.font='900 150px Arial';
 lx.fillText('UVC',256,278);
 lx.fillStyle='#c0c6cc';lx.font='700 40px Arial';
 lx.fillText('UNITED VIRTUAL',256,340);lx.fillText('COMBAT',256,392);
 const ltex=new T.CanvasTexture(lc);ltex.colorSpace=T.SRGBColorSpace;
 const logo=new T.Mesh(new T.CircleGeometry(1.15,48),
  new T.MeshBasicMaterial({map:ltex,transparent:true}));
 logo.rotation.x=-Math.PI/2;logo.rotation.z=Math.PI;
 logo.position.y=.02;scene.add(logo);
 const fenceMat=new T.MeshBasicMaterial({color:0x9aa3ad,wireframe:true,transparent:true,opacity:.34});
 for(let i=0;i<8;i++){
  const a=i*Math.PI/4+Math.PI/8;
  const panel=new T.Mesh(new T.PlaneGeometry(3.32,1.55,12,5),fenceMat);
  panel.position.set(Math.sin(a)*4.02,.82,Math.cos(a)*4.02);
  panel.lookAt(0,.82,0);scene.add(panel);
  const post=new T.Mesh(new T.CylinderGeometry(.045,.045,1.65,10),
   new T.MeshStandardMaterial({color:i%2?0x1450b4:0xc8102e,roughness:.5}));
  const pa=a+Math.PI/8;
  post.position.set(Math.sin(pa)*4.02,.82,Math.cos(pa)*4.02);scene.add(post);}
 const bannerA=textSprite([cfg.names[0],cfg.corners?.[0]?.gym||''],'#c8102e');
 bannerA.position.set(-2.4,2.35,-3.65);scene.add(bannerA);
 const bannerB=textSprite([cfg.names[1],cfg.corners?.[1]?.gym||''],'#1450b4');
 bannerB.position.set(2.4,2.35,-3.65);scene.add(bannerB);
 const sponsor=textSprite([(cfg.corners?.[0]?.sponsor||'UVC'),'SPONSORED BY'],'#c0c6cc');
 sponsor.position.set(0,3.15,-3.8);sponsor.scale.setScalar(.72);scene.add(sponsor);}
async function dressWomen(model,desc){
 const box=new T.Box3().setFromObject(model,true);
 const meshes=[],bones={};
 model.traverse(m=>{
  if(m.isSkinnedMesh){meshes.push(m);m.frustumCulled=false;}
  if(m.isBone)bones[m.name.replace(/^mixamorig:?/,'')]=m;});
 const cap=new T.Box3(),p=new T.Vector3();
 for(const m of meshes)for(let i=0;i<m.geometry.attributes.position.count;i++){
  m.getVertexPosition(i,p).applyMatrix4(m.matrixWorld);
  if(p.y>box.max.y-.046)cap.expandByPoint(p);}
 const faceYaw=({W_Athletic:.71,W_Muscular:0,W_Powerhouse:.30})[desc.body]||0;
 const state=desc.wardrobe||{};
 let logo=null;
 if(state.logoData&&String(state.logoData).startsWith('data:image/')){
  try{logo=new Image();logo.src=state.logoData;
   await Promise.race([logo.decode(),
    new Promise((_,rej)=>setTimeout(()=>rej(new Error('logo decode timeout')),4000))]);
  }catch(e){logo=null;}}
 // Kit first: a hair/profile failure must never kill the viewer.
 let kit=null;
 try{kit=cloth(meshes,bones,box,desc.body);kit.draw(state,logo);}
 catch(e){console.error('V27 women kit',e);}
 let profile=null,hair=null;
 try{
  const origin=cap.isEmpty()
   ?new T.Vector3((box.min.x+box.max.x)/2,box.max.y-.05,(box.min.z+box.max.z)/2)
   :cap.getCenter(new T.Vector3());
  profile=headProfile(model,box,{origin,yaw:faceYaw});
  profile.head=bones.Head;
  hair=womensCut(profile,state);
 }catch(e){console.error('V27 women hair',e);profile=null;}
 return {faceYaw:profile?faceYaw:0,profile,kit,hair};}
export async function start(cfg){
 const canvas=$('rmCanvas'),stage=$('rmStage');
 if(!canvas||!stage)throw new Error('fight stage missing');
 const renderer=new T.WebGLRenderer({canvas,antialias:true});
 renderer.setPixelRatio(Math.min(devicePixelRatio||1,innerWidth<760?1.6:2));
 const scene=new T.Scene();scene.background=new T.Color(0x05060c);
 scene.fog=new T.Fog(0x05060c,9,20);
 const camera=new T.PerspectiveCamera(42,16/10,.05,60);
 scene.add(new T.HemisphereLight(0xfff6ec,0x334155,1.7));
 for(const [x,y,z,c,i] of [[3,5,4,0xffffff,2.6],[-3,4,2,0xbcd3ff,1.8],[0,6,-3,0xffd9ab,1.5]]){
  const l=new T.DirectionalLight(c,i);l.position.set(x,y,z);scene.add(l);}
 buildOctagon(scene,cfg);
 const status=$('rmStatus');if(status)status.textContent='Loading V27 fighters…';
 const ctrl=new Controller({rootMotion:false});
 const loader=new GLTFLoader();
 const descs=cfg.v27||[];
 // Preload exactly what this fight needs: driver + two bodies.
 // Hard timeout: never sit on Loading forever.
 const withTimeout=(p,ms,label)=>Promise.race([p,
  new Promise((_,rej)=>setTimeout(
   ()=>rej(new Error('V27 load timeout: '+label)),ms))]);
 const [gltfs]=await withTimeout(Promise.all([
  Promise.all(descs.map(d=>loader.loadAsync('/studio-v27/assets/'+d.body+'.glb'))),
  ctrl.preload()]),30000,'bodies+driver');
 const fighters=[];
 for(let side=0;side<2;side++){
  const desc=descs[side],model=gltfs[side].scene;
  const bounds=new T.Box3().setFromObject(model);
  const h=bounds.getSize(new T.Vector3()).y||1;
  model.scale.setScalar(1/h);
  model.position.y=-bounds.min.y/h;
  // CRITICAL (women W_Athletic 1.7-unit body): refresh world
  // matrices + SkinnedMesh bindMatrixInverse after scaling, or
  // getVertexPosition double-scales and headProfile throws.
  model.updateMatrixWorld(true);
  model.traverse(o=>{if(o.isSkinnedMesh){o.frustumCulled=false;
   [].concat(o.material).forEach(m=>m.side=T.DoubleSide);}});
  let women=null;
  if(desc.gender==='women')women=await withTimeout(
   dressWomen(model,desc),20000,'women dress '+desc.body);
  else await withTimeout(dress(model,{hair:desc.hair,ink:desc.ink||[],
   gear:desc.gear,arms:desc.arms}),20000,'men dress '+desc.body);
  const group=new T.Group();
  const scale=1.72*((desc.height||70)/70);
  group.scale.setScalar(scale);group.add(model);scene.add(group);
  // Face the opponent BEFORE bind(): retarget offsets are captured
  // from world rotations, so yaw applied after bind is cancelled
  // and both fighters end up facing the driver direction.
  const yaw=side?-Math.PI/2:Math.PI/2;
  group.position.set(side?1:-1,0,0);group.rotation.y=yaw;
  group.updateMatrixWorld(true);
  const driver=ctrl.spawnFighter({id:'f'+side,pedigree:desc.pedigree||'A'});
  const follow=bind(driver.model,ctrl._template,model);
  fighters.push({side,desc,model,group,driver,follow,women,
   target:new T.Vector3(side?1:-1,0,0),yaw});}
 // Opponent-POV intro gloves (simple UVC gloves in frame).
 const gloveMat=new T.MeshStandardMaterial({color:0x111318,roughness:.55});
 const trimMat=new T.MeshStandardMaterial({color:0xc8102e,roughness:.5});
 const gloves=new T.Group();
 for(const s of [-1,1]){
  const g=new T.Group();
  const fist=new T.Mesh(new T.SphereGeometry(.11,20,16),gloveMat);
  fist.scale.set(1,1.18,1.25);g.add(fist);
  const cuff=new T.Mesh(new T.CylinderGeometry(.085,.095,.13,16),trimMat);
  cuff.position.set(0,-.15,-.03);g.add(cuff);
  g.position.set(s*.28,-.28,-.72);gloves.add(g);}
 gloves.visible=false;scene.add(gloves);

 const events=cfg.events||[];
 let playing=false,phase='intro',introT=0,eventIdx=-1,eventT=0,speed=1;
 let currentPlan=null,finished=false;
 const INTRO=[['arena',1.6],['intro0',3.2],['intro1',3.2],['tape',3.4],['faceoff',2.2]];
 const introTotal=INTRO.reduce((a,x)=>a+x[1],0);
 function introStage(t){
  let acc=0;for(const [k,d] of INTRO){if(t<acc+d)return{k,prog:(t-acc)/d};acc+=d;}
  return{k:'faceoff',prog:1};}
 function setCaption(html){
  const c=$('d3Caption');if(c)c.innerHTML=html;
  const f=$('rmCaptionFs');if(f)f.innerHTML=c?c.textContent:'';}
 function setClock(round,clockFmt,loc){
  const r=$('v2Round'),tm=$('v2Time'),l=$('v2Loc'),dc=$('d3Clock');
  if(r)r.textContent='ROUND '+round;if(tm)tm.textContent=clockFmt||'5:00';
  if(l)l.textContent=loc||'CENTER';
  if(dc)dc.textContent='ROUND '+round+' · '+(clockFmt||'5:00');}
 function setHud(ev){
  const hud=$('v2Hud');if(hud)hud.hidden=false;
  if(!ev||!ev.hud)return;
  ev.hud.forEach((h,i)=>{
   const hp=$('v2Hp'+i),st=$('v2St'+i);
   if(hp)hp.style.width=clamp(h.health??100,0,100)+'%';
   if(st)st.style.width=clamp(h.stamina??100,0,100)+'%';});}
 function feed(ev){
  const feedEl=$('d3Feed');if(!feedEl)return;
  if(eventIdx===0)feedEl.innerHTML='';
  const p=document.createElement('p');p.style.margin='.2rem 0';
  p.innerHTML='<b>R'+ev.round+' '+ev.clockFmt+'</b> ';
  p.appendChild(document.createTextNode(ev.text||''));
  feedEl.appendChild(p);
  while(feedEl.children.length>24)feedEl.removeChild(feedEl.firstChild);
  const st=$('d3FeedState');if(st)st.textContent='live call — nothing ahead of the bell';}
 function placeFighters(plan,prog=1){
  const pos=plan?plan.position:positionFor('distance',0);
  const gap=pos.gap,lat=pos.lateral||0;
  fighters.forEach((f,i)=>{
   const isTop=pos.ground&&pos.topSide===i;
   const x=(i?1:-1)*gap/2;
   const z=pos.ground?(isTop?lat:-lat*.4):0;
   f.target.set(x,0,z);
   // Yaw stays fixed facing the opponent (bind offsets capture it).
   f.yaw=i?-Math.PI/2:Math.PI/2;});}
 function trigger(id,move,opts={}){
  if(!move)return;
  try{ctrl.triggerMove(id,move,{speed:1.05,...opts});}
  catch(e){console.error('V27 move fallback',move,e);
   try{ctrl.triggerMove(id,'SnapJab',{speed:1});}catch(_){}}}
 function showEvent(idx){
  eventIdx=clamp(idx,-1,events.length-1);eventT=0;
  if(eventIdx<0){currentPlan=null;placeFighters(null);return;}
  const ev=events[eventIdx];
  currentPlan=eventPlan(ev,descs.map(d=>d.pedigree||'A'));
  placeFighters(currentPlan);
  setCaption('<b>R'+ev.round+' '+ev.clockFmt+'</b> '+String(ev.text||'')
   .replace(/&/g,'&amp;').replace(/</g,'&lt;'));
  setClock(ev.round,ev.clockFmt,String(ev.state||'center').toUpperCase());
  setHud(ev);feed(ev);
  const {actor,defender,move,react,hold}=currentPlan;
  if(actor!==null){
   const isFinish=ev.kind==='finish';
   trigger('f'+actor,move,{loop:!!hold,returnToIdle:!hold&&!isFinish});
   if(defender!==null&&react)
    setTimeout(()=>trigger('f'+defender,react,
     {loop:hold,returnToIdle:!hold&&ev.react!=='ko'&&ev.react!=='tap'&&ev.react!=='down'}),260/speed);
   if(isFinish){
    finished=true;
    const winner=ev.react==='ko'||ev.react==='tap'?actor:defender;
    if(winner!==null)setTimeout(()=>{
     trigger('f'+winner,celebrationFor(descs[winner].finishStyle,descs[winner].pedigree),
      {returnToIdle:false});},1400/speed);}}
  else fighters.forEach((f,i)=>{try{ctrl.returnToIdle('f'+i);}catch(e){}});}
 function endIntro(){
  if(phase!=='intro')return;phase='fight';gloves.visible=false;
  const ov=$('d3IntroOverlay');if(ov)ov.hidden=true;
  const inset=$('v2WalkInset');if(inset)inset.hidden=true;
  showEvent(0);}
 function introOverlay(k){
  const ov=$('d3IntroOverlay'),inset=$('v2WalkInset');
  if(k==='intro0'||k==='intro1'){
   const i=k==='intro0'?0:1,info=cfg.intro?.[i]||{};
   if(inset){inset.hidden=false;
    $('v2WalkInsetName').textContent=cfg.names[i];
    $('v2WalkInsetSub').textContent=(info.gym||'')+' · '+(info.division||'');}
   if(ov){ov.hidden=false;
    ov.innerHTML='<div style="color:#fff"><b style="font-size:1.4rem;text-transform:uppercase"></b><div class="muted"></div></div>';
    ov.querySelector('b').textContent=cfg.names[i];
    ov.querySelector('div div').textContent=
     [info.gym,info.record,info.style,info.heightFmt,info.reachFmt].filter(Boolean).join(' · ');}
   setCaption('<b>Fighter introduction</b> — through the other fighter’s eyes.');}
  else if(k==='tape'){
   if(inset)inset.hidden=true;
   if(ov){ov.hidden=false;
    ov.innerHTML='<div style="color:#fff;display:grid;grid-template-columns:1fr auto 1fr;gap:.6rem;text-align:center"></div>';
    const grid=ov.firstChild;
    cfg.intro.forEach((info,i)=>{
     const d=document.createElement('div');
     d.innerHTML='<b></b><div></div>';
     d.querySelector('b').textContent=cfg.names[i];
     d.querySelector('div').textContent=
      [info.gym,info.record,info.ovr+' OVR',info.heightFmt,info.reachFmt].join(' · ');
     grid.appendChild(d);
     if(i===0){const vs=document.createElement('b');vs.textContent='VS';grid.appendChild(vs);}});}
   setCaption('<b>Tale of the tape.</b>');}
  else if(k==='faceoff'){if(ov)ov.hidden=true;if(inset)inset.hidden=true;
   setCaption('<b>Faceoff.</b> Touch gloves.');}
  else{if(ov)ov.hidden=true;setCaption('<b>Inside the UVC octagon.</b>');}}
 function setPlaying(on){
  playing=on;
  const label=on?'⏸ Pause':'▶ Play';
  const b=$('d3Play');if(b)b.textContent=label;
  const s=$('rmPlayScreen');if(s)s.textContent=on?'⏸':'▶';
  const big=$('d3BigPlay');if(big)big.style.display='none';}
 function fullscreen(){
  const el=stage;
  if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});
  else if(el.requestFullscreen)el.requestFullscreen().catch(()=>el.classList.add('rm-theater'));
  else el.classList.toggle('rm-theater');}
 const on=(id,fn)=>{const el=$(id);if(el)el.addEventListener('click',fn);};
 on('d3Play',()=>setPlaying(!playing));
 on('rmPlayScreen',()=>setPlaying(!playing));
 on('d3BigPlay',()=>{fullscreen();setPlaying(true);});
 on('d3Full',fullscreen);on('rmFsScreen',fullscreen);
 on('d3Next',()=>{if(phase==='intro')endIntro();else showEvent(eventIdx+1);});
 on('d3Prev',()=>showEvent(eventIdx-1));
 on('d3Restart',()=>{phase='intro';introT=0;eventIdx=-1;finished=false;
  const f=$('d3Feed');if(f)f.innerHTML='';placeFighters(null);setPlaying(true);});
 on('d3SkipIntro',()=>{endIntro();setPlaying(true);});
 const speedEl=$('d3Speed');
 if(speedEl)speedEl.addEventListener('change',()=>speed=parseFloat(speedEl.value)||1);
 // Live watch: jump to elapsed point in compressed window.
 if(cfg.watch&&cfg.watch.startsAt){
  const elapsed=(Date.now()-cfg.watch.startsAt)/1000;
  if(elapsed>introTotal&&events.length){
   phase='fight';
   const frac=clamp((elapsed-introTotal)/Math.max(1,events.length*1.7),0,.98);
   showEvent(Math.floor(frac*events.length));setPlaying(true);}}
 placeFighters(null);
 fighters.forEach(f=>{f.group.position.copy(f.target);f.group.rotation.y=f.yaw;});
 if(status)status.textContent='V27 fighters ready';
 setClock(1,cfg.format?.roundSec===180?'3:00':'5:00','FACEOFF');
 let last=performance.now(),camAngle=.55;
 function resize(){
  const w=stage.clientWidth||960,h=stage.clientHeight||600;
  renderer.setSize(w,h,false);camera.aspect=w/h;
  camera.fov=camera.aspect<1?58:42;camera.updateProjectionMatrix();}
 new ResizeObserver(resize).observe(stage);resize();
 renderer.setAnimationLoop(now=>{
  const dt=Math.min(.07,(now-last)/1000);last=now;
  if(playing){
   if(phase==='intro'){
    introT+=dt*speed;
    const st=introStage(introT);introOverlay(st.k);
    if(introT>=introTotal)endIntro();}
   else if(eventIdx<events.length-1){
    eventT+=dt*speed;
    if(eventT>=1.7)showEvent(eventIdx+1);}
   else if(eventIdx>=events.length-1)setPlaying(false);}
  ctrl.update(playing?dt*speed:dt*.25);
  fighters.forEach(f=>{
   f.group.position.lerp(f.target,clamp(dt*3.2,0,1));
   let dy=f.yaw-f.group.rotation.y;
   while(dy>Math.PI)dy-=Math.PI*2;while(dy<-Math.PI)dy+=Math.PI*2;
   f.group.rotation.y+=dy*clamp(dt*3.2,0,1);
   f.follow();
   if(f.women&&f.women.faceYaw){
    const head=f.women.profile.head;
    if(head&&head.parent){
     const parentQ=new T.Quaternion();head.parent.getWorldQuaternion(parentQ);
     const turn=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),-f.women.faceYaw);
     head.quaternion.premultiply(parentQ).premultiply(turn).premultiply(parentQ.invert());
     head.updateMatrixWorld(true);}}});
  // Camera director / opponent POV intro.
  if(phase==='intro'){
   const st=introStage(introT);
   if(st.k==='intro0'||st.k==='intro1'){
    const subject=st.k==='intro0'?0:1,viewer=1-subject;
    const vp=fighters[viewer].group.position,sp=fighters[subject].group.position;
    camera.position.set(vp.x,1.62,vp.z);
    camera.lookAt(sp.x,1.45,sp.z);
    gloves.visible=true;
    gloves.position.copy(camera.position);
    gloves.quaternion.copy(camera.quaternion);
    gloves.children.forEach((g,i)=>{
     g.position.y=-.28+Math.sin(now/280+i*2)*.025;});}
   else{gloves.visible=false;
    camAngle+=dt*.12;
    const idist=camera.aspect<1?7.2:5.6;
    camera.position.set(Math.sin(camAngle)*idist,2.5,Math.cos(camAngle)*idist);
    camera.lookAt(0,1,0);}}
  else{
   gloves.visible=false;
   const state=events[eventIdx]?.state||'distance';
   const ground=['guard','top','mount','back','ground'].includes(state);
   const clinch=['clinch','cage'].includes(state);
   // Gentle front arc: fighters face each other across the frame,
   // readable in portrait instead of a full orbit profile shot.
   camAngle+=dt*(ground?.04:.06);
   const arc=Math.sin(camAngle)*.55;
   const portrait=camera.aspect<1?1.35:1;
   const dist=(ground?4.1:clinch?4.4:5.2)*portrait;
   camera.position.set(Math.sin(arc)*dist,ground?2.7:2.0,Math.cos(arc)*dist);
   camera.lookAt(0,ground?.55:1.0,0);}
  renderer.render(scene,camera);});
 return {fighters,ctrl,showEvent,setPlaying};}
