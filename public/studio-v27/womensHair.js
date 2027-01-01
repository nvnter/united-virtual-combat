import * as T from 'three'
import {cut} from './hairMesh.js?v=270'
const V=(...xyz)=>new T.Vector3(...xyz)
// Use the same radial head profile as the five fitted studio rigs.
export function womensCut(profile,{hair,color}){
 const special=['Fight braids','Braided bun','High ponytail','Twin braids'].indexOf(hair)
 const group=new T.Group()
 profile.root.add(group)
 const base=cut({...profile,root:group},{hair:special<0?hair:'Cornrows',color})
 if(special<0)return group
 const strands=[]
 function rope(points,radius){
   const path=new T.CatmullRomCurve3(points)
   strands.push(new T.TubeGeometry(path,points.length*2,radius,6,false))
 }
 function plait(x,y,z,length){
   for(let j=0;j<3;j++){
     let points=[]
     for(let k=0;k<=64;k++){
       const f=k/64,a=2*Math.PI*(f*6+j/3)
       points.push(V(x*(1-.14*f)+.079*Math.cos(a)*(1-.55*f*f),y-length*f,z-.29*Math.sin(f*2)+.045*Math.sin(2*a)))
     }
     rope(points,.068)
   }
 }
 if(special===0||special===3){
   const count=special===0?4:2
   for(let j=0;j<count;j++){
     const x=(j-(count-1)/2)*(count===4?.36:.84)
     const a=1.48,t=Math.PI-Math.asin(x),r=profile.surface(t,a)
     plait(x*r,Math.cos(a)*r,-Math.sqrt(1-x*x)*r,count===4?1.27-.16*Math.abs(x):1.77)
   }
 }else if(special===1){
   for(let j=0;j<12;j++){
     const pts=[]
     for(let k=0;k<=52;k++){
       const a=k*Math.PI/26,b=2*Math.PI*j/12+.11*Math.sin(5*a)
       pts.push(V(.39*Math.cos(a),.53+.33*Math.sin(a)*Math.sin(b),-.92+.33*Math.sin(a)*Math.cos(b)))
     }
     rope(pts,.063)
   }
 }else{
   for(let j=0;j<18;j++){
     const x=.13*Math.sin(4*j),y=.12*Math.cos(4*j)
     rope([V(0,.68,-.62),V(x,.92+y,-.95),V(x*1.4,.78+y,-1.32),V(x*1.8,.13,-1.49+y),V(x*1.6,-.74+.18*Math.sin(j),-1.38+y)],.055)
   }
 }
 for(const g of strands)group.add(new T.Mesh(g,new T.MeshStandardMaterial({color,roughness:.8})))
 return group
}
