export const cuts=['MMA','Muay Thai','Boxing'];
const motifs=['Classic','Split','Tiger','Flame','Lightning','Diamond','Wave','Chevron','Stripe','Camo','Crown','Dragon','Circuit','Gradient','Racing','Stars','Tribal','Checkered','Slash','Rings','Gladiator','Retro','Neon','Storm','Champion'];
export const shorts=cuts.flatMap((cut,i)=>motifs.slice(0,i===2?20:25).map((name,index)=>({id:`${cut}-${index}`,cut,name,index})));
export const gloves=['MMA','Boxing'].flatMap(cut=>motifs.slice(0,15).map((name,index)=>({id:`${cut}-glove-${index}`,cut,name,index})));
export const traditional = [ ['BJJ gi',15], ['Kickboxing',15], ['Combat Sambo',10] ].flatMap(([cut,count])=>motifs.slice(0,count).map((name,index)=>({id:`${cut}-${index}`,cut,name,index})));
