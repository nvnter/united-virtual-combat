import {shorts,traditional,gloves} from './GearCollection.js'
import {cloth} from './tailoring.js'
export function mensKit(model,box){
 const meshes=[],bones={}
 model.traverse(o=>{
   if(o.isSkinnedMesh)meshes.push(o)
   if(o.isBone)bones[o.name.replace(/^mixamorig:?/,'')]=o
 })
 const fitted=cloth(meshes,bones,box,'men')
 model.userData.releaseFabric=fitted.release
 return (gear,logo)=>{
   const outfit=traditional.find(d=>d.id===gear.uniform)
   const pants=shorts.find(d=>d.id===gear.shorts)
   const glove=gloves.find(d=>d.id===gear.gloves)
   const index=outfit?.index??pants?.index??0
   const suit=outfit?({'BJJ gi':'gi','Combat Sambo':'sambo','Kickboxing':'kick'}[outfit.cut]+index):''
   const jacket=outfit&&outfit.cut!=='Kickboxing'
   const target=({hip:jacket?'Chest':'Waist',left:'Left thigh',right:'Right thigh',hands:'Gloves',back:'Back',band:'Armbands',boots:'Feet',head:'Headband',sleeves:'Sleeves',ankle:'Wraps'})[gear.placement]||'Waist'
   const base=gear.primary||'#15191e',accent=gear.panelColor||gear.trim||'#c8102e'
   fitted.draw({...gear,women:false,suit,top:'',bottom:suit||pants?({'Boxing':'box','Muay Thai':'thai','MMA':'mma'}[pants?.cut]||'mma')+index:'',
     lower:jacket?(gear.pants||'#eeeeee'):base,upper:base,accent,trim:gear.trim||'#ffffff',belt:gear.belt||'#171717',
     band:gear.band||gear.belt||'#bd1919',bootColor:gear.bootColor||gear.secondary||'#b71d1d',
     glove:glove?.cut||'',gloveIndex:glove?.index||0,gloveColor:gear.secondary||'#be2323',cuff:gear.cuff||gear.trim||'#151515',
     logoAt:target},logo?.image)
 }
}
