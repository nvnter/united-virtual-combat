import {motif as mensMotif} from './kitArt.js'
const names=['Rail','Slash','Chevron','Arc','Flash']
const layouts=['Core','Double','Triple','Split','Rush']
function series(cut,count,prefix,length){
 return Array.from({length:count},(_,i)=>({id:prefix+i,cut,length,i,name:layouts[Math.floor(i/5)]+' '+names[i%5]}))
}
export const tops=[...series('Sports bra',25,'bra',0),...series('Rash guard',15,'rash',0)]
export const bottoms=[...series('MMA shorts',25,'mma',146),...series('Compression shorts',20,'comp',113),...series('Muay Thai shorts',25,'thai',127),...series('Boxing trunks',15,'box',179),...series('Leggings',15,'leg',306)]
export const suits=[...series('BJJ gi',15,'gi',293),...series('Kickboxing',15,'kick',153),...series('Combat Sambo',10,'sambo',113)]
export const slots=['W_Athletic','W_Muscular','W_Powerhouse']
export const styles=['Fight braids','Braided bun','High ponytail','Twin braids','Cornrows','Box braids','Double bun','Top knot','Ponytail','Short locs','High locs','Afro short','Afro round','Short curls','Buzz cut','Bald']
export function drawKit(c,state,back,logo){
 const suit=suits.find(d=>d.id===state.suit),top=suit||tops.find(d=>d.id===state.top)||tops[0],bottom=suit||bottoms.find(d=>d.id===state.bottom)||{cut:'Boxing trunks',length:179,i:parseInt(state.bottom.slice(3))}
 const jacket=suit&&suit.cut!=='Kickboxing',bra=top.cut==='Sports bra'||top.cut==='Kickboxing'
 const {upper,lower,accent,trim,belt}=state
 const path=s=>new Path2D(s)
 c.setTransform(2,0,0,2,0,0);c.clearRect(0,0,480,600)
 const line=(p,color,w)=>{c.strokeStyle=color;c.lineWidth=w;c.stroke(path(p))}
 const fill=(p,color)=>{c.fillStyle=color;c.fill(path(p))}
 function logoAt(where,x,y,w){
   if(!logo||state.logoAt!==where)return
   const f=w*(+state.logosize||1)/Math.max(logo.width,logo.height)
   c.save();c.translate(x,y-(+state.logoy||0)*75);c.rotate(-(+state.logoangle||0)*Math.PI/180)
   c.drawImage(logo,-logo.width*f/2,-logo.height*f/2,logo.width*f,logo.height*f);c.restore()
 }
 function piece(shape,color,i,y,h,width){
   const p=path(shape);c.save();c.shadowColor='#0009';c.shadowBlur=22;c.shadowOffsetY=13;c.fillStyle=color;c.fill(p);c.restore()
   c.save();c.clip(p);c.translate(240,y);c.scale(width/100,h/160)
   const group=Math.floor(i/5)
   for(const sign of [-1,1]){
     c.save();c.scale(sign,1)
     if(group===3&&sign===(back?-1:1)){c.fillStyle=accent;c.fillRect(0,-20,240,220)}
     if(state.women===false){
       mensMotif(c,i,accent,trim);c.restore();continue
     }
     const n=[1,2,3,2,5][group]
     for(let k=0;k<n;k++){
       c.save();c.translate(-k*(group===4?10:15),0)
       const motif=['M78 -10L78 180','M115 -5L38 170','M115 0L63 80L115 160','M110 -10Q10 80 110 170','M108 -5L56 87L84 73L29 176'][i%5]
       line(motif,k%2||group===3?trim:accent,n===1?24:n===5?5:10)
       c.restore()
     }
     c.restore()
   }
   c.restore();c.save();c.clip(p)
   const grad=c.createLinearGradient(90,0,390,0)
   for(const [x,v] of [[0,'#0006'],[.24,'#fff2'],[.43,'#0002'],[.67,'#fff1'],[1,'#0006']])grad.addColorStop(x,v)
   c.fillStyle=grad;c.fill(p);c.strokeStyle=trim;c.lineWidth=6;c.stroke(p)
   c.fillStyle="#fff";c.globalAlpha=.027;for(let j=0;j<h;j+=4)c.fillRect(0,y+j,480,.6)
   c.restore()
 }
 const L=bottom.length,Y=250+L,tight=['Leggings','Compression shorts','Combat Sambo'].includes(bottom.cut)
 const w=tight?115:144,inside=L>240?52:15
 const pants='M136 250 Q116 283 '+(240-w)+' 328 L'+(240-w+(L>240?15:0))+' '+(Y-8)+' L'+(240-inside)+' '+Y+' L240 329 L'+(240+inside)+' '+Y+' L'+(240+w-(L>240?15:0))+' '+(Y-8)+' L'+(240+w)+' 328 Q364 283 344 250Z'
 piece(pants,lower,bottom.i,250,L,134)
 fill('M136 250H344L351 280H129Z',jacket?lower:accent)
 if(!jacket)line('M132 278 H348 M137 252 H343',trim,3)
 if(bottom.cut==='Muay Thai shorts'||bottom.cut==='Boxing trunks')for(let y=256;y<278;y+=5)line('M136 '+y+'h208','#0005',2)
 c.font='italic 900 17px Arial';c.textAlign='center';c.fillStyle=parseInt(accent.slice(3,5),16)>150?'#111820':'#ffffff';if(!jacket&&(state.logoAt!=='Waist'||!logo))c.fillText('UVC',240,271)
 if(!back){logoAt('Waist',240,269,35);logoAt('Left thigh',302,313,46);logoAt('Right thigh',178,313,46)}
 const shape=bra?'M145 208L132 143Q168 119 160 45L197 37Q240 '+(back?62:157)+' 283 37L320 45Q312 119 348 143L335 208Z':
 'M146 232L136 112L83 220L23 194L87 52L194 22Q240 '+(back?44:91)+' 286 22L393 52L457 194L397 220L344 112L334 232Z'
 piece(shape,upper,top.i,30,bra?178:202,107)
 if(bra){fill('M141 186H339L335 208H145Z',accent);line('M144 205H336',trim,3)}
 else if(!back&&!jacket)line('M186 26L143 110M294 26L337 110',trim,3)
 if(jacket){
   if(!back){
     const collar='M188 26Q211 83 239 110 M292 26Q271 91 214 145L207 227'
     line(collar,'#0008',24);line(collar,upper,20);line(collar,trim,3)
     line('M282 25Q259 90 205 141L198 227',accent,4)
     line('M279 97h40v34h-40z',trim,1.8)
     if(!logo||state.logoAt!=='Chest'){c.fillStyle=trim;c.font='italic 900 13px Arial';c.fillText('UVC',299,119)}
   }
   line('M143 201H337',belt,22)
   if(!back){
     line('M221 241L240 194L264 237','#0008',18)
     line('M221 241L240 194L264 237',belt,14)
     line('M218 226l12 6M252 229l11 -6',trim,4)
     fill('M226 193L247 189L254 207L234 212Z',belt)
   }
 }
 if(back)logoAt('Back',240,state.women===false&&!jacket?301:116,60)
 else logoAt('Chest',jacket?299:240,jacket?114:129,jacket?32:70)
 if(state.glove){
   for(const x of [48,432]){
     c.save();c.translate(x,313);c.scale(x===48?1:-1,1)
     const boxing=state.glove.startsWith('Boxing')
     const glove=boxing?'M-24 29Q-50 -45 -7 -49Q34 -54 30 -12Q54 -14 27 29Z':'M-26 29L-33 -29Q-29 -40 24 -35L28 -12Q53 -13 24 29Z'
     fill(glove,state.gloveColor);line(glove,trim,2)
     const n=+state.gloveIndex||0
     for(let dir of [-1,1])for(let j=0;j<1+Math.floor(n/5);j++){
       const x=dir*(23-j*4)
       line('M'+x+' -29L'+(x+dir*[0,-6,4,-3,-8][n%5])+' -7L'+(x+dir*[0,-4,-9,4,-10][n%5])+' 21',trim,1.6)
     }
     if(!boxing)for(let k=-19;k<25;k+=13)line('M'+k+' -35v13',trim,2)
     fill('M-25 23H26V49H-25Z',state.cuff)
     if(x!==48)c.scale(-1,1);if(!back)logoAt('Gloves',0,-4,39)
     c.restore()
   }
 }
}
