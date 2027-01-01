const key=group=>'uvc.studio8.last.'+group
export function remember(group,body){
 try{localStorage.setItem(key(group),body)}catch{}
}
export function restore(group,select,preferred){
 let id=preferred
 try{id??=localStorage.getItem(key(group))}catch{}
 if([...select.options].some(o=>o.value===id))select.value=id
}
export function savePedigree(body,ped){
 try{localStorage.setItem('uvc.studio8.'+body+'.ped',JSON.stringify(ped))}catch{}
}
