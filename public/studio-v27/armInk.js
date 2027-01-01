import * as T from 'three'
import {printArt} from './artwork.js'
const vec=()=>new T.Vector3()
export function armInk(mesh){
 const sk=mesh.skeleton,att=mesh.geometry.attributes
 const bones={}
 sk.bones.forEach(b=>bones[b.name.replace(/^mixamorig:?/,'')]=b)
 const arms=['Left','Right'].map((side,k)=>{
   const prefix=k?'R_':'L_',sign=k?-1:1
   const joints=[bones[side+'Arm']||bones[prefix+'Upperarm'],bones[side+'ForeArm']||bones[prefix+'Forearm'],bones[side+'Hand']||bones[prefix+'Hand']]
   const [a,b,c]=joints.map(o=>o.getWorldPosition(vec()))
   const axis=c.clone().sub(a).normalize(),front=new T.Vector3(0,0,1)
   const up=vec().crossVectors(front,axis).normalize().multiplyScalar(sign)
   front.crossVectors(axis,up).normalize().multiplyScalar(sign)
   const weights=sk.bones.map(o=>joints.includes(o)&&o!==joints[2]||o.name.startsWith(prefix)&&/UpperarmTwist|Elbow|ForearmTwist/.test(o.name))
   return {a,b,c,axis,up,front,weights,len:c.distanceTo(a),elbow:b.clone().sub(a).dot(axis),sign}
 })
 const v=vec(),rel=vec(),center=vec(),delta=vec(),attr=new T.BufferAttribute(new Float32Array(att.position.count*4),4)
 for(let i=0;i<attr.count;i++){
   mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld)
   const arm=arms[v.x>0?0:1]
   let weight=0
   for(let k=0;k<4;k++)if(arm.weights[att.skinIndex.getComponent(i,k)])weight+=att.skinWeight.getComponent(i,k)
   const {a,b,c,axis,up,front,len,elbow,sign}=arm
   const t=rel.subVectors(v,a).dot(axis)
   if(t<elbow)center.lerpVectors(a,b,t/elbow)
   else center.lerpVectors(b,c,(t-elbow)/(len-elbow))
   delta.subVectors(v,center)
   weight*=1-T.MathUtils.smoothstep(delta.length()/len,.245,.33)
   delta.normalize()
   attr.setXYZW(i,delta.dot(front),delta.dot(up),(t/len+.085)/1.085,sign*weight)
 }
 mesh.geometry.setAttribute('armCoord',attr)
 const mats=[].concat(mesh.material)
 const uniforms={}
 const armSlots=['left','right'].map(side=>{
   const c=document.createElement('canvas');c.width=512;c.height=1024
   const tex=new T.CanvasTexture(c);tex.colorSpace=T.SRGBColorSpace;tex.anisotropy=4
   uniforms[side+'Ink']={value:tex}
   uniforms[side+'Turn']={value:0}
   let previous
   return {tex,draw(options={}){
     const key=JSON.stringify(options)
     if(previous===key)return
     previous=key
     const ctx=c.getContext('2d')
     ctx.clearRect(0,0,512,1024)
     uniforms[side+'Turn'].value=(options.turn||0)/360
     if(options.sleeve){
       const art=printArt(true,+options.sleeve-1,options.color,options.accent)
       if(art)ctx.drawImage(art,0,0,512,1024)
     }else{
       for(const [name,y] of [['upper',22],['lower',528]]){
         if(!options[name])continue
         const art=printArt(false,+options[name]-1,options.color,options.accent)
         if(art)ctx.drawImage(art,36,y,440,448)
       }
     }
     tex.needsUpdate=true
   }}
 })
 for(const mat of mats){
   const before=mat.onBeforeCompile,key=mat.customProgramCacheKey()
   mat.onBeforeCompile=shader=>{
     before.call(mat,shader)
     Object.assign(shader.uniforms,uniforms)
     shader.vertexShader='attribute vec4 armCoord; varying vec4 inkArm;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\ninkArm=armCoord;')
     shader.fragmentShader='varying vec4 inkArm; uniform sampler2D leftInk,rightInk; uniform float leftTurn,rightTurn;\n'+shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
 if(abs(inkArm.w)>.07 && inkArm.z>0. && inkArm.z<1.){
   float turn=inkArm.w>0.?leftTurn:rightTurn;
   float around=atan(inkArm.y,inkArm.x)/6.2831853-turn;
   float u=1.-abs(fract(around+.25)*2.-1.);
   vec2 armUV=vec2(u,1.-inkArm.z);
   vec4 pigment=inkArm.w>0.?texture2D(leftInk,armUV):texture2D(rightInk,armUV);
   float fade=smoothstep(.3,.78,abs(inkArm.w))*smoothstep(0.,.045,inkArm.z)*(1.-smoothstep(.963,1.,inkArm.z));
   diffuseColor.rgb=mix(diffuseColor.rgb,pigment.rgb,.91*pigment.a*fade);
 }`)
   }
   mat.customProgramCacheKey=()=>key+'-arms1'
   mat.needsUpdate=true
 }
 return {draw(data){armSlots[0].draw(data?.left);armSlots[1].draw(data?.right)},dispose(){armSlots.forEach(s=>s.tex.dispose())}}
}
