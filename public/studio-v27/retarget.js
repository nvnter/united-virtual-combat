import {Quaternion,Vector3,Box3} from 'three'
const pos=b=>b.getWorldPosition(new Vector3()),rot=b=>b.getWorldQuaternion(new Quaternion())
const axis=(a,b)=>pos(b).sub(pos(a)).normalize()
function bones(m){
 const out={}
 m.traverse(b=>{if(b.isBone) out[b.name.replace(/^mixamorig:?/,'')]=b})
 return out
}
// Transfer world-space rotation changes between different bind axes.
// Align each limb with the driver's rest direction before applying changes.
export function bind(driver,rest,body){
 const src=bones(driver),base=bones(rest),dst=bones(body),native=!!dst.Hip
 const pairs=[]
 function add(key,name,next,end){
   const b=dst[native?key:name],ref=base[key]
   if(!b||!ref||!src[key])throw Error('Missing joint '+name)
   const offset=rot(b)
   if(next)offset.premultiply(new Quaternion().setFromUnitVectors(axis(b,dst[native?next:end]),axis(ref,base[next])))
   offset.premultiply(rot(ref).invert())
   pairs.push({b,source:src[key],offset})
 }
 add('Hip','Hips')
 add('Spine02',dst.Spine2?'Spine2':'Spine')
 add('Head','Head')
 for(const [a,b] of [['L_','Left'],['R_','Right']]){
   add(a+'Upperarm',b+'Arm',a+'Forearm',b+'ForeArm')
   add(a+'Forearm',b+'ForeArm',a+'Hand',b+'Hand')
   add(a+'Thigh',b+'UpLeg',a+'Calf',b+'Leg')
   add(a+'Calf',b+'Leg',a+'Foot',b+'Foot')
   add(a+'Foot',b+'Foot')
 }
 const feet=[dst.LeftFoot||dst.L_Foot,dst.RightFoot||dst.R_Foot]
 const ground=()=>Math.min(...feet.map(f=>pos(f).y))
 // Hidden or newly created equipment must never change the floor reference.
 const bounds=new Box3()
 body.traverse(m=>{if(m.isSkinnedMesh)bounds.union(new Box3().setFromObject(m,true))})
 const heel=ground()-bounds.min.y
 return ()=>{
   driver.updateMatrixWorld(true)
   for(const {b,source,offset} of pairs){
     b.quaternion.copy(rot(b.parent).invert().multiply(rot(source)).multiply(offset))
   }
   body.position.y+=heel-ground()
   body.updateMatrixWorld(true)
 }
}
