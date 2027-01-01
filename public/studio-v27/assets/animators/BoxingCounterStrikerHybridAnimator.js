/**
 * UVC | BoxingCounterStrikerHybridAnimator.js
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


// Free-leg solver channels. The planted ankle coordinates are retained
// throughout release so a foot can return to the same support point.
function free(s,e,y,r,k,p,w=1) {
  return {[s+'lift']:e,[s+'out']:y,[s+'roll']:r,[s+'knee']:k,[s+'point']:p,[s+'free']:w};
}
const lead=(...args)=>free('a',...args),rear=(...args)=>free('b',...args);
// Distances normalized to leg length. At rest the rear heel is raised.
const guard=pose({
  x:-.018,y:-.126,z:0,hip:-30,chest:-38,bend:8,tilt:0,chin:12,
  look:0,nod:0,spin:0,pelvis:0,bank:0,travel:0,turn:0
},lead(33,9,0,43,9,0),rear(10,21,0,41,24,0),A(48,-5,16,109,4,14),B(37,-4,19,132,2,12),
  L(.21,0,.30,9),R(.21,.039,-.30,43,12));
const keys=Object.keys(guard);
const clips=Object.create(null);
function clip(name,frames,mode='idle') {
  let time=0;
  const events=[];
  const list=frames.map(([dt,p,ease='smooth',strike,part])=>{
    time+=dt;
    if(strike) events.push({time,strike,part:part||(/^(Snap|Stiff|Lead|Liver)/.test(strike)?'aHand':'bHand')});
    return {time,p:pose(guard,p),ease};
  });
  clips[name]={name,list,mode,duration:time,events};
}
{clip('BoxingIdle',[[0,{}],
  [.195,pose({x:.017,y:-.096,z:.028,chest:-42},A(51,-5,15,104,5,15),R(.21,.061,-.30,43,19))],
  [.174,{y:-.144,bend:9,chin:13}],
  [.218,pose({x:-.051,y:-.102,z:-.046,chest:-33,tilt:2},L(.21,.03,.30,9,9),A(44,-5,17,115,4,12))],
  [.205,{}]],'loop');

// Root and ankle targets share the same interpolation, keeping the support
// foot in place during each half of a pendulum step.
function pendulum(name,d) {
  const step=(t,lead,rear,a,b,h)=>pose({travel:t*d,y:h,z:.025*Math.sign(d),bend:9},
    L(.21,a,.30+d*(lead-t),9,180*a),
    R(.21,b,-.30+d*(rear-t),43,275*b));
  const forward=d>0;
  clip(name,[[0,{}],[.081,{y:-.175,z:-.016*Math.sign(d)}],
    [.105,step(.23,forward ? .52:0,forward?0:.52,forward ? .087:0,forward ? .06:.105,-.115)],
    [.083,step(.50,forward?1:0,forward?0:1,forward ? .012:0,forward ? .06:.04,-.137)],
    [.092,step(.79,forward?1:.54,forward ? .54:1,forward?0:.074,forward ? .097:.039,-.109)],
    [.105,{travel:d}]]);
}
pendulum('PendulumStepForward',.43);
pendulum('PendulumStepBack',-.395);
for(const dir of [1,-1]) {
  const suffix=dir>0?'Left':'Right';
  const angle=dir*42;
  clip('Pivot'+suffix,[[0,{}],[.082,{x:.072,z:.097,y:-.157}],
    [.123,pose({x:.114,z:.126,turn:angle*.52,hip:-30+dir*10,chest:-38+dir*15,look:dir*15},
      R(.225,.116,-.23,43+dir*17,24))],
    [.105,pose({turn:angle,x:.063,z:.044,y:-.147},R(.21,.062,-.30,43,17))],
    [.117,{turn:angle}]]);
  const slip=pose({x:dir*.076,y:-.181,tilt:-dir*19,bend:14,
    hip:-30-dir*9,chest:-36-dir*16,look:dir*6,chin:8},
    A(40,-4,19,129,0,13),B(39,-3,18,133,0,14));
  clip('Slip'+suffix,[[0,{}],[.146,slip,'out'],[.064,slip],[.195,{}]]);
  const tight=pose(A(36,0,21,137,2,13),B(36,0,21,137,2,13));
  clip('BobAndWeave'+suffix,[[0,{}],
    [.127,pose(tight,{x:-dir*.082,y:-.218,tilt:dir*13,chest:-31+dir*17,bend:17})],
    [.139,pose(tight,{x:0,y:-.377,bend:24,chin:2,chest:-28,hip:-20})],
    [.159,pose(slip,{x:dir*.121,y:-.24,bend:18})],
    [.104,pose(slip,{y:-.117,bend:10})],[.143,{}]]);
}
const roll=pose({hip:-47,chest:-68,bend:-5,tilt:14,chin:20,z:-.089,y:-.149,look:-5},
  A(12,-1,82,111,17,26),B(44,-9,22,131,2,14));
clip('ShoulderRollPhillyShell',[[0,{}],[.108,pose(A(20,3,68,112),{chest:-49})],
  [.119,roll,'out'],[.108,roll],[.226,{}]]);
const shell=pose({hip:-18,chest:-17,bend:13,chin:17,y:-.164},
  A(46,-6,13,133,2,14),B(45,-6,14,134,2,14));
clip('HighGuardShell',[[0,{}],[.112,shell,'out'],[.136,pose(shell,{tilt:3,chest:-21})],
  [.155,shell],[.188,{}]]);
clip('CatchParry',[[0,{}],
  [.092,pose(B(58,-3,16,103,-29,19),{chest:-24,tilt:-4}),'out'],
  [.074,pose(B(56,-25,31,97,-35,19),{chest:-18,tilt:-7,y:-.151})],
  [.057,pose(B(48,-17,33,107,-18,15),{chest:-25})],[.138,{}]]);

// Every punch supplies a load, extension, explicit contact plateau,
// short accelerating withdrawal, and final return to guard.
const punches=Object.create(null);
function punch(name,load,dt,hit,hold,recoil,recover) {
  const extension=[[dt,hit,'out',name],[hold,hit]];
  punches[name]={extension,recoil,recover};
  clip(name,[[0,{}],...load,...extension,[.083,recoil,'in'],[recover,{}]]);
}
const rearCover=B(39,-7,19,131,1,14), leadCover=A(39,-6,17,131,0,13);
const loadRear=pose({hip:-43,chest:-55,x:-.082,y:-.153,z:-.084},leadCover,B(28,7,23,120));
const rearDrive=pose({hip:24,chest:43,x:.076,z:.123,bend:12,chin:8},
  R(.196,.081,-.225,-21,24),leadCover);
const leadDrive=pose({hip:-42,chest:-56,x:-.039,z:.069,bend:10},
  L(.21,.054,.279,-25,16),rearCover);
const jab=pose({hip:-36,chest:-53,z:.099,bend:10},A(99,-4,28,7,54,26),rearCover);
const cross=pose(rearDrive,B(99,-5,35,8,48,27));
punch('SnapJab',[[.041,{chest:-34,y:-.138}]],.117,jab,.036,
  pose({chest:-47,z:.053},A(72,-4,20,61,25,21)),.115);
punch('StiffJabBody',[[.127,pose({y:-.269,bend:23,hip:-23,chest:-29,chin:2},rearCover)]],
  .161,pose({y:-.296,z:.181,bend:25,hip:-37,chest:-52,chin:0,tilt:-6},
    A(77,-6,27,8,54,24),rearCover,R(.205,.054,-.274,34,17)),.052,
  pose({y:-.238,bend:19,z:.097},A(62,-4,20,65,23,18),rearCover),.185);
punch('PowerCross',[[.112,loadRear]],.168,cross,.054,
  pose(rearDrive,{chest:19,hip:14},B(76,1,24,61,24,18)),.193);
const loadHook=pose({hip:5,chest:12,y:-.163,z:.042,x:.066},A(66,46,66,104),rearCover);
const hook=pose(leadDrive,A(98,29,88,93,9,21),{tilt:4});
punch('LeadHookHead',[[.151,loadHook]],.164,hook,.052,
  pose(leadDrive,A(93,9,83,102,2,13)),.205);
punch('LiverHookBody',[[.137,pose(loadHook,{bend:22,tilt:-12,y:-.253},A(24,33,49,95))],
  [.072,pose(loadHook,{y:-.272,bend:19},A(52,49,57,86))]],.148,
  pose(leadDrive,{bend:21,y:-.265,z:.113,tilt:7},A(57,23,72,92,-14,22)),.059,
  pose(leadDrive,{y:-.204},A(60,5,59,104)),.224);
punch('RearHook',[[.141,pose(loadRear,B(64,51,62,99))]],.179,
  pose(rearDrive,{chest:54,hip:34,tilt:-5},B(98,32,89,91,8,22)),.057,
  pose(rearDrive,B(89,6,86,105)),.226);
for(const lead of [true,false]) {
  const s=lead?'a':'b',d=lead?1:-1;
  const dip=pose(lead?loadHook:loadRear,{y:-.26,bend:21,tilt:-d*14},arm(s,9,12,8,93));
  const thrust=lead?leadDrive:rearDrive;
  punch(lead?'LeadUppercut':'RearUppercut',[[.136,dip],
    [.07,pose(dip,arm(s,39,6,9,72),{y:-.197})]],lead ? .141:.158,
    pose(thrust,{y:-.089,tilt:d*6,bend:-3},arm(s,76,-5,9,87,-28,17)),.051,
    pose(thrust,arm(s,61,0,12,114)),.183);
}
punch('OverhandRight',[[.132,pose(loadRear,{bend:19},B(53,59,57,91))],
  [.113,pose(leadCover,B(128,38,56,48,38,19),{hip:-4,chest:1,tilt:12})]],.157,
  pose(rearDrive,B(103,-8,103,27,8,25),{bend:24,tilt:18,chest:53}),.062,
  pose(rearDrive,B(73,-12,81,58,12,14),{bend:24}),.237);

// Chain the weight transfer into the next strike without pausing at idle.
function combo(name,count) {
  const order=['SnapJab','PowerCross','LeadHookHead','PowerCross'];
  const links=[
    pose({hip:-33,chest:-44,x:-.023,z:.061},A(65,-3,21,79,23,18),B(31,3,23,116)),
    pose(loadHook,{hip:17,chest:27},A(71,44,66,99),B(60,-2,22,83,19,16)),
    pose(loadRear,{x:-.04,z:.047},A(72,4,56,108),B(28,3,25,112))
  ];
  const frames=[[0,{}],[.04,{chest:-33,y:-.132}]];
  for(let i=0;i<count;i++) {
    const p=punches[order[i]];
    frames.push(...p.extension);
    if(i<count-1) frames.push([i===0 ? .096:.122,links[i],'in']);
    else frames.push([.083,p.recoil,'in'],[p.recover,{}]);
  }
  clip(name,frames);
}
combo('Combo12',2);
combo('Combo123',3);
combo('Combo1232',4);

clip('HeadSnapHit',[[0,{}],[.086,pose({nod:-36,look:44,tilt:-12,z:-.129,bend:-8},
  A(23,31,17,101),B(25,9,29,114)),'out'],
  [.105,{nod:-17,look:22,y:-.198,z:-.157}],[.126,{chin:16,bend:17,y:-.178}],[.188,{}]]);
clip('BodyFoldHit',[[0,{}],[.132,pose({bend:41,y:-.251,chin:15,z:-.092},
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
clip('VictoryHandsUp',[[0,{}],[.24,pose({bend:14,chin:12,chest:-16},A(18,26,7,61),B(19,28,8,62))],
  [.34,pose(raised,A(142,62,10,32),B(82,52,9,44)),'out'],[.245,raised],
  [.48,pose(raised,{look:39,tilt:-4})],[.68,pose(raised,{look:-36,tilt:4})],
  [.36,raised],[.55,{}]]);
}const boxingNames=Object.keys(clips);

// Hybrid library. The scoring system decides whether any contact succeeds.
// All poses use the same channel layout as the boxing library.
const hybridNames=[];
const finishes=Object.create(null);
const hybrid=pose(guard,{hip:-19,chest:-24,y:-.158,x:0,bend:11,chin:7},
  A(48,1,22,95,6,14),B(38,-3,19,126,3,11),
  L(.246,0,.226,11),R(.245,.024,-.228,30,8));
function action(name,frames,end='idle',mode='idle') {
  clip(name,frames.map(([dt,p,e,hit,part])=>[dt,pose(hybrid,p),e,hit,part]),mode);
  clips[name].end=end;
  hybridNames.push(name);
}
function contact(dt,p,strike,part,hold=.046) {
  return [[dt,p,'out',strike,part],[hold,p]];
}
const protect=A(40,-6,19,132,3,14), back=B(41,-6,18,131,3,13);
const coverPose=pose(protect,back,{hip:-14,chest:-18,bend:15,y:-.192,chin:10});
const load=pose({x:-.075,z:-.082,chest:-43,hip:-29,y:-.177,bend:13},protect,B(25,4,19,116));
const drive=pose({hip:24,chest:44,bend:12,x:.066,z:.117,y:-.134},protect,R(.214,.079,-.188,-17,23));
const straight=pose(drive,B(99,-5,31,8,51,26));
const retract=pose(drive,{hip:9,chest:21},B(72,0,23,67,23,17));
const dip=pose({y:-.326,bend:26,chin:-7,hip:-13,chest:-17,z:.063},A(27,12,24,72),B(27,13,19,93));

action('HybridMMAIdle',[[0,{}],
  [.23,pose({x:.042,y:-.139,z:.047,chest:-29,bend:13},A(53,-1,26,88,8,16))],
  [.204,{y:-.172,tilt:2}],
  [.261,pose({x:-.041,z:-.036,y:-.143,chest:-19},L(.246,.031,.226,11,9),B(40,-6,19,130))],
  [.23,{}]],'idle','loop');
action('LevelChangeJabFeint',[[0,{}],[.123,dip],
  [.073,pose(dip,{y:-.274},A(49,1,18,71))],
  ...contact(.116,pose({hip:-31,chest:-48,y:-.233,z:.128,bend:16},A(87,-4,31,7,49,26),back),'LevelChangeJab','aHand'),
  [.097,pose({y:-.21,chest:-38},A(61,-2,22,78,13,16),back),'in'],[.164,{}]]);

// Arms and legs trade roles as the feet cross in depth. The logical stance
// changes once, on completion and before the next move can be queued.
function reverseGuard(p) {
  const q=pose(p);
  for(const k of ['hip','chest','tilt','look','spin','bank','x']) q[k]=-p[k];
  for(const k of Object.keys(p)) if(k[0]==='a' && ('b'+k.slice(1)) in p) {
    const other='b'+k.slice(1);
    q[k]=p[other]; q[other]=p[k];
  }
  return q;
}
action('StanceSwitchStep',[[0,{}],[.083,pose(coverPose,{y:-.204,x:.069})],
  [.098,pose(protect,back,{hip:-6,chest:-12,x:.065,y:-.126},
    R(.269,.086,.017,14,21),L(.247,0,.196,11))],
  [.082,pose(protect,back,{hip:7,chest:10,y:-.12,x:-.057},
    R(.249,0,.221,11),L(.26,.077,-.046,23,18))],
  [.127,reverseGuard(hybrid)]]);
action('PullCounterCross',[[0,{}],
  [.139,pose(load,{bend:-19,chin:12,z:-.175,y:-.18,tilt:6},A(44,11,18,87)),'out'],
  [.064,pose(load,{bend:-11,z:-.142})],...contact(.163,straight,'CounterCross','bHand'),
  [.097,retract,'in'],[.186,{}]]);
const hook=pose({hip:-36,chest:-51,tilt:8,z:-.055,x:-.032,turn:9},
  A(98,28,87,95,11,21),back,L(.249,.041,.223,-14,13));
action('CheckHookAngleOut',[[0,{}],
  [.119,pose({hip:4,chest:9,x:.061,y:-.186},A(61,47,61,101),back)],
  ...contact(.142,hook,'CheckHook','aHand'),
  [.102,pose(hook,{turn:25},A(89,11,83,107),R(.292,.112,-.17,42,27)),'in'],
  [.134,pose(coverPose,{turn:48},R(.264,.049,-.247,32,13))],[.125,{turn:48}]]);

// Free leg orientation uses absolute elevation from down. Planted limbs
// remain on the two-link ankle solver until the chamber or level change.
function kick(high) {
  const plant=pose({x:.158,y:-.058,z:.196,hip:high?56:43,chest:18,
    bend:high?-21:-9,tilt:high?-17:-8},L(.224,.051,.229,high?81:59,16),protect);
  const chamber=pose(plant,{hip:16,bend:-4,tilt:-6},rear(high?91:57,43,44,83,43),B(39,38,27,83));
  const hit=pose(plant,rear(high?104:63,-8,79,12,62),B(-23,-47,18,34));
  const fold=pose(chamber,rear(high?72:56,17,41,79,39));
  return [[.1,pose(load,{x:.081,z:.088})],[.157,chamber],
    ...contact(.155,hit,high?'BodyKick':'CalfKick','bFoot'),[.139,fold,'in']];
}
action('CalfKickToCross',[[0,{}],...kick(false),
  [.133,pose(load,{x:.008,z:.032},R(.226,.041,-.184,25,13))],
  ...contact(.157,straight,'PowerCross','bHand'),[.085,retract,'in'],[.185,{}]]);
const clinch=pose({hip:-7,chest:-9,bend:12,tilt:6,chin:7,y:-.164,x:.019},
  A(99,5,57,72,19,23),B(69,26,72,103,14,21),L(.26,0,.163,14),R(.246,.018,-.137,27,7));
action('BodyKickToClinchEntry',[[0,{}],...kick(true),
  [.139,pose({z:.142,y:-.165},L(.242,0,.394,11),R(.211,.072,-.056,21,19),
    A(83,8,19,31,13,19),B(71,14,27,44,3,17))],
  [.211,pose(clinch,{travel:.42}),'smooth','CollarTie','aHand'],
  [.157,pose(clinch,{travel:.42})]],'clinch','hold');
action('InterceptingUppercutCounter',[[0,{}],
  [.114,pose(load,{y:-.26,tilt:14,bend:21},B(12,11,9,87))],
  [.063,pose(load,{y:-.203},B(41,6,7,71))],
  ...contact(.135,pose(drive,{y:-.092,bend:-5,tilt:-6},B(77,-4,8,85,-26,18)),'RearUppercut','bHand'),
  [.099,pose(drive,B(61,1,17,114)),'in'],[.191,{}]]);

// Wrestling and top pressure. Angles use the same fighter frame throughout,
// so hips, shoulders and hands are continuous across the standing boundary.
const clasp=A(48,33,73,95,16,23), wrap=B(48,33,73,95,16,23);
const penetration=pose({pelvis:23,bend:44,hip:-7,chest:-8,chin:-29,z:.176,y:-.34},
  A(37,25,21,35,8,19),B(38,26,19,35,6,18),lead(68,13,1,118,44),rear(-11,17,4,51,42));
const capture=pose({pelvis:32,bend:47,hip:2,chest:5,chin:-33,y:-.51,z:.191},
  clasp,wrap,lead(48,16,2,135,67),rear(9,21,4,93,59));
const top=pose({pelvis:24,bend:42,hip:8,chest:13,chin:-15,tilt:-6,y:-.61,z:.048},
  A(33,37,14,24,4,15),B(47,28,58,77,16,19),lead(34,34,-9,124,72),rear(32,22,4,123,72));
function shoot(name,start,fast) {
  const dist=fast ? .61:.73;
  const land=pose(top,{bend:59,pelvis:38,travel:dist,tilt:7},A(17,35,24,36),B(24,33,29,45));
  action(name,[[0,{}],...start,
    [fast ? .152:.194,pose(penetration,{travel:dist*.35}),'out'],
    [.132,pose(capture,{travel:dist*.57})],
    [.21,land,'in','Takedown','aHand'],[.084,land],[.232,pose(top,{travel:dist})]],'top','hold');
}
shoot('OverhandFakeToDoubleLeg',[[.12,pose(load,B(57,61,62,91))],
  [.118,pose({hip:4,chest:15,tilt:15,bend:16},protect,B(117,29,63,55,27,18))],
  [.119,pose(dip,B(51,21,37,73))]],false);
shoot('ReactiveDoubleLegCounter',[[.116,pose(dip,{x:.127,tilt:-22,bend:31,y:-.365},protect)]],true);
const sprawl=pose({pelvis:76,bend:82,chin:-31,hip:0,chest:0,z:-.122,y:-.817},
  A(14,23,9,57),B(15,24,9,55),lead(-84,25,6,11,49),rear(-81,24,1,14,52));
const headlock=pose({pelvis:52,bend:67,hip:8,chest:11,tilt:13,chin:-18,y:-.69},
  A(7,14,63,86,12,19),B(13,24,72,118,8,22),lead(27,39,6,112,67),rear(-43,27,3,41,55));
action('SprawlToFrontHeadlock',[[0,{}],[.114,dip],
  [.152,pose(sprawl,{pelvis:46,bend:58},lead(-27,27,6,51,53),rear(-39,21,3,33,51))],
  [.16,sprawl,'out','Sprawl','aHand'],[.14,sprawl],
  [.251,headlock,'smooth','Headlock','bForeArm'],[.154,headlock]],'frontHeadlock','hold');
const bottom=pose({pelvis:-76,bend:-65,bank:26,tilt:32,hip:0,chest:6,y:-.898,chin:17},
  A(119,14,28,61),B(125,13,46,66),lead(134,13,18,99,39),rear(122,16,32,93,33));
action('ScrambleReversalToTop',[[0,bottom],
  [.183,pose(bottom,{pelvis:-93,bend:-91,bank:43,tilt:46,x:.131},lead(138,16,2,110,31))],
  [.192,pose({pelvis:-31,bend:-9,bank:58,tilt:58,hip:31,chest:41,y:-.654,x:.218},
    A(-19,-41,7,21),wrap,lead(111,26,4,113,42),rear(88,21,7,64,27))],
  [.222,pose(capture,{bank:17,tilt:27,x:.17,hip:27,chest:31},A(27,31,14,22))],
  [.233,top,'smooth','Reversal','bHand']],'top','hold');
const fist=pose(top,{chest:27,bend:44,tilt:9},B(9,-7,27,11,44,19));
const elbow=pose(top,{chest:-26,bend:81,tilt:-23,pelvis:52},A(8,-6,83,139,6,19),B(23,36,11,17));
action('GroundAndPoundElbowMix',[[0,top],
  [.207,pose(top,{bend:16,chest:-16},B(32,42,28,117))],
  ...contact(.152,fist,'GroundPunch','bHand'),
  [.162,pose(top,{chest:22,bend:34},A(62,56,79,119),B(26,29,14,22))],
  ...contact(.139,elbow,'GroundElbow','aForeArm'),
  [.109,pose(top,{bend:47},A(25,7,63,104)),'in'],[.179,top]],'top','repeat');

const seated=pose({pelvis:-31,bend:-17,hip:0,chest:6,tilt:3,chin:18,y:-.9},
  A(59,7,68,96,17,18),B(99,9,79,102,19,22),lead(125,31,52,86,37),rear(129,32,53,91,38));
const guillotine=pose(headlock,{bend:54,tilt:19,hip:7,chest:21},A(3,-6,62,97),B(21,22,77,131,13,25));
const choke=pose(seated,{bend:-26,chin:21},A(119,8,34,131,12,19),B(110,2,81,124,18,26));
action('GuillotineOrRNCFinish',[[0,headlock],[.231,pose(headlock,{bend:59},wrap)],
  [.264,guillotine,'smooth','GuillotineLock','bForeArm'],[.259,guillotine]],'guillotine','hold');
finishes.guillotine=clips.GuillotineOrRNCFinish;
clip('RearChokeTrack',[[0,seated],[.227,pose(seated,A(94,13,42,111))],
  [.268,choke,'smooth','RearNakedChokeLock','bForeArm'],[.259,choke]],'hold');
finishes.rnc=clips.RearChokeTrack;
finishes.rnc.name='GuillotineOrRNCFinish';finishes.rnc.end='backControl';
delete clips.RearChokeTrack;
action('HighGuardAndSprawlReady',[[0,{}],[.129,coverPose,'out'],
  [.184,pose(coverPose,{y:-.241,bend:21,z:-.086},R(.29,.029,-.326,32,9))],
  [.175,pose(coverPose,{y:-.22,bend:17},A(42,9,15,84))],[.201,{}]]);
action('HeadHit',[[0,{}],[.089,pose({nod:-33,look:39,bend:-7,tilt:-14,z:-.113},A(24,37,15,86)),'out'],
  [.117,{y:-.214,nod:-12,look:22,z:-.107}],[.271,{}]]);
action('BodyHit',[[0,{}],[.126,pose({bend:39,y:-.274,z:-.094},A(14,2,57,107),B(12,4,54,112)),'out'],
  [.129,pose({bend:31,y:-.25},A(19,7,43,104),B(18,1,44,101))],[.299,{}]]);
hybridNames.push('Knockdown','Knockout');
const salute=pose({chest:0,hip:0,bend:-6,chin:-8,y:-.079},A(151,58,7,18),B(163,67,8,11));
action('HybridVictoryRaise',[[0,{}],[.233,pose({chin:18},A(11,26,17,41),B(17,19,17,49))],
  [.346,pose(salute,A(73,49,23,61)),'out'],[.286,salute],[.44,pose(salute,{look:41})],
  [.65,pose(salute,{look:-33})],[.479,{}]]);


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

export class BoxingCounterStrikerHybridAnimator {
  static get hybridMoves(){return hybridNames.slice();}
  static get boxingMoves(){return boxingNames.slice();}
  static get moves() { return Object.keys(clips); }
  constructor(fighterModel,{stance='orthodox',bones={},rootMotion=true,floorY=0,idle='HybridMMAIdle'}={}) {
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
    this._anchor=new V();
    this._delta=new Q();
    if(!clips[idle] || clips[idle].mode!=='loop') throw RangeError('Unknown idle');
    this.idle=idle;
    this.phase='standing';
    this.play(this.idle,{blend:0});
    this.update(0);
  }
  get currentMove() {return this._state.clip.name;}
  get duration() {return this._state.clip.duration/this._state.speed;}
  get impactTimes() {return this._state.clip.events.map(e=>e.time/this._state.speed);}
  get impactTime() {return this.impactTimes[0] || null;}

  // Fire onImpact(moveName, animator, event) for each timed contact. Events
  // include strike, index (1-based), total, limb, bone and time in seconds.
  // Starting another move cancels undelivered events from the current one.
  play(name,{speed=1,onImpact=null,onComplete=null,blend,loop,finish='guillotine'}={}) {
    const c=name==='GuillotineOrRNCFinish'?finishes[finish]:clips[name];
    if(blend===undefined) blend=(c && c.end && c.end!=='idle') ? .164:.09;
    if(!c) throw RangeError('Unknown move or finish for '+name);
    if(!Number.isFinite(speed)||speed<=0||!Number.isFinite(blend)||blend<0)
      throw RangeError('Expected positive speed and nonnegative blend');
    if([onImpact,onComplete].some(fn=>fn!==null&&typeof fn!=='function'))
      throw TypeError('Expected callback functions');
    if(loop && c.mode!=='loop' && c.mode!=='repeat') throw RangeError('Only idles and GroundAndPoundElbowMix loop');
    if(c.mode==='loop') this.idle=name;
    this.phase=c.mode==='loop'?'standing':'active';
    for(const k of this._order) this._data[k].from.copy(this.bones[k].quaternion);
    this._from.copy(this.bones.Hips.position);
    const first=c.events.length?c.events[0].time:c.duration;
    this._state={clip:c,speed,onImpact,onComplete,time:0,done:false,travel:0,turn:0,
      blend:Math.min(blend,first),loop:loop===undefined?c.mode==='loop':!!loop};
    return this;
  }
  // Restore the captured skeleton. Accumulated game-world motion is retained.
  reset() {
    for(const k of this._order) {
      const b=this.bones[k], bind=this.bindPose[k];
      b.position.copy(bind.position);
      b.quaternion.copy(bind.quaternion);
    }
    this.play(this.idle,{blend:0});
    this._state.done=true;
    this.phase='bind';
    this.model.updateMatrixWorld(true);
    return this;
  }

  update(deltaTime) {
    if(!Number.isFinite(deltaTime)||deltaTime<0) throw RangeError('Use nonnegative delta seconds');
    const s=this._state,c=s.clip;
    if(s.done) return;
    let t=s.time+deltaTime*s.speed;
    if(!Number.isFinite(t)) throw RangeError('Time overflow');
    if(s.loop && (!s.onImpact || !c.events.length) && t>=c.duration) {
      t%=c.duration; s.blend=0;
    }
    while(true) {
      if(s.onImpact) for(let i=0;i<c.events.length;i++) {
        const {time,strike,part}=c.events[i];
        if(s.time>=time || t<time) continue;
        s.time=time;
        this._apply(s,time);
        const limb=((part[0]==='a')===(this._mirror===1)?'Left':'Right')+part.slice(1);
        s.onImpact(c.name,this,{strike,index:i+1,total:c.events.length,limb,
          hand:limb.endsWith('Hand')?limb:null,bone:this.bones[limb],time:time/s.speed});
        if(this._state!==s || s.done) return;
      }
      if(!s.loop || t<c.duration) break;
      const next=t-c.duration;
      if(next===t) throw RangeError('Time interval too large');
      t=next; s.time=0; s.blend=0;
    }
    s.time=Math.min(t,c.duration);
    this._apply(s,s.time);
    if(s.loop || t<c.duration) return;
    s.done=true;
    if(c.name==='StanceSwitchStep') {
      this._mirror*=-1;
      this.stance=this._mirror===1?'orthodox':'southpaw';
    }
    if(c.mode==='hold'||c.mode==='repeat') this.phase=c.end||'down';
    else this.play(this.idle,{blend:.119});
    const next=this._state;
    if(s.onComplete) s.onComplete(c.name,this);
    if(this._state===next && next!==s && t>c.duration) this.update((t-c.duration)/s.speed);
  }
  // Parent space is Y-up. Pivot around the lead ankle instead of the
  // model origin. Root motion can be disabled for server-owned transforms.
  _move(s,p) {
    const root=this.model;
    if(!this.rootMotion) {
      // Keep a readable weight shift when the game owns locomotion.
      p.spin+=p.turn-s.clip.list[s.clip.list.length-1].p.turn*smooth(s.time/s.clip.duration);
      return;
    }
    if(p.travel!==s.travel) {
      const d=this._v.copy(this._travel[1]).multiply(root.scale).applyQuaternion(root.quaternion);
      d.y=0;
      root.position.addScaledVector(d,p.travel-s.travel);
      s.travel=p.travel;
    }
    if(p.turn!==s.turn) {
      const pivot=this._mirror===1?this.bones.LeftFoot:this.bones.RightFoot;
      pivot.getWorldPosition(this._anchor);
      if(root.parent) root.parent.worldToLocal(this._anchor);
      this._delta.setFromAxisAngle(this._axes[1],(p.turn-s.turn)*this._mirror*RAD);
      root.position.sub(this._anchor).applyQuaternion(this._delta).add(this._anchor);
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
    this._move(state,p);
    this._mix=state.blend?smooth(Math.min(1,time/state.blend)):1;
    const spin=this._rot(0,m*p.spin);
    const hips=this.bones.Hips.position.copy(this.bindPose.Hips.position);
    hips.addScaledVector(this._offset[0],m*p.x).addScaledVector(this._offset[1],p.y)
      .addScaledVector(this._offset[2],p.z);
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
      const dy=this.floorY-min+.00001*this.legLength;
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

    const foot=this._rot(20,toe,pitch);
    const w=p[s+'free'];
    if(w>0) {
      const swing=this._rot(17,sign*p[s+'out'],-p[s+'lift'])
        .multiply(this._rot(18,-sign*p[s+'roll']));
      thigh.slerp(swing,w);
      shin.copy(thigh).multiply(this._rot(19,0,(1-w)*bend/RAD+w*p[s+'knee']));
      foot.slerp(this._qs[21].copy(shin).multiply(this._rot(22,0,p[s+'point'])),w);
    }
    this._set(side+'UpLeg','Hips',thigh.premultiply(spin));
    this._set(side+'Leg',side+'UpLeg',shin.premultiply(spin));
    this._set(side+'Foot',side+'Leg',foot.premultiply(spin));
  }
}
export default BoxingCounterStrikerHybridAnimator;

/*
UVC integration. This file is self-contained. Never update two animators
on the same rig. Call reset() on the previous style before switching modules.

import Animator from './BoxingCounterStrikerHybridAnimator.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

new GLTFLoader().load('/models/UVC_BaseFighter.glb', ({scene:fighterModel})=>{
  scene.add(fighterModel);
  const animator=new Animator(fighterModel,{stance:'orthodox',floorY:0});
  animator.play('ReactiveDoubleLegCounter',{
    speed:1,loop:false,
    onImpact(move,rig,event) {
      // The pose is sampled at each cue before advancing to the next.
      console.log(move,event.strike,event.limb,event.bone.matrixWorld.clone());
    },
    onComplete() {
      // Example assumes a successful shot. Branch on UVC's result here.
      animator.play('GroundAndPoundElbowMix',{loop:false});
    }
  });
  let previous;
  function frame(ms) {
    animator.update(previous===undefined?0:(ms-previous)/1000);
    previous=ms;
    renderer.render(scene,camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame); // Or use the existing UVC render loop.
},undefined,console.error);

Animator.moves lists supported commands. HybridMMAIdle is the default.
StanceSwitchStep changes animator.stance before onComplete. Interrupting
the step before completion keeps the original stance. Ground and clinch
moves hold the final pose. Inspect animator.phase after completion.
Loop GroundAndPoundElbowMix with loop:true. Each repetition fires one
punch and one elbow event. Start another action to stop the loop.

animator.play('GuillotineOrRNCFinish',{finish:'guillotine'}); // front
animator.play('GuillotineOrRNCFinish',{finish:'rnc'}); // back control

Use rootMotion:false if your game drives travel and pivot yaw. The scene
must be Y-up. floorY is a horizontal world-space mat level. Use standard
attached skinning without active morph displacement. This module poses
one fighter. Opponent motion, contact tests and match decisions belong
to the game controller.
*/
/* BoxingIdle and HybridMMAIdle select the recovery stance. Use the static boxingMoves and hybridMoves lists to populate the UVC menu. Both move sets remain available in either idle. */
