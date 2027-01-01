import {remember,restore} from './fighterMemory.js'
import {kitPresets,accessories} from './gearPresets.js'
import {tops,bottoms,suits,slots,styles,drawKit} from './womensGear.js?v=25'

const $=id=>document.getElementById(id)
for(const [id,list] of [['top',tops],['bottom',bottoms],['suit',suits]]){
 if(id==='suit')$(id).add(new Option('Mix & match',''))
 const groups=new Map()
 for(const d of list){
   if(!groups.has(d.cut)){
     const el=document.createElement('optgroup');el.label=d.cut
     groups.set(d.cut,el);$(id).append(el)
   }
   groups.get(d.cut).append(new Option(d.cut+' · '+d.name,d.id))
 }
}
for(const name of styles)$('hair').add(new Option(name,name))
for(const name of ['MMA','Boxing','None'])$('glove').add(new Option(name,name==='None'?'':name))
for(const [i,name] of ['Single','Double','Triple'].flatMap(n=>['rail','notch','sweep','angle','bolt'].map(c=>n+' '+c)).entries())$('gloveIndex').add(new Option(name,i))
const defaults={gloveIndex:0,headColor:'#c8102e',wrapColor:'#c8102e',logosize:1,logoy:0,logoangle:0,band:'#c8102e',bootColor:'#171717',armbands:false,wraps:false,boots:false,headband:false,suit:'',top:'bra7',bottom:'mma7',upper:'#171717',lower:'#23272c',trim:'#ffffff',accent:'#c8102e',belt:'#16181a',glove:'MMA',gloveColor:'#111111',cuff:'#c8102e',logoAt:'Chest',color:'#42291c',hair:'Fight braids',ped:'A'}
const looks=new Map()
let state,slot,logo,view='fitView',revision=0
const key=id=>'uvc.studio8.'+id+'.wardrobe'
const ctx=$('kit').getContext('2d')
function display(){
 const hair=view==='hairView',fit=view==='fitView'||hair
 $('intro').hidden=fit
 $('fitting').hidden=!fit
 $('fighter3d').hidden=!fit||!ready
 $('rigControls').hidden=!ready||hair
 fitting?.show(fit&&ready)
 if(fit&&ready)fitting.refresh(state,logo)
 $('cuts').hidden=!(hair||fit);$('turn').hidden=!hair
 $('kit').hidden=fit&&ready;$('clothes').hidden=hair
 $('separates').hidden=!!state.suit
 $('beltLabel').hidden=!state.suit||state.suit.startsWith('kick')
 $('clear').disabled=!state.logoData
 $('gloveIndex').disabled=!state.glove
 $('boots').disabled=state.suit.startsWith('kick');$('boots').checked=$('boots').disabled||state.boots
 for(const b of document.querySelectorAll('nav button'))b.setAttribute('aria-pressed',String(view===b.id))
 const caption=hair?state.hair:state.suit?$('suit').selectedOptions[0].text:[$('top'),$('bottom')].map(el=>el.selectedOptions[0].text).join(' / ')
 $('caption').textContent=fit?(ready?(hair?state.hair:$('slot').selectedOptions[0].text)+' · Drag to rotate':'3D preview'):caption
 if(!fit||!ready)drawKit(ctx,state,view==='back',logo)
}
function save(){
 try{localStorage.setItem(key(slot),JSON.stringify(state));$('saved').textContent='Saved to your fighter.'}
 catch{$('saved').textContent='Save failed. Export your look to keep it.'}
}
async function load(){
 const token=++revision
 ++attempt;ready=false;fitting?.clear();$('modelFile').value=''
 slot=$('slot').value;remember('women',slot);logo=null;$('file').value=''
 if(!looks.has(slot)){
   let saved
   try{saved=JSON.parse(localStorage.getItem(key(slot)))}catch{}
   const index=slots.indexOf(slot)
   looks.set(slot,{...defaults,...[{},{top:'rash4',bottom:'comp4',accent:'#c8102e',cuff:'#c0c6cc',hair:'Braided bun',ped:'B'},{suit:'gi6',accent:'#d7dde3',cuff:'#c8102e',ped:'C',hair:'Twin braids'}][index],...saved})
 }
 state=looks.get(slot)
 for(const k in defaults)$(k)[$(k).type==='checkbox'?'checked':'value']=state[k]
 $('saved').textContent='Changes save separately for each fighter.'
 display()
 openFile(files.get(slot))
 if(state.logoData){
   const img=new Image();img.src=state.logoData;await img.decode()
   if(token===revision){logo=img;display()}
 }
}
for(const k in defaults)$(k).oninput=()=>{
 state[k]=$(k).type==='checkbox'?$(k).checked:$(k).value
 if(k==='logoAt'&&view!=='fitView')view=state[k]==='Back'?'back':'front'
 save();display()
}
kitPresets($('clothes'),cut=>{
 const suit=({gi:'gi2',sambo:'sambo6',kick:'kick4'})[cut]||''
 const bottom=({mma:'mma6',thai:'thai10',box:'box14'})[cut]||state.bottom
 const glove=cut==='gi'?'':['box','kick','thai'].includes(cut)?'Boxing':'MMA'
 Object.assign(state,accessories(cut),{suit,bottom,glove,top:suit?state.top:{mma:'bra6',thai:'bra10',box:'bra14'}[cut]})
 for(const k in defaults)$(k)[$(k).type==='checkbox'?'checked':'value']=state[k]
 save();display()
})
$('slot').onchange=load
for(const b of document.querySelectorAll('nav button'))b.onclick=()=>{
 view=b.id
 if(ready)fitting.portrait(view==='hairView')
 display()
}
$('turn').onclick=()=>fitting?.turn()
$('clear').onclick=()=>{revision++;delete state.logoData;logo=null;$('file').value='';save();display()}
$('file').onchange=async e=>{
 const file=e.target.files[0];if(!file)return
 const token=++revision
 try{
   if(file.size>5000000||!['image/png','image/jpeg','image/webp'].includes(file.type))throw Error()
   const img=await createImageBitmap(file),c=document.createElement('canvas'),scale=Math.min(1,384/Math.max(img.width,img.height))
   c.width=Math.max(1,Math.round(img.width*scale));c.height=Math.max(1,Math.round(img.height*scale))
   c.getContext('2d').drawImage(img,0,0,c.width,c.height);img.close()
   if(token!==revision)return
   state.logoData=c.toDataURL();logo=c;if(view!=='fitView')view=state.logoAt==='Back'?'back':'front';save();display()
 }catch{if(token===revision)$('saved').textContent='Choose a PNG, JPEG or WebP under 5 MB.'}
}
function download(url,suffix){
 const a=document.createElement('a');a.href=url;a.download='UVC_'+slot+suffix;a.click()
}
$('download').onclick=()=>{drawKit(ctx,state,view==='back',logo);download($('kit').toDataURL(),view==='back'?'_back.png':'_front.png')}
$('export').onclick=()=>{
 const url=URL.createObjectURL(new Blob([JSON.stringify({version:1,body:slot,...state},null,2)],{type:'application/json'}))
 download(url,'.json');setTimeout(()=>URL.revokeObjectURL(url),2000)
}
const files=new Map()
let fitting,ready=false,attempt=0
async function openFile(file){
 const id=++attempt
 ready=false;$('rigInfo').textContent='Reading rig…';display()
 try{
   const local=!!file
   const {room}=await import('./fittingRoom.js?v=271')
   if(id!==attempt)return
   if(!file){
     const res=await fetch('./assets/'+slot+'.glb')
     if(!res.ok)throw Error('Model unavailable. Try again.')
     file=new File([await res.blob()],slot+'.glb')
   }
   if(id!==attempt)return
   fitting??=room($('fighter3d'))
   const stats=await fitting.open(file,local?null:slot)
   if(id!==attempt||!stats)return
   ready=true;$('stopMove').textContent='Pause'
   fitting.refresh(state,logo)
   if(local)files.set(slot,file)
   fitting.portrait(view==='hairView')
   $('rigInfo').textContent=(local?'Local · ':'')+stats
 }catch(e){
   if(id!==attempt)return
   ready=false;files.delete(slot);fitting?.clear()
   $('rigInfo').textContent='Could not preview. '+e.message
 }
 display()
}
$('restore').onclick=()=>{files.delete(slot);$('modelFile').value='';openFile()}
$('modelFile').onchange=e=>{if(e.target.files[0])openFile(e.target.files[0])}
$('testMove').onclick=()=>{view='fitView';fitting.portrait(false);display();fitting.move();$('stopMove').textContent='Pause'}
$('stopMove').onclick=()=>$('stopMove').textContent=fitting.pause()?'Resume':'Pause'
;['fullFit','torsoFit','faceFit'].forEach((k,i)=>$(k).onclick=()=>fitting.zoom(i))
restore('women',$('slot'))
load()
