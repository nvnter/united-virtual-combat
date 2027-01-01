import {armInk} from './armInk.js?v=131'
import {loadArt} from './artwork.js'
import {faceFrame,beardVolume} from './faceFit.js?v=270'
import {loadLettering} from './BackName.js'
import * as T from 'three'
import {fitScalp} from './scalp.js?v=270'
import {headProfile,cut} from './hairMesh.js?v=270'
import {beards} from './HairCollection.js?v=83'
import {mensKit} from './mensKit.js'
import {inkLayers} from './inkLayers.js?v=130'
function addHair(model,box){
 const frame=faceFrame(model,box)
 const tint=fitScalp(model,box,frame)
 const profile=headProfile(model,box,frame)
 let mesh,previous,beard,lastBeard
 return data=>{
   tint({...data,beardID:beards.indexOf(data.beard)})
   const beardKey=data.beard+data.beardColor
   if(beardKey!==lastBeard){
     if(beard){beard.removeFromParent();beard.geometry.dispose();beard.material.dispose()}
     beard=beardVolume(frame,beards.indexOf(data.beard),data.beardColor)
     lastBeard=beardKey
   }
   const key=data.hair+data.color
   if(previous===key)return
   if(mesh){mesh.removeFromParent();mesh.geometry.dispose();mesh.material.dispose();mesh=null}
   if(!['Bald','Buzz cut'].includes(data.hair)){
     mesh=cut(profile,data)
   }
   previous=key
 }
}
export async function dress(model,{hair,ink,gear,arms}){
 model.updateMatrixWorld(true)
 const box=new T.Box3().setFromObject(model)
 if(typeof FontFace!=="undefined")await loadLettering().catch(()=>{})
 if(arms||ink?.some(l=>l.design.startsWith('art-')))await loadArt().catch(()=>{})
 ink=ink||[]
 {
   const layers=inkLayers(()=>ink)
   layers.redraw()
   model.traverse(m=>{if(m.isSkinnedMesh)layers.patch(m,box)})
   const arm=armInk(model.getObjectByProperty('isSkinnedMesh',true))
   arm.draw(arms)
   model.userData.setArms=data=>arm.draw(data)
   model.userData.releaseInk=()=>{layers.dispose();arm.dispose()}
   model.userData.setInk=data=>{ink=data;layers.redraw()}
 }
 if(hair){
   model.userData.setHair=addHair(model,box)
   model.userData.setHair(hair)
 }
 gear=gear||{}

 let logo
 if(gear.logoData?.startsWith('data:image/png;base64,')){
   logo=await new T.TextureLoader().loadAsync(gear.logoData)
   logo.colorSpace=T.SRGBColorSpace
 }
 const rebuild=mensKit(model,box)
 model.userData.setKit=(data,image)=>{
   gear=data
   if(image!==undefined){
     logo?.dispose()
     logo=image?new T.CanvasTexture(image):null
     if(logo)logo.colorSpace=T.SRGBColorSpace
   }
   rebuild(gear,logo)
 }
 model.userData.releaseLogo=()=>logo?.dispose()
 rebuild(gear,logo)
}
