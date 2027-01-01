import * as T from 'three'
import {drawKit,bottoms,suits} from './womensGear.js?v=25'
import {equipment} from './fightEquipment.js'
const vec=()=>new T.Vector3()
// Freeze the coordinates in the T-pose so the pattern follows the skeleton.
export function cloth(meshes,bones,box,slot){
 const men=slot==='men'
 const baseHem=({58418:.347,56936:.366,55882:.345,12441:.327,11177:.362})[meshes[0].geometry.attributes.position.count]||.35
 const hipWidth=({58418:.129,56936:.116,55882:.125,12441:.158,11177:.146})[meshes[0].geometry.attributes.position.count]||.139
 // Waist, hem, underband, shoulder, torso half-width and hip half-width in standing height.
 const fit=({W_Athletic:[.585,.437,.659,.84,.107,.126],W_Muscular:[.596,.431,.66,.838,.112,.121],W_Powerhouse:[.603,.396,.656,.853,.126,.134]})[slot]

 const hip=(bones.Hips||bones.Hip).getWorldPosition(vec())
 const shoulder=(bones.LeftArm||bones.L_Upperarm).getWorldPosition(vec())
 const top=Math.max(.14,shoulder.y-hip.y),floor=box.min.y
 const textures=[false,true].map(()=>{
   const canvas=document.createElement('canvas');canvas.width=960;canvas.height=1200
   const t=new T.CanvasTexture(canvas);t.colorSpace=T.SRGBColorSpace
   return t
 })
 const params={garment:{value:new T.Vector4()},topBase:{value:new T.Color()},legBase:{value:new T.Color()},kitF:{value:textures[0]},kitB:{value:textures[1]},limits:{value:new T.Vector4()},mode:{value:new T.Vector3()}}
 for(const m of meshes){
   const {position,skinIndex,skinWeight}=m.geometry.attributes
   const attr=new T.BufferAttribute(new Float32Array(position.count*4),4)
   const p=vec()
   for(let i=0;i<position.count;i++){
     m.getVertexPosition(i,p).applyMatrix4(m.matrixWorld).sub(hip)
     let arm=0
     for(let j=0;j<4;j++){
       const name=m.skeleton.bones[skinIndex.getComponent(i,j)]?.name||''
       if(/arm|hand|finger|thumb|index|pinky/i.test(name))arm+=skinWeight.getComponent(i,j)
     }
     attr.setXYZW(i,p.x,p.y,p.z,arm)
   }
   m.geometry.setAttribute('kitP',attr)
   for(const mat of [].concat(m.material)){
     const old=mat.onBeforeCompile,cache=mat.customProgramCacheKey()
     mat.onBeforeCompile=s=>{
       old.call(mat,s)
       Object.assign(s.uniforms,params)
       s.vertexShader='attribute vec4 kitP; varying vec4 kp;\n'+s.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nkp=kitP;')
       s.fragmentShader='uniform vec3 topBase,legBase; uniform vec4 garment; varying vec4 kp;uniform sampler2D kitF,kitB; uniform vec4 limits;uniform vec3 mode;\n'+s.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
       {
       float waist=garment.x;
       bool dark=diffuseColor.r<.033 && diffuseColor.r<diffuseColor.b*2.0+.006;
       bool fitted=garment.w>.5;
       float collar=limits.y-.024*(1.-smoothstep(.024,.072,abs(kp.x)));
       bool upper=mode.x>0.&&kp.y>=limits.x && kp.y<=(mode.x>220.?collar:limits.y);
       bool lower=limits.w>0.&&kp.y<waist && kp.y>limits.z;
       if(fitted && dark && kp.y>waist+.02 && kp.y<limits.y+.015)upper=true;
       if((upper||lower)&&kp.w<.5){
         float y=upper?mix(mode.x,40.,clamp((kp.y-limits.x)/(limits.y-limits.x),0.,1.)):mix(250.,250.+limits.w,(waist-kp.y)/(waist-limits.z));
         float side=kp.z>0.?1.:-1.;
         float x=240.+clamp(side*kp.x/(upper?mode.y:garment.y),-1.,1.)*(upper?94.:103.);
         if(lower&&y>320.){
           float gap=smoothstep(320.,250.+limits.w,y)*(limits.w>240.?50.:14.);
           x=240.+sign(x-240.)*(gap+abs(x-240.)*(1.-gap/120.));
         }
         vec2 uv=vec2(x/480.,1.-y/600.);
         vec4 pigment=side>0.?texture2D(kitF,uv):texture2D(kitB,uv);
         if((fitted && dark) || lower || mode.x>220.)diffuseColor.rgb=upper?topBase:legBase;
         if(!upper||mode.x<220.||abs(kp.x)>.035||y>55.)
           diffuseColor.rgb=mix(diffuseColor.rgb,pigment.rgb,smoothstep(.55,.98,pigment.a));
       }
       }`)
     }
     mat.customProgramCacheKey=()=>cache+'-garment25'
     mat.needsUpdate=true
   }
 }
 const hardware=equipment(meshes,bones,box)
 let lastDesign,lastLogo
 return {draw(state,logo){
   const {hair,color,ped,logoData,...choice}=state
   const design=JSON.stringify(choice)
   if(lastDesign===design&&lastLogo===logo)return
   lastDesign=design;lastLogo=logo
   const d=(state.suit?suits:bottoms).find(x=>x.id===(state.suit||state.bottom))||{length:state.bottom?.startsWith('box')?179:146}
   const shirt=!men||state.suit.startsWith('gi')||state.suit.startsWith('sambo')
   const bra=state.suit?state.suit.startsWith('kick'):state.top.startsWith('bra')
   const waist=fit?fit[0]-hip.y:men?.054:.053
   const length=men?(d.length>240?.50:state.suit.startsWith('sambo')?.163:state.bottom.startsWith('thai')?.162:state.bottom.startsWith('box')?.247:.205):d.length*.00106
   const end=d.length>240?floor-hip.y+.055:Math.min(waist-length,fit?fit[1]-hip.y:men?baseHem-hip.y+floor:0)
   hardware.draw({...state,women:!men,waist:waist+hip.y-floor,end:end+hip.y-floor},logo)
   params.limits.value.set(bra?(fit?fit[2]-hip.y:top*.43):waist,fit?fit[3]-hip.y:Math.max(top+.05,.842-hip.y+floor),end,state.bottom||state.suit?d.length:0)
   const width=fit?fit[4]:Math.max(.088,Math.abs(shoulder.x-hip.x)*.9)
   params.mode.value.set(!shirt?0:bra?206:230,men?Math.max(.115,width):width,!shirt||bra?0:1)
   params.garment.value.set(waist,fit?fit[5]:men?hipWidth:width,0,fit?1:0)
   for(const [uniform,key] of Object.entries({topBase:'upper',legBase:'lower'}))params[uniform].value.set(state[key])
   textures.forEach((t,i)=>{if(state.suit||state.bottom)drawKit(t.image.getContext('2d'),state,!!i,logo);t.needsUpdate=true})
 },release(){hardware.release();textures.forEach(t=>t.dispose())}}
}

