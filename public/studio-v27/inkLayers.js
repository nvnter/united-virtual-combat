import * as T from 'three'
import {tattoos,paint} from './TattooCollection.js?v=130'
export function inkLayers(getLayers){
const slots=Array.from({length:4},()=>{const c=document.createElement('canvas');c.width=c.height=512;const tex=new T.CanvasTexture(c);tex.colorSpace=T.SRGBColorSpace;return {c,tex,rect:new T.Vector4(),side:1,enabled:0};});
function redraw(){const layers=getLayers();slots.forEach((s,i)=>{const l=layers[i];s.enabled=l?1:0;if(l){paint(s.c.getContext('2d'),tattoos.find(t=>t.id===l.design),{...l,size:1});const name=/^(art-|ink-4-(0|5|10)$)/.test(l.design);s.rect.set(l.x+(name?(s.bias||0)*l.side:0),l.y,l.width*(name?s.ratio||1:1),l.height);s.side=l.side;s.tex.needsUpdate=true;}if(s.uniforms){s.uniforms.enabled.value=s.enabled;s.uniforms.side.value=s.side;}});}
function patch(m,box){const old=m.material;const list=Array.isArray(old)?old:[old];const size=box.getSize(new T.Vector3()),mid=box.getCenter(new T.Vector3());const matrix=m.matrixWorld.clone();
const p=new T.Vector3(),bounds=new T.Box3()
for(let i=0;i<m.geometry.attributes.position.count;i++){
 m.getVertexPosition(i,p).applyMatrix4(matrix)
 if(Math.abs(p.x-mid.x)<size.y*.1&&p.y>box.min.y+.69*size.y&&p.y<box.min.y+.8*size.y)bounds.expandByPoint(p)
}
const spine=m.skeleton.bones.find(b=>/^(mixamorig:?)?Spine(2|02)$/.test(b.name))
for(const slot of slots){slot.ratio=size.y/size.x;slot.bias=spine?(spine.getWorldPosition(p).x-mid.x)/size.x:0}
redraw()
const chestZ=bounds.isEmpty()?mid.z:bounds.getCenter(p).z;
m.material=list.map(original=>{const mat=original.clone();mat.onBeforeCompile=shader=>{shader.uniforms.inkMatrix={value:matrix};shader.uniforms.inkBounds={value:new T.Vector4(mid.x,box.min.y,Math.max(size.x,.001),Math.max(size.y,.001))};shader.uniforms.inkMidZ={value:chestZ};let decl='',code='';slots.forEach((s,i)=>{const u=s.uniforms??={enabled:{value:s.enabled},side:{value:s.side}};shader.uniforms['inkTex'+i]={value:s.tex};shader.uniforms['inkRect'+i]={value:s.rect};shader.uniforms['inkOn'+i]=u.enabled;shader.uniforms['inkSide'+i]=u.side;decl+=`uniform sampler2D inkTex${i}; uniform vec4 inkRect${i}; uniform float inkOn${i},inkSide${i};\n`;code+=`{vec2 p=vec2((inkPos.x-inkBounds.x)/inkBounds.z*inkSide${i},(inkPos.y-inkBounds.y)/inkBounds.w); vec2 uv=(p-inkRect${i}.xy)/inkRect${i}.zw+0.5; if(inkOn${i}>0.5 && (inkPos.z-inkMidZ)*inkSide${i}>0. && all(greaterThanEqual(uv,vec2(0.))) && all(lessThanEqual(uv,vec2(1.)))) {vec4 a=texture2D(inkTex${i},uv); diffuseColor.rgb=mix(diffuseColor.rgb,a.rgb,a.a);}}\n`;});shader.vertexShader='uniform mat4 inkMatrix; varying vec3 inkPos;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\ninkPos=(inkMatrix*vec4(position,1.)).xyz;');shader.fragmentShader='varying vec3 inkPos; uniform vec4 inkBounds; uniform float inkMidZ;\n'+decl+shader.fragmentShader.replace('#include <map_fragment>','#include <map_fragment>\n'+code);};mat.customProgramCacheKey=()=> 'uvc-ink-fit-v1';return mat;});if(!Array.isArray(old))m.material=m.material[0];}
return {patch,redraw,dispose:()=>slots.forEach(s=>s.tex.dispose())}
}