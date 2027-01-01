import * as T from 'three'
// Measurements in thousandths of standing height. The local forward axis
// follows the face in each GLB's bind pose. Mouth and jaw are independent
// of the center of the skull and of any saved appearance.
const frames={
 58418:[-2,-58,-.02,101,132,46],
 56936:[-13,-43,.127,95,123,43],
 55882:[13,-59,-.148,96,127,46],
 12441:[-10,-4,.06,101,137,54],
 11177:[-8,27,.24,112,145,46]
}
const vec=(...v)=>new T.Vector3(...v)
export function faceFrame(model,box){
 const mesh=model.getObjectByProperty('isSkinnedMesh',true)
 const [x,z,yaw,mouth,chin,width]=frames[mesh.geometry.attributes.position.count]||frames[58418]
 const [lipX,chinX]=({58418:[1.5,2],56936:[-3,-2.5],55882:[0,0],12441:[3,1.5],11177:[3.5,6]})[mesh.geometry.attributes.position.count]||[0,0]
 const unit=(box.max.y-box.min.y)/1000
 const origin=vec(x*unit,box.max.y,z*unit),right=vec(Math.cos(yaw),0,-Math.sin(yaw)),front=vec(Math.sin(yaw),0,Math.cos(yaw))
 const group=new T.Group()
 group.position.copy(origin);group.rotation.y=yaw;group.scale.setScalar(unit);group.updateMatrixWorld(true)
 const head=mesh.skeleton.bones.find(b=>/^(mixamorig:?)?Head$/i.test(b.name))
 head.attach(group)
 const inverse=group.matrixWorld.clone().invert(),faces=[],points=[]
 const g=mesh.geometry,index=g.index
 for(let i=0;i<g.attributes.position.count;i++){
   const p=mesh.getVertexPosition(i,vec()).applyMatrix4(mesh.matrixWorld).applyMatrix4(inverse)
   if(p.y< -mouth+23&&p.y> -chin-23&&p.z> -12)points[i]=p
 }
 for(let i=0;i<(index?.count||points.length);i+=3){
   const a=points[index?index.getX(i):i],b=points[index?index.getX(i+1):i+1],c=points[index?index.getX(i+2):i+2]
   if(a&&b&&c)faces.push([a,b,c])
 }
 const ray=new T.Ray(),hit=vec()
 function jaw(t,y){
   ray.origin.set(T.MathUtils.lerp(lipX,chinX,T.MathUtils.smoothstep(y,mouth,chin-8)),-y,0);ray.direction.set(Math.sin(t),0,Math.cos(t))
   let d=0
   for(const f of faces)if(ray.intersectTriangle(...f,false,hit))d=Math.max(d,hit.distanceTo(ray.origin))
   return ray.at(d||width,vec())
 }
 model.userData.faceYaw=yaw
 model.userData.faceCenter=point=>point.set(0,-78,0).applyMatrix4(group.matrixWorld)
 return {origin,unit,front,right,yaw,mouth,chin,width,group,jaw,lipX,chinX}
}

// Surface rows follow the cheeks into the chin and taper underneath.
// All vertices are in head space, so the silhouette follows the bone.
export function beardVolume(frame,id,color){
 if(![5,19].includes(id))return null
 const {jaw,chin,mouth,group,chinX}=frame
 const positions=[],colors=[],indices=[],base=new T.Color(color)
 const W=88,H=26,long=id===5
 const bottom=long?47:29
 for(let j=0;j<=W;j++){
   const u=2*j/W-1,side=Math.abs(u),theta=u*1.22
   const start=mouth+11-13*side*side,stop=chin-9-9*side
   const edge=jaw(theta,stop),end=vec(chinX+(edge.x-chinX)*(long?.63:.32),-chin-bottom+(long?39:34)*side**(long?2.25:2),edge.z*.62+25)
   const out=vec(Math.sin(theta),0,Math.cos(theta))
   for(let i=0;i<=H;i++){
     const t=i/H,fall=Math.max(0,(t-.32)/.68)
     const p=t<.32?jaw(theta,start+(stop-start)*t/.32):edge.clone().lerp(end,fall)
     const ridge=Math.sin(j*5.13+t*9)*.29+Math.sin(j*1.82+t*4)*.32+Math.sin(j*.61+t*4)*.45
     const thickness=(2.1+5.2*Math.sin(t*Math.PI)+ridge)*(1-side**6)
     p.addScaledVector(out,thickness-4*(1-Math.min(t*5,1))-5*side**6)
     p.y-=ridge*fall**3*2.5
     positions.push(...p.toArray())
     colors.push(...base.clone().multiplyScalar(.82+ridge*.14-.26*t).toArray())
     const k=j*(H+1)+i
     if(i&&j)indices.push(k-H-2,k-1,k,k-H-2,k,k-H-1)
   }
 }
 // Close the lower edge against the underside of the chin.
 for(let j=0;j<=W;j++){
   const k=j*(H+1)+H,n=positions.length/3
   positions.push(positions[k*3]*.95,positions[k*3+1]+10,positions[k*3+2]-19)
   colors.push(...base.clone().multiplyScalar(.48).toArray())
   if(j)indices.push(k-H-1,k,n,k-H-1,n,n-1)
 }
 const geo=new T.BufferGeometry()
 geo.setAttribute('position',new T.Float32BufferAttribute(positions,3))
 geo.setAttribute('color',new T.Float32BufferAttribute(colors,3))
 geo.setIndex(indices);geo.computeVertexNormals()
 const material=new T.MeshStandardMaterial({side:T.DoubleSide,vertexColors:true,roughness:1})
 material.onBeforeCompile=shader=>{
   shader.vertexShader='varying vec3 jawP;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\njawP=position;')
   shader.fragmentShader=`varying vec3 jawP;
   float fiberNoise(vec3 v){
     vec3 p=fract(floor(v)*vec3(.1031,.103,.0973));
     p+=dot(p,p.yzx+33.33);
     return fract((p.x+p.y)*p.z);
   }
   `+shader.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
     vec3 strandP=jawP;
     strandP.x+=sin(strandP.y*.34+strandP.z*.62)*.52;
     float hairGrain=fiberNoise(strandP*vec3(2.8,.42,2.6));
     float hairFiber=fiberNoise(strandP*vec3(1.8,.12,1.8));
     diffuseColor.rgb*=.38+.73*hairGrain+.39*hairFiber;
   `)
 }
 const obj=new T.Mesh(geo,material)
 obj.name='Fitted beard';group.add(obj);return obj
}
