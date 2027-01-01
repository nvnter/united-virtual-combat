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
function canvasTex(w,h,draw){
 const c=document.createElement('canvas');c.width=w;c.height=h;
 draw(c.getContext('2d'),w,h);
 const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;
 t.anisotropy=4;return t;}
function bannerMesh(corner,name,accent){
 const tex=canvasTex(2048,1024,(x,w,h)=>{
  x.fillStyle='#07080c';x.fillRect(0,0,w,h);
  x.fillStyle=accent;x.fillRect(0,0,w,54);x.fillRect(0,h-54,w,54);
  x.strokeStyle='#c0c6cc';x.lineWidth=10;x.strokeRect(36,36,w-72,h-72);
  x.textAlign='center';
  x.font='150px Arial';x.fillText(corner?.logo||'🏟️',w/2,235);
  x.fillStyle='#fff';x.font='900 170px Arial';
  x.fillText(String(corner?.gym||'UVC').toUpperCase().slice(0,22),w/2,430);
  x.fillStyle=accent;x.fillRect(w/2-420,478,840,16);
  x.fillStyle='#f4f6f8';x.font='900 128px Arial';
  x.fillText(String(name||'').toUpperCase().slice(0,26),w/2,650);
  x.fillStyle='#9aa3ad';x.font='700 62px Arial';
  x.fillText('SPONSORED BY',w/2,790);
  x.fillStyle='#fff';x.font='900 96px Arial';
  x.fillText(String(corner?.sponsor||'UVC').toUpperCase().slice(0,30),w/2,905);});
 return new T.Mesh(new T.PlaneGeometry(3.7,1.85),
  new T.MeshBasicMaterial({map:tex,side:T.DoubleSide}));}
function boardMesh(lines,accent,w=3.3,h=.52){
 const tex=canvasTex(2048,384,(x,cw,ch)=>{
  x.fillStyle='#05060c';x.fillRect(0,0,cw,ch);
  x.fillStyle=accent;x.fillRect(0,0,cw,26);x.fillRect(0,ch-26,cw,26);
  x.textAlign='center';x.fillStyle='#fff';
  x.font='900 132px Arial';
  x.fillText(String(lines[0]||'UVC').toUpperCase().slice(0,34),cw/2,168);
  x.fillStyle='#c0c6cc';x.font='700 76px Arial';
  x.fillText(String(lines[1]||'').toUpperCase().slice(0,48),cw/2,292);});
 return new T.Mesh(new T.PlaneGeometry(w,h),
  new T.MeshBasicMaterial({map:tex,side:T.DoubleSide}));}
function buildVenue(scene,cfg){
 const venue={group:new T.Group(),fencePanels:[],banners:[],
  dimMats:[],ledMats:[],glbFence:[]};
 scene.add(venue.group);
 const mat=(c,r=.85)=>new T.MeshStandardMaterial({color:c,roughness:r});
 // Arena floor + platform/apron (original presentation).
 const arenaFloor=new T.Mesh(new T.CircleGeometry(11,48),mat(0x0b0d12,.95));
 arenaFloor.rotation.x=-Math.PI/2;arenaFloor.position.y=-.56;venue.group.add(arenaFloor);
 const platform=new T.Mesh(new T.CylinderGeometry(5.35,5.55,.56,8),mat(0x14181f,.8));
 platform.rotation.y=Math.PI/8;platform.position.y=-.28;venue.group.add(platform);
 const apronTrim=new T.Mesh(new T.TorusGeometry(5.32,.035,8,8),
  new T.MeshBasicMaterial({color:0xc8102e}));
 apronTrim.rotation.x=Math.PI/2;apronTrim.rotation.z=Math.PI/8;
 apronTrim.position.y=-.02;venue.group.add(apronTrim);
 // Branded mat + gold ring + centered logo (not huge).
 const matFloor=new T.Mesh(new T.CylinderGeometry(4.6,4.6,.08,8),mat(0x23272c,.9));
 matFloor.rotation.y=Math.PI/8;matFloor.position.y=-.04;venue.group.add(matFloor);
 const gold=new T.Mesh(new T.RingGeometry(1.08,1.15,64),
  new T.MeshBasicMaterial({color:0xf5c542,side:T.DoubleSide}));
 gold.rotation.x=-Math.PI/2;gold.position.y=.012;venue.group.add(gold);
 const logoTex=canvasTex(512,512,(x)=>{
  x.fillStyle='#101216';x.beginPath();x.arc(256,256,250,0,7);x.fill();
  x.strokeStyle='#c8102e';x.lineWidth=14;x.beginPath();x.arc(256,256,232,0,7);x.stroke();
  x.strokeStyle='#c0c6cc';x.lineWidth=4;x.beginPath();x.arc(256,256,206,0,7);x.stroke();
  x.textAlign='center';x.fillStyle='#fff';x.font='900 150px Arial';x.fillText('UVC',256,278);
  x.fillStyle='#c0c6cc';x.font='700 40px Arial';
  x.fillText('UNITED VIRTUAL',256,340);x.fillText('COMBAT',256,392);});
 const logo=new T.Mesh(new T.CircleGeometry(.92,48),
  new T.MeshBasicMaterial({map:logoTex,transparent:true}));
 logo.rotation.x=-Math.PI/2;logo.rotation.z=Math.PI;logo.position.y=.02;venue.group.add(logo);
 // Procedural fallback cage (hidden when Meshy GLB loads):
 // posts, rails, chain-link diamonds, red/blue pads, door.
 const cage=new T.Group();venue.cage=cage;venue.group.add(cage);
 const linkTex=canvasTex(256,256,(x,w,h)=>{
  x.clearRect(0,0,w,h);x.strokeStyle='rgba(190,200,210,.85)';x.lineWidth=3;
  for(let i=-4;i<9;i++){x.beginPath();x.moveTo(i*32,0);x.lineTo(i*32+128,h);x.stroke();
   x.beginPath();x.moveTo(i*32+128,0);x.lineTo(i*32,h);x.stroke();}});
 linkTex.wrapS=linkTex.wrapT=T.RepeatWrapping;linkTex.repeat.set(14,4);
 for(let i=0;i<8;i++){
  const a=i*Math.PI/4+Math.PI/8;
  const fm=new T.MeshBasicMaterial({map:linkTex,transparent:true,opacity:.5,
   side:T.DoubleSide,depthWrite:false});
  const panel=new T.Mesh(new T.PlaneGeometry(3.52,1.85),fm);
  panel.position.set(Math.sin(a)*4.6,.93,Math.cos(a)*4.6);
  panel.lookAt(0,.93,0);panel.userData.angle=a;cage.add(panel);
  venue.fencePanels.push(panel);
  const glass=new T.Mesh(new T.PlaneGeometry(3.52,1.85),
   new T.MeshBasicMaterial({color:0x9fc4dd,transparent:true,opacity:.07,side:T.DoubleSide,depthWrite:false}));
  glass.position.copy(panel.position);glass.quaternion.copy(panel.quaternion);cage.add(glass);
  for(const ry of [.06,1.82]){
   const rail=new T.Mesh(new T.BoxGeometry(3.56,.07,.07),mat(0x111318,.5));
   rail.position.set(Math.sin(a)*4.6,ry,Math.cos(a)*4.6);rail.lookAt(0,ry,0);cage.add(rail);}
  const pa=a+Math.PI/8;
  const pad=new T.Mesh(new T.CylinderGeometry(.09,.09,1.9,12),
   mat(i===1?0xc8102e:i===5?0x1450b4:0x14181f,.55));
  pad.position.set(Math.sin(pa)*4.6,.95,Math.cos(pa)*4.6);cage.add(pad);}
 // Hanging gym banners over gates, gym headline sponsor underneath.
 cfg.names.forEach((name,i)=>{
  const b=bannerMesh(cfg.corners?.[i],name,i?'#1450b4':'#c8102e');
  const a=i?Math.PI*0.75:-Math.PI*0.25;
  b.position.set(Math.sin(a)*5.45,3.3,Math.cos(a)*5.45);
  b.lookAt(0,3.0,0);b.userData.angle=a;venue.group.add(b);venue.banners.push(b);});
 // Apron sponsor/LED boards alternating + matchup LED.
 for(let i=0;i<8;i++){
  const a=i*Math.PI/4+Math.PI/8;
  const corner=cfg.corners?.[i%2];
  const lines=i%2===0
   ?[corner?.gym||'UVC','Sponsored by '+(corner?.sponsor||'UVC')]
   :['UVC',cfg.names[0]+' vs '+cfg.names[1]];
  const b=boardMesh(lines,i%2?'#c0c6cc':(i%4===0?'#c8102e':'#1450b4'));
  b.position.set(Math.sin(a)*5.12,-.27,Math.cos(a)*5.12);
  b.lookAt(Math.sin(a)*10,-.27,Math.cos(a)*10);venue.group.add(b);
  venue.ledMats.push(b.material);}
 // Stadium bowl tiers + deterministic crowd + LED ring.
 const tiers=[[7.2,-.35],[11,2.95]];
 tiers.forEach(([r,y],ti)=>{
  const tier=new T.Mesh(new T.CylinderGeometry(r+2.6,r,2.2,48,1,true),
   new T.MeshStandardMaterial({color:ti?0x11141b:0x161a22,roughness:.95,side:T.DoubleSide}));
  tier.position.y=y+1.1;venue.group.add(tier);
  const rim=new T.Mesh(new T.TorusGeometry(r+2.6,.06,8,64),
   new T.MeshBasicMaterial({color:0x2a3038}));
  rim.rotation.x=Math.PI/2;rim.position.y=y+2.2;venue.group.add(rim);});
 const crowdGeo=new T.BoxGeometry(.16,.34,.16);
 const crowdMat=new T.MeshStandardMaterial({roughness:.9});
 const crowd=new T.InstancedMesh(crowdGeo,crowdMat,1400);
 const dummy=new T.Object3D(),col=new T.Color();
 let seed=7;const rnd=()=>{seed=(seed*16807)%2147483647;return seed/2147483647;};
 for(let i=0;i<1400;i++){
  const ti=i<800?0:1,r=(ti?11:7.2)+.4+rnd()*2.1,a=rnd()*Math.PI*2;
  dummy.position.set(Math.sin(a)*r,(ti?2.95:-.35)+.35+(r-(ti?11:7.2))*.75,Math.cos(a)*r);
  dummy.rotation.y=a+Math.PI;dummy.updateMatrix();
  crowd.setMatrixAt(i,dummy.matrix);
  col.setHSL(rnd(),.35,.16+rnd()*.3);crowd.setColorAt(i,col);}
 venue.group.add(crowd);venue.crowd=crowd;
 const ledRing=new T.Mesh(new T.CylinderGeometry(10.62,10.62,.38,64,1,true),
  new T.MeshBasicMaterial({color:0x7a0d1d,side:T.DoubleSide}));
 ledRing.position.y=2.67;venue.group.add(ledRing);venue.ledRing=ledRing;
 for(let i=0;i<8;i++){
  const a=i*Math.PI/4;
  const b=boardMesh(['UNITED VIRTUAL COMBAT',cfg.names[0]+' vs '+cfg.names[1]],
   i%2?'#1450b4':'#c8102e',4.6,.42);
  b.position.set(Math.sin(a)*10.58,2.67,Math.cos(a)*10.58);
  b.lookAt(0,2.67,0);venue.group.add(b);venue.ledMats.push(b.material);}
 // Intro spotlight cone + pool.
 const spot=new T.SpotLight(0xffffff,0,18,.42,.45,1.2);
 spot.position.set(0,7.5,0);venue.group.add(spot);venue.group.add(spot.target);
 venue.spot=spot;
 const cone=new T.Mesh(new T.ConeGeometry(1.15,7,32,1,true),
  new T.MeshBasicMaterial({color:0xfff2cf,transparent:true,opacity:0,
   side:T.DoubleSide,depthWrite:false}));
 cone.position.y=3.6;venue.group.add(cone);venue.cone=cone;
 const pool=new T.Mesh(new T.CircleGeometry(1.05,40),
  new T.MeshBasicMaterial({color:0xfff2cf,transparent:true,opacity:0}));
 pool.rotation.x=-Math.PI/2;pool.position.y=.03;venue.group.add(pool);venue.pool=pool;
 return venue;}
async function loadOctagonGlb(venue,loader){
 try{
  const g=await Promise.race([loader.loadAsync('/3d/octagon.glb'),
   new Promise((_,rej)=>setTimeout(()=>rej(new Error('octagon timeout')),9000))]);
  const m=g.scene;m.position.y=.57;m.scale.set(4.93,5.69,4.93);
  m.traverse(o=>{
   if(o.isMesh){o.frustumCulled=false;
    [].concat(o.material).forEach(mt=>{
     if(/fence/i.test(mt.name||'')){mt.transparent=true;mt.opacity=.10;
      mt.side=T.DoubleSide;mt.depthWrite=false;venue.glbFence.push(o);}});}});
  venue.group.add(m);venue.octagon=m;
  if(venue.cage)venue.cage.visible=false;
  return true;
 }catch(e){console.error('V27 octagon GLB fallback procedural',e);return false;}}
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
 scene.fog=new T.Fog(0x05060c,16,34);
 const camera=new T.PerspectiveCamera(42,16/10,.05,80);
 const hemi=new T.HemisphereLight(0xfff6ec,0x334155,1.7);scene.add(hemi);
 const arenaLights=[];
 for(const [x,y,z,c,i] of [[3,5,4,0xffffff,2.6],[-3,4,2,0xbcd3ff,1.8],[0,6,-3,0xffd9ab,1.5]]){
  const l=new T.DirectionalLight(c,i);l.position.set(x,y,z);scene.add(l);
  arenaLights.push({l,base:i});}
 const venue=buildVenue(scene,cfg);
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
  ctrl.preload(),
  loadOctagonGlb(venue,loader)]),30000,'bodies+driver');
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
 // Meshy POV glove viewmodel; simple gloves remain fallback.
 loader.loadAsync('/3d/uvc-glove.glb').then(g=>{
  gloves.clear();
  for(const sd of [-1,1]){
   const gm=g.scene.clone(true);
   const bb=new T.Box3().setFromObject(gm);
   const sz=bb.getSize(new T.Vector3()).y||1;
   gm.scale.setScalar(.34/sz);
   gm.position.set(sd*.30,-.34,-.78);
   gm.rotation.set(-.5,sd*.35,sd*.2);
   gloves.add(gm);}
 }).catch(e=>console.error('V27 POV glove fallback',e));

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
    const rows=[['Record','record'],['Style','style'],['OVR','ovr'],
     ['Height','heightFmt'],['Reach','reachFmt'],['Gym','gym']];
    ov.innerHTML='<div style="color:#fff;text-align:center">'
     +'<b style="letter-spacing:.2em">TALE OF THE TAPE</b>'
     +'<div style="display:grid;grid-template-columns:1fr auto 1fr;gap:.35rem .6rem;margin-top:.5rem"></div></div>';
    const grid=ov.querySelector('div div');
    const cell=(txt,bold)=>{const d=document.createElement('div');
     d.textContent=txt;if(bold)d.style.fontWeight='900';grid.appendChild(d);};
    cell(cfg.names[0],true);cell('VS',true);cell(cfg.names[1],true);
    for(const [label,key] of rows){
     const a=cfg.intro[0]?.[key],b=cfg.intro[1]?.[key];
     const num=v=>parseFloat(String(v).replace(/[^0-9.]/g,''));
     const edge=Number.isFinite(num(a))&&Number.isFinite(num(b))&&num(a)!==num(b)
      ?(num(a)>num(b)?0:1):-1;
     cell((edge===0?'● ':'')+(a??'—'));cell(label);cell((b??'—')+(edge===1?' ●':''));}}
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
  // Director camera (original V10 broadcast values) + intro
  // spotlight/dimming + camera-side fence/banner hiding.
  const portrait=camera.aspect<1;
  const camPos=new T.Vector3(),camLook=new T.Vector3(0,1,0);
  let dim=1,spotSide=-1;
  if(phase==='intro'){
   const st=introStage(introT);
   // Intro positions: corners -> spot -> tape -> faceoff.
   const spots=[[-2.35,1.36],[2.35,-1.36]];
   const corners=[[-2.68,1.55],[2.68,-1.55]];
   fighters.forEach((f,i)=>{
    if(st.k==='intro0'||st.k==='intro1'){
     const subj=st.k==='intro0'?0:1;
     const p=i===subj?spots[i]:corners[i];
     f.target.set(p[0],0,p[1]);}
    else if(st.k==='faceoff')f.target.set(i?.55:-.55,0,0);
    else if(st.k==='tape')f.target.set(corners[i][0]*.7,0,corners[i][1]*.7);
    else f.target.set(corners[i][0],0,corners[i][1]);});
   if(st.k==='intro0'||st.k==='intro1'){
    const subject=st.k==='intro0'?0:1,viewer=1-subject;
    dim=.4;spotSide=subject;
    const vp=fighters[viewer].group.position,sp=fighters[subject].group.position;
    camPos.set(vp.x,1.62,vp.z);camLook.set(sp.x,1.45,sp.z);
    gloves.visible=true;
    gloves.position.copy(camera.position);
    gloves.quaternion.copy(camera.quaternion);
    gloves.children.forEach((g,i)=>{
     g.position.y=(g.userData.baseY??(g.userData.baseY=g.position.y))
      +Math.sin(now/280+i*2)*.025;});}
   else{gloves.visible=false;
    dim=st.k==='arena'?.85:1;
    const dist=(st.k==='arena'?13:st.k==='faceoff'?5.6:7.6)*(portrait?1.25:1);
    const yaw=.5+Math.sin(now/9000)*.15,pitch=st.k==='arena'?.5:.3;
    camPos.set(Math.sin(yaw)*Math.cos(pitch)*dist,Math.sin(pitch)*dist+1,
     Math.cos(yaw)*Math.cos(pitch)*dist);
    camLook.set(0,1,0);}}
  else{
   gloves.visible=false;
   const state=events[eventIdx]?.state||'distance';
   const ground=['guard','top','mount','back','ground'].includes(state);
   const clinch=['clinch','cage'].includes(state);
   // Broadcast yaw .5 pitch .30 dist 7.6; action 6.2, clinch 6.4,
   // ground pitch .62 dist 7.0. Gentle director drift, fighters
   // face each other across frame.
   const yaw=.5+Math.sin(now/14000)*.18;
   const pitch=ground?.62:clinch?.34:.30;
   const dist=(ground?7.0:clinch?6.4:6.2)*(portrait?1.3:1);
   camPos.set(Math.sin(yaw)*Math.cos(pitch)*dist,Math.sin(pitch)*dist+.8,
    Math.cos(yaw)*Math.cos(pitch)*dist);
   camLook.set(0,ground?.55:1.0,0);}
  camera.position.lerp(camPos,clamp(dt*2.6,0,1));
  camera.lookAt(camLook);
  // Lighting dim + spotlight pool/cone on introduced fighter.
  hemi.intensity=1.7*dim;
  arenaLights.forEach(({l,base})=>l.intensity=base*dim);
  if(venue.crowd)venue.crowd.material.color.setScalar(.35+.65*dim);
  if(spotSide>=0){
   const sp=fighters[spotSide].group.position;
   venue.spot.intensity=260;venue.spot.target.position.set(sp.x,1,sp.z);
   venue.cone.material.opacity=.16;venue.cone.position.set(sp.x,3.6,sp.z);
   venue.pool.material.opacity=.35;venue.pool.position.set(sp.x,.03,sp.z);}
  else{venue.spot.intensity=0;venue.cone.material.opacity=0;venue.pool.material.opacity=0;}
  // Hide camera-side fence sectors + banners (original cos rules).
  const camDir=camera.position.clone().setY(0).normalize();
  venue.fencePanels.forEach(panel=>{
   const n=new T.Vector3(Math.sin(panel.userData.angle),0,Math.cos(panel.userData.angle));
   panel.material.opacity=n.dot(camDir)>.55?.06:.5;});
  venue.glbFence.forEach(o=>{
   const wp=new T.Vector3();o.getWorldPosition(wp);wp.y=0;
   if(wp.lengthSq()>.01)o.visible=wp.normalize().dot(camDir)<=.55;});
  venue.banners.forEach(b=>{
   const n=new T.Vector3(Math.sin(b.userData.angle),0,Math.cos(b.userData.angle));
   b.visible=n.dot(camDir)<=.86;});
  renderer.render(scene,camera);});
 return {fighters,ctrl,showEvent,setPlaying};}
