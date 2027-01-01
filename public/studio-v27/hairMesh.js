import * as T from 'three'
import {hairstyles} from './HairCollection.js?v=83'
const {sin,cos,PI,abs,max,min,pow}=Math, tau=PI*2
const V=(x=0,y=0,z=0)=>new T.Vector3(x,y,z)
const ramp=(a,b,x)=>T.MathUtils.smoothstep(x,a,b)

// Build a radial profile from the actual rest mesh. Only the small area above
// the brow is sampled. Reuse the profile while the editor is open.
export function headProfile(model,box,frame){
 const h=box.max.y-box.min.y, crown=new T.Box3(),faces=[]
 let bone
 model.traverse(m=>{
   if(m.isBone&&/^(mixamorig:?)?head$/i.test(m.name))bone=m
   if(!m.isSkinnedMesh)return
   const g=m.geometry,ix=g.index,points=[]
   for(let i=0;i<g.attributes.position.count;i++){
     const p=m.getVertexPosition(i,V()).applyMatrix4(m.matrixWorld)
     if(p.y>box.max.y-.047*h)crown.expandByPoint(p)
     if(p.y>box.max.y-.094*h)points[i]=p
   }
   for(let i=0;i<(ix?.count||g.attributes.position.count);i+=3){
     const a=points[ix?ix.getX(i):i],b=points[ix?ix.getX(i+1):i+1],c=points[ix?ix.getX(i+2):i+2]
     if(a&&b&&c)faces.push([a,b,c])
   }
 })
 if(!bone||crown.isEmpty())throw Error('Head profile unavailable')
 const origin=crown.getCenter(V()),size=crown.getSize(V())
 origin.copy(frame.origin)
 origin.y=box.max.y-.055*h
 const scale=V(size.x/2,.055*h,size.z/2)
 const root=new T.Group()
 root.rotation.y=frame.yaw;root.position.copy(origin);root.scale.copy(scale);root.updateMatrixWorld(true);bone.attach(root)
 const ray=new T.Ray(origin),hit=V(),rings=20,sectors=48,table=[]
 for(let i=0;i<=rings;i++){
   const a=i*1.89/rings,row=[]
   for(let j=0;j<sectors;j++){
     const t=j*tau/sectors
     ray.direction.set(sin(a)*sin(t),cos(a),sin(a)*cos(t)).multiply(scale).applyAxisAngle(V(0,1,0),frame.yaw).normalize()
     let d=0
     for(const f of faces)if(ray.intersectTriangle(f[0],f[1],f[2],false,hit))d=max(d,hit.distanceTo(origin))
     const base=ray.direction.clone().applyAxisAngle(V(0,1,0),-frame.yaw).divide(scale).length()
     row.push(d?d*base:1)
   }
   table.push(row)
 }
 function surface(t,a){
   const i=min(rings-.001,a*rings/1.89),j=((t/tau%1)+1)%1*sectors
   const r=Math.floor(i),q=Math.floor(j)%sectors
   const at=k=>T.MathUtils.lerp(table[k][q],table[k][(q+1)%sectors],j-Math.floor(j))
   return T.MathUtils.lerp(at(r),at(r+1),i-r)
 }
 // Shorter foreheads need a higher front edge, fading to zero at the ears.
 const lift=frame.mouth===95||frame.mouth===96?.093:0
 return {root,surface,lift,women:frame.mouth==null}
}

export function cut(profile,data){
 const id=hairstyles.indexOf(data.hair)
 if(id<2)return null
 const {surface,root,lift=0}=profile
 const tint=new T.Color(data.color)
 const volume=1,level=0
 const curl=[13,14,15,16,42,47].includes(id),hawk=[25,26,27,28,49].includes(id)
 const height=[0,0,.105,.16,.125,.15,.13,.17,.21,.34,.19,.22,.21,.21,.26,.32,.56,.055,.145,.36,.43,.28,.28,.11,.19,.39,.38,.65,.23,.13,.1,.085,.105,.09,.02,.02,.02,.045,.045,.09,.06,.14,.23,.19,.09,.29,.31,.72,.32,.53][id]
 let state=9109+id
 const rnd=()=>((state=Math.imul(1664525,state)+1013904223>>>0)/4294967296)
 const pos=[],col=[],idx=[]
 function vertex(p,shade,tip=0){
   const c=tint.clone().multiplyScalar(shade)
   pos.push(p.x,p.y,p.z);col.push(c.r,c.g,c.b)
 }
 function point(t,u){
   const front=max(0,cos(t)),back=max(0,-cos(t))
   let edge=1.45-(.31+lift)*ramp(.35,.91,front)+.41*back
   if(profile.women)edge+=.115*ramp(.07,.27,front)*(1-ramp(.32,.56,front))
   if([3,14,21,28].includes(id))edge-=.31*(1-front)
   if(id===5)edge-=.15*(1-front)
   if(id===24)edge-=.24*max(0,sin(t*2)**2)*front
   if(id===4)edge+=.05
   const a=u*min(1.865,edge-level*.6),x=sin(a)*sin(t),y=cos(a),z=sin(a)*cos(t)
   const n=V(x,y,z),p=n.clone().multiplyScalar(surface(t,a))
   const fade=1-ramp(curl?.57:.66,1,u),upper=ramp(-.08,.82,y)
   let v=height*volume*(.42+.58*upper),lean=0,sweep=0
   const ridges=.014*sin(47*x+3*sin(6*z)+2*y)
   if(hawk)v*=1-ramp(id===26?.24:.08,id===26?.62:id===28?.75:.34,abs(x))
   if([27,49].includes(id))v*=.21+.88*pow(.5+.5*cos(24*Math.atan2(z,y)),2)
   if([6,7,8].includes(id)){sweep=.105*upper;v+=.022*sin(23*x+z*3)*front}
   if(id===9){
     // Blend a level top into nearly vertical sides along each scalp ray.
     const d=min(1.29/max(.001,y),1.035/max(.001,sin(a)))
     v=max(.018,d-p.length())+.008*sin(23*x+13*z)
   }
   if([10,11,18,45].includes(id)){lean=(id===45?-.24:.175)*upper;v*=.52+.6*ramp(-.55,.3,x);v*=.65+.35*ramp(0,.08,abs(x+.4+.1*z))}
   if([12,19,20,21,43].includes(id)){sweep=-.18*upper;v*=.72+.82*max(0,z+.24)}
   if([22,46,48].includes(id)){v*=.5+.65*abs(sin(17*x)*cos(16*z));lean=id===46?.2:0}
   if(id===17)v+=.021*sin(53*(y+.08*x))
   if(curl)v+=(.032*sin(28*x+3*cos(14*z))+.025*cos(32*z+13*y))*volume
   if(id===16||id===47)v+=.18*(1-upper)
   const depth=(v+ridges+.012)*fade-.06*ramp(.83,1,u)
   p.addScaledVector(n,hawk&&v<.008?-.055:depth);p.x+=lean*fade;p.z+=sweep*fade
   return {p,n,fade}
 }
 const W=68,H=26
 for(let i=0;i<=H;i++)for(let j=0;j<W;j++){
   const {p,fade}=point(tau*j/W,i/H)
   vertex(p,.62+.26*fade+.24*rnd(),.25*fade)
   const k=i*W+j,l=i*W+(j+1)%W
   if(i)idx.push(k-W,k,l,l,l-W,k-W)
 }
 // Tapered locks share a single draw call with the hair surface.
 function strand(path,radius,tone,accentMix=0,tip=.12){
   const N=4,begin=pos.length/3
   let ref=V(1,0,0)
   for(let i=0;i<path.length;i++){
     const s=i/(path.length-1),dir=path[min(i+1,path.length-1)].clone().sub(path[max(0,i-1)]).normalize()
     if(abs(ref.dot(dir))>.98)ref=V(0,0,1)
     const b=V().crossVectors(dir,ref).normalize()
     ref=V().crossVectors(b,dir).normalize()
     const r=radius*(1-(1-tip)*s*s)
     for(let j=0;j<N;j++){
       const a=tau*j/N
       vertex(path[i].clone().addScaledVector(ref,r*cos(a)).addScaledVector(b,r*sin(a)),tone*(.69+.45*s),accentMix*s)
       const k=begin+i*N+j,l=begin+i*N+(j+1)%N
       if(i)idx.push(k-N,l-N,k,k,l-N,l)
     }
   }
 }
 const count=[27,49].includes(id)?0:curl?255:([34,35,36,37,38,39,40].includes(id)?0:208)
 for(let i=0;i<count;i++){
   const t=i*2.39996,u=Math.sqrt((i+.4)/count)*.94
   const {p,n,fade}=point(t,u)
   const b=V().crossVectors(n,V(1,0,0)).normalize(),a=V().crossVectors(b,n)
   if(hawk&&Math.abs(n.x)>(id===26?.6:id===28?.68:.28))continue
   const path=[],phase=tau*rnd()
   const rad=(.047+.038*rnd())*volume*(.22+.78*fade)
   for(let j=0;j<=(curl?7:3);j++){
     const s=j/(curl?7:3),q=p.clone()
     if(curl){
       const angle=phase+s*7.8
       q.addScaledVector(n,rad*(1.40*sin(PI*s)-.67)).addScaledVector(a,rad*cos(angle)).addScaledVector(b,rad*sin(angle))
     }else{
       const spiky=[22,46,48].includes(id)
       q.addScaledVector(n,fade*(spiky?.18*s:.044*sin(PI*s))-.025)
       q.addScaledVector(b,([6,7,8].includes(id)?-.16:.15)*s*fade)
       q.addScaledVector(a,([10,11,18,45,46].includes(id)?.15:.025*sin(phase))*s*fade)
     }
     path.push(q)
   }
   strand(path,curl?rad*.51:.016+.014*rnd(),.68+.83*rnd(),rnd()>.74?.92:.09)
 }
 const braid=[29,30,34,35,36].includes(id)
 if(braid||[37,38,39,40].includes(id)){
   const rows=id===29?5:id===36?12:9
   for(let j=0;j<rows;j++){
     const x=(j-(rows-1)/2)*1.58/rows
     const path=[],length=id===38?1.48:id===37?.58:id===35||id===36?1.12:id===29?.84:id===40?.76:0
     for(let k=0;k<=38;k++){
       const start=.96-lift+.055*x*x
       const t=start-(start+1.68)*k/38,r=Math.sqrt(1-x*x),n=V(x,r*cos(t),r*sin(t))
       const dist=surface(Math.atan2(n.x,n.z),Math.acos(n.y))
       path.push(n.multiplyScalar(dist+.046-.09*(1-ramp(0,3,k))).add(V(.018*sin(k*2),.012*cos(k*2),0)))
     }
     const last=path.at(-1)
     for(let k=1;k<=length*18;k++)path.push(last.clone().add(V(.025*sin(k*2),-k/18,-.02*k)))
     strand(path,braid?.073:.099,.83+.38*rnd(),j%3===0?.88:0,.72)
   }
 }
 function knot(x,y,z,r){
   for(let j=0;j<13;j++){
     const path=[]
     for(let k=0;k<=24;k++){
       const t=tau*k/24,a=tau*j/13
       path.push(V(x+r*cos(t)*cos(a),y+r*sin(t),z+r*cos(t)*sin(a)))
     }
     strand(path,r*.28,.88+.31*rnd(),j%5===0?.7:.1,.9)
   }
 }
 if([30,31,32,33,39].includes(id)){
   if(id===33)for(const x of [-.57,.57])knot(x,.93,-.32,.27)
   else if(id===32)knot(0,.62,-.91,.31)
   else knot(0,1.14,-.26,id===39?.32:.235)
 }
 if([41,42,43,44].includes(id)){
   for(let j=0;j<42;j++){
     const x=(rnd()-.5)*(id===44?.32:1.32)
     const anchor=V(x,.32,-Math.sqrt(1-x*x-.32**2))
     anchor.multiplyScalar(surface(Math.atan2(x,anchor.z),Math.acos(.32))-.035)
     const path=[],length=(id===41?.85:1.35)*(.77+.34*rnd())
     for(let k=0;k<=12;k++){
       const f=k/12
       path.push(anchor.clone().add(V(.04*sin(k+j)*f,-f*length,-.25*f+.05*cos(k+j)*f)))
     }
     strand(path,.092,.67+.66*rnd(),rnd(),.34)
   }
 }
 const geo=new T.BufferGeometry()
 geo.setAttribute('position',new T.Float32BufferAttribute(pos,3))
 geo.setAttribute('color',new T.Float32BufferAttribute(col,3))
 geo.setIndex(idx);geo.computeVertexNormals()
 const mat=new T.MeshStandardMaterial({vertexColors:true,roughness:.88,side:T.DoubleSide})
 // Small-scale variation softens the transition between locks and the base.
 mat.onBeforeCompile=shader=>{
   shader.vertexShader='varying vec3 lockP;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nlockP=position;')
   shader.fragmentShader=`varying vec3 lockP;
 float strandGrain(vec3 p){
   p=fract(floor(p)*vec3(.1031,.1030,.0973));
   p+=dot(p,p.yzx+33.33);
   return fract((p.x+p.y)*p.z);
 }
 `+shader.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
  vec3 lp=lockP;
  float tuft=sin(lp.x*42.+cos(lp.z*35.)*2.)+cos(lp.z*47.+sin(lp.y*35.)*2.);
  float fleck=strandGrain(lp*132.);
  float shaft=sin(lp.x*252.+sin(lp.y*49.)+lp.z*80.);
  diffuseColor.rgb*=.62+.53*fleck+.17*tuft+.13*shaft;
 `)
 }
 const mesh=new T.Mesh(geo,mat);mesh.name='Fitted hair';root.add(mesh)
 return mesh
}
