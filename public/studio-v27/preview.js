import {remember,restore,savePedigree} from './fighterMemory.js'
import {panels} from './panels.js?v=132'
import * as T from 'three'
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js'
import Controller from './UVCFighterRigController.js?v=271'
import {editor,defaults} from './groom.js?v=120'
import {bind} from './retarget.js?v=25'
const $=id=>document.getElementById(id),stage=$('stage'),body=$('body'),style=$('style'),move=$('move'),pause=$('pause')
const moves={A:['Combo1232','Test combo','Boxing · Four-punch combination'],B:['QuestionMarkKick','Test kick','Muay Thai / Kickboxing · Question mark kick'],C:['DoubleLegShoot','Test takedown','Jiu-Jitsu / Sambo · Double-leg entry']}

import {read,selection,choose} from './looks.js'
const saved=selection()
restore('men',body,saved.body)
function loadPedigree(){
 const ped=read(body.value,'ped')??(saved.body===body.value?saved.ped:null)
 style.value=Object.hasOwn(moves,ped)?ped:'A'
}
loadPedigree()
let resetPose=()=>{}
function fail(e){console.error(e);$('status').textContent='Preview unavailable';$('note').textContent=e.message+' · Reload to retry.';move.disabled=pause.disabled=true}
async function start(){
 const scene=new T.Scene(),camera=new T.PerspectiveCamera(28,1,.01,15),renderer=new T.WebGLRenderer({antialias:true,alpha:true})
 renderer.setPixelRatio(Math.min(devicePixelRatio,innerWidth<760?1.5:2))
 stage.append(renderer.domElement)
 const loader=new GLTFLoader(),ctrl=new Controller({rootMotion:false})
 const ready=ctrl.preload()
 let model,update,paused=false,angle=.15,view=0,drag,dirty=true,serial=0
 scene.add(new T.HemisphereLight(0xfff7ed,0xb6c8ee,1.45))
 for(const [x,y,z,c,p] of [[3,4,4,0xffefdf,2.25],[-3,2,-3,0xb4cdff,3.8],[2,1,-2,0xffd9ab,2.4]]){
 const l=new T.DirectionalLight(c,p);l.position.set(x,y,z);scene.add(l)}
 for(const [a,b,c] of [[0,.37,0x333b43],[.37,.373,0xd8f35b]]){
 const disk=new T.Mesh(new T.RingGeometry(a,b,96),new T.MeshBasicMaterial({color:c}));disk.rotation.x=-Math.PI/2;disk.position.y=-.003;scene.add(disk)}
 function resize(){const w=stage.clientWidth,h=stage.clientHeight;camera.aspect=w/h;camera.updateProjectionMatrix();renderer.setSize(w,h);dirty=true}
 new ResizeObserver(resize).observe(stage);resize()
 let armSide=0,placing=false,portrait=false,facePoint=new T.Vector3()
 function portraitPose(){
   resetPose()
   model.updateMatrixWorld(true)
   model.traverse(b=>{
     if(!b.isBone)return
     if(/^(mixamorig:?)?head$/i.test(b.name))b.getWorldPosition(facePoint)
     if(!/^(mixamorig)?(LeftArm|RightArm|L_Upperarm|R_Upperarm)$/.test(b.name))return
     const fore=b.children.find(o=>/Forearm/i.test(o.name))
     if(!fore)return
     const v=fore.getWorldPosition(new T.Vector3()).sub(b.getWorldPosition(new T.Vector3())).normalize()
     const q=b.parent.getWorldQuaternion(new T.Quaternion())
     const direction=new T.Vector3(Math.sign(v.x)*.3,-.95,.09).normalize()
     b.quaternion.premultiply(q.clone().invert().multiply(new T.Quaternion().setFromUnitVectors(v,direction)).multiply(q))
   })
   model.updateMatrixWorld(true)
   const frame=model.userData.faceCenter
   if(frame)frame(facePoint)
 }
 function focus(n){
   armSide=0
   if(placing||portrait){placing=portrait=false;if(update)update()}
   if(n===1&&model){portrait=true;portraitPose()}
   view=n;document.querySelectorAll('nav button').forEach((b,i)=>b.classList.toggle('active',i===n));dirty=true}
 document.querySelectorAll('nav button').forEach((b,i)=>b.onclick=()=>{if(i===3){angle+=Math.PI;dirty=true}else focus(i)})
 document.querySelectorAll('[data-yaw]').forEach(btn=>btn.onclick=()=>{
   angle=Number(btn.dataset.yaw)*Math.PI/180;focus(1)
 })
 const canvas=renderer.domElement
 canvas.onpointerdown=e=>{drag=e.clientX;canvas.setPointerCapture(e.pointerId)}
 canvas.onpointermove=e=>{if(drag!=null){angle+=(e.clientX-drag)*.013;drag=e.clientX;dirty=true}}
 canvas.onpointerup=canvas.onpointercancel=()=>drag=null
 function play(){if(portrait||placing)focus(0);paused=false;pause.textContent='Pause';dirty=true}
 function select(){
 const [,label,note]=moves[style.value];move.textContent=label
 if(!model||style.disabled&&update)return
 ctrl.removeFighter('preview')
 resetPose()
 choose(body.value,style.value)
 remember('men',body.value)
 savePedigree(body.value,style.value)
 const fighter=ctrl.spawnFighter({id:'preview',pedigree:style.value})
 update=bind(fighter.model,ctrl._template,model)
 $('note').textContent=note
 $('status').textContent='Rig ready'
 move.disabled=pause.disabled=false;play()
 }
 function dispose(m){m.userData.releaseLogo?.();m.userData.releaseInk?.();m.userData.releaseFabric?.();m.traverse(o=>{if(o.isMesh){o.geometry.dispose();for(const v of Object.values(o.material))if(v?.isTexture)v.dispose();o.material.dispose();o.skeleton?.dispose()}})}
 const groom=editor(()=>{angle=0;focus(1)},()=>{angle=.15;focus(0)})
 let applied=[]
 const setup=panels({
   aim(n,yaw,side=0){angle=yaw;focus(n);armSide=side;if(n===2){placing=true;portraitPose()}},
   change(key,data,image){
     if(key==='gear'){
       resetPose()
       model.userData.setKit(data,image)
       update()
     }else if(key==='arms')model.userData.setArms(data)
     else model.userData.setInk(data)
     if(!applied.includes(key))applied.push(key)
     if(key==='arms'&&!Object.keys(data).length)applied=applied.filter(k=>k!=='arms')
     if(key==='ink'&&!data.length)applied=applied.filter(k=>k!=='ink')
     $('look').textContent=applied.length?'Applied · '+applied.join(' / '):'Original model'
     $('toggle').hidden=!applied.length
     dirty=true
   }
 })
 let original=false
 $('toggle').onclick=()=>{original=!original;swap()}
 async function swap(){
 const token=++serial;groom();setup()
 choose(body.value,style.value)
 const looks=Object.fromEntries(['hair','ink','arms','gear'].map(k=>[k,read(body.value,k)]))
 applied=Object.keys(looks).filter(k=>looks[k])
 $('look').textContent=applied.length?'Applied · '+applied.join(' / '):'Original model'
 $('toggle').hidden=!applied.length
 $('toggle').textContent=original?'Show edits':'Show original'
 

 move.disabled=pause.disabled=true;style.disabled=true
 $('status').textContent='Loading…'
 if(model){scene.remove(model);dispose(model);model=update=null}
 try{
 const [g]=await Promise.all([loader.loadAsync('./assets/'+body.value+'.glb'),ready])
 if(token!==serial){dispose(g.scene);return}
 const next=g.scene,rest=[]
 next.scale.setScalar(1/new T.Box3().setFromObject(next).getSize(new T.Vector3()).y)
 next.traverse(b=>{
   if(b.isBone)rest.push([b,b.quaternion.clone()])
   if(b.isSkinnedMesh){b.frustumCulled=false;b.material.side=T.DoubleSide}
 })
 if(!original)await (await import('./dress.js?v=270')).dress(next,{...looks,hair:looks.hair||defaults})
 if(token!==serial){dispose(next);return}
 model=next
 if(!original)setup(body.value,looks)
 if(!original)groom(body.value,looks.hair||defaults,data=>{
   model.userData.setHair(data);if(!portrait)focus(1)
   dirty=true
   if(!applied.includes('hair'))applied.unshift('hair')
   $('look').textContent='Applied · '+applied.join(' / ')
   $('toggle').hidden=false
 })
 resetPose=()=>{
   next.position.y=0
   for(const [b,q] of rest)b.quaternion.copy(q)
   next.updateMatrixWorld(true)
 }
 scene.add(model);focus(0);style.disabled=false;select()
 }catch(e){if(token===serial)fail(e)}finally{if(token===serial)style.disabled=false}
 }
 style.onchange=select;body.onchange=()=>{original=false;loadPedigree();swap()}
 pause.onclick=()=>{if(placing||portrait){play();return}if(paused)play();else{paused=true;pause.textContent='Resume'}}
 move.onclick=()=>{focus(0);play();ctrl.triggerMove('preview',moves[style.value][0],{speed:.7,loop:false})}
 let last=0
 renderer.setAnimationLoop(now=>{
 if(!update||(paused||placing||portrait)&&!dirty)return
 if(!paused&&!placing&&!portrait){ctrl.update(Math.min(.07,(now-last)/1000));update()}
 last=now;dirty=false
 const tall=portrait&&($('beard').value==='Long beard'||['Dragon crest','Afro round','Tall afro','High locs','Viking knot','Top knot','Double bun','Liberty spikes'].includes($('hair').value))
 const d=armSide?Math.max(1.34,1.03/camera.aspect):Math.max([2.85,tall?.96:.81,1.7][view],[1.96,.57,1.35][view]/camera.aspect)
 const y=armSide?.645:portrait?facePoint.y+(model.userData.faceCenter?($('beard').value==='Long beard'?-.012:tall?.018:.009):.039):[.51,.90,.68][view];const x=armSide?armSide*.167:portrait?facePoint.x:0,z=portrait?facePoint.z:0
 const rotation=angle-(portrait?model.userData.faceYaw||0:0)
 camera.position.set(x-Math.sin(rotation)*d,y,z+Math.cos(rotation)*d);camera.lookAt(x,y,z)
 renderer.render(scene,camera)
 })
 window.addEventListener("pageshow",e=>{if(e.persisted)location.reload()});await swap()
 if(location.hash==='#hair'&&!$('edit').disabled)$('edit').click()
}
start().catch(fail)
