import {kitPresets,accessories} from './gearPresets.js'
import {pieces,sleeves,loadArt} from './artwork.js'
import {tattoos} from './TattooCollection.js?v=130'
import {shorts,gloves,traditional} from './GearCollection.js'
const $=id=>document.getElementById(id)
const inkFields={design:'design',side:'side',x:'x',y:'y',width:'width',height:'inkHeight',color:'inkColor',accent:'inkAccent',opacity:'opacity',rotation:'rotation',text:'text'}
const fresh=()=>({design:tattoos[0].id,side:1,x:-.054,y:.732,width:.114,height:.114,color:'#161616',accent:'#772222',opacity:.85,rotation:0,text:'UVC'})
const options=(list,group)=>list.map(d=>new Option(d[group]+' · '+d.name,d.id))
export function panels({aim,change}){
 let arms,side,body,ink,gear,active,part,version=0
 const inkBtn=$('inkBtn'),gearBtn=$('gearBtn'),links=gearBtn.parentNode
 for(const [id,list] of [['shorts',shorts],['gloves',gloves],['uniform',traditional]])
   $(id).replaceChildren(new Option('None',''),...options(list,'cut'))
 $('design').replaceChildren(...options(tattoos,'category'))
 const inputs=[...$('gearPanel').querySelectorAll('select,input:not([type=file])')]
 const value=e=>e.type==='checkbox'?e.checked:e.value
 const defaults=Object.fromEntries(inputs.map(e=>[e.id,value(e)]))
 const blanks=()=>({upper:'',lower:'',sleeve:'',turn:0,color:'#101016',accent:'#ae1619'})
 for(const key of ['sleeve','upper','lower']){
   const choices=key==='sleeve'?sleeves:pieces
   $(key).replaceChildren(new Option(key==='sleeve'?'Separate pieces':'None',''),...choices.map((name,i)=>new Option(name,i+1)))
 }
 function gallery(grid,names,n,file,onChoose){
   names.forEach((name,i)=>{
     const b=document.createElement('button')
     b.title=name;b.setAttribute('aria-label',name)
     b.style.backgroundImage='url(./assets/'+file+'.png)'
     b.style.backgroundSize=n*100+'% '+(names.length/n*100)+'%'
     b.style.backgroundPosition=(i%n*100/(n-1))+'% '+(Math.floor(i/n)*100/Math.max(1,names.length/n-1))+'%'
     b.onclick=()=>onChoose(i)
     $(grid).append(b)
   })
 }
 gallery('sleeveGrid',sleeves,4,'sleeves',i=>{$('sleeve').value=i+1;$('sleeve').oninput()})
 gallery('pieceGrid',pieces,3,'flash',i=>{$('design').value='art-'+i;$('design').dispatchEvent(new Event('input'))})
 function displayArm(){
   const a=arms[side]||blanks()
   for(const k of ['sleeve','upper','lower'])$(k).value=a[k]||''
   $('turnInk').value=a.turn||0
   $('armColor').value=a.color;$('armAccent').value=a.accent
   $('splitArm').hidden=!!a.sleeve
   Array.from($('sleeveGrid').children).forEach((el,i)=>el.setAttribute('aria-pressed',Number(a.sleeve)===i+1))
 }
 function area(name){
   side=name
   $('bodyInk').hidden=!!side;$('armControls').hidden=!side
   for(const k of ['left','right','chest'])$(k+'Tab').setAttribute('aria-pressed',k===(side||'chest'))
   if(side){
     displayArm()
     const sign=side==='left'?1:-1
     aim(2,-sign*.78,sign)
   }else aim(2,ink[active]?.side===-1?Math.PI:0)
 }
 for(const k of ['left','right','chest'])$(k+'Tab').onclick=()=>area(k==='chest'?'':k)
 for(const k of ['upper','lower','sleeve','turnInk','armColor','armAccent'])$(k).oninput=()=>{
   arms[side]={upper:$('upper').value,lower:$('lower').value,sleeve:$('sleeve').value,turn:+$('turnInk').value,color:$('armColor').value,accent:$('armAccent').value}
   displayArm();save('arms',arms)
 }
 $('clearArm').onclick=()=>{delete arms[side];displayArm();save('arms',arms)}
 function close(){
   part=null
   for(const el of [inkBtn,gearBtn])el.setAttribute('aria-expanded','false')
   for(const id of ['gearPanel','inkPanel','applyRow'])$(id).hidden=true
 }
 function finish(){
   close();aim(0,.15)
   links.closest('aside').scrollTop=0
   if(innerWidth<=760)window.scrollTo(0,0)
 }
 function select(kind){
   if(part===kind)return finish()
   if(!$('groom').hidden)$('edit').click()
   close();part=kind
   $(kind+'Btn').setAttribute('aria-expanded','true')
   $(kind+'Panel').hidden=$('applyRow').hidden=false
   $('feedback').textContent='Changes save automatically to your fighter.'
   if(kind==='ink'){
     area('')
     const current=version
     loadArt().then(()=>{
       if(version===current){change('ink',ink);if(Object.keys(arms).length)change('arms',arms)}
     }).catch(()=>{$('feedback').textContent='Artwork could not load. Reopen Tattoos to retry.'})
   }else aim(0,.15)
   if(innerWidth>760){
     const aside=links.closest('aside')
     aside.scrollTop+=links.offsetTop-aside.offsetTop-aside.scrollTop
   }else links.scrollIntoView({block:'start'})
 }
 $('edit').addEventListener('click',close)
 $('finish').onclick=finish
 inkBtn.onclick=()=>select('ink')
 gearBtn.onclick=()=>select('gear')
 function save(key,data,image){
   change(key,data,image)
   try{
     const k='uvc.studio8.'+body+'.'+key
     if(key==='ink'&&!data.length)localStorage.removeItem(k)
     else localStorage.setItem(k,JSON.stringify(data))
     $('feedback').textContent='Saved to your fighter.'
   }catch{$('feedback').textContent='Save failed. Export to keep your edits.'}
 }
 function refresh(){
   $('empty').hidden=!!ink.length
   $('layers').hidden=!ink.length
   $('add').disabled=$('surname').disabled=ink.length>=4
   $('layer').replaceChildren(...ink.map((l,i)=>new Option((i+1)+' · '+(tattoos.find(t=>t.id===l.design)?.name||'Design'),i)))
   if(!ink.length)return
   $('layer').value=active
   const layer=ink[active]
   for(const [k,id] of Object.entries(inkFields))$(id).value=layer[k]
   const t=tattoos.find(t=>t.id===layer.design)
   Array.from($('pieceGrid').children).forEach((el,i)=>el.setAttribute('aria-pressed',layer.design==='art-'+i))
   $('nameFit').hidden=!(t?.g===4&&t.i%5===0)
   $('letterSize').selectedIndex=layer.height>=.335?1:0
   $('arch').value=String(layer.arch??1.1).replace(/^0\./,'.')
   $('word').hidden=!(t?.g===4&&[0,1,4].includes(t.i%5))
 }
 function add(name){
   if(ink.length>=4)return
   ink.push(name?{...fresh(),design:'ink-4-0',side:-1,x:0,y:.76,width:.29,height:.38,text:'McBeth'}:fresh())
   active=ink.length-1;refresh()
   aim(2,name?Math.PI:0);save('ink',ink)
   if(name){$('text').focus({preventScroll:true});$('text').select()}
 }
 $('letterSize').onchange=()=>{ink[active].height=+$('letterSize').value;refresh();save('ink',ink)}
 $('arch').onchange=()=>{ink[active].arch=+$('arch').value;save('ink',ink)}
 $('add').onclick=()=>add(false)
 $('surname').onclick=()=>add(true)
 $('remove').onclick=()=>{ink.splice(active,1);active=Math.max(0,active-1);refresh();save('ink',ink);aim(2,ink[active]?.side===-1?Math.PI:0)}
 $('layer').onchange=()=>{active=+$('layer').value;refresh();aim(2,ink[active].side===-1?Math.PI:0)}
 for(const [key,id] of Object.entries(inkFields))$(id).oninput=e=>{
   ink[active][key]=['text','design','color','accent'].includes(key)?e.target.value:+e.target.value
   if(key==='design')refresh()
   if(key==='side')aim(2,ink[active].side===-1?Math.PI:0)
   save('ink',ink)
 }
 kitPresets($('gearPanel'),cut=>{
   const uniform=({gi:'BJJ gi-2',sambo:'Combat Sambo-6',kick:'Kickboxing-4'})[cut]||''
   const shorts=({mma:'MMA-6',thai:'Muay Thai-10',box:'Boxing-14'})[cut]||gear.shorts
   const gloves=cut==='gi'?'':['box','kick','thai'].includes(cut)?'Boxing-glove-4':'MMA-glove-1'
   Object.assign(gear,accessories(cut),{uniform,shorts,gloves})
   for(const el of inputs)el[el.type==='checkbox'?'checked':'value']=gear[el.id]
   syncGear();save('gear',gear)
 })
 function syncGear(){
   $('boots').disabled=!!gear.uniform?.startsWith('Kickboxing');$('boots').checked=$('boots').disabled||gear.boots
   $('shorts').disabled=!!gear.uniform
   $('shorts').parentNode.firstChild.nodeValue=gear.uniform?'Shorts · traditional outfit active':'Shorts'
   $('clearlogo').disabled=!gear.logoData
 }
 for(const el of inputs)el.oninput=()=>{
    gear[el.id]=value(el);syncGear();save('gear',gear)
 }
 $('clearlogo').onclick=()=>{version++;$('logo').value='';gear.logoData=null;syncGear();save('gear',gear,null)}
 $('logo').onchange=async e=>{
   const token=++version,file=e.target.files[0]
   if(!file)return
   try{
     if(file.size>5000000)throw Error('Use a logo under 5 MB.')
     const img=await createImageBitmap(file),canvas=document.createElement('canvas')
     const ratio=Math.min(1,512/Math.max(img.width,img.height))
     canvas.width=Math.max(1,Math.round(img.width*ratio));canvas.height=Math.max(1,Math.round(img.height*ratio))
     canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);img.close()
     if(token!==version)return
     gear.logoData=canvas.toDataURL('image/png');syncGear();save('gear',gear,canvas)
   }catch(err){$('feedback').textContent=err.message}
 }
 $('exportPart').onclick=()=>{
   const data=part==='ink'?{version:2,body,layers:ink,arms}:{...gear,body,version:2}
   const a=document.createElement('a')
   a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
   a.download='UVC_'+body+'_'+part+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)
 }
 return (id,looks)=>{
   close();version++;body=id
   inkBtn.disabled=gearBtn.disabled=!id
   if(!id)return
   arms=looks.arms||{};ink=looks.ink||[];active=0;gear={...defaults,...looks.gear}
   for(const e of inputs)e[e.type==='checkbox'?'checked':'value']=gear[e.id]
   $('logo').value='';syncGear();refresh()
 }
}
