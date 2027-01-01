// Presets change the cuts and accessories, leaving team colors and logos alone.
export function kitPresets(host,apply){
 const buttons=[['MMA','mma'],['Muay Thai','thai'],['Boxing','box'],['BJJ','gi'],['Kickboxing','kick'],['Sambo','sambo']]
 const grid=document.createElement('div')
 grid.style='display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;margin:8px 0 16px'
 for(const [label,cut] of buttons){
   const button=document.createElement('button')
   button.type='button';button.textContent=label;button.style='padding:11px 1px;font-size:13px;width:100%;margin:0'
   button.onclick=()=>apply(cut)
   grid.append(button)
 }
 const title=document.createElement('small');title.textContent='Equip a full set';host.prepend(title,grid)
}
export function accessories(cut){
 const thai=cut==='thai'
 return {headband:thai,wraps:thai,armbands:thai,boots:cut==='kick'}
}
