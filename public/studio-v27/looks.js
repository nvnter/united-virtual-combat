const key=(body,part)=>'uvc.studio8.'+body+'.'+part
export function read(body,part){
 try{return JSON.parse(localStorage.getItem(key(body,part)))}catch{return null}
}
export function choose(body,ped){
 try{sessionStorage.setItem('uvc.selection',JSON.stringify({body,ped}))}catch{}
}
export function selection(){
 try{return JSON.parse(sessionStorage.getItem('uvc.selection'))||{}}catch{return {}}
}
