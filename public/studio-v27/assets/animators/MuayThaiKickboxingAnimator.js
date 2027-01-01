/**
 * UVC | MuayThaiKickboxingAnimator.js
 * No imports. Uses the math types of the supplied Three.js Object3D.
 * Construct on a freshly loaded humanoid T/A bind pose, before playing clips.
 * Use a separate skeleton per fighter and uniform scaling. Times are seconds.
 * +X anatomical left, +Y up, +Z forward in the inferred fighter frame.
 * Distances below are fractions of average thigh + shin length.
 */
const RAD = Math.PI / 180;
const clamp = x => Math.max(-1, Math.min(1, x));
const smooth = t => t*t*(3-2*t);
const sides = ['Left','Right'];
const names = {
  Hips:['hips','pelvis'], Spine:['spine','spine0','spine00','spine001'],
  Spine1:['spine1','spine01','spine002','chest'],
  Spine2:['spine2','spine02','spine003','upperchest'],
  Neck:['neck','neck1','neck01','necktwist01'], Head:['head']
};
const limbs = {
  Shoulder:['shoulder','clavicle','collar'], Arm:['arm','upperarm','humerus'],
  ForeArm:['forearm','lowerarm','elbow'], Hand:['hand','wrist'],
  UpLeg:['upleg','upperleg','thigh'], Leg:['leg','lowerleg','calf','shin','knee'],
  Foot:['foot','ankle']
};
for (const side of sides) for (const part of Object.keys(limbs)) {
  const s = side.toLowerCase(), l = s[0];
  names[side+part] = [];
  for (const n of limbs[part]) names[side+part].push(s+n,n+s,n+l,l+n);
}
function mapBones(root, overrides) {
  const nodes = new Set(), result = {}, taken = new Set();
  root.traverse(o => {
    if (o.isBone) nodes.add(o);
    if (o.isSkinnedMesh && o.skeleton) o.skeleton.bones.forEach(b => nodes.add(b));
  });
  const clean = n => n.toLowerCase().replace(/[^a-z0-9]/g,'');
  const pool = Array.from(nodes, b => [b,clean(b.name)]);
  // 3D Valley's extended rig splits the waist and pelvis under Hip.
  // Use their common parent for whole-body motion. Explicit overrides win.
  const waist = pool.map(e=>e[0]).find(b=>clean(b.name).endsWith('waist'));
  if (waist && waist.parent && waist.parent.children.some(b=>clean(b.name).endsWith('pelvis'))
      && clean(waist.parent.name).endsWith('hip')) {
    overrides=Object.assign({Hips:waist.parent,Spine:waist}, overrides);
  }
  // Longest suffix wins, so LeftUpLeg cannot be mistaken for LeftLeg.
  const matches = [];
  for (const key of Object.keys(names)) {
    const value = overrides[key];
    if (value) {
      const b = typeof value === 'string' ? root.getObjectByName(value) : value;
      if (!nodes.has(b) || taken.has(b)) throw Error('Invalid bone override '+key);
      result[key]=b; taken.add(b);
    }
    for (const [b,n] of pool) for (const alias of names[key]) {
      if (n.endsWith(alias)) matches.push([key,b,alias.length+(n===alias?100:0)]);
    }
  }
  for (const [k,b] of matches.sort((a,b)=>b[2]-a[2])) {
    if (!result[k] && !taken.has(b)) { result[k]=b; taken.add(b); }
  }
  const missing = Object.keys(names).filter(k=>!result[k]);
  if (missing.length) throw Error('Missing bones: '+missing.join(', ')+'. Supply options.bones overrides.');
  return result;
}

// Lead (a) and rear (b). Arm channels are elevation from hanging,
// outward yaw, inward elbow swivel, elbow flexion, wrist roll, shoulder reach.
// Leg channels are stance width, ankle lift, depth, toe yaw, foot pitch.
function arm(s,e,y,r,f,w=0,h=0) {
  return {[s+'E']:e,[s+'Y']:y,[s+'R']:r,[s+'F']:f,[s+'W']:w,[s+'H']:h};
}
function leg(s,x,u,z,y=0,p=0) {
  return {[s+'x']:x,[s+'u']:u,[s+'z']:z,[s+'y']:y,[s+'p']:p};
}
const A=(...v)=>arm('a',...v), B=(...v)=>arm('b',...v);
const L=(...v)=>leg('a',...v), R=(...v)=>leg('b',...v);
const pose=(...v)=>Object.assign({},...v);

// Free-leg channels: lift from vertical, outward azimuth, inward rotation,
// knee bend, ankle point and weight of the free solution versus planted IK.
function air(s,e,y,r,k,p,w=1) {
  return {[s+'lift']:e,[s+'out']:y,[s+'roll']:r,[s+'knee']:k,[s+'point']:p,[s+'free']:w};
}
const lead=(...v)=>air('a',...v),rear=(...v)=>air('b',...v);
const mobileGuard=pose({x:0,y:-.108,z:0,hip:-21,chest:-28,bend:6,tilt:0,chin:10,
  look:0,nod:0,spin:0,pelvis:0,bank:0,travel:0,lateral:0,turn:0},
  A(42,-4,18,124,3,12),B(37,-4,18,134,2,11),
  L(.216,0,.252,8),R(.216,.032,-.252,32,10),
  lead(33,9,0,43,9,0),rear(10,21,0,41,24,0));
const keys=Object.keys(mobileGuard);
const clips=Object.create(null);
const thai=Object.create(null);
function register(bank,guard,name,frames,mode='idle') {
  let time=0;
  const events=[];
  const list=frames.map(([dt,p,ease='smooth',strike,limb])=>{
    time+=dt;
    if(strike) events.push({time,strike,limb});
    return {time,p:pose(guard,p),ease};
  });
  bank[name]={name,list,mode,duration:time,events};
}

// Dutch and Karate-influenced entries.
{
const guard=mobileGuard;
const clip=(...args)=>register(clips,guard,...args);
clip('KickboxingIdle',[[0,{}],
  [.187,pose({x:-.039,y:-.078,z:-.04,chest:-23},L(.216,.047,.254,10,13),A(45,-3,17,118,2,14))],
  [.189,{y:-.133,bend:8}],
  [.207,pose({x:.033,y:-.083,z:.042,chest:-33},R(.216,.067,-.252,30,19),B(39,-5,18,132,2,11))],
  [.195,{}]],'loop');

// Opposite offsets at the ankles cancel root displacement on each support.
// Angle exits move diagonally backward and reorient toward the opponent.
function step(name,dx,dz,angle,first,fast) {
  function phase(t,a,b,ha,hb,y,turn) {
    return pose({travel:t*dz,lateral:t*dx,turn:angle*turn,y,
      bend:fast?12:7,chest:fast?-38:-26,tilt:-dx*11},
      L(.216+(a-t)*dx,ha,.252+(a-t)*dz,8,ha*165),
      R(.216-(b-t)*dx,hb,-.252+(b-t)*dz,32,hb*207));
  }
  const d=fast ? .078:.109;
  clip(name,[[0,{}],[.084,{y:-.184,z:fast?-.056:.02}],
    [d,phase(.23,first ? .55:0,first?0:.55,first ? .091:0,first ? .061:.106,-.128,.08)],
    [d,phase(.5,first?1:0,first?0:1,first ? .016:0,first ? .072:.01,-.162,.35)],
    [d,phase(.79,first?1:.58,first ? .58:1,first?0:.074,first ? .097:.019,-.125,.76)],
    [.115,{travel:dz,lateral:dx,turn:angle}]]);
}
step('BlitzStepForward',0,.61,0,true,true);
step('AngleOutLeft',.41,-.22,-24,true,false);
step('AngleOutRight',-.41,-.22,24,false,false);
for(const left of [true,false]) {
  const s=left?'a':'b',d=left?1:-1;
  const shift={x:-d*.15,z:-d*.184,y:-.081,tilt:-d*8,bend:9};
  const check=pose(shift,air(s,105,43,7,111,43),arm(s,19,24,25,144,1,8));
  clip(left?'LegCheckLeft':'LegCheckRight',[[0,{}],[.079,pose(shift,{y:-.132})],
    [.147,check,'out'],[.187,check],[.114,pose(shift,air(s,65,27,0,85,32,.84))],[.154,{}]]);
}
const shell=pose({hip:-14,chest:-12,bend:14,chin:16,y:-.169},
  A(45,-6,15,135,4,15),B(44,-6,15,135,4,15));
clip('DutchBlockShell',[[0,{}],[.108,shell,'out'],
  [.124,pose(shell,{tilt:6,chest:-19},A(34,-4,19,141,3,14))],
  [.131,pose(shell,{tilt:-5,chest:-6},B(33,-4,20,142,3,14))],[.204,{}]]);

// Each contact has an explicit plateau. A combination carries the punch
// recoil directly into the loading step for the kick.
function contact(dt,p,hold,strike,limb,ease='out') {
  return [[dt,p,ease,strike,limb],[hold,p]];
}
const cover=A(44,-7,24,125,3,14),rearCover=B(40,-6,21,131,3,13);
const jab=pose({hip:-34,chest:-51,z:.158,bend:10},L(.217,0,.398,14),
  R(.21,.064,-.21,27,18),A(98,-4,33,8,48,26),rearCover);
const cross=pose({hip:23,chest:44,x:.065,z:.113,bend:11},cover,
  B(99,-6,34,8,47,27),R(.207,.081,-.209,-19,24));
const hook=pose({hip:-41,chest:-55,x:-.039,z:.065,tilt:5},L(.21,.049,.251,-23,14),
  A(98,29,87,94,8,20),rearCover);

// Support-leg pivot, counter-arm swing and hip turnover for both sides.
function round(s,height,azimuth,pivot,lean,depth) {
  const d=s==='a'?1:-1,other=d===1?'b':'a';
  const support=leg(other,.21,.054,depth,pivot,16);
  const base=pose(support,{x:-d*.155,z:depth-.028,y:-.055,hip:-d*56,
    chest:-d*21,bend:-lean,tilt:d*lean,bank:d*lean*.4});
  const chamber=pose(base,{hip:-d*20,bend:-6,tilt:d*8},
    air(s,height-6,49,47,86,42),arm(s,43,38,24,95));
  const hit=pose(base,air(s,height,azimuth,81,13,63),arm(s,-29,-55,21,24),
    arm(other,48,-10,27,118,2,15));
  const through=pose(hit,air(s,height-9,azimuth-14,76,32,59));
  const retract=pose(chamber,air(s,62,22,32,79,34),{y:-.079,hip:-d*23});
  return {chamber,hit,through,retract};
}
function chopping(name,pre,strike,height,depth) {
  const k=round('b',height,-8,67,11,depth);
  clip(name,[[0,{}],...pre,[.18,k.chamber],...contact(.163,k.hit,.048,strike,'bFoot'),
    [.088,k.through,'in'],[.151,k.retract],[.245,{}]]);
}
chopping('JabLowKickCombo',[[.063,pose(L(.215,.071,.326,10,14),{y:-.137})],
  ...contact(.126,jab,.039,'Jab','aHand'),
  [.102,pose({x:.092,z:.226,chest:-34},L(.21,0,.395,26),A(67,1,23,81,26,18)),'in']],
  'LowKick',70,.395);
chopping('HookLowKickCombo',[[.132,pose({chest:9,hip:3,x:.06,y:-.156},A(65,48,65,104))],
  ...contact(.164,hook,.052,'LeadHook','aHand'),
  [.119,pose({hip:-27,chest:-42,x:.102,z:.134},A(77,8,66,101)),'in']],
  'ThighKick',80,.25);
chopping('OutsideCalfKick',[[.125,{x:.082,z:.101,chest:-39,y:-.15}]],'OutsideCalfKick',61,.252);
const body=round('a',103,-8,83,20,.208);
clip('CrossSwitchKickCombo',[[0,{}],[.098,{x:-.074,chest:-45,hip:-33,y:-.151}],
  ...contact(.162,cross,.046,'Cross','bHand'),
  [.103,pose(L(.21,.094,.002,12,18),R(.208,.084,0,11,19),{hip:8,chest:21,y:-.061},B(66,6,26,81)),'in'],
  [.087,pose(L(.21,0,-.203,19),R(.21,0,.208,12),{hip:19,chest:24,y:-.15})],
  [.161,body.chamber],...contact(.178,body.hit,.054,'SwitchBodyKick','aFoot'),
  [.086,body.through,'in'],[.149,body.retract],[.281,{}]]);
const inside=round('a',69,-16,44,9,-.178);
clip('InsideLegKick',[[0,{}],[.097,{x:-.108,z:-.117,y:-.137}],
  [.127,pose(inside.chamber,lead(62,22,23,70,38))],
  ...contact(.142,pose(inside.hit,{hip:-33,z:-.043},lead(69,-17,56,11,52)),.044,'InsideLegKick','aFoot'),
  [.125,inside.retract,'in'],[.198,{}]]);
for(const high of [true,false]) {
  const name=high?'SideKickBody':'SideKickKneeOblique';
  const base=pose(R(.192,.043,-.176,high?104:69,13),rearCover,
    {hip:-68,chest:-59,y:-.058,x:-.14,z:-.134,bend:-14,tilt:9});
  const chamber=pose(base,lead(112,-8,64,125,5),A(46,22,28,103));
  const hit=pose(base,{hip:high?-84:-63,bend:high?-24:-11,z:.012},
    lead(high?104:61,-6,high?87:50,7,-7),A(15,27,15,46));
  clip(name,[[0,{}],[.106,{x:-.09,z:-.117,y:-.158}],[.189,chamber],
    ...contact(high ? .172:.147,hit,.064,name,'aFoot'),[.15,chamber,'in'],[.231,{}]]);
}
const highKick=round('b',137,-7,93,31,.24);
clip('QuestionMarkKick',[[0,{}],[.113,{x:.105,z:.115,y:-.13}],
  [.163,pose(highKick.chamber,rear(67,13,2,73,19))],
  [.114,pose(highKick.chamber,rear(72,5,7,28,12))],
  [.157,pose(highKick.chamber,rear(132,37,61,83,44),{bend:-21,tilt:-24})],
  ...contact(.152,highKick.hit,.052,'QuestionMarkKick','bFoot'),
  [.095,highKick.through,'in'],[.164,highKick.retract],[.276,{}]]);
const axeBase=pose({x:.152,z:.207,y:-.042,hip:19,chest:8,bend:-17},L(.211,.037,.252,34,11),cover);
const axeHit=pose(axeBase,{bend:1,z:.263},rear(133,-4,1,8,-5),B(6,32,29,43));
clip('AxeKick',[[0,{}],[.113,{x:.082,z:.117,y:-.167}],
  [.195,pose(axeBase,rear(91,35,12,55,13))],
  [.22,pose(axeBase,{bend:-28,pelvis:-19},rear(161,9,1,12,-6),B(18,39,24,57))],
  ...contact(.157,axeHit,.049,'AxeKick','bFoot','in'),
  [.123,pose(axeBase,rear(85,-3,1,24,7))],[.19,pose(axeBase,rear(56,6,0,74,28))],[.243,{}]]);

// Unwrapped yaw preserves the full revolution. Rotate the hip path around
// the lead ankle, while pitch and bank permit hip extension without forcing
// the entire reach through the thigh joint.
function spinPose(spin,extra,legPose) {
  return pose({spin,x:.161,z:.194,y:-.06,hip:0,chest:-13,look:-47,bend:14},
    L(.216,.058,.252,13,17),R(.20,.08,-.13,12,17),
    A(38,16,28,92),B(51,26,49,98),extra,legPose);
}
const turnIn=spinPose(-71,{chest:-30,look:-64},rear(6,8,4,68,25));
const recoverSpin=spinPose(-337,{chest:-12,look:18},rear(8,21,8,73,31));
const thrust=spinPose(-181,{pelvis:58,bend:65,chest:-14,look:-64,chin:-15},
  pose(rear(-93,20,0,5,3),A(25,41,18,39),B(21,29,19,51)));
clip('SpinningBackKick',[[0,{}],[.118,{x:.099,z:.117,chest:-51,y:-.144}],
  [.153,turnIn,'in'],[.166,spinPose(-158,{pelvis:31,bend:41},rear(12,1,0,117,14)),'linear'],
  ...contact(.169,thrust,.059,'SpinningBackKick','bFoot'),
  [.139,spinPose(-216,{pelvis:28,bend:33},rear(-12,21,5,102,17)),'in'],
  [.203,recoverSpin],[.167,{spin:-360}]]);
const wheelHit=spinPose(-269,{bank:-39,tilt:-50,pelvis:7,chest:-18,look:-74,bend:18},
  pose(rear(134,92,78,7,-5),A(-17,-38,23,31),B(35,31,56,57)));
clip('SpinningWheelKick',[[0,{}],[.119,{x:.099,z:.117,chest:-47,y:-.147}],
  [.149,turnIn,'in'],[.146,spinPose(-154,{bank:-14,tilt:-19},rear(61,81,58,47,14)),'linear'],
  [.121,spinPose(-218,{bank:-31,tilt:-38,look:-65},rear(116,97,76,14,4)),'linear'],
  ...contact(.119,wheelHit,.039,'SpinningWheelKick','bFoot','out'),
  [.137,spinPose(-319,{bank:-23,tilt:-33,look:-39},rear(96,78,54,26,16))],
  [.165,recoverSpin],[.204,{spin:-360}]]);

clip('LegSweepBuckle',[[0,{}],
  [.122,pose({x:.087,y:-.267,z:.054,tilt:-16},L(.09,.116,.08,-29,17),B(49,64,12,53)),'out'],
  [.138,pose({x:-.121,y:-.366,bend:24,tilt:21},L(.077,.069,-.043,-22,19),A(52,51,7,49))],
  [.143,pose({x:-.104,y:-.227,bend:19},L(.273,.124,.11,12,21))],[.311,{}]]);
clip('HeadHit',[[0,{}],[.086,pose({nod:-36,look:44,tilt:-12,z:-.129,bend:-8},
  A(23,31,17,101),B(25,9,29,114)),'out'],
  [.105,{nod:-17,look:22,y:-.198,z:-.157}],[.126,{chin:16,bend:17,y:-.178}],[.188,{}]]);
clip('BodyHit',[[0,{}],[.132,pose({bend:41,y:-.251,chin:15,z:-.092},
  A(9,2,61,112),B(13,1,62,113)),'out'],
  [.14,pose({bend:32,y:-.26},A(17,2,52,114),B(16,0,48,118))],[.326,{}]]);
for(const ko of [false,true]) {
  const down=pose({y:-.86,z:-.38,pelvis:-42,bend:-43,hip:0,chest:0,chin:4},
    L(.31,.023,.389,25,-39),R(.284,.018,.19,36,-33),
    A(71,108,69,31),B(70,102,70,38));
  const flat=pose({y:-.977,z:-.53,pelvis:-88,bend:-89,hip:0,chest:0,chin:4,look:32},
    L(.343,-.014,.404,36,-68),R(.288,-.009,.42,29,-71),
    A(82,59,61,6),B(81,39,68,13));
  const end=ko?flat:pose(down,{bend:-58,pelvis:-63,chin:21,nod:8},A(60,110,66,35),B(26,11,16,128));
  clip(ko?'Knockout':'Knockdown',[[0,{}],[.125,{nod:-29,bend:-16,y:-.153,z:-.147},'out'],
    [.215,pose({y:-.47,z:-.27,bend:ko?-23:13,pelvis:-23},A(19,61,9,60),B(12,57,9,58)),'in'],
    [.198,down,'in'],[.143,end],[.085,pose(end,{nod:10,y:end.y+.022})],[.218,end]],'hold');
}
const raised=pose({chest:0,hip:0,bend:-6,chin:-9,y:-.077},
  A(158,64,6,16,11,8),B(158,64,6,16,11,8));
clip('VictoryTaunt',[[0,{}],[.24,pose({bend:14,chin:12,chest:-16},A(18,26,7,61),B(19,28,8,62))],
  [.34,pose(raised,A(142,62,10,32),B(82,52,9,44)),'out'],[.245,raised],
  [.48,pose(raised,{look:39,tilt:-4})],[.68,pose(raised,{look:-36,tilt:4})],
  [.36,raised],[.55,{}]]);

}

// Muay Thai entries use the same pose channels, IK and event clock.
// A leg bone starts at the knee, and a forearm bone at the elbow.
{
const free=(s,e,y,r,k,p=0,toe=y,weight=1)=>
  pose(air(s,e,y,r,k,Math.max(-8,p),weight),{[s+'y']:toe});
const guard=pose(mobileGuard,{
  x:0,y:-.095,z:0,hip:-16,chest:-23,bend:5,tilt:0,chin:8,
  look:0,nod:0,spin:0,pelvis:0,bank:0
},A(36,5,17,135,0,9),B(32,4,17,137,0,8),
  free('a',20,0,0,38,0,0,0),free('b',20,0,0,38,0,0,0),
  L(.205,0,.235,7),R(.205,0,-.235,34));

const clip=(...args)=>register(thai,guard,...args);
const targets={
  Jab:'aHand',Cross:'bHand',LeadHook:'aHand',RearHook:'bHand',
  LeadUppercut:'aHand',RearUppercut:'bHand',OverhandRight:'bHand',
  TeepLead:'aFoot',TeepRear:'bFoot',LowCalfKick:'bFoot',SwitchBodyKick:'aFoot',
  RearBodyKick:'bFoot',HeadRoundhouseKick:'bFoot',HorizontalElbow:'bForeArm',
  UpwardElbow:'aForeArm',ClinchKnee:'bLeg',FlyingKnee:'bLeg',
  SupermanPunch:'bHand',SpinningBackFist:'bHand',SpinningBackElbow:'bForeArm'
};
function strike(name,prep,seconds,contact,hold,follow,recover=.25) {
  clip(name,[[0,{}],...prep,[seconds,contact,'out',name,targets[name]],[hold,contact],
    ...follow,[recover,{}]]);
}
function evade(name,t,p,hold,back) {
  clip(name,[[0,{}],[t,p,'out'],[hold,p],[back*.35,pose(p,{y:(p.y===undefined?guard.y:p.y)+.01}),'in'],[back*.65,{}]]);
}
const bounce=pose(L(.205,.047,.245,8,13),{y:-.078,x:-.035,chin:6},A(39,4,16,132,0,9));
clip('StanceIdle',[[0,{}],[.31,bounce],[.27,{y:-.109,bend:6}],[.31,pose(bounce,{y:-.086,tilt:2})],[.3,{}]],'loop');

// Footwork translates the model permanently. Disable with rootMotion:false
// when the game controller owns planar movement.
function step(name,x,z,first) {
  const stride=(s,t,u)=>leg(s,.205+(s==='a'?1:-1)*x*t,u,
    (s==='a' ? .235:-.235)+z*t,s==='a'?7:34,u*150);
  const other=first==='a'?'b':'a';
  const mid=(t,h,k,y)=>pose(stride(first,h-t,k),stride(other,-t,0),{y});
  clip(name,[[0,{}],[.105,mid(.2,.48,.082,-.122)],
    [.095,mid(.5,1,0,-.135)],[.105,pose(stride(first,.18,0),stride(other,-.32,.069),{y:-.11})],
    [.105,{}]]);
  thai[name].list.forEach(({p},i)=>{
    const t=[0,.2,.5,.82,1][i];
    p.travel=t*z; p.lateral=t*x;
  });
}
step('StepForward',0,.39,'a'); step('StepBack',0,-.34,'b');
step('CircleLeft',.32,.025,'a'); step('CircleRight',-.32,.025,'b');
for(const lead of [true,false]) {
  const s=lead?'a':'b', sign=lead?1:-1;
  evade('ShinCheck'+(lead?'Left':'Right'),.205,pose(
    {x:-sign*.137,y:-.058,z:-sign*.16,tilt:-sign*10,bend:10},
    free(s,105,42,0,105,38,40),arm(s,19,24,22,145,0,6)),.23,.24);
}
evade('LeanBack',.16,{z:-.14,y:-.13,bend:-32,chin:12,hip:-22},.145,.29);
evade('HighGuardBlock',.115,pose(A(43,-7,12,134,0,13),B(43,-7,12,134,0,13),
  {chest:-7,bend:11,chin:14,y:-.12}),.29,.21);

const wind={hip:-29,chest:-40,x:-.055,y:-.135,z:-.055};
const drive=pose({hip:26,chest:44,x:.07,z:.105,bend:10},R(.205,.065,-.206,-18,22));
const jab=pose({hip:-26,chest:-47,z:.087,bend:8},A(96,-4,32,9,49,27));
const cross=pose(drive,B(96,-5,34,8,48,28));
strike('Jab',[[.052,{chest:-16,y:-.108}]],.137,jab,.044,
  [[.085,pose(jab,A(74,0,26,70,24,18)),'in']],.135);
strike('Cross',[[.105,wind]],.174,cross,.057,
  [[.099,pose(drive,B(73,1,28,66,24,15)),'in']],.19);
for(const lead of [true,false]) {
  const s=lead?'a':'b', side=lead?1:-1, label=lead?'Lead':'Rear';
  const load=lead?pose(drive,{hip:8,chest:13,z:0,y:-.135}):wind;
  const turn=lead?pose(L(.205,.038,.23,-24,14),{hip:-37,chest:-52,x:-.02,z:.06}):drive;
  const hook=pose(turn,arm(s,93,29,88,93,5,19),{tilt:side*5});
  strike(label+'Hook',[[.133,pose(load,arm(s,66,54,68,102))]],
    .18,hook,.052,[[.094,pose(hook,arm(s,91,6,85,101,0,13)),'in']],.235);
  const dip=pose(load,{y:-.235,bend:22,tilt:-side*14},arm(s,6,9,7,92));
  const up=pose(turn,{y:-.068,bend:-4,tilt:side*7},arm(s,74,-6,9,86,-24,17));
  strike(label+'Uppercut',[[.163,dip],[.076,pose(dip,arm(s,39,1,6,70),{y:-.18})]],
    .153,up,.06,[[.105,pose(up,arm(s,63,1,12,111)),'in']],.185);
}
strike('OverhandRight',[[.154,pose(wind,{bend:18},B(57,62,58,94))],
  [.104,pose(B(132,37,58,57,37,19),{chest:2,hip:0,tilt:11})]],
  .156,pose(drive,B(106,-6,98,27,6,24),{bend:24,tilt:17,chest:51}),.06,
  [[.123,pose(drive,B(72,-11,76,53,11,12),{bend:26}),'in']],.28);


// Kicking leg releases from its planted solution during chamber.
// The other leg stays targeted to the mat, with toe pivot and heel lift.
for(const lead of [true,false]) {
  const s=lead?'a':'b', sign=lead?1:-1;
  const base={x:-sign*.127,z:-sign*.16,y:-.058,hip:-sign*17,chest:-sign*12};
  const chamber=pose(base,free(s,112,6,0,119,38,0));
  const push=pose(base,{z:base.z+.153,bend:-19,hip:-sign*26},
    free(s,103,-4,0,9,-60,0),arm(s,4,41,24,33));
  strike(lead?'TeepLead':'TeepRear',[[.104,pose(base,{y:-.145})],[.172,chamber]],
    .158,push,.068,[[.162,chamber,'in']],.248);
}
for(const [name,lead,height,lean,pivot] of [
  ['LowCalfKick',false,64,8,54],['SwitchBodyKick',true,99,19,79],
  ['RearBodyKick',false,102,22,83],['HeadRoundhouseKick',false,137,32,96]
]) {
  const s=lead?'a':'b', sign=lead?1:-1;
  const plant=lead?R(.2,.048,.18,pivot,17):L(.2,.048,.22,pivot,17);
  const base=pose(plant,{x:-sign*.153,z:.19,y:-.032,hip:-sign*56,
    chest:-sign*18,bend:-lean,tilt:sign*lean});
  const chamber=pose(base,{hip:-sign*19,bend:-7,tilt:sign*10},
    free(s,height-10,51,49,91,48,52),arm(s,45,41,25,95));
  const hit=pose(base,free(s,height,-10,83,14,67,4),arm(s,-32,-56,20,26),
    arm(lead?'b':'a',49,-13,36,115,0,13));
  const setup=lead?[[.083,pose(L(.2,.092,.01),R(.2,.085,0),{y:.006})],
    [.087,pose(L(.2,0,-.21),R(.2,0,.18),{hip:17,chest:26,y:-.145})]]:
    [[.127,pose(wind,{x:.105,z:.103})]];
  strike(name,[...setup,[.195,chamber]],height>120 ? .226:.182,hit,.06,
    [[.096,pose(hit,free(s,height-7,-24,77,37,62,-15)),'in'],
     [.166,pose(chamber,free(s,73,23,47,85,41,23))]],.29);
}
const entry=pose(L(.198,0,.44,16),R(.19,.06,-.105,4,17),{z:.245,x:.071,y:-.108});
strike('HorizontalElbow',[[.122,pose(wind,L(.2,.07,.331))]],
  .188,pose(entry,{hip:32,chest:56,tilt:8},B(94,-9,91,146,0,31)),.068,
  [[.106,pose(entry,{chest:52},B(87,-27,83,143,0,21)),'in']],.25);
strike('UpwardElbow',[[.139,pose(entry,{y:-.218,bend:15},A(28,-8,8,142))]],
  .172,pose(entry,{hip:-31,chest:-41,y:-.068,bend:-4},A(118,-8,14,143,0,28)),.069,
  [[.09,pose(entry,A(88,-5,16,146,0,22)),'in']],.218);
const tie=pose({hip:-5,chest:0,bend:11,chin:13,z:.085},
  A(76,-6,51,66,10,24),B(79,-6,48,66,12,24));
clip('PlumbClinch',[[0,tie],[.39,pose(tie,{x:.052,y:-.128,chest:9,tilt:-5})],
  [.51,pose(tie,{x:-.05,y:-.114,chest:-10,tilt:4})],[.36,tie]],'loop');
const pull=pose(A(52,-5,63,95,5,22),B(52,-5,63,95,5,22));
strike('ClinchKnee',[[.156,tie],[.11,pose(tie,{x:.119,z:.18},free('b',54,9,0,107,54))]],
  .169,pose(pull,{x:.138,y:-.035,z:.269,hip:23,chest:6,bend:-6},
    free('b',128,-7,0,136,61,0)),.071,
  [[.149,pose(tie,free('b',78,8,0,108,44)),'in'],[.163,tie]],.19);

const crouch={y:-.245,bend:18,z:.04};
const landing=pose(L(.2,0,.51),R(.2,.045,.064,24,13),{z:.263,y:-.24,bend:19});
strike('SupermanPunch',[[.125,crouch],[.187,pose(wind,{x:.11,z:.14,y:-.082},
  free('b',94,6,0,114,47))],[.094,pose({y:.065,z:.235},free('a',29,0,0,43,28),
  free('b',47,4,0,78,43),B(55,21,26,94))]],.15,
  pose(cross,{y:.151,z:.421,bend:18},free('a',27,5,0,31,22),free('b',-42,8,0,22,57)),.045,
  [[.158,landing,'in'],[.143,pose(entry,{y:-.115})]],.25);
strike('FlyingKnee',[[.174,crouch],[.149,pose({y:.044,z:.134},
  free('a',81,11,0,108,42),free('b',-16,0,0,17,51))],
  [.136,pose({y:.39,z:.236},free('a',61,10,0,103,53),free('b',66,0,0,103,59))]],
  .146,pose({y:.536,z:.367,hip:26,chest:8,bend:-9},pull,
    free('a',-11,7,0,69,62),free('b',146,-5,0,138,64)),.043,
  [[.135,pose({y:.368,z:.386},free('a',16,6,0,36,43),free('b',99,0,0,128,58)),'in'],
   [.155,pose({y:.016,z:.335},free('a',19,4,0,24,21),free('b',35,8,0,56,37))],
   [.096,landing]],.31);
// Spin is an unwrapped scalar. Interpolating quaternion endpoints here
// would erase a whole revolution. Travel the long arc before contact.
for(const elbow of [false,true]) {
  const swivel=pose({y:-.062,chest:-24,hip:-12,look:-48},
    L(.16,.053,.102,9,18),R(.168,.124,-.127,14,29));
  const hit=pose(swivel,{spin:-310,chest:8,hip:2,look:-48,bend:7,z:.22},
    elbow?B(96,57,92,147,0,23):B(98,64,84,13,76,22));
  strike(elbow?'SpinningBackElbow':'SpinningBackFist',
    [[.116,wind],[.142,pose(swivel,{spin:-65}),'in'],
     [.176,pose(swivel,{spin:-208},B(66,4,79,121)),'linear']],
    .159,hit,.052,[[.145,pose(swivel,{spin:-354,look:4,chest:-12},B(74,27,66,97)),'in']],.195);
  const list=thai[elbow?'SpinningBackElbow':'SpinningBackFist'].list;
  list[list.length-1].p.spin=-360;
}
clip('HitReactionHead',[[0,{}],[.09,pose({nod:-33,look:42,tilt:-14,z:-.108,bend:-9},A(18,32,22,104)),'out'],
  [.132,{nod:-17,look:19,y:-.162,z:-.135}],[.264,{}]]);
clip('HitReactionBody',[[0,{}],[.128,pose({bend:38,y:-.213,chin:16,z:-.096},
  A(11,0,61,114),B(14,0,61,112)),'out'],[.112,{bend:31,y:-.229}],[.31,{}]]);
clip('LegBuckle',[[0,{}],[.145,pose({x:.125,y:-.323,tilt:16},L(.223,.04,.113,-24,14),B(39,66,11,52)),'out'],
  [.162,pose({x:-.09,y:-.266,bend:22},L(.226,.121,.19,8,33))],[.365,{}]]);
for(const ko of [false,true]) {
  const down=pose({y:-.86,z:-.38,pelvis:-42,bend:-43,hip:0,chest:0,chin:4},
    L(.31,.023,.389,25,-39),R(.284,.018,.19,36,-33),
    A(71,108,69,31),B(70,102,70,38));
  const flat=pose({y:-.977,z:-.53,pelvis:-88,bend:-89,hip:0,chest:0,chin:4,look:32},
    L(.343,-.014,.404,36,-68),R(.288,-.009,.42,29,-71),
    A(82,59,61,6),B(81,39,68,13));
  const end=ko?flat:pose(down,{bend:-58,pelvis:-63,chin:21,nod:8},A(60,110,66,35),B(26,11,16,128));
  clip(ko?'Knockout':'Knockdown',[[0,{}],[.125,{nod:-29,bend:-16,y:-.153,z:-.147},'out'],
    [.215,pose({y:-.47,z:-.27,bend:ko?-23:13,pelvis:-23},A(19,61,9,60),B(12,57,9,58)),'in'],
    [.198,down,'in'],[.143,end],[.085,pose(end,{nod:10,y:end.y+.022})],[.218,end]],'hold');
}
const raise=pose({chest:0,hip:0,bend:-5,chin:-9,y:-.053},
  A(160,66,4,13,9,5),B(160,66,4,13,9,5));
clip('VictoryTaunt',[[0,{}],[.354,pose({bend:24,chin:19,chest:0},A(43,-19,8,104),B(43,-19,8,104))],
  [.312,pose(A(65,77,7,41),B(65,77,7,41))],[.417,raise,'out'],
  [.554,pose(raise,{look:34})],[.791,pose(raise,{look:-34})],[.49,raise],[.512,{}]]);



}

// Clinch library. Distances are fractions of mean thigh + shin length.
// a is lead, b is rear. A receiving track is evaluated on a second skeleton.
const clinch=Object.create(null), receiving=Object.create(null);
const baseGuard=mobileGuard;
{
const collar=A(102,4,63,65,14,22), wrist=B(67,8,49,71,18,15);
const under=A(75,34,67,104,15,23), over=B(83,35,87,121,23,21);
const frame=A(55,3,24,91,6,14), shield=B(42,-4,19,133,3,13);
const press=pose({hip:-9,chest:-7,bend:12,chin:7,y:-.153,tilt:6,look:-12},
  L(.254,0,.157,16),R(.253,.025,-.186,28,8));
const tie=pose(press,under,over);
const lock=pose(press,{chest:0,hip:1,bend:9,tilt:-6,look:16},
  A(62,37,78,112,8,23),B(65,37,76,111,8,22));
const single=pose(press,{chest:-18,bend:8,look:7},collar,wrist);
const plum=pose(press,{chest:0,bend:8,tilt:0,chin:14},
  A(100,5,60,69,24,21),B(103,4,61,72,15,20));
const pin=pose(tie,{bend:19,y:-.197,tilt:-7,chest:12,look:11,z:.046},
  L(.269,0,.172,9),R(.259,.057,-.311,21,19),B(62,14,41,80,4,16));
const resist=pose(press,{bend:4,tilt:5,chest:-13,hip:-8,y:-.203,z:-.029},
  L(.327,0,.194,19),R(.327,0,.112,23),A(53,17,46,112),B(87,32,73,94,22,19));
const cover=pose(press,frame,shield,{bend:14,chin:16,tilt:0});
const poses={OverUnderClinchLoop:tie,DoubleUnderhooksControl:lock,
  SingleCollarTieLoop:single,MuayThaiPlumbLoop:plum,
  CagePinPressLoop:pin,CagePinDefendLoop:resist};
const opposite={OverUnderClinchLoop:tie,DoubleUnderhooksControl:pose(press,over,A(81,34,84,116)),
  SingleCollarTieLoop:cover,MuayThaiPlumbLoop:pose(cover,{bend:26,chin:18},wrist),
  CagePinPressLoop:resist,CagePinDefendLoop:pin};
function shift(p,d,effort) {
  p=pose(baseGuard,p);
  return pose(p,{x:p.x+d*.04,y:p.y-.022*effort,tilt:p.tilt-3*d,
    chest:p.chest+d*5,hip:p.hip+d*3,bend:p.bend+effort*2,
    aE:p.aE+4*d,aF:p.aF-6*d,bR:p.bR+5*d,bF:p.bF+5*d});
}
for(const n of Object.keys(poses)) {
  const p=poses[n],q=opposite[n];
  register(clinch,baseGuard,n,[[0,p],[.31,shift(p,1,1)],
    [.26,pose(shift(p,.4,0),{bE:p.bE+8,bY:p.bY+6})],
    [.36,shift(p,-1,1)],[.39,p]],'loop');
  register(receiving,baseGuard,n,[[0,q],[.31,shift(q,.7,0)],
    [.26,shift(q,.2,1)],[.36,shift(q,-.8,0)],[.39,q]],'loop');
}
// Each tuple contains seconds, attacker, receiver, easing, optional cue
// and the contact joint. Both tracks share all frame boundaries.
function action(name,next,frames) {
  register(clinch,baseGuard,name,frames.map(([t,p,q,e,hit,part])=>[t,p,e,hit,part]));
  register(receiving,baseGuard,name,frames.map(([t,p,q,e])=>[t,q,e]));
  clinch[name].next=next;
}
const advance=pose({y:-.262,bend:25,chin:-5,z:.093,hip:-12,chest:-11},
  L(.237,.048,.385,12,13),R(.221,.068,-.22,16,21),
  A(66,13,19,35,8,20),B(65,19,22,37,7,18));
action('ClinchEntryShoot','OverUnderClinchLoop',[
  [0,baseGuard,baseGuard],[.127,pose(advance,{z:.012,y:-.298}),baseGuard],
  [.193,pose(advance,{travel:.56},A(67,27,64,77),B(66,27,64,77)),cover,'out','entry','aHand'],
  [.151,pose(tie,{travel:.69}),tie]]);
const turn=pose(tie,{turn:92,y:-.215,hip:19,chest:24,tilt:11},
  R(.282,.102,-.055,19,24),A(83,32,81,104));
action('SpinOpponentToCage','CagePinPressLoop',[
  [0,resist,pin],[.148,pose(lock,{y:-.239,chest:-24}),shift(pin,-1,1)],
  [.187,pose(lock,{turn:37,x:.064},L(.24,.066,.061,29,19)),tie,'in'],
  [.189,turn,pose(tie,L(.26,.075,.093,13,19)),'linear'],
  [.195,pose(tie,{turn:153},L(.245,.064,.103,12,17)),shift(resist,1,1),'linear'],
  [.147,pose(pin,{turn:180}),resist,'out','cagePin','bHand'],[.117,pose(pin,{turn:180}),resist]]);
action('PummelForUnderhook','DoubleUnderhooksControl',[
  [0,tie,tie],[.119,pose(tie,{tilt:14,chest:-23},B(38,42,75,131)),shift(tie,1,1)],
  [.127,pose(tie,{y:-.206,chest:4},B(29,1,37,81)),cover],
  [.161,pose(lock,B(87,31,41,88,14,22)),opposite.DoubleUnderhooksControl,'out','underhook','bHand'],
  [.171,lock,opposite.DoubleUnderhooksControl]]);
const shove=pose(press,{bend:9,chest:0,y:-.119},A(84,4,19,17,9,26),B(84,4,19,17,9,26));
const rocked=pose(cover,{bend:-13,nod:-16,tilt:8,z:-.073,y:-.184},A(29,46,37,83));
const stagger=pose({bend:-7,tilt:-16,y:-.217,look:14},R(.32,.076,-.381,41,23),
  A(26,68,17,46),B(49,53,47,74));
const exit=pose(baseGuard,{travel:-.57});
action('ClinchBreakPushOff',null,[
  [0,tie,tie],[.154,pose(cover,A(59,6,11,93),B(59,6,11,93)),tie],
  [.172,shove,tie,'out','push','aHand'],[.069,shove,rocked],
  [.169,pose(cover,{travel:-.32},R(.241,.069,-.316,24,24)),stagger],[.249,exit,baseGuard]]);
const elbow=pose(single,{hip:28,chest:54,tilt:8,bend:9},B(93,-6,92,143,3,25));
const wind=pose(single,{hip:-24,chest:-39,y:-.178},B(77,52,77,124));
action('ClinchBreakElbowExit',null,[
  [0,single,cover],[.153,wind,cover],[.161,elbow,cover,'out','exitElbow','bForeArm'],
  [.05,elbow,rocked],[.159,pose(frame,shield,{travel:-.236,hip:17,chest:31}),stagger],[.27,exit,baseGuard]]);
const head=pose(cover,{look:28,nod:-19,tilt:13,bend:4});
const fold=pose(cover,{y:-.238,bend:39,chin:17,tilt:-8},A(23,5,71,111),B(24,7,66,117));
function blow(name,next,start,load,hit,part,seconds,victim,react,recover,hold=.054) {
  action(name,next,[[0,start,victim],[.146,load,victim],
    [seconds,hit,victim,'out',name,part],[hold,hit,react],
    [.111,recover,react,'in'],[.197,start,victim]]);
}
blow('DirtyBoxingUppercut','SingleCollarTieLoop',single,
  pose(single,{y:-.26,bend:17,chest:-30},B(16,9,11,95)),
  pose(single,{y:-.093,chest:23,hip:13,bend:-2},B(67,-9,9,108,-18,18)),
  'bHand',.142,cover,head,pose(single,B(57,7,19,127)));
blow('DirtyBoxingShortHook','SingleCollarTieLoop',single,wind,
  pose(single,{hip:13,chest:33,tilt:-6},B(93,19,84,116,8,18)),
  'bHand',.128,cover,head,pose(single,B(73,3,72,126)));
blow('ClinchShortElbow','SingleCollarTieLoop',single,wind,elbow,
  'bForeArm',.127,cover,head,pose(single,B(84,-14,81,145)));
const pull=pose(plum,A(67,3,63,91,17,19),B(69,3,66,94,14,19));
const brace=pose(pull,{x:.124,z:.08,hip:11,y:-.087,bend:1});
blow('ClinchBodyKnee','MuayThaiPlumbLoop',plum,
  pose(brace,rear(53,7,4,109,46)),pose(brace,{hip:24,bend:-11,z:.076},rear(124,-7,5,137,56)),
  'bLeg',.171,opposite.MuayThaiPlumbLoop,fold,pose(brace,rear(78,9,3,107,39)),.071);
blow('ClinchThighKnee','CagePinPressLoop',pin,
  pose(pin,{x:.128},rear(31,19,5,81,44)),
  pose(pin,{x:.14,z:.128,hip:15,bend:12,y:-.108},rear(72,18,12,101,54)),
  'bLeg',.136,resist,pose(resist,{y:-.284,tilt:15}),pose(pin,rear(46,16,0,89,42)));
blow('FootStomp','OverUnderClinchLoop',tie,
  pose(tie,{x:-.117},L(.244,.274,.254,8,6)),
  pose(tie,{x:-.019,y:-.184},L(.245,0,.311,4,1)),
  'aFoot',.118,tie,pose(tie,R(.257,.095,-.29,32,26)),pose(tie,L(.24,.058,.236,4,7)),.071);
const trip=pose(lock,{x:.116,z:.123,bend:28,chest:32,hip:23,tilt:21},rear(44,-9,27,42,22));
const topple=pose({y:-.52,z:-.18,pelvis:-21,bend:-16,hip:5,chest:4,tilt:-16},
  A(29,54,7,67),B(41,23,13,83),R(.301,.138,.078,21,3));
const down=pose({y:-.94,z:-.26,pelvis:-85,bend:-84,hip:0,chest:0,chin:15},
  L(.26,.02,.43,23,-54),R(.38,.031,.51,17,-47),frame,shield);
const top=pose({y:-.608,z:.28,pelvis:32,bend:54,hip:12,chest:16,chin:-11},
  L(.351,.049,-.013,11,57),R(.264,.05,-.177,16,54),
  A(59,33,16,24),B(64,23,71,98));
action('ClinchInsideTrip','hold',[
  [0,lock,tie],[.18,pose(lock,{x:.127,y:-.195},rear(38,-18,14,76,27)),tie],
  [.179,trip,shift(tie,-1,1)],[.183,pose(trip,{y:-.366,bend:42},rear(-12,23,0,48,44)),topple],
  [.199,top,down,'in','mat','bFoot'],[.187,top,down]]);
action('ClinchKneeHitReaction','OverUnderClinchLoop',[
  [0,cover,plum],[.114,fold,pose(brace,rear(121,-7,5,136,49)),'out'],
  [.115,shift(fold,1,1),pull],[.273,tie,tie]]);
action('ClinchBreakStumble',null,[
  [0,cover,shove],[.138,rocked,shove,'out'],[.157,pose(stagger,{travel:-.35}),cover],
  [.164,pose(frame,shield,{travel:-.53,y:-.183}),baseGuard],[.206,exit,baseGuard]]);
}


const namesByStyle={
  StanceIdle:Object.keys(thai),KickboxingIdle:Object.keys(clips)
};
const allNames=Array.from(new Set([...Object.keys(thai),...Object.keys(clips),...Object.keys(clinch)]));
function resolveClip(name,idle) {
  if(clinch[name]) return clinch[name];
  return idle==='StanceIdle' ? thai[name] || clips[name] : clips[name] || thai[name];
}
function sample(c,t,out) {
  let i=1;
  while(i<c.list.length-1 && t>c.list[i].time) i++;
  const a=c.list[i-1], b=c.list[i];
  const u=Math.max(0,Math.min(1,(t-a.time)/(b.time-a.time)));
  const f=b.ease==='out'?1-(1-u)*(1-u)*(1-u):b.ease==='in'?u*u*u:
          b.ease==='linear'?u:smooth(u);
  for(const k of keys) out[k]=a.p[k]+(b.p[k]-a.p[k])*f;
  return out;
}

// Cache weighted skin input once. Computing only row Y of each palette
// matrix avoids transforming a complete Vector3 per vertex per frame.
// Assumes ordinary attached linear skinning, no active morph displacement.
function floorProbe(mesh,M) {
  const {position,skinIndex,skinWeight}=mesh.geometry.attributes;
  if(!position || !skinIndex || !skinWeight) throw Error('Incomplete skinned geometry');
  const sk=mesh.skeleton, bones=sk.bones;
  const bind=sk.boneInverses.map(inv=>new M().multiplyMatrices(inv,mesh.bindMatrix));
  const n=position.count, rows=new Float64Array(bones.length*4);
  const data=new Float32Array(n*7), index=new Uint32Array(n*4);
  for(let i=0;i<n;i++) {
    data.set([position.getX(i),position.getY(i),position.getZ(i),
      skinWeight.getX(i),skinWeight.getY(i),skinWeight.getZ(i),skinWeight.getW(i)],7*i);
    index.set([skinIndex.getX(i)*4,skinIndex.getY(i)*4,skinIndex.getZ(i)*4,skinIndex.getW(i)*4],4*i);
  }
  const m=new M();
  return function minimum() {
    for(let j=0;j<bones.length;j++) {
      const e=m.multiplyMatrices(bones[j].matrixWorld,bind[j]).elements;
      rows[j*4]=e[1]; rows[j*4+1]=e[5]; rows[j*4+2]=e[9]; rows[j*4+3]=e[13];
    }
    let low=Infinity;
    for(let i=0,k=0;i<data.length;i+=7,k+=4) {
      const x=data[i],y=data[i+1],z=data[i+2];
      let h=0;
      for(let j=0;j<4;j++) {
        const w=data[i+3+j];
        if(!w) continue;
        const t=index[k+j];
        h+=w*(x*rows[t]+y*rows[t+1]+z*rows[t+2]+rows[t+3]);
      }
      if(h<low) low=h;
    }
    return low;
  };
}

export class MuayThaiKickboxingAnimator {
  static get moves() { return allNames.slice(); }
  static get clinchMoves(){return Object.keys(clinch);}
  // Shared Y-up parent and uniform scales. All planar settings are in
  // parent units. The optional cagePoint is a point on a fence normal to
  // the pair's initial line of approach. No opponent search is performed.
  static playPair(a,b,name,{speed=1,loop,blend=.12,distance,breakDistance,
      cagePoint=null,onImpact=null,onComplete=null}={}) {
    const c=clinch[name],d=receiving[name];
    if(!c) throw RangeError('Unknown clinch action '+name);
    const A=a.model,B=b.model;
    if(a.bones.Hips===b.bones.Hips || A.parent!==B.parent)
      throw Error('Use independent fighters sharing one Y-up parent');
    if([onImpact,onComplete].some(f=>f!==null && typeof f!=='function'))
      throw TypeError('Invalid pair callback');
    const localFront=r=>r._travel[1].clone().multiply(r.model.scale);
    const f=localFront(a),g=localFront(b);
    const unit=(f.length()+g.length())*.5;
    const close=distance===undefined ? .54*unit:distance;
    const far=breakDistance===undefined?1.53*unit:breakDistance;
    if(!Number.isFinite(close)||!Number.isFinite(far)||close<=0||far<=close)
      throw RangeError('Expected 0 < distance < breakDistance');
    const startA=A.position.clone(),startB=B.position.clone();
    const axis=startB.clone().sub(startA);axis.y=0;
    const initial=axis.length();
    if(initial<1e-7) {axis.copy(f).applyQuaternion(A.quaternion);axis.y=0;}
    if(axis.lengthSq()<1e-10) throw Error('Cannot infer horizontal approach');
    axis.normalize();
    const entry=name==='ClinchEntryShoot',spin=name==='SpinOpponentToCage';
    const press=name==='CagePinPressLoop',defend=name==='CagePinDefendLoop';
    const exit=name.startsWith('ClinchBreak');
    const sign=a._mirror;
    const wall=spin||defend?startA:startB;
    const sense=spin||defend?-1:1;
    let wallShift=0;
    if(cagePoint && (spin||press||defend)) {
      wallShift=(cagePoint.x-wall.x)*axis.x+(cagePoint.z-wall.z)*axis.z-sense*.23*unit;
      if(!Number.isFinite(wallShift)) throw TypeError('cagePoint needs finite x and z');
    }
    const origin=startA.clone();
    if(press) origin.copy(startB).addScaledVector(axis,-close);
    if(spin||press||defend) origin.addScaledVector(axis,wallShift);
    const center=origin.clone().addScaledVector(axis,.5*close);
    const qa=A.quaternion.clone(),qb=B.quaternion.clone();
    const turnA=qa.clone(),turnB=qb.clone(),dir=axis.clone();
    const x=origin.clone(),y=origin.clone(),up=a._axes[1];
    const az=v=>Math.atan2(v.x,v.z);
    const heading=az(axis),ha=heading-az(f),hb=heading+Math.PI-az(g);
    a.play(name,{speed,loop,blend});
    b.play(name,{speed,loop,blend});
    const sa=a._state,sb=b._state;
    sb.clip=d;
    sa.paired=sb.paired=true;
    const current=()=>a._state===sa&&b._state===sb;
    // The primary timeline samples both skeletons before each contact.
    // A completed turn holds the defender's original fence plane fixed.
    function sync(t) {
      const u=t/c.duration;
      const k=sa.blend?smooth(Math.min(1,t/sa.blend)):1;
      const turn=spin?Math.PI*sign*smooth(Math.max(0,Math.min(1,(u-.12)/.76))):0;
      dir.copy(axis).applyAxisAngle(up,turn);
      let gap=close;
      if(entry) gap+=((initial>close?initial:far)-close)*(1-smooth(Math.min(1,u/.78)));
      if(exit) {
        const contact=c.events.length?c.events[0].time/c.duration:.21;
        gap+=(far-close)*smooth(Math.max(0,Math.min(1,(u-contact)/(1-contact))));
      }
      if(spin) {
        x.copy(center).addScaledVector(dir,-gap*.5);
        y.copy(center).addScaledVector(dir,gap*.5);
      } else if(entry) {
        y.copy(startB);
        if(initial<1e-7) y.copy(startA).addScaledVector(dir,far);
        x.copy(y).addScaledVector(dir,-gap);
      } else {
        x.copy(origin).addScaledVector(dir,exit?-(gap-close)*.58:0);
        y.copy(x).addScaledVector(dir,gap);
      }
      x.y=startA.y;y.y=startB.y;
      A.position.copy(startA).lerp(x,k);B.position.copy(startB).lerp(y,k);
      A.quaternion.copy(qa).slerp(turnA.setFromAxisAngle(up,ha+turn),k);
      B.quaternion.copy(qb).slerp(turnB.setFromAxisAngle(up,hb+turn),k);
      sb.time=t; sb.blend=sa.blend;
      b._apply(sb,t);
    }
    sa.sync=sync;
    sa.onImpact=(move,rig,hit)=>{
      if(onImpact) onImpact(move,a,hit,b);
      if(!current() && sa===a._state) {sa.done=true;sa.sync=null;}
    };
    sa.onComplete=move=>{
      sb.done=true;
      if(c.next && c.next!=='hold') {
        const reply={CagePinPressLoop:'CagePinDefendLoop',CagePinDefendLoop:'CagePinPressLoop'};
        b.play(reply[c.next]||'OverUnderClinchLoop');
        b._state.clip=receiving[c.next];
      } else if(c.next!=='hold') b.play(b.idle);
      if(onComplete) onComplete(move,a,b);
    };
    return {
      get active(){return current()&&!sa.done&&!sb.done;},
      duration:c.duration/speed,
      update(dt){if(this.active) a.update(dt);},
      stop(){
        if(current()){a.play(a.idle);b.play(b.idle);}
      }
    };
  }

  constructor(fighterModel,{stance='orthodox',bones={},rootMotion=true,floorY=0,idle='StanceIdle'}={}) {
    const root=fighterModel && (fighterModel.scene || fighterModel);
    if(!root || !root.isObject3D) throw TypeError('Expected gltf.scene');
    if(!['orthodox','southpaw'].includes(stance)) throw RangeError('Invalid stance');
    this.model=root;
    this.stance=stance;
    this.rootMotion=rootMotion;
    this._mirror=stance==='orthodox'?1:-1;
    const b=this.bones=mapBones(root,bones);
    root.updateWorldMatrix(true,true);
    const V=root.position.constructor, Q=root.quaternion.constructor, M=root.matrix.constructor;
    const pos=k=>b[k].getWorldPosition(new V());
    const mid=(k)=>pos('Left'+k).lerp(pos('Right'+k),.5);
    const up=mid('Arm').sub(mid('Foot')).normalize();
    const left=pos('LeftArm').sub(pos('RightArm')).normalize();
    const front=left.clone().cross(up).normalize();
    if(front.lengthSq()<.99) throw Error('Cannot infer humanoid axes');
    left.crossVectors(up,front).normalize();
    const basis=new Q().setFromRotationMatrix(new M().makeBasis(left,up,front));
    const inv=basis.clone().invert();
    const length=(a,c)=>pos(a).distanceTo(pos(c));
    const unit=this.legLength=sides.reduce((v,s)=>v+
      length(s+'UpLeg',s+'Leg')+length(s+'Leg',s+'Foot'),0)/2;
    if(!(unit>0)) throw Error('Invalid leg length');
    const toLocal=(obj,v)=>v.applyQuaternion(basis).multiplyScalar(unit)
      .applyQuaternion(obj.getWorldQuaternion(new Q()).invert()).divide(obj.getWorldScale(new V()));
    const hp=b.Hips.parent;
    this._offset=[new V(1,0,0),new V(0,1,0),new V(0,0,1)].map(v=>toLocal(hp,v));
    this._travel=[left,front].map(v=>v.clone().applyQuaternion(root.getWorldQuaternion(new Q()).invert())
      .multiplyScalar(unit).divide(root.getWorldScale(new V())));
    this._v=new V();
    this._axes=[new V(1,0,0),new V(0,1,0),new V(0,0,1)];
    this._tmp=new Q();
    this._qs=Array.from({length:23},()=>new Q());
    const world=k=>pos(k).sub(pos('Hips')).applyQuaternion(inv).divideScalar(unit);
    this._legs={};
    this.bindPose={};
    this._data={};
    this._order=Object.keys(names);
    for(const k of this._order) {
      const bone=b[k];
      const q=bone.quaternion.clone(), p=bone.position.clone();
      this.bindPose[k]={quaternion:q,position:p};
      const parentSpace=bone.parent.getWorldQuaternion(new Q()).invert().multiply(basis);
      this._data[k]={parentSpace,back:parentSpace.clone().invert().multiply(q),
        delta:new Q(),from:q.clone(),align:new Q()};
    }
    for(const side of sides) {
      const a=length(side+'UpLeg',side+'Leg')/unit;
      const d=length(side+'Leg',side+'Foot')/unit;
      if(Math.min(a,d)<.001) throw Error('Degenerate leg chain');
      this._legs[side]={a,d,origin:world(side+'UpLeg'),floor:world(side+'Foot').y};
      for(const [k,end] of [['Arm','ForeArm'],['ForeArm','Hand'],['UpLeg','Leg'],['Leg','Foot']]) {
        const direction=world(side+end).sub(world(side+k)).normalize();
        this._data[side+k].align.setFromUnitVectors(direction,new V(0,-1,0));
      }
    }
    this._from=b.Hips.position.clone();
    this._pose={};
    if(!Number.isFinite(floorY)) throw RangeError('Invalid floorY');
    this.floorY=floorY;
    this._probes=[];
    root.traverse(o=>{if(o.isSkinnedMesh) this._probes.push(floorProbe(o,M));});
    this._inverse=new M();

    this._delta=new Q();
    if(!Object.prototype.hasOwnProperty.call(namesByStyle,idle)) throw RangeError('Invalid idle');
    this._idle=idle;
    this.play(idle,{blend:0});
    this.update(0);
  }
  static get muayThaiMoves(){return namesByStyle.StanceIdle.slice();}
  static get kickboxingMoves(){return namesByStyle.KickboxingIdle.slice();}
  get idle(){return this._idle;}
  get currentMove() {return this._state.clip.name;}
  get duration() {return this._state.clip.duration/this._state.speed;}
  get impactTimes() {return this._state.clip.events.map(e=>e.time/this._state.speed);}
  get impactTime() {return this.impactTimes[0] || null;}

  // Fire onImpact(moveName, animator, event) once per strike. Events
  // include strike, index (1-based), total, limb, bone and time in seconds.
  // Starting another move cancels undelivered events from the current one.
  play(name,{speed=1,onImpact=null,onComplete=null,blend=.078,loop}={}) {
    const c=resolveClip(name,this._idle);
    if(!c) throw RangeError('Unknown move '+name);
    if(!Number.isFinite(speed)||speed<=0||!Number.isFinite(blend)||blend<0)
      throw RangeError('Expected positive speed and nonnegative blend');
    if([onImpact,onComplete].some(fn=>fn!==null&&typeof fn!=='function'))
      throw TypeError('Expected callback functions');
    if(loop && c.mode!=='loop') throw RangeError('Only positional holds and idle states loop');
    if(name==='StanceIdle'||name==='KickboxingIdle') this._idle=name;
    for(const k of this._order) this._data[k].from.copy(this.bones[k].quaternion);
    this._from.copy(this.bones.Hips.position);
    const first=c.events.length?c.events[0].time:c.duration;
    this._state={heading:this.model.quaternion.clone(),clip:c,speed,onImpact,onComplete,time:0,done:false,travel:0,lateral:0,turn:0,
      blend:Math.min(blend,first),loop:c.mode==='loop' && loop!==false};
    return this;
  }
  // Restore the captured skeleton. Accumulated game-world motion is retained.
  reset() {
    for(const k of this._order) {
      const b=this.bones[k], bind=this.bindPose[k];
      b.position.copy(bind.position);
      b.quaternion.copy(bind.quaternion);
    }
    this.play(this._idle,{blend:0});
    this._state.done=true;
    this.model.updateMatrixWorld(true);
    return this;
  }
  update(deltaTime) {
    if(!Number.isFinite(deltaTime)||deltaTime<0) throw RangeError('Use nonnegative delta seconds');
    const s=this._state,c=s.clip;
    if(s.done) return;
    let t=s.time+deltaTime*s.speed;
    if(!Number.isFinite(t)) throw RangeError('Time overflow');
    if(s.loop && t>=c.duration) {t%=c.duration;s.blend=0;}
    // Evaluate contact transforms even if the render interval skipped a hold.
    if(s.onImpact) for(let i=0;i<c.events.length;i++) {
      const {time,strike,limb}=c.events[i];
      if(s.time>=time || t<time) continue;
      s.time=time;
      this._apply(s,time);

      const lead=limb[0]==='a';
      const part=(lead===(this._mirror===1)?'Left':'Right')+limb.slice(1);
      s.onImpact(c.name,this,{strike,index:i+1,total:c.events.length,
        limb:part,bone:this.bones[part],time:time/s.speed});
      if(this._state!==s || s.done) return;
    }
    s.time=Math.min(t,c.duration);
    this._apply(s,s.time);
    if(s.loop || t<c.duration) return;
    s.done=true;
    if(c.next && c.next!=='hold') this.play(c.next,{blend:.135});
    else if(c.mode!=='hold' && c.next!=='hold') this.play(this._idle,{blend:.125});
    const next=this._state;
    if(s.onComplete) s.onComplete(c.name,this);
    if(!s.paired && this._state===next && next!==s && t>c.duration)
      this.update((t-c.duration)/s.speed);
  }

  // Y-up parent. Integrate the exit in the initial heading so displacement
  // stays independent of frame rate. The final yaw faces back into range.
  _move(s,p) {
    const root=this.model;
    if(!this.rootMotion) {
      // Keep a readable weight shift when the game owns locomotion.
      p.spin+=p.turn-s.clip.list[s.clip.list.length-1].p.turn*smooth(s.time/s.clip.duration);
      return;
    }

    if(p.lateral!==s.lateral) {
      const v=this._v.copy(this._travel[0]).multiply(root.scale).applyQuaternion(s.heading);
      v.y=0;
      root.position.addScaledVector(v,this._mirror*(p.lateral-s.lateral));
      s.lateral=p.lateral;
    }
    if(p.travel!==s.travel) {
      const d=this._v.copy(this._travel[1]).multiply(root.scale).applyQuaternion(s.heading);
      d.y=0;
      root.position.addScaledVector(d,p.travel-s.travel);
      s.travel=p.travel;
    }
    if(p.turn!==s.turn) {
      this._delta.setFromAxisAngle(this._axes[1],(p.turn-s.turn)*this._mirror*RAD);
      root.quaternion.premultiply(this._delta).normalize();
      s.turn=p.turn;
    }
  }
  // Build anatomical space rotations without assuming any bone's local axes.
  _rot(i,y=0,x=0,z=0) {
    const q=this._qs[i], axes=this._axes;
    q.setFromAxisAngle(axes[1],y*RAD);
    if(x) q.multiply(this._tmp.setFromAxisAngle(axes[0],x*RAD));
    if(z) q.multiply(this._tmp.setFromAxisAngle(axes[2],z*RAD));
    return q;
  }
  _set(k,parent,rotation) {
    const d=this._data[k], q=this.bones[k].quaternion;
    d.delta.copy(rotation).multiply(d.align);
    q.copy(d.parentSpace);
    if(parent) q.multiply(this._tmp.copy(this._data[parent].delta).invert());
    q.multiply(d.delta).multiply(d.back).normalize();
    if(this._mix<1) q.slerp(d.from,1-this._mix);
  }
  _apply(state,time) {
    const p=sample(state.clip,time,this._pose), m=this._mirror;
    if(state.sync) state.sync(time);
    if(!state.paired) this._move(state,p);
    this._mix=state.blend?smooth(Math.min(1,time/state.blend)):1;
    const spin=this._rot(0,m*p.spin);
    const hips=this.bones.Hips.position.copy(this.bindPose.Hips.position);
    hips.addScaledVector(this._offset[0],m*p.x).addScaledVector(this._offset[1],p.y)
      .addScaledVector(this._offset[2],p.z);
    if(p.spin && (state.clip.name==='SpinningBackKick'||state.clip.name==='SpinningWheelKick')) {
      const t=m*p.spin*RAD, c=Math.cos(t), sn=Math.sin(t);
      const dx=m*p.x-m*.216, dz=p.z-.252;
      hips.addScaledVector(this._offset[0],dx*(c-1)+dz*sn)
          .addScaledVector(this._offset[2],dz*(c-1)-dx*sn);
    }
    if(this._mix<1) hips.lerp(this._from,1-this._mix);
    const pelvis=this._rot(1,m*p.hip,p.pelvis,m*p.bank);
    this._set('Hips',null,this._qs[2].copy(spin).multiply(pelvis));
    let parent='Hips';
    for(let i=1;i<=3;i++) {
      const f=i/3, k=i===1?'Spine':'Spine'+(i-1);
      const r=this._rot(3,m*(p.hip+(p.chest-p.hip)*f),
        p.pelvis+(p.bend-p.pelvis)*f,m*(p.bank+(p.tilt-p.bank)*f));
      this._set(k,parent,r.premultiply(spin));
      parent=k;
    }
    const neck=this._rot(4,m*(p.chest*.42+p.look*.58),
      p.bend+p.chin*.55+p.nod*.4,m*p.tilt*.8).premultiply(spin);
    this._set('Neck','Spine2',neck);
    this._set('Head','Neck',this._rot(5,m*p.look,p.bend+p.chin+p.nod,m*p.tilt*.6).premultiply(spin));
    for(const side of sides) {
      const sign=side==='Left'?1:-1, s=sign===m?'a':'b';
      const shoulder=this._rot(6,m*p.chest-sign*p[s+'H'],p.bend,m*p.tilt+sign*p[s+'H']*.27);
      this._set(side+'Shoulder','Spine2',shoulder.premultiply(spin));
      const upper=this._rot(7,sign*p[s+'Y'],-p[s+'E'])
        .multiply(this._rot(8,-sign*p[s+'R'])).premultiply(spin);
      this._set(side+'Arm',side+'Shoulder',upper);
      const lower=this._qs[9].copy(upper).multiply(this._rot(10,0,-p[s+'F']));
      this._set(side+'ForeArm',side+'Arm',lower);
      this._set(side+'Hand',side+'ForeArm',lower.multiply(this._rot(11,-sign*p[s+'W'])));
      this._solveLeg(side,s,sign,p,pelvis,spin);
    }
    // Ground body and feet by the actual skin, including knockouts.
    this.model.updateWorldMatrix(true,false);
    this.model.updateMatrixWorld(true);
    if(this._probes.length) {
      let min=Infinity;
      for(const probe of this._probes) min=Math.min(min,probe());
      if(!Number.isFinite(min)) throw Error('Invalid skin matrices');
      // Retain authored airborne clearance instead of pinning jumps down.
      const flight=state.clip.name==='FlyingKnee'||state.clip.name==='SupermanPunch';
      const gap=this.floorY-min;
      const dy=(flight?Math.max(0,gap):gap)+.00001*this.legLength;
      const e=this._inverse.copy(this.bones.Hips.parent.matrixWorld).invert().elements;
      hips.add(this._v.set(e[4]*dy,e[5]*dy,e[6]*dy));
      this.bones.Hips.updateWorldMatrix(false,true);
    }
  }
  _solveLeg(side,s,sign,p,pelvis,spin) {
    const {origin,a,d,floor}=this._legs[side];
    const target=this._v.copy(origin).applyQuaternion(pelvis).negate();
    // Keep heels clear of the mat on the extended rig when supine.
    if (p.pelvis < -42 && this.bones.Spine.name==="Waist") target.y+=.04*smooth(Math.min(1,(-p.pelvis-42)/46));
    target.x+=sign*p[s+'x']-this._mirror*p.x;
    target.y+=floor+p[s+'u']-p.y;
    target.z+=p[s+'z']-p.z;
    const toe=sign*p[s+'y'], pitch=p[s+'p'];
    // Analytic two-link IK. Roll accounts for lateral ankle displacement,
    // then the knee bends forward in the plane of the toes.
    const yaw=toe*.71;
    target.applyQuaternion(this._rot(12,-yaw));
    const len=Math.max(.00001,Math.min(a+d,target.length()));
    const bend=Math.acos(clamp((len*len-a*a-d*d)/(2*a*d)));
    const offset=Math.acos(clamp((a*a+len*len-d*d)/(2*a*len)));
    const roll=Math.atan2(target.x,-target.y);
    const elev=Math.atan2(target.z,Math.hypot(target.x,target.y))+offset;
    const thigh=this._rot(13,yaw,0,roll/RAD).multiply(this._rot(14,0,-elev/RAD));
    const shin=this._qs[15].copy(thigh).multiply(this._rot(16,0,bend/RAD));

    const w=p[s+'free'];
    const foot=this._rot(20,toe,pitch);
    if(w>0) {
      const swing=this._rot(17,sign*p[s+'out'],-p[s+'lift'])
        .multiply(this._rot(18,-sign*p[s+'roll']));
      thigh.slerp(swing,w);
      // Preserve the knee hinge during support-to-flight transitions.
      shin.copy(thigh).multiply(this._rot(19,0,(1-w)*bend/RAD+w*p[s+'knee']));
      const ankle=this._qs[21].copy(shin).multiply(this._rot(22,0,p[s+'point']));
      foot.slerp(ankle,w);
    }
    this._set(side+'UpLeg','Hips',thigh.premultiply(spin));
    this._set(side+'Leg',side+'UpLeg',shin.premultiply(spin));
    this._set(side+'Foot',side+'Leg',foot.premultiply(spin));
  }
}
export default MuayThaiKickboxingAnimator;


/*
UVC example. Construct before playing clips on an independent bind-pose rig.
This module uses the loaded model's Three.js types and imports nothing.

import Animator from './MuayThaiKickboxingAnimator.js';
const animator = new Animator(fighterModel, {stance:'orthodox'});
animator.play('DirtyBoxingUppercut', {
  speed:1, loop:false,
  onImpact(move,rig,event) {
    console.log(move,event.strike,event.limb,event.bone.matrixWorld.clone());
  },
  onComplete(move) { console.log(move,'complete'); }
});
// Inside the existing render loop use animator.update(deltaTime) in seconds.

// Paired alternative. Both models must have the same Y-up parent. Put the
// opponent opposite the fighter, on the intended approach line. playPair
// owns both roots even if ordinary rootMotion is disabled. Use a shared
// parent-space cagePoint on a flat fence perpendicular to that line.
const other = new Animator(opponentModel,{stance:'southpaw'});
let pair = Animator.playPair(animator,other,'ClinchEntryShoot',{
  onImpact(move,rig,event,receiver) { console.log(event.strike); }
});
function updateFighters(dt) {
  if(pair && pair.active) pair.update(dt);
  else { animator.update(dt); other.update(dt); }
}
// For the next move assign pair = Animator.playPair(animator,other,name).
// Pair options include distance and breakDistance (parent units), speed,
// blend, loop, cagePoint, onImpact and onComplete. pair.stop() releases a
// live pair to guard. Assign a new pair to interrupt both fighters together.
// The six holds loop by default. Other actions return to their control
// position or idle. The inside trip holds at the finish for a handoff to
// a ground animator. Call reset() before initializing another animator.
// Impact events are cues. UVC decides contact, scoring and cage collisions.
// The paired paths approximate grips without a physics or constraint engine.
// Animator.clinchMoves lists all 20 public clinch commands.
*/
