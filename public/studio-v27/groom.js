import {hairstyles,beards} from './HairCollection.js?v=83'
const $=id=>document.getElementById(id)
export const defaults={hair:'Bald',beard:'Clean shaven',color:'#241710',beardColor:'#241710'}
const keys=Object.keys(defaults).filter(k=>$(k))
export function editor(open,close){
 for(const [id,list] of [['hair',hairstyles],['beard',beards]]){
   $(id).replaceChildren(...list.map(name=>new Option(name,name)))
 }
 const btn=$('edit'),panel=$('groom')
 let set,body
 function show(visible){
   panel.hidden=!visible
   btn.setAttribute('aria-expanded',String(visible))
   if(visible){
     open()
     const aside=btn.closest('aside')
     if(innerWidth>760)aside.scrollTop+=btn.getBoundingClientRect().top-aside.getBoundingClientRect().top-12
     else panel.scrollIntoView({block:'start'})
   }else{close();btn.closest('aside').scrollTop=0;if(innerWidth<=760)window.scrollTo(0,0)}
 }
 btn.onclick=()=>show(panel.hidden)
 $('done').onclick=()=>show(false)
 for(const key of keys)$(key).oninput=()=>{
   if(!set)return
   const data={...defaults}
   for(const k of keys)data[k]=$(k).value

   set(data)
   try{
     localStorage.setItem('uvc.studio8.'+body+'.hair',JSON.stringify(data))
     $('saved').textContent=data.beard==='Clean shaven'?'Saved · Base skin texture may include stubble.':'Saved on this device.'
   }catch{$('saved').textContent='Preview only · device storage unavailable.'}
 }
 return (id,data,apply)=>{
   btn.disabled=!apply;set=apply;body=id
   if(!apply){panel.hidden=true;btn.setAttribute('aria-expanded','false');return}
   for(const k of keys)$(k).value=data[k]??defaults[k]

   $('saved').textContent='Changes save on this device for the selected body.'
 }
}
