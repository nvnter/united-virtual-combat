/**
 * UVC | JiuJitsuSamboGrapplingAnimator.js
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


// Angles in degrees. Anatomical right is the active side, reflected at runtime.
// Torso channels: pitch, roll, heading, spinal flexion, twist, chin, look.
// Arm: elevation, flare, inward swivel, elbow flexion, hand roll, reach.
// Leg: hip flexion, spread, femoral rotation, knee flexion, toe point.
// A full pose is a fixed-width numeric vector. All channels interpolate.
const body=(pitch=0,roll=0,yaw=0,curl=0,twist=0,chin=8,look=0,x=0,z=0,lift=0)=>
  [pitch,roll,yaw,curl,twist,chin,look,x,z,lift];
const arm=(e,y,r,f,w=0,h=5)=>[e,y,r,f,w,h];
const leg=(e,y,r,k,p=15)=>[e,y,r,k,p];
const pose=(b,r,l,rt,lt)=>b.concat(r,l,rt,lt);
function edit(p,{b,r,l,rt,lt}={}) {
  const a=p.slice();
  [b,r,l,rt,lt].forEach((v,i)=>{if(v) a.splice([0,10,16,22,27][i],v.length,...v)});
  return a;
}
const shell=arm(38,1,16,137,6,12), frame=arm(53,9,38,83,8,15);
const grip=arm(73,1,33,54,22,18), post=arm(32,29,7,14,6,12);
const kneel=leg(43,22,-15,133,60), wide=leg(39,38,-21,135,59);
const wrapR=leg(110,34,65,94,30), wrapL=leg(116,32,69,103,42);
const foot=leg(54,14,0,112,40), long=leg(12,7,0,20,12);
const guard=pose(body(0,0,14,7,8),shell,arm(43,4,15,126,0,13),
  leg(4,25,2,34,14),leg(32,11,0,32,0));
const positions={
  Standing:guard,
  ClosedGuardBottom:pose(body(-92,0,0,5,0,16),grip,frame,wrapR,wrapL),
  ClosedGuardTop:pose(body(4,0,0,9),arm(40,7,12,19),arm(43,6,17,25),kneel,kneel),
  HalfGuardBottom:pose(body(-87,32,0,12,-13,18),frame,arm(68,-4,55,82),
    leg(104,18,39,96,23),leg(52,19,58,80,38)),
  HalfGuardTop:pose(body(33,-12,0,24,13,-8),arm(69,22,76,82),post,
    leg(40,8,9,129,45),leg(13,51,7,79,42)),
  SideControlBottom:pose(body(-91,4,0,4,-8,12,23),arm(24,15,47,85),frame,foot,leg(39,17,7,85,29)),
  SideControlTop:pose(body(63,-5,90,17,7,-16,-19),arm(85,21,79,99,17,20),
    arm(77,33,71,78,4,14),leg(74,47,5,111,78),leg(29,38,4,39,76)),
  FullMountBottom:pose(body(-92,0,0,5,0,13),shell,arm(29,4,27,134),foot,foot),
  FullMountTop:pose(body(2,0,0,10),post,post,wide,wide),
  BackControlAttack:pose(body(-32,0,0,16,7,15),arm(85,6,81,114,21,23),
    arm(42,8,74,88,22,19),leg(87,35,55,87,35),leg(93,35,53,91,38)),
  BackControlDefend:pose(body(-31,0,0,13,0,25),arm(39,-2,36,138),arm(42,-6,22,133),
    leg(102,13,5,71,6),leg(106,19,0,75,3)),
  TurtlePosition:pose(body(69,0,0,37,0,26),arm(79,5,12,97),arm(79,5,12,97),
    leg(119,13,0,140,68),leg(119,13,0,140,68))
};
const P=positions, clips=Object.create(null);
function define(name,source,frames,destination=null,cycle=false) {
  let time=0;
  const events=[];
  const list=[[0,P[source]]].concat(frames).map(([dt,p,ease='smooth',impact])=>{
    time+=dt;
    if(impact) events.push({time,impact});
    if(p.length!==32 || !p.every(Number.isFinite)) throw Error('Invalid pose '+name);
    return {time,p,ease};
  });
  clips[name]={name,list,duration:time,events,destination,cycle};
}
for(const name of Object.keys(P)) {
  const p=P[name], inhale=p.slice(), shift=p.slice();
  inhale[3]-=1.65; inhale[5]+=1; inhale[10]+=1.4; inhale[16]+=1.3;
  shift[1]+=.85; shift[4]-=1.6; shift[7]+=.013; shift[22]+=1.6;
  define(name,name,[[.88,inhale],[.69,shift],[.91,p]],null,true);
}
const level=pose(body(13,0,7,15,1,-13,0,0,.08),arm(26,15,12,67),arm(33,15,14,75),
  leg(39,18,0,95,36),leg(80,15,0,99,10));
const shoot=pose(body(31,0,0,19,0,-26,0,0,.47),arm(65,26,12,24),arm(65,26,12,24),
  leg(20,15,0,105,54),leg(101,18,0,113,13));
const clasp=arm(56,33,73,95,11,18);
define('DoubleLegShoot','Standing',[
  [.19,level],[.24,shoot,'out'],[.17,edit(shoot,{r:clasp,l:clasp,b:body(40,4,0,16,5,-24,0,0,.6)})],
  [.28,pose(body(51,-10,7,14,3,-17,0,-.09,.38),clasp,clasp,kneel,leg(38,36,9,113,49))],
  [.34,P.ClosedGuardTop]],'ClosedGuardTop');
define('SingleLegShoot','Standing',[
  [.2,level],[.23,edit(shoot,{b:body(29,14,10,20,-8,-19,-15,-.16,.39),
    r:arm(58,19,42,42),l:arm(63,-26,33,34)}),'out'],
  [.19,edit(shoot,{b:body(24,11,6,13,-9,-12,0,-.15,.43),r:clasp,l:arm(44,-14,70,95)})],
  [.31,pose(body(5,7,15,10,-14,0,0,-.12,.25),arm(66,8,60,116),arm(69,-9,49,111),
    leg(34,12,0,61,20),leg(43,11,0,58,8))],
  [.37,P.HalfGuardTop]],'HalfGuardTop');
const sprawl=pose(body(76,0,0,6,0,-31),arm(88,20,6,50),arm(88,20,6,50),
  leg(-6,24,0,16,34),leg(-4,26,0,19,39));
define('SprawlDefense','Standing',[[.14,level],[.19,pose(body(53,0,0,14,0,-22,0,0,-.18),
  grip,grip,leg(-8,24,0,37,36),leg(3,23,0,44,41)),'out'],[.16,sprawl],[.33,sprawl]]);
const seated=pose(body(-28,0,0,15),grip,grip,leg(99,23,14,85),leg(97,25,11,83));
define('GuardPull','Standing',[[.18,edit(level,{r:grip,l:grip})],
  [.27,edit(seated,{b:body(-17,0,0,12,0,11,0,0,-.18),rt:leg(121,15,4,136),lt:leg(118,12,5,133)})],
  [.19,seated],[.28,P.ClosedGuardBottom]],'ClosedGuardBottom');

define('GuardPassToreando','ClosedGuardTop',[
  [.27,edit(level,{b:body(19,0,0,19),r:post,l:post})],
  [.24,pose(body(26,9,28,20,18,-10,0,-.32,.1),arm(43,-18,36,33),arm(46,28,19,33),
    leg(54,39,0,88),leg(21,21,0,56))],
  [.31,pose(body(40,8,68,25,14,-14,0,-.4,.24),frame,post,wide,kneel)],
  [.29,P.SideControlTop]],'SideControlTop');
define('ShrimpHipEscape','SideControlBottom',[
  [.23,edit(P.SideControlBottom,{b:body(-112,0,0,8,0,23),rt:leg(53,13,0,115),lt:leg(53,13,0,115)})],
  [.22,edit(P.HalfGuardBottom,{b:body(-88,47,0,19,-15,18,0,.37,-.09),r:grip,l:grip}),'out'],
  [.21,edit(P.HalfGuardBottom,{rt:leg(132,14,39,124)})],[.32,P.ClosedGuardBottom]],'ClosedGuardBottom');
define('ScissorSweep','ClosedGuardBottom',[
  [.21,edit(P.HalfGuardBottom,{rt:leg(115,8,36,111),lt:long})],
  [.23,pose(body(-80,77,0,17,10,17,0,.19,0),grip,clasp,leg(109,7,8,42),leg(14,31,8,26))],
  [.23,pose(body(-85,141,0,12,0,10,0,.34,0),post,clasp,leg(61,39,7,77),wide)],
  [.32,pose(body(-91,180,0,2),post,post,wide,wide)],
  [.25,pose(body(51,0,110,9),post,post,wide,wide)],[.36,P.FullMountTop]],'FullMountTop');
// The last turnover uses quaternion interpolation to avoid unwinding the roll.
const standPost=arm(-46,-43,4,8);
define('TechnicalStandUp','ClosedGuardBottom',[
  [.3,edit(seated,{r:standPost,l:frame,rt:long,lt:leg(111,23,3,117)})],
  [.26,pose(body(-23,17,19,11,-22),standPost,grip,leg(53,24,3,25),leg(109,24,5,128))],
  [.29,pose(body(26,18,20,15,-17,-11),post,frame,leg(26,29,0,102,48),leg(96,16,2,112))],
  [.24,level],[.26,guard]],'Standing');


// Strike events are emitted at contact, including both hands of the combination.
const top=P.ClosedGuardTop;
const cock=arm(13,31,19,129,9,0), straight=arm(38,-9,33,9,51,25);
const punchR=edit(top,{b:body(18,0,0,20,24,3),r:straight,l:post});
const punchL=edit(top,{b:body(18,0,0,20,-24,3),l:straight,r:post});
define('GnPPunchGuardTop','ClosedGuardTop',[
  [.19,edit(top,{b:body(-3,4,0,6,-23),r:cock})],[.155,punchR,'out','rightHand'],
  [.048,punchR],[.18,edit(top,{b:body(0,-3,0,6,21),l:cock,r:post})],
  [.15,punchL,'out','leftHand'],[.047,punchL],[.24,top]],'ClosedGuardTop');
const mount=P.FullMountTop;
const hammer=edit(mount,{b:body(14,-5,0,22,16),r:arm(41,-4,49,27,-29,21)});
define('GnPHammerfistMount','FullMountTop',[
  [.23,edit(mount,{r:arm(123,32,14,73,-13),b:body(-7,4,0,6,-18)})],
  [.18,hammer,'out','rightHand'],[.065,hammer],[.29,mount]],'FullMountTop');
const pin=P.SideControlTop;
const elbow=edit(pin,{b:body(63,8,90,20,22,-15),r:arm(64,-11,81,144,6,23)});
define('GnPElbowSideControl','SideControlTop',[
  [.19,edit(pin,{b:body(51,-15,90,15,-24,-10),r:arm(97,62,84,131)})],
  [.14,elbow,'out','rightForeArm'],[.052,elbow],[.25,pin]],'SideControlTop');
const cover=edit(P.FullMountBottom,{r:arm(49,-5,17,136),l:arm(51,-6,22,138)});
define('GroundHitDefend','FullMountBottom',[[.12,cover,'out'],
  [.087,edit(cover,{b:body(-92,9,0,4,8,18,23)})],[.16,cover],
  [.09,edit(cover,{b:body(-91,-7,0,5,-9,21,-19)})],[.21,P.FullMountBottom]],'FullMountBottom');

// Each pair shares entry, adjustment, lock and settle timestamps.
// Final pose persists until a new command. The simulation adjudicates taps.
const pairs=Object.create(null);
function submission(name,attack,defense) {
  pairs[name]=[name+'Attack',name+'Defend'];
  [attack,defense].forEach(([source,entry,adjust,lock],i)=>{
    define(pairs[name][i],source,[[.29,entry],[.31,adjust],
      [.22,lock,'smooth','lock'],[.24,lock]]);
  });
}
const back=P.BackControlAttack, defend=P.BackControlDefend;
submission('RearNakedChoke',
  ['BackControlAttack',edit(back,{r:arm(96,8,66,98,15,23)}),
    edit(back,{r:arm(97,1,79,121,28,25),l:arm(97,7,33,131,16,18)}),
    edit(back,{b:body(-42,4,0,14,8,19),r:arm(98,4,84,123,14,26),l:arm(108,8,37,132,18,23)})],
  ['BackControlDefend',edit(defend,{r:arm(58,1,29,128),l:shell}),
    edit(defend,{b:body(-36,5,0,12,5,28,-17),r:shell,l:arm(48,-12,32,131)}),
    edit(defend,{b:body(-42,4,0,14,9,29,-22),r:arm(44,1,39,133),l:arm(53,-11,34,132)})]);
const clampArm=arm(36,-7,49,79,9,13);
const bar=pose(body(-88,0,90,5,0,15),clampArm,clampArm,
  leg(28,6,7,44,13),leg(39,7,9,63,21));
const pinned=P.FullMountBottom;
submission('Armbar',
  ['FullMountTop',edit(mount,{b:body(17,8,37,12,8),r:clampArm,l:clasp,rt:leg(109,32,23,121)}),
    edit(seated,{b:body(-33,3,83,18),r:clampArm,l:clampArm,rt:leg(85,11,5,50),lt:leg(88,9,3,61)}),bar],
  ['FullMountBottom',edit(pinned,{r:frame,l:clasp}),
    edit(pinned,{b:body(-89,24,0,8,13,18),r:arm(86,66,8,47),l:arm(68,-31,48,89)}),
    edit(pinned,{b:body(-92,19,0,4,12,15),r:arm(91,81,6,6,18,24),l:arm(70,-34,56,60)})]);
const bottom=P.ClosedGuardBottom;
const triangle=edit(bottom,{b:body(-98,9,24,14,8,14),rt:leg(143,19,83,108,35),
  lt:leg(119,24,43,141,48),r:frame,l:frame});
submission('TriangleChoke',
  ['ClosedGuardBottom',edit(bottom,{rt:leg(147,21,32,42),lt:foot,r:grip,l:clampArm}),
    edit(triangle,{lt:leg(119,34,41,90),r:grip,l:grip}),triangle],
  ['ClosedGuardTop',edit(top,{b:body(23,0,0,19),r:clampArm,l:post}),
    edit(top,{b:body(39,7,0,21,-7),r:arm(41,-23,46,73),l:post}),
    edit(top,{b:body(47,10,0,25,-13,17),r:arm(51,-33,47,74),l:arm(62,36,8,13)})]);
const headlock=arm(62,14,77,129,17,22);
submission('Guillotine',
  ['ClosedGuardBottom',edit(seated,{r:clasp,l:grip}),
    edit(seated,{b:body(-39,13,0,26,17,14),r:headlock,l:clampArm,rt:wrapR,lt:wrapL}),
    edit(bottom,{b:body(-79,11,0,11,16,14),r:headlock,l:arm(79,29,78,121,21,21)})],
  ['ClosedGuardTop',edit(top,{b:body(29,-8,0,18,4,13),r:post,l:frame}),
    edit(top,{b:body(44,-11,0,27,11,16),r:clasp,l:frame}),
    edit(top,{b:body(53,-12,0,24,9,22),r:arm(74,28,49,79),l:arm(59,4,33,107)})]);
const kimura=edit(pin,{b:body(58,12,90,17,25,-9),r:arm(54,19,81,101,22,19),
  l:arm(74,-16,70,104,-15,17)});
const bent=arm(81,78,82,91,19,10);
submission('Kimura',
  ['SideControlTop',edit(pin,{r:grip,l:arm(66,-13,22,54)}),
    edit(kimura,{b:body(52,-4,90,16,-6),r:clasp}),kimura],
  ['SideControlBottom',edit(P.SideControlBottom,{r:bent}),
    edit(P.SideControlBottom,{b:body(-87,28,0,11,13,15),r:arm(81,81,35,92)}),
    edit(P.SideControlBottom,{b:body(-85,54,0,16,19,17),r:arm(77,83,-39,94),l:shell})]);
// Template is rebased to the current defender pose at play time.
function tapping(start) {
  const frames=[{time:0,p:start}],events=[];
  const upright=start[0]>-64;
  const raised=edit(start,{r:upright?arm(64,26,33,96):arm(86,67,18,59,19,11)});
  const touch=edit(start,{r:upright?arm(47,-2,46,123):arm(85,85,74,19,28,14)});
  for(let i=0;i<3;i++) {
    const t=i*.192;
    frames.push({time:t+.093,p:raised},{time:t+.157,p:touch,ease:'out'},{time:t+.192,p:touch});
    events.push({time:t+.157,impact:'tap'});
  }
  frames.push({time:.79,p:edit(start,{r:arm(68,77,52,30)})});
  return {name:'TapOut',duration:.79,list:frames,events,cycle:false};
}
clips.TapOut=tapping(pinned);


// Combat Sambo. One coordinate system serves throws and entanglements.
// The receiver faces back toward the attacker in the shared stage.
// Body channels 7,8,9 are lateral travel, forward travel and skin clearance.
const bjjNames=Object.keys(clips).filter(n=>n!=='Standing');
const samboNames=['TapOut'], throws=Object.create(null);
const entryNames=new Set();
{
const upright=pose(body(7,0,-17,6,-8,3),arm(43,3,18,114,1,13),
  arm(54,5,14,84,11,18),leg(23,22,0,51,-24),leg(47,13,0,49,-8));
const collar=arm(95,7,46,69,12,22),wrap=arm(59,29,74,102,13,18);
const wrist=arm(64,-14,41,67,13,14), reach=arm(74,8,14,29,12,19);
const lock=pose(body(12,0,1,7,3,-7,0,0,.32),wrap,wrap,leg(36,17,0,59,-29),leg(48,19,0,64,-24));
const tie=pose(body(17,-6,-19,10,-11,-13,13,-.08,.24),wrist,arm(66,19,66,92,8,16),
  leg(31,21,0,62,-32),leg(59,19,0,73,-27));
const ready=edit(upright,{b:body(9,1,180,7,4,3,0,0,1.12)});
const tied=edit(ready,{b:body(16,5,180,8,8,-10,0,0,.86),r:collar,l:frame});
const off=edit(tied,{b:body(24,19,167,12,9,-13,-12,.12,.81),r:reach,rt:leg(63,24,9,83,10)});
const flat=pose(body(-91,-4,180,6,1,17,-12,.32,.98),shell,frame,foot,long);
const control=pose(body(44,6,25,14,-9,-18,0,.05,.51),arm(41,22,42,47),wrap,
  leg(74,42,2,118,71),leg(61,22,-8,113,67));
function put(bank,n,p,steps,mode=false,destination=null) {
  let t=0;
  const events=[],list=[[0,p],...steps].map(([dt,q,ease='smooth',cue])=>{
    if(q.length!==32 || !q.every(Number.isFinite)) throw Error('Bad keyframe '+n);
    t+=dt;
    if(cue) events.push({time:t,impact:cue});
    return {time:t,p:q,ease};
  });
  bank[n]={name:n,duration:t,list,events,cycle:mode,destination};
  if(bank===clips) samboNames.push(n);
}
function dual(n,first,second,steps) {
  const a=steps.map(([dt,p,q,e,cue])=>[dt,p,e,cue]);
  const b=steps.map(([dt,p,q,e])=>[dt,q,e]);
  put(clips,n,first,a);
  put(throws,n,second,b);
  throws[n].name=n+'Receiver';
}
put(clips,'CombatSamboIdle',upright,[
  [.295,edit(upright,{b:body(9,2,-22,6,-5,2,-4,-.04,-.025),l:frame})],
  [.263,edit(upright,{r:arm(48,7,23,93),lt:leg(52,17,0,59,-9)})],
  [.302,edit(upright,{b:body(10,-2,-13,8,-6,1,4,.039,.048),l:arm(63,7,16,69)})],
  [.247,upright]],true);
const cast=edit(upright,{b:body(12,13,31,9,24,2,0,.08,.164),r:arm(125,59,74,14,13,22),l:shell});
dual('CastingOverhandToClinch',upright,ready,[
  [.151,edit(upright,{b:body(16,4,-32,9,-13),r:arm(73,68,64,91)}),ready],
  [.104,edit(upright,{r:arm(143,47,49,56),l:shell}),edit(ready,{l:shell})],
  [.145,cast,ready,'out','rightHand'],[.047,cast,edit(ready,{b:body(-6,9,180,6,7,-12,16,0,1.13)})],
  [.149,edit(lock,{r:collar,l:reach}),tied],[.175,lock,tied,'smooth','bodyLock']]);
dual('RussianTwoOnOneTie',upright,ready,[
  [.161,edit(upright,{l:reach}),ready],[.147,edit(tie,{r:reach,l:grip}),tied],
  [.213,tie,off,'out','armControl'],[.15,edit(tie,{r:arm(49,-17,57,89)}),off]]);

// A separate arc for each throw. The frame tagged mat ends flight.
const pivot=pose(body(22,7,91,12,29,-6,17,-.06,.44),collar,grip,
  leg(61,22,4,99,-17),leg(34,19,0,69,-33));
const load=pose(body(32,9,159,14,14,-6,19,.02,.56),wrap,wrist,
  leg(81,17,2,118,-48),leg(73,22,1,109,-42));
const carried=pose(body(63,23,176,13,-12,16,-19,.08,.61,.34),frame,reach,
  leg(41,14,1,77,32),leg(57,23,5,83,18));
const sweep=edit(load,{b:body(63,18,184,15,9,-13,13,.05,.55),
  rt:leg(-32,34,24,17,53),lt:leg(74,9,0,27,-7)});
const fold=edit(carried,{b:body(133,37,189,24,2,21,7,.18,.26,.28),r:post});
const throwEnd=edit(control,{b:body(43,8,158,17,-7,-13,0,.01,.45)});
const rearMat=edit(flat,{b:body(-93,3,0,6,1,17,-18,.27,.06)});
dual('HipThrowHaraiGoshi',tie,tied,[
  [.154,pivot,off],[.186,load,edit(tied,{b:body(39,6,174,18,0,4,0,.07,.81)})],
  [.204,sweep,carried,'out'],[.147,edit(sweep,{r:reach,l:wrap}),fold],
  [.198,throwEnd,rearMat,'in','mat'],[.158,throwEnd,rearMat]]);
const outside=pose(body(14,-11,11,13,12,-11,9,-.22,.49),collar,grip,
  leg(98,17,3,22,8),leg(43,11,2,57,-22));
const reap=edit(outside,{b:body(46,-22,19,9,18,-17,0,-.14,.62),
  rt:leg(-19,14,5,16,37),lt:leg(64,9,1,40,-14)});
dual('OutsideTripOsotoGari',upright,ready,[
  [.185,edit(lock,{r:collar}),tied],[.172,outside,edit(tied,{b:body(-7,16,173,8,3,13,0,.03,.94)})],
  [.157,reap,edit(flat,{b:body(-44,21,174,6,6,19,10,.09,.97,.12),rt:leg(71,11,6,35)})],
  [.192,control,flat,'in','mat'],[.186,control,flat]]);
const hook=edit(tie,{b:body(9,5,-4,12,23,-9,0,.135,.33),rt:leg(52,-16,17,23,19),lt:leg(28,14,0,44,-15)});
dual('InsideFootSweep',tie,tied,[
  [.127,edit(tie,{l:collar}),off],[.141,hook,edit(off,{lt:leg(63,6,1,72)})],
  [.116,edit(hook,{rt:leg(23,36,23,12,42),r:wrap}),edit(flat,{b:body(-28,37,161,8,9,17,0,.27,.93,.055)})],
  [.21,edit(control,{r:grip}),flat,'in','mat'],[.189,control,flat]]);
const arch=edit(lock,{b:body(-56,-13,-11,-9,-9,9,0,0,.04),rt:leg(5,18,0,41,38),lt:leg(4,17,0,39,36)});
const bridge=edit(arch,{b:body(-116,-29,-19,6,-11,26,0,-.1,-.26),rt:foot,lt:foot});
const backPin=edit(control,{b:body(47,-9,-149,16,13,-11,0,-.19,-.55)});
const backMat=edit(flat,{b:body(-93,6,-9,8,2,21,7,-.4,-1.02)});
dual('BodyLockSuplexThrow',lock,tied,[
  [.187,edit(lock,{rt:leg(74,18,2,111,-36),lt:leg(89,21,0,113,-31)}),tied],
  [.237,edit(lock,{b:body(-17,0,0,3,1,8,0,0,.23),rt:long,lt:long}),edit(carried,{b:body(13,1,179,9,0,8,0,0,.59,.55)})],
  [.216,arch,edit(carried,{b:body(72,7,180,12,1,13,0,-.07,.01,.92)})],
  [.176,bridge,edit(fold,{b:body(151,17,186,15,-7,19,0,-.22,-.57,.44)})],
  [.192,edit(bridge,{b:body(-93,-67,-38,18,-24,22,0,-.17,-.52)}),backMat,'in','mat'],
  [.314,backPin,backMat]]);
const inner=edit(sweep,{b:body(71,12,163,16,6,-13,12,.09,.51),
  rt:leg(-48,-8,19,11,48),lt:leg(82,13,0,25,-4),r:collar});
dual('UchiMataInnerThighThrow',upright,ready,[
  [.194,pivot,tied],[.155,edit(load,{r:collar}),off],
  [.181,inner,edit(carried,{b:body(78,39,165,11,-8,8,0,.13,.57,.41),lt:leg(16,34,8,28,41)})],
  [.15,edit(inner,{rt:leg(-38,3,11,14,41)}),edit(fold,{b:body(151,52,189,18,-4,12,0,.2,.29,.27)})],
  [.187,throwEnd,rearMat,'in','mat'],[.17,throwEnd,rearMat]]);
for(const n of ['CombatSamboIdle',...Object.keys(throws)])entryNames.add(n);

// Shoulder inversion, then knee line capture. Intermediate orientation keys
// keep the roll travelling forward through the vertical.
const ashi=pose(body(-57,12,0,19,7,16,0,.02,.21),arm(36,9,63,99),wrist,
  leg(105,34,61,101,32),leg(74,7,26,62,18));
const trapped=pose(body(-49,-7,180,15,-5,13,0,0,1.24),frame,reach,leg(48,8,8,24,9),foot);
const invert=pose(body(131,-32,6,34,14,31,22,-.13,.36),arm(47,-8,57,109),reach,
  leg(132,27,24,99),leg(143,18,5,126));
dual('ImanariRoll',upright,ready,[
  [.179,pose(body(49,-19,0,29,8,21,0,-.04,.17),post,reach,leg(115,22,0,142),leg(105,18,0,137)),ready],
  [.189,invert,off],[.152,edit(invert,{b:body(199,-23,8,24,6,23,6,-.1,.51),lt:leg(98,21,13,63)}),tied],
  [.166,edit(ashi,{b:body(267,9,6,18,7,18,0,.03,.45),rt:leg(134,33,52,73)}),edit(trapped,{b:body(9,-15,180,19,4,8,0,0,1.22)})],
  [.251,ashi,trapped,'smooth','legControl']]);
entryNames.add('ImanariRoll');

function legLock(name,attack,defense,clampPose,lockPose,defendPose,finalDefense) {
  pairs[name]=[attack,defense];
  put(clips,attack,ashi,[[.219,edit(ashi,{l:wrap})],[.242,clampPose],
    [.246,lockPose,'smooth','lock'],[.181,lockPose]]);
  put(clips,defense,trapped,[[.219,edit(trapped,{r:reach})],[.242,defendPose],
    [.246,finalDefense,'smooth','lock'],[.181,finalDefense]]);
}
const heel=edit(ashi,{b:body(-72,26,12,13,17,18,0,.04,.24),
  r:arm(32,8,79,123,29,15),l:arm(48,-19,62,103,8,12),rt:leg(114,21,66,107,31)});
legLock('HeelHook','HeelHookAttack','HeelHookDefend',heel,
  edit(heel,{b:body(-83,41,24,11,29,14,0,.035,.23),r:arm(48,16,87,107,29,15),l:arm(32,5,66,94,8,8),lt:leg(91,7,42,85,26)}),
  edit(trapped,{r:arm(71,-21,25,59),rt:leg(56,12,23,29,11)}),
  edit(trapped,{b:body(-71,36,201,12,13,14,0,-.04,1.05),rt:leg(49,5,22,23,19),l:post}));
const barLeg=edit(ashi,{b:body(-77,-13,-18,16,-5,16,0,.04,.29),r:grip,l:grip,
  rt:leg(39,9,14,41,16),lt:leg(47,8,28,54,23)});
legLock('Kneebar','KneebarAttack','KneebarDefend',barLeg,
  edit(barLeg,{b:body(-97,-19,-15,7,-7,12,0,.08,.28),r:arm(33,24,102,100,13,20),l:arm(31,21,90,100,13,18),
    rt:leg(22,6,10,32,27),lt:leg(27,6,19,44,31)}),
  edit(trapped,{rt:leg(52,9,4,13,7),l:grip}),
  edit(trapped,{b:body(-82,15,173,9,4,18,0,-.14,1.02),rt:leg(26,1,2,1,4),lt:leg(59,22,9,112,31)}));
const ankle=edit(ashi,{r:arm(29,3,69,127,17,16),l:arm(38,-21,58,106),lt:leg(98,14,47,103,33)});
legLock('AnkleLock','AnkleLockStraightAttack','AnkleLockDefend',ankle,
  edit(ankle,{b:body(-93,17,3,-4,4,6,0,0,.18),r:arm(25,-7,75,93,17,23),l:arm(-7,5,32,113,0,4),rt:leg(83,14,42,88,22)}),
  edit(trapped,{rt:leg(61,13,3,18,32),l:reach}),
  edit(trapped,{b:body(-82,-12,177,15,-6,15,0,-.14,.94),rt:leg(19,8,4,12,35),r:post}));
const armDef=edit(flat,{b:body(-91,-4,180,6,1,17,-12,-.02,.68)});
const barFinish=pose(body(-89,0,89,7,3,15,0,-.07,.87),arm(31,12,94,99,13,21),arm(15,5,77,77,13,26),
  leg(38,9,6,44,12),leg(45,7,10,67,18));
dual('ArmbarFromThrowTransition',control,flat,[
  [.227,edit(control,{b:body(27,8,53,15,2,-7,0,.02,.64),r:grip,l:wrap}),edit(flat,{r:frame})],
  [.265,edit(barFinish,{b:body(-22,7,83,18,3,13,0,-.04,.81),rt:leg(114,13,24,79)}),edit(flat,{r:reach})],
  [.29,barFinish,edit(armDef,{r:arm(54,-68,4,7,16,22)}),'smooth','lock'],[.178,barFinish,edit(armDef,{r:arm(54,-68,4,7,16,22)})]]);
const topBase=edit(control,{b:body(13,0,0,10),r:post,l:post,rt:wide,lt:wide});
const right=edit(topBase,{b:body(21,7,0,19,25),r:arm(42,-9,29,9,43,23)});
const left=edit(topBase,{b:body(19,-7,0,17,-24),l:arm(43,-6,31,11,49,21)});
put(clips,'SamboTopGnPPunches',topBase,[[.184,edit(topBase,{r:arm(18,37,21,123)})],
  [.152,right,'out','rightHand'],[.054,right],[.166,edit(topBase,{l:arm(28,33,19,111)})],
  [.148,left,'out','leftHand'],[.051,left],[.228,topBase]]);
put(clips,'ScrambleEscape',trapped,[[.221,edit(trapped,{b:body(-82,37,148,17,13,18,0,-.19,.85),r:post})],
  [.239,pose(body(-21,18,91,11,-17,12,0,-.28,.46),arm(-41,-29,13,16),frame,long,leg(113,18,7,126))],
  [.254,pose(body(23,17,41,16,-11,-12,0,-.17,.13),post,frame,leg(43,28,0,105,26),leg(99,16,3,116))],
  [.291,upright]],false,'CombatSamboIdle');
entryNames.add('ScrambleEscape');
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


function mirrorCue(cue,m) {
  return m<0?cue.replace(/^(left|right)/,v=>v==='left'?'right':'left'):cue;
}
export class JiuJitsuSamboGrapplingAnimator {
  static get label(){return 'Jiu-Jitsu/Sambo/Grappling';}
  static get moves(){return Array.from(new Set([...bjjNames,...samboNames]));}
  static get samboMoves(){return samboNames.slice();}
  static get bjjMoves(){return bjjNames.slice();}
  static get submissions(){return Object.keys(pairs);}
  static get pairedMoves(){return [...Object.keys(throws),...Object.keys(pairs)];}

  // Sambo partner tracks are staged from matching model transforms.
  // For the original BJJ submissions, retain UVC's existing root placement.
  // During a pair, advance the pair alone. Replacing either clip cancels it.
  static playPair(a,b,name,{speed=1,blend=.12,onImpact=null,onComplete=null}={}) {
    if(!a || !b || a.bones.Hips===b.bones.Hips) throw Error('Two independent rigs required');
    if([onImpact,onComplete].some(f=>f!==null && typeof f!=='function')) throw TypeError('Invalid callback');
    const id=name==='AnkleLockStraight'?'AnkleLock':name;
    const tracks=pairs[id],receiver=throws[id];
    if(!tracks && !receiver) throw RangeError('Unknown paired move '+id);
    const attack=tracks?tracks[0]:id;
    a.play(attack,{speed,blend,loop:false});
    const sa=a._state;
    if(receiver) {
      b._capture();
      b._state={clip:receiver,speed,loop:false,blend:sa.blend,time:0,done:false};
    } else b.play(tracks[1],{speed,blend,loop:false});
    const sb=b._state;
    if(samboNames.includes(attack)) sb.mirror=sa.mirror;
    const active=()=>a._state===sa && b._state===sb && !sa.done && !sb.done;
    const sample=t=>{
      sa.time=sb.time=t;
      a._apply(sa);b._apply(sb);
    };
    return {
      duration:sa.clip.duration/speed,
      get active(){return active();},
      update(dt) {
        if(!active()) return;
        if(!Number.isFinite(dt)||dt<0) throw RangeError('Expected nonnegative seconds');
        const end=Math.min(sa.clip.duration,sa.time+dt*speed);
        for(const e of sa.clip.events) {
          if(e.time<=sa.time || e.time>end) continue;
          sample(e.time);
          if(onImpact) onImpact(name,a,b,mirrorCue(e.impact,sa.mirror));
          if(!active()) return;
        }
        sample(end);
        if(end>=sa.clip.duration) {
          sa.done=sb.done=true;
          if(onComplete) onComplete(name,a,b);
        }
      }
    };
  }

  constructor(fighterModel,{stance='orthodox',side=stance==='southpaw'?'left':'right',floorY=0,bones={}}={}) {
    const root=fighterModel && (fighterModel.scene || fighterModel);
    if(!['left','right'].includes(side)||!Number.isFinite(floorY)) throw RangeError('Invalid side or mat height');
    this.side=side; this.floorY=floorY;
    this._mirror=side==='right'?1:-1;
    if(!root || !root.isObject3D) throw TypeError('Expected gltf.scene');
    if(!['orthodox','southpaw'].includes(stance)) throw RangeError('Invalid stance');
    this.model=root;
    this.stance=stance;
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
    this._v=new V();
    this._axes=[new V(1,0,0),new V(0,1,0),new V(0,0,1)];
    this._tmp=new Q();
    this._qs=Array.from({length:24},()=>new Q());
    const world=k=>pos(k).sub(pos('Hips')).applyQuaternion(inv).divideScalar(unit);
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
      for(const [k,end] of [['Arm','ForeArm'],['ForeArm','Hand'],['UpLeg','Leg'],['Leg','Foot']]) {
        const direction=world(side+end).sub(world(side+k)).normalize();
        this._data[side+k].align.setFromUnitVectors(direction,new V(0,-1,0));
      }
    }
    this._from=b.Hips.position.clone();
    this._probes=[];
    root.traverse(o=>{if(o.isSkinnedMesh) this._probes.push(floorProbe(o,M));});
    if(!this._probes.length) throw Error('Expected a SkinnedMesh for mat grounding');
    this._inverse=new M();
    this._pose=guard.slice();
    this.play('CombatSamboIdle',{blend:0});
    this.update(0);
  }
  get currentMove(){return this._state.clip.name;}
  get duration(){return this._state.clip.duration/this._state.speed;}
  get impactTimes(){return this._state.clip.events.map(e=>e.time/this._state.speed);}
  reset() {
    for(const k of this._order) {
      const bone=this.bones[k], bind=this.bindPose[k];
      bone.quaternion.copy(bind.quaternion); bone.position.copy(bind.position);
    }
    this.model.updateMatrixWorld(true);
    this._state.done=true;
    this._pose=guard.slice();
    return this;
  }
  // Holds loop by default. One-shots settle into their destination or
  // freeze on the final lock. An interrupted action never fires completion.
  play(name,{speed=1,loop,blend=.16,onImpact=null,onComplete=null}={}) {
    let c=clips[name];
    if(!c) throw RangeError('Unknown grappling move '+name);
    if(!Number.isFinite(speed)||speed<=0 || !Number.isFinite(blend)||blend<0)
      throw RangeError('Invalid speed or blend duration');
    if([onImpact,onComplete].some(f=>f!==null && typeof f!=='function'))
      throw TypeError('Invalid callback');
    if(name==='TapOut') c=tapping(this._pose.slice());
    if(loop===true && !c.cycle) {
      const list=c.list.concat([{p:c.list[0].p,time:c.duration+.34}]);
      c=Object.assign({},c,{list,duration:c.duration+.34});
    }
    this._capture();
    const mirror=name==='TapOut' ? this._state.mirror : entryNames.has(name)?(this.stance==='southpaw'?-1:1):this._mirror;
    this._state={clip:c,speed,mirror,loop:loop===undefined?!!c.cycle:!!loop,
      onImpact,onComplete,time:0,done:false,blend:Math.min(blend,c.events.length?c.events[0].time:c.duration)};
    return this;
  }
  _capture() {
    for(const k of this._order) this._data[k].from.copy(this.bones[k].quaternion);
    this._from.copy(this.bones.Hips.position);
  }
  update(dt) {
    if(!Number.isFinite(dt)||dt<0) throw RangeError('Expected nonnegative seconds');
    const s=this._state,c=s.clip;
    if(s.done) return;
    let t=s.time+dt*s.speed;
    if(!Number.isFinite(t)) throw RangeError('Time overflow');
    if(s.loop && (!c.events.length || !s.onImpact) && t>=c.duration) {
      t%=c.duration; s.blend=0;
    }
    while(true) {
      if(s.onImpact) for(const event of c.events) {
        if(s.time<event.time && t>=event.time) {
          s.time=event.time;
          this._apply(s);
          s.onImpact(c.name,this,mirrorCue(event.impact,s.mirror));
          if(s!==this._state || s.done) return;
        }
      }
      if(!s.loop || t<c.duration) break;
      const remaining=t-c.duration;
      if(remaining===t) throw RangeError('Loop interval exceeds numeric precision');
      t=remaining; s.time=0; s.blend=0;
    }
    s.time=Math.min(t,c.duration);
    this._apply(s);
    if(s.loop || t<c.duration) return;
    s.done=true;
    if(c.destination) this.play(c.destination,{blend:0});
    const next=this._state;
    if(s.onComplete) s.onComplete(c.name,this);
    if(next===this._state && next!==s && t>c.duration) this.update((t-c.duration)/s.speed);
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
  _root(i,p,m) {
    // Yaw about mat normal, roll about horizontal forward, then pitch.
    return this._rot(i,m*p[2],0,m*p[1]).multiply(this._rot(23,0,p[0]));
  }
  _apply(s) {
    const frames=s.clip.list,t=s.time,p=this._pose;
    let i=1;
    while(i<frames.length-1 && t>frames[i].time) i++;
    const a=frames[i-1],b=frames[i],u=clamp((t-a.time)/(b.time-a.time));
    const f=b.ease==='out'?1-(1-u)*(1-u)*(1-u):b.ease==='in'?u*u*u:smooth(u);
    for(let j=0;j<32;j++) p[j]=a.p[j]+(b.p[j]-a.p[j])*f;
    this._mix=s.blend?smooth(Math.min(1,t/s.blend)):1;
    // Stance governs standing entries. Side governs ground asymmetry.
    const entry=['Standing','DoubleLegShoot','SingleLegShoot','SprawlDefense','GuardPull','TechnicalStandUp'].includes(s.clip.name);
    const m=s.mirror;
    const swap=entry && (this.stance==='southpaw') !== (this.side==='left');
    const signFor=v=>swap && v===guard?-m:m;
    const base=this._root(0,a.p,signFor(a.p)).slerp(this._root(1,b.p,signFor(b.p)),f);
    if(swap) {
      const flip=(a.p===guard?1-f:0)+(b.p===guard?f:0);
      for(let j=0;j<6;j++) {
        const d=(p[16+j]-p[10+j])*flip; p[10+j]+=d; p[16+j]-=d;
      }
      for(let j=0;j<5;j++) {
        const d=(p[27+j]-p[22+j])*flip; p[22+j]+=d; p[27+j]-=d;
      }
      p[4]*=1-2*flip;
    }
    const hip=this.bones.Hips;
    hip.position.copy(this.bindPose.Hips.position)
      .addScaledVector(this._offset[0],p[7]*m)
      .addScaledVector(this._offset[2],p[8]);
    if(this._mix<1) hip.position.lerp(this._from,1-this._mix);
    this._set('Hips',null,base);
    let parent='Hips',chest;
    for(let j=1;j<=3;j++) {
      const k=j===1?'Spine':'Spine'+(j-1);
      chest=this._rot(2,m*p[4]*j/3,p[3]*j/3).premultiply(base);
      this._set(k,parent,chest); parent=k;
    }
    this._set('Neck','Spine2',this._rot(3,m*p[6]*.46,p[5]*.48).premultiply(chest));
    this._set('Head','Neck',this._rot(4,m*p[6],p[5]).premultiply(chest));
    for(const side of sides) {
      const sign=side==='Left'?1:-1;
      const r=sign===-m, h=r?10:16, k=r?22:27;
      const shoulder=this._rot(5,-sign*p[h+5],0,sign*p[h+5]*.24).premultiply(chest);
      this._set(side+'Shoulder','Spine2',shoulder);
      const upper=this._rot(6,sign*p[h+1],-p[h]).multiply(this._rot(7,-sign*p[h+2])).premultiply(chest);
      this._set(side+'Arm',side+'Shoulder',upper);
      const fore=this._rot(8,0,-p[h+3]).premultiply(upper);
      this._set(side+'ForeArm',side+'Arm',fore);
      this._set(side+'Hand',side+'ForeArm',this._rot(9,-sign*p[h+4]).premultiply(fore));
      const thigh=this._rot(10,sign*p[k+1],-p[k]).multiply(this._rot(11,sign*p[k+2])).premultiply(base);
      this._set(side+'UpLeg','Hips',thigh);
      const shin=this._rot(12,0,p[k+3]).premultiply(thigh);
      this._set(side+'Leg',side+'UpLeg',shin);
      this._set(side+'Foot',side+'Leg',this._rot(13,0,p[k+4]).premultiply(shin));
    }
    this.model.updateWorldMatrix(true,false);
    this.model.updateMatrixWorld(true);
    let min=Infinity;
    for(const probe of this._probes) min=Math.min(min,probe());
    if(!Number.isFinite(min)) throw Error('Invalid skin matrices');
    // Convert a world vertical translation into the hip parent's local frame.
    const dy=this.floorY-min+this.legLength*(p[9]+.00001);
    const e=this._inverse.copy(hip.parent.matrixWorld).invert().elements;
    hip.position.add(this._v.set(e[4]*dy,e[5]*dy,e[6]*dy));
    hip.updateWorldMatrix(false,true);
  }
}
export default JiuJitsuSamboGrapplingAnimator;

/*
Browser usage with UVC's Three.js import map. Use one animator per rig.

import Animator from './JiuJitsuSamboGrapplingAnimator.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const loader = new GLTFLoader();
loader.load('/models/UVC_BaseFighter.glb', ({scene:fighterModel})=>{
  scene.add(fighterModel);
  const animator = new Animator(fighterModel, {stance:'orthodox'});
  animator.play('HipThrowHaraiGoshi',{
    speed:1,loop:false,
    onImpact(move,rig,cue) { console.log(move,cue); },
    onComplete() { animator.play('ArmbarFromThrowTransition'); }
  });
  let previous;
  function frame(now) {
    animator.update(previous===undefined?0:(now-previous)/1000);
    previous=now;
    renderer.render(scene,camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame); // Or call update(dt) in the existing loop.
}, undefined,console.error);

// For a paired Sambo sequence use two separately loaded skeletal models
// sharing origin, heading and scale, before playing other clips. Staging
// offsets and turn angles are in the skeleton, not on the entity roots.
// In the render loop, call only pair.update(dt) while pair.active is true.
let pair=Animator.playPair(attacker,defender,'ImanariRoll',{
  onComplete() {
    pair=Animator.playPair(attacker,defender,'HeelHook',{
      onImpact(move,a,b,cue){ console.log(move,cue); }
    });
  }
});

// After the rules engine awards a submission, defender.play('TapOut')
// starts three tap cues. Resume individual updates when the pair ends.
// Animator.pairedMoves lists valid paired keys. AnkleLock synchronizes
// AnkleLockStraightAttack and AnkleLockDefend. Attack/defense tracks also
// work alone. Use the same floorY on both rigs. side ('left' or 'right')
// selects the grappling side and defaults to the stance's rear side.
// Sequences are authored animation, not a collision or outcome solver.
// Call reset() on the active module before changing styles on this rig.
*/
/* For the original BJJ submission pairs, retain existing game-controlled spacing. Animator.bjjMoves and Animator.samboMoves provide the two menus. */
