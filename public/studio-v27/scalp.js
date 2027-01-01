import * as T from 'three'

// Measure the cranium above the ears before posing. The coordinates follow
// the skin through every pose, including head turns and grappling.
export function fitScalp(model,box,frame){
 const h=box.max.y-box.min.y, top=box.max.y
 const skull=new T.Box3(),p=new T.Vector3(),meshes=[]
 model.traverse(m=>{
   if(!m.isSkinnedMesh)return
   meshes.push(m)
   for(let i=0;i<m.geometry.attributes.position.count;i++){
     m.getVertexPosition(i,p).applyMatrix4(m.matrixWorld)
     if(p.y>top-.047*h)skull.expandByPoint(p)
   }
 })
 const c=skull.getCenter(new T.Vector3()),s=skull.getSize(new T.Vector3())
 const uniforms={mouthFit:{value:new T.Vector3(frame.mouth,frame.chin,frame.width)},jawColor:{value:new T.Color()},jawStyle:{value:new T.Vector3()},buzzBase:{value:new T.Color()},buzzTip:{value:new T.Color()},buzzFit:{value:new T.Vector3()}}
 for(const m of meshes){
   const count=m.geometry.attributes.position.count
   const a=new T.BufferAttribute(new Float32Array(count*3),3)
   for(let i=0;i<count;i++){
     m.getVertexPosition(i,p).applyMatrix4(m.matrixWorld)
     p.sub(frame.origin)
     a.setXYZ(i,p.dot(frame.right)/frame.unit,-p.y/frame.unit,p.dot(frame.front)/frame.unit)
   }
   m.geometry.setAttribute('scalpCoord',a)
   for(const mat of [].concat(m.material)){
     const before=mat.onBeforeCompile,key=mat.customProgramCacheKey()
     mat.onBeforeCompile=shader=>{
       before.call(mat,shader)
       Object.assign(shader.uniforms,uniforms)
       shader.vertexShader='attribute vec3 scalpCoord; varying vec3 scalp;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nscalp=scalpCoord;')
       shader.fragmentShader=`varying vec3 scalp;
uniform vec3 mouthFit; uniform vec3 jawColor,jawStyle; uniform vec3 buzzBase,buzzTip,buzzFit;
float follicle(vec3 p){
 p=fract(floor(p)*vec3(.1031,.1030,.0973));
 p+=dot(p,p.yzx+33.33);
 return fract((p.x+p.y)*p.z);
}
`+shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
if(jawStyle.x>0.5 && scalp.y>mouthFit.x-30. && scalp.y<mouthFit.y+8. && scalp.z>0.){
 float x=abs(scalp.x-mix(jawStyle.y,jawStyle.z,smoothstep(mouthFit.x,mouthFit.y-8.,scalp.y))*smoothstep(6.,44.,scalp.z))/mouthFit.z;
 float y=.100+(scalp.y-mouthFit.x)*.030/(mouthFit.y-mouthFit.x);
 float z=scalp.z/60.;
 float id=jawStyle.x;
 float grain=follicle(scalp*vec3(2.16,1.8,2.1));
 float line=.115-.025*pow(min(1.,x),1.65);
 float jaw=smoothstep(line-.003,line+.002,y)*smoothstep(.07,.38,z)*(1.-smoothstep(.120,.146,y));
 float cheek=smoothstep(.11,.39,x)*(1.-smoothstep(.78,1.08,x));
 float lip=1.-smoothstep(.0018,.0044,abs(y-(.093+.004*smoothstep(.12,.45,x)+.001*(1.-smoothstep(0.,.07,x)))));
 float mustache=lip*(1.-smoothstep(.32,.48,x))*smoothstep(.56,.81,z);
 float chin=smoothstep(.107,.115,y)*(1.-smoothstep(.129,.144,y))*smoothstep(.51,.80,z);
 float sideburn=cheek*smoothstep(.076,.097,y)*(1.-smoothstep(.102,.124,y))*smoothstep(.04,.29,z);
 float ring=1.-smoothstep(.032,.09,abs(x-.32));
 float bridge=ring*smoothstep(.092,.1,y)*(1.-smoothstep(.113,.12,y));
 float soul=(1.-smoothstep(.06,.145,x))*(1.-smoothstep(.003,.008,abs(y-.111)));
 float mask=max(jaw,mustache);
 float corner=smoothstep(.22,.43,x)*smoothstep(.096,.105,y)*(1.-smoothstep(.115,.137,y))*smoothstep(.36,.70,z);
 float underLip=smoothstep(.103,.115,y)*(1.-smoothstep(.127,.142,y))*smoothstep(.43,.75,z);
 float fill=max(corner,underLip);
 
 if(id==3.)mask=max(mustache,jaw*smoothstep(.001,.009,y-line));
 if(id==4.||id==5.||id==19.)mask=max(mask,max(fill,chin));
 if(id==5.)mask=max(mask,max(sideburn*smoothstep(.58,.82,x),bridge));
 if(id==19.)mask=max(mask,sideburn*smoothstep(.08,.108,y));
 if(id==6.)mask=chin*(1.-smoothstep(.25,.39,x));
 if(id==7.)mask=max(chin,jaw*(1.-smoothstep(.45,.75,x)));
 if(id==8.)mask=max(mustache,chin*(1.-smoothstep(.16,.30,x)));
 if(id==9.)mask=max(soul,max(mustache,chin*smoothstep(.108,.124,y)));
 if(id==10.){
    float balbo=smoothstep(.113,.116,y+.024*x*x)*(1.-smoothstep(.129,.137,y+.041*x*x))*smoothstep(.28,.62,z)*(1.-smoothstep(.55,.72,x));
    mask=max(mustache,max(soul,balbo));
 }
 if(id==11.)mask=max(bridge,max(mustache,chin*(1.-smoothstep(.31,.42,x))));
 if(id==12.)mask=jaw*(1.-smoothstep(.006,.012,abs(y-(.121-.03*x*x))));
 if(id==13.)mask=max(jaw,sideburn);
 if(id==14.)mask=soul;
 if(id==15.)mask=mustache;
 if(id==16.)mask=max(mustache,(1.-smoothstep(.001,.004,abs(y-.096+.04*(x-.36))))*smoothstep(.28,.37,x)*(1.-smoothstep(.46,.53,x)));
 if(id==17.)mask=max(mustache,bridge);
 if(id==18.)mask=sideburn*smoothstep(.42,.65,x);
 float lips=1.-smoothstep(.8,1.13,length(vec2(x/.39,(y-.101)/.0063)));
 if(id==5.||id==4.||id==19.)mask*=smoothstep(.089-.009*x,.092-.008*x,y);
 
 mask*=1.-lips;
 mask*=smoothstep(.075,.084,y)*(1.-smoothstep(.129,.137,y));
 float alpha=id==1.?.37:id==2.?.62:.94;
 diffuseColor.rgb=mix(diffuseColor.rgb,jawColor*(.55+grain)+vec3(.009*grain),alpha*mask*(.69+.31*grain));
}
if(buzzFit.x>0.5 && scalp.y<130.){
 vec3 p=scalp/vec3(50.,1000.,61.);
 float side=abs(p.x);
 float face=smoothstep(.44,.81,p.z);
 float nape=1.-smoothstep(-.87,-.23,p.z);
 float temple=.014*smoothstep(.19,.38,p.z)*(1.-smoothstep(.39,.57,p.z));
 float edge=mix(.054,mouthFit.x<98.?.029:.035,face)-.005*smoothstep(.37,.77,side)*face+.048*nape+temple;
 
 if(buzzFit.x==7.)edge-=.017*(1.-face);
 if(buzzFit.x==3.)edge-=.019*(1.-face);
 if(buzzFit.x==4.)edge+=.009*(1.-face);
 if(buzzFit.x==5.)edge-=.009*(1.-face);
 if(buzzFit.x==6.)edge-=.018*smoothstep(.04,.4,p.z)*(1.-face);
 
 float grain=follicle(p*vec3(98.,1700.,110.));
 float fine=follicle(p*vec3(175.,3200.,210.));
 float depth=edge-p.y+(grain-.5)*.0017;
 float fade=mix(.031,.004,face);
 float cover=smoothstep(-.001,fade,depth)*buzzFit.z;
 if(buzzFit.x==7.)cover*=1.-smoothstep(buzzFit.y*.56,buzzFit.y,side);
 vec3 hue=mix(buzzBase,buzzTip,smoothstep(.020,.052,depth));
 vec3 fiber=hue*(.58+.7*grain+.46*fine)+vec3(.008*grain);
 diffuseColor.rgb=mix(diffuseColor.rgb,fiber,cover*(.77+.20*fine));
}`)
     }
     mat.customProgramCacheKey=()=>key+'-scalp1'
     mat.needsUpdate=true
   }
 }
 return data=>{
   uniforms.jawColor.value.set(data.beardColor||'#241710')
   uniforms.jawStyle.value.set(data.beardID||0,frame.lipX,frame.chinX)
   uniforms.buzzBase.value.set(data.color)
   uniforms.buzzTip.value.set(data.color)
   uniforms.buzzFit.value.set(data.hair==='Bald'?0:data.hair==='High fade'?3:data.hair==='Low fade'?4:data.hair==='Mid fade'?5:data.hair==='Temple fade'?6:['Dragon crest','Liberty spikes','Mohawk','Wide mohawk'].includes(data.hair)?7:1,data.hair==='Wide mohawk'?.62:.34,.94)
 }
}
