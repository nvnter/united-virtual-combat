export const sleeves=['Dragon & peony','Crowned lion & clock','Samurai & waves','Skull & raven']
export const pieces=['Wolf','Eagle','Tiger','Spartan','Boxing gloves','Sacred heart','King cobra','Sun mandala','Chain breaker']
export const flash=pieces.map((name,i)=>({name,i,category:'Black & grey',id:'art-'+i,g:6}))
const sheets={}
let loading
export function loadArt(){
 if(typeof Image==='undefined')return Promise.resolve()
 return loading??=Promise.all(['flash','sleeves'].map(async name=>{
   const img=new Image()
   img.src=new URL('./assets/'+name+'.png',import.meta.url).href
   await img.decode()
   sheets[name]=img
 })).catch(e=>{loading=null;throw e})
}
// White paper becomes bare skin. Red and black pigments remain independent.
const tiles=new Map()
export function printArt(full,id,color='#111115',accent='#991921'){
 const key=[full,id,color,accent].join(':')
 if(tiles.has(key))return tiles.get(key)
 const source=full?sheets.sleeves:sheets.flash
 if(!source)return null
 const tile=document.createElement('canvas')
 tile.width=full?384:416;tile.height=full?1024:416
 const ctx=tile.getContext('2d'),w=source.width/(full?4:3),h=source.height/(full?1:3)
 ctx.drawImage(source,(full?id:id%3)*w+2,(full?0:Math.floor(id/3))*h+2,w-4,h-4,0,0,tile.width,tile.height)
 const pixels=ctx.getImageData(0,0,tile.width,tile.height),d=pixels.data
 const rgb=c=>[1,3,5].map(j=>parseInt(c.slice(j,j+2),16))
 const black=rgb(color),red=rgb(accent)
 for(let i=0;i<d.length;i+=4){
   const r=d[i],g=d[i+1],b=d[i+2],a=Math.min(1,Math.max(0,(244-g)/231))
   const f=Math.min(1,Math.max(0,(r-(g+b)*.5-10)/85))
   for(let k=0;k<3;k++)d[i+k]=black[k]*(1-f)+red[k]*f
   d[i+3]=Math.round(255*a)
 }
 ctx.putImageData(pixels,0,0)
 if(tiles.size>15)tiles.delete(tiles.keys().next().value)
 tiles.set(key,tile)
 return tile
}
