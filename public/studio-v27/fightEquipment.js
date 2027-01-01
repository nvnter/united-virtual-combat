import * as T from 'three'
const V=(...a)=>new T.Vector3(...a)
const P=b=>b.getWorldPosition(V())
const clamp=T.MathUtils.clamp
function texture(w,h){
 const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h
 const t=new T.CanvasTexture(canvas);t.colorSpace=T.SRGBColorSpace;t.anisotropy=4
 return t
}
function badge(c,img,x,y,w,state){
 if(!img)return
 const scale=w*(+state.logosize||1)/Math.max(img.width,img.height)
 c.save();c.translate(x,y-(+state.logoy||0)*w);c.rotate((+state.logoangle||0)*Math.PI/180)
 c.drawImage(img,-img.width*scale/2,-img.height*scale/2,img.width*scale,img.height*scale);c.restore()
}
// A series of elliptical cross-sections forms the padding, including a
// recessed palm, a separate thumb pocket and a flared wrist closure.
function padding(rows,material){
 const vertices=[],uv=[],index=[],N=32
 for(let i=0;i<rows.length;i++){
   const [y,w,d,z=0]=rows[i]
   for(let j=0;j<=N;j++){
     const a=j*Math.PI*2/N-Math.PI,x=Math.sin(a),q=Math.cos(a)
     const rounded=v=>Math.sign(v)*Math.pow(Math.abs(v),.78)
     vertices.push(w*rounded(x),y,z+d*rounded(q));uv.push(j/N,(y-rows[0][0])/(rows.at(-1)[0]-rows[0][0]))
     const k=i*(N+1)+j
     if(j&&i)index.push(k-N-2,k-N-1,k,k-N-2,k,k-1)
   }
 }
 const geo=new T.BufferGeometry()
 geo.setAttribute('position',new T.Float32BufferAttribute(vertices,3));geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
 geo.setIndex(index);geo.computeVertexNormals()
 return new T.Mesh(geo,material)
}
function attached(bone,origin,orientation){
 const frame=new T.Group()
 frame.matrixAutoUpdate=false
 frame.matrix.copy(bone.matrixWorld).invert().multiply(new T.Matrix4().compose(origin,orientation,V(1,1,1)))
 bone.add(frame)
 return frame
}
function glove(frame,sign){
 const mat=new T.MeshStandardMaterial({map:texture(512,256),roughness:.48,side:T.DoubleSide})
 const cuff=new T.MeshStandardMaterial({color:0x20232a,roughness:.65,side:T.DoubleSide})
 const edge=new T.MeshStandardMaterial({roughness:.48,side:T.DoubleSide})
 const leather=new T.MeshStandardMaterial({roughness:.5})
 const group=new T.Group();frame.add(group)
 const boxing=padding([[0,.022,.021],[.012,.034,.029],[.037,.046,.037],[.066,.049,.041],[.085,.044,.036],[.093,.034,.027],[.099,.015,.012],[.10,0,0]],mat)
 const mma=padding([[0,.025,.021],[.012,.033,.026],[.034,.041,.029,.004],[.053,.042,.026,.006],[.064,.036,.021,.006],[.069,.029,.015,.007],[.071,0,0,.007]],mat)
 const strap=padding([[-.037,.029,.025],[-.034,.032,.028],[.003,.033,.028],[.009,.028,.025]],cuff)
 const stripe=padding([[-.032,.0325,.0285],[-.029,.0326,.0286]],edge)
 const seam=padding([[.002,.0335,.029],[.005,.033,.028]],edge)
 const thumb=new T.Mesh(new T.SphereGeometry(1,16,12),leather)
 thumb.scale.set(.014,.024,.015)
 thumb.position.set(.032*sign,.039,-.014);thumb.rotation.z=sign*.35
 group.add(boxing,mma,strap,stripe,seam,thumb)
 const tabs=[]
 for(let i=0;i<4;i++){
   const pad=new T.Mesh(new T.SphereGeometry(1,12,10),leather)
   pad.scale.set(.009,.014,.012);pad.position.set((i-1.5)*.017,.064-.002*Math.abs(i-1.5),-.003)
   tabs.push(pad);group.add(pad)
 }
 return {set(s,img){
   frame.visible=!!s.glove;if(!frame.visible)return
   const box=s.glove==='Boxing',n=Number(s.gloveIndex)||0
   group.scale.setScalar((s.women?.9:1)*clamp(+(s.handfit||1),.7,1.5))
   boxing.visible=box;mma.visible=!box;tabs.forEach(p=>p.visible=!box)
   thumb.scale.set(box?.018:.014,box?.031:.024,box?.022:.015)
   cuff.color.set(s.cuff);edge.color.set(s.trim);leather.color.set(s.gloveColor)
   const c=mat.map.image.getContext('2d')
   c.fillStyle=s.gloveColor;c.fillRect(0,0,512,256)
   c.fillStyle=s.cuff;c.fillRect(0,0,115,256);c.fillRect(397,0,115,256)
   c.strokeStyle=s.trim;c.lineWidth=4+n%3*2
   for(const side of [-1,1]){
     c.save();c.translate(256,0);c.scale(side,1)
     for(let j=0;j<1+Math.floor(n/5);j++){
       c.beginPath();c.moveTo(105-j*14,0)
       c.lineTo([105,56,125,78,48][n%5]-j*14,130)
       c.lineTo([105,88,62,128,35][n%5]-j*14,256);c.stroke()
     }
     c.restore()
   }
   for(const x of [0,256,512]){
     if(img&&s.logoAt==='Gloves')badge(c,img,x,123,99,s)
     else{c.fillStyle=s.trim;c.font='italic 900 36px Arial';c.textAlign='center';c.fillText('UVC',x,138)}
   }
   mat.map.needsUpdate=true
 },release(){frame.removeFromParent();mat.map.dispose();group.traverse(o=>o.geometry?.dispose());[mat,cuff,edge,leather].forEach(m=>m.dispose())}}
}
function mongkhon(bone,crown,h,mark){
 const center=crown.getCenter(V());center.y=crown.max.y-.043*h
 const size=crown.getSize(V()),frame=attached(bone,center,new T.Quaternion())
 const a=new T.MeshStandardMaterial({roughness:.75}),b=new T.MeshStandardMaterial({roughness:.7})
 for(const sign of [-1,1]){
   const points=[]
   for(let k=0;k<=144;k++){
     const t=k*Math.PI/72,r=sign*.0016*Math.cos(36*t)
     points.push(V((size.x*.53+r)*Math.sin(t),sign*.0016*Math.sin(t*36),(size.z*.53+r)*Math.cos(t)))
   }
   frame.add(new T.Mesh(new T.TubeGeometry(new T.CatmullRomCurve3(points,true),144,.0028,6,true),sign===1?a:b))
   const end=-size.z*.53
   const tail=new T.CatmullRomCurve3([V(0,0,end),V(sign*.012,.004,end-.025),V(sign*.013,-.012,end-.056),V(sign*.016,-.055,end-.072)])
   frame.add(new T.Mesh(new T.TubeGeometry(tail,16,.0035,6),sign===1?a:b))
 }
 const patch=new T.Mesh(new T.PlaneGeometry(.024,.019),new T.MeshBasicMaterial({map:mark,transparent:true,depthWrite:false}))
 patch.position.z=size.z*.53+.006
 frame.add(patch)
 return {set(s){patch.visible=s.logoAt==='Headband';frame.visible=!!s.headband;a.color.set(s.headColor||s.band);b.color.set(s.trim)},release(){frame.removeFromParent();frame.traverse(o=>o.geometry?.dispose());patch.material.dispose();a.dispose();b.dispose()}}
}
export function equipment(meshes,bones,box){
 const h=box.max.y-box.min.y,arms=[],pads=[],data=[],crown=new T.Box3()
 for(const [side,prefix,sign] of [['Left','L_',1],['Right','R_',-1]]){
   const wrist=bones[side+'Hand']||bones[prefix+'Hand']
   const a=P(bones[side+'Arm']||bones[prefix+'Upperarm']),e=P(bones[side+'ForeArm']||bones[prefix+'Forearm']),w=P(wrist)
   const dir=w.clone().sub(e).normalize(),q=new T.Quaternion().setFromUnitVectors(V(0,1,0),dir)
   const frame=attached(wrist,w,q)
   pads.push(glove(frame,sign))
   const leg=[bones[side+'UpLeg']||bones[prefix+'Thigh'],bones[side+'Leg']||bones[prefix+'Calf'],bones[side+'Foot']||bones[prefix+'Foot']].map(P)
   arms.push({a,e,w,dir,q,leg})
 }
 const mark=texture(128,128)
 const custom={gearBadge:{value:mark},gearBands:{value:new T.Vector4()},gearBandColor:{value:new T.Color()},gearWrap:{value:new T.Color()},gearEdge:{value:new T.Color()},gearBoot:{value:new T.Color()},gearSleeve:{value:new T.Color()},gearDetails:{value:new T.Vector4()}}
 for(const m of meshes){
   const {position,skinIndex,skinWeight}=m.geometry.attributes
   const shift=new T.BufferAttribute(new Float32Array(position.count*3),3)
   const region=new T.BufferAttribute(new Float32Array(position.count*4),4)
   const brand=new T.BufferAttribute(new Float32Array(position.count*3),3)
   const fromWorld=new T.Matrix3().setFromMatrix4(m.matrixWorld.clone().invert())
   const pts=[],hip=P(bones.Hips||bones.Hip)
   for(let i=0;i<position.count;i++){
     const v=m.getVertexPosition(i,V()).applyMatrix4(m.matrixWorld)
     if(v.y>box.max.y-.065*h)crown.expandByPoint(v)
     const arm=arms[v.x>hip.x?0:1]
     let aw=0
     for(let j=0;j<4;j++){
       const n=m.skeleton.bones[skinIndex.getComponent(i,j)]?.name||''
       if(/arm|hand|finger|thumb|index|pinky/i.test(n))aw+=skinWeight.getComponent(i,j)
     }
     const y=v.y-box.min.y,limb=aw>.48
     const [a,e,w]=limb?[arm.a,arm.e,arm.w]:arm.leg
     const axis=w.clone().sub(a),t=v.clone().sub(a).dot(axis)/axis.lengthSq()
     const bend=e.clone().sub(a).dot(axis)/axis.lengthSq()
     const mid=t<bend?a.clone().lerp(e,t/bend):e.clone().lerp(w,(t-bend)/(1-bend))
     const radius=v.clone().sub(mid)
     const along=v.clone().sub(arm.w).dot(arm.dir)
     const displacement=V()
     const dr=v.clone().sub(mid)
     brand.setXYZ(i,dr.z,dr.x,v.x-w.x)
     if(limb&&along>-.025){
       const tangent=v.clone().sub(arm.w).addScaledVector(arm.dir,-along)
       const grip=arm.dir.clone().multiplyScalar(clamp(along,-.025,.069)).addScaledVector(tangent,Math.min(1,.017/Math.max(.0001,tangent.length())))
       displacement.copy(grip).add(arm.w).sub(v).multiplyScalar(T.MathUtils.smoothstep(along,-.025,.005))
     }
     if(!limb&&y>.47){
       const centerZ=hip.z+(arms[0].a.z-hip.z)*clamp((y-hip.y)/.23,0,1)
       const trunk=V(v.x-hip.x,0,v.z-centerZ)
       radius.lerp(trunk,T.MathUtils.smoothstep(y,.47,.55))
     }
     const r=radius.length()
     radius.normalize().applyMatrix3(fromWorld)
     displacement.applyMatrix3(fromWorld)
     region.setXYZW(i,y,aw,t,limb?along:v.z-arm.leg[2].z)
     pts.push({y,t,limb,r,radius,displacement,along,aw,x:Math.abs(v.x-hip.x)})
   }
   m.geometry.setAttribute('markCoord',brand);m.geometry.setAttribute('kitShift',shift);m.geometry.setAttribute('kitRegion',region)
   data.push({shift,pts})
   for(const mat of [].concat(m.material)){
     const before=mat.onBeforeCompile,key=mat.customProgramCacheKey()
     mat.onBeforeCompile=shader=>{
       before.call(mat,shader)
       Object.assign(shader.uniforms,custom)
       shader.vertexShader='attribute vec3 markCoord; varying vec3 badgeP; attribute vec3 kitShift; attribute vec4 kitRegion; varying vec4 eqP;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\ntransformed+=kitShift;eqP=kitRegion;badgeP=markCoord;')
       shader.fragmentShader='varying vec3 badgeP; uniform sampler2D gearBadge; varying vec4 eqP; uniform vec4 gearBands,gearDetails;uniform vec3 gearBandColor,gearWrap,gearEdge,gearBoot,gearSleeve;\n'+shader.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
       {
         float y=eqP.x,t=eqP.z;
         vec2 logoUV=vec2(-1.);
         if(gearDetails.y==1.&&eqP.y>.47&&badgeP.y*kp.x>0.)logoUV=vec2(.5+badgeP.x/.039,.5-(t-.263)/.113);
         if(gearDetails.y==2.&&eqP.y<.47&&eqP.w>0.)logoUV=vec2(.5+badgeP.z/.061,.5+(y-.084)/.057);
         if(gearDetails.y==3.&&eqP.y>.47&&badgeP.y*kp.x>0.)logoUV=vec2(.5+badgeP.x/.066,.5-(t-.335)/.2);
         if(gearDetails.y==4.&&eqP.y<.47&&eqP.w>0.)logoUV=vec2(.5+badgeP.z/.048,.5+(y-.108)/.048);
         if(eqP.y>.47){
           if(gearDetails.x>.0&&t<gearDetails.x&&t>-.18){
             diffuseColor.rgb=t>gearDetails.x-.047?gearEdge:gearSleeve;
             if(t>.175&&t<.195)diffuseColor.rgb=gearEdge;
           }
           if(gearBands.x>.5&&t>.215&&t<.315){
             float cord=fract(t*43.);
             diffuseColor.rgb=cord<.24?gearEdge:gearBandColor*(.72+.28*sin(3.14159*cord));
           }
           if(gearBands.w>.5&&eqP.w>-.035)diffuseColor.rgb=gearBoot;
         }else{
           if(gearBands.y>.5&&y<.141&&y>.048&&eqP.w>-.019){
             diffuseColor.rgb=fract(y*102.)<.12?gearEdge:gearWrap;
           }
           if(gearBands.z>.5&&y<.115&&y>.008){
             diffuseColor.rgb=y>.097||y<.017?gearEdge:gearBoot;
           }
         }
         if(logoUV.x>=0.&&logoUV.x<=1.&&logoUV.y>=0.&&logoUV.y<=1.){
           vec4 brandMark=texture2D(gearBadge,logoUV);
           diffuseColor.rgb=mix(diffuseColor.rgb,brandMark.rgb,brandMark.a);
         }
       }`)
     }
     mat.customProgramCacheKey=()=>key+'-tailor25'
     mat.needsUpdate=true
   }
 }
 const head=mongkhon(bones.Head,crown,h,mark)
 return {draw(s,img){
   const gi=s.suit?.startsWith('gi'),sambo=s.suit?.startsWith('sambo'),kick=s.suit?.startsWith('kick')
   const jacket=gi||sambo, sleeve=gi?.94:sambo?.55:!s.suit&&s.top?.startsWith('rash')?.89:0
   const boots=s.boots||kick
   const stamp=mark.image.getContext('2d');stamp.clearRect(0,0,128,128)
   badge(stamp,img,64,64,110,s);mark.needsUpdate=true
   head.set(s);pads.forEach(g=>g.set(s,img))
   custom.gearBands.value.set(+!!s.armbands,+!!s.wraps,+!!boots,+!!s.glove)
   custom.gearDetails.value.set(sleeve,({Armbands:s.armbands?1:0,Feet:boots?2:0,Sleeves:sleeve?3:0,Wraps:s.wraps?4:0})[s.logoAt]||0,0,0)
   for(const [k,color] of Object.entries({gearBandColor:s.band,gearWrap:s.wrapColor||s.band,gearEdge:s.trim,gearBoot:s.bootColor,gearSleeve:s.upper}))custom[k].value.set(color)
   const fit=clamp(+(s.fit||1.1),.8,1.5)
   const loose=!(s.bottom?.startsWith('comp')||s.bottom?.startsWith('leg'))||s.suit
   const v=V()
   for(const {shift,pts} of data){
     pts.forEach(({y,t,limb,r,radius,displacement,along,aw,x},i)=>{
       let d=0
       if(limb){
         if(sleeve&&t<sleeve&&t>-.18)d=(jacket?.012:.002)+Math.max(0,.044-r)*(jacket?.46:0)
         if(s.armbands&&t>.21&&t<.32)d+=.004
       }else{
         if(s.bottom&&y<s.waist+.004&&y>s.end-.002){
           d=(loose?.007:.0015)*fit
           if(loose&&y<.48)d+=Math.max(0,(gi?.067:.076)-r)*.38
           if(y>s.waist-.022)d+=.002
           if(x<.026&&y<.5)d*=x/.026
         }
         if(jacket&&y>s.waist-.019&&y<.827)d=.011+Math.max(0,.115-r)*.23
         if(jacket&&y>s.waist+.006&&y<s.waist+.033)d+=.006
         if(s.wraps&&y<.141&&y>.048)d+=.002
         if(boots&&y<.115&&y>.008)d+=.006
       }
       v.copy(radius).multiplyScalar(d)
       if(limb&&s.glove&&along>-.025)v.addScaledVector(displacement,T.MathUtils.smoothstep(aw,.48,.85))
       shift.setXYZ(i,v.x,v.y,v.z)
     })
     shift.needsUpdate=true
   }
 },release(){mark.dispose();head.release();pads.forEach(p=>p.release())}}
}
