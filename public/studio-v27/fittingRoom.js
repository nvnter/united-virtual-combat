import * as T from 'three'
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js'
import Controller from './UVCFighterRigController.js?v=271'
import {bind} from './retarget.js?v=25'
import {headProfile} from './hairMesh.js?v=270'
import {womensCut} from './womensHair.js?v=270'
import {cloth} from './tailoring.js'
const vec=()=>new T.Vector3()
const moves={A:'Combo1232',B:'QuestionMarkKick',C:'DoubleLegShoot'}

function dispose(model){
 const resources=new Set()
 model?.traverse(m=>{
  if(!m.isMesh)return
  resources.add(m.geometry);resources.add(m.skeleton)
  for(const material of [].concat(m.material)){
    resources.add(material)
    for(const v of Object.values(material))if(v?.isTexture)resources.add(v)
  }
 })
 resources.forEach(r=>r?.dispose())
}

function fittedHair(profile,state){
 if(state.hair!=='Buzz cut')return womensCut(profile,state)
 const g=new T.PlaneGeometry(1,1,64,24),points=g.attributes.position
 for(let i=0;i<=24;i++)for(let j=0;j<=64;j++){
   const t=j*Math.PI/32
   const a=i/24*(1.48-.32*Math.cos(t))
   const radius=profile.surface(t,a)+(i===24?-.014:.017)
   points.setXYZ(i*65+j,radius*Math.sin(a)*Math.sin(t),radius*Math.cos(a),radius*Math.sin(a)*Math.cos(t))
 }
 g.computeVertexNormals()
 const cap=new T.Mesh(g,new T.MeshStandardMaterial({side:T.DoubleSide,color:state.color,roughness:1}))
 profile.root.add(cap)
 return cap
}

export function room(canvas){
 const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true})
 renderer.setSize(690,780,false)
 const scene=new T.Scene(),camera=new T.PerspectiveCamera(30,690/780,.005,10)
 const ctrl=new Controller({rootMotion:false})
 scene.add(new T.HemisphereLight(0xfff6ec,0xc5dcff,1.65))
 for(const [x,y,z] of [[2,3,4],[-2,1,-2]]){
   const l=new T.DirectionalLight(0xfff4ea,2.5);l.position.set(x,y,z);scene.add(l)
 }
 let faceYaw=0,portrait=false,model,profile,kit,hair,hairKey,ped,update,rest,angle=0,zoom=0,drag,paused=false,last=0,visible=false,serial=0
 function render(){
   if(!visible||!model)return
   const target=zoom===2?profile.root.getWorldPosition(vec()):new T.Vector3(0,zoom?.67:.51,0)
   if(portrait)target.y-=.024;const d=[2.21,1.29,.64][zoom]
   camera.position.copy(target).add(new T.Vector3(Math.sin(angle)*d,0,Math.cos(angle)*d))
   camera.lookAt(target);renderer.render(scene,camera)
 }
 function loop(now){
   if(!portrait&&!paused&&visible&&update&&now-last>=32){
     ctrl.update(Math.min(.06,(now-last)/1000));update();last=now;render()
   }
 }
 canvas.onpointerdown=e=>{drag=e.clientX;canvas.setPointerCapture(e.pointerId)}
 canvas.onpointermove=e=>{if(drag!=null){angle+=(drag-e.clientX)*.014;drag=e.clientX;render()}}
 canvas.onlostpointercapture=()=>drag=null
 function clear(){
   serial++;renderer.setAnimationLoop(null)
   if(ctrl.fighters.has('fit'))ctrl.removeFighter('fit')
   model?.removeFromParent();kit?.release();dispose(model)
   kit=model=hair=profile=hairKey=ped=update=rest=null;paused=false;portrait=false;angle=zoom=0
   renderer.clear()
 }
 function refresh(state,logo){
   if(!model)return
   if(ped!==state.ped){
     if(ped)ctrl.removeFighter('fit')
     rest()
     const driver=ctrl.spawnFighter({id:'fit',pedigree:state.ped})
     const follow=bind(driver.model,ctrl._template,model)
     const turn=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),-faceYaw)
     const parentQ=new T.Quaternion()
     update=()=>{
       follow()
       if(faceYaw){
         const head=profile.head
         head.parent.getWorldQuaternion(parentQ)
         head.quaternion.premultiply(parentQ).premultiply(turn).premultiply(parentQ.invert())
         head.updateMatrixWorld(true)
       }
     }
     ped=state.ped;update()
   }
   if(hairKey!==state.hair+state.color){
     hair?.removeFromParent();dispose(hair)
     hair=fittedHair(profile,state)
     hairKey=state.hair+state.color
   }
   if(portrait)rest();kit.draw(state,logo);render()
 }
 async function open(file,slot){
   clear()
   const token=serial
   if(!file.name.toLowerCase().endsWith('.glb')||file.size>64*1024*1024)throw Error('Select a self-contained GLB up to 64 MB.')
   const manager=new T.LoadingManager()
   manager.setURLModifier(url=>{
     if(!/^(blob:|data:)/.test(url))throw Error('Embed textures in the GLB.')
     return url
   })
   const bytes=await file.arrayBuffer()
   if(new DataView(bytes).getUint32(0,true)!==0x46546c67)throw Error('Invalid GLB header.')
   const g=await new GLTFLoader(manager).parseAsync(bytes,'')
   const obj=new T.Group();obj.add(g.scene)
   try{
     if(token!==serial){dispose(obj);return}
     const bounds=new T.Box3().setFromObject(obj,true),h=bounds.getSize(vec()).y
     if(!Number.isFinite(h)||h<=0)throw Error('No usable mesh in the GLB.')
     obj.scale.setScalar(1/h);obj.position.y=-bounds.min.y/h
     obj.updateMatrixWorld(true)
     const meshes=[],bones={},pose=[]
     let count=0
     obj.traverse(m=>{
       if(m.isMesh)count+=(m.geometry.index||m.geometry.attributes.position).count/3
       if(m.isSkinnedMesh){meshes.push(m);m.frustumCulled=false}
       if(m.isBone){bones[m.name.replace(/^mixamorig:?/,'')]=m;pose.push([m,m.quaternion.clone()])}
     })
     if(!meshes.length)throw Error('No skinned mesh found. Enable auto-rig before exporting.')
     if(count>150000)throw Error('This mesh exceeds the mobile preview limit. Try 15–20k triangles.')
     const hip=bones.Hips||bones.Hip
     if(!hip||!bones.Head||!(bones.LeftArm||bones.L_Upperarm))throw Error('Rig needs Mixamo or UVC hip, head and arm names.')
     obj.position.x=-hip.getWorldPosition(vec()).x;obj.position.z=-hip.getWorldPosition(vec()).z
     obj.updateMatrixWorld(true)
     await ctrl.preload()
     if(token!==serial){dispose(obj);return}
     const box=new T.Box3().setFromObject(obj,true),cap=new T.Box3(),p=vec()
     for(const m of meshes)for(let i=0;i<m.geometry.attributes.position.count;i++){
       m.getVertexPosition(i,p).applyMatrix4(m.matrixWorld)
       if(p.y>box.max.y-.046)cap.expandByPoint(p)
     }
     faceYaw=({W_Athletic:.71,W_Muscular:0,W_Powerhouse:.30})[slot]||0
     profile=headProfile(obj,box,{origin:cap.getCenter(vec()),yaw:faceYaw})
     profile.head=bones.Head
     kit=cloth(meshes,bones,box,slot)
     rest=()=>{obj.position.y=-bounds.min.y/h;for(const [b,q] of pose)b.quaternion.copy(q);obj.updateMatrixWorld(true)}
     model=obj;scene.add(obj);renderer.setAnimationLoop(loop)
     return Math.round(count).toLocaleString()+' triangles · '+pose.length+' bones'
   }catch(e){dispose(obj);throw e}
 }
 return {open,clear,refresh,
   turn(){angle+=Math.PI;render()},
   portrait(on){portrait=on;zoom=on?2:0;angle=on?faceYaw:0;if(on)rest();else update();render()},
   show(v){visible=v;render()},pause(){paused=!paused;return paused},
   move(){paused=false;zoom=0;ctrl.triggerMove('fit',moves[ped],{speed:.75,loop:false})},
   zoom(i){zoom=i;render()}}
}
