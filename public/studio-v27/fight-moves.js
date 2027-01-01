// UVC engine event -> V27 animator mapping. Pure data/functions, fixture-tested.
export const ENGINE_MOVES=['jab','cross','combo','hook','uppercut','overhand','elbow','spinelbow','spinbackfist','legkick','bodykick','headkick','teep','spinwheel','pressure','knee','flyingknee','clinch-tie','clinch-pin','clinch-break','takedown-shot','takedown-land','advance','control-top','groundstrike','sub','sub-bottom','escape','guard-break','subfinish','celebrate','reset'];
export const ENGINE_REACTS=['block','slip','check','hurt','kickreact','wobble','backup','sprawl','bottom','frame','top-defend','top-release','clinch-defend','tap','down','ko','reset'];
export const ENGINE_KINDS=['round','corner','foul','strike','power','counter','defense','knockdown','wobble','pressure','clinch','control','takedown','advance','sub','escape','finish','action','reset','energy'];
export const ENGINE_STATES=['distance','pocket','cage','clinch','guard','top','mount','back','scramble','corner','ground'];
const A={jab:'SnapJab',cross:'PowerCross',combo:'Combo123',hook:'LeadHookHead',uppercut:'LeadUppercut',overhand:'OverhandRight',elbow:'HorizontalElbow',spinelbow:'SpinningBackElbow',spinbackfist:'SpinningBackFist',legkick:'LowCalfKick',bodykick:'RearBodyKick',headkick:'HeadRoundhouseKick',teep:'TeepRear',spinwheel:'SpinningWheelKick',pressure:'PendulumStepForward',knee:'ClinchKnee',flyingknee:'FlyingKnee','clinch-tie':'PlumbClinch','clinch-pin':'CagePinPressLoop','clinch-break':'ClinchBreakPushOff','takedown-shot':'DoubleLegShoot','takedown-land':'DoubleLegShoot',advance:'GuardPassToreando','control-top':'SideControlTop',groundstrike:'GnPPunchGuardTop',sub:'RearNakedChokeAttack','sub-bottom':'TriangleChokeAttack',escape:'TechnicalStandUp','guard-break':'ShrimpHipEscape',subfinish:'RearNakedChokeAttack',celebrate:'VictoryHandsUp',reset:null};
const B={...A,jab:'Jab',cross:'Cross',combo:'JabLowKickCombo',hook:'LeadHook',pressure:'StepForward',elbow:'HorizontalElbow'};
const C={...A,jab:'SnapJab',cross:'CastingOverhandToClinch',combo:'Combo12',pressure:'StepForward',advance:'GuardPassToreando'};
export function moveFor(move,pedigree='A',state='distance'){
 if(move==='reset')return null;
 const table=pedigree==='B'?B:pedigree==='C'?C:A;
 if(move==='groundstrike'){
  if(state==='mount')return 'GnPHammerfistMount';
  if(state==='top'||state==='back')return 'GnPElbowSideControl';
  return 'GnPPunchGuardTop';}
 if(move==='sub'||move==='subfinish'){
  if(state==='back')return 'RearNakedChokeAttack';
  if(state==='mount')return 'KimuraAttack';
  if(state==='guard')return 'ArmbarAttack';
  return 'GuillotineAttack';}
 if(move==='control-top'){
  return {guard:'ClosedGuardTop',top:'SideControlTop',mount:'FullMountTop',back:'BackControlAttack'}[state]||'SideControlTop';}
 return table[move]??'SnapJab';}
export function reactFor(react,pedigree='A',state='distance'){
 if(react==='reset')return null;
 const ground=['guard','top','mount','back','ground'].includes(state);
 const map={
  block:pedigree==='B'?'DutchBlockShell':'HighGuardShell',
  slip:'SlipLeft',check:pedigree==='B'?'ShinCheckLeft':'LegCheckLeft',
  hurt:'HeadHit',kickreact:'BodyHit',wobble:'LegBuckle',backup:'StepBack',
  sprawl:'SprawlDefense',bottom:ground?({guard:'ClosedGuardBottom',top:'SideControlBottom',mount:'FullMountBottom',back:'BackControlDefend'}[state]||'SideControlBottom'):'Knockdown',
  frame:ground?'GroundHitDefend':'HighGuardShell',
  'top-defend':state==='back'?'RearNakedChokeDefend':state==='guard'?'ArmbarDefend':'GuillotineDefend',
  'top-release':'TechnicalStandUp','clinch-defend':'SingleCollarTieLoop',
  tap:'TapOut',down:'Knockdown',ko:'Knockout',reset:null};
 return map[react]??'HeadHit';}
export function positionFor(state,actor=0){
 const gap={distance:1.9,pocket:1.35,cage:1.0,clinch:.95,guard:.85,top:.9,mount:.55,back:.55,scramble:1.2,corner:2.6,ground:.85}[state]??1.9;
 const ground=['guard','top','mount','back','ground'].includes(state);
 return {gap,ground,topSide:ground?actor:null,
  lateral:state==='top'?.42:state==='guard'?.18:0,
  camera:ground?'ground':['clinch','cage'].includes(state)?'clinch':'broadcast'};}
export function celebrationFor(finishStyle,pedigree='A'){
 if(pedigree==='B')return 'VictoryTaunt';
 if(finishStyle==='crowd-hype')return 'HybridVictoryRaise';
 return 'VictoryHandsUp';}
export function eventPlan(event,pedigrees=['A','A']){
 const actor=(event.actor===0||event.actor===1)?event.actor:null;
 const defender=actor===null?null:1-actor;
 const state=event.state||'distance';
 return {actor,defender,state,kind:event.kind||'action',
  move:actor===null?null:moveFor(event.move||'reset',pedigrees[actor],state),
  react:defender===null?null:reactFor(event.react||'reset',pedigrees[defender],state),
  position:positionFor(state,actor??0),
  hold:['control','advance','sub','clinch'].includes(event.kind)};}
