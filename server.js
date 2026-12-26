#!/usr/bin/env node
// United Virtual Combat — full-game launch candidate. Zero required dependencies.
// Persistence: Postgres when DATABASE_URL set + pg installed (optionalDependency),
// else Google Drive snapshot (uvc-state.json) when GOOGLE_DRIVE_* set,
// otherwise atomic JSON file at DB_PATH. See README launch checklist.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {URL}=require('url');
const PORT=process.env.PORT||3000;
const DB_PATH=process.env.DB_PATH||path.join(__dirname,'data','db.json');
const DATABASE_URL=process.env.DATABASE_URL||'';
const SESSION_SECRET=process.env.SESSION_SECRET||'dev-only-change-me';
const DISCORD_INVITE=process.env.DISCORD_INVITE||'https://discord.gg/gUhCv7b8h';
const ADMIN_EMAIL=(process.env.ADMIN_EMAIL||'').toLowerCase();
const ADMIN_DISCORD=(process.env.ADMIN_DISCORD||'spacelyp4k').toLowerCase();
const isAdminUser=u=>!!u&&((ADMIN_EMAIL&&u.email?.toLowerCase()===ADMIN_EMAIL)||(ADMIN_DISCORD&&u.discord?.toLowerCase()===ADMIN_DISCORD));
const BOT_SYNC_SECRET=process.env.BOT_SYNC_SECRET||''; // bot sync API bearer secret, set on host + bot, never chat
const DRIVE_CLIENT_ID=process.env.GOOGLE_DRIVE_CLIENT_ID||'';
const DRIVE_CLIENT_SECRET=process.env.GOOGLE_DRIVE_CLIENT_SECRET||'';
const DRIVE_REFRESH_TOKEN=process.env.GOOGLE_DRIVE_REFRESH_TOKEN||'';
const DRIVE_FILE_NAME=process.env.GOOGLE_DRIVE_FILE_NAME||'uvc-state.json';
const DRIVE_API_BASE=(process.env.GOOGLE_DRIVE_API_BASE||'https://www.googleapis.com').replace(/\/$/,'');
const DRIVE_TOKEN_URL=process.env.GOOGLE_DRIVE_TOKEN_URL||'https://oauth2.googleapis.com/token';
const driveConfigured=()=>!!(DRIVE_CLIENT_ID&&DRIVE_CLIENT_SECRET&&DRIVE_REFRESH_TOKEN);
const TZ='America/Chicago';

/* ---------- domain constants ---------- */
const DIVISIONS=["Men's Flyweight","Men's Lightweight","Men's Heavyweight","Women's Flyweight","Women's Lightweight","Women's Heavyweight"];
/* Jay Dec 26: three human builds for EVERY weight class and gender —
   Slim, Athletic, Chunky. Legacy Lean/Powerful saves normalize in. */
const BUILDS=['Slim','Athletic','Chunky'];
const normalizeBuild=b=>b==='Chunky'||b==='Powerful'?'Chunky':b==='Slim'||b==='Lean'?'Slim':'Athletic';
// realistic frame bounds: height in, weight lb, reach in
const FRAME={"Men's Flyweight":{h:[60,70],w:[115,140],r:[58,72]},"Men's Lightweight":{h:[64,74],w:[140,170],r:[62,78]},"Men's Heavyweight":{h:[68,80],w:[205,285],r:[68,86]},
"Women's Flyweight":{h:[58,68],w:[105,130],r:[56,70]},"Women's Lightweight":{h:[61,71],w:[130,160],r:[60,76]},"Women's Heavyweight":{h:[65,76],w:[175,250],r:[64,82]}};
const ATTRS={Striking:['Punch Technique','Punch Power','Kick Technique','Kick Power','Combinations'],
Grappling:['Takedowns','Takedown Defense','Top Control','Ground Escapes','Submissions','Submission Defense'],
Clinch:['Clinch Control','Clinch Striking','Clinch Escapes'],
'Defense & Movement':['Blocking','Head Movement','Footwork','Counter Timing'],
Conditioning:['Endurance','Energy Efficiency','Recovery','Head Resilience','Body Resilience','Leg Resilience','Explosiveness']};
const ALL_ATTRS=Object.values(ATTRS).flat();
/* ---------- Weight cut / bulk + division change (Jay, Dec 25) ----------
   Weight is a training selection, not a slider: pick Weight Cut or
   Weight Bulk in the training dropdown and a session moves you
   2 lb. The tradeoff is INTENSE and per pound, derived from your
   current weight vs your base weight (creation weight, reset when
   a division change lands): every pound over base is +0.35 to
   strength attributes and -0.30 to cardio attributes; every pound
   under flips it. Caps: strength +/-7, cardio -/+6, so about
   20 lb is the whole swing and yo-yo farming is impossible — the
   modifier is derived from where your weight IS, never banked.
   Division limits are the class ceilings (Men Fly 140 / Light 170 /
   Heavy 285; Women 130 / 160 / 250): fight over your ceiling and
   it is a missed weight, half show money gone. Walking weight can
   cross into the next class range to qualify for a move, but
   divisions only change ONCE per season, after the season wraps
   (request any time during the season; it lands after the Week 6
   Wednesday Grind if your weight is inside the target class, and
   expires if you did not make the weight). No catchweight ever —
   you change divisions between seasons or not at all. */
const WEIGHT_LB_PER_SESSION=2;
const STRENGTH_ATTRS=['Punch Power','Kick Power','Top Control','Clinch Control','Clinch Striking'];
const CARDIO_ATTRS=['Endurance','Energy Efficiency','Footwork','Recovery'];
const WEIGHT_STR_PER_LB=0.35,WEIGHT_CARDIO_PER_LB=0.30;
const WEIGHT_STR_CAP=7,WEIGHT_CARDIO_CAP=6;
const clampW=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
function ensureWeightBase(f){if(f&&f.weight&&!f.baseWeight)f.baseWeight=f.weight;return f;}
function weightDeltaLb(f){ensureWeightBase(f);
 return (f?.weight||0)-(f?.baseWeight||f?.weight||0);}
function weightMods(f){const d=weightDeltaLb(f);
 return{delta:d,
  strength:Math.round(clampW(d*WEIGHT_STR_PER_LB,-WEIGHT_STR_CAP,WEIGHT_STR_CAP)*100)/100,
  cardio:Math.round(clampW(-d*WEIGHT_CARDIO_PER_LB,-WEIGHT_CARDIO_CAP,WEIGHT_CARDIO_CAP)*100)/100};}
function weightModFor(f,attr){const m=weightMods(f);
 if(STRENGTH_ATTRS.includes(attr))return m.strength;
 if(CARDIO_ATTRS.includes(attr))return m.cardio;
 return 0;}
function effectiveAttrs(f){const out={...(f?.attrs||{})};
 for(const a of ALL_ATTRS)out[a]=(out[a]??30)+weightModFor(f,a);
 return out;}
const divisionGender=div=>String(div||'').startsWith("Women's")?"Women's":"Men's";
const divisionClass=div=>String(div||'').replace(/^(Men's|Women's) /,'');
const CLASS_ORDER=['Flyweight','Lightweight','Heavyweight'];
const divisionLimit=div=>FRAME[div]?.w[1]??999;
function divisionForWeight(gender,weight){
 for(const cls of CLASS_ORDER){const div=gender+' '+cls;
  if(weight<=divisionLimit(div))return div;}
 return gender+' Heavyweight';}
function adjacentDivisions(div){const g=divisionGender(div),i=CLASS_ORDER.indexOf(divisionClass(div));
 return[i-1,i+1].filter(j=>j>=0&&j<CLASS_ORDER.length).map(j=>g+' '+CLASS_ORDER[j]);}
function walkingWeightBounds(f){const g=divisionGender(f.division);
 return{min:FRAME[g+' Flyweight'].w[0],max:FRAME[g+' Heavyweight'].w[1]};}
function weightQualifiesFor(f,target){
 return divisionForWeight(divisionGender(f.division),f.weight||0)===target;}
function seasonWrapAt(season){return wednesdayBellAt(season*6)+4*3600e3;}
function requestDivisionChange(f,target,now=Date.now()){
 if(!f||f.retired)return{error:'Fighter not found.'};
 if(!adjacentDivisions(f.division).includes(target))
  return{error:'Division changes move one class up or down, same gender only. '+target+' is not next to '+f.division+'.'};
 const info=leagueScheduleInfo(now);
 if(info.season>=4)return{error:'Season 4 is the Farewell — no next season to change divisions into. Finish the career in '+f.division+'.'};
 if(f.pendingDivisionChange)
  return{error:'You already have a division change queued to '+f.pendingDivisionChange.target+' for after Season '+f.pendingDivisionChange.season+' wraps. One per season.'};
 if(f.divisionChangeSeason===info.season)
  return{error:'One division change per season — yours for Season '+info.season+' is already used. Next chance is Season '+(info.season+1)+'.'};
 f.pendingDivisionChange={target,from:f.division,season:info.season,
  wrapAt:new Date(seasonWrapAt(info.season)).toISOString(),
  requestedAt:new Date(now).toISOString()};
 audit(f.name,'division change requested '+f.division+' -> '+target+' (applies after Season '+info.season+' wraps if weight allows)');
 return{ok:true,pending:f.pendingDivisionChange};}
function maybeApplyDivisionChanges(now=Date.now()){
 let changed=0;
 for(const f of db.fighters||[]){
  const pend=f.pendingDivisionChange;
  if(!pend||Date.parse(pend.wrapAt)>now)continue;
  f.pendingDivisionChange=null;f.divisionChangeSeason=pend.season;changed++;
  if(f.retired)continue;
  if(weightQualifiesFor(f,pend.target)){
   const from=f.division;f.division=pend.target;f.baseWeight=f.weight;
   f.lastDivisionChange={from,to:pend.target,season:pend.season,
    weight:f.weight,at:new Date(now).toISOString()};
   recalcOvr(f);
   wire(`⚖️ DIVISION CHANGE — ${f.name} moves ${from} → ${pend.target} after Season ${pend.season} wraps, on the scale at ${f.weight} lb. One change per season, weight made, no catchweight. New division, new road to the title.`);
   discordEvent('major_fight',f,`⚖️ DIVISION CHANGE — ${f.name} is now ${pend.target} (${f.weight} lb).`,[pend.target]);
   audit('system','division change applied '+f.name+' '+from+' -> '+pend.target+' at '+f.weight+' lb');
  }else{
   wire(`⚖️ DIVISION CHANGE EXPIRED — ${f.name} queued ${pend.from} → ${pend.target} but weighed ${f.weight} lb at the Season ${pend.season} wrap, outside the ${pend.target} limit (${divisionLimit(pend.target)} lb ceiling). The move expires; one change per season, try again next season and make the weight.`);
   audit('system','division change expired '+f.name+' -> '+pend.target+' at '+f.weight+' lb');
  }}
 if(changed){try{ensureRealCallouts();}catch(e){}
  saveDB();}
 return changed;}
function weightHtml(f){
 const m=weightMods(f),limit=divisionLimit(f.division),over=(f.weight||0)>limit;
 const info=leagueScheduleInfo(),pend=f.pendingDivisionChange;
 const targets=adjacentDivisions(f.division);
 const fmt=v=>(v>0?'+':'')+v;
 return `<div class="card" id="weight"><h3>⚖️ Weight — cut, bulk, change divisions</h3>
 <p><b>${f.weight} lb</b> walking weight · base ${f.baseWeight||f.weight} lb · ${esc(f.division)} ceiling <b>${limit} lb</b>${over?' · <b style="color:#ff5a2a">OVER — missed weight if you fight like this (half show money gone)</b>':' · inside the limit ✓'}</p>
 <p class="muted">One session = 2 lb. Over base: +strength, −cardio. Under: flips. Capped.</p>
 <p>Right now: <b>${m.delta===0?'at base weight — no modifier':(m.delta>0?m.delta+' lb over base':Math.abs(m.delta)+' lb under base')+' · strength '+fmt(m.strength)+' · cardio '+fmt(m.cardio)}</b> in every fight, spar and replay tale of the tape.</p>
 ${pend?`<p>⏳ <b>Division change queued:</b> ${esc(pend.from)} → <b>${esc(pend.target)}</b>, lands after Season ${pend.season} wraps (${esc(fmtCT(Date.parse(pend.wrapAt)))}) <b>if your weight is inside the ${esc(pend.target)} limit then</b> — currently ${weightQualifiesFor(f,pend.target)?'✅ on weight at '+f.weight+' lb':'⚠️ '+f.weight+' lb does not qualify yet'}. One change per season; miss the weight at the wrap and it expires.</p>`
 :info.season>=4?'<p class="muted">Season 4 is the Farewell — no division change left. Finish in '+esc(f.division)+'.</p>'
 :f.divisionChangeSeason===info.season?'<p class="muted">One division change per season — Season '+info.season+' is used. Next chance Season '+(info.season+1)+'.</p>'
 :`<form method="post" action="/division-change" class="form"><label>Queue a division change for after Season ${info.season} wraps (one per season, weight must qualify then)<select name="target">${targets.map(t=>`<option value="${esc(t)}">${esc(t)} — ceiling ${divisionLimit(t)} lb${weightQualifiesFor(f,t)?' · ✅ your '+f.weight+' lb qualifies now':''}</option>`).join('')}</select></label><button class="btn small">⚖️ Queue division change</button></form>`}
 </div>`;}
function maybeQueueWeightCardResetAnnouncement(){
 db.settings=db.settings||{};
 if(db.settings.weightCardResetAnnouncedAt)return false;
 db.settings.weightCardResetAnnouncedAt=new Date().toISOString();
 wire('⚖️ @Fighter WEIGHT CUT / BULK LIVE — 2 lb a session. Dashboard training.');
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='weight-cut-bulk-card-resets';}
 audit('system','weight cut/bulk + per-card reset announcement queued @Fighter');saveDB();return true;}

const STYLES={'Hybrid/Counter':{boost:{'Counter Timing':8,Blocking:6,Combinations:5},cap:92},
'Striking':{boost:{'Punch Technique':8,'Punch Power':7,Combinations:7},cap:94},
'Kickboxing':{boost:{'Kick Technique':8,'Kick Power':7,Combinations:6},cap:94},
'Muay Thai':{boost:{'Clinch Striking':8,'Kick Power':7,'Clinch Control':6},cap:94},
'Wrestling':{boost:{Takedowns:9,'Top Control':8,'Takedown Defense':6},cap:94},
'BJJ':{boost:{Submissions:9,'Ground Escapes':7,'Submission Defense':7},cap:94},
'Sambo/Grappling':{boost:{Takedowns:7,Submissions:7,'Top Control':6},cap:93},
'Clinch':{boost:{'Clinch Control':9,'Clinch Striking':7,'Body Resilience':5},cap:93},
'Counter Fighting':{boost:{'Counter Timing':9,'Head Movement':7,Blocking:6},cap:93}};
/* Regional walk-on gatekeepers, one lane per gender/division so a
   lonely Pro ALWAYS has a same-gender, same-weight Regional to
   fight (Jay, Dec 25: Mason Jaxon, Men's Heavyweight, had none —
   every walk-on was a Lightweight). Indices 0-5 are the original
   gatekeepers and never move; new divisions append. Height/weight/
   reach are real frames inside their division, so size in the sim
   is honest — a Heavyweight Regional is a Heavyweight body. */
const WALKONS=[{name:'Hank Keller',style:'BJJ',height:69,weight:155,reach:70},{name:'Rudy Pence',style:'Wrestling',height:70,weight:160,reach:71},{name:'Milo Tran',style:'Striking',height:68,weight:150,reach:68},{name:'Deshawn Cole',style:'Clinch',height:71,weight:165,reach:73},{name:'Ana Ruiz',style:'Kickboxing',height:66,weight:145,reach:66},{name:'Tess Malone',style:'Muay Thai',height:67,weight:150,reach:68},{name:'Nico Reyes',style:'Kickboxing',height:66,weight:132,reach:66},{name:'Marcus Vale',style:'Wrestling',height:74,weight:242,reach:78},{name:'Mia Santos',style:'BJJ',height:63,weight:122,reach:63},{name:'Dana Brooks',style:'Clinch',height:70,weight:205,reach:72},{name:'Leo Park',style:'Wrestling',height:66,weight:138,reach:67}]
 .map(w=>{const attrs=Object.fromEntries(ALL_ATTRS.map(a=>[a,24+Math.floor(Math.random()*12)]));return{...w,build:w.weight>=200?'Chunky':w.weight<=135?'Slim':'Athletic',attrs,ovr:ovrOf(attrs,w.style)};});
const SPONSORS=[{name:'Apex Fuel',tendency:'Striking',boost:'Camp striking + exposure',icon:'🔥',color:'#ff6a00',ticker:'APEX'},
{name:'IronWorks Recovery',tendency:'Conditioning',boost:'Recovery + camp conditioning',icon:'⚙️',color:'#9fb7c9',ticker:'IRON'},
{name:'Mat Kings',tendency:'Grappling',boost:'Grappling camp boost',icon:'👑',color:'#f5c542',ticker:'MATK'},
{name:'Clinch Culture',tendency:'Clinch',boost:'Clinch camp boost',icon:'🤼',color:'#e0455a',ticker:'CLIN'},
{name:'Ghost Step Athletics',tendency:'Defense & Movement',boost:'Defense/movement camp boost',icon:'👻',color:'#7ee0d2',ticker:'GHST'},
{name:'Walkout Kings',tendency:'Media',boost:'Media camp: Fans + Rep heat',icon:'🎤',color:'#c77dff',ticker:'WALK'}];
/* Narrow identity specialties sit beside the 5 attribute groups:
   Counter Fighting (Counter Timing) and Submission (Steve asked
   Dec 25 — "is there no submission training specialty?" There is
   now: Submissions, Submission Defense and Ground Escapes, the BJJ
   core. Grappling still covers the whole grappling group;
   Submission is the specialist lane, same +1 bonus). */
const SUBMISSION_ATTRS=['Submissions','Submission Defense','Ground Escapes'];
const GYM_SPECIALTIES=Object.keys(ATTRS).concat(['Counter Fighting','Submission']);
/* The owner elects the specialty — facilities follow THEIR election,
   never the template shell they happened to claim. */
const GYM_SPECIALTY_FACILITIES={Striking:['Heavy bags','Boxing ring','Film room'],
 Grappling:['Mats','Cage wall','Recovery tubs'],Clinch:['Clinch cage','Heavy bags','Strength corner'],
 'Defense & Movement':['Footwork lab','Film room','Mats'],
 Conditioning:['Strength & conditioning','Recovery tubs','Heavy bags'],
 'Counter Fighting':['Film room','Footwork lab','Reaction wall'],
 Submission:['Mat room','Choke lab','Film room']};
const gymFacilitiesFor=specialty=>[...(GYM_SPECIALTY_FACILITIES[specialty]||['Open mat','Cage','Film room'])];
const gymSpecialtyMatches=(gym,group,attr)=>!!gym&&(gym.specialty===group||(gym.specialty==='Counter Fighting'&&attr==='Counter Timing')||(gym.specialty==='Submission'&&SUBMISSION_ATTRS.includes(attr)));
/* Six template gyms built and on standby for the Christmas winners.
   Each is ONLY a ready shell — no specialty, no direction baked in.
   The keys are the winner's: they elect the gym's specialty/strength
   themselves at handover (Name + Logo + Color + Specialty) and can
   change it later from their dashboard. Nobody is forced into a
   category they did not choose. */
const GYM_TEMPLATES=[1,2,3,4,5,6].map(n=>({key:'template-'+n,
 templateName:'Template Gym '+n+' · Open Shell',specialty:null,logo:'🏟️',
 color:['#c8102e','#1450b4','#ff6a00','#6a1bb0','#0a7a42','#c9a227'][n-1],
 facilities:['Open mat','Cage','Film room'],
 tagline:'Open shell, keys ready. Owner elects the specialty — the direction is yours.'}));
const GYM_LOGOS=['🥊','🤼','🧱','👻','⚙️','🔥','🐺','🦁','🐉','⚡','👑','🏴‍☠️','🦅','🐂','💀'];
const LOOK={skin:['#f2c79b','#e0aa72','#c07f4a','#8a5527','#5d3a1e','#f7d7b5','#3d2415'],hairStyle:['short','fade','buzz','spiky','slick','afro','dreads','cornrows','ponytail','mohawk','braid','bald','curly','mullet','topknot','long','undercut','waves'],
hairColor:['#14141c','#3a2415','#7a4a21','#c9a227','#b03a2e','#2e5fb0','#e8e8e8','#6a1bb0','#0a7a7a','#e85d9e','#ff7a1a','#37d67a','#7dd3fc','#f4f1e6'],kit:['#c8102e','#f5c542','#1450b4','#0a7a42','#6a1bb0','#111318','#e8e8e8','#ff6a00','#0a7a7a','#e85d9e','#0b3d91','#3f6212','#7f1d1d','#164e63','#a21caf','#334155'],
gloves:['#c8102e','#111318','#1450b4','#f5c542','#e8e8e8','#0a7a42','#6a1bb0','#ff6a00','#0a7a7a','#e85d9e','#0b3d91','#3f6212','#7f1d1d','#a21caf','#334155'],tattoo:['none','wings','skull','koi','dragon','tribal','barbed','crown','lightning','octagon','sleeve','wolf','snake','rose','flames','tiger','anchor']};
/* Kit schemes: every kit color is a scheme — base + accent trim,
   side panel and slash drawn in both renderers (card + V8). */
const KIT_SCHEMES={'#c8102e':{name:'Crimson / Gold',accent:'#f5c542'},'#f5c542':{name:'Gold / Black',accent:'#14141c'},
'#1450b4':{name:'Royal / White',accent:'#e8e8f0'},'#0a7a42':{name:'Emerald / Gold',accent:'#f5c542'},
'#6a1bb0':{name:'Violet / Silver',accent:'#cfd2e0'},'#111318':{name:'Blackout / Gold',accent:'#f5c542'},
'#e8e8e8':{name:'White / Crimson',accent:'#c8102e'},'#ff6a00':{name:'Blaze / Black',accent:'#14141c'},
'#0a7a7a':{name:'Teal / Gold',accent:'#f5c542'},'#e85d9e':{name:'Pink / Black',accent:'#14141c'},'#0b3d91':{name:'Navy / Silver',accent:'#cfd2e0'},'#3f6212':{name:'Olive / Gold',accent:'#f5c542'},'#7f1d1d':{name:'Burgundy / Cream',accent:'#f2ead8'},'#164e63':{name:'Petrol / Blaze',accent:'#ff6a00'},'#a21caf':{name:'Magenta / Black',accent:'#14141c'},'#334155':{name:'Slate / Gold',accent:'#f5c542'}};
const LOOK_LABELS={hairStyle:{short:'Textured crop',fade:'Fade',buzz:'Buzz cut',spiky:'Spiky',slick:'Slick back',afro:'Afro',dreads:'Dreads',cornrows:'Cornrows',ponytail:'Ponytail',mohawk:'Mohawk',braid:'Braid',bald:'Bald',curly:'Curly top',mullet:'Mullet',topknot:'Topknot',long:'Long flow',undercut:'Undercut',waves:'Waves'},
tattoo:{none:'None',wings:'Chest wings',skull:'Skull',koi:'Koi',dragon:'Dragon',tribal:'Tribal',barbed:'Barbed wire',crown:'Crown',lightning:'Lightning',octagon:'Octagon crest',sleeve:'Arm sleeve',wolf:'Wolf',snake:'Snake',rose:'Rose',flames:'Flames',tiger:'Tiger',anchor:'Anchor'}};
/* Player-facing color names — hex values stay in storage, players see words + swatches. */
const LOOK_NAMES={skin:{'#f2c79b':'Light','#e0aa72':'Golden tan','#c07f4a':'Bronze','#8a5527':'Brown','#5d3a1e':'Deep brown','#f7d7b5':'Porcelain','#3d2415':'Espresso'},
hairColor:{'#14141c':'Jet black','#3a2415':'Dark brown','#7a4a21':'Chestnut','#c9a227':'Blonde','#b03a2e':'Red','#2e5fb0':'Blue','#e8e8e8':'Silver','#6a1bb0':'Purple','#0a7a7a':'Teal','#e85d9e':'Pink','#ff7a1a':'Orange','#37d67a':'Green','#7dd3fc':'Ice blue','#f4f1e6':'Platinum'},
kit:Object.fromEntries(Object.entries(KIT_SCHEMES).map(([k,v])=>[k,v.name])),
gloves:{'#c8102e':'Red','#111318':'Black','#1450b4':'Blue','#f5c542':'Gold','#e8e8e8':'White','#0a7a42':'Green','#6a1bb0':'Purple','#ff6a00':'Orange','#0a7a7a':'Teal','#e85d9e':'Pink','#0b3d91':'Navy','#3f6212':'Olive','#7f1d1d':'Burgundy','#a21caf':'Magenta','#334155':'Slate'}};
function lookSwatches(name,current){const vals=LOOK[name];return `<div class="swatches" role="radiogroup" aria-label="${name}">${vals.map(v=>`<label class="swatch" title="${LOOK_NAMES[name][v]||v}"><input type="radio" name="${name}" value="${v}" ${v===current?'checked':''}><i style="background:${v}"></i><span>${LOOK_NAMES[name][v]||v}</span></label>`).join('')}</div>`;}

/* ---------- DB abstraction ---------- */
function emptyDB(){return{users:[],fighters:[],gyms:[{id:1,name:'The Local Gym',ownerId:null,specialty:'Hybrid',reputation:2.5,treasury:0,roster:[],local:true,sponsor:null,sponsorFightsLeft:0,facilities:['Heavy bags','Mats']}],
bouts:[],walkonRecords:{},betaTests:[],sparSessions:[],gymTournament:null,applications:[],draftLots:[],callouts:[],wire:[{id:2,text:'United Virtual Combat founding class open: 30 fighters, 5 per division/gender group.',at:new Date().toISOString()}],
audit:[],viewerFxpLedger:[],botKeys:{},discordEvents:[],bracket:null,offers:[],proApplications:[],gymTemplates:[],auction:null,seq:100,settings:{season:1,week:1,invitationalRun:false,sponsorWarsStatus:'standby',sponsorWarsActivatedAt:null,sponsorWarsReason:null,christmasSubstitution:{outName:'Jay Spacely',inName:'David Pearcy',opponentName:'Bobby Bangers',setBy:'Admin/Founder',setAt:'2026-12-24T18:33:00-06:00'}}};}
let db=emptyDB(),pgPool=null,saveTimer=null,dbVersion=0;
const driveSync={configured:driveConfigured(),fileId:null,space:null,lastOk:null,lastAttempt:null,error:null,pending:false,blocked:false};
let driveAccessToken=null,driveTokenExp=0,driveTimer=null,driveUploading=false,driveDirty=false,driveInitPromise=null;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function driveToken(force=false){
  if(!driveConfigured())throw new Error('Google Drive env vars not set');
  if(!force&&driveAccessToken&&Date.now()<driveTokenExp-60000)return driveAccessToken;
  let lastErr;
  for(let attempt=0;attempt<3;attempt++){
    try{
      const r=await fetch(DRIVE_TOKEN_URL,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
        body:new URLSearchParams({client_id:DRIVE_CLIENT_ID,client_secret:DRIVE_CLIENT_SECRET,refresh_token:DRIVE_REFRESH_TOKEN,grant_type:'refresh_token'})});
      const j=await r.json().catch(()=>({}));
      if(!r.ok||!j.access_token)throw new Error('Drive token refresh failed: '+(j.error_description||j.error||r.status));
      driveAccessToken=j.access_token;driveTokenExp=Date.now()+(+j.expires_in||3600)*1000;return driveAccessToken;
    }catch(e){lastErr=e;if(attempt<2)await sleep(500*(2**attempt));}
  }
  throw lastErr;
}
async function driveFetch(path,opts={},retryAuth=true){
  let lastErr;
  for(let attempt=0;attempt<3;attempt++){
    try{
      const tok=await driveToken(attempt>0&&retryAuth);
      const r=await fetch(DRIVE_API_BASE+path,{...opts,headers:{Authorization:`Bearer ${tok}`,...(opts.headers||{})}});
      if(r.status===401&&retryAuth&&attempt===0){driveAccessToken=null;continue;}
      if((r.status===429||r.status>=500)&&attempt<2){await sleep(600*(2**attempt));continue;}
      return r;
    }catch(e){lastErr=e;if(attempt<2)await sleep(600*(2**attempt));}
  }
  throw lastErr||new Error('Drive request failed');
}
async function driveJson(path,opts={}){
  const r=await driveFetch(path,opts);const text=await r.text();
  let j={};try{j=text?JSON.parse(text):{};}catch{}
  if(!r.ok)throw new Error('Drive API '+r.status+': '+(j.error?.message||text.slice(0,160)));
  return j;
}
async function driveFindFile(){
  const q=encodeURIComponent(`name='${DRIVE_FILE_NAME.replace(/'/g,"\\'")}' and trashed=false`);
  // Preferred: hidden appDataFolder (drive.appdata scope). Fallback: drive.file visible files.
  try{
    const j=await driveJson(`/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,name,modifiedTime)&pageSize=10`);
    driveSync.space='appDataFolder';return j.files?.[0]||null;
  }catch(e){
    if(!/403|scope|permission|appData/i.test(e.message))throw e;
    const j=await driveJson(`/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&pageSize=10`);
    driveSync.space='drive';return j.files?.[0]||null;
  }
}
function driveMultipart(metadata,content){
  const boundary='uvc-'+crypto.randomBytes(12).toString('hex');
  const body=`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${boundary}--`;
  return{body,headers:{'Content-Type':`multipart/related; boundary=${boundary}`}};
}
async function driveUploadNow(){
  if(!driveConfigured()||driveSync.blocked)return false;
  if(driveUploading){driveDirty=true;return false;}
  driveUploading=true;driveSync.pending=true;driveSync.lastAttempt=new Date().toISOString();
  const snapshot=JSON.stringify(db),versionAtStart=dbVersion;
  try{
    if(!driveSync.fileId){
      const found=await driveFindFile();
      if(found)driveSync.fileId=found.id;
    }
    let result;
    if(driveSync.fileId){
      const m=driveMultipart({},snapshot);
      result=await driveJson(`/upload/drive/v3/files/${encodeURIComponent(driveSync.fileId)}?uploadType=multipart&fields=id,modifiedTime`,
        {method:'PATCH',headers:m.headers,body:m.body});
    }else{
      const metadata={name:DRIVE_FILE_NAME,mimeType:'application/json'};
      if(driveSync.space==='appDataFolder')metadata.parents=['appDataFolder'];
      const m=driveMultipart(metadata,snapshot);
      try{
        result=await driveJson('/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime',
          {method:'POST',headers:m.headers,body:m.body});
      }catch(e){
        if(metadata.parents&&/403|scope|permission|parent/i.test(e.message)){
          driveSync.space='drive';delete metadata.parents;
          const m2=driveMultipart(metadata,snapshot);
          result=await driveJson('/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime',
            {method:'POST',headers:m2.headers,body:m2.body});
        }else throw e;
      }
      driveSync.fileId=result.id;
    }
    driveSync.lastOk=new Date().toISOString();driveSync.error=null;
    if(dbVersion!==versionAtStart)driveDirty=true;
    return true;
  }catch(e){
    driveSync.error=e.message;console.error('Drive sync failed:',e.message);return false;
  }finally{
    driveUploading=false;driveSync.pending=driveDirty;
    if(driveDirty){driveDirty=false;scheduleDriveUpload(300);}
  }
}
function scheduleDriveUpload(delay=800){
  if(!driveConfigured()||driveSync.blocked)return;
  driveSync.pending=true;clearTimeout(driveTimer);
  driveTimer=setTimeout(()=>{driveUploadNow();},delay);
}
async function flushDrive(timeoutMs=8000){
  if(!driveConfigured())return false;
  clearTimeout(driveTimer);
  return Promise.race([driveUploadNow(),sleep(timeoutMs).then(()=>false)]);
}
async function initDrive(){
  if(!driveConfigured())return false;
  if(driveInitPromise)return driveInitPromise;
  driveInitPromise=(async()=>{
    driveSync.lastAttempt=new Date().toISOString();
    try{
      const found=await driveFindFile();
      if(found){
        driveSync.fileId=found.id;
        const r=await driveFetch(`/drive/v3/files/${encodeURIComponent(found.id)}?alt=media`);
        if(!r.ok)throw new Error('Drive download failed: '+r.status);
        const text=await r.text();
        db={...emptyDB(),...JSON.parse(text)};
        driveSync.lastOk=new Date().toISOString();driveSync.error=null;driveSync.blocked=false;
        console.log('DB: Google Drive',DRIVE_FILE_NAME,'('+(driveSync.space||'drive')+')');
      }else{
        // List succeeded and no file exists: safe to create from local/empty state.
        driveSync.blocked=false;
        console.log('DB: Google Drive configured, creating',DRIVE_FILE_NAME);
        scheduleDriveUpload(100);
      }
      return true;
    }catch(e){
      // Unknown whether a remote state exists: never overwrite it with empty/local.
      driveSync.blocked=true;driveSync.error=e.message;
      console.error('Drive init failed, uploads blocked until a successful read:',e.message);
      return false;
    }finally{driveInitPromise=null;}
  })();
  return driveInitPromise;
}
function loadLocalJSON(){
  fs.mkdirSync(path.dirname(DB_PATH),{recursive:true});
  try{db={...emptyDB(),...JSON.parse(fs.readFileSync(DB_PATH,'utf8'))};}catch{}
}
async function initDB(){
  if(DATABASE_URL){
    try{const {Pool}=require('pg');pgPool=new Pool({connectionString:DATABASE_URL,ssl:process.env.PGSSLMODE==='disable'?false:{rejectUnauthorized:false}});
      await pgPool.query('CREATE TABLE IF NOT EXISTS uvc_state(id INT PRIMARY KEY,data JSONB NOT NULL)');
      await pgPool.query('CREATE TABLE IF NOT EXISTS uvc_backups(id SERIAL PRIMARY KEY,created_at TIMESTAMPTZ DEFAULT now(),data JSONB NOT NULL)');
      const r=await pgPool.query('SELECT data FROM uvc_state WHERE id=1');
      if(r.rows[0])db={...emptyDB(),...r.rows[0].data};else await pgPool.query('INSERT INTO uvc_state(id,data) VALUES(1,$1)',[JSON.stringify(db)]);
      console.log('DB: Postgres via DATABASE_URL');return;
    }catch(e){console.error('Postgres unavailable, falling back:',e.message);pgPool=null;}
  }
  loadLocalJSON();
  if(driveConfigured()){
    const ok=await initDrive();
    if(!ok)console.log('DB: local JSON cache at',DB_PATH,'(Drive blocked, see driveSync in /health)');
    return;
  }
  console.log('DB: JSON file at',DB_PATH);
}
/* One set of keys per fighter (Jay Dec 25): once keys transfer the
   fighter is Gym Owner, never also Gym Owner Eligible. A wheel Early
   Gym Adoption held by a Christmas Card winner (Steve Schaefer) is a
   duplicate set of keys — consumed by the card gym, no second gym and
   no leftover eligibility. Idempotent; runs on every boot so live
   owners granted Eligible before their handover get cleaned up. */
function consumeDuplicateGymKeys(f){
 if(!f)return f;
 const owner=(db.gyms||[]).some(g=>!g.local&&g.ownerFighterId===f.id);
 if(owner||f.giftedGymClaimed){
  if(f.earlyGymAdoption){f.earlyGymAdoption=false;f.earlyGymAdoptionConsumed=true;f.duplicateKeysRedactedAt=f.duplicateKeysRedactedAt||new Date().toISOString();}
  f.gymEligible=false;
 }else if(f.giftedGym&&f.earlyGymAdoption){
  /* Card gym is the one set of keys; wheel adoption is the duplicate.
     Eligible stays until those keys actually hand over. */
  f.earlyGymAdoption=false;f.earlyGymAdoptionConsumed=true;f.duplicateKeysRedactedAt=f.duplicateKeysRedactedAt||new Date().toISOString();
 }
 return f;}

/* ---------- Amateur vs Pro records (Jay, Dec 25) ----------
   Amateur record = Regional fights only (walk-ons + Saturday Regional
   prelims), Christmas Card excluded. Pro record = Christmas Card,
   Saturday Pro main card, midweek callout smoke between Pros, and
   other paid Pro bouts (invitational, gym tournament). FXP, Rep,
   Fans, Elo and purse are untouched by the split — only the record
   is separated. No fighter is labeled Champion: belts stay vacant
   until a title fight is actually won. */
function boutRecordClass(kind,opts={}){
 if(opts.recordClass==='amateur'||opts.recordClass==='pro')return opts.recordClass;
 if(opts.level==='regional'||kind==='regional')return 'amateur';
 return 'pro';}
function classifyStoredBout(b){
 if(b.recordClass==='amateur'||b.recordClass==='pro')return b.recordClass;
 if(b.kind==='regional'||b.level==='regional')return 'amateur';
 /* Legacy Saturday Regional prelims were stored kind 'saturday' with
    $0 purse (Pro main pays show money) — those are Amateur. */
 if(b.kind==='saturday'&&!(b.purse>0))return 'amateur';
 return 'pro';}
const recStr=(w,l,d)=>`${w||0}-${l||0}-${d||0}`;
const proRecordOf=f=>recStr(f?.proWins,f?.proLosses,f?.proDraws);
const amateurRecordOf=f=>recStr(f?.amateurWins,f?.amateurLosses,f?.amateurDraws);
const regionalRecordOf=amateurRecordOf; /* Regional = the Amateur line */
const splitRecordText=f=>`Pro ${proRecordOf(f)} · Regional ${regionalRecordOf(f)}`;
/* Walk-on Regional records (Jay, Dec 25): the gatekeepers carry a real
   Regional W-L-D too. Persistent in db.walkonRecords, credited on
   every Regional bout they fight — a newcomer's daily walk-on bout
   and the walk-on-vs-walk-on Regional undercard alike. One-time
   backfill derives their record from stored Regional bouts already
   on the books; after that it only moves when they fight. */
const isWalkonName=n=>WALKONS.some(w=>w.name===n);
function walkonRecord(name){db.walkonRecords=db.walkonRecords||{};
 const r=db.walkonRecords[name]||(db.walkonRecords[name]={wins:0,losses:0,draws:0});
 r.wins=r.wins||0;r.losses=r.losses||0;r.draws=r.draws||0;return r;}
const walkonRecordText=name=>{const r=(db.walkonRecords||{})[name];
 return recStr(r?.wins,r?.losses,r?.draws);};
function creditWalkonRecord(name,result){ /* result from the walk-on's side */
 if(!isWalkonName(name))return null;
 const r=walkonRecord(name);
 if(result==='W')r.wins++;else if(result==='L')r.losses++;else r.draws++;
 r.lastBoutAt=new Date().toISOString();return r;}
function backfillWalkonRecords(){
 db.settings=db.settings||{};
 if(db.settings.walkonRecordsBackfilledAt)return;
 db.walkonRecords=db.walkonRecords||{};
 for(const b of db.bouts||[]){
  if(!isWalkonName(b.opponentName))continue;
  if(classifyStoredBout(b)!=='amateur')continue;
  /* Stored result is the signed fighter's side — flip it. */
  creditWalkonRecord(b.opponentName,b.result==='W'?'L':b.result==='L'?'W':'D');}
 db.settings.walkonRecordsBackfilledAt=new Date().toISOString();}
/* Card corner line: BOTH records, always split — Pro never mixes
   Regional on a card again (Jay, Dec 25). Walk-on corners show
   their tracked Regional record. */
function cardCornerMeta(bt,side){
 const f=db.fighters.find(x=>x.id===bt[side+'Id']);
 if(bt.walkonUndercard)return 'Regional walk-on · Regional '+walkonRecordText(bt[side+'Name']);
 if(bt.proWalkon&&bt[side+'Walkon']!=null)return 'Regional walk-on · Regional '+walkonRecordText(bt[side+'Name']);
 if(f)return (f.division||bt.division||'')+' · '+fighterCardStatus(f)+' · '+splitRecordText(f);
 return bt.division||'';}
function maybeQueueSplitRecordsAnnouncement(){
 if(db.settings.splitRecordsCardsAnnouncedAt)return false;
 db.settings.splitRecordsCardsAnnouncedAt=new Date().toISOString();
 wire('🥊 @Fighter RECORDS SPLIT — Pro / Regional, both corners, every card.');
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='split-records-cards-walkons';}
 audit('system','split records cards/walkons announcement queued @Fighter');saveDB();return true;}
function migrateRecords(){
 for(const b of db.bouts||[]){b.recordClass=classifyStoredBout(b);
  b.level=b.recordClass==='amateur'?'regional':'pro';}
 for(const f of db.fighters||[]){
  let aw=0,al=0,ad=0,pw=0,pl=0,pd=0;
  for(const b of db.bouts||[]){if(b.fighterId!==f.id)continue;
   if(b.recordClass==='amateur'){if(b.result==='W')aw++;else if(b.result==='L')al++;else if(b.result==='D')ad++;}
   else{if(b.result==='W')pw++;else if(b.result==='L')pl++;else if(b.result==='D')pd++;}}
  /* Any pre-history remainder not in stored bouts lands on the
     Amateur (Regional road) side, so the Pro record only ever
     counts verified Pro bouts. Totals then equal Amateur + Pro. */
  aw+=Math.max(0,(f.wins||0)-aw-pw);
  al+=Math.max(0,(f.losses||0)-al-pl);
  ad+=Math.max(0,(f.draws||0)-ad-pd);
  f.amateurWins=aw;f.amateurLosses=al;f.amateurDraws=ad;
  f.proWins=pw;f.proLosses=pl;f.proDraws=pd;
  f.wins=aw+pw;f.losses=al+pl;f.draws=ad+pd;
  delete f.champion;delete f.isChampion; /* no Championship label on Pros */
 }
}
function migrateDB(){const e=emptyDB();for(const k of Object.keys(e))if(db[k]===undefined)db[k]=e[k];
 db.botKeys=db.botKeys||{};db.viewerFxpLedger=db.viewerFxpLedger||[];db.betaTests=db.betaTests||[];db.sparSessions=db.sparSessions||[];db.gymTournament=db.gymTournament||null;db.gyms.forEach(g=>ensureGymSeason(g));db.callouts=db.callouts||[];db.discordEvents=db.discordEvents||[];db.bracket=db.bracket||null;db.offers=db.offers||[];db.proApplications=db.proApplications||[];db.gymTemplates=db.gymTemplates||[];db.auction=db.auction||null;db.settings={...e.settings,...(db.settings||{})};ensureGymTemplates();db.gyms.forEach(g=>ensureGymUpgrades(g));db.fighters.forEach(f=>{consumeDuplicateGymKeys(f);delete f.recoverDay;if(f.campFocus==='Recovery')f.campFocus='Conditioning';ensureFighterEconomy(f);ensureWeightBase(f);recalcOvr(f);});db.walkonRecords=db.walkonRecords||{};[db.card,db.wednesdayCard,db.midweekCard].forEach((c,i)=>{if(c&&(c.bouts||[]).length)ensureCardInstance(c,['saturday','wednesday','callout'][i]);});migrateRecords();backfillWalkonRecords();ensureJayIndependentPro();
 /* Roster arrays hold ACTIVE fighters only (retired signed spot is
    open; a retired owner keeps their gym). Max 2 counts actives. */
 for(const g of db.gyms)g.roster=(g.roster||[]).filter(id=>{const f=db.fighters.find(x=>x.id===id);
  return f&&(!f.retired||g.ownerFighterId===f.id)&&f.gymId===g.id;});db.gyms.forEach(g=>{if(!g.local)recomputeGymRep(g);});db.schemaVersion=2;return db;}
function saveDB(){
  dbVersion++;
  if(pgPool){clearTimeout(saveTimer);saveTimer=setTimeout(()=>pgPool.query('UPDATE uvc_state SET data=$1 WHERE id=1',[JSON.stringify(db)]).catch(e=>console.error('pg save',e.message)),150);return;}
  fs.mkdirSync(path.dirname(DB_PATH),{recursive:true});
  const t=DB_PATH+'.tmp';fs.writeFileSync(t,JSON.stringify(db,null,2));fs.renameSync(t,DB_PATH);
  if(driveConfigured()){
    if(driveSync.blocked){initDrive().then(ok=>{if(ok)scheduleDriveUpload(200);});}
    else scheduleDriveUpload(800);
  }
}
async function saveCritical(){saveDB();await flushDrive(8000);}
function mergeDiscordUser(me){
 const uname=String(me.username||'').toLowerCase();
 let u=db.users.find(x=>me.id&&x.discordId===me.id)
   ||db.users.find(x=>(x.discord||'').toLowerCase()===uname);
 if(!u){u={id:nid(),name:me.global_name||me.username,email:`discord-${me.id}@uvc.local`,discord:me.username,createdAt:new Date().toISOString()};db.users.push(u);}
 u.discord=me.username;u.discordId=me.id;
 if(me.global_name)u.name=me.global_name;
 u.avatar=me.avatar?`https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=128`:null;
 u.discordLinked=true;u.discordLinkedAt=new Date().toISOString();
 u.isAdmin=isAdminUser(u);
 return u;
}
function syncPanel(user,f){
 const roles=f?rolesFor(f,user):['Fighter (pending creation)'];
 return `<div class="card"><h2>🔗 Discord sync</h2>
 ${user.avatar?`<img src="${esc(user.avatar)}" alt="Discord avatar" width="64" height="64" style="border-radius:50%">`:''}
 <p>Discord: <b>@${esc(user.discord||'not set')}</b> · ${user.discordLinked||user.discordId?'<span class="gold-text">Linked ✓</span>':'Username on file — sign in with Discord to fully link'}</p>
 <p class="muted">Site profile: ${esc(user.name)} · ${f?esc(f.name)+' · '+esc(f.division):'No fighter yet'}${f?.founding?' · Founding Class':''}</p>
 <p>Showdown pool: <b>${f?'In pool ✓':'Enters pool when fighter is created'}</b> · FXP <b>${f?.fxp||0}</b></p>
 <div class="chips">${roles.map(r=>chip(esc(r))).join('')}</div>
 <p class="muted">One Discord, one fighter. Roles earned in game mirror to Discord.</p></div>`;
}
const dbKind=()=>pgPool?'postgres':driveConfigured()?'drive':'json';
const nid=()=>db.seq++;
/* Discord display name = fighter name + OVR, VGSL-style: "Jay Spacely 33".
   Discord nicknames cap at 32 chars, so the name truncates, OVR never does. */
function nicknameFor(f){const suffix=' '+ovrOf(effectiveAttrs(f),f.style);
 /* Jay Dec 25: signed fighters + owners wear the gym logo as an icon
    next to their nickname, VGSL-style. Discord nicknames only render
    unicode emoji, so the prefix is the gym logo emoji; the uploaded
    image logo rides the gym role icon + custom gym emoji + site. */
 let prefix='';try{const g=!f.retired&&gymMembershipFor(f);if(g)prefix=String(g.logo||'🏟️').trim()+' ';}catch(e){}
 return (prefix+String(f.name||'Fighter').slice(0,Math.max(1,32-prefix.length-suffix.length)).trimEnd()+suffix).slice(0,32);}
/* ---------- Discord gym roles + Pro role cleanup (Jay, Dec 25) ----------
   Every claimed gym gets its own Discord role: "<logo> <Gym Name>" in
   the gym color, logo as the role icon (bot syncs/creates it; Discord
   role icons need the server ROLE_ICONS feature, otherwise the logo
   still leads the role name). Owner + signed fighters wear their gym
   role; leaving/transferring removes every other gym role. Turning
   Pro strips Regional Fighter + Local Gym Independent for good —
   Christmas Card pros and Jay (independent Pro, no gym yet) included.
   Jay wears Pro Fighter and NO gym role until he owns/signs. */
const gymRoleName=g=>g&&!g.local?`${String(g.logo||'🏟️').trim()||'🏟️'} ${String(g.name||'Gym').trim()}`.slice(0,100):null;
const claimedGyms=()=>(db.gyms||[]).filter(g=>!g.local&&g.ownerFighterId);
function gymMembershipFor(f){
 if(!f)return null;
 /* Retirement ends a signed roster spot (gym role comes off), but gym
    ownership survives retirement/remake, so a retired owner keeps
    Gym Owner / Head Coach / gym role until they delegate. */
 return claimedGyms().find(g=>g.ownerFighterId===f.id
  ||(!f.retired&&f.gymId===g.id&&f.contract&&f.contract.gymId===g.id
   &&!['expired','completed','owner'].includes(f.contract.status)
   &&(f.contract.fightsLeft??f.contract.fights??1)>0))||null;}
const gymRoleDefs=()=>claimedGyms().map(g=>{const owner=db.fighters.find(f=>f.id===g.ownerFighterId);
 const ou=owner&&db.users.find(u=>u.id===owner.userId);
 /* Gym-name role distribution (Jay, Dec 25): the role is created on
    gym approval / keys handover, backdated for gyms that already
    exist, and worn by exactly the owner + signed fighter (max 2).
    The bot refreshes whenever this definition or its member list
    changes, so a new approval or new signing lands next cycle. */
 const members=db.fighters.filter(f=>gymMembershipFor(f)?.id===g.id)
  .map(f=>{const u=db.users.find(x=>x.id===f.userId);
   return{fighterId:f.id,fighter:f.name,discord:u?.discord||null,
    kind:f.id===g.ownerFighterId?'owner':'signed'};});
 return{gymId:g.id,name:g.name,logo:g.logo||'🏟️',logoUrl:g.logoUrl||null,
  logoEmojiId:g.logoEmojiId||null,logoEmojiName:g.logoEmojiName||null,logoUpdatedAt:g.logoUpdatedAt||null,
  color:g.color||'#f5c542',role:gymRoleName(g),ownerFighterId:g.ownerFighterId,ownerDiscord:ou?.discord||null,
  approvedAt:g.approvedAt||g.keysHandedOverAt||null,keysHandedOverAt:g.keysHandedOverAt||null,
  roleBackdatedAt:g.discordRoleBackdatedAt||null,members};});
const PHASE_ROLES=['The Climb','The Peak','The Craft','The Farewell'];
function removeRolesFor(f){
 if(!f)return[];
 const out=[];
 const isOwner=(db.gyms||[]).some(g=>!g.local&&g.ownerFighterId===f.id);
 if(f.retired){
  /* Retired = legacy only: active competitive roles come off. Owner
     roles stay only for a retired gym owner (ownership survives). */
  out.push('Pro Fighter','Regional Fighter','Local Gym Independent',
   'Invitational Semifinalist','Gym Owner Eligible',f.division,...PHASE_ROLES);
  if(!isOwner)out.push('Gym Owner','Head Coach');
 }else{
  out.push('Retired / Legacy');
  if(f.pro)out.push('Regional Fighter','Local Gym Independent');
  else out.push('Pro Fighter');
  for(const ph of PHASE_ROLES)if(ph!==phaseOf(f))out.push(ph);
  if(!isOwner)out.push('Gym Owner','Head Coach');
 }
 const mine=gymMembershipFor(f);
 for(const g of claimedGyms())if(!mine||g.id!==mine.id)out.push(gymRoleName(g));
 if(isOwner)out.push('Gym Owner Eligible');
 return [...new Set(out.filter(Boolean))];}
/* Fighter-log counts (Jay, Dec 25: 13 -> 12 check). /version fighters
   has always meant ACTIVE (non-retired), so a retirement drops it by
   one while the fighter log still holds the retired fighter. Expose
   total/active/retired + accounts with no active fighter everywhere
   the count is reported, so a drop is diagnosable at a glance:
   total steady + retired up = retirement; total down = data loss. */
function fighterCounts(){
 const fighters=db.fighters||[],users=db.users||[];
 const active=fighters.filter(f=>!f.retired),retired=fighters.filter(f=>f.retired);
 const activeUserIds=new Set(active.map(f=>f.userId));
 const byDiscord={};
 for(const f of active){const u=users.find(x=>x.id===f.userId);
  const d=(u?.discord||'').toLowerCase();if(d)byDiscord[d]=(byDiscord[d]||0)+1;}
 return{users:users.length,fighters:active.length,fightersActive:active.length,
  fightersTotal:fighters.length,fightersRetired:retired.length,
  retiredFighters:retired.map(f=>f.name),
  usersWithoutActiveFighter:users.filter(u=>!activeUserIds.has(u.id)).length,
  duplicateActiveDiscord:Object.keys(byDiscord).filter(d=>byDiscord[d]>1)};}
/* One canonical role row per Discord account. A retired fighter and
   their next-generation remake share one Discord; sending both rows
   made the bot grant/strip against itself. Active fighter wins;
   retired row only when the account has no active fighter. */
function botRoleRows(){
 const byUser=new Map();
 for(const f of db.fighters||[]){
  const prev=byUser.get(f.userId);
  if(!prev||(prev.retired&&!f.retired)
   ||(!!prev.retired===!!f.retired&&String(f.retiredAt||'')>String(prev.retiredAt||'')))
   byUser.set(f.userId,f);}
 return [...byUser.values()].map(f=>{const u=db.users.find(x=>x.id===f.userId);
  const gym=gymMembershipFor(f);
  return{discord:u?.discord||null,fighter:f.name,fighterId:f.id,ovr:f.ovr,
   nickname:nicknameFor(f),status:f.retired?'retired':'active',pro:!!f.pro,
   retiredAt:f.retiredAt||null,
   retiredFighters:(db.fighters||[]).filter(x=>x.userId===f.userId&&x.retired&&x.id!==f.id).map(x=>x.name),
   gym:gym?{gymId:gym.id,name:gym.name,logo:gym.logo||'🏟️',logoUrl:gym.logoUrl||null,color:gym.color||'#f5c542',role:gymRoleName(gym)}:null,
   roles:rolesFor(f,u),removeRoles:removeRolesFor(f)};}).filter(r=>r.discord);}
function discordEvent(type,f,text,extraRoles=[],extra={}){
 const u=db.users.find(x=>x.id===f.userId);
 const roles=(type==='fight_result'||type==='ovr_raise')?[]:[...new Set([...(u?rolesFor(f,u):[]),...extraRoles])];
 db.discordEvents=db.discordEvents||[];
 db.discordEvents.push({id:nid(),type,discord:u?.discord||null,fighter:f.name,division:f.division,
  style:f.style,roles,removeRoles:removeRolesFor(f),text,at:new Date().toISOString(),delivered:false,...extra});
 if(db.discordEvents.length>300)db.discordEvents=db.discordEvents.slice(-300);
}
function audit(actor,action){db.audit.push({id:nid(),actor,action,at:new Date().toISOString()});}
let cardSpoilerCtx=null; /* Watch Live / spoiler shield (Jay, Dec 26): while a card bout runs, every result-bearing wire post is HELD, never published. League Wire + Discord get one spoiler-safe post per fight: matchup + Watch buttons link, no winner/method/round/scorecards. Held detail stays on the bout (spoilerHeld) for the archive/reveal, not the wire. */
function wire(text){if(cardSpoilerCtx){cardSpoilerCtx.held.push(text);return{id:0,text,at:new Date().toISOString(),held:true};}
 const w={id:nid(),text,at:new Date().toISOString()};db.wire.unshift(w);db.wire=db.wire.slice(0,50);db.discordEvents=db.discordEvents||[];db.discordEvents.push({id:nid(),type:'league_wire',discord:null,fighter:'UVC',roles:[],text,at:new Date().toISOString(),delivered:false});try{logCalloutFromWire(w);}catch(e){}return w;}
/* ---------- Callout log: every callout, press/Reps-stake, accept/decline ----------
   db.callouts is the permanent log (wire only keeps 50). Entries are created
   directly by the callout/press/respond routes AND parsed out of any League
   Wire text as it posts, so nothing on the wire is missing from /callouts.
   Old wire entries are backfilled on view. Dedupe by wireId, then signature. */
function fighterByName(name){if(!name)return null;const n=String(name).trim().toLowerCase();
 return db.fighters.filter(f=>f.name.toLowerCase()===n).sort((a,b)=>(a.retired?1:0)-(b.retired?1:0))[0]||null;}
function parseCalloutWire(text){
 const t=String(text||'').trim();let m;
 if(m=t.match(/CALLOUT\s*[—-]\s*(.+?)\s+called out\s+(.+?)(?::\s*"([\s\S]*)"\s*$|!.*$|\.\s.*$|$)/))
   return{kind:'callout',fromName:m[1].trim(),
    toName:m[2].replace(/\s+for Season \d+ Week \d+$/,'').trim(),
    message:(m[3]||'').trim(),status:'open'};
 if(m=t.match(/RIVALRY ACCEPTED\s*[—-]\s*(.+?)\s+accepted\s+(.+?)'s callout/))
   return{kind:'accepted',fromName:m[1].trim(),toName:m[2].trim(),message:'Accepted the callout — rivalry is on.',status:'accepted'};
 if(m=t.match(/(?:^|\s)(.+?)\s+declined\s+(.+?)'s callout/))
   return{kind:'declined',fromName:m[1].replace(/^[^A-Za-z0-9"']+/,'').trim(),toName:m[2].trim(),message:'Declined the callout. -2 Rep.',status:'declined'};
 if(m=t.match(/PRESS CONFERENCE\s*[—-]\s*(.+?)\s+(torched|talked at)\s+(.+?):\s*"([\s\S]*?)"\s*([\s\S]*)$/)){
   const stake=(t.match(/([+-]?\d+)\s*Rep/)||[])[1];
   return{kind:'press',fromName:m[1].trim(),toName:m[3].trim(),message:m[4].trim(),
     status:m[2]==='torched'?'won the room':'lost the room',stake:stake?Math.abs(+stake):null,detail:(m[5]||'').trim()};}
 if(m=t.match(/(.+?)\s+called out\s+(.+?)(?::\s*"([\s\S]*)"\s*$|!.*$|\.\s.*$|$)/))
   return{kind:'callout',fromName:m[1].replace(/^[^A-Za-z0-9"']+/,'').trim(),toName:m[2].trim(),message:(m[3]||'').trim(),status:'open'};
 if(/REP STAKE/i.test(t)&&/stak/i.test(t))
   return{kind:'press',fromName:'',toName:'',message:t,status:'rep stake',stake:+(t.match(/stak\w*\s*(\d+)\s*Rep/i)||[])[1]||null};
 return null;}
function calloutSig(c){return [c.kind||'callout',(c.fromName||'').toLowerCase(),(c.toName||'').toLowerCase(),(c.message||'').trim().toLowerCase()].join('|');}
function logCallout(entry){
 db.callouts=db.callouts||[];
 const from=entry.fromId?db.fighters.find(f=>f.id===entry.fromId):fighterByName(entry.fromName);
 const to=entry.toId?db.fighters.find(f=>f.id===entry.toId):fighterByName(entry.toName);
 const e={kind:'callout',status:'open',message:'',at:new Date().toISOString(),...entry,
   fromId:from?from.id:(entry.fromId||null),toId:to?to.id:(entry.toId||null),
   fromName:entry.fromName||from?.name||'Fighter',toName:entry.toName||to?.name||'Fighter'};
 if(e.wireId&&db.callouts.some(c=>c.wireId===e.wireId))return null;
 const sig=calloutSig(e);
 const twin=entry.direct?null:db.callouts.find(c=>{
   const cFrom=c.fromName||db.fighters.find(f=>f.id===c.fromId)?.name||'',cTo=c.toName||db.fighters.find(f=>f.id===c.toId)?.name||'';
   if(calloutSig({...c,fromName:cFrom,toName:cTo})===sig&&(!c.wireId||c.wireId===e.wireId))return true;
   /* Wire echo of a direct accept/decline: same pair + kind within
      10 minutes is the same event even if penalty copy differs. */
   return (e.kind==='accepted'||e.kind==='declined')&&c.kind===e.kind&&
     cFrom.toLowerCase()===(e.fromName||'').toLowerCase()&&cTo.toLowerCase()===(e.toName||'').toLowerCase()&&
     Math.abs(Date.parse(c.at||0)-Date.parse(e.at||0))<10*60e3;});
 if(twin){if(e.wireId&&!twin.wireId)twin.wireId=e.wireId;return null;}
 e.id=e.id||nid();db.callouts.push(e);
 if(e.kind==='accepted'||e.kind==='declined'){ /* close the original open callout */
   const orig=[...db.callouts].reverse().find(c=>c!==e&&(c.kind||'callout')==='callout'&&c.status==='open'&&
     ((c.fromId&&e.toId&&c.fromId===e.toId&&c.toId===e.fromId)||
      ((c.fromName||'').toLowerCase()===(e.toName||'').toLowerCase()&&(c.toName||'').toLowerCase()===(e.fromName||'').toLowerCase())));
   if(orig)orig.status=e.kind;}
 if(db.callouts.length>500)db.callouts=db.callouts.slice(-500);
 return e;}
function logCalloutFromWire(w){const parsed=parseCalloutWire(w.text);if(!parsed)return null;
 return logCallout({...parsed,at:w.at||new Date().toISOString(),wireId:w.id,source:'league-wire'});}
function backfillCalloutsFromWire(){let added=0;
 for(const w of [...(db.wire||[])].reverse())if(logCalloutFromWire(w))added++;
 if(added)saveDB();return added;}
/* ---------- Real callouts (anti-spam / anti-Rep-farming) ----------
   PRESSER RULE (Jay, Dec 25): book the card FIRST, then the presser.
   Callouts are made at the presser and target the NEXT card — a
   callout can never jump onto a card that is already booked, and
   being booked on the current card is no excuse to duck one, because
   the fight it books is next week. One open callout per fighter
   (outgoing OR incoming), same gender/division and same level
   (Pro vs Pro, Regional vs Regional — NO catchweight, and a Pro
   can never call out a Regional at the presser), ranking within
   5 spots OR Rep close (within 10 Rep or one Rep tier), reason
   required, stake minimum 1 Rep held in escrow from the caller.
   Accepting matches the stake in escrow — NO Rep is paid for posting
   or accepting (that was the farm). Fans only, for accepted smoke.
   The accepted pair is queued for the next Saturday card and seeded
   first when that card is built; winner takes both stakes, a draw
   refunds both. Declining a fair callout costs 1 Rep and refunds the
   caller; declining an unfair one costs nothing. Open callouts
   expire in 48h with the escrow refunded. Cooldown: 48h before the
   same pair can re-post after a decline/expiry — but a rematch
   callout at the post-fight presser is exactly the point, so a
   finished fight never blocks the next-card callout.
   Legacy Wednesday midweek-smoke bookings already accepted stand.
   LEGACY: Christmas accepted callouts and press-conference Rep stakes
   already on the books are preserved exactly (pairHeat still counts
   them for Christmas placement). Legacy OPEN callouts (no escrow, no
   reason) are closed once under the new rules with no penalty. */
const CALLOUT_REASONS={ranking:'Ranking — I want your spot',rematch:'Rematch — run it back',
 'gym-rivalry':'Gym rivalry', 'title-path':'Title path — through you',personal:'Personal — it is on sight'};
const CALLOUT_EXPIRY_MS=48*3600e3,CALLOUT_PAIR_COOLDOWN_MS=48*3600e3;
function divisionRank(f){
 /* Rank inside your own level: Pro rankings and Amateur rankings
    are separate, so a Pro's rank never counts Regional fighters. */
 const list=db.fighters.filter(x=>!x.retired&&x.division===f.division&&!!x.pro===!!f.pro)
  .sort(eloSort); /* rankings are Elo only — Rep/Fans never move them */
 const i=list.findIndex(x=>x.id===f.id);return i<0?null:i+1;}
function repTierIndex(f){let idx=0;REP_TIERS.forEach((t,i)=>{if((f?.reputation||0)>=t.min)idx=i;});return idx;}
function calloutFairness(me,target){
 if(!me||!target||me.id===target.id)return{ok:false,why:'Pick another fighter.'};
 if(me.division!==target.division)
  return{ok:false,why:`No catchweight bouts — same gender and division only. You are ${me.division}, ${target.name} is ${target.division}. Divisions do not cross, period.`};
 if(!!me.pro!==!!target.pro)
  return{ok:false,why:me.pro
   ?`Pros cannot call out a Regional fighter at the presser. ${target.name} is Regional.`
   :`Regional fighters cannot call out a Pro at the presser. ${target.name} is Pro — earn the Pro application first, then talk.`};
 const rankMe=divisionRank(me),rankTarget=divisionRank(target);
 const rankDiff=(rankMe&&rankTarget)?Math.abs(rankMe-rankTarget):99;
 const repDiff=Math.abs((me.reputation||0)-(target.reputation||0));
 const repClose=repDiff<=10||Math.abs(repTierIndex(me)-repTierIndex(target))<=1;
 if(rankDiff>5&&!repClose)
  return{ok:false,rankMe,rankTarget,rankDiff,repDiff,
   why:`Not a fair callout: ranking #${rankMe} vs #${rankTarget} is more than 5 spots apart and Rep ${me.reputation||0} vs ${target.reputation||0} is not close. Earn your way into range.`};
 return{ok:true,rankMe,rankTarget,rankDiff,repDiff,repClose};}
function fighterGym(f){
 return db.gyms.find(g=>!g.local&&(g.ownerFighterId===f.id||(f.gymId===g.id&&hasActiveContract(f))))||null;}
function validateCalloutReason(me,target,reason){
 if(!CALLOUT_REASONS[reason])return 'Pick a reason — ranking, rematch, gym rivalry, title path or personal. Callouts have to mean something.';
 const rankMe=divisionRank(me),rankTarget=divisionRank(target);
 if(reason==='ranking'&&!(rankTarget<rankMe))
  return `Ranking callouts go UP: ${target.name} (#${rankTarget}) is not ranked above you (#${rankMe}). Pick personal if it is just smoke.`;
 if(reason==='title-path'&&!(rankTarget<rankMe&&rankTarget<=TITLE_PATH_SIZE))
  return `Title path runs through the top ${TITLE_PATH_SIZE} above you — ${target.name} is #${rankTarget}, you are #${rankMe}.`;
 if(reason==='rematch'&&!db.bouts.some(b=>(b.fighterId===me.id&&b.opponentId===target.id)||(b.fighterId===target.id&&b.opponentId===me.id)))
  return `No rematch without a first fight — you and ${target.name} have never fought.`;
 if(reason==='gym-rivalry'){
  const ga=fighterGym(me),gb=fighterGym(target);
  if(!ga||!gb||ga.id===gb.id)
   return 'Gym rivalry needs two different gyms — both fighters must own or be signed to one.';}
 return null;}
function isBookedFighter(id,exceptCalloutId=null){
 if(db.bracket&&bracketMatches(db.bracket).some(m=>!m.result&&(m.aId===id||m.bId===id)))return 'booked on the Christmas Card';
 if(db.card&&(db.card.bouts||[]).some(bt=>!bt.result&&(bt.aId===id||bt.bId===id)))return 'booked on the Saturday card';
 if(db.wednesdayCard&&(db.wednesdayCard.bouts||[]).some(bt=>!bt.result&&(bt.aId===id||bt.bId===id)))return 'booked on the Wednesday card';
 if(db.midweekCard&&(db.midweekCard.bouts||[]).some(bt=>!bt.result&&(bt.aId===id||bt.bId===id)))return 'booked for midweek smoke';
 const acc=(db.callouts||[]).find(c=>c.id!==exceptCalloutId&&(c.kind||'callout')==='callout'&&
   c.status==='accepted'&&c.escrowMatched&&!c.settledAt&&(c.fromId===id||c.toId===id));
 if(acc)return 'already booked from an accepted callout';
 return null;}
function openCalloutFor(id){
 return (db.callouts||[]).find(c=>(c.kind||'callout')==='callout'&&c.status==='open'&&(c.fromId===id||c.toId===id))||null;}
/* Presser target: the card callouts book onto. If a Saturday card is
   already booked (built/submitted/scheduled/live with unrun fights),
   callouts skip it and target the FOLLOWING Saturday — they cannot
   jump the booked card. With nothing booked, they target the upcoming
   Saturday. Season/week/bell come from the 4x6 schedule. */
function bookedCardFor(overall,day){
 const card=day==='wednesday'?db.wednesdayCard:db.card;
 if(!card||!(card.bouts||[]).some(bt=>!bt.result))return null;
 if(!['built','published','scheduled','locked','live'].includes(card.status))return null;
 if(card.overallWeek&&card.overallWeek!==overall)return null;
 return card;}
function bookedSaturdayCard(){return bookedCardFor(leagueScheduleInfo().overall,'saturday');}
/* Fight week runs Saturday beef -> Wednesday grind -> next Saturday.
   Presser callouts target the next UNBOOKED card in that order and
   can never jump a booked one. */
function calloutTargetCard(now=Date.now()){
 const info=leagueScheduleInfo(now);
 const cands=[];
 for(let overall=info.overall;overall<=Math.min(25,info.overall+2);overall++){
  cands.push({overall,day:'saturday',bellAt:saturdayBellAt(Math.min(24,overall))+(overall>24?7*864e5:0)});
  cands.push({overall,day:'wednesday',bellAt:wednesdayBellAt(Math.min(24,overall))+(overall>24?7*864e5:0)});}
 cands.sort((a,b)=>a.bellAt-b.bellAt);
 let bookedLabel=null;
 for(const c of cands){
  if(c.bellAt<now-2*3600e3)continue;
  const booked=bookedCardFor(c.overall,c.day);
  const doneCard=c.day==='wednesday'?db.wednesdayCard:db.card;
  if(booked||(doneCard&&doneCard.overallWeek===c.overall&&doneCard.status==='complete')){
   bookedLabel=cardDayLabel(c.overall,c.day);continue;}
  const season=Math.ceil(c.overall/6),week=((c.overall-1)%6)+1;
  return{overall:c.overall,season,week,day:c.day,kind:c.day,bellAt:c.bellAt,
   lockAt:c.bellAt-2*3600e3,label:cardDayLabel(c.overall,c.day),
   bookedLabel,bookedBellAt:null};}
 const last=cands[cands.length-1],season=Math.ceil(last.overall/6),week=((last.overall-1)%6)+1;
 return{overall:last.overall,season,week,day:last.day,kind:last.day,bellAt:last.bellAt,
  lockAt:last.bellAt-2*3600e3,label:cardDayLabel(last.overall,last.day),bookedLabel,bookedBellAt:null};}
const calloutTargetText=(t=calloutTargetCard())=>
 `${t.label} · first bell ${fmtCT(t.bellAt)}`;
/* Accepted presser callouts queued for a given overall week (or any
   week already due). These seed first when that card is built. */
function queuedNextCardCallouts(overallWeek,day){
 return (db.callouts||[]).filter(c=>(c.kind||'callout')==='callout'&&c.status==='accepted'
  &&c.escrowMatched&&!c.settledAt&&c.bookedFor==='next-card'
  &&(!overallWeek||(c.targetOverallWeek||0)<overallWeek
    ||((c.targetOverallWeek||0)===overallWeek&&(!day||(c.targetDay||'saturday')===day
      ||(day==='saturday'&&(c.targetDay||'saturday')==='wednesday')))))
  .sort((a,b)=>((b.stake||0)-(a.stake||0))||String(a.acceptedAt||'').localeCompare(String(b.acceptedAt||'')));}
function lastOfficialFightAt(id){
 let latest=0;
 for(const b of db.bouts||[]){
  if(b.kind==='regional')continue;
  if(b.fighterId===id||b.opponentId===id)latest=Math.max(latest,Date.parse(b.at||0)||0);}
 return latest||null;}
function pairCooldownUntil(aId,bId){
 let until=0;
 for(const c of db.callouts||[]){
  if((c.kind||'callout')!=='callout'||c.legacyClosed||c.cardReset||c.rematch50Reset)continue; /* card-end reset: no cooldown, presser reopens fresh */
  const pair=(c.fromId===aId&&c.toId===bId)||(c.fromId===bId&&c.toId===aId);
  if(!pair)continue;
  const resolved=Date.parse(c.settledAt||c.resolvedAt||0)||0;
  if(resolved&&(c.status==='declined'||c.status==='expired'||c.status==='settled'))
   until=Math.max(until,resolved+CALLOUT_PAIR_COOLDOWN_MS);}
 /* A finished fight does NOT cool the pair down: the post-fight
    presser rematch callout, targeting the next card, is the point. */
 return until>Date.now()?until:null;}
const cooldownText=until=>new Date(until).toLocaleString('en-US',{timeZone:TZ,weekday:'short',hour:'numeric',minute:'2-digit'})+' CT';
function refundCalloutEscrow(c,why){
 const caller=db.fighters.find(f=>f.id===c.fromId);
 if(caller&&c.escrowFrom&&!c.escrowRefunded){
  addRep(caller,c.escrowFrom,{legacyAmt:0});
  c.escrowRefunded=true;c.refundedAt=new Date().toISOString();c.refundWhy=why;}
 return caller;}
function refundMatchedCalloutEscrow(c,why){
 const target=db.fighters.find(f=>f.id===c.toId);
 if(target&&c.escrowMatched&&!c.escrowMatchedRefunded){
  addRep(target,c.escrowMatched,{legacyAmt:0});
  c.escrowMatchedRefunded=true;c.matchedRefundedAt=new Date().toISOString();c.matchedRefundWhy=why;}
 return target;}
/* ---------- Callout reset on card end (Jay, Dec 25) ----------
   The loop, proper: every card is its own card — hype, viewers,
   bets AND callouts reset when a fight card ENDS. The presser then
   reopens fresh targeting the NEXT card. At the final bell:
   - OPEN callouts expire, caller escrow refunded, no penalty.
   - ACCEPTED but not booked onto a future card expire, BOTH
     escrows refunded, no penalty. (Queued for next card is not
     booked — the reset clears the queue so the post-card presser
     is the one that books the next card.)
   - ACCEPTED and actually seeded on an unrun bout of ANOTHER
     (future) card stand — that fight is booked, stakes settle
     when it runs. Settled/declined/expired history stands.
   - Legacy no-escrow Christmas callouts stand (history).
   Card-reset expiry carries NO 48h same-pair cooldown — reposting
   at the fresh presser is exactly the point. Idempotent per card
   instance via card.calloutsResetAt. */
function resetCalloutsOnCardEnd(card,kind,label){
 if(!card||card.calloutsResetAt)return null;
 card.calloutsResetAt=new Date().toISOString();
 const bookedFuture=new Set();
 for(const other of[db.card,db.wednesdayCard,db.midweekCard]){
  if(!other||other===card)continue;
  for(const bt of other.bouts||[])if(!bt.result&&bt.calloutId)bookedFuture.add(bt.calloutId);}
 let open=0,accepted=0,refunded=0,preserved=0;
 for(const c of db.callouts||[]){
  if((c.kind||'callout')!=='callout')continue;
  if(c.status!=='open'&&c.status!=='accepted')continue;
  if(!c.escrowFrom&&!c.escrowMatched)continue; /* legacy history */
  if(c.status==='accepted'&&bookedFuture.has(c.id)){preserved++;continue;}
  const wasAccepted=c.status==='accepted';
  refundCalloutEscrow(c,'card-end reset');
  if(wasAccepted)refundMatchedCalloutEscrow(c,'card-end reset');
  refunded+=(c.escrowFrom||0)+(wasAccepted?(c.escrowMatched||0):0);
  c.status='expired';c.resolvedAt=card.calloutsResetAt;
  c.cardReset=true;c.resetCardKind=kind;c.resetCardLabel=label;
  c.detail=wasAccepted
   ?`Reset — ${label} ended before this accepted pair was booked onto a card. Both escrows refunded (${c.escrowFrom||0} Rep to ${c.fromName}, ${c.escrowMatched||0} Rep to ${c.toName}), no penalty, no cooldown. The presser reopens fresh for the next card — run it back there if the smoke is real.`
   :`Reset — ${label} ended with this callout unanswered. ${c.escrowFrom||0} Rep escrow refunded to ${c.fromName}, no penalty, no cooldown. The presser reopens fresh for the next card.`;
  if(wasAccepted)accepted++;else open++;}
 const t=calloutTargetCard();
 const cleared=open+accepted;
 wire(`🎤 CALLOUT BOARD RESET — ${refunded} Rep refunded. Presser open for ${t.label}: /callouts`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='callout-reset-card-end';}
 audit('system',`callout reset on ${label} end: ${open} open + ${accepted} accepted cleared, ${refunded} Rep refunded, ${preserved} booked preserved`);
 return{open,accepted,refunded,preserved,target:t};}
function maybeQueueCalloutResetAnnouncement(){
 db.settings=db.settings||{};
 if(db.settings.calloutResetAnnouncedAt)return false;
 db.settings.calloutResetAnnouncedAt=new Date().toISOString();
 const t=calloutTargetCard();
 wire(`🎤 CALLOUTS RESET WITH EVERY CARD — escrow back, presser reopens fresh: /callouts`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='callout-reset-rule';}
 audit('system','callout reset on card end announcement queued @Fighter');saveDB();return true;}
function maybeQueueGymWarsAnnouncement(){
 db.settings=db.settings||{};
 if(db.settings.gymWarsFinalFourAnnouncedAt)return false;
 db.settings.gymWarsFinalFourAnnouncedAt=new Date().toISOString();
 wire(`🏆 GYM WARS FINAL FOUR — top 4 gyms, $250,000 Championship Gym. /standings`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='gym-wars-final-four';}
 audit('system','Gym Wars Final Four announcement queued @Fighter');saveDB();return true;}
function maybeQueueGymLogoAnnouncement(){
 db.settings=db.settings||{};
 if(db.settings.gymLogoUploadsAnnouncedAt)return false;
 db.settings.gymLogoUploadsAnnouncedAt=new Date().toISOString();
 wire(`🎨🔑 GYM OWNERS — SEND US YOUR LOGOS. The private #league-reps channel is open in Discord for gym Owners, Referees + the Founder only — league communication lives there. Drop your gym logo image in there (square PNG, transparent background if you have it) and the bot syncs it everywhere: your gym role icon, a custom gym emoji, the logo next to you and your signed fighter's nickname, and your gym on the site. One logo per gym — re-upload anytime to replace it. Rep your colors properly. 🏟️`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Gym Owner';ev.ping=true;ev.mention='@Gym Owner';ev.announcement='gym-logo-uploads';}
 audit('system','gym logo uploads announcement queued @Gym Owner');saveDB();return true;}
function maybeQueueSubmissionSpecialtyAnnouncement(){
 db.settings=db.settings||{};
 if(db.settings.submissionSpecialtyAnnouncedAt)return false;
 db.settings.submissionSpecialtyAnnouncedAt=new Date().toISOString();
 wire(`🥋🔑 SUBMISSION SPECIALTY IS IN — elect it on your dashboard, owners.`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Gym Owner';ev.ping=true;ev.mention='@Gym Owner';ev.announcement='submission-specialty';}
 audit('system','submission specialty announcement queued @Gym Owner');saveDB();return true;}
function maybeQueueGymNameRolesBackdateAnnouncement(){
 db.settings=db.settings||{};
 const gyms=claimedGyms();let stamped=0;
 for(const g of gyms){
  if(!g.approvedAt){g.approvedAt=g.keysHandedOverAt||new Date().toISOString();stamped++;}
  if(g.discordRoleName!==gymRoleName(g)){g.discordRoleName=gymRoleName(g);stamped++;}
  if(!g.discordRoleBackdatedAt){g.discordRoleBackdatedAt=new Date().toISOString();stamped++;}}
 if(db.settings.gymNameRolesBackdatedAnnouncedAt){if(stamped)saveDB();return false;}
 db.settings.gymNameRolesBackdatedAnnouncedAt=new Date().toISOString();
 wire(`🏟️ GYM NAME ROLES ARE LIVE — every approved gym now gets its own Discord role on approval / keys handover, and the existing ${gyms.length} gyms are backdated: ${gyms.length?gyms.map(g=>gymRoleName(g)).join(' · '):'first approved gym gets the first role'}. Owner + signed fighter wear their gym role and logo nickname; the sync refreshes whenever a gym is approved or a fighter signs/transfers. Owners, Referees + Founder: private league communication and gym logo uploads live in #league-reps. Rep your colors!`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Gym Owner';ev.ping=true;ev.mention='@Gym Owner';ev.announcement='gym-name-roles-backdated';}
 audit('system','gym name roles backdated for '+gyms.length+' existing gyms; announcement queued @Gym Owner');saveDB();return true;}
/* Dev Credit -> Training Credit rename (Jay, Dec 25): MRB1G3 and
   PDogg79 bought one thinking it was an extra training session.
   They were right to want that — a credit is now an extra session (rebuild below). Gift both:
   purchase price back in FXP + 2 free Training Credits, keep what
   they bought. One-time, per-fighter guarded, retries next boot
   until both are found. */
function maybeGiftTrainingCreditConfusion(){
 db.settings=db.settings||{};
 if(db.settings.trainingCreditRenameGiftAt)return false;
 const targets=['mrb1g3','pdogg79'],gifted=[];
 for(const handle of targets){
  const u=(db.users||[]).find(x=>(x.discord||'').toLowerCase()===handle);
  const f=u&&(db.fighters||[]).find(x=>x.userId===u.id&&!x.retired);
  if(!f)continue;
  if(!f.trainingCreditConfusionGiftAt){
   f.trainingCreditConfusionGiftAt=new Date().toISOString();
   f.fxp=(f.fxp||0)+6;f.credits=Math.min(10,(f.credits||0)+2);
   f.trainingCreditGift={fxp:6,credits:2,at:f.trainingCreditConfusionGiftAt};
   audit('system','training credit confusion gift @'+handle+' ('+f.name+'): +6 FXP refund, +2 training credits');}
  gifted.push({handle,name:f.name});}
 if(gifted.length<targets.length){if(gifted.length)saveDB();return false;}
 db.settings.trainingCreditRenameGiftAt=new Date().toISOString();
 wire(`🎟️ @Fighter TRAINING CREDITS — first 3 sessions free, credit = 1 extra.`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='training-credit-rename-gift';}
 audit('system','training credit rename + confusion gift announcement queued @Fighter');saveDB();return true;}
/* Gift everyone 10 (Jay, Dec 25 night): instead of auditing and
   refunding individual pre-rename purchases — screw it, EVERY
   active fighter gets +10 Training Credits on top of whatever
   they have. The gift stacks OVER the normal bank cap of 10
   (somebody at 8 goes to 18, nobody loses any to the cap); the
   free +1/6h refill only ever tops up TO 10 and never takes
   gift credits away. One-time, settings + per-fighter guarded,
   reboot-safe. Retired fighters are history, not gifted. */
function maybeGiftEveryoneTrainingCredits(){
 db.settings=db.settings||{};
 if(db.settings.trainingCreditEveryoneGiftAt)return false;
 const at=new Date().toISOString(),gifted=[];
 for(const f of (db.fighters||[])){
  if(f.retired||f.trainingCreditEveryoneGiftAt)continue;
  const before=f.credits||0;
  f.credits=before+10;
  f.trainingCreditEveryoneGiftAt=at;
  f.trainingCreditEveryoneGift={credits:10,before,after:f.credits,at};
  gifted.push(f.name);}
 db.settings.trainingCreditEveryoneGiftAt=at;
 wire(`🎁 @Fighter +10 TRAINING CREDITS — everybody. 1 credit = 1 extra session.`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='training-credit-gift-everyone-10';}
 audit('system','training credit gift everyone +10: '+gifted.length+' active fighters gifted over cap ('+gifted.join(', ')+')');saveDB();return true;}
/* Training Credit REBUILD (Jay, Dec 25 night): the gift announcement
   copy was confusing and wrong-headed. A Training Credit IS an extra
   attribute-boosting session: your first 3 daily sessions gain free,
   and each credit buys ONE more session past 3 whenever your energy
   covers it. One-time correction announcement, settings-guarded. */
function maybeAnnounceTrainingCreditExtraSession(){
 db.settings=db.settings||{};
 if(db.settings.trainingCreditExtraSessionAnnouncedAt)return false;
 db.settings.trainingCreditExtraSessionAnnouncedAt=new Date().toISOString();
 wire(`🎟️ @Fighter TRAINING CREDITS = EXTRA SESSIONS. First 3 a day free.`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='training-credit-extra-session-correction';}
 audit('system','training credit extra-session correction announcement queued @Fighter');saveDB();return true;}
function ensureRealCallouts(){
 db.callouts=db.callouts||[];db.settings=db.settings||{};
 let changed=false;
 if(!db.settings.realCalloutsV1At){
  db.settings.realCalloutsV1At=new Date().toISOString();changed=true;
  for(const c of db.callouts){
   if((c.kind||'callout')!=='callout')continue;
   if(c.status==='accepted'&&!c.escrowMatched){c.legacy=true;changed=true;}
   else if(c.status==='open'&&!c.escrowFrom){
    c.status='expired';c.legacy=true;c.legacyClosed=true;
    c.resolvedAt=db.settings.realCalloutsV1At;
    c.detail='Closed under real-callout rules (no stake, no reason). Repost with a reason and Rep in escrow if it is still fair. No penalty.';
    changed=true;}}}
 /* No-catchweight rule (Jay, Dec 25): any live escrow callout that
    crosses division or level (Pro calling a Regional) is void —
    escrow back to BOTH sides, no penalty. Legacy no-escrow
    Christmas callouts are history and stand. */
 for(const c of db.callouts){
  if((c.kind||'callout')!=='callout'||!(c.status==='open'||c.status==='accepted'))continue;
  if(!c.escrowFrom&&!c.escrowMatched)continue;
  const from=db.fighters.find(f=>f.id===c.fromId),to=db.fighters.find(f=>f.id===c.toId);
  if(!from||!to)continue;
  if(protectedMoneyMatchBlocked(from,to,c.targetOverallWeek||undefined)){
   refundCalloutEscrow(c,'protected money match');
   if(c.escrowMatched&&!c.escrowMatchedRefunded){
    addRep(to,c.escrowMatched,{legacyAmt:0});c.escrowMatchedRefunded=true;}
   c.status='expired';c.resolvedAt=new Date().toISOString();
   c.detail='Void — that matchup is not available to book. All escrow refunded, no penalty.';
   changed=true;continue;}
  if(from.division===to.division&&!!from.pro===!!to.pro)continue;
  refundCalloutEscrow(c,'no-catchweight rule');
  if(c.escrowMatched&&!c.escrowMatchedRefunded){
   addRep(to,c.escrowMatched,{legacyAmt:0});c.escrowMatchedRefunded=true;}
  c.status='expired';c.resolvedAt=new Date().toISOString();
  c.detail='Void under the no-catchweight rule — same gender/division and same level only, and Pros cannot call out Regional fighters at the presser. All escrow refunded, no penalty.';
  changed=true;}
 for(const c of db.callouts){
  if((c.kind||'callout')==='callout'&&c.status==='open'&&c.expiresAt&&Date.parse(c.expiresAt)<=Date.now()){
   c.status='expired';c.resolvedAt=new Date().toISOString();
   refundCalloutEscrow(c,'expired');
   c.detail=`Expired after 48 hours unanswered. ${c.escrowFrom||0} Rep escrow refunded to ${c.fromName}.`;
   changed=true;}}
 if(changed)saveDB();
 return changed;}
/* Winner takes both escrowed stakes when the booked pair actually
   fights (Christmas bracket, weekly card, invitational). Draw refunds
   both. Legacy Christmas accepted callouts carry no escrow and are
   never settled here — their press stakes already paid out and still
   count for placement. Idempotent via settledAt. */
function settleCalloutStake(A,B,winner,fightKey){
 ensureRealCallouts();
 const c=(db.callouts||[]).find(x=>(x.kind||'callout')==='callout'&&x.status==='accepted'&&
   x.escrowMatched&&!x.settledAt&&((x.fromId===A.id&&x.toId===B.id)||(x.fromId===B.id&&x.toId===A.id)));
 if(!c)return null;
 const stake=c.stake||0,caller=db.fighters.find(f=>f.id===c.fromId),target=db.fighters.find(f=>f.id===c.toId);
 c.status='settled';c.settledAt=new Date().toISOString();c.resolvedAt=c.settledAt;c.fightKey=fightKey||null;
 if(winner){
  addRep(winner,stake*2,{legacyAmt:stake});touchActivity(winner);
  c.winnerId=winner.id;c.winnerName=winner.name;
  c.detail=`${winner.name} takes the callout stakes: +${stake*2} Rep (${stake} + ${stake} matched).`;
  wire(`⭐ CALLOUT STAKES SETTLED — ${winner.name} takes both stakes, +${stake*2} Rep. ${c.fromName} vs ${c.toName} smoke is paid in full.`);
 }else{
  if(caller)addRep(caller,stake,{legacyAmt:0});
  if(target)addRep(target,stake,{legacyAmt:0});
  c.winnerId=null;c.winnerName=null;
  c.detail=`Draw — both ${stake} Rep stakes refunded.`;
  wire(`⭐ CALLOUT STAKES REFUNDED — ${c.fromName} vs ${c.toName} drew, both ${stake} Rep stakes go back.`);}
 return c;}
function calloutEligibility(me,target){
 ensureRealCallouts();
 if(!target||target.retired||target.id===me.id)return{ok:false,why:'Fighter not found.'};
 const fair=calloutFairness(me,target);
 if(!fair.ok)return fair;
 const myOpen=openCalloutFor(me.id);
 if(myOpen)return{ok:false,why:`One open callout at a time — yours vs ${myOpen.fromId===me.id?myOpen.toName:myOpen.fromName} is still open until it is accepted, declined or expires (48h).`};
 const theirOpen=openCalloutFor(target.id);
 if(theirOpen)return{ok:false,why:`${target.name} already has an open callout on the table. One at a time — wait for it to resolve.`};
 /* Booked on the current card does NOT block a presser callout: it
    targets the NEXT card and cannot jump the booked one. What blocks
    is already having an accepted callout queued for that next card. */
 const targetCard=calloutTargetCard();
 if(protectedMoneyMatchBlocked(me,target,targetCard.overall))
  return{ok:false,why:'That matchup is not available to book right now.'};
 for(const f of[me,target]){
  const queued=queuedNextCardCallouts().find(c=>c.fromId===f.id||c.toId===f.id);
  if(queued)return{ok:false,why:`${f.id===me.id?'You already have':target.name+' already has'} an accepted callout queued for ${queued.targetLabel||targetCard.label} (${queued.fromName} vs ${queued.toName}). One next-card fight at a time.`};}
 const cd=pairCooldownUntil(me.id,target.id);
 if(cd)return{ok:false,why:`Cooldown — you and ${target.name} cannot run this callout again until ${cooldownText(cd)} (48h same-pair cooldown after a decline/expiry).`};
 return{ok:true,targetCard,...fair};}

/* ---------- Jay: independent Pro, no gym (yet) ----------
   Jay runs the league and fights as an independent Pro — no gym, no
   contract, until he says otherwise. Migration only: if he later
   owns or signs with a gym, the flag clears and this never strips
   him back out. */
function jayFighter(){
 const u=(db.users||[]).find(x=>(x.discord||'').toLowerCase()===ADMIN_DISCORD);
 return (u&&db.fighters.find(f=>f.userId===u.id&&!f.retired))
  ||db.fighters.find(f=>f.name==='Jay Spacely'&&!f.retired)||null;}
function ensureJayIndependentPro(){
 const f=jayFighter();if(!f)return null;
 if(ownsGym(f)||hasActiveContract(f)){delete f.independentPro;return f;}
 f.pro=true;f.independentPro=true;f.freeAgent=true;
 f.proSince=f.proSince||new Date().toISOString();
 f.proSource='Independent Pro — no gym yet';
 if(!db.gyms.some(g=>!g.local&&g.id===f.gymId))f.gymId=1;
 removeFromGymRosters(f);
 return f;}
/* Random Men's Lightweight Regional walk-on placeholder for Jay's
   suggested bout. Seeded by the target week so the draw is stable
   on refresh — it is a placeholder, not a booked opponent. */
const JAY_WALKON_POOL=['Hank Keller','Rudy Pence','Milo Tran','Deshawn Cole'];
function jayWalkonPlaceholder(overallWeek){
 const name=JAY_WALKON_POOL[Math.abs((overallWeek||1)*7+13)%JAY_WALKON_POOL.length];
 const w=WALKONS.find(x=>x.name===name)||WALKONS[0];
 return{name:w.name,style:w.style,ovr:w.ovr,division:"Men's Lightweight",
  placeholder:true,label:`${w.name} (Regional walk-on placeholder · Men's Lightweight · ${w.style})`};}
/* Card SUGGESTION for Admin — Wed/Sat vision: Regional undercard
   every card, Pro meat. Wednesday Draftees vs Draftees (grind),
   Saturday Owners vs Owners (beef), Jay independent Pro showcase
   Saturday vs a random Men's Lightweight walk-on placeholder,
   auction-pool fighters TBD. Suggestion only: nothing books,
   submits or schedules a card. */
/* No repeat pairings (Jay, Dec 26): the builder never re-books a
   pairing that already fought or is already booked on another
   unrun card. Rematches are HIGH-STAKES ONLY — 50+ Rep total on
   the line, 25+ escrowed by EACH fighter on an accepted presser
   callout — and only those seed. Anything under 50 total does
   not repeat, builder, manual editor or callout. Ranking, last
   outcome and accepted callouts decide every following week;
   future matchups stay TBD on purpose, earned not pre-written. */
function pairFoughtOrBooked(aId,bId){
 if((db.bouts||[]).some(x=>(x.fighterId===aId&&x.opponentId===bId)
  ||(x.fighterId===bId&&x.opponentId===aId)))return true;
 for(const c of[db.card,db.wednesdayCard,db.midweekCard])
  if((c?.bouts||[]).some(bt=>!bt.result&&((bt.aId===aId&&bt.bId===bId)
   ||(bt.aId===bId&&bt.bId===aId))))return true;
 return false;}
const REMATCH_MIN_TOTAL_REP=50,REMATCH_MIN_EACH_REP=25;
function pairFoughtBefore(aId,bId){return (db.bouts||[]).some(x=>(x.fighterId===aId&&x.opponentId===bId)||(x.fighterId===bId&&x.opponentId===aId));}
function pairBookedOnCards(aId,bId,cards){return cards.some(c=>(c?.bouts||[]).some(bt=>!bt.result&&((bt.aId===aId&&bt.bId===bId)||(bt.aId===bId&&bt.bId===aId))));}
function pairIsRematch(aId,bId){return pairFoughtOrBooked(aId,bId);}
function pairIsRematchExcluding(aId,bId,excludeCard){return pairFoughtBefore(aId,bId)||pairBookedOnCards(aId,bId,[db.card,db.wednesdayCard,db.midweekCard].filter(c=>c&&c!==excludeCard));}
function calloutIsHighStakesRematch(c){return !!c&&pairIsRematch(c.fromId,c.toId)&&(c.stake||0)*2>=REMATCH_MIN_TOTAL_REP;}
const TBD_MATCHUPS_TEXT='Matchups TBD.'
function cardSuggestion(){
 const info=leagueScheduleInfo();
 const active=db.fighters.filter(f=>!f.retired);
 const jay=jayFighter();
 const owners=active.filter(f=>ownsGym(f));
 const draftees=active.filter(f=>!ownsGym(f)&&hasActiveContract(f));
 const regional=active.filter(f=>!f.pro);
 const tbd=active.filter(f=>f.auctionPool);
 const used=new Set([...owners,...draftees,...regional,...tbd].map(f=>f.id));
 if(jay)used.add(jay.id);
 /* NO catchweight: pair only inside the same gender/division.
    An odd division leaves its LOWEST-ranked fighter unpaired —
    for a Pro that is the lonely-Pro slot vs a Regional. */
 const pairGroup=pool=>{
  const fought=(a,b)=>(db.bouts||[]).some(x=>(x.fighterId===a.id&&x.opponentId===b.id)
   ||(x.fighterId===b.id&&x.opponentId===a.id));
  const groups=new Map();
  for(const f of pool){if(!groups.has(f.division))groups.set(f.division,[]);groups.get(f.division).push(f);}
  const pairs=[],leftover=[];
  for(const list0 of groups.values()){
   const list=[...list0].sort((a,b)=>(b.elo||1000)-(a.elo||1000));
   const usable=list.length%2?list.slice(0,-1):list;
   if(list.length%2)leftover.push(list[list.length-1]);
   if(usable.length>=2)for(const pr of bestPairings(usable,(a,b)=>
    Math.abs((a.elo||1000)-(b.elo||1000))*2+(fought(a,b)||pairFoughtOrBooked(a.id,b.id)?100000:0)
    +(protectedMoneyMatchBlocked(a,b)?100000:0))){
    if(protectedMoneyMatchBlocked(pr[0],pr[1])||pairFoughtOrBooked(pr[0].id,pr[1].id))leftover.push(pr[0],pr[1]);
    else pairs.push(pr);}}
  return{pairs,leftover};};
 const ownerPairs=pairGroup(owners),draftPairs=pairGroup(draftees),regPairs=pairGroup(regional);
 const star=pair=>(pair[0].reputation||0)+(pair[1].reputation||0)
  +((pair[0].fans||0)+(pair[1].fans||0))/50;
 const undercard=day=>{
  const mine=regPairs.pairs.filter((_,i)=>day==='saturday'?i%2===0:i%2===1);
  return mine.length
  ?mine.map((pr,i)=>({slot:'Regional Undercard '+(i+1),kind:'regional',
    aName:pr[0].name,bName:pr[1].name,note:'Amateur record, no purse, no contract burn. Regional pool splits Wed/Sat — one card bout a week.'}))
  :[{slot:'Regional Undercard',kind:'regional',aName:'Regional newcomers',bName:'walk-on pool',
     note:'Undercard slots held for Regional fighters — newcomers open every card.'}];};
 /* Lonely Pros: lowest-ranked leftover Pro in an odd division, or
    a Pro with no other Pro in their gender/division at all, still
    fights — vs a same-division Regional, stated purse, rank
    builds. They cannot call that Regional out at the presser;
    instead the presser smack about nobody competing is a
    GUARANTEED Rep/Fans win, heel or face, steadfast. */
 const regLeft=[...regPairs.leftover];
 const lonelyBout=(pro,day)=>{
  const i=regLeft.findIndex(r=>r.division===pro.division);
  if(i<0)return null;
  const reg=regLeft.splice(i,1)[0];
  return{slot:'Lonely Pro vs Regional — no catchweight',kind:'lonely-pro',
   aName:pro.name,bName:reg.name,
   note:`Lowest-ranked ${pro.division} Pro left with no Pro opponent — fights Regional ${reg.name} in-division. ${day==='wednesday'?'$5k/$5k, burns one contract fight':'$10k/$10k'} purse awards as stated, Elo/rank builds (Pro record for ${pro.name}, Amateur for ${reg.name}). No presser callout of a Regional — guaranteed Rep/Fans presser win instead.`};};
 const wedLonely=draftPairs.leftover.map(f=>lonelyBout(f,'wednesday')).filter(Boolean);
 const satLonely=ownerPairs.leftover.map(f=>lonelyBout(f,'saturday')).filter(Boolean);
 const wedBouts=[...undercard('wednesday'),...wedLonely,
  ...draftPairs.pairs.sort((x,y)=>star(x)-star(y)).map((pr,i,arr)=>({
   slot:i===arr.length-1?'Main Event — Signed vs Signed':'Signed vs Signed '+(i+1),
   kind:'draftees',aName:pr[0].name,bName:pr[1].name,
   note:'Wednesday grind: $5k/$5k, burns one contract fight. Same division only — no catchweight.'}))];
 const satBouts=[...undercard('saturday')];
 if(jay)satBouts.push({slot:'Independent Pro Showcase',kind:'jay-placeholder',
  aName:jay.name,bName:jayWalkonPlaceholder(info.overall).label,
  note:'Jay is an independent Pro, no gym yet — same-division Regional walk-on is a placeholder only. No catchweight; stated purse, rank builds, and no presser callout of a Regional.'});
 ownerPairs.pairs.sort((x,y)=>star(x)-star(y))
  .forEach((pr,i,arr)=>satBouts.push({
   slot:i===arr.length-1?'Main Event — Owner vs Owner':'Owner vs Owner '+(i+1),
   kind:'owners',aName:pr[0].name,bName:pr[1].name,
   note:'Saturday beef: $10k/$10k, keys vs keys pride, no contract to burn. Same division only — no catchweight.'}));
 satBouts.splice(1,0,...satLonely);
 const lonelyNames=new Set([...wedLonely,...satLonely].map(b=>b.aName));
 const tbdNames=[...tbd.map(f=>f.name+' (auction TBD)'),
  ...ownerPairs.leftover.filter(f=>!lonelyNames.has(f.name)).map(f=>f.name+' (owner, lowest in division, no same-division Regional available — guaranteed presser Rep/Fans)'),
  ...draftPairs.leftover.filter(f=>!lonelyNames.has(f.name)).map(f=>f.name+' (draftee, lowest in division, no same-division Regional available — guaranteed presser Rep/Fans)'),
  ...regLeft.map(f=>f.name+' (Regional, odd one out)'),
  ...active.filter(f=>!used.has(f.id)).map(f=>f.name)];
 const target=calloutTargetCard();
 return{target,info,
  wednesday:{label:cardDayLabel(info.overall,'wednesday'),bellAt:wednesdayBellAt(info.overall),bouts:wedBouts},
  saturday:{label:cardDayLabel(info.overall,'saturday'),bellAt:saturdayBellAt(info.overall),bouts:satBouts},
  bouts:satBouts,tbd:tbdNames,submitted:false};}
function cardSuggestionHtml(){
 const s=cardSuggestion();
 const block=(title,day)=>`<h4>${title} — ${esc(day.label)} · bell ${esc(fmtCT(day.bellAt))}</h4>`
  +day.bouts.map(b=>`<div class="slotrow"><span><b>${esc(b.slot)}</b><br>${esc(b.aName)} vs ${esc(b.bName)}<br><span class="muted">${esc(b.note)}</span></span></div>`).join('');
 return `<div class="card gold"><h3>📋 Card suggestion — Wed/Sat (NOT submitted)</h3>
 <p class="muted">Regional undercard every card · Pro fights are the meat · Wednesday Draftees grind, Saturday Owners beef · <b>no catchweight — same gender/division only</b> · 💰 <b>Dylan Woods vs Tee Bonez protected — no fight before Season 1 Week 6</b> · lowest-ranked Pro left without a Pro opponent fights a same-division Regional for stated purse and rank · one official card bout per fighter per week. <b>Suggestion only — nothing is booked or submitted.</b> Build/submit stays your final call.</p>
 ${block('🔥 Saturday Beef',s.saturday)}${block('⚙️ Wednesday Grind',s.wednesday)}
 ${s.tbd.length?`<p class="muted"><b>TBD / still available:</b> ${s.tbd.map(esc).join(' · ')}</p>`:''}</div>`;}

/* ---------- helpers ---------- */
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>'$'+Number(n||0).toLocaleString();
const hashPw=(pw,salt)=>crypto.scryptSync(pw,salt,64).toString('hex');
function signSession(uid){const p=Buffer.from(JSON.stringify({uid,exp:Date.now()+30*864e5})).toString('base64url');
 return p+'.'+crypto.createHmac('sha256',SESSION_SECRET).update(p).digest('base64url');}
function readSession(req){const m=(req.headers.cookie||'').match(/uvc_session=([^;]+)/);if(!m)return null;
 const[p,sig]=m[1].split('.');if(!p||!sig)return null;
 const exp=crypto.createHmac('sha256',SESSION_SECRET).update(p).digest('base64url');
 try{if(sig.length!==exp.length||!crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(exp)))return null;
 const d=JSON.parse(Buffer.from(p,'base64url').toString());return d.exp>Date.now()?db.users.find(u=>u.id===d.uid)||null:null;}catch{return null;}}
function chicagoDay(offsetH=5){return new Date(Date.now()-offsetH*3600e3).toLocaleDateString('en-CA',{timeZone:TZ});}
function chicagoNow(){return new Date(new Date().toLocaleString('en-US',{timeZone:TZ}));}
const chicagoDate=()=>new Date().toLocaleDateString('en-CA',{timeZone:TZ});
/* Jay Dec 25: Christmas Card EXPEDITED (10 reacts hit) — bell moved from
   8:00 PM CT to TODAY Fri Dec 25, 12:30 PM EST / 11:30 AM CT, approaches
   lock 11:15 AM CT. Saturday weekly cards keep 6 PM lock / 8 PM bell. */
const CHRISTMAS_CARD_AT=Date.parse('2026-12-25T17:30:00Z'); /* Dec 25, 12:30 PM EST / 11:30 AM CST */
const CHRISTMAS_LOCK_AT=Date.parse('2026-12-25T17:15:00Z'); /* Dec 25, 11:15 AM CST */
const CHRISTMAS_BELL_LABEL='Fri Dec 25, 12:30 PM EST / 11:30 AM CT';
const CHRISTMAS_BELL_SHORT='12:30 PM EST / 11:30 AM CT';
const CHRISTMAS_LOCK_LABEL='11:15 AM CT';
function christmasCountdown(now=Date.now()){const ms=CHRISTMAS_CARD_AT-now;
 if(ms<=0)return '🎄 Christmas Card is live / bell time has passed — '+CHRISTMAS_BELL_LABEL;
 const lock=now>=CHRISTMAS_LOCK_AT?'approaches LOCKED':'approaches lock '+CHRISTMAS_LOCK_LABEL;
 return `🎄 Christmas Card in ${fmtCountdownMs(ms)} — ${CHRISTMAS_BELL_LABEL} · ${lock}`;}
/* Approaches really lock at 11:15 AM CT for the Christmas Card, then reopen
   once the card completes (next Saturday card uses the normal 6 PM lock). */
function christmasApproachLocked(now=Date.now()){
 return now>=CHRISTMAS_LOCK_AT&&now<CHRISTMAS_CARD_AT+6*3600e3&&db.bracket?.status!=='complete';}
/* Expedite announcement: queues exactly once on boot (settings flag) via
   League Wire -> Discord outbox with a real @Fighter ping. Skips if boot
   somehow lands well past bell time. */
function maybeQueueChristmasCardMovedAnnouncement(){
 if(db.settings.christmasCardMovedAnnouncedAt)return false;
 if(Date.now()>CHRISTMAS_CARD_AT+15*60e3)return false;
 db.settings.christmasCardMovedAnnouncedAt=new Date().toISOString();
 if(db.bracket&&db.bracket.status!=='complete')db.bracket.date=CHRISTMAS_BELL_LABEL;
 wire('🚨🎄 @Fighter CHRISTMAS CARD MOVED UP — TODAY '+CHRISTMAS_BELL_SHORT+' bell! Approaches LOCK '+CHRISTMAS_LOCK_LABEL+' — set your approach NOW on your dashboard. 6 winners, 6 gyms, win and take the keys 🔑 Fight by fight on the Card tab: https://united-virtual-combat.onrender.com/card');
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='christmas-card-moved';ev.scheduledFor=new Date(CHRISTMAS_CARD_AT).toISOString();}
 audit('system','christmas card moved announcement queued @Fighter');saveDB();return true;}
function refFromReq(req,b={}){const raw=String(b.ref||((req.headers.cookie||'').match(/uvc_ref=([^;]+)/)||[])[1]||'');try{return decodeURIComponent(raw).trim().replace(/^@/,'').slice(0,40);}catch{return '';}}
function creditInvite(newUser,ref){
 if(!ref||newUser.referredBy)return null;
 const inviter=db.users.find(u=>(u.discord||'').toLowerCase()===ref.toLowerCase());
 if(!inviter||inviter.id===newUser.id)return null;
 newUser.referredBy=inviter.discord;newUser.referredAt=new Date().toISOString();
 inviter.invites=(inviter.invites||0)+1;
 const f=db.fighters.find(x=>x.userId===inviter.id&&!x.retired);
 if(f){f.invites=(f.invites||0)+1;addFans(f,10);}
 wire(`🎟️ INVITE — @${inviter.discord} brought @${newUser.discord} into UVC (${inviter.invites} invite${inviter.invites===1?'':'s'}).`);
 audit(newUser.email,'referred by @'+inviter.discord);return inviter;}
/* Regional gate: ONE walk-on per day, reset 5:00 PM America/Chicago.
   Window key = Chicago date of (now - 17h), so 4:59 PM and 5:01 PM CT
   fall in different windows. Saturday card is separate, unaffected. */
function regionalWindow(now=new Date()){
 const shifted=new Date(now.getTime()-17*3600e3);
 const key=shifted.toLocaleDateString('en-CA',{timeZone:TZ});
 // next 5pm CT: probe forward hour by hour (DST-safe enough for display)
 let next=new Date(now.getTime()+3600e3);
 for(let i=0;i<30;i++){const h=+next.toLocaleString('en-US',{timeZone:TZ,hour:'numeric',hour12:false});
  if(h===17){next=new Date(next.getTime()- (next.getMinutes()*60+next.getSeconds())*1000);break;}
  next=new Date(next.getTime()+3600e3);}
 return{key,nextReset:next};}
const regionalResetText=()=>regionalWindow().nextReset.toLocaleString('en-US',{timeZone:TZ,weekday:'short',hour:'numeric',minute:'2-digit'})+' CT';
const gymOf=f=>db.gyms.find(g=>g.id===f.gymId)||db.gyms[0];
/* Energy: passive +5% every hour, capped at 100%, for every fighter.
   No recovery block, no instant refill — hourly regen only, faster
   for gym owner/members with Recovery Suite upgrades (+2%/hr/level). */
function energyRate(f){return 5+2*gymUpgradeLevel(db.gyms.find(g=>!g.local&&(g.ownerFighterId===f.id||g.id===f.gymId)),'recovery');}
function refreshEnergy(f,now=Date.now()){
 if(!f||typeof f!=='object')return f;
 f.energy=Math.max(0,Math.min(100,Math.round(f.energy??100)));
 if(!f.energyUpdatedAt){f.energyUpdatedAt=now;return f;}
 const hours=Math.floor((now-f.energyUpdatedAt)/3600e3);
 if(hours>0){
  const rate=energyRate(f);
  if(f.energy<100)f.energy=Math.min(100,f.energy+rate*hours);
  f.energyUpdatedAt=f.energy>=100?now:f.energyUpdatedAt+hours*3600e3;
 }
 return f;}
function nextEnergyAt(f){refreshEnergy(f);return f.energy>=100?null:f.energyUpdatedAt+3600e3;}
function energyText(f){refreshEnergy(f);const rate=energyRate(f);
 if(f.energy>=100)return `⚡ Energy full (100%) · passive +${rate}%/hr, cap 100%`;
 const at=new Date(nextEnergyAt(f)).toLocaleString('en-US',{timeZone:TZ,weekday:'short',hour:'numeric',minute:'2-digit'});
 return `⚡ Next +${rate}% energy at ${at} CT · passive ${rate}%/hr${rate>5?' (incl. gym Recovery Suite)':''}, cap 100%`;}
function spendEnergy(f,amt){refreshEnergy(f);const wasFull=f.energy>=100;
 f.energy=Math.max(0,f.energy-amt);if(wasFull)f.energyUpdatedAt=Date.now();return f.energy;}
const fighterOf=u=>{if(!u)return null;const f=db.fighters.find(x=>x.userId===u.id&&!x.retired);return f?refreshEnergy(f):null;};
/* ---------- Pro transition, contracts, Regional journey ----------
   Christmas Card: every participant turns Pro when the card completes.
   Winners are gifted gyms; losers enter a 12-hour sealed silent
   auction (NOT free agency): the gym owners bid purse money from
   gym treasury, $500 min / $5,000 max / $500 steps, one fighter per
   gym, gym owners themselves are never in the pool. Winning bid is
   the fighter's signing bonus. A signed Pro is tied to that gym for
   3 fights: show/win
   purse on the card, 10% of purse to the gym treasury, 90% to the
   fighter. After fight 3 the contract ends — re-sign with a gym or head
   back to free agency. Regional is for newcomers again: complete the
   Regional journey, then apply to become Pro. */
const PRO_CONTRACT_FIGHTS=3,PRO_GYM_CUT=10,REGIONAL_JOURNEY_BOUTS=3,REGIONAL_JOURNEY_WINS=1;
/* Gym structure (Jay, Dec 25): MAX 2 fighters per gym for now —
   the Owner plus ONE signed fighter. Why: rosters stay tight, no
   gym stacks talent early, every owner needs exactly one signing
   so the auction / free-agency market stays competitive, and
   Wed Draftee vs Sat Owner cards stay clean. The Local Gym is the
   Regional home base and is exempt. No abolishing a gym, no
   walking out of a contract, no member-to-member transfers:
   a signed fighter moves only when the 3-fight contract completes
   (re-sign or market) or by a founder-approved admin trade.
   Retire and remake = next generation starts Regional at the
   Local Gym and earns Pro through the journey like any newcomer. */
const GYM_ROSTER_MAX=2;
const gymActiveRoster=g=>g?db.fighters.filter(f=>f.gymId===g.id&&!f.retired):[];
const gymRosterFull=(g,exceptId)=>!!g&&!g.local&&gymActiveRoster(g).filter(f=>f.id!==exceptId).length>=GYM_ROSTER_MAX;
const gymOpenSpots=g=>g&&!g.local?Math.max(0,GYM_ROSTER_MAX-gymActiveRoster(g).length):Infinity;
function regionalJourney(f){const bouts=db.bouts.filter(b=>b.fighterId===f.id&&b.kind==='regional');
 const wins=bouts.filter(b=>b.result==='W').length;
 return{bouts:bouts.length,wins,complete:bouts.length>=REGIONAL_JOURNEY_BOUTS&&wins>=REGIONAL_JOURNEY_WINS};}
const ownsGym=f=>db.gyms.some(g=>!g.local&&g.ownerFighterId===f.id);
/* ---------- Rep structure / economics ----------
   Rep is earned (wins, callouts, press stakes, media, gifts) and can be
   staked/lost at press conference. Tiers convert Rep into money and
   access: purse bonus % on every paid bout (gym cut applies to the
   boosted total), Fans gain bonus, Sponsor Wars score for your gym,
   press-stake cap, and main-event / title-shot eligibility. */
/* Fighter Rep = STAR POWER, not skill. Skill is OVR + Elo ranking;
   Rep is how much the room cares. It never moves a ranking — it
   breaks card-placement and title-shot ties among contenders, and
   converts to purse %, merch price, walkout production, sponsor
   score and press-stake cap. Current Rep is HEAT: it soft-decays
   when a fighter goes quiet. Legacy Rep is permanent (HOF track). */
const REP_TIERS=[
 {min:0,name:'Prospect',purseBonus:0,sponsorPts:0,stakeCap:5,merchPrice:500,walkout:'House lights walkout',mainEvent:false,titleShot:false,unlocks:'Callouts + press Rep stake (up to 5) · $500 poster'},
 {min:5,name:'Local Name',purseBonus:0,sponsorPts:5,stakeCap:5,merchPrice:550,walkout:'Named walkout intro',mainEvent:false,titleShot:false,unlocks:'Co-main consideration · sponsor interest begins · $550 poster'},
 {min:10,name:'Rising Star',purseBonus:5,sponsorPts:10,stakeCap:5,merchPrice:650,walkout:'Spotlight walkout',mainEvent:false,titleShot:false,unlocks:'+5% purse · featured-bout eligible · $650 poster'},
 {min:20,name:'Contender',purseBonus:10,sponsorPts:20,stakeCap:6,merchPrice:750,walkout:'Contender walkout package',mainEvent:true,titleShot:false,unlocks:'+10% purse · MAIN-EVENT eligible · press stake 6 · $750 poster'},
 {min:35,name:'Star',purseBonus:15,sponsorPts:35,stakeCap:7,merchPrice:900,walkout:'Star walkout package',mainEvent:true,titleShot:true,unlocks:'+15% purse · TITLE-SHOT eligible (Rep breaks contender ties) · press stake 7 · $900 poster'},
 {min:50,name:'Headliner',purseBonus:20,sponsorPts:50,stakeCap:8,merchPrice:1100,walkout:'Headliner production walkout',mainEvent:true,titleShot:true,unlocks:'+20% purse · main-event priority · press stake 8 · $1,100 poster'},
 {min:75,name:'Icon',purseBonus:25,sponsorPts:75,stakeCap:9,merchPrice:1400,walkout:'Icon arena walkout',mainEvent:true,titleShot:true,unlocks:'+25% purse · Hall of Fame track · press stake 9 · $1,400 poster'},
 {min:100,name:'Legend',purseBonus:30,sponsorPts:100,stakeCap:10,merchPrice:1800,walkout:'Legacy headliner walkout',mainEvent:true,titleShot:true,unlocks:'+30% purse · legacy headliner · press stake 10 · $1,800 poster'}];
function repTier(f){const rep=Math.max(0,f?.reputation||0);let t=REP_TIERS[0];
 for(const x of REP_TIERS)if(rep>=x.min)t=x;return t;}
function nextRepTier(f){const rep=Math.max(0,f?.reputation||0);
 return REP_TIERS.find(x=>x.min>rep)||null;}
function repPurseBonus(f,basePurse){return Math.round((basePurse||0)*repTier(f).purseBonus/100);}
function repTierHtml(f){const t=repTier(f),n=nextRepTier(f),rep=Math.max(0,f.reputation||0);
 const pct=n?Math.min(100,Math.round((rep-t.min)/(n.min-t.min)*100)):100;
 return `<div class="card gold" id="rep-tiers"><h3>⭐ Rep Tier — ${esc(t.name)} (${rep} Rep)</h3>
 <div class="bar big-bar"><i data-w="${pct}"></i></div>
 <p>${n?`<b>${n.min-rep} Rep</b> to <b>${esc(n.name)}</b> (${n.min} Rep): ${esc(n.unlocks)}.`:'Top tier reached.'}</p>
 <p class="muted">Now: <b>+${t.purseBonus}% purse bonus</b> on paid bouts · +${t.purseBonus}% Fans gain · ${t.sponsorPts} Sponsor Wars pts for your gym · press stake cap ${t.stakeCap} · poster ${money(t.merchPrice)} · ${esc(t.walkout)}${t.mainEvent?' · main-event eligible':''}${t.titleShot?' · title-shot eligible':''}.</p>
 <p class="muted">Rep = star power. Fans = audience money. Legacy Rep is permanent.</p>
 <p class="muted">Win +3 (+1 finish) · loss +1 · main/title loss −1. Full numbers: <a href="/manual">Manual</a>.</p></div>`;}
function repTiersTableHtml(){return `<section class="card" id="rep-tiers"><h2>⭐ Rep &amp; Fans</h2>
 <p class="muted">Win → Rep + Fans → bigger spot, bigger money.</p>
 
 
 ${REP_TIERS.map(t=>`<div class="slotrow"><span><b>${esc(t.name)}</b> <span class="muted">${t.min}+ Rep · ${esc(t.unlocks)}</span></span><b>+${t.purseBonus}% purse</b></div>`).join('')}
 <p class="muted">Full earn/decay numbers: <a href="/manual">Manual</a>.</p></section>`;}

/* ---------- Gym upgrades: treasury spend, facility levels, boosts, upkeep ----------
   Four tracks, levels 0–3. Owner buys from gym treasury; weekly upkeep
   is assessed when the league week advances (and lazily on gym pages).
   Missed upkeep: treasury pays what it can, arrears weeks/amount track,
   facility boosts suspend until arrears are paid. */
const GYM_UPGRADES={
 equipment:{name:'Training Equipment',icon:'🏋️',facility:'Equipment floor',
  boosts:['Training costs 10 energy (was 12)','+1 extra training gain in gym specialty','Training costs 8 energy + specialty gain']},
 recovery:{name:'Recovery Suite',icon:'🧊',facility:'Recovery suite',
  boosts:['Members +2% energy/hr','Members +4% energy/hr','Members +6% energy/hr']},
 film:{name:'Film Room / Scouting Lab',icon:'🎥',facility:'Film room',
  boosts:['Peek lowest attribute','Peek lowest 3 + camp/gameplan tendency','Full group averages + suggested gameplan']},
 branding:{name:'Branding & Fan Zone',icon:'📣',facility:'Fan zone',
  boosts:['+15 Sponsor Wars score · Fans count +25% to sponsors · merch Fans up','+30 Sponsor Wars score · Fans count +50% to sponsors · merch Fans up','+45 Sponsor Wars score · Fans count +75% to sponsors · merch Fans up']}};
const GYM_UPGRADE_COSTS=[5000,12500,25000]; /* to Lv1, Lv2, Lv3 */
function ensureGymUpgrades(g){if(!g||g.local)return g;
 g.upgrades=g.upgrades||{};
 for(const k of Object.keys(GYM_UPGRADES))g.upgrades[k]=Math.max(0,Math.min(3,g.upgrades[k]||0));
 if(g.lastUpkeepWeek===undefined)g.lastUpkeepWeek=db.settings?.week||1;
 g.arrears=g.arrears||0;g.arrearsAmount=g.arrearsAmount||0;
 return g;}
function gymUpgradeLevel(g,key){if(!g||g.local)return 0;ensureGymUpgrades(g);
 if((g.arrears||0)>0)return 0; /* boosts suspended while upkeep arrears unpaid */
 return g.upgrades[key]||0;}
function gymUpgradeRawLevel(g,key){if(!g||g.local)return 0;ensureGymUpgrades(g);return g.upgrades[key]||0;}
function gymTotalUpgradeLevels(g){if(!g||g.local)return 0;ensureGymUpgrades(g);
 return Object.values(g.upgrades).reduce((a,b)=>a+b,0);}
function gymUpkeepPerWeek(g){if(!g||g.local)return 0;ensureGymUpgrades(g);
 const roster=db.fighters.filter(f=>f.gymId===g.id&&!f.retired).length;
 return 500+gymTotalUpgradeLevels(g)*250+Math.max(0,roster-2)*100;}
function gymFacilitiesList(g){if(!g)return[];
 if(g.local)return [...(g.facilities||[])];
 ensureGymUpgrades(g);
 const base=gymFacilitiesFor(g.specialty);
 const ups=Object.entries(GYM_UPGRADES).filter(([k])=>g.upgrades[k]>0)
  .map(([k,u])=>`${u.facility} Lv${g.upgrades[k]}`);
 return [...new Set([...base,...ups])];}
function assessGymUpkeep(g,reason){
 if(!g||g.local)return null;ensureGymUpgrades(g);
 const week=db.settings?.week||1;
 if(g.lastUpkeepWeek===undefined)g.lastUpkeepWeek=week;
 const weeksDue=Math.max(0,week-g.lastUpkeepWeek);
 if(!weeksDue)return null;
 const due=gymUpkeepPerWeek(g)*weeksDue;
 const paid=Math.min(g.treasury||0,due);
 g.treasury=(g.treasury||0)-paid;g.lastUpkeepWeek=week;
 g.upkeepHistory=g.upkeepHistory||[];
 if(paid<due){g.arrears=(g.arrears||0)+weeksDue;g.arrearsAmount=(g.arrearsAmount||0)+(due-paid);
  g.upkeepHistory.unshift({week,due,paid,arrears:due-paid,at:new Date().toISOString()});
  wire(`🏟️ UPKEEP MISSED — ${g.name} paid ${money(paid)} of ${money(due)} weekly upkeep (${weeksDue} week${weeksDue===1?'':'s'}). Arrears ${money(g.arrearsAmount)}; facility boosts suspended until paid. Treasury ${money(g.treasury)}.`);
 }else{g.upkeepHistory.unshift({week,due,paid,at:new Date().toISOString()});
  wire(`🏟️ UPKEEP — ${g.name} paid ${money(due)} weekly upkeep (${weeksDue} week${weeksDue===1?'':'s'}, ${reason||'week rollover'}). Treasury ${money(g.treasury)}.`);}
 g.upkeepHistory=g.upkeepHistory.slice(0,12);saveDB();
 return{due,paid,weeksDue};}
function assessAllGymUpkeep(reason){let n=0;
 for(const g of db.gyms)if(!g.local&&assessGymUpkeep(g,reason))n++;return n;}
function payGymArrears(g){ensureGymUpgrades(g);
 if(!(g.arrearsAmount>0))return{paid:0,remaining:0};
 const paid=Math.min(g.treasury||0,g.arrearsAmount);
 g.treasury=(g.treasury||0)-paid;g.arrearsAmount-=paid;
 if(g.arrearsAmount<=0){g.arrears=0;g.arrearsAmount=0;
  wire(`🏟️ ARREARS CLEARED — ${g.name} paid ${money(paid)} upkeep arrears. Facility boosts back online. Treasury ${money(g.treasury)}.`);}
 return{paid,remaining:g.arrearsAmount};}
function gymUpgradesHtml(g,viewerFighter){
 if(!g||g.local)return '';
 ensureGymUpgrades(g);assessGymUpkeep(g,'gym check');
 const isOwner=viewerFighter&&g.ownerFighterId===viewerFighter.id;
 const upkeep=gymUpkeepPerWeek(g);
 const brand=gymBrand(g);
 return `<div class="card" id="upgrades"><h3>🏗️ ${esc(g.logo||'🏟️')} ${esc(g.name)} — Gym Upgrades</h3>
 <p>Treasury <b>${money(g.treasury)}</b> · Weekly upkeep <b>${money(upkeep)}</b> (base $500 + $250/upgrade level + $100/roster spot over 2)${g.arrearsAmount?` · <b>Arrears ${money(g.arrearsAmount)}</b> (${g.arrears} missed week${g.arrears===1?'':'s'}) — boosts suspended until paid`:''}</p>
 <p><b>Gym Rep ${stars(brand.stars)} — brand trust.</b> ${brand.equipmentDiscount?`Equipment vendor discount <b>${brand.equipmentDiscount}%</b> · `:''}Sponsor score +${brand.sponsorPts} from brand · signing-bonus cap ${money(brand.signingCap)} · free-agent pull ${brand.attraction}${brand.scoutBonus?' · scouting peek +1 Film Room level from brand':''}. Stars come from wins, roster Rep/Fans, facilities, sponsor and retention; they cool on missed upkeep, departures, sponsor term ending, or 3+ winless weeks (upgrades slow cooling).</p>
 ${Object.entries(GYM_UPGRADES).map(([key,u])=>{const lvl=g.upgrades[key]||0,next=lvl<3?gymUpgradeCost(g,key):null,list=lvl<3?GYM_UPGRADE_COSTS[lvl]:null;
  return `<div class="slotrow"><span>${u.icon} <b>${esc(u.name)}</b> Lv${lvl}/3<br><span class="muted">${lvl?esc(u.boosts[lvl-1]):'Not built'}${next?` · Next: ${esc(u.boosts[lvl])}`:' · Maxed'}${next&&next<list?` · brand discount: <s>${money(list)}</s> ${money(next)}`:''}</span></span>
  ${isOwner&&next?`<form method="post" action="/gym-upgrade"><input type="hidden" name="track" value="${key}"><button class="btn small" ${(g.treasury||0)<next?'disabled':''}>Upgrade ${money(next)}</button></form>`:`<b>${next?money(next):'MAX'}</b>`}</div>`;}).join('')}
 ${isOwner&&g.arrearsAmount?`<form method="post" action="/gym-upkeep"><button class="btn small">Pay arrears ${money(Math.min(g.treasury||0,g.arrearsAmount))} from treasury</button></form>`:''}
 <p class="muted">Owner spends treasury; boosts apply to gym owner + signed members. Upkeep assessed on week rollover. Miss it and boosts suspend until arrears clear.</p></div>`;}

/* ---------- Rep / Gym Rep / Fans economy (rebuild, Dec 24) ----------
   Fighter Rep = star power (heat, soft-decays; Legacy Rep permanent).
   Gym Rep = brand trust (stars). Fans = audience money (peak tracked,
   loyal core = 50% of peak). Rankings stay Elo-only: Rep/Fans break
   card and title-shot ties, they never move a ranking. */
const DAY_MS=864e5;
function ensureFighterEconomy(f){
 if(!f)return f;
 f.reputation=Math.max(0,Math.round(f.reputation||0));
 f.fans=Math.max(0,Math.round(f.fans||0));
 if(f.legacyRep===undefined)f.legacyRep=f.reputation;
 f.legacyRep=Math.max(f.legacyRep||0,f.reputation);
 f.peakFans=Math.max(f.peakFans||0,f.fans);
 if(!f.lastActiveAt)f.lastActiveAt=f.createdAt||new Date().toISOString();
 return f;}
function touchActivity(f,at){if(!f)return;ensureFighterEconomy(f);
 f.lastActiveAt=at||new Date().toISOString();
 f.decayAnchorAt=f.lastActiveAt;f.repDecayWeeks=0;f.fanDecayWeeks=0;}
function addRep(f,amt,opts={}){if(!f||!amt)return f?.reputation||0;
 ensureFighterEconomy(f);
 f.reputation=Math.max(0,(f.reputation||0)+amt);
 const legacyAmt=opts.legacyAmt!==undefined?opts.legacyAmt:Math.max(0,amt);
 if(legacyAmt>0)f.legacyRep=(f.legacyRep||0)+legacyAmt;
 f.legacyRep=Math.max(f.legacyRep||0,f.reputation);
 if(opts.activity!==false&&amt>0)touchActivity(f);
 return f.reputation;}
function addFans(f,amt,opts={}){if(!f||!amt)return f?.fans||0;
 ensureFighterEconomy(f);
 f.fans=Math.max(0,(f.fans||0)+amt);
 f.peakFans=Math.max(f.peakFans||0,f.fans);
 if(opts.activity)touchActivity(f);
 return f.fans;}
/* Soft decay: 14 quiet days free, then -1 Rep/week; Fans churn
   2%/week after 7 quiet days down to loyal core (50% of peak).
   Legacy Rep never decays. Idempotent per activity anchor. */
function applyRepFanDecay(now=Date.now()){
 let changed=0;
 for(const f of db.fighters){
  if(f.retired)continue;ensureFighterEconomy(f);
  const anchor=Date.parse(f.lastActiveAt||f.createdAt||0)||now;
  if(f.decayAnchorAt!==f.lastActiveAt){f.decayAnchorAt=f.lastActiveAt;f.repDecayWeeks=f.repDecayWeeks||0;f.fanDecayWeeks=f.fanDecayWeeks||0;}
  const quiet=now-anchor;
  const repWeeks=quiet>14*DAY_MS?Math.floor((quiet-14*DAY_MS)/(7*DAY_MS))+1:0;
  while((f.repDecayWeeks||0)<repWeeks){f.repDecayWeeks=(f.repDecayWeeks||0)+1;
   if((f.reputation||0)>0){f.reputation--;changed++;}}
  const fanWeeks=quiet>7*DAY_MS?Math.floor((quiet-7*DAY_MS)/(7*DAY_MS))+1:0;
  const core=Math.ceil((f.peakFans||0)*0.5);
  while((f.fanDecayWeeks||0)<fanWeeks){f.fanDecayWeeks=(f.fanDecayWeeks||0)+1;
   if((f.fans||0)>core){f.fans=Math.max(core,(f.fans||0)-Math.max(1,Math.ceil((f.fans||0)*0.02)));changed++;}}}
 if(changed)saveDB();
 return changed;}
function merchPriceFor(f){return repTier(f).merchPrice;}
function starPower(f){return (f?.reputation||0)+Math.round((f?.fans||0)/50);}
/* Gym brand perks from stars. Equipment discount is vendor pricing
   on the Training Equipment track; brand also deepens scouting at
   4+ stars, caps free-agency signing bonuses, and pulls free agents. */
function gymBrand(g){
 if(!g||g.local)return{stars:2.5,sponsorPts:50,equipmentDiscount:0,scoutBonus:0,signingCap:5000,attraction:50};
 recomputeGymRep(g);
 const starsV=g.reputation||0.5;
 const roster=db.fighters.filter(f=>f.gymId===g.id&&!f.retired);
 const fans=roster.reduce((a,f)=>a+(f.fans||0),0);
 return{stars:starsV,
  sponsorPts:Math.round(starsV*20),
  equipmentDiscount:starsV>=4.5?20:starsV>=4?15:starsV>=3?10:starsV>=2?5:0,
  scoutBonus:starsV>=4?1:0,
  signingCap:Math.round(2500+starsV*2500),
  attraction:Math.round(starsV*20+fans/100+(g.sponsor?15:0)+gymTotalUpgradeLevels(g)*2)};}
function gymUpgradeCost(g,key){
 ensureGymUpgrades(g);const lvl=g.upgrades[key]||0;
 if(lvl>=3)return null;
 const list=GYM_UPGRADE_COSTS[lvl];
 if(key!=='equipment')return list;
 const d=gymBrand(g).equipmentDiscount;
 return Math.round(list*(100-d)/100/100)*100;}
/* Title-shot tiebreak: ranking (Elo) picks the contender pool,
   Rep breaks the tie among near-equal contenders. Rep alone never
   jumps a fighter over a clearly higher-ranked contender. */
function titleContender(list,champ){
 const cands=list.filter(f=>f!==champ);
 if(!cands.length)return null;
 const best=cands[0],bestElo=best.elo||1000;
 const pool=cands.slice(0,4).filter(f=>(bestElo-(f.elo||1000))<=25);
 return pool.slice().sort((a,b)=>((b.reputation||0)-(a.reputation||0))||((b.elo||1000)-(a.elo||1000)))[0]||best;}
const eloSort=(a,b)=>((b.elo||1000)-(a.elo||1000))||String(a.createdAt||'').localeCompare(String(b.createdAt||''))||String(a.name).localeCompare(String(b.name));
/* Ranking protection, slight (Jay, Dec 25): Elo moves by opponent
   strength so the title path stays major. Beat somebody ranked
   above you = big jump (up to +34). Farm somebody far below =
   small gain (+10 floor), so nobody climbs by picking on the
   bottom. Lose to somebody above you = small drop (-8 floor);
   lose to somebody below you = real drop (to -26). Equal Elo is
   the old neighbourhood: about +24 / -18. Finish adds 2 either
   way. Draw nudges toward the underdog. Top 4 in a division is
   the title path: Week 5 contender/callout, Week 6 title card,
   #1 vs the top contender (Rep breaks near ties only). */
function eloDeltaFor(result,myElo,oppElo,finish){
 const me=myElo||1000,opp=oppElo||1000;
 const expected=1/(1+Math.pow(10,-(me-opp)/400));
 if(result==='W')return Math.max(10,Math.min(34,Math.round(48*(1-expected))+(finish?2:0)));
 if(result==='L')return -Math.max(8,Math.min(26,Math.round(36*expected)+(finish?2:0)));
 return Math.max(-6,Math.min(6,Math.round(12*(0.5-expected))));}
const TITLE_PATH_SIZE=4;
function proDivisionList(division){
 return db.fighters.filter(f=>!f.retired&&f.division===division
  &&(f.pro||(f.proWins||0)+(f.proLosses||0)+(f.proDraws||0)>0)).sort(eloSort);}
function titlePathFor(division){return proDivisionList(division).slice(0,TITLE_PATH_SIZE);}
function projectedTitleMatch(division){
 const list=proDivisionList(division);
 if(list.length<2)return null;
 const top=list[0],contender=titleContender(list,top);
 return contender?{top,contender,path:list.slice(0,TITLE_PATH_SIZE)}:null;}


/* ---------- FXP shop: Fighter Exposure is spendable ----------
   Jay to Dyl (24 FXP, Dec 24): FXP rolls out with gym upgrades and
   spends on training boosts, scouting, merch and sponsor attention.
   Every item below is a real effect, charged server-side, ledgered on
   the fighter. Scouting stays gym-only (weakness peek rule): an FXP
   deep report only deepens your own gym's film peek by one level. */
const FXP_SHOP={
 'training-credit':{name:'Training Credit',icon:'🎟️',cost:6,effect:'+1 Training Credit now. Your first 3 daily sessions boost attributes FREE. A credit buys ONE EXTRA attribute-boosting session past those 3, as long as your energy covers it. Free +1 every 6h otherwise.'},
 'training-boost':{name:'Training Boost',icon:'🏋️',cost:8,effect:'Banked boost: your next training session gains +1 extra on the chosen attribute. (Boost = bigger gain. Credit = one extra session past your free 3.)'},
 'scout-report':{name:'Deep Scout Report',icon:'🔍',cost:8,effect:'Gym feature: deepens your gym film peek on one target by +1 Film Room level (weakness stays gym-only).'},
 'merch-drop':{name:'Merch Drop',icon:'🖼️',cost:10,effect:'Exposure merch push: +1 merch sale, +25 Fans (plus Branding bonus).'},
 'gym-fund':{name:'Gym Upgrade Fund',icon:'🏗️',cost:10,effect:'Convert exposure to $1,000 gym treasury toward facility upgrades. Owner or signed member.'},
 'sponsor-spotlight':{name:'Sponsor Spotlight',icon:'💰',cost:12,effect:'+25 Sponsor Wars score banked for your gym (consumed when a sponsor claims it) and +15 Fans now. Owner or signed member.'}};
/* ALL FXP Shop items stay locked until the fighter owns a gym or is
   signed to one (Jay, Dec 24). FXP still earns/banks meanwhile. */
const FXP_GYM_LOCKED=new Set(Object.keys(FXP_SHOP));
function fxpShopHtml(f){
 const bal=f.fxp||0,access=gymScoutAccess({id:f.userId});
 const targets=db.fighters.filter(x=>!x.retired&&x.id!==f.id).sort((a,b)=>(b.elo||1000)-(a.elo||1000));
 return `<div class="card gold" id="fxp-shop"><h3>🎲 FXP Shop — Fighter Exposure, spendable</h3>
 ${access?'':'<p><b>🔒 Lock until Own/Signed</b> — the whole FXP Shop unlocks when you own a gym or sign with one. Your FXP keeps banking meanwhile.</p>'}<p>Balance <b>${bal} FXP</b> · Credits ${f.credits||0} (1 = 1 extra session past your free 3) · Boosts ${f.fxpTrainingBoosts||0}</p>
 ${f.trainingCreditEveryoneGift?`<p>🎁 <b>+10 Training Credits</b> on your fighter. 1 credit = 1 extra session.</p>`:''}
 ${f.trainingCreditGift?`<p>🎁 <b>Training Credits added.</b> 1 credit = 1 extra session.</p>`:''}
 ${f.lastFxpPurchase?`<p>✅ Last purchase: <b>${esc(f.lastFxpPurchase.label)}</b> — ${esc(f.lastFxpPurchase.detail)} (${f.lastFxpPurchase.cost} FXP)</p>`:''}
 ${Object.entries(FXP_SHOP).map(([key,it])=>{const locked=!access;
  return `<div class="slotrow fxp-row"><span class="fxp-copy">${it.icon} <b>${esc(it.name)}</b> — ${it.cost} FXP${locked?' 🔒':''}<br><span class="muted">${esc(it.effect)}${locked?' <b>🔒 Lock until Own/Signed</b> — own a gym or sign with one to unlock.':''}</span></span>
 <form class="fxp-form" method="post" action="/fxp-shop"><input type="hidden" name="item" value="${key}">
 ${key==='scout-report'?`<select name="targetId" required ${locked?'disabled':''}>${locked?'<option>🔒 Lock until Own/Signed</option>':targets.map(t=>`<option value="${t.id}">${esc(t.name)} · ${esc(t.division)}</option>`).join('')}</select>`:''}
 <button class="btn small" ${bal<it.cost||locked?'disabled':''}>${locked?'🔒 Lock until Own/Signed':'Buy '+it.cost+' FXP'}</button></form></div>`;}).join('')}
 ${(f.fxpLedger||[]).length?`<p class="muted">Recent FXP spends: ${f.fxpLedger.slice(0,5).map(x=>esc(x.label)+' −'+x.cost).join(' · ')}</p>`:''}
 </div>`;}

/* ---------- Gym-only scouting peek ----------
   Fighter weakness is NOT public. Only a pro gym owner or signed gym
   member can peek (their gym's film work). Local Gym independents,
   logged-out visitors and the public see style/record/Rep tier only.
   Film Room upgrades deepen the peek. */
function gymScoutAccess(user){
 const me=fighterOf(user);if(!me)return null;
 const gym=db.gyms.find(g=>!g.local&&(g.ownerFighterId===me.id||
  (me.gymId===g.id&&hasActiveContract(me))));
 if(!gym)return null;
 const brand=gymBrand(gym);
 return{me,gym,role:gym.ownerFighterId===me.id?'owner':'member',brand,
  filmLevel:Math.min(3,gymUpgradeLevel(gym,'film')+brand.scoutBonus)};}
function weakAttrs(f,n=3){return ALL_ATTRS.map(a=>({a,v:f.attrs?.[a]??30}))
 .sort((x,y)=>x.v-y.v).slice(0,n);}
function scoutSuggestion(f){const w=weakGroup(f);
 return{Striking:'Pressure the pocket, target head — make them strike going backward.',
  Grappling:'Wrestle-heavy: takedowns and top control, test their escapes.',
  Clinch:'Force the clinch: control, knees and body work inside.',
  'Defense & Movement':'Combinations to the head — they do not move or block well.',
  Conditioning:'Pressure pace, target body and legs — drag them late.'}[w]||'Attack the weak group early.';}
function contractFightsLeft(f){if(!f.contract||['expired','completed','owner'].includes(f.contract.status))return 0;
 return Math.max(0,f.contract.fightsLeft??f.contract.fights??PRO_CONTRACT_FIGHTS);}
const hasActiveContract=f=>!!f.contract&&!['expired','completed','owner'].includes(f.contract.status)
 &&contractFightsLeft(f)>0&&f.gymId===f.contract.gymId;
function isProFreeAgent(f){if(!f.pro||f.retired||ownsGym(f)||hasActiveContract(f))return false;
 if(f.auctionPool||f.auctionPendingGym)return false; /* Christmas losers: silent auction, never free agency */
 if(f.giftedGym&&!f.giftedGymClaimed)return false; /* winner branding their gifted gym, not on the market */
 if(f.freeAgent===true)return true;
 return f.freeAgent===undefined&&(f.gymId===1||!db.gyms.some(g=>g.id===f.gymId&&!g.local));}
function proStatusLabel(f){
 if(ownsGym(f))return 'Pro · Gym Owner';
 if(f.giftedGym&&!f.giftedGymClaimed)return 'Pro · Gifted Gym Winner';
 if(hasActiveContract(f))return `Pro · Under Contract (${contractFightsLeft(f)}/${PRO_CONTRACT_FIGHTS} fights left)`;
 if(f.auctionPool)return 'Pro · Silent Auction Pool';
 if(f.auctionPendingGym)return 'Pro · Auction Assigned (gym keys pending)';
 if(f.independentPro)return 'Independent Pro · No Gym (yet)';
 if(isProFreeAgent(f))return 'Pro Free Agent';
 if(f.pro)return 'Pro';
 const j=regionalJourney(f);
 return j.complete?'Regional · Pro Application Ready':`Regional Newcomer (${j.bouts}/${REGIONAL_JOURNEY_BOUTS} journey bouts)`;}
/* Card placement status (Jay, Dec 26): a slot label must say who
   is actually in the bout — Owner, Signed (under contract) or
   Independent Pro. Spider Webb is SIGNED to Carpenter's Elite,
   not an owner, so Tee vs Spider is Owner vs Signed, never
   "Owners vs Owners". */
function fighterCardStatus(f){
 if(!f)return 'Regional';
 if(ownsGym(f))return 'Owner';
 if(hasActiveContract(f))return 'Signed';
 if(f.pro)return 'Independent';
 return 'Regional';}
function boutStatusLabel(a,b){return fighterCardStatus(a)+' vs '+fighterCardStatus(b);}
function placementSlotLabel(base,a,b){return base+' — '+boutStatusLabel(a,b);}
function relabelBoutPlacement(bt){
 if(!bt||bt.result||bt.proWalkon||bt.walkonUndercard||bt.level==='regional')return false;
 const a=db.fighters.find(f=>f.id===bt.aId),b=db.fighters.find(f=>f.id===bt.bId);
 if(!a||!b||!a.pro||!b.pro)return false;
 let base=String(bt.slot||'Pro Bout')
  .replace(/\s*—\s*(Owners vs Owners|Draftees vs Draftees|Owner|Signed|Independent|Regional)(\s+vs\s+(Owner|Signed|Independent|Regional))?$/,'')
  .replace(/^(Owners|Draftees) Preliminaries$/,'Preliminaries')
  .replace(/^Owners vs Owners( \d+)?$/,'Pro Bout$1')
  .replace(/^Draftees vs Draftees( \d+)?$/,'Pro Bout$1');
 if(/lonely pro/i.test(base))return false;
 const next=placementSlotLabel(base,a,b);
 if(next===bt.slot)return false;
 bt.slot=next;bt.statusLabel=boutStatusLabel(a,b);return true;}
/* Boot relabel: fix labels on already-booked unrun cards in place
   — order, schedule, instance and hype/bets/viewers untouched. */
function maybeRelabelCardPlacements(){
 const changed=[];
 for(const card of [db.card,db.wednesdayCard,db.midweekCard])
  for(const bt of card?.bouts||[])
   if(relabelBoutPlacement(bt))changed.push(bt.slot+': '+bt.aName+' vs '+bt.bName);
 if(!changed.length)return false;
 wire('🏷️ CARD LABELS FIXED — placement now says who is actually fighting: Owner, Signed or Independent. '+changed.join(' · ')+'. Matchups, order and schedule unchanged: /card');
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='card-placement-labels';}
 audit('system','card placement labels relabeled: '+changed.join(' · '));
 saveDB();return true;}
function removeFromGymRosters(f){for(const g of db.gyms)g.roster=(g.roster||[]).filter(id=>id!==f.id);}

/* ---------- Career celebrations: pro contract + gym keys ----------
   Signing a professional contract and receiving gym keys are career
   achievements, not paperwork. Each gets a full-screen ceremony page
   (confetti, tale of the moment), a League Wire + Discord
   congratulations, a permanent legacy achievement + Legacy points
   (first time only, with a Rep/Fans celebration bonus so it cannot be
   farmed by re-signing), a dashboard/profile badge, and an entry on
   the fighter's career milestone timeline. Fighters signed while
   offline (auction close, draft, founder-approved gym) get an unseen
   ceremony banner on their dashboard until they walk through it. */
function ensureCareer(f){if(!f)return f;
 f.celebrations=f.celebrations||[];f.milestones=f.milestones||[];
 f.legacyAchievements=f.legacyAchievements||[];f.legacyPoints=f.legacyPoints||0;return f;}
function addMilestone(f,kind,label,detail,at){ensureCareer(f);
 const m={id:nid(),kind,label,detail:detail||'',at:at||new Date().toISOString()};
 f.milestones.unshift(m);f.milestones=f.milestones.slice(0,60);return m;}
function unlockLegacyAchievement(f,key,label,icon,detail,legacyPoints,at){ensureCareer(f);
 if(f.legacyAchievements.some(a=>a.key===key))return false;
 f.legacyAchievements.unshift({key,label,icon,detail,legacyPoints,at:at||new Date().toISOString()});
 f.legacyPoints=(f.legacyPoints||0)+legacyPoints;return true;}
function createCelebration(f,kind,data={}){ensureCareer(f);
 const c={id:nid(),kind,fighterId:f.id,at:data.at||new Date().toISOString(),
  seenAt:data.seenAt||null,firstTime:!!data.firstTime,
  gymId:data.gymId||null,gymName:data.gymName||'',gymLogo:data.gymLogo||'🏟️',
  gymColor:data.gymColor||'#f5c542',specialty:data.specialty||'',
  signingBonus:data.signingBonus||0,source:data.source||'',detail:data.detail||'',
  repBonus:data.repBonus||0,fanBonus:data.fanBonus||0,legacyPoints:data.legacyPoints||0};
 f.celebrations.unshift(c);f.celebrations=f.celebrations.slice(0,30);return c;}
function celebrateProContract(f,gym,opts={}){
 const bonus=opts.signingBonus||0,at=opts.at||new Date().toISOString();
 const first=unlockLegacyAchievement(f,'first-pro-contract','Professional Contract Signed','✍️',
  `First professional contract: ${gym.name}, ${PRO_CONTRACT_FIGHTS} fights, ${PRO_GYM_CUT}% gym cut.`,25,at);
 const repBonus=first?5:0,fanBonus=first?100:25;
 if(repBonus)addRep(f,repBonus);addFans(f,fanBonus,{activity:true});
 addMilestone(f,'pro-contract',first?'✍️ Signed first professional contract':'✍️ Signed professional contract',
  `${gym.name} · ${PRO_CONTRACT_FIGHTS}-fight contract · ${PRO_GYM_CUT}% of purse to gym treasury${bonus?` · ${money(bonus)} signing bonus`:''}${opts.detail?` · ${opts.detail}`:''}`,at);
 const c=createCelebration(f,'pro-contract',{at,firstTime:first,gymId:gym.id,gymName:gym.name,
  gymLogo:gym.logo||'🏟️',gymColor:gym.color||'#f5c542',specialty:gym.specialty||'',
  signingBonus:bonus,source:opts.source||'',detail:opts.detail||'',repBonus,fanBonus,legacyPoints:first?25:0});
 if(!opts.quiet){
  const txt=`🎉✍️ CONGRATULATIONS — ${f.name} has signed a PROFESSIONAL CONTRACT with ${gym.logo||'🏟️'} ${gym.name}! ${PRO_CONTRACT_FIGHTS} fights, ${PRO_GYM_CUT}% of purse to the gym treasury${bonus?`, ${money(bonus)} signing bonus`:''}. ${first?'A first pro contract is a career milestone: legacy achievement unlocked, +5 Rep, +100 Fans. The Regional road paid off — welcome to the professional ranks.':'Back under contract and back to work.'} Ceremony: /celebration/${c.id}`;
  wire(txt);
  discordEvent('pro_promotion',f,`🎉✍️ CONGRATULATIONS — ${f.name} signed a professional contract with ${gym.logo||'🏟️'} ${gym.name}! ${PRO_CONTRACT_FIGHTS} fights${bonus?`, ${money(bonus)} signing bonus`:''}. ${first?'Legacy achievement unlocked. ':''}Welcome to the pros!`,['Pro Fighter',gymRoleName(gym)].filter(Boolean));}
 return c;}
function celebrateGymKeys(f,g,opts={}){
 const at=g.keysHandedOverAt||opts.at||new Date().toISOString();
 const first=unlockLegacyAchievement(f,'gym-keys','Gym Owner — Keys in Hand','🔑',
  `Received the keys to ${g.name} (${g.specialty}), $50,000 founding treasury.`,50,at);
 const repBonus=first?10:0,fanBonus=first?250:0;
 if(repBonus)addRep(f,repBonus);if(fanBonus)addFans(f,fanBonus,{activity:true});
 addMilestone(f,'gym-keys','🔑 Received the keys — gym owner',
  `${g.logo||'🏟️'} ${g.name} · owner-elected ${g.specialty} specialty · $50,000 founding treasury${opts.gifted?' · gifted Christmas Card gym, no $75k gate':' · earned ownership'}`,at);
 const c=createCelebration(f,'gym-keys',{at,firstTime:first,gymId:g.id,gymName:g.name,
  gymLogo:g.logo||'🏟️',gymColor:g.color||'#f5c542',specialty:g.specialty||'',
  source:opts.gifted?'christmas-gifted-gym':'earned-gym-ownership',
  detail:opts.detail||'',repBonus,fanBonus,legacyPoints:first?50:0});
 g.celebrationId=c.id;
 if(!opts.quiet){
  const txt=`🎉🔑 KEYS HANDOVER — CONGRATULATIONS ${f.name}! The keys to ${g.logo||'🏟️'} ${g.name} are officially in hand. ${opts.gifted?'Won on the Christmas Card and branded their way':'Earned the hard way'}: owner-elected ${g.specialty} specialty (the keys are theirs — changeable anytime), $50,000 founding stake in treasury${opts.escrow?` (${money(opts.escrow)} silent-auction escrow held, ${money(g.treasury)} available)`:''}. Legacy achievement unlocked: Gym Owner — Keys in Hand (+10 Rep, +250 Fans). ${opts.tail||'Recruiting open.'} Ceremony: /celebration/${c.id}`;
  wire(txt);
  discordEvent('major_fight',f,`🎉🔑 KEYS HANDOVER — Congratulations ${f.name}! ${g.logo||'🏟️'} ${g.name} is open, owner-elected ${g.specialty} gym, treasury funded. A gym of their own. Discord role ${gymRoleName(g)} created on approval and syncing to owner + signed fighter.`,['Gym Owner','Head Coach','Pro Fighter',gymRoleName(g)].filter(Boolean));
  discordEvent('pro_promotion',f,`⬆️ PRO PROMOTION — ${f.name} is now a professional gym owner with ${g.logo||'🏟️'} ${g.name}.`,['Pro Fighter','Gym Owner',gymRoleName(g)].filter(Boolean));}
 return c;}
/* Existing signed fighters / owners from before ceremonies existed:
   backfill the achievement, badge and timeline quietly (seen, no
   bonus, no wire) so their career record is complete. */
function backfillCelebrations(f){if(!f)return f;ensureCareer(f);
 const owned=db.gyms.find(g=>!g.local&&g.ownerFighterId===f.id);
 if(owned&&!f.legacyAchievements.some(a=>a.key==='gym-keys')){
  const at=owned.keysHandedOverAt||f.createdAt||new Date().toISOString();
  celebrateGymKeys(f,owned,{quiet:true,at});
  f.celebrations[0].seenAt=at;f.celebrations[0].repBonus=0;f.celebrations[0].fanBonus=0;}
 else if(hasActiveContract(f)&&!f.legacyAchievements.some(a=>a.key==='first-pro-contract')){
  const gym=db.gyms.find(g=>g.id===f.contract.gymId);
  if(gym){const at=f.contract.at||f.createdAt||new Date().toISOString();
   celebrateProContract(f,gym,{quiet:true,at,signingBonus:f.contract.signingBonus||0,source:f.contract.source||''});
   f.celebrations[0].seenAt=at;f.celebrations[0].repBonus=0;f.celebrations[0].fanBonus=0;}}
 return f;}
function celebrationBadgesHtml(f){backfillCelebrations(f);
 const out=[];
 if(f.legacyAchievements.some(a=>a.key==='gym-keys'))out.push(chip('🔑 Gym Owner — Keys in Hand','gold'));
 if(f.legacyAchievements.some(a=>a.key==='first-pro-contract'))out.push(chip('✍️ Pro Contract Signed','gold'));
 if(f.legacyPoints)out.push(chip('🏛️ '+f.legacyPoints+' Legacy pts'));
 return out.join('');}
function careerTimelineHtml(f){backfillCelebrations(f);
 if(!f.milestones.length&&!f.legacyAchievements.length)return '';
 return `<section class="card gold" id="career-timeline"><h2>🏛️ Career Milestones &amp; Legacy Achievements</h2>
 ${f.legacyAchievements.length?`<div class="chips">${f.legacyAchievements.map(a=>chip(a.icon+' '+esc(a.label)+' · +'+a.legacyPoints+' Legacy pts','gold')).join('')}</div>
 <p class="muted">Legacy achievements are permanent — they survive retirement and count toward the Hall of Fame. Legacy points: <b>${f.legacyPoints||0}</b> · Legacy Rep <b>${f.legacyRep||f.reputation||0}</b>.</p>`:''}
 <div class="timeline">${f.milestones.map(m=>`<div class="slotrow"><span><b>${esc(m.label)}</b><br><span class="muted">${esc(m.detail)}</span></span><b>${new Date(m.at).toLocaleDateString('en-US',{timeZone:TZ,month:'short',day:'numeric',year:'numeric'})}</b></div>`).join('')}</div></section>`;}
function unseenCelebrationHtml(f){backfillCelebrations(f);
 const c=f.celebrations.find(x=>!x.seenAt);if(!c)return '';
 return `<div class="card gold ceremony-banner"><h2>${c.kind==='gym-keys'?'🎉🔑 The keys are yours!':'🎉✍️ Professional contract signed!'}</h2>
 <p><b>Congratulations, ${esc(f.name)}.</b> ${c.kind==='gym-keys'?`You are the owner of ${esc(c.gymLogo)} ${esc(c.gymName)}.`:`You signed with ${esc(c.gymLogo)} ${esc(c.gymName)}.`} Walk through your ceremony — this one goes on your career record forever.</p>
 <p><a class="btn big" href="/celebration/${c.id}">🎉 Enter the ceremony</a></p></div>`;}
function ceremonyPage(user,f,c){
 const keys=c.kind==='gym-keys',isOwner=user&&f.userId===user.id;
 const date=new Date(c.at).toLocaleDateString('en-US',{timeZone:TZ,weekday:'long',month:'long',day:'numeric',year:'numeric'});
 const confetti=Array.from({length:90},(_,i)=>`<i style="left:${(i*37+c.id*13)%100}%;animation-delay:${((i*17)%40)/10}s;animation-duration:${2.6+((i*11)%20)/10}s;background:${['#f5c542','#ff5a2a','#37e08b','#2ea6ff','#ffffff',c.gymColor][i%6]}"></i>`).join('');
 return layout(keys?'Keys Handover Ceremony':'Pro Contract Ceremony',user,`
 <section class="ceremony" style="--gym:${esc(c.gymColor)}">
 <div class="confetti" aria-hidden="true">${confetti}</div>
 <p class="eyebrow">${keys?'🔑 Keys Handover Ceremony':'✍️ Professional Contract Ceremony'} · ${date}</p>
 <div class="ceremony-fighter">${pixelSVG(f,260)}${ovrRing(f)}</div>
 <h1 class="ceremony-title">🎉 Congratulations,<br>${esc(f.name)}!</h1>
 ${keys?`<p class="ceremony-lead">The keys to <b>${esc(c.gymLogo)} ${esc(c.gymName)}</b> are officially in your hand.</p>
 <p class="ceremony-sub">Not a template. Not a loan. <b>Your gym.</b> Owner-elected <b>${esc(c.specialty)}</b> specialty, <b>$50,000 founding treasury</b>, your name on the door. Every fighter who walks in now walks into your house.</p>`
 :`<p class="ceremony-lead">You have signed a <b>professional contract</b> with <b>${esc(c.gymLogo)} ${esc(c.gymName)}</b>.</p>
 <p class="ceremony-sub">${c.firstTime?'The Regional road, the walk-ons, the grind — it all led here. You are a professional fighter now, and nobody can take that line off your career record.':'Back under contract. The work continues, and so does the legacy.'}</p>`}
 <div class="ceremony-card">
  <div class="slotrow"><span>Fighter</span><b>${esc(f.name)} · ${esc(f.division)} · ${esc(f.style)}</b></div>
  <div class="slotrow"><span>${keys?'Gym':'Signed with'}</span><b>${esc(c.gymLogo)} ${esc(c.gymName)}${c.specialty?' · '+esc(c.specialty):''}</b></div>
  ${keys?`<div class="slotrow"><span>Founding treasury</span><b>$50,000</b></div>
  <div class="slotrow"><span>Your role</span><b>Owner · Head Coach · Pro Fighter</b></div>`
  :`<div class="slotrow"><span>Contract</span><b>${PRO_CONTRACT_FIGHTS} fights · ${PRO_GYM_CUT}% of purse to gym treasury</b></div>
  ${c.signingBonus?`<div class="slotrow"><span>Signing bonus</span><b>${money(c.signingBonus)}</b></div>`:''}
  <div class="slotrow"><span>After fight ${PRO_CONTRACT_FIGHTS}</span><b>Re-sign or independent market</b></div>`}
  ${c.detail?`<div class="slotrow"><span>How it happened</span><b>${esc(c.detail)}</b></div>`:''}
  ${c.firstTime?`<div class="slotrow"><span>🏛️ Legacy achievement unlocked</span><b>${keys?'🔑 Gym Owner — Keys in Hand':'✍️ Professional Contract Signed'} · +${c.legacyPoints} Legacy pts</b></div>`:''}
  ${(c.repBonus||c.fanBonus)?`<div class="slotrow"><span>Celebration bonus</span><b>${c.repBonus?'+'+c.repBonus+' Rep ':''}${c.fanBonus?'+'+c.fanBonus+' Fans':''}</b></div>`:''}
  <div class="slotrow"><span>Career record</span><b>${splitRecordText(f)} · OVR ${f.ovr} · Legacy Rep ${f.legacyRep||f.reputation||0}</b></div>
 </div>
 <p class="ceremony-sub">This moment is on your <b>career milestone timeline</b> forever${c.firstTime?' — legacy achievements survive retirement and count toward the Hall of Fame':''}.</p>
 ${isOwner&&!c.seenAt?`<form method="post" action="/celebration/${c.id}/seen"><button class="btn huge">${keys?'🔑 Take the keys — enter my gym':'✍️ Enter the professional ranks'}</button></form>`
 :`<p><a class="btn big" href="/dashboard">My fighter</a> <a class="btn ghost big" href="/gyms">🏟️ Gyms</a> <a class="btn ghost big" href="/fighter/${f.id}">Career record</a></p>`}
 </section>
 ${careerTimelineHtml(f)}`);}

function signFighterToGym(f,gym,source,opts={}){
 if(!f||!gym||f.retired)return null;
 if(gymRosterFull(gym,f.id))return null; /* max 2 per gym: owner + one signed */
 removeFromGymRosters(f);f.gymId=gym.id;f.pro=true;f.freeAgent=false;delete f.freeAgentAt;delete f.independentPro;
 f.contract={gymId:gym.id,fights:PRO_CONTRACT_FIGHTS,fightsLeft:PRO_CONTRACT_FIGHTS,fightsCompleted:0,
  cut:PRO_GYM_CUT,status:'active',source:source||'free-agency',at:new Date().toISOString(),
  signingBonus:opts.signingBonus||0};
 gym.roster=[...new Set([...(gym.roster||[]),f.id])];
 const celebration=celebrateProContract(f,gym,{signingBonus:opts.signingBonus||0,quiet:!!opts.quiet,
  source:source||'free-agency',detail:opts.detail||''});
 f.contract.celebrationId=celebration.id;return f.contract;}
function releaseFighterToFreeAgency(f,reason){
 const oldGym=db.gyms.find(g=>!g.local&&g.id===f.gymId);
 if(oldGym){oldGym.departures=(oldGym.departures||0)+1;oldGym.lastDepartureAt=new Date().toISOString();}
 removeFromGymRosters(f);f.gymId=1;f.pro=true;f.freeAgent=true;f.freeAgentAt=new Date().toISOString();
 if(f.contract)f.contract={...f.contract,status:'completed',fightsLeft:0,completedAt:new Date().toISOString(),endReason:reason||'contract complete'};
 return f;}
function flushContractExpiry(f){if(!f?.contractExpiryPending)return;const gymName=f.contractExpiryPending;
 delete f.contractExpiryPending;
 const txt=`🤝 CONTRACT COMPLETE — ${f.name} finished their ${PRO_CONTRACT_FIGHTS}-fight deal with ${gymName} and is a Pro free agent. Re-sign with a gym or stay on the independent market.`;
 wire(txt);discordEvent('major_fight',f,txt,['Pro Fighter']);}
function countContractFight(f,kind,level){
 /* Only official Pro card bouts burn a contract fight: Wednesday
    Draftee grind and Saturday Pro card. Regional undercard, legacy
    callout smoke and gym tournament never burn one. A 3-fight deal
    at one card bout a week runs about half a season. */
 if(level==='regional'||kind==='regional'||kind==='gym-tournament'||kind==='callout'||!hasActiveContract(f))return;
 const gym=gymOf(f);f.contract.fightsLeft=contractFightsLeft(f)-1;
 f.contract.fightsCompleted=(f.contract.fightsCompleted||0)+1;
 if(f.contract.fightsLeft<=0){const gymName=gym.name;
  releaseFighterToFreeAgency(f,'3-fight contract complete');f.contractExpiryPending=gymName;}}

/* ---------- Christmas silent auction (replaces free agency for losers) ----------
   Opens the moment Christmas winners are announced, closes 12 hours
   later (admin can close early). The losers are the pool (6 at a
   12-fighter card); the winners (6) bid and are never in the pool.
   Jay Dec 25 rules lock:
   - OFFICIAL OWNERS FIRST: a winner must claim their keys (submit
     Name, Logo, Color and elect Specialty on the dashboard, gym
     launched) before they can bid. Pending winners cannot bid, and
     any sealed bid placed while pending is voided/refunded.
   - FIRST MAX BID CLAIMS: the first official gym to bid the $5,000
     maximum instantly claims that fighter — off the board, escrow
     paid as signing bonus, signed on the spot. No bid war, nobody
     can outbid a max claim. Other sealed bids on that fighter (and
     the claiming gym's bids on anyone else) refund immediately.
   - PAUSE + RESET RESUME (Jay Dec 25): bids paused while winners
     find the gym claim/customize form. Auction RESUMES Fri Dec 25
     12:30 PM CT / 1:30 PM ET with a FULL RESET: every previous bid
     is wiped and all sealed escrow refunded to gym treasuries, then
     bidding runs a fresh 12 hours from the resume (closes 12:30 AM
     CT Dec 26). Official owners only, $500 minimum, first $5,000
     max bid wins that fighter outright. Signed instant claims
     already completed stand (contract signed, bonus paid).
   - ONE FIGHTER AT A TIME (Jay Dec 25): an owner may hold only ONE
     active sealed bid. They are locked to that fighter until they
     are beaten, claim him at max, or the window closes — no bidding
     a second fighter meanwhile. Lower bid AMOUNTS stay sealed
     (nobody sees another gym's amount), but the moment a bid is
     BEATEN (a higher bid lands, or an equal bid was already leading
     — earliest wins ties) its escrow returns to that gym treasury
     IMMEDIATELY and that owner is free to bid again. A bid placed
     at/below the current leader is beaten on arrival: escrow taken
     and returned in the same breath, never held. Only the current
     leader per fighter stays sealed; leaders settle at close.
     $500 min, $500 steps, escrow held from gym treasury the moment
     a leading bid is placed. Raising your own leading bid is the
     only update — no lowering (no bait-and-drop).
   - Strictly one fighter per gym: a gym that instant-claimed cannot
     bid again. At close, highest remaining sealed bids win first
     (ties: earliest bid, then higher-Rep owner); unbid/unmatched
     fighters auto-assign to remaining gyms at the $500 minimum so
     every gym leaves with a fighter (signs on keys handover if that
     owner is still pending). Winning bid is the signing bonus on a
     3-fight, 10%-cut contract. Losing escrow refunds to treasury. */
const AUCTION_MIN=500,AUCTION_MAX=5000,AUCTION_STEP=500,AUCTION_HOURS=12;
/* Jay Dec 25: auction resumes 12:30 PM CT / 1:30 PM ET with bids
   reset. Env override exists only so smoke tests can time-travel. */
const AUCTION_RESUME_AT=Date.parse(process.env.UVC_AUCTION_RESUME_AT||'2026-12-25T18:30:00Z');
const auctionResumeText=()=>'12:30 PM CT / 1:30 PM ET today (Fri Dec 25)';
const auctionGymForOwner=ownerId=>db.gyms.find(g=>!g.local&&g.ownerFighterId===ownerId)||null;
/* Official owner = keys actually claimed: gym launched with the
   winner's own Name, Logo, Color and elected Specialty. A gifted
   winner who has not submitted those yet is PENDING and cannot bid. */
const auctionOfficialGym=ownerId=>{const g=auctionGymForOwner(ownerId);
 return (g&&g.name&&g.logo&&g.color&&g.specialty&&g.keysHandedOverAt)?g:null;};
const auctionOpen=()=>!!db.auction&&db.auction.status==='open';
const auctionPaused=()=>auctionOpen()&&!!db.auction.bidsPaused;
const auctionAssignmentForOwner=ownerId=>(db.auction?.assignments||[]).find(x=>x.ownerFighterId===ownerId)||null;
const auctionAssignmentForFighter=fighterId=>(db.auction?.assignments||[]).find(x=>x.fighterId===fighterId)||null;
function refundAuctionBid(bid,reason){
 if(!bid||bid.status!=='sealed')return false;
 bid.status='refunded';bid.refundedAt=new Date().toISOString();bid.refundReason=reason||'refunded';
 const gym=auctionGymForOwner(bid.ownerFighterId);
 if(bid.escrowFunded&&gym)gym.treasury=(gym.treasury||0)+bid.amount;
 return true;}
/* Pending winners cannot bid: void any sealed bid from an owner who
   has not claimed official keys yet (escrow refunded if funded). */
function enforceAuctionOwnerGate(){
 const a=db.auction;if(!a||a.status!=='open'||a.bidsPaused)return 0;let voided=0;
 for(const bid of a.bids){
  if(bid.status==='sealed'&&!auctionOfficialGym(bid.ownerFighterId)){
   if(refundAuctionBid(bid,'void — owner had not claimed official gym keys'))voided++;}}
 return voided;}
/* Leader per fighter: highest amount, earliest bid wins ties (then
   higher-Rep owner, matching close). Only the leader stays sealed. */
const auctionBidRank=(x,y)=>(y.amount-x.amount)||(Date.parse(x.at)-Date.parse(y.at))
 ||(((db.fighters.find(f=>f.id===y.ownerFighterId)?.reputation)||0)
   -((db.fighters.find(f=>f.id===x.ownerFighterId)?.reputation)||0))||(x.id-y.id);
const auctionLeaderBid=fighterId=>(db.auction?.bids||[])
 .filter(b=>b.status==='sealed'&&b.fighterId===fighterId)
 .slice().sort(auctionBidRank)[0]||null;
const auctionActiveBidForOwner=ownerId=>(db.auction?.bids||[])
 .find(b=>b.status==='sealed'&&b.ownerFighterId===ownerId)||null;
/* Self-heal to the one-bid / beaten-refund rules (legacy bids placed
   before the lock): an owner holding several sealed bids keeps the
   one that is currently leading its fighter for the most money (or
   their earliest if none leads); the rest refund immediately. Then
   every non-leader per fighter is beaten — escrow back immediately.
   Returns how many bids were refunded. No-op while paused/closed. */
function enforceAuctionOneBidBeaten(){
 const a=db.auction;if(!a||a.status!=='open'||a.bidsPaused)return 0;
 let refunded=enforceAuctionOwnerGate();
 const byOwner={};
 for(const bid of a.bids)if(bid.status==='sealed')
  (byOwner[bid.ownerFighterId]=byOwner[bid.ownerFighterId]||[]).push(bid);
 for(const ownerId of Object.keys(byOwner)){
  const mine=byOwner[ownerId];if(mine.length<2)continue;
  const leading=mine.filter(b=>auctionLeaderBid(b.fighterId)?.id===b.id)
   .sort((x,y)=>(y.amount-x.amount)||(Date.parse(x.at)-Date.parse(y.at))||(x.id-y.id));
  const keep=leading[0]||mine.slice()
   .sort((x,y)=>(Date.parse(x.at)-Date.parse(y.at))||(x.id-y.id))[0];
  for(const bid of mine)if(bid.id!==keep.id&&bid.status==='sealed')
   if(refundAuctionBid(bid,'one fighter at a time — extra active bid refunded, escrow returned immediately'))refunded++;}
 const fighterIds=[...new Set(a.bids.filter(b=>b.status==='sealed').map(b=>b.fighterId))];
 for(const fighterId of fighterIds){
  const leader=auctionLeaderBid(fighterId);if(!leader)continue;
  for(const bid of a.bids)
   if(bid.status==='sealed'&&bid.fighterId===fighterId&&bid.id!==leader.id)
    if(refundAuctionBid(bid,'bid beaten — escrow returned to gym treasury immediately'))refunded++;}
 return refunded;}
/* One-bid/beaten-refund announcement, exactly once while the auction
   is open and unpaused (settings flag, League Wire -> Discord with
   @Fighter ping). Also self-heals any legacy multi/beaten bids. */
function maybeQueueAuctionOneBidAnnouncement(){
 if(!auctionOpen()||auctionPaused())return false;
 if(Date.now()>=Date.parse(db.auction.closesAt))return false;
 const healed=enforceAuctionOneBidBeaten();
 if(db.settings.auctionOneBidAnnouncedAt){if(healed)saveDB();return false;}
 db.settings.auctionOneBidAnnouncedAt=new Date().toISOString();
 const a=db.auction;
 wire(`🔨 @Fighter AUCTION BIDDING LOCKED IN — One fighter at a time: each official owner can hold only ONE active bid, locked to that fighter until beaten, max-claimed, or the window closes ${auctionClosesText(a)}. If your bid is BEATEN, your escrow comes straight back to your gym treasury immediately and you are free to bid again — no money held hostage. First ${money(AUCTION_MAX)} max bid still secures the fighter outright, signed on the spot. Bid amounts stay sealed; only the current leader per fighter is held, and leaders settle when the window wraps. ${money(AUCTION_MIN)} minimum, one fighter per gym. Bid at /auction.`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='auction-one-bid-beaten-refund';}
 audit('system','auction one-bid/beaten-refund announcement queued @Fighter'+(healed?' ('+healed+' legacy bids refunded)':''));saveDB();return true;}
/* Instant max claim: escrow for bid.amount is already out of the
   gym treasury. Fighter is off the board and signed NOW; every other
   sealed bid on this fighter, and this gym's sealed bids on anyone
   else (one fighter per gym), refunds immediately. */
function claimAuctionFighter(owner,gym,fighter,bid){
 const a=db.auction,now=new Date().toISOString();
 bid.status='claimed';bid.claimedAt=now;bid.gymId=gym.id;bid.escrowFunded=true;
 for(const other of a.bids){
  if(other.id!==bid.id&&other.status==='sealed'&&(other.fighterId===fighter.id||other.ownerFighterId===owner.id))
   refundAuctionBid(other,other.fighterId===fighter.id?'fighter instant-claimed at max bid':'claiming gym already has its one fighter');}
 fighter.purse=(fighter.purse||0)+bid.amount; /* signing bonus paid */
 fighter.auctionPool=false;fighter.freeAgent=false;delete fighter.freeAgentAt;
 fighter.auctionPendingGym=false;
 const asg={ownerFighterId:owner.id,fighterId:fighter.id,amount:bid.amount,bidId:bid.id,
  auto:false,instant:true,gymId:gym.id,ownerName:owner.name,fighterName:fighter.name,
  gymName:gym.name,at:now};
 fighter.auctionAssignment={ownerFighterId:owner.id,gymId:gym.id,amount:bid.amount,
  auto:false,instant:true,at:now};
 a.assignments=a.assignments||[];a.assignments.push(asg);
 signFighterToGym(fighter,gym,'christmas-silent-auction',{signingBonus:bid.amount,
  detail:'Instant-claimed in the Christmas silent auction — first max bid, off the board, one fighter per gym'});
 wire(`🔨💥 INSTANT CLAIM — ${gym.logo||'🏟️'} ${gym.name} bid the ${money(AUCTION_MAX)} MAX first and ${fighter.name} is OFF THE BOARD, signed on the spot: ${money(bid.amount)} signing bonus, ${PRO_CONTRACT_FIGHTS}-fight, ${PRO_GYM_CUT}%-cut contract. No bid war — a max claim cannot be outbid. Other sealed bids on ${fighter.name} refunded immediately. Remaining leaders stay sealed until close — beaten bids refund the moment they are beaten.`);
 return asg;}
/* A max bid placed sealed before this rule existed still counts as
   first-to-max: settle earliest official max bids in bid order. */
function settleInstantMaxBids(){
 const a=db.auction;if(!a||a.status!=='open'||a.bidsPaused)return 0;let claimed=0;
 const maxBids=a.bids.filter(b=>b.status==='sealed'&&b.amount>=AUCTION_MAX)
  .slice().sort((x,y)=>(Date.parse(x.at)-Date.parse(y.at))||(x.id-y.id));
 for(const bid of maxBids){
  if(bid.status!=='sealed')continue;
  const owner=db.fighters.find(f=>f.id===bid.ownerFighterId);
  const fighter=db.fighters.find(f=>f.id===bid.fighterId);
  const gym=auctionOfficialGym(bid.ownerFighterId);
  if(!owner||!fighter||!gym||!fighter.auctionPool)continue;
  if(auctionAssignmentForOwner(owner.id)||auctionAssignmentForFighter(fighter.id)||gymRosterFull(gym))continue;
  if(!bid.escrowFunded){gym.treasury=(gym.treasury||0)-bid.amount;bid.escrowFunded=true;bid.gymId=gym.id;}
  claimAuctionFighter(owner,gym,fighter,bid);claimed++;}
 return claimed;}
/* Rules-lock announcement, exactly once on boot while the auction is
   open (settings flag, League Wire -> Discord with @Fighter ping,
   same pattern as the card-moved announcement). Also enforces the
   owner gate and settles any pre-rule sealed max bid first. */
function maybeQueueAuctionRulesAnnouncement(){
 if(!auctionOpen()||auctionPaused())return false;
 enforceAuctionOwnerGate();settleInstantMaxBids();
 if(db.settings.auctionOwnerGateAnnouncedAt)return false;
 if(Date.now()>=Date.parse(db.auction.closesAt))return false;
 db.settings.auctionOwnerGateAnnouncedAt=new Date().toISOString();
 const a=db.auction;
 const official=a.ownerIds.filter(id=>auctionOfficialGym(id)).length;
 wire(`🔨 @Fighter AUCTION RULES LOCKED — Official owners first: Christmas winners must CLAIM THEIR KEYS (Name, Logo, Color + elect your Specialty on your dashboard) before bidding. Pending winners cannot bid (${official} of ${a.ownerIds.length} gyms official so far). First official gym to bid the ${money(AUCTION_MAX)} MAX instantly claims that fighter — off the board, signed on the spot, no bid war. One fighter at a time per owner — if your bid is beaten, escrow returns to your treasury immediately and you can bid again. Lower amounts stay sealed, leaders settle at close ${auctionClosesText(a)} (12 hours through the night CT). One fighter per gym. Bid at /auction.`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='auction-owner-gate-instant-max';}
 audit('system','auction owner-gate/instant-max announcement queued @Fighter');saveDB();return true;}

/* Winners who have not claimed official keys yet (Name, Logo, Color
   + Specialty). These are the people the pause is for. */
function auctionPendingOwners(){
 if(db.auction&&(db.auction.ownerIds||[]).length)
  return db.auction.ownerIds.map(id=>db.fighters.find(f=>f.id===id)).filter(Boolean)
   .filter(o=>!auctionOfficialGym(o.id));
 return db.fighters.filter(f=>!f.retired&&f.giftedGym&&!f.giftedGymClaimed&&!ownsGym(f));}
const isPendingGymWinner=f=>!!f&&(((db.auction?.ownerIds||[]).includes(f.id)&&!auctionOfficialGym(f.id))
 ||(f.giftedGym&&!f.giftedGymClaimed&&!ownsGym(f)));
const auctionSealedBids=()=>(db.auction?.bids||[]).filter(b=>b.status==='sealed');
/* Pause bidding NOW: existing sealed bids/escrow held untouched and
   the close clock freezes until an admin resumes (resume pushes
   closesAt out by the paused span, so nobody loses bidding time). */
function pauseAuctionBids(reason){
 const a=db.auction;if(!a||a.status!=='open'||a.bidsPaused)return false;
 a.bidsPaused=true;a.pausedAt=new Date().toISOString();
 a.pauseReason=reason||'gym owners claiming/customizing their gyms';
 const pending=auctionPendingOwners();
 wire(`⏸️🔨 @Fighter AUCTION BIDS PAUSED — nobody can bid right now. Existing bids are HELD exactly as placed (sealed bids and escrow untouched, ${auctionSealedBids().length} sealed bid${auctionSealedBids().length===1?'':'s'} held) and the 12-hour close clock is paused too, so nobody loses time. Winners: claim and customize your gym NOW — tap Fighter (dashboard), scroll to CLAIM YOUR GYM, then Step 1 Gym Name, Step 2 Logo, Step 3 Color, Step 4 Specialty, and submit "hand me the keys": /dashboard#claim-gym. Still pending keys: ${pending.map(f=>f.name).join(' · ')||'none — all winners official'}. Bidding resumes once owners are official. Auction: /auction.`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='auction-bids-paused';}
 audit('system','auction bids paused — existing bids held, close clock frozen');saveDB();return true;}
/* Boot pause, exactly once (settings flag): Jay paused bids Dec 25
   because winners could not find how to change/customize their gym.
   The flag means an admin resume is never re-paused by a reboot. */
function maybeQueueAuctionPauseAnnouncement(){
 if(!auctionOpen()||db.auction.resetAt||Date.now()>=AUCTION_RESUME_AT)return false;
 if(db.settings.auctionBidsPauseAnnouncedAt)return false;
 db.settings.auctionBidsPauseAnnouncedAt=new Date().toISOString();
 return pauseAuctionBids('winners claiming/customizing their gyms');}
/* RESET + RESUME (Jay Dec 25): wipe every previous bid, refund all
   sealed escrow to gym treasuries, unpause, and run a fresh 12
   hours from the resume moment. Previous bid records are archived
   on a.previousBids for audit; the live board starts empty. Signed
   instant claims already completed stand. Announces @Fighter. */
function performAuctionResetResume(source){
 const a=db.auction;if(!a||a.status!=='open')return false;
 if(a.resetAt&&source!=='admin')return false;
 let refunded=0,escrowTotal=0;
 for(const bid of a.bids){
  if(bid.status!=='sealed')continue;
  if(bid.escrowFunded)escrowTotal+=bid.amount;
  if(refundAuctionBid(bid,'reset — auction restarted fresh at resume, escrow refunded'))refunded++;}
 a.previousBids=(a.previousBids||[]).concat(a.bids||[]);a.bids=[];
 const resumeMs=source==='admin'?Date.now():AUCTION_RESUME_AT;
 a.bidsPaused=false;a.pausedAt=null;a.pauseReason=null;
 a.resumedAt=new Date(Math.max(resumeMs,Date.now())).toISOString();
 a.closesAt=new Date(resumeMs+AUCTION_HOURS*3600e3).toISOString();
 a.resetAt=new Date().toISOString();a.resetSource=source||'scheduled';
 a.resetRefundedBids=refunded;a.resetRefundedEscrow=escrowTotal;
 db.settings.auctionResetResumeAnnouncedAt=a.resetAt;
 db.settings.auctionOwnerGateAnnouncedAt=db.settings.auctionOwnerGateAnnouncedAt||a.resetAt;
 db.settings.auctionOneBidAnnouncedAt=db.settings.auctionOneBidAnnouncedAt||a.resetAt;
 const official=a.ownerIds.filter(id=>auctionOfficialGym(id)).length;
 wire(`🔨▶️ @Fighter AUCTION RESET + BIDDING OPEN — fresh start, all previous bids wiped and ${refunded} sealed bid${refunded===1?'':'s'} refunded (${money(escrowTotal)} escrow back to gym treasuries). OFFICIAL OWNERS ONLY (keys claimed: Name, Logo, Color + Specialty; ${official} of ${a.ownerIds.length} gyms official — pending winners claim keys first, they cannot bid). ${money(AUCTION_MIN)} minimum. First official gym to bid the ${money(AUCTION_MAX)} MAX wins that fighter OUTRIGHT — off the board, signed on the spot, no bid war. ONE FIGHTER AT A TIME per owner: you hold one active bid, locked to that fighter until beaten, max-claimed, or close — and if your bid is beaten your escrow returns to your treasury IMMEDIATELY so you can bid again. Lower amounts stay sealed, leaders settle at close ${auctionClosesText(a)} (12 hours from resume). One fighter per gym. Bid at /auction.`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='auction-reset-resumed';}
 audit('system',`auction reset + resumed (${a.resetSource}) — ${refunded} bids refunded ${money(escrowTotal)}, closes ${a.closesAt}`);saveDB();return true;}
/* Scheduled reset-resume: before 12:30 PM CT keep bids paused and
   announce the plan once; at/after 12:30 PM CT reset + open. Called
   on boot, every 15s, and on every request, so it fires on time
   even if nobody is looking at the site. Exactly once (resetAt). */
function maybeAuctionResetResume(){
 const a=db.auction;if(!auctionOpen()||a.resetAt)return false;
 if(Date.now()>=AUCTION_RESUME_AT)return performAuctionResetResume('scheduled');
 if(!a.bidsPaused){a.bidsPaused=true;a.pausedAt=new Date().toISOString();
  a.pauseReason='auction reset — resumes '+auctionResumeText();}
 if(db.settings.auctionResetResumeScheduledAnnouncedAt){saveDB();return false;}
 db.settings.auctionResetResumeScheduledAnnouncedAt=new Date().toISOString();
 const official=a.ownerIds.filter(id=>auctionOfficialGym(id)).length;
 wire(`⏸️🔨 @Fighter AUCTION RESET + RESUME ${auctionResumeText().toUpperCase()} — bids stay paused until then, winners claim/customize your gyms NOW (Fighter dashboard, Step 1 Name, Step 2 Logo, Step 3 Color, Step 4 Specialty: /dashboard#claim-gym). At resume ALL previous bids reset and sealed escrow refunds to gym treasuries — clean board. Then: OFFICIAL OWNERS ONLY (${official} of ${a.ownerIds.length} gyms official so far), ${money(AUCTION_MIN)} minimum, first ${money(AUCTION_MAX)} max bid wins the fighter outright, one fighter at a time per owner (beaten bid = escrow back immediately), 12 hours from resume. One fighter per gym. Auction: /auction.`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='auction-reset-resume-scheduled';ev.scheduledFor=new Date(AUCTION_RESUME_AT).toISOString();}
 audit('system','auction reset-resume scheduled announcement queued @Fighter');saveDB();return true;}
function resumeAuctionBids(){
 const a=db.auction;if(!a||a.status!=='open'||!a.bidsPaused)return false;
 return performAuctionResetResume('admin');}
/* Obvious claim/customize card for dashboard, home and auction:
   numbered steps, one huge button straight to the form, and the
   pending-winners list so everyone can see who still needs keys. */
function gymClaimStepsHtml(me){
 const pending=auctionPendingOwners(),mine=isPendingGymWinner(me);
 if(!mine&&!auctionPaused())return '';
 const official=db.auction?(db.auction.ownerIds||[]).length-pending.length:null;
 return `<section class="card gold claim-keys" id="claim-keys-steps">
 <p class="eyebrow">🔑 Gym owners — do this now</p>
 <h2>${mine?'🔑 Claim &amp; customize YOUR gym':'🔑 Winners still claiming their gyms'}</h2>
 ${auctionPaused()?`<p><b>⏸️ Auction bids are PAUSED — reset + resume ${auctionResumeText()}.</b> All previous bids will reset and sealed escrow refunds at resume, then a fresh 12 hours. Official owners only, ${money(AUCTION_MIN)} minimum, first ${money(AUCTION_MAX)} max bid wins outright.</p>`:''}
 <ol class="claim-steps">
 <li><b>Tap the big button below</b> — it takes you straight to the claim form on your dashboard.</li>
 <li><b>Step 1 — Gym Name:</b> type the name you want on the door.</li>
 <li><b>Step 2 — Logo:</b> pick your logo emoji.</li>
 <li><b>Step 3 — Color:</b> tap the color box and pick your gym color.</li>
 <li><b>Step 4 — Specialty:</b> pick your gym strength (Striking, Grappling, Clinch, Defense &amp; Movement, Conditioning, Counter Fighting or Submission).</li>
 <li><b>Submit “hand me the keys”</b> — keys hand over on the spot and you are an official owner.</li>
 </ol>
 ${mine?'<p><a class="btn huge" style="width:100%;min-height:64px" href="/dashboard#claim-gym">🔑 CLAIM MY GYM — NAME · LOGO · COLOR · SPECIALTY</a></p>'
  :me&&db.auction&&(db.auction.ownerIds||[]).includes(me.id)?'<p>✅ <b>You are an official owner.</b> Sit tight — bidding resumes once the pending winners claim their keys.</p>':''}
 <h3>🔑 Pending winners — keys not claimed yet (${pending.length}${official!=null?' · '+official+' official':''})</h3>
 ${pending.length?pending.map(o=>`<div class="slotrow"><span><b>${esc(o.name)}</b> <span class="muted">🔑 keys pending — claim Name, Logo, Color + Specialty</span></span><b>pending</b></div>`).join('')
  :'<p>✅ Every winner is an official owner.</p>'}
 </section>`;}
function auctionClosesText(a=db.auction){if(!a)return'';
 return new Date(a.closesAt).toLocaleString('en-US',{timeZone:TZ,weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' CT'+(a.bidsPaused?' (close clock PAUSED)':'');}
function openChristmasAuction(winners,losers,nowIso){
 if(db.auction&&(db.auction.status==='open'||db.auction.status==='closed'))return db.auction;
 const opensAt=nowIso||new Date().toISOString();
 const closesAt=new Date(Date.parse(opensAt)+AUCTION_HOURS*3600e3).toISOString();
 for(const f of winners){f.auctionOwner=true;f.auctionPool=false;}
 for(const f of losers){f.pro=true;f.freeAgent=false;delete f.freeAgentAt;
  f.auctionPool=true;f.auctionPendingGym=false;removeFromGymRosters(f);f.gymId=1;}
 db.auction={id:nid(),kind:'christmas-silent-auction',status:'open',opensAt,closesAt,
  minBid:AUCTION_MIN,maxBid:AUCTION_MAX,step:AUCTION_STEP,hours:AUCTION_HOURS,
  ownerIds:winners.map(f=>f.id),poolIds:losers.map(f=>f.id),bids:[],assignments:[],bidsPaused:false,pausedAt:null,pauseReason:null,totalPausedMs:0,
  closedAt:null,closeReason:null};
 const a=db.auction;
 wire(`🔨 SILENT AUCTION OPEN — No free agency for Christmas Card losers. The ${losers.length} losers (${losers.map(f=>f.name).join(' · ')||'none'}) are the auction pool for the ${winners.length} new gyms. OFFICIAL OWNERS FIRST: winners must claim their keys (Name, Logo, Color + elect Specialty) before bidding — pending winners cannot bid. First official gym to bid the ${money(AUCTION_MAX)} MAX instantly claims that fighter off the board, signed on the spot, no bid war. One fighter at a time per owner: lower bids (${money(AUCTION_MIN)} minimum, ${money(AUCTION_STEP)} increments, escrow held from gym treasury) keep amounts sealed, a beaten bid refunds escrow immediately, and leaders settle at close ${auctionClosesText(a)} (12 hours). One fighter per gym. Winning bid is the fighter's signing bonus on a ${PRO_CONTRACT_FIGHTS}-fight, ${PRO_GYM_CUT}%-cut contract. Bid at /auction.`);
 return a;}
function placeAuctionBid(owner,fighter,amount){
 const a=db.auction;
 if(!a||a.status!=='open')return{ok:false,error:'The silent auction is not open.'};
 if(a.bidsPaused)return{ok:false,error:'⏸️ Auction bids are PAUSED — auction resets and resumes '+auctionResumeText()+'. All previous bids reset and sealed escrow refunds at resume. Winners: claim/customize your gym first (dashboard, Step 1 Name, Step 2 Logo, Step 3 Color, Step 4 Specialty). Official owners only, '+money(AUCTION_MIN)+' minimum, first '+money(AUCTION_MAX)+' max bid wins outright.'};
 if(Date.now()>=Date.parse(a.closesAt)){closeChristmasAuction('12 hours elapsed',true);
  return{ok:false,error:'The silent auction just closed (12 hours elapsed). Results are on the auction page.'};}
 enforceAuctionOneBidBeaten();
 if(!owner||!a.ownerIds.includes(owner.id))
  return{ok:false,error:'Only the Christmas Card winners / new gym owners can bid. Gym owners are not in the pool.'};
 const gym=auctionOfficialGym(owner.id);
 if(!gym)return{ok:false,error:'Claim your keys first — submit your gym Name, Logo and Color and elect your Specialty on your dashboard to become an official owner. Pending winners cannot bid in the silent auction.'};
 if(auctionAssignmentForOwner(owner.id))
  return{ok:false,error:'Your gym already has its one auction fighter. One fighter per gym — no more bids.'};
 if(gymRosterFull(gym))
  return{ok:false,error:gym.name+' roster is FULL ('+GYM_ROSTER_MAX+' max — owner + one signed fighter). No room to bid.'};
 if(!fighter||!a.poolIds.includes(fighter.id)||!fighter.auctionPool||auctionAssignmentForFighter(fighter.id))
  return{ok:false,error:'That fighter is off the board — already claimed or not in the silent auction pool.'};
 amount=Math.round(+amount||0);
 if(amount<AUCTION_MIN||amount>AUCTION_MAX||amount%AUCTION_STEP!==0)
  return{ok:false,error:`Bids are purse money from gym treasury: ${money(AUCTION_MIN)} minimum, ${money(AUCTION_MAX)} maximum, in ${money(AUCTION_STEP)} increments. A ${money(AUCTION_MAX)} max bid instantly claims the fighter.`};
 const existing=a.bids.find(b=>b.ownerFighterId===owner.id&&b.fighterId===fighter.id&&b.status==='sealed');
 /* ONE FIGHTER AT A TIME: an active bid on anyone else locks you to
    that fighter until beaten (escrow back immediately), max claim,
    or close. No second fighter, not even at max. */
 const otherBid=a.bids.find(b=>b.ownerFighterId===owner.id&&b.fighterId!==fighter.id&&b.status==='sealed');
 if(otherBid){const other=db.fighters.find(f=>f.id===otherBid.fighterId);
  return{ok:false,error:`One fighter at a time — your active bid is on ${other?.name||'another fighter'} (${money(otherBid.amount)} escrow held). Raise that bid, max-claim him, or wait: if you are beaten your escrow returns immediately and you are free to bid on ${fighter.name}.`};}
 if(existing&&amount<=existing.amount)
  return{ok:false,error:`Your ${money(existing.amount)} bid on ${fighter.name} is already the leading sealed bid — escrow held. Bids only go up: raise it, or bid the ${money(AUCTION_MAX)} max to claim him outright.`};
 const delta=amount-(existing?existing.amount:0);
 if(delta>(gym.treasury||0))
  return{ok:false,error:`${gym.name} treasury (${money(gym.treasury)}) cannot cover the extra ${money(delta)} escrow. Lower the bid.`};
 const leader=existing?null:auctionLeaderBid(fighter.id);
 gym.treasury=(gym.treasury||0)-delta; /* escrow out of treasury now */
 const now=new Date().toISOString();
 let bid;
 if(existing){existing.amount=amount;existing.updatedAt=now;existing.at=now;
  existing.gymId=gym.id;existing.escrowFunded=true;bid=existing;}
 else{bid={id:nid(),ownerFighterId:owner.id,gymId:gym.id,fighterId:fighter.id,
  amount,status:'sealed',escrowFunded:true,at:now,updatedAt:now};
  a.bids.push(bid);}
 if(amount>=AUCTION_MAX){ /* first max bid claims instantly, no bid war */
  const assignment=claimAuctionFighter(owner,gym,fighter,bid);
  return{ok:true,bid,updated:!!existing,claimed:true,assignment};}
 if(leader&&amount<=leader.amount){
  /* Beaten on arrival (lower, or equal but later — earliest wins
     ties): escrow returned immediately, owner free to bid again. */
  refundAuctionBid(bid,'bid beaten — escrow returned to gym treasury immediately');
  return{ok:false,beaten:true,bid,error:`Bid beaten — a higher (or earlier equal) sealed bid already leads on ${fighter.name}. Your ${money(amount)} escrow has been returned to ${gym.name} treasury immediately. Bid higher on ${fighter.name}, max-claim him at ${money(AUCTION_MAX)}, or pick another fighter.`};}
 /* New leader: the beaten leader's escrow returns immediately. */
 let beatenRefunded=0;
 if(leader&&leader.status==='sealed'
  &&refundAuctionBid(leader,'bid beaten — escrow returned to gym treasury immediately'))beatenRefunded++;
 return{ok:true,bid,updated:!!existing,claimed:false,leading:true,beatenRefunded};}
function closeChristmasAuction(reason,force=false){
 const a=db.auction;
 if(!a||a.status!=='open')return a||null;
 if(!force&&Date.now()<Date.parse(a.closesAt))return null;
 if(a.bidsPaused){a.bidsPaused=false;a.pausedAt=null;a.pauseReason=null;} /* admin close ends the pause and settles held bids */
 const ownerRep=id=>db.fighters.find(f=>f.id===id)?.reputation||0;
 const ownerElo=id=>db.fighters.find(f=>f.id===id)?.elo||1000;
 /* Window wrapped: one-bid/beaten cleanup first (beaten escrow back
    immediately), max claims settle, then only leaders remain sealed
    and settle here. */
 enforceAuctionOneBidBeaten();settleInstantMaxBids();
 const sealed=a.bids.filter(b=>b.status==='sealed').slice().sort(auctionBidRank);
 const assignments=(a.assignments||[]).slice(); /* instant max claims already signed */
 const usedOwners=new Set(assignments.map(x=>x.ownerFighterId));
 const usedFighters=new Set(assignments.map(x=>x.fighterId));
 for(const bid of sealed){
  if(usedOwners.has(bid.ownerFighterId)||usedFighters.has(bid.fighterId))continue;
  if(gymRosterFull(auctionOfficialGym(bid.ownerFighterId)))continue; /* max 2 per gym */
  usedOwners.add(bid.ownerFighterId);usedFighters.add(bid.fighterId);
  assignments.push({ownerFighterId:bid.ownerFighterId,fighterId:bid.fighterId,
   amount:bid.amount,bidId:bid.id,auto:false});}
 /* Unbid/unmatched: auto-assign remaining fighters to remaining gyms
    at the $500 minimum, strongest remaining fighter to highest-Rep
    remaining owner, so every gym leaves with exactly one fighter. */
 const leftOwners=a.ownerIds.filter(id=>!usedOwners.has(id)&&!gymRosterFull(auctionOfficialGym(id)))
  .sort((x,y)=>(ownerRep(y)-ownerRep(x))||(ownerElo(y)-ownerElo(x)));
 const leftFighters=a.poolIds.filter(id=>!usedFighters.has(id))
  .map(id=>db.fighters.find(f=>f.id===id)).filter(Boolean)
  .sort((x,y)=>((y.elo||1000)-(x.elo||1000))||((y.reputation||0)-(x.reputation||0)));
 for(let i=0;i<Math.min(leftOwners.length,leftFighters.length);i++){
  const ownerId=leftOwners[i],fighter=leftFighters[i],gym=auctionGymForOwner(ownerId);
  const bid={id:nid(),ownerFighterId:ownerId,gymId:gym?gym.id:null,fighterId:fighter.id,
   amount:AUCTION_MIN,status:'sealed',escrowFunded:false,auto:true,
   at:new Date().toISOString(),updatedAt:new Date().toISOString()};
  a.bids.push(bid);
  assignments.push({ownerFighterId:ownerId,fighterId:fighter.id,
   amount:AUCTION_MIN,bidId:bid.id,auto:true});}
 const winBidIds=new Set(assignments.map(x=>x.bidId));
 for(const bid of a.bids){
  if(bid.status!=='sealed')continue;
  if(winBidIds.has(bid.id)){bid.status=bid.auto?'auto-assigned':'winning';continue;}
  bid.status='refunded';
  const gym=auctionGymForOwner(bid.ownerFighterId);
  if(bid.escrowFunded&&gym){gym.treasury=(gym.treasury||0)+bid.amount;bid.refundedAt=new Date().toISOString();}}
 for(const asg of assignments){
  if(asg.instant)continue; /* already paid + signed at max claim */
  const fighter=db.fighters.find(f=>f.id===asg.fighterId);
  const owner=db.fighters.find(f=>f.id===asg.ownerFighterId);
  const bid=a.bids.find(b=>b.id===asg.bidId);
  const gym=auctionGymForOwner(asg.ownerFighterId);
  asg.gymId=gym?gym.id:null;asg.ownerName=owner?.name||'Gym owner';
  asg.fighterName=fighter?.name||'Fighter';asg.gymName=gym?gym.name:null;
  if(!fighter)continue;
  fighter.purse=(fighter.purse||0)+asg.amount; /* signing bonus paid */
  fighter.auctionPool=false;fighter.freeAgent=false;delete fighter.freeAgentAt;
  fighter.auctionAssignment={ownerFighterId:asg.ownerFighterId,gymId:asg.gymId,
   amount:asg.amount,auto:!!asg.auto,at:new Date().toISOString()};
  if(gym){
   if(bid&&!bid.escrowFunded){gym.treasury=(gym.treasury||0)-asg.amount;bid.escrowFunded=true;bid.gymId=gym.id;}
   const signedNow=signFighterToGym(fighter,gym,'christmas-silent-auction',{signingBonus:asg.amount,detail:'Won in the Christmas silent auction — sealed bid revealed at close, one fighter per gym'});
   fighter.auctionPendingGym=!signedNow; /* roster full (max 2): signs when a spot opens */
  }else{
   fighter.auctionPendingGym=true; /* signs the moment owner claims keys */
   discordEvent('pro_promotion',fighter,`🔨 AUCTION ASSIGNED — ${fighter.name} is assigned to ${owner?.name||'a Christmas winner'}'s gym for a ${money(asg.amount)} signing bonus, ${PRO_CONTRACT_FIGHTS}-fight, ${PRO_GYM_CUT}%-cut contract on keys handover.`,['Pro Fighter']);}}
 a.assignments=assignments;a.status='closed';
 a.closedAt=new Date().toISOString();a.closeReason=reason||'12 hours elapsed';
 const lines=assignments.map(x=>`${x.fighterName} → ${x.gymName||x.ownerName+' (keys pending)'} ${money(x.amount)}${x.instant?' (instant max claim)':x.auto?' (auto-assigned at minimum)':''}`).join(' · ');
 wire(`🔨 SILENT AUCTION CLOSED (${a.closeReason}) — Window wrapped, leading bids settle and are revealed. One fighter per gym, every winning amount paid to the fighter as a signing bonus on a ${PRO_CONTRACT_FIGHTS}-fight, ${PRO_GYM_CUT}%-cut contract: ${lines||'no assignments'}. Losing escrow refunded to gym treasuries.`);
 return a;}
function checkAuctionExpiry(){
 if(auctionOpen()&&!auctionPaused()&&Date.now()>=Date.parse(db.auction.closesAt)){
  closeChristmasAuction('12 hours elapsed',true);saveDB();return true;}
 return false;}
/* Keys handover settlement: an auto-assigned fighter whose owner was
   still pending at close signs the moment keys hand over. (Sealed
   bids require official keys up front, so no reserved escrow should
   exist; any legacy unfunded winning bid still settles here.) Safe
   to call for any new gym; no-ops without an auction. */
function settleAuctionOnGymLaunch(gym){
 const a=db.auction;if(!a||!gym)return{escrow:0,signed:[]};
 let escrow=0;const signed=[];
 for(const bid of a.bids){
  if(bid.ownerFighterId!==gym.ownerFighterId||bid.escrowFunded)continue;
  if(!['sealed','winning','auto-assigned'].includes(bid.status))continue;
  gym.treasury=(gym.treasury||0)-bid.amount;escrow+=bid.amount;
  bid.escrowFunded=true;bid.gymId=gym.id;}
 for(const f of db.fighters){
  if(!f.auctionPendingGym||f.auctionAssignment?.ownerFighterId!==gym.ownerFighterId)continue;
  if(gymRosterFull(gym,f.id))continue; /* max 2 per gym */
  if(!signFighterToGym(f,gym,'christmas-silent-auction',{signingBonus:f.auctionAssignment.amount||AUCTION_MIN,detail:'Christmas silent auction, signed on keys handover'}))continue;
  f.auctionAssignment.gymId=gym.id;f.auctionPendingGym=false;signed.push(f);}
 return{escrow,signed};}

/* ---------- Gym structure + founder-approved admin trade (Jay, Dec 25) ----------
   Things happened: Mason retired his signed fighter and rebuilt as a
   next-generation Heavyweight, Steve asked for Mason on his gym with
   his other fighter going to Tee, Dylan asked to abolish his gym.
   Structure, locked: max 2 per gym (owner + one signed), NO
   abolishing a gym, NO walking out / member transfers — contracts
   run their 3 fights, then re-sign or market. The ONE exception is
   a founder-approved admin trade, executed here exactly once:
   Mason's next-gen fighter signs with Steve's gym, Steve's signed
   fighter's contract transfers to Tee's gym (fights left and cut
   preserved). Order matters for max 2: Steve's fighter moves out
   first (Tee 1->2), then Mason signs (Steve 1->2). If a piece is
   not in place yet (Mason not remade, Steve not signed yet, Tee
   full), nothing moves and it retries on boot / interval / request
   until it can complete cleanly. */
function transferContractToGym(f,fromGym,toGym,detail){
 if(!f||!toGym||gymRosterFull(toGym,f.id))return false;
 removeFromGymRosters(f);f.gymId=toGym.id;f.pro=true;f.freeAgent=false;delete f.freeAgentAt;
 if(f.contract)f.contract={...f.contract,gymId:toGym.id,status:'active',
  source:'admin-trade',transferredAt:new Date().toISOString(),
  previousGymId:fromGym?fromGym.id:null,previousGymName:fromGym?fromGym.name:''};
 toGym.roster=[...new Set([...(toGym.roster||[]),f.id])];
 if(f.auctionAssignment){f.auctionAssignment.gymId=toGym.id;
  f.auctionAssignment.ownerFighterId=toGym.ownerFighterId;}
 addMilestone(f,'admin-trade','🔁 Traded to '+(toGym.logo||'🏟️')+' '+toGym.name,
  detail||'Founder-approved admin trade — contract transferred, fights left preserved.');
 return true;}
function maybeAdminTradeMasonSteveTee(){
 if(db.settings.masonSteveTeeTradeAt)return false;
 const norm=n=>String(n||'').trim().toLowerCase();
 const retiredMason=db.fighters.find(f=>f.retired&&norm(f.name)==='mason jaxon');
 const masonNew=retiredMason?db.fighters.find(f=>!f.retired&&f.userId===retiredMason.userId&&f.id!==retiredMason.id):null;
 const steve=db.fighters.find(f=>!f.retired&&norm(f.name)==='steve schaefer');
 const tee=db.fighters.find(f=>!f.retired&&norm(f.name)==='tee bonez');
 const steveGym=steve?db.gyms.find(g=>!g.local&&g.ownerFighterId===steve.id):null;
 const teeGym=tee?db.gyms.find(g=>!g.local&&g.ownerFighterId===tee.id):null;
 if(!retiredMason||!masonNew||!steve||!tee||!steveGym||!teeGym)return false; /* pieces not in place yet */
 if(masonNew.gymId===steveGym.id&&hasActiveContract(masonNew)){
  db.settings.masonSteveTeeTradeAt=new Date().toISOString();saveDB();return false;} /* already placed */
 if(hasActiveContract(masonNew)||ownsGym(masonNew))return false; /* never steal a signed fighter */
 const steveSigned=gymActiveRoster(steveGym).find(f=>f.id!==steve.id&&hasActiveContract(f));
 if(!steveSigned)return false; /* Steve's other fighter not signed yet — retry later */
 if(gymRosterFull(teeGym,steveSigned.id))return false; /* Tee must have the open spot */
 const now=new Date().toISOString();
 /* 1) Steve's signed fighter -> Tee (contract transfers as-is). */
 if(!transferContractToGym(steveSigned,steveGym,teeGym,
  'Founder-approved admin trade: '+steveGym.name+' -> '+teeGym.name+', contract and fights left preserved.'))return false;
 /* 2) Mason's next-gen fighter -> Steve (standard contract). */
 const signed=signFighterToGym(masonNew,steveGym,'admin-trade',{quiet:true,
  detail:'Founder-approved admin trade — Mason next generation signs with '+steveGym.name});
 if(!signed)return false; /* cannot happen after step 1 freed the spot */
 masonNew.auctionPool=false;masonNew.auctionPendingGym=false;
 db.settings.masonSteveTeeTradeAt=now;
 db.settings.masonSteveTeeTrade={masonFighterId:masonNew.id,masonName:masonNew.name,
  steveGymId:steveGym.id,steveGymName:steveGym.name,
  tradedFighterId:steveSigned.id,tradedFighterName:steveSigned.name,
  teeGymId:teeGym.id,teeGymName:teeGym.name,at:now};
 addMilestone(masonNew,'admin-trade','🔁 Signed with '+(steveGym.logo||'🏟️')+' '+steveGym.name,
  'Founder-approved admin trade — next-generation fighter, '+PRO_CONTRACT_FIGHTS+'-fight contract, '+PRO_GYM_CUT+'% gym cut.');
 wire(`🔁 @Fighter ADMIN TRADE DONE — ${masonNew.name} (Mason's next-generation fighter) signs with ${steveGym.logo||'🏟️'} ${steveGym.name}, and ${steveSigned.name}'s contract transfers to ${teeGym.logo||'🏟️'} ${teeGym.name} (fights left preserved). Both gyms sit at the ${GYM_ROSTER_MAX}-fighter max: owner + one signed. That is the structure now — no abolishing gyms, no walking out of contracts, no member transfers. Contracts run ${PRO_CONTRACT_FIGHTS} fights, then re-sign or hit the market. Founder-approved trades are the only exception.`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='admin-trade-mason-steve-tee';}
 discordEvent('pro_promotion',masonNew,`🔁 ADMIN TRADE — ${masonNew.name} signs with ${steveGym.logo||'🏟️'} ${steveGym.name}.`,['Pro Fighter']);
 discordEvent('major_fight',steveSigned,`🔁 ADMIN TRADE — ${steveSigned.name}'s contract transfers to ${teeGym.logo||'🏟️'} ${teeGym.name}.`,['Pro Fighter']);
 audit('system','admin trade: '+masonNew.name+' -> '+steveGym.name+', '+steveSigned.name+' -> '+teeGym.name);
 saveDB();return true;}
function maybeQueueGymStructureAnnouncement(){
 if(db.settings.gymStructureAnnouncedAt)return false;
 db.settings.gymStructureAnnouncedAt=new Date().toISOString();
 wire(`🏟️ @Fighter GYM STRUCTURE LOCKED — MAX ${GYM_ROSTER_MAX} FIGHTERS PER GYM for now: the Owner plus ONE signed fighter. Rosters stay tight, nobody stacks talent early, and every signing matters. NO abolishing a gym — the keys are permanent. NO walking out of a contract and NO member-to-member transfers: signed fighters run their ${PRO_CONTRACT_FIGHTS} fights, then re-sign or hit the market. Retire and remake? Your next-generation fighter starts REGIONAL at The Local Gym and earns Pro through the journey like any newcomer — retirement is not a shortcut around a contract. The only exception is a founder-approved admin trade. Structure is structure.`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='gym-structure-max2';}
 audit('system','gym structure announcement queued @Fighter');saveDB();return true;}

/* Weighted archetype OVR (Jay, Dec 25): OVR is NOT a flat average of
   25 attributes — training one attribute barely moved it and fighters
   felt cheated. Your archetype's core skills (the STYLES boost list)
   count TRIPLE, other attributes in your core groups count 1.5x, and
   everything else counts 1x. Train your lane and OVR moves; train
   off-style and it crawls. All attrs at cap still = cap OVR exactly. */
function ovrCoreAttrs(style){return Object.keys(STYLES[style]?.boost||STYLES['Hybrid/Counter'].boost);}
function ovrWeightOf(attr,style){
 const core=ovrCoreAttrs(style);
 if(core.includes(attr))return 3;
 const coreGroups=new Set(core.map(a=>Object.keys(ATTRS).find(g=>ATTRS[g].includes(a))));
 const group=Object.keys(ATTRS).find(g=>ATTRS[g].includes(attr));
 return coreGroups.has(group)?1.5:1;}
function ovrRawOf(attrs,style){
 let num=0,den=0;
 for(const a of ALL_ATTRS){const w=ovrWeightOf(a,style);num+=(attrs?.[a]??30)*w;den+=w;}
 return den?num/den:30;}
function ovrOf(attrs,style){return Math.round(ovrRawOf(attrs,style));}
/* Progress to next OVR: raw weighted average sits in a 1-point band
   (OVR-0.5 .. OVR+0.5). pct = how far through the band; weightedPts =
   weighted attribute points still needed to cross into next OVR. */
function ovrProgress(attrs,style){
 const raw=ovrRawOf(attrs,style),ovr=Math.round(raw),cap=STYLES[style]?.cap||92;
 const totalWeight=ALL_ATTRS.reduce((s,a)=>s+ovrWeightOf(a,style),0);
 const maxed=ovr>=cap;
 const pct=maxed?100:Math.max(0,Math.min(100,Math.round((raw-(ovr-0.5))*100)));
 const weightedPts=maxed?0:Math.max(0,(ovr+0.5-raw)*totalWeight);
 return{raw:Math.round(raw*100)/100,ovr,cap,next:maxed?null:ovr+1,pct,maxed,
  weightedPts:Math.round(weightedPts*10)/10,
  corePts:maxed?0:Math.ceil(weightedPts/3),
  offPts:maxed?0:Math.ceil(weightedPts),
  core:ovrCoreAttrs(style)};}
function recalcOvr(f){if(!f)return f;const pr=ovrProgress(effectiveAttrs(f),f.style);f.ovr=pr.ovr;f.ovrRaw=pr.raw;return f;}
function ovrProgressHtml(f){
 const pr=ovrProgress(f.attrs||{},f.style);
 return `<div class="card ovr-progress"><h3>📈 OVR progress — ${pr.ovr} OVR${pr.maxed?' · MAXED at your '+esc(f.style)+' cap':` · ${pr.pct}% to ${pr.next} OVR`}</h3>
 <div class="bar big-bar" role="progressbar" aria-label="Progress to next OVR" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pr.pct}"><i data-w="${pr.pct}" style="width:${pr.pct}%"></i></div>
 ${pr.maxed?`<p class="muted">Your ${esc(f.style)} cap is ${pr.cap} OVR. Every attribute at cap = ${pr.cap}.</p>`
 :`<p class="muted">Weighted raw <b>${pr.raw.toFixed(2)}</b> — next OVR at ${(pr.ovr+0.5).toFixed(1)}. About <b>${pr.corePts} core attribute point${pr.corePts===1?'':'s'}</b> gets you to ${pr.next} OVR (off-style would take ~${pr.offPts}).</p>
 <p class="muted">⭐ Your ${esc(f.style)} core skills count <b>triple</b> toward OVR: <b>${pr.core.map(esc).join(' · ')}</b>. Same-group support skills count 1.5x, everything else 1x. Train your lane, OVR moves.</p>
 <p class="muted">🎓 <b>${esc(phaseCapText(f))}.</b> ${esc(phaseInfoOf(f).blurb)} Training gains run at <b>${Math.round(phaseInfoOf(f).rate*100)}%</b> this phase${phaseInfoOf(f).condRate!==phaseInfoOf(f).rate?` (Conditioning ${Math.round(phaseInfoOf(f).condRate*100)}%)`:''} — fractional progress banks, nothing is wasted, and nobody maxes before The Farewell.</p>`}</div>`;}
const attrGroupOf=attr=>Object.keys(ATTRS).find(g=>ATTRS[g].includes(attr))||null;
const styleCapOf=f=>STYLES[f.style]?.cap||92;
/* ---------- Career phases pace the 4 seasons (Jay Dec 25) ----------
   One phase per 6-week season, so nobody maxes early: attribute CAP
   rises each phase (style cap minus the offset) and training GAIN RATE
   bends with age — Climb learns, Peak is prime (best gains), Craft
   keeps technique while Conditioning slows, Farewell everything slows
   and physical slowest. Fractional gains bank in f.attrProgress, so a
   slow phase still shows progress instead of eating the session.
   Founding cohort clock starts Season 1 Week 1 (Sat Dec 26, 2026
   8 PM CT = 2026-12-27T02:00Z); accounts/founding credit carry in.
   Later signings start their own Climb at creation. Attributes already
   above a phase cap are grandfathered (never rolled back) — they just
   cannot train higher until the next phase raises the cap. */
const CAREER_CLOCK_START=Date.UTC(2026,11,27,2,0);
const CAREER_PHASES=[
 {name:'The Climb',season:1,capOffset:24,rate:0.75,condRate:0.75,blurb:'Learning fast, ceiling low — build the base.'},
 {name:'The Peak',season:2,capOffset:12,rate:1.0,condRate:1.0,blurb:'Prime years — best gains of the career.'},
 {name:'The Craft',season:3,capOffset:5,rate:0.8,condRate:0.45,blurb:'Technique still sharpens; conditioning slows.'},
 {name:'The Farewell',season:4,capOffset:0,rate:0.55,condRate:0.3,blurb:'Final run — full cap unlocked, gains slowest.'}];
function phaseIndexOf(f,now=Date.now()){
 const created=new Date(f?.createdAt||now).getTime();
 const start=Math.max(created,created<CAREER_CLOCK_START?CAREER_CLOCK_START:created);
 const weeks=Math.floor((now-start)/(7*864e5));
 return Math.max(0,Math.min(3,Math.floor(weeks/6)));}
const phaseInfoOf=f=>CAREER_PHASES[phaseIndexOf(f)];
function phaseOf(f){return f.retired?'Retired / Legacy':phaseInfoOf(f).name;}
const phaseCapOf=f=>styleCapOf(f)-phaseInfoOf(f).capOffset;
const attrCapOf=f=>phaseCapOf(f); /* training/UI cap = this phase's cap */
function phaseGainRate(f,group){const ph=phaseInfoOf(f);
 return group==='Conditioning'?ph.condRate:ph.rate;}
/* ---------- Christmas stocking surprise: 2.5x attribute training ----------
   Jay Dec 25: "we forgot to check the stockings and found an extra
   gift for gym owners to distribute amongst themselves and their
   fighters to head into the New Year." So the bonus rides the gym:
   a gym Owner and their signed fighter (own/signed, the same access
   as gym sparring) train attributes at 2.5x through January 1, 2027
   (inclusive, Chicago time — ends midnight CT as Jan 2 begins).
   It multiplies the WHOLE credited gain — base + gym specialty +
   camp + sponsor + FXP boost, then phase rate, then 2.5 — and both
   sides of gym sparring (initiator and partner). Phase caps still
   cap: nobody trains past their season ceiling, fractional progress
   still banks, and at-cap still rejects free. Weight Cut/Bulk is
   NOT multiplied (still 2 lb a session — it is weight, not an
   attribute), and credit-bought extra sessions get the 2.5x too.
   Independent/Regional fighters train at the normal rate until they
   own or sign — owners, rally your rosters. */
const XMAS_TRAINING_MULT=2.5;
const XMAS_TRAINING_END=Date.UTC(2027,0,2,6,0); /* Jan 2 2027 00:00 CST */
const xmasTrainingActive=(now=Date.now())=>now<XMAS_TRAINING_END;
function trainingMultiplierFor(f,now=Date.now()){
 /* Jay Dec 25 night: "2.5x should be a thing for everyone right
    now" — EVERY active fighter (Owner, signed, Independent Pro,
    Regional) trains at 2.5x until the event wraps Jan 1, 2027. */
 return xmasTrainingActive(now)&&f&&!f.retired?XMAS_TRAINING_MULT:1;}
function xmasTrainingHtml(f){
 if(!xmasTrainingActive())return'';
 return `<div class="card gold" id="christmas-training"><h3>🎄🥊 2.5X ATTRIBUTE TRAININGS THROUGH JANUARY 1ST! 🔥</h3>
 <p><b>Everybody trains 2.5x</b> through January 1, 2027. Go build.</p>
 </div>`;}
/* Retro credit (Jay, Dec 25 night): the 2.5x originally rode the
   gym, so Jay's Independent Pro trained at 1x from the announcement
   until the everyone-fix. Credit his fighter the missed add-on
   (the extra 1.5x) for every recorded attribute session in that
   window. Sessions are read from f.trainingHistory (recorded going
   forward) plus f.lastTraining for the pre-history era — the last
   session is the only pre-history session the game stored. One-time,
   settings + per-fighter guarded, reboot-safe. */
function maybeCreditJayChristmasTraining(){
 db.settings=db.settings||{};
 if(db.settings.christmas25xEveryoneAt)return false;
 const at=new Date().toISOString();
 const windowStart=Date.parse(db.settings.christmasTrainingAnnouncedAt||'2026-12-25T22:24:00Z');
 const u=(db.users||[]).find(x=>(x.discord||'').toLowerCase()==='spacelyp4k');
 const f=(u&&(db.fighters||[]).find(x=>x.userId===u.id&&!x.retired))
  ||(db.fighters||[]).find(x=>x.name==='Jay Spacely'&&!x.retired);
 let sessions=0,totalMissed=0;const details=[];
 if(f&&!f.christmas25xRetroAt){
  const entries=[];
  for(const h of (f.trainingHistory||[])){
   if(h&&ALL_ATTRS.includes(h.attribute)&&(h.mult||1)<XMAS_TRAINING_MULT
    &&Date.parse(h.at||0)>=windowStart)entries.push(h);}
  const lt=f.lastTraining;
  if(lt&&ALL_ATTRS.includes(lt.attribute)&&(lt.mult||1)<XMAS_TRAINING_MULT
   &&Date.parse(lt.at||0)>=windowStart
   &&!entries.some(h=>h.at===lt.at)){
   const rate=lt.rate||phaseGainRate(f,lt.group||attrGroupOf(lt.attribute));
   const basePoints=lt.basePoints||Math.max(1,Math.round(((lt.gain||0)+(lt.progress||0))/rate));
   entries.push({attribute:lt.attribute,basePoints,rate,mult:lt.mult||1,at:lt.at});}
  const oldOvr=f.ovr;
  f.attrProgress=f.attrProgress||{};
  for(const e of entries){
   const missed=Math.round(e.basePoints*e.rate*(XMAS_TRAINING_MULT-(e.mult||1))*100)/100;
   if(!(missed>0))continue;
   const cap=attrCapOf(f),before=f.attrs[e.attribute]??30;
   if(before>=cap)continue;
   const banked=(f.attrProgress[e.attribute]||0)+missed;
   const whole=Math.floor(banked+1e-9);
   f.attrs[e.attribute]=Math.min(cap,before+whole);
   f.attrProgress[e.attribute]=f.attrs[e.attribute]>=cap?0:Math.round((banked-whole)*100)/100;
   sessions++;totalMissed=Math.round((totalMissed+missed)*100)/100;
   details.push(e.attribute+' +'+missed);}
  recalcOvr(f);
  f.christmas25xRetroAt=at;
  f.christmas25xRetro={sessions,totalMissed,details,windowStart:new Date(windowStart).toISOString(),at};
  if(f.ovr>oldOvr)discordEvent('ovr_raise',f,`${f.name} OVR ${oldOvr} -> ${f.ovr} (Christmas 2.5x retro credit)`,[],{oldOvr,newOvr:f.ovr,attribute:'Christmas 2.5x retro credit',nickname:nicknameFor(f)});
  audit('system','christmas 2.5x retro credit '+f.name+': '+sessions+' session(s) since announcement, +'+totalMissed+' missed add-on banked ('+(details.join(', ')||'none recorded')+')');}
 db.settings.christmas25xEveryoneAt=at;
 /* Quiet (Jay, Dec 25 night): "Not a league wire thing!" — the
    everyone-fix and Jay's retro credit apply silently. No wire post,
    no Discord ping/announcement for this change. */
 audit('system','christmas 2.5x everyone applied quietly, no league wire (through Jan 1 2027 CT)');saveDB();return true;}
function maybeQueueChristmasTrainingAnnouncement(){
 if(db.settings.christmasTrainingAnnouncedAt)return false;
 if(!xmasTrainingActive())return false;
 db.settings.christmasTrainingAnnouncedAt=new Date().toISOString();
 wire('🎄🥊 UVC CHRISTMAS SURPRISE: 2.5X ATTRIBUTE TRAININGS THROUGH JANUARY 1ST! 🔥\n\nLooks like we forgot to check the stockings because there\'s ONE MORE GIFT under the tree! 🎁\n\nGYM OWNERS, LISTEN UP! This bonus is yours to distribute amongst yourselves and your fighters. Rally your gyms, get those rosters training, and make every bit of this opportunity count!\n\nChampions aren\'t built by accident. Let\'s hit 2027 running!\n\nMERRY CHRISTMAS, UVC! 🎅🥊');
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='christmas-2p5x-training';}
 audit('system','christmas 2.5x training announcement queued @Fighter (own/signed, through Jan 1 2027 CT)');
 saveDB();return true;}
function phaseCapText(f){const ph=phaseInfoOf(f),next=CAREER_PHASES[phaseIndexOf(f)+1];
 return `${ph.name} (Season ${ph.season}) cap ${phaseCapOf(f)} of ${styleCapOf(f)} style max`+
  (next?` — ${next.name} raises it to ${styleCapOf(f)-next.capOffset}`:' — full cap unlocked');}
function stars(r){const full=Math.floor(r),half=r-full>=0.5;return '★'.repeat(full)+(half?'½':'')+'☆'.repeat(Math.max(0,5-full-(half?1:0)))+` ${Number(r).toFixed(1)}`;}
function foundingCount(div){return db.fighters.filter(f=>f.founding&&f.division===div).length;}
/* Founding spots, said plainly: the bar fills with spots TAKEN, and
   OPEN always means a new fighter can still claim Founding Class in
   that division. 0 taken is ALL SPOTS OPEN, never "taken up". */
function foundingSpots(div){const taken=Math.min(5,foundingCount(div));return{taken,open:5-taken};}
function foundingSpotsLabel(div){const{taken,open}=foundingSpots(div);
 return taken===0?'0 taken · ALL 5 SPOTS OPEN':open===0?'5 taken · FULL · 0 open':taken+' taken · '+open+' OPEN';}
function foundingRow(div){const{taken,open}=foundingSpots(div);
 const note=taken===0?'No founding spots taken yet — all 5 are open to claim.':
  open===0?'Founding Class is full here. New fighters join as regular fighters.':
  open+' founding spot'+(open===1?'':'s')+' still open to claim.';
 return `<div class="founding-row"><div class="founding-head"><span class="founding-div">${esc(div)}</span><b class="founding-count">${taken} taken · <span class="${open?'founding-open':'founding-full'}">${open===5?'ALL 5 SPOTS OPEN':open?open+' OPEN':'FULL · 0 open'}</span></b></div><div class="bar founding-bar" role="progressbar" aria-label="${esc(div)} founding spots taken" aria-valuemin="0" aria-valuemax="5" aria-valuenow="${taken}"><i style="width:${taken*20}%" data-w="${taken*20}"></i></div><p class="founding-note">${note}</p></div>`;}
const chip=(t,c='')=>`<span class="chip ${c}">${t}</span>`;
const ovrRing=f=>`<div class="ovr-ring" style="--p:${f.ovr||43}"><div><b>${f.ovr||43}</b><br><span>OVR</span></div></div>`;
const empty=(icon,title,sub,cta='')=>`<div class="empty"><div class="bigicon">${icon}</div><h3>${title}</h3><p class="muted">${sub}</p>${cta}</div>`;
const wireFeed=(n=6,cat=null)=>db.wire.filter(w=>!cat||wireCat(w.text)[0]===cat).slice(0,n).map(w=>{const[c,cls]=wireCat(w.text);return `<p class="wire" data-wire-at="${esc(w.at||'')}"><span class="wire-cat ${cls}">${c}</span><span>${esc(w.text)}</span><time>${wireAgo(w.at)}</time></p>`;}).join('')||empty('📣','Nothing here yet','The League Wire lights up when it happens.');

/* pixel fighter SVG (server cards) — REVAMP Dec 26 (Jay screenshot:
   blocky Minecraft man, square head, tube arms/legs, no stance).
   Human proportions on one skeleton: head ~1/7 height with jaw,
   neck + traps, tapered torso tucked into shorts, arms bent in a
   real guard (lead glove cheek, rear glove chin, elbows to ribs),
   bladed stance — lead foot forward, rear foot back, knees bent.
   Slim / Athletic / Chunky are real body types (mass in shoulders,
   chest, waist, hips, thighs, calves, arms, neck), scaled by
   division and gender (women: narrower shoulders, wider hips, kit
   top). MMA gloves: compact, fingerless, gold UVC strap. Chest
   tattoo sits on the FRONT of the chest. */
function pixelSVG(f,size=150){
 const L=f.look||{skin:LOOK.skin[1],hairStyle:'short',hairColor:'#14141c',kit:'#c8102e',gloves:'#111318',tattoo:'none'};
 const build=normalizeBuild(f.build);
 const women=String(f.division||'').startsWith('Women');
 const P={Slim:{sh:15,chest:13,waist:9,hip:11,thigh:6.5,calf:4.6,arm:4.2,neck:4,belly:0},
  Athletic:{sh:18,chest:16,waist:11,hip:13,thigh:8,calf:5.6,arm:5.2,neck:5,belly:0},
  Chunky:{sh:21,chest:19,waist:15,hip:16,thigh:9.5,calf:6.6,arm:6.2,neck:6,belly:4}}[build];
 if(women){P.sh-=2;P.hip+=2;P.waist-=1;}
 const divScale=/Heavyweight/.test(f.division||'')?1.05:/Flyweight/.test(f.division||'')?0.93:1;
 const cx=40,skin=L.skin,hc=L.hairColor,ink='#22242e',out='#101016';
 const r=n=>Math.round(n); /* integer pixel grid: no soft half-pixel edges */
 const poly=(pts,c,extra='')=>`<polygon points="${pts.map(q=>r(q[0])+','+r(q[1])).join(' ')}" fill="${c}" stroke="${out}" stroke-width="0.7" stroke-linejoin="miter" ${extra}/>`;
 const limb=(x1,y1,x2,y2,w,c)=>{const dx=x2-x1,dy=y2-y1,len=Math.hypot(dx,dy)||1,px=-dy/len*w/2,py=dx/len*w/2;
  return poly([[x1+px,y1+py],[x2+px*0.78,y2+py*0.78],[x2-px*0.78,y2-py*0.78],[x1-px,y1-py]],c);};
 const rect=(x,y,w,h,c)=>`<rect x="${r(x)}" y="${r(y)}" width="${Math.max(1,r(w))}" height="${Math.max(1,r(h))}" fill="${c}"/>`;
 /* legs first (behind shorts): bladed stance, knees bent */
 const leadHip=[cx-P.hip*0.55,63],leadKnee=[cx-12,78],leadAnk=[cx-14,93];
 const rearHip=[cx+P.hip*0.55,63],rearKnee=[cx+12,77],rearAnk=[cx+16,91];
 let legs=limb(...rearHip,...rearKnee,P.thigh,skin)+limb(...rearKnee,...rearAnk,P.calf,skin)
  +limb(...leadHip,...leadKnee,P.thigh,skin)+limb(...leadKnee,...leadAnk,P.calf,skin)
  +`<circle cx="${leadKnee[0]}" cy="${leadKnee[1]}" r="${r(P.calf*0.52)}" fill="${skin}" stroke="${out}"/>`
  +`<circle cx="${rearKnee[0]}" cy="${rearKnee[1]}" r="${r(P.calf*0.52)}" fill="${skin}" stroke="${out}"/>`
  /* bare feet, toes pointing out of the stance */
  +poly([[leadAnk[0]-3,92],[leadAnk[0]+3,92],[leadAnk[0]+2,96],[leadAnk[0]-7,96],[leadAnk[0]-8,94]],skin)
  +poly([[rearAnk[0]-3,90],[rearAnk[0]+3,90],[rearAnk[0]+8,94],[rearAnk[0]+7,96],[rearAnk[0]-2,96]],skin)
  +rect(leadAnk[0]-3,89,6,3,L.kit)+rect(rearAnk[0]-3,87,6,3,L.kit)+rect(leadAnk[0]-3,89,6,1,(KIT_SCHEMES[L.kit]||{}).accent||'#f5c542')+rect(rearAnk[0]-3,87,6,1,(KIT_SCHEMES[L.kit]||{}).accent||'#f5c542');
 /* torso: shoulders -> chest -> waist, tucked under waistband */
 const torso=poly([[cx-P.sh,27],[cx+P.sh,27],[cx+P.chest,37],[cx+P.waist+P.belly*0.5,47],[cx+P.waist,54],[cx-P.waist,54],[cx-P.waist-P.belly*0.5,47],[cx-P.chest,37]],skin)
  +poly([[cx+2,28],[cx+P.sh,27],[cx+P.chest,37],[cx+P.waist,54],[cx+2,54]],'rgba(0,0,0,.16)','stroke="none"')
  +(women?poly([[cx-P.chest+1,31],[cx+P.chest-1,31],[cx+P.waist+2,43],[cx-P.waist-2,43]],L.kit)+rect(cx-P.waist-2,41.4,(P.waist+2)*2,1.7,(KIT_SCHEMES[L.kit]||{}).accent||'#f5c542')+rect(cx-0.7,31,1.4,10.4,'rgba(0,0,0,.3)')
    :`<path d="M${cx-P.chest+3} 36 Q${cx} 40 ${cx+P.chest-3} 36" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="1.2"/>`
     +rect(cx-0.6,36,1.2,14,'rgba(0,0,0,.28)')
     +(P.belly?`<ellipse cx="${cx}" cy="47" rx="${P.waist-1}" ry="5" fill="rgba(0,0,0,.10)"/>`
       :rect(cx-P.waist+3,43,(P.waist-3)*2,1.1,'rgba(0,0,0,.25)')+rect(cx-P.waist+3,47,(P.waist-3)*2,1.1,'rgba(0,0,0,.25)')));
 /* chest tattoo, FRONT and center — V8 detail pass: layered
    feathers, real skull (cranium/jaw/teeth), koi + waves, dragon,
    crown, lightning, octagon crest; sleeve inks the lead arm. */
 let tat='';const ty=women?27.5:30.5,acc=(KIT_SCHEMES[L.kit]||{}).accent||'#f5c542';
 const feather=(x,y,dx,dy,w)=>poly([[x,y],[x+dx,y+dy],[x+dx*0.82,y+dy+w],[x+dx*0.25,y+w*0.7]],ink);
 if(L.tattoo==='wings'){for(let i=0;i<3;i++){tat+=feather(cx-2,ty+1+i*2.4,-10+i*1.6,-1.5+i*2.6,2.2)+feather(cx+2,ty+1+i*2.4,10-i*1.6,-1.5+i*2.6,2.2);}
  tat+=poly([[cx-1.6,ty],[cx+1.6,ty],[cx+1,ty+9],[cx,ty+11],[cx-1,ty+9]],ink)+rect(cx-0.5,ty+2,1,6,acc);}
 else if(L.tattoo==='skull')tat=poly([[cx-4.6,ty+1],[cx-3,ty-1.4],[cx+3,ty-1.4],[cx+4.6,ty+1],[cx+4.6,ty+5.4],[cx+2.6,ty+7],[cx+2.6,ty+10],[cx-2.6,ty+10],[cx-2.6,ty+7],[cx-4.6,ty+5.4]],ink)
  +`<circle cx="${cx-2}" cy="${ty+3.6}" r="1.5" fill="#f2ead8"/><circle cx="${cx+2}" cy="${ty+3.6}" r="1.5" fill="#f2ead8"/>`
  +poly([[cx,ty+4.6],[cx+0.9,ty+6.6],[cx-0.9,ty+6.6]],'#f2ead8')
  +[-1.8,-0.6,0.6,1.8].map(o=>rect(cx+o-0.28,ty+7.6,0.56,2.2,'#f2ead8')).join('')
  +poly([[cx-6.4,ty+9.6],[cx-3.4,ty+7.4],[cx-4.4,ty+11]],ink)+poly([[cx+6.4,ty+9.6],[cx+3.4,ty+7.4],[cx+4.4,ty+11]],ink);
 else if(L.tattoo==='koi')tat=poly([[cx+1,ty-1],[cx+5,ty+2],[cx+4,ty+7],[cx,ty+11],[cx-3.4,ty+8],[cx-2,ty+3]],'#c93a22')
  +poly([[cx+1,ty-1],[cx+6.4,ty-3.4],[cx+5.4,ty+1.4]],'#1e7a8a')+poly([[cx-2,ty+3],[cx-6,ty+1],[cx-4.6,ty+6]],'#1e7a8a')
  +`<circle cx="${cx+2.6}" cy="${ty+1.6}" r="0.9" fill="#fff"/>`
  +[0,1,2].map(i=>rect(cx-6+i*1.2,ty+9.4+i*1.3,4.6,0.9,'#1e7a8a')).join('');
 else if(L.tattoo==='dragon')tat=poly([[cx-5,ty+9],[cx-6,ty+3],[cx-2,ty],[cx+2,ty+2],[cx+6,ty-1],[cx+7,ty+3],[cx+3,ty+5],[cx+4,ty+9],[cx,ty+11],[cx-3,ty+10]],'#1e7a4a')
  +poly([[cx+2,ty+2],[cx+8,ty-3],[cx+7,ty+3]],'#c93a22')+poly([[cx-2,ty],[cx-7,ty-3],[cx-6,ty+3]],'#c93a22')
  +`<circle cx="${cx+4.6}" cy="${ty+2.4}" r="0.9" fill="#f5c542"/>`+rect(cx-4,ty+6,7,1.1,'#f5c542');
 else if(L.tattoo==='tribal'){for(const m of[-1,1])tat+=poly([[cx+m*1.4,ty+1],[cx+m*11,ty-0.6],[cx+m*8,ty+4.4],[cx+m*11.4,ty+6],[cx+m*3,ty+7.4],[cx+m*6,ty+10.4],[cx+m*1.4,ty+8.6]],ink);
  tat+=poly([[cx-1.4,ty+2],[cx+1.4,ty+2],[cx,ty+10]],ink);}
 else if(L.tattoo==='barbed'){tat+=`<path d="M${cx-11} ${ty+6} Q${cx} ${ty-1} ${cx+11} ${ty+6}" fill="none" stroke="${ink}" stroke-width="1.5"/>`;
  tat+=[-9,-5.4,-1.8,1.8,5.4,9].map(o=>{const yy=ty+6-Math.abs(o)*0.42;return rect(cx+o-0.4,yy-2.6,0.9,5.4,ink)+rect(cx+o-2.2,yy-0.4,4.6,0.9,ink);}).join('');}
 else if(L.tattoo==='crown')tat=poly([[cx-7,ty+8],[cx-7.6,ty+1],[cx-3.6,ty+4.6],[cx,ty-1.6],[cx+3.6,ty+4.6],[cx+7.6,ty+1],[cx+7,ty+8]],'#c9a227')
  +rect(cx-7,ty+8,14,2.2,'#c9a227')+[-4.4,0,4.4].map(o=>`<circle cx="${cx+o}" cy="${ty+6}" r="1.2" fill="#c8102e"/>`).join('')
  +`<circle cx="${cx}" cy="${ty-2.6}" r="1.3" fill="#c9a227"/>`;
 else if(L.tattoo==='lightning')tat=poly([[cx+2.6,ty-2],[cx-3.6,ty+5.4],[cx-0.4,ty+5.4],[cx-2.8,ty+11.4],[cx+4.4,ty+3.4],[cx+1,ty+3.4]],'#f5c542')
  +poly([[cx-8,ty+2],[cx-11,ty+6.4],[cx-8.6,ty+6.4],[cx-9.6,ty+10],[cx-5.6,ty+5],[cx-8,ty+5]],ink)
  +poly([[cx+8,ty+2],[cx+11,ty+6.4],[cx+8.6,ty+6.4],[cx+9.6,ty+10],[cx+5.6,ty+5],[cx+8,ty+5]],ink);
 else if(L.tattoo==='octagon'){const oct=[];for(let i=0;i<8;i++){const a=Math.PI/8+i*Math.PI/4;oct.push([cx+Math.cos(a)*7.4,ty+4.6+Math.sin(a)*6.4]);}
  tat=poly(oct,ink)+`<text x="${cx}" y="${ty+6.4}" font-size="4.4" font-weight="900" text-anchor="middle" fill="#f5c542">UVC</text>`;}
 else if(L.tattoo==='wolf')tat=poly([[cx-6,ty+8],[cx-7,ty],[cx-3,ty+2],[cx,ty-2],[cx+3,ty+2],[cx+7,ty],[cx+6,ty+8],[cx+2,ty+11],[cx,ty+9],[cx-2,ty+11]],ink)
  +rect(cx-4,ty+4,2,2,acc)+rect(cx+2,ty+4,2,2,acc)+poly([[cx-2,ty+8],[cx+2,ty+8],[cx,ty+11]],'#f2ead8');
 else if(L.tattoo==='snake')tat=`<path d="M${cx-7} ${ty+10} Q${cx+8} ${ty+8} ${cx-5} ${ty+3} Q${cx+3} ${ty-1} ${cx+6} ${ty-3}" fill="none" stroke="#1e7a4a" stroke-width="3"/>`
  +poly([[cx+4,ty-5],[cx+9,ty-3],[cx+5,ty]],'#1e7a4a')+rect(cx+6,ty-4,1,1,'#f5c542')+rect(cx+8,ty-3,3,1,'#c8102e');
 else if(L.tattoo==='rose')tat=`<circle cx="${cx}" cy="${ty+4}" r="5" fill="#c8102e"/><circle cx="${cx}" cy="${ty+4}" r="3" fill="#7f1d1d"/><circle cx="${cx}" cy="${ty+4}" r="1" fill="#f5c542"/>`
  +poly([[cx-2,ty+8],[cx-9,ty+11],[cx-3,ty+12]],'#1e7a4a')+poly([[cx+2,ty+8],[cx+9,ty+11],[cx+3,ty+12]],'#1e7a4a');
 else if(L.tattoo==='flames'){for(const o of[-8,-4,0,4,8])tat+=poly([[cx+o-2,ty+11],[cx+o,ty+2-Math.abs(o)*0.3],[cx+o+2,ty+11]],o%8?'#ff6a00':'#c8102e');tat+=rect(cx-9,ty+10,18,2,'#f5c542');}
 else if(L.tattoo==='tiger')tat=poly([[cx-7,ty],[cx-3,ty-2],[cx+3,ty-2],[cx+7,ty],[cx+6,ty+8],[cx,ty+11],[cx-6,ty+8]],'#ff7a1a')
  +[-5,-2,2,5].map(o=>rect(cx+o,ty,1,5,ink)).join('')+rect(cx-4,ty+5,2,2,ink)+rect(cx+2,ty+5,2,2,ink)+poly([[cx-2,ty+9],[cx+2,ty+9],[cx,ty+11]],'#f2ead8');
 else if(L.tattoo==='anchor')tat=rect(cx-1,ty-2,2,13,ink)+rect(cx-6,ty+1,12,2,ink)+`<circle cx="${cx}" cy="${ty-3}" r="2" fill="none" stroke="${ink}" stroke-width="2"/>`
  +poly([[cx-8,ty+7],[cx-3,ty+11],[cx-8,ty+12]],ink)+poly([[cx+8,ty+7],[cx+3,ty+11],[cx+8,ty+12]],ink);
 /* shorts OVER the lower torso — kit SCHEME: base + accent side
    panels, diagonal slash, hem trim, dark waistband, gold UVC */
 const shorts=poly([[cx-P.hip,50],[cx+P.hip,50],[cx+P.hip+1,66],[cx+3,66],[cx,60],[cx-3,66],[cx-P.hip-1,66]],L.kit)
  +poly([[cx-P.hip,50],[cx-P.hip+4.6,50],[cx-P.hip+3.6,66],[cx-P.hip-1,66]],acc)
  +poly([[cx+P.hip,50],[cx+P.hip-4.6,50],[cx+P.hip-3.6,66],[cx+P.hip+1,66]],acc)
  +poly([[cx-2,54.6],[cx+P.hip-4,54.6],[cx+3,66],[cx-1,66]],'rgba(0,0,0,.28)','stroke="none"')
  +poly([[cx-P.hip+4.6,57],[cx-2,54.6],[cx-1,66],[cx-P.hip+3.6,66]],'rgba(255,255,255,.14)','stroke="none"')
  +rect(cx-P.hip-0.6,64.6,P.hip-2.4,1.7,acc)+rect(cx+3,64.6,P.hip-2.4,1.7,acc)
  +rect(cx-P.hip,50,P.hip*2,4.6,'#14141c')+rect(cx-P.hip,50,P.hip*2,1.1,acc)
  +`<text x="${cx}" y="54.1" font-size="3.6" font-weight="900" text-anchor="middle" fill="#f5c542">UVC</text>`
  +rect(cx-2.6,54.6,1,3,'#e8e8f0')+rect(cx+1.6,54.6,1,3,'#e8e8f0');
 /* arms in guard: elbows tucked to ribs, gloves at cheek/chin */
 const glove=(gx,gy,flip)=>poly([[gx-4.6,gy-3.6],[gx+4.6,gy-3.6],[gx+5.4,gy+1.6],[gx+2.8,gy+4.6],[gx-2.8,gy+4.6],[gx-5.4,gy+1.6]],L.gloves)
  +poly([[gx-4.6,gy-3.6],[gx+4.6,gy-3.6],[gx+5,gy-0.6],[gx-5,gy-0.6]],'rgba(255,255,255,.30)','stroke="none"')
  +[-2.6,0,2.6].map(o=>rect(gx+o-0.4,gy-3.4,0.8,4.6,'rgba(0,0,0,.4)')).join('')
  +[-3.2,-1.1,1.1,3.2].map(o=>rect(gx+o-0.85,gy-5.8,1.7,2.6,skin)).join('')
  +rect(gx-4.8,gy+2.8,9.6,2.8,'#14141c')+rect(gx-4.8,gy+2.8,9.6,0.8,acc)
  +`<text x="${gx}" y="${gy+5}" font-size="2.9" font-weight="900" text-anchor="middle" fill="#f5c542">UVC</text>`;
 const leadSh=[cx-P.sh+2,29],leadEl=[cx-P.sh-2,45],leadGl=[cx-13,25];
 const rearSh=[cx+P.sh-2,29],rearEl=[cx+P.sh+2,45],rearGl=[cx+13,27];
 const arms=limb(...rearSh,...rearEl,P.arm,skin)+limb(...rearEl,rearGl[0],rearGl[1]+4,P.arm*0.85,skin)
  +limb(...leadSh,...leadEl,P.arm,skin)+limb(...leadEl,leadGl[0],leadGl[1]+4,P.arm*0.85,skin)
  +`<circle cx="${leadSh[0]}" cy="${leadSh[1]}" r="${r(P.arm*0.72)}" fill="${skin}" stroke="${out}"/>`
  +`<circle cx="${rearSh[0]}" cy="${rearSh[1]}" r="${r(P.arm*0.72)}" fill="${skin}" stroke="${out}"/>`
  +(L.tattoo==='sleeve'?limb(...leadSh,...leadEl,P.arm+0.6,ink)+limb(...leadEl,leadGl[0],leadGl[1]+4,P.arm*0.85+0.4,ink)
    +[0.25,0.55,0.85].map(t=>rect(leadSh[0]+(leadEl[0]-leadSh[0])*t-P.arm*0.55,leadSh[1]+(leadEl[1]-leadSh[1])*t-0.7,P.arm*1.1,1.4,'#c93a22')).join(''):'');
 /* head: jaw, ears, brow, nose, mouthguard — not a square */
 const head=rect(cx-P.neck,20,P.neck*2,7,skin)
  +poly([[cx-P.sh+3,28],[cx-P.neck,21],[cx+P.neck,21],[cx+P.sh-3,28]],skin)
  +rect(cx-8.6,13,2.4,4.5,skin)+rect(cx+6.2,13,2.4,4.5,skin)
  +poly([[cx-7,7],[cx+7,7],[cx+7,16],[cx+4.5,21.5],[cx-4.5,21.5],[cx-7,16]],skin)
  +poly([[cx+1,8],[cx+7,7],[cx+7,16],[cx+4.5,21.5],[cx+1,21.5]],'rgba(0,0,0,.13)','stroke="none"')
  +rect(cx-5.6,12.6,4,1.3,out)+rect(cx+1.6,12.6,4,1.3,out)
  +rect(cx-5,14.4,2.6,2.2,out)+rect(cx+2.4,14.4,2.6,2.2,out)
  +poly([[cx,14.8],[cx+1.6,17.6],[cx-1.2,17.6]],'rgba(0,0,0,.30)','stroke="none"')
  +rect(cx-2.8,19,5.6,2,'#fff')+rect(cx-2.8,19,5.6,0.8,'#c8102e');
 let hair='';const hcD='rgba(0,0,0,.35)',hcL='rgba(255,255,255,.28)';
 const cap=poly([[cx-7.2,9.6],[cx-6.8,4.2],[cx+6.8,4.2],[cx+7.2,9.6],[cx+4,7],[cx-4,7]],hc);
 if(L.hairStyle==='afro'){hair=[[-7,6],[-5,2.6],[0,1.2],[5,2.6],[7,6],[-8.4,8.6],[8.4,8.6]].map(q=>`<circle cx="${cx+q[0]}" cy="${q[1]+2}" r="4.4" fill="${hc}" stroke="${out}"/>`).join('')
  +[[-4,3.4],[1,2.2],[5.4,4.6]].map(q=>`<circle cx="${cx+q[0]}" cy="${q[1]+1}" r="1.7" fill="${hcL}"/>`).join('');}
 else if(L.hairStyle==='mohawk'){hair=poly([[cx-6.8,9],[cx-6.4,5.4],[cx+6.4,5.4],[cx+6.8,9],[cx+4,7.4],[cx-4,7.4]],hcD)
  +[[-2.2,7.6,-3.4,-2.4],[-0.8,7.4,-1.2,-4.4],[0.8,7.4,1.2,-4.4],[2.2,7.6,3.4,-2.4]].map(q=>poly([[cx+q[0]-1.1,q[1]],[cx+q[2],q[3]],[cx+q[0]+1.1,q[1]]],hc)).join('')
  +poly([[cx-1,7.2],[cx, -4.8],[cx+1,7.2]],hcL,'stroke="none"');}
 else if(L.hairStyle==='ponytail')hair=cap+poly([[cx+5.6,4.6],[cx+10.4,7],[cx+9.2,25],[cx+5.8,20]],hc)+rect(cx+5.2,4.2,4.4,2.2,acc)+rect(cx-6.8,6.4,13.6,1.4,hcL);
 else if(L.hairStyle==='dreads'){hair=cap+[-8.6,-5.6,4.6,7.6].map((x,i)=>rect(cx+x,7,2.7,15+(i%2)*3,hc)+rect(cx+x,10+(i%2)*3,2.7,1.1,hcL)+`<circle cx="${cx+x+1.35}" cy="${23+(i%2)*3}" r="1.15" fill="${acc}"/>`).join('');}
 else if(L.hairStyle==='cornrows'){hair=cap+[-4.8,-2.4,0,2.4,4.8].map(o=>`<path d="M${cx+o} 4.4 Q${cx+o*1.25} 7 ${cx+o*1.35} 9.8" fill="none" stroke="${hcD}" stroke-width="1.3"/>`).join('')
  +[-8,6.2].map(x=>rect(cx+x,7,2.2,11,hc)).join('');}
 else if(L.hairStyle==='braid'){hair=cap;for(let i=0;i<6;i++)hair+=poly([[cx+5.6-(i%2)*1.2,6+i*3.4],[cx+9.6-(i%2)*1.2,7.4+i*3.4],[cx+8.4-(i%2)*1.2,10.4+i*3.4],[cx+5-(i%2)*1.2,9+i*3.4]],i%2?hc:hcD);
  hair+=rect(cx+5.4,26.4,4,2,acc);}
 else if(L.hairStyle==='slick')hair=poly([[cx-7.2,9.4],[cx-6.6,4.4],[cx+7.4,4.4],[cx+7.2,8.4],[cx-3.6,6.6]],hc)
  +[-3.6,-0.6,2.4].map(o=>`<path d="M${cx+o-2.6} 6.8 Q${cx+o+1} 4.8 ${cx+o+3.6} 5.6" fill="none" stroke="${hcL}" stroke-width="1.1"/>`).join('');
 else if(L.hairStyle==='fade')hair=poly([[cx-7,9.8],[cx-6.6,4.4],[cx+6.6,4.4],[cx+7,9.8],[cx+4,7.2],[cx-4,7.2]],hc)
  +rect(cx-7,8.2,2.6,3.4,hcD)+rect(cx+4.4,8.2,2.6,3.4,hcD)+rect(cx-6.6,4.4,13.2,1.3,hcL);
 else if(L.hairStyle==='buzz')hair=poly([[cx-6.8,9.2],[cx-6.2,5],[cx+6.2,5],[cx+6.8,9.2],[cx+4,7.4],[cx-4,7.4]],hcD)+rect(cx-6.2,5,12.4,1,hc);
 else if(L.hairStyle==='spiky'){hair=cap+[-5.4,-3.2,-1,1.2,3.4,5.4].map((o,i)=>poly([[cx+o-1.5,6],[cx+o+(i%2?1:-0.6),0.6-(i%3)],[cx+o+1.5,6]],hc)).join('');}
 else if(L.hairStyle==='curly'){hair=cap+[[-6,5],[-3,2],[0,1],[3,2],[6,5],[-7,8],[7,8]].map(q=>`<circle cx="${cx+q[0]}" cy="${q[1]+2}" r="3" fill="${hc}" stroke="${out}"/>`).join('');}
 else if(L.hairStyle==='mullet')hair=cap+rect(cx-8,6,3,15,hc)+rect(cx+5,6,3,15,hc)+rect(cx-8,19,16,3,hcD);
 else if(L.hairStyle==='topknot')hair=poly([[cx-7,9],[cx-6,5],[cx+6,5],[cx+7,9],[cx+4,7],[cx-4,7]],hcD)+`<circle cx="${cx}" cy="1" r="4" fill="${hc}" stroke="${out}"/>`+rect(cx-3,4,6,2,acc);
 else if(L.hairStyle==='long')hair=cap+rect(cx-9,6,4,24,hc)+rect(cx+5,6,4,24,hc)+rect(cx-9,27,4,3,hcD)+rect(cx+5,27,4,3,hcD);
 else if(L.hairStyle==='undercut')hair=poly([[cx-6,8],[cx-5,1],[cx+7,2],[cx+7,8],[cx-2,6]],hc)+rect(cx-7,8,3,4,hcD)+rect(cx+4,8,3,4,hcD);
 else if(L.hairStyle==='waves'){hair=cap+[-4,0,4].map(o=>`<path d="M${cx+o-3} 7 Q${cx+o} 4 ${cx+o+3} 7" fill="none" stroke="${hcL}" stroke-width="1.4"/>`).join('');}
 else if(L.hairStyle!=='bald')hair=cap+[-4.6,-1.6,1.6,4.6].map(o=>rect(cx+o-1,3.2,2,2.6,hc)).join('')+rect(cx-6.8,5.2,13.6,1.2,hcL);
 else hair=`<ellipse cx="${cx-2.4}" cy="6.4" rx="3.6" ry="1.7" fill="rgba(255,255,255,.4)"/>`;
 return `<svg viewBox="0 0 160 208" width="${size}" class="pixel" shape-rendering="crispEdges" role="img" aria-label="${esc(f.name||'fighter')} ${build} pixel fighter in fighting stance">
 <ellipse cx="80" cy="198" rx="48" ry="7" fill="rgba(0,0,0,.45)"/>
 <g transform="scale(2) translate(40 52) scale(${divScale} 1) translate(-40 -52)">${legs}${torso}${tat}${shorts}${arms}${head}${hair}${glove(...leadGl,-1)}${glove(...rearGl,1)}</g></svg>`;
}

function foundingSlotsLeft(){return Math.max(0,30-db.fighters.filter(f=>f.founding).length);}
const CAMP_FOCI=['Striking','Grappling','Conditioning','Media'];
const GAMEPLANS=['Target head','Target body','Target legs','Defend takedown','Clinch avoid','Counter'];
const WALKOUT_SONGS=['Arena Rock Anthem','Heavy Bass Walkout','Old School Hip-Hop','Metal Entrance','Cinematic Orchestra','Reggaeton Energy','Country Grit','Silent Assassin (no music)'];
function sponsorScore(g,sp){const roster=db.fighters.filter(f=>f.gymId===g.id&&!f.retired);
 const tendency=roster.filter(f=>f.campFocus===sp.tendency||(ATTRS[sp.tendency]&&attrAvg(f,sp.tendency)>=35)).length;
 const branding=gymUpgradeLevel(g,'branding');
 const fansPts=roster.reduce((a,f)=>a+(f.fans||0),0)/50*(1+branding*0.25); /* Fans are sponsor money; Branding amplifies */
 return Math.round((g.specialty===sp.tendency||((g.specialty==='Counter Fighting'&&sp.tendency==='Defense & Movement')||(g.specialty==='Submission'&&sp.tendency==='Grappling'))?25:0)+tendency*15+fansPts+roster.reduce((a,f)=>a+(f.reputation||0),0)*2+roster.reduce((a,f)=>a+repTier(f).sponsorPts,0)+branding*15+roster.reduce((a,f)=>a+(f.sponsorAttention||0),0)+gymBrand(g).sponsorPts+roster.reduce((a,f)=>a+f.wins,0)*3);}
function sponsorStandings(sp){return db.gyms.filter(g=>!g.local).map(g=>({g,score:sponsorScore(g,sp)})).sort((a,b)=>b.score-a.score);}
/* ---------- Sponsor Wars LIVE MARKET (Jay Dec 25) ----------
   One sponsor per club, one club per sponsor. When partnerships are
   open, the market runs FIVE MINUTES: every sponsor carries a live
   probability line per club (stock-chart style) driven by the real
   sponsor score (tendency, Fans, Rep, stars, branding, attention)
   plus market noise that dies as the clock dies — early chaos, late
   truth. At zero the partnerships SECURE: an assignment solver picks
   the best one-to-one pairing, so no club ever holds two sponsors
   and no sponsor ever holds two clubs. 3-fight terms, $2,500/card. */
const SPONSOR_MARKET_MS=5*60*1000,SPONSOR_TICK_MS=10000;
const sponsorMarket=()=>db.settings.sponsorMarket||null;
const openSponsors=()=>SPONSORS.filter(sp=>!db.gyms.some(g=>g.sponsor===sp.name));
const unsponsoredGyms=()=>db.gyms.filter(g=>!g.local&&!g.sponsor);
const sponsorMarketSignature=()=>openSponsors().map(x=>x.name).join('|')+'::'+unsponsoredGyms().map(g=>g.id).join(',');
function sponsorProbabilities(sp,gyms,noise,fracLeft){
 /* Z-scored softmax: score gaps in this economy run 50-200 pts, so
    raw temperature would pin leaders at 95%+. Lines open competitive
    (leader ~35-50%) and sharpen as the clock dies (k 0.5 -> 1.25). */
 const rows=gyms.map(g=>({g,score:sponsorScore(g,sp)}));
 if(!rows.length)return[];
 const mean=rows.reduce((a,r)=>a+r.score,0)/rows.length;
 const sd=Math.max(8,Math.sqrt(rows.reduce((a,r)=>a+(r.score-mean)**2,0)/rows.length));
 const frac=Math.max(0,Math.min(1,fracLeft)),k=0.5+0.75*(1-frac);
 let tot=0;const ex=rows.map(r=>{const v=Math.exp(((r.score-mean)/sd)*k+((noise&&noise[gidKey(r.g)])||0)*frac);tot+=v;return v;});
 return rows.map((r,i)=>({gymId:r.g.id,score:r.score,pct:Math.round(ex[i]/tot*1000)/10}));}
const gidKey=g=>String(g.id);
function sponsorMarketPoint(m,now){
 const fracLeft=Math.max(0,(m.endsAt-now)/SPONSOR_MARKET_MS);
 const p={};for(const name of m.sponsors){const sp=SPONSORS.find(x=>x.name===name);if(!sp)continue;
  const gyms=m.gymIds.map(id=>db.gyms.find(g=>g.id===id)).filter(Boolean);
  p[name]={};for(const r of sponsorProbabilities(sp,gyms,(m.noise||{})[name],fracLeft))p[name][r.gymId]=r.pct;}
 return{t:now,p};}
function sponsorProjection(m){
 if(!m)return[];
 const last=m.history[m.history.length-1];if(!last)return[];
 const sponsors=m.sponsors.filter(n=>SPONSORS.some(x=>x.name===n));
 const gymIds=[...m.gymIds];
 let best=null;const target=Math.min(sponsors.length,gymIds.length);
 const rec=(i,used,acc,val)=>{if(i>=sponsors.length){if(acc.length===target&&(!best||val>best.val))best={val,acc:[...acc]};return;}
  if(acc.length+(sponsors.length-i)>target)rec(i+1,used,acc,val); /* sit out only if clubs run short */
  for(const gid of gymIds){if(used.has(gid))continue;const pct=(last.p[sponsors[i]]||{})[gid]||0;
   used.add(gid);acc.push({sponsor:sponsors[i],gymId:gid,pct});rec(i+1,used,acc,val+Math.log(pct+0.5));acc.pop();used.delete(gid);}};
 rec(0,new Set(),[],0);
 return best?best.acc:[];}
function startSponsorMarket(reason,force){
 if(!sponsorWarsActive()){if(db.gyms.some(g=>!g.local))activateSponsorWars('pro gyms live');else return null;}
 const open=openSponsors(),gyms=unsponsoredGyms();
 if(!open.length||!gyms.length)return null;
 const cur=sponsorMarket();
 if(cur&&cur.status==='live')return cur;
 if(cur&&cur.status==='settled'&&cur.signature===sponsorMarketSignature()&&!force)return null;
 const now=Date.now();
 const m={id:nid(),status:'live',startedAt:now,endsAt:now+SPONSOR_MARKET_MS,lastTickAt:now,
  signature:sponsorMarketSignature(),sponsors:open.map(x=>x.name),gymIds:gyms.map(g=>g.id),
  noise:{},history:[],results:null,reason:reason||'partnerships open'};
 m.history.push(sponsorMarketPoint(m,now));
 db.settings.sponsorMarket=m;
 const txt='⚔️📈 @Fighter SPONSOR WARS MARKET IS LIVE — '+open.length+' sponsor'+(open.length===1?'':'s')+', '+gyms.length+' club'+(gyms.length===1?'':'s')+', ONE sponsor per club. Five minutes on the clock: watch the probability lines move at /sponsors — tendency, Fans, Rep and stars drive the market, and when the clock hits zero the partnerships SECURE for 3-fight terms. No manual assignment, ever.';
 wire(txt);const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='sponsor-wars-market-live';}
 audit('system','sponsor wars market started ('+(reason||'open')+')');saveDB();return m;}
function settleSponsorMarket(){
 const m=sponsorMarket();if(!m||m.status!=='live')return m;
 m.history.push(sponsorMarketPoint(m,Date.now()));m.history=m.history.slice(-40);
 const results=[];
 for(const pick of sponsorProjection(m)){
  const g=db.gyms.find(x=>x.id===pick.gymId),sp=SPONSORS.find(x=>x.name===pick.sponsor);
  if(!g||!sp||g.local||g.sponsor||db.gyms.some(x=>x.sponsor===sp.name))continue; /* one per club, always */
  g.sponsor=sp.name;g.sponsorFightsLeft=3;g.sponsorSecuredAt=new Date().toISOString();
  for(const rf of db.fighters.filter(x=>x.gymId===g.id&&!x.retired))rf.sponsorAttention=0;
  recomputeGymRep(g);
  results.push({sponsor:sp.name,gymId:g.id,gymName:g.name,pct:pick.pct,score:sponsorScore(g,sp)});}
 m.status='settled';m.settledAt=Date.now();m.results=results;
 const txt=results.length
  ?'🤝📈 @Fighter SPONSOR WARS SECURED — the market closed and the partnerships are locked: '+results.map(r=>r.sponsor+' → '+r.gymName+' ('+r.pct+'% at the bell)').join(' · ')+'. One sponsor per club, 3-fight terms, $2,500 treasury camp support per card. Full board: /sponsors'
  :'🤝 @Fighter SPONSOR WARS market closed with no new partnerships secured. Board: /sponsors';
 wire(txt);const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='sponsor-wars-secured';}
 audit('system','sponsor wars market settled: '+results.map(r=>r.sponsor+'->'+r.gymName).join(', '));saveDB();return m;}
function sponsorMarketTick(){
 const m=sponsorMarket();if(!m||m.status!=='live')return m;
 const now=Date.now();
 if(now>=m.endsAt)return settleSponsorMarket();
 if(now-m.lastTickAt<SPONSOR_TICK_MS-1000)return m;
 m.noise=m.noise||{};
 for(const name of m.sponsors){m.noise[name]=m.noise[name]||{};
  for(const gid of m.gymIds){const k=String(gid);
   m.noise[name][k]=Math.max(-0.55,Math.min(0.55,((m.noise[name][k]||0)*0.92)+(Math.random()-0.5)*0.22));}}
 m.history.push(sponsorMarketPoint(m,now));m.history=m.history.slice(-40);m.lastTickAt=now;saveDB();return m;}
function maybeSponsorMarket(){
 const m=sponsorMarket();
 if(m&&m.status==='live')return sponsorMarketTick();
 if(sponsorWarsActive()&&openSponsors().length&&unsponsoredGyms().length)
  return startSponsorMarket('partnerships open');
 return m;}
function sponsorMarketPayload(){
 const m=sponsorMarket();
 const proj=m?sponsorProjection(m):[];
 const projBy={};for(const x of proj)projBy[x.sponsor]=x.gymId;
 const first=m&&m.history[0],last=m&&m.history[m.history.length-1];
 return{status:m?m.status:(sponsorWarsActive()?'open':'standby'),
  startedAt:m?m.startedAt:null,endsAt:m?m.endsAt:null,
  secondsLeft:m&&m.status==='live'?Math.max(0,Math.round((m.endsAt-Date.now())/1000)):0,
  results:m?m.results:null,
  gyms:db.gyms.filter(g=>!g.local).map(g=>({id:g.id,name:g.name,logo:g.logo||'🏟️',color:g.color||'#f5c542',logoUrl:g.logoUrl||null,specialty:g.specialty,sponsor:g.sponsor||null,sponsorFightsLeft:g.sponsorFightsLeft||0})),
  sponsors:SPONSORS.map(sp=>{const holder=db.gyms.find(g=>g.sponsor===sp.name);
   const inMarket=!!(m&&m.sponsors.includes(sp.name));
   const gymIds=inMarket?m.gymIds:unsponsoredGyms().map(g=>g.id);
   const gyms=gymIds.map(id=>db.gyms.find(g=>g.id===id)).filter(Boolean);
   const probs=holder?[]:(inMarket&&last
     ?gyms.map(g=>({gymId:g.id,pct:(last.p[sp.name]||{})[g.id]||0,score:sponsorScore(g,sp),
        delta:Math.round((((last.p[sp.name]||{})[g.id]||0)-(((first&&first.p[sp.name])||{})[g.id]||0))*10)/10}))
     :sponsorProbabilities(sp,gyms,null,0).map(r=>({...r,delta:0})));
   probs.sort((a,b)=>b.pct-a.pct);
   return{name:sp.name,icon:sp.icon,color:sp.color,ticker:sp.ticker,tendency:sp.tendency,boost:sp.boost,
    holder:holder?{gymId:holder.id,gymName:holder.name,fightsLeft:holder.sponsorFightsLeft||0}:null,
    inMarket,projectedGymId:projBy[sp.name]||null,probs,
    history:inMarket?m.history.map(h=>({t:h.t,p:h.p[sp.name]||{}})):[]};})};}

function ensureGymTemplates(){
 db.gymTemplates=db.gymTemplates||[];
 for(const def of GYM_TEMPLATES){
  const t=db.gymTemplates.find(x=>x.key===def.key);
  if(!t)db.gymTemplates.push({...def,facilities:[...def.facilities],status:'standby',ownerFighterId:null,reservedForFighterId:null,gymId:null});
  else{/* shell only: strip any baked-in specialty/direction from older seeds */
   t.templateName=def.templateName;t.specialty=null;t.facilities=[...def.facilities];t.tagline=def.tagline;
   if(t.status!=='handed-over')t.logo=def.logo;}}
 return db.gymTemplates;}
const availableGymTemplates=()=>ensureGymTemplates().filter(t=>t.status==='standby');
function sponsorWarsActive(){return db.settings.sponsorWarsStatus==='active';}
function activateSponsorWars(reason,fighter){
 if(sponsorWarsActive())return false;
 db.settings.sponsorWarsStatus='active';
 db.settings.sponsorWarsActivatedAt=new Date().toISOString();
 db.settings.sponsorWarsReason=reason||'pro gyms live';
 const txt=`⚔️ SPONSOR WARS ACTIVE — ${reason||'Pro gyms are live'}. Six founding sponsors, one per club, battling on tendency, fans, Rep and star rating in a 5-minute live probability market at /sponsors. 3-fight terms, $2,500 treasury camp support per card, camp boost through your gym. No manual assignment, ever.`;
 wire(txt);if(fighter)discordEvent('major_fight',fighter,txt.slice(0,280),[]);
 return true;}
/* Keys handover: a template shell becomes the winner's branded gym the
   moment Name + Logo + Color + elected Specialty are submitted (gifted winners) or the
   founder approves a paid/earned application. Seamless: treasury,
   roster, owner contract and Sponsor Wars activation in one step. */
function launchGymFromTemplate(f,opts={}){
 const templates=ensureGymTemplates();
 let tpl=templates.find(t=>t.key===opts.templateKey&&(t.status==='standby'||(t.status==='reserved'&&t.reservedForFighterId===f.id)))
   ||templates.find(t=>t.status==='standby')||null;
 const name=String(opts.name||'New Gym').trim().slice(0,50)||'New Gym';
 const logo=String(opts.logo||tpl?.logo||'🏟️').trim().slice(0,8)||'🏟️';
 const color=/^#[0-9a-fA-F]{6}$/.test(opts.color||'')?opts.color:(tpl?.color||'#f5c542');
 const specialty=GYM_SPECIALTIES.includes(opts.specialty)?opts.specialty:'Striking'; /* owner-elected; template never decides */
 const g={id:nid(),name,logo,color,templateKey:tpl?.key||null,templateName:tpl?.templateName||null,
  ownerId:f.userId,ownerFighterId:f.id,specialty,reputation:1,treasury:50000,roster:[f.id],
  sponsor:null,sponsorFightsLeft:0,facilities:gymFacilitiesFor(specialty),specialtyElectedAt:new Date().toISOString(),
  upgrades:{equipment:0,recovery:0,film:0,branding:0},lastUpkeepWeek:db.settings?.week||1,upkeepHistory:[],
  arrears:0,arrearsAmount:0,keysHandedOverAt:new Date().toISOString(),approvedAt:new Date().toISOString(),discordRoleSyncQueuedAt:new Date().toISOString()};
 removeFromGymRosters(f);g.discordRoleName=gymRoleName(g);db.gyms.push(g);
 f.gymId=g.id;f.gymEligible=false;if(f.earlyGymAdoption){f.earlyGymAdoption=false;f.earlyGymAdoptionConsumed=true;f.duplicateKeysRedactedAt=f.duplicateKeysRedactedAt||new Date().toISOString();}f.freeAgent=false;f.pro=true;delete f.independentPro;
 f.proSince=f.proSince||new Date().toISOString();
 f.contract={gymId:g.id,status:'owner',cut:PRO_GYM_CUT,at:new Date().toISOString()};
 if(opts.gifted)f.giftedGymClaimed=true;
 const auctionSettle=settleAuctionOnGymLaunch(g);
 if(tpl){tpl.status='handed-over';tpl.ownerFighterId=f.id;tpl.gymId=g.id;
  tpl.brandedName=name;tpl.brandedLogo=logo;tpl.brandedColor=color;tpl.electedSpecialty=specialty;tpl.handedOverAt=g.keysHandedOverAt;}
 celebrateGymKeys(f,g,{gifted:!!opts.gifted,escrow:auctionSettle.escrow,
  detail:tpl?`Branded ${tpl.templateName} in ${color}`:'',
  tail:auctionPaused()?'You are an OFFICIAL owner now — auction resets and resumes '+auctionResumeText()+' (all previous bids wiped, escrow refunded, fresh 12 hours). Official owners only, $500 minimum, first $5,000 max bid wins outright.':auctionOpen()?'You are an OFFICIAL owner now — bidding is unlocked in the 12-hour silent auction at /auction. First $5,000 max bid instantly claims a fighter; one fighter at a time, beaten bid escrow returns immediately, leaders settle at close. One fighter per gym, no free agency.':auctionSettle.signed.length?'Auction fighter signed on handover.':'Recruiting open.'});
 activateSponsorWars('first pro gym keys handed over',f);
 return g;}
function runSponsorWars(){ /* automatic only: sponsors battle, nobody assigns.
   Standby until winners are announced / first pro gym exists, then it
   activates itself — no manual switch to forget on rollout night. */
 if(!sponsorWarsActive()){
  if(db.gyms.some(g=>!g.local))activateSponsorWars('pro gyms live');
  else return{standby:true};}
 for(const g of db.gyms.filter(g=>!g.local&&g.sponsor)){
  g.treasury=(g.treasury||0)+2500;g.sponsorFightsLeft=Math.max(0,(g.sponsorFightsLeft||3)-1);
  wire(`🤝 SPONSOR — ${g.sponsor} paid ${g.name} $2,500 camp support (${g.sponsorFightsLeft} fights left on term).`);
  if(g.sponsorFightsLeft<=0){wire(`🤝 SPONSOR TERM ENDED — ${g.sponsor} leaves ${g.name}. Brand cools until the next market secures a partner. Sponsor Wars market opens for the open club.`);g.sponsor=null;g.sponsorEndedAt=new Date().toISOString();recomputeGymRep(g);}}
 /* Partnerships never claim instantly: open sponsors + unsponsored
    clubs go to the 5-minute live market and secure at the bell. */
 maybeSponsorMarket();}

/* ---------- League schedule: 4 seasons x 6 weeks (Jay Dec 25) ----------
   Christmas Card Fri Dec 25 2026 = Week 0 (founding). Season 1 Week 1
   is the NEXT Saturday, Dec 26 2026, first bell 8:00 PM CT, approaches
   lock 6:00 PM CT. Accounts/founding credit already established carry
   in — the career clock starts Season 1 Week 1. Each season is one
   career phase (Climb/Peak/Craft/Farewell), 6 Saturday cards:
   Weeks 1-4 regular, Week 5 contender/callout, Week 6 title card.
   4 seasons x 6 = 24 fight weeks / 48 cards inside the 6-month
   career: Saturday Owner beef + Wednesday Draftee grind, Regional
   undercard on EVERY card, Pro fights the meat. Presser callouts
   target the next unbooked Wed/Sat card.
   Admin submits the card = final approve; from there it auto-runs
   fight by fight, 2 minutes between fights, no buttons on fight night. */
function chicagoWallToUtc(y,mo,d,h=20,mi=0){
 let guess=Date.UTC(y,mo-1,d,h,mi);
 for(let i=0;i<2;i++){
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(new Date(guess));
  const o={};parts.forEach(x=>o[x.type]=x.value);
  guess+=Date.UTC(y,mo-1,d,h,mi)-Date.UTC(+o.year,+o.month-1,+o.day,(+o.hour)%24,+o.minute);}
 return guess;}
function saturdayBellAt(overallWeek){
 const base=new Date(Date.UTC(2026,11,26+(overallWeek-1)*7));
 return chicagoWallToUtc(base.getUTCFullYear(),base.getUTCMonth()+1,base.getUTCDate(),20,0);}
const SEASON1_WEEK1_AT=saturdayBellAt(1); /* Sat Dec 26, 2026 8:00 PM CT */
/* Wed/Sat vision (Jay Dec 25): Regional undercard EVERY card, Pro
   fights are the meat. Wednesday = Draftee focus, the grind.
   Saturday = Owner focus, the beef. Fight week: Sat -> Wed -> Sat,
   so Week 1 is Sat Dec 26 (owners) then Wed Dec 30 (draftees).
   One official card bout per fighter per week. Contracts: 3 fights,
   burned ONLY by official Pro card bouts (Wed or Sat) — Regional
   undercard and legacy callout smoke never burn one, owners and
   independents have no contract to burn. Wed Pro purse $5k/$5k
   (grind money), Sat Pro purse $10k/$10k (beef money). */
function wednesdayBellAt(overallWeek){return saturdayBellAt(overallWeek)+4*864e5;}
function cardDayLabel(overall,day){
 const season=Math.ceil(overall/6),week=((overall-1)%6)+1;
 return `Season ${season} Week ${week} — ${day==='wednesday'?'Wednesday Grind':'Saturday Beef'}`;}
function nextWednesdayCardBell(now=Date.now()){
 const info=leagueScheduleInfo(now);
 const bell=wednesdayBellAt(info.overall);
 return now<=bell?bell:wednesdayBellAt(Math.min(24,info.overall+1));}
function cardFocusText(day){return day==='wednesday'
 ?'Regional undercard first, Draftee vs Draftee Pro meat last — Wednesday is the grind ($5k show / $5k win, contract fight).'
 :'Regional undercard first, Owner vs Owner Pro meat last — Saturday is the beef ($10k show / $10k win).';}
const SEASON_PHASES=['The Climb','The Peak','The Craft','The Farewell'];
const SEASON_WEEK_TYPES=['Regular Card','Regular Card','Regular Card','Regular Card','Contender / Callout Card','Title Card'];
const fmtCT=ts=>new Date(ts).toLocaleString('en-US',{timeZone:TZ,weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' CT';
function leagueScheduleInfo(now=Date.now()){
 if(now<SEASON1_WEEK1_AT)return{week0:true,season:1,week:1,overall:1,phase:SEASON_PHASES[0],
  type:SEASON_WEEK_TYPES[0],bellAt:SEASON1_WEEK1_AT,lockAt:SEASON1_WEEK1_AT-2*3600e3,complete:false,
  label:'Week 0 — Christmas founding card done · Season 1 Week 1 next'};
 let overall=Math.floor((now-SEASON1_WEEK1_AT)/(7*864e5))+1;
 while(overall<25&&now>=saturdayBellAt(overall+1))overall++;
 while(overall>1&&now<saturdayBellAt(overall))overall--;
 if(overall>24)return{week0:false,season:4,week:6,overall:24,phase:SEASON_PHASES[3],
  type:'Gym Wars Final Four + Farewell',bellAt:saturdayBellAt(24),
  lockAt:saturdayBellAt(24)-2*3600e3,complete:true,label:'Season 4 complete — Gym Wars Final Four, then careers close'};
 const season=Math.ceil(overall/6),week=((overall-1)%6)+1;
 return{week0:false,season,week,overall,phase:SEASON_PHASES[season-1],type:SEASON_WEEK_TYPES[week-1],
  bellAt:saturdayBellAt(overall),lockAt:saturdayBellAt(overall)-2*3600e3,complete:false,
  label:`Season ${season} · Week ${week} of 6 — ${SEASON_WEEK_TYPES[week-1]}`};}
function nextSaturdayBell(now=Date.now()){
 const info=leagueScheduleInfo(now);
 return now<=info.bellAt?info.bellAt:saturdayBellAt(Math.min(25,info.overall+1));}
function nextWednesdayBell(now=Date.now()){
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit',weekday:'short'}).formatToParts(new Date(now));
 const o={};parts.forEach(x=>o[x.type]=x.value);
 const dow=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(o.weekday);
 let delta=(3-dow+7)%7;
 const cand=delta=>{const base=new Date(Date.UTC(+o.year,+o.month-1,+o.day+delta));
  return chicagoWallToUtc(base.getUTCFullYear(),base.getUTCMonth()+1,base.getUTCDate(),20,0);};
 let bell=cand(delta);
 if(bell<=now+30*60000)bell=cand(delta+7);
 return bell;}
function parseChicagoLocal(str){
 const m=String(str||'').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
 return m?chicagoWallToUtc(+m[1],+m[2],+m[3],+m[4],+m[5]):null;}
function cycleWeek(){return leagueScheduleInfo().week;}
function cyclePhase(w){return SEASON_WEEK_TYPES[(w||cycleWeek())-1]||'Regular Card';}

/* ---------- NO catchweight + the lonely Pro (Jay, Dec 25) ----------
   Catchweight bouts are GONE. Every bout is same gender, same
   division — divisions never cross. When a division's Pro pool is
   odd (or a Pro is the only Pro in their gender/division), the
   LOWEST-ranked Pro left without a Pro opponent still competes:
   vs a same-division Regional fighter, paid the stated purse
   awards (Wed $5k/$5k, Sat $10k/$10k, bonuses included), Elo and
   rank build exactly like any Pro bout (Pro record for the Pro,
   Amateur record for the Regional, who stays Regional). That Pro
   can NEVER call out a Regional fighter at the presser. Their one
   privilege instead: presser smack about having nobody in the
   division to compete with this card is a GUARANTEED Rep win with
   the Fans — heel or face, the statement stands steadfast. */
const genderOf=d=>String(d||'').startsWith("Women")?'Women':'Men';
const sameDivision=(A,B)=>!!A&&!!B&&!!A.division&&A.division===B.division;
function lonelyProInfo(f){
 if(!f||!f.pro||f.retired)return null;
 const pros=db.fighters.filter(x=>!x.retired&&x.pro&&x.division===f.division)
  .sort(eloSort);
 const proRank=pros.findIndex(x=>x.id===f.id)+1;
 const peers=pros.filter(x=>x.id!==f.id&&!x.auctionPool);
 const bookedLonely=[db.card,db.wednesdayCard].some(c=>(c?.bouts||[])
  .some(bt=>!bt.result&&bt.proRegional&&(bt.aId===f.id||bt.bId===f.id)));
 if(peers.length&&!bookedLonely)return null;
 return{division:f.division,proRank,proCount:pros.length,
  lowest:proRank===pros.length,bookedLonely,
  regionalOpponents:db.fighters.filter(x=>!x.retired&&!x.pro
   &&x.division===f.division&&!x.auctionPool).sort(eloSort)};}
function annotateBoutDivision(bt,A,B){
 delete bt.catchweight;delete bt.catchweightLb;
 bt.division=A?.division||B?.division||null;
 bt.proRegional=!!(A&&B&&!!A.pro!==!!B.pro);
 if(bt.proRegional){bt.lonelyPro=true;
  bt.proId=A.pro?A.id:B.id;bt.regionalId=A.pro?B.id:A.id;}
 return bt;}
/* ---------- Protected money match (Jay, Dec 25) ----------
   Dylan Woods vs Tee Bonez is the Heavyweight money match: both
   won Christmas, both hold keys, no belt is on the line yet —
   titles are not set until the course runs its path. They do NOT
   fight before Season 1 Week 6 (title week). Enforced everywhere
   a bout can book: presser callouts, card builder, suggestion,
   manual editor, publish/submit and the runner itself. They fight
   other Heavyweights meanwhile and the beef simmers. */
const PROTECTED_MONEY_MATCH=['Dylan Woods','Tee Bonez'];
const PROTECTED_MONEY_MATCH_UNTIL_OVERALL=6; /* Season 1 Week 6 */
function isProtectedMoneyMatch(A,B){
 if(!A||!B)return false;
 const names=[A.name,B.name].map(n=>String(n||'').trim().toLowerCase());
 return PROTECTED_MONEY_MATCH.every(n=>names.includes(n.toLowerCase()));}
function protectedMoneyMatchBlocked(A,B,overallWeek){
 if(!isProtectedMoneyMatch(A,B))return false;
 const overall=overallWeek||leagueScheduleInfo().overall;
 return overall<PROTECTED_MONEY_MATCH_UNTIL_OVERALL;}
const protectedMoneyMatchText=()=>
 '💰 Dylan Woods vs Tee Bonez — Week 6. Not before.';
function cardProtectedBout(card){
 return (card?.bouts||[]).filter(bt=>!bt.result).find(bt=>{
  const a=db.fighters.find(f=>f.id===bt.aId),b=db.fighters.find(f=>f.id===bt.bId);
  return a&&b&&protectedMoneyMatchBlocked(a,b,card.overallWeek);})||null;}
/* ---------- Manual card editor (Jay, Dec 25) ----------
   Admin/Founder hand-builds a Wed/Sat card bout by bout in the
   Control Room instead of only auto-building: pick both corners
   (active fighters, or Regional walk-ons for the undercard when
   no Regional fighters are signed yet), save, then Submit is
   still the final approve. Same rules as the auto builder: no
   catchweight (same gender/division), one bout per fighter,
   protected money match blocked before Week 6, Regional
   undercard first, Pro meat last, main event last. */
const WALKON_DIVISIONS=["Men's Lightweight","Men's Lightweight","Men's Lightweight","Men's Lightweight","Women's Lightweight","Women's Lightweight","Men's Flyweight","Men's Heavyweight","Women's Flyweight","Women's Heavyweight","Men's Flyweight"];
function manualPickResolve(token){
 const m=String(token||'').match(/^([fw]):(\d+)$/);if(!m)return null;
 if(m[1]==='w'){const w=WALKONS[+m[2]];if(!w)return null;
  return{walkon:true,walkonIndex:+m[2],name:w.name,style:w.style,ovr:w.ovr,
   division:WALKON_DIVISIONS[+m[2]]||"Men's Lightweight",pro:false};}
 const f=db.fighters.find(x=>x.id===+m[2]&&!x.retired);
 return f?{fighter:f,name:f.name,division:f.division,pro:!!f.pro}:null;}
function buildManualBouts(rows,day,overallWeek,opts={}){
 const used=new Set(),reg=[],pro=[];
 for(const[aTok,bTok]of rows){
  if(!aTok&&!bTok)continue;
  if(!aTok||!bTok)return{error:'Every manual bout needs both corners picked — or clear both sides of that row.'};
  const A=manualPickResolve(aTok),B=manualPickResolve(bTok);
  if(!A||!B)return{error:'A picked fighter/walk-on was not found. Nothing changed.'};
  if(A.walkon!==B.walkon){
   /* Catch-up bout (Jay, Dec 25): a Pro left off the card through
      no fault of their own fights a same-division Regional walk-on
      for the stated Pro purse — Pro record/Elo build, contract
      fight burns like any official Pro card bout, walk-on's
      Regional record tracks. First use: McBeth, Season 1 Week 1. */
   const F=A.walkon?B:A,W=A.walkon?A:B,ff=F.fighter;
   if(ff.auctionPool)
    return{error:'Silent auction pool fighters cannot be hand-booked until they are claimed/signed. Nothing changed.'};
   if(!ff.pro)
    return{error:'A Regional walk-on catch-up bout is for a Pro left without a Pro opponent — Regional fighters fight signed Regionals or the daily walk-on gate. Nothing changed.'};
   if(F.division!==W.division)
    return{error:`No catchweight bouts — ${F.name} (${F.division}) vs ${W.name} (${W.division}) crosses divisions. Nothing changed.`};
   if(used.has(ff.id))
    return{error:`One official card bout per fighter per week — ${ff.name} is already on this manual card. Nothing changed.`};
   used.add(ff.id);
   pro.push({aId:ff.id,bId:null,aName:ff.name,bName:W.name,bWalkon:W.walkonIndex,
    proWalkon:true,proRegional:true,lonelyPro:true,catchUp:true,result:null,
    callout:false,level:'pro',focus:'lonely-pro',division:F.division,
    repOnLine:0,manual:true,repScore:ff.reputation||0,starScore:starPower(ff),
    mainEligible:repTier(ff).mainEvent?1:0,eloScore:ff.elo||1000});
   continue;}
  if(A.division!==B.division)
   return{error:`No catchweight bouts — ${A.name} (${A.division}) vs ${B.name} (${B.division}) crosses divisions. Nothing changed.`};
  if(A.walkon){
   if(A.walkonIndex===B.walkonIndex)return{error:'A walk-on cannot fight themselves. Nothing changed.'};
   reg.push({aId:null,bId:null,aName:A.name,bName:B.name,
    aWalkon:A.walkonIndex,bWalkon:B.walkonIndex,walkonUndercard:true,
    result:null,callout:false,level:'regional',focus:'regional',
    division:A.division,repOnLine:0,manual:true});
   continue;}
  const fa=A.fighter,fb=B.fighter;
  if(fa.id===fb.id)return{error:`${fa.name} cannot fight themselves. Nothing changed.`};
  if(fa.auctionPool||fb.auctionPool)
   return{error:'Silent auction pool fighters cannot be hand-booked until they are claimed/signed. Nothing changed.'};
  if(used.has(fa.id)||used.has(fb.id))
   return{error:`One official card bout per fighter per week — ${used.has(fa.id)?fa.name:fb.name} is already on this manual card. Nothing changed.`};
  if(protectedMoneyMatchBlocked(fa,fb,overallWeek))
   return{error:protectedMoneyMatchText()+' Nothing changed.'};
  if(!opts.allowRepeat&&pairIsRematchExcluding(fa.id,fb.id,day==='wednesday'?db.wednesdayCard:db.card)){
   const hs=(db.callouts||[]).find(c=>(c.kind||'callout')==='callout'&&c.status==='accepted'&&c.escrowMatched&&!c.settledAt
    &&((c.fromId===fa.id&&c.toId===fb.id)||(c.fromId===fb.id&&c.toId===fa.id))&&(c.stake||0)*2>=REMATCH_MIN_TOTAL_REP);
   if(!hs)return{error:`Rematches are high-stakes only — ${fa.name} vs ${fb.name} already fought or is already booked, so it repeats ONLY with ${REMATCH_MIN_TOTAL_REP}+ Rep total on the line (${REMATCH_MIN_EACH_REP}+ escrowed by each on an accepted presser callout). Nothing changed.`};}
  used.add(fa.id);used.add(fb.id);
  const heat=pairHeat(fa.id,fb.id);
  const level=(!fa.pro&&!fb.pro)?'regional':'pro';
  const focus=level==='regional'?'regional'
   :(!!fa.pro!==!!fb.pro)?'lonely-pro'
   :(ownsGym(fa)&&ownsGym(fb))?'owners'
   :(hasActiveContract(fa)&&hasActiveContract(fb))?'draftees':'pro-fill';
  const bt={aId:fa.id,bId:fb.id,aName:fa.name,bName:fb.name,result:null,
   callout:false,level,focus,manual:true,
   repOnLine:heat.bookedRepOnLine||0,
   repScore:(fa.reputation||0)+(fb.reputation||0),
   starScore:starPower(fa)+starPower(fb),
   mainEligible:(repTier(fa).mainEvent||repTier(fb).mainEvent)?1:0,
   eloScore:(fa.elo||1000)+(fb.elo||1000)};
  annotateBoutDivision(bt,fa,fb);
  (level==='regional'?reg:pro).push(bt);}
 if(!reg.length&&!pro.length)return{error:'Pick at least one bout for the manual card. Nothing changed.'};
 reg.forEach((bt,i)=>bt.slot='Regional Undercard'+(reg.length>1?' '+(i+1):''));
 const normalPro=pro.filter(bt=>!bt.proWalkon);
 const proSlots=normalPro.map((_,i)=>{
  const fromEnd=normalPro.length-1-i;
  return fromEnd===0?'Main Event':fromEnd===1?'Co-Main Event'
   :fromEnd===2?'Undercard':fromEnd===3?'Preliminaries'
   :i===0?'Pro Opening Bout':'Pro Bout '+(i+1);});
 let proSlotIdx=0;
 pro.forEach(bt=>{
  if(bt.proWalkon){bt.slot='Catch-Up Bout — Lonely Pro vs Regional';return;}
  const base=proSlots[proSlotIdx++];
  if(bt.lonelyPro){bt.slot=base+' — Lonely Pro vs Regional';return;}
  const fa=db.fighters.find(f=>f.id===bt.aId),fb=db.fighters.find(f=>f.id===bt.bId);
  bt.slot=placementSlotLabel(base,fa,fb);bt.statusLabel=boutStatusLabel(fa,fb);});
 return{bouts:[...reg,...pro]};}
const REVISED_SAT_PAIRS=[
 ['Steve Schaefer','Donovan James'],
 ['Alex Coggins','David Pearcy'],
 ['James Carpenter','Jay Spacely'],
 ['Dylan Woods','Bobby Bangers'],
 ['Tee Bonez','Spider Webb']];
function revisedSaturdayRows(){
 const rows=[['w:0','w:1']]; /* Hank Keller vs Rudy Pence, Regional undercard */
 for(const[aName,bName]of REVISED_SAT_PAIRS){
  const A=db.fighters.find(f=>!f.retired&&f.name===aName);
  const B=db.fighters.find(f=>!f.retired&&f.name===bName);
  if(!A||!B)return null;
  rows.push(['f:'+A.id,'f:'+B.id]);}
 return rows;}
function manualCardEditorHtml(day,card){
 const active=db.fighters.filter(f=>!f.retired&&!f.auctionPool)
  .sort((a,b)=>a.name.localeCompare(b.name));
 const opts=sel=>`<option value="">— empty —</option>`
  +WALKONS.map((w,i)=>`<option value="w:${i}"${sel==='w:'+i?' selected':''}>${esc(w.name)} (Regional walk-on · ${esc(WALKON_DIVISIONS[i])})</option>`).join('')
  +active.map(f=>`<option value="f:${f.id}"${sel==='f:'+f.id?' selected':''}>${esc(f.name)} · ${esc(f.division)}${f.pro?' · Pro':' · Regional'}${ownsGym(f)?' · Owner':hasActiveContract(f)?' · Signed':''}</option>`).join('');
 const cur=(card?.bouts||[]).filter(bt=>!bt.result).map(bt=>[
  bt.walkonUndercard?'w:'+bt.aWalkon:(bt.aId?'f:'+bt.aId:(bt.aWalkon!=null?'w:'+bt.aWalkon:'')),
  bt.walkonUndercard?'w:'+bt.bWalkon:(bt.bId?'f:'+bt.bId:(bt.bWalkon!=null?'w:'+bt.bWalkon:''))]);
 const rows=cur.length?cur:((day==='saturday'&&leagueScheduleInfo().overall<6)?(revisedSaturdayRows()||cur):cur);
 while(rows.length<12)rows.push(['','']);
 return `<details style="margin-top:.7rem"><summary><b>✏️ Manual card editor — hand-pick every bout</b></summary>
 <p class="muted">Regional undercard first (walk-ons open when no Regional fighters are signed yet), Pro meat last, main event last. No catchweight, one bout per fighter, and <b>Dylan Woods vs Tee Bonez is protected — no fight before Season 1 Week 6</b> (titles are not set until the course runs its path). A Pro left off the card can take a <b>Catch-Up Bout vs a same-division Regional walk-on</b> — stated Pro purse, Pro record/Elo build, contract fight burns. Rematches are <b>high-stakes only (50+ Rep total, 25+ each)</b> — the editor refuses a repeat pairing without an accepted 50+ callout behind it. Saving unschedules the card; <b>Submit stays your final approve</b>.</p>
 <form method="post" action="/admin/card-manual" class="form">
 <input type="hidden" name="day" value="${day}">
 ${rows.slice(0,12).map((r,i)=>`<label>Bout ${i+1}<span style="display:flex;gap:8px;flex-wrap:wrap"><select name="a${i}" style="flex:1 1 200px">${opts(r[0])}</select><select name="b${i}" style="flex:1 1 200px">${opts(r[1])}</select></span></label>`).join('')}
 <button class="btn small">💾 Save manual ${day} card (not submitted)</button></form></details>`;}
/* One-time revised Saturday Beef (Season 1 Week 1): Regional
   walk-on undercard, then Steve-Donovan, Alex-David, James-Jay,
   Dylan-Bobby, Tee-Spider main. Dylan/Tee protected to Week 6.
   Replaces the auto-built card BEFORE any result; never submits —
   Jay's Submit is still the final approve. Idempotent. */
function maybeApplyRevisedSaturdayCard(){
 db.settings=db.settings||{};
 if(db.settings.revisedSatProtectMoneyMatchAt)return false;
 const info=leagueScheduleInfo();
 if(info.overall>1)return false;
 if(db.card&&(db.card.bouts||[]).some(bt=>bt.result))return false;
 const rows=revisedSaturdayRows();if(!rows)return false;
 const built=buildManualBouts(rows,'saturday',1,{allowRepeat:true});
 if(built.error)return false;
 const prev=db.card||{};
 db.card={status:'built',kind:'saturday',day:'saturday',season:1,week:1,
  overallWeek:1,bouts:built.bouts,at:new Date().toISOString(),
  manual:true,manualRevised:true,noCatchweight:true,
  protectedMoneyMatch:PROTECTED_MONEY_MATCH.join(' vs '),
  autoRun:false,scheduledAt:null,nextFightAt:null,announceAt:null,
  announcedAt:null,submittedAt:null,submittedBy:null};
 resetCardEngagement(db.card,'saturday');
 db.settings.revisedSatProtectMoneyMatchAt=new Date().toISOString();
 const lines=built.bouts.map(bt=>bt.slot+': '+bt.aName+' vs '+bt.bName).join(' · ');
 wire(`🔥 SATURDAY BEEF REVISED — Season 1 Week 1 card is hand-set. ${lines}. Regional undercard opens, Pro meat last. Approaches lock 6:00 PM CT, first bell 8:00 PM CT Sat Dec 26 once submitted.`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='revised-sat-protect-money-match';}
 saveDB();return true;}
/* One-time McBeth catch-up (Jay, Dec 25): Chad "MFM" McBeth was
   the odd Lightweight out on the revised Season 1 Week 1 Saturday
   Beef and would sit a fight short of everybody. He is ADDED to
   THIS Saturday vs a same-division Regional walk-on (Milo Tran)
   for the stated Saturday Pro purse — Pro record/Elo build,
   contract fight burns like any official Pro card bout, walk-on's
   Regional record tracks. The card is already submitted: status,
   schedule, lock/bell, card instance and its hype/bets/viewers
   bucket are all preserved exactly — only the bout is inserted,
   after the Regional undercard. Idempotent. */
function maybeAddMcBethSaturdayCatchUp(){
 db.settings=db.settings||{};
 if(db.settings.mcBethSatCatchUpAt)return false;
 if(leagueScheduleInfo().overall>1)return false;
 const card=db.card;
 if(!card||!(card.bouts||[]).length||card.status==='complete')return false;
 if(card.bouts.every(bt=>bt.result))return false;
 const mc=db.fighters.find(f=>!f.retired&&/mcbeth/i.test(f.name||''));
 if(!mc||!mc.pro||mc.auctionPool)return false;
 if(card.bouts.some(bt=>bt.aId===mc.id||bt.bId===mc.id)){
  db.settings.mcBethSatCatchUpAt=new Date().toISOString();saveDB();return false;}
 const wi=[2,3,0,1].find(i=>WALKON_DIVISIONS[i]===mc.division
  &&!card.bouts.some(bt=>bt.aWalkon===i||bt.bWalkon===i));
 if(wi==null)return false;
 const w=WALKONS[wi];
 const bt={aId:mc.id,bId:null,aName:mc.name,bName:w.name,bWalkon:wi,
  proWalkon:true,proRegional:true,lonelyPro:true,catchUp:true,result:null,
  callout:false,level:'pro',focus:'lonely-pro',division:mc.division,
  slot:'Catch-Up Bout — Lonely Pro vs Regional',repOnLine:0,manual:true,
  repScore:mc.reputation||0,starScore:starPower(mc),
  mainEligible:repTier(mc).mainEvent?1:0,eloScore:mc.elo||1000};
 let idx=card.bouts.findIndex(x=>!x.result&&x.level!=='regional'&&!x.walkonUndercard);
 if(idx<0)idx=card.bouts.findIndex(x=>!x.result);
 if(idx<0)return false;
 card.bouts.splice(idx,0,bt);
 card.mcBethCatchUpAddedAt=new Date().toISOString();
 db.settings.mcBethSatCatchUpAt=card.mcBethCatchUpAddedAt;
 const bell=card.scheduledAt?fmtCT(Date.parse(card.scheduledAt)):'Sat Dec 26, 8:00 PM CT';
 const lock=card.scheduledAt?fmtCT(Date.parse(card.scheduledAt)-2*3600e3):'Sat Dec 26, 6:00 PM CT';
 wire(`🥊 CARD UPDATE — Chad "MFM" McBeth is ON Saturday Beef. He was the odd Lightweight out and nobody sits a fight short: Catch-Up Bout vs Regional walk-on ${w.name} (${mc.division}, no catchweight) right after the Regional undercard. Stated Saturday Pro purse — $10,000 show / $10,000 win + bonuses — Pro record and Elo/rank build like any Pro bout, one contract fight burns, and ${w.name}'s Regional record tracks too. Schedule UNCHANGED: approaches lock ${lock}, first bell ${bell}, fight by fight. Bets open on the Card tab: /card`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='mcbeth-saturday-catchup';}
 audit('system','McBeth Saturday catch-up bout added vs '+w.name+' (schedule preserved)');
 saveDB();return true;}
/* Mason Jaxon + Devon as Lonely Pros (Jay, Dec 25, 11:42 PM CT):
   both signed Pros were left OFF the submitted Season 1 Week 1
   Saturday Beef — Mason (Men's Heavyweight, Hero's Mat) and Devon
   (Men's Lightweight, Dojo Bone Kai) would sit a fight short
   while everybody else eats. Booked as Lonely Pro vs Regional,
   SAME gender, SAME weight class, no catchweight: Devon vs the
   free Men's Lightweight gatekeeper (Deshawn Cole — Hank/Rudy
   open the undercard, Milo has McBeth) and Mason vs Marcus Vale,
   the new Men's Heavyweight Regional gatekeeper (there was NO
   Heavyweight walk-on before this — every gatekeeper was a
   Lightweight). Stated Saturday Pro purse $10k/$10k + bonuses,
   Pro record/Elo build, one contract fight burns each, walk-ons'
   Regional records track and they stay gatekeepers. Inserted
   after the McBeth catch-up, before the Pro Opening; the card is
   already submitted, so status, schedule, lock/bell, card
   instance and its hype/bets/viewers bucket are preserved
   exactly. Idempotent; never inserts once a result is in. */
function maybeAddMasonDevonSaturdayLonelyPros(){
 db.settings=db.settings||{};
 if(db.settings.masonDevonSatLonelyAt)return false;
 if(leagueScheduleInfo().overall>1)return false;
 const card=db.card;
 if(!card||!(card.bouts||[]).length||card.status==='complete')return false;
 if(card.bouts.some(bt=>bt.result))return false;
 const targets=['Mason Jaxon','Devon'].map(name=>
  db.fighters.find(f=>!f.retired&&f.name===name&&f.pro&&!f.auctionPool));
 if(targets.some(f=>!f))return false;
 const usedWalkons=new Set(card.bouts.flatMap(bt=>[bt.aWalkon,bt.bWalkon]).filter(i=>i!=null));
 const added=[];
 for(const f of targets){
  if(card.bouts.some(bt=>bt.aId===f.id||bt.bId===f.id))continue;
  const wi=[3,2,0,1,7,6,9,8,5,4].find(i=>WALKON_DIVISIONS[i]===f.division
   &&genderOf(WALKON_DIVISIONS[i])===genderOf(f.division)&&!usedWalkons.has(i));
  if(wi==null)return false;
  usedWalkons.add(wi);
  const w=WALKONS[wi];
  added.push({f,w,bt:{aId:f.id,bId:null,aName:f.name,bName:w.name,bWalkon:wi,
   proWalkon:true,proRegional:true,lonelyPro:true,catchUp:true,result:null,
   callout:false,level:'pro',focus:'lonely-pro',division:f.division,
   slot:'Lonely Pro vs Regional',repOnLine:0,manual:true,
   repScore:f.reputation||0,starScore:starPower(f),
   mainEligible:repTier(f).mainEvent?1:0,eloScore:f.elo||1000}});}
 if(!added.length){
  db.settings.masonDevonSatLonelyAt=new Date().toISOString();saveDB();return false;}
 let idx=card.bouts.findIndex(x=>!x.result&&x.level!=='regional'
  &&!x.walkonUndercard&&!x.proWalkon);
 if(idx<0)idx=card.bouts.findIndex(x=>!x.result);
 if(idx<0)return false;
 card.bouts.splice(idx,0,...added.map(x=>x.bt));
 card.masonDevonLonelyAddedAt=new Date().toISOString();
 db.settings.masonDevonSatLonelyAt=card.masonDevonLonelyAddedAt;
 const bell=card.scheduledAt?fmtCT(Date.parse(card.scheduledAt)):'Sat Dec 26, 8:00 PM CT';
 const lock=card.scheduledAt?fmtCT(Date.parse(card.scheduledAt)-2*3600e3):'Sat Dec 26, 6:00 PM CT';
 const lines=added.map(x=>x.f.name+' ('+x.f.division+') vs Regional walk-on '+x.w.name+' ('+x.f.division+')').join(' · ');
 wire(`🧭 CARD UPDATE — Mason Jaxon and Devon are ON Saturday Beef as Lonely Pros. Nobody signed sits a fight short: ${lines}. Same gender, same weight class, NO catchweight. Stated Saturday Pro purse — $10,000 show / $10,000 win + bonuses — Pro record and Elo/rank build like any Pro bout, one contract fight burns each, and the walk-ons' Regional records track too. Schedule UNCHANGED: approaches lock ${lock}, first bell ${bell}, fight by fight. Bets open on the Card tab: /card`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='mason-devon-lonely-pros';}
 audit('system','Mason/Devon Saturday lonely-Pro bouts added: '+lines+' (schedule preserved)');
 saveDB();return true;}

/* URGENT restore (Jay, Dec 26): Saturday Beef is the submitted
   card TONIGHT — 9 bouts, bets/hype/viewers/schedule stay as-is
   until it completes. Wednesday is prescheduled only and must
   never replace or bury it. If Saturday is missing/incomplete
   before the bell (no results), rebuild the exact submitted 9
   and reattach its engagement bucket; if it is intact, touch
   nothing except a missing schedule. Idempotent. */
const SATURDAY_WEEK1_EXPECTED=[
 ['Hank Keller','Rudy Pence'],['Chad "MFM" McBeth','Milo Tran'],
 ['Mason Jaxon','Marcus Vale'],['Devon','Deshawn Cole'],
 ['Steve Schaefer','Donovan James'],['Alex Coggins','David Pearcy'],
 ['James Carpenter','Jay Spacely'],['Dylan Woods','Bobby Bangers'],
 ['Tee Bonez','Spider Webb']];
function maybeRestoreSaturdayCardWeek1(){
 if(leagueScheduleInfo().overall>1)return false;
 const prev=db.card||{};
 if(prev.status==='complete'||(prev.bouts||[]).some(bt=>bt.result))return false;
 const have=(prev.bouts||[]).map(bt=>[bt.aName,bt.bName]);
 const intact=have.length===9&&SATURDAY_WEEK1_EXPECTED.every((e,i)=>have[i]&&have[i][0]===e[0]&&have[i][1]===e[1]);
 if(intact){
  let fixed=false;
  if(!prev.scheduledAt){prev.scheduledAt=new Date(saturdayBellAt(1)).toISOString();fixed=true;}
  if(prev.status!=='scheduled'&&prev.status!=='live'){prev.status='scheduled';fixed=true;}
  if(prev.autoRun!==true){prev.autoRun=true;fixed=true;}
  if(!prev.nextFightAt){prev.nextFightAt=prev.scheduledAt;fixed=true;}
  ensureCardInstance(prev,'saturday');
  if(fixed)saveDB();
  return fixed;}
 const byName=n=>db.fighters.find(f=>!f.retired&&f.name===n);
 const mc=byName('Chad "MFM" McBeth'),ma=byName('Mason Jaxon'),dv=byName('Devon');
 if(!mc||!ma||!dv)return false;
 const rows=[['w:0','w:1'],['f:'+mc.id,'w:2'],['f:'+ma.id,'w:7'],['f:'+dv.id,'w:3'],
  ...revisedSaturdayRows().slice(1)];
 const built=buildManualBouts(rows,'saturday',1,{allowRepeat:true});
 if(built.error){console.error('saturday restore',built.error);return false;}
 built.bouts.forEach((bt,i)=>{
  if(i===1)bt.slot='Catch-Up Bout — Lonely Pro vs Regional';
  if(i===2||i===3)bt.slot='Lonely Pro vs Regional';});
 /* Reattach engagement: keep prev instance/viewership if present;
    else find the orphan prediction bucket matching Saturday pairs. */
 let inst=prev.cardInstanceId||null;
 if(!inst){
  const pairKeys=new Set(built.bouts.filter(bt=>bt.aId&&bt.bId)
   .flatMap(bt=>['f:'+bt.aId+'v'+bt.bId,'f:'+bt.bId+'v'+bt.aId]));
  const others=new Set([db.wednesdayCard?.cardInstanceId,db.midweekCard?.cardInstanceId].filter(Boolean));
  const score={};
  for(const k of Object.keys(db.predictions||{})){
   const m=k.match(/^c:([^:]+):(f:\d+v\d+)$/);
   if(m&&pairKeys.has(m[2])&&!others.has(m[1]))
    score[m[1]]=(score[m[1]]||0)+Object.keys(db.predictions[k]||{}).length;}
  inst=Object.entries(score).sort((a,b)=>b[1]-a[1])[0]?.[0]||null;}
 const bell=prev.scheduledAt||new Date(saturdayBellAt(1)).toISOString();
 db.card={...prev,status:'scheduled',kind:'saturday',day:'saturday',season:1,week:1,
  overallWeek:1,bouts:built.bouts,manual:true,manualRevised:true,noCatchweight:true,
  autoRun:true,scheduledAt:bell,nextFightAt:prev.nextFightAt||bell,
  announceAt:prev.announceAt||new Date(Date.parse(bell)-5*60000).toISOString(),
  submittedAt:prev.submittedAt||new Date().toISOString(),
  submittedBy:prev.submittedBy||'Jay (submitted card restored Dec 26)',
  restoredAt:new Date().toISOString()};
 if(inst){db.card.cardInstanceId=inst;db.card.viewerCardKey=prev.viewerCardKey||inst;}
 ensureCardInstance(db.card,'saturday');
 wire('🔥 SATURDAY BEEF IS BACK ON TOP — tonight\'s submitted 9-bout card, approaches lock 6:00 PM CT, first bell 8:00 PM CT, fight by fight. Bets, hype and viewers stay exactly as they were until the card completes. Wednesday Grind is prescheduled below it — it does not replace tonight. /card');
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='saturday-card-restored';}
 audit('system','Saturday Week 1 card restored: 9 bouts, engagement instance '+(inst||'new')+', schedule '+bell);
 saveDB();return true;}

/* Wednesday Grind BOOKED (Jay, Dec 26): Season 1 Week 1 Wed
   Dec 30, lock 6 PM CT, bell 8 PM CT, submitted + scheduled.
   Current callouts first: the three ACCEPTED presser callouts
   queued for Wednesday seed the card (Dylan-Mason 6+6 Rep,
   Steve-Donovan 6+6, David-Alex 5+5) — a rematch only repeats
   when both fighters staked Rep on it. Every other pairing is
   fresh (never fought, not on Saturday): James-Chad, Devon-Jay,
   Bobby-Spider, and Tee Bonez, odd Heavyweight out, as Lonely
   Pro vs same-division Regional walk-on Marcus Vale. All 13
   signed Pros fight; nobody sits a fight short. Wednesday
   terms: $5k/$5k, half bonuses, signed fighters burn one
   contract fight. Every following week stays TBD — rankings,
   last outcome and accepted callouts book it after the prior
   card wraps. Idempotent; never overwrites a Wednesday card
   that already has bouts/results. */
function maybeBookWednesdayGrindWeek1(){
 db.settings=db.settings||{};
 if(db.settings.wednesdayGrindWeek1BookedAt)return false;
 if(leagueScheduleInfo().overall>1)return false;
 const existing=db.wednesdayCard;
 if(existing&&(existing.bouts||[]).length)return false;
 const byName=n=>db.fighters.find(f=>!f.retired&&f.name===n&&f.pro&&!f.auctionPool);
 const pairs=[['Steve Schaefer',null,'w:6'],['Donovan James',null,'w:10'],
  ['Tee Bonez',null,'w:7'],['Bobby Bangers','Spider Webb'],
  ['Alex Coggins','James Carpenter'],['David Pearcy','Devon'],
  ['Chad "MFM" McBeth','Jay Spacely'],['Dylan Woods','Mason Jaxon']];
 const rows=[['w:4','w:5']]; /* Ana Ruiz vs Tess Malone, Regional undercard */
 for(const[aName,bName,walkon]of pairs){
  const A=byName(aName),B=bName?byName(bName):null;
  if(!A||(bName&&!B))return false;
  rows.push(bName?['f:'+A.id,'f:'+B.id]:['f:'+A.id,walkon]);}
 const built=buildManualBouts(rows,'wednesday',1);
 if(built.error){console.error('wednesday booking',built.error);return false;}
 const card={status:'built',kind:'wednesday',day:'wednesday',season:1,week:1,
  overallWeek:1,bouts:built.bouts,at:new Date().toISOString(),
  manual:true,bookedByDirective:true,noCatchweight:true,noRepeatPairings:true,
  futureWeeksTbd:true,submittedAt:new Date().toISOString(),
  submittedBy:'Jay directive Dec 26'};
 /* Attach the accepted Wednesday callouts so stakes settle and
    the Saturday card-end reset preserves them (booked future). */
 let seeded=0;
 for(const bt of card.bouts){
  if(!bt.aId||!bt.bId)continue;
  const c=(db.callouts||[]).find(x=>(x.kind||'callout')==='callout'
   &&x.status==='accepted'&&x.escrowMatched&&!x.settledAt
   &&((x.fromId===bt.aId&&x.toId===bt.bId)||(x.fromId===bt.bId&&x.toId===bt.aId)));
  if(c){bt.callout=true;bt.calloutId=c.id;bt.repOnLine=(c.stake||0)*2;
   bt.focus='callout';c.bookedFor='wednesday-card';c.cardSlot=bt.slot;seeded++;}}
 const slotNames=['Regional Undercard','Lonely Pro vs Regional','Lonely Pro vs Regional','Lonely Pro vs Regional','Pro Opening Bout','Undercard','Featured Bout','Co-Main Event','Main Event'];
 card.bouts.forEach((bt,i)=>{if(slotNames[i])bt.slot=slotNames[i];relabelBoutPlacement(bt);});
 resetCardEngagement(card,'wednesday');
 scheduleCard(card,wednesdayBellAt(1));
 db.wednesdayCard=card;
 db.settings.wednesdayGrindWeek1BookedAt=new Date().toISOString();
 const lines=card.bouts.map(bt=>bt.slot+': '+bt.aName+' vs '+bt.bName
  +(bt.repOnLine?' ('+bt.repOnLine+' Rep on the line)':'')).join(' · ');
 wire(`⚙️ WEDNESDAY GRIND BOOKED — Wed Dec 30, lock 6 PM CT, bell 8 PM CT. ${lines}. $5k/$5k: /card`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='wednesday-grind-week1-booked';}
 audit('system','Wednesday Grind Week 1 booked+scheduled ('+card.bouts.length+' bouts, '+seeded+' accepted callouts seeded): '+lines);
 saveDB();return true;}


/* Rematches high-stakes only (Jay, Dec 26): 50+ Rep total on the
   line, 25+ each, or the pairing does not repeat. One-time boot
   enforcement: low-stakes rematch callouts already on the books
   expire with BOTH escrows refunded (no penalty, no cooldown),
   and the prescheduled Wednesday Grind shifts to fresh pairings
   (Steve/Donovan and David/Alex were repeats under 50). Saturday
   card, bets, hype and viewers are untouched. Dylan-Mason is a
   fresh pairing and stands. Idempotent via settings flag. */
function maybeEnforceRematch50(){
 db.settings=db.settings||{};
 if(db.settings.rematch50EnforcedAt)return false;
 let refunded=0,expired=0;
 for(const c of db.callouts||[]){
  if((c.kind||'callout')!=='callout')continue;
  if(c.status!=='open'&&c.status!=='accepted')continue;
  if(!c.escrowFrom&&!c.escrowMatched)continue;
  if((c.stake||0)*2>=REMATCH_MIN_TOTAL_REP)continue;
  if(!pairIsRematchExcluding(c.fromId,c.toId,db.wednesdayCard))continue;
  const wasAccepted=c.status==='accepted';
  refundCalloutEscrow(c,'rematch 50+ rule');
  if(wasAccepted)refundMatchedCalloutEscrow(c,'rematch 50+ rule');
  refunded+=(c.escrowFrom||0)+(wasAccepted?(c.escrowMatched||0):0);expired++;
  c.status='expired';c.resolvedAt=new Date().toISOString();c.rematch50Reset=true;
  c.bookedFor=null;c.cardSlot=null;
  c.detail=`Closed under the high-stakes rematch rule: rematches need ${REMATCH_MIN_TOTAL_REP}+ Rep total on the line (${REMATCH_MIN_EACH_REP}+ each). This was ${(c.stake||0)*2} total, so escrow refunded in full, no penalty, no cooldown. Run it back at 25+ each when the smoke is worth it.`;}
 let shifted=false,lines='';
 const wed=db.wednesdayCard;
 if(wed&&wed.overallWeek===1&&!(wed.bouts||[]).some(bt=>bt.result)){
  const byName=n=>db.fighters.find(f=>!f.retired&&f.name===n&&f.pro&&!f.auctionPool);
  const lightOptions=[
   [['Alex Coggins','James Carpenter'],['David Pearcy','Devon'],['Chad "MFM" McBeth','Jay Spacely']],
   [['Alex Coggins','Devon'],['David Pearcy','James Carpenter'],['Chad "MFM" McBeth','Jay Spacely']],
   [['Alex Coggins','Jay Spacely'],['David Pearcy','Chad "MFM" McBeth'],['Devon','James Carpenter']],
   [['Alex Coggins','James Carpenter'],['David Pearcy','Jay Spacely'],['Chad "MFM" McBeth','Devon']]];
  for(const light of lightOptions){
   const pairs=[['Steve Schaefer',null,'w:6'],['Donovan James',null,'w:10'],
    ['Tee Bonez',null,'w:7'],['Bobby Bangers','Spider Webb'],
    ...light,['Dylan Woods','Mason Jaxon']];
   const rows=[['w:4','w:5']];let ok=true;
   for(const[aName,bName,walkon]of pairs){
    const A=byName(aName),B=bName?byName(bName):null;
    if(!A||(bName&&!B)){ok=false;break;}
    rows.push(bName?['f:'+A.id,'f:'+B.id]:['f:'+A.id,walkon]);}
   if(!ok)continue;
   const built=buildManualBouts(rows,'wednesday',1);
   if(built.error)continue;
   for(const bt of built.bouts){
    if(!bt.aId||!bt.bId)continue;
    const c=(db.callouts||[]).find(x=>(x.kind||'callout')==='callout'
     &&x.status==='accepted'&&x.escrowMatched&&!x.settledAt
     &&((x.fromId===bt.aId&&x.toId===bt.bId)||(x.fromId===bt.bId&&x.toId===bt.aId)));
    if(c){bt.callout=true;bt.calloutId=c.id;bt.repOnLine=(c.stake||0)*2;
     bt.focus='callout';c.bookedFor='wednesday-card';c.cardSlot=bt.slot;}}
   const slotNames=['Regional Undercard','Lonely Pro vs Regional','Lonely Pro vs Regional','Lonely Pro vs Regional','Pro Opening Bout','Undercard','Featured Bout','Co-Main Event','Main Event'];
   built.bouts.forEach((bt,i)=>{if(slotNames[i])bt.slot=slotNames[i];relabelBoutPlacement(bt);});
   wed.bouts=built.bouts;wed.rematch50ShiftedAt=new Date().toISOString();
   wed.noRepeatPairings=true;wed.rematchMinTotalRep=REMATCH_MIN_TOTAL_REP;
   lines=built.bouts.map(bt=>bt.slot+': '+bt.aName+' vs '+bt.bName
    +(bt.repOnLine?' ('+bt.repOnLine+' Rep on the line)':'')).join(' · ');
   shifted=true;break;}}
 db.settings.rematch50EnforcedAt=new Date().toISOString();
 wire(`🔁 @Fighter REMATCHES = 50+ REP. 25+ each or no repeat.${expired?' '+expired+' low-stakes callout'+(expired===1?'':'s')+' closed, '+refunded+' Rep refunded.':''}${shifted?' Wednesday shifted fresh: '+lines+'.':''} /callouts`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='rematches-50-rep';}
 audit('system','rematch 50+ enforced: '+expired+' callouts expired, '+refunded+' Rep refunded, wednesday shifted='+shifted);
 saveDB();return true;}

/* ---------- Viewer FXP loop (Jay, Dec 25) ----------
   Every card: viewers pay BOTH fighters FXP win or lose — 1 under
   25 effective views, 5 at 25+, 10 at 100+ (UNIQUE viewers +
   combined Fans draw /50). Unique viewers are counted on EVERY
   surface — Card tab, Bracket page and fight Replays — deduped
   across surfaces, so refresh-spam never inflates a tier and
   replay watchers finally count. Paid per fight as it wraps,
   topped up to the final tier when the card completes, then
   viewership RESETS to zero for the upcoming card; replay views
   after that top the finished bout up through the same ledger.
   A ledger keyed card|bout|fighter makes every payout
   idempotent — reboots and re-runs can never double-pay, only
   top up a tier that rose. Christmas Card originally only
   counted /card loads, so its top-up credits the replay/bracket
   audience on file (reactions + predictions) plus every tracked
   bracket/replay unique viewer from here on. */

/* Per-card engagement (Jay, Dec 25): EVERY card is its own
   individual card. Hype meter, live viewers, replay viewers,
   predictions/bets, crowd reactions and viewer FXP live in a
   bucket keyed by the card INSTANCE — building/hand-setting a
   card starts its bucket at zero, settling archives the numbers
   and resets them, and nothing from a past card (Christmas
   included) bleeds into the next one. FXP pays from THAT card's
   unique viewers only. */
function cardInstanceId(card,kind){
 if(!card)return null;
 if(!card.cardInstanceId)
  card.cardInstanceId=(kind||card.kind||'card')+'-'+nid();
 return card.cardInstanceId;}
function scopedPredictKey(card,aId,bId){
 return 'c:'+cardInstanceId(card)+':f:'+aId+'v'+bId;}
function scopedReactKey(card){return 'c:'+cardInstanceId(card);}
/* FXP card bets (Jay, Dec 26): stake escrows from fighter balance at
   placement. Win = stake back + equal FXP profit (2x total). Lose =
   stake to the League pool. Draw/cancel/rebuild = refund. Picks made
   free before this rule stay free — never retro-charged. */
const FXP_BET_STAKES=[1,2,5,10];
function betEntry(v){return typeof v==='string'?{pick:v,stake:0,legacy:true}:v&&typeof v==='object'?v:null;}
function leagueFxpPool(){db.leagueFxpPool=db.leagueFxpPool||0;db.leagueFxpLedger=db.leagueFxpLedger||[];return db.leagueFxpPool;}
function betLedger(f,label,delta){f.betLedger=[{label,delta,at:new Date().toISOString()},...(f.betLedger||[])].slice(0,30);}
function refundUnsettledBetsInBucket(pre){
 for(const k of Object.keys(db.predictions||{})){if(!k.startsWith(pre))continue;
  for(const[uid,v]of Object.entries(db.predictions[k]||{})){const e=betEntry(v);
   if(!e||!(e.stake>0)||e.settled)continue;
   const f=db.fighters.find(x=>x.id===e.fighterId)||db.fighters.find(x=>x.userId===uid);
   if(f){f.fxp=(f.fxp||0)+e.stake;betLedger(f,'Bet refund — card rebuilt',e.stake);}
   e.settled=true;e.outcome='refunded';}}}
function settleFxpBets(card,bt,winnerSide){
 if(!card||!bt)return null;
 const aId=bt.aId??(bt.aWalkon!=null?9000+bt.aWalkon:null),bId=bt.bId??(bt.bWalkon!=null?9000+bt.bWalkon:null);
 if(aId==null||bId==null)return null;
 const key=scopedPredictKey(card,aId,bId),book=(db.predictions||{})[key]||{};
 let staked=0,paid=0,league=0,refunded=0,winners=0,losers=0;
 for(const[uid,v]of Object.entries(book)){const e=betEntry(v);
  if(!e||!(e.stake>0)||e.settled)continue;
  const f=db.fighters.find(x=>x.id===e.fighterId)||db.fighters.find(x=>x.userId===uid);
  e.settled=true;e.settledAt=new Date().toISOString();staked+=e.stake;
  if(!winnerSide){e.outcome='refunded';refunded+=e.stake;
   if(f){f.fxp=(f.fxp||0)+e.stake;betLedger(f,'Bet refund — '+(bt.slot||'bout'),e.stake);}}
  else if(e.pick===winnerSide){e.outcome='won';e.payout=e.stake*2;paid+=e.payout;winners++;
   leagueFxpPool();const fromPool=Math.min(db.leagueFxpPool,e.stake);db.leagueFxpPool-=fromPool;
   db.leagueFxpLedger=[{label:'Bet profit paid — '+(bt.slot||'bout'),delta:-e.stake,fromPool,at:e.settledAt},...db.leagueFxpLedger].slice(0,100);
   if(f){f.fxp=(f.fxp||0)+e.payout;betLedger(f,'Bet won — '+(bt.slot||'bout'),e.payout);}}
  else{e.outcome='lost';losers++;league+=e.stake;leagueFxpPool();db.leagueFxpPool+=e.stake;
   db.leagueFxpLedger=[{label:'Bet lost to League — '+(bt.slot||'bout'),delta:e.stake,at:e.settledAt},...db.leagueFxpLedger].slice(0,100);
   if(f)betLedger(f,'Bet lost to League — '+(bt.slot||'bout'),-e.stake);}}
 if(staked){bt.fxpBets={staked,paid,league,refunded,winners,losers,pool:leagueFxpPool(),at:new Date().toISOString()};
  audit('system',`FXP bets settled ${bt.slot||''}: staked ${staked}, paid ${paid}, league +${league}, refunded ${refunded}, pool ${db.leagueFxpPool}`);
  wire(`🎲 FXP BETS — ${bt.slot||'Bout'} settled. ${winners} winner${winners===1?'':'s'} paid ${paid} FXP${league?' · '+league+' FXP to the League':''}${refunded?' · '+refunded+' refunded':''}.`);}
 return bt.fxpBets||null;}
function findBetBout(key){
 const m=/^c:([a-z]+-\d+):f:(\d+)v(\d+)$/.exec(key||'');if(!m)return null;
 for(const card of[db.card,db.wednesdayCard,db.midweekCard]){
  if(!card||card.cardInstanceId!==m[1])continue;
  const bt=(card.bouts||[]).find(x=>String(x.aId??(x.aWalkon!=null?9000+x.aWalkon:''))===m[2]&&String(x.bId??(x.bWalkon!=null?9000+x.bWalkon:''))===m[3]);
  if(bt)return{card,bt};}
 return null;}
function pruneCardEngagement(instanceId){
 if(!instanceId)return;
 const pre='c:'+instanceId+':',exact='c:'+instanceId;
 refundUnsettledBetsInBucket(pre);
 for(const k of Object.keys(db.predictions||{}))
  if(k.startsWith(pre))delete db.predictions[k];
 for(const k of Object.keys(db.reactions||{}))
  if(k===exact||k.startsWith(pre))delete db.reactions[k];}
function resetCardEngagement(card,kind){
 if(!card)return card;
 pruneCardEngagement(card.cardInstanceId);
 card.cardInstanceId=(kind||card.kind||'card')+'-'+nid();
 card.viewerCardKey=card.cardInstanceId;
 resetViewership(card);
 card.viewerFxpSettledAt=null;card.viewershipArchive=null;
 card.engagementResetAt=new Date().toISOString();
 for(const bt of card.bouts||[]){delete bt.replayViewers;delete bt.viewers;delete bt.ppvBonus;}
 return card;}
function ensureCardInstance(card,kind){
 if(!card)return card;
 if(!card.cardInstanceId){
  card.cardInstanceId=(kind||card.kind||'card')+'-'+nid();
  card.viewerCardKey=card.viewerCardKey||card.cardInstanceId;
  /* One-time migration: predictions/reactions placed on THIS
     card under the old global keys move into its bucket; every
     other card's old hype/bets stop counting here. */
  db.predictions=db.predictions||{};db.reactions=db.reactions||{};
  for(const bt of card.bouts||[]){
   if(!bt.aId||!bt.bId)continue;
   const legacy='f:'+bt.aId+'v'+bt.bId,scoped=scopedPredictKey(card,bt.aId,bt.bId);
   if(db.predictions[legacy]&&!db.predictions[scoped])
    db.predictions[scoped]=db.predictions[legacy];}
  /* Legacy global 'card' reactions are NOT migrated: they cannot
     be told apart from a past card's hype, so this card's meter
     starts clean. Pair-matched predictions above are this card's
     own bets and carry into its bucket. */
  card.engagementResetAt=card.engagementResetAt||new Date().toISOString();}
 return card;}
function cardEngagementCounts(card){
 if(!card)return{predictions:0,reactions:0,hype:0};
 const pre='c:'+cardInstanceId(card)+':';
 let predictions=0;
 for(const[k,m]of Object.entries(db.predictions||{}))
  if(k.startsWith(pre))predictions+=Object.keys(m||{}).length;
 const rc=(db.reactions||{})[scopedReactKey(card)]||{};
 const reactions=['🔥','😱','👏','💥'].reduce((sum,e)=>sum+(rc[e]||0),0);
 return{predictions,reactions};}
function viewerFxpTier(views,A,B){
 const fans=(A?.fans||0)+(B?.fans||0);
 const effective=(views||0)+Math.floor(fans/50);
 return{views:views||0,fans,effective,bonus:effective>=100?10:effective>=25?5:1};}
function viewerKeyFor(req,user){
 if(user&&(user.discord||user.id||user.email))
  return 'u:'+(user.discord||user.id||user.email);
 const ip=String(req?.headers?.['x-forwarded-for']||req?.socket?.remoteAddress||'anon').split(',')[0].trim();
 const ua=String(req?.headers?.['user-agent']||'');
 return 'a:'+crypto.createHash('sha1').update(ip+'|'+ua).digest('hex').slice(0,16);}
function ensureViewership(o){
 if(!o)return null;
 if(!o.viewership){
  o.viewership={surfaces:{},unique:{},pageViews:0};
  /* Legacy buckets only tracked /card loads + a viewers map:
     seed the unique set from it so nobody already counted is lost. */
  for(const k of Object.keys(o.viewers||{})){
   o.viewership.unique[k]=(o.viewers||{})[k];
   const sf=o.viewership.surfaces.card=o.viewership.surfaces.card||{pageViews:0,unique:{}};
   sf.unique[k]=(o.viewers||{})[k];}
  o.viewership.pageViews=o.totalViews||0;
  if(o.viewership.surfaces.card)
   o.viewership.surfaces.card.pageViews=o.totalViews||0;}
 o.viewership.surfaces=o.viewership.surfaces||{};
 o.viewership.unique=o.viewership.unique||{};
 o.uniqueViewers=Object.keys(o.viewership.unique).length;
 return o.viewership;}
function viewershipCounts(o){
 const v=ensureViewership(o);
 const surfaces={};
 for(const[k,sf]of Object.entries(v?.surfaces||{}))
  surfaces[k]={pageViews:(sf&&sf.pageViews)||Number(sf)||0,unique:Object.keys((sf&&sf.unique)||{}).length};
 return{unique:Object.keys(v?.unique||{}).length,
  pageViews:v?.pageViews||0,surfaces};}
function recordSurfaceView(o,surface,vk){
 if(!o||!vk)return viewershipCounts(o||{});
 const v=ensureViewership(o),now=Date.now();
 let sf=v.surfaces[surface];
 if(!sf||typeof sf!=='object')sf=v.surfaces[surface]={pageViews:Number(sf)||0,unique:{}};
 sf.unique=sf.unique||{};
 sf.pageViews=(sf.pageViews||0)+1;sf.unique[vk]=now;
 v.pageViews=(v.pageViews||0)+1;v.unique[vk]=now;
 o.totalViews=v.pageViews;o.viewers=v.unique;
 o.uniqueViewers=Object.keys(v.unique).length;
 return viewershipCounts(o);}
function resetViewership(o){
 if(!o)return;
 o.viewership={surfaces:{},unique:{},pageViews:0};
 o.totalViews=0;o.viewers={};o.uniqueViewers=0;}
function unionUniqueViewers(objs){
 const set=new Set();
 for(const o of objs){if(!o)continue;ensureViewership(o);
  for(const k of Object.keys(o.viewership.unique||{}))set.add(k);}
 return set.size;}
function surfaceBreakdownText(counts){
 const names={card:'Card',bracket:'Bracket',replay:'Replays'};
 const parts=Object.entries(counts?.surfaces||{})
  .filter(([,v])=>v.unique||v.pageViews)
  .map(([k,v])=>`${names[k]||k} ${v.unique} unique`);
 return parts.length?parts.join(' · '):'no viewers yet';}
function cardViewerKey(card,kind){
 ensureCardInstance(card,kind);
 if(!card.viewerCardKey)card.viewerCardKey=card.cardInstanceId;
 return card.viewerCardKey;}
function awardViewerFxp(o){
 const{A,B}=o;if(!A||!B)return null;
 const t=viewerFxpTier(o.views,A,B);
 db.viewerFxpLedger=db.viewerFxpLedger||[];
 let delta=0;
 /* Catch-up bout vs a walk-on: only the signed Pro banks FXP. */
 for(const F of(o.fighters||[A,B])){
  const key=o.cardKey+'|'+o.boutKey+'|'+F.id;
  let e=db.viewerFxpLedger.find(x=>x.key===key);
  const paid=e?.amount||0,d=Math.max(0,t.bonus-paid);
  if(d>0){F.fxp=(F.fxp||0)+d;delta+=d;
   if(e){e.amount=t.bonus;e.views=t.views;e.effectiveViews=t.effective;e.updatedAt=new Date().toISOString();}
   else db.viewerFxpLedger.push({id:nid(),key,cardKey:o.cardKey,boutKey:o.boutKey,
    fighterId:F.id,fighterName:F.name,amount:t.bonus,views:t.views,
    effectiveViews:t.effective,at:new Date().toISOString()});
   audit('system',`viewer FXP +${d} to ${F.name} (${o.label||o.cardKey} ${o.boutKey}, tier ${t.bonus}, ${t.views} unique viewers + ${t.fans} Fans draw)`);}}
 if(delta>0&&o.announce!==false)
  wire(o.fighters&&o.fighters.length===1
   ?`👀 PPV BONUS — ${A.name} +${t.bonus} FXP, win or lose (${t.views} unique viewers across Card/Bracket/Replays + ${t.fans} combined Fans draw). Viewers pay the fighters.`
   :`👀 PPV BONUS — ${A.name} and ${B.name} +${t.bonus} FXP each, win or lose (${t.views} unique viewers across Card/Bracket/Replays + ${t.fans} combined Fans draw). Viewers pay the fighters.`);
 return{...t,delta};}
function settleCardViewerFxp(card,kind,label){
 if(!card)return null;
 const counts=viewershipCounts(card),views=counts.unique,cardKey=cardViewerKey(card,kind);
 let paid=0,fighters=0;
 for(const bt of card.bouts||[]){
  if(!bt.result||!bt.aId)continue;
  const A=db.fighters.find(f=>f.id===bt.aId),B=bt.bId?db.fighters.find(f=>f.id===bt.bId):null;
  if(!A||(!B&&!bt.proWalkon))continue;
  const r=awardViewerFxp({cardKey,boutKey:bt.slot+'-'+bt.aId+'-'+(bt.bId||('w'+bt.bWalkon)),
   label:label||cardKey,A,B:B||{name:bt.bName,fans:0},
   fighters:bt.proWalkon?[A]:undefined,views,announce:false});
  if(r){bt.viewers=views;bt.ppvBonus=r.bonus;paid+=r.delta;fighters+=bt.proWalkon?1:2;}}
 const engagement=cardEngagementCounts(card);
 card.viewershipArchive={cardKey,views,uniqueViewers:views,
  pageViews:counts.pageViews,surfaces:counts.surfaces,engagement,
  settledAt:new Date().toISOString()};
 /* This card's hype, bets, reactions and viewers archive with it
    and reset to zero — the next card starts its own bucket. */
 pruneCardEngagement(card.cardInstanceId);
 resetViewership(card);card.viewerFxpSettledAt=card.viewershipArchive.settledAt;
 card.engagementResetAt=new Date().toISOString();
 audit('system',`viewer FXP settled ${label||cardKey}: ${views} unique viewers (${surfaceBreakdownText(counts)}), +${paid} FXP top-up across ${fighters} fighter slots, viewership reset for upcoming card`);
 return{views,paid,fighters,cardKey};}
function christmasEvidenceViewers(matches){
 /* Bracket/replay page views were never tracked before Dec 25, so
    the Christmas audience on file is: unique users who predicted a
    Christmas matchup + crowd reactions left on Christmas replays.
    Both only happen by watching — a floor, not a guess. */
 const predictors=new Set();let reactions=0;
 for(const m of matches){
  for(const key of[predictKey(m.aId,m.bId),predictKey(m.bId,m.aId)])
   for(const uid of Object.keys((db.predictions||{})[key]||{}))
    predictors.add(uid);
  const boutIds=new Set();
  if(m.boutId)boutIds.add(m.boutId);
  for(const b of db.bouts||[])
   if(b.kind==='bracket'&&((b.fighterId===m.aId&&b.opponentId===m.bId)
     ||(b.fighterId===m.bId&&b.opponentId===m.aId)))boutIds.add(b.id);
  for(const id of boutIds){
   const rc=(db.reactions||{})['replay:'+id]||{};
   reactions+=REACTION_EMOJI.reduce((sum,e)=>sum+(rc[e]||0),0);}}
 return{predictors:predictors.size,reactions,
  total:predictors.size+reactions};}
function christmasTopupBasis(br,matches){
 /* Deterministic, growing basis: settled views + evidence growth +
    tracked bracket/replay unique viewers since the baseline.
    Recomputed the same way every boot — the ledger, not this
    number, decides who still gets paid. */
 const vf=br.viewerFxp=br.viewerFxp||{};
 const ev=christmasEvidenceViewers(matches);
 const tracked=viewershipCounts(br).unique;
 if(vf.topupBaseViews==null){
  vf.topupBaseViews=vf.views||db.card?.viewershipArchive?.views||0;
  vf.evidenceBaseline=vf.evidenceViewers!=null?ev.total:0;
  vf.trackedBaseline=vf.evidenceViewers!=null?tracked:0;}
 const views=vf.topupBaseViews
  +Math.max(0,ev.total-(vf.evidenceBaseline||0))
  +Math.max(0,tracked-(vf.trackedBaseline||0));
 return{views,evidence:ev,tracked};}
function settleChristmasViewerFxp(){
 const br=db.bracket;
 if(!br||br.status!=='complete')return false;
 if(db.settings.christmasViewerFxpSettledAt)
  return topUpChristmasViewerFxp();
 const matches=bracketMatches(br).filter(m=>m.result&&m.aId&&m.bId);
 if(!matches.length)return false;
 db.card=db.card||{status:'forming',bouts:[]};
 const ev=christmasEvidenceViewers(matches);
 const views=unionUniqueViewers([db.card,br])+ev.total;
 let paid=0;const lines=[];
 for(const m of matches){
  const A=db.fighters.find(f=>f.id===m.aId),B=db.fighters.find(f=>f.id===m.bId);
  if(!A||!B)continue;
  const r=awardViewerFxp({cardKey:'christmas-2026',
   boutKey:m.slot+'-'+m.aId+'-'+m.bId,label:'Christmas Card',A,B,views,announce:false});
  if(r){m.viewers=views;m.ppvBonus=r.bonus;paid+=r.delta;
   lines.push(`${A.name} +${r.bonus} · ${B.name} +${r.bonus}`);}}
 br.viewerFxp={views,totalPaid:paid,evidenceViewers:ev.total,
  settledAt:new Date().toISOString()};
 db.settings.christmasViewerFxpSettledAt=br.viewerFxp.settledAt;
 const counts=viewershipCounts(db.card);
 db.card.viewershipArchive={cardKey:'christmas-2026',views,
  uniqueViewers:views,pageViews:counts.pageViews,surfaces:counts.surfaces,
  settledAt:br.viewerFxp.settledAt};
 resetViewership(db.card);
 audit('system',`Christmas viewer FXP settled: ${views} unique viewers (Card/Bracket/Replays + ${ev.total} reaction/prediction evidence), +${paid} FXP to ${matches.length*2} fighters, viewership reset for upcoming card`);
 wire(`👀 CHRISTMAS VIEWER FXP PAID — ${views} unique viewers across Card, Bracket and Replays paid both fighters in every match, win or lose: ${lines.join(' · ')}. That's the loop: viewers pay the fighters, then viewership resets to zero for the upcoming card. Season 1 Week 1, bring the eyes.`);
 const evd=db.discordEvents[db.discordEvents.length-1];
 if(evd){evd.pingRole='Fighter';evd.ping=true;evd.mention='@Fighter';evd.announcement='christmas-viewer-fxp';}
 saveDB();return true;}
function topUpChristmasViewerFxp(){
 const br=db.bracket;
 if(!br||br.status!=='complete'||!db.settings.christmasViewerFxpSettledAt)
  return false;
 const matches=bracketMatches(br).filter(m=>m.result&&m.aId&&m.bId);
 if(!matches.length)return false;
 const hadBase=br.viewerFxp?.topupBaseViews!=null;
 const{views,evidence,tracked}=christmasTopupBasis(br,matches);
 let paid=0;const lines=[];
 for(const m of matches){
  const A=db.fighters.find(f=>f.id===m.aId),B=db.fighters.find(f=>f.id===m.bId);
  if(!A||!B)continue;
  const before=[A,B].map(F=>(db.viewerFxpLedger||[])
   .find(x=>x.key==='christmas-2026|'+m.slot+'-'+m.aId+'-'+m.bId+'|'+F.id)?.amount||0);
  const r=awardViewerFxp({cardKey:'christmas-2026',
   boutKey:m.slot+'-'+m.aId+'-'+m.bId,label:'Christmas Card',A,B,views,announce:false});
  if(r&&r.delta>0){m.viewers=views;m.ppvBonus=r.bonus;paid+=r.delta;
   lines.push(`${A.name} +${r.bonus-before[0]} · ${B.name} +${r.bonus-before[1]}`);}}
 br.viewerFxp.views=Math.max(br.viewerFxp.views||0,views);
 br.viewerFxp.evidenceViewers=evidence.total;
 br.viewerFxp.trackedViewers=tracked;
 br.viewerFxp.totalPaid=(br.viewerFxp.totalPaid||0)+paid;
 if(paid>0){
  br.viewerFxp.toppedUpAt=new Date().toISOString();
  audit('system',`Christmas viewer FXP top-up: basis ${views} unique viewers (${evidence.total} reaction/prediction evidence + ${tracked} tracked Bracket/Replay unique), +${paid} FXP delta only`);
  wire(`👀 CHRISTMAS REPLAY VIEWERS COUNTED — bracket and replay watchers were missing from the first payout, so they are credited now: ${views} unique viewers on the Christmas Card. Top-up paid, win or lose: ${lines.join(' · ')}. Every Bracket and Replay view keeps counting toward the fighters — nobody who watched gets skipped.`);
  const evd=db.discordEvents[db.discordEvents.length-1];
  if(evd){evd.pingRole='Fighter';evd.ping=true;evd.mention='@Fighter';evd.announcement='christmas-viewer-fxp-topup';}}
 if(paid>0||!hadBase)saveDB();return paid>0;}
function recordReplayView(b,vk){
 if(!b||!vk)return null;
 b.replayViewers=b.replayViewers||{};b.replayViewers[vk]=Date.now();
 b.replayViews=(b.replayViews||0)+1;
 const unique=Object.keys(b.replayViewers).length;
 if(b.kind==='bracket'&&db.bracket){
  recordSurfaceView(db.bracket,'replay',vk);
  try{topUpChristmasViewerFxp();}catch(e){console.error('christmas viewer topup',e.message);}
  return{unique,bucket:'christmas'};}
 /* Saturday/midweek bout: count toward its card; if that card
    already settled, replay uniques top that bout up past the
    archived audience through the ledger (delta only). */
 for(const[card,kind,label]of[[db.card,'saturday','Saturday Beef'],
   [db.wednesdayCard,'wednesday','Wednesday Grind'],
   [db.midweekCard,'callout','Midweek Smoke']]){
  if(!card||!(card.bouts||[]).length)continue;
  const bt=(card.bouts||[]).find(x=>{
   if(!x.boutId)return false;
   if(x.boutId===b.id)return true;
   const main=(db.bouts||[]).find(y=>y.id===x.boutId);
   return main&&b.fightKey&&main.fightKey===b.fightKey;});
  if(!bt)continue;
  recordSurfaceView(card,'replay',vk);
  bt.replayViewers=bt.replayViewers||{};bt.replayViewers[vk]=Date.now();
  if(bt.result&&card.viewerFxpSettledAt){
   const A=db.fighters.find(f=>f.id===bt.aId),B=bt.bId?db.fighters.find(f=>f.id===bt.bId):null;
   if(A&&(B||bt.proWalkon)){
    const views=(card.viewershipArchive?.views||0)
     +Object.keys(bt.replayViewers).length;
    const r=awardViewerFxp({cardKey:cardViewerKey(card,kind),
     boutKey:bt.slot+'-'+bt.aId+'-'+(bt.bId||('w'+bt.bWalkon)),label,A,
     B:B||{name:bt.bName,fans:0},fighters:bt.proWalkon?[A]:undefined,views});
    if(r&&r.delta>0){bt.viewers=views;bt.ppvBonus=r.bonus;}}}
  return{unique,bucket:kind};}
 /* Regional / older replay: its own card already settled (or it
    was never a card bout) — watching it does NOT inflate the
    upcoming card. Every card's viewers are its own. */
 return{unique,bucket:'archive'};}

/* ---------- Card runner: submit = final approve, then auto-run ----------
   One fight at a time, result announced only after it wraps, next
   fight 2 minutes later. Wednesday Grind (kind 'wednesday',
   Regional undercard + Draftee Pro meat, $5k/$5k, contract burns),
   Saturday Beef (kind 'saturday', Regional undercard + Owner Pro
   meat, $10k/$10k), legacy callout smoke (kind 'callout', no burn). */

/* ---------- 🎤 Post-fight promo Rep staking — REAL (Jay, Dec 26) ----------
   Set BEFORE the match on the dashboard approach form (locks with
   approaches, 2h before first bell; default 2 Rep, choices 0/1/2/3/5
   + an optional "callout if I win" line). Winner gets the octagon
   interview promo moment and GAINS their stake in Rep; loser gets no
   promo and LOSES their stake (floored at 0); draw = nobody moves.
   Settles on every official card bout (Sat/Wed/callout smoke, lonely
   Pro vs walk-on for the signed Pro). Walk-on gatekeepers carry no
   Rep, so their side stakes 0. Stored on the bout + card bout so the
   official V8 replay ceremony shows the exact settlement. */
function promoStakeOf(f){const v=parseInt(f&&f.promoStake,10);
 return [0,1,2,3,5].includes(v)?v:2;}
function promoCalloutOf(f){return String((f&&f.promoCallout)||'').trim().slice(0,60);}
function settlePromoStake(A,B,r,fightKey){
 const stake=[A?promoStakeOf(A):0,B&&B.id?promoStakeOf(B):0];
 const callout=[A?promoCalloutOf(A):'',B&&B.id?promoCalloutOf(B):''];
 const winner=r.winner==='me'?A:r.winner==='opp'?B:null;
 const loser=r.winner==='me'?B:r.winner==='opp'?A:null;
 let gained=0,lost=0;
 if(winner&&winner.id){const i=winner===A?0:1;gained=stake[i];
  if(gained)addRep(winner,gained);}
 if(loser&&loser.id){const i=loser===A?0:1;
  lost=Math.min(stake[i],loser.reputation||0);
  if(stake[i])addRep(loser,-stake[i],{activity:false});}
 const out={stake,callout,gained,lost,
  winnerName:winner?winner.name:null,loserName:loser?loser.name:null,
  draw:!winner,settledAt:new Date().toISOString()};
 if(fightKey)for(const b of db.bouts||[]){
  if(b.fightKey!==fightKey)continue;
  const flip=A&&b.fighterId!==A.id;
  b.promoStake=flip?[stake[1],stake[0]]:stake;
  b.promoCallout=flip?[callout[1],callout[0]]:callout;
  b.promoSettled=true;b.promoGained=flip?(winner===B?gained:0):(winner===A?gained:0);
  b.promoLost=flip?(loser===B?lost:0):(loser===A?lost:0);}
 if(winner&&(gained||lost))wire(`🎤 PROMO STAKE — ${winner.name} takes the mic${callout[winner===A?0:1]?` ("${callout[winner===A?0:1]}")`:''} and banks +${gained} Rep for the promo moment. ${loser?loser.name+' gets no promo and drops -'+lost+' Rep.':''} Stakes were set before the match.`);
 else if(!winner&&(stake[0]||stake[1]))wire(`🎤 PROMO STAKE — draw, no mic for anybody: ${A?A.name:'A'} ${stake[0]} Rep / ${B?B.name:'B'} ${stake[1]} Rep stakes refunded, nobody moves.`);
 return out;}
function maybeQueueActionV8OfficialAnnouncement(){
 db.settings=db.settings||{};
 if(db.settings.actionV8OfficialAnnouncedAt)return false;
 db.settings.actionV8OfficialAnnouncedAt=new Date().toISOString();
 wire(`🎬 ACTION V8 IS OFFICIAL — every replay, every card. Watch: /card`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='action-v8-official';}
 audit('system','Action V8 official + promo staking announcement queued @Fighter');saveDB();return true;}
function maybeQueueDopamineDeclutterAnnouncement(){
 db.settings=db.settings||{};
 if(db.settings.dopamineDeclutterAnnouncedAt)return false;
 db.settings.dopamineDeclutterAnnouncedAt=new Date().toISOString();
 wire(`⚡ @Fighter SITE CLEANED UP — daily quests up top, one tap to everything.`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='dopamine-declutter';}
 audit('system','dopamine declutter announcement queued @Fighter');saveDB();return true;}
function maybeQueuePixelCardAnnouncement(){
 db.settings=db.settings||{};
 if(db.settings.pixelCardRevampAnnouncedAt)return false;
 db.settings.pixelCardRevampAnnouncedAt=new Date().toISOString();
 wire(`🥊 @Fighter NEW FIGHTER LOOK — the blocky card man is GONE. Your fighter card now stands in a real guard stance with human proportions: Slim, Athletic and Chunky bodies, MMA gloves, chest tattoo up front, body tucked into the shorts. Check yourself out: /dashboard`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='pixel-card-revamp';}
 audit('system','pixel card revamp announcement queued @Fighter');saveDB();return true;}
function maybeQueueSwipeFxpBetsAnnouncement(){
 db.settings=db.settings||{};
 if(db.settings.swipeFxpBetsAnnouncedAt)return false;
 db.settings.swipeFxpBetsAnnouncedAt=new Date().toISOString();
 wire(`🎲 @Fighter FXP BETS ARE LIVE — swipe the Card, stake 1/2/5/10 FXP. Win 2x. Lose it to the League. Balance required. /card`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='swipe-fxp-bets';}
 audit('system','swipe card + FXP bets announcement queued @Fighter');saveDB();return true;}
function runNextCardFightInner(card,opts={}){
 const bt=(card.bouts||[]).find(x=>!x.result);if(!bt)return null;
 const kind0=opts.kind||card.kind||'saturday';
 if(bt.walkonUndercard){
  /* Regional walk-on undercard: journeymen open the card when no
     Regional fighters are signed yet. No purse/Elo moves — they are
     the gate, not the roster — but their Regional record IS tracked
     (Jay, Dec 25), same as any Regional fighter's. */
  const pa=betaResolvePick('w:'+bt.aWalkon),pb=betaResolvePick('w:'+bt.bWalkon);
  if(!pa||!pb){bt.result='Cancelled — walk-on unavailable';bt.cancelled=true;settleFxpBets(card,bt,null);return bt;}
  const r=simBout(pa.clone,pb.clone);
  creditWalkonRecord(pa.clone.name,r.winner==='me'?'W':r.winner==='opp'?'L':'D');
  creditWalkonRecord(pb.clone.name,r.winner==='opp'?'W':r.winner==='me'?'L':'D');
  bt.aRegionalRecord=walkonRecordText(pa.clone.name);
  bt.bRegionalRecord=walkonRecordText(pb.clone.name);
  bt.result=betaSummary(pa.clone,pb.clone,r)+' (Regional undercard — walk-ons, no purse · Regional records: '+pa.clone.name+' '+bt.aRegionalRecord+', '+pb.clone.name+' '+bt.bRegionalRecord+')';
  bt.winnerName=r.winner==='me'?pa.clone.name:r.winner==='opp'?pb.clone.name:null;
  bt.finish=!!r.finish;bt.at=new Date().toISOString();card.nextFightAt=null;
  /* Official V8 replay for the undercard too: a stored bout row with
     no signed fighter attached (history stays clean, replay is real). */
  const woBout={id:nid(),fighterId:null,fighterName:pa.clone.name,
   opponentId:null,opponentName:pb.clone.name,opponentStyle:pb.clone.style||null,
   meStyle:pa.clone.style||null,division:pa.clone.division||pb.clone.division||null,
   kind:kind0,recordClass:'amateur',level:'regional',
   result:r.winner==='me'?'W':r.winner==='opp'?'L':'D',winner:r.winner,
   method:r.method||(r.finish?r.finish.method:'Decision'),
   summary:bt.result,rounds:r.rounds,total:r.total,scorecards:r.scorecards||null,
   decision:r.decision||null,deductions:r.deductions||[],finish:r.finish||null,
   stats:r.stats||null,events:r.events||[],
   meLook:pa.clone.look||null,meBuild:pa.clone.build||null,
   oppLook:pb.clone.look||null,oppBuild:pb.clone.build||null,
   meSnapshot:pa.clone,oppSnapshot:pb.clone,
   promoStake:[0,0],promoCallout:['',''],promoSettled:true,
   walkonUndercard:true,at:bt.at};
  db.bouts.unshift(woBout);bt.boutId=woBout.id;bt.promoStake=[0,0];settleFxpBets(card,bt,r.winner==='me'?'a':r.winner==='opp'?'b':null);
  wire(`🥋 REGIONAL UNDERCARD — ${bt.result}. The gatekeepers open the card; Pro meat is next.`);
  if(card.bouts.every(x=>x.result)){
   card.status='complete';card.completedAt=new Date().toISOString();
   settleCardViewerFxp(card,kind0,kind0==='wednesday'?'Wednesday Grind':'Saturday Beef');
   try{archiveCompletedCard(card,kind0);}catch(e){console.error('archive card',e.message);}
   try{resetCalloutsOnCardEnd(card,kind0,kind0==='wednesday'?'Wednesday Grind':'Saturday Beef');}catch(e){console.error('callout reset',e.message);}
   wire(`🏁 ${kind0==='wednesday'?'WEDNESDAY GRIND':'SATURDAY BEEF'} COMPLETE — viewership and callouts reset for the upcoming card, presser open fresh.`);}
  else{card.status='live';
   const nx=card.bouts.find(x=>!x.result);
   wire(`⏭️ NEXT UP — ${nx.slot}: ${db.fighters.find(f=>f.id===nx.aId)?.name||nx.aName||'TBA'} vs ${db.fighters.find(f=>f.id===nx.bId)?.name||nx.bName||'TBA'}. Watch the replay, next bell announced soon.`);}
  return bt;}
 if(bt.proWalkon){
  /* Catch-up bout: signed Pro vs same-division Regional walk-on.
     Stated Pro purse pays, Pro record/Elo build, one contract
     fight burns; the walk-on's Regional record tracks and they
     stay a gatekeeper. Viewer FXP banks to the Pro only. */
  const A=db.fighters.find(f=>f.id===bt.aId);
  const pick=betaResolvePick('w:'+bt.bWalkon);
  if(!A||!pick){bt.result='Cancelled — fighter unavailable';bt.cancelled=true;settleFxpBets(card,bt,null);
   bt.at=new Date().toISOString();card.nextFightAt=null;return bt;}
  const W=pick.clone,kind=opts.kind||card.kind||'saturday';
  W.division=bt.division||A.division;W.pro=false;W.elo=1000;W.fans=0;
  W.weight=Math.min(W.weight||165,(FRAME[A.division]?.w[1]??170)-5);
  W.height=W.height||70;W.reach=W.reach||72;W.energy=100;
  const r=simBout(A,W);
  const fightKey=(kind==='wednesday'?'wed-':'sat-')+A.id+'-w'+bt.bWalkon+'-'+Date.now();
  const base=kind==='wednesday'?5000:10000;
  let purse=base+(r.winner==='me'?base:0);
  const miss=A.weight>(FRAME[A.division]?.w[1]??999);
  if(miss){purse-=base/2;if(r.winner==='me')purse-=base/2;
   wire(`⚖️ WEIGHT MISS — ${A.name} over ${FRAME[A.division].w[1]} lb. Half show money and half win bonus forfeited.`);}
  bt.weightMiss={A:miss,B:false};
  let bonus=0;const bonusNotes=[],bs=kind==='wednesday'?0.5:1;
  const close=!r.finish&&(Math.abs(r.total[0]-r.total[1])<=1||['SD','MD'].includes(r.decision?.abbr));
  if(close||(r.finish&&r.finish.round>=3)){bonus+=5000*bs;
   bonusNotes.push(`🏆 FIGHT BONUS — ${A.name} +${money(5000*bs)}.`);}
  if(r.finish&&r.winner==='me'){const k2=/submission/i.test(r.finish.method)?'SUBMISSION':'KO';
   bonus+=7500*bs;
   bonusNotes.push(`🏆 ${k2} BONUS — ${A.name} +${money(5000*bs)} performance + ${money(2500*bs)} finish bonus.`);}
  if(r.winner==='me'&&(A.winStreak||0)>=2){const sb=Math.min(5000,A.winStreak*1000);
   bonus+=sb*bs;
   bonusNotes.push(`🔥 WIN STREAK BONUS — ${A.name} (${A.winStreak} straight) +${money(sb)}.`);}
  purse+=bonus;bt.bonuses={A:bonus,B:0};bt.finish=!!r.finish;
  bt.winnerId=r.winner==='me'?A.id:null;
  bt.winnerName=r.winner==='me'?A.name:r.winner==='opp'?W.name:null;
  for(const n of bonusNotes)wire(n);
  creditWalkonRecord(W.name,r.winner==='opp'?'W':r.winner==='me'?'L':'D');
  bt.bRegionalRecord=walkonRecordText(W.name);
  recordBout(A,W.name,r,kind,Math.max(0,purse),{opponent:W,announce:false,
   fightKey,level:'pro',recordClass:'pro',proRegional:true,
   overallWeek:card.overallWeek||null,cardDay:kind});
  awardGymSeasonPoints(A,W,r,bt,pairHeat(A.id,null,A.name,W.name));
  bt.promo=settlePromoStake(A,W,r,fightKey);bt.promoStake=bt.promo.stake;bt.promoCallout=bt.promo.callout;settleFxpBets(card,bt,r.winner==='me'?'a':r.winner==='opp'?'b':null);
  bt.result=announceFightResult(A,W,r,kind,{level:'pro',recordClass:'pro',proRegional:true});
  wire(`🧭 CATCH-UP — ${A.name} vs ${W.name}. Pro purse ${money(Math.max(0,purse))}.`);
  A.energyUpdatedAt=Date.now();
  {const views=viewershipCounts(card).unique;
   const vr=awardViewerFxp({cardKey:cardViewerKey(card,kind),
    boutKey:bt.slot+'-'+bt.aId+'-w'+bt.bWalkon,
    label:kind==='wednesday'?'Wednesday Grind':'Saturday Beef',
    A,B:W,fighters:[A],views});
   if(vr){bt.viewers=views;bt.ppvBonus=vr.bonus;}}
  {const views=viewershipCounts(card).unique,totalFansRaw=(A.fans||0);
   const gate=views*100+Math.min(10000,totalFansRaw*5);
   const g=gymOf(A);
   if(g&&!g.local&&gate){g.treasury=(g.treasury||0)+gate;
    wire(`🎟️ GATE — ${g.name} +${money(gate)} gate share (${A.name} ${A.fans||0} Fans; pool ${money(gate)} = views + fan draw).`);}
   if(kind==='saturday')runSponsorWars();}
  bt.boutId=db.bouts.find(x=>x.fightKey===fightKey&&x.fighterId===A.id)?.id||null;
  bt.at=new Date().toISOString();card.nextFightAt=null;
  if(card.bouts.every(x=>x.result)){
   card.status='complete';card.completedAt=new Date().toISOString();
   const vSettle=settleCardViewerFxp(card,kind,kind==='wednesday'?'Wednesday Grind':'Saturday Beef');
   try{archiveCompletedCard(card,kind);}catch(e){console.error('archive card',e.message);}
   try{resetCalloutsOnCardEnd(card,kind,kind==='wednesday'?'Wednesday Grind':'Saturday Beef');}catch(e){console.error('callout reset',e.message);}
   if(kind==='saturday'){
    const info=leagueScheduleInfo();
    db.settings.season=info.season;db.settings.week=info.overall;
    assessAllGymUpkeep('card complete, week rollover');
    wire(`🏁 SATURDAY BEEF COMPLETE — Season ${card.season||info.season} Week ${card.week||info.week} done. Viewer FXP paid (${vSettle.views} viewers). Replays: /card · Wed bell ${fmtCT(nextWednesdayCardBell())}.`);}
   else wire(`🏁 WEDNESDAY GRIND COMPLETE — Season ${card.season||leagueScheduleInfo().season} Week ${card.week||leagueScheduleInfo().week}done. Viewer FXP paid (${vSettle.views} viewers). Sat bell ${fmtCT(nextSaturdayBell())}.`);}
  else{card.status='live';
   const nx=card.bouts.find(x=>!x.result);
   wire(`⏭️ NEXT UP — ${nx.slot}: ${db.fighters.find(f=>f.id===nx.aId)?.name||nx.aName||'TBA'} vs ${db.fighters.find(f=>f.id===nx.bId)?.name||nx.bName||'TBA'}. Watch the replay, next bell announced soon.`);}
  return bt;}
 const A=db.fighters.find(f=>f.id===bt.aId),B=db.fighters.find(f=>f.id===bt.bId);
 if(!A||!B){bt.result='Cancelled — fighter unavailable';settleFxpBets(card,bt,null);return bt;}
 if(protectedMoneyMatchBlocked(A,B,card.overallWeek)){
  bt.result='Cancelled — matchup not available.';
  bt.cancelled=true;bt.at=new Date().toISOString();card.nextFightAt=null;settleFxpBets(card,bt,null);
  wire(`🥊 BOUT CANCELLED — ${bt.slot}. Card rebuilds.`);
  return bt;}
 annotateBoutDivision(bt,A,B);
 const kind=opts.kind||card.kind||'saturday';
 if(!sameDivision(A,B)){
  /* Legacy cross-division bout built before the rule: it does not
     run. No catchweight, ever — rebuild the card in-division. */
  bt.result=`Cancelled — no catchweight bouts. ${A.name} (${A.division}) vs ${B.name} (${B.division}) crosses divisions; rebuild the card same-division.`;
  bt.cancelled=true;bt.at=new Date().toISOString();card.nextFightAt=null;settleFxpBets(card,bt,null);
  wire(`🚫 BOUT CANCELLED — ${bt.slot}: ${A.name} vs ${B.name} was a cross-division pairing. No catchweight bouts in UVC. Rebuild the card same gender/division; the lowest-ranked Pro left over fights a same-division Regional instead.`);
  return bt;}
 const regional=bt.level==='regional';
 const proRegional=!!bt.proRegional;
 const r=simBout(A,B);
 const fightKey=(kind==='callout'?'smoke-':kind==='wednesday'?'wed-':'sat-')+A.id+'-'+B.id+'-'+Date.now();
 const base=regional?0:(kind==='wednesday'||kind==='callout')?5000:10000;
 let purseA=base+(r.winner==='me'?base:0),purseB=base+(r.winner==='opp'?base:0);
 const missA=!regional&&A.weight>(FRAME[A.division]?.w[1]??999);
 const missB=!regional&&B.weight>(FRAME[B.division]?.w[1]??999);
 const missAmt=base/2;
 if(missA){purseB+=missAmt;purseA-=missAmt;if(r.winner==='me')purseA-=missAmt;
  wire(`⚖️ WEIGHT MISS — ${A.name} over ${FRAME[A.division].w[1]} lb. Half show to ${B.name}, half win bonus lost.`);}
 if(missB){purseA+=missAmt;purseB-=missAmt;if(r.winner==='opp')purseB-=missAmt;
  wire(`⚖️ WEIGHT MISS — ${B.name} over ${FRAME[B.division].w[1]} lb. Half show to ${A.name}, half win bonus lost.`);}
 bt.weightMiss={A:missA,B:missB};
 let bonusA=0,bonusB=0;const bonusNotes=[];
 if((kind==='saturday'||kind==='wednesday')&&!regional){
  const bs=kind==='wednesday'?0.5:1;
  const close=!r.finish&&(Math.abs(r.total[0]-r.total[1])<=1||['SD','MD'].includes(r.decision?.abbr));
  if(close||(r.finish&&r.finish.round>=3)){bonusA+=5000*bs;bonusB+=5000*bs;
   bonusNotes.push(`🏆 FIGHT BONUS — ${A.name} and ${B.name} +${money(5000*bs)} each.`);}
  if(r.finish){const fin=r.finish.winner==='me'?A:B;
   const k2=/submission/i.test(r.finish.method)?'SUBMISSION':'KO';
   if(fin===A)bonusA+=7500*bs;else bonusB+=7500*bs;
   bonusNotes.push(`🏆 ${k2} BONUS — ${fin.name} +${money(5000*bs)} performance + ${money(2500*bs)} finish bonus.`);}
  const wf=r.winner==='me'?A:r.winner==='opp'?B:null;
  if(wf&&(wf.winStreak||0)>=2){const sb=Math.min(5000,wf.winStreak*1000);
   if(wf===A)bonusA+=sb*bs;else bonusB+=sb*bs;
   bonusNotes.push(`🔥 WIN STREAK BONUS — ${wf.name} (${wf.winStreak} straight) +${money(sb)}.`);}
  if(/main event/i.test(bt.slot||'')&&!/co-main/i.test(bt.slot||'')){bonusA+=5000*bs;bonusB+=5000*bs;
   bonusNotes.push(`⭐ MAIN EVENT BONUS — ${A.name} and ${B.name} +${money(5000*bs)} each.`);}
  else if(/co-main/i.test(bt.slot||'')){bonusA+=2500*bs;bonusB+=2500*bs;
   bonusNotes.push(`⭐ CO-MAIN BONUS — ${A.name} and ${B.name} +${money(2500*bs)} each.`);}}
 purseA+=bonusA;purseB+=bonusB;bt.bonuses={A:bonusA,B:bonusB};bt.finish=!!r.finish;
 const winnerF=r.winner==='me'?A:r.winner==='opp'?B:null;
 bt.winnerId=winnerF?winnerF.id:null;
 for(const n of bonusNotes)wire(n);
 const spotlight=/main event/i.test(bt.slot||'');
 /* Lonely Pro vs Regional: stated purse awards pay BOTH fighters,
    the Pro's record/rank build as Pro, the Regional's record stays
    Amateur and they stay Regional. Elo moves for both. */
 recordBout(A,B.name,r,kind,Math.max(0,purseA),{opponent:B,announce:false,fightKey,spotlight,level:bt.level||(regional?'regional':'pro'),recordClass:regional?'amateur':(A.pro?'pro':'amateur'),proRegional,overallWeek:card.overallWeek||null,cardDay:kind});
 recordBout(B,A.name,mirroredResult(r),kind,Math.max(0,purseB),{opponent:A,announce:false,fightKey,spotlight,level:bt.level||(regional?'regional':'pro'),recordClass:regional?'amateur':(B.pro?'pro':'amateur'),proRegional,overallWeek:card.overallWeek||null,cardDay:kind});
 const heat=pairHeat(A.id,B.id,A.name,B.name);
 settleCalloutStake(A,B,winnerF,fightKey);
 bt.promo=settlePromoStake(A,B,r,fightKey);bt.promoStake=bt.promo.stake;bt.promoCallout=bt.promo.callout;settleFxpBets(card,bt,r.winner==='me'?'a':r.winner==='opp'?'b':null);
 awardGymSeasonPoints(A,B,r,bt,heat);
 bt.result=announceFightResult(A,B,r,kind,{level:bt.level||(regional?'regional':'pro'),recordClass:regional?'amateur':'pro',proRegional});
 if(proRegional){const proF=A.pro?A:B,regF=A.pro?B:A;
  wire(`🧭 LONELY PRO — ${proF.name} vs Regional ${regF.name}. Stated purse paid.`);}
 for(const F of[A,B]){F.energyUpdatedAt=Date.now();
  /* A Regional stepping up vs a lonely Pro stays Regional — only
     Pros already Pro get free-agent bookkeeping here. */
  if((kind==='saturday'||kind==='wednesday')&&!regional&&F.pro){
   if(!ownsGym(F)&&!hasActiveContract(F)&&!(F.giftedGym&&!F.giftedGymClaimed))F.freeAgent=true;}}
 {const views=viewershipCounts(card).unique;
  const vr=awardViewerFxp({cardKey:cardViewerKey(card,kind),
   boutKey:bt.slot+'-'+bt.aId+'-'+bt.bId,
   label:kind==='callout'?'Midweek Smoke':kind==='wednesday'?'Wednesday Grind':'Saturday Beef',A,B,views});
  if(vr){bt.viewers=views;bt.ppvBonus=vr.bonus;}}
 if(kind==='saturday'||kind==='wednesday'){
  const views=viewershipCounts(card).unique,totalFansRaw=(A.fans||0)+(B.fans||0);
  const gate=views*100+Math.min(10000,totalFansRaw*5),totalFans=Math.max(1,totalFansRaw);
  for(const F of[A,B]){const g=gymOf(F);
   if(g&&!g.local){const share=Math.round(gate*((F.fans||0)/totalFans));
    g.treasury=(g.treasury||0)+share;
    if(share)wire(`🎟️ GATE — ${g.name} +${money(share)} gate share (${F.name} ${F.fans||0} Fans of ${totalFansRaw}; pool ${money(gate)} = views + fan draw).`);}}
  if(kind==='saturday')runSponsorWars(); /* sponsors settle Saturday, not twice a week */}
 bt.boutId=db.bouts.find(x=>x.fightKey===fightKey&&x.fighterId===A.id)?.id||null;
 bt.at=new Date().toISOString();
 card.nextFightAt=null;
 if(card.bouts.every(x=>x.result)){
  card.status='complete';card.completedAt=new Date().toISOString();
  const vSettle=settleCardViewerFxp(card,kind,kind==='callout'?'Midweek Smoke':kind==='wednesday'?'Wednesday Grind':'Saturday Beef');
  try{archiveCompletedCard(card,kind);}catch(e){console.error('archive card',e.message);}
  try{resetCalloutsOnCardEnd(card,kind,kind==='callout'?'Midweek Smoke':kind==='wednesday'?'Wednesday Grind':'Saturday Beef');}catch(e){console.error('callout reset',e.message);}
  if(kind==='saturday'){
   const info=leagueScheduleInfo();
   db.settings.season=info.season;db.settings.week=info.overall;
   assessAllGymUpkeep('card complete, week rollover');
   wire(`🏁 SATURDAY BEEF COMPLETE — Season ${card.season||info.season} Week ${card.week||info.week} done. Viewer FXP paid (${vSettle.views} viewers). Replays: /card · Wed bell ${fmtCT(nextWednesdayCardBell())}.`);}
  else if(kind==='wednesday')wire(`🏁 WEDNESDAY GRIND COMPLETE — Season ${card.season||leagueScheduleInfo().season} Week ${card.week||leagueScheduleInfo().week}done. Viewer FXP paid (${vSettle.views} viewers). Sat bell ${fmtCT(nextSaturdayBell())}.`);
  else wire(`🏁 MIDWEEK SMOKE COMPLETE — stakes settled, viewer FXP paid (${vSettle.views} viewers).`);}
 else{card.status='live';
  const nx=card.bouts.find(x=>!x.result);
  wire(`⏭️ NEXT UP — ${nx.slot}: ${db.fighters.find(f=>f.id===nx.aId)?.name||nx.aName||'TBA'} vs ${db.fighters.find(f=>f.id===nx.bId)?.name||nx.bName||'TBA'}. Watch the replay, next bell announced soon.`);}
 return bt;}
const LIVE_WINDOW_MS=110000; /* bell -> next bell is 2 min; live broadcast window fits inside it */
function watchButtonsHtml(kind,bt){
 const done=bt&&bt.result&&bt.boutId;
 const beg=done?`/replay/${bt.boutId}?mode=beginning&card=${kind}`:`/watch/${kind}?mode=beginning`;
 const live=done?`/replay/${bt.boutId}?mode=live&card=${kind}`:`/watch/${kind}?mode=live`;
 return `<span style="display:inline-flex;flex-wrap:wrap;gap:.45rem;margin:.35rem 0"><a class="btn small red" href="${beg}">▶ Watch from Beginning</a><a class="btn small" href="${live}">🔴 Watch Live</a></span>`;}
function spoilerSafeBoutHtml(kind,bt){
 if(!bt||!bt.result)return '';
 if(bt.cancelled)return `<p class="muted">${esc(bt.result)}</p>`;
 return `<p><b>🥊 Fight complete — no spoilers.</b></p>${watchButtonsHtml(kind,bt)}<details><summary>Reveal result</summary><p class="muted">${esc(bt.result)}</p></details>`;}
function runNextCardFight(card,opts={}){
 const bt=(card.bouts||[]).find(x=>!x.result);if(!bt)return null;
 const kind=opts.kind||card.kind||'saturday';
 cardSpoilerCtx={card,kind,held:[]};
 let out=null;
 try{out=runNextCardFightInner(card,opts);}
 finally{const held=cardSpoilerCtx?cardSpoilerCtx.held:[];cardSpoilerCtx=null;
  if(bt.result&&!bt.cancelled){
   bt.liveStartsAt=bt.at||new Date().toISOString();
   bt.liveEndsAt=new Date(Date.parse(bt.liveStartsAt)+LIVE_WINDOW_MS).toISOString();
   bt.spoilerHeld=held;
   const aName=db.fighters.find(f=>f.id===bt.aId)?.name||bt.aName||'TBA';
   const bName=db.fighters.find(f=>f.id===bt.bId)?.name||bt.bName||'TBA';
   const label=kind==='wednesday'?'Wednesday Grind':kind==='callout'?'Midweek Smoke':'Saturday Beef';
   const text=`🥊 ${label} — ${bt.slot||'Bout'}: ${aName} vs ${bName} is complete. No spoilers here. ▶ Watch from Beginning or 🔴 Watch Live: https://united-virtual-combat.onrender.com/card`;
   const w={id:nid(),text,at:new Date().toISOString(),spoilerSafe:true};
   db.wire.unshift(w);db.wire=db.wire.slice(0,50);
   const A=db.fighters.find(f=>f.id===bt.aId)||{name:aName};
   discordEvent('fight_result',A,text,[],{level:bt.level==='regional'?'regional':'pro',kind,spoilerSafe:true,boutId:bt.boutId||null});
   for(const h of held)if(/NEXT UP|COMPLETE|NEXT FIGHT/.test(h))wire(h);
  }else{for(const h of held)wire(h);}}
 return out;}
function scheduleCard(card,startsAt){
 card.status='scheduled';card.autoRun=true;
 card.scheduledAt=new Date(startsAt).toISOString();
 card.nextFightAt=card.scheduledAt;
 card.announceAt=new Date(startsAt-5*60000).toISOString();
 card.announcedAt=null;ensureCardInstance(card,card.kind);cardViewerKey(card,card.kind);return card;}
let autoCardRunning=false;
function maybeAutoRunCards(){
 if(autoCardRunning)return;autoCardRunning=true;
 try{
  ensureMidweekCalloutCard();
  for(const[card,kind,label]of[[db.card,'saturday','Saturday Beef'],[db.wednesdayCard,'wednesday','Wednesday Grind'],[db.midweekCard,'callout','Midweek Smoke']]){
   if(!card||!card.autoRun||!(card.bouts||[]).length||card.status==='complete')continue;
   const now=Date.now();
   if(card.announceAt&&!card.announcedAt&&now>=Date.parse(card.announceAt)){
    card.announcedAt=new Date().toISOString();
    const nx=card.bouts.find(x=>!x.result);
    if(nx)wire(`📣 ${label} STARTS IN 5 MINUTES — ${nx.slot}: ${db.fighters.find(f=>f.id===nx.aId)?.name||nx.aName||'TBA'} vs ${db.fighters.find(f=>f.id===nx.bId)?.name||nx.bName||'TBA'}! Fight by fight on the Card tab, 2 minutes between fights, no spoilers until each fight wraps.`);
    saveDB();}
   const due=card.nextFightAt?Date.parse(card.nextFightAt):(card.scheduledAt?Date.parse(card.scheduledAt):0);
   if(due&&now>=due){
    const bt=runNextCardFight(card,{kind});
    if(bt){const nx=card.bouts.find(x=>!x.result);
     card.nextFightAt=nx?new Date(now+2*60000).toISOString():null;
     if(nx)wire(`⏭️ NEXT FIGHT IN 2 MINUTES — ${nx.slot}: ${db.fighters.find(f=>f.id===nx.aId)?.name||nx.aName||'TBA'} vs ${db.fighters.find(f=>f.id===nx.bId)?.name||nx.bName||'TBA'}.`);}
    saveDB();}}
 }catch(e){console.error('auto card',e.message);}
 finally{autoCardRunning=false;}}
function ensureMidweekCalloutCard(){
 db.midweekCard=db.midweekCard||null;
 /* Legacy only: presser callouts accepted under the new rule queue
    for the next Saturday card (bookedFor 'next-card') and never land
    here. Wednesday smoke already booked before the rule stands. */
 const accepted=(db.callouts||[]).filter(c=>(c.kind||'callout')==='callout'&&c.status==='accepted'&&c.escrowMatched&&!c.settledAt&&c.bookedFor!=='next-card'&&!/-(card)$/.test(c.bookedFor||'')&&![db.card,db.wednesdayCard].some(card=>(card?.bouts||[]).some(bt=>!bt.result&&bt.calloutId===c.id)));
 if(!accepted.length)return db.midweekCard;
 if(!db.midweekCard||db.midweekCard.status==='complete'){
  try{if(db.midweekCard&&(db.midweekCard.bouts||[]).some(bt=>bt.result))archiveCompletedCard(db.midweekCard,'callout');}catch(e){console.error('archive midweek',e.message);}
  db.midweekCard=resetCardEngagement({status:'forming',kind:'callout',bouts:[],autoRun:true},'callout');}
 let added=false;
 for(const c of accepted){
  if(db.midweekCard.bouts.some(bt=>!bt.result&&((bt.aId===c.fromId&&bt.bId===c.toId)||(bt.aId===c.toId&&bt.bId===c.fromId))))continue;
  const A=db.fighters.find(f=>f.id===c.fromId),B=db.fighters.find(f=>f.id===c.toId);
  if(!A||!B||A.retired||B.retired)continue;
  if(!sameDivision(A,B)||!!A.pro!==!!B.pro)continue; /* no catchweight, no Pro-vs-Regional callouts */
  if(pairIsRematch(A.id,B.id)&&(c.stake||0)*2<REMATCH_MIN_TOTAL_REP)continue; /* rematches 50+ total only */
  const bt={aId:A.id,bId:B.id,result:null,callout:true,level:A.pro?'pro':'regional',
   slot:'Midweek Smoke',repOnLine:(c.stake||0)*2};
  annotateBoutDivision(bt,A,B);
  db.midweekCard.bouts.push(bt);c.bookedFor='midweek-smoke';added=true;}
 const open=db.midweekCard.bouts.filter(bt=>!bt.result);
 open.forEach((bt,i)=>bt.slot=open.length>1?`Midweek Smoke ${i+1}`:'Midweek Smoke');
 if(open.length&&!db.midweekCard.scheduledAt)
  scheduleCard(db.midweekCard,nextWednesdayBell());
 if(added)saveDB();
 return db.midweekCard;}
function maybeQueueSeasonScheduleAnnouncement(){
 if(db.settings.fourSeasonAnnouncedAt)return false;
 db.settings.fourSeasonAnnouncedAt=new Date().toISOString();
 const owners=db.gyms.filter(g=>!g.local&&g.ownerFighterId)
  .map(g=>{const f=db.fighters.find(x=>x.id===g.ownerFighterId);
   return `${f?f.name:g.name} (${g.name})`;});
 const pros=db.fighters.filter(f=>!f.retired&&f.pro).length;
 const info=leagueScheduleInfo();
 wire(`🎉 CONGRATS TO OUR GYM OWNERS & THE PROS — UVC history was made, win or loss! ${owners.length?'Keys in hand: '+owners.join(' · ')+'. ':''}${pros} fighters are PRO now. Christmas was Week 0. The real run starts Season 1 Week 1 — Sat Dec 26, approaches lock 6:00 PM CT, first bell 8:00 PM CT. NEW: 4 seasons x 6 weeks inside your 6-month career (Climb, Peak, Craft, Farewell), Regional prelims + Pro main card every Saturday, NO catchweight (same gender/division only; the lowest-ranked Pro left without a Pro opponent fights a same-division Regional for stated purse and rank), presser callouts target the next card and can never jump a booked card, and submitted cards auto-run fight by fight. Full loop: /schedule — see you Saturday.`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='four-season-schedule';}
 saveDB();return true;}
function maybeQueuePresserCalloutsAnnouncement(){
 if(db.settings.presserCalloutsAnnouncedAt)return false;
 db.settings.presserCalloutsAnnouncedAt=new Date().toISOString();
 const t=calloutTargetCard();
 wire(`🎤 PRESSER — card books first, then talk. Next: ${t.label}: /callouts`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='presser-next-card-callouts';}
 saveDB();return true;}
function maybeQueueWedSatAnnouncement(){
 if(db.settings.wedSatCardsAnnouncedAt)return false;
 db.settings.wedSatCardsAnnouncedAt=new Date().toISOString();
 const info=leagueScheduleInfo();
 wire(`🥊 WED GRIND + SAT BEEF — lock 6 PM CT, bell 8 PM CT. /schedule`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='wed-sat-cards';}
 saveDB();return true;}
function maybeQueueNoCatchweightAnnouncement(){
 if(db.settings.noCatchweightAnnouncedAt)return false;
 db.settings.noCatchweightAnnouncedAt=new Date().toISOString();
 wire(`🚫 NO CATCHWEIGHT — same gender, same division. Ever.`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='no-catchweight-lonely-pro';}
 saveDB();return true;}
function schedulePageHtml(user){
 const info=leagueScheduleInfo();
 const rows=[];
 for(let overall=1;overall<=24;overall++){
  const season=Math.ceil(overall/6),week=((overall-1)%6)+1;
  const sat=saturdayBellAt(overall),wed=wednesdayBellAt(overall);
  const now=overall===info.overall&&!info.week0;
  rows.push(`<div class="slotrow"><span>${now?'▶ ':''}Season ${season} · Week ${week} — ${SEASON_WEEK_TYPES[week-1]}<br><span class="muted">${SEASON_PHASES[season-1]} · 🔥 Sat Beef lock ${fmtCT(sat-2*3600e3)} · ⚙️ Wed Grind lock ${fmtCT(wed-2*3600e3)}${overall>1?'<br>📋 '+TBD_MATCHUPS_TEXT:''}</span></span><b>🔥 ${fmtCT(sat)}<br>⚙️ ${fmtCT(wed)}</b></div>`);}
 const target=calloutTargetCard();
 return `<h1 class="page-title">🗓️ League Schedule</h1>
 <p class="lead"><b>4 seasons × 6 weeks. 48 cards. One career.</b></p>
 <div class="card gold"><h2>${info.week0?'🎄 Week 0 done — Season 1 Week 1 next':'▶ '+esc(info.label)}</h2>
 <p>🔥 Sat Beef <b>${fmtCT(nextSaturdayBell())}</b> · ⚙️ Wed Grind <b>${fmtCT(nextWednesdayCardBell())}</b> · lock 6 PM CT, bell 8 PM CT.</p></div>
 <section class="grid">
 <div class="card"><h3>🔁 The season loop</h3><p>Climb → Peak → Craft → Farewell. Weeks 1–4 regular · Week 5 contender · Week 6 title.</p></div>
 <div class="card"><h3>🥊 Every card shape</h3><p>Regional undercard opens. <b>Pros are the meat.</b> Lock 6 PM CT · bell 8 PM CT.</p></div>
 <div class="card"><h3>⚙️ Wednesday Grind</h3><p>Draftees grind. <b>$5k / $5k.</b> Burns a contract fight.</p></div>
 <div class="card"><h3>🔥 Saturday Beef</h3><p>Owners beef. <b>$10k / $10k.</b> Full bonuses.</p></div>
 <div class="card"><h3>📝 Contracts, plain</h3><p><b>3 fights · 10% gym cut.</b> Only Pro card bouts burn one.</p></div>
 <div class="card"><h3>🚫 No catchweight. Ever.</h3><p>Same gender. Same division.</p></div>
 <div class="card"><h3>🏆 Top 4 = title path</h3><p>Week 5 contender · Week 6 title. <a href="/titles">Titles →</a></p></div>
 <div class="card"><h3>📋 Every week after this one: TBD</h3><p>Matchups TBD. Rematches: <b>50+ Rep</b> on the line or no repeat.</p></div>
 <div class="card"><h3>🎤 Presser callouts</h3><p>Card books first. Then talk. Stake Rep, winner takes both.</p></div>
 <div class="card"><h3>📺 Submitted cards auto-run</h3><p>Submitted = final. One fight at a time, 2 minutes apart.</p></div>
 <div class="card"><h3>🏟️ Gym structure</h3><p><b>Max 2 per gym.</b> Owner + one signed. Contracts run, then re-sign or market.</p></div>
 <div class="card"><h3>⚖️ Weight &amp; divisions</h3><p>Cut/bulk 2 lb a session. One division change per season, after the wrap.</p></div>
 <div class="card"><h3>🎓 Careers</h3><p>6 months. Retire, remake next-gen, run it back.</p></div>
 </section>
 <div class="card"><h2>📅 All 24 fight weeks — Wed + Sat</h2>${rows.join('')}
 </div>`;}
function weakGroup(f){return Object.keys(ATTRS).sort((a,b)=>attrAvg(f,a)-attrAvg(f,b))[0];}
function scoutHtml(f,user){
 const bouts=db.bouts.filter(b=>b.fighterId===f.id).slice(0,5);
 const finishes=bouts.filter(b=>b.finish).length;
 const access=gymScoutAccess(user);
 const strong=Object.keys(ATTRS).sort((a,b)=>attrAvg(f,b)-attrAvg(f,a))[0];
 const head=`<section class="card"><h2>🔍 Scouting Report</h2>
 <p>Style <b>${esc(f.style)}</b> · Strongest group <b>${esc(strong)}</b> · Rep <b>${f.reputation||0} (${esc(repTier(f).name)})</b> · Fans ${f.fans||0}</p>
 <p class="muted">Last ${bouts.length} fights: ${bouts.map(b=>b.result).join(' ')||'none yet'} · Finishes involved ${finishes}</p>`;
 if(!access)return head+`<p>🔒 <b>Weakness hidden.</b> Only gym owners and signed gym members can peek a fighter's weakness through their gym's scouting. Public profiles do not show it. <a href="/gyms#scouting">Gym scouting →</a></p></section>`;
 const wg=weakGroup(f),deep=(access.me.fxpScoutReports||{})[f.id]?1:0,film=Math.min(3,access.filmLevel+deep);
 const lowest=weakAttrs(f,film>=2?3:1);
 return head+`<p>👁️ <b>Gym peek</b> (${esc(access.gym.name)} ${access.role}${film?' · Film Room Lv'+film+(deep?' incl. FXP deep report':''):''}): Weakest group <b>${esc(wg)} (${Math.round(attrAvg(f,wg))})</b>${film>=1?` · Lowest attribute${lowest.length>1?'s':''} <b>${lowest.map(x=>esc(x.a)+' '+x.v).join(' · ')}</b>`:''}</p>
 ${film>=2?`<p class="muted">Camp focus ${esc(f.campFocus||'none')} · Gameplan tendency ${esc(f.gameplan||'balanced')}</p>`:''}
 ${film>=3?`<p class="muted">Group averages: ${Object.keys(ATTRS).map(g=>esc(g)+' '+Math.round(attrAvg(f,g))).join(' · ')}</p><p>🧠 Suggested gameplan: <b>${esc(scoutSuggestion(f))}</b></p>`
  :`<p class="muted">Upgrade your gym Film Room for ${film===0?'lowest attribute':film===1?'lowest 3 + camp/gameplan tendency':'full group averages + suggested gameplan'}.</p>`}
 </section>`;}
function onboardSteps(){
 const slots=foundingSlotsLeft();
 return `<section class="onboard" aria-label="How to start">
  <ol class="onboard-steps">
   <li><i>1</i><div><h3>Sign in with Discord</h3><p>Tap the big Discord button. That is your account, no password to make.</p></div></li>
   <li><i>2</i><div><h3>Create your fighter</h3><p>Pick a name, division and style. Takes about a minute.</p></div></li>
   <li><i>3</i><div><h3>Train and fight</h3><p>Practice daily, one Regional fight per day (resets 5:00 PM CT), Showdown in Discord.</p></div></li>
  </ol></section>`;}
const SITE_VERSION='2026-12-26-watch-live-spoiler-safe';
/* Jay Dec 26: Awards cancelled for now — page + voting removed, hub tile gone. db.awardVotes history stays in storage untouched for if it returns. */
/* Jay Dec 26: every countdown reads hours:minutes:seconds — never total minutes (1053:35) or seconds alone. */
const fmtCountdownMs=ms=>{const t=Math.max(0,Math.ceil(ms/1000));return Math.floor(t/3600)+':'+String(Math.floor(t%3600/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0');};
const fmtCountdownSec=s=>fmtCountdownMs(Math.max(0,s)*1000);
const MANUAL_UPDATED='December 26, 2026';
/* PROJECT UVC ∞ design tokens + components. Inline so it ships
   with server.js. Mobile-first, 44px+ targets, reduced-motion safe. */
const INFINITY_CSS=`<style>
:root{--uvc-gold:#f5c542;--uvc-red:#ff5a2a;--uvc-ink:#07070c;--uvc-panel:#12121c;--uvc-line:rgba(245,197,66,.22)}
.command{margin:0 0 1rem;padding:1rem;border:1px solid var(--uvc-line);border-radius:18px;background:linear-gradient(160deg,#161624,#0b0b13)}
.command-id{display:flex;gap:1rem;align-items:center;flex-wrap:wrap}
.command-id h2{margin:.15rem 0;font-size:clamp(1.4rem,5vw,2.2rem);letter-spacing:.02em}
.command-id p{margin:.2rem 0}
.ovr-chip{background:var(--uvc-gold);color:#111;border-radius:999px;padding:.1rem .6rem;font-size:.85rem;vertical-align:middle}
.command-bell{margin:.8rem 0 0}
.next-move{display:flex;gap:1rem;align-items:center;flex-wrap:wrap;margin:.9rem 0;padding:.9rem 1rem;border:1px solid var(--uvc-line);border-radius:16px;background:var(--uvc-panel)}
.next-move.urgent{border-color:var(--uvc-red);box-shadow:0 0 0 1px var(--uvc-red) inset}
.nm-icon{font-size:2rem;line-height:1}
.nm-body{flex:1 1 220px;min-width:0}
.nm-body h2{margin:.1rem 0;font-size:clamp(1.15rem,4.5vw,1.6rem)}
.nm-body p{margin:.15rem 0}
.nm-cta{min-height:52px;display:inline-flex;align-items:center}
.milestones{display:grid;grid-template-columns:repeat(2,1fr);gap:.6rem}
@media(min-width:760px){.milestones{grid-template-columns:repeat(4,1fr)}}
.milestone{padding:.65rem .8rem;border:1px solid rgba(255,255,255,.09);border-radius:12px;background:rgba(255,255,255,.03)}
.milestone span{display:block;font-size:.78rem;letter-spacing:.08em;text-transform:uppercase;opacity:.75}
.milestone b{display:block;margin:.2rem 0 .45rem}
.wire{display:flex;gap:.6rem;align-items:baseline;flex-wrap:wrap}
.wire-cat{flex:0 0 auto;font-size:.68rem;font-weight:800;letter-spacing:.1em;padding:.12rem .5rem;border-radius:999px;border:1px solid rgba(255,255,255,.25)}
.wire-cat.gold{background:var(--uvc-gold);color:#111;border-color:var(--uvc-gold)}
.wire-cat.red{background:var(--uvc-red);color:#111;border-color:var(--uvc-red)}
.wire-new{background:#37e08b;color:#111;font-size:.68rem;font-weight:800;border-radius:999px;padding:.12rem .5rem}
.rivalry{display:flex;align-items:center;justify-content:space-between;gap:.6rem;padding:.55rem 0;border-top:1px solid rgba(255,255,255,.08);flex-wrap:wrap}
.rivalry>span{display:inline-flex;align-items:center;gap:.45rem;min-width:0}
.rivalry-mid{font-weight:700;color:var(--uvc-gold)}
.gym-id{margin:.35rem 0;font-weight:600}
.hero-arena.signed-in .versus,.hero-arena.signed-in .tape{display:none}
.hero-arena.signed-in h1{font-size:clamp(2rem,7vw,3.4rem)}
a:focus-visible,button:focus-visible,select:focus-visible,input:focus-visible{outline:3px solid var(--uvc-gold);outline-offset:2px}
@media(prefers-reduced-motion:reduce){.next-move,.command{transition:none;animation:none}}
</style>`;


/* Mobile responsive fix (inline so it ships with server.js; overrides
   /style.css). Root cause of the wonky screenshot: grid items default to
   min-width:auto, so long eyebrows/buttons/selects widened the document
   past the phone viewport — header/banner stayed viewport-width while
   main stretched wider, name/division ran together inline, and the fixed
   bottom nav sat over content. */
const MOBILE_CSS=`<style>
.swatches{display:flex;flex-wrap:wrap;gap:.6rem;margin:.35rem 0 1rem}
.swatch{position:relative;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:.3rem;width:4.2rem;text-align:center}
.swatch input{position:absolute;inset:0;opacity:0;cursor:pointer;margin:0}
.swatch i{display:block;width:2.75rem;height:2.75rem;border-radius:50%;border:2px solid rgba(255,255,255,.35);box-shadow:inset 0 -8px 13px rgba(0,0,0,.35),0 6px 14px rgba(0,0,0,.45);transition:.15s}
.swatch span{font-size:.78rem;line-height:1.15;opacity:.85}
.swatch:hover i{transform:scale(1.08)}
.swatch input:checked+i{border-color:#f5c542;transform:scale(1.1);box-shadow:0 0 0 4px rgba(245,197,66,.35)}
.swatch input:checked~span{color:#f5c542;font-weight:800;opacity:1}
.swatch input:focus-visible+i{outline:3px solid #f5c542;outline-offset:2px}
html,body{max-width:100%;overflow-x:hidden;overflow-x:clip}
body{width:100%}
*,*:before,*:after{box-sizing:border-box}
img,svg,canvas,video{max-width:100%;height:auto}
header{width:100%;max-width:100%;flex-wrap:wrap}
.logo{min-width:0;max-width:100%}
main{width:100%;max-width:1180px;margin:0 auto}
.hero,.dash,.hub-top,.grid,.footer-grid,.wizard-grid,.auth-split{min-width:0}
.hero>*,.dash>*,.hub-top>*,.grid>*,.footer-grid>*,.wizard-grid>*{min-width:0;max-width:100%}
.card{max-width:100%;overflow-wrap:break-word}
.fighter-hero{display:flex;flex-direction:column;align-items:center;gap:.35rem;text-align:center;max-width:100%}
.pixel,#pixelCanvas{image-rendering:pixelated;image-rendering:crisp-edges}.pixel{shape-rendering:crispEdges}.fighter-hero .pixel{width:min(220px,68vw);margin:0 auto}
.fighter-hero .ovr-ring{position:relative;flex:none;align-self:center;margin:.35rem auto .15rem}
/* OVR ring is a fixed badge, never a stretched oval covering the
   fighter: explicit square size + aspect-ratio at every viewport,
   independent of hero/grid/flex stretching or stale style.css. */
.ovr-ring{width:92px!important;height:92px!important;min-width:92px;max-width:92px;aspect-ratio:1/1;border-radius:50%;flex:0 0 auto;align-self:center}
.ovr-ring>div{position:relative;z-index:1;text-align:center;line-height:1.1}
.fighter-hero{min-width:0;width:100%}
.fighter-hero>*{min-width:0;max-width:100%}
.fighter-hero .pixel{height:auto;flex:none}
/* FXP shop rows: copy column can shrink (min-width:0) and the buy
   form/select/button can never squeeze it into letter stacking or
   clip past the card edge. */
#fxp-shop{min-width:0}
#fxp-shop .fxp-row{grid-template-columns:minmax(0,1fr) minmax(150px,220px);align-items:start}
#fxp-shop .fxp-copy{min-width:0;overflow-wrap:break-word;word-break:normal}
#fxp-shop .fxp-form{min-width:0;max-width:100%;display:flex;flex-direction:column;gap:.5rem}
#fxp-shop .fxp-form select{width:100%;min-width:0;max-width:100%}
#fxp-shop .fxp-form .btn{width:100%;min-width:0;max-width:100%;white-space:normal;overflow-wrap:break-word}
.slotrow>*{min-width:0}
/* Prize-money rows (standings): the split line lives under the label
   and wraps normally; only the short total sits in the right column.
   The old single-line split in a white-space:nowrap <b> forced the
   auto grid column past the phone viewport, squeezing the label to
   one letter per line. */
.prize-row{grid-template-columns:minmax(0,1fr) auto;align-items:start}
.prize-row>span{min-width:0;overflow-wrap:break-word;word-break:normal}
.prize-row>b{white-space:nowrap;text-align:right}
form{min-width:0}
select{min-width:0}
.fighter-name{display:block;font-size:1.25rem;line-height:1.15;text-transform:uppercase;letter-spacing:.03em;overflow-wrap:anywhere}
.fighter-meta{display:block;line-height:1.4;overflow-wrap:anywhere}
.eyebrow{flex-wrap:wrap;overflow-wrap:anywhere}
.dash-name{overflow-wrap:anywhere}
.btn{max-width:100%;white-space:normal;text-align:center;line-height:1.25}
input,select,textarea{max-width:100%}
.tablewrap,.bt-wrap{max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch}
.chip,.ticker span{max-width:100%;white-space:normal;overflow-wrap:anywhere}
.check{flex-wrap:wrap}
.check b{white-space:normal;text-align:right}
.wire{grid-template-columns:auto minmax(0,1fr)}
.wire time{grid-column:2;white-space:normal}
code{white-space:normal;overflow-wrap:anywhere}
@media(max-width:899px){
 main{padding:1rem .85rem calc(8rem + env(safe-area-inset-bottom,0px))}
 footer{padding:2rem .85rem calc(8rem + env(safe-area-inset-bottom,0px))}
 html{scroll-padding-bottom:8rem}
 header{padding:.6rem .85rem}
 .logo{font-size:.82rem}
 .logo-mark{width:40px;height:40px;flex:none}
 .hero,.dash,.hub-top,.grid,.footer-grid,.wizard-grid,.auth-split{grid-template-columns:minmax(0,1fr)}
 .card{padding:1rem .9rem;margin:.7rem 0}
 .card.hero-card{padding:1.2rem .95rem}
 .statgrid{grid-template-columns:repeat(2,minmax(0,1fr))}
 .hub-actions{grid-template-columns:repeat(2,minmax(0,1fr))}
 .actions form{flex:1 1 100%}
 .actions .btn{width:100%}
 .eyebrow{letter-spacing:.12em;font-size:.68rem}
 .dash-name{font-size:clamp(2rem,10vw,3rem)}
 .hero-copy h1{font-size:clamp(2.6rem,13vw,4rem)}
 .livebar{grid-template-columns:repeat(3,minmax(0,1fr));gap:.45rem}
 .livebar div{padding:.65rem .3rem}
 .livebar b{font-size:1.2rem}
 .versus{grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:.4rem}
 .vs{width:2.6rem;height:2.6rem}
 .vs-card{padding:.8rem .3rem}
 .podium{grid-template-columns:repeat(3,minmax(0,1fr));gap:.45rem}
 .podium div{padding:.8rem .3rem;overflow-wrap:anywhere}
 .replay-stage{grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:.45rem}
 .boutrow{grid-template-columns:minmax(0,1fr)}
 .stepper-row{grid-template-columns:minmax(0,1fr) auto}
 input,select,textarea{font-size:16px}
 .bottomnav{left:.5rem;right:.5rem;bottom:calc(.5rem + env(safe-area-inset-bottom,0px));grid-template-columns:repeat(5,minmax(0,1fr));padding:.4rem}
 .bottomnav a{min-width:0;font-size:.6rem;padding:.45rem .05rem;overflow-wrap:anywhere}
 .bottomnav a span{font-size:1.15rem}
 #fxp-shop .fxp-row{grid-template-columns:minmax(0,1fr);gap:.6rem;padding:.8rem 0}
 #fxp-shop .fxp-form{width:100%}
 #fxp-shop .fxp-form .btn{min-height:48px}
 .slotrow{grid-template-columns:minmax(0,1fr) minmax(0,auto)}
 .slotrow>b{min-width:0;white-space:normal;overflow-wrap:break-word;text-align:right}
 .prize-row{grid-template-columns:minmax(0,1fr) auto}
 .prize-row>b{white-space:nowrap}
 .slotrow>form{min-width:0;max-width:100%}
}
@media(max-width:380px){
 .statgrid,.hub-actions{grid-template-columns:minmax(0,1fr)}
 .fighter-hero .pixel{width:min(190px,72vw)}
 .ovr-ring{width:80px!important;height:80px!important;min-width:80px;max-width:80px}
}

/* Fight viewing broadcast layer: tale of the tape, walkouts, HUD
   health/stamina/KD lights/counters, crowd hype, predictions,
   reactions. Mobile vertical: HUD stacks, controls sticky thumb bar. */
.tale-tape table{width:100%;text-align:center;table-layout:fixed;border-collapse:collapse}
.tale-tape th{color:#f5c542;text-transform:uppercase;font-size:.72rem;letter-spacing:.08em}
.tale-tape td,.tale-tape th{padding:.5rem .35rem;overflow-wrap:anywhere;vertical-align:middle;border-bottom:1px solid rgba(255,255,255,.08)}
.tale-tape td:first-child,.tale-tape td:last-child{width:36%}
.tale-tape th:nth-child(2){width:28%}
.tale-tape thead th{font-size:.95rem;letter-spacing:.02em;text-transform:none;color:#fff}
@media(max-width:640px){.tale-tape td{font-size:.88rem}.tale-tape th{font-size:.64rem;letter-spacing:.04em}.tale-tape thead th{font-size:.85rem}}
.walkout-grid{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:.6rem;align-items:center;text-align:center}
.walkout-side{display:flex;flex-direction:column;gap:.2rem;padding:.8rem;border:1px solid rgba(245,197,66,.35);border-radius:14px;min-width:0;overflow-wrap:anywhere}
.broadcast-hud{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:.8rem;margin:.8rem 0;align-items:start}
.hud-side{min-width:0}.hud-side label{display:block;font-size:.75rem;text-transform:uppercase;letter-spacing:.06em;margin-top:.45rem}
.hud-counters{font-size:.85rem;margin:.4rem 0 0}
.kd-lights{color:#ff5a2a;letter-spacing:.2em}
.hudbar{height:12px;background:rgba(255,255,255,.12);border-radius:99px;overflow:hidden}
.hudbar i{display:block;height:100%;transition:width .45s ease}
.hudbar.hp i{background:linear-gradient(90deg,#e33,#f5c542)}
.hudbar.st i{background:linear-gradient(90deg,#2ea6ff,#37e08b)}
.hypebar{height:10px;background:rgba(255,255,255,.12);border-radius:99px;overflow:hidden;margin:.35rem 0}
.hypebar i{display:block;height:100%;background:#f5c542;transition:width .45s ease}
.hype-fire i{background:linear-gradient(90deg,#f5c542,#ff5a2a)}
.predict,.reactions,.hype,.next-fight{margin:.7rem 0;padding:.7rem;border:1px solid rgba(255,255,255,.14);border-radius:14px}
.predict-btns{display:flex;gap:.5rem;flex-wrap:wrap}
.replay-feed p.corner{border-left:4px solid #2ea6ff;padding-left:.5rem}
.replay-feed p.crowd{color:#f5c542;font-weight:700}
.replay-feed p.finish-line{font-size:1.15rem;font-weight:800}
#rpSpoiler.revealed{animation:rpReveal .8s ease}
@keyframes rpReveal{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@media(max-width:899px){
 .broadcast-hud{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
 .hud-mid{grid-column:1/-1;order:3;text-align:center}
 .walkout-grid{grid-template-columns:minmax(0,1fr)}
 .walkout-grid .vs{margin:0 auto}
 .replay-controls{position:sticky;bottom:calc(5.2rem + env(safe-area-inset-bottom,0px));display:flex;flex-wrap:wrap;gap:.45rem;background:rgba(7,7,12,.94);padding:.55rem;border-radius:14px;z-index:5}
 .replay-controls .btn{flex:1 1 42%;min-height:52px}
 .replay-fighter b{font-size:1.05rem;overflow-wrap:anywhere}
 .predict-btns form{flex:1 1 45%}.predict-btns .btn{width:100%;min-height:52px}
 .reactions .btn{min-height:48px;min-width:64px}
}
/* Career celebration ceremony: full-screen, confetti, gym color. */
.ceremony{position:relative;overflow:hidden;text-align:center;min-height:calc(100vh - 9rem);
 display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.6rem;
 padding:2.2rem 1rem;border:2px solid var(--gym,#f5c542);border-radius:22px;margin:.7rem 0;
 background:radial-gradient(ellipse at 50% 0%,rgba(245,197,66,.22),transparent 60%),linear-gradient(180deg,rgba(255,255,255,.05),transparent)}
.ceremony .eyebrow{justify-content:center}
.ceremony-fighter{display:flex;flex-direction:column;align-items:center;gap:.3rem}
.ceremony-title{font-size:clamp(2.2rem,8vw,4.2rem);line-height:1.05;text-transform:uppercase;margin:.2rem 0;overflow-wrap:anywhere}
.ceremony-lead{font-size:clamp(1.15rem,4vw,1.6rem);max-width:44rem;margin:0}
.ceremony-sub{max-width:42rem;color:var(--muted,#b9b9c9);margin:0}
.ceremony-card{width:min(640px,100%);text-align:left;background:rgba(7,7,12,.72);
 border:1px solid rgba(245,197,66,.45);border-radius:16px;padding:1rem 1.1rem;margin:.6rem 0}
.ceremony .btn.huge{min-height:60px;font-size:1.15rem}
.ceremony-banner{border:2px solid #f5c542;text-align:center}
.confetti{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.confetti i{position:absolute;top:-4%;width:9px;height:15px;border-radius:2px;opacity:.95;
 animation:confettiFall linear infinite}
@keyframes confettiFall{0%{transform:translateY(-5vh) rotate(0)}100%{transform:translateY(115vh) rotate(720deg)}}
@media(prefers-reduced-motion:reduce){.confetti{display:none}}
/* Founding Class spots: division + taken/open on their own wrapped
   line, bar full-width underneath, plain-English note below that.
   No shared grid cells, no nowrap — text and bar cannot overlap. */
.founding-legend{margin:.2rem 0 .6rem;color:var(--muted,#b9b9c9);line-height:1.45}
.founding-row{display:block;padding:.65rem 0;border-bottom:1px solid rgba(255,255,255,.07);min-width:0}
.founding-row:last-child{border-bottom:0}
.founding-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:.15rem .8rem;min-width:0}
.founding-div{flex:1 1 10rem;min-width:0;overflow-wrap:break-word}
.founding-count{flex:0 1 auto;min-width:0;text-align:right;white-space:normal;overflow-wrap:break-word;color:var(--gold2,#ffd34d)}
.founding-open{color:#37e08b}
.founding-full{color:#ff5a2a}
.founding-bar{display:block;clear:both;width:100%;max-width:100%;margin:.45rem 0 .3rem}
.founding-note{margin:0;color:var(--muted,#b9b9c9);font-size:.88rem;line-height:1.4;overflow-wrap:break-word}
@media(max-width:899px){.founding-head{flex-direction:column;align-items:flex-start;gap:.1rem}.founding-count{text-align:left}}
/* Christmas Card headline: short and catchy, never a detailed wall.
   Scales with the phone, wraps clean, subline carries the one detail. */
.christmas-headline{font-size:clamp(1.7rem,7.5vw,2.7rem);line-height:1.05;text-transform:uppercase;letter-spacing:.02em;margin:.2rem 0;max-width:100%;overflow-wrap:break-word}
.christmas-sub{font-size:1.05rem;font-weight:700;color:#f5c542;margin:.35rem 0 .8rem;max-width:100%;overflow-wrap:break-word}
/* Auction pause + gym claim steps: impossible to miss on a phone. */
.auction-paused-banner{background:#ff5a2a;color:#111;padding:.85rem 1rem;text-align:center;font-weight:800;line-height:1.45}
.auction-paused-banner a{color:#111;text-decoration:underline}
.claim-keys{border:2px solid #f5c542}
.claim-keys h2{margin:.2rem 0 .5rem}
.claim-steps{margin:.5rem 0;padding-left:1.4rem;line-height:1.55}
.claim-steps li{margin:.45rem 0}
#claim-gym{scroll-margin-top:96px}
.claim-form{border:2px solid #f5c542;border-radius:16px;padding:1rem;margin-top:.8rem}
.claim-form label{font-size:1.05rem;font-weight:700}
.claim-form input,.claim-form select{min-height:56px;font-size:1.05rem}
/* Clean primary nav, same five everywhere: desktop top bar and mobile
   bottom bar are Home / Fighter / Card / UVC Hub / Callouts — except
   while the silent auction is open, when Auction takes the fifth tab
   and Callouts lives in UVC Hub. Reverts to Callouts at close.
   Every extra tab lives inside UVC Hub. */
@media(min-width:900px){
 header{gap:1rem}
 nav.topnav{display:flex;align-items:center;gap:.35rem;margin-left:auto;flex-wrap:nowrap}
 nav.topnav a{font-size:.92rem;padding:.65rem .85rem;white-space:nowrap}
 .bottomnav{display:none}
}
@media(max-width:899px){nav.topnav{display:none}}
/* Polish pass: catchy card headlines, one-tap training access.
   Quick actions are big thumb targets that wrap clean on a phone. */
.card-headline{font-size:clamp(1.9rem,7vw,3.2rem);line-height:1.02;text-transform:uppercase;letter-spacing:.02em;margin:.25rem 0;overflow-wrap:break-word}
.quick-actions{display:flex;flex-wrap:wrap;gap:.55rem;margin:.8rem 0}
.quick-actions .btn{flex:1 1 140px;min-height:54px;display:flex;align-items:center;justify-content:center;font-size:1rem}
#training,#gym-sparring{scroll-margin-top:96px}
#training .btn{width:100%;min-height:56px;font-size:1.05rem}
#training select{min-height:52px;width:100%}
.sub-tight{margin:.35rem 0 .7rem;color:var(--muted,#b9b9c9);line-height:1.45}
/* ===== Dopamine declutter (Dec 26): fewer taps, instant feedback.
   Sticky glass header, quest strip, tactile buttons, tile Hub,
   folded logs, animated bars. Every feature kept; clutter folded. */
.site-head{position:sticky;top:0;z-index:40;background:#07070c;box-shadow:0 10px 28px rgba(0,0,0,.55)}
header{background:#07070c;border-bottom:1px solid rgba(245,197,66,.18)}
.card{transition:transform .18s ease,border-color .18s ease,box-shadow .18s ease}
a.card:hover,.card.feature:hover{transform:translateY(-3px);border-color:rgba(245,197,66,.55);box-shadow:0 14px 34px rgba(0,0,0,.45)}
.btn{position:relative;overflow:hidden;transition:transform .12s ease,filter .12s ease,box-shadow .12s ease;-webkit-tap-highlight-color:transparent}
.btn:hover{filter:brightness(1.12)}
.btn:active{transform:scale(.96)}
.btn:not(.ghost):not(:disabled){box-shadow:0 6px 20px rgba(245,197,66,.22)}
.btn:disabled{opacity:.55;box-shadow:none}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid #f5c542;outline-offset:2px}
.bar i{transition:width .9s cubic-bezier(.2,.9,.25,1)}
.quest-strip{display:flex;gap:.5rem;align-items:center;overflow-x:auto;scrollbar-width:none;padding:.55rem .85rem;background:linear-gradient(90deg,#241b07,#1c0f08);border-bottom:1px solid rgba(245,197,66,.30)}
.quest-strip::-webkit-scrollbar{display:none}
.quest-ring{flex:none;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;font-weight:900;font-size:.78rem;color:#111;background:conic-gradient(#f5c542 var(--q,0%),rgba(255,255,255,.16) 0)}
.quest-ring i{width:34px;height:34px;border-radius:50%;background:#111318;color:#f5c542;display:grid;place-items:center;font-style:normal}
.quest-pill{flex:none;display:inline-flex;gap:.35rem;align-items:center;min-height:44px;padding:.5rem .85rem;border-radius:99px;border:1px solid rgba(245,197,66,.45);color:#fff;text-decoration:none;font-weight:800;background:rgba(7,7,12,.72);transition:transform .12s ease,background .12s ease}
.quest-pill:active{transform:scale(.95)}
.quest-pill.done{opacity:.62;border-color:rgba(55,224,139,.55)}
.quest-pill.next{background:#f5c542;color:#111;animation:questPulse 1.6s ease-in-out infinite}
@keyframes questPulse{50%{box-shadow:0 0 0 7px rgba(245,197,66,.18)}}
.jump-chips{display:flex;gap:.45rem;flex-wrap:wrap;margin:.7rem 0}
.jump-chips a{min-height:44px;display:inline-flex;align-items:center;padding:.45rem .8rem;border-radius:99px;border:1px solid rgba(255,255,255,.22);color:#fff;text-decoration:none;font-weight:700;background:rgba(255,255,255,.05)}
.jump-chips a:active{transform:scale(.96)}
.hub-tile{display:block;text-decoration:none;color:inherit;min-height:118px}
.hub-tile h3{font-size:1.12rem;margin:.1rem 0 .35rem}
.hub-group{margin:1.4rem 0 .2rem;font-size:1.25rem}
details.fold{margin:.8rem 0}
details.fold>summary{cursor:pointer;min-height:52px;display:flex;align-items:center;gap:.5rem;font-weight:900;font-size:1.08rem;padding:.7rem .9rem;border:1px solid rgba(245,197,66,.35);border-radius:14px;background:rgba(255,255,255,.04);list-style:none}
details.fold>summary::-webkit-details-marker{display:none}
details.fold>summary:after{content:'▾';margin-left:auto;color:#f5c542}
details.fold[open]>summary:after{content:'▴'}
.bottomnav a{position:relative;border-radius:14px;transition:background .15s ease,transform .12s ease}
.bottomnav a:active{transform:scale(.93)}
.bottomnav a.active{background:rgba(245,197,66,.18);color:#f5c542}
.nav-badge{position:absolute;top:2px;right:calc(50% - 22px);min-width:18px;height:18px;padding:0 4px;border-radius:99px;background:#ff5a2a;color:#fff;font-size:.65rem;font-weight:900;display:grid;place-items:center}
.tap-burst{position:fixed;z-index:99;pointer-events:none;width:8px;height:8px;border-radius:50%;background:#f5c542}
.footer-compact{display:flex;flex-wrap:wrap;gap:.6rem 1.1rem;align-items:center;justify-content:space-between}
.footer-compact nav{display:flex;flex-wrap:wrap;gap:.5rem 1rem}
.footer-compact a{min-height:44px;display:inline-flex;align-items:center}
@media(max-width:899px){.quest-strip{padding:.5rem .6rem}.grid{grid-template-columns:minmax(0,1fr)}}
@media(min-width:900px){.grid{grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}}
@media(prefers-reduced-motion:reduce){.card,.btn,.quest-pill,.bar i{transition:none}.quest-pill.next{animation:none}a.card:hover,.card.feature:hover{transform:none}}
/* Swipe card + FXP bets + dropdown declutter (Dec 26) */
.fight-carousel{margin:.8rem 0}.fight-track{display:flex;gap:.8rem;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;padding:.2rem .1rem .8rem;-webkit-overflow-scrolling:touch}
.fight-track::-webkit-scrollbar{display:none}.fight-slide{flex:0 0 min(88vw,540px);scroll-snap-align:center;scroll-snap-stop:always;border:1px solid rgba(245,197,66,.35);border-radius:18px;padding:1rem;background:linear-gradient(180deg,rgba(255,255,255,.055),rgba(255,255,255,.015))}
.fight-slide .boutrow{display:block}.fight-slide .slot{display:block;color:#f5c542;font-weight:900;text-transform:uppercase;letter-spacing:.05em;margin-bottom:.55rem}
.fight-slide b{font-size:1.18rem}.fight-slide .vs-sm{display:grid;place-items:center;width:42px;height:42px;margin:.55rem auto;border-radius:50%;background:#c8102e;font-weight:900}
.carousel-bar{display:flex;align-items:center;justify-content:space-between;gap:.6rem;margin:.2rem 0}.carousel-bar .btn{min-width:52px;min-height:48px}
.carousel-dots{display:flex;gap:.32rem;justify-content:center;flex-wrap:wrap}.carousel-dots i{width:8px;height:8px;border-radius:50%;background:rgba(255,255,255,.25)}.carousel-dots i.on{background:#f5c542;transform:scale(1.35)}
.swipe-hint{color:var(--muted,#b9b9c9);font-size:.88rem;text-align:center;margin:.1rem 0 .5rem}
.predict{border-color:rgba(245,197,66,.45)}.stake-pills{display:flex;gap:.45rem;flex-wrap:wrap;margin:.65rem 0}.stake-pills label{flex:1 1 58px}
.stake-pills input{position:absolute;opacity:0;pointer-events:none}.stake-pills span{display:grid;place-items:center;min-height:48px;border:1px solid rgba(245,197,66,.5);border-radius:12px;font-weight:900;cursor:pointer}
.stake-pills input:checked+span{background:#f5c542;color:#111}.stake-pills input:focus-visible+span{outline:3px solid #fff;outline-offset:2px}
.stake-pills input:disabled+span{opacity:.35}.predict-btns .btn{flex:1 1 42%;min-height:56px;font-size:1rem}
.dash-jump{display:flex;gap:.55rem;align-items:center;margin:.8rem 0}.dash-jump select{flex:1;min-height:52px;font-size:1rem}
details.dash-fold{margin:.7rem 0}details.dash-fold>summary{cursor:pointer;min-height:54px;display:flex;align-items:center;gap:.5rem;font-weight:900;font-size:1.05rem;padding:.75rem .9rem;border:1px solid rgba(245,197,66,.35);border-radius:14px;background:rgba(255,255,255,.04);list-style:none}
details.dash-fold>summary::-webkit-details-marker{display:none}details.dash-fold>summary:after{content:'▾';margin-left:auto;color:#f5c542}details.dash-fold[open]>summary:after{content:'▴'}
details.dash-fold>.card,details.dash-fold>form.card,details.dash-fold>section{margin-top:.55rem}
.founding-compact{margin-top:1rem}.founding-compact .founding-row{padding:.38rem 0}.founding-compact .founding-note{display:none}.founding-compact .founding-bar{margin:.28rem 0 0;height:6px}
@media(min-width:900px){.fight-slide{flex-basis:520px}}
</style>`;
/* ===== PROJECT UVC ∞ — experience layer (Jay Dec 26) =====
   Audit first: quest strip, swipe card + FXP bets, dropdown Fighter
   tab, V8 official replays, max-2 gyms, rematch-50, no-spiel copy
   already shipped. Gaps closed here, additive only — no schema,
   economy, engine, judging, card or account changes:
   Stage 3/4 command center + NEXT MOVE engine (real data only),
   Stage 5 milestone strip, Stage 6 categorized League Wire +
   rivalry identity + gym identity + live Showdown panel,
   Stage 7 mobile-first CSS. Saturday card untouched. */
function wireCat(text){const t=String(text||'');
 if(/🏆|👑|title|champion|belt/i.test(t))return['TITLE','gold'];
 if(/📣|🎤|callout|presser|rematch/i.test(t))return['CALLOUT','red'];
 if(/🔑|🏟️|gym|keys|sponsor/i.test(t))return['GYM','gold'];
 if(/✍️|signed|signing|welcome|joined|founding/i.test(t))return['SIGNING',''];
 if(/🔥|⚙️|card|bell|lock|bout|vs\.? /i.test(t))return['CARD','red'];
 if(/def\.|wins|won|KO|submission|decision|result/i.test(t))return['RESULT',''];
 return['LEAGUE',''];}
function wireAgo(at){const s=Math.max(0,(Date.now()-Date.parse(at||0))/1000);
 if(!isFinite(s))return'';if(s<3600)return Math.max(1,Math.floor(s/60))+'m ago';
 if(s<86400)return Math.floor(s/3600)+'h ago';return Math.floor(s/86400)+'d ago';}
function nextShowdownAt(now=Date.now()){
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(now));
 const o={};parts.forEach(x=>o[x.type]=x.value);
 for(let d=0;d<2;d++){const base=new Date(Date.UTC(+o.year,+o.month-1,+o.day+d));
  for(const[hh,mm]of[[11,30],[18,0]]){const at=chicagoWallToUtc(base.getUTCFullYear(),base.getUTCMonth()+1,base.getUTCDate(),hh,mm);
   if(at>now)return at;}}
 return now+3600e3;}
function bookedBoutFor(me){if(!me)return null;
 for(const[key,label]of[['card','Saturday Beef'],['wednesdayCard','Wednesday Grind'],['midweekCard','Midweek']]){
  const c=db[key];const bt=(c?.bouts||[]).find(b=>!b.result&&(b.aId===me.id||b.bId===me.id));
  if(bt){const oppId=bt.aId===me.id?bt.bId:bt.aId;
   return{bt,card:c,label,opp:db.fighters.find(f=>f.id===oppId)||{name:bt.aId===me.id?bt.bName:bt.aName||'Regional walk-on'}};}}
 return null;}
function nextMoveFor(user){
 const me=fighterOf(user);
 if(!user)return{icon:'🥊',title:'Start your career',sub:'One Discord. One fighter. Earn your gym.',href:'/auth/discord',cta:'Continue with Discord'};
 if(!me)return{icon:'🥊',title:'Create your fighter',sub:'Name, division, style. About a minute.',href:'/create-fighter',cta:'Create my fighter'};
 if(me.giftedGym&&!me.giftedGymClaimed)return{icon:'🔑',title:'Claim your gym',sub:'Keys are ready. Name it, brand it, elect your specialty.',href:'/dashboard#claim-gym',cta:'Claim keys',urgent:true};
 const incoming=(db.callouts||[]).find(c=>c.kind==='callout'&&c.status==='open'&&c.toId===me.id);
 if(incoming)return{icon:'📣',title:esc(incoming.fromName)+' called you out',sub:'⭐ '+(incoming.stake||0)+' Rep in escrow. Accept and book it, or duck for −1 Rep.',href:'/callouts',cta:'Answer the callout',urgent:true};
 const booked=bookedBoutFor(me),info=leagueScheduleInfo();
 if(booked&&!promoCalloutOf(me))return{icon:'🎯',title:'Set your approach + promo',sub:'Booked: '+booked.label+' vs '+esc(booked.opp.name)+'. Locks 6 PM CT fight night.',href:'/dashboard#approach',cta:'Set approach'};
 const today=chicagoDay(),trainUsed=me.trainDay===today?me.trainCount||0:0;
 if(trainUsed<3)return{icon:'🏋️',title:'Train — '+(3-trainUsed)+' free left',sub:'Core skills count triple toward OVR.'+(trainingMultiplierFor(me)>1?' 2.5x is ON.':''),href:'/dashboard#training',cta:'Train now'};
 const spar=gymSparAccess(me);
 if(spar&&sparUsedToday(me)<SPAR_SESSIONS_PER_DAY)return{icon:'🥊',title:'Spar your gym',sub:sparUsedToday(me)+'/'+SPAR_SESSIONS_PER_DAY+' sessions today. Both fighters gain.',href:'/dashboard#gym-sparring',cta:'Spar'};
 if(!spar&&me.lastPracticeDay!==today)return{icon:'🥋',title:'Daily practice',sub:'Streak on the line. Resets 5 AM CT.',href:'/dashboard',cta:'Practice'};
 if(!me.pro){const j=regionalJourney(me);
  if(j.complete)return{icon:'⬆️',title:'Apply to turn Pro',sub:'Journey complete. Pro purse, Pro cards, gym road opens.',href:'/dashboard',cta:'Apply Pro',urgent:true};
  if(me.lastRegionalDay!==regionalWindow().key)return{icon:'🥊',title:'Regional walk-on available',sub:j.bouts+'/'+REGIONAL_JOURNEY_BOUTS+' bouts · '+j.wins+'/'+REGIONAL_JOURNEY_WINS+' wins to Pro.',href:'/dashboard',cta:'Fight now'};}
 if((me.gymEligible||me.earlyGymAdoption)&&!ownsGym(me))return{icon:'🔑',title:'You can own a gym',sub:'Gate cleared. Brand it yours.',href:'/dashboard#claim-gym',cta:'Apply for keys',urgent:true};
 const talked=(db.callouts||[]).some(c=>c.fromId===me.id&&String(c.at||'').slice(0,10)===new Date().toISOString().slice(0,10));
 if(!talked&&me.pro)return{icon:'🎤',title:'Talk at the presser',sub:'Stake Rep. Winner takes both. Rematches 50+ only.',href:'/callouts',cta:'Call somebody out'};
 const sd=nextShowdownAt();
 return{icon:'🎲',title:'Showdown in '+fmtCountdownMs(sd-Date.now()),sub:'Draft. Bet. Earn FXP. #showdown-draft in Discord.',href:'/showdown',cta:'Showdown'};}
function nextMoveHtml(user){const m=nextMoveFor(user);
 return `<section class="next-move${m.urgent?' urgent':''}" aria-label="Next move"><span class="nm-icon" aria-hidden="true">${m.icon}</span><div class="nm-body"><p class="eyebrow">▶ Next move</p><h2>${m.title}</h2><p class="muted">${m.sub}</p></div><a class="btn big nm-cta" href="${m.href}">${m.cta} →</a></section>`;}
function milestoneStripHtml(f){if(!f)return'';
 const pr=ovrProgress(f.attrs||{},f.style),nt=nextRepTier(f),rank=divisionRank(f);
 const road=Math.min(100,Math.round((f.purse||0)/75000*100));
 const titleTxt=!f.pro?'Turn Pro first':rank&&rank<=4?'🏆 Title path — #'+rank:'Title path: top 4'+(rank?' · you #'+rank:'');
 const items=[
  ['📈 OVR',pr.maxed?pr.ovr+' · MAXED':pr.pct+'% to '+pr.next,pr.maxed?100:pr.pct],
  ['⭐ Rep',nt?(nt.min-(f.reputation||0))+' to '+nt.name:repTier(f).name+' · top tier',nt?Math.min(100,Math.round((f.reputation||0)/nt.min*100)):100],
  ['🏟️ Gym road',ownsGym(f)?'Owner 🔑':money(f.purse)+' / $75k',ownsGym(f)?100:road],
  ['🏆 Rank',titleTxt,rank?Math.max(8,100-(rank-1)*18):8]];
 return `<section class="milestones" aria-label="Next milestones">${items.map(([k,v,p])=>`<div class="milestone"><span>${k}</span><b>${esc(v)}</b><div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}"><i data-w="${p}" style="width:${p}%"></i></div></div>`).join('')}</section>`;}
function commandCenterHtml(user){const me=fighterOf(user);if(!me)return nextMoveHtml(user);
 const gym=gymOf(me),booked=bookedBoutFor(me),info=leagueScheduleInfo();
 const bell=booked?.card?.scheduledAt?Date.parse(booked.card.scheduledAt):nextSaturdayBell();
 return `<section class="command" aria-label="Your command center">
  <div class="command-id">${pixelSVG(me,120)}<div><p class="eyebrow">${esc(info.label)}</p>
  <h2>${esc(me.name)} <span class="ovr-chip">${me.ovr} OVR</span></h2>
  <p class="muted">${esc(me.division)} · #${divisionRank(me)||'—'} · Pro ${proRecordOf(me)} · Regional ${amateurRecordOf(me)}</p>
  <p class="muted">${esc(gym.logo||'🏟️')} ${esc(gym.name)} · ⭐ ${me.reputation||0} Rep (${esc(repTier(me).name)}) · 👥 ${me.fans||0} Fans · 🎲 ${me.fxp||0} FXP · ${money(me.purse)} · ⚡ ${me.energy??100}%</p></div></div>
  ${nextMoveHtml(user)}${milestoneStripHtml(me)}
  <p class="command-bell">🔥 ${booked?esc(booked.label)+' vs <b>'+esc(booked.opp.name)+'</b>':'Next bell'} · <b data-countdown-to="${bell}">${fmtCountdownMs(bell-Date.now())}</b> · lock 6 PM CT · <a href="/card">Card →</a> · <a href="/rankings">Rankings →</a> · <a href="/standings">Gym Wars →</a></p>
 </section>`;}
function rivalryPairs(limit=4){const map=new Map();
 const key=(a,b)=>[Math.min(a,b),Math.max(a,b)].join('-');
 for(const b of db.bouts||[]){if(!b.fighterId||!b.opponentId)continue;const k=key(b.fighterId,b.opponentId);
  const r=map.get(k)||{a:b.fighterId,b:b.opponentId,fights:0,wins:{},stakes:0,callouts:0,last:''};
  r.fights++;if(b.winnerId)r.wins[b.winnerId]=(r.wins[b.winnerId]||0)+1;
  if(String(b.at||'')>r.last)r.last=String(b.at||'');map.set(k,r);}
 for(const c of db.callouts||[]){if(!c.fromId||!c.toId)continue;const k=key(c.fromId,c.toId);
  const r=map.get(k)||{a:c.fromId,b:c.toId,fights:0,wins:{},stakes:0,callouts:0,last:''};
  r.callouts++;r.stakes+=c.stake||0;map.set(k,r);}
 return[...map.values()].map(r=>{const A=db.fighters.find(f=>f.id===r.a),B=db.fighters.find(f=>f.id===r.b);
   return{...r,A,B,heat:r.fights*3+r.callouts*2+r.stakes};})
  .filter(r=>r.A&&r.B&&(r.fights>0||r.callouts>0))
  .sort((x,y)=>y.heat-x.heat).slice(0,limit);}
function rivalriesHtml(){const rows=rivalryPairs(4);if(!rows.length)return'';
 return `<section class="card"><div class="section-head" style="margin:0"><h2>⚔️ Rivalries</h2><a href="/callouts">Presser →</a></div>
 ${rows.map(r=>`<div class="rivalry"><span>${pixelSVG(r.A,44)}<b><a href="/fighter/${r.A.id}">${esc(r.A.name)}</a></b></span><span class="rivalry-mid">⚔️ ${r.fights?r.fights+' fight'+(r.fights===1?'':'s')+' · '+(r.wins[r.A.id]||0)+'–'+(r.wins[r.B.id]||0):'no fight yet'}${r.stakes?' · ⭐ '+r.stakes+' Rep staked':''}</span><span><b><a href="/fighter/${r.B.id}">${esc(r.B.name)}</a></b>${pixelSVG(r.B,44)}</span></div>`).join('')}</section>`;}
function gymIdentityHtml(g){if(!g||g.local)return'';
 const row=gymStandings().find(r=>r.g.id===g.id),owner=db.fighters.find(f=>f.id===g.ownerFighterId);
 const idx=gymStandings().findIndex(r=>r.g.id===g.id);
 return `<p class="gym-id">${owner?'👑 <b>'+esc(owner.name)+'</b> · ':''}🏆 #${idx+1} Gym Wars · ${row?.season.points||0} pts · ${row?.season.wins||0}W ${row?.season.finishes||0} finishes${g.sponsor?' · 💰 '+esc(g.sponsor):''}</p>`;}
function showdownLiveHtml(user){const me=fighterOf(user),sd=nextShowdownAt();
 const leaders=[...db.fighters].filter(f=>!f.retired).sort((a,b)=>(b.fxp||0)-(a.fxp||0)).slice(0,5);
 return `<section class="card gold"><div class="section-head" style="margin:0"><h2>🎲 Next draft</h2><b data-countdown-to="${sd}">${fmtCountdownMs(sd-Date.now())}</b></div>
 <p class="sub-tight">${esc(fmtCT(sd))} · #showdown-draft · tap 1️⃣-9️⃣ to vote${me?' · your balance <b>'+(me.fxp||0)+' FXP</b>':''}</p>
 ${leaders.length?`<p class="muted">FXP leaders: ${leaders.map(f=>esc(f.name)+' <b>'+(f.fxp||0)+'</b>').join(' · ')}</p>`:''}
 <p class="muted">Spend FXP in the <a href="/dashboard#fxp-shop">FXP Shop</a> (own/sign a gym to unlock). Bet FXP on the <a href="/card">Card</a> — win 2x, lose to the League.</p></section>`;}
function maybeQueueInfinityAnnouncement(){
 db.settings=db.settings||{};
 if(db.settings.uvcInfinityAnnouncedAt)return false;
 db.settings.uvcInfinityAnnouncedAt=new Date().toISOString();
 wire(`♾️ UVC ∞ — your Next Move is on Home. Train, talk, fight. /`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='uvc-infinity';}
 audit('system','UVC infinity announcement queued @Fighter');saveDB();return true;}
function maybeQueueWatchLiveAnnouncement(){
 db.settings=db.settings||{};
 if(db.settings.watchLiveAnnouncedAt)return false;
 db.settings.watchLiveAnnouncedAt=new Date().toISOString();
 wire(`🔴 @Fighter WATCH LIVE IS IN — every card, every fight: ▶ Watch from Beginning or 🔴 Watch Live. League Wire + Discord are spoiler-safe now. /card`);
 const ev=(db.discordEvents||[])[(db.discordEvents||[]).length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='watch-live-spoiler-safe';}
 audit('system','watch live spoiler-safe announcement queued @Fighter');saveDB();return true;}
function dailyQuestState(user){
 const me=fighterOf(user);if(!me)return null;
 const today=chicagoDay(),practiced=me.lastPracticeDay===today;
 const spar=!!gymSparAccess(me),sparDone=spar?sparUsedToday(me)>=SPAR_SESSIONS_PER_DAY:practiced;
 const trainUsed=me.trainDay===today?me.trainCount||0:0,trainDone=trainUsed>=3;
 const talked=(db.callouts||[]).some(c=>c.fromId===me.id&&String(c.at||'').slice(0,10)===new Date().toISOString().slice(0,10));
 const quests=[
  {icon:spar?'🥊':'🥋',label:spar?`Spar ${Math.min(sparUsedToday(me),SPAR_SESSIONS_PER_DAY)}/${SPAR_SESSIONS_PER_DAY}`:'Practice',href:'/dashboard#gym-sparring',done:sparDone},
  {icon:'🏋️',label:`Train ${Math.min(trainUsed,3)}/3${trainDone&&me.credits>0?' +credit':''}`,href:'/dashboard#training',done:trainDone},
  {icon:'🎤',label:talked?'Talked ✓':'Talk / call out',href:'/callouts',done:talked},
  {icon:'🎲',label:'Showdown 11:30 · 6',href:'/showdown',done:false}];
 const core=quests.slice(0,3),doneN=core.filter(q=>q.done).length;
 return {me,quests,doneN,total:core.length,left:core.length-doneN,next:core.find(q=>!q.done)||quests[3]};}
function questStripHtml(user){
 const st=dailyQuestState(user);if(!st)return '';
 const pct=Math.round(st.doneN/st.total*100);
 return `<nav class="quest-strip" aria-label="Daily quests"><span class="quest-ring" style="--q:${pct}%" title="Daily quests ${st.doneN}/${st.total}"><i>${st.doneN}/${st.total}</i></span>${st.quests.map(q=>`<a class="quest-pill${q.done?' done':q===st.next?' next':''}" href="${q.href}">${q.icon} ${esc(q.label)}${q.done?' ✓':q===st.next?' →':''}</a>`).join('')}<a class="quest-pill" href="/card">🔥 Card</a></nav>`;}
function layout(title,user,body){
 /* Primary nav is exactly five tabs on desktop (top) and mobile
    (bottom): Home, Fighter, Card, UVC Hub, Callouts. While the silent
    auction is open, Auction replaces Callouts as the fifth tab (both
    bars) and Callouts stays reachable from UVC Hub; the moment the
    auction closes (status closed or close time reached) the fifth tab
    reverts to Callouts. All extra tabs — Gyms, Rankings, Bracket,
    Showdown, League, Titles, Fight Week, Sponsors, FAQ,
    Discord, account, Control Room, Archive — live inside UVC Hub,
    grouped so phone and desktop stay clean. Past cards/results
    are /archive only; the Card tab is the next card. */
 const auctionLive=auctionOpen()&&(auctionPaused()||!db.auction.closesAt||Date.now()<Date.parse(db.auction.closesAt));
 const fifthHref=auctionLive?'/auction':'/callouts';
 const fifthLabel=auctionLive?'Auction':'Callouts';
 const fifthIcon=auctionLive?'🔨':'📣';
 const nav=`<a href="/" data-nav="/">Home</a><a href="/dashboard" data-nav="/dashboard">Fighter</a><a href="/card" data-nav="/card">Card</a><a href="/hub" data-nav="/hub">UVC Hub</a><a href="${fifthHref}" data-nav="${fifthHref}">${fifthLabel}</a>`;
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#07070c"><meta name="description" content="United Virtual Combat — free-to-play virtual MMA. One fighter, one Discord, earn your gym.">
<title>${esc(title)} · United Virtual Combat</title><link rel="stylesheet" href="/style.css">${MOBILE_CSS}${INFINITY_CSS}<script defer src="/app.js"></script></head><body>
<div class="arena-glow"></div>
<div class="site-head"><header><a class="logo" href="/"><span class="logo-mark">UVC</span><span>United Virtual Combat<small>Free to play · Discord synced</small></span></a>
<nav class="topnav" aria-label="Primary">${nav}</nav></header>${questStripHtml(user)}</div>
<div id="update-banner" hidden style="background:#f5c542;color:#111;padding:.7rem;text-align:center;font-weight:700">🔄 UVC updated. <button onclick="location.reload()">Check again / Refresh</button></div>${auctionPaused()?`<div class="auction-paused-banner" role="alert">⏸️ AUCTION PAUSED — resets + resumes 12:30 PM CT / 1:30 PM ET, all previous bids wiped + escrow refunded, then fresh 12 hours. Winners: <a href="/dashboard#claim-gym">claim &amp; customize your gym here</a> (Name · Logo · Color · Specialty). Pending keys: ${auctionPendingOwners().map(o=>esc(o.name)).join(' · ')||'none — all official'}</div>`:''}<main>${body}</main><script>window.UVC_VERSION=''+SITE_VERSION+'';</script>
<footer><div class="footer-compact"><div><b>United Virtual Combat</b> <span class="muted">One fighter. One Discord. Earn your gym.</span></div><nav aria-label="Footer"><a href="/dashboard#training">🏋️ Train</a><a href="/card">🔥 Card</a><a href="/callouts">🎤 Callouts</a><a href="/hub">🏟️ Hub</a><a href="/manual">📖 Manual</a><a href="${DISCORD_INVITE}" target="_blank" rel="noopener">💬 Discord</a></nav><p class="muted" style="margin:0">Practice 5 AM · Showdown 11:30 AM &amp; 6 PM · Wed/Sat lock 6, bell 8 PM CT</p></div></footer>
<nav class="bottomnav" aria-label="Primary">
<a href="/" data-nav="/"><span>🏟️</span>Home</a><a href="/dashboard" data-nav="/dashboard"><span>🥊</span>Fighter${(()=>{const st=dailyQuestState(user);return st&&st.left?`<b class="nav-badge" aria-label="${st.left} daily quests left">${st.left}</b>`:'';})()}</a><a href="/card" data-nav="/card"><span>📺</span>Card</a><a href="/hub" data-nav="/hub"><span>🏟️</span>UVC Hub</a><a href="${fifthHref}" data-nav="${fifthHref}"><span>${fifthIcon}</span>${fifthLabel}</a></nav>
<script>(function(){var p=location.pathname,primary=['/','/dashboard','/card','/hub','${fifthHref}'],target=primary.indexOf(p)>-1?p:'/hub';document.querySelectorAll('[data-nav="'+target+'"]').forEach(function(a){a.classList.add('active');});
var reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
document.querySelectorAll('[data-count]').forEach(function(el){var end=+el.dataset.count||0;if(reduced||!end){el.textContent=end;return;}var t0=performance.now();(function tick(t){var k=Math.min(1,(t-t0)/700);el.textContent=Math.round(end*(1-Math.pow(1-k,3)));if(k<1)requestAnimationFrame(tick);})(t0);});
document.querySelectorAll('.bar i[data-w]').forEach(function(el){var w=Math.max(0,Math.min(100,+el.dataset.w||0));el.style.width='0%';requestAnimationFrame(function(){requestAnimationFrame(function(){el.style.width=w+'%';});});});
document.addEventListener('click',function(e){var b=e.target.closest('.btn,.quest-pill,.bottomnav a,.jump-chips a');if(!b||b.disabled)return;if(navigator.vibrate)navigator.vibrate(8);if(reduced)return;for(var i=0;i<7;i++){var d=document.createElement('i');d.className='tap-burst';d.style.left=e.clientX+'px';d.style.top=e.clientY+'px';d.style.background=i%3?'#f5c542':'#ff5a2a';document.body.appendChild(d);var a=Math.random()*6.28,v=26+Math.random()*42;d.animate([{transform:'translate(0,0) scale(1)',opacity:1},{transform:'translate('+Math.cos(a)*v+'px,'+(Math.sin(a)*v-18)+'px) scale(.2)',opacity:0}],{duration:460,easing:'cubic-bezier(.2,.9,.3,1)'}).onfinish=(function(el){return function(){el.remove();};})(d);}});
document.querySelectorAll('[data-countdown-to]').forEach(function(el){var to=+el.dataset.countdownTo;function tick(){var ms=Math.max(0,to-Date.now()),t=Math.ceil(ms/1000);el.textContent=Math.floor(t/3600)+':'+String(Math.floor(t%3600/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0');}tick();setInterval(tick,1000);});
try{var seen=+localStorage.getItem('uvcWireSeen')||0;document.querySelectorAll('[data-wire-at]').forEach(function(el){var at=Date.parse(el.dataset.wireAt||0);if(seen&&at>seen){var b=document.createElement('span');b.className='wire-new';b.textContent='NEW';el.prepend(b);}});localStorage.setItem('uvcWireSeen',String(Date.now()));}catch(e){}
function openHash(){if(!location.hash)return;var t=document.querySelector(location.hash);if(!t)return;var d=t.closest('details');if(d)d.open=true;if(t.tagName==='DETAILS')t.open=true;}
openHash();addEventListener('hashchange',openHash);
document.querySelectorAll('[data-dash-jump]').forEach(function(sel){sel.addEventListener('change',function(){if(!sel.value)return;location.hash=sel.value;openHash();var t=document.querySelector(sel.value);if(t)t.scrollIntoView({behavior:reduced?'auto':'smooth',block:'start'});});});
document.querySelectorAll('[data-carousel]').forEach(function(root){var track=root.querySelector('.fight-track'),slides=[].slice.call(root.querySelectorAll('.fight-slide')),count=root.querySelector('[data-carousel-count]'),dots=[].slice.call(root.querySelectorAll('.carousel-dots i'));if(!track||!slides.length)return;
function idx(){var c=track.scrollLeft+track.clientWidth/2,best=0,bd=1e18;slides.forEach(function(sl,i){var d=Math.abs(sl.offsetLeft+sl.offsetWidth/2-c);if(d<bd){bd=d;best=i;}});return best;}
function paint(){var i=idx();if(count)count.textContent=(i+1)+' / '+slides.length;dots.forEach(function(d,j){d.classList.toggle('on',j===i);});}
function go(i){i=Math.max(0,Math.min(slides.length-1,i));track.scrollTo({left:slides[i].offsetLeft-(track.clientWidth-slides[i].offsetWidth)/2,behavior:reduced?'auto':'smooth'});}
root.querySelectorAll('[data-carousel-prev]').forEach(function(b){b.addEventListener('click',function(){go(idx()-1);});});
root.querySelectorAll('[data-carousel-next]').forEach(function(b){b.addEventListener('click',function(){go(idx()+1);});});
track.addEventListener('scroll',function(){requestAnimationFrame(paint);},{passive:true});paint();});
})();</script>
</body></html>`;}
function send(res,code,html,headers={}){res.writeHead(code,{'Content-Type':'text/html; charset=utf-8',...headers});res.end(html);}
function redirect(res,to,headers={}){res.writeHead(302,{Location:to,...headers});res.end();}
function body(req){return new Promise(r=>{let d='';req.on('data',c=>{d+=c;if(d.length>2e6)req.destroy();});req.on('end',()=>r(Object.fromEntries(new URLSearchParams(d))));});}
const cookie=u=>({'Set-Cookie':`uvc_session=${signSession(u.id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30*86400}`});
function errPage(res,user,msg,back='/'){return send(res,400,layout('Hold on',user,`<div class="card narrow hero-card"><h1>⚠️ Hold on</h1><p class="err">${esc(msg)}</p><p class="muted">Next step: go back and try again, or sign in with Discord below. Still stuck? Ask in #support in Discord.</p><p><a class="btn big" style="width:100%" href="${back}">Go back and try again</a></p><p><a class="btn discord big" style="width:100%" href="/auth/discord">Continue with Discord</a></p></div>`));}

/* ---------- WEBSITE fight engine: dynamic state-machine simulation ----------
   Completely separate from Discord Showdown (3 fights, 10 dice turns per
   fighter per round — that format lives in the bot and is unchanged here).
   Website bouts are exchange-by-exchange over 3 x 5:00 rounds: distance,
   pocket, clinch, cage, takedown attempts, top control, guard, mount/back,
   scrambles and standups, driven by archetype tendencies, approach
   (pace/range/grappling), all 25 attributes in context, frame, fatigue and
   accumulated damage, with corner adjustments between rounds.

   Judging — MASTER DIRECTIVE, Unified Rules / 10-Point Must:
   Three INDEPENDENT judges score every completed round. The only valid
   initial round scores are 10-9, 10-8 and 10-7 — never 10-10, 10-6,
   9-9 or any other combination; every judge must name a round winner.
   Plan A: effective striking/grappling first, judged on impact of damage,
           dominance and duration. CONTROL TIME IS LOCKED IN here, not
           Plan C: ACTIVE control (top/clinch time spent landing damage,
           advancing position, threatening submissions) scores real Plan A
           points, mount/back heavier than guard; PASSIVE holding (riding
           top, pinning without offense) scores almost nothing. A takedown
           scores, sustained active control scores more, an immediate
           escape claws some back — never all of it. A knockdown is a damage event inside
           Plan A only: it usually wins a CLOSE round 10-9, it is never an
           automatic 10-8, and it can lose the round when the other
           fighter's Plan A damage/dominance/duration outweighs it.
   Plan B: effective aggressiveness — ONLY if Plan A is even.
   Plan C: fighting-area control — ONLY if Plan A and B are even.
   Lower priorities NEVER override higher ones; reputation, narrative
   and entertainment never enter a score. Judges differ only by slight
   legitimate weighting (damage-lean / balanced / grappling-dominance)
   and small perception variance, so they can split close rounds but
   cannot manufacture a result in a clear one.
   10-9 = clear but not overwhelming. 10-8 = substantial superiority:
          impact + dominance + duration together (a knockdown is not
          required; activity, aggression or control alone is not enough).
   10-7 = overwhelming, extremely rare. Referee point deductions are
          documented separately and applied AFTER the initial score.
   Scorecards are mathematically validated before any decision is
   announced; the announced UD/SD/MD must match the three cards.
   Knockdowns are rare: tuned ~0.4-0.6 per bout in even matchups
   (heavyweight higher, flyweight lower), in line with real MMA
   (~0.44/bout, ~36% of bouts have one). Eye poke: warning, then deduction. */
const clampN=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const logistic=x=>1/(1+Math.exp(-x));
const pickW=pairs=>{let tot=0;for(const[,w]of pairs)tot+=Math.max(0,w);let r=Math.random()*tot;
 for(const[k,w]of pairs){r-=Math.max(0,w);if(r<=0)return k;}return pairs[pairs.length-1][0];};
const clockFmt=sec=>{const rem=Math.max(0,300-Math.min(300,sec));return `${Math.floor(rem/60)}:${String(Math.floor(rem%60)).padStart(2,'0')}`;};
function attrAvg(f,group){const a=ATTRS[group];return a.reduce((s,x)=>s+(f.attrs?.[x]??30)+weightModFor(f,x),0)/a.length;}
const A=(f,name)=>(f.attrs?.[name]??30)+weightModFor(f,name); /* weight cut/bulk modifier rides every sim read */
/* Archetype tendency profile: how often this fighter chooses each lane. */
const ARCH={
 'Striking':        {strike:1.5,kick:0.8,clinch:0.5,takedown:0.35,counter:0.8,pressure:1.0,sub:0.4,topStrike:0.8},
 'Kickboxing':      {strike:1.25,kick:1.7,clinch:0.7,takedown:0.3,counter:0.7,pressure:1.05,sub:0.35,topStrike:0.8},
 'Muay Thai':       {strike:0.92,kick:1.05,clinch:1.18,takedown:0.5,counter:0.6,pressure:1.15,sub:0.4,topStrike:0.9},
 'Clinch':          {strike:0.8,kick:0.5,clinch:2.1,takedown:0.9,counter:0.5,pressure:1.3,sub:0.6,topStrike:1.0},
 'Wrestling':       {strike:0.75,kick:0.35,clinch:1.0,takedown:2.3,counter:0.5,pressure:1.25,sub:0.7,topStrike:1.35},
 'BJJ':             {strike:0.65,kick:0.4,clinch:0.8,takedown:1.5,counter:0.7,pressure:0.85,sub:2.2,topStrike:0.7},
 'Sambo/Grappling': {strike:0.85,kick:0.55,clinch:1.15,takedown:1.9,counter:0.6,pressure:1.15,sub:1.5,topStrike:1.1},
 'Counter Fighting':{strike:1.05,kick:0.75,clinch:0.45,takedown:0.4,counter:2.4,pressure:0.8,sub:0.5,topStrike:0.8},
 'Hybrid/Counter':  {strike:1.05,kick:0.75,clinch:0.7,takedown:0.85,counter:1.5,pressure:0.9,sub:0.9,topStrike:1.0}};
const archOf=f=>ARCH[f.style]||ARCH['Hybrid/Counter'];
/* ---- Archetype move dictionary (Jay, Dec 26) ----
   Term families pulled from the Hayabusa MMA dictionary Jay
   linked (basic terms, submissions, striking, grappling/ground,
   fighter archetypes, events/culture, rules/judging, weight
   classes, slang) — the Leagues section is excluded on purpose,
   UVC is its own league. Every line below is UVC's own wording:
   standard move names are the sport's shared vocabulary, the
   play-by-play phrasing is ours. Each UVC style fights like its
   dictionary archetype: Striking = knockout artist, Kickboxing
   = point fighter with pop, Muay Thai = pressure fighter,
   Clinch = brawler in a phone booth, Wrestling = grappler,
   BJJ = submission specialist, Sambo/Grappling = catch-wrestling
   grappler, Counter Fighting = counter striker, Hybrid/Counter
   = well-rounded. Gatekeeper/journeyman/veteran are career
   roles, not styles: walk-on gatekeepers test newcomers, and
   veterans carry the legacy track. Mechanics are untouched —
   this table only decides WHAT gets called, never damage,
   judging or outcomes. */
const ARCHETYPE_MOVES={
 'Striking':{identity:'Knockout artist — hands first, finish hunting',
  strike:['a clean power combination — cross, hook, uppercut','overhand right behind the jab','jab to the body, cross over the top','a feint, then the cross down the pipe','hook to the body, hook to the head'],
  kick:['a thudding body kick behind the jab','chopping calf kicks to slow the base','jab, cross, leg kick'],
  clinch:['dirty boxing — short uppercut, elbow over the top','collar-tie knee, then an elbow on the break','a short elbow in the phone booth'],
  counter:['counters over the top — check hook, cross behind it','pulls the jab and answers with the overhand right'],
  takedown:['a surprise double leg off the feint','single leg, runs the pipe'],
  clinchTd:['body-lock trip off the collar tie','inside trip when they lean in'],
  sub:['a guillotine snap-down off the shot','an arm triangle squeeze from mount'],
  subBottom:['a guillotine threat from closed guard','an armbar threat off the back'],
  ground:['ground and pound — hammerfists from top control','short elbows from full mount'],
  defense:['rolls under and pivots out','pulls back, shots whistle past','parries and circles off the fence'],
  pressure:['walks them down behind the jab, cutting off the cage','backs them to the fence — octagon control with intent'],
  escape:['frames, hip-escapes and stands','scrambles free and resets in space']},
 'Kickboxing':{identity:'Point fighter with pop — range, volume, clean scoring',
  strike:['a crisp combination — jab, cross, hook','double jab, cross down the middle','jab, uppercut, hook, then out at an angle'],
  kick:['switch kick to the body','inside leg kick, then the head kick look','teep up the middle, then a body kick','question-mark kick over the guard','a spinning back kick to the midsection','chopping calf kicks, one after another','a bladed side kick to the body','a spinning wheel kick over the guard'],
  clinch:['a knee up the middle, then shoves off to range','dirty boxing, then back to kicking distance'],
  counter:['checks the kick and answers with the cross','slips outside, spinning backfist on the exit'],
  takedown:['a caught-kick single leg, dump to the mat','double leg timed under the head kick'],
  clinchTd:['inside trip off the over-under clinch','body-lock trip against the fence'],
  sub:['a triangle choke threat from guard','a guillotine when they duck into range'],
  subBottom:['a triangle choke threat from closed guard','an armbar threat when they posture up'],
  ground:['ground and pound — short elbows from top control','hammerfists, then back to the feet by choice'],
  defense:['checks the kick and answers with position','teeps the rush off and circles out','slips and blocks, already angling away'],
  pressure:['feints the teep and walks them to the fence','kicks the lead leg and cuts off the cage'],
  escape:['butterfly guard hooks, elevates and stands','scrambles free and resets at range']},
 'Muay Thai':{identity:'Pressure fighter — eight limbs, forward always',
  strike:['jab, cross, elbow over the top','a feint low, elbow high','hook to the body, cross behind it'],
  kick:['a thudding body kick, shin across the ribs','switch kick to the body','inside leg kick to turn the stance','a head kick behind the jab','teep to the face to reset the range'],
  clinch:['Thai clinch knees to the body','plum clinch — double collar tie, knees up the middle','collar-tie knee, then an elbow on the break','a foot stomp in the clinch, then the knee'],
  counter:['catches the kick, sweeps the standing leg','steps in with the elbow as they reach'],
  takedown:['a clinch trip off the plum clinch','single leg off the caught body kick'],
  clinchTd:['inside trip from the plum clinch','body-lock trip, knee on the way down'],
  sub:['a guillotine squeeze in the clinch','an arm triangle from full mount'],
  subBottom:['a triangle choke threat from closed guard','a kimura threat to sweep from half guard'],
  ground:['ground and pound — elbows from full mount','hammerfists from side control'],
  defense:['checks the kick, answers with the body kick','frames in the clinch and turns them to the fence'],
  pressure:['marches forward behind the teep, cutting off the cage','backs them up — knees waiting at the fence'],
  escape:['frames in the clinch, hip-escapes and stands','scrambles free and comes straight back in']},
 'Clinch':{identity:'Brawler in a phone booth — ties up and grinds',
  strike:['a short hook, elbow behind it','dirty boxing in the pocket — uppercut, hook'],
  kick:['chopping calf kicks to close the distance','a body kick to crash into the clinch'],
  clinch:['dirty boxing — short uppercut, elbow over the top','over-under clinch, knees to the thigh and body','collar-tie knee, then an elbow on the break','a foot stomp against the fence, grinding','plum clinch knees, head pulled down into them'],
  counter:['catches them reaching and ties up, knee inside','spinning back elbow on the break','a 12-to-6 elbow over the top in the tie-up'],
  takedown:['body-lock takedown, dragging them down','a trip off the over-under clinch'],
  clinchTd:['inside trip off the collar tie','body-lock trip against the fence','outside trip, cage control all the way down'],
  sub:['a bulldog choke in the clinch scramble','a guillotine when they shoot into the tie-up'],
  subBottom:['a kimura threat from half guard','a guillotine threat from closed guard'],
  ground:['ground and pound — short elbows from side control','hammerfists, chest heavy, smothering top control'],
  defense:['frames and pummels inside for the underhook','turns them into the fence and takes the clinch back'],
  pressure:['walks them down and pins them to the fence — cage control','cuts off the cage, no room to breathe'],
  escape:['pummels free, hip-escapes and stands','scrambles out and ties straight back up']},
 'Wrestling':{identity:'Grappler — takedowns, rides and ground and pound',
  strike:['an overhand right to set up the shot','jab, cross, level change underneath'],
  kick:['a calf kick, then straight into the shot','teep to push them to the fence'],
  clinch:['over-under clinch, head position winning','dirty boxing against the fence, then the trip'],
  counter:['sprawls heavy, crossface in, spins to the back','catches the kick and runs them to the fence'],
  takedown:['double leg through the hips','blast double against the fence','single leg, runs the pipe','ankle pick off the jab','a suplex lift and return to the mat'],
  clinchTd:['body-lock trip','inside trip off the collar tie','mat return — lifts them off their feet and puts them back down'],
  sub:['an arm triangle squeeze from side control','a keylock — Americana pressure from full mount','a north-south choke, shoulder heavy','a rear naked choke, body triangle locked'],
  subBottom:['a kimura threat to sweep from half guard','a guillotine threat off the shot'],
  ground:['ground and pound — hammerfists from top control','crucifix control, short elbows raining down','ground and pound from full mount'],
  defense:['sprawls heavy, crossface in — stuffs the shot','whizzers hard and circles off the fence'],
  pressure:['walks them to the fence — octagon control, shot coming','cuts off the cage behind feinted level changes'],
  escape:['builds a base, stands, mat return denied','scrambles free and re-shoots immediately']},
 'BJJ':{identity:'Submission specialist — the ground is home',
  strike:['a feint, then the jab to close distance','jab, cross, drop under for the clinch'],
  kick:['a teep to manage distance, then the entry','inside leg kick, then ties up'],
  clinch:['over-under clinch, dragging it to the mat','a collar tie, pulling guard by choice'],
  counter:['sprawls into a front headlock, choke hunting','catches the kick and sweeps to top'],
  takedown:['single leg, runs the pipe, settles in guard','a trip straight into side control','double leg, passing guard on the way down'],
  clinchTd:['inside trip, landing in half guard','body-lock trip, guard pass chained behind it'],
  sub:['a rear naked choke, hooks in and squeezing','a triangle choke locked from guard','an armbar, hips under the elbow','a kimura grip, cranking the shoulder','a D’Arce choke threaded under the neck','an anaconda choke rolled through','an omoplata, shoulder trapped by the legs','a von Flue choke when they cling to a guillotine'],
  subBottom:['a triangle choke threat from closed guard','an armbar threat off the back','an omoplata threat, sweeping to top','a gogoplata threat, shin across the throat','a kimura threat from half guard'],
  ground:['guard passing to full mount, elbows behind it','back mount — body triangle, hand fighting the choke','side control pressure, hunting the arm triangle'],
  defense:['frames and keeps guard, submission defense sharp','inverts under the pass and recovers guard'],
  pressure:['walks them down, clinch or guard — either is fine','cuts off the cage, forcing the grappling exchange'],
  escape:['butterfly guard sweep — reverses to top','scissor sweep, straight into top control','hip-escapes to guard and threatens the triangle']},
 'Sambo/Grappling':{identity:'Catch-wrestling grappler — throws and leg locks',
  strike:['an overhand right behind the jab','a feint, cross, clinch entry'],
  kick:['chopping calf kicks, then the entry','a body kick to crash into the tie-up'],
  clinch:['over-under clinch, head and arm control','dirty boxing, then the throw look'],
  counter:['catches the kick, leg lace and dump','sprawls into the front headlock, necktie hunting'],
  takedown:['a suplex lift and return to the mat','double leg through the hips','single leg, runs the pipe','a body-lock throw off the clinch'],
  clinchTd:['inside trip off the collar tie','body-lock trip, landing heavy in side control','outside trip against the fence'],
  sub:['a heel hook, knee line trapped','a kneebar, leg straightened out','a toe hold, twisting the foot','a Japanese necktie from the front headlock','a Peruvian necktie, leg over the back','an armbar rolled through from top'],
  subBottom:['a heel hook threat, rolling under','a rolling kneebar threat from guard','a toe hold threat in the scramble','a triangle choke threat from closed guard'],
  ground:['ground and pound — hammerfists from side control','leg lace control, passing to full mount','crucifix control, short elbows'],
  defense:['sprawls heavy and threatens the necktie','whizzers and turns them to the fence'],
  pressure:['walks them down behind feints, cutting off the cage','backs them to the fence, throw or trip coming'],
  escape:['scrambles free, leg entanglement threatened','builds a base and stands, mat return denied']},
 'Counter Fighting':{identity:'Counter striker — timing beats volume',
  strike:['a feint drawn out, then the cross over the top','jab to the body, cross over the top','a check hook as they step in'],
  kick:['a teep to stop the rush cold','inside leg kick, angle out','a head kick timed over the dropped hand'],
  clinch:['a short elbow on the break','collar-tie knee when they overcommit'],
  counter:['counters over the top — check hook, cross behind it','slips the jab, spinning backfist behind it','pulls the cross and answers with the uppercut','a bladed side kick to stop the rush'],
  takedown:['a double leg timed under the overhand','ankle pick as they step in heavy'],
  clinchTd:['inside trip when they lean into the clinch','body-lock trip off the over-under'],
  sub:['a guillotine when they duck into the counter','an arm triangle from full mount'],
  subBottom:['a triangle choke threat from closed guard','a guillotine threat off the shot'],
  ground:['ground and pound — short elbows from top control','hammerfists, then disengages to range'],
  defense:['slips and blocks, already countering','rolls under and pivots out','parries and circles off the fence'],
  pressure:['feints and draws them onto the counter','cuts off the cage with footwork, not volume'],
  escape:['frames, hip-escapes and stands','scrambles free and resets at range']},
 'Hybrid/Counter':{identity:'Well-rounded — every lane is open',
  strike:['a crisp combination — jab, cross, hook','a feint, then the superman punch off it','jab to the body, cross over the top','a spinning back elbow in the pocket','a flying knee off the feint'],
  kick:['switch kick to the body','question-mark kick over the guard','a spinning wheel kick over the guard','teep up the middle, then a body kick','a bladed side kick, then the double leg look'],
  clinch:['dirty boxing — short uppercut, elbow over the top','Thai clinch knees, then out at an angle'],
  counter:['counters over the top — check hook, cross behind it','slips outside, body kick behind it'],
  takedown:['double leg off the feinted overhand','single leg, runs the pipe','ankle pick off the jab'],
  clinchTd:['inside trip off the collar tie','body-lock trip against the fence'],
  sub:['a D’Arce choke in the scramble','an anaconda choke rolled through','a rear naked choke, body triangle locked','a baseball choke grip from side control'],
  subBottom:['a triangle choke threat from closed guard','a kimura threat from half guard','an armbar threat when they posture up'],
  ground:['ground and pound — hammerfists from top control','guard passing to full mount, elbows behind it'],
  defense:['rolls under and pivots out','checks the kick and answers with position','frames and pummels inside'],
  pressure:['walks them down, cutting off the cage','feints every lane — strike, kick, shot'],
  escape:['butterfly guard sweep — reverses to top','scrambles free and resets in space']}};
const archMovesOf=f=>ARCHETYPE_MOVES[f&&f.style]||ARCHETYPE_MOVES['Hybrid/Counter'];
/* ============================================================
   MASTER PROMPT LOADOUTS (Jay Dec 26): the canonical 25-move
   sprite set, categorized by archetype. Existing arena, UI,
   base fighter assets and modular customization layers are
   untouched — this table only maps each move to (a) its
   archetype category, (b) the play-by-play trigger text the
   engine already calls, and (c) the renderer animation key
   that plays it on the SAME pixel fighter (saved skin / hair /
   kit / gloves / tattoo / build slots ride every animation).
   Universal basics are shared by every style; signature moves
   belong to their category; Hybrid/Well-Rounded mixes across
   categories by config. Mechanics untouched: calling +
   animation only, never damage/judging/outcomes. */
const MOVE_LOADOUT_25=[
 {n:1,id:'idle-guard',name:'Orthodox Idle Guard Stance',cat:'universal',anim:'guard',trigger:'round / distance / reset'},
 {n:2,id:'lead-jab',name:'Lead Jab',cat:'universal',anim:'jab',trigger:'jab'},
 {n:3,id:'rear-cross',name:'Rear Cross',cat:'universal',anim:'cross',trigger:'cross'},
 {n:4,id:'blocking-shell',name:'Blocking Guard / Defensive Shell',cat:'universal',anim:'shell',trigger:'defense / slips and blocks'},
 {n:5,id:'hit-stun',name:'Hit Reaction / Stun Pose',cat:'universal',anim:'stun',trigger:'wobble / clean power shot'},
 {n:6,id:'knockdown-mat',name:'Knockdown / Mat Pose',cat:'universal',anim:'down',trigger:'knockdown / finish'},
 {n:7,id:'lead-hook',name:'Lead Hook',cat:'boxer',anim:'hook',trigger:'lead hook / hook'},
 {n:8,id:'overhand-right',name:'Overhand Right',cat:'boxer',anim:'overhand',trigger:'overhand right'},
 {n:9,id:'uppercut',name:'Uppercut',cat:'boxer',anim:'uppercut',trigger:'uppercut'},
 {n:10,id:'calf-low-kick',name:'Calf / Low Leg Kick',cat:'kickboxer',anim:'calfkick',trigger:'calf kick / leg kick'},
 {n:11,id:'body-roundhouse',name:'Body Roundhouse Kick',cat:'kickboxer',anim:'bodykick',trigger:'body kick'},
 {n:12,id:'high-head-kick',name:'High Head Kick',cat:'kickboxer',anim:'headkick',trigger:'head kick'},
 {n:13,id:'front-teep',name:'Front Teep / Push Kick',cat:'kickboxer',anim:'teep',trigger:'teep'},
 {n:14,id:'horizontal-elbow',name:'Horizontal Elbow',cat:'kickboxer',anim:'elbow',trigger:'elbow'},
 {n:15,id:'spinning-elbow',name:'12-to-6 / Spinning Elbow',cat:'kickboxer',anim:'spinelbow',trigger:'spinning back elbow / 12-to-6 elbow'},
 {n:16,id:'thai-clinch-knee',name:'Thai Clinch Knee',cat:'kickboxer',anim:'thaiknee',trigger:'Thai clinch knees / plum clinch'},
 {n:17,id:'side-kick',name:'Side Kick',cat:'karate',anim:'sidekick',trigger:'side kick'},
 {n:18,id:'spinning-wheel-kick',name:'Spinning Wheel Kick',cat:'karate',anim:'spinwheel',trigger:'spinning wheel kick'},
 {n:19,id:'spinning-backfist',name:'Spinning Backfist',cat:'karate',anim:'spinbackfist',trigger:'spinning backfist'},
 {n:20,id:'flying-knee',name:'Flying Knee',cat:'karate',anim:'flyingknee',trigger:'flying knee'},
 {n:21,id:'double-leg',name:'Double-Leg Takedown',cat:'wrestler',anim:'td-double',trigger:'double leg / blast double'},
 {n:22,id:'single-leg',name:'Single-Leg Takedown',cat:'wrestler',anim:'td-single',trigger:'single leg / ankle pick'},
 {n:23,id:'suplex-slam',name:'Suplex / Slam',cat:'wrestler',anim:'td-suplex',trigger:'suplex'},
 {n:24,id:'ground-and-pound',name:'Ground-and-Pound',cat:'wrestler',anim:'hammer',trigger:'ground and pound / hammerfists'},
 {n:25,id:'submission-hold',name:'Submission Hold',cat:'wrestler',anim:'submission',trigger:'armbar / guillotine / choke / submission'}];
const LOADOUT_CATEGORIES={
 universal:{label:'Universal Core (all archetypes)',moves:[1,2,3,4,5,6]},
 boxer:{label:'Boxer / Pocket Striker',moves:[7,8,9]},
 kickboxer:{label:'Kickboxer / Muay Thai',moves:[10,11,12,13,14,15,16]},
 karate:{label:'Karate / Taekwondo / Unorthodox Striker',moves:[17,18,19,20]},
 wrestler:{label:'Wrestler / Grappler / BJJ',moves:[21,22,23,24,25]},
 /* Hybrid / Well-Rounded config: mixes signature moves across
    every category on top of the universal core. */
 hybrid:{label:'Hybrid / Well-Rounded MMA',moves:[7,11,13,15,19,20,21,24,25]}};
/* UVC style -> loadout categories. Universal always included. */
const STYLE_LOADOUTS={
 'Striking':['boxer'],
 'Kickboxing':['kickboxer','karate'],
 'Muay Thai':['kickboxer'],
 'Clinch':['kickboxer','boxer'],
 'Wrestling':['wrestler'],
 'BJJ':['wrestler'],
 'Sambo/Grappling':['wrestler','karate'],
 'Counter Fighting':['boxer','karate'],
 'Hybrid/Counter':['hybrid']};
function loadoutForStyle(style){
 const cats=['universal'].concat(STYLE_LOADOUTS[style]||STYLE_LOADOUTS['Hybrid/Counter']);
 const nums=new Set();cats.forEach(c=>(LOADOUT_CATEGORIES[c]?.moves||[]).forEach(n=>nums.add(n)));
 return{style:style||'Hybrid/Counter',categories:cats,
  moves:MOVE_LOADOUT_25.filter(m=>nums.has(m.n))};}
/* Compact payload for the Action renderer: animation keys this
   fighter's loadout owns, so signature animations trigger by
   style tag and universal basics always play. */
function loadoutPayload(style){
 const lo=loadoutForStyle(style);
 return{style:lo.style,categories:lo.categories,
  anims:lo.moves.map(m=>m.anim),moveIds:lo.moves.map(m=>m.id)};}

const pickMove=(f,lane,fallback)=>{
 const list=(archMovesOf(f)[lane]||[]).concat(fallback||[]);
 return list.length?list[Math.floor(Math.random()*list.length)]:'';};
/* Position decides which submissions are even on the menu;
   archetype decides which ones this fighter actually hunts. */
function subNameFor(f,state,bottom){
 const byPos=bottom?archMovesOf(f).subBottom
  :state==='back'?['a rear naked choke, hooks in and squeezing','a rear naked choke, body triangle locked']
  :state==='mount'?['an arm triangle squeeze from full mount','an Ezekiel choke, forearm across the throat','a keylock — Americana pressure from full mount']
  :archMovesOf(f).sub;
 const list=(byPos||[]).concat(bottom?[]:archMovesOf(f).sub||[]);
 const raw=list[Math.floor(Math.random()*list.length)]||'a submission';
 return raw.replace(/^an? /,'');}
/* Approach strongly bends tendencies, stamina cost and risk. */
function approachMods(f,corner){
 const ap={...(f.approach||{}),...(corner||{})};
 const m={volume:1,stamina:1,risk:1,takedown:1,clinch:1,outside:1,counter:1,aggression:1};
 if(ap.pace==='Pressure'){m.volume=1.35;m.stamina=1.35;m.risk=1.2;m.aggression=1.5;m.counter=0.7;}
 if(ap.pace==='Patient'){m.volume=0.72;m.stamina=0.72;m.risk=0.8;m.aggression=0.65;m.counter=1.35;}
 if(ap.range==='Outside'){m.outside=1.5;m.clinch=0.55;m.takedown=0.75;}
 if(ap.range==='Clinch'){m.outside=0.6;m.clinch=1.8;m.takedown=1.15;m.aggression=1.15;}
 if(ap.grappling==='Avoid'){m.takedown=0.3;m.clinch*=0.7;}
 if(ap.grappling==='Wrestle-heavy'){m.takedown=2.1;m.clinch*=1.25;m.stamina*=1.15;}
 return m;
}
const weightFactor=f=>{const d=f.division||'';return d.includes('Heavyweight')?1.28:d.includes('Flyweight')?0.8:1;};
const blankCriteria=()=>({striking:0,grappling:0,damage:0,controlSec:0,activeControlSec:0,passiveControlSec:0,
 advances:0,groundStrikes:0,aggression:0,defense:0,kd:0,wobbles:0,
 takedowns:0,subThreats:0,sigAtt:0,sigLand:0,powerLand:0,tdAtt:0,subAtt:0,impact:0,dominanceSec:0,cageSec:0,planA:0});
const fmtControl=sec=>`${Math.floor(sec/60)}:${String(Math.round(sec%60)).padStart(2,'0')}`;
/* Control points (Plan A): ACTIVE control — damage, advancement and
   submission danger from top/clinch — is worth real points, roughly
   0.8 per minute capped at 4 minutes. PASSIVE holding is worth almost
   nothing (0.15/min, capped) so riding out a round cannot steal it,
   and control alone still cannot manufacture a 10-8 (that needs damage
   margin too). Legacy criteria without the split estimate active time
   from dominance so old rounds re-score sensibly. */
function controlSplit(c){
 if(c.activeControlSec!=null||c.passiveControlSec!=null)
  return{active:c.activeControlSec||0,passive:c.passiveControlSec||0};
 const active=Math.min(c.controlSec||0,(c.dominanceSec||0)*1.2);
 return{active,passive:Math.max(0,(c.controlSec||0)-active)};}
function controlPoints(c){const{active,passive}=controlSplit(c);
 return Math.min(active,240)/60*0.8+Math.min(passive,240)/60*0.15;}
/* Plan A points: impact (damage) + effective grappling + active-control
   points + dominance/duration. */
function planAPoints(c){
 return Math.round((c.impact+c.grappling+controlPoints(c)+Math.min(c.dominanceSec,300)/55)*10)/10;
}
const judgePoints=c=>planAPoints(c);
/* Three independent judges. Profiles differ only in legitimate emphasis:
   Judge 1 leans damage/impact, Judge 2 is balanced, Judge 3 leans
   effective grappling and dominance/duration. `noise` is small perception
   variance (sd ~0.3-0.4 Plan A points, also applied lightly to Plan
   B/C perception); `ten8` scales how readily that
   judge reaches for a 10-8. None of this can override the Plan A > B > C
   hierarchy or flip a clear round. */
const JUDGE_PROFILES=[
 {name:'Judge 1',impact:1.08,grappling:0.92,control:0.9,dominance:0.95,noise:1.15,ten8:0.94,lean:0},
 {name:'Judge 2',impact:1.0,grappling:1.0,control:1.0,dominance:1.0,noise:0.95,ten8:1.0,lean:1},
 {name:'Judge 3',impact:0.94,grappling:1.09,control:1.15,dominance:1.07,noise:1.15,ten8:1.06,lean:0}];
const judgeNoise=profile=>((Math.random()+Math.random()+Math.random())-1.5)/1.5*profile.noise;
const judgePlanA=(c,profile)=>c.impact*profile.impact+c.grappling*profile.grappling
 +controlPoints(c)*(profile.control??1)
 +Math.min(c.dominanceSec,300)/55*profile.dominance+judgeNoise(profile);
const VALID_ROUND_SCORES=new Set(['10-9','9-10','10-8','8-10','10-7','7-10']);
const isValidRoundScore=score=>Array.isArray(score)&&VALID_ROUND_SCORES.has(score.join('-'));
function scoreRoundForJudge(a,b,profile,dedA=0,dedB=0){
 const pa=judgePlanA(a,profile),pb=judgePlanA(b,profile);
 /* Slight perception variance on Plan B/C too, computed once per judge so
    the hierarchy test and the winner always use the same perceived values. */
 const aggA=a.aggression+judgeNoise(profile)*1.5,aggB=b.aggression+judgeNoise(profile)*1.5;
 const ctlA=(a.cageSec+a.controlSec)+judgeNoise(profile)*25,
       ctlB=(b.cageSec+b.controlSec)+judgeNoise(profile)*25;
 const margin=Math.abs(pa-pb);let winner,loserScore,basis;
 if(margin>=1.0){
  /* Plan A decides. 10-8/10-7 need impact + dominance + duration together;
     a knockdown alone, or control without damage, never qualifies. */
  winner=pa>pb?0:1;const W=winner===0?a:b,L=winner===0?b:a;
  const ratio=Math.max(pa,pb)>0?Math.max(0,Math.min(pa,pb))/Math.max(pa,pb):1;
  const damageMargin=W.damage-L.damage;
  const ten7=margin>=16*profile.ten8&&ratio<=0.40&&W.dominanceSec>=160&&damageMargin>=6.5;
  const ten8=!ten7&&margin>=8.5*profile.ten8&&ratio<=0.63&&W.dominanceSec>=75&&damageMargin>=3.0;
  loserScore=ten7?7:ten8?8:9;
  const ctlEdge=controlSplit(W).active-controlSplit(L).active;
  basis=ten7?'Plan A — overwhelming impact, dominance and duration (10-7)'
   :ten8?'Plan A — substantial impact, dominance and duration (10-8)'
   :ctlEdge>=45?'Plan A — effective grappling + active control (damage/advancement on top)'
   :'Plan A — effective striking/grappling (damage, dominance, duration)';
 }else if(Math.abs(aggA-aggB)>=2){
  winner=aggA>aggB?0:1;loserScore=9;
  basis='Plan B — effective aggressiveness (Plan A even)';
 }else if(Math.abs(ctlA-ctlB)>=45){
  winner=ctlA>ctlB?0:1;loserScore=9;
  basis='Plan C — fighting-area control (Plan A and B even)';
 }else{
  /* No 10-10 exists: the judge must still name a winner, on the closest
     legitimate edge in hierarchy order. */
  loserScore=9;
  const edges=[[pa-pb,'Plan A'],[aggA-aggB,'Plan B'],[ctlA-ctlB,'Plan C'],
   [a.damage-b.damage,'damage'],[a.sigLand-b.sigLand,'significant strikes'],
   [a.subThreats-b.subThreats,'submission danger'],[a.takedowns-b.takedowns,'takedowns']];
  const edge=edges.find(([v])=>v!==0);
  if(edge){winner=edge[0]>0?0:1;basis=`Forced 10-9 — closest ${edge[1]} edge (no even rounds)`;}
  else{winner=profile.lean;basis='Forced 10-9 — no measurable edge in any criterion (no even rounds)';}
 }
 const initial=winner===0?[10,loserScore]:[loserScore,10];
 /* Deductions are NOT a round score: documented separately, applied after
    the initial 10-9/10-8/10-7, identically on every judge's card. */
 const score=[initial[0]-dedA,initial[1]-dedB];
 return{judge:profile.name,initial,score,basis,
  points:[Math.round(pa*10)/10,Math.round(pb*10)/10]};
}
function scoreCriteria(a,b,dedA=0,dedB=0){
 const pa=planAPoints(a),pb=planAPoints(b);a.planA=pa;b.planA=pb;
 const cards=JUDGE_PROFILES.map(profile=>scoreRoundForJudge(a,b,profile,dedA,dedB));
 /* Consensus (median-margin card) kept for legacy displays only; the
    official result always comes from the three independent cards. */
 const consensus=[...cards].sort((x,y)=>(x.score[0]-x.score[1])-(y.score[0]-y.score[1]))[1].score;
 const basisCounts={};for(const c of cards){const k=c.basis.split(' — ')[0];basisCounts[k]=(basisCounts[k]||0)+1;}
 const basis=Object.entries(basisCounts).sort((x,y)=>y[1]-x[1])
  .map(([k,n])=>`${k} (${n} judge${n===1?'':'s'})`).join(' · ');
 return{judges:consensus,cards,points:[pa,pb],
  margin:Math.round(Math.abs(pa-pb)*10)/10,basis};
}
/* Build the three official scorecards from completed rounds only.
   Generic over round count, so 3- and 5-round cards validate identically. */
function buildScorecards(rounds){
 return JUDGE_PROFILES.map((profile,i)=>{
  const completed=(rounds||[]).filter(r=>r.completed!==false&&r.cards&&r.cards[i]);
  const cardRounds=completed.map(r=>r.cards[i].score);
  const total=cardRounds.reduce((t,sc)=>[t[0]+sc[0],t[1]+sc[1]],[0,0]);
  return{judge:profile.name,rounds:cardRounds,
   initialRounds:completed.map(r=>r.cards[i].initial),
   total,winner:total[0]===total[1]?'draw':total[0]>total[1]?'me':'opp'};
 });
}
function decisionFromCards(cards){
 const votes={me:0,opp:0,draw:0};for(const c of cards)votes[c.winner]++;
 let type,abbr,winner;
 if(votes.me===3||votes.opp===3){type='Unanimous Decision';abbr='UD';winner=votes.me===3?'me':'opp';}
 else if(votes.me===2&&votes.opp===1){type='Split Decision';abbr='SD';winner='me';}
 else if(votes.opp===2&&votes.me===1){type='Split Decision';abbr='SD';winner='opp';}
 else if(votes.me===2&&votes.draw===1){type='Majority Decision';abbr='MD';winner='me';}
 else if(votes.opp===2&&votes.draw===1){type='Majority Decision';abbr='MD';winner='opp';}
 else if(votes.draw===3){type='Unanimous Draw';abbr='Draw';winner='draw';}
 else if(votes.draw===2){type='Majority Draw';abbr='Draw';winner='draw';}
 else{type='Split Draw';abbr='Draw';winner='draw';}
 return{type,abbr,winner,votes};
}
/* Final validation gate: valid initial scores only, deductions applied
   exactly, totals are the sum of the rounds, announced decision matches
   the cards. Returns every violation found; empty means clean. */
function validateScorecards(rounds,cards,decision){
 const errors=[];
 if(!Array.isArray(cards)||cards.length!==3)errors.push('scorecards must contain exactly 3 judges');
 (rounds||[]).filter(r=>r.completed!==false).forEach(r=>{
  if(!r.cards||r.cards.length!==3){errors.push(`round ${r.round}: missing judge cards`);return;}
  r.cards.forEach((c,i)=>{
   if(!isValidRoundScore(c.initial))
    errors.push(`round ${r.round} ${c.judge||('judge '+(i+1))}: invalid initial score ${(c.initial||[]).join('-')}`);
   const ded=r.ded||[0,0];
   if(c.score[0]!==c.initial[0]-ded[0]||c.score[1]!==c.initial[1]-ded[1])
    errors.push(`round ${r.round} ${c.judge}: deduction not applied exactly`);
  });
 });
 (cards||[]).forEach(c=>{
  const sum=(c.rounds||[]).reduce((t,sc)=>[t[0]+sc[0],t[1]+sc[1]],[0,0]);
  if(sum[0]!==c.total[0]||sum[1]!==c.total[1])
   errors.push(`${c.judge}: total ${c.total.join('-')} != rounds sum ${sum.join('-')}`);
  const w=c.total[0]===c.total[1]?'draw':c.total[0]>c.total[1]?'me':'opp';
  if(w!==c.winner)errors.push(`${c.judge}: card winner does not match total`);
 });
 if(decision&&cards&&cards.length===3){
  const expected=decisionFromCards(cards);
  if(expected.type!==decision.type||expected.winner!==decision.winner)
   errors.push(`announced ${decision.type} does not match scorecards (${expected.type})`);
 }
 return errors;
}

/* ---------- Legacy 10-10 revision (Master Judging) ----------
   Bouts recorded before the Master Judging directive can carry a 10-10
   round, which no longer exists. The Control Room previews a re-score of
   every completed round from the bout's STORED criteria under the master
   engine (three independent judges, Plan A > B > C, only 10-9/10-8/10-7)
   and shows whether the result/record would change. Preview never mutates.
   Apply is Admin/Founder only, typed-confirm, backs up first, updates the
   bout (and its mirrored record), W-L-D, Elo and win streak, and posts a
   correction to the League Wire. Judge perception variance is seeded by
   bout id + round so preview and apply always agree. Purse bouts whose
   winner would flip are blocked: purse/Rep/Fans/gym-cut money must be
   settled manually, never silently rewritten. */
const boutHas1010=b=>(b.rounds||[]).some(x=>x.completed!==false&&
 ((x.judges&&x.judges[0]===10&&x.judges[1]===10)||
  (x.cards||[]).some(c=>c.initial&&c.initial[0]===10&&c.initial[1]===10)));
function withSeededRandom(seed,fn){
 let st=(seed>>>0)||1;const orig=Math.random;
 Math.random=()=>{st=(st*1664525+1013904223)>>>0;return st/4294967296;};
 try{return fn();}finally{Math.random=orig;}
}
const cloneJSON=o=>JSON.parse(JSON.stringify(o||null));
function rescoreBout1010(b){
 const rounds=cloneJSON(b.rounds||[]);
 for(const x of rounds){
  if(x.completed===false)continue;
  const ded=x.ded||[0,0];
  if(x.criteria&&x.criteria[0]&&x.criteria[1]){
   const scored=withSeededRandom((b.id||0)*1000+(x.round||0),
    ()=>scoreCriteria(cloneJSON(x.criteria[0]),cloneJSON(x.criteria[1]),ded[0],ded[1]));
   x.judges=scored.judges;x.cards=scored.cards;x.basis=scored.basis;
   x.judgePoints=scored.points;
  }else{
   /* No criteria stored (summary-era bout): keep valid legacy rounds,
      force a 10-10 to the closest stored edge. */
   let base=x.judges&&isValidRoundScore(x.judges)?x.judges:null;
   if(!base){
    const jp=x.judgePoints||[0,0];
    const sig=[x.criteria?.[0]?.sigLand||0,x.criteria?.[1]?.sigLand||0];
    const ctl=[x.criteria?.[0]?.controlSec||0,x.criteria?.[1]?.controlSec||0];
    const edge=jp[0]!==jp[1]?jp[0]-jp[1]:sig[0]!==sig[1]?sig[0]-sig[1]:ctl[0]-ctl[1];
    base=edge>=0?[10,9]:[9,10];
   }
   x.judges=[base[0]-ded[0],base[1]-ded[1]];
   x.cards=JUDGE_PROFILES.map(pr=>({judge:pr.name,initial:base,
    score:[base[0]-ded[0],base[1]-ded[1]],
    basis:'Legacy revision — closest stored edge (no criteria stored)',
    points:x.judgePoints||[0,0]}));
   x.basis='Legacy revision — closest stored edge (no criteria stored)';
  }
  x.lines=(x.lines||[]).map(l=>/End of round/.test(l)
   ?l.replace(/Judges lean [^.]+\./,
     `Judges lean ${x.judges[0]}-${x.judges[1]} (${x.basis}).`):l);
 }
 const scorecards=buildScorecards(rounds);
 const decision=b.finish?null:decisionFromCards(scorecards);
 const winner=b.finish?b.winner:decision.winner;
 const total=[...scorecards].sort((x,y)=>(x.total[0]-x.total[1])-(y.total[0]-y.total[1]))[1].total;
 const validationErrors=validateScorecards(rounds,scorecards,decision);
 return{rounds,scorecards,decision,total,winner,
  result:winner==='me'?'W':winner==='opp'?'L':'D',
  method:b.finish?(b.method||b.finish.method):decision.type,
  validation:{ok:validationErrors.length===0,errors:validationErrors}};
}
const eloForResult=(r,b)=>b&&typeof b.eloBefore==='number'
 ?eloDeltaFor(r,b.eloBefore,b.oppEloBefore,!!b.finish)
 :(r==='W'?24:r==='D'?0:-18);
function revisePreview1010(b){
 const r=rescoreBout1010(b);
 const f=db.fighters.find(x=>x.id===b.fighterId);
 const recAfter=f?{wins:f.wins+(r.result==='W'?1:0)-(b.result==='W'?1:0),
  losses:f.losses+(r.result==='L'?1:0)-(b.result==='L'?1:0),
  draws:f.draws+(r.result==='D'?1:0)-(b.result==='D'?1:0)}:null;
 return{bout:b,rescored:r,fighter:f,changed:r.result!==b.result,
  eloDelta:eloForResult(r.result,b)-eloForResult(b.result,b),recAfter,
  blocked:!!(b.purse>0&&r.result!==b.result)};
}
function reviseBouts1010(){
 const seen=new Set(),out=[];
 for(const b of db.bouts||[]){
  if(!boutHas1010(b))continue;
  const key=b.fightKey||('id'+b.id);
  if(seen.has(key))continue;seen.add(key);out.push(b);
 }
 return out;
}
function applyRevise1010(b,actor){
 if(!boutHas1010(b))return{error:'No 10-10 round on that bout — nothing changed.'};
 const preview=revisePreview1010(b);
 if(preview.blocked)return{error:'Winner would flip on a purse bout — purse/Rep/Fans/gym cut must be settled manually. Nothing changed.'};
 if(!preview.rescored.validation.ok)return{error:'Re-score failed validation: '+preview.rescored.validation.errors.join('; ')};
 db.backups=[...(db.backups||[]),{at:new Date().toISOString(),
  users:cloneJSON(db.users),fighters:cloneJSON(db.fighters),bouts:cloneJSON(db.bouts)}].slice(-5);
 const targets=[b];
 if(b.fightKey){const mir=(db.bouts||[]).find(x=>x!==b&&x.fightKey===b.fightKey);
  if(mir)targets.push(mir);}
 const summaries=[];
 for(const t of targets){
  const r=t===b?preview.rescored:mirroredResult(preview.rescored);
  const oldResult=t.result;
  t.revision={at:new Date().toISOString(),by:actor,rule:'Master Judging — no 10-10 rounds',
   original:{summary:t.summary,result:t.result,winner:t.winner,total:t.total,
    roundScores:(t.rounds||[]).map(x=>x.judges||null)}};
  t.rounds=r.rounds;t.total=r.total;t.scorecards=r.scorecards;
  t.decision=r.decision;t.winner=r.winner;t.result=r.result;t.method=r.method;
  const oppDisp=t.opponentName+(t.opponentId?'':' (walk-on)');
  t.summary=`${t.fighterName} ${r.result==='W'?'def.':r.result==='L'?'lost to':'drew'} ${oppDisp} · ${r.method} — scorecards ${scorecardsText(r)}${t.purse?' · purse '+money(t.purse):''} (revised under Master Judging — 10-10 round re-scored)`;
  t.events=(t.events||[]).map(e=>{
   if(e.kind!=='round'||!/End of round/.test(e.text||''))return e;
   const x=(r.rounds||[]).find(y=>y.round===e.round);
   return x&&x.judges?{...e,text:e.text.replace(/Judges lean [^.]+\./,
    `Judges lean ${x.judges[0]}-${x.judges[1]} (${x.basis}).`)}:e;});
  const f=db.fighters.find(x=>x.id===t.fighterId);
  if(f&&oldResult!==r.result){
   if(oldResult==='W')f.wins--;else if(oldResult==='L')f.losses--;else f.draws--;
   if(r.result==='W')f.wins++;else if(r.result==='L')f.losses++;else f.draws++;
   f.elo=(f.elo||1000)+(eloForResult(r.result,t)-eloForResult(oldResult,t));
   t.eloDelta=eloForResult(r.result,t);t.eloAfter=(t.eloBefore??f.elo)+t.eloDelta;
  }
  if(f){let streak=0;
   for(const x of[...(db.bouts||[])].filter(y=>y.fighterId===f.id)
     .sort((y,z)=>String(z.at||'').localeCompare(String(y.at||''))||z.id-y.id)){
    if(x.result==='W')streak++;else break;}
   f.winStreak=streak;}
  summaries.push(t.summary);
 }
 migrateRecords();
 wire(`🧑‍⚖️ SCORECARD REVISION — ${b.fighterName} vs ${b.opponentName} re-scored under Master Judging (no 10-10 rounds): ${preview.rescored.decision?preview.rescored.decision.type:b.method}, scorecards ${scorecardsText(preview.rescored)}. ${preview.changed?'Result changed: '+b.revision.original.result+' → '+preview.rescored.result+' for '+b.fighterName+'. Records and Elo corrected.':'Result unchanged — record stands.'}`);
 audit(actor,'revised 10-10 bout '+b.id+' '+b.fighterName+' vs '+b.opponentName+' '+b.revision.original.result+'->'+preview.rescored.result);
 return{ok:true,preview,summaries};
}
function revise1010CardHtml(){
 const list=reviseBouts1010();
 if(!list.length)return '<div class="card"><h3>🧑‍⚖️ 10-10 scorecard revision</h3><p class="muted">✅ No recorded bout carries a 10-10 round. Every card is Master Judging legal.</p></div>';
 return `<div class="card gold"><h3>🧑‍⚖️ 10-10 scorecard revision (${list.length})</h3>
 <p class="muted">Legacy bouts with a prohibited 10-10 round, re-scored from stored criteria under Master Judging (3 judges, Plan A &gt; B &gt; C). Preview only — nothing changes until you type REVISE and apply. Backup is taken first; W-L-D, Elo and streak are corrected and a wire correction posts.</p>
 ${list.map(b=>{const pv=revisePreview1010(b);const r=pv.rescored;
  return `<div class="slotrow" style="align-items:flex-start;gap:10px"><span><b>${esc(b.fighterName)} vs ${esc(b.opponentName)}</b> <span class="muted">bout ${b.id} · ${esc(b.kind||'')}</span><br>
  <span class="muted">Was:</span> ${esc(b.summary||'')}<br>
  <span class="muted">Re-scored:</span> <b>${esc(r.method)}</b> · scorecards <b>${esc(scorecardsText(r))}</b> · rounds ${r.rounds.filter(x=>x.completed!==false).map(x=>x.judges.join('-')).join(', ')}<br>
  ${pv.changed?`<b>⚠️ Record CHANGES:</b> ${esc(b.fighterName)} ${b.result} → ${r.result}${pv.fighter&&pv.recAfter?` · record ${pv.fighter.wins}-${pv.fighter.losses}-${pv.fighter.draws} → ${pv.recAfter.wins}-${pv.recAfter.losses}-${pv.recAfter.draws} · Elo ${pv.eloDelta>=0?'+':''}${pv.eloDelta}`:''}`:'<b>Result unchanged</b> — record stands, only the card is corrected.'}
  ${pv.blocked?'<br><b>⛔ Blocked:</b> purse bout with a flipped winner — settle purse/Rep/Fans manually first.':''}</span>
  ${pv.blocked?'':`<form method="post" action="/admin/revise-1010" class="form" style="min-width:150px"><input type="hidden" name="id" value="${b.id}"><label>Confirm<input name="confirm" placeholder="REVISE"></label><button class="btn small red">Apply revision</button></form>`}
  </div>`;}).join('')}</div>`;
}
const scorecardsText=r=>{
 if(r&&Array.isArray(r.scorecards)&&r.scorecards.length===3
   &&r.scorecards.some(c=>(c.rounds||[]).length))
  return r.scorecards.map(c=>c.total.join('-')).join(', ');
 return r&&r.total?r.total.join('-'):'';
};
const decisionText=r=>r&&r.decision?r.decision.type:'Decision';
const swapPair=a=>Array.isArray(a)?[a[1],a[0]]:a;
const swapScorecards=cards=>Array.isArray(cards)?cards.map(c=>({...c,
 rounds:(c.rounds||[]).map(swapPair),initialRounds:(c.initialRounds||[]).map(swapPair),
 total:swapPair(c.total),winner:c.winner==='me'?'opp':c.winner==='opp'?'me':'draw'})):cards;
const swapDecision=d=>d?{...d,winner:d.winner==='me'?'opp':d.winner==='opp'?'me':'draw',
 votes:{me:d.votes?.opp||0,opp:d.votes?.me||0,draw:d.votes?.draw||0}}:d;
const swapRoundCards=cards=>Array.isArray(cards)?cards.map(c=>({...c,
 initial:swapPair(c.initial),score:swapPair(c.score),points:swapPair(c.points)})):cards;
const swapDeductions=ded=>Array.isArray(ded)?ded.map(d=>({...d,fighter:1-d.fighter})):ded;
function simBout(me,opp,opts={}){
 const F=[me,opp];F.forEach(f=>refreshEnergy(f));
 /* No catchweight: same-division frames only, natural size/reach
    edges stand as built. */
 const wf=F.map(f=>weightFactor(f));
 const rt=F.map(f=>({stamina:Math.max(35,Math.min(100,f.energy??100)),head:0,body:0,leg:0,hurt:0,corner:{}}));
 const rounds=[],events=[];let pokes=[0,0],finish=null,curCrit=null;
 const totals=[blankCriteria(),blankCriteria()];
 /* Broadcast HUD snapshot on every exchange: health (from accumulated
    head/body/leg damage), stamina, knockdown count and live counters,
    so the replay paints bars/lights/counters without guessing. */
 const ev=(round,clock,state,side,text,kind='action')=>{
  const hud=rt.map((x,idx)=>{const c=curCrit?curCrit[idx]:null,t=totals[idx];
   const sum=k=>(t[k]||0)+(c?(c[k]||0):0);
   return{health:Math.max(0,Math.min(100,Math.round(100-(x.head*0.55+x.body*0.35+x.leg*0.25)))),
    stamina:Math.round(x.stamina),kd:sum('kd'),sigLand:sum('sigLand'),sigAtt:sum('sigAtt'),
    tdLand:sum('takedowns'),tdAtt:sum('tdAtt'),subAtt:sum('subAtt'),
    controlSec:Math.round(sum('controlSec')),activeControlSec:Math.round(sum('activeControlSec'))};});
  const e={round,clock:Math.round(clock),clockFmt:clockFmt(clock),state,side,text,kind,hud};
  events.push(e);return e;};
 for(let round=1;round<=3&&!finish;round++){
  const crit=[blankCriteria(),blankCriteria()];curCrit=crit;let ded=[0,0];const dedEvents=[];
  const lines=[];let state='distance',topSide=null,clock=0;
  const say=(side,text,kind)=>{const e=ev(round,clock,state,side,text,kind);
   lines.push(`R${round} ${e.clockFmt} — ${text}`);};
  say(null,`Round ${round}. ${F[0].name} vs ${F[1].name}, they meet in the center.`,'round');
  const mods=[approachMods(F[0],rt[0].corner),approachMods(F[1],rt[1].corner)];
  const fatigue=i=>clampN((100-rt[i].stamina)/100,0,1);
  const eff=(i,name)=>A(F[i],name)*(1-0.32*fatigue(i))-(name.includes('Resilience')?0:rt[i].head*0.06);
  function spend(i,amt){rt[i].stamina=clampN(rt[i].stamina-amt*mods[i].stamina*(1.25-(A(F[i],'Endurance')+A(F[i],'Energy Efficiency'))/160),4,100);}
  function hurtCheck(att,def,powerKind){
   // Rare knockdown: only on a clean power shot, scaled by division weight,
   // power vs chin, accumulated head damage and fatigue.
   const power=Math.max(A(F[att],'Punch Power'),A(F[att],'Kick Power'));
   const chin=A(F[def],'Head Resilience');
   let p=0.034*wf[att]*Math.exp((power-chin)/20)
     *(1+rt[def].head/110)*(1+0.7*fatigue(def))*(powerKind==='counter'?1.35:1);
   if(Math.random()<p){
    crit[att].kd++;crit[att].damage+=4.2;crit[att].impact+=4.2;rt[def].head+=16;rt[def].hurt=2;
    say(att,`💥 ${F[att].name} drops ${F[def].name} — knockdown! ${F[def].name} scrambles back up, legs unsteady.`,'knockdown');
    state='pocket';
    const koP=clampN(0.085+rt[def].head/260+(power-chin)/220,0.04,0.42);
    if(Math.random()<koP){finish={winner:att===0?'me':'opp',method:'KO',round,clock:Math.round(clock),
      text:`${F[att].name} follows up and the referee waves it off — KO!`};
     say(att,finish.text,'finish');}
    return true;
   }
   if(Math.random()<0.05*wf[att]*Math.exp((power-chin)/24)){
    crit[att].wobbles++;crit[att].damage+=2.1;crit[att].impact+=2.1;rt[def].head+=7;rt[def].hurt=Math.max(rt[def].hurt,1);
    say(att,`${F[att].name} wobbles ${F[def].name} with a clean power shot!`,'wobble');return true;
   }
   return false;
  }
  function strikeExchange(att,def,opts2={}){
   const arch=archOf(F[att]);
   const kickBias=arch.kick/(arch.strike+arch.kick);
   const isKick=Math.random()<kickBias*(opts2.clinch?0.25:1);
   const volume=Math.max(1,Math.round((1+Math.random()*3.2)*mods[att].volume*(opts2.clinch?0.7:1)));
   const tech=isKick?eff(att,'Kick Technique'):eff(att,'Punch Technique');
   const combo=eff(att,'Combinations');
   const defSkill=(eff(def,'Blocking')+eff(def,'Head Movement')+eff(def,'Footwork'))/3;
   const reachEdge=((F[att].reach||70)-(F[def].reach||70))*0.35;
   const rangeEdge=opts2.clinch?0:reachEdge*(mods[att].outside>1?1.4:1);
   let landed=0,powerLanded=0;
   for(let s=0;s<volume;s++){
    crit[att].sigAtt++;
    const pLand=clampN(logistic((tech+combo*0.4-defSkill*1.15+rangeEdge-6)/13)*(rt[def].hurt?1.25:1),0.08,0.82);
    if(Math.random()<pLand){
     landed++;crit[att].sigLand++;
     const powerShot=Math.random()<clampN(0.16+ (Math.max(A(F[att],'Punch Power'),A(F[att],'Kick Power'))-40)/160,0.08,0.4);
     if(powerShot){powerLanded++;crit[att].powerLand++;}
     const target=Math.random();
     const dmg=(powerShot?1.55:0.62)*(0.75+Math.max(A(F[att],'Punch Power'),A(F[att],'Kick Power'))/110);
     crit[att].impact+=dmg;crit[att].damage+=dmg*0.8;
     if(target<0.62)rt[def].head+=dmg*2.1;else if(target<0.84)rt[def].body+=dmg*2.4;else rt[def].leg+=dmg*2.2;
     if(powerShot&&hurtCheck(att,def,opts2.counter?'counter':'power'))return{landed,powerLanded,interrupted:true};
    }else crit[def].defense+=0.35;
   }
   crit[att].striking+=landed*0.55+powerLanded*0.9;
   crit[att].aggression+=mods[att].aggression*(landed?1:0.45);
   spend(att,0.55*volume+(isKick?0.35:0));
   if(landed>=2||powerLanded>=1){
    /* V6 fight calling: name the actual sequence, not just
       "combination" — the replay animates and captions it. */
    /* Archetype move dictionary: the sequence called is the
       sequence THIS style throws (Muay Thai knees, Kickboxing
       switch kicks, Counter Fighting check hooks...). Generic
       V6 sequences stay in the pool as the shared vocabulary. */
    const lane=opts2.clinch?'clinch':isKick?'kick':'strike';
    const generic=opts2.clinch
      ?['dirty boxing — short uppercut, elbow over the top','Thai clinch knees to the body','collar-tie knee, then an elbow on the break']
      :isKick?['chopping calf kicks','a thudding body kick','switch kick to the body','jab, cross, leg kick','teep up the middle, then a body kick','question-mark kick over the guard']
      :powerLanded?['a clean power combination — cross, hook, uppercut','jab, cross, hook to the body','overhand right behind the jab','superman punch off the feint','jab to the body, cross over the top']
      :['a crisp combination — jab, cross, hook','double jab, cross down the middle','jab, cross, leg kick','lead hook, cross, body kick','jab, uppercut, hook','a lead jab, then out at an angle','a rear cross down the pipe'];
    const what=pickMove(F[att],lane,generic);
    say(att,`${F[att].name} lands ${what} (${landed}/${volume} significant).`,powerLanded?'power':'strike');
   }else if(Math.random()<0.3){
    say(def,`${F[def].name} ${pickMove(F[def],'defense',['slips and blocks','rolls under and pivots out','pulls back, shots whistle past','checks the kick and answers with position','parries and circles off the fence'])} — ${F[att].name}'s shots find air.`,'defense');
   }
   // Counter window for counter archetypes / patient approach
   if(!finish&&landed===0&&Math.random()<0.34*archOf(F[def]).counter*mods[def].counter){
    say(def,`${F[def].name} ${pickMove(F[def],'counter',['counters over the top — check hook, cross behind it'])}!`,'counter');
    strikeExchangeCounter(def,att);
   }
   return{landed,powerLanded};
  }
  function strikeExchangeCounter(att,def){
   crit[att].sigAtt++;
   const pLand=clampN(logistic((eff(att,'Counter Timing')+eff(att,'Punch Technique')*0.5-eff(def,'Head Movement'))/12),0.15,0.8);
   if(Math.random()<pLand){
    crit[att].sigLand++;crit[att].powerLand++;crit[att].striking+=1.4;
    crit[att].impact+=1.9;crit[att].damage+=1.5;rt[def].head+=4.5;crit[att].aggression+=0.6;
    hurtCheck(att,def,'counter');
   }
   spend(att,0.5);
  }
  function takedown(att,def,fromClinch){
   crit[att].tdAtt++;crit[att].aggression+=1.1*mods[att].aggression;
   const chain=archOf(F[att]).takedown>1.4;
   let p=clampN(logistic((eff(att,'Takedowns')*1.15+(fromClinch?eff(att,'Clinch Control')*0.4:0)
     -eff(def,'Takedown Defense')*1.2-((F[def].weight||155)-(F[att].weight||155))*0.05-4)/12),0.06,0.86);
   spend(att,2.1);spend(def,1.1);
   if(Math.random()<p){
    crit[att].takedowns++;crit[att].grappling+=2.0;crit[att].impact+=0.5;
    topSide=att;state=Math.random()<0.3?'guard':'top';
    const tdName=pickMove(F[att],fromClinch?'clinchTd':'takedown',
      fromClinch?['outside trip from the clinch','body-lock trip','inside trip off the collar tie']
      :['double leg through the hips','single leg, runs the pipe','ankle pick off the jab','blast double against the fence'])
      .replace(/^an? /,'');
    say(att,`${F[att].name} hits the ${tdName} — ${state==='guard'?'into guard':'settles on top'}.`,'takedown');
    return true;
   }
   crit[def].defense+=1.2;crit[def].grappling+=0.7;
   say(def,`${F[def].name} sprawls heavy, crossface in — stuffs the ${chain?'first shot, chain wrestling coming':'takedown'}.`,'defense');
   if(chain&&Math.random()<0.45&&clock<285){
    clock+=6;say(att,`${F[att].name} re-shoots immediately, driving through the hips!`,'takedown');
    if(Math.random()<p*0.85){crit[att].takedowns++;crit[att].grappling+=2.0;topSide=att;state='top';
     say(att,`Second effort pays — ${F[att].name} puts ${F[def].name} on their back.`,'takedown');return true;}
   }
   state=Math.random()<0.4?'cage':'distance';
   return false;
  }
  function groundPhase(){
   const att=topSide,def=1-att;if(att===null){state='distance';return;}
   const dur=10+Math.random()*22;clock+=dur;
   crit[att].controlSec+=dur;
   const active=Math.random()<clampN(0.45+archOf(F[att]).topStrike*0.22+archOf(F[att]).sub*0.1,0.3,0.92);
   spend(att,dur*0.045);spend(def,dur*0.07);
   const action=pickW([
    ['advance',0.9+archOf(F[att]).sub*0.25],['groundStrike',archOf(F[att]).topStrike],
    ['sub',archOf(F[att]).sub*0.55],['hold',active?0.35:1.1]]);
   /* Active vs passive control: working (advance/strikes/sub) scores,
      holding barely does. Mount/back time weighs heaviest, guard least. */
   const posMult=state==='mount'||state==='back'?1.3:state==='guard'?0.8:1;
   if(action==='hold'){crit[att].passiveControlSec+=dur;crit[att].dominanceSec+=dur*0.1;}
   else{crit[att].activeControlSec+=dur*posMult;crit[att].dominanceSec+=dur*0.5*posMult;}
   if(action==='advance'){
    const p=clampN(logistic((eff(att,'Top Control')-eff(def,'Ground Escapes'))/11),0.12,0.85);
    if(Math.random()<p){state=state==='guard'?'top':(Math.random()<0.55?'mount':'back');
     crit[att].advances++;crit[att].grappling+=1.25;crit[att].dominanceSec+=5;
     say(att,`${F[att].name} advances to ${state==='back'?'back mount — hooks in, body triangle hunting':state==='mount'?'full mount':'side control, guard passed'} — heavy pressure, ground control scoring.`,'advance');}
    else say(def,`${F[def].name} frames and keeps ${F[att].name} from advancing.`,'defense');
   }else if(action==='groundStrike'){
    const shots=2+Math.floor(Math.random()*4);let landed=0;
    for(let s=0;s<shots;s++){crit[att].sigAtt++;
     if(Math.random()<clampN(logistic((eff(att,'Top Control')+eff(att,'Punch Power')*0.4-eff(def,'Blocking'))/13),0.15,0.8)){
      landed++;crit[att].sigLand++;const dmg=state==='mount'||state==='back'?1.25:0.8;
      crit[att].impact+=dmg;crit[att].damage+=dmg*0.85;rt[def].head+=dmg*2.3;}}
    crit[att].striking+=landed*0.5;crit[att].aggression+=0.9;crit[att].groundStrikes+=landed;
    if(landed)crit[att].dominanceSec+=landed;
    if(landed)say(att,`${F[att].name} postures up — ${pickMove(F[att],'ground',['ground and pound — hammerfists from top control','short elbows from full mount'])}, ${landed} heavy ground strikes land.`,'power');
    if(rt[def].head>95&&Math.random()<0.16){finish={winner:att===0?'me':'opp',method:'TKO',round,clock:Math.round(clock),
     text:`Unanswered ground strikes — referee stops it. TKO for ${F[att].name}!`};say(att,finish.text,'finish');}
   }else if(action==='sub'){
    crit[att].subAtt++;crit[att].aggression+=0.8;
    const threat=clampN(logistic((eff(att,'Submissions')*1.2-eff(def,'Submission Defense')*1.15+(state==='back'?9:state==='mount'?5:0)-7)/10),0.03,0.7);
    if(Math.random()<threat*0.30){crit[att].subThreats++;crit[att].grappling+=4.2;crit[att].damage+=2.4;crit[att].impact+=2.2;
     const subName=subNameFor(F[att],state,false);
     finish={winner:att===0?'me':'opp',method:'Submission',round,clock:Math.round(clock),
      text:`${F[att].name} locks in the ${subName} — ${F[def].name} taps out! Submission!`};say(att,finish.text,'finish');}
    else if(Math.random()<threat){crit[att].subThreats++;crit[att].grappling+=2.6;crit[att].damage+=1.3;crit[att].impact+=1.2;
     say(att,`Deep submission threat — ${subNameFor(F[att],state,false)} from ${F[att].name}, ${F[def].name} barely survives!`,'sub');state='scramble';}
    else say(def,`${F[def].name} defends the submission and improves position.`,'defense');
   }else{
    crit[att].grappling+=0.35;
    say(att,`${F[att].name} rides on top, controlling wrists — crowd wants action.`,'control');
   }
   if(finish)return;
   if(!finish&&archOf(F[def]).sub>=1.5&&Math.random()<0.20){
    crit[def].subAtt++;
    const bt=clampN(logistic((eff(def,'Submissions')*1.15-eff(att,'Submission Defense')*1.1-6)/10),0.03,0.65);
    if(Math.random()<bt*0.18){crit[def].subThreats++;crit[def].grappling+=4;crit[def].damage+=2.2;crit[def].impact+=2;
     finish={winner:def===0?'me':'opp',method:'Submission',round,clock:Math.round(clock),
      text:`${F[def].name} catches the ${subNameFor(F[def],state,true)} from the bottom — tap out! Submission!`};say(def,finish.text,'finish');return;}
    if(Math.random()<bt){crit[def].subThreats++;crit[def].grappling+=2.4;crit[def].impact+=1.1;crit[def].activeControlSec+=10;
     say(def,`Submission threat from the bottom — ${F[def].name} nearly finishes the ${subNameFor(F[def],state,true)}!`,'sub');state='scramble';topSide=null;return;}
    say(att,`${F[att].name} stays heavy and shuts down the guard game.`,'control');
   }
   // Bottom escape / standup / scramble
   const escP=clampN(logistic((eff(def,'Ground Escapes')+eff(def,'Explosiveness')*0.35-eff(att,'Top Control')*1.1+(state==='guard'?5:state==='mount'||state==='back'?-7:0))/11),0.05,0.75);
   if(Math.random()<escP){
    crit[def].grappling+=1.1;crit[def].defense+=0.8;spend(def,1.6); /* escape claws back some, never all, of the takedown */
    if(Math.random()<0.3){state='scramble';say(def,`Scramble! ${F[def].name} ${pickMove(F[def],'escape',['explodes out and they reset in space'])}.`,'escape');state='distance';topSide=null;}
    else{say(def,`${F[def].name} ${pickMove(F[def],'escape',['works back to their feet'])}.`,'escape');state='clinch';topSide=null;}
   }
  }
  function clinchPhase(){
   const att=Math.random()<0.5?0:1,def=1-att;
   const dur=8+Math.random()*18;clock+=dur;
   const controlEdge=eff(att,'Clinch Control')-eff(def,'Clinch Control');
   const controller=controlEdge+ (Math.random()*16-8)>0?att:def;
   crit[controller].controlSec+=dur*0.8;crit[controller].cageSec+=dur*0.7;
   crit[controller].passiveControlSec+=dur*0.8; /* reclassified active below if offense lands */
   crit[controller].aggression+=0.8*mods[controller].aggression;
   spend(att,dur*0.05);spend(def,dur*0.055);
   const action=pickW([['knees',archOf(F[controller]).clinch],['trip',archOf(F[controller]).takedown*mods[controller].takedown*0.6],
    ['break',0.9],['dirtyBox',0.8]]);
   if(action==='knees'||action==='dirtyBox'){
    state='clinch';
    const before=crit[controller].sigLand;
    strikeExchange(controller,1-controller,{clinch:true});
    if(crit[controller].sigLand>before){crit[controller].dominanceSec+=dur*0.42;
     crit[controller].passiveControlSec-=dur*0.8;crit[controller].activeControlSec+=dur*0.8;}
    if(!finish&&Math.random()<0.5){state='cage';say(controller,`${F[controller].name} pins ${F[1-controller].name} to the fence, grinding.`,'control');}
   }else if(action==='trip'){takedown(controller,1-controller,true);}
   else{state='distance';say(null,'They separate from the clinch and reset at range.','reset');}
  }
  while(clock<300&&!finish){
   clock+=5+Math.random()*8;
   if(clock>=300)break;
   if(rt[0].hurt>0)rt[0].hurt--;if(rt[1].hurt>0)rt[1].hurt--;
   // Eye poke, rare, hands-on exchanges only
   if(['distance','pocket'].includes(state)&&Math.random()<0.0009){
    const att=Math.random()<0.5?0:1;pokes[att]++;
    if(pokes[att]===1)say(att,`⚠️ Eye poke by ${F[att].name} — referee warning, recovery time.`,'foul');
    else{ded[att]++;dedEvents.push({fighter:att,points:1,reason:'Repeated eye poke'});
     say(att,`👁️ Eye poke #${pokes[att]} by ${F[att].name} — referee deducts 1 point, applied to every judge's card after the round score.`,'foul');}
    clock+=12;continue;
   }
   if(['top','guard','mount','back'].includes(state)){groundPhase();continue;}
   if(state==='clinch'||state==='cage'){clinchPhase();continue;}
   // Standing: choose initiator by pressure/volume/archetype
   const initW=i=>archOf(F[i]).pressure*mods[i].volume*(0.55+eff(i,'Footwork')/90)*(rt[i].hurt?0.55:1);
   const att=Math.random()<initW(0)/(initW(0)+initW(1))?0:1,def=1-att;
   const arch=archOf(F[att]);
   const action=pickW([
    ['strike',arch.strike*mods[att].volume*(state==='pocket'?1.25:1)],
    ['kick',arch.kick*mods[att].outside],
    ['clinch',arch.clinch*mods[att].clinch*0.62],
    ['takedown',arch.takedown*mods[att].takedown*0.52],
    ['pressure',0.55*mods[att].aggression]]);
   if(action==='strike'||action==='kick'){
    state=Math.random()<0.45?'pocket':'distance';
    strikeExchange(att,def,{});
    if(!finish&&Math.random()<0.22)state='pocket';
   }else if(action==='clinch'){
    state='clinch';crit[att].aggression+=0.7;
    say(att,`${F[att].name} closes distance and ties up — ${archMovesOf(F[att]).identity.split(' — ')[0].toLowerCase()} clinch work coming.`,'clinch');
   }else if(action==='takedown'){
    say(att,`${F[att].name} shoots for the takedown!`,'takedown');
    takedown(att,def,false);
   }else{
    state='cage';crit[att].cageSec+=9;crit[att].aggression+=1.1*mods[att].aggression;
    crit[att].dominanceSec+=3;
    say(att,`${F[att].name} ${pickMove(F[att],'pressure',['walks '+F[def].name+' down, cutting off the cage'])}.`,'pressure');
    if(Math.random()<0.55)strikeExchange(att,def,{});
   }
   // Doctor / corner stoppage: rare, only with severe accumulated damage
   for(const i of[0,1])if(!finish&&rt[i].head+rt[i].body>150&&Math.random()<0.05){
    finish={winner:i===0?'opp':'me',method:'TKO (doctor stoppage)',round,clock:Math.round(clock),
     text:`Doctor waves it off — too much damage for ${F[i].name}.`};say(1-i,finish.text,'finish');}
  }
  /* Only COMPLETED rounds are scored. A round ended by a finish stays in
     the replay record unscored; the cards carry completed rounds only. */
  const completed=!finish;
  const scored=scoreCriteria(crit[0],crit[1],ded[0],ded[1]);
  for(const i of[0,1])for(const k of Object.keys(totals[i]))totals[i][k]+=(crit[i][k]||0);
  curCrit=null; /* totals now carry the round; HUD must not double-count */
  const momentum=clampN(50+(scored.points[0]-scored.points[1])*2.2,4,96);
  rounds.push({round,completed,judges:completed?scored.judges:null,
   cards:completed?scored.cards:null,kd:[crit[0].kd,crit[1].kd],ded,
   deductions:dedEvents.map(d=>({round,...d})),lines,criteria:crit,
   judgePoints:scored.points,basis:scored.basis,momentum:Math.round(momentum),
   stats:crit.map(c=>({sigAtt:c.sigAtt,sigLand:c.sigLand,tdAtt:c.tdAtt,tdLand:c.takedowns,
    controlSec:Math.round(c.controlSec),activeControlSec:Math.round(c.activeControlSec),
    passiveControlSec:Math.round(c.passiveControlSec),advances:c.advances,
    groundStrikes:c.groundStrikes,subAtt:c.subAtt,kd:c.kd}))});
  say(null,finish?`Finish in round ${round} at ${clockFmt(finish.clock)}.`:
   `End of round ${round}. Judges' cards stay sealed — scorecards reveal at the final bell.`,'round');
  if(!finish&&round<3){
   const gassed=[0,1].filter(i=>rt[i].stamina<38);
   if(gassed.length)ev(round,300,'corner',gassed[0],
    `Cutman and corner work fast — ${gassed.map(i=>F[i].name).join(' and ')} breathing heavy, cardio becoming the story.`,'corner');
   // Corner adjustments: trailing fighter's corner changes the plan
   for(const i of[0,1]){
    rt[i].stamina=clampN(rt[i].stamina+16+(A(F[i],'Recovery')-35)*0.18,5,100);
    const losing=scored.points[i]<scored.points[1-i]-2;
    if(losing){
     if(crit[i].controlSec<crit[1-i].controlSec-45&&archOf(F[i]).takedown>=0.85){
      rt[i].corner={grappling:'Wrestle-heavy'};
      ev(round,300,'corner',i,`Corner: ${F[i].name} told to wrestle — takedowns and top time next round.`,'corner');
      lines.push(`Corner adjustment: ${F[i].name} goes wrestle-heavy.`);}
     else if(crit[i].sigLand<crit[1-i].sigLand-6){
      rt[i].corner={pace:'Pressure'};
      ev(round,300,'corner',i,`Corner: ${F[i].name} told to press — volume and cage pressure next round.`,'corner');
      lines.push(`Corner adjustment: ${F[i].name} presses the pace.`);}
     else if(rt[i].head>45){
      rt[i].corner={pace:'Patient',range:'Outside'};
      ev(round,300,'corner',i,`Corner: ${F[i].name} told to stay long and pick shots — damage management.`,'corner');
      lines.push(`Corner adjustment: ${F[i].name} stays outside, patient.`);}
    }
   }
  }
 }
 const scorecards=buildScorecards(rounds);
 const decision=finish?null:decisionFromCards(scorecards);
 /* Final validation gate before anything is announced: if a card ever
    failed, the decision is re-derived from the cards themselves so the
    announced result can never contradict the scorecards. */
 let validationErrors=validateScorecards(rounds,scorecards,decision);
 if(validationErrors.length){
  console.error('UVC judging validation failed:',validationErrors.join('; '));
  if(decision)Object.assign(decision,decisionFromCards(scorecards));
  validationErrors=validateScorecards(rounds,scorecards,decision);
 }
 const winner=finish?finish.winner:decision.winner;
 /* Legacy single total = median judge's card, for close-fight bonuses and
    old displays. The official result is the three cards above. */
 const total=[...scorecards].sort((x,y)=>(x.total[0]-x.total[1])-(y.total[0]-y.total[1]))[1].total;
 return{rounds,total,scorecards,decision,winner,pokes,finish,events,
  deductions:rounds.flatMap(r=>r.deductions||[]),
  validation:{ok:validationErrors.length===0,errors:validationErrors},
  endStamina:rt.map(x=>Math.round(x.stamina)),
  damage:rt.map(x=>({head:Math.round(x.head),body:Math.round(x.body),leg:Math.round(x.leg)})),
  stats:totals.map(c=>({sigAtt:c.sigAtt,sigLand:c.sigLand,tdAtt:c.tdAtt,tdLand:c.takedowns,
   controlSec:Math.round(c.controlSec),activeControlSec:Math.round(c.activeControlSec),
   passiveControlSec:Math.round(c.passiveControlSec),advances:c.advances,
   groundStrikes:c.groundStrikes,subAtt:c.subAtt,kd:c.kd})),
  method:finish?finish.method:decision.type};
}
/* Fight-result announcements: every completed bout posts to the League
   Wire AND queues a discordEvents fight_result for the bot, which posts
   to #announcements-league-wire plus #regional-results / #pro-results.
   Call once per ACTUAL bout, after both fighters' records are updated
   (invitational records each fighter separately, then announces once).
   Regional walk-ons are level 'regional'; invitational, Saturday/pro
   and gym draft bouts are level 'pro'. */
function announceFightResult(f,opp,r,kind,opts={}){
 const recordClass=boutRecordClass(kind,opts);
 const level=recordClass==='amateur'?'regional':'pro';
 const baseLabel=recordClass==='amateur'&&(kind==='saturday'||kind==='wednesday')?'Regional Undercard (Amateur)':({regional:'Regional (Amateur)',invitational:'Invitational',bracket:'Christmas Card',saturday:'Saturday Beef',wednesday:'Wednesday Grind',callout:'Midweek Smoke',pro:'Pro','gym-draft':'Gym Draft'}[kind]||'Pro');
 const label=opts.proRegional?baseLabel+' — Lonely Pro vs Regional (no catchweight)':baseLabel;
 const rec=x=>x&&typeof x.wins==='number'?((opts.proRegional?!x.pro:recordClass==='amateur')?regionalRecordOf(x)+' Regional':proRecordOf(x)+' Pro')
  :(x&&isWalkonName(x.name)?'Regional '+walkonRecordText(x.name)+' walk-on':'walk-on');
 const method=r.finish?`${r.finish.method} · Round ${r.finish.round} · ${clockFmt(r.finish.clock)}`
  :`${decisionText(r)} · ${r.rounds.filter(x=>x.completed!==false).length} rounds`;
 const dedTxt=(r.deductions||[]).length?` · Deductions: ${r.deductions.map(d=>`${d.fighter===0?f.name:opp.name} -${d.points} R${d.round} (${d.reason})`).join('; ')}`:'';
 const cards=`Scorecards ${f.name} vs ${opp.name}: ${scorecardsText(r)}${dedTxt}`;
 const division=f.division&&opp.division&&f.division!==opp.division?`${f.division} vs ${opp.division}`:(f.division||opp.division||'Open weight');
 const winner=r.winner==='me'?f:r.winner==='opp'?opp:null;
 const loser=r.winner==='me'?opp:r.winner==='opp'?f:null;
 const headline=winner?`${winner.name} (${rec(winner)}) def. ${loser.name} (${rec(loser)})`
  :`Draw — ${f.name} (${rec(f)}) vs ${opp.name} (${rec(opp)})`;
 const text=`🥊 ${label.toUpperCase()} RESULT — ${headline} · ${method} · ${cards} · ${division}.`;
 if(cardSpoilerCtx){wire(text);flushContractExpiry(f);flushContractExpiry(opp);return text;}
 wire(text);
 discordEvent('fight_result',winner&&winner.userId?winner:f,text,[],{
  level,kind,recordClass,division,winner:winner?winner.name:null,loser:loser?loser.name:null,
  method,round:r.finish?r.finish.round:3,time:r.finish?clockFmt(r.finish.clock):null,
  scorecards:r.scorecards||{total:r.total},decision:r.decision||null,deductions:r.deductions||[],
  records:{[f.name]:rec(f),[opp.name]:rec(opp)}});
 flushContractExpiry(f);flushContractExpiry(opp);
 return text;
}
function recordBout(f,oppName,r,kind,purse=0,opts={}){
 const won=r.winner==='me';
 const recordClass=boutRecordClass(kind,opts);
 const oppForElo=opts.opponent&&typeof opts.opponent==='object'?opts.opponent:null;
 /* Mirrored pairs: both deltas come off pre-bout Elo. The first
    recordBout of a fightKey snapshots both ratings; the mirror
    reuses them, so a win/loss pair never double-counts. */
 let eloBefore=f.elo||1000,oppEloBefore=oppForElo?(oppForElo.elo||1000):1000;
 if(opts.fightKey&&oppForElo){
  globalThis.__uvcEloSnap=globalThis.__uvcEloSnap||{};
  const snap=globalThis.__uvcEloSnap[opts.fightKey];
  if(snap&&snap[f.id]!=null){eloBefore=snap[f.id];oppEloBefore=snap[oppForElo.id]??oppEloBefore;
   delete globalThis.__uvcEloSnap[opts.fightKey];}
  else globalThis.__uvcEloSnap[opts.fightKey]={[f.id]:eloBefore,[oppForElo.id]:oppEloBefore};}
 const eloDelta=eloDeltaFor(won?'W':r.winner==='opp'?'L':'D',eloBefore,oppEloBefore,!!r.finish);
 if(won){f.wins++;f.winStreak=(f.winStreak||0)+1;}else if(r.winner==='opp'){f.losses++;f.winStreak=0;}else f.draws++;
 if(recordClass==='amateur'){if(won)f.amateurWins=(f.amateurWins||0)+1;else if(r.winner==='opp')f.amateurLosses=(f.amateurLosses||0)+1;else f.amateurDraws=(f.amateurDraws||0)+1;}
 else{if(won)f.proWins=(f.proWins||0)+1;else if(r.winner==='opp')f.proLosses=(f.proLosses||0)+1;else f.proDraws=(f.proDraws||0)+1;}
 f.elo=eloBefore+eloDelta;
 const repBonus=purse?repPurseBonus(f,purse):0;
 if(purse)purse=purse+repBonus; /* Rep tier purse bonus; gym cut on boosted total */
 touchActivity(f);
 let gymCut=0;if(purse){const gym=gymOf(f);gymCut=gym&&!gym.local?Math.round(purse*(PRO_GYM_CUT/100)):0;if(gymCut)gym.treasury=(gym.treasury||0)+gymCut;f.purse=(f.purse||0)+(purse-gymCut);f.careerEarnings=(f.careerEarnings||0)+purse;
  /* Rep heat: win +3 (+1 finish), loss +1 for showing — except a
     main-event/title loss costs -1 (spotlight cuts both ways). */
  const repDelta=won?3+(r.finish?1:0):r.winner==='draw'?1:(opts.spotlight?-1:1);
  addRep(f,repDelta);
  const fanGain=(won?50:10)+(r.finish&&won?25:0)+(opts.spotlight?25:0);
  addFans(f,fanGain+Math.round(fanGain*repTier(f).purseBonus/100));
  if(gym&&!gym.local){gym.lastBoutAt=new Date().toISOString();if(won)gym.lastWinAt=gym.lastBoutAt;recomputeGymRep(gym);}}
 const finishTxt=r.finish?` · ${r.finish.method} R${r.finish.round} ${clockFmt(r.finish.clock)}`:` · ${decisionText(r)}`;
 const dedTxt=(r.deductions||[]).length?` · deductions ${r.deductions.map(d=>`${d.fighter===0?f.name:oppName} -${d.points} R${d.round}`).join(', ')}`:'';
 const summary=`${f.name} ${won?'def.':r.winner==='opp'?'lost to':'drew'} ${oppName}${finishTxt} — scorecards ${scorecardsText(r)}${dedTxt} · Elo ${eloDelta>=0?'+':''}${eloDelta} (${eloBefore} → ${f.elo})${purse?` · purse ${money(purse)}${repBonus?' (incl. '+money(repBonus)+' Rep tier bonus)':''}${gymCut?' · gym cut '+money(gymCut)+' ('+PRO_GYM_CUT+'% to gym treasury)':''}`:''}`;
 const oppObj=opts.opponent&&typeof opts.opponent==='object'?opts.opponent:null;
 const bout={id:nid(),fighterId:f.id,fighterName:f.name,opponentId:oppObj&&oppObj.id?oppObj.id:null,
  opponentName:oppObj?oppObj.name:oppName.replace(/ \(walk-on\)$/,''),opponentStyle:oppObj?oppObj.style||null:null,
  division:f.division||(oppObj&&oppObj.division)||null,kind,recordClass,level:recordClass==='amateur'?'regional':'pro',
  result:won?'W':r.winner==='opp'?'L':'D',winner:r.winner,method:r.method||(r.finish?r.finish.method:'Decision'),
  summary,rounds:r.rounds,total:r.total,scorecards:r.scorecards||null,decision:r.decision||null,deductions:r.deductions||[],finish:r.finish||null,stats:r.stats||null,events:r.events||[],
  meLook:f.look||null,meBuild:f.build||null,oppLook:oppObj?oppObj.look||null:null,oppBuild:oppObj?oppObj.build||null:null,
  meStyle:f.style||null,
  meSnapshot:{name:f.name,look:f.look||null,build:f.build||null,style:f.style||null,division:f.division||null,height:f.height||null,weight:f.weight||null,reach:f.reach||null,gymId:f.gymId||null,walkoutSong:f.walkoutSong||null,reputation:f.reputation||0,fans:f.fans||0,elo:f.elo||1000,ovr:ovrOf(f.attrs||{},f.style),wins:f.wins,losses:f.losses,draws:f.draws,proWins:f.proWins||0,proLosses:f.proLosses||0,proDraws:f.proDraws||0,amateurWins:f.amateurWins||0,amateurLosses:f.amateurLosses||0,amateurDraws:f.amateurDraws||0},
  oppSnapshot:oppObj?{name:oppObj.name,look:oppObj.look||null,build:oppObj.build||null,style:oppObj.style||null,division:oppObj.division||null,height:oppObj.height||null,weight:oppObj.weight||null,reach:oppObj.reach||null,gymId:oppObj.gymId||null,walkoutSong:oppObj.walkoutSong||null,reputation:oppObj.reputation||0,fans:oppObj.fans||0,elo:oppObj.elo||1000,ovr:oppObj.attrs?ovrOf(oppObj.attrs,oppObj.style):(oppObj.ovr??null),wins:oppObj.wins,losses:oppObj.losses,draws:oppObj.draws,proWins:oppObj.proWins||0,proLosses:oppObj.proLosses||0,proDraws:oppObj.proDraws||0,amateurWins:oppObj.amateurWins||0,amateurLosses:oppObj.amateurLosses||0,amateurDraws:oppObj.amateurDraws||0,walkon:!oppObj.id}:null,
  purse:purse||0,eloBefore,oppEloBefore,eloDelta,eloAfter:f.elo,fightKey:opts.fightKey||null,overallWeek:opts.overallWeek||null,cardDay:opts.cardDay||null,proRegional:!!opts.proRegional,lonelyPro:!!opts.proRegional,at:new Date().toISOString()};
 db.bouts.unshift(bout);countContractFight(f,kind,opts.level);
 /* Walk-on gatekeeper on the other side of a Regional bout: their
    Regional record moves opposite the signed fighter's result. */
 if(recordClass==='amateur'){
  const woName=oppObj&&!oppObj.id&&isWalkonName(oppObj.name)?oppObj.name
   :(oppName.endsWith(' (walk-on)')&&isWalkonName(oppName.slice(0,-10))?oppName.slice(0,-10):null);
  if(woName)creditWalkonRecord(woName,won?'L':r.winner==='opp'?'W':'D');}
 if((f.purse||0)>=75000&&!f.gymEligible){f.gymEligible=true;wire(`🏆 ${f.name} crossed ${money(75000)} in earned purse money — Gym Owner Eligible!`);}
 /* Single-record bouts (Regional walk-on, Saturday/pro, gym draft vs
    walk-on/CPU) announce here via opts.opponent. Mirrored two-fighter
    bouts pass no opponent and call announceFightResult once after both
    recordBout calls so records in the text are post-bout for both. */
 if(opts.opponent&&opts.announce!==false)announceFightResult(f,opts.opponent,r,kind,opts);
 return summary;
}


/* ---------- Christmas ranking bracket with opening fights ----------
   Fri Dec 25, 12:30 PM EST / 11:30 AM CT (expedited Dec 25; approaches
   lock 11:15 AM CT). QF -> SF -> Final, run sequentially by
   Admin/Founder (Jay). NO belt and NO champion crowned: the top 4
   semifinalists (quarterfinal winners) are gifted gym ownership
   eligibility — a gym of their own to brand, founder review, no
   $75k purse gate. The final winner simply takes the biggest
   purse / FXP / Rep of the night. Fatigue carries between bouts:
   end-of-bout stamina becomes the winner's energy (small between-
   bout recovery only), so winning fast matters. */
/* repW/repL are EXTRA Rep on top of recordBout's base +3 win / +1 loss,
   so totals are QF +5/+2, SF +8/+3, Final +15/+5. */
const BRACKET_REWARDS={
 OP:{label:'Opening fight',show:5000,win:5000,fxpW:8,fxpL:4,repW:1,repL:0},
 QF:{label:'Quarterfinal',show:10000,win:10000,fxpW:10,fxpL:5,repW:2,repL:1},
 SF:{label:'Semifinal',show:15000,win:15000,fxpW:15,fxpL:7,repW:5,repL:2},
 F:{label:'Final',show:25000,win:25000,fxpW:25,fxpL:10,repW:12,repL:4},
 CARD:{label:'Christmas Card — winner gifted a gym',show:10000,win:10000,fxpW:15,fxpL:5,repW:5,repL:1}};
const normName=n=>String(n||'').toLowerCase().replace(/["'“”]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
function findBracketFighter(token,used){
 const t=normName(token);
 const pool=db.fighters.filter(f=>!f.retired&&!used.has(f.id));
 return pool.find(f=>normName(f.name)===t)
  ||pool.find(f=>normName(f.name).split(' ').includes(t))
  ||pool.find(f=>normName(f.name).startsWith(t+' '))
  ||null;
}
function blankBracketMatch(slot,round,advanceTo,advanceSide){
 return{id:nid(),slot,round,advanceTo:advanceTo||null,advanceSide:advanceSide||null,
  aId:null,bId:null,aName:null,bName:null,winnerId:null,winnerName:null,
  result:null,method:null,total:null,finish:null,purse:null,fxp:null,rep:null,
  energyBefore:null,energyAfter:null,boutId:null,at:null};
}
const isJayFighter=f=>{const u=db.users.find(x=>x.id===f.userId);
 return normName(f.name)==='jay spacely'||(ADMIN_DISCORD&&u?.discord?.toLowerCase()===ADMIN_DISCORD);};
const seedSort=(a,b)=>(b.elo||1000)-(a.elo||1000)||(b.wins||0)-(a.wins||0)||(a.losses||0)-(b.losses||0)||String(a.createdAt||'').localeCompare(String(b.createdAt||''))||a.name.localeCompare(b.name);
const toSeeded=(list)=>list.map((f,i)=>({fighter:f,seed:i+1,elo:f.elo||1000,division:f.division,name:f.name}));
/* Jay in/out is dynamic on the signed total: an EVEN total puts Jay
   IN, an ODD total sits Jay out so the field stays even. ADMIN
   SUBSTITUTION OVERRIDE beats parity: Jay gave his Christmas Card
   spot to David Pearcy (Dec 24) — with 13 signed, Jay is OUT, David
   is IN vs Bobby Bangers (Jay's spot), field 12, 6 matches. The
   override applies once the substitute is signed; Admin/Founder can
   set/clear it in the Control Room or on /bracket. No Jay signed:
   everyone fights, odd field keeps the bye path. */
function christmasSubstitution(all){
 const sub=db.settings?.christmasSubstitution;
 if(!sub||!sub.outName||!sub.inName)return null;
 const byName=n=>all.find(f=>normName(f.name)===normName(n))||null;
 const out=byName(sub.outName),inn=byName(sub.inName),opp=sub.opponentName?byName(sub.opponentName):null;
 if(!out||!inn||out===inn)return{...sub,applied:false,outFighter:out,inFighter:inn,opponentFighter:opp};
 return{...sub,applied:true,outFighter:out,inFighter:inn,
  opponentFighter:opp&&opp!==out&&opp!==inn?opp:null};
}
function christmasFieldInfo(){
 const all=db.fighters.filter(f=>!f.retired).sort(seedSort);
 const jay=all.find(f=>isJayFighter(f))||null;
 const substitution=christmasSubstitution(all);
 if(substitution?.applied){
  const eligible=all.filter(f=>f!==substitution.outFighter);
  const jayOut=!!jay&&substitution.outFighter===jay;
  return{all,totalSigned:all.length,jay,jayIn:!!jay&&!jayOut&&eligible.includes(jay),
   jayOut,eligible,substitution};
 }
 const jayIn=!!jay&&all.length%2===0;
 const eligible=jay&&!jayIn?all.filter(f=>f!==jay):all;
 return{all,totalSigned:all.length,jay,jayIn,jayOut:!!jay&&!jayIn,eligible,substitution};
}
const substitutionText=sub=>sub?.applied
 ?`${sub.outName} gave his Christmas Card spot to ${sub.inName} — ${sub.inName} fights ${sub.opponentName||'in his place'} in ${sub.outName}'s place, ${sub.outName} runs the card`:null;
function bracketSeededFighters(){
 return toSeeded(christmasFieldInfo().eligible);
}
const ordinal=n=>n+(['th','st','nd','rd'][(n%100>10&&n%100<14)?0:Math.min(n%10,4)]||'th');
/* Live card shape for copy: seeded bracket wins, else the preview
   plan from whoever is signed right now. */
function christmasCardSummary(){
 const br=db.bracket;
 if(br&&(br.matches||[]).length)return{fighterCount:br.fighterCount??br.matches.length*2,
  matchCount:br.matchCount??br.matches.length,gymCount:br.gymCount??br.matches.length,
  winnerCount:br.winnerCount??br.gymCount??br.matches.length,
  loserCount:br.loserCount??br.matchCount??br.matches.length,
  totalSigned:br.totalSigned??br.fighterCount??br.matches.length*2,
  jayIn:!!br.jayIn,jayOut:!!br.excludedJay,bye:br.bye||null,substitution:br.substitution||null};
 const plan=bracketPlan();
 if(plan.ok)return{fighterCount:plan.fighterCount,matchCount:plan.matchCount,
  gymCount:plan.gymCount,winnerCount:plan.winnerCount,loserCount:plan.loserCount,
  totalSigned:plan.totalSigned,jayIn:plan.jayIn,jayOut:plan.jayOut,bye:plan.bye,substitution:plan.substitution||null};
 const info=christmasFieldInfo();
 return{fighterCount:info.eligible.length,matchCount:0,gymCount:0,winnerCount:0,
  loserCount:0,totalSigned:info.totalSigned,jayIn:info.jayIn,jayOut:info.jayOut,bye:null,substitution:info.substitution?.applied?info.substitution:null};
}
function substitutionFormHtml(){
 const sub=db.settings?.christmasSubstitution||{};
 const info=christmasFieldInfo();
 const status=sub.outName?`Current override: <b>${esc(sub.inName||'')}</b> in for <b>${esc(sub.outName||'')}</b>${sub.opponentName?' vs <b>'+esc(sub.opponentName)+'</b>':''} — ${info.substitution?.applied?'✅ applied ('+info.totalSigned+' signed, field '+info.eligible.length+')':'⏳ waiting on the substitute to sign'}.`:'No substitution override set.';
 return `<form method="post" action="/admin/bracket-substitution" class="form" style="margin-top:.7rem">
 <h4>🔁 Admin substitution override</h4><p class="muted">${status} Beats even/odd parity. Set it, then re-seed before the first result.</p>
 <label>Fighter OUT<input name="outName" value="${esc(sub.outName||'Jay Spacely')}" required></label>
 <label>Substitute IN<input name="inName" value="${esc(sub.inName||'David Pearcy')}" required></label>
 <label>Opponent (the spot)<input name="opponentName" value="${esc(sub.opponentName||'Bobby Bangers')}"></label>
 <button class="btn small" name="action" value="set">Set substitution</button>
 <button class="btn small ghost" name="action" value="clear">Clear override</button></form>`;
}
const jayCardText=sum=>substitutionText(sum.substitution)
 ||(sum.jayIn?'Jay is IN — even field, he fights on the card he runs'
 :(sum.jayOut||sum.excludedJay)?'Jay is out — odd signed total, he sits so the field stays even':'Jay runs the card');
function bestPairings(items,costFn){
 if(items.length<2)return[[]];
 let best=null,bestCost=Infinity;
 const rec=(rest,pairs,cost)=>{if(cost>=bestCost)return;
  if(!rest.length){best=pairs;bestCost=cost;return;}
  const a=rest[0];
  for(let i=1;i<rest.length;i++){const b=rest[i];
   rec(rest.filter((_,j)=>j!==0&&j!==i),[...pairs,[a,b]],cost+costFn(a,b));}};
 rec(items,[],0);return best||[];
}
const divisionMismatch=(a,b)=>!a.division||!b.division?0.25:(a.division===b.division?0:1);
/* ---------- Callout smoke / heat ----------
   Accepted callouts seed FIRST: a pair that already agreed to fight is
   booked together (QF, or the opening fight when both are opening-pool
   seeds) before ranking/weight-class pairing fills the rest. Press
   Rep-stake and open callouts add heat that bends the remaining
   pairings toward each other without overriding weight class. */
function resolveCalloutFighterId(id,name){
 if(id&&db.fighters.some(f=>f.id===id))return id;
 const t=normName(name);if(!t)return null;
 const pool=db.fighters.filter(f=>!f.retired);
 const f=pool.find(x=>normName(x.name)===t)
  ||pool.find(x=>normName(x.name).split(' ').includes(t))
  ||pool.find(x=>normName(x.name).startsWith(t+' '));
 return f?f.id:null;
}
function pairHeat(aId,bId,aName,bName){
 const A=resolveCalloutFighterId(aId,aName),B=resolveCalloutFighterId(bId,bName);
 const out={accepted:false,declined:false,pressStake:0,pressCount:0,callouts:0,repOnLine:0,bookedRepOnLine:0,calloutStake:0,heat:0,smoke:false,calloutFromId:null};
 if(!A||!B||A===B)return out;
 for(const c of db.callouts||[]){
  const from=resolveCalloutFighterId(c.fromId,c.fromName),
        to=resolveCalloutFighterId(c.toId,c.toName);
  if(!((from===A&&to===B)||(from===B&&to===A)))continue;
  const kind=c.kind||'callout';
  /* Press stakes count as they always have (Christmas placement is
     preserved). A real callout counts its escrow: caller stake while
     open, both matched stakes once accepted/booked, nothing once
     settled/declined/expired. Accepted log rows carry no stake, so
     nothing double-counts. */
  if(kind==='press')out.repOnLine+=Math.abs(+c.stake||0);
  else if(kind==='callout'&&c.escrowFrom&&c.status==='open'){out.repOnLine+=c.stake||0;out.calloutStake=c.stake||0;}
  else if(kind==='callout'&&c.escrowMatched&&c.status==='accepted'&&!c.settledAt){
   out.repOnLine+=(c.stake||0)*2;out.bookedRepOnLine+=(c.stake||0)*2;out.calloutStake=c.stake||0;}
  if(kind==='accepted'||c.status==='accepted')out.accepted=true;
  else if(kind==='declined'||c.status==='declined')out.declined=true;
  else if(kind==='press'){out.pressCount++;out.pressStake+=Math.abs(+c.stake||0);}
  else if(kind==='callout'){out.callouts++;out.calloutFromId=from;}
 }
 out.smoke=out.accepted;
 out.heat=(out.accepted?100:0)+out.pressStake*4+out.pressCount*3+out.callouts*5-(out.declined&&!out.accepted?20:0);
 return out;
}
function smokeBadgeHtml(heat){
 if(!heat)return '';
 const badges=[];
 if(heat.smoke)badges.push('<span class="bt-badge bt-smoke">🔥 SMOKE — ACCEPTED CALLOUT RIVALRY</span>');
 if(heat.pressStake||heat.pressCount)badges.push('<span class="bt-badge bt-heat">🎤 REP STAKE HEAT</span>');
 else if(heat.callouts&&!heat.smoke)badges.push('<span class="bt-badge bt-heat">📣 CALLOUT HEAT</span>');
 return badges.length?`<div class="bt-badges">${badges.join(' ')}</div>`:'';}
function repOnLineHtml(heat){
 const rep=Math.max(0,+heat?.repOnLine||+heat?.pressStake||0);
 return `<div class="bt-badges"><span class="bt-badge bt-heat">⭐ ${rep} Rep on the line</span></div>`;
}
/* Accepted-callout pairs inside the field, hottest first. A fighter can
   only be booked once, so disjoint pairs win in heat/recency order. */
function acceptedCalloutPairs(field,opts={}){
 ensureRealCallouts();
 const byId=new Map(field.map(x=>[x.fighter.id,x])),seen=new Map();
 for(const c of db.callouts||[]){
  if(c.settledAt||c.status==='declined'||c.status==='expired'||c.status==='settled')continue;
  /* Weekly/next-card booking only takes escrow-matched real callouts.
     Christmas seeding (includeLegacy) also books the legacy accepted
     smoke already on the books, stakes preserved. */
  if(!opts.includeLegacy&&!((c.kind||'callout')==='callout'&&c.status==='accepted'&&c.escrowMatched))continue;
  if(!((c.kind||'callout')==='accepted'||c.status==='accepted'))continue;
  const from=resolveCalloutFighterId(c.fromId,c.fromName),
        to=resolveCalloutFighterId(c.toId,c.toName);
  if(!byId.has(from)||!byId.has(to)||from===to)continue;
  const key=[from,to].sort((x,y)=>x-y).join('|');
  const prev=seen.get(key);
  if(!prev||String(c.at||'')>String(prev.at||''))
   seen.set(key,{a:byId.get(from),b:byId.get(to),at:c.at||''});
 }
 return [...seen.values()]
  .map(pr=>({...pr,heat:pairHeat(pr.a.fighter.id,pr.b.fighter.id)}))
  .sort((x,y)=>(y.heat.bookedRepOnLine-x.heat.bookedRepOnLine)||(y.heat.repOnLine-x.heat.repOnLine)||y.heat.heat-x.heat.heat||String(y.at).localeCompare(String(x.at)));
}
/* Seeding plan, rebuilt from whoever is signed at seed time (8-16):
   1) accepted callouts booked together first (Devon vs James is a QF;
      an accepted pair of opening-pool seeds opens the card together),
   2) then ranking + weight class: top seeds bye into QF, lowest seeds
      fight opening bouts, winners enter QF; press/callout heat bends
      the leftover pairings. Open weight only where unavoidable. */
function bracketPlan(){
 /* Christmas Card, dynamic even/odd. Even signed total: Jay is IN
    (12 fighters -> 6 matches -> 6 winners -> 6 template gyms -> 6
    losers into the silent auction for the 6 gyms). Odd signed total:
    Jay sits out so the field stays even (11 -> 10 fight, 5/5/5).
    Field capped at 12 (six template gyms on standby). Accepted
    callouts booked together FIRST (that smoke), then ranking (Elo)
    + weight class; placement by total Rep on the line. Odd field
    (only if Jay is not signed): one bye, gifted a gym at card end. */
 const info=christmasFieldInfo();
 const seeded=bracketSeededFighters(),n=seeded.length;
 if(n<2)return{ok:false,missing:['at least 2 signed fighters'],seeded,
  totalSigned:info.totalSigned,jayIn:info.jayIn,jayOut:info.jayOut,substitution:info.substitution};
 /* Field capped at 12 (six gyms); the substitution pair is protected
    from the cap so David vs Bobby can never be seeded out. */
 const sub=info.substitution?.applied?info.substitution:null;
 const protectedIds=new Set(sub?[sub.inFighter.id,sub.opponentFighter?.id].filter(Boolean):[]);
 let field=seeded.slice(),excluded=[];
 while(field.length>12){
  let idx=-1;
  for(let i=field.length-1;i>=0;i--)if(!protectedIds.has(field[i].fighter.id)){idx=i;break;}
  if(idx<0)break;
  excluded.unshift(field.splice(idx,1)[0]);
 }
 const accepted=acceptedCalloutPairs(field,{includeLegacy:true});
 const booked=new Set(),forced=[];
 /* Substitution spot booked FIRST: David Pearcy takes Jay's spot vs
    Bobby Bangers, ahead of accepted-callout smoke and ranking. */
 if(sub&&sub.opponentFighter){
  const a=field.find(x=>x.fighter.id===sub.inFighter.id),
        b=field.find(x=>x.fighter.id===sub.opponentFighter.id);
  if(a&&b){forced.push({a,b,substitution:true});booked.add(a.fighter.id);booked.add(b.fighter.id);}
 }
 for(const pr of accepted){
  if(booked.has(pr.a.fighter.id)||booked.has(pr.b.fighter.id))continue;
  if(forced.length>=6)continue;
  forced.push(pr);booked.add(pr.a.fighter.id);booked.add(pr.b.fighter.id);
 }
 const heatBonus=(a,b)=>Math.max(0,pairHeat(a.fighter?.id,b.fighter?.id,a.name,b.name).heat)*120;
 const pairCost=(a,b)=>divisionMismatch(a,b)*10000+Math.abs(a.elo-b.elo)*2+Math.abs(a.seed-b.seed)-heatBonus(a,b);
 const rest=field.filter(x=>!booked.has(x.fighter.id));
 let bye=null,restPairs=[];
 if(rest.length%2===0){
  restPairs=bestPairings(rest,pairCost);
 }else{
  /* Odd one out: try every bye candidate, keep the set of pairings
     with cleanest weight classes / closest Elo; small seed bonus so
     the bye leans to the higher-ranked fighter, not the lowest. */
  let best=null,bestCost=Infinity;
  for(const cand of rest){
   const others=rest.filter(x=>x!==cand);
   const pairs=bestPairings(others,pairCost);
   const cost=pairs.reduce((sum,pr)=>sum+pairCost(pr[0],pr[1]),0)+cand.seed*25;
   if(cost<bestCost){bestCost=cost;best={cand,pairs};}
  }
  bye=best.cand;restPairs=best.pairs;
 }
 const allPairs=[...forced.map(pr=>[pr.a,pr.b]),...restPairs];
 const matches=allPairs.map(pair=>{
  const heat=pairHeat(pair[0].fighter.id,pair[1].fighter.id);
  let a=pair[0],b=pair[1];
  if(heat.calloutFromId===b.fighter.id)[a,b]=[b,a]; /* caller A-side */
  else if(a.seed>b.seed)[a,b]=[b,a];
  return{a,b,heat,substitution:forced.some(pr=>pr.substitution&&((pr.a===pair[0]&&pr.b===pair[1])||(pr.a===pair[1]&&pr.b===pair[0]))),smoke:forced.some(pr=>(pr.a===pair[0]&&pr.b===pair[1])||(pr.a===pair[1]&&pr.b===pair[0]))};
 });
 /* Card placement only (pairings unchanged): total callout Rep on the
    line is the headline key — more Rep, higher placement, main event
    last. Ranking (combined Elo) orders matches with equal Rep. */
 for(const m of matches){
  m.repOnLine=Math.max(0,+m.heat.repOnLine||0);
  m.rankingScore=(+m.a.elo||1000)+(+m.b.elo||1000);
  m.starScore=starPower(m.a.fighter)+starPower(m.b.fighter);
  m.placementScore=m.repOnLine*10000+m.starScore*10+m.rankingScore/100;
 }
 /* Placement: Rep staked on the line, then star power (Rep+Fans),
    then Elo ranking. Pairings themselves stay ranking/weight based. */
 matches.sort((x,y)=>(x.repOnLine-y.repOnLine)
  ||(x.starScore-y.starScore)
  ||(x.rankingScore-y.rankingScore)
  ||(Math.max(x.a.seed,x.b.seed)-Math.max(y.a.seed,y.b.seed))
  ||((x.smoke?1:0)-(y.smoke?1:0))
  ||(x.heat.heat-y.heat.heat)
  ||(x.a.name+' vs '+x.b.name).localeCompare(y.a.name+' vs '+y.b.name));
 const labelSets={1:['Main event'],2:['Co-main event','Main event'],
  3:['Undercard','Co-main event','Main event'],
  4:['Prelim','Undercard','Co-main event','Main event'],
  5:['Opening fight','Prelim','Undercard','Co-main event','Main event'],
  6:['Opening fight','Prelim','Undercard','Featured bout','Co-main event','Main event']};
 const labels=labelSets[matches.length]||matches.map((_,i)=>'Match '+(i+1));
 matches.forEach((m,i)=>{m.slot='MATCH '+(i+1);m.placement=i+1;m.cardLabel=labels[i];});
 return{ok:true,seeded:field,excluded,matches,bye,fighterCount:field.length,
  matchCount:matches.length,gymCount:matches.length+(bye?1:0),
  winnerCount:matches.length+(bye?1:0),loserCount:matches.length,
  totalSigned:info.totalSigned,jayIn:info.jayIn,jayOut:info.jayOut,
  substitution:sub?{outName:sub.outName,inName:sub.inName,opponentName:sub.opponentName||null,
   outId:sub.outFighter.id,inId:sub.inFighter.id,opponentId:sub.opponentFighter?.id||null,applied:true}:null,
  smokePairs:forced.filter(pr=>!pr.substitution).map(pr=>({a:pr.a.name,b:pr.b.name}))};
}
function buildChristmasBracket(){
 const plan=bracketPlan();
 if(!plan.ok)return{ok:false,missing:plan.missing};
 const matches=plan.matches.map(mo=>{const m=blankBracketMatch(mo.slot,'CARD',null,null);
  m.cardLabel=mo.cardLabel;m.placement=mo.placement;m.substitution=!!mo.substitution;m.smoke=!!mo.heat.smoke;m.heat=mo.heat.heat;m.pressStake=mo.heat.pressStake;m.repOnLine=mo.repOnLine;m.rankingScore=mo.rankingScore;m.starScore=mo.starScore;m.placementScore=mo.placementScore;
  m.aId=mo.a.fighter.id;m.aName=mo.a.fighter.name;m.aSeed=mo.a.seed;
  m.bId=mo.b.fighter.id;m.bName=mo.b.fighter.name;m.bSeed=mo.b.seed;return m;});
 const bye=plan.bye?{id:plan.bye.fighter.id,name:plan.bye.fighter.name,seed:plan.bye.seed,
  division:plan.bye.division,gifted:false}:null;
 db.bracket={name:'Christmas Card — '+plan.winnerCount+' Winners, '+plan.gymCount+' Gyms',
  format:'christmas-card-'+plan.gymCount+'-gyms',
  date:CHRISTMAS_BELL_LABEL,openWeight:true,excludedJay:plan.jayOut,jayIn:plan.jayIn,substitution:plan.substitution||null,
  status:'seeded',builtAt:new Date().toISOString(),runAt:null,completedAt:null,
  totalSigned:plan.totalSigned,fighterCount:plan.fighterCount,matchCount:plan.matchCount,
  gymCount:plan.gymCount,winnerCount:plan.winnerCount,loserCount:plan.loserCount,
  seeds:plan.seeded.map(x=>({id:x.fighter.id,name:x.fighter.name,seed:x.seed,elo:x.elo,division:x.division})),
  matches,bye,opening:[],qf:[],sf:[],final:[],
  semifinalistIds:[],giftedGymIds:[],winnerIds:[],finalWinnerId:null,finalWinnerName:null};
 const smokeTxt=plan.smokePairs?.length?'🔥 SMOKE seeded first — accepted callouts booked together: '+plan.smokePairs.map(pr=>pr.a+' vs '+pr.b).join(' · ')+'. ':'';
 const txt='🎄 CHRISTMAS CARD SEEDED — '+(substitutionText(plan.substitution)||(plan.jayIn?'Jay is IN, even field, he fights on the card he runs':plan.jayOut?'Jay is out, odd signed total, he sits so the field stays even':'Jay runs the card'))
  +'. '+plan.fighterCount+' fighters, '+plan.matchCount+' match'+(plan.matchCount===1?'':'es')
  +(bye?' + a bye for '+bye.name+' (odd field — the bye is the '+ordinal(plan.gymCount)+' gym recipient)':'')
  +'. '+plan.winnerCount+' WINNERS, '+plan.gymCount+' GYMS: every match winner is gifted a template gym with keys ready (Name, Logo, Color and Specialty submission, no $75k gate). No belt, no champion crowned. '
  +smokeTxt+'Ranking + weight class after the smoke; open weight only where unavoidable. Card placement by total callout Rep on the line (higher Rep = higher placement, main event last), ranking breaks Rep ties. '
  +matches.map(m=>m.slot+' ('+m.cardLabel+', ⭐ '+(m.repOnLine||0)+' Rep on the line): '+m.aName+' vs '+m.bName).join(' · ')
  +'. Fight by fight Christmas Fri Dec 25, 12:30 PM EST / 11:30 AM CT (approaches lock 11:15 AM CT) — announce, run ONE, replay, next bell.';
 wire(txt);
 const f0=db.fighters.find(f=>f.id===matches[0]?.aId);
 if(f0)discordEvent('major_fight',f0,txt.slice(0,280),[]);
 return{ok:true,bracket:db.bracket};
}
const bracketMatches=br=>br?[...(br.matches||[]),...(br.opening||[]),...(br.qf||[]),...(br.sf||[]),...(br.final||[])]:[];
const nextBracketMatch=br=>bracketMatches(br).find(m=>!m.result&&m.aId&&m.bId)||null;
function giftBracketGym(f,reason){
 f.bracketSemifinalist=true;f.gymEarned=true;f.gymEligible=true;f.pro=true;f.freeAgent=false;if(f.earlyGymAdoption){f.earlyGymAdoption=false;f.earlyGymAdoptionConsumed=true;f.duplicateKeysRedactedAt=f.duplicateKeysRedactedAt||new Date().toISOString();}
 const already=!!f.giftedGym;f.giftedGym=true;
 if(!already){
  const why=reason||'won their Christmas Card match';
  wire(`🏟️ GIFTED GYM — ${f.name} ${why} and is gifted a template gym with the keys ready: submit Name, Logo, Color and your elected Specialty on your dashboard and the keys hand over instantly, no $75k gate. ${db.bracket?.gymCount||''} winners, ${db.bracket?.gymCount||''} gyms.`);
  discordEvent('pro_promotion',f,`🏟️ GIFTED GYM — ${f.name} ${why} and is gifted a template gym — keys ready on Name, Logo, Color and Specialty submission.`,['Pro Fighter','Gym Owner Eligible']);
 }
 return!already;
}
function completeChristmasProTransition(br){
 if(!br||br.proTransitionAt)return br?.proTransition||null;
 const matches=bracketMatches(br).filter(m=>m.round==='CARD');
 if(!matches.length||!matches.every(m=>m.result))return null;
 const participantIds=[...new Set([...matches.flatMap(m=>[m.aId,m.bId]),br.bye?.id].filter(Boolean))];
 const winnerIds=new Set([...(br.giftedGymIds||[]),...(br.winnerIds||[]),
  ...matches.map(m=>m.winnerId),br.bye?.gifted?br.bye.id:null].filter(Boolean));
 const participants=[],winners=[],auctionPool=[],now=new Date().toISOString();
 for(const id of participantIds){const f=db.fighters.find(x=>x.id===id);if(!f)continue;
  participants.push(f);f.pro=true;f.christmasParticipant=true;
  f.proSince=f.proSince||now;f.proSource=f.proSource||'Christmas Card 2026';
  if(winnerIds.has(f.id)){winners.push(f);f.freeAgent=false;}
  else{auctionPool.push(f);f.freeAgent=false;delete f.freeAgentAt;f.auctionPool=true;removeFromGymRosters(f);f.gymId=1;}
  discordEvent('pro_promotion',f,winnerIds.has(f.id)
   ?`⬆️ PRO — ${f.name} is a professional fighter and a Christmas Card winner, gifted a gym of their own to brand.`
   :`⬆️ PRO — ${f.name} is a professional fighter and enters the 12-hour silent auction pool. No free agency: gym owners bid sealed, one fighter per gym.`,
   ['Pro Fighter',...(winnerIds.has(f.id)?['Gym Owner Eligible']:[])]);}
 br.proParticipantIds=participants.map(f=>f.id);
 br.proFreeAgentIds=[];br.auctionPoolIds=auctionPool.map(f=>f.id);
 br.proTransitionAt=now;
 const auction=openChristmasAuction(winners,auctionPool,now);
 br.proTransition={participants:participants.map(f=>f.name),winners:winners.map(f=>f.name),
  freeAgents:[],auctionPool:auctionPool.map(f=>f.name),
  auctionClosesAt:auction?auction.closesAt:null,at:now};
 db.settings.christmasProTransitionAt=now;
 activateSponsorWars('Christmas Card winners announced — '+winners.length+' gifted gyms, keys ready for Name, Logo, Color and Specialty submissions',winners[0]||participants[0]);
 wire(`⬆️ CHRISTMAS CARD PRO TRANSITION — All ${participants.length} participants are now professional fighters. Winners gifted gyms: ${winners.map(f=>f.name).join(' · ')||'none'}. Losers enter the 12-hour SILENT AUCTION pool (no free agency): ${auctionPool.map(f=>f.name).join(' · ')||'none'}. Regional circuit goes back to newcomers, who complete their Regional journey before applying to become Pro. Auction winners sign for ${PRO_CONTRACT_FIGHTS} fights, ${PRO_GYM_CUT}% of every purse to their gym treasury, then re-sign or head back to the independent market.`);
 return br.proTransition;
}
function mirroredResult(r){
 const sw=a=>Array.isArray(a)?[a[1],a[0]]:a;
 return{rounds:r.rounds.map(x=>({...x,judges:sw(x.judges),cards:swapRoundCards(x.cards),
   deductions:swapDeductions(x.deductions),kd:sw(x.kd),ded:sw(x.ded),
   judgePoints:sw(x.judgePoints),criteria:sw(x.criteria),momentum:100-(x.momentum||50)})),
  total:[r.total[1],r.total[0]],scorecards:swapScorecards(r.scorecards),
  decision:swapDecision(r.decision),deductions:swapDeductions(r.deductions),
  winner:r.winner==='me'?'opp':r.winner==='opp'?'me':'draw',
  finish:r.finish?{...r.finish,winner:r.finish.winner==='me'?'opp':'me'}:null,method:r.method,
  stats:r.stats?sw(r.stats):null,events:(r.events||[]).map(e=>({...e,side:e.side===0?1:e.side===1?0:e.side})),
  endStamina:r.endStamina?sw(r.endStamina):null};
}
function runBracketMatch(br,m){
 const A=db.fighters.find(f=>f.id===m.aId),B=db.fighters.find(f=>f.id===m.bId);
 if(!A||!B||m.result)return null;
 const rw=BRACKET_REWARDS[m.round]||BRACKET_REWARDS.CARD;
 refreshEnergy(A);refreshEnergy(B);
 m.energyBefore={[A.id]:A.energy??100,[B.id]:B.energy??100};
 const r=simBout(A,B),fightKey='bracket-'+m.slot+'-'+A.id+'-'+B.id+'-'+Date.now();
 /* Bracket needs somebody to advance: a drawn bout advances on total
    Plan A judge points, then significant strikes, then the A corner. */
 let advancer=r.winner==='me'?A:r.winner==='opp'?B:null,tiebreak=false;
 if(!advancer){tiebreak=true;
  const pa=r.rounds.reduce((s,x)=>s+(x.judgePoints?.[0]||0),0),
        pb=r.rounds.reduce((s,x)=>s+(x.judgePoints?.[1]||0),0);
  advancer=pa!==pb?(pa>pb?A:B)
   :(r.stats?.[0]?.sigLand||0)!==(r.stats?.[1]?.sigLand||0)
    ?((r.stats[0].sigLand>r.stats[1].sigLand)?A:B):A;}
 const loser=advancer===A?B:A;
 const purseA=rw.show+(advancer===A?rw.win:0),purseB=rw.show+(advancer===B?rw.win:0);
 const spotlight=/main event/i.test(m.cardLabel||'');
 recordBout(A,B.name,r,'bracket',purseA,{opponent:B,announce:false,fightKey,spotlight});
 recordBout(B,A.name,mirroredResult(r),'bracket',purseB,{opponent:A,announce:false,fightKey,spotlight});
 settleCalloutStake(A,B,r.winner==='me'?A:r.winner==='opp'?B:null,fightKey);
 const bout=db.bouts.find(b=>b.fightKey===fightKey&&b.fighterId===A.id);
 m.boutId=bout?bout.id:null;
 m.result=announceFightResult(A,B,r,'bracket');
 m.method=r.method;m.total=r.total;m.scorecards=r.scorecards;m.decision=r.decision;m.deductions=r.deductions;m.finish=r.finish||null;m.at=new Date().toISOString();
 m.winnerId=advancer.id;m.winnerName=advancer.name;m.tiebreak=tiebreak;
 const boutB=db.bouts.find(b=>b.fightKey===fightKey&&b.fighterId===B.id);
 m.purse={[A.id]:bout?bout.purse:purseA,[B.id]:boutB?boutB.purse:purseB};
 /* FXP + extra Rep (recordBout already paid base Rep/Fans with purse) */
 const fxpA=advancer===A?rw.fxpW:rw.fxpL,fxpB=advancer===B?rw.fxpW:rw.fxpL;
 A.fxp=(A.fxp||0)+fxpA;B.fxp=(B.fxp||0)+fxpB;m.fxp={[A.id]:fxpA,[B.id]:fxpB};
 {const views=unionUniqueViewers([db.card,db.bracket]);
  const vr=awardViewerFxp({cardKey:'christmas-2026',
   boutKey:m.slot+'-'+m.aId+'-'+m.bId,label:'Christmas Card',A,B,views});
  if(vr){m.viewers=views;m.ppvBonus=vr.bonus;}}
 const repA=(advancer===A?3:1)+(advancer===A?rw.repW:rw.repL),
       repB=(advancer===B?3:1)+(advancer===B?rw.repW:rw.repL);
 addRep(A,advancer===A?rw.repW:rw.repL);
 addRep(B,advancer===B?rw.repW:rw.repL);
 m.rep={[A.id]:repA,[B.id]:repB};
 wire(`🎄 CHRISTMAS CARD ${m.slot} (${m.cardLabel||rw.label}) — ${advancer.name} ${m.round==='CARD'?'wins and is gifted a gym':'advances'}${tiebreak?' on the tiebreak (drawn bout, Plan A points)':''}. Purse ${money(m.purse[advancer.id])} · +${advancer===A?fxpA:fxpB} FXP · +${advancer===A?repA:repB} Rep. ${loser.name}: ${money(m.purse[loser.id])} · +${loser===A?fxpA:fxpB} FXP · +${loser===A?repA:repB} Rep.`);
 /* Fatigue carries: end stamina becomes energy; advancer gets only a
    small between-bout recovery while the next bout runs. */
 const endA=r.endStamina?r.endStamina[0]:(A.energy??100),
       endB=r.endStamina?r.endStamina[1]:(B.energy??100);
 A.energy=Math.max(0,Math.min(100,endA+(advancer===A&&m.round!=='F'?12:0)));A.energyUpdatedAt=Date.now();
 B.energy=Math.max(0,Math.min(100,endB+(advancer===B&&m.round!=='F'?12:0)));B.energyUpdatedAt=Date.now();
 m.energyAfter={[A.id]:A.energy,[B.id]:B.energy};
 br.semifinalistIds=br.semifinalistIds||[];br.giftedGymIds=br.giftedGymIds||[];br.winnerIds=br.winnerIds||[];
 if(m.round==='CARD'||m.round==='QF'){
  if(!br.winnerIds.includes(advancer.id))br.winnerIds.push(advancer.id);
  if(!br.semifinalistIds.includes(advancer.id))br.semifinalistIds.push(advancer.id);
  if(giftBracketGym(advancer)&&!br.giftedGymIds.includes(advancer.id))br.giftedGymIds.push(advancer.id);
 }
 if(m.advanceTo){
  const target=bracketMatches(br).find(x=>x.slot===m.advanceTo);
  if(target){if(m.advanceSide==='a'){target.aId=advancer.id;target.aName=advancer.name;}
   else{target.bId=advancer.id;target.bName=advancer.name;}
   wire(`➡️ ${advancer.name} moves on to ${target.slot} at ${advancer.energy}% energy — fatigue carries, no full reset between bracket bouts.`);}
 }
 if(m.round==='CARD'&&bracketMatches(br).every(x=>x.result)){
  /* Card done: the bye (odd field) is gifted last, so re-seeding
     before the first bell can never gift two different byes. */
  if(br.bye&&!br.bye.gifted){const bf=db.fighters.find(f=>f.id===br.bye.id);
   if(bf){giftBracketGym(bf,'took the Christmas Card bye (odd field)');
    if(!br.giftedGymIds.includes(bf.id))br.giftedGymIds.push(bf.id);
    if(!br.winnerIds.includes(bf.id))br.winnerIds.push(bf.id);br.bye.gifted=true;}}
  br.status='complete';br.completedAt=new Date().toISOString();
  const transition=completeChristmasProTransition(br);
  const gymNames=br.giftedGymIds.map(id=>db.fighters.find(f=>f.id===id)?.name).filter(Boolean);
  const txt=`🎄 CHRISTMAS CARD COMPLETE — ${gymNames.length} gym${gymNames.length===1?'':'s'} gifted: ${gymNames.join(' · ')}. ${br.winnerCount||gymNames.length} winners, ${br.gymCount||gymNames.length} gyms${br.bye?' ('+(br.matchCount||gymNames.length-1)+' match winners + the bye)':''}. No belt, no champion crowned — every winner leaves with template gym keys ready — Name, Logo, Color and Specialty submission hands them over.${transition?` All ${transition.participants.length} participants are now Pro fighters; losers (${transition.auctionPool.join(' · ')||'none'}) enter the 12-hour silent auction at /auction — official owners only (claim keys first), first $5,000 max bid claims instantly, one fighter at a time (beaten escrow back immediately), no free agency.`:''}`;
  wire(txt);discordEvent('major_fight',advancer,txt.slice(0,280),[]);
 }else if(m.round==='F'){
  br.status='complete';br.completedAt=new Date().toISOString();
  br.finalWinnerId=advancer.id;br.finalWinnerName=advancer.name;
  addFans(advancer,250);
  const txt=`🎄 CHRISTMAS BRACKET FINAL — ${advancer.name} wins the final and takes the biggest purse and Rep of the night: ${money(advancer===A?purseA:purseB)} purse · +${advancer===A?fxpA:fxpB} FXP · +${advancer===A?repA:repB} Rep · +250 Fans. No belt, no crown — winners leave gifted a gym of their own to brand.`;
  wire(txt);discordEvent('major_fight',advancer,txt.slice(0,280),[]);
 }else br.status='running';
 if(br.status==='complete')try{settleChristmasViewerFxp();}catch(e){console.error('christmas viewer fxp',e.message);}
 if(!br.runAt)br.runAt=new Date().toISOString();
 return m;
}

const BRACKET_CSS=`<style>
.bt-wrap{overflow-x:auto;padding:.5rem .2rem 1rem}
.bt{display:flex;gap:2.2rem;min-width:980px;align-items:stretch}
.bt-col{flex:1;display:flex;flex-direction:column;justify-content:space-around;gap:1rem;position:relative}
.bt-col>h3{text-align:center;margin:0;text-transform:uppercase;letter-spacing:.08em}
.bt-match{position:relative;background:rgba(255,255,255,.04);border:1px solid rgba(245,197,66,.35);border-radius:14px;padding:.6rem}
.bt-match::after{content:"";position:absolute;right:-2.2rem;top:50%;width:2.2rem;border-top:2px solid rgba(245,197,66,.65)}
.bt-col:last-child .bt-match::after{display:none}
.bt-col:not(:first-child) .bt-match::before{content:"";position:absolute;left:-2.2rem;top:50%;width:2.2rem;border-top:2px solid rgba(245,197,66,.65)}
.bt-slot{font-size:.72rem;text-transform:uppercase;letter-spacing:.1em;opacity:.75;margin-bottom:.4rem}
.bt-fighter{border:1px solid rgba(255,255,255,.14);border-radius:10px;padding:.5rem .6rem;margin:.35rem 0}
.bt-fighter b{display:block;font-size:1.02rem}
.bt-fighter small{opacity:.8}
.bt-win{background:rgba(245,197,66,.18);border-color:#f5c542;box-shadow:0 0 0 1px #f5c542 inset}
.bt-lose{opacity:.45}
.bt-badge{display:inline-block;background:#f5c542;color:#111;font-weight:800;border-radius:999px;padding:.08rem .5rem;font-size:.72rem;margin-top:.3rem}
.bt-badges{margin:.15rem 0 .45rem}
.bt-smoke{background:linear-gradient(90deg,#c8102e,#ff6a00);color:#fff;box-shadow:0 0 10px rgba(255,90,0,.55)}
.bt-heat{background:#2a1608;color:#ffb347;border:1px solid rgba(255,150,50,.7)}
.bt-vs{text-align:center;font-weight:800;opacity:.7;font-size:.75rem}
.bt-result{font-size:.82rem;margin-top:.45rem}
.bt-mini .bt{min-width:640px;gap:1.6rem}
.bt-mini .bt-match::after{right:-1.6rem;width:1.6rem}
.bt-mini .bt-col:not(:first-child) .bt-match::before{left:-1.6rem;width:1.6rem}
@media(max-width:760px){.bt-wrap{overflow-x:hidden;padding:.5rem 0 1rem}
.bt,.bt-mini .bt{min-width:0!important;width:100%;max-width:100%;flex-direction:column;gap:1.4rem}
.bt-col{min-width:0;max-width:100%}
.bt-match{max-width:100%;overflow-wrap:break-word}
.bt-slot{overflow-wrap:break-word}
.bt-col>h3{font-size:1rem;overflow-wrap:break-word}
.bt-match::after{right:auto;left:50%;top:auto;bottom:-1.4rem;width:0;height:1.4rem;border-top:0;border-left:2px solid rgba(245,197,66,.65)}
.bt-col:not(:first-child) .bt-match::before{display:none}
.bt-col{gap:.8rem}}
</style>`;

/* ---------- Upcoming card payload for Discord (!uvc card / /card) ----------
   Reusable every fight night: seeded Christmas bracket first, then the
   weekly db.card, then a live preview. Future events override name/
   times/details via db.settings.nextCard {name,startsAt,lockAt,venue,
   details,url} without code changes. Fight order = card order
   (opening first, main event last); Rep on the line is live. */
function cardFighterPayload(id,name){
 const f=(id&&db.fighters.find(x=>x.id===id))||db.fighters.find(x=>x.name===name)||null;
 if(!f)return{name:name||'TBD',division:null,record:null,proRecord:null,
  regionalRecord:isWalkonName(name)?walkonRecordText(name):null,
  walkon:isWalkonName(name),style:null,elo:null,rep:null};
 return{id:f.id,name:f.name,division:f.division,record:splitRecordText(f),
  proRecord:proRecordOf(f),regionalRecord:regionalRecordOf(f),
  style:f.style||null,elo:f.elo||1000,rep:f.reputation||0,fans:f.fans||0,gym:gymOf(f).name};}
function upcomingCardPayload(){
 const override=db.settings?.nextCard||{};
 const url=override.url||'https://united-virtual-combat.onrender.com/card';
 const br=db.bracket;
 if(br&&(br.matches||[]).length&&br.status!=='complete'){
  const sum=christmasCardSummary();
  const matches=[...br.matches].sort((a,b)=>(a.placement||99)-(b.placement||99)).map((m,i)=>{
   const heat=pairHeat(m.aId,m.bId,m.aName,m.bName);
   return{order:i+1,slot:m.slot,label:m.cardLabel||null,
    a:cardFighterPayload(m.aId,m.aName),b:cardFighterPayload(m.bId,m.bName),
    repOnLine:heat.repOnLine,smoke:!!heat.smoke,substitution:!!m.substitution,
    result:m.result||null,winnerName:m.winnerName||null};});
  const next=matches.find(m=>!m.result)||null;
  return{ok:true,source:'christmas-bracket',status:br.status||'seeded',
   event:{name:override.name||('🎄 Christmas Card — '+sum.winnerCount+' Winners, '+sum.gymCount+' Gyms'),
    startsAt:override.startsAt||new Date(CHRISTMAS_CARD_AT).toISOString(),
    lockAt:override.lockAt||new Date(CHRISTMAS_LOCK_AT).toISOString(),
    timezone:TZ,venue:override.venue||null,url,
    details:override.details||('One and done, fight by fight. Every winner is gifted a gym — keys ready on Name, Logo, Color and Specialty. $10,000 show / $10,000 win. No belt, no champion crowned. '+jayCardText(sum)+'. Placement by total callout Rep on the line — higher Rep, higher placement, main event last. Approaches lock 11:15 AM CT, first bell 12:30 PM EST / 11:30 AM CT.')},
   matches,nextOrder:next?next.order:null,bye:br.bye?{name:br.bye.name}:null,
   at:new Date().toISOString()};}
 const card=[db.card,db.wednesdayCard].filter(c=>c&&(c.bouts||[]).length&&c.status!=='complete')
  .sort((a,b)=>(Date.parse(a.scheduledAt||'2999')-Date.parse(b.scheduledAt||'2999')))[0];
 if(card&&(card.bouts||[]).length&&card.status!=='complete'){
  const matches=card.bouts.map((bt,i)=>{
   const heat=pairHeat(bt.aId,bt.bId);
   return{order:i+1,slot:bt.slot||('MATCH '+(i+1)),label:bt.slot||null,
    a:cardFighterPayload(bt.aId,bt.aName),b:cardFighterPayload(bt.bId,bt.bName),
    repOnLine:heat.repOnLine,smoke:!!heat.smoke,substitution:false,
    result:bt.result||null,winnerName:bt.winnerName||(bt.winnerId?(db.fighters.find(f=>f.id===bt.winnerId)?.name||null):null)};});
  const next=matches.find(m=>!m.result)||null;
  /* Next Saturday 8 PM CT unless settings.nextCard pins the event. */
  const startsAt=override.startsAt||card.scheduledAt||new Date(card.kind==='wednesday'?nextWednesdayCardBell():nextSaturdayBell()).toISOString();
  return{ok:true,source:'weekly-card',status:card.status||'built',
   event:{name:override.name||((card.kind==='wednesday'?'⚙️ Wednesday Grind':'🔥 Saturday Beef')+' — Season '+(card.season||leagueScheduleInfo().season)+' Week '+(card.week||leagueScheduleInfo().week)),startsAt,
    lockAt:override.lockAt||new Date(Date.parse(startsAt)-2*3600e3).toISOString(),
    timezone:TZ,venue:override.venue||null,url,
    details:override.details||(cardFocusText(card.kind==='wednesday'?'wednesday':'saturday')+' Fight by fight auto-run, 2 minutes between fights. Approaches lock 6:00 PM CT, first bell 8:00 PM CT. Viewers earn fighters PPV FXP win or lose.')},
   matches,nextOrder:next?next.order:null,bye:null,at:new Date().toISOString()};}
 const preview=bracketPreview();
 if((preview.matches||[]).length){
  const matches=preview.matches.map((m,i)=>({order:i+1,slot:m.slot,label:m.cardLabel||null,
   a:cardFighterPayload(m.aId,m.aName),b:cardFighterPayload(m.bId,m.bName),
   repOnLine:m.repOnLine||0,smoke:!!m.smoke,substitution:!!m.substitution,result:null,winnerName:null}));
  return{ok:true,source:'preview',status:'preview — not seeded yet',
   event:{name:override.name||'🎄 Christmas Card',startsAt:override.startsAt||new Date(CHRISTMAS_CARD_AT).toISOString(),
    lockAt:override.lockAt||new Date(CHRISTMAS_LOCK_AT).toISOString(),timezone:TZ,venue:override.venue||null,url,
    details:override.details||'Preview from current signups — Admin/Founder seeds the final card before first bell. Approaches lock 11:15 AM CT, first bell 12:30 PM EST / 11:30 AM CT.'},
   matches,nextOrder:1,bye:preview.bye?{name:preview.bye.name}:null,at:new Date().toISOString()};}
 return{ok:true,source:'forming',status:'forming',event:{name:override.name||'🥊 UVC Fight Night',
  startsAt:override.startsAt||null,lockAt:override.lockAt||null,timezone:TZ,venue:override.venue||null,url,
  details:override.details||'Card forming — Admin/Founder builds it from rankings and callouts.'},
  matches:[],nextOrder:null,bye:null,at:new Date().toISOString()};}

function bracketPreview(){
 const plan=bracketPlan();
 const mk=(slot,round,a,b,heat,cardLabel)=>({slot,round,cardLabel:cardLabel||null,
  aId:a?.fighter?.id||null,bId:b?.fighter?.id||null,
  aName:a?.fighter?.name||a?.name||a,bName:b?.fighter?.name||b?.name||b,
  aSeed:a?.seed,bSeed:b?.seed,winnerId:null,winnerName:null,result:null,
  smoke:!!heat?.smoke,heat:heat?.heat||0,pressStake:heat?.pressStake||0,repOnLine:heat?.repOnLine||0});
 if(!plan.ok)return{matches:[],opening:[],qf:[],sf:[],final:[],bye:null,
  semifinalistIds:[],giftedGymIds:[],status:'preview',fighterCount:plan.seeded.length,
  matchCount:0,gymCount:0,winnerCount:0,loserCount:0,totalSigned:plan.totalSigned,
  jayIn:plan.jayIn,jayOut:plan.jayOut,substitution:plan.substitution||null};
 return{matches:plan.matches.map(mo=>({...mk(mo.slot,'CARD',mo.a,mo.b,mo.heat,mo.cardLabel),placement:mo.placement,substitution:!!mo.substitution,rankingScore:mo.rankingScore,placementScore:mo.placementScore})),
  opening:[],qf:[],sf:[],final:[],
  bye:plan.bye?{id:plan.bye.fighter.id,name:plan.bye.fighter.name,seed:plan.bye.seed,division:plan.bye.division,gifted:false}:null,
  semifinalistIds:[],giftedGymIds:[],status:'preview',fighterCount:plan.fighterCount,
  matchCount:plan.matchCount,gymCount:plan.gymCount,winnerCount:plan.winnerCount,
  loserCount:plan.loserCount,totalSigned:plan.totalSigned,jayIn:plan.jayIn,jayOut:plan.jayOut,substitution:plan.substitution||null};}

/* Live pacing: ONE fight at a time. Admin announces next fight (5-min
   countdown), runs it, replay goes prominent, then announce the next. */
function pacingHtml(opts){
 const {nextLabel,nextNames,lastResult,lastBoutId,nextAt,admin,announceAction,runAction,runLabel,doneText}=opts;
 const cd=nextAt?`<p class="gold-text" style="font-size:1.3rem"><b>⏳ Next fight in <span class="uvc-countdown" data-at="${esc(nextAt)}">--:--:--</span></b></p>
 <script>(function(){var el=document.currentScript.previousElementSibling.querySelector('.uvc-countdown');var at=new Date(el.dataset.at).getTime();
 function tick(){var d=Math.max(0,at-Date.now());var t=Math.ceil(d/1000);
 el.textContent=d<=0?'NOW — first bell!':Math.floor(t/3600)+':'+String(Math.floor(t%3600/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0');if(d>0)setTimeout(tick,500);}tick();})();</script>`:'';
 return `<div class="card gold" id="live-pacing"><h2>🔴 LIVE — fight by fight</h2><p>${watchButtonsHtml(opts.watchKind||'saturday',null)}</p>
 ${lastResult?`<p><b>🥊 Just finished — no spoilers.</b></p>${lastBoutId?`<p>${watchButtonsHtml(opts.watchKind||'saturday',{result:lastResult,boutId:lastBoutId})}</p><details><summary>Reveal result</summary><p>${esc(lastResult)}</p></details>`:''}`:''}
 ${nextLabel?`<p style="font-size:1.15rem"><b>Next up: ${esc(nextLabel)}</b>${nextNames?' — '+esc(nextNames):''}</p>${cd}
 <p class="muted">One fight at a time. Watch the replay, talk it up in Discord, then the next bell.</p>
 ${admin?`<form method="post" action="${announceAction}" class="inline"><button class="btn small ghost">📣 Announce next fight (5-min countdown)</button></form>
 <form method="post" action="${runAction}" class="inline"><button class="btn small red">▶ Run this ONE fight: ${esc(runLabel||nextLabel)}</button></form>`:''}`
 :`<p><b>${esc(doneText||'All fights complete.')}</b></p>`}
 </div>`;}
function lastBracketMatch(br){const done=bracketMatches(br).filter(m=>m.result);return done[done.length-1]||null;}

function bracketTreeHtml(brIn,mini=false,user=null){const br=brIn||bracketPreview();
 const giftedIds=new Set([...(br.giftedGymIds||[]),...(br.semifinalistIds||[])]);
 const fighter=(m,id,name)=>{const f=id?db.fighters.find(x=>x.id===id):db.fighters.find(x=>x.name===name);
  const won=m&&m.winnerId&&id&&m.winnerId===id, lost=m&&m.winnerId&&id&&m.winnerId!==id;
  const gifted=f&&(f.giftedGym||giftedIds.has(f.id));
  return `<div class="bt-fighter ${won?'bt-win':lost?'bt-lose':''}"><b>${won?'✅ ':''}${esc(f?.name||name||'TBD')}</b>
  <small>${f?`${esc(f.division)} · ${splitRecordText(f)} · ${esc(f.style||'')}`:'TBD'}</small>
  ${gifted?'<br><span class="bt-badge">🏟️ GIFTED GYM</span>':''}${won?'<br><span class="bt-badge">🏆 WINNER</span>':''}</div>`;};
 const match=m=>{const pA=db.fighters.find(f=>f.id===m.aId),pB=db.fighters.find(f=>f.id===m.bId);
  return `<div class="bt-match"><div class="bt-slot">${esc(m.slot)}${m.cardLabel?' · '+esc(m.cardLabel):''} · win = gifted gym</div>
  ${m.substitution?'<div class="bt-badges"><span class="bt-badge">🔁 SUBSTITUTION — Jay\'s spot, David Pearcy in</span></div>':''}${smokeBadgeHtml(pairHeat(m.aId,m.bId,m.aName,m.bName))}${repOnLineHtml(pairHeat(m.aId,m.bId,m.aName,m.bName))}
  ${fighter(m,m.aId,m.aName)}<div class="bt-vs">VS</div>${fighter(m,m.bId,m.bName)}
  ${m.result?`<div class="bt-result">${esc(m.result)}${m.boutId?`<br><a class="btn small red" href="/replay/${m.boutId}">▶ Watch replay</a>`:''}</div>`:predictHtml(pA,pB,user,mini?'/card':'/bracket')}</div>`;};
 const gymTotal=br.gymCount??((br.matches||[]).length+(br.bye?1:0));
 const byeHtml=br.bye?`<div class="bt-match"><div class="bt-slot">BYE · odd field · ${br.bye.gifted?'gifted gym':ordinal(gymTotal)+' gym recipient'}</div>
  ${fighter(null,br.bye.id,br.bye.name)}
  <div class="bt-result">${br.bye.gifted?'🏟️ Gym gifted.':'No fight needed tonight — gifted the '+ordinal(gymTotal)+' gym when the card completes.'}</div></div>`:'';
 const ms=br.matches||[];
 return `${BRACKET_CSS}<div class="bt-wrap ${mini?'bt-mini':''}"><div class="bt">
  <div class="bt-col"><h3>🥊 ${br.matchCount??ms.length} fight${(br.matchCount??ms.length)===1?'':'s'}${br.bye?' + bye':''} · win = gym</h3>
  ${ms.map(match).join('')}${byeHtml}${!ms.length&&!br.bye?'<p class="muted">Card forms once fighters sign.</p>':''}</div></div></div>
 <p class="muted">🔥 Smoke first. Rankings fill the rest. Rep on the line sets the order — main event last. No champion. Just keys. 🔑</p>`;}

function bracketMatchHtml(m){
 const A=db.fighters.find(f=>f.id===m.aId),B=db.fighters.find(f=>f.id===m.bId);
 const rw=BRACKET_REWARDS[m.round];
 const side=(f,name)=>f?`<b>${esc(f.name)}</b> <span class="muted">${esc(f.division)} · ${splitRecordText(f)} · ${f.energy??100}% energy${f.giftedGym?' · 🏟️ gifted gym':''}</span>`
  :`<b>${esc(name||'TBD')}</b> <span class="muted">TBD</span>`;
 return `<div class="card"><p class="eyebrow">${esc(m.slot)}${m.cardLabel?' · '+esc(m.cardLabel):''} · ${rw.label} · ${money(rw.show)} show / ${money(rw.win)} win</p>
 ${m.substitution?'<div class="bt-badges"><span class="bt-badge">🔁 SUBSTITUTION — Jay\'s spot, David Pearcy in</span></div>':''}${smokeBadgeHtml(pairHeat(m.aId,m.bId,m.aName,m.bName))}${repOnLineHtml(pairHeat(m.aId,m.bId,m.aName,m.bName))}
 <p>${side(A,m.aName)}<br><span class="vs-sm">VS</span><br>${side(B,m.bName)}</p>
 ${m.result?`<p>${esc(m.result)}</p><p class="muted">🏆 Winner: <b>${esc(m.winnerName||'')}</b>${m.tiebreak?' (tiebreak)':''} · Energy after: ${A?esc(A.name)+' '+(m.energyAfter?.[A.id]??'')+'%':''} ${B?'· '+esc(B.name)+' '+(m.energyAfter?.[B.id]??'')+'%':''}</p>
 ${m.boutId?`<p><a class="btn small" href="/replay/${m.boutId}">▶ View Replay</a></p>`:''}`
 :`<p class="muted">${A&&B?'Winner is gifted a gym. Weight class kept where possible; open weight only where unavoidable.':'Waiting to be booked.'}</p>`}
 </div>`;
}

/* Persistent fight history + replay. Every bout stores commentary events,
   stats and scorecards; older bouts without events show the summary only. */
const boutLevelLabel=b=>{const base={regional:'Regional',invitational:'Invitational',bracket:'Christmas Card',saturday:'Saturday Beef',wednesday:'Wednesday Grind',callout:'Midweek Smoke',pro:'Pro','gym-draft':'Gym Draft'}[b.kind]||'Pro';const cls=b.recordClass||classifyStoredBout(b);return cls==='amateur'?((b.kind==='saturday'||b.kind==='wednesday')?'Regional Undercard · Amateur':base+' · Amateur'):base+' · Pro';};
const boutHasReplay=b=>Array.isArray(b.events)&&b.events.length>0;
function boutListItem(b){
 const when=b.at?new Date(b.at).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}):'';
 const method=b.method||(b.finish?b.finish.method:'Decision');
 return `<div class="slotrow" style="align-items:flex-start;gap:10px"><span>${chip(boutLevelLabel(b),(b.recordClass||classifyStoredBout(b))==='amateur'?'':'gold')} <span class="muted">${when} · ${esc(method)}${b.division?' · '+esc(b.division):''}${typeof b.eloDelta==='number'?' · Elo '+(b.eloDelta>=0?'+':'')+b.eloDelta:''}</span><br>${esc(b.summary||'')}</span>${boutHasReplay(b)?`<a class="btn small" href="/replay/${b.id}">▶ View Replay</a>`:'<span class="muted">Summary only</span>'}</div>`;
}
function fightHistoryHtml(fighterId,limit=20){
 const list=db.bouts.filter(b=>b.fighterId===fighterId).slice(0,limit);
 return list.length?list.map(boutListItem).join(''):empty('🥊','No bouts yet','Book a Regional walk-on and make your debut.');
}
function dedupedBouts(){
 const seen=new Set(),out=[];
 for(const b of db.bouts||[]){
  const key=b.fightKey||(b.at&&b.fighterName&&b.opponentName?[b.fighterName,b.opponentName].sort().join('|')+'|'+String(b.at).slice(0,16):'id'+b.id);
  if(seen.has(key))continue;seen.add(key);out.push(b);}
 return out;}
function recentResultsHtml(limit=10){
 const out=dedupedBouts().slice(0,limit);
 return out.length?out.map(boutListItem).join(''):empty('🥊','No results yet','First completed fight lands here with a full replay.');
}
/* ---------- Archive: past cards + all results, own section ----------
   Jay, Dec 25: past results/cards get their own section so mobile
   and desktop nav stay clean. The Card tab is the NEXT card only;
   Christmas, finished Wed/Sat cards and every result live here.
   Completed cards snapshot into db.cardArchive on completion and
   again before any rebuild replaces them; older history is
   derived from stored bouts so nothing already run is lost. */
function archiveCompletedCard(card,kind){
 if(!card||!(card.bouts||[]).some(bt=>bt.result))return null;
 db.cardArchive=db.cardArchive||[];
 const day=kind||card.kind||card.day||'saturday';
 const label=day==='wednesday'?'Wednesday Grind':day==='callout'?'Midweek Smoke':'Saturday Beef';
 const bouts=card.bouts.map(bt=>{const a=db.fighters.find(f=>f.id===bt.aId),b=db.fighters.find(f=>f.id===bt.bId);
  return{slot:bt.slot||'Bout',aId:bt.aId,bId:bt.bId,
   aName:a?.name||bt.aName||'TBA',bName:b?.name||bt.bName||'TBA',
   division:bt.division||a?.division||b?.division||null,level:bt.level||null,
   proRegional:!!bt.proRegional,result:bt.result||null,boutId:bt.boutId||null,
   winnerId:bt.winnerId||null,winnerName:bt.winnerName||null,at:bt.at||null};});
 const key=day+'|'+(card.overallWeek||'')+'|'+bouts.map(x=>x.boutId||x.aName+'v'+x.bName).join(',');
 const entry={key,kind:day,label:(card.season&&card.week?`Season ${card.season} Week ${card.week} · `:'')+label,
  season:card.season||null,week:card.week||null,overallWeek:card.overallWeek||null,
  status:card.status||'complete',scheduledAt:card.scheduledAt||null,
  completedAt:card.completedAt||bouts.map(x=>x.at).filter(Boolean).sort().pop()||null,
  bouts,viewershipArchive:card.viewershipArchive||null,
  archivedAt:new Date().toISOString()};
 const i=db.cardArchive.findIndex(x=>x.key===key);
 if(i>=0)db.cardArchive[i]=entry;else db.cardArchive.unshift(entry);
 db.cardArchive=db.cardArchive.slice(0,100);
 return entry;}
function pastCards(){
 const cards=[];
 const br=db.bracket;
 if(br&&(br.status==='complete'||bracketMatches(br).some(m=>m.result))){
  const sum=christmasCardSummary();
  cards.push({key:'christmas-2026',kind:'bracket',
   label:'🎄 Christmas Card — Week 0 · '+sum.winnerCount+' Winners · '+sum.gymCount+' Gyms',
   completedAt:br.completedAt||null,href:'/bracket',hrefLabel:'Full Christmas card',
   bouts:bracketMatches(br).filter(m=>m.result).map(m=>({slot:m.slot,
    aName:db.fighters.find(f=>f.id===m.aId)?.name||m.aName||'TBA',
    bName:db.fighters.find(f=>f.id===m.bId)?.name||m.bName||'TBA',
    result:m.result,boutId:m.boutId||null,at:m.at||null}))});}
 for(const c of db.cardArchive||[])cards.push(c);
 /* Live card objects that finished but were never snapshotted
    (pre-archive history) still show as past cards. */
 for(const[card,kind]of[[db.card,'saturday'],[db.wednesdayCard,'wednesday'],[db.midweekCard,'callout']]){
  if(!card||card.status!=='complete'||!(card.bouts||[]).some(bt=>bt.result))continue;
  const key=kind+'|'+(card.overallWeek||'');
  if(cards.some(c=>c.kind===kind&&(c.overallWeek||'')===(card.overallWeek||'')))continue;
  cards.push({key,kind,label:(card.season&&card.week?`Season ${card.season} Week ${card.week} · `:'')
   +(kind==='wednesday'?'Wednesday Grind':kind==='callout'?'Midweek Smoke':'Saturday Beef'),
   season:card.season||null,week:card.week||null,overallWeek:card.overallWeek||null,
   completedAt:card.completedAt||null,
   bouts:card.bouts.filter(bt=>bt.result).map(bt=>({slot:bt.slot,
    aName:db.fighters.find(f=>f.id===bt.aId)?.name||'TBA',
    bName:db.fighters.find(f=>f.id===bt.bId)?.name||'TBA',
    result:bt.result,boutId:bt.boutId||null,at:bt.at||null}))});}
 /* Derived groups for card bouts run before snapshots existed. */
 const groups=new Map();
 for(const b of dedupedBouts()){
  if(!['saturday','wednesday','callout','invitational','gym-tournament'].includes(b.kind))continue;
  const gk=b.kind+'|'+(b.overallWeek||String(b.at||'').slice(0,10));
  if(cards.some(c=>c.kind===b.kind&&b.overallWeek&&(c.overallWeek||'')===b.overallWeek))continue;
  if(!groups.has(gk))groups.set(gk,{key:'derived-'+gk,kind:b.kind,overallWeek:b.overallWeek||null,
   label:({saturday:'Saturday Beef',wednesday:'Wednesday Grind',callout:'Midweek Smoke',
    invitational:'Invitational','gym-tournament':'Gym Wars Final Four'}[b.kind]||'Card')
    +(b.overallWeek?' · Fight Week '+b.overallWeek:''),
   completedAt:b.at||null,bouts:[]});
  const g=groups.get(gk);
  g.bouts.push({slot:boutLevelLabel(b),aName:b.fighterName,bName:b.opponentName,
   result:b.summary,boutId:b.id,at:b.at||null});
  if(b.at&&(!g.completedAt||b.at>g.completedAt))g.completedAt=b.at;}
 cards.push(...groups.values());
 return cards.sort((a,b)=>String(b.completedAt||'').localeCompare(String(a.completedAt||'')));}
function archivePageHtml(user,url){
 const view=url.searchParams.get('view')==='results'?'results':'cards';
 const kindF=['all','pro','amateur','bracket','saturday','wednesday','regional','callout'].includes(url.searchParams.get('kind'))?url.searchParams.get('kind'):'all';
 const tab=(v,label)=>`<a class="btn${view===v?'':' ghost'}" href="/archive?view=${v}">${label}</a>`;
 const chipF=(k,label)=>`<a class="btn small${kindF===k?'':' ghost'}" href="/archive?view=results&kind=${k}">${label}</a>`;
 let body='';
 if(view==='cards'){
  const cards=pastCards();
  body=cards.length?cards.map(c=>`<section class="card"><h3>${esc(c.label)}</h3>
   <p class="muted">${c.completedAt?'Completed '+esc(new Date(c.completedAt).toLocaleString('en-US',{timeZone:TZ,month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}))+' CT · ':''}${c.bouts.length} bout${c.bouts.length===1?'':'s'}${c.viewershipArchive?' · 👀 '+c.viewershipArchive.views+' unique viewers · 🔮 '+(c.viewershipArchive.engagement?.predictions||0)+' bets · 📣 '+(c.viewershipArchive.engagement?.reactions||0)+' reactions (that card only, reset since)':''}${c.href?` · <a href="${c.href}">${esc(c.hrefLabel||'Open')}</a>`:''}</p>
   ${c.bouts.map(bt=>`<div class="slotrow" style="align-items:flex-start;gap:10px"><span><b>${esc(bt.slot||'Bout')}</b> · ${esc(bt.aName)} vs ${esc(bt.bName)}${bt.result?`<br><span class="muted">${esc(bt.result)}</span>`:''}</span>${bt.boutId?`<a class="btn small red" href="/replay/${bt.boutId}">▶ Replay</a>`:''}</div>`).join('')}
   </section>`).join('')
   :empty('🗄️','No past cards yet','The first completed card lands here with every result and replay.');
 }else{
  const all=dedupedBouts().filter(b=>{
   const cls=b.recordClass||classifyStoredBout(b);
   if(kindF==='all')return true;
   if(kindF==='pro')return cls==='pro';
   if(kindF==='amateur')return cls==='amateur';
   return b.kind===kindF;});
  body=`<div style="display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px">${chipF('all','All results')}${chipF('pro','🥊 Pro')}${chipF('amateur','🥋 Amateur')}${chipF('bracket','🎄 Christmas')}${chipF('saturday','🔥 Saturday')}${chipF('wednesday','⚙️ Wednesday')}${chipF('regional','Regional')}${chipF('callout','Smoke')}</div>
  <section class="card"><h3>${all.length} result${all.length===1?'':'s'}</h3>
  ${all.length?all.slice(0,100).map(boutListItem).join(''):empty('🥊','No results in this filter','Try another filter — every completed fight is archived here.')}
  ${all.length>100?'<p class="muted">Showing the latest 100. Fighter profiles carry full fight history.</p>':''}</section>`;
 }
 return `<h1 class="page-title">🗄️ Archive</h1>
 <p class="lead">Past cards. Every result. Replays.</p>
 <div style="display:flex;flex-wrap:wrap;gap:10px;margin:14px 0">${tab('cards','🃏 Past Cards')}${tab('results','🥊 All Results')}</div>
 ${body}`;}
function maybeQueueArchiveRankingsAnnouncement(){
 db.settings=db.settings||{};
 if(db.settings.archiveRankingsAnnouncedAt)return false;
 db.settings.archiveRankingsAnnouncedAt=new Date().toISOString();
 wire(`🗄️ ARCHIVE LIVE — past cards + results: /archive`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='archive-rankings-title-path';}
 saveDB();return true;}

/* ---------- fight viewing: tale of the tape, walkouts, predictions,
   crowd reactions, hype, next-fight countdown ---------- */
const predictKey=(aId,bId)=>aId&&bId?`f:${aId}v${bId}`:null;
function predictionCounts(key){const m=(db.predictions||{})[key]||{};let a=0,b=0,stakeA=0,stakeB=0;
 for(const v of Object.values(m)){const e=betEntry(v);if(!e)continue;
  if(e.pick==='a'){a++;stakeA+=e.stake||0;}else if(e.pick==='b'){b++;stakeB+=e.stake||0;}}
 return{a,b,total:a+b,stakeA,stakeB,staked:stakeA+stakeB};}
function predictHtml(a,b,user,back,card){
 if(!a||!b||!a.id||!b.id)return'';
 const key=card?scopedPredictKey(card,a.id,b.id):predictKey(a.id,b.id),c=predictionCounts(key);
 const pa=c.total?Math.round(c.a/c.total*100):50;
 const mine=user?betEntry((db.predictions||{})[key]?.[user.id]):null;
 const head=`<div class="predict"><b>🎲 Bet FXP</b> <span class="muted">${c.total} bet${c.total===1?'':'s'} · ${c.staked} FXP staked · win <b>2x</b> · lose to League</span><div class="hypebar"><i style="width:${pa}%"></i></div>`;
 if(!card)return head+`<div class="predict-btns"><span class="chip">${esc(a.name)} ${pa}%</span><span class="chip">${esc(b.name)} ${100-pa}%</span></div></div>`;
 if(!user)return head+`<p class="sub-tight"><a href="/login">Sign in</a> to bet. FXP balance required.</p><div class="predict-btns"><span class="chip">${esc(a.name)} ${pa}% · ${c.stakeA} FXP</span><span class="chip">${esc(b.name)} ${100-pa}% · ${c.stakeB} FXP</span></div></div>`;
 const me=fighterOf(user),bal=me?(me.fxp||0):0,available=bal+(mine?.stake||0);
 const def=FXP_BET_STAKES.includes(mine?.stake)?mine.stake:(available>=2?2:1);
 const stakePills=FXP_BET_STAKES.map(v=>`<label><input type="radio" name="stake" value="${v}" ${v===def?'checked':''} ${v>available?'disabled':''}><span>${v} FXP</span></label>`).join('');
 const pickBtn=(pick,f,pct,staked)=>`<button class="btn ${mine?.pick===pick?'red':'ghost'}" name="pick" value="${pick}" ${!me||available<1?'disabled':''}>${mine?.pick===pick?'✅ ':''}${esc(f.name)}<br><small>${pct}% · ${staked} FXP on them</small></button>`;
 return head+`<p class="sub-tight">Balance <b>${bal} FXP</b>${mine?mine.stake?` · your bet: <b>${mine.stake} FXP</b> on ${esc(mine.pick==='a'?a.name:b.name)} — change it and the old stake moves with you`:` · your old free pick rides free — stake FXP to make it count`:me?'':' · create a fighter to bet'}</p>
 <form method="post" action="/predict"><input type="hidden" name="key" value="${key}"><input type="hidden" name="back" value="${esc(back||'/card')}">
 <div class="stake-pills" role="radiogroup" aria-label="FXP stake">${stakePills}</div>
 <div class="predict-btns">${pickBtn('a',a,pa,c.stakeA)}${pickBtn('b',b,100-pa,c.stakeB)}</div>
 ${available<1?'<p class="sub-tight">No FXP, no bet. Earn it: Showdown, practice, fights.</p>':''}</form></div>`;}
function fightCarouselHtml(id,slides,count,label){
 if(!count)return slides;
 return `<div class="fight-carousel" data-carousel id="${id}"><div class="carousel-bar"><button type="button" class="btn ghost" data-carousel-prev aria-label="Previous fight">‹</button><b>${esc(label)} · <span data-carousel-count>1 / ${count}</span></b><button type="button" class="btn ghost" data-carousel-next aria-label="Next fight">›</button></div><p class="swipe-hint">Swipe fights → · stake FXP on each slide</p><div class="fight-track">${slides}</div><div class="carousel-dots" aria-hidden="true">${Array.from({length:count},(_,i)=>`<i class="${i?'':'on'}"></i>`).join('')}</div></div>`;}
const REACTION_EMOJI=['🔥','😱','👏','💥'];
const reactionCounts=key=>(db.reactions||{})[key]||{};
function reactHtml(key,user,back){const c=reactionCounts(key);
 const total=REACTION_EMOJI.reduce((s,e)=>s+(c[e]||0),0);
 return `<div class="reactions"><b>📣 Crowd reactions</b> <span class="muted">${total} total${user?'':' · sign in to react'}</span> ${REACTION_EMOJI.map(e=>user?`<form method="post" action="/react" class="inline"><input type="hidden" name="key" value="${esc(key)}"><input type="hidden" name="emoji" value="${e}"><input type="hidden" name="back" value="${esc(back||'/card')}"><button class="btn small ghost">${e} ${c[e]||0}</button></form>`:`<span class="chip">${e} ${c[e]||0}</span>`).join(' ')}</div>`;}
function hypeHtml(key,viewers,card){
 /* Hype is THIS card only: its reactions, its bets, its live
    viewers. Past cards never inflate it. */
 const eng=card?cardEngagementCounts(card)
  :{reactions:REACTION_EMOJI.reduce((s,e)=>s+((reactionCounts(key)||{})[e]||0),0),
    predictions:Object.values(db.predictions||{}).reduce((s,m)=>s+Object.keys(m||{}).length,0)};
 const hype=Math.min(100,Math.round(eng.reactions*4+eng.predictions*3+(viewers||0)*6));
 return `<div class="hype"><b>🔥 Hype meter ${hype}%</b><div class="hypebar hype-fire"><i style="width:${hype}%"></i></div><span class="muted">This card only — ${eng.reactions} reactions · ${eng.predictions} bets · ${viewers||0} live viewers. Hype, viewers, replays and bets reset every card; viewers earn both fighters PPV FXP win or lose — 1 / 5 / 10 by this card's unique viewers.</span></div>`;}
function taleTapeHtml(me,opp){
 const rec=f=>typeof f.wins==='number'?proRecordOf(f):'walk-on';
 const recAm=f=>typeof f.wins==='number'?amateurRecordOf(f):'walk-on';
 const frame=f=>f.height?`${Math.floor(f.height/12)}'${f.height%12}" / ${f.reach||'—'}" reach`:'—';
 const row=(label,fn)=>`<tr><td><b>${esc(String(fn(me)??'—'))}</b></td><th>${label}</th><td><b>${esc(String(fn(opp)??'—'))}</b></td></tr>`;
 return `<section class="tale-tape"><h2>📏 Tale of the tape</h2><div class="tablewrap"><table>
 <thead><tr><th>${esc(me.name||'Fighter')}</th><th>vs</th><th>${esc(opp.name||'Fighter')}</th></tr></thead>
 ${row('Pro Record',rec)}${row('Amateur Record',recAm)}${row('Division',f=>f.division||'Open weight')}${row('Style',f=>f.style||'—')}
 ${row('OVR',f=>f.ovr??'—')}${row('Elo',f=>f.elo??'—')}
 ${row('Rep',f=>f.reputation!=null?`${f.reputation} · ${repTier(f).name}`:'—')}
 ${row('Fans',f=>f.fans??'—')}${row('Height / reach',frame)}
 ${row('Weight',f=>f.weight?f.weight+' lb'+(weightDeltaLb(f)?' ('+(weightDeltaLb(f)>0?'+':'')+weightDeltaLb(f)+' vs base · STR '+(weightMods(f).strength>0?'+':'')+weightMods(f).strength+' · CARDIO '+(weightMods(f).cardio>0?'+':'')+weightMods(f).cardio+')':' (at base)'):'—')}
 ${row('Gym',f=>f.gymId?gymOf(f).name:'Independent')}
 </table></div></section>`;}
function walkoutHtml(me,opp){
 const side=f=>`<div class="walkout-side"><p class="eyebrow">🎵 ${esc(repTier(f).walkout)}</p><b>${esc(f.name)}</b><span>${esc(f.walkoutSong||'House walkout — no song picked yet')}</span><span class="muted">⭐ ${f.reputation||0} Rep · 👥 ${f.fans||0} Fans</span></div>`;
 return `<section class="walkouts"><h2>🚶 Walkouts</h2><div class="walkout-grid">${side(me)}<div class="vs">VS</div>${side(opp)}</div><p class="muted" style="text-align:center">Lights down. Songs up. Then the bell — nothing spoils before it.</p></section>`;}
function nextFightHtml(){
 const br=db.bracket,card=db.card;
 const nx=(br&&nextBracketMatch(br))||((card?.bouts||[]).find(bt=>!bt.result&&bt.aId&&bt.bId));
 if(!nx)return `<p class="muted">📺 Next fight: card complete or forming — watch the <a href="/card">Card tab</a>.</p>`;
 const a=db.fighters.find(f=>f.id===nx.aId)?.name||nx.aName||'TBA';
 const b=db.fighters.find(f=>f.id===nx.bId)?.name||nx.bName||'TBA';
 const at=(br&&nextBracketMatch(br)?br.nextFightAt:card?.nextFightAt)||null;
 return `<div class="next-fight"><b>⏭️ Next up: ${esc(nx.slot)} — ${esc(a)} vs ${esc(b)}</b>${at?` <span class="uvc-countdown" data-at="${esc(at)}">--:--:--</span><script>(function(){var el=document.currentScript.previousElementSibling;var t=new Date(el.dataset.at).getTime();function tick(){var d=Math.max(0,t-Date.now());var sec=Math.ceil(d/1000);el.textContent=d<=0?'· NOW — first bell!':'· in '+Math.floor(sec/3600)+':'+String(Math.floor(sec%3600/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0');if(d>0)setTimeout(tick,500);}tick();})();</script>`:' <span class="muted">· countdown starts when Admin announces it</span>'} <a class="btn small" href="/card">Card tab</a></div>`;}
function boutPage(user,title,summary,r,me,opp,opts={}){
 const meName=typeof me==='string'?me:me.name,oppName=typeof opp==='string'?opp:opp.name;
 const meF=typeof me==='string'?{name:me}:me,oppF=typeof opp==='string'?{name:opp}:opp;
 const statRow=(label,i)=>{const a=r.stats?.[0],b=r.stats?.[1];if(!a||!b)return'';
  const va=i==='controlSec'?fmtControl(a[i]):a[i],vb=i==='controlSec'?fmtControl(b[i]):b[i];
  return`<tr><td>${esc(meName)}</td><th>${label}</th><td>${esc(oppName)}</td></tr>
  <tr><td><b>${va}</b></td><td class="muted">${label==='Significant strikes'?'landed / attempted':''}</td><td><b>${vb}</b></td></tr>`;};
 const sigRow=r.stats?`<tr><td><b>${r.stats[0].sigLand}/${r.stats[0].sigAtt}</b></td><th>Significant strikes</th><td><b>${r.stats[1].sigLand}/${r.stats[1].sigAtt}</b></td></tr>
  <tr><td><b>${r.stats[0].tdLand}/${r.stats[0].tdAtt}</b></td><th>Takedowns</th><td><b>${r.stats[1].tdLand}/${r.stats[1].tdAtt}</b></td></tr>
  <tr><td><b>${fmtControl(r.stats[0].controlSec)}</b></td><th>Control time</th><td><b>${fmtControl(r.stats[1].controlSec)}</b></td></tr>
  <tr><td><b>${r.stats[0].activeControlSec!=null?fmtControl(r.stats[0].activeControlSec):'—'}</b></td><th>Active control (damage / advancement)</th><td><b>${r.stats[1].activeControlSec!=null?fmtControl(r.stats[1].activeControlSec):'—'}</b></td></tr>
  <tr><td><b>${r.stats[0].passiveControlSec!=null?fmtControl(r.stats[0].passiveControlSec):'—'}</b></td><th>Passive holding</th><td><b>${r.stats[1].passiveControlSec!=null?fmtControl(r.stats[1].passiveControlSec):'—'}</b></td></tr>
  <tr><td><b>${r.stats[0].advances??'—'}</b></td><th>Position advances</th><td><b>${r.stats[1].advances??'—'}</b></td></tr>
  <tr><td><b>${r.stats[0].subAtt}</b></td><th>Submission attempts</th><td><b>${r.stats[1].subAtt}</b></td></tr>
  <tr><td><b>${r.stats[0].kd}</b></td><th>Knockdowns</th><td><b>${r.stats[1].kd}</b></td></tr>`:'';
 const replayData=JSON.stringify(r.events||[]).replace(/</g,'\\u003c');
 return layout(title,user,`<div class="card hero-card"><p class="eyebrow">${esc(title)}</p><h1>${esc(meName)} vs ${esc(oppName)}</h1>
 ${opts.beta?`<p style="text-align:center"><b style="background:#c8102e;color:#fff;padding:.35rem .8rem;border-radius:999px">${BETA_TEST_LABEL} — never shared public · no record, purse, Rep, wire or Discord</b></p>`:''}
 ${opts.spar?`<p style="text-align:center"><b style="background:#1450b4;color:#fff;padding:.35rem .8rem;border-radius:999px">🥊 GYM SPARRING — gym-only replay · controlled rounds · NO record, Elo, purse, Rep, Fans or contract burn</b></p>
 <p style="text-align:center" class="muted">${esc(opts.sparNote||'Daily practice in the gym: small banked gains, energy spent, bragging rights only.')}</p>`:''}
 <p style="text-align:center" class="muted">▶ Replay runs <b>exchange by exchange</b> — step through it or press play. Result, scorecards and stats stay hidden until you finish or open the spoiler. Three independent judges, 10-Point Must: only 10-9, 10-8 or 10-7 — no even rounds. Plan A effective striking/grappling first — active control (top damage, advancement, sub danger) scores inside Plan A, passive holding barely counts — then aggressiveness, then area control; a knockdown is damage only, never automatic 10-8.</p>
 ${walkoutHtml(meF,oppF)}${taleTapeHtml(meF,oppF)}
 ${r.events&&r.events.length?`<section class="replay" id="fightReplay">
  <div class="replay-stage">
   <div class="replay-fighter" id="replayMe">${pixelSVG(meF,170)}<b>${esc(meName)}</b></div>
   <div class="replay-center"><div class="replay-clock" id="rpClock">R1 5:00</div>
   <div class="replay-state" id="rpState">distance</div>
   <p class="muted" style="margin:.3rem 0 0">Momentum</p><div class="momentum"><i id="rpMomentum" style="width:50%"></i></div>
   <p class="muted" id="rpProgress">Exchange 0 / ${(r.events||[]).length}</p>
   <div class="replay-controls">
    <button class="btn small ghost" id="rpPrev" type="button">⏮ Prev exchange</button>
    <button class="btn small red" id="rpPlay" type="button">▶ Play</button>
    <button class="btn small ghost" id="rpNext" type="button">Next exchange ⏭</button>
    <button class="btn small ghost" id="rpRestart" type="button">↻ Restart</button>
    <button class="btn small gold" id="rpFinish" type="button" hidden>🎬 Finish replay (slow-mo)</button>
    <label>Speed <select id="rpSpeed"><option value="0.5">0.5x</option><option value="1" selected>1x</option><option value="2">2x</option><option value="4">4x</option></select></label>
   </div></div>
   <div class="replay-fighter" id="replayOpp">${pixelSVG(oppF,170)}<b>${esc(oppName)}</b></div>
  </div>

  <div class="broadcast-hud" aria-label="Broadcast HUD">
   <div class="hud-side"><b>${esc(meName)}</b> <span class="kd-lights" id="kdMe" title="Knockdowns">○○○</span>
    <label>Health <span id="hpMeTxt">100</span></label><div class="hudbar hp"><i id="hpMe" style="width:100%"></i></div>
    <label>Stamina <span id="stMeTxt">100</span></label><div class="hudbar st"><i id="stMe" style="width:100%"></i></div>
    <p class="hud-counters" id="cntMe">Sig 0/0 · TD 0/0 · Sub 0 · Ctrl 0:00</p></div>
   <div class="hud-mid"><b>📣 Crowd</b><div class="hypebar hype-fire"><i id="rpCrowd" style="width:20%"></i></div><span class="muted" id="rpCrowdTxt">settling in</span></div>
   <div class="hud-side"><b>${esc(oppName)}</b> <span class="kd-lights" id="kdOpp" title="Knockdowns">○○○</span>
    <label>Health <span id="hpOppTxt">100</span></label><div class="hudbar hp"><i id="hpOpp" style="width:100%"></i></div>
    <label>Stamina <span id="stOppTxt">100</span></label><div class="hudbar st"><i id="stOpp" style="width:100%"></i></div>
    <p class="hud-counters" id="cntOpp">Sig 0/0 · TD 0/0 · Sub 0 · Ctrl 0:00</p></div>
  </div>
  <div class="replay-feed" id="rpFeed" style="max-height:320px;overflow:auto"><p class="muted">Press ▶ Play or step exchange by exchange. Nothing spoils ahead — rounds reveal as they happen.</p></div>
 </section>
 <script>(function(){var events=${replayData};var i=0,timer=null,momentum=50,lastRound=0,crowd=20,finishIdx=-1;
 var feed=document.getElementById('rpFeed'),clock=document.getElementById('rpClock'),stateEl=document.getElementById('rpState'),
 bar=document.getElementById('rpMomentum'),play=document.getElementById('rpPlay'),prog=document.getElementById('rpProgress'),
 speedEl=document.getElementById('rpSpeed'),me=document.getElementById('replayMe'),opp=document.getElementById('replayOpp'),
 finishBtn=document.getElementById('rpFinish');
 var stateClass={distance:'st-distance',pocket:'st-pocket',clinch:'st-clinch',cage:'st-clinch',top:'st-ground',guard:'st-ground',mount:'st-ground',back:'st-ground',scramble:'st-scramble',corner:'st-corner'};
 var kindLabel={knockdown:'💥 KNOCKDOWN',finish:'🏁 FINISH',wobble:'😱 WOBBLED',sub:'🐍 SUB THREAT',takedown:'🤼 TAKEDOWN',power:'💥 POWER',counter:'⚡ COUNTER',corner:'🪑 CORNER',foul:'⚠️ FOUL',round:'🔔 BELL'};
 var crowdLine={knockdown:'📣 The crowd is on its feet!',finish:'📣 Pandemonium in the arena!',wobble:'📣 A gasp rolls through the crowd!',sub:'📣 The crowd holds its breath…',power:'📣 Oohs from the crowd on that one.'};
 function blank(){return{health:100,stamina:100,kd:0,sigLand:0,sigAtt:0,tdLand:0,tdAtt:0,subAtt:0,controlSec:0,activeControlSec:0};}
 var counts=[blank(),blank()];
 function fmtCtrl(s){return Math.floor(s/60)+':'+String(Math.round(s%60)).padStart(2,'0');}
 function kdLights(n){return '●'.repeat(Math.min(3,n))+'○'.repeat(Math.max(0,3-n));}
 function paintHud(){
  [['Me',0],['Opp',1]].forEach(function(pair){var c=counts[pair[1]],s=pair[0];
   document.getElementById('hp'+s).style.width=c.health+'%';
   document.getElementById('hp'+s+'Txt').textContent=c.health;
   document.getElementById('st'+s).style.width=c.stamina+'%';
   document.getElementById('st'+s+'Txt').textContent=c.stamina;
   document.getElementById('kd'+s).textContent=kdLights(c.kd);
   document.getElementById('cnt'+s).textContent='Sig '+c.sigLand+'/'+c.sigAtt+' · TD '+c.tdLand+'/'+c.tdAtt+' · Sub '+c.subAtt+' · Ctrl '+fmtCtrl(c.controlSec)+' (act '+fmtCtrl(c.activeControlSec||0)+')';});
  document.getElementById('rpCrowd').style.width=crowd+'%';
  document.getElementById('rpCrowdTxt').textContent=crowd>=85?'deafening':crowd>=65?'roaring':crowd>=45?'buzzing':crowd>=30?'warming up':'settling in';}
 function derive(e){
  if(e.hud&&e.hud.length===2){counts=e.hud.map(function(h){return{health:h.health,stamina:h.stamina,kd:h.kd,sigLand:h.sigLand,sigAtt:h.sigAtt,tdLand:h.tdLand,tdAtt:h.tdAtt,subAtt:h.subAtt,controlSec:h.controlSec,activeControlSec:h.activeControlSec||0};});return;}
  /* Legacy bouts without HUD snapshots: estimate from exchange kinds. */
  if(e.side===0||e.side===1){var a=counts[e.side],d=counts[1-e.side];
   if(e.kind==='strike'||e.kind==='power'||e.kind==='counter'){a.sigLand+=e.kind==='power'?2:1;a.sigAtt+=e.kind==='power'?3:2;d.health=Math.max(0,d.health-(e.kind==='power'?5:3));a.stamina=Math.max(4,a.stamina-1);}
   if(e.kind==='takedown'){a.tdAtt++;a.tdLand++;a.controlSec+=15;}
   if(e.kind==='sub')a.subAtt++;
   if(e.kind==='wobble')d.health=Math.max(0,d.health-9);
   if(e.kind==='knockdown'){a.kd++;d.health=Math.max(0,d.health-18);}
   if(e.kind==='finish')d.health=Math.max(0,d.health-25);}}
 function render(e){clock.textContent='R'+e.round+' '+e.clockFmt;stateEl.textContent=e.state;
  if(e.side===0)momentum=Math.min(96,momentum+4);else if(e.side===1)momentum=Math.max(4,momentum-4);
  if(e.kind==='knockdown')momentum=e.side===0?Math.min(97,momentum+16):Math.max(3,momentum-16);
  bar.style.width=momentum+'%';
  crowd=Math.max(15,Math.min(100,crowd+(e.kind==='finish'?45:e.kind==='knockdown'?30:e.kind==='wobble'||e.kind==='sub'?18:e.kind==='power'?8:-1)));
  derive(e);paintHud();
  [me,opp].forEach(function(el){el.className='replay-fighter '+(stateClass[e.state]||'');});
  if(e.side===0)me.classList.add('acting');if(e.side===1)opp.classList.add('acting');
  if(e.kind==='knockdown')(e.side===0?opp:me).classList.add('dropped');
  if(e.kind==='finish'){finishIdx=i-1;(e.side===0?opp:me).classList.add('finished');}
  if(i===1)feed.innerHTML='';
  if(e.round!==lastRound){if(lastRound>0&&e.kind!=='corner'){var cb=document.createElement('p');cb.className='corner';cb.innerHTML='<b>🪑 Corner break</b> — ice, water, instructions. Cards stay sealed.';feed.appendChild(cb);}
   lastRound=e.round;var h=document.createElement('p');h.innerHTML='<b>— ROUND '+e.round+' —</b>';feed.appendChild(h);}
  var p=document.createElement('p');
  if(e.kind==='corner')p.className='corner';if(e.kind==='finish')p.className='finish-line';
  p.innerHTML='<b>R'+e.round+' '+e.clockFmt+'</b> '+(kindLabel[e.kind]?'<b>'+kindLabel[e.kind]+'</b> ':'');
  p.appendChild(document.createTextNode(e.text));feed.appendChild(p);
  if(crowdLine[e.kind]){var cp=document.createElement('p');cp.className='crowd';cp.textContent=crowdLine[e.kind];feed.appendChild(cp);}
  feed.scrollTop=feed.scrollHeight;
  prog.textContent='Exchange '+i+' / '+events.length+' · Round '+e.round;}
 function reveal(){var d=document.getElementById('rpSpoiler');if(d){d.open=true;d.classList.add('revealed');}
  if(finishIdx>=0)finishBtn.hidden=false;}
 function rebuild(){feed.innerHTML='';momentum=50;lastRound=0;crowd=20;finishIdx=-1;counts=[blank(),blank()];finishBtn.hidden=true;paintHud();
  var target=i;i=0;
  if(!target){feed.innerHTML='<p class="muted">Press ▶ Play or step exchange by exchange. Walkouts done, tale of the tape read — bell next.</p>';prog.textContent='Exchange 0 / '+events.length;clock.textContent='R1 5:00';return;}
  while(i<target){i++;render(events[i-1]);}}
 function pause(){if(timer)clearTimeout(timer);timer=null;play.textContent=i>=events.length?'↻ Replay again':'▶ Play';}
 function step(){if(i>=events.length){pause();reveal();return;}
  i++;render(events[i-1]);
  if(i>=events.length){pause();reveal();return;}
  timer=setTimeout(step,1400/parseFloat(speedEl.value));}
 play.addEventListener('click',function(){if(timer){pause();return;}
  if(i>=events.length){i=0;rebuild();}
  play.textContent='⏸ Pause';step();});
 document.getElementById('rpNext').addEventListener('click',function(){pause();if(i<events.length){i++;render(events[i-1]);if(i>=events.length)reveal();}});
 document.getElementById('rpPrev').addEventListener('click',function(){pause();if(i>0){i--;rebuild();}});
 document.getElementById('rpRestart').addEventListener('click',function(){pause();i=0;rebuild();});
 finishBtn.addEventListener('click',function(){if(finishIdx<0)return;pause();speedEl.value='0.5';
  i=Math.max(0,finishIdx-3);rebuild();play.textContent='⏸ Pause';step();});
 speedEl.addEventListener('change',function(){if(timer){clearTimeout(timer);timer=setTimeout(step,1400/parseFloat(speedEl.value));}});
 paintHud();
 })();</script>`:'<p class="muted" style="text-align:center">Replay was not recorded for this older bout — result summary and scorecards below.</p>'}
 ${(opts.beta||opts.spar)?'':(opts.replayViewers?`<p class="muted">👀 ${opts.replayViewers} unique replay viewer${opts.replayViewers===1?'':'s'} — replay views count toward both fighters' viewer FXP, win or lose.</p>`:'')+reactHtml('replay:'+(r.boutId||'live'),user,r.boutId?'/replay/'+r.boutId:'/card')+nextFightHtml()}
 <details id="rpSpoiler"><summary><b>🏁 Result, scorecards &amp; stats (spoiler — opens when replay finishes)</b></summary>
 <p><b>${esc(summary)}</b></p>
 ${Array.isArray(r.scorecards)&&r.scorecards.length===3?`<h2>🧑‍⚖️ Official scorecards</h2>
 <div class="tablewrap"><table><tr><th>Judge</th>${r.rounds.filter(x=>x.completed!==false).map(x=>`<th>R${x.round}</th>`).join('')}<th>Total</th></tr>
 ${r.scorecards.map(c=>`<tr><td>${esc(c.judge)}</td>${(c.rounds||[]).map(sc=>`<td>${sc[0]}-${sc[1]}</td>`).join('')}<td><b>${c.total[0]}-${c.total[1]}</b></td></tr>`).join('')}
 </table></div>
 <p class="muted">${esc(meName)} vs ${esc(oppName)} · ${r.finish?'Cards show completed rounds only.':esc(decisionText(r))+' — the announced result matches these three cards.'}${(r.deductions||[]).length?` Deductions: ${r.deductions.map(d=>`${esc(d.fighter===0?meName:oppName)} -${d.points} in R${d.round} (${esc(d.reason)}), applied after the round score on every card`).join('; ')}.`:' No point deductions.'}</p>`
 :`<div class="scorebug"><span>${r.total[0]}</span>—<span>${r.total[1]}</span></div>`}
 <p class="muted">${r.finish?esc(r.finish.method)+' R'+r.finish.round+' '+clockFmt(r.finish.clock):esc(decisionText(r))}</p>
 <h2>Fight stats</h2><div class="tablewrap"><table>${sigRow}</table></div>
 ${r.rounds.map(x=>`<div class="round"><h3>Round ${x.round}: ${x.completed===false?`finish — round not scored`:`${esc(meName)} vs ${esc(oppName)}`} <span class="muted">(knockdowns ${(x.kd||[0,0])[0]}-${(x.kd||[0,0])[1]}${x.ded&&(x.ded[0]||x.ded[1])?`, deductions ${x.ded[0]}-${x.ded[1]}`:''})</span></h3>
 ${Array.isArray(x.cards)?x.cards.map(c=>`<p class="muted">🧑‍⚖️ ${esc(c.judge)}: <b>${c.score[0]}-${c.score[1]}</b>${(x.ded&&(x.ded[0]||x.ded[1]))?` (initial ${c.initial[0]}-${c.initial[1]}, deduction applied after)`:''} · ${esc(c.basis)}</p>`).join('')
  :(x.judges?`<p class="muted">🧑‍⚖️ Judges: <b>${x.judges[0]}-${x.judges[1]}</b> (legacy card)</p>`:'')}
 <div class="momentum round-momentum"><i style="width:${x.momentum||50}%"></i></div>
 ${x.criteria?`<p class="muted">🧑‍⚖️ ${esc(x.basis||'Plan A')} · Plan A ${x.judgePoints[0]}-${x.judgePoints[1]} · Sig strikes ${x.criteria[0].sigLand}/${x.criteria[0].sigAtt} vs ${x.criteria[1].sigLand}/${x.criteria[1].sigAtt} · Takedowns ${x.criteria[0].takedowns}-${x.criteria[1].takedowns} · Control ${fmtControl(x.criteria[0].controlSec)}-${fmtControl(x.criteria[1].controlSec)} · Sub att ${x.criteria[0].subAtt}-${x.criteria[1].subAtt} · KD ${x.kd[0]}-${x.kd[1]}</p>`:''}
 ${(x.lines||[]).map(l=>`<p>${esc(l)}</p>`).join('')||'<p class="muted">Competitive round. Judges lean one way, 10-9.</p>'}</div>`).join('')}
 </details>${opts.spar?`<p><a class="btn" href="/dashboard#gym-sparring">🥊 Back to gym sparring</a> <a class="btn ghost" href="/gyms">🏟️ My gym</a></p>`:opts.beta?`<p>${opts.betaId?`<a class="btn gold" href="/admin/beta-test/${opts.betaId}/action">🎬 Watch ACTION beta V8 (visual)</a> `:''}<a class="btn" href="/admin">👑 Back to Control Room</a>${opts.betaId?` <form method="post" action="/admin/beta-test-delete" class="inline" onsubmit="return confirm('Delete this beta test? It was never public and nothing official changes.')"><input type="hidden" name="id" value="${opts.betaId}"><button class="btn ghost">🗑️ Delete this beta test</button></form>`:''}</p>`:`<p><a class="btn" href="/card">Back to the card</a> <a class="btn ghost" href="/archive">🗄️ Archive</a> <a class="btn ghost" href="/dashboard">My fighter</a></p>`}</div>`);
}

/* ---------- Private beta fight tests (Control Room only) ----------
   Jay previews the broadcast fight experience before a card rolls:
   pick any two fighters (or Regional walk-ons), sim the full bout,
   watch the exact broadcast replay. QUARANTINED: the sim runs on
   deep clones at full energy and the result is stored ONLY in
   db.betaTests — never db.bouts. No record/Elo/purse/Rep/Fans/FXP/
   energy changes, no League Wire, no Discord event, no predictions
   or reactions. The replay route is Admin/Founder only, tests are
   labeled BETA TEST — PRIVATE, capped at the last 25, deletable. */
const BETA_TEST_LABEL='🧪 BETA TEST — PRIVATE';
function betaClone(src){const c=JSON.parse(JSON.stringify(src));
 delete c.userId;c.energy=100;c.energyUpdatedAt=Date.now();return c;}
function betaPickOptions(){
 const fighters=db.fighters.filter(f=>!f.retired).sort((a,b)=>a.name.localeCompare(b.name));
 const opts=[...fighters.map(f=>({value:'f:'+f.id,
   label:`${f.name} · ${f.division||''} · ${f.style||''} · OVR ${ovrOf(f.attrs||{},f.style)} · ${f.wins}-${f.losses}-${f.draws}`})),
  ...WALKONS.map((w,i)=>({value:'w:'+i,label:`${w.name} (walk-on) · ${w.style} · OVR ${w.ovr}`}))];
 return opts.map(o=>`<option value="${o.value}">${esc(o.label)}</option>`).join('');}
function betaResolvePick(token){
 const m=String(token||'').match(/^([fw]):(\d+)$/);if(!m)return null;
 if(m[1]==='f'){const f=db.fighters.find(x=>x.id===+m[2]&&!x.retired);
  return f?{clone:betaClone(f),fighterId:f.id,walkon:false}:null;}
 const w=WALKONS[+m[2]];if(!w)return null;
 const c=betaClone(w);c.division=WALKON_DIVISIONS[+m[2]]||'Regional walk-on';c.walkon=true;
 c.approach={pace:'Balanced',range:'Mixed',grappling:'Opportunistic'};
 return{clone:c,fighterId:null,walkon:true};}
function betaSummary(a,b,r){
 const finishTxt=r.finish?` · ${r.finish.method} R${r.finish.round} ${clockFmt(r.finish.clock)}`
  :` · ${decisionText(r)}`;
 const winner=r.winner==='me'?a:r.winner==='opp'?b:null;
 return winner?`${winner.name} def. ${winner===a?b.name:a.name}${finishTxt} — scorecards ${scorecardsText(r)}`
  :`Draw — ${a.name} vs ${b.name}${finishTxt} — scorecards ${scorecardsText(r)}`;}
function runBetaTest(aToken,bToken,actor,opts={}){
 const A=betaResolvePick(aToken),B=betaResolvePick(bToken);
 if(!A||!B)return{error:'Pick two fighters (or walk-ons) for the beta test.'};
 if(A.fighterId&&A.fighterId===B.fighterId)
  return{error:'A fighter cannot beta-test against themselves. Pick two different fighters.'};
 const r=simBout(A.clone,B.clone);
 const test={id:nid(),beta:true,private:true,label:BETA_TEST_LABEL,
  aId:A.fighterId,bId:B.fighterId,aWalkon:A.walkon,bWalkon:B.walkon,
  aName:A.clone.name,bName:B.clone.name,
  aSnapshot:A.clone,bSnapshot:B.clone,
  summary:betaSummary(A.clone,B.clone,r),
  winner:r.winner,method:r.method,finish:r.finish||null,
  rounds:r.rounds,total:r.total,scorecards:r.scorecards||null,
  decision:r.decision||null,deductions:r.deductions||[],
  stats:r.stats||null,events:r.events||[],
  promoStake:[Math.max(0,Math.min(5,parseInt(opts.stakeA,10)||0)),
   Math.max(0,Math.min(5,parseInt(opts.stakeB,10)||0))],
  promoCallout:[String(opts.calloutA||'').trim().slice(0,60),
   String(opts.calloutB||'').trim().slice(0,60)],
  createdBy:actor||'Admin/Founder',at:new Date().toISOString()};
 db.betaTests=db.betaTests||[];db.betaTests.unshift(test);
 db.betaTests=db.betaTests.slice(0,25);
 audit(actor||'admin','beta fight test '+test.aName+' vs '+test.bName+' (private, no record)');
 return{test};}
function betaTestCardHtml(){
 const list=db.betaTests||[];
 return `<div class="card gold"><h3>${BETA_TEST_LABEL} — fight preview</h3>
 <p class="muted"><b>Future visual builds live here for Jay's approval</b> — V8 is already the official replay everywhere else. Preview the full broadcast fight experience before tomorrow rolls. Pick any two fighters or Regional walk-ons and sim it here. <b>Private:</b> never shared public, no League Wire, no Discord post — only you can open these replays. <b>Quarantined:</b> records, Elo, purse, Rep, Fans, FXP and energy do not move; the sim runs on clones at full energy.</p>
 <form method="post" action="/admin/beta-test" class="form">
 <label>Fighter A<select name="a">${betaPickOptions()}</select></label>
 <label>Fighter B<select name="b">${betaPickOptions()}</select></label>
 <label>🎤 Fighter A promo stake (Rep, set BEFORE the match)<select name="stakeA">${[0,1,2,3,5].map(v=>`<option value="${v}"${v===2?' selected':''}>${v} Rep</option>`).join('')}</select></label>
 <label>🎤 Fighter B promo stake (Rep, set BEFORE the match)<select name="stakeB">${[0,1,2,3,5].map(v=>`<option value="${v}"${v===2?' selected':''}>${v} Rep</option>`).join('')}</select></label>
 <label>Fighter A post-fight callout if they win (optional)<input name="calloutA" maxlength="60" placeholder="e.g. Dylan Woods — you're next"></label>
 <label>Fighter B post-fight callout if they win (optional)<input name="calloutB" maxlength="60" placeholder="e.g. Tee Bonez — run it"></label>
 <p class="muted">🎤 <b>Post-fight callout staking (beta preview):</b> stakes are set before the match. Winner gets the octagon interview promo moment and <b>gains their stake in Rep</b>; loser gets no promo and <b>loses their stake</b>; a draw refunds both. In this private beta the settlement is simulated in the ceremony — on official cards it is REAL Rep.</p>
 <button class="btn red">🧪 Run private beta test</button></form>
 ${list.length?list.map(t=>`<div class="slotrow" style="align-items:flex-start;gap:10px"><span><b>${esc(t.aName)} vs ${esc(t.bName)}</b> <span class="muted">${esc(String(t.at||'').slice(0,16).replace('T',' '))} · ${BETA_TEST_LABEL}</span><br><span class="muted">${esc(t.summary||'')}</span></span><span><a class="btn small gold" href="/admin/beta-test/${t.id}/action">🎬 Action beta V8</a> <a class="btn small red" href="/admin/beta-test/${t.id}">▶ Watch private replay</a> <form method="post" action="/admin/beta-test-delete" class="inline" onsubmit="return confirm('Delete this beta test? It was never public and nothing official changes.')"><input type="hidden" name="id" value="${t.id}"><button class="btn small ghost">🗑️ Delete</button></form></span></div>`).join('')
 :'<p class="muted">No beta tests yet. Run one above — it stays in this room.</p>'}
 ${list.length?`<form method="post" action="/admin/beta-test-clear" onsubmit="return confirm('Delete ALL beta tests? They were never public.')"><button class="btn small ghost">🗑️ Delete all beta tests (${list.length})</button></form>`:''}
 </div>`;}

/* ---------- Premium 2D ACTION replay V2 — Control Room beta ----------
   Jay Dec 26 (PDogg79 feedback: people are visual, want actual
   action, not text; Jay liked V1, asked truthfully how to improve,
   then: premium pixel + crowd factor, people loved the Crowd
   Meter): V2 = bigger segmented pixel fighters (muscle shading,
   faces, distinct tattoos, jointed limbs) drawn from their saved
   look, poses interpolated exchange to exchange, strike windup/
   snap/retract, head snap, broadcast camera push-in, impact
   shake/hitstop/rings/particles/confetti, referee wave-off, and
   the CROWD FACTOR: heat meter + lean + chants precomputed from
   exchange kinds, animated crowd rows with arms up, placards,
   phone flashes, chant banner, optional sports crowd cheers
   (off until tapped). Reduced-motion honored. PRIVATE:
   Admin/Founder route only, same quarantine as beta tests —
   nothing official moves, no wire, no Discord.
   Stall fix Dec 26: Jay reported it froze after the first
   exchange on mobile. Root cause: impact particles decayed
   past life 0 and drew ctx.arc with a negative radius, which
   throws in Chrome; rAF was queued at the END of frame(), so
   one throw killed playback for good. Radius clamped, next
   frame queued first, draw wrapped in try/catch, wall-clock
   watchdog advances exchanges if rAF is throttled, and the
   controls no longer stick over the caption on mobile. */
function actionLookOf(f){const L=(f&&f.look)||{};
 return{skin:L.skin||'#c98d64',hairStyle:L.hairStyle||'short',
  hairColor:L.hairColor||'#14141c',kit:L.kit||'#c8102e',
  gloves:L.gloves||'#111318',tattoo:L.tattoo||'none',
  build:normalizeBuild(f&&f.build),division:(f&&f.division)||'',style:(f&&f.style)||'',
  height:(f&&f.height)||null,weight:(f&&f.weight)||null,
  name:(f&&f.name)||'Fighter'};}
function actionReplayBetaPage(user,t,opts={}){
 const official=!!opts.official;
 const events=JSON.stringify(t.events||[]).replace(/</g,'\\u003c');
 const looks=JSON.stringify([actionLookOf(t.aSnapshot),actionLookOf(t.bSnapshot)]).replace(/</g,'\\u003c');
 const loadouts=JSON.stringify([loadoutPayload((t.aSnapshot||{}).style),loadoutPayload((t.bSnapshot||{}).style)]).replace(/</g,'\\u003c');
 const aName=esc(t.aName),bName=esc(t.bName);
 const A=t.aSnapshot||{name:t.aName},B=t.bSnapshot||{name:t.bName};
 const tapeRow=(label,fn)=>[label,String(fn(A)??'—'),String(fn(B)??'—')];
 /* V4 corner banners: each fighter's gym banner + that gym's
    Sponsor Wars sponsor hang on their corner side of the octagon.
    Resolved live from the snapshot (owner or signed), so a secured
    sponsor shows up; independents/walk-ons get an honest banner. */
 const cornerOf=f=>{
  const g=db.gyms.find(x=>!x.local&&((f.id&&x.ownerFighterId===f.id)||
   (f.gymId&&x.id===f.gymId)))||null;
  const sp=g&&g.sponsor?SPONSORS.find(x=>x.name===g.sponsor):null;
  return{gym:g?g.name:((f.walkon||f.division==='Regional walk-on')?'Regional Circuit':'Independent'),
   logo:g?(g.logo||'🏟️'):((f.walkon||f.division==='Regional walk-on')?'🥊':'🔥'),
   logoUrl:g?(g.logoUrl||null):null,color:g?(g.color||'#f5c542'):'#f5c542',
   sponsor:sp?sp.name:(g?'Sponsor Wars — open':'No sponsor yet'),
   sponsorIcon:sp?sp.icon:'⚔️',sponsorColor:sp?sp.color:'#8a93b8'};};
 const meta=JSON.stringify({
  winner:t.winner==='me'?0:t.winner==='opp'?1:null,
  summary:t.summary||'',
  methodLine:t.finish?`${t.finish.method} · Round ${t.finish.round} · ${clockFmt(t.finish.clock)}`:'Goes to the judges — three cards, no even rounds',
  scorecards:(t.scorecards||[]).map(c=>[c.judge,c.total[0]+'-'+c.total[1]]),
  stake:Array.isArray(t.promoStake)?t.promoStake:[2,2],
  callout:Array.isArray(t.promoCallout)?t.promoCallout:['',''],
  song:[A.walkoutSong||'House walkout — no song picked yet',B.walkoutSong||'House walkout — no song picked yet'],
  walkoutTier:[repTier(A).walkout,repTier(B).walkout],
  division:[A.division||'Open weight',B.division||'Open weight'],
  corners:[cornerOf(A),cornerOf(B)],
  watch:opts.watchMode?{mode:opts.watchMode,card:opts.watchCard||null,
   startsAt:opts.liveStartsAt?Date.parse(opts.liveStartsAt):null,windowMs:LIVE_WINDOW_MS}:null,
  tape:[tapeRow('Pro record',f=>typeof f.wins==='number'?proRecordOf(f):'walk-on'),
   tapeRow('Regional record',f=>typeof f.wins==='number'?amateurRecordOf(f):'walk-on'),
   tapeRow('Division',f=>f.division||'Open weight'),
   tapeRow('Style',f=>f.style||'—'),
   tapeRow('OVR / Elo',f=>(f.ovr??'—')+' / '+(f.elo??'—')),
   tapeRow('Rep',f=>f.reputation!=null?f.reputation+' · '+repTier(f).name:'—'),
   tapeRow('Height / reach',f=>f.height?Math.floor(f.height/12)+"'"+(f.height%12)+'" / '+(f.reach||'—')+'" reach':'—'),
   tapeRow('Weight',f=>f.weight?f.weight+' lb':'—'),
   tapeRow('Gym',f=>f.gymId?gymOf(f).name:'Independent')]
 }).replace(/</g,'\\u003c');
 return layout(official?'Action replay V8 — official':'Action replay beta V8 — Control Room preview',user,`<div class="card hero-card">
 <p class="eyebrow">${official?'🎬 ACTION REPLAY V8 — OFFICIAL VIEWING EXPERIENCE':'🎬 ACTION REPLAY — BETA V8 · CONTROL ROOM PREVIEW'}</p>
 <h1>${aName} vs ${bName}</h1>
 ${opts.watchMode?`<p style="text-align:center"><b id="aWatchBadge" style="background:${opts.watchMode==='live'?'#c8102e':'#f5c542'};color:${opts.watchMode==='live'?'#fff':'#111'};padding:.35rem .8rem;border-radius:999px">${opts.watchMode==='live'?'🔴 WATCHING LIVE — synced to the bell':'▶ WATCHING FROM BEGINNING — no spoilers'}</b></p>`:''}
 ${official?`<p style="text-align:center"><b style="background:#f5c542;color:#111;padding:.35rem .8rem;border-radius:999px">🎬 OFFICIAL UVC REPLAY — walkouts, tale of the tape, crowd factor, ceremony, octagon interview</b></p>`
 :`<p style="text-align:center"><b style="background:#c8102e;color:#fff;padding:.35rem .8rem;border-radius:999px">${BETA_TEST_LABEL} — future visual build preview · never shared public until Jay approves · no record, purse, Rep, wire or Discord</b></p>`}
 ${official?`<p style="text-align:center" class="muted">Premium pixel fighters, archetype move loadouts called exchange by exchange, equal walkouts under gym + sponsor banners, crowd factor and sports cheers (boos only under a 10% meter). 🎤 Promo stakes were set BEFORE the match: <b>${aName} ${(t.promoStake||[2,2])[0]} Rep · ${bName} ${(t.promoStake||[2,2])[1]} Rep</b> — winner took the mic and gained, loser got no promo and dropped. Result stays hidden until the ceremony or the spoiler. <a href="/replay/${t.id}/text">📋 Text broadcast + scorecards</a></p>`
 :`<p style="text-align:center" class="muted">Control Room preview build — future visuals live here until Jay approves them for the official replay. 🎤 Promo stakes set BEFORE the match: <b>${aName} ${(t.promoStake||[2,2])[0]} Rep · ${bName} ${(t.promoStake||[2,2])[1]} Rep</b> — simulated here, real on official cards. Result stays hidden until the ceremony or the spoiler.</p>`}
 ${walkoutHtml(A,B)}${taleTapeHtml(A,B)}
 <div class="broadcast-hud" aria-label="Action HUD">
  <div class="hud-side"><b>${aName}</b> <span class="kd-lights" id="akd0">○○○</span>
   <label>Health <span id="ahp0Txt">100</span></label><div class="hudbar hp"><i id="ahp0" style="width:100%"></i></div>
   <label>Stamina <span id="ast0Txt">100</span></label><div class="hudbar st"><i id="ast0" style="width:100%"></i></div></div>
  <div class="hud-mid"><div class="replay-clock" id="aClock">R1 5:00</div>
   <div class="replay-state" id="aState">distance</div>
   <p class="muted" id="aProgress">Exchange 0 / ${(t.events||[]).length}</p></div>
  <div class="hud-side"><b>${bName}</b> <span class="kd-lights" id="akd1">○○○</span>
   <label>Health <span id="ahp1Txt">100</span></label><div class="hudbar hp"><i id="ahp1" style="width:100%"></i></div>
   <label>Stamina <span id="ast1Txt">100</span></label><div class="hudbar st"><i id="ast1" style="width:100%"></i></div></div>
 </div>
 <div aria-label="Crowd factor" style="background:rgba(245,197,66,.08);border:1px solid rgba(245,197,66,.35);border-radius:12px;padding:.55rem .8rem;margin:.4rem 0 .7rem">
  <div style="display:flex;justify-content:space-between;gap:.6rem;flex-wrap:wrap"><b>📣 CROWD FACTOR</b><b id="aCrowdTxt">settling in</b></div>
  <div style="height:14px;background:rgba(255,255,255,.12);border-radius:99px;overflow:hidden;margin:.35rem 0"><i id="aCrowdBar" style="display:block;height:100%;width:22%;border-radius:99px;background:linear-gradient(90deg,#2ea6ff,#37e08b,#f5c542,#ff5a2a,#e33);transition:width .5s ease"></i></div>
  <div style="display:flex;justify-content:space-between;gap:.6rem;flex-wrap:wrap"><span id="aChant" style="font-weight:800;color:#f5c542">the arena is filling in…</span><span class="muted" id="aCrowdLean"></span></div>
 </div>
 <canvas id="actionStage" width="1920" height="1200" style="image-rendering:pixelated;width:100%;height:auto;display:block;border-radius:14px;background:#0b0e1a;box-shadow:0 18px 50px rgba(0,0,0,.55)" role="img" aria-label="Animated premium pixel fight replay with crowd"></canvas>
 <p id="aCaption" style="min-height:5.2em;line-height:1.45;overflow-wrap:anywhere;font-size:1.05rem;margin:.7rem 0;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:.6rem .8rem"><b>🎵 Walkouts first.</b> Press ▶ Play — entrances, tale of the tape, faceoff, then the bell.</p>
 <div id="aCeremony" hidden style="background:linear-gradient(180deg,rgba(245,197,66,.16),rgba(245,197,66,.05));border:1px solid rgba(245,197,66,.55);border-radius:14px;padding:.8rem 1rem;margin:.4rem 0 .7rem"></div>
 <p id="aCrowdLine" style="min-height:1.5em;margin:.2rem 0 .7rem;color:#f5c542;font-weight:700"></p>
 <div class="replay-controls" style="position:static;display:flex;flex-wrap:wrap;gap:.5rem;align-items:center">
  <button class="btn small ghost" id="aPrev" type="button">⏮ Prev</button>
  <button class="btn small red" id="aPlay" type="button">▶ Play</button>
  <button class="btn small ghost" id="aNext" type="button">Next ⏭</button>
  <button class="btn small ghost" id="aRestart" type="button">↻ Restart</button>
  <button class="btn small ghost" id="aSkipIntro" type="button">⏩ Skip walkouts</button>
  <button class="btn small ghost" id="aSound" type="button" aria-pressed="false">🔇 Crowd sound</button>
  <button class="btn small ghost" id="aFlashes" type="button" aria-pressed="true">📸 Flashes on</button>
  <label>Speed <select id="aSpeed"><option value="0.5">0.5x</option><option value="1" selected>1x</option><option value="2">2x</option><option value="4">4x</option></select></label>
 </div>
 <details id="aSpoiler" style="margin-top:1rem"><summary><b>🏁 Result (spoiler — opens when the replay finishes)</b></summary>
 <p><b>${esc(t.summary||'')}</b></p></details>
 ${official?`<p style="margin-top:1rem"><a class="btn" href="/replay/${t.id}/text">📋 Text broadcast + scorecards</a>
 <a class="btn ghost" href="/card">🥊 Card</a> <a class="btn ghost" href="/archive">🗄️ Archive</a>${opts.nextBoutId?` <a class="btn red" href="/replay/${opts.nextBoutId}?mode=${opts.watchMode||'beginning'}&card=${opts.watchCard||'saturday'}">⏭️ Next fight</a>`:opts.watchCard?` <a class="btn red" href="/watch/${opts.watchCard}?mode=live">🔴 Watch next live</a>`:''}</p>`
 :`<p style="margin-top:1rem"><a class="btn" href="/admin/beta-test/${t.id}">📋 Text broadcast replay</a>
 <a class="btn ghost" href="/admin">👑 Back to Control Room</a></p>`}
 </div>
 <script>(function(){
 var events=${events},looks=${looks},meta=${meta},loadouts=${loadouts};
 var cv=document.getElementById('actionStage'),ctx=cv.getContext('2d');ctx.scale(2,2);ctx.imageSmoothingEnabled=false;
 var W=960,H=600,FLOOR=500;
 var reduced=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
 var idx=0,phase=1,playing=false,lastTs=0,holdUntil=0,hitstopUntil=0;
 var playBtn=document.getElementById('aPlay'),speedEl=document.getElementById('aSpeed');
 var caption=document.getElementById('aCaption');
 var flashesOn=!reduced,shake=0,spawnedFor=-1,particles=[],flashes=[];
 var cam={x:480,y:340,z:1},camT={x:480,y:340,z:1};
 var heatShown=22;
 /* V3 show flow: walkouts -> tale of the tape -> faceoff -> fight
    exchanges (SAME pacing as V2) -> result ceremony -> octagon
    interview promo -> promo-stake settlement. */
 var introStep=0,introT=0,cerStep=-1,cerT=0,cerSpawned=false;
 var CER_MS=2600;
 /* Jay Dec 26: walkouts were too fast at one shared 1.75s clock.
    Each intro step gets its own duration at 1x: walkout 4.5s
    (entrance + name/song/stake banners land), tape 6s to read,
    faceoff 3.4s. Speed selector still scales all of it. */
 /* Jay Dec 26: equal walkout time — Fighter B's timing was the
    accurate one, so BOTH walkouts run exactly that clock, same
    distance, same ease, same celebrate beat. */
 var WALKOUT_MS=4500;
 var INTRO_DUR=[WALKOUT_MS,WALKOUT_MS,6000,3400];
 function introDur(){return INTRO_DUR[Math.min(introStep,3)];}
 function speed(){return parseFloat(speedEl.value)||1;}
 function cur(){return idx>0?events[idx-1]:null;}
 function clamp(v,a,b){return Math.max(a,Math.min(b,v));}
 function lerp(a,b,t){return a+(b-a)*t;}
 function ease(t){return t<0.5?2*t*t:1-Math.pow(-2*t+2,2)/2;}
 /* ---- Crowd factor: heat + lean precomputed per exchange ---- */
 var GAIN={finish:45,knockdown:34,wobble:22,sub:20,foul:16,power:12,counter:11,
  takedown:11,escape:8,advance:7,round:8,strike:5,clinch:4,pressure:4,
  defense:3,control:-6,reset:-4,action:3};
 var heatAt=[22],leanAt=[0];
 (function(){var h=22,lean=0;
  events.forEach(function(e){
   h+=(20-h)*0.10+(GAIN[e.kind]!=null?GAIN[e.kind]:4);
   h=clamp(h,5,100);
   if(e.side!=null&&(GAIN[e.kind]||0)>0)lean=clamp(lean+(e.side===0?1:-1)*Math.min(18,(GAIN[e.kind]||4)*0.7),-60,60);
   lean*=0.94;heatAt.push(Math.round(h));leanAt.push(Math.round(lean));});})();
 function crowdLabel(h){return h>=90?'PANDEMONIUM':h>=75?'deafening':h>=58?'roaring':h>=42?'buzzing':h>=28?'warming up':h>=10?'settling in':'booing';}
 function chantFor(){
  var e=cur(),h=heatAt[idx],lean=leanAt[idx];
  if(h<10)return 'BOOOO! 👎 BOOOO!';
  if(e&&e.kind==='foul')return 'FOUL! 👎 crowd groans';
  if(e&&e.kind==='finish')return 'UVC! UVC! UVC! 🔥';
  if(e&&e.kind==='knockdown')return 'HE IS DOWN! 📣 ON THEIR FEET!';
  if(h>=82){var nm=Math.abs(lean)>=14?looks[lean>0?0:1].name.split(' ').pop().toUpperCase():'UVC';
   return nm+'! '+nm+'! '+nm+'!';}
  if(h>=64)return "LET'S GO! 👏👏 LET'S-GO!";
  if(h>=46)return 'oohs rolling through the arena…';
  if(e&&e.kind==='control'&&h<40)return '“ACTION! ACTION!” — crowd wants more';
  if(h>=30)return 'the crowd is leaning in…';
  return 'the arena is filling in…';}
 function crowdLineFor(){
  var e=cur();if(heatAt[idx]<10)return '📣 Meter under 10% — the boos come out.';
  if(!e)return '';
  return {knockdown:'📣 The whole arena is on its feet!',
   finish:'📣 Pandemonium — nobody is sitting down!',
   wobble:'📣 A gasp rolls through the crowd!',
   sub:'📣 The crowd holds its breath…',
   takedown:'📣 Big pop for the takedown!',
   power:'📣 Oohs from the crowd on that one.',
   counter:'📣 The crowd felt that counter!',
   escape:'📣 They love the scramble!',
   foul:'📣 Groans around the arena on the foul.',
   control:'📣 Restless murmurs — they want action.',
   round:'📣 Round over, crowd buzzing.'}[e.kind]||'';}
 /* ---- V3 strike variety: deterministic per exchange so a replay
    always shows the same shot. Text wins first (leg/body kicks,
    combinations, counter over the top, ground strikes); otherwise
    the exchange number picks from the full arsenal. ---- */
 var STRIKE_LABEL={jab:'JAB',cross:'CROSS',hook:'HOOK',uppercut:'UPPERCUT',
  overhand:'OVERHAND',elbow:'ELBOW',knee:'KNEE',legkick:'LEG KICK',
  bodykick:'BODY KICK',headkick:'HEAD KICK',teep:'TEEP',combo:'COMBINATION',
  powercombo:'POWER COMBO',hammer:'HAMMERFISTS',gnpelbow:'GROUND ELBOWS',
  bodyjab:'JAB TO THE BODY',bodycross:'CROSS TO THE BODY',
  calfkick:'CALF KICK',switchkick:'SWITCH KICK',questionmark:'QUESTION-MARK KICK',
  superman:'SUPERMAN PUNCH',flyingknee:'FLYING KNEE',dirtybox:'DIRTY BOXING',
  thaiknee:'THAI CLINCH KNEE',checkhook:'CHECK HOOK',
  spinbackfist:'SPINNING BACKFIST',spinheel:'SPINNING HEEL KICK',
  spinbackkick:'SPINNING BACK KICK',backfist:'BACKFIST',
  footstomp:'FOOT STOMP',insidelegkick:'INSIDE LEG KICK',
  sidekick:'SIDE KICK',spinwheel:'SPINNING WHEEL KICK',
  spinelbow:'SPINNING ELBOW',twelve6:'12-TO-6 ELBOW',
  shell:'DEFENSIVE SHELL',stun:'STUNNED',down:'KNOCKDOWN',
  submission:'SUBMISSION HOLD',suplex:'SUPLEX',
  eyepoke:'👁️ EYE POKE'};
 function strikeTypeFor(e,i){
  if(!e||e.side==null)return null;
  var txt=(e.text||'').toLowerCase(),ground=e.state==='top'||e.state==='guard'||
   e.state==='mount'||e.state==='back',clinch=e.state==='clinch'||e.state==='cage';
  if(e.kind==='foul')return /eye poke/.test(txt)?'eyepoke':null;
  if(ground&&(e.kind==='strike'||e.kind==='power'||e.kind==='counter'))
   return /elbow/.test(txt)?'gnpelbow':'hammer';
  if(e.kind==='knockdown')return i%2?'overhand':'hook';
  if(e.kind==='wobble')return i%2?'uppercut':'cross';
  if(e.kind!=='strike'&&e.kind!=='power'&&e.kind!=='counter')return null;
  if(/spinning wheel kick/.test(txt))return 'spinwheel';
  if(/side kick/.test(txt))return 'sidekick';
  if(/12-to-6/.test(txt))return 'twelve6';
  if(/spinning back elbow/.test(txt))return 'spinelbow';
  if(/spinning backfist/.test(txt))return 'spinbackfist';
  if(/spinning heel kick/.test(txt))return 'spinheel';
  if(/spinning back kick/.test(txt))return 'spinbackkick';
  if(/foot stomp/.test(txt))return 'footstomp';
  if(/inside leg kick/.test(txt))return 'insidelegkick';
  if(/head kick/.test(txt))return 'headkick';
  if(/plum clinch|thai clinch knees|collar-tie knee/.test(txt))return 'thaiknee';
  if(/question-mark/.test(txt))return 'questionmark';
  if(/switch kick/.test(txt))return 'switchkick';
  if(/calf kick/.test(txt))return 'calfkick';
  if(/leg kick|chopping/.test(txt))return 'legkick';
  if(/body kick/.test(txt))return 'bodykick';
  if(/teep/.test(txt))return 'teep';
  if(/superman/.test(txt))return 'superman';
  if(/flying knee/.test(txt))return 'flyingknee';
  if(/lead hook/.test(txt))return 'hook';
  if(/overhand/.test(txt))return 'overhand';
  if(/uppercut/.test(txt))return 'uppercut';
  if(/elbow/.test(txt))return 'elbow';
  if(/dirty boxing/.test(txt))return 'dirtybox';
  if(/thai clinch knees|collar-tie knee/.test(txt))return 'thaiknee';
  if(/check hook/.test(txt))return 'checkhook';
  if(/jab to the body/.test(txt))return 'bodyjab';
  if(/hook to the body/.test(txt))return 'bodycross';
  if(/double jab/.test(txt))return 'combo';
  if(/lead jab|a jab, then|jab to close/.test(txt))return 'jab';
  if(/rear cross|cross down the pipe/.test(txt))return 'cross';
  if(/power combination/.test(txt))return 'powercombo';
  if(/combination|jab, cross|double jab|lead hook/.test(txt))return 'combo';
  if(/counters over the top/.test(txt))return 'overhand';
  if(clinch)return i%2?'thaiknee':'elbow';
  var pool=e.kind==='power'?['cross','hook','uppercut','overhand','headkick','bodykick','superman','bodycross','spinwheel','sidekick']
   :e.kind==='counter'?['checkhook','cross','hook','uppercut','overhand','spinbackfist','sidekick']
   :['jab','cross','hook','bodyjab','calfkick','teep','switchkick','uppercut','questionmark','elbow','sidekick','spinelbow'];
  /* Master-prompt loadout gate: universal basics always play;
     signature fallbacks only fire for styles that own them.
     Text-called moves above already came from that style's
     dictionary, so they are never gated. */
  var owned=(loadouts[e.side]&&loadouts[e.side].anims)||[];
  var gated=pool.filter(function(a){
   return ['jab','cross'].indexOf(a)>=0||owned.indexOf(a)>=0||
    ['bodyjab','bodycross','superman','checkhook','switchkick','questionmark'].indexOf(a)>=0;});
  if(gated.length)pool=gated;
  return pool[(i*7+e.side*3)%pool.length];}
 function moveLabelFor(e,i){
  if(!e)return '';
  var txt=(e.text||'').toLowerCase();
  if(e.kind==='takedown'){var td=takedownTypeFor(e,i);
   return td==='suplex'?'SUPLEX / SLAM':td==='single'?'SINGLE-LEG TAKEDOWN':
    td==='trip'?'CLINCH TRIP':'DOUBLE-LEG TAKEDOWN';}
  if(e.kind==='sub'||/submission|armbar|guillotine|choke|tap out/.test(txt)&&e.kind==='finish')
   return /armbar/.test(txt)?'ARMBAR':/guillotine/.test(txt)?'GUILLOTINE CHOKE':'SUBMISSION HOLD';
  if(e.kind==='defense')return 'DEFENSIVE SHELL';
  if(e.kind==='wobble')return 'HIT REACTION / STUN';
  if(e.kind==='knockdown')return 'KNOCKDOWN';
  var st=strikeTypeFor(e,i);return st?(STRIKE_LABEL[st]||''):'';}
 function takedownTypeFor(e,i){
  if(!e||e.kind!=='takedown')return null;
  var txt=(e.text||'').toLowerCase();
  if(/suplex|slam/.test(txt))return 'suplex';
  if(/double|blast/.test(txt))return 'double';
  if(/single|ankle pick/.test(txt))return 'single';
  if(/trip|body-lock/.test(txt))return 'trip';
  return i%2?'double':'single';}
 function comboSeq(i){
  return [['jab','cross','hook'],['cross','hook','uppercut'],
   ['jab','uppercut','hook'],['hook','cross','hook'],
   ['jab','cross','legkick'],['bodyjab','cross','hook'],
   ['jab','cross','bodykick'],['checkhook','cross','uppercut'],
   ['jab','bodycross','hook'],['jab','cross','switchkick']][Math.abs(i)%10];}
 function comboSeqFor(e,i){
  var txt=(e&&e.text||'').toLowerCase();
  if(/cross, hook, uppercut/.test(txt))return['cross','hook','uppercut'];
  if(/jab, cross, leg kick/.test(txt))return['jab','cross','legkick'];
  if(/jab, cross, hook to the body/.test(txt))return['jab','cross','bodycross'];
  if(/jab to the body, cross/.test(txt))return['bodyjab','cross','hook'];
  if(/double jab, cross/.test(txt))return['jab','jab','cross'];
  if(/lead hook, cross, body kick/.test(txt))return['hook','cross','bodykick'];
  if(/jab, uppercut, hook/.test(txt))return['jab','uppercut','hook'];
  if(/check hook, cross/.test(txt))return['checkhook','cross','uppercut'];
  return comboSeq(i);}
 function strikeTargetY(e){
  var st=strikeTypeFor(e,idx);
  if(e&&(e.state==='top'||e.state==='guard'||e.state==='mount'||e.state==='back'))
   return FLOOR-84;
  if(st==='legkick'||st==='calfkick'||st==='insidelegkick')return FLOOR-70;
  if(st==='footstomp')return FLOOR-24;
  if(st==='bodykick'||st==='switchkick'||st==='teep'||st==='knee'||st==='thaiknee'||st==='bodyjab'||st==='bodycross'||st==='sidekick')return FLOOR-160;
  if(st==='spinwheel')return FLOOR-232;
  return FLOOR-232;}
 function positionText(e){
  if(!e)return '';
  var a=looks[0].name,b=looks[1].name,top=e.side===1?b:a,bot=e.side===1?a:b;
  if(e.state==='clinch')return '🤼 CLINCH — collar tie, head position matters';
  if(e.state==='cage')return '🧱 CAGE PIN — back on the fence, grinding';
  if(e.state==='mount')return '⬆️ FULL MOUNT — '+top+' on top, ground and pound territory';
  if(e.state==='back')return '🐍 BACK MOUNT — '+top+' has the hooks in, choke hunting';
  if(e.state==='guard')return '🛡️ GUARD — '+bot+' working submissions/sweeps, '+top+' guard passing';
  if(e.state==='top')return '⬆️ TOP CONTROL — '+top+' heavy, side control pressure';
  if(e.state==='scramble')return '🌀 SCRAMBLE — nobody owns the position';
  if(e.state==='pocket')return '🥊 IN THE POCKET — phone-booth range';
  return '';}
 function paintCrowd(){
  var h=heatAt[idx],lean=leanAt[idx];
  document.getElementById('aCrowdBar').style.width=h+'%';
  document.getElementById('aCrowdTxt').textContent=crowdLabel(h)+' · '+h;
  document.getElementById('aChant').textContent=chantFor();
  document.getElementById('aCrowdLean').textContent=
   Math.abs(lean)<14?'crowd split down the middle':
   'crowd leaning '+looks[lean>0?0:1].name;
  document.getElementById('aCrowdLine').textContent=crowdLineFor();}
 /* ---- sports crowd cheers (off until tapped) ----
    Jay Dec 26: the synthesized formant voices sounded demonic.
    Gone — no pitched voices at all. This is a sports arena:
    applause, claps, whistles and a noise ROAR that graduates
    louder with the meter and spikes on bigger moments
    (strike < takedown < power < knockdown < finish).
    BOOS ONLY when the crowd meter dips below 10%. */
 var audio=null,crowdSwell=0,chantUntil=0,
  chantBeat=0,nextChantAt=0,chantPhraseBeats=0,chantPauseUntil=0,
  nextBooAt=0;
 function rnd(a,b){return a+Math.random()*(b-a);}
 function pick(arr){return arr[Math.floor(Math.random()*arr.length)];}
 /* one cheer burst: filtered crowd noise, fast attack, natural
    decay. intensity 0..1.5 graduates the volume. */
 function crowdCheer(intensity,dur,delay){
  if(!audio)return;var ac=audio.ctx,t0=ac.currentTime+(delay||0);
  dur=dur||rnd(0.7,1.2);
  var src=ac.createBufferSource();src.buffer=audio.noiseBuf;src.loop=true;
  src.playbackRate.value=rnd(0.92,1.08);
  var bp=ac.createBiquadFilter();bp.type='bandpass';
  bp.frequency.value=rnd(750,1250);bp.Q.value=0.55;
  var lp=ac.createBiquadFilter();lp.type='lowpass';lp.frequency.value=3200;
  var g=ac.createGain(),peak=Math.max(0.001,0.34*intensity);
  g.gain.setValueAtTime(0.0001,t0);
  g.gain.exponentialRampToValueAtTime(peak,t0+Math.min(0.16,dur*0.25));
  g.gain.setTargetAtTime(peak*0.35,t0+dur*0.45,dur*0.22);
  g.gain.setTargetAtTime(0.0001,t0+dur*0.8,0.12);
  src.connect(bp);bp.connect(lp);lp.connect(g);
  if(ac.createStereoPanner){var p=ac.createStereoPanner();
   p.pan.value=rnd(-0.55,0.55);g.connect(p);p.connect(audio.bus);}
  else g.connect(audio.bus);
  src.start(t0,rnd(0,1.5));src.stop(t0+dur+0.6);}
 function crowdClap(t0,gain,pan){
  if(!audio)return;var ac=audio.ctx;
  var src=ac.createBufferSource();src.buffer=audio.clapBuf;
  src.playbackRate.value=rnd(0.9,1.15);
  var bp=ac.createBiquadFilter();bp.type='bandpass';
  bp.frequency.value=rnd(1300,1900);bp.Q.value=1.1;
  var g=ac.createGain();g.gain.value=gain;
  src.connect(bp);bp.connect(g);
  if(ac.createStereoPanner){var p=ac.createStereoPanner();
   p.pan.value=clamp(pan==null?rnd(-0.85,0.85):pan,-1,1);
   g.connect(p);p.connect(audio.bus);}else g.connect(audio.bus);
  src.start(t0);}
 function crowdApplause(intensity,dur){
  if(!audio)return;var t=audio.ctx.currentTime;
  var n=Math.round((10+intensity*42)*(dur||1));
  for(var i=0;i<n;i++)
   crowdClap(t+Math.pow(Math.random(),1.4)*(dur||1),
    rnd(0.015,0.055)*Math.min(1.3,intensity));}
 function crowdWhistle(t0){
  if(!audio)return;var ac=audio.ctx;
  var o=ac.createOscillator(),g=ac.createGain();
  var f=rnd(2100,2700);
  o.frequency.setValueAtTime(f*0.85,t0);
  o.frequency.exponentialRampToValueAtTime(f,t0+0.1);
  o.frequency.setValueAtTime(f,t0+0.32);
  o.frequency.exponentialRampToValueAtTime(f*0.92,t0+0.5);
  g.gain.setValueAtTime(0.0001,t0);
  g.gain.exponentialRampToValueAtTime(0.008,t0+0.06);
  g.gain.exponentialRampToValueAtTime(0.0001,t0+0.55);
  o.connect(g);g.connect(audio.bus);
  o.start(t0);o.stop(t0+0.6);}
 /* gasp = sharp crowd inhale (noise swell + cut), then hush */
 function crowdGasp(intensity){
  if(!audio)return;var ac=audio.ctx,t0=ac.currentTime;
  var src=ac.createBufferSource();src.buffer=audio.noiseBuf;src.loop=true;
  var hp=ac.createBiquadFilter();hp.type='highpass';hp.frequency.value=1400;
  var g=ac.createGain();
  g.gain.setValueAtTime(0.0001,t0);
  g.gain.exponentialRampToValueAtTime(0.16*intensity,t0+0.14);
  g.gain.exponentialRampToValueAtTime(0.0001,t0+0.42);
  src.connect(hp);hp.connect(g);g.connect(audio.bus);
  src.start(t0,rnd(0,1.5));src.stop(t0+0.5);}
 /* boo = low crowd rumble, ONLY called under a 10% meter */
 function crowdBoo(){
  if(!audio||heatAt[idx]>=10)return;var ac=audio.ctx,t0=ac.currentTime;
  for(var i=0;i<7;i++){
   var src=ac.createBufferSource();src.buffer=audio.noiseBuf;src.loop=true;
   src.playbackRate.value=rnd(0.7,0.85);
   var bp=ac.createBiquadFilter();bp.type='bandpass';bp.Q.value=2.2;
   var st=t0+rnd(0,0.35);
   bp.frequency.setValueAtTime(rnd(380,460),st);
   bp.frequency.exponentialRampToValueAtTime(rnd(240,300),st+1.15);
   var g=ac.createGain();
   g.gain.setValueAtTime(0.0001,st);
   g.gain.exponentialRampToValueAtTime(rnd(0.05,0.085),st+0.22);
   g.gain.setTargetAtTime(0.0001,st+0.95,0.18);
   src.connect(bp);bp.connect(g);
   if(ac.createStereoPanner){var p=ac.createStereoPanner();
    p.pan.value=rnd(-0.7,0.7);g.connect(p);p.connect(audio.bus);}
   else g.connect(audio.bus);
   src.start(st,rnd(0,1.5));src.stop(st+1.7);}}
 /* chant = rhythmic clapping + cheer puffs on the beat */
 function chantBeatCount(){
  var e=cur();
  if(e&&e.kind==='finish')return 3;
  if(heatAt[idx]>=82&&Math.abs(leanAt[idx])>=14)return 3;
  return 2;}
 function chantBeatNow(t0){
  if(!audio)return;chantBeat++;
  var heat=heatShown/100;
  crowdCheer(0.35+heat*0.75,0.42,Math.max(0,t0-audio.ctx.currentTime));
  var claps=Math.round(10+heat*26);
  for(var c=0;c<claps;c++)crowdClap(t0+rnd(0,0.045),rnd(0.025,0.06));}
 /* background arena: applause density + volume graduate with
    the meter; chant bursts at high heat; boos under 10% only */
 function crowdTick(){
  if(!audio)return;var ac=audio.ctx,t=ac.currentTime;
  var heat=heatShown,meter=heatAt[idx];
  if(meter<10){ /* the ONLY boo path in the building */
   if(t>=nextBooAt){crowdBoo();nextBooAt=t+rnd(1.9,2.8);}
   return;}
  var chanting=(heat>=62||t<chantUntil)&&t>=chantPauseUntil;
  if(chanting){
   if(nextChantAt<t)nextChantAt=t+0.05;
   while(nextChantAt<t+0.35){
    chantBeatNow(nextChantAt);chantPhraseBeats++;
    var beats=chantBeatCount();
    nextChantAt+=(chantBeat%beats===0)?0.62:0.42;
    if(chantPhraseBeats>=beats*3){chantPhraseBeats=0;
     chantPauseUntil=nextChantAt+rnd(2.2,4.5);nextChantAt=0;break;}}}
  else nextChantAt=0;
  /* scattered applause, denser + louder as the meter climbs */
  var density=0.12+Math.pow(heat/100,1.5)*2.6;
  var count=Math.floor(density)+(Math.random()<density%1?1:0);
  for(var i=0;i<count;i++)
   crowdClap(t+rnd(0,0.12),rnd(0.01,0.04)*(0.35+heat/100));
  if(heat>55&&Math.random()<0.22)crowdCheer(0.25+heat/100*0.4,rnd(0.5,0.9));
  if(heat>78&&Math.random()<0.08)crowdWhistle(t+rnd(0,0.1));}
 /* bigger moment = louder cheer, graduated by kind */
 function crowdReact(kind){
  if(!audio)return;var t=audio.ctx.currentTime;
  if(heatAt[idx]<10){crowdBoo();nextBooAt=t+2.2;return;}
  var CHEER={strike:0.3,clinch:0.22,pressure:0.28,defense:0.3,
   action:0.35,advance:0.5,escape:0.7,round:0.75,takedown:0.75,
   counter:0.9,power:0.9,sub:0.95,wobble:1.05,knockdown:1.3,
   finish:1.55};
  if(kind==='foul'){ /* groan, never a boo above 10% */
   crowdCheer(0.28,0.7);crowdSwell=Math.max(crowdSwell,0.25);return;}
  if(kind==='wobble'||kind==='sub')crowdGasp(kind==='wobble'?1:0.8);
  var inten=CHEER[kind]!=null?CHEER[kind]:0.35;
  crowdCheer(inten,rnd(0.8,1.3)+inten*0.5);
  crowdApplause(inten,0.7+inten*0.7);
  if(inten>=1.05)for(var w=0;w<3;w++)crowdWhistle(t+rnd(0.08,0.7));
  if(kind==='finish'||kind==='knockdown'){
   chantUntil=t+(kind==='finish'?7:4);nextChantAt=t+0.9;}
  crowdSwell=Math.max(crowdSwell,inten*0.9);}
 document.getElementById('aSound').addEventListener('click',function(){
  var btn=this;
  if(audio){clearInterval(audio.timer);audio.gain.gain.value=0;
   audio.ctx.suspend();audio=null;chantUntil=0;nextChantAt=0;
   btn.textContent='🔇 Crowd sound';btn.setAttribute('aria-pressed','false');return;}
  try{
   var AC=window.AudioContext||window.webkitAudioContext;if(!AC)return;
   var ac=new AC();
   /* master -> gentle compressor so fifty voices glue like an
      arena; lean pans the whole crowd toward the favoured corner */
   var master=ac.createGain();master.gain.value=0.55;
   var comp=ac.createDynamicsCompressor();
   comp.threshold.value=-20;comp.ratio.value=6;
   comp.attack.value=0.01;comp.release.value=0.24;
   var pan=ac.createStereoPanner?ac.createStereoPanner():null;
   master.connect(comp);
   if(pan){comp.connect(pan);pan.connect(ac.destination);}
   else comp.connect(ac.destination);
   /* arena roar bed: crowd noise through a fixed band, volume
      graduates with the meter in frame() — applause and cheer
      bursts on top are what make it read as a sports crowd */
   var len=ac.sampleRate*3,buf=ac.createBuffer(1,len,ac.sampleRate),
    d=buf.getChannelData(0),last=0;
   for(var i=0;i<len;i++){var w=Math.random()*2-1;
    last=(last+0.03*w)/1.03;d[i]=last*3.0;}
   var bedSrc=ac.createBufferSource();bedSrc.buffer=buf;bedSrc.loop=true;
   var bedF=ac.createBiquadFilter();bedF.type='bandpass';
   bedF.frequency.value=720;bedF.Q.value=0.45;
   var bedG=ac.createGain();bedG.gain.value=0.02;
   bedSrc.connect(bedF);bedF.connect(bedG);bedG.connect(master);
   bedSrc.start();
   /* clap burst: short decaying snap, bandpassed per clap */
   var clen=Math.floor(ac.sampleRate*0.09),
    cbuf=ac.createBuffer(1,clen,ac.sampleRate),cd=cbuf.getChannelData(0);
   for(var j=0;j<clen;j++)cd[j]=(Math.random()*2-1)*Math.pow(1-j/clen,2.2);
   audio={ctx:ac,gain:master,bus:master,pan:pan,bedG:bedG,noiseBuf:buf,clapBuf:cbuf,
    timer:setInterval(crowdTick,130)};
   if(ac.resume)ac.resume();
   crowdTick();
   btn.textContent='🔊 Crowd sound on';btn.setAttribute('aria-pressed','true');
  }catch(err){}});
 document.getElementById('aFlashes').addEventListener('click',function(){
  flashesOn=!flashesOn;
  this.textContent=flashesOn?'📸 Flashes on':'📸 Flashes off';
  this.setAttribute('aria-pressed',flashesOn?'true':'false');});
 if(reduced){var fb=document.getElementById('aFlashes');
  fb.textContent='📸 Flashes off';fb.setAttribute('aria-pressed','false');}
 function shade(hex,f){var n=parseInt(String(hex).slice(1),16);
  if(isNaN(n))return hex;var r=clamp(Math.round(((n>>16)&255)*f),0,255),
  g=clamp(Math.round(((n>>8)&255)*f),0,255),b=clamp(Math.round((n&255)*f),0,255);
  return 'rgb('+r+','+g+','+b+')';}
 function rr(x,y,w,h,r){ctx.beginPath();ctx.moveTo(x+r,y);
  ctx.arcTo(x+w,y,x+w,y+h,r);ctx.arcTo(x+w,y+h,x,y+h,r);
  ctx.arcTo(x,y+h,x,y,r);ctx.arcTo(x,y,x+w,y,r);ctx.closePath();}
 function poly(pts,fill){ctx.fillStyle=fill;ctx.beginPath();
  pts.forEach(function(p,i){if(i===0)ctx.moveTo(p[0],p[1]);else ctx.lineTo(p[0],p[1]);});
  ctx.closePath();ctx.fill();}
 /* segmented limb: two tapered bones + joint, pixel-shaded */
 function bone(x1,y1,x2,y2,w,color){
  var dx=x2-x1,dy=y2-y1,len=Math.max(1,Math.hypot(dx,dy)),nx=-dy/len,ny=dx/len;
  /* V3 pixel pass: dark outline underlay + stepped shade bands +
     rim light, so limbs read as sprites, not sticks. */
  var ow=w+5;
  poly([[x1+nx*ow/2,y1+ny*ow/2],[x2+nx*ow*0.44,y2+ny*ow*0.44],
        [x2-nx*ow*0.44,y2-ny*ow*0.44],[x1-nx*ow/2,y1-ny*ow/2]],
   'rgba(8,8,16,0.85)');
  poly([[x1+nx*w/2,y1+ny*w/2],[x2+nx*w*0.43,y2+ny*w*0.43],
        [x2-nx*w*0.43,y2-ny*w*0.43],[x1-nx*w/2,y1-ny*w/2]],color);
  poly([[x1+nx*w/2,y1+ny*w/2],[x2+nx*w*0.43,y2+ny*w*0.43],
        [x2,y2],[x1,y1]],'rgba(255,255,255,0.16)');
  poly([[x1-nx*w*0.5,y1-ny*w*0.5],[x2-nx*w*0.43,y2-ny*w*0.43],
        [x2-nx*w*0.12,y2-ny*w*0.12],[x1-nx*w*0.18,y1-ny*w*0.18]],
   'rgba(0,0,0,0.20)');
  ctx.strokeStyle='rgba(255,240,200,0.35)';ctx.lineWidth=2;
  ctx.beginPath();ctx.moveTo(x1+nx*w*0.42,y1+ny*w*0.42);
  ctx.lineTo(x2+nx*w*0.36,y2+ny*w*0.36);ctx.stroke();}
 function joint(x,y,r,color){ctx.fillStyle=color;
  ctx.beginPath();ctx.arc(x,y,r,0,7);ctx.fill();}
 function glove(x,y,r,L,dir){
  /* V6: MMA glove, not boxing — compact knuckle pad, open
     fingerless front with skin finger stubs, thumb loop, and a
     gold UVC wrist strap. r is the old boxing radius; the MMA
     glove draws at ~0.72r so hands stop swallowing the head. */
  var w=r*1.5,h=r*1.18;
  ctx.fillStyle='rgba(8,8,16,0.85)';
  rr(x-w/2-2.5,y-h/2-2.5,w+5,h+5,7);ctx.fill();
  ctx.fillStyle=shade(L.gloves,0.72);
  rr(x-w/2,y-h/2+3,w,h,6);ctx.fill();
  ctx.fillStyle=L.gloves;
  rr(x-w/2,y-h/2,w,h-3,6);ctx.fill();
  /* stepped pixel shading + highlight */
  ctx.fillStyle='rgba(255,255,255,0.34)';
  ctx.fillRect(x-w/2+3,y-h/2+3,w*0.52,4);
  ctx.fillStyle='rgba(0,0,0,0.24)';
  ctx.fillRect(x-w/2+2,y+h/2-9,w-4,4);
  /* fingerless front: four skin stubs past the pad, knuckle
     seams between them */
  ctx.fillStyle=L.skin;
  for(var fi=0;fi<4;fi++){
   var fy=y-h/2+3+fi*(h-6)/4;
   rr(dir>0?x+w/2-2:x-w/2-6,fy,8,(h-8)/4,2.4);ctx.fill();}
  ctx.strokeStyle='rgba(0,0,0,0.45)';ctx.lineWidth=1.7;
  for(var fj=1;fj<4;fj++){ctx.beginPath();
   ctx.moveTo(x+dir*(w/2-5),y-h/2+fj*h/4);
   ctx.lineTo(x+dir*(w/2+5),y-h/2+fj*h/4);ctx.stroke();}
  /* thumb */
  ctx.fillStyle=shade(L.gloves,0.88);
  ctx.beginPath();ctx.ellipse(x-dir*w*0.18,y+h*0.34,r*0.34,r*0.24,dir*0.5,0,7);ctx.fill();
  /* accent piping + dark UVC wrist strap (V8 look pass) */
  var acc=({ '#c8102e':'#f5c542','#f5c542':'#14141c','#1450b4':'#e8e8f0',
   '#0a7a42':'#f5c542','#6a1bb0':'#cfd2e0','#111318':'#f5c542',
   '#e8e8e8':'#c8102e','#ff6a00':'#14141c'})[L.gloves]||'#f5c542';
  ctx.fillStyle=acc;ctx.fillRect(x-w/2+2,y+h/2-11,w-4,3);
  ctx.fillStyle='#14141c';
  rr(x-w/2+1,y+h/2-8,w-2,8,3);ctx.fill();
  ctx.fillStyle='#f5c542';ctx.font='900 '+Math.max(7,r*0.44)+'px system-ui,sans-serif';
  ctx.textAlign='center';ctx.fillText('UVC',x,y+h/2-1.4);}
 /* Pose per fighter for an exchange. side 0 faces right, side 1 left. */
 function mineStrike(e,side){
  return e&&e.side===side?strikeTypeFor(e,events.indexOf(e)+1):null;}
 function pose(e,side){
  var dir=side===0?1:-1;
  var p={x:side===0?310:650,y:FLOOR,dir:dir,lean:0,punch:0,kick:0,
   guard:1,down:0,ground:0,top:0,clinch:0,level:0,celebrate:0,hurt:0,
   headSnap:0,groundStyle:0,strikeType:null,td:null,sprawl:0,eyeClutch:0,shell:0,submission:0};
  if(!e)return p;
  var st=e.state||'distance',gap={distance:132,pocket:82,clinch:54,cage:56,
   scramble:72,corner:215}[st];
  if(gap!=null)p.x=480-dir*gap;
  if(st==='cage'){var cageC=e.side===0?738:222;p.x=cageC-dir*gap;}
  p.strikeType=mineStrike(e,side);
  if(st==='clinch'||st==='cage')p.clinch=1;
  if(st==='top'||st==='guard'||st==='mount'||st==='back'){
   p.ground=1;p.groundStyle=st==='mount'?2:st==='back'?3:st==='guard'?1:0;
   var attackerTop=(e.side===side);
   p.top=attackerTop?1:0;
   if(e.side==null)p.top=side===0?1:0;
   p.x=p.top?480-dir*44:480+dir*34;
  }
  if(st==='corner'){p.guard=0;p.lean=-0.08;}
  var mine=e.side===side,other=e.side!=null&&e.side!==side;
  var txt=(e.text||'').toLowerCase();
  if(mine){
   if(e.kind==='strike'||e.kind==='power'||e.kind==='counter'){
    var stp=p.strikeType;
    if(['legkick','calfkick','bodykick','switchkick','headkick','questionmark','teep','knee','thaiknee','flyingknee','insidelegkick','spinheel','spinbackkick','footstomp','sidekick','spinwheel'].indexOf(stp)>=0)
     p.kick=1;else p.punch=1;
    p.lean=stp==='uppercut'?0.16:stp==='overhand'?0.34:0.24;}
   if(e.kind==='takedown'){p.level=1;p.lean=0.55;p.x+=dir*30;
    p.td=takedownTypeFor(e,events.indexOf(e)+1);}
   if(e.kind==='sub'){p.ground=1;p.top=1;p.clinch=1;p.submission=1;}
   if(e.kind==='knockdown'){p.punch=1;p.lean=0.32;}
   if(e.kind==='finish'){p.celebrate=1;p.guard=0;}
   if(e.kind==='foul'){if(p.strikeType==='eyepoke'){p.punch=1;p.lean=0.2;}
    else{p.guard=0;p.lean=-0.15;}}
   if(e.kind==='escape'){p.lean=0.18;p.x-=dir*10;}
   if(e.kind==='pressure'){p.lean=0.16;p.x+=dir*16;}
   if(e.kind==='advance'){p.ground=1;p.top=1;}
   if(e.kind==='control'){p.ground=1;p.top=1;}
  }
  if(other){
   if(e.kind==='knockdown'||e.kind==='finish'){p.down=1;p.guard=0;p.headSnap=1;}
   else if(e.kind==='wobble'){p.hurt=1;p.lean=-0.3;p.x-=dir*16;p.headSnap=0.8;}
   else if(e.kind==='strike'||e.kind==='power'||e.kind==='counter'){
    p.hurt=0.6;p.lean=-0.17;p.x-=dir*11;p.headSnap=0.55;}
   if(e.kind==='takedown'){p.sprawl=1;p.lean=-0.3;p.x-=dir*14;}
   if(e.kind==='sub'){p.ground=1;p.top=0;}
   if(e.kind==='advance'||e.kind==='control'){p.ground=1;p.top=0;}
   if(e.kind==='foul'&&/eye poke/.test(txt)){p.eyeClutch=1;p.hurt=0.7;
    p.lean=-0.24;p.x-=dir*14;p.headSnap=0.5;}
   if(e.kind==='defense'){p.guard=1;p.shell=1;p.lean=-0.1;}
  }
  return p;
 }
 function blendPose(a,b,t){
  var p={dir:b.dir};
  ['x','y','lean','punch','kick','guard','down','ground','top','clinch',
   'level','celebrate','hurt','headSnap','sprawl','eyeClutch','shell','submission'].forEach(function(k){
   p[k]=lerp(a[k]||0,b[k]||0,t);});
  p.groundStyle=b.groundStyle;p.strikeType=b.strikeType;p.td=b.td;return p;}
 function smooth(t){t=clamp(t,0,1);return t*t*t*(t*(t*6-15)+10);}
 function strikeExt(){
  /* fluid: small load -> accelerate out -> brief touch ->
     rechamber back to guard, smootherstep throughout so limbs
     never snap or freeze mid-path */
  if(phase<0.2)return -0.12*smooth(phase/0.2);
  if(phase<0.5)return lerp(-0.12,1,smooth((phase-0.2)/0.3));
  if(phase<0.6)return 1;
  return 1-smooth((phase-0.6)/0.4);}
 function limbIK(x1,y1,x2,y2,l1,l2,bend,color,w){
  /* two-bone IK: elbow/knee lands where anatomy puts it */
  var dx=x2-x1,dy=y2-y1,d=clamp(Math.hypot(dx,dy),8,l1+l2-2);
  var a=(l1*l1-l2*l2+d*d)/(2*d),h=Math.sqrt(Math.max(0,l1*l1-a*a));
  var ux=dx/Math.max(1,Math.hypot(dx,dy)),uy=dy/Math.max(1,Math.hypot(dx,dy));
  var ex=x1+ux*a-uy*h*bend,ey=y1+uy*a+ux*h*bend;
  bone(x1,y1,ex,ey,w,color);
  bone(ex,ey,x2,y2,w*0.85,shade(color,0.95));
  joint(ex,ey,w*0.42,color);
  return[ex,ey];}
 function footAt(ax,ay,dir,L,pivot){
  /* ankle -> heel -> arch -> toes pointing the way the fighter
     faces (Fighter B's feet pointed backwards before: the foot
     box was drawn rightward no matter which corner he was in) */
  var toeX=ax+dir*(pivot?20:27),heelX=ax-dir*11;
  poly([[heelX,ay-9],[ax+dir*8,ay-11],[toeX,ay-3],[toeX,ay+1],
        [heelX,ay+1]],shade(L.skin,0.9));
  ctx.fillStyle=shade(L.skin,0.78);
  for(var ti=0;ti<3;ti++){ctx.beginPath();
   ctx.arc(toeX-dir*(2+ti*5),ay-1,3.4-ti*0.5,0,7);ctx.fill();}
  ctx.fillStyle=L.kit; /* ankle wrap hugs the shin */
  rr(ax-8,ay-26,16,15,4);ctx.fill();
  ctx.fillStyle='rgba(255,255,255,0.75)';ctx.fillRect(ax-8,ay-15,16,3);}
 /* ---- arena + crowd ---- */
 var crowdSeed=[];
 (function(){var skins=['#f2c79b','#e0aa72','#c07f4a','#8a5527','#5d3a1e'],
  shirts=['#23304f','#4f2330','#234f3a','#3a3a46','#5a4a1e','#2e5fb0','#6a1bb0','#7a2e1e'];
  for(var r=0;r<4;r++)for(var i=0;i<46;i++){
   var n=r*46+i;
   crowdSeed.push({x:14+i*20.6+(r%2)*9,y:64+r*34,s:0.82+r*0.14,
    skin:skins[n%5],shirt:shirts[(n*7)%8],ph:(n*137)%628/100,
    arms:(n*31)%10});}})();
 function drawCrowd(now){
  var h=heatShown,amp=reduced?0.6:(h/100)*7.5,speed=2.2+h/16;
  crowdSeed.forEach(function(c){
   var bounce=Math.abs(Math.sin(now/1000*speed+c.ph))*amp;
   var x=c.x,y=c.y-bounce,s=c.s;
   ctx.fillStyle=c.shirt;
   rr(x-8*s,y+7*s,16*s,15*s,5*s);ctx.fill();
   ctx.fillStyle=c.skin;ctx.beginPath();ctx.arc(x,y,6.4*s,0,7);ctx.fill();
   ctx.fillStyle='rgba(10,10,18,0.55)';
   ctx.beginPath();ctx.arc(x,y-2.4*s,6.4*s,Math.PI,0);ctx.fill();
   if(h>52&&c.arms<Math.round((h-45)/7)){
    var wav=Math.sin(now/160+c.ph)*3;
    ctx.strokeStyle=c.skin;ctx.lineWidth=3.4*s;ctx.lineCap='round';
    ctx.beginPath();ctx.moveTo(x-7*s,y+10*s);ctx.lineTo(x-13*s,y-9*s+wav);ctx.stroke();
    ctx.beginPath();ctx.moveTo(x+7*s,y+10*s);ctx.lineTo(x+13*s,y-9*s-wav);ctx.stroke();}});
  /* placards */
  if(h>38){
   [[150,'UVC'],[742,looks[leanAt[idx]>=0?0:1].name.split(' ')[0].toUpperCase()]].forEach(function(sg,i){
    var bob=reduced?0:Math.sin(now/300+i*2)*5*(h/100);
    ctx.strokeStyle='#8a6a3a';ctx.lineWidth=4;
    ctx.beginPath();ctx.moveTo(sg[0],150+bob);ctx.lineTo(sg[0],196+bob);ctx.stroke();
    ctx.fillStyle=i?'#f5c542':'#e8e8f0';rr(sg[0]-52,104+bob,104,46,6);ctx.fill();
    ctx.fillStyle='#14141c';ctx.font='900 21px system-ui,sans-serif';
    ctx.textAlign='center';ctx.fillText(sg[1].slice(0,9),sg[0],135+bob);});}
  /* phone flashes */
  if(flashesOn&&!reduced){
   var rate=h/100*0.55;
   if(Math.random()<rate)flashes.push({x:20+Math.random()*920,
    y:36+Math.random()*170,life:1});
   flashes=flashes.filter(function(f){return f.life>0;});
   flashes.forEach(function(f){
    f.life-=0.09;var a=Math.max(0,f.life);
    ctx.save();ctx.globalAlpha=a;
    ctx.fillStyle='#ffffff';ctx.beginPath();ctx.arc(f.x,f.y,3.2,0,7);ctx.fill();
    ctx.strokeStyle='rgba(255,255,255,0.85)';ctx.lineWidth=1.6;
    for(var k=0;k<4;k++){var ang=k*Math.PI/2+0.4;
     ctx.beginPath();ctx.moveTo(f.x+Math.cos(ang)*5,f.y+Math.sin(ang)*5);
     ctx.lineTo(f.x+Math.cos(ang)*13,f.y+Math.sin(ang)*13);ctx.stroke();}
    ctx.restore();});}
 }
 function drawArena(now){
  var g=ctx.createLinearGradient(0,0,0,H);
  g.addColorStop(0,'#070a18');g.addColorStop(0.5,'#101736');g.addColorStop(1,'#05060d');
  ctx.fillStyle=g;ctx.fillRect(0,0,W,H);
  ctx.save();
  ctx.translate(480,300);ctx.scale(1+(cam.z-1)*0.32,1+(cam.z-1)*0.32);
  ctx.translate(-480+(480-cam.x)*0.25,-300+(340-cam.y)*0.2);
  drawCrowd(now);
  ctx.restore();
  ctx.save();
  var shx=reduced?0:(Math.random()-0.5)*2*shake,
      shy=reduced?0:(Math.random()-0.5)*2*shake*0.7;
  ctx.translate(480+shx,340+shy);ctx.scale(cam.z,cam.z);ctx.translate(-cam.x,-cam.y);
  [180,480,780].forEach(function(lx){
   var lg=ctx.createRadialGradient(lx,120,8,lx,380,380);
   lg.addColorStop(0,'rgba(255,240,200,0.26)');lg.addColorStop(1,'rgba(255,240,200,0)');
   ctx.fillStyle=lg;ctx.beginPath();
   ctx.moveTo(lx-16,108);ctx.lineTo(lx+16,108);ctx.lineTo(lx+205,FLOOR);ctx.lineTo(lx-205,FLOOR);
   ctx.closePath();ctx.fill();
   ctx.fillStyle='#ffe9b0';ctx.beginPath();ctx.arc(lx,112,9,0,7);ctx.fill();
   ctx.fillStyle='rgba(255,233,176,0.25)';
   ctx.beginPath();ctx.arc(lx,112,20,0,7);ctx.fill();});
  /* cage fence */
  ctx.strokeStyle='rgba(150,170,220,0.17)';ctx.lineWidth=1;
  for(var fx=60;fx<=900;fx+=24){ctx.beginPath();ctx.moveTo(fx,196);ctx.lineTo(fx,FLOOR);ctx.stroke();}
  for(var fy=216;fy<FLOOR;fy+=24){ctx.beginPath();ctx.moveTo(60,fy);ctx.lineTo(900,fy);ctx.stroke();}
  ctx.strokeStyle='rgba(245,197,66,0.5)';ctx.lineWidth=4;
  ctx.strokeRect(60,194,840,FLOOR-194);
  ctx.fillStyle='rgba(245,197,66,0.75)';
  [60,900].forEach(function(px){ctx.fillRect(px-5,186,10,FLOOR-186);});
  /* mat */
  var mg=ctx.createRadialGradient(480,FLOOR+10,60,480,FLOOR+10,480);
  mg.addColorStop(0,'#2e3862');mg.addColorStop(1,'#11162c');
  ctx.fillStyle=mg;ctx.beginPath();ctx.ellipse(480,FLOOR+18,452,62,0,0,7);ctx.fill();
  ctx.strokeStyle='rgba(245,197,66,0.35)';ctx.lineWidth=3;
  ctx.beginPath();ctx.ellipse(480,FLOOR+18,338,43,0,0,7);ctx.stroke();
  ctx.strokeStyle='rgba(255,255,255,0.10)';
  ctx.beginPath();ctx.ellipse(480,FLOOR+18,190,26,0,0,7);ctx.stroke();
  ctx.fillStyle='rgba(255,255,255,0.15)';
  ctx.font='900 46px system-ui,sans-serif';ctx.textAlign='center';
  ctx.fillText('UVC',480,FLOOR+34);}
 function drawHair(L,hx,hy,dir,s){
  ctx.fillStyle=L.hairColor;var st=L.hairStyle;
  if(st==='bald'){ctx.fillStyle='rgba(255,255,255,0.28)';
   ctx.beginPath();ctx.ellipse(hx-dir*4*s,hy-15*s,10*s,5*s,-0.4,0,7);ctx.fill();return;}
  if(st==='afro'){for(var i=0;i<11;i++){var a=i/10*Math.PI;
    ctx.beginPath();ctx.arc(hx+Math.cos(a)*18*s,hy-12*s-Math.sin(a)*14*s,11.5*s,0,7);ctx.fill();}
   ctx.fillStyle='rgba(255,255,255,0.20)';
   [[-9,-22],[2,-27],[11,-20]].forEach(function(q){
    ctx.beginPath();ctx.arc(hx+q[0]*s,hy+q[1]*s,4.5*s,0,7);ctx.fill();});
   return;}
  if(st==='mohawk'){ctx.fillStyle='rgba(0,0,0,0.35)';
   ctx.beginPath();ctx.arc(hx,hy-7*s,20*s,Math.PI*0.94,Math.PI*2.04);ctx.fill();
   ctx.fillStyle=L.hairColor;
   for(var m=0;m<7;m++){var mx=hx-dir*(14-m*4.6)*s;
    poly([[mx-4*s,hy-15*s],[mx+4*s,hy-15*s],
          [mx+dir*2*s,hy-(36-Math.abs(m-3)*3.4)*s]],L.hairColor);}
   return;}
  if(st==='ponytail'||st==='braid'){
   ctx.beginPath();ctx.arc(hx,hy-7*s,20*s,Math.PI*0.92,Math.PI*2.02);ctx.fill();
   for(var b=0;b<5;b++)joint(hx-dir*(17+b*4.4)*s,hy+(2+b*11)*s,(7.4-b*0.8)*s,
    b%2?shade(L.hairColor,0.72):L.hairColor);
   ctx.fillStyle='#f5c542';ctx.fillRect(hx-dir*21*s,hy-4*s,7*s,5*s);
   return;}
  if(st==='dreads'||st==='cornrows'){
   ctx.beginPath();ctx.arc(hx,hy-7*s,21*s,Math.PI*0.9,Math.PI*2.05);ctx.fill();
   if(st==='cornrows'){ctx.strokeStyle='rgba(0,0,0,0.45)';ctx.lineWidth=2.6*s;
    for(var c2=-2;c2<=2;c2++){ctx.beginPath();
     ctx.arc(hx+c2*6*s,hy-8*s,13*s,Math.PI*1.05,Math.PI*1.95);ctx.stroke();}}
   [-17,-9,10,18].forEach(function(o,i){
    bone(hx+o*s,hy-4*s,hx+(o*1.15)*s,hy+(30+(i%2)*7)*s,7*s,L.hairColor);
    if(st==='dreads'){ctx.fillStyle='#f5c542';
     ctx.beginPath();ctx.arc(hx+(o*1.15)*s,hy+(31+(i%2)*7)*s,3.2*s,0,7);ctx.fill();
     ctx.fillStyle=L.hairColor;}});
   return;}
  if(st==='curly'){for(var ci=0;ci<9;ci++){var ca=ci/8*Math.PI;ctx.beginPath();ctx.arc(hx+Math.cos(ca)*17*s,hy-11*s-Math.sin(ca)*12*s,8*s,0,7);ctx.fill();}return;}
  if(st==='mullet'||st==='long'){ctx.beginPath();ctx.arc(hx,hy-7*s,20*s,Math.PI*0.92,Math.PI*2.02);ctx.fill();bone(hx-dir*17*s,hy-2*s,hx-dir*20*s,hy+(st==='long'?52:38)*s,11*s,L.hairColor);return;}
  if(st==='topknot'){ctx.fillStyle='rgba(0,0,0,0.35)';ctx.beginPath();ctx.arc(hx,hy-7*s,20*s,Math.PI*0.94,Math.PI*2.04);ctx.fill();ctx.fillStyle=L.hairColor;ctx.beginPath();ctx.arc(hx-dir*3*s,hy-27*s,10*s,0,7);ctx.fill();ctx.fillStyle='#f5c542';ctx.fillRect(hx-dir*10*s,hy-19*s,14*s,4*s);return;}
  if(st==='undercut'||st==='waves'){ctx.beginPath();ctx.arc(hx,hy-8*s,20*s,Math.PI*0.95,Math.PI*2.03);ctx.fill();ctx.fillRect(hx-20*s,hy-14*s,40*s,6*s);ctx.fillStyle='rgba(0,0,0,0.38)';ctx.fillRect(hx-20*s,hy-10*s,8*s,10*s);ctx.fillRect(hx+12*s,hy-10*s,8*s,10*s);if(st==='waves'){ctx.strokeStyle='rgba(255,255,255,0.3)';ctx.lineWidth=2.4*s;for(var wi=-1;wi<2;wi++){ctx.beginPath();ctx.arc(hx+wi*11*s,hy-17*s,7*s,Math.PI,0);ctx.stroke();}}return;}
  if(st==='spiky'){ctx.beginPath();ctx.arc(hx,hy-6*s,20*s,Math.PI*0.94,Math.PI*2.04);ctx.fill();
   for(var q2=0;q2<7;q2++){var sx=hx+(-17+q2*5.6)*s;
    poly([[sx-4*s,hy-15*s],[sx+4*s,hy-15*s],
          [sx+(q2%2?3:-2)*s,hy-(31-(q2%3)*3)*s]],L.hairColor);}
   return;}
  /* short / fade / buzz / slick */
  ctx.beginPath();ctx.arc(hx,hy-6*s,20*s,Math.PI*0.94,Math.PI*2.04);ctx.fill();
  ctx.fillRect(hx-20*s,hy-13*s,40*s,7*s);
  if(st==='fade'||st==='buzz'){ctx.fillStyle='rgba(0,0,0,0.38)';
   ctx.fillRect(hx-20*s,hy-11*s,9*s,12*s);ctx.fillRect(hx+11*s,hy-11*s,9*s,12*s);
   if(st==='buzz'){ctx.fillStyle='rgba(255,255,255,0.14)';
    ctx.fillRect(hx-14*s,hy-21*s,28*s,4*s);}}
  else if(st==='slick'){ctx.fillStyle='rgba(255,255,255,0.24)';
   for(var q3=0;q3<3;q3++)ctx.fillRect(hx+(-15+q3*4)*s,hy-(19-q3*2)*s,26*s,3.4*s);}
  else for(var q=0;q<5;q++)ctx.fillRect(hx+(-16+q*8)*s,hy-24*s,5*s,8*s);
 }
 function drawTattoo(L,x,y,dir,s){
  var t=L.tattoo;if(!t||t==='none'||t==='sleeve')return;
  ctx.save();ctx.translate(x,y);ctx.scale(dir*s,s);
  ctx.fillStyle='rgba(22,24,38,0.90)';ctx.strokeStyle='rgba(22,24,38,0.90)';
  if(t==='wings'){for(var w=0;w<4;w++){
    poly([[-4,-8+w*6],[-38-w*3,-22+w*10],[-33-w*3,-8+w*10],[-4,2+w*6]],
     'rgba(22,24,38,'+(0.92-w*0.15)+')');
    poly([[4,-8+w*6],[30-w*2,-18+w*9],[26-w*2,-6+w*9],[4,2+w*6]],
     'rgba(22,24,38,'+(0.80-w*0.13)+')');}
   poly([[-3,-10],[3,-10],[2,14],[0,18],[-2,14]],'rgba(22,24,38,0.92)');}
  else if(t==='skull'){poly([[-12,-8],[-7,-15],[7,-15],[12,-8],[12,5],
     [7,9],[7,16],[-7,16],[-7,9],[-12,5]],'rgba(22,24,38,0.92)');
   ctx.fillStyle='#f2ead8';
   ctx.beginPath();ctx.arc(-5,-2,3.6,0,7);ctx.fill();
   ctx.beginPath();ctx.arc(5,-2,3.6,0,7);ctx.fill();
   poly([[0,2],[2.4,7],[-2.4,7]],'#f2ead8');
   for(var ti=-2;ti<=2;ti++)ctx.fillRect(ti*3-0.8,10,1.6,5.4);}
  else if(t==='koi'){ctx.strokeStyle='#e8641e';ctx.lineWidth=8;ctx.lineCap='round';
   ctx.beginPath();ctx.arc(0,0,12,0.4,4.4);ctx.stroke();
   ctx.fillStyle='#1e7a8a';poly([[10,-10],[22,-18],[19,-2]],'#1e7a8a');
   poly([[-12,4],[-22,-2],[-18,10]],'#1e7a8a');
   ctx.fillStyle='#fff';ctx.beginPath();ctx.arc(-9,8,2.6,0,7);ctx.fill();
   ctx.strokeStyle='#1e7a8a';ctx.lineWidth=2.6;
   for(var wv=0;wv<3;wv++){ctx.beginPath();
    ctx.arc(-8+wv*8,16+wv*3,5,Math.PI,0);ctx.stroke();}}
  else if(t==='dragon'){poly([[-14,14],[-16,2],[-6,-6],[4,-2],[14,-8],[17,2],
     [8,7],[10,15],[0,18],[-8,16]],'rgba(20,96,58,0.92)');
   poly([[4,-2],[20,-14],[17,2]],'#c93a22');
   poly([[-6,-6],[-18,-14],[-16,2]],'#c93a22');
   ctx.fillStyle='#f5c542';ctx.beginPath();ctx.arc(11,0,2.2,0,7);ctx.fill();
   ctx.fillRect(-11,8,18,2.6);}
  else if(t==='tribal'){for(var i=0;i<4;i++)
    poly([[-18+i*10,12],[-13+i*10,-16+i*3],[-7+i*10,12]],'rgba(22,24,38,0.90)');
   poly([[-3,-14],[3,-14],[0,14]],'rgba(22,24,38,0.90)');}
  else if(t==='barbed'){ctx.lineWidth=3.2;ctx.beginPath();
   for(var b2=0;b2<=6;b2++){var bx=-20+b2*6.6,by=(b2%2?-7:7);
    if(b2===0)ctx.moveTo(bx,by);else ctx.lineTo(bx,by);}ctx.stroke();
   for(var b3=0;b3<4;b3++){ctx.beginPath();
    ctx.moveTo(-16+b3*10,-9);ctx.lineTo(-11+b3*10,9);ctx.stroke();
    ctx.beginPath();ctx.moveTo(-11+b3*10,-9);ctx.lineTo(-16+b3*10,9);ctx.stroke();}}
  else if(t==='crown'){poly([[-16,12],[-18,-6],[-8,3],[0,-12],[8,3],[18,-6],[16,12]],
     '#c9a227');ctx.fillStyle='#c9a227';ctx.fillRect(-16,12,32,5);
   ctx.fillStyle='#c8102e';
   [-10,0,10].forEach(function(o){ctx.beginPath();ctx.arc(o,7,2.8,0,7);ctx.fill();});
   ctx.fillStyle='#c9a227';ctx.beginPath();ctx.arc(0,-15,3,0,7);ctx.fill();}
  else if(t==='lightning'){poly([[6,-16],[-8,4],[-1,4],[-6,18],[10,-4],[2,-4]],
     '#f5c542');
   poly([[-14,-4],[-20,6],[-15,6],[-17,14],[-9,2],[-14,2]],'rgba(22,24,38,0.9)');
   poly([[14,-4],[20,6],[15,6],[17,14],[9,2],[14,2]],'rgba(22,24,38,0.9)');}
  else if(t==='octagon'){var oct=[];for(var oi=0;oi<8;oi++){
     var oa=Math.PI/8+oi*Math.PI/4;
     oct.push([Math.cos(oa)*17,Math.sin(oa)*15]);}
   poly(oct,'rgba(22,24,38,0.92)');
   ctx.fillStyle='#f5c542';ctx.font='900 10px system-ui,sans-serif';
   ctx.textAlign='center';ctx.fillText('UVC',0,3.6);}
  else if(t==='wolf'){poly([[-15,14],[-17,-6],[-7,0],[0,-13],[7,0],[17,-6],[15,14],[4,19],[0,15],[-4,19]],'rgba(22,24,38,0.92)');ctx.fillStyle='#f5c542';ctx.fillRect(-10,-1,5,4);ctx.fillRect(5,-1,5,4);poly([[-5,12],[5,12],[0,19]],'#f2ead8');}
  else if(t==='snake'){ctx.strokeStyle='#1e7a4a';ctx.lineWidth=7;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(-17,15);ctx.quadraticCurveTo(18,10,-10,-1);ctx.quadraticCurveTo(4,-9,13,-13);ctx.stroke();poly([[9,-17],[20,-12],[11,-7]],'#1e7a4a');ctx.strokeStyle='#c8102e';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(18,-12);ctx.lineTo(24,-12);ctx.stroke();}
  else if(t==='rose'){ctx.fillStyle='#c8102e';ctx.beginPath();ctx.arc(0,-2,12,0,7);ctx.fill();ctx.fillStyle='#7f1d1d';ctx.beginPath();ctx.arc(0,-2,7,0,7);ctx.fill();ctx.fillStyle='#f5c542';ctx.beginPath();ctx.arc(0,-2,3,0,7);ctx.fill();poly([[-3,9],[-20,17],[-4,18]],'#1e7a4a');poly([[3,9],[20,17],[4,18]],'#1e7a4a');}
  else if(t==='flames'){[-16,-8,0,8,16].forEach(function(o,i){poly([[o-5,17],[o,-13+Math.abs(o)*0.5],[o+5,17]],i%2?'#ff6a00':'#c8102e');});ctx.fillStyle='#f5c542';ctx.fillRect(-20,14,40,4);}
  else if(t==='tiger'){poly([[-16,-8],[-7,-15],[7,-15],[16,-8],[14,12],[0,19],[-14,12]],'#ff7a1a');ctx.fillStyle='rgba(22,24,38,0.92)';[-11,-4,4,11].forEach(function(o){ctx.fillRect(o,-13,3,11);});ctx.fillRect(-10,2,5,4);ctx.fillRect(5,2,5,4);poly([[-5,13],[5,13],[0,19]],'#f2ead8');}
  else if(t==='anchor'){ctx.fillRect(-2,-12,4,29);ctx.fillRect(-14,-6,28,4);ctx.lineWidth=4;ctx.beginPath();ctx.arc(0,-15,5,0,7);ctx.stroke();poly([[-19,8],[-7,18],[-19,19]],'rgba(22,24,38,0.92)');poly([[19,8],[7,18],[19,19]],'rgba(22,24,38,0.92)');}
  ctx.restore();}
 function drawHead(L,hx,hy,dir,s,hurt,now){
  /* neck + skull + jaw profile */
  bone(hx-dir*6*s,hy+16*s,hx-dir*9*s,hy+34*s,17*s,shade(L.skin,0.86));
  ctx.fillStyle=L.skin;ctx.beginPath();ctx.arc(hx,hy,21*s,0,7);ctx.fill();
  poly([[hx+dir*4*s,hy+8*s],[hx+dir*19*s,hy+10*s],[hx+dir*15*s,hy+21*s],
        [hx-dir*2*s,hy+21*s]],shade(L.skin,0.94)); /* jaw */
  poly([[hx+dir*18*s,hy-2*s],[hx+dir*27*s,hy+5*s],[hx+dir*17*s,hy+8*s]],
   shade(L.skin,0.9)); /* nose */
  ctx.fillStyle='rgba(0,0,0,0.15)';
  ctx.beginPath();ctx.arc(hx-dir*9*s,hy+4*s,15*s,0,7);ctx.fill();
  ctx.fillStyle='rgba(255,255,255,0.20)';
  ctx.beginPath();ctx.ellipse(hx+dir*8*s,hy-11*s,9*s,6*s,0.5,0,7);ctx.fill();
  joint(hx-dir*5*s,hy+3*s,5.4*s,shade(L.skin,0.82)); /* ear */
  drawHair(L,hx,hy,dir,s);
  /* brow + eye (X when hurt badly) */
  ctx.strokeStyle='rgba(16,16,22,0.9)';ctx.lineWidth=3.4*s;ctx.lineCap='round';
  ctx.beginPath();ctx.moveTo(hx+dir*6*s,hy-6*s);ctx.lineTo(hx+dir*16*s,hy-4*s);ctx.stroke();
  if(hurt>0.75){ctx.lineWidth=2.6*s;
   ctx.beginPath();ctx.moveTo(hx+dir*9*s,hy-1*s);ctx.lineTo(hx+dir*15*s,hy+5*s);ctx.stroke();
   ctx.beginPath();ctx.moveTo(hx+dir*15*s,hy-1*s);ctx.lineTo(hx+dir*9*s,hy+5*s);ctx.stroke();}
  else{ctx.fillStyle='#101016';
   ctx.beginPath();ctx.arc(hx+dir*12*s,hy+1*s,2.9*s,0,7);ctx.fill();}
  ctx.fillStyle='rgba(0,0,0,0.10)';
  ctx.beginPath();ctx.ellipse(hx+dir*10*s,hy+9*s,7*s,5*s,0.4,0,7);ctx.fill();
  ctx.fillStyle='rgba(20,16,12,0.28)';
  ctx.beginPath();ctx.ellipse(hx+dir*9*s,hy+17*s,10*s,5*s,0.2,0,7);ctx.fill();
  ctx.fillStyle='#f2f2f8';rr(hx+dir*6*s,hy+12*s,14*s,6*s,2*s);ctx.fill();
  if(hurt>0.4){ctx.fillStyle='rgba(200,16,46,0.75)';
   ctx.fillRect(hx+dir*15*s,hy+6*s,3.4*s,10*s);} /* cut */
 }
 function shorts(L,hipX,hipY,dir,s,bw,spread){
  poly([[hipX-30*s*bw,hipY-30*s],[hipX+30*s*bw,hipY-30*s],
        [hipX+(30+spread)*s*bw,hipY+26*s],[hipX+8*s,hipY+30*s],
        [hipX,hipY+6*s],[hipX-8*s,hipY+30*s],
        [hipX-(30+spread)*s*bw,hipY+26*s]],L.kit);
  ctx.fillStyle=shade(L.kit,0.7);
  poly([[hipX-30*s*bw,hipY-30*s],[hipX-8*s,hipY-30*s],
        [hipX-8*s,hipY+30*s],[hipX-(30+spread)*s*bw,hipY+26*s]],
   'rgba(0,0,0,0.22)');
  ctx.fillStyle='#14141c';ctx.fillRect(hipX-30*s*bw,hipY-34*s,60*s*bw,9*s);
  ctx.fillStyle='#f5c542';ctx.fillRect(hipX-30*s*bw,hipY-34*s,60*s*bw,2.4*s);
  ctx.font='900 '+(10*s)+'px system-ui,sans-serif';
  ctx.textAlign='center';ctx.fillText('UVC',hipX,hipY-26.5*s);
  ctx.strokeStyle='rgba(255,255,255,0.9)';ctx.lineWidth=2.2*s;ctx.lineCap='round';
  ctx.beginPath();ctx.moveTo(hipX-3*s,hipY-25*s);ctx.lineTo(hipX-5*s,hipY-14*s);
  ctx.moveTo(hipX+3*s,hipY-25*s);ctx.lineTo(hipX+5*s,hipY-14*s);ctx.stroke();
  var acc=({ '#c8102e':'#f5c542','#f5c542':'#14141c','#1450b4':'#e8e8f0',
   '#0a7a42':'#f5c542','#6a1bb0':'#cfd2e0','#111318':'#f5c542',
   '#e8e8e8':'#c8102e','#ff6a00':'#14141c','#0a7a7a':'#f5c542',
   '#e85d9e':'#14141c','#0b3d91':'#cfd2e0','#3f6212':'#f5c542','#7f1d1d':'#f2ead8','#164e63':'#ff6a00','#a21caf':'#14141c','#334155':'#f5c542'})[L.kit]||'#f5c542';
  /* scheme side panel + diagonal slash + accent hem */
  poly([[hipX+dir*19*s*bw,hipY-30*s],[hipX+dir*30*s*bw,hipY-30*s],
        [hipX+dir*(30+spread)*s*bw,hipY+26*s],[hipX+dir*17*s*bw,hipY+28*s]],acc);
  poly([[hipX-dir*4*s,hipY-24*s],[hipX+dir*18*s*bw,hipY-24*s],
        [hipX+dir*6*s,hipY+28*s],[hipX-dir*2*s,hipY+28*s]],'rgba(0,0,0,0.26)');
  ctx.fillStyle=acc;
  ctx.fillRect(hipX-(30+spread)*s*bw,hipY+22*s,(22+spread)*s*bw,4.4*s);
  ctx.fillRect(hipX+8*s,hipY+26*s,(22+spread)*s*bw,4.4*s);
  ctx.font='900 '+(13*s)+'px system-ui,sans-serif';ctx.textAlign='center';
  ctx.fillStyle='rgba(255,255,255,0.9)';
  ctx.fillText('UVC',hipX-dir*13*s*bw,hipY+8*s);}

 /* ---- V5 human builds + stances (Jay Dec 26: "they dont look
    human, like praying mantis men... Slim, Athletic and Chunky
    for all weightclasses and genders, fighting stances are very
    off" + pixel frame reference: load/spring/smear/hit).
    Root cause of mantis: stance 122px wide on 100px legs with
    IK knees/elbows jutting 30-48px, tube torso, insect taper.
    V5: explicit human skeleton — bladed stance, feet under hips,
    knees tracking over toes, elbows tucked to ribs, chin behind
    the lead shoulder — and three real body types whose mass
    sits in shoulders/chest/waist/hips/thighs/arms, scaled by
    weight class and gender. ---- */
 function buildProfile(L){
  var b=L.build==='Chunky'||L.build==='Powerful'?'Chunky':
   L.build==='Slim'||L.build==='Lean'?'Slim':'Athletic';
  var div=String(L.division||'');
  var female=div.indexOf('Women')===0;
  var cls=div.indexOf('Heavyweight')>=0?'Heavy':
   div.indexOf('Flyweight')>=0?'Fly':'Light';
  var base={Slim:{sh:31,chest:26,waist:20,hip:23,thigh:27,calf:18,arm:14,fore:12,neck:12,belly:0},
   Athletic:{sh:37,chest:32,waist:24,hip:26,thigh:33,calf:22,arm:17,fore:14,neck:14,belly:1},
   Chunky:{sh:43,chest:39,waist:35,hip:33,thigh:39,calf:26,arm:20,fore:16,neck:17,belly:10}}[b];
  var P={},k;for(k in base)P[k]=base[k];
  var scale=cls==='Heavy'?1.05:cls==='Fly'?0.94:1;
  if(cls==='Heavy'){P.chest*=1.1;P.waist*=1.12;P.hip*=1.1;P.thigh*=1.12;P.arm*=1.08;}
  if(cls==='Fly'){P.chest*=0.94;P.waist*=0.94;P.thigh*=0.94;}
  if(female){scale*=0.96;P.sh*=0.88;P.chest*=0.94;P.waist*=0.9;
   P.hip*=1.13;P.thigh*=1.03;P.arm*=0.9;P.neck*=0.9;}
  P.build=b;P.female=female;P.cls=cls;P.scale=scale;return P;}
 function limb(x1,y1,x2,y2,w1,w2,color){
  /* muscle limb: thick at the proximal end, honest taper, bulge
     in the first third — thigh/calf/bicep mass, not a stick */
  var dx=x2-x1,dy=y2-y1,len=Math.max(1,Math.hypot(dx,dy)),
   nx=-dy/len,ny=dx/len;
  var mx=x1+dx*0.34,my=y1+dy*0.34,wm=Math.max(w1,w2)*1.06;
  poly([[x1+nx*(w1/2+3),y1+ny*(w1/2+3)],[mx+nx*(wm/2+3),my+ny*(wm/2+3)],
        [x2+nx*(w2/2+3),y2+ny*(w2/2+3)],[x2-nx*(w2/2+3),y2-ny*(w2/2+3)],
        [mx-nx*(wm/2+3),my-ny*(wm/2+3)],[x1-nx*(w1/2+3),y1-ny*(w1/2+3)]],
   'rgba(8,8,16,0.85)');
  poly([[x1+nx*w1/2,y1+ny*w1/2],[mx+nx*wm/2,my+ny*wm/2],
        [x2+nx*w2/2,y2+ny*w2/2],[x2-nx*w2/2,y2-ny*w2/2],
        [mx-nx*wm/2,my-ny*wm/2],[x1-nx*w1/2,y1-ny*w1/2]],color);
  poly([[x1+nx*w1/2,y1+ny*w1/2],[mx+nx*wm/2,my+ny*wm/2],
        [x2+nx*w2/2,y2+ny*w2/2],[x2,y2],[mx,my],[x1,y1]],
   'rgba(255,255,255,0.15)');
  poly([[mx-nx*wm/2,my-ny*wm/2],[x2-nx*w2/2,y2-ny*w2/2],
        [x2-nx*w2*0.1,y2-ny*w2*0.1],[mx-nx*wm*0.14,my-ny*wm*0.14]],
   'rgba(0,0,0,0.18)');
  /* V7 pixel steps: hard-edged shade bands across the limb so it
     reads as a sprite at phone size, not a smooth tube */
  for(var ps=1;ps<=3;ps++){var pt=ps/4,
   px=x1+dx*pt,py=y1+dy*pt,pw=(w1+(w2-w1)*pt)*0.46;
   ctx.strokeStyle=ps%2?'rgba(0,0,0,0.13)':'rgba(255,255,255,0.10)';
   ctx.lineWidth=3;ctx.beginPath();
   ctx.moveTo(px+nx*pw,py+ny*pw);ctx.lineTo(px-nx*pw,py-ny*pw);ctx.stroke();}
  joint(x1,y1,w1*0.46,color);joint(x2,y2,w2*0.46,shade(color,0.96));}
 function armTo(sh,el,hand,P,color){
  limb(sh.x,sh.y,el.x,el.y,P.arm,P.arm*0.74,color);
  limb(el.x,el.y,hand.x,hand.y,P.fore*1.28,P.fore*0.82,shade(color,0.96));}
 function legTo(hip,knee,ankle,P,color){
  limb(hip.x,hip.y,knee.x,knee.y,P.thigh,P.thigh*0.6,color);
  limb(knee.x,knee.y,ankle.x,ankle.y,P.calf*1.3,P.calf*0.66,shade(color,0.95));}
 function drawFighter(L,p,now,side){
  var dir=p.dir,s=1.34;
  var P=buildProfile(L),bw=P.hip/24;
  var idle=(p.down>0.4||p.ground>0.4||reduced)?0:Math.sin(now/230+side*2.1)*3.4;
  var x=p.x,y=p.y+idle;
  ctx.fillStyle='rgba(0,0,0,0.48)';
  ctx.beginPath();ctx.ellipse(x,FLOOR+16,(p.down>0.4||p.ground>0.4)?118:64,12,0,0,7);ctx.fill();
  var ext=strikeExt();
  if(p.down>=0.55||(p.ground>0.55&&p.top<0.5)||(p.ground>0.55&&p.top>=0.5)){
   /* V7 GROUND UNTANGLED (Jay Dec 26: "ground still tangled").
      One canonical side-profile scene both fighters compute from
      the TOP fighter's facing direction A, so the two bodies can
      never drift into each other: bottom fighter's head is always
      at the far end, hips mid-mat, and each position reads at a
      glance — GUARD: bottom knees up, feet framing the kneeling
      top fighter. SIDE CONTROL: top cross-side, chest over the
      bottom chest, knees posted either side. MOUNT: top astride
      the waist, knees pinning, sitting tall to strike. BACK:
      bottom prone, top chest-to-back with hooks in, arm hunting
      the choke. Far-side limbs draw darker + thinner (depth),
      near-side limbs full mass — pixel depth, not a tangle. */
   var flat=p.down>=0.55&&p.ground<0.55;
   var A=p.top>=0.5?dir:-dir; /* top fighter faces A */
   var cx=function(off){return 480+A*off;};
   var struggle=reduced?0:Math.sin(now/180+side)*3;
   var press=reduced?0:Math.sin(now/260+side)*2.4;
   var style=flat?-1:p.groundStyle; /* 0 side/top 1 guard 2 mount 3 back */
   var far=shade(L.skin,0.72),near=L.skin;
   function gLeg(hip,knee,ankle,isFar){
    limb(hip.x,hip.y,knee.x,knee.y,isFar?P.thigh*0.82:P.thigh,
     P.thigh*0.58,isFar?far:near);
    limb(knee.x,knee.y,ankle.x,ankle.y,isFar?P.calf*1.05:P.calf*1.3,
     P.calf*0.64,isFar?shade(L.skin,0.66):shade(L.skin,0.95));
    joint(knee.x,knee.y,isFar?10:12,isFar?far:near);}
   function gArm(sh,el,hand,isFar){
    limb(sh.x,sh.y,el.x,el.y,isFar?P.arm*0.85:P.arm,P.arm*0.72,
     isFar?far:near);
    limb(el.x,el.y,hand.x,hand.y,P.fore*1.2,P.fore*0.8,
     isFar?shade(L.skin,0.68):shade(L.skin,0.96));}
   if(p.top<0.5||flat){
    /* ---- BOTTOM fighter: head far end (+A), hips mid-mat ---- */
    var head={x:cx(168),y:FLOOR-30};
    var sh={x:cx(122),y:FLOOR-34};
    var hip={x:cx(28),y:FLOOR-30};
    if(style===3){head.y=FLOOR-24;sh.y=FLOOR-40;hip.y=FLOOR-38;} /* prone */
    /* far leg first (depth), then torso, then near leg */
    if(style===1){ /* guard: knees up, feet frame the top man */
     gLeg({x:hip.x-A*6,y:hip.y-8},{x:cx(-52),y:FLOOR-118+struggle},
      {x:cx(-118),y:FLOOR-72},true);
    }else if(style===2){ /* mount: legs flat, feet planted */
     gLeg({x:hip.x-A*4,y:hip.y-4},{x:cx(-72),y:FLOOR-34},
      {x:cx(-150),y:FLOOR-16},true);
    }else if(style===3){ /* back: prone, legs trailing */
     gLeg({x:hip.x-A*4,y:hip.y-2},{x:cx(-78),y:FLOOR-26},
      {x:cx(-158),y:FLOOR-14},true);
    }else{ /* side control / flat: legs extended, slight bend */
     gLeg({x:hip.x-A*4,y:hip.y-4},{x:cx(-84),y:FLOOR-30+struggle*0.4},
      {x:cx(-166),y:FLOOR-18},true);
    }
    /* torso: chest up (guard/side/mount) or prone (back) */
    limb(hip.x,hip.y,sh.x,sh.y,P.chest+16,P.chest+6,near);
    if(style!==3)drawTattoo(L,cx(92),FLOOR-52,-A,s*0.6);
    shorts(L,hip.x,hip.y+2,-A,s*0.82,bw,14);
    if(style===1){
     gLeg({x:hip.x+A*4,y:hip.y-14},{x:cx(-34),y:FLOOR-136-struggle},
      {x:cx(-104),y:FLOOR-96},false);
     footAt(cx(-118),FLOOR-66,A,L,true);
     footAt(cx(-104),FLOOR-90,A,L,true);
     /* arms: grips on the top fighter's wrists/collar */
     gArm(sh,{x:cx(70),y:FLOOR-88},{x:cx(-6),y:FLOOR-104+struggle},true);
     glove(cx(-12),FLOOR-106+struggle,14,L,-A);
     gArm({x:sh.x+A*8,y:sh.y-10},{x:cx(84),y:FLOOR-104},
      {x:cx(16),y:FLOOR-128-struggle},false);
     glove(cx(10),FLOOR-130-struggle,14,L,-A);
    }else if(style===2){
     gLeg({x:hip.x+A*6,y:hip.y-10},{x:cx(-58),y:FLOOR-52},
      {x:cx(-132),y:FLOOR-30},false);
     footAt(cx(-150),FLOOR-10,-A,L,true);
     footAt(cx(-132),FLOOR-24,-A,L,true);
     /* arms covering up against ground and pound */
     gArm(sh,{x:cx(96),y:FLOOR-84},{x:cx(150),y:FLOOR-78},true);
     glove(cx(154),FLOOR-80,14,L,-A);
     gArm({x:sh.x+A*8,y:sh.y-10},{x:cx(104),y:FLOOR-102},
      {x:cx(158),y:FLOOR-96+struggle},false);
     glove(cx(162),FLOOR-98+struggle,14,L,-A);
    }else if(style===3){
     gLeg({x:hip.x+A*6,y:hip.y-8},{x:cx(-62),y:FLOOR-40},
      {x:cx(-140),y:FLOOR-26},false);
     footAt(cx(-158),FLOOR-8,-A,L,true);
     footAt(cx(-140),FLOOR-20,-A,L,true);
     /* hands fighting the choking arm at the neck */
     gArm(sh,{x:cx(92),y:FLOOR-76},{x:cx(146),y:FLOOR-58},true);
     glove(cx(150),FLOOR-56,14,L,-A);
     gArm({x:sh.x+A*8,y:sh.y-8},{x:cx(100),y:FLOOR-92},
      {x:cx(152),y:FLOOR-72+struggle},false);
     glove(cx(156),FLOOR-74+struggle,14,L,-A);
    }else{
     gLeg({x:hip.x+A*6,y:hip.y-10},{x:cx(-66),y:FLOOR-48-struggle*0.4},
      {x:cx(-146),y:FLOOR-34},false);
     footAt(cx(-166),FLOOR-12,-A,L,true);
     footAt(cx(-146),FLOOR-28,-A,L,true);
     if(flat){ /* dropped: arms sprawled */
      gArm(sh,{x:cx(84),y:FLOOR-70},{x:cx(52),y:FLOOR-108},true);
      glove(cx(48),FLOOR-112,14,L,-A);
      gArm({x:sh.x+A*8,y:sh.y-8},{x:cx(160),y:FLOOR-66},
       {x:cx(196),y:FLOOR-40},false);
      glove(cx(200),FLOOR-38,14,L,-A);
     }else{ /* framing against the crossface */
      gArm(sh,{x:cx(82),y:FLOOR-84},{x:cx(38),y:FLOOR-108+struggle},true);
      glove(cx(32),FLOOR-110+struggle,14,L,-A);
      gArm({x:sh.x+A*8,y:sh.y-10},{x:cx(98),y:FLOOR-100},
       {x:cx(142),y:FLOOR-92-struggle},false);
      glove(cx(146),FLOOR-94-struggle,14,L,-A);
     }
    }
    drawHead(L,head.x,head.y,-A,s*0.94,p.down,now);
    if(flat&&!reduced)for(var st2=0;st2<3;st2++){
     var sa=now/420+st2*2.1;
     ctx.fillStyle='#ffd23f';ctx.font='900 17px system-ui,sans-serif';
     ctx.textAlign='center';
     ctx.fillText('★',head.x+Math.cos(sa)*34,head.y-30+Math.sin(sa)*9);}
    return;
   }
   /* ---- TOP fighter ---- */
   var pExt=p.punch>0.4?ext:0;
   if(style===1){ /* inside guard: kneeling, posture tall */
    var hipT={x:cx(-128),y:FLOOR-92+press};
    var shT={x:cx(-104),y:FLOOR-186+press};
    gLeg(hipT,{x:cx(-176),y:FLOOR-14},{x:cx(-224),y:FLOOR-10},true);
    footAt(cx(-224),FLOOR-4,-A,L,true);
    limb(hipT.x,hipT.y,shT.x,shT.y,P.chest+14,P.chest+4,near);
    drawTattoo(L,cx(-96),FLOOR-150,A,s*0.6);
    shorts(L,hipT.x,hipT.y+4,A,s*0.82,bw,12);
    gLeg({x:hipT.x+A*10,y:hipT.y-6},{x:cx(-72),y:FLOOR-16},
     {x:cx(-28),y:FLOOR-12},false);
    footAt(cx(-28),FLOOR-6,A,L,true);
    /* one hand posts on the bottom knee, other strikes/grips */
    gArm(shT,{x:cx(-64),y:FLOOR-140},{x:cx(-38),y:FLOOR-122},true);
    glove(cx(-34),FLOOR-120,14,L,A);
    var gh={x:cx(-52+44*pExt),y:FLOOR-168+34*pExt};
    gArm({x:shT.x+A*10,y:shT.y+6},{x:cx(-58),y:FLOOR-132},gh,false);
    glove(gh.x+A*6,gh.y,15,L,A);
    drawHead(L,cx(-88),FLOOR-216+press,A,s*0.94,0,now);
    return;
   }
   if(style===2){ /* mount: astride the waist, sitting tall */
    var hipM={x:cx(30),y:FLOOR-86+press};
    var shM={x:cx(42),y:FLOOR-188+press};
    gLeg(hipM,{x:cx(-34),y:FLOOR-18},{x:cx(-84),y:FLOOR-12},true);
    footAt(cx(-84),FLOOR-6,-A,L,true);
    limb(hipM.x,hipM.y,shM.x,shM.y,P.chest+14,P.chest+4,near);
    drawTattoo(L,cx(52),FLOOR-152,A,s*0.6);
    shorts(L,hipM.x,hipM.y+4,A,s*0.82,bw,16);
    gLeg({x:hipM.x+A*12,y:hipM.y-4},{x:cx(104),y:FLOOR-20},
     {x:cx(148),y:FLOOR-14},false);
    footAt(cx(148),FLOOR-8,A,L,true);
    /* post hand + hammerfist/elbow from height */
    gArm(shM,{x:cx(86),y:FLOOR-140},{x:cx(118),y:FLOOR-104},true);
    glove(cx(122),FLOOR-102,14,L,A);
    if(p.strikeType==='gnpelbow'&&p.punch>0.4){
     var eh={x:cx(66+52*pExt),y:FLOOR-196+64*pExt};
     gArm({x:shM.x+A*10,y:shM.y+4},{x:cx(96),y:FLOOR-168+40*pExt},eh,false);
     joint(eh.x,eh.y,11,near);glove(eh.x-A*20,eh.y-16,14,L,A);
    }else{
     var hh={x:cx(58+56*pExt),y:FLOOR-224+96*pExt};
     gArm({x:shM.x+A*10,y:shM.y+4},{x:cx(88),y:FLOOR-186+44*pExt},hh,false);
     glove(hh.x+A*6,hh.y,15,L,A);
    }
    drawHead(L,cx(58),FLOOR-218+press,A,s*0.94,0,now);
    return;
   }
   if(style===3){ /* back control: chest to back, hooks in */
    var hipB={x:cx(-6),y:FLOOR-72+press};
    var shB={x:cx(74),y:FLOOR-104+press};
    /* far hook around the waist */
    gLeg(hipB,{x:cx(44),y:FLOOR-34},{x:cx(96),y:FLOOR-52},true);
    footAt(cx(96),FLOOR-46,A,L,true);
    limb(hipB.x,hipB.y,shB.x,shB.y,P.chest+14,P.chest+4,near);
    shorts(L,hipB.x,hipB.y+4,A,s*0.82,bw,12);
    /* near hook */
    gLeg({x:hipB.x+A*10,y:hipB.y-8},{x:cx(62),y:FLOOR-24},
     {x:cx(112),y:FLOOR-38},false);
    footAt(cx(112),FLOOR-32,A,L,true);
    /* seatbelt grip: one arm over the shoulder to the neck */
    gArm(shB,{x:cx(118),y:FLOOR-84},{x:cx(152),y:FLOOR-52},true);
    glove(cx(156),FLOOR-50,14,L,A);
    gArm({x:shB.x+A*8,y:shB.y+8},{x:cx(104),y:FLOOR-66},
     {x:cx(140),y:FLOOR-78+press},false);
    glove(cx(144),FLOOR-80+press,14,L,A);
    drawHead(L,cx(104),FLOOR-128+press,A,s*0.94,0,now);
    return;
   }
   /* side control (style 0): cross-side, chest heavy */
   var hipS={x:cx(-44),y:FLOOR-78+press};
   var shS={x:cx(58),y:FLOOR-112+press};
   gLeg(hipS,{x:cx(-108),y:FLOOR-16},{x:cx(-158),y:FLOOR-12},true);
   footAt(cx(-158),FLOOR-6,-A,L,true);
   limb(hipS.x,hipS.y,shS.x,shS.y,P.chest+16,P.chest+6,near);
   drawTattoo(L,cx(30),FLOOR-118,A,s*0.58);
   shorts(L,hipS.x,hipS.y+4,A,s*0.82,bw,12);
   gLeg({x:hipS.x+A*12,y:hipS.y-4},{x:cx(28),y:FLOOR-18},
    {x:cx(74),y:FLOOR-14},false);
   footAt(cx(74),FLOOR-8,A,L,true);
   /* crossface arm to the far side of the head, underhook arm */
   gArm(shS,{x:cx(104),y:FLOOR-88},{x:cx(158),y:FLOOR-62},true);
   glove(cx(162),FLOOR-60,14,L,A);
   if(p.punch>0.4){
    var kh={x:cx(84+34*pExt),y:FLOOR-150+52*pExt};
    gArm({x:shS.x+A*8,y:shS.y+10},{x:cx(78),y:FLOOR-104},kh,false);
    glove(kh.x+A*6,kh.y,15,L,A);
   }else{
    gArm({x:shS.x+A*8,y:shS.y+10},{x:cx(66),y:FLOOR-66},
     {x:cx(104),y:FLOOR-48},false);
    glove(cx(108),FLOOR-46,14,L,A);
   }
   drawHead(L,cx(90),FLOOR-140+press,A,s*0.94,0,now);
   return;
  }
  /* standing — V5 human skeleton. Bladed MMA stance: feet under
     the hips (lead +40 / rear -46, was +62/-60), knees tracking
     over the toes with a soft bend, hips under shoulders, chin
     tucked behind the lead shoulder, lead hand at cheek height,
     rear hand on the chin, elbows pinned to the ribs. Explicit
     joints art-directed like the pixel frame reference
     (load -> spring -> smear -> hit), no IK jut. */
  var hs=P.scale,crouch=p.level*42;
  /* airborne flying knee + suplex lift raise the WHOLE body */
  if(p.strikeType==='flyingknee'&&p.kick>0.4)y-=Math.sin(clamp(phase,0,1)*Math.PI)*46;
  if(p.td==='suplex')y-=Math.sin(smooth(clamp(phase/0.72,0,1))*Math.PI)*30;
  var hipY=y-118*hs+crouch,shY=hipY-74*hs+p.lean*6;
  var hipX=x+p.lean*dir*14,shX=x+dir*(8+p.lean*34);
  var sway=p.hurt&&!reduced?Math.sin(now/125)*8*p.hurt:0;
  shX+=sway*dir;
  var shuffle=reduced?0:Math.sin(now/190+side*3)*3.4*(1-p.level);
  var tdExt=p.td?smooth(clamp(phase/0.72,0,1)):0;
  var sprawlExt=p.sprawl?smooth(clamp(phase/0.6,0,1)):0;
  if(sprawlExt>0){hipY+=24*sprawlExt;hipX-=dir*26*sprawlExt;
   shY+=14*sprawlExt;shX-=dir*8*sprawlExt;}
  /* strike identity first so the shoulders can rotate into it */
  var pExt2=p.punch>0.4?ext:0,sType=p.strikeType,cExt=pExt2;
  if((sType==='combo'||sType==='powercombo')&&p.punch>0.4){
   var third=Math.min(2,Math.floor(phase*3)),lp=phase*3-third;
   cExt=lp<0.5?smooth(lp/0.5):1-smooth((lp-0.5)/0.5);
   sType=comboSeqFor(cur(),idx)[third];}
  var rearStrike=['cross','overhand','uppercut','superman','bodycross','dirtybox'].indexOf(sType)>=0;
  if(p.punch>0.4&&cExt>0)shX+=dir*(rearStrike?11:4)*cExt; /* hip/shoulder turn */
  var headX=shX+dir*15-p.headSnap*dir*12*(phase<0.7?1:0.4);
  var headY=shY-36*hs;
  var leadSh={x:shX+dir*P.sh*0.52,y:shY+10};
  var rearSh={x:shX-dir*P.sh*0.4,y:shY+12};
  /* ---- legs ---- */
  var gait=p.walk&&!reduced?Math.sin(now/170+side*3)*26:0;
  var rearHip={x:hipX-dir*11,y:hipY+8},leadHip={x:hipX+dir*11,y:hipY+8};
  var rearAnkle={x:x-dir*(46+34*sprawlExt)+shuffle-gait,
   y:y-4-Math.max(0,-gait)*0.32};
  var rearKnee={x:(rearHip.x+rearAnkle.x)/2+dir*10,
   y:(rearHip.y+rearAnkle.y)/2-2};
  legTo(rearHip,rearKnee,rearAnkle,P,shade(L.skin,0.86));
  footAt(rearAnkle.x,rearAnkle.y+4,dir,L,sprawlExt>0.3);
  var kExt=p.kick>0.4?ext:0;
  var leadAnkle={x:x+dir*(40+18*tdExt)-shuffle+gait,
   y:y-4-Math.max(0,gait)*0.32};
  var leadKnee={x:(leadHip.x+leadAnkle.x)/2+dir*12,
   y:(leadHip.y+leadAnkle.y)/2-4};
  if(kExt>0.02){
   /* reference frames: LOAD chamber (knee up, shin folded) ->
      SPRING/SMEAR extension -> HIT -> rechamber -> stance */
   var kType=p.strikeType||'bodykick';
   var chKnee={x:hipX+dir*54,y:hipY-36*hs};
   var chAnkle={x:hipX+dir*24,y:hipY+18};
   var tAnkle,tKnee;
   if(kType==='legkick'||kType==='calfkick'||kType==='insidelegkick'){tAnkle={x:hipX+dir*118,y:y-(kType==='calfkick'?46:62)};}
   else if(kType==='footstomp'){tAnkle={x:hipX+dir*86,y:y-14};}
   else if(kType==='headkick'||kType==='questionmark'||kType==='spinheel'||kType==='spinwheel'){tAnkle={x:hipX+dir*116,y:shY-56};}
   else if(kType==='sidekick'){tAnkle={x:hipX+dir*138,y:hipY-22};}
   else if(kType==='teep'){tAnkle={x:hipX+dir*132,y:hipY-18};}
   else if(kType==='knee'||kType==='thaiknee'||kType==='flyingknee'){tAnkle={x:hipX+dir*60,y:hipY+8};}
   else{tAnkle={x:hipX+dir*124,y:hipY-4};}
   if(kType==='knee'||kType==='thaiknee'||kType==='flyingknee')tKnee={x:hipX+dir*98,y:hipY-42*hs};
   else tKnee={x:(leadHip.x+tAnkle.x)/2+dir*8,
    y:(leadHip.y+tAnkle.y)/2-(kType==='teep'?2:16)};
   if(kExt<0.3){var ct=smooth(kExt/0.3);
    leadKnee={x:lerp(leadKnee.x,chKnee.x,ct),y:lerp(leadKnee.y,chKnee.y,ct)};
    leadAnkle={x:lerp(leadAnkle.x,chAnkle.x,ct),y:lerp(leadAnkle.y,chAnkle.y,ct)};}
   else{var tt=smooth(clamp((kExt-0.3)/0.7,0,1));
    leadKnee={x:lerp(chKnee.x,tKnee.x,tt),y:lerp(chKnee.y,tKnee.y,tt)};
    leadAnkle={x:lerp(chAnkle.x,tAnkle.x,tt),
     y:lerp(chAnkle.y,tAnkle.y,tt)-Math.sin(tt*Math.PI)*(kType==='headkick'?10:4)};}
   legTo(leadHip,leadKnee,leadAnkle,P,L.skin);
   if(kType==='knee'||kType==='thaiknee'||kType==='flyingknee'){joint(leadKnee.x,leadKnee.y,14,shade(L.skin,0.94));}
   else footAt(leadAnkle.x,leadAnkle.y+4,dir,L,true);
   if(kExt>0.55){ctx.strokeStyle='rgba(255,255,255,0.3)';ctx.lineWidth=3;
    for(var ml=0;ml<3;ml++){ctx.beginPath();
     ctx.moveTo(leadAnkle.x-dir*58,leadAnkle.y-20+ml*14);
     ctx.lineTo(leadAnkle.x-dir*16,leadAnkle.y-20+ml*14);ctx.stroke();}}
  }else{
   legTo(leadHip,leadKnee,leadAnkle,P,L.skin);
   footAt(leadAnkle.x,leadAnkle.y+4,dir,L,tdExt>0.3);
  }
  /* ---- torso: shoulders -> chest -> waist/belly -> hips ---- */
  var midX=(shX+hipX)/2,midY=(shY+hipY)/2+8;
  var torso=[[shX-dir*P.sh*0.55,shY-2],[shX+dir*P.sh*0.6,shY+2],
   [shX+dir*P.chest*0.62,shY+30],[midX+dir*(P.waist*0.62+P.belly),midY],
   [hipX+dir*P.hip*0.64,hipY+12],[hipX-dir*P.hip*0.64,hipY+12],
   [midX-dir*P.waist*0.62,midY],[shX-dir*P.chest*0.58,shY+28]];
  poly(torso,L.skin);
  ctx.strokeStyle='rgba(8,8,16,0.75)';ctx.lineWidth=3;ctx.beginPath();
  torso.forEach(function(pt,i){if(i===0)ctx.moveTo(pt[0],pt[1]);
   else ctx.lineTo(pt[0],pt[1]);});ctx.closePath();ctx.stroke();
  poly([[shX-dir*P.sh*0.55,shY-2],[shX-dir*P.chest*0.2,shY+4],
        [midX-dir*P.waist*0.2,midY],[hipX-dir*P.hip*0.64,hipY+12],
        [midX-dir*P.waist*0.62,midY],[shX-dir*P.chest*0.58,shY+28]],
   'rgba(0,0,0,0.16)'); /* back in shade, chest to the light */
  if(P.female){
   /* kit top, same for every women's division/build */
   poly([[shX-dir*P.sh*0.5,shY+12],[shX+dir*P.sh*0.58,shY+14],
         [shX+dir*P.chest*0.6,shY+42],[shX-dir*P.chest*0.55,shY+42]],
    L.kit);
   ctx.fillStyle='#f5c542';
   ctx.fillRect(Math.min(shX-dir*P.sh*0.5,shX+dir*P.sh*0.58),shY+40,
    P.sh*1.08,4);
  }else{
   ctx.fillStyle='rgba(255,255,255,0.13)';
   ctx.beginPath();ctx.ellipse(shX+dir*P.chest*0.3,shY+28,
    P.chest*0.34,11,dir*0.25,0,7);ctx.fill(); /* pec */
   ctx.strokeStyle='rgba(0,0,0,0.22)';ctx.lineWidth=2.4;
   ctx.beginPath();ctx.moveTo(shX+dir*P.chest*0.1,shY+16);
   ctx.lineTo(midX+dir*P.waist*0.18,midY+16);ctx.stroke();
   if(P.belly<6)for(var ab=0;ab<2;ab++){
    var ay2=shY+48+ab*16;
    ctx.beginPath();ctx.moveTo(midX+dir*2-P.waist*0.34,ay2);
    ctx.lineTo(midX+dir*2+P.waist*0.34,ay2);ctx.stroke();}
   else{ctx.fillStyle='rgba(255,255,255,0.10)';
    ctx.beginPath();ctx.ellipse(midX+dir*P.waist*0.34,midY+8,
     P.waist*0.42,20,0,0,7);ctx.fill();
    joint(midX+dir*(P.waist*0.5+P.belly*0.7),midY+14,2.6,'rgba(0,0,0,0.35)');}
  }
  drawTattoo(L,shX+dir*P.chest*0.3,shY+(P.female?24:32),dir,0.58);
  shorts(L,hipX,hipY+2,dir,0.98,bw,6); /* waistband over lower torso: body IN the shorts */
  /* traps + neck into the head */
  limb(shX,shY+8,headX-dir*5,headY+18,P.neck+7,P.neck,shade(L.skin,0.9));
  joint(rearSh.x,rearSh.y,P.arm*0.78,shade(L.skin,0.9));
  joint(leadSh.x,leadSh.y,P.arm*0.8,L.skin);
  /* ---- arms: elbows tucked, gloves home at the chin ---- */
  var drop=p.hurt*22,bobG=reduced?0:Math.sin(now/210+side*2)*2.2;
  var guardLead={x:headX+dir*(34-8*p.shell),y:headY+15+drop+bobG-7*p.shell};
  var guardRear={x:headX+dir*(13-4*p.shell),y:headY+21+drop-bobG-8*p.shell};
  var leadElbow={x:shX+dir*17,y:shY+55};
  var rearElbow={x:shX-dir*5,y:shY+57};
  function elbowFor(sh,hand,tuck,dropY){
   return{x:lerp(tuck.x,(sh.x+hand.x)/2+dir*2,clamp(cExt,0,1)),
    y:lerp(tuck.y,(sh.y+hand.y)/2+dropY,clamp(cExt,0,1))};}
  if(p.celebrate>0.5){
   var pump=reduced?0:Math.abs(Math.sin(now/220))*10;
   armTo(rearSh,{x:shX-dir*44,y:shY-26-pump},
    {x:shX-dir*38,y:shY-74-pump},P,shade(L.skin,0.9));
   glove(shX-dir*38,shY-82-pump,17,L,dir);
   armTo(leadSh,{x:shX+dir*48,y:shY-24-pump},
    {x:shX+dir*42,y:shY-74-pump},P,L.skin);
   glove(shX+dir*42,shY-82-pump,17,L,dir);
  }else if(p.clinch>0.5){
   var grip=reduced?0:Math.sin(now/150+side)*3.4;
   if(p.strikeType==='elbow'&&p.punch>0.4){
    var eh={x:shX+dir*(52+42*ext),y:shY-12-10*ext};
    armTo(leadSh,{x:shX+dir*(58+40*ext),y:shY+2-8*ext},eh,P,L.skin);
    glove(eh.x-dir*22,eh.y-12,15,L,dir);
    var uh={x:shX+dir*72,y:shY+26-grip};
    armTo(rearSh,{x:shX+dir*34,y:shY+52},uh,P,shade(L.skin,0.9));
    glove(uh.x,uh.y,16,L,dir);
   }else{
    var collar={x:shX+dir*84,y:shY-4+grip};
    armTo(leadSh,{x:shX+dir*40,y:shY+42},collar,P,L.skin);
    glove(collar.x,collar.y,15,L,dir);
    var under={x:shX+dir*72,y:shY+24-grip};
    armTo(rearSh,{x:shX+dir*30,y:shY+54},under,P,shade(L.skin,0.9));
    glove(under.x,under.y,15,L,dir);
   }
  }else if(p.td){
   var wrapY=lerp(shY+66,FLOOR-56,tdExt);
   var h1=p.td==='single'?{x:shX+dir*(62+34*tdExt),y:wrapY}
    :{x:shX+dir*(70+28*tdExt),y:wrapY+14};
   var h2=p.td==='single'?{x:shX+dir*(50+30*tdExt),y:wrapY+32}
    :{x:shX+dir*(66+28*tdExt),y:wrapY+50};
   armTo(leadSh,{x:shX+dir*30,y:shY+56},h1,P,L.skin);
   glove(h1.x,h1.y,15,L,dir);
   armTo(rearSh,{x:shX+dir*18,y:shY+64},h2,P,shade(L.skin,0.9));
   glove(h2.x,h2.y,15,L,dir);
  }else if(p.sprawl>0.4){
   var sp1={x:shX+dir*74,y:shY+62},sp2={x:shX+dir*60,y:shY+84};
   armTo(leadSh,{x:shX+dir*36,y:shY+50},sp1,P,L.skin);
   glove(sp1.x,sp1.y,16,L,dir);
   armTo(rearSh,{x:shX+dir*24,y:shY+60},sp2,P,shade(L.skin,0.9));
   glove(sp2.x,sp2.y,16,L,dir);
  }else if(p.level>0.5){
   var lv1={x:shX+dir*70,y:shY+42},lv2={x:shX+dir*58,y:shY+64};
   armTo(leadSh,{x:shX+dir*34,y:shY+52},lv1,P,L.skin);
   glove(lv1.x,lv1.y,16,L,dir);
   armTo(rearSh,{x:shX+dir*22,y:shY+60},lv2,P,shade(L.skin,0.9));
   glove(lv2.x,lv2.y,16,L,dir);
  }else if(p.eyeClutch>0.4){
   armTo(leadSh,{x:shX+dir*26,y:shY+34},
    {x:headX+dir*16,y:headY+4},P,L.skin);
   glove(headX+dir*17,headY+2,16,L,dir);
   armTo(rearSh,rearElbow,guardRear,P,shade(L.skin,0.9));
   glove(guardRear.x,guardRear.y,17,L,dir);
  }else{
   var home=rearStrike?guardRear:guardLead;
   var otherG=rearStrike?guardLead:guardRear;
   var otherSh=rearStrike?leadSh:rearSh;
   var otherEl=rearStrike?leadElbow:rearElbow;
   var strikeSh=rearStrike?rearSh:leadSh;
   var strikeEl=rearStrike?rearElbow:leadElbow;
   armTo(otherSh,otherEl,otherG,P,rearStrike?L.skin:shade(L.skin,0.9));
   glove(otherG.x,otherG.y,17,L,dir);
   var tx=home.x,ty=home.y,arc=0;
   if(p.punch>0.4){
    if(sType==='jab'){tx=shX+dir*122;ty=headY+12;}
    else if(sType==='cross'){tx=shX+dir*128;ty=headY+12;}
    else if(sType==='hook'||sType==='checkhook'){tx=shX+dir*106;ty=headY+10;arc=-30;}
    else if(sType==='uppercut'||sType==='dirtybox'){tx=shX+dir*92;ty=headY+4;arc=40;}
    else if(sType==='overhand'||sType==='superman'){tx=shX+dir*124;ty=headY+16;arc=-50;}
    else if(sType==='bodyjab'){tx=shX+dir*112;ty=hipY-34;arc=18;}
    else if(sType==='bodycross'){tx=shX+dir*118;ty=hipY-30;arc=14;}
    else if(sType==='elbow'||sType==='spinelbow'){tx=shX+dir*96;ty=headY+12;arc=-34;}
    else if(sType==='twelve6'){tx=shX+dir*92;ty=headY+18;arc=-58;}
    else if(sType==='eyepoke'){tx=shX+dir*116;ty=headY+8;}
    else{tx=shX+dir*120;ty=headY+12;}
   }
   var hx=lerp(home.x,tx,Math.max(0,cExt)),
    hy=lerp(home.y,ty,Math.max(0,cExt))+
     Math.sin(clamp(cExt,0,1)*Math.PI)*arc+(cExt<0?-cExt*26:0);
   var hand={x:hx,y:hy};
   armTo(strikeSh,elbowFor(strikeSh,hand,strikeEl,
    sType==='hook'?30:15),hand,P,
    rearStrike?shade(L.skin,0.92):L.skin);
   glove(hx+dir*7,hy,17,L,dir);
   if(sType==='eyepoke'&&cExt>0.55){
    ctx.strokeStyle=L.skin;ctx.lineWidth=4;ctx.lineCap='round';
    [-7,0,7].forEach(function(o){ctx.beginPath();
     ctx.moveTo(hx+dir*19,hy+o*0.6);
     ctx.lineTo(hx+dir*38,hy+o);ctx.stroke();});}
   if((sType==='elbow'||sType==='spinelbow'||sType==='twelve6')&&cExt>0.5)
    joint(hx-dir*15,hy+7,10,shade(L.skin,0.9));
   if(cExt>0.45&&p.punch>0.4){
    ctx.strokeStyle='rgba(255,255,255,0.38)';ctx.lineWidth=3.4;
    for(var ml2=0;ml2<3;ml2++){ctx.beginPath();
     ctx.moveTo(hx-dir*54,hy-14+ml2*14);
     ctx.lineTo(hx-dir*17,hy-14+ml2*14);ctx.stroke();}}
  }
  drawHead(L,headX,headY,dir,1.14*hs,p.hurt,now);
 }
 function drawReferee(now){
  var e=cur();if(!e||e.kind!=='finish'||phase<0.55)return;
  var t=clamp((phase-0.55)/0.45,0,1),x=lerp(e.side===0?170:790,480,t);
  var wave=reduced?0:Math.sin(now/110)*16;
  ctx.fillStyle='rgba(0,0,0,0.45)';
  ctx.beginPath();ctx.ellipse(x,FLOOR+14,44,10,0,0,7);ctx.fill();
  bone(x-8,FLOOR-92,x-26,FLOOR-4,20,'#1c1c26');
  bone(x+8,FLOOR-92,x+26,FLOOR-4,20,'#23232f');
  rr(x-27,FLOOR-168,54,82,10);ctx.fillStyle='#2b2b38';ctx.fill();
  ctx.fillStyle='#f5c542';ctx.fillRect(x-27,FLOOR-140,54,7);
  bone(x-20,FLOOR-152,x-58,FLOOR-196+wave,15,'#c98d64');
  bone(x+20,FLOOR-152,x+58,FLOOR-196-wave,15,'#c98d64');
  ctx.fillStyle='#c98d64';ctx.beginPath();ctx.arc(x,FLOOR-188,19,0,7);ctx.fill();
  ctx.fillStyle='#14141c';ctx.beginPath();ctx.arc(x,FLOOR-194,19,Math.PI,0);ctx.fill();}
 function spawnImpact(e){
  if(!e||e.side==null)return;
  var big=e.kind==='knockdown'||e.kind==='finish';
  var dir=e.side===0?1:-1;
  var ix=480+dir*(e.state==='top'||e.state==='guard'||e.state==='mount'||e.state==='back'?44:52);
  var iy=strikeTargetY(e);
  var n=reduced?6:(big?42:e.kind==='power'||e.kind==='wobble'?26:15);
  for(var i=0;i<n;i++){
   var a=Math.random()*Math.PI*2,sp=1.2+Math.random()*(big?6.4:4.2);
   particles.push({x:ix,y:iy,vx:Math.cos(a)*sp+dir*1.6,vy:Math.sin(a)*sp-1.4,
    life:1,decay:0.025+Math.random()*0.03,
    color:['#ffd23f','#fff3c4','#ffffff','#bfe3ff'][i%4],
    size:2+Math.random()*(big?4.4:3)});}
  if(big&&!reduced)for(var c=0;c<36;c++)
   particles.push({x:480+(Math.random()-0.5)*520,y:210+Math.random()*60,
    vx:(Math.random()-0.5)*1.6,vy:1+Math.random()*2.2,life:1,decay:0.008,
    color:['#f5c542','#c8102e','#2ea6ff','#37e08b','#e8e8f0'][c%5],
    size:3+Math.random()*3.4,confetti:true});
  shake=reduced?0:(big?13:e.kind==='power'||e.kind==='wobble'?7.5:
   e.kind==='takedown'?6:3.2);
 }
 function drawParticles(){
  particles=particles.filter(function(p){return p.life>0;});
  particles.forEach(function(p){
   p.x+=p.vx;p.y+=p.vy;p.vy+=p.confetti?0.045:0.16;p.life-=p.decay;
   if(p.life<=0)return; /* negative arc radius throws in Chrome and
    killed the whole rAF loop after the first strike exchange */
   ctx.save();ctx.globalAlpha=Math.max(0,Math.min(1,p.life));
   ctx.fillStyle=p.color;
   if(p.confetti)ctx.fillRect(p.x,p.y,p.size,p.size*0.55);
   else{ctx.beginPath();ctx.arc(p.x,p.y,Math.max(0.1,p.size*p.life),0,7);ctx.fill();}
   ctx.restore();});
  shake*=0.86;if(shake<0.15)shake=0;}
 function impactRing(e){
  if(!e||e.side==null||phase<0.4||phase>0.85)return;
  if(['strike','power','counter','knockdown','finish','wobble','takedown'].indexOf(e.kind)<0)return;
  var dir=e.side===0?1:-1,ground=e.state==='top'||e.state==='guard'||e.state==='mount'||e.state==='back';
  var ix=480+dir*(ground?44:52),iy=strikeTargetY(e);
  var t=(phase-0.4)/0.45,a=1-t;if(a<=0)return;
  ctx.save();ctx.globalAlpha=a*0.95;
  ctx.strokeStyle=e.kind==='knockdown'||e.kind==='finish'?'#ffd23f':'#fff3c4';
  ctx.lineWidth=5*(1-t)+1.5;
  ctx.beginPath();ctx.arc(ix,iy,14+t*(e.kind==='finish'?86:56),0,7);ctx.stroke();
  ctx.fillStyle='#fff3c4';ctx.beginPath();
  var R=(e.kind==='knockdown'||e.kind==='finish'?44:28)*(1-t*0.5);
  for(var i=0;i<12;i++){var ang=i*Math.PI/6+phase*2,r=i%2?R*0.42:R;
   var px=ix+Math.cos(ang)*r,py=iy+Math.sin(ang)*r;
   if(i===0)ctx.moveTo(px,py);else ctx.lineTo(px,py);}
  ctx.closePath();ctx.fill();ctx.restore();
 }
 function cameraTarget(){
  var e=cur();
  if(!e)return{x:480,y:340,z:1};
  var ground=e.state==='top'||e.state==='guard'||e.state==='mount'||e.state==='back';
  if(e.kind==='finish'||e.kind==='knockdown')return{x:480,y:ground?420:360,z:1.3};
  if(ground)return{x:480,y:428,z:1.18};
  if(e.state==='clinch'||e.state==='cage')return{x:480,y:368,z:1.16};
  if(e.state==='pocket'||e.kind==='power'||e.kind==='wobble')return{x:480,y:362,z:1.13};
  if(e.state==='corner')return{x:480,y:340,z:0.97};
  return{x:480,y:346,z:1.04};}
 function paintHud(){
  var e=cur();
  document.getElementById('aClock').textContent=e?('R'+e.round+' '+e.clockFmt):'R1 5:00';
  document.getElementById('aState').textContent=e?e.state:'distance';
  document.getElementById('aProgress').textContent='Exchange '+idx+' / '+events.length+(e?' · Round '+e.round:'');
  [0,1].forEach(function(s){
   var h=e&&e.hud&&e.hud[s]?e.hud[s]:{health:100,stamina:100,kd:0};
   document.getElementById('ahp'+s).style.width=h.health+'%';
   document.getElementById('ahp'+s+'Txt').textContent=h.health;
   document.getElementById('ast'+s).style.width=h.stamina+'%';
   document.getElementById('ast'+s+'Txt').textContent=h.stamina;
   document.getElementById('akd'+s).textContent=
    '●'.repeat(Math.min(3,h.kd||0))+'○'.repeat(Math.max(0,3-(h.kd||0)));});
  paintCrowd();}
 var STYLE_IDENTITY={'Striking':'knockout artist','Kickboxing':'point fighter with pop',
  'Muay Thai':'pressure fighter','Clinch':'phone-booth brawler','Wrestling':'grappler',
  'BJJ':'submission specialist','Sambo/Grappling':'catch-wrestling grappler',
  'Counter Fighting':'counter striker','Hybrid/Counter':'well-rounded'};
 function callFor(e,stp){
  if(!e||e.side==null)return '';
  var who=looks[e.side].name,txt=(e.text||'').toLowerCase();
  var ident=STYLE_IDENTITY[looks[e.side].style]||'';
  if(e.kind==='finish')return 'Cage announcer will make it official — '+who+' just authored a finish. That is fight IQ and violence in the same breath.';
  if(e.kind==='pressure')return who+' is cutting off the cage — octagon control, nowhere to run.';
  if(e.kind==='clinch')return 'Into the clinch — this is where the '+(ident||'grinder')+' wants to live.';
  if(e.kind==='control')return who+' is smothering from top — ground control, crowd wants action.';
  if(e.kind==='defense')return 'Beautiful defense — that is the submission defense / head movement chapter, live.';
  if(e.kind==='knockdown')return who+' puts them DOWN — the arena is on its feet!';
  if(e.kind==='wobble')return who+' has them hurt — legs are not answering!';
  if(e.kind==='counter')return 'Counter window — '+who+' makes them pay for reaching.';
  if(e.kind==='takedown')return who+' changes levels — '+(moveLabelFor(e,idx)||'takedown').toLowerCase()+' from the wrestler loadout.';
  if(e.kind==='sub')return 'Submission danger — '+who+' is hunting the '+(moveLabelFor(e,idx)||'submission hold').toLowerCase()+'.';
  if(e.kind==='escape')return 'Scramble! Position flips in a blink.';
  if(e.kind==='advance')return who+' climbs the ladder — position is getting worse.';
  if(stp==='combo'||stp==='powercombo')
   return who+' strings it together: '+comboSeqFor(e,idx).map(function(m){return STRIKE_LABEL[m]||m;}).join(' → ')+'.';
  if(stp)return who+' goes to the '+(STRIKE_LABEL[stp]||stp).toLowerCase()+' — clean entry, back to guard.';
  if(/rear naked|triangle|armbar|kimura|guillotine|arm triangle/.test(txt))
   return who+' is squeezing — defense has seconds, not minutes.';
  return '';}
 function showCaption(){
  var e=cur();
  if(introStep<4){introCaption();return;}
  if(cerStep>=0){ceremonyCaption();return;}
  if(!e){caption.innerHTML='<b>🔔 BELL!</b> Press ▶ Play — exchange by exchange.';return;}
  var label={knockdown:'💥 KNOCKDOWN',finish:'🏁 FINISH',wobble:'😱 WOBBLED',
   sub:'🐍 SUB THREAT',takedown:'🤼 TAKEDOWN',power:'💥 POWER',
   counter:'⚡ COUNTER',corner:'🪑 CORNER',foul:'⚠️ FOUL',round:'🔔 BELL',
   escape:'🌀 SCRAMBLE',advance:'⬆️ ADVANCE',defense:'🛡️ DEFENSE'}[e.kind];
   var stp=strikeTypeFor(e,idx);
   var tdTxt=e.kind==='takedown'
    ?({double:'DOUBLE-LEG TAKEDOWN',single:'SINGLE-LEG TAKEDOWN',trip:'CLINCH TRIP',suplex:'SUPLEX / SLAM'}[takedownTypeFor(e,idx)]||'TAKEDOWN'):null;
  var pos=positionText(e);
  /* V7 captions stacked: meta row / position row / call text /
     play-by-play — each owns its line, nothing overlaps or
     collides on a phone screen */
  var metaBits=['<b>R'+e.round+' '+e.clockFmt+'</b>'];
  if(label)metaBits.push('<b>'+label+'</b>');
  if(tdTxt)metaBits.push('<b style="color:#ffd23f">'+tdTxt+'</b>');
  var mvLbl=(!stp&&!tdTxt)?moveLabelFor(e,idx):'';
  if(mvLbl)metaBits.push('<b style="color:#ffd23f">'+mvLbl+'</b>');
  if(stp)metaBits.push('<b style="color:#ffd23f">'+STRIKE_LABEL[stp]+
   ((stp==='combo'||stp==='powercombo')?' ('+comboSeqFor(e,idx).map(function(m){return STRIKE_LABEL[m]||m;}).join(' → ')+')':'')+'</b>');
  caption.innerHTML='<div style="display:flex;flex-wrap:wrap;gap:.35rem .7rem;align-items:baseline">'+
   metaBits.join('')+'</div>'+
   (pos?'<div style="color:#9fd8ff;font-weight:700;margin-top:.15rem">'+pos+'</div>':'')+
   '<div style="margin-top:.15rem"></div>';
  caption.lastChild.appendChild(document.createTextNode(e.text));
  var call=callFor(e,stp);
  if(call){var cd=document.createElement('div');
   cd.style.cssText='color:#ffd23f;font-weight:800;margin-top:.25rem';
   cd.textContent='🎙️ '+call;caption.appendChild(cd);}
 }
 var cornerImgs=[null,null];
 (meta.corners||[]).forEach(function(c,i){
  if(c&&c.logoUrl){try{var im=new Image();im.src=c.logoUrl;
   cornerImgs[i]=im;}catch(e){}}});
 function drawCornerBanners(now){
  /* gym banner + gym sponsor hang on each fighter's corner side */
  if(introStep===2)return; /* tape panel owns the screen */
  (meta.corners||[]).forEach(function(c,side){
   if(!c)return;
   var x=side===0?14:946-118,w=118,y=132,h=252;
   var sway=reduced?0:Math.sin(now/900+side*2.4)*2.2;
   ctx.save();ctx.translate(x+w/2,y);ctx.rotate(sway*Math.PI/180*0.4);
   ctx.translate(-w/2,0);
   ctx.strokeStyle='rgba(245,197,66,0.8)';ctx.lineWidth=3;
   ctx.beginPath();ctx.moveTo(-4,0);ctx.lineTo(w+4,0);ctx.stroke();
   var g=ctx.createLinearGradient(0,0,0,h);
   g.addColorStop(0,'rgba(10,12,26,0.92)');g.addColorStop(1,'rgba(10,12,26,0.78)');
   ctx.fillStyle=g;
   ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(w,0);ctx.lineTo(w,h-26);
   ctx.lineTo(w/2,h);ctx.lineTo(0,h-26);ctx.closePath();ctx.fill();
   ctx.strokeStyle=c.color;ctx.lineWidth=3;ctx.stroke();
   ctx.fillStyle=c.color;ctx.fillRect(0,0,w,7);
   var im=cornerImgs[side];
   if(im&&im.complete&&im.naturalWidth>0){
    try{ctx.drawImage(im,w/2-30,14,60,60);}catch(e){}
   }else{ctx.font='44px system-ui,sans-serif';ctx.textAlign='center';
    ctx.fillText(c.logo,w/2,62);}
   ctx.fillStyle='#ffffff';ctx.textAlign='center';
   function wrap(txt,yy,size,weight,maxLines){
    ctx.font=weight+' '+size+'px system-ui,sans-serif';
    var words=String(txt).split(' '),lines=[],line='';
    words.forEach(function(wd){
     if(ctx.measureText(line?line+' '+wd:wd).width>w-14&&line){
      lines.push(line);line=wd;}else line=line?line+' '+wd:wd;});
    if(line)lines.push(line);
    lines.slice(0,maxLines).forEach(function(l,i){
     ctx.fillText(l,w/2,yy+i*(size+3));});
    return yy+Math.min(lines.length,maxLines)*(size+3);}
   var ny=wrap(c.gym.toUpperCase(),96,15,'900',3);
   ctx.strokeStyle='rgba(245,197,66,0.5)';ctx.lineWidth=1;
   ctx.beginPath();ctx.moveTo(12,ny+2);ctx.lineTo(w-12,ny+2);ctx.stroke();
   ctx.font='26px system-ui,sans-serif';
   ctx.fillText(c.sponsorIcon,w/2,ny+34);
   ctx.fillStyle=c.sponsorColor;
   wrap(c.sponsor.toUpperCase(),ny+56,13,'900',2);
   ctx.restore();});}
 function banner(txt,y,size,color){
  ctx.font='900 '+size+'px system-ui,sans-serif';
  var tw=ctx.measureText(txt).width;
  ctx.fillStyle='rgba(5,6,13,0.68)';rr(480-tw/2-20,y-size,tw+40,size+24,12);ctx.fill();
  ctx.fillStyle=color||'#ffd23f';ctx.textAlign='center';ctx.fillText(txt,480,y);}
 function standingPose(side,x,opts){
  var p={x:x,y:FLOOR,dir:side===0?1:-1,lean:0,punch:0,kick:0,guard:1,down:0,
   ground:0,top:0,clinch:0,level:0,celebrate:0,hurt:0,headSnap:0,
   groundStyle:0,strikeType:null,td:null,sprawl:0,eyeClutch:0,walk:0};
  if(opts)for(var k in opts)p[k]=opts[k];
  return p;}
 function introCaption(){
  if(introStep===0)caption.innerHTML='<b>🎵 WALKOUT — '+looks[0].name+'</b> '+
   meta.walkoutTier[0]+' · '+meta.song[0]+' · 🎤 promo stake '+meta.stake[0]+' Rep set before the match.';
  else if(introStep===1)caption.innerHTML='<b>🎵 WALKOUT — '+looks[1].name+'</b> '+
   meta.walkoutTier[1]+' · '+meta.song[1]+' · 🎤 promo stake '+meta.stake[1]+' Rep set before the match.';
  else if(introStep===2)caption.innerHTML='<b>📏 TALE OF THE TAPE</b> — records split Pro / Regional, style, OVR, Rep, frame. Then final instructions.';
  else if(introStep===3)caption.innerHTML='<b>👀 FACEOFF</b> — 🎤 winner gets the octagon interview promo and gains their stake; loser gets no promo and loses theirs. Touch gloves… bell next.';
  else caption.innerHTML='<b>🔔 BELL!</b> Press ▶ Play — exchange by exchange, same pacing.';}
 function drawIntro(now){
  var t=clamp(introT/introDur(),0,1),et=ease(t);
  if(introStep===0||introStep===1){
   var side=introStep,dir=side===0?1:-1;
   var fromX=side===0?-90:1050,toX=side===0?330:630;
   var x=lerp(fromX,toX,et);
   /* tunnel light + pyro sparks */
   var lg=ctx.createRadialGradient(side===0?70:890,300,10,side===0?70:890,300,330);
   lg.addColorStop(0,'rgba(255,210,63,0.35)');lg.addColorStop(1,'rgba(255,210,63,0)');
   ctx.fillStyle=lg;ctx.fillRect(0,120,960,420);
   if(!reduced&&Math.random()<0.5)particles.push({x:x+(Math.random()-0.5)*90,
    y:FLOOR-240+Math.random()*120,vx:(Math.random()-0.5)*1.4,vy:-1-Math.random()*2,
    life:1,decay:0.03,color:'#ffd23f',size:2.6});
   drawFighter(looks[side],standingPose(side,x,
    {celebrate:t>0.82?1:0,guard:t>0.82?0:1,walk:t<0.82?1:0}),now,side);
   banner('🎵 '+looks[side].name.toUpperCase(),168,34);
   banner(meta.song[side].slice(0,44),214,19,'#ffffff');
   banner('🎤 PROMO STAKE: '+meta.stake[side]+' REP',FLOOR+52,20,'#9fd8ff');
  }else if(introStep===2){
   /* Jay Dec 26: tape was jumbled — 11 rows crammed in a narrow
      box, labels sitting on top of values. Now: full-width panel,
      name headers over each column, banded rows, label in its own
      center column, values auto-fitted so nothing overlaps. */
   drawFighter(looks[0],standingPose(0,86),now,0);
   drawFighter(looks[1],standingPose(1,874),now,1);
   ctx.fillStyle='rgba(5,6,13,0.88)';rr(150,132,660,424,16);ctx.fill();
   ctx.strokeStyle='rgba(245,197,66,0.6)';ctx.lineWidth=2;rr(150,132,660,424,16);ctx.stroke();
   ctx.fillStyle='#ffd23f';ctx.font='900 27px system-ui,sans-serif';ctx.textAlign='center';
   ctx.fillText('📏 TALE OF THE TAPE',480,172);
   function fitTxt(txt,maxW,weight,size){
    var fs=size;ctx.font=weight+' '+fs+'px system-ui,sans-serif';
    while(ctx.measureText(txt).width>maxW&&fs>11){fs--;ctx.font=weight+' '+fs+'px system-ui,sans-serif';}
    return txt;}
   ctx.fillStyle='#ffffff';ctx.textAlign='right';
   ctx.fillText(fitTxt(looks[0].name.toUpperCase(),238,'900',21),404,206);
   ctx.textAlign='left';
   ctx.fillText(fitTxt(looks[1].name.toUpperCase(),238,'900',21),556,206);
   ctx.fillStyle='#ffd23f';ctx.font='900 17px system-ui,sans-serif';ctx.textAlign='center';
   ctx.fillText('VS',480,206);
   ctx.strokeStyle='rgba(245,197,66,0.45)';ctx.lineWidth=1;
   ctx.beginPath();ctx.moveTo(174,220);ctx.lineTo(786,220);ctx.stroke();
   meta.tape.forEach(function(r,i){
    var y=254+i*36;
    if(i%2===0){ctx.fillStyle='rgba(255,255,255,0.05)';rr(166,y-25,628,34,8);ctx.fill();}
    ctx.fillStyle='#ffffff';ctx.textAlign='right';
    ctx.fillText(fitTxt(String(r[1]),232,'800',20),404,y);
    ctx.textAlign='left';
    ctx.fillText(fitTxt(String(r[2]),232,'800',20),556,y);
    ctx.font='700 14px system-ui,sans-serif';ctx.fillStyle='#9fd8ff';
    ctx.textAlign='center';ctx.fillText(r[0].toUpperCase(),480,y);});
  }else{
   drawFighter(looks[0],standingPose(0,398,{lean:0.1}),now,0);
   drawFighter(looks[1],standingPose(1,562,{lean:0.1}),now,1);
   /* referee between them, final instructions */
   ctx.fillStyle='rgba(0,0,0,0.45)';
   ctx.beginPath();ctx.ellipse(480,FLOOR+14,44,10,0,0,7);ctx.fill();
   bone(472,FLOOR-92,454,FLOOR-4,20,'#1c1c26');
   bone(488,FLOOR-92,506,FLOOR-4,20,'#23232f');
   rr(453,FLOOR-168,54,82,10);ctx.fillStyle='#2b2b38';ctx.fill();
   ctx.fillStyle='#f5c542';ctx.fillRect(453,FLOOR-140,54,7);
   bone(460,FLOOR-152,402,FLOOR-176,15,'#c98d64');
   bone(500,FLOOR-152,558,FLOOR-176,15,'#c98d64');
   ctx.fillStyle='#c98d64';ctx.beginPath();ctx.arc(480,FLOOR-188,19,0,7);ctx.fill();
   ctx.fillStyle='#14141c';ctx.beginPath();ctx.arc(480,FLOOR-194,19,Math.PI,0);ctx.fill();
   banner('👀 FACEOFF — FINAL INSTRUCTIONS',168,28);
   banner('🎤 '+meta.stake[0]+' REP vs '+meta.stake[1]+' REP ON THE PROMO',FLOOR+52,20,'#9fd8ff');
  }
  drawParticles();}
 function promoLine(side){
  var c=(meta.callout[side]||'').trim();
  if(c)return '“'+c+'”';
  return '“Anybody in '+meta.division[side]+' — I am next in line. Run it.”';}
 function ceremonyCaption(){
  var w=meta.winner;
  if(cerStep===0)caption.innerHTML='<b>🏁 RESULT CEREMONY</b> — '+meta.summary;
  else if(cerStep===1)caption.innerHTML=w==null
   ?'<b>🎤 OCTAGON INTERVIEW</b> — a draw, both get a word, promo stakes refunded.'
   :'<b>🎤 OCTAGON INTERVIEW — '+looks[w].name+'</b> '+promoLine(w);
  else if(cerStep>=2)caption.innerHTML=w==null
   ?'<b>🎤 PROMO STAKES REFUNDED</b> — draw, nobody loses Rep.'
   :'<b>🎤 PROMO STAKE SETTLED</b> — '+looks[w].name+' +'+meta.stake[w]+
    ' Rep for the promo moment · '+looks[1-w].name+' -'+meta.stake[1-w]+
    ' Rep, no promo. (Beta preview — official Rep moves when Jay rolls it live.)';}
 function paintCeremonyPanel(){
  var el=document.getElementById('aCeremony');if(!el)return;
  if(cerStep<0){el.hidden=true;el.innerHTML='';return;}
  var w=meta.winner;
  var cards=meta.scorecards.length?'<p class="muted">🧑‍⚖️ '+meta.scorecards.map(
   function(c){return c[0]+' '+c[1];}).join(' · ')+'</p>':'';
  el.hidden=false;
  el.innerHTML='<h3 style="margin:.1rem 0">🏆 Result ceremony</h3><p><b>'+
   meta.summary+'</b><br><span class="muted">'+meta.methodLine+'</span></p>'+cards+
   (cerStep>=1?(w==null?'<p>🎤 <b>Octagon interview:</b> draw — both speak, stakes refunded.</p>'
    :'<p>🎤 <b>Octagon interview — '+looks[w].name+':</b> '+promoLine(w)+'</p>'):'')+
   (cerStep>=2?(w==null?'<p>🎤 <b>Promo stakes:</b> refunded, no Rep lost.</p>'
    :'<p>🎤 <b>Promo stake settled:</b> '+looks[w].name+' <b>+'+meta.stake[w]+
     ' Rep</b> (promo moment) · '+looks[1-w].name+' <b>-'+meta.stake[1-w]+
     ' Rep</b> (no promo). Beta preview — official Rep moves when Jay rolls it to real cards.</p>'):'');}
 function drawCeremony(now){
  var w=meta.winner;
  if(!cerSpawned){cerSpawned=true;
   if(!reduced)for(var c=0;c<70;c++)particles.push({
    x:480+(Math.random()-0.5)*620,y:180+Math.random()*80,
    vx:(Math.random()-0.5)*1.8,vy:1+Math.random()*2.4,life:1,decay:0.006,
    color:['#f5c542','#c8102e','#2ea6ff','#37e08b','#e8e8f0'][c%5],
    size:3+Math.random()*3.6,confetti:true});}
  if(w==null){
   drawFighter(looks[0],standingPose(0,368,{celebrate:cerStep>=1?1:0}),now,0);
   drawFighter(looks[1],standingPose(1,592,{celebrate:cerStep>=1?1:0}),now,1);
   banner('🤝 DRAW',176,36);
  }else{
   var wx=w===0?408:552,lx=w===0?668:292;
   drawFighter(looks[1-w],standingPose(1-w,lx,{hurt:0.7,guard:0,lean:-0.12}),now,1-w);
   drawFighter(looks[w],standingPose(w,wx,{celebrate:1,guard:0}),now,w);
   /* referee raises the winner hand */
   var rx=wx+(w===0?-86:86);
   ctx.fillStyle='rgba(0,0,0,0.45)';
   ctx.beginPath();ctx.ellipse(rx,FLOOR+14,42,10,0,0,7);ctx.fill();
   bone(rx-8,FLOOR-92,rx-26,FLOOR-4,20,'#1c1c26');
   bone(rx+8,FLOOR-92,rx+26,FLOOR-4,20,'#23232f');
   rr(rx-27,FLOOR-168,54,82,10);ctx.fillStyle='#2b2b38';ctx.fill();
   ctx.fillStyle='#f5c542';ctx.fillRect(rx-27,FLOOR-140,54,7);
   bone(rx+(w===0?20:-20),FLOOR-152,wx+(w===0?-52:52),FLOOR-330,15,'#c98d64');
   bone(rx+(w===0?-20:20),FLOOR-152,rx+(w===0?-48:48),FLOOR-104,15,'#c98d64');
   ctx.fillStyle='#c98d64';ctx.beginPath();ctx.arc(rx,FLOOR-188,19,0,7);ctx.fill();
   ctx.fillStyle='#14141c';ctx.beginPath();ctx.arc(rx,FLOOR-194,19,Math.PI,0);ctx.fill();
   banner('🏆 '+looks[w].name.toUpperCase()+' WINS',164,34);
   banner(meta.methodLine.slice(0,52),208,19,'#ffffff');
  }
  if(cerStep===1&&w!=null){
   /* mic + speech bubble */
   var mx=(w===0?408:552)+(w===0?118:-118);
   ctx.strokeStyle='#22222e';ctx.lineWidth=7;ctx.lineCap='round';
   ctx.beginPath();ctx.moveTo(mx,FLOOR-120);ctx.lineTo(mx+(w===0?-34:34),FLOOR-196);ctx.stroke();
   ctx.fillStyle='#14141c';ctx.beginPath();
   ctx.arc(mx+(w===0?-40:40),FLOOR-208,17,0,7);ctx.fill();
   ctx.fillStyle='#f5c542';ctx.font='900 15px system-ui,sans-serif';ctx.textAlign='center';
   ctx.fillText('UVC',mx+(w===0?-40:40),FLOOR-203);
   var line=promoLine(w);
   ctx.font='800 21px system-ui,sans-serif';
   var tw=Math.min(760,ctx.measureText(line).width+44);
   ctx.fillStyle='rgba(255,255,255,0.94)';rr(480-tw/2,236,tw,52,16);ctx.fill();
   ctx.fillStyle='#14141c';ctx.fillText(line.slice(0,64),480,270);
  }
  if(cerStep>=2){
   if(w==null)banner('🎤 PROMO STAKES REFUNDED — DRAW',FLOOR+52,22,'#9fd8ff');
   else banner('🎤 '+looks[w].name.split(' ')[0].toUpperCase()+' +'+meta.stake[w]+
    ' REP · '+looks[1-w].name.split(' ')[0].toUpperCase()+' -'+meta.stake[1-w]+' REP',
    FLOOR+52,22,'#9fd8ff');
  }
  drawParticles();}
 function enterExchange(now){
  paintHud();showCaption();spawnedFor=-1;}
 function frame(now){
  requestAnimationFrame(frame); /* queue next frame FIRST: a draw
   error must never kill playback (that was the mobile stall) */
  var dtMs=Math.max(0,now-lastTs);
  if(playing&&introStep<4){
   introT+=dtMs*speed();
   if(introT>=introDur()){introT-=introDur();introStep++;introCaption();paintHud();
    if(introStep<=2)crowdReact('power');}
  }else if(playing&&cerStep>=0&&cerStep<3){
   cerT+=dtMs*speed();
   if(cerT>=CER_MS){cerStep++;cerT=0;ceremonyCaption();paintCeremonyPanel();crowdReact('finish');
    if(cerStep>=3){playing=false;playBtn.textContent='↻ Replay again';}}
  }else if(playing&&now>=hitstopUntil&&phase<1){
   phase=Math.min(1,phase+((now-lastTs)/1050)*speed());
   if(phase>=1)holdUntil=now+560/speed();
  }else if(playing&&phase>=1&&now>=holdUntil){
   if(idx<events.length){idx++;phase=0;enterExchange(now);
    if(idx>=events.length){cerStep=0;cerT=0;ceremonyCaption();
     paintCeremonyPanel();
     var d=document.getElementById('aSpoiler');if(d)d.open=true;}}
   else if(cerStep<0){cerStep=0;cerT=0;ceremonyCaption();paintCeremonyPanel();
    var d2=document.getElementById('aSpoiler');if(d2)d2.open=true;}
  }
  lastTs=now;
  var e=cur();
  if(introStep>=4&&cerStep<0&&e&&phase>=0.46&&spawnedFor!==idx){
   spawnedFor=idx;
   if(['strike','power','counter','knockdown','finish','wobble','takedown','foul','escape','advance','round','sub','clinch','pressure','defense','action','control','reset'].indexOf(e.kind)>=0){
    if(e.kind!=='foul')spawnImpact(e);crowdReact(e.kind);
    if(playing&&!reduced&&(e.kind==='knockdown'||e.kind==='finish'||e.kind==='power'))
     hitstopUntil=now+(e.kind==='power'?70:130)/speed();}}
  try{
  heatShown=lerp(heatShown,heatAt[idx],0.06);
  if(audio){var at=audio.ctx.currentTime;
   /* cheers graduate louder with the meter; big moments swell
      on top and settle back — sports crowd, no voices */
   crowdSwell*=0.985;
   var heatF=Math.pow(heatShown/100,1.5);
   audio.gain.gain.setTargetAtTime(
    0.5+heatF*0.45+crowdSwell*0.14,at,0.35);
   audio.bedG.gain.setTargetAtTime(
    0.012+heatF*0.17+crowdSwell*0.07,at,0.45);
   if(audio.pan)audio.pan.pan.setTargetAtTime(
    clamp(leanAt[idx]/110,-0.45,0.45),at,0.6);}
  camT=cameraTarget();
  cam.x=lerp(cam.x,camT.x,0.055);cam.y=lerp(cam.y,camT.y,0.055);
  cam.z=lerp(cam.z,camT.z,reduced?0.2:0.05);
  drawArena(now);
  if(introStep<4){drawIntro(now);}
  else if(cerStep>=0){drawCeremony(now);}
  else{
  var prev=idx>1?events[idx-2]:null;
  var blend=ease(clamp(phase/0.62,0,1));
  var order=[0,1];
  if(e&&(e.state==='top'||e.state==='guard'||e.state==='mount'||e.state==='back'))
   order=e.side===0?[1,0]:[0,1];
  order.forEach(function(s){
   drawFighter(looks[s],blendPose(pose(prev,s),pose(e,s),blend),now,s);});
  drawReferee(now);
  impactRing(e);
  drawParticles();
  /* position clarity chip */
  var posTxt=positionText(e);
  /* V7: chip lives at the bottom of the stage — it used to sit at
     y152 directly under the chant banner and the two collided */
  if(posTxt)banner(posTxt,FLOOR+64,18,'#9fd8ff');
  }
  ctx.restore();
  drawCornerBanners(now);
  /* broadcast overlay: name plates + chant banner */
  ctx.font='800 21px system-ui,sans-serif';
  ctx.fillStyle='rgba(5,6,13,0.55)';rr(146,84,668,38,10);ctx.fill();
  ctx.fillStyle='rgba(255,255,255,0.94)';ctx.textAlign='left';
  ctx.fillText(looks[0].name,164,110);
  ctx.textAlign='right';ctx.fillText(looks[1].name,796,110);
  ctx.fillStyle='#f5c542';ctx.textAlign='center';
  ctx.font='900 24px system-ui,sans-serif';ctx.fillText('VS',480,110);
  if(introStep>=4&&cerStep<0&&heatShown>=62){
   var pulse=reduced?1:1+Math.sin(now/180)*0.035;
   ctx.save();ctx.translate(480,158);ctx.scale(pulse,pulse);
   ctx.font='900 30px system-ui,sans-serif';
   ctx.fillStyle='rgba(5,6,13,0.62)';
   var tw=ctx.measureText(chantFor()).width;
   rr(-tw/2-18,-34,tw+36,46,12);ctx.fill();
   ctx.fillStyle='#ffd23f';ctx.textAlign='center';
   ctx.fillText(chantFor(),0,0);ctx.restore();}
  }catch(err){for(var rs=0;rs<4;rs++){try{ctx.restore();}catch(e2){}}}
 }
 /* Watchdog: if mobile Chrome throttles/pauses rAF (canvas scrolled,
  battery saver), playback still advances on wall-clock time. */
 var wdKey='',wdSince=Date.now();
 setInterval(function(){
  var key=introStep+'/'+idx+'/'+cerStep;
  if(key!==wdKey){wdKey=key;wdSince=Date.now();return;}
  if(!playing)return;
  var wdWait=introStep<4?introDur()/speed()+1500
   :cerStep>=0&&cerStep<3?CER_MS/speed()+1500:3410/speed()+1800;
  if(Date.now()-wdSince<wdWait)return;
  wdSince=Date.now();
  if(introStep<4){introStep++;introT=0;introCaption();}
  else if(cerStep>=0&&cerStep<3){cerStep++;cerT=0;ceremonyCaption();
   paintCeremonyPanel();
   if(cerStep>=3){playing=false;playBtn.textContent='↻ Replay again';}}
  else if(idx<events.length){idx++;phase=0;enterExchange(0);
   if(idx>=events.length){cerStep=0;ceremonyCaption();paintCeremonyPanel();
    var d=document.getElementById('aSpoiler');if(d)d.open=true;}}
  else{playing=false;playBtn.textContent='↻ Replay again';
   var d2=document.getElementById('aSpoiler');if(d2)d2.open=true;}
  wdKey=introStep+'/'+idx+'/'+cerStep;
 },300);
 function resetShow(){
  idx=0;phase=1;particles=[];introStep=0;introT=0;cerStep=-1;cerT=0;
  cerSpawned=false;paintCeremonyPanel();enterExchange(0);}
 playBtn.addEventListener('click',function(){
  if(playing){playing=false;playBtn.textContent='▶ Play';return;}
  if(cerStep>=3)resetShow();
  playing=true;holdUntil=0;playBtn.textContent='⏸ Pause';});
 document.getElementById('aNext').addEventListener('click',function(){
  playing=false;playBtn.textContent='▶ Play';
  if(introStep<4){introStep++;introT=0;introCaption();paintHud();return;}
  if(cerStep>=0){if(cerStep<3){cerStep++;ceremonyCaption();
   paintCeremonyPanel();}return;}
  if(idx<events.length){idx++;phase=1;enterExchange(0);
   if(idx>=events.length){cerStep=0;ceremonyCaption();paintCeremonyPanel();
    var d=document.getElementById('aSpoiler');if(d)d.open=true;}}});
 document.getElementById('aPrev').addEventListener('click',function(){
  playing=false;playBtn.textContent='▶ Play';
  if(cerStep>0){cerStep--;ceremonyCaption();paintCeremonyPanel();return;}
  if(cerStep===0){cerStep=-1;paintCeremonyPanel();enterExchange(0);return;}
  if(idx>0){idx--;phase=1;enterExchange(0);return;}
  if(introStep>0){introStep--;introT=0;introCaption();}});
 document.getElementById('aRestart').addEventListener('click',function(){
  playing=false;playBtn.textContent='▶ Play';resetShow();});
 document.getElementById('aSkipIntro').addEventListener('click',function(){
  if(introStep<4){introStep=4;introT=0;introCaption();paintHud();}});
 /* Watch Live sync (Jay, Dec 26): everyone who taps Watch Live lands
    at the same exchange for the same wall-clock moment. Timeline =
    walkouts/tape/faceoff + exchanges at 1.61s + ceremony, scaled to
    fit the live window. Late joiners catch up instantly; if the
    window already ended, start from the beginning, never the result. */
 function seekLive(){
  if(!meta.watch||meta.watch.mode!=='live'||!meta.watch.startsAt)return false;
  var elapsed=Date.now()-meta.watch.startsAt;
  var introMs=INTRO_DUR.reduce(function(a,b){return a+b;},0);
  var exchMs=Math.max(1,events.length)*1610,cerMs=CER_MS*3;
  var total=introMs+exchMs+cerMs;
  if(elapsed<0||elapsed>=meta.watch.windowMs){
   var badge=document.getElementById('aWatchBadge');
   if(badge&&elapsed>=meta.watch.windowMs)badge.textContent='▶ LIVE WINDOW ENDED — FROM THE BEGINNING, NO SPOILERS';
   return false;}
  var scale=total/meta.watch.windowMs;
  var opt=document.createElement('option');opt.value=String(scale);opt.textContent='Live';
  speedEl.appendChild(opt);speedEl.value=String(scale);
  var pos=elapsed*scale;
  if(pos<introMs){var acc=0;introStep=0;
   while(introStep<4&&pos>=acc+INTRO_DUR[introStep]){acc+=INTRO_DUR[introStep];introStep++;}
   introT=pos-acc;introCaption();}
  else if(pos<introMs+exchMs){introStep=4;introT=0;
   idx=Math.min(events.length,Math.floor((pos-introMs)/1610));phase=0;enterExchange(0);}
  else{introStep=4;idx=events.length;cerStep=0;cerT=0;ceremonyCaption();paintCeremonyPanel();}
  return true;}
 if(meta.watch){seekLive();playing=true;holdUntil=0;playBtn.textContent='⏸ Pause';}
 paintHud();showCaption();requestAnimationFrame(frame);
 })();</script>`);
}


/* ---------- Gym sparring: daily practice, signed Pro / Owner ----------
   Jay Dec 25: once you are a signed Pro or a gym Owner, daily
   practice turns into gym sparring with the other members of YOUR
   gym. Up to 3 sessions a day (the first one IS your daily
   practice — streak + 2 FXP — plus 2 extra), 8 energy a session,
   small banked attribute progress for both fighters, and every
   session is a watchable exchange-by-exchange replay that ONLY
   that gym (and the two participants) can open. Controlled gym
   rounds: divisions can mix in the room — this is not a card
   bout, so no catchweight question, and NOTHING official moves:
   no record (Pro or Amateur), no Elo, no purse, no Rep, no Fans,
   no contract fight burned, no League Wire, no Discord post.
   The sim runs on clones at current energy; only the initiator
   spends energy and a daily session. The partner banks a smaller
   gain toward their lowest core skill, capped at 3 partner
   sessions a day so nobody farms a teammate. A signed/owner
   fighter whose gym has no other member yet keeps solo daily
   practice until a partner signs — nobody loses their streak
   for an empty room. Sessions are stored ONLY in db.sparSessions
   (never db.bouts), capped at the last 120. */
const SPAR_SESSIONS_PER_DAY=3,SPAR_ENERGY_COST=8,SPAR_GAIN=0.30,SPAR_PARTNER_GAIN=0.15;
function gymMembersOf(gym){
 if(!gym||gym.local)return[];
 return db.fighters.filter(f=>!f.retired&&
  (gym.ownerFighterId===f.id||(f.gymId===gym.id&&hasActiveContract(f))));}
function gymSparAccess(f){
 if(!f||f.retired)return null;
 const gym=db.gyms.find(g=>!g.local&&(g.ownerFighterId===f.id||
  (f.gymId===g.id&&hasActiveContract(f))));
 if(!gym)return null;
 const partners=gymMembersOf(gym).filter(x=>x.id!==f.id);
 return{gym,role:gym.ownerFighterId===f.id?'owner':'member',partners};}
const sparUsedToday=f=>f.sparDay===chicagoDay()?(f.sparCount||0):0;
const sparPartnerUsedToday=f=>f.sparPartnerDay===chicagoDay()?(f.sparPartnerCount||0):0;
function sparGainText(g){
 if(!g||!g.attribute)return'no gain (at cap)';
 return esc(g.attribute)+' '+(g.gain?'+'+g.gain+' → '+g.value:'progress banked '+Math.round((g.progress||0)*100)+'% toward +1')+'/'+g.cap+(g.mult>1?' (🎄 2.5x)':'');}
function bankSparGain(f,attribute,raw){
 const cap=attrCapOf(f),before=f.attrs[attribute]??30,oldOvr=ovrOf(f.attrs,f.style);
 if(before>=cap)return{attribute,gain:0,progress:0,value:before,cap,atCap:true};
 const rate=phaseGainRate(f,attrGroupOf(attribute));
 const mult=trainingMultiplierFor(f);
 f.attrProgress=f.attrProgress||{};
 const banked=(f.attrProgress[attribute]||0)+raw*rate*mult;
 const whole=Math.floor(banked+1e-9);
 f.attrs[attribute]=Math.min(cap,before+whole);
 const gain=f.attrs[attribute]-before;
 const progress=f.attrs[attribute]>=cap?0:Math.round((banked-whole)*100)/100;
 f.attrProgress[attribute]=progress;
 recalcOvr(f);
 if(f.ovr>oldOvr)discordEvent('ovr_raise',f,`${f.name} OVR ${oldOvr} -> ${f.ovr} (gym sparring ${attribute})`,[],{oldOvr,newOvr:f.ovr,attribute:'gym sparring '+attribute,nickname:nicknameFor(f)});
 return{attribute,gain,progress,value:f.attrs[attribute],cap,rate,mult};}
function sparPartnerAttribute(f){
 const cap=attrCapOf(f);
 const core=ovrCoreAttrs(f.style).filter(a=>(f.attrs[a]??30)<cap)
  .sort((a,b)=>(f.attrs[a]??30)-(f.attrs[b]??30));
 if(core.length)return core[0];
 const any=ALL_ATTRS.filter(a=>(f.attrs[a]??30)<cap)
  .sort((a,b)=>(f.attrs[a]??30)-(f.attrs[b]??30));
 return any[0]||null;}
function sparSnapshot(f,gym){
 return{name:f.name,division:f.division,style:f.style,build:f.build,
  height:f.height,reach:f.reach,weight:f.weight,look:f.look,gymId:gym.id,
  ovr:f.ovr,elo:f.elo,wins:f.wins||0,losses:f.losses||0,draws:f.draws||0,
  proWins:f.proWins||0,proLosses:f.proLosses||0,proDraws:f.proDraws||0,
  amateurWins:f.amateurWins||0,amateurLosses:f.amateurLosses||0,amateurDraws:f.amateurDraws||0,
  reputation:f.reputation||0,fans:f.fans||0,walkoutSong:f.walkoutSong};}
function sparClone(f){
 const c=JSON.parse(JSON.stringify(f));delete c.userId;
 refreshEnergy(f);c.energy=f.energy??100;return c;}
function runGymSpar(me,partner,attribute){
 const access=gymSparAccess(me);
 if(!access)return{error:'Gym sparring is for signed Pros and gym Owners. Sign with a gym or own one first — daily practice stays solo until then.'};
 if(!access.partners.some(x=>x.id===partner?.id))
  return{error:'Pick a sparring partner from your own gym ('+access.gym.name+'). Sparring is gym members only.'};
 if(!ALL_ATTRS.includes(attribute))
  return{error:'Pick the attribute you are working in sparring today.'};
 const cap=attrCapOf(me);
 if((me.attrs[attribute]??30)>=cap)
  return{error:attribute+' is at your '+phaseInfoOf(me).name+' phase cap of '+cap+'. Work something else in the room — session not used.'};
 const today=chicagoDay(),used=sparUsedToday(me);
 if(used>=SPAR_SESSIONS_PER_DAY)
  return{error:'Sparring done for today: '+SPAR_SESSIONS_PER_DAY+' sessions max (daily practice + 2 extra). Resets 5:00 AM CT. Training and Showdown still count.'};
 refreshEnergy(me);
 if((me.energy??100)<SPAR_ENERGY_COST)
  return{error:'Not enough energy to spar: a session costs '+SPAR_ENERGY_COST+' energy, you have '+(me.energy??100)+'%. '+energyText(me)+'. Session not used.'};
 const r=simBout(sparClone(me),sparClone(partner));
 spendEnergy(me,SPAR_ENERGY_COST);
 me.sparDay=today;me.sparCount=used+1;
 let practiceCredit=false;
 if(me.lastPracticeDay!==today){
  me.lastPracticeDay=today;me.streak=(me.streak||0)+1;me.fxp=(me.fxp||0)+2;
  practiceCredit=true;}
 const myGain=bankSparGain(me,attribute,SPAR_GAIN);
 let partnerGain=null;
 if(sparPartnerUsedToday(partner)<SPAR_SESSIONS_PER_DAY){
  partner.sparPartnerDay=today;
  partner.sparPartnerCount=sparPartnerUsedToday(partner)+1;
  const pAttr=sparPartnerAttribute(partner);
  if(pAttr)partnerGain=bankSparGain(partner,pAttr,SPAR_PARTNER_GAIN);}
 touchActivity(me);
 const finishTxt=r.finish?` · ${r.finish.method} R${r.finish.round} ${clockFmt(r.finish.clock)}`
  :` · ${decisionText(r)}`;
 const winner=r.winner==='me'?me:r.winner==='opp'?partner:null;
 const summary=winner
  ?`${winner.name} got the better of the controlled rounds vs ${winner===me?partner.name:me.name}${finishTxt} — scorecards ${scorecardsText(r)}. Gym sparring only: no record, Elo, purse or contract moved.`
  :`Even controlled rounds — ${me.name} vs ${partner.name}${finishTxt} — scorecards ${scorecardsText(r)}. Gym sparring only: no record, Elo, purse or contract moved.`;
 const session={id:nid(),spar:true,gymOnly:true,gymId:access.gym.id,gymName:access.gym.name,
  aId:me.id,bId:partner.id,aName:me.name,bName:partner.name,attribute,
  gains:{a:myGain,b:partnerGain},energyCost:SPAR_ENERGY_COST,practiceCredit,
  sessionNumber:used+1,day:today,summary,winner:r.winner,method:r.method,
  finish:r.finish||null,rounds:r.rounds,total:r.total,
  scorecards:r.scorecards||null,decision:r.decision||null,
  deductions:r.deductions||[],stats:r.stats||null,events:r.events||[],
  aSnapshot:sparSnapshot(me,access.gym),bSnapshot:sparSnapshot(partner,access.gym),
  at:new Date().toISOString()};
 db.sparSessions=db.sparSessions||[];
 db.sparSessions.unshift(session);
 db.sparSessions=db.sparSessions.slice(0,120);
 me.lastSpar={sessionId:session.id,partner:partner.name,attribute,
  gain:myGain,energyCost:SPAR_ENERGY_COST,practiceCredit,
  sessionNumber:used+1,at:session.at};
 partner.lastSparPartner={sessionId:session.id,partner:me.name,
  gain:partnerGain,at:session.at};
 audit(me.name,'gym sparring '+me.name+' vs '+partner.name+' at '+access.gym.name+' ('+attribute+', session '+(used+1)+'/'+SPAR_SESSIONS_PER_DAY+', no record)');
 return{session};}
function sparRecentHtml(gym,limit=5){
 const list=(db.sparSessions||[]).filter(x=>x.gymId===gym.id).slice(0,limit);
 if(!list.length)return'<p class="muted">No sparring sessions yet — first one in the room sets the tone.</p>';
 return list.map(x=>`<div class="slotrow" style="align-items:flex-start;gap:10px"><span><b>${esc(x.aName)} vs ${esc(x.bName)}</b> <span class="muted">${esc(String(x.at||'').slice(0,16).replace('T',' '))} · worked ${esc(x.attribute||'')}</span><br><span class="muted">Gains: ${esc(x.aName)} ${sparGainText(x.gains?.a)}${x.gains?.b?' · '+esc(x.bName)+' '+sparGainText(x.gains.b):''} · no record</span></span><a class="btn small red" href="/spar/${x.id}">▶ Watch gym replay</a></div>`).join('');}
function sparringHtml(f){
 const access=gymSparAccess(f);
 if(!access)return `<div class="card" id="gym-sparring"><h3>🥊 Gym sparring — 🔒 Own/Signed</h3>
  <p class="muted">Signed/Owner? Practice = gym sparring. Up to ${SPAR_SESSIONS_PER_DAY} sessions a day.</p></div>`;
 const used=sparUsedToday(f),left=SPAR_SESSIONS_PER_DAY-used;
 const practiced=f.lastPracticeDay===chicagoDay();
 const head=`<div class="card gold" id="gym-sparring"><h3>🥊 Gym sparring — daily practice at ${esc(access.gym.name)}</h3>
  <p>Sparring today: ${used} / ${SPAR_SESSIONS_PER_DAY} sessions · resets 5:00 AM CT.</p>
  ${f.lastSpar?`<p>✅ Last session: vs <b>${esc(f.lastSpar.partner)}</b> — ${sparGainText(f.lastSpar.gain)}${f.lastSpar.practiceCredit?' · daily practice banked (streak + 2 FXP)':''}. <a href="/spar/${f.lastSpar.sessionId}">▶ Watch it</a></p>`:''}
  ${f.lastSparPartner?`<p class="muted">🤝 Teammate session: <b>${esc(f.lastSparPartner.partner)}</b> sparred with you${f.lastSparPartner.gain?' — you banked '+sparGainText(f.lastSparPartner.gain):''}. <a href="/spar/${f.lastSparPartner.sessionId}">▶ Watch it</a></p>`:''}`;
 if(!access.partners.length)return head+`<p>No partner yet — solo practice counts.</p>
  <h4>Recent gym sessions</h4>${sparRecentHtml(access.gym)}</div>`;
 return head+`<form method="post" action="/spar" class="form">
  <label>Sparring partner (your gym only)<select name="partnerId" required>${access.partners.map(x=>`<option value="${x.id}">${esc(x.name)} · ${esc(x.division)} · ${esc(x.style)} · OVR ${x.ovr} · ${esc(proStatusLabel(x))}</option>`).join('')}</select></label>
  <label>Attribute you are working<select name="attribute" required>${Object.entries(ATTRS).map(([g,list])=>`<optgroup label="${esc(g)}">${list.map(a=>`<option value="${esc(a)}" ${f.attrs[a]>=attrCapOf(f)?'disabled':''}>${ovrWeightOf(a,f.style)===3?'⭐ ':''}${esc(a)} — ${f.attrs[a]}/${attrCapOf(f)}${f.attrs[a]>=attrCapOf(f)?' (at '+phaseInfoOf(f).name+' cap)':''}</option>`).join('')}</optgroup>`).join('')}</select></label>
  <button class="btn red" ${left<=0||(f.energy??100)<SPAR_ENERGY_COST?'disabled':''}>${left<=0?'✓ Sparring done today — resets 5 AM CT':(f.energy??100)<SPAR_ENERGY_COST?'⚡ Need '+SPAR_ENERGY_COST+' energy to spar (you have '+(f.energy??100)+'%)':'🥊 Spar — session '+(used+1)+' of '+SPAR_SESSIONS_PER_DAY+' ('+SPAR_ENERGY_COST+' energy)'}</button></form>
  <h4>Recent gym sessions — gym eyes only</h4>${sparRecentHtml(access.gym)}</div>`;}
function sparringGymCardHtml(user){
 const me=fighterOf(user),access=me?gymSparAccess(me):null;
 if(!access)return `<div class="card" id="sparring"><h2>🥊 Gym sparring</h2>
  <p class="muted">🔒 Sign with a gym to spar.</p></div>`;
 return `<div class="card gold" id="sparring"><h2>🥊 Gym sparring — ${esc(access.gym.name)}</h2>
  <p>Sparring: ${used} / ${SPAR_SESSIONS_PER_DAY} today · ${SPAR_ENERGY_COST} energy each.</p>
  ${sparRecentHtml(access.gym,8)}</div>`;}
function maybeQueueGymSparringAnnouncement(){
 if(db.settings.gymSparringAnnouncedAt)return false;
 db.settings.gymSparringAnnouncedAt=new Date().toISOString();
 wire(`🥊 @Fighter GYM SPARRING LIVE — signed/Owners, practice = sparring. Dashboard.`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='gym-sparring-daily-practice';}
 saveDB();return true;}
function maybeQueueGymRolesAnnouncement(){
 if(db.settings.gymDiscordRolesAnnouncedAt)return false;
 db.settings.gymDiscordRolesAnnouncedAt=new Date().toISOString();
 const gyms=claimedGyms();
 wire(`🎭 @Fighter ROLES CLEANED UP — every Christmas Card fighter is PRO: Regional Fighter and Local Gym Independent roles come OFF, Pro Fighter goes ON. Jay too — independent Pro, no gym yet. 🏟️ Every gym now has its own Discord role: ${gyms.length?gyms.map(g=>gymRoleName(g)).join(' · '):'first claimed gym gets the first one'} — logo up front, gym color on the name, owner and signed fighter wear it. Leave a gym and the role comes off. Rep your colors!`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='gym-discord-roles';}
 saveDB();return true;}

/* One-time Christmas gift (Jay, Dec 25): reset TODAY's daily
   practice + gym sparring sessions so every member can try the
   new sparring feature fresh. ALL past progression is kept —
   streak, FXP, attributes, banked attrProgress, energy, records
   and spar replays are untouched; only today's practice/spar
   usage markers clear, so the next practice/spar banks again.
   Guarded to the Dec 25 practice day (5 AM CT boundary via
   chicagoDay) and to a settings flag, so it can only ever run
   once and never wipes a later day if deployed late. */
const PRACTICE_SPAR_RESET_DAY='2026-12-25';
function maybeResetPracticeSparGift(){
 if(db.settings.practiceSparResetGiftAt)return false;
 const today=chicagoDay();
 if(today!==PRACTICE_SPAR_RESET_DAY)return false;
 let practiceReset=0,sparSessionsReset=0,partnerSessionsReset=0,affected=0;
 for(const f of db.fighters||[]){
  let touched=false;
  if(f.lastPracticeDay===today){f.lastPracticeDay=null;practiceReset++;touched=true;}
  if(f.sparDay===today){sparSessionsReset+=f.sparCount||0;f.sparDay=null;f.sparCount=0;touched=true;}
  if(f.sparPartnerDay===today){partnerSessionsReset+=f.sparPartnerCount||0;f.sparPartnerDay=null;f.sparPartnerCount=0;touched=true;}
  if(touched)affected++;}
 db.settings.practiceSparResetGiftAt=new Date().toISOString();
 db.settings.practiceSparResetGiftDay=today;
 audit('UVC','one-time Christmas gift reset: daily practice/spar cleared for '+today+' ('+affected+' fighters, '+practiceReset+' practice, '+sparSessionsReset+' spar sessions, '+partnerSessionsReset+' partner sessions; streak/FXP/attributes/progress kept)');
 wire(`🎁 @Fighter CHRISTMAS GIFT — daily practice + gym sparring RESET for today! Already practiced or sparred? Go again: fresh practice and a fresh ${SPAR_SESSIONS_PER_DAY} sparring sessions, so everybody can try the new gym sparring. Everything you already earned stays earned — streak, FXP, attributes and banked progress are all kept, this just reopens today's sessions. Signed Pros and Owners: dashboard -> Gym sparring, pick a gym partner, watch the replay. Merry Christmas from UVC!`);
 const ev=db.discordEvents[db.discordEvents.length-1];
 if(ev){ev.pingRole='Fighter';ev.ping=true;ev.mention='@Fighter';ev.announcement='practice-spar-reset-gift';}
 saveDB();return true;}

/* Gym Rep = brand trust (0.5-5 stars, half-star steps). Earned from
   roster wins, star power (Rep), audience (Fans), facilities and
   upgrades, treasury health, sponsor and retention. Cools on missed
   upkeep, recent departures, sponsor term ending, and 3+ weeks with
   no roster win — upgrade levels slow the cooling. Local Gym fixed. */
function recomputeGymRep(g){
 if(!g)return;if(g.local){g.reputation=2.5;return;}
 ensureGymUpgrades(g);
 const roster=db.fighters.filter(f=>f.gymId===g.id&&!f.retired);
 const wins=roster.reduce((s,f)=>s+(f.wins||0),0);
 const rosterRep=roster.reduce((s,f)=>s+(f.reputation||0),0);
 const rosterFans=roster.reduce((s,f)=>s+(f.fans||0),0);
 const upgrades=gymTotalUpgradeLevels(g);
 let rep=0.5
  +Math.min(1.5,wins*0.1)
  +Math.min(0.5,rosterRep/100)
  +Math.min(0.5,rosterFans/2000)
  +Math.min(0.5,gymFacilitiesList(g).length*0.1)
  +Math.min(0.5,upgrades*0.1)
  +Math.min(0.5,(g.treasury||0)/200000)
  +(g.sponsor?0.5:0)
  +Math.min(0.5,roster.length*0.1); /* retention / roster depth */
 const now=Date.now();
 rep-=Math.min(1.5,(g.arrears||0)*0.5); /* missed upkeep */
 if(g.lastDepartureAt&&now-Date.parse(g.lastDepartureAt)<28*DAY_MS)rep-=0.25;
 if(!g.sponsor&&g.sponsorEndedAt&&now-Date.parse(g.sponsorEndedAt)<14*DAY_MS)rep-=0.25;
 const born=Date.parse(g.keysHandedOverAt||g.createdAt||0)||now;
 const rosterIds=new Set(roster.map(f=>f.id));
 let lastWin=Date.parse(g.lastWinAt||0)||0;
 for(const b of db.bouts||[])if(rosterIds.has(b.fighterId)&&b.result==='W')
  lastWin=Math.max(lastWin,Date.parse(b.at||0)||0);
 const winlessWeeks=Math.floor((now-Math.max(lastWin,born))/(7*DAY_MS));
 if(winlessWeeks>=3){
  const cool=Math.min(1.5,(winlessWeeks-2)*0.25);
  rep-=Math.max(0,cool-upgrades*0.05); /* upgrades slow cooling */}
 g.reputation=Math.max(0.5,Math.min(5,Math.round(rep*2)/2));
 return g.reputation;
}



/* ---------- Gym Wars Final Four playoffs ----------
   Jay Dec 26: the Saturday-only gym regular-season points claim
   in the manual was NOT true and is removed from site/manual/FAQ.
   Do not re-publish a points formula or regular-season framing
   without Jay stating the true rule. Gym Wars itself: top 4 gyms
   on standings enter the Final Four playoffs.
   Fighter Rep / Fans / Gym Rep never buy points or a tournament
   spot — they are tiebreakers only, after points, wins, finishes.
   Playoffs: top 4 gyms, semifinals one Saturday (1v4, 2v3),
   bronze + final the next Saturday. Each gym fields TWO fighters:
   the owner and the signed fighter (early gyms are owner + 1).
   Owner fights owner, signed fights signed, fight by fight.
   Split ties (1-1) break on combined scorecards (decision margin,
   finish = +5), then star power (Rep + Fans/50), then higher seed.
   Prize money: Championship Gym $250k / runner-up $100k / third
   $50k, split 60% gym treasury / 20% owner / 20% signed fighter —
   no extra gym cut on top. */
const GYM_WARS_NAME='Gym Wars Final Four';
const GYM_TOURNAMENT_PRIZES=[
 {place:1,label:'👑 Championship Gym',total:250000},
 {place:2,label:'🥈 Runner-up',total:100000},
 {place:3,label:'🥉 Third place',total:50000}];
const gymPrizeSplit=total=>({total,treasury:Math.round(total*0.6),fighterEach:Math.round(total*0.2)});
function ensureGymSeason(g){if(!g)return g;
 g.season=g.season||{points:0,wins:0,losses:0,draws:0,finishes:0,mainWins:0,smokeWins:0,log:[]};
 g.season.log=g.season.log||[];return g;}
const gymRoster=g=>db.fighters.filter(f=>f.gymId===g.id&&!f.retired);
function gymTeam(g){
 const roster=gymRoster(g);
 const owner=roster.find(f=>f.id===g.ownerFighterId)||db.fighters.find(f=>f.id===g.ownerFighterId&&!f.retired)||null;
 const signed=roster.filter(f=>!owner||f.id!==owner.id)
  .sort((a,b)=>((hasActiveContract(b)?1:0)-(hasActiveContract(a)?1:0))||((b.elo||1000)-(a.elo||1000)))[0]||null;
 return{owner,signed,fighters:[owner,signed].filter(Boolean),complete:!!(owner&&signed&&owner.id!==signed.id)};}
function gymStandings(){
 return db.gyms.filter(g=>!g.local).map(g=>{ensureGymSeason(g);recomputeGymRep(g);
  const roster=gymRoster(g);
  return{g,season:g.season,roster,team:gymTeam(g),
   rep:roster.reduce((a,f)=>a+(f.reputation||0),0),
   fans:roster.reduce((a,f)=>a+(f.fans||0),0),
   stars:g.reputation||0.5};})
 .sort((a,b)=>(b.season.points-a.season.points)||(b.season.wins-a.season.wins)
  ||(b.season.finishes-a.season.finishes)||(b.rep-a.rep)||(b.fans-a.fans)
  ||(b.stars-a.stars)||String(a.g.name).localeCompare(String(b.g.name)));}
function awardGymSeasonPoints(A,B,r,bt,heat){
 if(bt.seasonPointsAwarded)return bt.seasonPointsAwarded;
 const gymA=gymOf(A),gymB=gymOf(B);
 const winner=r.winner==='me'?A:r.winner==='opp'?B:null;
 const loser=winner?(winner===A?B:A):null;
 const slot=String(bt.slot||'');
 const entries=new Map();
 const entry=g=>{if(!g||g.local)return null;ensureGymSeason(g);
  if(!entries.has(g.id))entries.set(g.id,{gym:g,points:0,notes:[]});return entries.get(g.id);};
 if(!winner){ /* draw: 1 pt each gym (once if same gym) */
  for(const g of[gymA,gymB]){const e=entry(g);if(e&&!e.notes.length){e.points+=1;e.notes.push('draw +1');g.season.draws++;}}
 }else{
  const wg=winner===A?gymA:gymB,lg=loser===A?gymA:gymB;
  const e=entry(wg);
  if(e){e.points+=3;e.notes.push('win +3');wg.season.wins++;
   if(r.finish){e.points+=1;e.notes.push('finish +1');wg.season.finishes++;}
   if(/main event/i.test(slot)){e.points+=1;e.notes.push('main event +1');wg.season.mainWins++;}
   if(/title/i.test(slot)){e.points+=2;e.notes.push('title +2');}
   if(heat&&(heat.bookedRepOnLine>0||heat.accepted)){e.points+=1;e.notes.push('smoke +1');wg.season.smokeWins++;}}
  if(lg&&!lg.local&&(!wg||lg.id!==wg.id)){ensureGymSeason(lg);lg.season.losses++;}
 }
 const out=[];
 for(const e of entries.values()){e.gym.season.points+=e.points;
  e.gym.season.log.unshift({points:e.points,notes:e.notes.join(', '),
   bout:`${A.name} vs ${B.name}`,slot,at:new Date().toISOString()});
  e.gym.season.log=e.gym.season.log.slice(0,100);
  out.push({gymId:e.gym.id,gymName:e.gym.name,points:e.points,notes:e.notes});}
 bt.seasonPointsAwarded=out;
 if(out.length)wire(`🏟️ GYM STANDINGS — ${out.map(o=>`${o.gymName} +${o.points} pts (${o.notes.join(', ')})`).join(' · ')}. Top 4 enter Gym Wars Final Four — $250,000 to the Championship Gym. Table: /standings`);
 return out;}
function makeGymTie(label,seedA,rowA,seedB,rowB){
 const tA=gymTeam(rowA.g),tB=gymTeam(rowB.g);
 return{id:nid(),label,status:'pending',
  gymAId:rowA.g.id,gymBId:rowB.g.id,seedA,seedB,
  teamA:{ownerId:tA.owner.id,signedId:tA.signed.id},
  teamB:{ownerId:tB.owner.id,signedId:tB.signed.id},
  bouts:[
   {role:'signed',label:'Signed vs Signed',aId:tA.signed.id,bId:tB.signed.id,result:null},
   {role:'owner',label:'Owner vs Owner',aId:tA.owner.id,bId:tB.owner.id,result:null}],
  winnerGymId:null,loserGymId:null,tiebreak:null};}
function seedGymTournament(){
 if(db.gymTournament&&db.gymTournament.status!=='complete')
  return{error:'Gym Wars Final Four is already seeded ('+db.gymTournament.status+'). Run it or reset it first.'};
 const rows=gymStandings();
 if(rows.length<4)return{error:'Need 4 pro gyms to seed Gym Wars Final Four — only '+rows.length+' live. Nothing seeded.'};
 const top=rows.slice(0,4);
 const incomplete=top.filter(r=>!r.team.complete);
 if(incomplete.length)return{error:'Playoff gym(s) missing an owner + signed fighter team: '+incomplete.map(r=>r.g.name).join(', ')+'. Sign a fighter first. Nothing seeded.'};
 /* No catchweight: semifinal pairings must be same gender/division. */
 const crossSemi=[[top[0],top[3]],[top[1],top[2]]].flatMap(([x,y])=>[
  [x.team.signed,y.team.signed],[x.team.owner,y.team.owner]])
  .filter(([a,b])=>a&&b&&!sameDivision(a,b));
 if(crossSemi.length)return{error:'No catchweight bouts — semifinal pairing crosses divisions: '+crossSemi.map(([a,b])=>a.name+' ('+a.division+') vs '+b.name+' ('+b.division+')').join(' · ')+'. Nothing seeded; resolve rosters in-division first.'};
 const t={id:nid(),season:db.settings.season||1,status:'semifinals',
  seededAt:new Date().toISOString(),seeds:top.map(r=>r.g.id),
  semis:[makeGymTie('Semifinal 1 · #1 vs #4',1,top[0],4,top[3]),
         makeGymTie('Semifinal 2 · #2 vs #3',2,top[1],3,top[2])],
  bronze:null,final:null,prizesPaidAt:null,placements:null};
 db.gymTournament=t;
 wire(`🏆 GYM WARS FINAL FOUR SET — Top 4: ${top.map((r,i)=>'#'+(i+1)+' '+r.g.name+' ('+r.season.points+' pts)').join(' · ')}. Semifinals Saturday: #1 vs #4, #2 vs #3. Owner + signed fighter both fight. $250,000 to the Championship Gym, $100,000 runner-up, $50,000 third. Bracket: /standings`);
 return{tournament:t};}
function gymTieById(id){const t=db.gymTournament;if(!t)return null;
 return[...(t.semis||[]),t.bronze,t.final].filter(Boolean).find(x=>x.id===id)||null;}
function nextGymTournamentBout(){
 const t=db.gymTournament;if(!t||t.status==='complete')return null;
 const order=[];
 if(t.status==='semifinals'){
  for(const role of['signed','owner'])for(const tie of t.semis)
   order.push({tie,bout:tie.bouts.find(b=>b.role===role)});}
 else{ /* bronze first, then final; signed bouts before owner mains */
  for(const role of['signed','owner'])for(const tie of[t.bronze,t.final].filter(Boolean))
   order.push({tie,bout:tie.bouts.find(b=>b.role===role)});}
 return order.find(x=>x.bout&&!x.bout.result)||null;}
function decideGymTie(tie){
 if(tie.winnerGymId||tie.bouts.some(b=>!b.result))return tie;
 let winsA=0,winsB=0,marginA=0,marginB=0;
 for(const b of tie.bouts){
  if(b.winnerId===b.aId)winsA++;else if(b.winnerId===b.bId)winsB++;
  marginA+=b.marginA||0;marginB+=b.marginB||0;}
 const gA=db.gyms.find(g=>g.id===tie.gymAId),gB=db.gyms.find(g=>g.id===tie.gymBId);
 let winner=null,how='';
 if(winsA!==winsB){winner=winsA>winsB?gA:gB;how=`team wins ${Math.max(winsA,winsB)}-${Math.min(winsA,winsB)}`;}
 else if(marginA!==marginB){winner=marginA>marginB?gA:gB;
  how=`split ${winsA}-${winsB}, combined scorecards ${marginA>0?'+':''}${marginA} vs ${marginB>0?'+':''}${marginB}`;}
 else{const star=team=>[team.ownerId,team.signedId]
   .reduce((a,id)=>{const f=db.fighters.find(x=>x.id===id);return a+(f?starPower(f):0);},0);
  const sA=star(tie.teamA),sB=star(tie.teamB);
  if(sA!==sB){winner=sA>sB?gA:gB;how=`split, scorecards even, star power ${sA} vs ${sB} (Rep/Fans tiebreak)`;}
  else{winner=tie.seedA<tie.seedB?gA:gB;how='split, scorecards and star power even, higher seed advances';}}
 tie.winnerGymId=winner.id;tie.loserGymId=(winner===gA?gB:gA).id;
 tie.status='complete';tie.tiebreak=how;
 wire(`🏟️ ${tie.label.toUpperCase()} — ${winner.logo||'🏟️'} ${winner.name} takes the tie (${how}).`);
 return tie;}
function gymRowFor(gymId){return gymStandings().find(r=>r.g.id===gymId);}
function advanceGymTournament(){
 const t=db.gymTournament;if(!t)return;
 if(t.status==='semifinals'&&t.semis.every(x=>x.winnerGymId)){
  const w=t.semis.map(x=>gymRowFor(x.winnerGymId)),l=t.semis.map(x=>gymRowFor(x.loserGymId));
  const seedOf=id=>t.seeds.indexOf(id)+1;
  t.bronze=makeGymTie('Bronze · 3rd place $50,000',seedOf(l[0].g.id),l[0],seedOf(l[1].g.id),l[1]);
  t.final=makeGymTie('👑 GYM WARS FINAL · $250,000',seedOf(w[0].g.id),w[0],seedOf(w[1].g.id),w[1]);
  t.status='final';
  wire(`👑 GYM WARS FINAL SET — ${w[0].g.name} vs ${w[1].g.name} for the $250,000 Championship Gym prize next Saturday. Bronze: ${l[0].g.name} vs ${l[1].g.name} for $50,000. Runner-up takes $100,000.`);
 }
 if(t.status==='final'&&t.final?.winnerGymId&&t.bronze?.winnerGymId)
  payGymTournamentPrizes();}
function payGymTournamentPrizes(){
 const t=db.gymTournament;if(!t||t.prizesPaidAt)return null;
 const placements=[
  {prize:GYM_TOURNAMENT_PRIZES[0],gymId:t.final.winnerGymId,tie:t.final,rep:10,fans:250,legacy:50},
  {prize:GYM_TOURNAMENT_PRIZES[1],gymId:t.final.loserGymId,tie:t.final,rep:5,fans:100,legacy:25},
  {prize:GYM_TOURNAMENT_PRIZES[2],gymId:t.bronze.winnerGymId,tie:t.bronze,rep:3,fans:50,legacy:10}];
 t.placements=[];
 for(const pl of placements){
  const g=db.gyms.find(x=>x.id===pl.gymId);if(!g)continue;
  const split=gymPrizeSplit(pl.prize.total);
  const teamIds=pl.gymId===pl.tie.gymAId?[pl.tie.teamA.ownerId,pl.tie.teamA.signedId]
                                        :[pl.tie.teamB.ownerId,pl.tie.teamB.signedId];
  g.treasury=(g.treasury||0)+split.treasury;
  const paid=[];
  for(const id of teamIds){const f=db.fighters.find(x=>x.id===id);if(!f)continue;
   f.purse=(f.purse||0)+split.fighterEach;f.careerEarnings=(f.careerEarnings||0)+split.fighterEach;
   addRep(f,pl.rep);addFans(f,pl.fans);
   unlockLegacyAchievement(f,'gym-tournament-s'+t.season+'-p'+pl.prize.place,
    'Gym Wars Final Four '+pl.prize.label.replace(/^\S+\s/,''),'🏆',
    `${g.name} finished #${pl.prize.place} in Gym Wars Final Four (Season ${t.season}).`,pl.legacy);
   addMilestone(f,'gym-tournament',`🏆 Gym Wars Final Four #${pl.prize.place} — ${g.name}`,
    `${money(pl.prize.total)} team prize: ${money(split.treasury)} treasury, ${money(split.fighterEach)} to each fighter.`);
   paid.push(f.name);}
  recomputeGymRep(g);
  t.placements.push({place:pl.prize.place,gymId:g.id,gymName:g.name,total:pl.prize.total,
   treasury:split.treasury,fighterEach:split.fighterEach,fighters:paid});
  wire(`💰 ${pl.prize.label.toUpperCase()} — ${g.logo||'🏟️'} ${g.name} takes ${money(pl.prize.total)}: ${money(split.treasury)} to gym treasury, ${money(split.fighterEach)} each to ${paid.join(' and ')}. +${pl.rep} Rep, +${pl.fans} Fans each. Legacy locked in.`);}
 t.prizesPaidAt=new Date().toISOString();t.status='complete';
 const champ=t.placements.find(x=>x.place===1);
 if(champ)wire(`👑 GYM WARS CHAMPIONSHIP GYM — ${champ.gymName} takes the $250,000. Earned in the cage, paid like it.`);
 return t.placements;}
function runNextGymTournamentBout(){
 const nx=nextGymTournamentBout();
 if(!nx)return{error:'No Gym Wars bout left to run — seed the Final Four first, or the playoffs are complete.'};
 const{tie,bout}=nx;
 const A=db.fighters.find(f=>f.id===bout.aId),B=db.fighters.find(f=>f.id===bout.bId);
 if(!A||!B)return{error:'Gym Wars fighter not found — check the rosters.'};
 if(!sameDivision(A,B))return{error:'No catchweight bouts — '+A.name+' ('+A.division+') vs '+B.name+' ('+B.division+') crosses divisions and cannot run. Reset and re-seed with in-division rosters.'};
 refreshEnergy(A);refreshEnergy(B);
 const r=simBout(A,B),fightKey='gymt-'+tie.id+'-'+bout.role+'-'+Date.now();
 const winner=r.winner==='me'?A:r.winner==='opp'?B:null;
 const spotlight=/final/i.test(tie.label)&&bout.role==='owner';
 recordBout(A,B.name,r,'gym-tournament',10000+(r.winner==='me'?10000:0),{opponent:B,announce:false,fightKey,spotlight});
 recordBout(B,A.name,mirroredResult(r),'gym-tournament',10000+(r.winner==='opp'?10000:0),{opponent:A,announce:false,fightKey,spotlight});
 bout.result=announceFightResult(A,B,r,'gym-tournament');
 bout.winnerId=winner?winner.id:null;bout.method=r.method||(r.finish?r.finish.method:'Decision');
 bout.total=r.total;bout.scorecards=r.scorecards||null;bout.finish=!!r.finish;
 bout.boutId=db.bouts.find(x=>x.fightKey===fightKey&&x.fighterId===A.id)?.id||null;
 bout.at=new Date().toISOString();
 /* Combined-scorecard tiebreak margin: finish +5, else judge-total diff. */
 bout.marginA=r.finish?(r.winner==='me'?5:-5):((r.total?.[0]||0)-(r.total?.[1]||0));
 bout.marginB=-bout.marginA;
 const gA=db.gyms.find(g=>g.id===tie.gymAId),gB=db.gyms.find(g=>g.id===tie.gymBId);
 wire(`🏟️ ${tie.label} · ${bout.label} — ${gA?.name||''} (${A.name}) vs ${gB?.name||''} (${B.name}): ${winner?winner.name+' wins':'draw'} (${bout.method}). Team tie ${tie.bouts.filter(b=>b.result&&b.winnerId===b.aId).length}-${tie.bouts.filter(b=>b.result&&b.winnerId===b.bId).length}.`);
 decideGymTie(tie);advanceGymTournament();
 return{tie,bout};}
function gymTieHtml(tie){
 if(!tie)return'';
 const gA=db.gyms.find(g=>g.id===tie.gymAId),gB=db.gyms.find(g=>g.id===tie.gymBId);
 const name=id=>esc(db.fighters.find(f=>f.id===id)?.name||'TBA');
 return `<div class="card ${tie.winnerGymId?'gold':''}"><h3>${esc(tie.label)}</h3>
 <p><b>#${tie.seedA} ${esc(gA?.logo||'🏟️')} ${esc(gA?.name||'TBA')}</b> vs <b>#${tie.seedB} ${esc(gB?.logo||'🏟️')} ${esc(gB?.name||'TBA')}</b></p>
 ${tie.bouts.map(b=>`<div class="slotrow"><span>${esc(b.label)}: ${name(b.aId)} vs ${name(b.bId)}</span><b>${b.result?esc(b.winnerId?name(b.winnerId)+' · '+b.method:'Draw · '+b.method):'Not run yet'}</b></div>`).join('')}
 ${tie.winnerGymId?`<p>✅ <b>${esc(db.gyms.find(g=>g.id===tie.winnerGymId)?.name||'')}</b> takes the tie — ${esc(tie.tiebreak||'')}</p>`:'<p class="muted">Split 1-1? Combined scorecards decide (finish = +5), then star power, then seed.</p>'}
 </div>`;}
function standingsPageHtml(user){
 const rows=gymStandings(),t=db.gymTournament;
 const prizeRows=GYM_TOURNAMENT_PRIZES.map(pz=>{const sp=gymPrizeSplit(pz.total);
  return `<div class="slotrow prize-row"><span><b>${pz.label}</b><br><span class="muted">${money(sp.treasury)} treasury · ${money(sp.fighterEach)} owner · ${money(sp.fighterEach)} signed</span></span><b>${money(pz.total)}</b></div>`;}).join('');
 const table=rows.length?rows.map((r,i)=>`<div class="slotrow" style="${i<4?'border-left:4px solid #f5c542;padding-left:.5rem':''}">
  <span><b>#${i+1} ${esc(r.g.logo||'🏟️')} ${esc(r.g.name)}</b> ${i<4?'<span class="chip gold">TOP 4</span>':''}<br>
  <span class="muted">${stars(r.stars)} · Owner ${esc(r.team.owner?.name||'—')} · Signed ${esc(r.team.signed?.name||'—')} · ⭐ ${r.rep} Rep · 👥 ${r.fans} Fans</span></span>
  <b>${r.season.points} pts<br><span class="muted">${r.season.wins}W-${r.season.losses}L-${r.season.draws}D · ${r.season.finishes} fin</span></b></div>`).join('')
  :empty('🏟️','No pro gyms yet','Standings light up when the first gym keys hand over.');
 const admin=''; /* tournament control lives in the Control Room */
 const bracket=t?`<h2 class="page-title">🏆 Gym Wars Final Four — Season ${t.season} playoffs</h2>
  <p class="lead">Status: <b>${esc(t.status)}</b> · seeded ${new Date(t.seededAt).toLocaleDateString('en-US',{timeZone:TZ})}. Owner + signed fighter both fight. Semis Saturday, bronze + final next Saturday.</p>
  <section class="grid">${t.semis.map(gymTieHtml).join('')}${gymTieHtml(t.bronze)}${gymTieHtml(t.final)}</section>
  ${t.placements?`<div class="card gold"><h3>💰 Prizes paid</h3>${t.placements.map(pl=>`<div class="slotrow"><span>#${pl.place} ${esc(pl.gymName)} · ${esc(pl.fighters.join(' + '))}</span><b>${money(pl.total)}</b></div>`).join('')}</div>`:''}`
  :`<div class="card"><h2>🏆 Gym Wars Final Four</h2><p>Top 4 gyms enter. Owner + signed both fight. <b>$250,000 Championship Gym.</b></p></div>`;
 return `<h1 class="page-title">🏟️ Gym Standings</h1>
 <p class="lead"><b>Top 4 → Gym Wars Final Four.</b> Owner + signed both fight. $250,000 Championship Gym.</p>
 <div class="card gold"><h2>💰 Gym Wars Final Four prize money</h2>${prizeRows}
 <p class="muted">Split 60/20/20 — treasury / owner / signed.</p></div>
 <div class="card"><h2>📊 Gym table</h2>${table}
 <p class="muted">Gold line = playoff cut.</p></div>
 ${bracket}${admin}`;}

/* ---------- bot sync API + earned roles ---------- */
function rolesFor(f,u){
 const isOwner=db.gyms.some(g=>!g.local&&g.ownerFighterId===f.id);
 if(f.retired){
  /* Legacy set only — no Pro/Regional/division/phase/contract roles.
     Retired owner keeps owner roles + gym role (ownership survives). */
  const roles=['Fighter','Retired / Legacy'];
  if(f.founding)roles.push('Founding Class');
  if(u&&isAdminUser(u))roles.push('Admin/Founder','Commissioner');
  if(isOwner)roles.push('Gym Owner','Head Coach');
  const gymRole=gymRoleName(gymMembershipFor(f));
  if(gymRole)roles.push(gymRole);
  return [...new Set(roles)];}
 const roles=['Fighter',f.division,phaseOf(f)];
 if(f.founding)roles.push('Founding Class');
 if(u&&isAdminUser(u))roles.push('Admin/Founder','Commissioner');
 if(f.pro)roles.push('Pro Fighter');
 else{roles.push('Regional Fighter');if(f.gymId===1)roles.push('Local Gym Independent');}
 if(f.gymEarned)roles.push('Invitational Semifinalist');
 if(f.gymEligible&&!isOwner)roles.push('Gym Owner Eligible');
 if(isOwner)roles.push('Gym Owner','Head Coach');
 const gymRole=gymRoleName(gymMembershipFor(f));
 if(gymRole)roles.push(gymRole);
 return [...new Set(roles)];
}
const json=(res,code,obj)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(obj));};
function botAuthed(req){
 if(!BOT_SYNC_SECRET)return false;
 const h=req.headers.authorization||'',tok=h.startsWith('Bearer ')?h.slice(7):(req.headers['x-bot-secret']||'');
 return tok.length===BOT_SYNC_SECRET.length&&crypto.timingSafeEqual(Buffer.from(tok),Buffer.from(BOT_SYNC_SECRET));
}
async function jsonBody(req){return new Promise(r=>{let d='';req.on('data',c=>{d+=c;if(d.length>1e6)req.destroy();});req.on('end',()=>{try{r(JSON.parse(d||'{}'));}catch{r({});}});});}
const poolEntry=f=>{const u=db.users.find(x=>x.id===f.userId);return{id:f.id,name:f.name,discord:u?.discord||null,division:f.division,
 ovr:f.ovr,style:f.style,record:`${f.wins}-${f.losses}-${f.draws}`,proRecord:proRecordOf(f),amateurRecord:amateurRecordOf(f),wins:f.wins,losses:f.losses,draws:f.draws,proWins:f.proWins||0,proLosses:f.proLosses||0,proDraws:f.proDraws||0,amateurWins:f.amateurWins||0,amateurLosses:f.amateurLosses||0,amateurDraws:f.amateurDraws||0,fxp:f.fxp||0,
 founding:!!f.founding,gym:gymOf(f).name,phase:phaseOf(f),status:f.retired?'retired':'active',rating:f.ovr,nickname:nicknameFor(f),attrs:f.attrs,height:f.height,reach:f.reach,weight:f.weight,build:f.build};};

/* ---------- routes ---------- */
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://x'),p=url.pathname,user=readSession(req);if(user)user.isAdmin=isAdminUser(user);
 try{try{maybeAuctionResetResume();}catch(e){console.error('auction reset resume',e.message);}try{maybeQueueAuctionOneBidAnnouncement();}catch(e){console.error('auction one-bid announce',e.message);}checkAuctionExpiry();try{applyRepFanDecay();}catch(e){console.error('rep decay',e.message);}
  if(req.method==='GET'&&url.searchParams.get('ref')&&!p.startsWith('/api/')){
   const ref=url.searchParams.get('ref').trim().replace(/^@/,'').slice(0,40);url.searchParams.delete('ref');
   const dest=p+(url.searchParams.toString()?'?'+url.searchParams.toString():'');
   return redirect(res,dest,{'Set-Cookie':`uvc_ref=${encodeURIComponent(ref)}; Path=/; SameSite=Lax; Max-Age=${30*86400}`});}
  if(p==='/style.css'){res.writeHead(200,{'Content-Type':'text/css','Cache-Control':'public,max-age=300'});return res.end(fs.readFileSync(path.join(__dirname,'public','style.css')));}
  if(p==='/app.js'){res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'public,max-age=300'});return res.end(fs.readFileSync(path.join(__dirname,'public','app.js')));}

  /* bot sync API (BOT_SYNC_SECRET bearer; 503 until host sets it) */
  if(p.startsWith('/api/bot/')){
   if(!BOT_SYNC_SECRET)return json(res,503,{error:'BOT_SYNC_SECRET not set on host'});
   if(!botAuthed(req))return json(res,401,{error:'unauthorized'});
   if(p==='/api/bot/pool'&&req.method==='GET')
     return json(res,200,{poolMode:'active-fighters-only',fighters:db.fighters.filter(f=>!f.retired).map(poolEntry).filter(f=>f.status==='active'),at:new Date().toISOString()});
   if(p==='/api/bot/card'&&req.method==='GET')
     return json(res,200,upcomingCardPayload());
   if(p==='/api/bot/roles'&&req.method==='GET'){
     /* Light 5-minute reverify: canonical payload + hash/ETag. Bot
        sends If-None-Match; unchanged desired state = 304, bot
        reuses its cached payload and still re-reads Discord member
        roles to catch manual drift. No payload rebuild cost beyond
        the hash, no writes either side when nothing changed. */
     const payload={counts:fighterCounts(),gymRoles:gymRoleDefs(),roles:botRoleRows()};
     const hash=crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0,32);
     const etag='"'+hash+'"';
     if((req.headers['if-none-match']||'')===etag){
       res.writeHead(304,{ETag:etag,'Cache-Control':'private,max-age=300'});return res.end();}
     res.writeHead(200,{'Content-Type':'application/json',ETag:etag,'Cache-Control':'private,max-age=300'});
     return res.end(JSON.stringify({hash,etag,...payload,at:new Date().toISOString()}));}
   if(p==='/api/bot/gym-logo'&&req.method==='POST'){
     /* Bot intake from private #league-reps: owner (or Founder) uploads
        an image, bot makes the custom gym emoji + role icon and posts
        the stable emoji CDN url here. Only Discord CDN urls accepted. */
     const b=await jsonBody(req);
     const gym=claimedGyms().find(g=>String(g.id)===String(b.gymId));
     if(!gym)return json(res,404,{error:'claimed gym not found'});
     const owner=db.fighters.find(f=>f.id===gym.ownerFighterId);
     const ou=owner&&db.users.find(u=>u.id===owner.userId);
     const who=String(b.discord||'').replace(/^@/,'').toLowerCase();
     if(who!==(ou?.discord||'').toLowerCase()&&who!=='spacelyp4k')
       return json(res,403,{error:'only the gym owner or Founder can set this logo'});
     let url;try{url=new URL(String(b.logoUrl||''));}catch(e){return json(res,400,{error:'bad logoUrl'});}
     if(url.protocol!=='https:'||!['cdn.discordapp.com','media.discordcdn.net','images-ext-1.discordapp.net'].includes(url.hostname))
       return json(res,400,{error:'logoUrl must be a Discord CDN url'});
     const same=gym.logoUrl===url.toString();
     gym.logoUrl=url.toString();gym.logoEmojiId=b.logoEmojiId||gym.logoEmojiId||null;
     gym.logoEmojiName=b.logoEmojiName||gym.logoEmojiName||null;
     gym.logoMessageId=b.messageId||gym.logoMessageId||null;
     gym.logoUpdatedAt=new Date().toISOString();
     if(!same){wire(`🎨 ${gym.logo||'🏟️'} ${gym.name} logo is IN — synced to their gym role, custom emoji, nicknames and the site. Rep your colors!`);
       audit('bot','gym logo set '+gym.name+' by '+who);}
     await saveCritical();
     return json(res,200,{ok:true,duplicate:same,gymId:gym.id,name:gym.name,logoUrl:gym.logoUrl});}
   if(p==='/api/bot/fxp'&&req.method==='POST'){
     const b=await jsonBody(req),key=String(b.idempotencyKey||b.key||'');
     if(!key)return json(res,400,{error:'idempotencyKey required'});
     if(db.botKeys[key])return json(res,200,{ok:true,duplicate:true,...db.botKeys[key]});
     const u=db.users.find(x=>(x.discord||'').toLowerCase()===String(b.discord||'').replace(/^@/,'').toLowerCase());
     const f=u&&db.fighters.find(x=>x.userId===u.id&&!x.retired);
     if(!f)return json(res,404,{error:'no active fighter for discord'});
     const amt=Math.max(-100,Math.min(100,Math.round(+b.amount||0)));
     f.fxp=(f.fxp||0)+amt;const out={discord:u.discord,fighter:f.name,credited:amt,fxp:f.fxp};
     db.botKeys[key]=out;audit('bot',`FXP ${amt} to ${f.name} (${key})`);saveDB();
     return json(res,200,{ok:true,duplicate:false,...out});}
   if(p==='/api/bot/announce'&&req.method==='POST'){
     const b=await jsonBody(req);if(!b.text)return json(res,400,{error:'text required'});
     wire(String(b.text).slice(0,280));audit('bot','announce');saveDB();
     return json(res,200,{ok:true});}
   if(p==='/api/bot/events'&&req.method==='GET'){
     const undelivered=url.searchParams.get('undelivered')!==null;
     const list=(db.discordEvents||[]).filter(e=>!undelivered||!e.delivered);
     return json(res,200,{events:list.slice(0,50)});}
   if(p==='/api/bot/events/ack'&&req.method==='POST'){
     const b=await jsonBody(req),ids=new Set((b.ids||[]).map(Number));let acked=0;
     for(const e of db.discordEvents||[])if(ids.has(e.id)&&!e.delivered){e.delivered=true;e.deliveredAt=new Date().toISOString();acked++;}
     saveDB();return json(res,200,{ok:true,acked});}
   if(p==='/api/bot/backfill-wire'&&req.method==='POST'){let n=0;for(const w of [...(db.wire||[])].reverse()){if(w.discordAnnounced)continue;w.discordAnnounced=true;db.discordEvents=db.discordEvents||[];db.discordEvents.push({id:nid(),type:'league_wire',discord:null,fighter:'UVC',roles:[],text:w.text,at:new Date().toISOString(),delivered:false});n++;}await saveCritical();return json(res,200,{ok:true,queued:n});}
   if(p==='/api/bot/backfill-results'&&req.method==='POST'){
     const seen=new Set(),made=[];
     for(const b of [...(db.bouts||[])].sort((a,b)=>String(a.at||'').localeCompare(String(b.at||'')))){
       const key=b.fightKey||b.id;if(seen.has(key))continue;seen.add(key);
       if(b.discordAnnounced)continue;b.discordAnnounced=true;
       const level=b.level||(b.kind==='regional'?'regional':'pro');
       const text=b.summary?`🥊 ${level.toUpperCase()} RESULT — ${b.summary}`:`🥊 ${level.toUpperCase()} RESULT — ${b.fighterName||'Fighter'} vs ${b.opponentName||'Opponent'} · ${b.method||'Decision'} · ${b.division||''}`;
       const f=db.fighters.find(x=>x.id===b.fighterId)||{name:b.fighterName,division:b.division};
       discordEvent('fight_result',f,text,[],{level,kind:b.kind||level,division:b.division,backfill:true,boutId:b.id});
       made.push(b.id);}
     saveDB();return json(res,200,{ok:true,queued:made.length,ids:made});}
   if(p==='/api/bot/reset'&&req.method==='POST'){
     const b=await jsonBody(req);if(b.confirm!=='RESET ALL')return json(res,400,{error:'confirm RESET ALL'});
     db.backups=[...(db.backups||[]),{at:new Date().toISOString(),users:db.users,fighters:db.fighters,bouts:db.bouts}].slice(-5);const keepBackups=db.backups;db=emptyDB();db.backups=keepBackups;migrateDB();wire('🧹 Full reset. Founding class open.');audit('founder','FULL RESET');await saveCritical();
     return json(res,200,{ok:true,users:0,fighters:0});}
   return json(res,404,{error:'unknown bot endpoint'});
  }
  /* admin backup export (JSON download; also snapshots to Postgres uvc_backups) */
  if(p==='/admin/backup'&&req.method==='GET'){
   if(!user?.isAdmin)return send(res,403,layout('Backup',user,'<div class="card narrow"><h1>Admin/Founder only</h1></div>'));
   if(pgPool)pgPool.query('INSERT INTO uvc_backups(data) VALUES($1)',[JSON.stringify(db)]).catch(e=>console.error('backup',e.message));
   audit(user.email,'backup export');saveDB();await flushDrive(5000);
   res.writeHead(200,{'Content-Type':'application/json','Content-Disposition':`attachment; filename="uvc-backup-${new Date().toISOString().slice(0,10)}.json"`});
   return res.end(JSON.stringify({exportedAt:new Date().toISOString(),schemaVersion:db.schemaVersion||2,db},null,2));}
  if(p==='/api/sponsors/market'){try{maybeSponsorMarket();}catch(e){console.error('sponsor market api',e.message);}
   res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end(JSON.stringify(sponsorMarketPayload()));}
  if(p==='/version'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({version:SITE_VERSION,...fighterCounts()}));}
  if(p==='/health'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({ok:true,...fighterCounts(),gyms:db.gyms.length,db:dbKind(),driveSync:driveConfigured()?{configured:true,space:driveSync.space,lastOk:driveSync.lastOk,lastAttempt:driveSync.lastAttempt,error:driveSync.error,pending:driveSync.pending||driveUploading,blocked:driveSync.blocked}:{configured:false}}));}

  if(p==='/'&&req.method==='GET'){
   const jay=db.fighters.find(f=>f.name==='Jay Spacely')||{name:'Jay Spacely',division:"Men's Lightweight",style:'Hybrid/Counter',build:'Chunky',look:{skin:'#8a5527',hairStyle:'short',hairColor:'#14141c',kit:'#c8102e',gloves:'#111318',tattoo:'none'}};
   const rival={name:'CPU Crusher',build:'Chunky',look:{skin:'#e0aa72',hairStyle:'mohawk',hairColor:'#b03a2e',kit:'#1450b4',gloves:'#c8102e',tattoo:'skull'}};
   const signed=db.fighters.filter(f=>!f.retired).length, slotsLeft=Math.max(0,30-db.fighters.filter(f=>f.founding).length);
   const meHome=fighterOf(user);
   return send(res,200,layout('Home',user,`
   ${gymClaimStepsHtml(meHome)}${meHome?commandCenterHtml(user):''}
   <section class="hero-arena reveal${meHome?' signed-in':''}"><div class="beams"></div><div class="hero">
    <div class="hero-copy"><p class="eyebrow">Free to play · Freemium · Discord-synced</p>
    <h1>United<br>Virtual<br><span>Combat</span></h1>
    <p class="lead">One fighter. One Discord. Grind Regional, turn Pro, <b>earn your gym</b>. A moving economy in a fighting world.</p>
    ${user?`<div class="cta"><a class="btn big" href="/dashboard#training">🏋️ Train now</a><a class="btn big" href="/card">🥊 Fight card</a><a class="btn discord big" href="${DISCORD_INVITE}" target="_blank" rel="noopener">Join Discord</a></div>`
    :`<div class="cta onboard-cta"><a class="btn discord huge" href="/auth/discord">Continue with Discord</a>
    <a class="btn ghost big" href="/signup">Sign up with email instead</a>
    <p class="cta-note">New here? Discord is the fastest way in. One tap, then create your fighter.</p></div>`}
    <div class="livebar"><div><b data-count="${signed}">${signed}</b><span>Fighters signed</span></div><div><b data-count="${db.gyms.length-1}">${db.gyms.length-1}</b><span>Pro gyms</span></div><div><b>Wed + Sat</b><span>Bell 8 PM CT</span></div></div>
    <div class="ticker"><span>🎄 2.5x training thru Jan 1</span><span>🔥 Sat Beef · ⚙️ Wed Grind · bell 8 PM CT</span><span>🏆 Gym Wars · $250k</span></div></div>
    <div><div class="versus"><div class="vs-card gold">${pixelSVG(jay,210)}<div class="chips">${chip('Founding Class','gold')}</div><b>Jay Spacely</b><span>Men's Lightweight · Hybrid/Counter</span></div>
    <div class="vs">VS</div><div class="vs-card red">${pixelSVG(rival,210)}<div class="chips">${chip('CPU','red')}</div><b>CPU Crusher</b><span>Showdown counter-pick</span></div></div>
    <div class="tape"><span>Hybrid / Counter</span><b>Style</b><span>Pressure</span><span>Local Gym</span><b>Home</b><span>CPU Pool</span><span>Founding Class</span><b>Status</b><span>Gatekeeper</span></div></div>
   </div></section>
   ${user?'':onboardSteps()}
   <div class="section-head reveal"><div><p class="eyebrow">Your career</p><h2>From walk-on to gym owner</h2></div></div>
   <section class="steps reveal">
    <div class="step"><i>🥋</i><div><h3>Grind the week</h3><p class="muted">Practice daily. Train your lane. Energy +5%/hr. Showdown pays FXP.</p></div></div>
    <div class="step"><i>🔥</i><div><h3>Fight Wed + Sat</h3><p class="muted">Wed Grind for draftees. Sat Beef for owners. Lock 6 PM CT, bell 8 PM CT.</p></div></div>
    <div class="step"><i>🏟️</i><div><h3>Earn the gym</h3><p class="muted">Bank $75k earned purse, apply for keys, brand it yours. Max 2 per gym.</p></div></div>
   </section>
   <section class="grid reveal">
    <div class="card feature"><h3>🏋️ Train your lane</h3><p>3 sessions a day. Core skills count triple toward OVR. Cut or bulk, spar your gym, stack the grind.</p><a href="/dashboard#training">Train now →</a></div>
    <div class="card feature"><h3>🔥 Sat Beef · ⚙️ Wed Grind</h3><p>Regional undercard opens. Pros are the meat. No catchweight, ever.</p><a href="/card">See the card →</a></div>
    <div class="card feature"><h3>🏆 Gym Wars Final Four</h3><p>Top 4 gyms. Owner + signed both fight. <b>$250,000</b> Championship Gym.</p><a href="/standings">Gym standings →</a></div>
    <div class="card feature"><h3>🎲 Showdown</h3><p>Draft. Bet. Compete. Earn <b>FXP</b>. 11:30 AM &amp; 6 PM CT in Discord.</p><a href="/showdown">How Showdown works →</a></div>
   </section>
   <section class="card reveal"><div class="section-head" style="margin:0"><h2>📣 League Wire</h2><a href="/league">Full league →</a></div>${wireFeed(4)}</section>
   <details class="fold founding-compact" id="founding"><summary>👑 Founding Class · ${slotsLeft} spots open</summary><div class="card"><p class="sub-tight">5 per division. OPEN = claimable.</p>${DIVISIONS.map(foundingRow).join('')}</div></details>`));
  }

  if(p==='/showdown')return send(res,200,layout('Showdown',user,`<div class="card hero-card"><p class="eyebrow">Discord engagement builder</p><h1>🎲 UVC Showdown</h1>
   <p class="lead">Draft. Bet. Compete. Earn FXP.</p>${showdownLiveHtml(user)}
   <div class="grid"><div class="mini"><b>11:30 AM &amp; 6:00 PM CST</b><span>Live draft daily</span></div>
   <div class="mini"><b>3 fights · 1 vs 1</b><span>Never tag-team</span></div><div class="mini"><b>3 rounds · 10 turns</b><span>Per fighter, per round</span></div>
   <div class="mini"><b>10-9 / 10-8 / 10-7</b><span>3 judges, no 10-10</span></div></div>
   <ul class="rules"><li>Draft 3 fighters. <b>90s a pick</b> — tap 1️⃣-9️⃣ to vote.</li>
   <li>Betting opens in #showdown-draft for <b>1 minute</b>: bet the card winner (win 2 of 3) for 2x. Fold between fights (30-second window) for half back.</li>
   <li>Eye poke: warning first, point deduction second.</li>
   <li>Weekly FXP pays Mondays 5:00 AM CT.</li></ul>
   <p><a class="btn big" href="${DISCORD_INVITE}" target="_blank" rel="noopener">Join Discord to play</a></p>
   <p class="muted">Commands: <code>!sd draft &lt;n&gt;</code> <code>!sd bet community 50</code> (or <code>!sd bet 50 community</code>) <code>!sd fold</code> <code>!sd balance</code> <code>!sd next</code> <code>!sd leaders</code></p></div>`));


  if(p==='/fight-week'){
   const card=db.card||{status:'forming',bouts:[]};const me=fighterOf(user);
   const rows=(card.bouts||[]).map(bt=>{const a=db.fighters.find(f=>f.id===bt.aId),b=db.fighters.find(f=>f.id===bt.bId);if(!a||!b)return '';
    const wrow=f=>{const lim=FRAME[f.division]?.w[1];return `<div class="slotrow"><span>${esc(f.name)}</span><b>${f.weight} lb / ${lim} limit ${f.weight>lim?'⚠️ OVER':'✓'}</b></div>`;};
    return `<div class="card"><p class="eyebrow">${esc(bt.slot)} faceoff</p><h3>${esc(a.name)} vs ${esc(b.name)}</h3>
    <p class="muted">🎵 ${esc(a.name)}: ${esc(a.walkoutSong||'not picked')} <span>(${esc(repTier(a).walkout)} · ⭐ ${a.reputation||0} Rep · 👥 ${a.fans||0} Fans)</span><br>🎵 ${esc(b.name)}: ${esc(b.walkoutSong||'not picked')} <span>(${esc(repTier(b).walkout)} · ⭐ ${b.reputation||0} Rep · 👥 ${b.fans||0} Fans)</span></p>${wrow(a)}${wrow(b)}
    ${bt.result?`<p>${esc(bt.result)}</p><p><a class="btn small" href="/callouts">🎤 Post-fight interview — call out next</a></p>`:''}</div>`;}).join('');
   const last=db.bouts[0];
   return send(res,200,layout('Fight Week',user,`<h1 class="page-title">🎤 Fight Week</h1><p class="lead">🎄 Christmas Card TODAY — expedited! Weigh-in and walkouts this morning, approaches lock 11:15 AM CT, first bell 12:30 PM EST / 11:30 AM CT.</p><p><b>${christmasCountdown()}</b></p>
   <section class="grid"><div class="card"><h3>📅 Week</h3><p>Wed Dec 24: callouts, faceoff and press conference — best callouts fill the card<br>Fri Dec 25: weigh-in (miss = half show to opponent, half win bonus lost)<br>Fri Dec 25, 11:15 AM CT: approach lock · <b>12:30 PM EST / 11:30 AM CT: Christmas Card first bell</b><br>Post-fight: interview and next callout</p></div>
   <div class="card"><h3>🎵 Your walkout</h3>${me?`<p>${esc(me.walkoutSong||'No song picked yet — pick on your dashboard.')}</p><p><a class="btn small" href="/dashboard">Pick walkout song</a></p>`:'<p>Sign in with Discord and create a fighter to pick a walkout.</p>'}</div>
   <div class="card"><h3>🎤 Post-fight interview</h3><p>${last?esc(last.summary):'No fights yet.'}</p><p><a class="btn small red" href="/callouts">Call out your next opponent</a></p></div></section>
   <section class="grid">${rows||empty('🥊','No card built yet','Admin builds the Christmas Card from the best callouts and rankings. Faceoffs and weigh-ins appear here.')}</section>`));
  }
  if(p==='/sponsors'){
   try{maybeSponsorMarket();}catch(e){console.error('sponsor market page',e.message);}
   const pay=sponsorMarketPayload(),live=pay.status==='live',settled=pay.status==='settled';
   const gymById={};for(const g of pay.gyms)gymById[g.id]=g;
   const chartFor=sp=>{
    const W=320,H=112,pad=6;
    const hist=sp.history||[];
    const t0=pay.startedAt||(hist[0]&&hist[0].t)||Date.now(),t1=pay.endsAt||(hist[hist.length-1]&&hist[hist.length-1].t)||(t0+SPONSOR_MARKET_MS);
    const X=t=>pad+Math.max(0,Math.min(1,(t-t0)/Math.max(1,t1-t0)))*(W-pad*2);
    const Y=pct=>H-pad-(Math.max(0,Math.min(100,pct))/100)*(H-pad*2);
    const grid=[25,50,75].map(v=>`<line x1="${pad}" y1="${Y(v)}" x2="${W-pad}" y2="${Y(v)}" stroke="rgba(255,255,255,.12)" stroke-dasharray="3 4"/><text x="${W-pad}" y="${Y(v)-2}" fill="rgba(255,255,255,.45)" font-size="8" text-anchor="end">${v}%</text>`).join('');
    const lines=sp.probs.map(r=>{const g=gymById[r.gymId];if(!g)return'';
     const pts=hist.map(h=>X(h.t).toFixed(1)+','+Y((h.p||{})[r.gymId]||0).toFixed(1)).join(' ');
     const lastPt=hist.length?hist[hist.length-1]:null;
     const cx=lastPt?X(lastPt.t):pad,cy=Y(r.pct);
     return `<polyline data-line="${r.gymId}" points="${pts}" fill="none" stroke="${esc(g.color)}" stroke-width="${sp.projectedGymId===r.gymId?3.2:1.8}" stroke-linejoin="round" stroke-linecap="round" opacity="${sp.projectedGymId===r.gymId?1:.75}"/><circle data-dot="${r.gymId}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3" fill="${esc(g.color)}" stroke="#0b0b12" stroke-width="1"/>`;}).join('');
    return `<svg class="sp-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(sp.name)} probability chart">${grid}${lines}</svg>`;};
   const arrow=d=>d>0.05?`<span class="sp-up">▲ ${d.toFixed(1)}</span>`:d<-0.05?`<span class="sp-down">▼ ${Math.abs(d).toFixed(1)}</span>`:'<span class="sp-flat">■ 0.0</span>';
   const tickerItems=pay.sponsors.map(sp=>{
    if(sp.holder)return `<span class="sp-tick"><b style="color:${esc(sp.color)}">${esc(sp.ticker)}</b> 🤝 ${esc(sp.holder.gymName)} <i>SECURED</i></span>`;
    const lead=sp.probs.find(r=>r.gymId===sp.projectedGymId)||sp.probs[0];
    if(!lead)return `<span class="sp-tick"><b style="color:${esc(sp.color)}">${esc(sp.ticker)}</b> open</span>`;
    const g=gymById[lead.gymId];
    return `<span class="sp-tick"><b style="color:${esc(sp.color)}">${esc(sp.ticker)}</b> ${esc(g?g.logo:'')} ${esc(g?g.name:'')} <b data-tick-pct="${esc(sp.name)}">${lead.pct.toFixed(1)}%</b> ${arrow(lead.delta||0)}</span>`;}).join('<span class="sp-tick-sep">◆</span>');
   const secs=pay.sponsors.map(sp=>{
    const holderGym=sp.holder?gymById[sp.holder.gymId]:null;
    const head=`<div class="sp-head"><span class="sp-icon" style="border-color:${esc(sp.color)}">${esc(sp.icon)}</span><div><h3 style="margin:0">${esc(sp.name)} <span class="sp-ticker" style="color:${esc(sp.color)}">$${esc(sp.ticker)}</span></h3><p class="muted" style="margin:.15rem 0 0">${esc(sp.tendency)} · ${esc(sp.boost)}</p></div></div>`;
    if(sp.holder)return `<div class="card sp-card secured" data-sp-card="${esc(sp.name)}">${head}
     <div class="sp-secured">🤝 SECURED — ${holderGym&&holderGym.logoUrl?`<img class="sp-logo" src="${esc(holderGym.logoUrl)}" alt="">`:esc(holderGym?holderGym.logo:'🏟️')} <b>${esc(sp.holder.gymName)}</b></div>
     <p class="muted">${sp.holder.fightsLeft} fights left on the 3-fight term · $2,500 treasury camp support per card · one sponsor per club</p>
     ${sp.history.length>1?chartFor({...sp,probs:(pay.results||[]).filter(r=>r.sponsor===sp.name).map(r=>({gymId:r.gymId,pct:r.pct}))}):''}</div>`;
    const rows=sp.probs.map(r=>{const g=gymById[r.gymId];if(!g)return'';
     const proj=sp.projectedGymId===r.gymId;
     return `<div class="sp-row${proj?' projected':''}" data-gym-row="${r.gymId}">
      <span class="sp-club">${g.logoUrl?`<img class="sp-logo" src="${esc(g.logoUrl)}" alt="">`:`<span class="sp-club-logo" style="border-color:${esc(g.color)}">${esc(g.logo)}</span>`} <b>${esc(g.name)}</b>${proj?' <span class="sp-proj">◀ projected</span>':''}<br><span class="muted">score ${r.score} · ${esc(g.specialty||'')}</span></span>
      <span class="sp-meter"><span class="sp-bar"><span class="sp-bar-fill" style="width:${r.pct}%;background:${esc(g.color)}"></span></span>
      <b class="sp-pct">${r.pct.toFixed(1)}%</b> <span class="sp-delta">${arrow(r.delta||0)}</span></span></div>`;}).join('');
    return `<div class="card sp-card" data-sp-card="${esc(sp.name)}">${head}
     ${sp.inMarket||live?chartFor(sp):''}
     <div class="sp-rows">${rows||empty('🏟️','No open clubs','Every club already holds its one sponsor.')}</div>
     <p class="muted">${live?'Live probability to secure at the bell. Lines sharpen as the clock dies.':'Opening probability from tendency, Fans, Rep and stars.'}</p></div>`;}).join('');
   const mmss=s=>fmtCountdownSec(s);
   const banner=live
    ?`<div class="card gold sp-banner"><div class="sp-live-dot"></div><div><h3 style="margin:0">📈 MARKET LIVE — partnerships secure in <span id="sp-clock">${mmss(pay.secondsLeft)}</span></h3><p style="margin:.25rem 0 0">Five minutes. One sponsor per club. Tendency, Fans, Rep and stars drive every line — early chaos, late truth. At zero, deals lock for 3-fight terms.</p></div></div>`
    :settled&&pay.results&&pay.results.length
    ?`<div class="card gold sp-banner"><div><h3 style="margin:0">🤝 PARTNERSHIPS SECURED</h3><p style="margin:.25rem 0 0">${pay.results.map(r=>esc(r.sponsor)+' → <b>'+esc(r.gymName)+'</b> ('+r.pct.toFixed(1)+'% at the bell)').join(' · ')}. One sponsor per club, 3-fight terms, $2,500 per card. When a term ends, the market reopens itself.</p></div></div>`
    :`<div class="card ${pay.status==='standby'?'':'gold'} sp-banner"><div><h3 style="margin:0">${pay.status==='standby'?'⏸️ Sponsor Wars on STANDBY':'⚔️ Sponsor Wars'}</h3><p style="margin:.25rem 0 0">${pay.status==='standby'?'Six sponsors signed and waiting. The moment pro gyms are live, the 5-minute market opens itself.':'Every club holds its one sponsor right now. When a 3-fight term ends, the 5-minute market reopens automatically — watch the lines move here.'}</p></div></div>`;
   const style=`<style>
   .sp-banner{display:flex;gap:.8rem;align-items:center}
   .sp-live-dot{flex:none;width:16px;height:16px;border-radius:50%;background:#ff3355;box-shadow:0 0 0 0 rgba(255,51,85,.7);animation:spPulse 1.2s infinite}
   @keyframes spPulse{70%{box-shadow:0 0 0 12px rgba(255,51,85,0)}100%{box-shadow:0 0 0 0 rgba(255,51,85,0)}}
   #sp-clock{font-variant-numeric:tabular-nums;color:#ff3355}
   .sp-tape{overflow:hidden;border:1px solid rgba(245,197,66,.35);border-radius:10px;background:#0b0b12;padding:.55rem 0;margin:.7rem 0}
   .sp-tape-inner{display:inline-flex;gap:1.2rem;white-space:nowrap;padding-left:1rem;animation:spTape 36s linear infinite;font-variant-numeric:tabular-nums}
   @keyframes spTape{to{transform:translateX(-50%)}}
   .sp-tick i{color:#3ddc84;font-style:normal;font-weight:700}
   .sp-tick-sep{color:#f5c542}
   .sp-card{background:linear-gradient(180deg,rgba(255,255,255,.04),rgba(255,255,255,.01))}
   .sp-head{display:flex;gap:.7rem;align-items:center;margin-bottom:.5rem}
   .sp-icon{flex:none;width:44px;height:44px;display:grid;place-items:center;font-size:1.35rem;border:2px solid;border-radius:12px;background:#0b0b12}
   .sp-ticker{font-size:.8rem;letter-spacing:.08em}
   .sp-chart{width:100%;height:auto;background:#0b0b12;border:1px solid rgba(255,255,255,.1);border-radius:10px}
   .sp-rows{display:grid;gap:.45rem;margin-top:.6rem}
   .sp-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(120px,44%);gap:.7rem;align-items:center;padding:.45rem .55rem;border:1px solid rgba(255,255,255,.08);border-radius:10px}
   .sp-row.projected{border-color:#f5c542;background:rgba(245,197,66,.08)}
   .sp-club{min-width:0;overflow-wrap:anywhere}
   .sp-club-logo{display:inline-grid;place-items:center;width:26px;height:26px;border:2px solid;border-radius:8px;background:#0b0b12;vertical-align:middle}
   .sp-logo{width:26px;height:26px;object-fit:contain;border-radius:6px;vertical-align:middle}
   .sp-proj{color:#f5c542;font-weight:700;font-size:.78rem;text-transform:uppercase;letter-spacing:.05em}
   .sp-meter{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:.45rem;align-items:center;font-variant-numeric:tabular-nums}
   .sp-bar{display:block;height:10px;background:rgba(255,255,255,.1);border-radius:99px;overflow:hidden}
   .sp-bar-fill{display:block;height:100%;border-radius:99px;transition:width .8s ease}
   .sp-up{color:#3ddc84}.sp-down{color:#ff5a6e}.sp-flat{color:rgba(255,255,255,.5)}
   .sp-secured{font-size:1.05rem;padding:.6rem .7rem;border:1px solid rgba(61,220,132,.5);background:rgba(61,220,132,.08);border-radius:10px;margin:.4rem 0}
   @media(max-width:640px){.sp-row{grid-template-columns:minmax(0,1fr)}.sp-meter{grid-template-columns:minmax(0,1fr) auto auto}}
   </style>`;
   const client=`<script>
   (function(){var wasLive=${live?'true':'false'};if(!wasLive)return;
    var clock=document.getElementById('sp-clock');
    function mmss(s){s=Math.max(0,Math.ceil(s));return Math.floor(s/3600)+':'+String(Math.floor(s%3600/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');}
    function arrow(d){return d>0.05?'<span class="sp-up">▲ '+d.toFixed(1)+'</span>':d<-0.05?'<span class="sp-down">▼ '+Math.abs(d).toFixed(1)+'</span>':'<span class="sp-flat">■ 0.0</span>';}
    function poll(){fetch('/api/sponsors/market').then(function(r){return r.json();}).then(function(pay){
      if(pay.status!=='live'){location.reload();return;}
      if(clock)clock.textContent=mmss(pay.secondsLeft);
      var gymById={};pay.gyms.forEach(function(g){gymById[g.id]=g;});
      pay.sponsors.forEach(function(sp){
        var card=document.querySelector('[data-sp-card="'+sp.name+'"]');if(!card)return;
        sp.probs.forEach(function(r){
          var row=card.querySelector('[data-gym-row="'+r.gymId+'"]');
          if(row){row.classList.toggle('projected',sp.projectedGymId===r.gymId);
            var fill=row.querySelector('.sp-bar-fill');if(fill)fill.style.width=r.pct+'%';
            var pct=row.querySelector('.sp-pct');if(pct)pct.textContent=r.pct.toFixed(1)+'%';
            var d=row.querySelector('.sp-delta');if(d)d.innerHTML=arrow(r.delta||0);}
          var line=card.querySelector('[data-line="'+r.gymId+'"]');
          if(line&&sp.history.length){var W=320,H=112,pad=6,t0=pay.startedAt,t1=pay.endsAt;
            line.setAttribute('points',sp.history.map(function(h){
              var x=pad+Math.max(0,Math.min(1,(h.t-t0)/Math.max(1,t1-t0)))*(W-pad*2);
              var y=H-pad-(Math.max(0,Math.min(100,(h.p||{})[r.gymId]||0))/100)*(H-pad*2);
              return x.toFixed(1)+','+y.toFixed(1);}).join(' '));
            line.setAttribute('stroke-width',sp.projectedGymId===r.gymId?3.2:1.8);
            var dot=card.querySelector('[data-dot="'+r.gymId+'"]');
            if(dot){var last=sp.history[sp.history.length-1];
              dot.setAttribute('cx',(pad+Math.max(0,Math.min(1,(last.t-t0)/Math.max(1,t1-t0)))*(W-pad*2)).toFixed(1));
              dot.setAttribute('cy',(H-pad-(Math.max(0,Math.min(100,r.pct))/100)*(H-pad*2)).toFixed(1));}}
        });
        var tick=document.querySelector('[data-tick-pct="'+sp.name+'"]');
        var lead=sp.probs.filter(function(r){return r.gymId===sp.projectedGymId;})[0]||sp.probs[0];
        if(tick&&lead)tick.textContent=lead.pct.toFixed(1)+'%';
      });
    }).catch(function(){});}
    setInterval(poll,4000);poll();
   })();
   </script>`;
   return send(res,200,layout('Sponsor Wars',user,`<h1 class="page-title">⚔️📈 Sponsor Wars</h1>
   <p class="lead">Six sponsors. <b>One per club.</b> 5-minute live market.</p>
   ${style}${banner}
   <div class="sp-tape" aria-label="Sponsor market ticker"><div class="sp-tape-inner">${tickerItems}<span class="sp-tick-sep">◆</span>${tickerItems}</div></div>
   <section class="grid">${secs}</section>
   <div class="card"><h3>📖 How it works</h3><p>Lines = live odds. Clock hits zero, partnerships secure. 3-fight terms.</p></div>
   ${client}`));
  }
  if(p==='/bracket'){
   const br=db.bracket,sum=christmasCardSummary();
   const bvk=viewerKeyFor(req,user);
   if(br){recordSurfaceView(br,'bracket',bvk);
    if(br.status==='complete')try{topUpChristmasViewerFxp();}catch(e){console.error('christmas viewer topup',e.message);}}
   /* No bracket = no bucket to count into; never inflate another card. */
   saveDB();
   const adminHtml=''; /* bracket control lives in the Control Room */
   if(!br)return send(res,200,layout('Christmas Card — '+sum.winnerCount+' Winners, '+sum.gymCount+' Gyms',user,`<div class="card hero-card"><p class="eyebrow">${sum.totalSigned} signed · ${sum.fighterCount} on the card · ranking seeds · weight class where possible</p><h1 class="christmas-headline">🎄 Christmas Card<br>${sum.winnerCount} Winners · ${sum.gymCount} Gyms</h1><p class="christmas-sub">${sum.substitution?'🔁 David Pearcy in Jay\'s spot. ':sum.jayIn?'🥊 Jay is in. ':''}Win, take the keys. 🔑</p>
   <p><b>${christmasCountdown()}</b></p>
   <p class="lead">One night, fight by fight Christmas Day. ${jayCardText(sum)}. 🔥 Accepted callouts seed first, that smoke is booked together, then ranking by Elo + weight class. Placement: higher total callout Rep on the line = higher on the card, main event last; ranking breaks Rep ties. Weight classes kept where possible; open weight only where unavoidable.</p>
   <p><b>🏟️ ${sum.winnerCount} winners, ${sum.gymCount} gyms.</b> Every match winner is gifted gym ownership — a template gym with keys ready — submit Name, Logo, Color and your elected Specialty, no $75k gate.${sum.bye?' Odd field: the bye is the '+ordinal(sum.gymCount)+' gym recipient.':''} There is <b>no belt and no champion crowned</b>.</p>
   ${bracketTreeHtml(null,false,user)}${adminHtml||'<p class="muted">Bracket seeds once Admin/Founder builds it.</p>'}</div>`));
   const semiNames=(br.giftedGymIds||br.semifinalistIds||[]).map(id=>db.fighters.find(f=>f.id===id)?.name).filter(Boolean);
   return send(res,200,layout('Christmas Card — '+sum.winnerCount+' Winners, '+sum.gymCount+' Gyms',user,`<div class="card hero-card"><p class="eyebrow">${br.fighterCount||sum.fighterCount} fighters · ranking seeds · ${esc(br.status)}</p><h1 class="christmas-headline">🎄 Christmas Card<br>${sum.winnerCount} Winners · ${sum.gymCount} Gyms</h1><p class="christmas-sub">${sum.substitution?'🔁 David Pearcy in Jay\'s spot. ':sum.jayIn?'🥊 Jay is in. ':''}Win, take the keys. 🔑</p>
   <p><b>${christmasCountdown()}</b></p>
   <p class="lead">Christmas Day, Fri Dec 25 — approaches lock 11:15 AM CT, first bell 12:30 PM EST / 11:30 AM CT, fight by fight. ${jayCardText(sum)}. 🔥 Accepted callouts seeded first, then ranking + weight class; open weight only where unavoidable. Placement by total callout Rep on the line — higher Rep, higher placement, main event last; ranking breaks Rep ties.</p>
   <p><b>🏟️ ${sum.winnerCount} winners, ${sum.gymCount} gyms.</b> Every match winner is gifted gym ownership — a template gym with keys ready — submit Name, Logo, Color and your elected Specialty, no $75k gate.${br.bye?' Odd field: <b>'+esc(br.bye.name)+'</b> has the bye and is the '+ordinal(sum.gymCount)+' gym recipient.':''} <b>No belt, no champion crowned.</b></p>
   <p class="muted">Purse: ${money(10000)} show / ${money(10000)} win every match, plus FXP and Rep. Win and the gym is yours to brand. <b>When the card completes, all participants turn Pro</b> — winners gifted gyms, losers into a 12-hour silent auction (no free agency; official owners only, first $5,000 max bid claims instantly, one fighter at a time, beaten escrow back immediately). Regional returns to newcomers.</p>${br.proTransitionAt?`<p>⬆️ <b>Pro transition complete:</b> ${(br.proParticipantIds||[]).length} participants are Pro fighters; ${(br.auctionPoolIds||[]).length} losers are in the <a href="/auction">12-hour silent auction</a> (official owners only — claim keys first; first ${money(AUCTION_MAX)} max bid claims instantly, one fighter at a time, beaten escrow back immediately, ${money(AUCTION_MIN)}+, one fighter per gym, ${PRO_CONTRACT_FIGHTS}-fight contracts, ${PRO_GYM_CUT}% purse to gym treasury).</p>`:''}
   ${semiNames.length?`<p>🏟️ <b>Gifted gyms (${semiNames.length}/${br.gymCount||sum.gymCount}):</b> ${semiNames.map(esc).join(' · ')}</p>`:''}
   <p class="muted">👀 Bracket/Replay unique viewers tracked: <b>${viewershipCounts(br).unique}</b> (${surfaceBreakdownText(viewershipCounts(br))})${br.viewerFxp?` · Christmas viewer FXP basis: <b>${br.viewerFxp.views||0} unique viewers</b> — every Bracket and Replay view counts toward both fighters, win or lose`:''}</p>
   </div>
   ${(()=>{const nx=nextBracketMatch(br),last=lastBracketMatch(br);
     const nm=m=>m?[db.fighters.find(f=>f.id===m.aId)?.name||m.aName,db.fighters.find(f=>f.id===m.bId)?.name||m.bName].join(' vs '):'';
     return pacingHtml({nextLabel:nx?nx.slot:null,nextNames:nm(nx),lastResult:last?.result,lastBoutId:last?.boutId,
      nextAt:br.nextFightAt,admin:false,announceAction:'/admin/bracket-announce-next',
      runAction:'/admin/bracket-run-next',runLabel:nx?.slot,doneText:'Christmas Card complete — '+sum.winnerCount+' winners, '+sum.gymCount+' gyms gifted.'});})()}
   ${adminHtml}
   <h2 class="christmas-headline">🎄 Christmas Card<br>${sum.winnerCount} Winners · ${sum.gymCount} Gyms</h2>${bracketTreeHtml(br,false,user)}`));
  }

  if(p.startsWith('/watch/')&&req.method==='GET'){
   const kind=p.split('/')[2];
   const card=kind==='wednesday'?db.wednesdayCard:kind==='callout'?db.midweekCard:kind==='saturday'?db.card:null;
   if(!card)return errPage(res,user,'That card was not found.','/card');
   const mode=url.searchParams.get('mode')==='live'?'live':'beginning';
   const bouts=card.bouts||[];
   const done=bouts.filter(bt=>bt.result&&bt.boutId&&!bt.cancelled);
   const next=bouts.find(bt=>!bt.result);
   const label=kind==='wednesday'?'Wednesday Grind':kind==='callout'?'Midweek Smoke':'Saturday Beef';
   if(mode==='live'&&done.length){
    const last=done[done.length-1];
    const ends=last.liveEndsAt?Date.parse(last.liveEndsAt):(last.at?Date.parse(last.at)+LIVE_WINDOW_MS:0);
    if(Date.now()<ends)return redirect(res,`/replay/${last.boutId}?mode=live&card=${kind}`);
    if(!next)return redirect(res,`/replay/${done[0].boutId}?mode=beginning&card=${kind}`);
   }
   if(mode==='beginning'&&done.length)
    return redirect(res,`/replay/${done[0].boutId}?mode=beginning&card=${kind}`);
   const bellAt=card.nextFightAt||card.scheduledAt||null;
   const nm=bt=>bt?[db.fighters.find(f=>f.id===bt.aId)?.name||bt.aName||'TBA',db.fighters.find(f=>f.id===bt.bId)?.name||bt.bName||'TBA'].join(' vs '):'';
   return send(res,200,layout('Watch '+label,user,`<div class="card hero-card"><p class="eyebrow">🔴 ${esc(label)} · spoiler-safe</p>
   <h1>${mode==='live'?'🔴 Watch Live':'▶ Watch from Beginning'}</h1>
   ${next?`<p class="lead">Next: <b>${esc(next.slot||'Bout')} — ${esc(nm(next))}</b></p>
   ${bellAt?`<p style="font-size:1.3rem"><b>Bell in <span data-countdown-to="${Date.parse(bellAt)}">--:--:--</span></b></p>
   <script>setTimeout(function(){location.href='/watch/${kind}?mode=${mode}';},Math.max(1500,${Date.parse(bellAt)}-Date.now()+2500));</script>`
   :'<p class="muted">Bell time lands when the card is submitted.</p>'}
   <p class="muted">Stay on this page. The fight opens here at the bell — no result anywhere before you watch it.</p>`
   :'<p class="lead">Card complete. Watch it from the first bell, spoiler-free.</p>'}
   <p>${watchButtonsHtml(kind,done[0]||null)} <a class="btn ghost" href="/card">🥊 Card</a></p></div>`));
  }
  if(p==='/card'){
   try{maybeRestoreSaturdayCardWeek1();}catch(e){console.error('saturday restore card',e.message);}
   const card=db.card||{status:'forming',bouts:[]};db.card=card;ensureCardInstance(card,'saturday');
   const vk=viewerKeyFor(req,user);
   /* Viewers count toward the specific card they are watching:
      open cards only, each in its own bucket. A completed card's
      audience is archived — page views after settle inflate nothing. */
   const cardOpen=(card.bouts||[]).some(bt=>!bt.result);
   const cardCounts=cardOpen?recordSurfaceView(card,'card',vk):viewershipCounts(card);
   const liveViewers=cardOpen?Object.values(card.viewership.unique).filter(t=>Date.now()-t<120000).length:0;
   if(db.wednesdayCard&&(db.wednesdayCard.bouts||[]).some(bt=>!bt.result)){ensureCardInstance(db.wednesdayCard,'wednesday');recordSurfaceView(db.wednesdayCard,'card',vk);}
   if(db.midweekCard&&(db.midweekCard.bouts||[]).some(bt=>!bt.result)){ensureCardInstance(db.midweekCard,'callout');recordSurfaceView(db.midweekCard,'card',vk);}
   saveDB();
   const gymScore={};for(const bt of(card.bouts||[])){if(!bt.winnerId)continue;const w=db.fighters.find(f=>f.id===bt.winnerId),l=db.fighters.find(f=>f.id===(bt.winnerId===bt.aId?bt.bId:bt.aId));if(!w)continue;
     const wg=gymOf(w),lg=l?gymOf(l):null;gymScore[wg.name]=gymScore[wg.name]||{w:0,l:0,pts:0};gymScore[wg.name].w++;gymScore[wg.name].pts+=3+(bt.finish?1:0);
     if(lg&&lg.name!==wg.name){gymScore[lg.name]=gymScore[lg.name]||{w:0,l:0,pts:0};gymScore[lg.name].l++;}}
   const gymHtml=Object.keys(gymScore).length?`<div class="card"><h3>🏟️ Gym vs Gym — this card</h3>${Object.entries(gymScore).sort((a,b)=>b[1].pts-a[1].pts).map(([n,v])=>`<div class="slotrow"><span>${esc(n)}</span><b>${v.w}W-${v.l}L</b></div>`).join('')}<p class="muted">Winning gym draws sponsor heat.</p></div>`:'';
   let cardHtml=card.bouts?.length?card.bouts.map(bt=>{const a=db.fighters.find(f=>f.id===bt.aId)||(bt.aWalkon!=null?{id:9000+bt.aWalkon,name:bt.aName,walkon:true}:null),b=db.fighters.find(f=>f.id===bt.bId)||(bt.bWalkon!=null?{id:9000+bt.bWalkon,name:bt.bName,walkon:true}:null);if(a&&b&&!b.walkon)annotateBoutDivision(bt,a,b);
     return `<article class="fight-slide"><div class="boutrow"><span class="slot">${esc(bt.slot)}${bt.proRegional?' 🧭':''}</span><b>${esc(a?.name||bt.aName||'TBA')}</b><br><span class="muted">${esc(cardCornerMeta(bt,'a'))}${bt.proRegional?' · Lonely Pro vs Regional':''}</span><span class="vs-sm">VS</span><b>${esc(b?.name||bt.bName||'TBA')}</b><br><span class="muted">${esc(cardCornerMeta(bt,'b'))}</span>${smokeBadgeHtml(pairHeat(bt.aId,bt.bId,a?.name,b?.name))}${bt.result?spoilerSafeBoutHtml('saturday',bt):watchButtonsHtml('saturday',bt)+predictHtml(a,b,user,'/card',card)}</div></article>`;}).join('')
     :empty('🥊','Card forming','Admin builds the card from rankings. Regional walk-ons book from your dashboard.','<p><a class="btn" href="/dashboard">Book a walk-on</a></p>');
   const schedInfo=leagueScheduleInfo();
   return send(res,200,layout('Fight Card',user,`<div class="card hero-card"><p class="eyebrow">${esc(schedInfo.label)} · ${esc(card.status)}${card.scheduledAt?' · scheduled '+esc(fmtCT(Date.parse(card.scheduledAt))):''}</p><h1 class="card-headline">🔥 Sat Beef<br>⚙️ Wed Grind</h1><p><b>${card.scheduledAt?'First bell '+esc(fmtCT(Date.parse(card.scheduledAt)))+' · approaches lock '+esc(fmtCT(Date.parse(card.scheduledAt)-2*3600e3)):'Next Saturday bell '+esc(fmtCT(nextSaturdayBell()))+' · approaches lock '+esc(fmtCT(nextSaturdayBell()-2*3600e3))}</b></p>
   <p class="lead">Regional undercard opens. <b>Pros are the meat.</b> Records split <b>Pro / Regional</b>, both corners.</p>
   <div class="quick-actions"><a class="btn" href="/dashboard#training">🏋️ Train now</a><a class="btn ghost" href="/callouts">🎤 Callouts</a><a class="btn ghost" href="/schedule">🗓️ Schedule</a></div>
   <p><b>👀 ${liveViewers} live · ${cardCounts.unique} unique</b> · Viewer FXP tier: <b>${cardCounts.unique>=100?'10 FXP':cardCounts.unique>=25?'5 FXP':'1 FXP'}</b>${cardCounts.unique<100?' · '+(cardCounts.unique>=25?100-cardCounts.unique:25-cardCounts.unique)+' more viewers to the next tier':''}</p>
   <p class="sub-tight">Swipe fights. Bet FXP: win 2x, lose to League.</p>${hypeHtml(scopedReactKey(card),liveViewers,card)}${reactHtml(scopedReactKey(card),user,'/card')}<p class="sub-tight">Submitted = final. Fight by fight. Lock <b>6 PM CT</b>.</p>${(()=>{const nx=(card.bouts||[]).find(bt=>!bt.result),done=(card.bouts||[]).filter(bt=>bt.result),last=done[done.length-1];
     const nm=bt=>bt?[db.fighters.find(f=>f.id===bt.aId)?.name||bt.aName||'TBA',db.fighters.find(f=>f.id===bt.bId)?.name||bt.bName||'TBA'].join(' vs '):'';
     return (card.bouts||[]).length?pacingHtml({nextLabel:nx?nx.slot:null,nextNames:nm(nx),lastResult:last?.result,lastBoutId:last?.boutId,
      nextAt:card.nextFightAt,admin:false,announceAction:'/admin/card-announce-next',
      runAction:'/admin/card-run-next',runLabel:nx?.slot,watchKind:'saturday',doneText:'Card complete. Watch from Beginning above — no spoilers until you reveal.'}):'';})()}
   <h2 class="card-headline">🔥 Saturday Beef — TONIGHT, submitted</h2><p class="sub-tight">$10k / $10k. Swipe. Bet FXP.</p>${fightCarouselHtml('sat-fights',cardHtml,(card.bouts||[]).length,'Saturday fights')}${gymHtml}
   ${(()=>{const wc=db.wednesdayCard;if(!wc||!(wc.bouts||[]).length)return `<div class="card"><h3>⚙️ WEDNESDAY GRIND — draftees eat</h3><p class="muted">Next bell <b>${fmtCT(nextWednesdayCardBell())}</b> · Regional undercard, then Draftee vs Draftee · $5k/$5k · burns a contract fight.</p></div>`;
     return `<details class="card"><summary><b>⚙️ WEDNESDAY GRIND — prescheduled Wed Dec 30 (tap to preview)</b></summary><p class="muted">Prescheduled — Saturday runs first. Season ${wc.season||leagueScheduleInfo().season} Week ${wc.week||leagueScheduleInfo().week} · ${esc(wc.status)}${wc.scheduledAt?' · bell '+esc(fmtCT(Date.parse(wc.scheduledAt))):''} · $5k/$5k · burns a contract fight.</p>`
     +fightCarouselHtml('wed-fights',wc.bouts.map(bt=>{const a=db.fighters.find(f=>f.id===bt.aId)||(bt.aWalkon!=null?{id:9000+bt.aWalkon,name:bt.aName,walkon:true}:null),b=db.fighters.find(f=>f.id===bt.bId)||(bt.bWalkon!=null?{id:9000+bt.bWalkon,name:bt.bName,walkon:true}:null);if(a&&b&&!a.walkon&&!b.walkon)annotateBoutDivision(bt,a,b);return `<article class="fight-slide"><div class="boutrow"><span class="slot">${esc(bt.slot)}${bt.proRegional?' 🧭':''}</span><b>${esc(a?.name||bt.aName||'TBA')}</b><span class="muted">${esc(cardCornerMeta(bt,'a'))}${bt.proRegional?' · Lonely Pro vs Regional':''}</span><span class="vs-sm">VS</span><b>${esc(b?.name||bt.bName||'TBA')}</b><span class="muted">${esc(cardCornerMeta(bt,'b'))}</span>${bt.result?spoilerSafeBoutHtml('wednesday',bt):watchButtonsHtml('wednesday',bt)+predictHtml(a,b,user,'/card',wc)}</div></article>`;}).join(''),wc.bouts.length,'Wednesday fights')
     +hypeHtml(scopedReactKey(wc),Object.values(wc.viewership?.unique||{}).filter(t=>Date.now()-t<120000).length,wc)
     +reactHtml(scopedReactKey(wc),user,'/card')+'</details>';})()}
<div class="card"><h3>🗄️ Past cards &amp; results</h3><p class="muted">Finished cards → Archive.</p><p><a class="btn" href="/archive">Open Archive</a> <a class="btn ghost" href="/archive?view=results">All Results</a></p></div></div>`));
  }

  if(p==='/callouts'&&req.method==='GET'){
   const me=fighterOf(user);db.callouts=db.callouts||[];backfillCalloutsFromWire();ensureRealCallouts();
   const KIND={'callout':'📣 CALLOUT','press':'🎤 PRESS / REP STAKE','accepted':'🔥 ACCEPTED','declined':'🦆 DECLINED','expired':'⌛ EXPIRED'};
   const feed=[...db.callouts].sort((x,y)=>String(y.at||'').localeCompare(String(x.at||''))||(y.id||0)-(x.id||0));
   const list=feed.map(c=>{const a=db.fighters.find(f=>f.id===c.fromId),b=db.fighters.find(f=>f.id===c.toId);
     const from=c.fromName||a?.name||'Fighter',to=c.toName||b?.name||'Fighter',kind=c.kind||'callout';
     const verb=kind==='press'?'talked at':kind==='accepted'?'accepted the callout from':kind==='declined'?'declined the callout from':'called out';
     const stakeTxt=c.escrowMatched&&c.status==='accepted'?` · ⭐ ${c.stake}+${c.stake} Rep escrowed, winner takes ${(c.stake||0)*2}`
       :c.escrowFrom&&c.status==='open'?` · ⭐ ${c.stake} Rep in escrow, match it to book the fight`
       :c.stake?' · ⭐ '+c.stake+' Rep staked':'';
     const meta=[c.reason?CALLOUT_REASONS[c.reason]||c.reason:null,
       c.status==='open'&&c.expiresAt?'expires '+new Date(c.expiresAt).toLocaleString('en-US',{timeZone:TZ,weekday:'short',hour:'numeric',minute:'2-digit'})+' CT':null,
       c.legacy?'Christmas legacy — preserved':null].filter(Boolean).join(' · ');
     return `<div class="card${kind==='press'?' gold':''}"><p class="eyebrow">${KIND[kind]||'📣 CALLOUT'}${stakeTxt}${c.source==='league-wire'?' · League Wire':''}</p>
     <b>${esc(from)}</b> ${verb} <b>${esc(to)}</b> <span class="muted">${esc(c.status||'open')} · ${new Date(c.at).toLocaleString('en-US',{timeZone:TZ,month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})} CT</span>
     ${meta?`<p class="muted">${esc(meta)}</p>`:''}
     ${c.message?`<p>${esc(c.message)}</p>`:''}${c.detail?`<p class="muted">${esc(c.detail)}</p>`:''}
     ${me&&kind==='callout'&&c.toId===me.id&&c.status==='open'?`<div style="display:flex;flex-wrap:wrap;gap:14px;margin-top:14px"><form method="post" action="/callouts/respond" style="flex:1 1 170px;margin:0"><input type="hidden" name="id" value="${c.id}"><input type="hidden" name="action" value="accept"><button type="submit" class="btn" style="width:100%;min-height:56px">✅ Accept — match ${c.stake||0} Rep escrow</button></form><form method="post" action="/callouts/respond" style="flex:1 1 170px;margin:0" onsubmit="return confirm('Decline this callout? A fair callout costs 1 Rep and refunds their stake — it targets the next card, so booking is no excuse. Tap Cancel if you meant Accept.')"><input type="hidden" name="id" value="${c.id}"><input type="hidden" name="action" value="decline"><button type="submit" class="btn ghost" style="width:100%;min-height:56px">🦆 Decline (-1 Rep if fair)</button></form></div>`:''}</div>`;}).join('');
   const eligible=me?db.fighters.filter(f=>!f.retired&&f.id!==me.id)
     .map(f=>({f,check:calloutEligibility(me,f)}))
     .sort((x,y)=>((x.check.ok?0:1)-(y.check.ok?0:1))||((y.f.elo||1000)-(x.f.elo||1000))):[];
   const openMine=me?openCalloutFor(me.id):null;
   const bookedMine=me?isBookedFighter(me.id):null;
   const presserTarget=calloutTargetCard();
   const lonely=me?lonelyProInfo(me):null;
   const stakeCap=me?Math.min(repTier(me).stakeCap,me.reputation||0):0;
   return send(res,200,layout('Callouts',user,`<h1 class="page-title">📣 Callouts</h1><div class="card gold"><h2>🎤 PRESSER — book the card, then talk</h2><p><b>Next card: ${esc(presserTarget.label)} · bell ${esc(fmtCT(presserTarget.bellAt))}.</b>${presserTarget.bookedLabel?' The '+esc(presserTarget.bookedLabel)+' card is booked — no jumping it.':''}</p><p class="sub-tight">Same gender · same division · same level. Stake Rep — <b>winner takes both</b>. Rematches: <b>50+ Rep</b> or no repeat. Duck a fair one: <b>−1 Rep</b>.</p></div><p class="lead">Talk. Stake it. Book it.</p>
   ${me?(openMine?`<div class="card"><h3>📣 Your open callout</h3><p><b>${esc(openMine.fromName)}</b> vs <b>${esc(openMine.toName)}</b> · ⭐ ${openMine.stake||0} Rep in escrow · ${esc(CALLOUT_REASONS[openMine.reason]||openMine.reason||'')} · expires ${openMine.expiresAt?esc(new Date(openMine.expiresAt).toLocaleString('en-US',{timeZone:TZ,weekday:'short',hour:'numeric',minute:'2-digit'})+' CT'):'soon'}. One at a time — it resolves on accept, decline or expiry.</p></div>`
     :`<form method="post" action="/callouts" class="card form"><h3>🎤 Presser: call out a fighter for ${esc(presserTarget.label)}</h3>${bookedMine?`<p class="muted">🥊 You are ${esc(bookedMine)} — that card is locked. This callout targets the <b>next card</b> and cannot jump it.</p>`:''}
   <p class="muted">You: ${esc(me.division)} · rank #${divisionRank(me)||'—'} · Rep ${me.reputation||0}. Only fair targets can be called — booked fighters are fair game for the next card. The list says why when somebody is out.</p>
   <label>Fighter<select name="toId">${eligible.map(({f,check})=>`<option value="${f.id}"${check.ok?'':' disabled'}>${esc(f.name)} · ${esc(f.division)} · rank #${divisionRank(f)||'—'} · Rep ${f.reputation||0} · ${f.wins}-${f.losses}-${f.draws}${check.ok?'':' — '+esc(check.why)}</option>`).join('')}</select></label>
   <label>Reason<select name="reason" required><option value="">Pick why this fight has to happen</option>${Object.entries(CALLOUT_REASONS).map(([k,v])=>`<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
   <label>Stake Rep in escrow (fresh pairing 1-${stakeCap} by tier; <b>rematch = high-stakes only, 25+ each / 50+ total</b>, tier cap waived, both must have the Rep)<input type="number" name="stake" min="1" max="${Math.max(stakeCap,me.reputation||0)}" value="1" required></label>
   <label>Message<input name="message" maxlength="180" placeholder="You and me. Next card."></label>
   <p class="muted">Escrowed now. Declined/expired: back to you. Accepted: matched, winner takes both.</p>
   <button class="btn"${eligible.some(x=>x.check.ok)&&stakeCap>=1?'':' disabled'}>Post presser callout — escrow my stake</button></form>`)
     :'<div class="card"><p>Sign in and create a fighter to call someone out.</p></div>'}
   ${me?`<form method="post" action="/callouts/press" class="card form"><h3>🎤 Press conference trash talk${lonely?'':' — Rep gamble'}</h3>
   ${lonely?`<p>No Pro to call out this card? Talk to the room.</p>`:''}
   <label>Target<select name="toId">${lonely?`<option value="">The whole ${esc(lonely.division)} division — nobody to compete with</option>`:''}${db.fighters.filter(f=>!f.retired&&f.id!==me.id&&(!lonely||f.pro)).map(f=>`<option value="${f.id}">${esc(f.name)} · ${esc(f.division)}${f.pro?' · Pro':' · Regional'} · Rep ${f.reputation||0} · Fans ${f.fans||0}</option>`).join('')}</select></label>
   <label>Stake Rep (1-${repTier(me).stakeCap} at ${esc(repTier(me).name)} tier, you have ${me.reputation||0}${lonely?' — stake back double':''})<input type="number" name="stake" min="1" max="${repTier(me).stakeCap}" value="2"></label>
   <label>Line<input name="message" maxlength="180" placeholder="${lonely?'Nobody in this division can compete with me this card. Say it with your chest.':'He folds in round two.'}"></label>
   <p class="muted">${lonely?'+stake Rep net and +Fans.':'Trash talk is separate from a callout: win the room, +double stake Rep and Fans. Lose the room, stake gone.'} Once per day.</p><button class="btn red">${lonely?'Say it with your chest':'Talk trash'}</button></form>`:''}
   ${me?repTierHtml(me):''}${repTiersTableHtml()}
   ${rivalriesHtml()}<details class="fold"><summary>📜 Callout log (${feed.length}) — tap to open</summary>
   <section class="grid">${list||empty('📣','No callouts yet','First real callout starts the first rivalry.')}</section></details>`));
  }
  if(p==='/callouts'&&req.method==='POST'){const me=fighterOf(user);if(!me)return redirect(res,'/create-fighter');const b=await body(req);
   ensureRealCallouts();
   const target=db.fighters.find(f=>f.id===+b.toId&&!f.retired);if(!target)return errPage(res,user,'Fighter not found.','/callouts');
   const check=calloutEligibility(me,target);
   if(!check.ok)return errPage(res,user,check.why,'/callouts');
   const reason=String(b.reason||'').trim();
   const reasonWhy=validateCalloutReason(me,target,reason);
   if(reasonWhy)return errPage(res,user,reasonWhy,'/callouts');
   const rematch=pairIsRematch(me.id,target.id);
   const stakeCap=rematch?Math.min(me.reputation||0,target.reputation||0)
    :Math.min(repTier(me).stakeCap,me.reputation||0,target.reputation||0);
   const stake=Math.floor(+b.stake||0);
   if(stake<1)return errPage(res,user,'Stake at least 1 Rep — callouts without skin in the game are just spam.','/callouts');
   if(rematch&&stake<REMATCH_MIN_EACH_REP)return errPage(res,user,`Rematches are high-stakes only — you and ${target.name} already fought or are already booked, so running it back takes ${REMATCH_MIN_TOTAL_REP}+ Rep total on the line: stake ${REMATCH_MIN_EACH_REP}+ Rep and ${target.name} matches it. Under that, the pairing does not repeat.`,'/callouts');
   if(stake>stakeCap)return errPage(res,user,rematch
    ?`High-stakes rematch stake too big: max ${stakeCap} Rep here (your Rep ${me.reputation||0}, ${target.name} must be able to match with ${target.reputation||0} Rep; tier cap is waived for 50+ rematches).`
    :`Stake too big: max ${stakeCap} Rep here (your tier cap ${repTier(me).stakeCap}, your Rep ${me.reputation||0}, ${target.name} must be able to match with ${target.reputation||0} Rep).`,'/callouts');
   addRep(me,-stake,{activity:false});touchActivity(me); /* escrow: no Rep, no Fans for posting */
   const message=String(b.message||'You and me. Next card.').slice(0,180);
   const tc=check.targetCard||calloutTargetCard();
   const c=logCallout({direct:true,kind:'callout',fromId:me.id,toId:target.id,fromName:me.name,toName:target.name,
     message,reason,stake,escrowFrom:stake,status:'open',presser:true,
     targetOverallWeek:tc.overall,targetDay:tc.day,targetLabel:tc.label,targetBellAt:new Date(tc.bellAt).toISOString(),
     expiresAt:new Date(Date.now()+CALLOUT_EXPIRY_MS).toISOString(),
     detail:`${CALLOUT_REASONS[reason]}. Presser callout for the NEXT card (${tc.label}, first bell ${fmtCT(tc.bellAt)}) — it cannot jump a booked card. ${stake} Rep in escrow — ${target.name} matches it to book the fight, winner takes both. Expires in 48 hours or when the current card ends, whichever comes first (escrow refunded either way).`});
   wire(`🎤 PRESSER CALLOUT — ${me.name} called out ${target.name} for ${tc.label}: "${message}"`);
   discordEvent('major_fight',me,`🎤 PRESSER CALLOUT — ${me.name} called out ${target.name} (${CALLOUT_REASONS[reason]}) for the NEXT card, ${tc.label}, with ${stake} Rep in escrow. Match the stake in-game on Callouts to book it. Expires in 48 hours or at card end, escrow refunded.`,[]);
   await saveCritical();return redirect(res,'/callouts');}
  if(p==='/callouts/respond'&&req.method==='POST'){const me=fighterOf(user);if(!me)return redirect(res,'/create-fighter');const b=await body(req);
   if(b.action!=='accept'&&b.action!=='decline')return errPage(res,user,'Pick Accept or Decline — nothing was changed.','/callouts');
   ensureRealCallouts();
   const c=(db.callouts||[]).find(x=>x.id===+b.id&&x.toId===me.id&&x.status==='open');
   if(!c)return errPage(res,user,'Callout not found, already answered, or expired (escrow refunded).','/callouts');
   const from=db.fighters.find(f=>f.id===c.fromId);
   if(!from||from.retired)return errPage(res,user,'The fighter who called you out is no longer active.','/callouts');
   if(b.action==='accept'){
     /* Booked on the current card never blocks accepting: the fight
        queues for the next card and cannot jump the booked one. */
     const queued=queuedNextCardCallouts().find(x=>x.id!==c.id&&(x.fromId===me.id||x.toId===me.id||x.fromId===from.id||x.toId===from.id));
     if(queued)return errPage(res,user,`Cannot accept — an accepted callout is already queued for ${queued.targetLabel||'the next card'} (${queued.fromName} vs ${queued.toName}). One next-card fight at a time. The callout stays open until it expires.`,'/callouts');
     if((me.reputation||0)<(c.stake||0))return errPage(res,user,`Matching takes ${c.stake} Rep in escrow and you have ${me.reputation||0}. Earn Rep first — the callout stays open until it expires.`,'/callouts');
     addRep(me,-(c.stake||0),{activity:false});touchActivity(me);touchActivity(from); /* matched escrow, no Rep paid for accepting */
     const tc=calloutTargetCard();
     c.status='accepted';c.escrowMatched=c.stake||0;c.acceptedAt=new Date().toISOString();
     c.bookedFor='next-card';c.targetOverallWeek=c.targetOverallWeek||tc.overall;c.targetDay=c.targetDay||tc.day;
     c.targetLabel=c.targetLabel||tc.label;c.targetBellAt=c.targetBellAt||new Date(tc.bellAt).toISOString();
     const fanGain=25+(c.stake||0)*10;addFans(me,fanGain);addFans(from,fanGain);
     c.detail=`Queued for the NEXT card — ${c.targetLabel}, first bell ${fmtCT(Date.parse(c.targetBellAt))}. It cannot jump a booked card; the pair seeds first when that card is built. ${c.stake}+${c.stake} Rep escrowed, winner takes ${(c.stake||0)*2}, draw refunds both. +${fanGain} Fans each for the smoke.`;
     logCallout({direct:true,kind:'accepted',fromId:me.id,toId:from.id,fromName:me.name,toName:from.name,
       message:'Accepted the callout — rivalry is on.',status:'accepted',
       detail:`Matched ${c.stake} Rep escrow. Queued for ${c.targetLabel} (next card) — seeds first when that card is built. Winner takes ${(c.stake||0)*2} Rep.`});
     wire(`🔥 RIVALRY ACCEPTED — ${me.name} accepted ${from.name}'s callout for ${c.targetLabel}.`);
     discordEvent('major_fight',me,`🔥 RIVALRY ACCEPTED — ${from.name} vs ${me.name} is ON for the NEXT card, ${c.targetLabel}, first bell ${fmtCT(Date.parse(c.targetBellAt))}. ${c.stake}+${c.stake} Rep escrowed, winner takes ${(c.stake||0)*2}.`,[]);}
   else{
     const fair=calloutFairness(from,me);
     /* Presser callouts target the next card, so being booked on the
        current card is no excuse — fair decline still costs 1 Rep. */
     const penalty=fair.ok?1:0;
     c.status='declined';c.resolvedAt=new Date().toISOString();
     refundCalloutEscrow(c,'declined');
     if(penalty)addRep(me,-1,{activity:false}); /* ducking a fair callout cools heat */
     c.detail=penalty?`Declined a fair callout. -1 Rep. ${c.escrowFrom||0} Rep escrow refunded to ${from.name}.`
       :`Declined with no penalty (no longer a fair matchup). ${c.escrowFrom||0} Rep escrow refunded to ${from.name}.`;
     logCallout({direct:true,kind:'declined',fromId:me.id,toId:from.id,fromName:me.name,toName:from.name,
       message:penalty?'Declined the callout. -1 Rep.':'Declined the callout. No penalty.',status:'declined',detail:c.detail});
     wire(`🦆 ${me.name} declined ${from.name}'s callout.${penalty?' -1 Rep.':' No penalty.'}`);}
   await saveCritical();return redirect(res,'/callouts');}

  if(p==='/callouts/press'&&req.method==='POST'){const me=fighterOf(user);if(!me)return redirect(res,'/create-fighter');const b=await body(req);
   const lonely=lonelyProInfo(me);
   let target=db.fighters.find(f=>f.id===+b.toId&&!f.retired&&f.id!==me.id)||null;
   /* Lonely Pro smack is aimed at the division, never at a Regional
      fighter — a Regional target is treated as the division. */
   if(lonely&&target&&!target.pro)target=null;
   if(!target&&!lonely)return errPage(res,user,'Fighter not found.','/callouts');
   const stakeCap=repTier(me).stakeCap;
   const stake=Math.max(1,Math.min(stakeCap,+b.stake||1));
   const today=chicagoDay();
   if(me.pressDay===today)return errPage(res,user,'Press conference done today. Talk again tomorrow.','/callouts');
   if(!lonely&&(me.reputation||0)<stake)return errPage(res,user,'Not enough Rep to stake. Earn Rep from callouts and wins first.','/callouts');
   me.pressDay=today;touchActivity(me);if(target)touchActivity(target);
   if(lonely){
    /* GUARANTEED Rep win with the Fans — the lonely Pro's one
       privilege. Heel or face, the steadfast statement that
       nobody in the division can compete with them this card
       always wins the room. Stake back double (net +stake; a
       0-Rep lonely Pro still banks the guaranteed +1), Fans on
       top. No gamble, no Regional called out. */
    const deducted=Math.min(stake,me.reputation||0);
    if(deducted)addRep(me,-deducted,{activity:false});
    const repWin=deducted?stake*2:1;
    addRep(me,repWin,{legacyAmt:stake});addFans(me,stake*25);
    const line=String(b.message||'').trim().slice(0,180)
     ||`Nobody in ${lonely.division} can compete with me this card. I said what I said.`;
    const toName=target?target.name:lonely.division+' division';
    logCallout({direct:true,kind:'press',fromId:me.id,toId:target?target.id:null,
     fromName:me.name,toName,message:line,status:'won the room',stake,
     detail:`Room won. +${repWin-deducted} Rep net, +${stake*25} Fans.`});
    wire(`🎤 PRESS CONFERENCE — ${me.name} stood on it: "${line}" Room won. +${repWin-deducted} Rep net, +${stake*25} Fans.`);
    await saveCritical();return redirect(res,'/callouts');}
   addRep(me,-stake,{activity:false});
   const chance=0.45+Math.min(.2,((me.fans||0)-(target.fans||0))/2000)+Math.min(.1,(me.reputation-(target.reputation||0))/100);
   const line=String(b.message||'He folds in round two.').slice(0,180);
   if(Math.random()<chance){addRep(me,stake*2,{legacyAmt:stake});addFans(me,stake*25);
     logCallout({kind:'press',fromId:me.id,toId:target.id,fromName:me.name,toName:target.name,message:line,status:'won the room',stake,detail:`Room won. +${stake} Rep net, +${stake*25} Fans.`});
     wire(`🎤 PRESS CONFERENCE — ${me.name} torched ${target.name}: "${line}" Room won. +${stake} Rep net, +${stake*25} Fans.`);}
   else{addFans(target,stake*15);
     logCallout({kind:'press',fromId:me.id,toId:target.id,fromName:me.name,toName:target.name,message:line,status:'lost the room',stake,detail:`Room turned. -${stake} Rep.`});
     wire(`🎤 PRESS CONFERENCE — ${me.name} talked at ${target.name}: "${line}" Room turned. -${stake} Rep.`);}
   await saveCritical();return redirect(res,'/callouts');}
  if(p==='/hub'){const me=fighterOf(user);
   const cardLink=x=>`<a class="card hub-tile" href="${x[1]}"><h3>${x[0]}</h3><p class="muted">${x[2]}</p></a>`;
   const group=(title,items)=>`<h2 class="hub-group">${title}</h2><section class="grid">${items.map(cardLink).join('')}</section>`;
   const auctionLive=auctionOpen()&&(auctionPaused()||!db.auction.closesAt||Date.now()<Date.parse(db.auction.closesAt));
   return send(res,200,layout('UVC Hub',user,`<h1 class="page-title">🏟️ UVC Hub</h1>
   <p class="lead">Pick a lane. One tap, you are in.</p>${me?nextMoveHtml(user):''}
   <div class="quick-actions"><a class="btn" href="/dashboard#training">🏋️ Train now</a><a class="btn ghost" href="/card">🥊 Card</a><a class="btn ghost" href="/callouts">🎤 Callouts</a><a class="btn ghost" href="/manual">📖 Manual</a></div>
   ${group('🥊 Fight',[
     ['🗓️ Schedule','/schedule','Wed Grind + Sat Beef · lock 6, bell 8 PM CT'],
     ['📣 Callouts','/callouts','Stake Rep. Winner takes both.'],
     ['🥊 Fight Week','/fight-week','Faceoffs, weigh-ins, walkouts'],
     ['📊 Rankings','/rankings','Top 4 = title path'],
     ['🏆 Titles','/titles','Week 6 title card · #1 vs contender'],
     ['🗄️ Archive','/archive','Past cards, results, replays']])}
   ${group('🏟️ Gyms &amp; Market',[
     ['🏋️ Gyms &amp; Upgrades','/gyms','Max 2 per gym · upgrades + sparring'],
     ['🏟️ Gym Standings','/standings','Gym Wars Final Four · $250k'],
     ['💰 Sponsor Wars','/sponsors','Sponsors battle. 3-fight terms.'],
     ['🤝 Free Agency','/free-agency','Unsigned Pros · 3 fights, 10% cut'],
     ...(auctionLive?[['🔨 Silent Auction','/auction',auctionPaused()?'⏸️ PAUSED · winners claim gyms':'Official owners only · first $5,000 max claims']]:[]),
     ['🔍 Gym Scouting','/gyms#scouting','Gym-only weakness peek']])}
   ${group('🎲 Play &amp; Earn',[
     ['🏋️ Training','/dashboard#training','3 sessions a day · core skills x3 OVR'],
     ['🎲 Showdown','/showdown','Draft. Bet. Earn FXP.'],
     ['🎲 FXP Shop','/dashboard#fxp-shop','Own/sign to spend FXP'],
     ['⭐ Rep Tiers','/callouts#rep-tiers','Star power, purse bonus, title edge']])}
   ${group('📖 Learn',[
     ['📖 Game Manual','/manual','Every system, plain numbers'],
     ['❓ FAQ','/faq','Quick answers'],
     ['🏆 League','/league','The season loop']])}
   <section class="grid">
   <a class="card" href="${DISCORD_INVITE}" target="_blank" rel="noopener"><h3>💬 Discord</h3><p class="muted">Showdown + community</p></a>
   ${user?.isAdmin?'<a class="card gold" href="/admin"><h3>👑 Control Room</h3><p class="muted">Admin/Founder · Commissioner only</p></a>':''}
   ${user?`<div class="card"><h3>👤 Account</h3><p class="muted">${me?esc(me.name)+' · ':''}@${esc(user.discord||user.name||'')}</p><p><a class="btn small" href="/dashboard">My Fighter</a></p><form method="post" action="/logout"><button class="btn small ghost">Log out</button></form></div>`
        :'<div class="card"><h3>👤 Account</h3><p class="muted">One Discord, one fighter.</p><p><a class="btn small" href="/login">Log in</a> <a class="btn small" href="/signup">Join Free</a></p></div>'}
   </section>`));}
  if(p==='/archive'&&req.method==='GET'){
   return send(res,200,layout('Archive — Past Cards & Results',user,archivePageHtml(user,url)));}
  if(p==='/manual'){
   const ch=(id,title,body)=>`<section class="card" id="${id}"><h2>${title}</h2>${body}</section>`;
   return send(res,200,layout('Game Manual',user,`<h1 class="page-title">📖 UVC Game Manual</h1>
   <p class="lead">One living manual. Every system, plain numbers. Updated ${MANUAL_UPDATED} · Version ${SITE_VERSION}. When a rule changes, this page changes — if Discord and this page disagree, this page wins.</p>
   <div class="card gold"><h2>Chapters</h2><p>${[['current','0 Current UVC'],['start','1 Start'],['daily','2 Daily Grind'],['fight','3 Fight Night'],['moves','3.5 Move Dictionary'],['callouts','4 Callouts & Rep'],['gyms','5 Gyms'],['standings','5.5 Gym Season'],['economy','6 Economy'],['showdown','7 Showdown & FXP'],['career','8 Career & Legacy'],['rules','9 Rules & Mods']].map(x=>`<a class="btn small ghost" href="#${x[0]}">${x[1]}</a>`).join(' ')}</p>
   <p class="muted">Quick answers: <a href="/faq">FAQ</a> · Everything else: <a href="/hub">UVC Hub</a> · Discord: <a href="${DISCORD_INVITE}" target="_blank" rel="noopener">join the server</a></p></div>
   ${ch('current','0 · Current UVC',`<p><b>Home shows your Next Move.</b> One real action first: claim keys, answer a callout, set your approach, train, spar, walk on, or hit Showdown. Daily Quest strip tracks Practice/Spar, Train, Talk, Showdown, Card.</p>
   <p><b>Fighter tab folds into dropdowns.</b> Use Manage to jump. Founding Class sits at the bottom of Home. Countdowns read <b>hours:minutes:seconds</b>.</p>
   <p><b>Card:</b> swipe fight to fight. Bet <b>1 / 2 / 5 / 10 FXP</b> from your balance. Win <b>2x</b>. Lose it to the League. Draw or cancel refunds. No balance, no bet.</p>
   <p><b>Look:</b> plain color names and swatches, no hex codes. 18 hair styles, 17 tattoos, 16 kit schemes, 15 glove colors. Card and V8 replay match.</p>
   <p><b>Replay:</b> Action V8 is official viewing. Text version is one tap away. <b>Awards voting and the Christmas wheel are off.</b> Earned balances and history stay.</p>`)}
   ${ch('start','1 · Start',`<p><b>Free to play. One Discord account, one active fighter.</b> Discord sign-in is mandatory — it is your identity, your roles (turning Pro strips Regional Fighter + Local Gym Independent and adds <b>Pro Fighter</b>; your gym has its own role, logo up front in gym color), and your Discord nickname (<b>Fighter Name + OVR</b>, updated automatically when your OVR rises).</p>
   <p>Pick one of <b>6 divisions</b>: Men's/Women's Flyweight, Lightweight, Heavyweight. Pick an archetype (Hybrid/Counter caps at 92 OVR, most specialists 94, Sambo/Clinch/Counter Fighting 93) and build across <b>25 attributes</b> in 5 groups: Striking, Grappling, Clinch, Defense &amp; Movement, Conditioning. Height, reach and weight are real tradeoffs — longer helps range and submissions, heavier helps power and top control, both cost speed and gas.</p>
   <p><b>OVR is weighted by archetype, not a flat average.</b> Your style's 3 core skills count <b>triple</b> toward OVR, other skills in your core groups count 1.5x, and everything else counts 1x. A Muay Thai fighter's Clinch Striking, Kick Power and Clinch Control move OVR three times faster than an off-style attribute. Your dashboard and profile show <b>OVR progress</b>: weighted raw score, percent to next OVR, and about how many core points get you there. Discord nickname (Fighter Name + OVR) uses the same weighted OVR and updates when it rises.</p>
   <p>You start independent at <b>The Local Gym</b> (2.5 stars, no cut taken). Founding Class is <b>30 fighters, 5 per division</b> — after that you join as a regular fighter with the same shot at everything except the badge. One free style reset per career.</p>`)}
   ${ch('daily','2 · Daily Grind',`<p><b>Daily practice</b> resets 5:00 AM CT: streak + 2 FXP. <b>Signed Pros and gym Owners spar instead:</b> daily practice becomes <b>gym sparring</b> with your own gym members — up to <b>3 sessions a day</b> (first session banks the practice streak + 2 FXP, then 2 extra), <b>8 energy</b> a session, you pick the attribute you are working and bank small progress (<b>0.30 × your phase gain rate</b>; your partner banks <b>0.15 × rate</b> toward their lowest core skill, max 3 partner sessions a day). Every session is a <b>watchable exchange-by-exchange replay for your gym only</b> — controlled rounds, divisions can mix in the room, and <b>nothing official moves</b>: no record, Elo, purse, Rep, Fans or contract burn. No partner in your gym yet? Solo practice still counts until somebody signs. <b>🎄 Christmas stocking surprise (through January 1, 2027):</b> EVERY fighter (Owner, signed, Independent, Regional) trains attributes at <b>2.5x</b> — the whole credited gain (base + specialty/camp/sponsor/FXP bonuses, then phase rate, then 2.5) and both sides of gym sparring. Phase caps still cap, fractional progress banks, Weight Cut/Bulk stays 2 lb a session, and credit-bought extra sessions past your free 3 get the 2.5x too. Nobody needs to own or sign to unlock it. Ends midnight CT as January 2 begins. <b>🎁 Christmas gift (Dec 25 only):</b> daily practice and sparring sessions were reset once so everybody could try gym sparring fresh — streak, FXP, attributes and banked progress were all kept, only today's session markers cleared. <b>Training:</b> 3 FREE sessions a day, you pick the exact attribute (⭐ core skills are marked — they count triple toward OVR), +1 plus any camp/gym/sponsor/FXP bonuses stacked on top. The result line shows your OVR before → after and progress to the next OVR, so no session ever feels wasted. At-cap attributes reject free — no session, credit or energy burned. <b>Training Credits = extra sessions:</b> your first 3 sessions every day boost attributes <b>free</b>, no credit needed. Each Training Credit buys <b>one more attribute-boosting session past those 3</b> (Weight Cut/Bulk included), as long as your energy covers the session cost — energy is the only limit. No credit left and your free 3 are done? Training waits for tomorrow. Credits refill free: +1 every 6 hours (Premium 2 every 4 hours), bank up to 10 (the Dec 25 gift of +10 to every active fighter stacks over that cap — refill only tops up to 10, it never takes gift credits away), or buy one in the FXP Shop for 6 FXP when you cannot wait.</p>
   <p><b>Phase caps pace the 4 seasons — nobody maxes early.</b> Attribute cap = your style max minus the phase offset: <b>The Climb (Season 1) −24, The Peak (Season 2) −12, The Craft (Season 3) −5, The Farewell (Season 4) full cap</b> (a 94-cap style trains to 70, then 82, then 89, then 94). <b>Gain rates bend with age:</b> Climb 75%, Peak 100% (prime — best gains), Craft 80% technique / 45% Conditioning, Farewell 55% / 30%. Fractional gains bank as progress toward the next point, so a slow phase still moves every session. Attributes already above a phase cap are grandfathered, never rolled back — they just wait for the next season's cap. Founding careers clock from Season 1 Week 1 (Sat Dec 26, 2026); later signings start their own Climb.</p>
   <p><b>⚖️ Weight cut / bulk is a training selection.</b> Pick <b>Weight Cut</b> or <b>Weight Bulk</b> in the training dropdown and one session moves you <b>2 lb</b>. The tradeoff is intense and per pound, measured against your base weight: every pound over base is <b>+0.35 strength</b> (Punch Power, Kick Power, Top Control, Clinch Control, Clinch Striking) and <b>−0.30 cardio</b> (Endurance, Energy Efficiency, Footwork, Recovery) in every fight; every pound under flips it. Caps: strength ±7, cardio ±6 — about 20 lb is the whole swing, derived from where your weight IS so yo-yo farming gains nothing. Division ceilings: <b>Men Flyweight 140 · Lightweight 170 · Heavyweight 285; Women 130 · 160 · 250</b>. Fight over your ceiling and it is a missed weight — half show money to your opponent, half win bonus lost. Walking weight can cross into the next class to qualify for a move, but <b>divisions change once per season, after the season wraps</b>: queue it on your dashboard any time during the season, it lands after the Week 6 Wednesday Grind only if your weight is inside the target class then, and expires if you did not make the weight. No catchweight, ever — change between seasons or stay.</p><p><b>Energy</b> is the only limiter: training costs energy, it comes back <b>+5% per hour</b> (gym Recovery Suite +2%/hr per level). No recovery block, no instant refill, no injuries, no suspensions — fatigue only.</p>
   <p><b>Regional circuit:</b> 1 walk-on bout per day, resets 5:00 PM CT, against subpar journeymen. Newcomers complete <b>3 Regional bouts and 1 Regional win</b>, then apply to turn Pro. Camp focus (Striking/Grappling/Conditioning/Media) boosts matching work each week; Media pays +25 Fans and +1 Rep.</p>`)}
   ${ch('fight','3 · Fight Night',`<p><b>League schedule: 4 seasons × 6 weeks = 24 fight weeks, 48 cards</b> inside the 6-month career. Christmas Card (Fri Dec 25, 2026) was <b>Week 0</b>; <b>Season 1 Week 1 is Sat Dec 26, 2026</b> — accounts and founding credit carry in, career clock starts there. Each season is a career phase (Climb, Peak, Craft, Farewell): Weeks 1–4 regular, Week 5 contender/callout, Week 6 title week. Full table: <a href="/schedule">/schedule</a>.</p><p><b>Wednesday + Saturday, every week.</b> <b>Regional undercard on every card</b> (Regional record, no purse), <b>Pro fights are the meat</b>. <b>Records are split everywhere on the cards:</b> every bout shows both corners' <b>Pro</b> and <b>Regional</b> records separate — never a mixed total. The <b>Pro record only counts Pro fights</b> (Christmas Card, Wed/Sat Pro meat, lonely-Pro bouts for the Pro); the <b>Regional record counts Regional fights only</b> (daily walk-on bouts, Regional undercard, lonely-Pro bouts for the Regional) — and the <b>walk-on gatekeepers carry a tracked Regional W-L-D</b> of their own, updated every time they fight. ⚙️ <b>Wednesday Grind:</b> Draftee vs Draftee focus, $5,000 show / $5,000 win, half bonuses, <b>burns one contract fight</b>. 🔥 <b>Saturday Beef:</b> Owner vs Owner focus, $10,000 / $10,000, full bonuses, owners have no contract to burn. Independent Pros fill the meat when a group is short. Fight week runs Saturday → Wednesday → Saturday. Cards run <b>fight by fight</b>, never all at once: approaches lock 6:00 PM CT, first bell 8:00 PM CT both nights, <b>one official card bout per fighter per week</b>. Admin <b>submits the card — that is the final approve</b> — then it auto-runs on schedule, 2 minutes between fights, result announced only after each fight wraps. <b>Book the card first, then the presser:</b> callouts target the <b>next unbooked Wed/Sat card</b> and can never jump a card that is already booked. Accepted pairs seed first when that card is built and burn a contract fight like any official Pro card bout. <b>Matchups TBD. Rematches are high-stakes only: 50+ Rep total (25+ each) or no repeat.</b> <b>No catchweight bouts — every fight is same gender, same division.</b> When a division's Pro pool is odd, or a Pro is the only Pro in their gender/division, the <b>lowest-ranked Pro left without a Pro opponent still competes vs a same-division Regional</b>: stated purse awards paid (Wed $5,000/$5,000, Sat $10,000/$10,000, bonuses included), Elo/rank build like any Pro bout, Pro record for the Pro and Amateur record for the Regional, who stays Regional. No same-division Regional available means no bout — never a cross-division fill-in. <b>Catch-up bout:</b> a signed Pro left off a card can be added vs a same-division Regional walk-on — stated purse, one contract fight burns. <b>🎄 Christmas Card exception (Fri Dec 25, 2026): expedited to 12:30 PM EST / 11:30 AM CT first bell, approaches lock 11:15 AM CT.</b></p>
   <p><b>Fight engine:</b> dynamic exchange-by-exchange — distance, pocket, clinch, takedown chains, top control, guard submissions, scrambles, corner adjustments. Clock counts down 5:00 to 0:00. Finishes by KO, TKO, submission or doctor stoppage. Miss weight and you still fight: half your show money goes to your opponent and you lose half your win bonus.</p>
   <p><b>Judging — Unified Rules, 10-Point Must, three independent judges.</b> Every completed round is <b>10-9, 10-8 or 10-7 only</b>. No 10-10, ever; each judge names a winner. Plan A effective striking/grappling decides first; Plan B aggressiveness only if A is even; Plan C area control only if both are even. <b>Control time is locked into Plan A:</b> active control — top or clinch time spent landing damage, advancing position (mount/back weighs heaviest) or threatening submissions — scores real points, about 0.8 per minute. Passive holding (riding top, pinning without offense) scores almost nothing, about 0.15 per minute, so laying on somebody cannot steal a round. A takedown scores, sustained active control scores more, and an immediate escape claws back some of it — never all. Replays split control time into active vs passive so you can see exactly what the judges rewarded. A knockdown is damage, not an automatic 10-8 — it usually wins a close round 10-9 and can lose to heavier sustained offense. 10-8 needs impact + dominance + duration together; 10-7 is overwhelming and extremely rare. Point deductions are documented and applied after the round score. Decisions: Unanimous, Split or Majority, always matching the three scorecards in the replay. Replays are a broadcast: walkouts, tale of the tape, round clock counting down, health/stamina bars, knockdown lights, live strike/takedown/submission/control counters, momentum and crowd meters, corner breaks, commentary exchange by exchange, slow-mo finish replay, and scorecards sealed until the final bell — no spoilers. Bet FXP on the Card tab: swipe fights, stake 1/2/5/10 from your balance, win 2x, lose the stake to the League, draw/cancel refunds. Crowd reactions and viewers earn both fighters PPV FXP.</p>
   <p><b>🗄️ Archive:</b> past cards and every result live in their own section at <a href="/archive">/archive</a> — Past Cards (Christmas Week 0, finished Wednesday/Saturday cards) and All Results with Pro/Amateur/Christmas/Saturday/Wednesday/Regional filters and replays. The Card tab is the <b>next card only</b>; finished cards snapshot into the Archive on completion and before any rebuild, so history is never overwritten. The Hub is grouped (Fight · Gyms &amp; Market · Play &amp; Earn · Learn) so phone and desktop nav stay clean.</p>
   <p><b>Rankings protected slightly — title matches stay major.</b> Elo moves by opponent strength: beat somebody ranked above you and it jumps big (<b>up to +34</b>, finish +2 more inside that cap); farm somebody far below and it barely moves (<b>+10 floor</b>), so nobody climbs picking on the bottom; lose to somebody above you and the drop is small (<b>−8 floor</b>); lose to somebody below you and it costs (<b>to −26</b>). Equal Elo is about <b>+24 / −18</b>; a draw nudges toward the underdog. <b>Top 4 in each division is the title path:</b> Weeks 1–4 regular, <b>Week 5 contender/callout</b> (title-path callouts run through the top 4 above you), <b>Week 6 title card</b> — #1 vs the top contender, Rep breaking only near ties (within 25 Elo). Admin can hand-set any Wed/Sat card bout by bout in the Control Room manual editor; Submit remains the final approve. Projected Week 6 title matches show live on <a href="/titles">Titles</a> and <a href="/rankings">Rankings</a>.</p>
   <p><b>Bonuses:</b> Fight of the Night $5,000 each, KO/Sub of the Night $5,000 + $2,500 finish money, win streak $1,000 per prior win (cap $5,000), Main Event +$5,000 each, Co-Main +$2,500 each. Viewers pay both fighters FXP win or lose: 1 under 25 effective views, 5 at 25+, 10 at 100+ (unique viewers + combined Fans draw). <b>Every surface counts</b> — Card tab, Bracket page and fight Replays — deduped per viewer, so refreshing never inflates a tier and replay watchers are never skipped; replay views after a card settles top that bout up. <b>Every card is its own individual card</b> — Christmas, Wednesday Grind, Saturday Beef and legacy smoke each start at zero: <b>hype meter, live viewers, replay viewers, predictions/bets and crowd reactions all reset per card</b>, paid as each fight wraps from THAT card's unique viewers, topped up to the final tier when the card completes, audited in a payout ledger so nobody is ever double-paid, then the whole bucket archives and resets — watching an old replay never inflates the next card, and a rematch starts with zero bets. Christmas replay/bracket viewers from before tracking existed were credited from the reactions and predictions they left on file, plus every tracked bracket/replay viewer since.</p><p><b>🎬 Action V8 is the official viewing experience</b> for every replay and card: walkouts under gym + sponsor banners, tale of the tape, faceoff, premium pixel fighters (Slim / Athletic / Chunky), archetype move loadouts, crowd factor, result ceremony and octagon interview. The text broadcast with scorecards stays one tap away on every replay. Future visual builds preview privately in the Control Room and only go official when Jay approves them. <b>🎤 Promo staking:</b> before approaches lock, set your Rep stake (0/1/2/3/5, default 2) and your post-fight callout on your dashboard. Win and you take the mic and gain your stake in Rep; lose and there is no promo and you drop your stake; draw and nobody moves. Real Rep, every official card bout.</p>`)}
   ${ch('moves','3.5 · Archetype Move Dictionary',`<p><b>Every style fights like itself.</b> The fight engine calls real sequences exchange by exchange, and the sequence depends on the archetype throwing it — a Muay Thai fighter lives in the plum clinch, a BJJ fighter hunts triangles and omoplatas, a Sambo fighter attacks the legs, a Counter Fighting fighter waits and makes you pay for reaching. Same mechanics for everybody; the vocabulary is yours. Pick a style whose dictionary you want to hear called.</p>
   ${Object.entries(ARCHETYPE_MOVES).map(([style,m])=>`<p><b>${esc(style)} — ${esc(m.identity)}.</b> Hands: ${esc(m.strike.slice(0,2).join('; '))}. Kicks: ${esc(m.kick.slice(0,2).join('; '))}. Clinch: ${esc(m.clinch.slice(0,2).join('; '))}. Takedowns: ${esc(m.takedown.concat(m.clinchTd).slice(0,2).join('; '))}. Submissions: ${esc(m.sub.concat(m.subBottom).slice(0,2).join('; '))}.</p>`).join('')}
   <p><b>🎬 The 25-move archetype loadouts.</b> Every fighter shares the Universal Core, then signature moves unlock by style category. The Action replay triggers the exact animation when play-by-play calls the move — same pixel fighter, same saved look and gear slots, every time.</p>
   ${Object.entries(LOADOUT_CATEGORIES).map(([cat,c])=>`<p><b>${esc(c.label)}:</b> ${c.moves.map(n=>{const m=MOVE_LOADOUT_25.find(x=>x.n===n);return n+'. '+esc(m.name);}).join(' · ')}.</p>`).join('')}
   <p><b>Style mapping:</b> Striking = Boxer · Kickboxing = Kickboxer + Karate · Muay Thai = Kickboxer · Clinch = Kickboxer + Boxer · Wrestling / BJJ = Wrestler · Sambo/Grappling = Wrestler + Karate · Counter Fighting = Boxer + Karate · Hybrid/Counter = Hybrid mix across every category.</p>
   <p><b>Striking words.</b> A <b>feint</b> sells a fake to draw a reaction. The <b>teep</b> is a front push kick that manages distance; <b>inside leg kicks</b> chop the inner thigh, <b>calf kicks</b> attack the base, a <b>switch kick</b> swaps stance to fire the rear leg faster, and a <b>question-mark kick</b> fakes low and comes over the guard. <b>Elbows</b> cut at close range, the <b>plum (Thai) clinch</b> pulls the head down into <b>knees</b>, a <b>flying knee</b> and <b>superman punch</b> sell out for one big shot, and spinning shots — <b>backfist, back elbow, back kick, heel/wheel kick</b> — are high-risk punctuation. <b>Dirty boxing</b> is punching inside the clinch; a <b>foot stomp</b> grinds in the tie-up. <b>Cutting off the cage</b> means herding somebody to the fence instead of chasing them; <b>octagon control</b> is owning where the fight happens.</p>
   <p><b>Grappling words.</b> <b>Single leg</b> and <b>double leg</b> takedowns attack one leg or both; <b>trips</b> (inside, outside, body-lock) and the <b>ankle pick</b> finish from the clinch or the jab, a <b>suplex</b> lifts and returns, and a <b>mat return</b> puts a standing fighter back down. The <b>sprawl</b> is the hips-back answer to a shot. On the mat: <b>guard</b> (closed, open, half, butterfly, inverted) is the bottom fighter's legs as a weapon, <b>guard passing</b> beats those legs to <b>side control</b>, <b>full mount</b> or <b>back mount</b> with hooks or a <b>body triangle</b>; a <b>crucifix</b> traps both arms for strikes, a <b>leg lace</b> ties the legs together, and <b>ground and pound</b> is striking from top control. A <b>sweep</b> (scissor, butterfly) reverses bottom to top, a <b>scramble</b> is the wild in-between, and <b>ground control</b> only scores in UVC when it is active — damage, advancement, submission danger.</p>
   <p><b>Submission words.</b> Chokes: <b>rear naked choke</b> from the back, <b>guillotine</b> and its front-headlock family (<b>anaconda, D’Arce, Japanese/Peruvian necktie, bulldog</b>), <b>arm triangle</b> and <b>north-south</b> from top, <b>triangle</b> and the rare <b>gogoplata</b> from guard, <b>Ezekiel</b> and <b>baseball choke</b> grips from mount/side, and the <b>von Flue</b> counter when somebody clings to a failed guillotine. Joints: <b>armbar</b> on the elbow, <b>kimura</b> and <b>Americana/keylock</b> on the shoulder, <b>omoplata</b> with the legs, and the leg-lock shelf — <b>heel hook, kneebar (rolling, too), toe hold</b> — mostly Sambo country. <b>Submission defense</b> is hand-fighting, posture and patience; <b>tap out</b> ends it the second you say so.</p>
   <p><b>Archetype words.</b> Styles map to the classic types above: knockout artist, point fighter, pressure fighter, brawler, grappler, submission specialist, counter striker, well-rounded. <b>Gatekeeper</b> and <b>journeyman</b> are career roles, not styles — our Regional walk-on gatekeepers test every newcomer, and a <b>veteran</b> is a legacy-track career, not a build. <b>Fight IQ</b> is choosing the right lane at the right time; a <b>banger</b> or a <b>war</b> is the card spot everybody remembers; getting <b>smothered</b> is top pressure with no air; <b>gassed</b> is the cardio bill coming due — conditioning is a weapon, train it.</p>
   <p><b>Fight-night words.</b> <b>Walkout music/gear</b>, the <b>cage announcer</b>, <b>weigh-in</b> (miss and it costs show money — see Daily Grind), the <b>fight card</b> and its <b>main card / main event</b>, <b>matchmaker</b> booking, <b>open workouts</b>, <b>press conference</b> trash talk and <b>call outs</b>, the <b>cutman</b> working between rounds, <b>post-fight interview</b> promo stakes, and <b>Fight Night bonuses</b> for the standout performances. Our pay-per-view is viewer FXP: the crowd watching pays both fighters.</p>
   <p><b>Rules words, UVC edition.</b> Unified Rules judging (Plan A/B/C, 10-9/10-8/10-7, never 10-10) is in Fight Night. <b>Rankings</b> are Elo; a <b>title contender</b> earns it through the top-4 path and a Week 5 <b>title eliminator</b> feel; a <b>title defense</b> only exists once a belt is won in Week 6 — interim belts and champion clauses are not UVC systems, belts stay vacant until somebody takes one. A <b>doctor stoppage</b> is a TKO, a <b>decision</b> is the judges, a <b>no contest</b> is not in our engine — fouls warn, then deduct. <b>Fish hooks</b> and eye pokes are fouls, never moves. <b>Free agents</b> sign where they fit; contracts run 3 fights. Divisions are UVC's own: <b>Flyweight, Lightweight, Heavyweight — men and women</b>, ceilings in Daily Grind, and <b>no catchweight, ever</b>: same gender, same division, or the division change waits for the season wrap. Nobody wears a gi in the cage; fight camp is your training week, and pound-for-pound talk is for the Discord.</p>`)}
   ${ch('callouts','4 · Callouts & Rep',`<p><b>Skill is OVR + Elo. Fighter Rep is star power. Gym Rep is brand trust. Fans are audience money.</b> Rankings are Elo only — Rep never jumps you up the list. Rep sells the fight: card placement, main-event eligibility, title-shot tiebreaks, purse bonus, poster price, sponsor score.</p>
   <p><b>Presser callouts only:</b> book the card first, then talk. Callouts target the <b>next card</b> and can never jump a card that is already booked — booked this week is no excuse to duck, because the fight books next week. 1 open callout per fighter, <b>same gender, same division, same level only — no catchweight, and a Pro can never call out a Regional fighter at the presser</b> (Regional vs Regional and Pro vs Pro only), ranking within 5 spots or Rep close, a real reason required (ranking, rematch, gym rivalry, title path, personal), and <b>minimum 1 Rep staked in escrow</b> to post. <b>Rematches are high-stakes only:</b> a pairing that already fought (or is already booked) repeats ONLY with <b>50+ Rep total on the line — 25+ escrowed by each fighter</b> (tier stake cap waived for the rematch, both must actually have the Rep). Under 50 total, builder, manual editor and callouts all refuse the repeat. No Rep for posting or accepting — farming is dead. Accepting matches the stake and queues the pair for that next card, seeded first when it is built; <b>winner takes both stakes</b>, draw refunds both. Declining a fair callout costs 1 Rep. Unanswered callouts expire in 48 hours with escrow refunded. <b>Callouts reset when a fight card ends</b> — same as hype, viewers and bets, every card its own card: open callouts expire (escrow back), accepted-but-unbooked pairs expire (both escrows back), no penalty and no cooldown, and the presser reopens fresh targeting the next card. An accepted pair already booked onto a future card stands and settles when that fight runs. Cooldown: 48 hours same pair after a decline or a 48-hour expiry — a post-fight rematch callout at the presser is always on. Legacy Wednesday smoke already booked stands. Press-conference trash talk is separate: stake Rep once a day, double or gone.</p>
   <p><b>Rep tiers:</b> Prospect 0 · Local Name 5 · Rising Star 10 (+5% purse) · Contender 20 (+10%, main-event eligible) · Star 35 (+15%, title-shot eligible) · Headliner 50 (+20%) · Icon 75 (+25%) · Legend 100 (+30%). Earn: paid win +3 (+1 finish), paid loss +1, main-event/title loss −1, duck −1, stakes you take, media +1. Current Rep is heat: 14 quiet days free, then −1/week. <b>Legacy Rep is permanent</b> — Hall of Fame track. Fans churn 2%/week when quiet, down to a loyal core of half your peak.</p>`)}
   ${ch('gyms','5 · Gyms',`<p><b>Own a gym:</b> win a gifted-gym match, or bank <b>$75,000 earned</b> ($50,000 founding stake into treasury + $25,000 league fee) and apply. Winners submit Name, Logo and Color and <b>elect their own specialty</b> — Striking, Grappling, Clinch, Defense &amp; Movement, Conditioning, Counter Fighting or Submission. Keys hand over instantly with $50,000 treasury. Specialty can change later.</p>
   <p><b>🎉 Signing is a ceremony:</b> signing a professional contract and receiving gym keys each get a full-screen celebration, League Wire + Discord congratulations, a permanent legacy achievement (first pro contract +25 Legacy pts, gym keys +50) with a Rep/Fans bonus, a dashboard badge, and a career milestone timeline entry. Legacy achievements survive retirement and count toward the Hall of Fame.</p>
   <p><b>Discord roles re-verify every 5 minutes</b> against the fighter log (light cached check — unchanged state costs almost nothing, manual role drift gets corrected). Retired fighters wear <b>Retired / Legacy</b> (plus Founding Class, and Gym Owner + gym role if they still own their gym); Pro/Regional/division/phase and signed-gym roles come off. Remake a next-generation fighter and the new fighter's roles take over the same Discord.</p>
   <p><b>Discord gym role + logos:</b> on gym approval / keys handover, every gym gets its own Discord role created — <b>logo + gym name</b>, in the gym color (existing gyms were backdated). The owner and signed fighter wear it, and the sync refreshes on every new approval, signing or transfer. Owners upload their real logo image in the private <b>#league-reps</b> Discord channel (gym Owners, Referees + Founder only — the league-reps communication channel; square PNG, transparent if you have it): the bot syncs it to the gym role icon (where Discord allows role icons), a custom gym emoji, the site, and the <b>logo icon next to the owner and signed fighter's Discord nickname</b> (VGSL-style, refreshed on the 5-minute re-verify). Re-upload anytime to replace it. Leave or transfer and the gym role + nickname logo come off. Jay is an independent Pro with no gym role until he owns or signs.</p>
   <p><b>Contracts:</b> signed Pros are tied for <b>3 fights</b>, gym takes <b>10% of purse</b> to treasury (contract cut can override in free agency), then re-sign or hit the market. Christmas losers go through a <b>12-hour silent auction</b> (paused Christmas morning while winners claimed gyms, then <b>reset and resumed 12:30 PM CT / 1:30 PM ET Fri Dec 25</b> — all previous bids wiped, sealed escrow refunded, fresh 12 hours to 12:30 AM CT Dec 26): <b>official owners first</b> — a winner must claim their keys (Name, Logo, Color + elect Specialty) before bidding, pending winners cannot bid. <b>First official gym to bid the $5,000 maximum instantly claims that fighter</b> off the board, signed on the spot, no bid war. <b>One fighter at a time:</b> each owner holds only one active bid, locked to that fighter until beaten, max-claimed, or the window closes. Lower bid amounts ($500 minimum, $500 steps, escrow from gym treasury) stay sealed, but <b>a beaten bid refunds its escrow to the gym treasury immediately</b> and that owner can bid again; only the current leader per fighter is held, and leaders settle at close. One fighter per gym, owners never in the pool, winning bid is the signing bonus. <b>Max 2 fighters per gym</b> — owner plus one signed fighter; a full gym cannot bid, offer, draft or sign. <b>No abolishing a gym, no walking out of a contract, no member transfers:</b> contracts run 3 fights, then re-sign or market; the only exception is a founder-approved admin trade. Retire and remake and your next-generation fighter starts <b>Regional</b> at The Local Gym, journey and all — retirement never shortcuts a contract. <b>Reset resume:</b> if bidding pauses while winners claim/customize their gyms (dashboard: Step 1 Name, Step 2 Logo, Step 3 Color, Step 4 Specialty), resume wipes every previous bid, refunds all sealed escrow, and runs a fresh 12 hours from resume.</p>
   <p><b>Upgrades:</b> four tracks, levels 0–3, costing $5,000 / $12,500 / $25,000 — Training Equipment (cheaper energy, specialty gains), Recovery Suite (+2% energy/hr per level), Film Room (scouting depth), Branding &amp; Fan Zone (sponsor score, merch Fans). Weekly upkeep $500 base + $250 per upgrade level + $100 per roster spot over 2; miss it and boosts suspend until paid.</p>
   <p><b>Gym Rep (0.5–5 stars)</b> is earned from wins, roster Rep/Fans, facilities, treasury, sponsor and retention; arrears, departures and 3+ winless weeks cool it. Brand pays: sponsor score, up to 20% equipment discount, +1 scouting film level at 4+ stars, bigger signing caps, free-agent pull. <b>🥊 Gym sparring:</b> signed Pros and Owners turn daily practice into sparring with their own members (3 sessions/day, 8 energy, small banked gains both sides, gym-only watchable replays, no record — see Daily Grind). Recent sessions live on your dashboard and the Gyms page; nobody outside the gym can open them. <b>Weakness scouting is gym-only</b> — owners and signed members peek, the public never sees it.</p>`)}
   ${ch('standings','5.5 · Gym Wars Final Four',`<p><b>🏆 Gym Wars Final Four.</b> The <b>top 4 gyms</b> on <a href="/standings">/standings</a> enter. Semifinals one Saturday (#1 vs #4, #2 vs #3), bronze and final the next Saturday.</p>
   <p><b>Owner + 1 signed fighter — both fight</b>: signed vs signed, then owner vs owner, fight by fight. Win both and you advance; split 1-1 and <b>combined scorecards</b> decide (a finish counts +5), then star power, then higher seed. Rep, Fans and Gym Rep stars <b>never buy a Gym Wars spot</b>.</p>
   <p><b>Prize money: $250,000 to the Championship Gym, $100,000 runner-up, $50,000 third place.</b> Split <b>60/20/20</b> — 60% to the gym treasury ($150,000 / $60,000 / $30,000 for upgrades, upkeep and recruiting), 20% to the owner and 20% to the signed fighter ($50,000 / $20,000 / $10,000 each). No extra gym cut on prize money, and playoff bouts also pay the standard $10,000 show / $10,000 win. The Championship Gym locks Legacy achievements and a permanent milestone.</p>`)}
   ${ch('economy','6 · Economy',`<p>A moving economy inside a fighting world. Money in: purse, gate, sponsors, merch. Money out: facilities, upkeep, founding, branding. No printing.</p>
   <p><b>Purse:</b> standard Pro card $10,000 show / $10,000 win plus bonuses and your Rep tier bonus (up to +30%). Signed fighters keep 90%, gym treasury takes 10%. <b>Gate:</b> card views × $100 plus fan draw, split to Pro gyms by fans share. <b>Merch:</b> poster price $500–$1,800 by Rep tier, split 50% fighter / 25% gym / 25% league. <b>Sponsor Wars:</b> six founding sponsors, <b>one sponsor per club</b> — nobody picks by hand. When partnerships open, a <b>5-minute live market</b> runs at /sponsors: every sponsor carries a probability line per club (tendency, Fans, Rep, stars drive it), the lines sharpen as the clock dies, and at zero the partnerships <b>secure</b> one-to-one for 3-fight terms, $2,500 treasury per card, camp boost for signed fighters. Term ends, market reopens.</p>
   <p>The loop: <b>win → Elo + Rep heat + Fans → bigger card spot, purse, merch and sponsor value → gym treasury → upgrades → better training and scouting → win again.</b></p>`)}
   ${ch('showdown','7 · Showdown & FXP',`<p><b>Showdown is Discord-only.</b> Draft. Bet. Compete. Earn FXP. Daily drafts 11:30 AM and 6:00 PM CT: community drafts 3 active fighters, counter-picks answer, 3 fights of 3 rounds, 10 attribute dice turns per fighter per round. Bet the card winner (win 2 of 3) at 2x, fold between fights for half back. Draft votes get 90 seconds a pick (clear leader closes early at 45s; board is top 9 by OVR, tap the 1️⃣-9️⃣ number reaction on the pick post or use !sd draft &lt;n&gt;, one vote per member, tally at lock), betting 1 minute. Active fighters only, no CPU journeymen. Weekly FXP pays Mondays 5:00 AM CT to positive records. Bot commands: <b>!uvc card</b> for the upcoming card, <b>!website</b> for the game link, <b>!sd help</b> for Showdown.</p>
   <p><b>FXP is Fighter Exposure</b> — earned in Showdown, fights, practice, PPV viewers and events. The <b>FXP Shop is locked until you own or sign with a gym</b>; FXP banks meanwhile. Prices: Training Credit 6 (+1 credit = one EXTRA session past your free 3 if energy allows; free +1/6h), Training Boost 8 (+1 extra gain on your next session), Deep Scout Report 8 (+1 Film Room level on one target), Merch Drop 10, Gym Upgrade Fund 10 ($1,000 to treasury), Sponsor Spotlight 12 (+25 sponsor score, +15 Fans).</p>`)}
   ${ch('career','8 · Career & Legacy',`<p>Full career is <b>6 months real life</b> across four phases, one per 6-week season: The Climb (cap style max −24, gains 75%), The Peak (−12, gains 100% — prime), The Craft (−5, technique 80% / Conditioning 45%), The Farewell (full cap, 55% / 30%). Caps and rates pace progression so the ceiling only opens in the final season. Retire early or forced — legacy is preserved, and you immediately create a next-generation fighter on the same Discord. Gym ownership survives retirement unless you hand it to a successor coach. Six division belts, all vacant until a title fight is won (nobody is champion off a ranking), Pro and Regional records kept separate (Regional = Regional fights only, Christmas Card counts Pro; cards show both lines split, both corners; walk-on gatekeepers carry a tracked Regional record), separate Pro / Amateur / All filtered rankings, Fight/KO/Sub of the Night voting, Hall of Fame on Legacy Rep. The league runs <b>4 seasons × 6 weeks</b> (24 fight weeks, 48 Wed/Sat cards): Weeks 1–4 regular, Week 5 contender/callout, Week 6 title week, then the next season. Christmas was Week 0; Season 1 Week 1 is Sat Dec 26, 2026. See <a href="/schedule">/schedule</a>.</p>`)}
   ${ch('rules','9 · Rules & Mods',`<p><b>Referees</b> keep order: <b>!mod warn / timeout / kick / ban / slowmode / lock / purge</b> in Discord. Rank ladder Referee &lt; Commissioner &lt; Admin/Founder; nobody mods themselves or higher rank. Every action is logged and the target is DM'd the reason.</p>
   <p><b>Slurs and hate terms are unpostable</b> — auto-deleted for everyone, mods included, never quoted back, with escalating timeouts. Ordinary profanity is fine; we are a fight league, not a library. No promoting other leagues in UVC, no poaching, no bought wins — money never buys attributes, wins, draft points or matchups. Admin/Founder runs cards, drafts and the Control Room; decisions he has not handed over stay his.</p>
   <p class="muted">Still stuck? <a href="/faq">FAQ</a> for quick answers, <a href="/hub">UVC Hub</a> for every page, #support in Discord for a human. Manual updated ${MANUAL_UPDATED} · ${SITE_VERSION}.</p>`)}
   `));}
  if(p==='/faq'){
   const sum=christmasCardSummary();
   return send(res,200,layout('FAQ',user,`<h1 class="page-title">❓ UVC FAQ</h1>
   <p class="lead">Quick answers. Full rules: <a href="/manual">📖 Manual</a>.</p>
   <section class="grid">
   <div class="card gold"><h3>▶️ What do I do first?</h3><p>Open <a href="/">Home</a>. Your <b>Next Move</b> is first. Train, talk, fight.</p></div>
   <div class="card"><h3>🗓️ When are cards?</h3><p><b>Wednesday Grind + Saturday Beef.</b> Approaches lock <b>6:00 PM CT</b>. First bell <b>8:00 PM CT</b>. Countdowns read hours:minutes:seconds. Future matchups: <b>Matchups TBD.</b></p></div>
   <div class="card"><h3>🔴 How do I watch without spoilers?</h3><p>Every fight on <a href="/card">Card</a> has <b>▶ Watch from Beginning</b> and <b>🔴 Watch Live</b>. Watch Live syncs you to the bell — late joiners land at the live exchange. League Wire and Discord never post the winner, method or scorecards; results stay hidden until you watch or tap Reveal.</p></div>
   <div class="card"><h3>🎲 How do card bets work?</h3><p>Swipe fights on <a href="/card">Card</a>. Stake <b>1 / 2 / 5 / 10 FXP</b> from your balance. Win <b>2x</b>. Lose it to the League. Draw or cancel refunds. No balance, no bet.</p></div>
   <div class="card"><h3>🔁 Can we rematch?</h3><p>Only high-stakes: <b>50+ Rep total</b> on the line, 25+ escrowed each. Under that, no repeat pairing.</p></div>
   <div class="card"><h3>🎬 How do I watch?</h3><p>Replays open in <b>Action V8</b>. Text broadcast is one tap away.</p></div>
   <div class="card"><h3>🥋 I am new. How do I become Pro?</h3>
   <p>Regional goes back to newcomers. Complete your Regional journey first: <b>${REGIONAL_JOURNEY_BOUTS} Regional walk-on bouts</b> and <b>${REGIONAL_JOURNEY_WINS} Regional win</b> (one Regional bout per day, resets 5:00 PM CT). Then apply to become Pro from your dashboard. Founder review approves the application, and you enter Pro as a free agent.</p></div>
   <div class="card"><h3>💰 How does Pro purse work?</h3>
   <p>Pros earn <b>show money and win money</b> based on the purse for the upcoming card (Saturday Beef standard: ${money(10000)} show / ${money(10000)} win, bonuses extra). Once signed to a gym, <b>${PRO_GYM_CUT}% of every purse goes to that gym's treasury</b> and the other 90% goes in your fighter's pocket. Bank your purse toward the ${money(75000)} gym-ownership gate.</p></div>
   <div class="card"><h3>🏟️ What does the gym treasury do?</h3>
   <p>Treasury upgrades equipment and facilities, builds gym reputation and star rating, and funds camp/sponsor support. A stronger gym trains and recruits better. Gym reputation is earned, never bought.</p></div>
   <div class="card gold"><h3>🏆 What is Gym Wars?</h3><p><b>Gym Wars Final Four.</b> Top 4 gyms on <a href="/standings">standings</a> enter. Owner + signed both fight. Semis #1 vs #4, #2 vs #3, then bronze + final. <b>$250,000</b> Championship Gym, $100,000 runner-up, $50,000 third. Split 60/20/20.</p></div>
   <div class="card"><h3>✍️ How long am I tied to a gym?</h3>
   <p><b>${PRO_CONTRACT_FIGHTS} fights.</b> Sign with a gym and you are theirs for ${PRO_CONTRACT_FIGHTS} official Pro card fights — Wednesday Grind or Saturday Beef both burn one; Regional undercard and legacy smoke never do. After fight ${PRO_CONTRACT_FIGHTS}, re-sign with that gym, sign somewhere else, or head back into the independent free-agent market. Gym owners are not tied down by a fighter contract — it is their gym.</p></div>
   <div class="card"><h3>🏆 How do I own a gym?</h3>
   <p>Win a gifted-gym match, earn it in the invitational, or bank <b>${money(75000)}</b> in earned purse money (${money(50000)} founding stake into treasury + ${money(25000)} league founding fee) and apply.</p>
   <p>Win keys, brand it yours, elect your specialty. $50,000 treasury.</p></div>
   <div class="card"><h3>⚔️ When do Sponsor Wars start?</h3>
   <p><b>One sponsor per club.</b> When partnerships are open, Sponsor Wars runs a <b>5-minute live market</b> at <a href="/sponsors">/sponsors</a> — probability lines per club, stock-chart style, driven by tendency, Fans, Rep and star rating. Watch them move; when the clock hits zero the partnerships <b>secure</b> one-to-one. 3-fight terms, $2,500 treasury camp support per card, camp boost for signed fighters. Nobody assigns a sponsor by hand.</p></div>
   <div class="card"><h3>⭐ Rep &amp; Fans</h3><p>Rep is star power. Fans are audience money. Rankings are Elo. Rep sells the fight, it does not jump the list.</p></div>
   <div class="card"><h3>🏋️ Training right now?</h3><p><b>2.5x for everyone through January 1, 2027.</b> First 3 sessions free daily. Extra sessions use Training Credits if energy allows.</p></div>
   <div class="card"><h3>🎨 Where is my look?</h3><p>Fighter tab, Studio dropdown. Plain color names, swatches, hair, tattoos, kit schemes, gloves. No hex codes.</p></div>
   <div class="card"><h3>🏅 Awards / wheel?</h3><p>Off for now. Earned balances and history stay.</p></div>
   <div class="card"><h3>🏗️ Gym upgrades and upkeep?</h3>
   <p>Gym owners spend treasury on four facility tracks, levels 0–3: Training Equipment, Recovery Suite, Film Room/Scouting Lab and Branding &amp; Fan Zone. Costs ${money(GYM_UPGRADE_COSTS[0])} / ${money(GYM_UPGRADE_COSTS[1])} / ${money(GYM_UPGRADE_COSTS[2])}. Weekly upkeep is $500 base + $250 per upgrade level + $100 per roster spot over 2, assessed on week rollover. Miss upkeep and facility boosts suspend until arrears are paid. Buy and pay from your dashboard.</p></div>
   <div class="card"><h3>🎲 What is FXP and what does it buy?</h3>
   <p>FXP is <b>Fighter Exposure</b>, earned in Showdown, fights, practice, PPV viewers and events. Spend it in the <a href="/dashboard#fxp-shop">dashboard FXP Shop</a> — the whole shop is 🔒 Lock until Own/Signed (own a gym or sign with one; FXP banks meanwhile): Training Credit ${6} FXP (+1 credit = one EXTRA attribute-boosting session past your free 3 daily sessions, if energy allows; free +1 every 6h), Training Boost ${8} FXP (+1 extra gain on your next session), Deep Scout Report ${8} FXP (+1 Film Room level on one target), Merch Drop ${10} FXP (+1 sale, +25 Fans), Gym Upgrade Fund ${10} FXP ($1,000 to your gym treasury for facility upgrades), Sponsor Spotlight ${12} FXP (+25 Sponsor Wars score banked for your gym, +15 Fans). It rolls out with gym upgrades — exposure funds the building.</p></div>
   <div class="card"><h3>🔍 Who can see a fighter's weakness?</h3>
   <p><b>Only gyms.</b> Gym owners and signed gym members peek weakness on fighter profiles and the <a href="/gyms#scouting">Gym Scouting board</a>. Public profiles hide weakness, camp and gameplan tendency. Film Room upgrades deepen the peek: lowest attribute, then lowest three plus tendencies, then full group averages with a suggested gameplan.</p></div>
   <div class="card"><h3>🧑‍⚖️ How is a fight judged?</h3>
   <p>Unified Rules, 10-Point Must, <b>three independent judges</b>. Every completed round is scored <b>10-9, 10-8 or 10-7 only</b> — no 10-10, no even rounds; each judge must name a round winner. Priority order is strict: <b>Plan A</b> effective striking/grappling (impact, damage, dominance, duration) first, <b>Plan B</b> effective aggressiveness only if Plan A is even, <b>Plan C</b> fighting-area control only if both are even. A knockdown is damage inside Plan A — it usually wins a close round 10-9, is never an automatic 10-8, and can lose to heavier sustained offense. A 10-8 needs substantial impact plus dominance and duration; a 10-7 is overwhelming and extremely rare. Referee point deductions (repeated fouls) are documented and applied after the round score on every card. Decisions are announced as <b>Unanimous, Split or Majority</b> and always match the three official scorecards in the replay.</p></div>
   <div class="card"><h3>⚡ How does energy work?</h3>
   <p>Energy regenerates passively at <b>+5% every hour</b> (gym Recovery Suite adds +2%/hr per level for owner/members), capped at 100%. Your dashboard shows your rate and exactly when the next chunk lands. There is <b>no recovery block and no instant refill</b> — hourly regen is the only way back, so spend energy like it matters. No injuries, no suspensions: fatigue only.</p></div>
   </section>`));
  }
  if(p==='/standings'){return send(res,200,layout('Gym Standings',user,standingsPageHtml(user)));}
  if(p==='/gyms'){
   db.gyms.forEach(g=>{ensureGymUpgrades(g);assessGymUpkeep(g,'gyms check');recomputeGymRep(g);});
   const scoutAccess=gymScoutAccess(user),viewerFighter=fighterOf(user);
   const freeAgents=db.fighters.filter(f=>isProFreeAgent(f));
   return send(res,200,layout('Gyms',user,`<h1 class="page-title">🏟️ Gyms</h1><p class="lead">Max 2 per gym. Owner + one signed. 10% of purse to treasury.</p>
   <section class="grid">${db.gyms.map(g=>{const roster=db.fighters.filter(f=>f.gymId===g.id&&!f.retired);
    return `<div class="card gym" style="border-top:4px solid ${esc(g.color||'#f5c542')}"><h3>${g.logoUrl?`<img src="${esc(g.logoUrl)}" alt="${esc(g.name)} logo" style="width:34px;height:34px;object-fit:contain;vertical-align:-9px;border-radius:8px"> `:esc(g.logo||'🏟️')+' '}${esc(g.name)}</h3><p class="stars">${stars(g.reputation)}</p>${gymIdentityHtml(g)}${g.templateName?`<p class="muted">🔑 Keys handed over from ${esc(g.templateName)}</p>`:''}
    <p>${g.local?'Regional home base for newcomers completing their journey before applying to become Pro. Pro free agents also base here until signed.':`Specialty: <b>${esc(g.specialty)}</b> · Treasury ${money(g.treasury)} · ${PRO_GYM_CUT}% of signed fighters purse money lands here`}</p>
    ${g.local?'':`<p class="muted"><b>Brand:</b> ${stars(gymBrand(g).stars)} · sponsor +${gymBrand(g).sponsorPts} pts${gymBrand(g).equipmentDiscount?' · equipment −'+gymBrand(g).equipmentDiscount+'%':''} · signing cap ${money(gymBrand(g).signingCap)} · free-agent pull ${gymBrand(g).attraction}${gymBrand(g).scoutBonus?' · scouting +1 film level':''} · roster 👥 ${roster.reduce((a,f)=>a+(f.fans||0),0)} Fans</p>`}
    <p class="muted">Roster ${roster.length}${g.local?'':'/'+GYM_ROSTER_MAX+' max'} · Facilities: ${esc(gymFacilitiesList(g).join(', ')||'Basic')}${g.local?'':`<br>Upgrades: ${Object.entries(GYM_UPGRADES).map(([k,u])=>u.icon+' Lv'+gymUpgradeRawLevel(g,k)).join(' · ')} · Upkeep ${money(gymUpkeepPerWeek(g))}/week${g.arrearsAmount?' · Arrears '+money(g.arrearsAmount)+' (boosts suspended)':''}`}${g.sponsor?`<br>Sponsor: <b>${esc(g.sponsor)}</b> (${g.sponsorFightsLeft} fights left)`:''}</p>
    ${roster.length?roster.slice(0,8).map(f=>`<div class="slotrow"><span>${esc(f.name)} <span class="muted">${esc(proStatusLabel(f))}</span></span><b>OVR ${f.ovr}</b></div>`).join(''):empty('🥋','Roster open','Christmas losers arrive by silent auction — one fighter per gym, '+PRO_CONTRACT_FIGHTS+'-fight contracts.')}</div>`;}).join('')}</section>
   <div class="card gold"><h2>🔑 Template Gyms — Keys Ready (${availableGymTemplates().length} on standby)</h2>
   <p class="sub-tight">Win keys, brand it yours. $50,000 founding treasury.</p>
   <section class="grid">${ensureGymTemplates().map(t=>`<div class="card gym" style="border-top:4px solid ${esc(t.brandedColor||t.color)}"><h3>${esc(t.brandedLogo||t.logo)} ${esc(t.brandedName||t.templateName)}</h3>
   <p>${esc(t.tagline)}</p><p class="muted">Specialty <b>${t.electedSpecialty?esc(t.electedSpecialty)+' (owner-elected)':'Owner elects at handover'}</b> · Shell facilities: ${esc(t.facilities.join(', '))}<br>
   ${t.status==='handed-over'?'🔑 Keys handed over'+(t.ownerFighterId?' to <b>'+esc(db.fighters.find(f=>f.id===t.ownerFighterId)?.name||'its winner')+'</b>':''):t.status==='reserved'?'⏳ Reserved — application in founder review':'⏸️ Standby — keys ready for a winner'}</p></div>`).join('')}</section></div>
   <div class="card gold"><h2>🔨 Silent Auction Pool / Pro Free Agents (${freeAgents.length})</h2>
   <p class="sub-tight">Unsigned Pros. ${PRO_CONTRACT_FIGHTS} fights, ${PRO_GYM_CUT}% cut.</p>
   ${freeAgents.length?freeAgents.map(f=>`<div class="slotrow"><span><a href="/fighter/${f.id}">${esc(f.name)}</a> · ${esc(f.division)}</span><b>Pro ${proRecordOf(f)} · OVR ${f.ovr}</b></div>`).join(''):'<p class="muted">No unsigned Pros outside the auction right now.</p>'}</div>
   ${scoutAccess?gymUpgradesHtml(scoutAccess.gym,viewerFighter):''}
   ${sparringGymCardHtml(user)}
   <div class="card gold" id="scouting"><h2>🔍 Gym Scouting — weakness peek</h2>
   ${scoutAccess?`<p>👁️ ${esc(scoutAccess.gym.name)} ${scoutAccess.role} access${scoutAccess.filmLevel?' · Film Room Lv'+scoutAccess.filmLevel:''}. Weakness is gym-only intel, hidden from public profiles.</p>
   ${db.fighters.filter(f=>!f.retired&&f.gymId!==scoutAccess.gym.id).sort((a,b)=>(b.elo||1000)-(a.elo||1000)).map(f=>`<div class="slotrow"><span><a href="/fighter/${f.id}">${esc(f.name)}</a> <span class="muted">${esc(f.division)} · ${esc(f.style)}</span><br><span class="muted">Weakest <b>${esc(weakGroup(f))} (${Math.round(attrAvg(f,weakGroup(f)))})</b>${scoutAccess.filmLevel>=1?' · Lowest '+weakAttrs(f,scoutAccess.filmLevel>=2?3:1).map(x=>esc(x.a)+' '+x.v).join(' · '):''}${scoutAccess.filmLevel>=3?' · '+esc(scoutSuggestion(f)):''}</span></span><b>OVR ${f.ovr}</b></div>`).join('')||'<p class="muted">No outside fighters to scout yet.</p>'}`
   :'<p>🔒 <b>Weakness is hidden from the public.</b> Only gym owners and signed gym members can peek fighter weakness through their gym scouting. Local Gym independents cannot. Win/earn a gym or sign with one, then scout here and on fighter profiles. Film Room upgrades deepen the peek.</p>'}
   </div>
   <div class="card"><h2>Road to Gym Ownership</h2><p class="sub-tight">Bank <b>${money(75000)}</b> earned purse. Apply. Keys yours.</p></div>`));
  }

  if(p==='/rankings'){
   const level=['pro','amateur','all'].includes(url.searchParams.get('level'))?url.searchParams.get('level'):'pro';
   const divFilter=DIVISIONS.includes(url.searchParams.get('division'))?url.searchParams.get('division'):null;
   const inLevel=f=>level==='all'?true:level==='pro'?(f.pro||(f.proWins||0)+(f.proLosses||0)+(f.proDraws||0)>0):!f.pro;
   const tab=(key,label)=>`<a class="btn${level===key?'':' ghost'}" href="/rankings?level=${key}${divFilter?'&division='+encodeURIComponent(divFilter):''}">${label}</a>`;
   const divChip=d=>`<a class="btn small${divFilter===d?'':' ghost'}" href="/rankings?level=${level}${d?'&division='+encodeURIComponent(d):''}">${d?esc(d):'All divisions'}</a>`;
   const recFor=f=>level==='pro'?proRecordOf(f)+' Pro':level==='amateur'?amateurRecordOf(f)+' Am':splitRecordText(f);
   const sections=(divFilter?[divFilter]:DIVISIONS).map(d=>{const list=db.fighters.filter(f=>!f.retired&&f.division===d&&inLevel(f)).sort(eloSort);
    const proj=level==='pro'?projectedTitleMatch(d):null;
    return `<div class="card"><h3>${d}</h3>${proj?`<p class="muted">🏆 <b>Week 6 title match today:</b> #1 <b>${esc(proj.top.name)}</b> vs <b>${esc(proj.contender.name)}</b> — top ${TITLE_PATH_SIZE} is the title path, Week 5 is contender/callout week.</p>`:''}${list.length?list.map((f,i)=>`<div class="slotrow"><span>#${i+1} <a href="/fighter/${f.id}">${esc(f.name)}</a>${level==='pro'&&i<TITLE_PATH_SIZE?' <span class="chip gold">🏆 Title path</span>':''} <span class="muted">${esc(f.style)} · ⭐ ${f.reputation||0} Rep · 👥 ${f.fans||0} Fans</span></span><b>${recFor(f)} · Elo ${f.elo||1000}</b></div>`).join(''):empty('🥊','Nobody here yet',level==='pro'?'No Pro fighters in this division yet.':level==='amateur'?'No Amateur fighters in this division yet — Regional spots are open.':'No fighters signed in this division yet.')}</div>`;}).join('');
   const lead=level==='pro'?'Pros only. Elo ranks. Top 4 = title path.':level==='amateur'?'Regional only. Elo ranks.':'Everybody. Both records, side by side.';
   return send(res,200,layout('Rankings',user,`<h1 class="page-title">🏆 Rankings</h1>
   <div style="display:flex;flex-wrap:wrap;gap:10px;margin:14px 0">${tab('pro','🥊 Pro Rankings')}${tab('amateur','🥋 Amateur Rankings')}${tab('all','📋 All Fighters')}</div>
   <div style="display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px">${divChip(null)}${DIVISIONS.map(divChip).join('')}</div>
   <p class="lead">${lead}</p><section class="grid">${sections}</section>${repTiersTableHtml()}`));
  }


  if(p.startsWith('/admin/beta-test/')&&req.method==='GET'){
   if(!user?.isAdmin||!isAdminUser(user))return send(res,403,layout('Beta test',user,'<div class="card narrow"><h1>Admin/Founder only</h1><p class="muted">Beta fight tests are private to the Control Room and are never shared public.</p></div>'));
   const t=(db.betaTests||[]).find(x=>x.id===+p.split('/')[3]);
   if(!t)return errPage(res,user,'That beta test was not found. It may have been deleted.','/admin');
   if(p.split('/')[4]==='action')return send(res,200,actionReplayBetaPage(user,t));
   const r={rounds:t.rounds||[],total:t.total||[0,0],scorecards:t.scorecards||null,decision:t.decision||null,deductions:t.deductions||[],finish:t.finish||null,stats:t.stats||null,events:t.events||[],winner:t.winner,method:t.method,boutId:null};
   return send(res,200,boutPage(user,BETA_TEST_LABEL+' · '+(t.at?new Date(t.at).toLocaleString():''),
    t.summary||'Beta test result',r,t.aSnapshot||{name:t.aName},t.bSnapshot||{name:t.bName},
    {beta:true,betaId:t.id}));
  }
  if(p.startsWith('/replay/')&&req.method==='GET'){
   const b=db.bouts.find(x=>x.id===+p.split('/')[2]);
   if(!b)return errPage(res,user,'That fight replay was not found. It may predate fight history.','/league');
   const replayView=recordReplayView(b,viewerKeyFor(req,user));saveDB();
   const me=db.fighters.find(x=>x.id===b.fighterId);
   const meF=b.meSnapshot||me||{name:b.fighterName||'Fighter',look:b.meLook,build:b.meBuild,style:b.meStyle||null};
   const opp=db.fighters.find(x=>x.id===b.opponentId);
   const oppF=b.oppSnapshot||opp||{name:b.opponentName||'Opponent',look:b.oppLook,build:b.oppBuild,style:b.opponentStyle||null};
   if(p.split('/')[3]==='text'||!(b.events&&b.events.length)){
    const r={rounds:b.rounds||[],total:b.total||[0,0],scorecards:b.scorecards||null,decision:b.decision||null,deductions:b.deductions||[],finish:b.finish||null,stats:b.stats||null,events:b.events||[],winner:b.winner,method:b.method,boutId:b.id};
    return send(res,200,boutPage(user,`${boutLevelLabel(b)} replay${b.at?' · '+new Date(b.at).toLocaleDateString():''}`,b.summary||'Fight result',r,meF,oppF,{replayViewers:replayView?.unique||0}));}
   /* 🎬 V8 is the OFFICIAL viewing experience (Jay, Dec 26): every
      official replay opens in Action V8. Text broadcast stays one
      tap away at /replay/:id/text. Future builds preview in the
      Control Room beta only until Jay approves them. */
   const t={id:b.id,aName:b.fighterName||meF.name,bName:b.opponentName||oppF.name,
    aSnapshot:{...meF,id:b.fighterId||meF.id||null,name:b.fighterName||meF.name},
    bSnapshot:{...oppF,id:b.opponentId||oppF.id||null,name:b.opponentName||oppF.name},
    summary:b.summary||'',winner:b.winner,method:b.method,finish:b.finish||null,
    rounds:b.rounds||[],total:b.total||[0,0],scorecards:b.scorecards||null,
    decision:b.decision||null,deductions:b.deductions||[],stats:b.stats||null,
    events:b.events||[],
    promoStake:b.promoSettled&&Array.isArray(b.promoStake)?b.promoStake:[0,0], /* pre-staking bouts show 0 — never retroactive */
    promoCallout:Array.isArray(b.promoCallout)?b.promoCallout:['','']};
   const watchMode=['live','beginning'].includes(url.searchParams.get('mode'))?url.searchParams.get('mode'):null;
   const watchCard=['saturday','wednesday','callout'].includes(url.searchParams.get('card'))?url.searchParams.get('card'):null;
   let liveStartsAt=null,nextBoutId=null;
   if(watchCard){const wc=watchCard==='wednesday'?db.wednesdayCard:watchCard==='callout'?db.midweekCard:db.card;
    const wb=(wc?.bouts||[]);const wi=wb.findIndex(x=>x.boutId===b.id);
    if(wi>=0){liveStartsAt=wb[wi].liveStartsAt||wb[wi].at||null;
     const nb=wb.slice(wi+1).find(x=>x.result&&x.boutId&&!x.cancelled);
     nextBoutId=nb?nb.boutId:null;}}
   return send(res,200,actionReplayBetaPage(user,t,{official:true,watchMode,watchCard,liveStartsAt,nextBoutId}));
  }
  if(p.startsWith('/celebration/')&&req.method==='GET'){
   const cid=+p.split('/')[2];
   const f=db.fighters.find(x=>(x.celebrations||[]).some(c=>c.id===cid));
   const c=f?.celebrations.find(x=>x.id===cid);
   if(!f||!c)return errPage(res,user,'That ceremony was not found.','/dashboard');
   return send(res,200,ceremonyPage(user,f,c));
  }
  if(p.startsWith('/celebration/')&&p.endsWith('/seen')&&req.method==='POST'){
   const cid=+p.split('/')[2],me=fighterOf(user);
   const c=me?.celebrations?.find(x=>x.id===cid);
   if(!c)return errPage(res,user,'That ceremony was not found.','/dashboard');
   c.seenAt=c.seenAt||new Date().toISOString();await saveCritical();
   return redirect(res,c.kind==='gym-keys'?'/gyms':'/dashboard');
  }
  if(p.startsWith('/fighter/')&&req.method==='GET'){
   const f=db.fighters.find(x=>x.id===+p.split('/')[2]);
   if(!f)return errPage(res,user,'That fighter was not found.','/rankings');
   const gym=db.gyms.find(g=>g.id===f.gymId);
   return send(res,200,layout(f.name,user,`<section class="hero dash"><div class="fighter-hero">${pixelSVG(f,220)}${ovrRing(f)}<b class="fighter-name">${esc(f.name)}</b><span class="fighter-meta">${esc(f.division)} · ${esc(f.style)}</span></div>
   <div><p class="eyebrow">${phaseOf(f)}${f.founding?' · Founding Class':''}${gym?' · '+esc(gym.name):''}</p><h1 class="dash-name">${esc(f.name)}</h1>
   <div class="statgrid"><div class="mini"><b>${f.ovr}</b><span>OVR</span></div><div class="mini"><b>${proRecordOf(f)}</b><span>Pro Record</span></div><div class="mini"><b>${amateurRecordOf(f)}</b><span>Amateur Record</span></div>
   <div class="mini"><b>${f.elo||1000}</b><span>Rating</span></div><div class="mini"><b>${f.fxp||0}</b><span>FXP</span></div></div>
   <div class="chips">${chip(phaseOf(f),'gold')}${chip(esc(proStatusLabel(f)),f.pro?'red':'')}${chip('⭐ '+esc(repTier(f).name)+' · '+(f.reputation||0)+' Rep','gold')}${chip('👥 '+(f.fans||0)+' Fans')}${chip('🏛️ Legacy Rep '+(f.legacyRep||f.reputation||0))}${celebrationBadgesHtml(f)}${f.founding?chip('Founding Class','red'):''}${chip(esc(f.division))}${chip(esc(f.style))}</div></div></section>
   ${ovrProgressHtml(f)}
   ${careerTimelineHtml(f)}
   <section class="card"><h2>🖼️ Fighter merch</h2><p>Pixel poster — <b>${money(merchPriceFor(f))}</b> purse coins at ${esc(repTier(f).name)} tier (star power sets the price). Split: 50% fighter, 25% gym treasury, 25% league. Sold: ${f.merchSales||0} · Fans ${f.fans||0} (peak ${f.peakFans||f.fans||0})</p>
   ${fighterOf(user)&&fighterOf(user).id!==f.id?`<form method="post" action="/merch/buy"><input type="hidden" name="fighterId" value="${f.id}"><button class="btn small">Buy ${esc(f.name)} poster (${money(merchPriceFor(f))})</button></form>`:'<p class="muted">Sign in with your fighter to buy. You cannot buy your own poster.</p>'}</section>
   ${scoutHtml(f,user)}<section class="card"><h2>🥊 Fight History</h2>${fightHistoryHtml(f.id,30)}</section>`));
  }

  if(p==='/merch/buy'&&req.method==='POST'){const buyer=fighterOf(user);if(!buyer)return redirect(res,'/create-fighter');const b=await body(req);
   const f=db.fighters.find(x=>x.id===+b.fighterId&&!x.retired);if(!f||f.id===buyer.id)return errPage(res,user,'Poster not available.','/rankings');
   const price=merchPriceFor(f),fighterCut=Math.round(price*0.5),gymCutM=Math.round(price*0.25);
   if((buyer.purse||0)<price)return errPage(res,user,'Poster costs '+money(price)+' purse coins at '+repTier(f).name+' tier. Win purse money first.','/fighter/'+f.id);
   buyer.purse-=price;f.purse=(f.purse||0)+fighterCut;f.merchSales=(f.merchSales||0)+1;
   addFans(f,5+gymUpgradeLevel(gymOf(f),'branding')*5+Math.floor(price/500)*2);
   const g=gymOf(f);let league=price-fighterCut-gymCutM;if(g&&!g.local){g.treasury=(g.treasury||0)+gymCutM;}else league=price-fighterCut;
   db.leaguePool=(db.leaguePool||0)+league;buyer.posters=[...(buyer.posters||[]),f.id];
   wire(`🖼️ MERCH — ${buyer.name} bought a ${f.name} pixel poster for ${money(price)} (${repTier(f).name} star power). ${money(fighterCut)} to fighter, ${g&&!g.local?money(gymCutM)+' to '+g.name+' treasury, ':''}${money(league)} to league.`);
   await saveCritical();return redirect(res,'/fighter/'+f.id);}
  if(p==='/titles'){
   const secs=DIVISIONS.map(d=>{const list=proDivisionList(d);
    const top=list[0]||null;
    const contender=top?titleContender(list,top):null;
    const path=list.slice(0,TITLE_PATH_SIZE);
    return `<div class="card"><h3>${d}</h3><p>🏆 <b>Belt vacant</b> <span class="muted">— no champion until a title fight is won. Rankings alone crown nobody.</span></p>${top&&contender?`<p>🥊 <b>Week 6 title match today:</b> #1 <a href="/fighter/${top.id}"><b>${esc(top.name)}</b></a> (Pro ${proRecordOf(top)} · Elo ${top.elo||1000}) vs <a href="/fighter/${contender.id}"><b>${esc(contender.name)}</b></a> (Pro ${proRecordOf(contender)} · Elo ${contender.elo||1000} · ⭐ ${contender.reputation||0} Rep${repTier(contender).titleShot?' · title-shot eligible':' · title-shot eligibility at Star tier, 35 Rep'}).</p>
    <p class="muted"><b>Title path (top ${TITLE_PATH_SIZE}):</b> ${path.map((f,i)=>'#'+(i+1)+' '+esc(f.name)).join(' · ')}${list.length>TITLE_PATH_SIZE?' · outside looking in: '+list.slice(TITLE_PATH_SIZE).map(f=>esc(f.name)).join(' · '):''}</p>`
    :top?`<p>#1 contender: <a href="/fighter/${top.id}"><b>${esc(top.name)}</b></a> <span class="muted">Pro ${proRecordOf(top)} · Elo ${top.elo||1000} — one more Pro in the division makes a title match.</span></p>`
    :'<p class="muted">No Pro fighters in this division yet.</p>'}
    </div>`;}).join('');
   return send(res,200,layout('Titles',user,`<h1 class="page-title">🏆 Titles</h1><p class="lead">Six belts. All vacant. Win it in the cage. <a href="/rankings?level=pro">Pro Rankings</a> · <a href="/rankings?level=amateur">Amateur Rankings</a></p><section class="grid">${secs}</section>`));
  }

  if(p==='/auction'){
   const me=fighterOf(user),a=db.auction;
   const amounts=[];for(let v=AUCTION_MIN;v<=AUCTION_MAX;v+=AUCTION_STEP)amounts.push(v);
   const sum=christmasCardSummary();
   const poolCount=a?a.poolIds.length:sum.loserCount,ownerCount=a?a.ownerIds.length:sum.gymCount;
   const rules=`<div class="card gold"><h2>🔨 How the silent auction works</h2>
   <p><b>No free agency for Christmas Card losers.</b> The ${poolCount} losers are this pool; the ${ownerCount} Christmas winners bid for <b>12 hours</b> — one fighter per gym. Gym owners are never in the pool.</p>
   <p><b>🔑 Official owners first.</b> A winner must <b>claim their keys</b> — submit gym Name, Logo and Color and elect a Specialty on their dashboard — before they can bid. <b>Pending winners cannot bid.</b></p>
   <p><b>💥 First max bid claims.</b> The first official gym to bid the <b>${money(AUCTION_MAX)} maximum</b> instantly claims that fighter: off the board, signed on the spot, signing bonus paid. No bid war — a max claim cannot be outbid, and other sealed bids on that fighter refund immediately.</p>
   <p><b>🎯 One fighter at a time.</b> Each owner holds only <b>one active bid</b>, locked to that fighter until beaten, max-claimed, or the window closes — no bidding a second fighter meanwhile.</p>
   <p><b>↩️ Beaten? Escrow back immediately.</b> Lower bid <b>amounts</b> stay sealed (<b>${money(AUCTION_MIN)} minimum · ${money(AUCTION_STEP)} increments</b>, purse money from gym treasury, escrow held the moment you lead) and nobody sees another gym's amount — but the moment a higher bid beats you (equal bids: earliest leads), your escrow returns to your treasury <b>immediately</b> and you are free to bid again. A bid at/below the current leader is beaten on arrival and refunded in the same breath. Only the current leader per fighter stays held; <b>leaders settle when the window wraps</b> (ties: earliest bid, then higher-Rep owner); unbid/unmatched fighters auto-assign to a remaining gym at the ${money(AUCTION_MIN)} minimum. Winning amount is the signing bonus on a <b>${PRO_CONTRACT_FIGHTS}-fight, ${PRO_GYM_CUT}%-cut contract</b>.</p></div>`;
   if(!a)return send(res,200,layout('Silent Auction',user,`<h1 class="page-title">🔨 Silent Auction</h1>
   <p class="lead">Opens the moment Christmas Card winners are announced. Closes 12 hours later.</p>${rules}
   <div class="card"><p class="muted">⏸️ Not open yet — the Christmas Card decides the ${ownerCount} gym owners and the ${poolCount}-fighter pool first. Fri Dec 25, 12:30 PM EST / 11:30 AM CT, fight by fight.</p></div>`));
   const owners=a.ownerIds.map(id=>db.fighters.find(f=>f.id===id)).filter(Boolean);
   const pool=a.poolIds.map(id=>db.fighters.find(f=>f.id===id)).filter(Boolean);
   const myOwnerId=me&&a.ownerIds.includes(me.id)?me.id:null;
   const myGym=myOwnerId?auctionOfficialGym(myOwnerId):null;
   const myAssignment=myOwnerId?auctionAssignmentForOwner(myOwnerId):null;
   const officialCount=owners.filter(o=>auctionOfficialGym(o.id)).length;
   const paused=auctionPaused();
   const canBid=a.status==='open'&&!paused&&!!myGym&&!myAssignment;
   const bidOwnerId=myOwnerId||(user?.isAdmin?a.ownerIds.find(id=>auctionOfficialGym(id)&&!auctionAssignmentForOwner(id)):null);
   const myBids=bidOwnerId?a.bids.filter(b=>b.ownerFighterId===bidOwnerId&&b.status==='sealed'):[];
   const myLastRefund=bidOwnerId?a.bids.filter(b=>b.ownerFighterId===bidOwnerId&&b.status==='refunded'&&/beaten|one fighter at a time/.test(b.refundReason||''))
    .slice().sort((x,y)=>Date.parse(y.refundedAt||y.at)-Date.parse(x.refundedAt||x.at))[0]||null:null;
   const myStatus=paused?'⏸️ <b>Bids are paused — reset + resume '+auctionResumeText()+'.</b> All previous bids reset and sealed escrow refunds at resume. '+(myOwnerId&&!myGym?'Claim/customize your gym now: <a href="/dashboard#claim-gym">Step 1 Name · Step 2 Logo · Step 3 Color · Step 4 Specialty</a>.':myOwnerId?'You are official — fresh board at resume, '+money(AUCTION_MIN)+' minimum, first '+money(AUCTION_MAX)+' max wins outright.':'Winners are claiming their gyms; official owners only at resume.')
    :myAssignment?`✅ Your gym claimed <b>${esc(myAssignment.fighterName)}</b> for ${money(myAssignment.amount)}${myAssignment.instant?' — instant max claim, signed':''}. One fighter per gym, you are done bidding.`
    :myOwnerId&&!myGym?'🔑 <b>You are a pending winner — claim your keys first.</b> Submit your gym Name, Logo and Color and elect your Specialty on your <a href="/dashboard">dashboard</a> to become an official owner. Pending winners cannot bid.'
    :myOwnerId&&myBids.length?'🎯 <b>One fighter at a time:</b> your active bid is on <b>'+esc(db.fighters.find(f=>f.id===myBids[0].fighterId)?.name||'your fighter')+'</b> ('+money(myBids[0].amount)+' escrow held, currently leading). Raise it or max-claim him below — you cannot bid anyone else until you are beaten (escrow back immediately), claim him, or the window closes.'
    :myOwnerId?'🎯 <b>One fighter at a time:</b> pick ONE fighter below and bid — or bid the '+money(AUCTION_MAX)+' max to instantly claim him off the board. If your bid is beaten, escrow returns immediately and you can bid again.'
    :me&&a.poolIds.includes(me.id)?(auctionAssignmentForFighter(me.id)?'✅ You are claimed and signed. Welcome to your gym.':'You are in the pool — official gym owners are bidding right now, one fighter at a time. First '+money(AUCTION_MAX)+' max bid claims you instantly; beaten escrow returns immediately, leaders settle at close.')
    :'Only official Christmas gym owners (keys claimed) can bid.';
   const statusHtml=a.status==='open'&&paused
    ?`<div class="card gold"><h2>⏸️ AUCTION PAUSED — reset + resume ${auctionResumeText()}</h2><p><b>Nobody can bid right now.</b> At resume ALL previous bids reset: ${auctionSealedBids().length} sealed bid${auctionSealedBids().length===1?'':'s'} wiped and escrow refunded to gym treasuries, then a fresh 12 hours. Official owners only, ${money(AUCTION_MIN)} minimum, first ${money(AUCTION_MAX)} max bid wins outright. Winners are claiming/customizing their gyms — <b>${officialCount} of ${owners.length} gyms official</b>. ${myStatus}</p>
    ${myBids.length?`<p>Your sealed escrow to be refunded at reset: ${myBids.map(b=>esc(db.fighters.find(f=>f.id===b.fighterId)?.name||'Fighter')+' '+money(b.amount)).join(' · ')} <span class="muted">(wiped at resume, only you${user?.isAdmin?' and admin':''} can see this)</span></p>`:''}</div>`
    :a.status==='open'
    ?`<div class="card gold"><h2>🔨 AUCTION OPEN — first ${money(AUCTION_MAX)} max claims instantly</h2><p>Closes <b>${esc(auctionClosesText(a))}</b> (12 hours, through the night CT). <b>${officialCount} of ${owners.length} gyms official</b> (keys claimed) — pending winners cannot bid until they claim keys. ${myStatus}</p>
    ${myBids.length?`<p>🎯 Your one active bid: <b>${esc(db.fighters.find(f=>f.id===myBids[0].fighterId)?.name||'Fighter')} ${money(myBids[0].amount)}</b> — leading, escrow held <span class="muted">(only you${user?.isAdmin?' and admin':''} can see this; beaten = escrow back immediately)</span></p>`:canBid?'<p class="muted">No active bid from your gym right now — pick one fighter. Unbid fighters auto-assign at the '+money(AUCTION_MIN)+' minimum — bid if you want your pick, max-bid if you want him locked now.</p>':''}
    ${!myBids.length&&myLastRefund&&a.status==='open'&&!paused?`<p>↩️ <b>Your ${money(myLastRefund.amount)} bid on ${esc(db.fighters.find(f=>f.id===myLastRefund.fighterId)?.name||'that fighter')} was beaten — escrow already returned to your treasury.</b> You are free to bid again, one fighter at a time.</p>`:''}</div>`
    :`<div class="card gold"><h2>🔨 AUCTION CLOSED — results revealed</h2><p>Closed ${esc(new Date(a.closedAt).toLocaleString('en-US',{timeZone:TZ}))} CT (${esc(a.closeReason||'12 hours elapsed')}). One fighter per gym; amounts paid as signing bonuses.</p>
    ${(a.assignments||[]).map(x=>`<div class="slotrow"><span><b>${esc(x.fighterName)}</b> → ${esc(x.gymName||x.ownerName+' (keys pending)')}${x.instant?' <span class="muted">instant max claim</span>':x.auto?' <span class="muted">auto-assigned at minimum</span>':''}</span><b>${money(x.amount)}</b></div>`).join('')||'<p class="muted">No assignments.</p>'}</div>`;
   const poolHtml=pool.map(f=>{
    const mine=myBids.find(b=>b.fighterId===f.id);
    const asg=(a.assignments||[]).find(x=>x.fighterId===f.id);
    const lockedElsewhere=!!myOwnerId&&myBids.length>0&&!mine;
    const showForm=a.status==='open'&&!paused&&!asg&&!lockedElsewhere&&canBid;
    return `<div class="card"><h3><a href="/fighter/${f.id}">${esc(f.name)}</a>${asg?' <span class="muted">— OFF THE BOARD</span>':''}</h3>
    <p class="muted">${esc(f.division)} · ${esc(f.style)} · ${f.wins}-${f.losses}-${f.draws} · OVR ${f.ovr} · Elo ${f.elo||1000} · Rep ${f.reputation||0} · Fans ${f.fans||0}</p>
    <p>${asg?`✅ <b>Claimed by ${esc(asg.gymName||asg.ownerName)}</b> · <b>${money(asg.amount)}</b>${asg.instant?' instant max claim, signed':''}`:esc(proStatusLabel(f))}</p>
    ${showForm?`<form method="post" action="/auction/bid" class="form">
     <input type="hidden" name="fighterId" value="${f.id}">
     <label>Bid (treasury escrow)<select name="amount">${amounts.map(v=>`<option value="${v}"${mine&&mine.amount===v?' selected':''}>${money(v)}${v>=AUCTION_MAX?' — 💥 INSTANT CLAIM, off the board':''}</option>`).join('')}</select></label>
     <button class="btn" style="width:100%;min-height:52px">${mine?'Raise bid (leading at '+money(mine.amount)+') — '+money(AUCTION_MAX)+' claims instantly':'Place bid — one fighter at a time · '+money(AUCTION_MAX)+' claims instantly'}</button></form>`:lockedElsewhere&&a.status==='open'&&!paused&&!asg?`<p class="muted">🎯 Locked out for now — your one active bid is on <b>${esc(db.fighters.find(x=>x.id===myBids[0].fighterId)?.name||'your fighter')}</b>. Beaten = escrow back immediately, then you can bid here.</p>`:''}
    </div>`;}).join('');
   const ownersHtml=owners.map(o=>{const g=auctionOfficialGym(o.id);
    const asg=(a.assignments||[]).find(x=>x.ownerFighterId===o.id);
    return `<div class="slotrow"><span><b>${esc(g?g.name:o.name)}</b> <span class="muted">owner ${esc(o.name)} · Rep ${o.reputation||0}${g?' · ✅ official owner · treasury '+money(g.treasury):' · 🔑 keys pending — cannot bid until Name, Logo, Color + Specialty claimed'}</span></span><b>${asg?esc(asg.fighterName)+' '+money(asg.amount)+(asg.instant?' 💥':''):g?(paused?'⏸️ official · bids paused':'bidding open'):'🔑 pending keys'}</b></div>`;}).join('');
   const adminHtml=''; /* all-bids + pause/resume/close live in the Control Room */
   return send(res,200,layout('Silent Auction',user,`<h1 class="page-title">🔨 Silent Auction</h1>
   <p class="lead">${paused?'⏸️ <b>Bids paused — reset + resume '+auctionResumeText()+'.</b> All previous bids wiped, escrow refunded, fresh 12 hours. Winners claim/customize their gyms first (Name · Logo · Color · Specialty). Official owners only, '+money(AUCTION_MIN)+' minimum, first '+money(AUCTION_MAX)+' max wins outright.':'Christmas Card losers, official owners only, first '+money(AUCTION_MAX)+' max bid claims instantly. One fighter at a time — beaten escrow back immediately, leaders settle at close. One fighter per gym. No free agency.'}</p>
   ${gymClaimStepsHtml(me)}${statusHtml}${rules}
   <div class="card"><h3>🏟️ The ${owners.length} gyms (${officialCount} official)</h3>${ownersHtml}</div>
   <h2>🥊 Auction pool (${pool.length})</h2><section class="grid">${poolHtml}</section>${adminHtml}`));
  }
  if(p==='/auction/bid'&&req.method==='POST'){
   const me=fighterOf(user);const b=await body(req);
   const owner=(me&&db.auction?.ownerIds.includes(me.id))?me
    :(user?.isAdmin?db.fighters.find(f=>f.id===+b.ownerFighterId):null);
   if(!owner)return errPage(res,user,'Only official Christmas gym owners (keys claimed: Name, Logo, Color + Specialty) can bid in the silent auction.','/auction');
   const fighter=db.fighters.find(f=>f.id===+b.fighterId&&!f.retired);
   const out=placeAuctionBid(owner,fighter,+b.amount);
   if(!out.ok){if(out.beaten){audit(user.email,'silent auction bid BEATEN, escrow returned immediately '+owner.name+' -> '+fighter.name+' '+money(out.bid.amount));await saveCritical();}
    return errPage(res,user,out.error,'/auction');}
   audit(user.email,(out.claimed?'silent auction INSTANT MAX CLAIM ':'silent auction leading sealed bid (one fighter at a time'+(out.beatenRefunded?', beaten leader escrow returned immediately':'')+') ')+owner.name+' -> '+fighter.name+' '+money(out.bid.amount));
   await saveCritical();return redirect(res,'/auction');}
  if(p==='/auction/close'&&req.method==='POST'){
   if(!user?.isAdmin)return errPage(res,user,'Admin/Founder only.','/auction');
   if(!auctionOpen())return errPage(res,user,'The silent auction is not open.','/auction');
   closeChristmasAuction('closed early by Admin/Founder',true);
   audit(user.email,'silent auction closed early');
   await saveCritical();return redirect(res,'/auction');}
  if(p==='/auction/pause'&&req.method==='POST'){
   if(!user?.isAdmin)return errPage(res,user,'Admin/Founder only.','/auction');
   if(!auctionOpen())return errPage(res,user,'The silent auction is not open.','/auction');
   db.settings.auctionBidsPauseAnnouncedAt=db.settings.auctionBidsPauseAnnouncedAt||new Date().toISOString();
   pauseAuctionBids('paused by Admin/Founder while winners claim/customize their gyms');
   audit(user.email,'silent auction bids paused');
   await saveCritical();return redirect(res,'/auction');}
  if(p==='/auction/resume'&&req.method==='POST'){
   if(!user?.isAdmin)return errPage(res,user,'Admin/Founder only.','/auction');
   if(!auctionPaused())return errPage(res,user,'Auction bids are not paused.','/auction');
   resumeAuctionBids();maybeQueueAuctionRulesAnnouncement();maybeQueueAuctionOneBidAnnouncement();
   audit(user.email,'silent auction bids resumed');
   await saveCritical();return redirect(res,'/auction');}

  if(p==='/free-agency'){
   if(auctionOpen())return redirect(res,'/auction');
   const me=fighterOf(user);db.offers=db.offers||[];
   const myGym=db.gyms.find(g=>g.ownerFighterId===me?.id);
   const freeAgents=db.fighters.filter(f=>isProFreeAgent(f));
   const board=db.fighters.filter(f=>!f.retired).sort((a,b)=>(isProFreeAgent(b)?1:0)-(isProFreeAgent(a)?1:0)||(b.elo||1000)-(a.elo||1000))
    .map(f=>`<div class="slotrow"><span><a href="/fighter/${f.id}">${esc(f.name)}</a> · ${esc(f.division)}<br><span class="muted">${esc(proStatusLabel(f))}</span></span><b>${esc(gymOf(f).name)} · ${f.wins}-${f.losses}-${f.draws}</b></div>`).join('');
   const offers=db.offers.slice().reverse().map(o=>{const f=db.fighters.find(x=>x.id===o.fighterId),g=db.gyms.find(x=>x.id===o.gymId);
     return `<div class="card"><b>${esc(g?.name||'Gym')}</b> offered <b>${esc(f?.name||'Fighter')}</b> <span class="muted">${esc(o.status)} · ${o.fights||PRO_CONTRACT_FIGHTS}-fight contract · gym cut ${PRO_GYM_CUT}% of purse to treasury · signing ${money(o.signing||0)}${g&&!g.local?' · gym brand '+stars(gymBrand(g).stars)+' · free-agent pull '+gymBrand(g).attraction:''}</span>
     ${me&&o.fighterId===me.id&&o.status==='open'?`<div style="display:flex;flex-wrap:wrap;gap:14px;margin-top:14px"><form method="post" action="/free-agency/respond" style="flex:1 1 150px;margin:0"><input type="hidden" name="id" value="${o.id}"><input type="hidden" name="action" value="accept"><button type="submit" class="btn" style="width:100%;min-height:52px">✅ Accept offer</button></form><form method="post" action="/free-agency/respond" style="flex:1 1 150px;margin:0" onsubmit="return confirm('Decline this offer? Tap Cancel if you meant Accept.')"><input type="hidden" name="id" value="${o.id}"><input type="hidden" name="action" value="decline"><button type="submit" class="btn ghost" style="width:100%;min-height:52px">Decline offer</button></form></div>`:''}</div>`;}).join('');
   return send(res,200,layout('Free Agency',user,`<h1 class="page-title">🤝 Free Agency</h1><p class="lead">Unsigned Pros. <b>${PRO_CONTRACT_FIGHTS} fights · ${PRO_GYM_CUT}% gym cut.</b></p>
   ${myGym?`<form method="post" action="/free-agency/offer" class="card form"><h3>Make offer (${esc(myGym.name)})</h3>
   <label>Pro free agent<select name="fighterId">${freeAgents.map(f=>`<option value="${f.id}">${esc(f.name)} · ${esc(f.division)} · ${f.wins}-${f.losses}-${f.draws}</option>`).join('')}</select></label>${freeAgents.length?'':'<p class="muted">No Pro free agents available to offer right now.</p>'}
   <p><b>Terms are fixed:</b> ${PRO_CONTRACT_FIGHTS} fights · ${PRO_GYM_CUT}% of purse to gym treasury · show/win purse per card.</p>
   <label>Signing bonus $ ${myGym?'(brand cap '+money(gymBrand(myGym).signingCap)+' at '+stars(gymBrand(myGym).stars)+' — Gym Rep raises it)':''}<input name="signing" type="number" value="0" min="0"></label>
   <button class="btn" ${freeAgents.length?'':'disabled'}>Send ${PRO_CONTRACT_FIGHTS}-fight offer</button></form>`:'<div class="card"><p class="muted">Gym owners and admin make offers to Pro free agents. Fighters accept/decline here. Regional newcomers: complete your journey and apply Pro from your dashboard first.</p></div>'}
   <section class="grid"><div class="card"><h3>Market board — Pro free agents first (${freeAgents.length})</h3>${board}</div><div>${offers||empty('🤝','No offers yet','Offers appear here.')}</div></section>`));
  }
  if(p==='/free-agency/offer'&&req.method==='POST'){const me=fighterOf(user);const b=await body(req);
   const myGym=db.gyms.find(g=>g.ownerFighterId===me?.id);const gym=myGym||(user.isAdmin?db.gyms.find(g=>g.id===+b.gymId&&!g.local):null);
   if(!gym)return errPage(res,user,'Gym owner or admin only.','/free-agency');
   const f=db.fighters.find(x=>x.id===+b.fighterId&&!x.retired);if(!f)return errPage(res,user,'Fighter not found.','/free-agency');
   if(f.auctionPool||f.auctionPendingGym)return errPage(res,user,f.name+' is in the Christmas silent auction — no free-agency offers. Official gym owners bid at /auction — first $5,000 max claims instantly.','/auction');
   if(!isProFreeAgent(f))return errPage(res,user,f.pro?f.name+' is not a Pro free agent right now ('+proStatusLabel(f)+').':f.name+' is still Regional — they complete the Regional journey and apply to become Pro before signing.','/free-agency');
   if(gymRosterFull(gym))return errPage(res,user,gym.name+' roster is FULL ('+GYM_ROSTER_MAX+' max — owner + one signed fighter). No open spot.','/free-agency');
   const signing=Math.max(0,+b.signing||0);
   const brand=gymBrand(gym);
   if(signing>brand.signingCap)return errPage(res,user,'Signing bonus over '+gym.name+' brand cap: '+stars(brand.stars)+' gyms can offer up to '+money(brand.signingCap)+'. Build Gym Rep (wins, roster star power, fans, facilities, sponsor, retention) to raise the cap.','/free-agency');
   if(signing>(gym.treasury||0))return errPage(res,user,'Signing bonus is more than '+gym.name+' treasury ('+money(gym.treasury)+').','/free-agency');
   db.offers=db.offers||[];db.offers.push({id:nid(),gymId:gym.id,fighterId:f.id,fights:PRO_CONTRACT_FIGHTS,cut:PRO_GYM_CUT,signing,status:'open',at:new Date().toISOString()});
   wire(`🤝 FREE AGENCY — ${gym.name} offered Pro free agent ${f.name} a ${PRO_CONTRACT_FIGHTS}-fight contract (${PRO_GYM_CUT}% purse to gym treasury${signing?', '+money(signing)+' signing bonus':''}).`);await saveCritical();return redirect(res,'/free-agency');}
  if(p==='/free-agency/respond'&&req.method==='POST'){const me=fighterOf(user);if(!me)return redirect(res,'/create-fighter');const b=await body(req);
   if(b.action!=='accept'&&b.action!=='decline')return errPage(res,user,'Pick Accept or Decline — nothing was changed.','/free-agency');
   const o=(db.offers||[]).find(x=>x.id===+b.id&&x.fighterId===me.id&&x.status==='open');if(!o)return errPage(res,user,'Offer not found.','/free-agency');
   const gym=db.gyms.find(g=>g.id===o.gymId);
   if(b.action==='accept'){
     if(!gym)return errPage(res,user,'That gym no longer exists. Nothing changed.','/free-agency');
     if(!isProFreeAgent(me))return errPage(res,user,'You are not a Pro free agent right now ('+proStatusLabel(me)+'). Nothing changed.','/free-agency');
     if(gymRosterFull(gym,me.id))return errPage(res,user,gym.name+' roster is FULL ('+GYM_ROSTER_MAX+' max — owner + one signed fighter). Nothing changed.','/free-agency');
     if((o.signing||0)>(gym.treasury||0))return errPage(res,user,gym.name+' treasury cannot cover the signing bonus anymore. Nothing changed.','/free-agency');
     o.status='accepted';signFighterToGym(me,gym,'free-agency',{signingBonus:o.signing||0,detail:'Accepted a free-agency offer'});
     addFans(me,Math.round(gymBrand(gym).stars*10),{activity:true}); /* brand exposure on signing */
     if(o.signing){gym.treasury=(gym.treasury||0)-o.signing;me.purse=(me.purse||0)+o.signing;}
     for(const other of db.offers)if(other!==o&&other.fighterId===me.id&&other.status==='open')other.status='closed';
     await saveCritical();return redirect(res,'/celebration/'+me.contract.celebrationId);}
   else o.status='declined';
   await saveCritical();return redirect(res,'/free-agency');}
  if(p==='/schedule'){return send(res,200,layout('League Schedule',user,schedulePageHtml(user)));}
  if(p==='/league'){
   return send(res,200,layout('League',user,`<h1 class="page-title">👑 The League</h1>
   <div class="card"><h3>🗓️ 4 Seasons × 6 Weeks — ${esc(leagueScheduleInfo().label)}</h3>
   <p>Lock 6 PM CT · bell 8 PM CT · Wed + Sat.</p>
   <p><a class="btn small" href="/schedule">Full schedule — all 24 fight weeks, Wed + Sat</a></p>
   <p class="muted">Careers 6 months = 4 seasons. No injuries, no random suspensions, fatigue only.</p></div>
   <section class="grid">
   <div class="card"><h3>🏟️ Inaugural Invitational</h3><p>$20k / $20k. Top 4 earn a gym.</p></div>
   <div class="card"><h3>📝 Pro Draft Auction</h3><p><b>2 points per open roster spot</b>, +1 bid increments, up to 2 protections. Roster cap <b>2 per gym</b> — owner + one signed fighter.</p>
   ${db.draftLots.length?db.draftLots.slice(-8).map(l=>`<div class="slotrow"><span>${esc(l.fighterName)}</span><b>${l.currentBid} pts · ${esc(l.status)}</b></div>`).join(''):'<p class="muted">No lots open yet. Draft follows gym establishment.</p>'}</div>
   <div class="card"><h3>🤝 Founding Sponsors</h3><p>One per club. <a href="/sponsors">Sponsor Wars →</a></p>
   ${SPONSORS.map(s=>`<div class="slotrow"><span><b>${s.name}</b> · ${s.tendency}</span><span class="muted">${s.boost}</span></div>`).join('')}</div>
   <div class="card gold"><h3>⬆️ Regional → Pro</h3><p>${REGIONAL_JOURNEY_BOUTS} Regional bouts + ${REGIONAL_JOURNEY_WINS} win → apply Pro.</p></div>
   <div class="card"><h3>🔁 Career &amp; Retirement</h3><p>6 months. Retire, remake next-gen.</p></div>
   </section><section class="card"><h2>🗄️ Past Cards &amp; Results</h2><p class="muted">Every finished card and result lives in the Archive, replays included.</p><p><a class="btn" href="/archive">Open Archive</a> <a class="btn ghost" href="/archive?view=results">All Results</a></p></section>
   <section class="card"><h2>📣 League Wire</h2><div class="quick-actions">${['','RESULT','CALLOUT','CARD','GYM','SIGNING','TITLE'].map(c=>`<a class="btn small${(url.searchParams.get('wire')||'')===c?'':' ghost'}" href="/league${c?'?wire='+c:''}">${c||'ALL'}</a>`).join('')}</div>${wireFeed(20,['RESULT','CALLOUT','CARD','GYM','SIGNING','TITLE'].includes(url.searchParams.get('wire'))?url.searchParams.get('wire'):null)}</section>${rivalriesHtml()}`));
  }

  /* auth */
  if(p==='/signup'&&req.method==='GET')return send(res,200,layout('Join Free',user,`<div class="auth-split"><div class="auth-art">${pixelSVG({name:'Fighter',build:'Chunky',look:{skin:'#8a5527',hairStyle:'short',hairColor:'#14141c',kit:'#c8102e',gloves:'#111318',tattoo:'wings'}},220)}<h2>Your fighter.<br>Your gym.<br>Your legacy.</h2><div class="chips">${chip('Founding class','gold')}${chip(foundingSlotsLeft()+' founding spots OPEN','red')}</div></div><div class="card hero-card"><p class="eyebrow">Founding class open</p><h1>Join UVC</h1>
   ${onboardSteps()}
   <p><a class="btn discord huge" href="/auth/discord">Continue with Discord</a></p>
   <p class="cta-note">Fastest way in. No password to create.</p>
   <div class="divider">or sign up with email</div>
   <form method="post" class="form"><label>Your name<input name="name" required autocomplete="name"></label>
   <label>Email<input name="email" type="email" required autocomplete="email"></label>
   <label>Password<input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
   <label>Discord username — mandatory<input name="discord" required placeholder="yourname"></label><input type="hidden" name="ref" value="${esc(refFromReq(req))}">
   <p class="muted">No Discord synced, no fighter. One Discord, one active fighter.</p>
   <button class="btn big" style="width:100%">Create account with email — free</button></form></div></div>`));
  if(p==='/signup'&&req.method==='POST'){
   const b=await body(req),email=(b.email||'').toLowerCase().trim(),discord=(b.discord||'').trim().replace(/^@/,'');
   if(!b.name||!email||!b.password||!discord)return errPage(res,null,'Fill in every box, including your Discord username. Or tap Continue with Discord and skip the form.','/signup');
   if(db.users.some(u=>u.email===email))return errPage(res,null,'That email already has an account. Log in instead, or continue with Discord.','/login');
   if(db.users.some(u=>u.discord.toLowerCase()===discord.toLowerCase()))return errPage(res,null,'That Discord already has a fighter. Log in with that Discord to reach it. One Discord, one fighter.','/signup');
   const salt=crypto.randomBytes(16).toString('hex');
   const u={id:nid(),name:b.name.trim(),email,discord,salt,pw:hashPw(b.password,salt),
     isAdmin:email===ADMIN_EMAIL||discord.toLowerCase()===ADMIN_DISCORD,createdAt:new Date().toISOString()};
   db.users.push(u);creditInvite(u,refFromReq(req,b));audit(u.email,'signup');await saveCritical();return redirect(res,'/create-fighter',cookie(u));
  }
  if(p==='/login'&&req.method==='GET')return send(res,200,layout('Log in',user,`<div class="card narrow hero-card"><p class="eyebrow">Welcome back, fighter</p><h1>Log in</h1>${onboardSteps()}<p><a class="btn discord huge" href="/auth/discord">Continue with Discord</a></p><p class="cta-note">Same Discord you signed up with takes you straight to your fighter.</p><div class="divider">or email</div>
   <form method="post" class="form"><label>Email<input name="email" type="email" required></label>
   <label>Password<input name="password" type="password" required></label><button class="btn big">Log in</button></form>
   <p class="muted">New here? <a href="/signup">Join free</a> · <a href="/auth/discord">Continue with Discord</a></p></div>`));
  if(p==='/login'&&req.method==='POST'){
   const b=await body(req),u=db.users.find(x=>x.email===(b.email||'').toLowerCase().trim());
   if(!u||!u.pw||hashPw(b.password||'',u.salt)!==u.pw)return errPage(res,null,'Email or password did not match. Check both and try again, or continue with Discord.','/login');
   return redirect(res,'/dashboard',cookie(u));
  }
  if(p==='/logout'&&req.method==='POST')return redirect(res,'/',{'Set-Cookie':'uvc_session=; Path=/; Max-Age=0'});
  if(p==='/auth/discord'){
   const id=process.env.DISCORD_CLIENT_ID;
   if(!id)return send(res,200,layout('Discord sign-in',user,`<div class="card narrow"><h1>Discord sign-in</h1>
    <p>Discord sync is mandatory. One Discord, one fighter.</p>
    <p><a class="btn" href="/signup">Sign up with your Discord username</a></p></div>`));
   const state=crypto.randomBytes(8).toString('hex');
   return redirect(res,`https://discord.com/oauth2/authorize?client_id=${id}&response_type=code&scope=identify&state=${state}&redirect_uri=${encodeURIComponent(process.env.DISCORD_REDIRECT_URI||'')}`,
     {'Set-Cookie':`uvc_oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600`});
  }
  if(p==='/auth/discord/callback'){
   const code=url.searchParams.get('code');
   if(!code||!process.env.DISCORD_CLIENT_SECRET)return errPage(res,null,'Discord sign-in was cancelled, so nothing was created. Tap Continue with Discord to try again.','/signup');
   try{
    const tok=await(await fetch('https://discord.com/api/oauth2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({client_id:process.env.DISCORD_CLIENT_ID,client_secret:process.env.DISCORD_CLIENT_SECRET,grant_type:'authorization_code',code,redirect_uri:process.env.DISCORD_REDIRECT_URI})})).json();
    const me=await(await fetch('https://discord.com/api/users/@me',{headers:{Authorization:`Bearer ${tok.access_token}`}})).json();
    if(!me.username)throw new Error('no discord user');
    const knownIds=new Set(db.users.map(x=>x.id));const u=mergeDiscordUser(me);if(!knownIds.has(u.id))creditInvite(u,refFromReq(req));
    audit(u.email,'discord login linked @'+me.username);
    await saveCritical();return redirect(res,fighterOf(u)?'/dashboard':'/create-fighter',cookie(u));
   }catch(e){return errPage(res,null,'Discord sign-in did not go through. Tap Continue with Discord to try again, or sign up with email and your Discord username.','/signup');}
  }


  /* Google Drive OAuth helper (admin only; refresh token shown once, never logged/stored) */
  const driveRedirectUri=req=>process.env.GOOGLE_DRIVE_REDIRECT_URI||
    `${(req.headers['x-forwarded-proto']||'http').split(',')[0]}://${req.headers.host}/auth/google-drive/callback`;
  if(p==='/admin/drive-connect'){
   if(!user)return redirect(res,'/login');
   if(!user.isAdmin)return send(res,403,layout('Drive connect',user,'<div class="card narrow"><h1>Admin/Founder only</h1></div>'));
   const redirectUri=driveRedirectUri(req);
   if(req.method==='POST'){
     const b=await body(req);
     const clientId=(b.clientId||DRIVE_CLIENT_ID).trim(),clientSecret=(b.clientSecret||DRIVE_CLIENT_SECRET).trim();
     if(!clientId||!clientSecret)return errPage(res,user,'Client ID and secret required (or set them in Render env first).','/admin/drive-connect');
     const state=crypto.randomBytes(16).toString('hex');
     globalThis.__uvcDriveOAuth={state,clientId,clientSecret,exp:Date.now()+10*60e3};
     const auth='https://accounts.google.com/o/oauth2/v2/auth?'+new URLSearchParams({
       client_id:clientId,redirect_uri:redirectUri,response_type:'code',
       scope:'https://www.googleapis.com/auth/drive.appdata',access_type:'offline',prompt:'consent',state});
     return redirect(res,auth);
   }
   return send(res,200,layout('Drive connect',user,`<div class="card hero-card"><p class="eyebrow">Free persistence workaround</p>
   <h1>☁️ Connect Google Drive</h1>
   <p class="lead">Stores <code>uvc-state.json</code> in your Drive app folder so fighters survive Render restarts/redeploys. Free, but snapshot-based: last write wins, not a real database.</p>
   <p>Status: <b>${driveConfigured()?'configured':'not configured'}</b>${driveConfigured()?` · last sync ${esc(driveSync.lastOk||'not yet')}${driveSync.error?` · error ${esc(driveSync.error)}`:''}`:''} · check <a href="/health">/health</a></p>
   <h2>1. Google Cloud setup (one time)</h2><ol class="rules">
   <li>Go to <a href="https://console.cloud.google.com/" target="_blank" rel="noopener">Google Cloud Console</a>, create/select a project (e.g. United Virtual Combat).</li>
   <li>APIs &amp; Services → Library → enable <b>Google Drive API</b>.</li>
   <li>OAuth consent screen: External, app name United Virtual Combat, your email. Add yourself as a <b>Test user</b>. Scope: <code>.../auth/drive.appdata</code> (hidden app folder; fallback scope <code>drive.file</code> also works).</li>
   <li>Credentials → Create credentials → OAuth client ID → <b>Web application</b>.</li>
   <li>Authorized redirect URI, exactly: <code>${esc(redirectUri)}</code></li>
   <li>Copy the Client ID and Client secret.</li></ol>
   <h2>2. Authorize here</h2>
   <p class="muted">Paste them below (kept in server memory only for this handshake, never logged or saved), approve Drive access, and this page shows your refresh token <b>once</b>.</p>
   <form method="post" class="form"><label>Google Client ID<input name="clientId" value="${esc(DRIVE_CLIENT_ID)}" autocomplete="off"></label>
   <label>Google Client secret<input name="clientSecret" type="password" placeholder="${DRIVE_CLIENT_SECRET?'set in env — leave blank to use it':''}" autocomplete="off"></label>
   <button class="btn big">Authorize Google Drive</button></form>
   <h2>3. Paste into Render</h2><p>Web service → Environment, add all three, save and deploy:</p>
   <pre>GOOGLE_DRIVE_CLIENT_ID=...
GOOGLE_DRIVE_CLIENT_SECRET=...
GOOGLE_DRIVE_REFRESH_TOKEN=... (shown once after authorize)</pre>
   <p class="muted">Then verify <code>/health</code> shows <code>"db":"drive"</code> and <code>driveSync.lastOk</code> updates after a signup/practice. Keep using Admin → Export backup before wipes. Note: if the OAuth app stays in Testing mode, Google refresh tokens can expire after 7 days — publish the consent screen (In production) for a durable token.</p>
   </div>`));
  }
  if(p==='/auth/google-drive/callback'){
   if(!user)return redirect(res,'/login');
   if(!user.isAdmin)return send(res,403,layout('Drive connect',user,'<div class="card narrow"><h1>Admin/Founder only</h1></div>'));
   const code=url.searchParams.get('code'),state=url.searchParams.get('state');
   const pending=globalThis.__uvcDriveOAuth;
   if(url.searchParams.get('error')||!code)return errPage(res,user,'Google authorization was cancelled or failed.','/admin/drive-connect');
   if(!pending||pending.state!==state||pending.exp<Date.now())
     return errPage(res,user,'Authorization session expired. Start again from Drive connect.','/admin/drive-connect');
   globalThis.__uvcDriveOAuth=null;
   try{
     const r=await fetch(DRIVE_TOKEN_URL,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
       body:new URLSearchParams({client_id:pending.clientId,client_secret:pending.clientSecret,code,
         grant_type:'authorization_code',redirect_uri:driveRedirectUri(req)})});
     const j=await r.json().catch(()=>({}));
     if(!r.ok||!j.refresh_token)throw new Error(j.error_description||j.error||('token exchange '+r.status)+
       (j.access_token?' — no refresh token returned; revoke app access in Google Account and retry with prompt=consent':''));
     return send(res,200,layout('Drive connected',user,`<div class="card hero-card"><h1>✅ Drive authorized</h1>
     <p>Copy these into <b>Render → Environment</b> now. The refresh token is shown <b>once</b> here and is not stored or logged by the server.</p>
     <pre>GOOGLE_DRIVE_CLIENT_ID=${esc(pending.clientId)}
GOOGLE_DRIVE_CLIENT_SECRET=(the secret you just used)
GOOGLE_DRIVE_REFRESH_TOKEN=${esc(j.refresh_token)}</pre>
     <p>Save in Render, let it deploy, then check <a href="/health">/health</a> for <code>"db":"drive"</code>. Treat the refresh token like a password: never chat, repo, or screenshots.</p>
     <p><a class="btn" href="/admin">Back to Control Room</a></p></div>`));
   }catch(e){return errPage(res,user,'Drive token exchange failed: '+e.message,'/admin/drive-connect');}
  }

  const protectedPaths=['/dashboard','/create-fighter','/practice','/spar','/train','/walkon','/approach','/apply-gym','/apply-pro','/retire','/admin','/admin/drive-connect'];
  if(!user&&protectedPaths.includes(p))return redirect(res,'/login');

  /* fighter creation wizard */
  if(p==='/create-fighter'&&req.method==='GET'){
   if(fighterOf(user))return redirect(res,'/dashboard');
   const attrInputs=Object.entries(ATTRS).map(([g,list])=>`<fieldset><legend>${g}</legend>${list.map(a=>`
     <div class="stepper-row"><span>${a}</span><div class="stepper"><button type="button" data-step="-1">−</button>
     <input name="attr_${a}" value="30" min="10" max="60" readonly><button type="button" data-step="1">+</button></div></div>`).join('')}</fieldset>`).join('');
   return send(res,200,layout('Create Fighter',user,`<div class="card hero-card"><p class="eyebrow">Fighter creation · Discord @${esc(user.discord)} synced</p>
   <h1>Create your fighter</h1><div class="wizard-steps"><span class="on">1 Identity</span><span class="on">2 Frame</span><span class="on">3 Fighter Studio</span><span class="on">4 Attributes</span><span>5 Sign</span></div><p class="lead">One account, one active fighter. You start at The Local Gym, Regional circuit.</p>
   <form method="post" id="wizard" class="form">
   <div class="wizard-grid"><div>
   <label>Fighter name<input name="name" required placeholder="Your fighter name"></label>
   <label>Division<select name="division" id="division">${DIVISIONS.map(d=>`<option>${d}</option>`).join('')}</select></label>
   <label>Style archetype<select name="style">${Object.keys(STYLES).map(s=>`<option>${s}</option>`).join('')}</select></label>
   <label>Build<select name="build"><option>Slim</option><option selected>Athletic</option><option>Chunky</option></select></label>
   <div class="stepper-row"><span>Height (in)</span><div class="stepper"><button type="button" data-step="-1">−</button><input name="height" id="height" value="70" readonly><button type="button" data-step="1">+</button></div></div>
   <div class="stepper-row"><span>Reach (in)</span><div class="stepper"><button type="button" data-step="-1">−</button><input name="reach" id="reach" value="71" readonly><button type="button" data-step="1">+</button></div></div>
   <div class="stepper-row"><span>Fight weight (lb)</span><div class="stepper"><button type="button" data-step="-1">−</button><input name="weight" id="weight" value="155" readonly><button type="button" data-step="1">+</button></div></div>
   <p class="muted" id="frame-note">Realistic class limits enforced. Taller/longer helps range, costs footwork and gas. Heavier helps power, costs speed.</p>
   <h3>🎨 Fighter Studio</h3>
   <label>Skin tone</label>${lookSwatches('skin',LOOK.skin[0])}
   <label>Hair style<select name="hairStyle">${LOOK.hairStyle.map(h=>`<option value="${h}">${LOOK_LABELS.hairStyle[h]||h}</option>`).join('')}</select></label>
   <label>Hair color</label>${lookSwatches('hairColor',LOOK.hairColor[0])}
   <label>Kit color</label>${lookSwatches('kit',LOOK.kit[0])}
   <label>Gloves</label>${lookSwatches('gloves',LOOK.gloves[0])}
   <label>Tattoo<select name="tattoo">${LOOK.tattoo.map(t=>`<option value="${t}">${LOOK_LABELS.tattoo[t]||t}</option>`).join('')}</select></label>
   </div><div class="studio"><canvas id="pixelCanvas" width="224" height="304"></canvas><p class="muted">Premium 2D pixel fighter · live preview</p>
   <h3>Attributes <span class="muted">(25 · <span id="points-left">60</span> points to allocate)</span></h3>
   <p class="muted">Base 30 everywhere. Spend 60 points, max 60 per attribute at creation. Archetype boosts apply on top. Cap 99 career.</p>
   ${attrInputs}</div></div>
   <button class="btn big">Sign fighter — start at The Local Gym</button></form></div>
   <script>window.UVC_FRAME=${JSON.stringify(FRAME)};</script>`));
  }
  if(p==='/create-fighter'&&req.method==='POST'){
   if(fighterOf(user))return redirect(res,'/dashboard');
   const b=await body(req),division=DIVISIONS.includes(b.division)?b.division:DIVISIONS[1],fr=FRAME[division];
   const clamp=(v,[lo,hi])=>Math.max(lo,Math.min(hi,Math.round(+v||lo)));
   const height=clamp(b.height,fr.h),reach=clamp(b.reach,fr.r),weight=clamp(b.weight,fr.w);
   const style=STYLES[b.style]?b.style:'Hybrid/Counter';
   let spent=0;const attrs={};
   for(const a of ALL_ATTRS){const v=Math.max(10,Math.min(60,Math.round(+b['attr_'+a]||30)));attrs[a]=v;spent+=Math.max(0,v-30);}
   if(spent>60)return errPage(res,user,`Attribute allocation over by ${spent-60} points. 60 max at creation.`,'/create-fighter');
   for(const[a,boost]of Object.entries(STYLES[style].boost))attrs[a]=Math.min(STYLES[style].cap,attrs[a]+boost);
   // frame tradeoffs
   const tall=height-(fr.h[0]+fr.h[1])/2,heavy=weight-(fr.w[0]+fr.w[1])/2;
   attrs['Punch Technique']+=Math.round(tall*0.4);attrs.Footwork-=Math.round(tall*0.4);
   attrs['Punch Power']+=Math.round(heavy*0.08);attrs.Endurance-=Math.round(heavy*0.06);
   const climbCap=STYLES[style].cap-CAREER_PHASES[0].capOffset;
   for(const a of ALL_ATTRS)attrs[a]=Math.max(5,Math.min(climbCap,attrs[a])); /* no maxing at creation */
   const generation=db.fighters.filter(x=>x.userId===user.id&&x.retired).length+1;
   const founding=generation===1&&foundingCount(division)<5; /* next-gen never re-takes a founding spot */
   const f={id:nid(),userId:user.id,name:(b.name||'Fighter').trim().slice(0,40),division,style,build:normalizeBuild(b.build),
     height,reach,weight,baseWeight:weight,attrs,ovr:ovrOf(attrs,style),ovrRaw:ovrProgress(attrs,style).raw,wins:0,losses:0,draws:0,amateurWins:0,amateurLosses:0,amateurDraws:0,proWins:0,proLosses:0,proDraws:0,elo:1000,streak:0,fxp:0,purse:0,careerEarnings:0,
     gymId:1,founding,generation,retired:false,pro:false,freeAgent:false,reputation:0,legacyRep:0,fans:0,peakFans:0,lastActiveAt:new Date().toISOString(),energy:100,energyUpdatedAt:Date.now(),credits:1,lastCreditAt:Date.now(),approach:{pace:'Balanced',range:'Mixed',grappling:'Opportunistic'},
     look:{skin:LOOK.skin.includes(b.skin)?b.skin:LOOK.skin[0],hairStyle:LOOK.hairStyle.includes(b.hairStyle)?b.hairStyle:'short',
       hairColor:LOOK.hairColor.includes(b.hairColor)?b.hairColor:LOOK.hairColor[0],kit:LOOK.kit.includes(b.kit)?b.kit:LOOK.kit[0],
       gloves:LOOK.gloves.includes(b.gloves)?b.gloves:LOOK.gloves[0],tattoo:LOOK.tattoo.includes(b.tattoo)?b.tattoo:'none'},
     trainDay:null,trainCount:0,lastPracticeDay:null,createdAt:new Date().toISOString()};
   db.fighters.push(f);wire(generation>1?`🥊 ${f.name} — next generation (gen ${generation}) starts REGIONAL at The Local Gym, ${division}, ${style}. The journey runs again: ${REGIONAL_JOURNEY_BOUTS} Regional bouts and ${REGIONAL_JOURNEY_WINS} win, then apply Pro. Discord @${user.discord}.`:`🥊 ${f.name} signed ${founding?'as a Founding Class fighter':''} — ${division}, ${style}. Discord @${user.discord}.`);
   discordEvent('fighter_created',f,`🥊 REGIONAL MARKET SIGNING — ${f.name} (@${user.discord}) signed ${founding?'as a Founding Class fighter ':''}in ${division}, ${style}. Welcome to United Virtual Combat!`,[],{ovr:f.ovr,nickname:nicknameFor(f)});audit(user.email,'create fighter '+f.name);await saveCritical();return redirect(res,'/dashboard');
  }

  if(p==='/dashboard'){
   const f=fighterOf(user);
   if(!f)return send(res,200,layout('Dashboard',user,`<div class="card narrow hero-card"><h1>Welcome, ${esc(user.name)}</h1>
     <p>Discord synced: <b>@${esc(user.discord)}</b>. ${db.fighters.some(x=>x.userId===user.id&&x.retired)?'Your legacy fighter is retired. Remake a next-generation fighter on the same Discord.':'Now create your one fighter.'}</p>
     ${onboardSteps()}<p><a class="btn huge" href="/create-fighter">Create my fighter</a></p><p class="cta-note">Name, division, style. About a minute, then you are in the Regional market.</p>${syncPanel(user,null)}</div>`));
   // training credits (ex-dev credits): free 1 per 6h
   const elapsed=Date.now()-(f.lastCreditAt||Date.now()),earned=Math.floor(elapsed/(6*3600e3));
   if(earned>0){if((f.credits||0)<10)f.credits=Math.min(10,(f.credits||0)+earned);f.lastCreditAt=Date.now();saveDB();} /* refill tops up TO the 10 cap only — gift credits stacked over cap are never clamped away */
   const today=chicagoDay(),practiced=f.lastPracticeDay===today;
   const trainUsed=f.trainDay===today?f.trainCount||0:0,trainLeft=Math.max(0,3-trainUsed),trainExtraUsed=Math.max(0,trainUsed-3),gym=gymOf(f),myGym=db.gyms.find(g=>!g.local&&g.ownerFighterId===f.id)||null;
   const road=Math.min(100,Math.round((f.purse||0)/75000*100));const regWin=regionalWindow(),regUsed=f.lastRegionalDay===regWin.key;
   const journey=regionalJourney(f),proApp=(db.proApplications||[]).find(a=>a.fighterId===f.id&&a.status==='pending');
   return send(res,200,layout('My Fighter',user,`${gymClaimStepsHtml(f)}${unseenCelebrationHtml(f)}${nextMoveHtml(user)}${milestoneStripHtml(f)}
   <section class="hero dash"><div class="fighter-hero">${pixelSVG(f,240)}${ovrRing(f)}<b class="fighter-name">${esc(f.name)}</b><span class="fighter-meta">${esc(f.division)} · ${esc(f.style)}</span>
   <span class="fighter-meta muted">${Math.floor(f.height/12)}'${f.height%12}" · ${f.reach}" reach · ${f.weight} lb · ${esc(normalizeBuild(f.build))}</span></div>
   <div><p class="eyebrow">${phaseOf(f)} · ${f.founding?'Founding Class · ':''}${esc(gym.name)} ${stars(gym.reputation)}</p>
   <h1 class="dash-name">${esc(f.name)}</h1>
   <div class="statgrid"><div class="mini"><b>${f.ovr}</b><span>OVR</span></div><div class="mini"><b>${proRecordOf(f)}</b><span>Pro Record</span></div><div class="mini"><b>${amateurRecordOf(f)}</b><span>Amateur Record</span></div>
   <div class="mini"><b>${f.elo||1000}</b><span>Rating</span></div><div class="mini"><b>${f.fxp||0}</b><span>FXP</span></div>
   <div class="mini"><b>${money(f.purse)}</b><span>Purse bank</span></div><div class="mini"><b>${f.energy??100}%</b><span>Energy</span></div><div class="mini"><b>${f.reputation||0}</b><span>Rep heat · ${esc(repTier(f).name)}</span></div><div class="mini"><b>${f.fans||0}</b><span>Fans · peak ${f.peakFans||f.fans||0}</span></div></div>
   <div class="chips">${chip(phaseOf(f),'gold')}${celebrationBadgesHtml(f)}${f.founding?chip('Founding Class','red'):''}${chip(esc(f.division))}${chip(esc(f.style))}</div>
   <div class="quick-actions"><a class="btn" href="#training">🏋️ Train (${trainLeft} free left${trainLeft<=0&&f.credits>0?' + '+f.credits+' credit extra':''})</a><a class="btn ghost" href="#gym-sparring">🥊 Spar / practice</a><a class="btn ghost" href="/card">🥊 Card</a><a class="btn ghost" href="/callouts">🎤 Callouts</a></div>
   <label class="dash-jump"><b>Manage</b><select data-dash-jump aria-label="Jump to fighter section"><option value="">Pick a section…</option><option value="#training">🏋️ Train</option><option value="#gym-sparring">🥊 Spar / practice</option><option value="#approach">🎯 Approach + promo</option><option value="#fxp-shop">🎲 FXP Shop</option><option value="#attributes">📊 Attributes</option><option value="#history">🥊 History</option><option value="#studio">🎨 Studio</option></select></label>
   ${ovrProgressHtml(f)}
   ${weightHtml(f)}
   <p class="muted">Discord @${esc(user.discord)} · 🔥 Practice streak ${f.streak||0} · Training credits ${f.credits||0} (first 3 sessions/day FREE · 1 credit = 1 extra session past 3 if energy allows · free +1 / 6h, Premium 2 / 4h) · Division rank #${Math.max(1,db.fighters.filter(x=>!x.retired&&x.division===f.division&&(x.elo||1000)>(f.elo||1000)).length+1)}</p>
   <div class="card nextfight"><p class="eyebrow">Next official bout</p><h3>🔥 ${esc(leagueScheduleInfo().label)}</h3><p class="muted">Sat Beef bell <b>${esc(fmtCT(nextSaturdayBell()))}</b> · approaches lock <b>6 PM CT</b>. ${f.pro?'Pro card is the meat — check the Card tab.':regUsed?'Regional walk-on used — resets '+regionalResetText()+'.':'One Regional walk-on available now (resets 5:00 PM CT).'}</p><p><a class="btn small" href="/card">See the card</a> <a class="btn small ghost" href="#training">🏋️ Train first</a></p></div>
   <details class="dash-fold"><summary>${f.pro?'⬆️ Pro status':'🥋 Regional journey'}</summary><div class="card gold"><h3>${f.pro?'⬆️ Professional Fighter':'🥋 Regional Journey → Apply Pro'}</h3>
   <p><b>${esc(proStatusLabel(f))}</b> · ${esc(gym.name)}</p>
   ${f.pro?`<p>${ownsGym(f)?'You own your gym. Signed fighters send '+PRO_GYM_CUT+'% of purse to your treasury for equipment, facilities and reputation. '+(auctionPaused()?'⏸️ Auction resets and resumes '+auctionResumeText()+' — all previous bids wiped, sealed escrow refunded, fresh 12 hours. Official owners only, $500 minimum, first $5,000 max bid wins outright.':'You are an official owner, so bidding is unlocked: first $5,000 max bid at /auction instantly claims a Christmas loser off the board; one fighter at a time, beaten escrow back immediately, leaders settle at the 12-hour close. One fighter per gym.')
     :f.giftedGym&&!f.giftedGymClaimed?'Christmas Card winner — your gym is gifted and a template shell is on standby with the keys ready. Pick a shell below, submit your Name, Logo and Color, and elect your gym specialty yourself — the template forces nothing, the keys are yours: keys hand over on the spot. Use the CLAIM YOUR GYM form below — Step 1 Name, Step 2 Logo, Step 3 Color, Step 4 Specialty — to become an official owner. ⏸️ Auction resets and resumes 12:30 PM CT / 1:30 PM ET — all previous bids wiped and escrow refunded — so claim your keys now; official owners only at resume. One fighter per gym, no free agency.'
     :hasActiveContract(f)?'Tied to '+esc(gym.name)+' for '+contractFightsLeft(f)+' more fight'+(contractFightsLeft(f)===1?'':'s')+'. Show/win purse per card, '+PRO_GYM_CUT+'% to gym treasury, 90% in your pocket toward gym ownership. After fight '+PRO_CONTRACT_FIGHTS+': re-sign or independent market.'
     :f.auctionPool?'You are in the 12-hour silent auction pool. '+(auctionPaused()?'⏸️ Bids are PAUSED — auction resets and resumes '+auctionResumeText()+' with all previous bids wiped and escrow refunded. At resume: first '+money(AUCTION_MAX)+' max bid claims you instantly off the board, owners bid one fighter at a time and beaten escrow returns immediately.':'Official gym owners (keys claimed) are bidding from treasury — first '+money(AUCTION_MAX)+' max bid claims you instantly off the board, owners bid one fighter at a time and beaten escrow returns immediately;')+' Winning bid is your signing bonus on a '+PRO_CONTRACT_FIGHTS+'-fight, '+PRO_GYM_CUT+'%-cut contract. No free agency, no offers to accept — the auction decides.':f.auctionPendingGym?'Auction assigned: your signing bonus is paid and you sign the moment your gym owner claims their keys. '+PRO_CONTRACT_FIGHTS+' fights, '+PRO_GYM_CUT+'% of purse to gym treasury.':'You are on the independent market. Gym owners can offer you a '+PRO_CONTRACT_FIGHTS+'-fight contract. Signed Pros earn show/win purse with '+PRO_GYM_CUT+'% to the gym treasury.'}</p>
   <p><a class="btn small" href="/auction">🔨 Silent Auction</a><a class="btn small ghost" href="/free-agency">🤝 Free Agency</a> <a class="btn small ghost" href="/gyms">🏟️ Gyms</a> <a class="btn small ghost" href="/faq">❓ Pro FAQ</a></p>`
   :`<p>Regional is the newcomer road now. Complete the journey, then apply to become Pro:</p>
   <div class="checklist"><div class="check ${journey.bouts>=REGIONAL_JOURNEY_BOUTS?'done':''}"><span>🥊 Regional walk-on bouts</span><b>${Math.min(journey.bouts,REGIONAL_JOURNEY_BOUTS)} / ${REGIONAL_JOURNEY_BOUTS}</b></div>
   <div class="check ${journey.wins>=REGIONAL_JOURNEY_WINS?'done':''}"><span>🏆 Regional wins</span><b>${Math.min(journey.wins,REGIONAL_JOURNEY_WINS)} / ${REGIONAL_JOURNEY_WINS}</b></div></div>
   ${proApp?'<p>⏳ Pro application pending founder review.</p>'
    :journey.complete?'<form method="post" action="/apply-pro"><button class="btn">⬆️ Apply to Become Pro</button></form>'
    :'<p class="muted">One Regional bout per day (resets 5:00 PM CT). Finish the journey and the Pro application opens here.</p>'}`}</div>
   </details>
   <details class="dash-fold"><summary>⭐ Rep + career</summary>${repTierHtml(f)}${careerTimelineHtml(f)}</details>
   <details class="dash-fold"><summary>🎲 FXP Shop · ${f.fxp||0} FXP</summary>${fxpShopHtml(f)}</details>
   <details class="dash-fold"><summary>🥊 Today + sparring</summary><div class="card"><h3>Today's camp</h3><div class="checklist">
   ${gymSparAccess(f)?`<div class="check ${sparUsedToday(f)>=SPAR_SESSIONS_PER_DAY?'done':''}"><span>🥊 Gym sparring (daily practice)</span><b>${sparUsedToday(f)} / ${SPAR_SESSIONS_PER_DAY} sessions${practiced?' · practice banked ✓':' · first session banks practice'}</b></div>`
   :`<div class="check ${practiced?'done':''}"><span>🥋 Daily practice</span><b>${practiced?'✓ Done':'5 AM reset'}</b></div>`}
   <div class="check ${trainLeft<=0&&!(f.credits>0)?'done':''}"><span>🏋️ <a href="#training">Training sessions — tap to train</a></span><b>${Math.min(trainUsed,3)} / 3 free${trainExtraUsed?' + '+trainExtraUsed+' credit extra':''}${trainLeft<=0&&f.credits>0?' · '+f.credits+' credit extra ready':''}</b></div>
   <div class="check ${f.energy>=100?'done':''}"><span>⚡ Energy ${f.energy??100}%</span><b>${energyText(f)}</b></div>
   <div class="check"><span>🎲 Showdown drafts</span><b>11:30 AM · 6 PM</b></div><div class="check ${f.pro||regUsed?'done':''}"><span>🥊 Regional walk-on (1/day)</span><b>${f.pro?'Pro — Regional is for newcomers':regUsed?'✓ Used · resets '+regionalResetText():'Available · resets 5 PM CT'}</b></div></div></div>
   ${sparringHtml(f)}</details>
   <details class="dash-fold" ${((f.giftedGym&&!f.giftedGymClaimed)||((f.gymEligible||f.earlyGymAdoption)&&!ownsGym(f)))?'open':''}><summary>🏟️ Gym road</summary><div class="card road"><h3>🏟️ Road to Gym Ownership ${f.giftedGym?'— <span class="gold-text">🎄 GIFTED GYM!</span>':f.gymEligible?'— <span class="gold-text">ELIGIBLE!</span>':''}</h3>
   ${f.giftedGym&&!f.giftedGymClaimed?'<p><b>🔑 You won on the Christmas Card — a template gym is on standby with your keys ready.</b> Pick a shell, submit your Name, Logo and Color below and elect your specialty yourself — template is only a shell, the keys are yours — and the keys hand over instantly: no $75,000 purse gate, nothing reserved from your purse, $50,000 founding treasury inside.</p>':''}
   <div class="bar big-bar"><i data-w="${road}"></i></div><p class="muted">${money(f.purse)} of ${money(75000)} earned gate (${road}%)${f.giftedGym?' · gate waived for your gifted gym':''}</p>
   ${((f.giftedGym&&!f.giftedGymClaimed)||((f.gymEligible||f.earlyGymAdoption)&&!ownsGym(f)))?`<form method="post" action="/apply-gym" class="form claim-form" id="claim-gym">
     <h3>🔑 CLAIM YOUR GYM — customize it here</h3>
     <p><b>Four steps and the keys are yours:</b> Step 1 Name · Step 2 Logo · Step 3 Color · Step 4 Specialty. Then tap the big button.</p>
     <label>Template shell (optional — keys ready, specialty is yours to elect)<select name="templateKey">${availableGymTemplates().map(t=>`<option value="${t.key}">${t.logo} ${esc(t.templateName)} — open shell, no specialty forced</option>`).join('')||'<option value="">All '+GYM_TEMPLATES.length+' shells claimed — standard shell</option>'}</select></label>
     <label>Step 1 — Gym Name<input name="gymName" required maxlength="50" placeholder="Type your gym name here"></label>
     <label>Step 2 — Logo (pick one)<select name="logo">${GYM_LOGOS.map(l=>`<option>${l}</option>`).join('')}</select></label>
     <label>Step 3 — Color (tap the color box)<input type="color" name="color" value="#f5c542"></label>
     <label>Step 4 — Specialty / strength (your call — changeable later)<select name="specialty" required><option value="" disabled selected>Elect your specialty — keys are yours</option>${GYM_SPECIALTIES.map(s=>`<option>${s}</option>`).join('')}</select></label>
     <button class="btn huge" style="width:100%;min-height:64px">${f.giftedGym&&!f.giftedGymClaimed?'🔑 SUBMIT — HAND ME THE KEYS':'Apply to Own a Gym'}</button></form>`:''}
   ${myGym?`<form method="post" action="/gym-specialty" class="form"><h3>🔑 ${esc(myGym.logo||'🏟️')} ${esc(myGym.name)} — your keys, your direction</h3>
     <p class="muted">Current specialty <b>${esc(myGym.specialty)}</b> · Facilities: ${esc((myGym.facilities||[]).join(', '))}. The template was only a shell — elect a new specialty/strength anytime and facilities + training bonus follow your election.</p>
     <label>Elect gym specialty<select name="specialty" required>${GYM_SPECIALTIES.map(s=>`<option ${s===myGym.specialty?'selected':''}>${s}</option>`).join('')}</select></label>
     <button class="btn small">Change my gym specialty</button></form>`:''}
   ${myGym?gymUpgradesHtml(myGym,f):(!gym.local?gymUpgradesHtml(gym,f):'')}</div></details>
   <div class="actions">
   ${gymSparAccess(f)?.partners.length?`<a class="btn" href="#gym-sparring">🥊 Gym sparring — daily practice (${sparUsedToday(f)}/${SPAR_SESSIONS_PER_DAY} today)</a>`
   :`<form method="post" action="/practice"><button class="btn" ${practiced?'disabled':''}>${practiced?'✓ Practice done — resets 5 AM CST':gymSparAccess(f)?'🥋 Solo practice (no gym partner yet)':'🥋 Daily practice'}</button></form>`}
   <form method="post" action="/walkon"><button class="btn red" ${f.pro||regUsed?'disabled':''}>${f.pro?'⬆️ Pro — no Regional walk-ons':regUsed?'✓ Regional done — resets '+regionalResetText():'🥊 Regional walk-on bout (1/day)'}</button></form>
   </div>
   ${xmasTrainingHtml(f)}
   <details class="dash-fold" open><summary>🏋️ Train · ${trainLeft} free left</summary><form method="post" action="/train" class="card" id="training"><h3>🏋️ TRAIN — ${trainLeft} free session${trainLeft===1?'':'s'} left today${trainLeft<=0&&f.credits>0?' · 🎟️ '+f.credits+' credit extra ready':''}${trainingMultiplierFor(f)>1?' · 🎄 2.5X ON':''}</h3>
   <p class="sub-tight">⭐ Core skills count triple toward OVR. First 3 sessions free.</p>
   ${f.lastTraining?.weightAfter!=null?`<p>✅ Last session: <b>${esc(f.lastTraining.attribute)}</b> ${f.lastTraining.weightBefore} → <b>${f.lastTraining.weightAfter} lb</b> · strength ${(f.lastTraining.strengthMod>0?'+':'')+f.lastTraining.strengthMod} · cardio ${(f.lastTraining.cardioMod>0?'+':'')+f.lastTraining.cardioMod} in the cage${f.lastTraining.ovrAfter!=null?' · OVR <b>'+f.lastTraining.ovrBefore+' → '+f.lastTraining.ovrAfter+'</b>':''}.</p>`:f.lastTraining?`<p>✅ Last session: <b>${esc(f.lastTraining.attribute)}</b>${f.lastTraining.core?' ⭐ core (triple OVR weight)':''} ${f.lastTraining.gain?'+'+f.lastTraining.gain+' → '+f.lastTraining.value+'/'+attrCapOf(f)+(f.lastTraining.fxpBoost?' (incl. FXP training boost)':'')+(f.lastTraining.mult>1?' · 🎄 2.5x Christmas bonus applied':''):f.lastTraining.progress!=null?'progress banked '+Math.round(f.lastTraining.progress*100)+'% toward +1 ('+esc(f.lastTraining.phase||'')+' gain rate) — next session crosses it':'(progress banked)'}${f.lastTraining.extraSession?' · 🎟️ credit extra session':''}${f.lastTraining.ovrAfter!=null?` · OVR <b>${f.lastTraining.ovrBefore} → ${f.lastTraining.ovrAfter}</b> (raw ${Number(f.lastTraining.ovrRawBefore).toFixed(2)} → ${Number(f.lastTraining.ovrRawAfter).toFixed(2)}${f.lastTraining.ovrNext?', '+f.lastTraining.ovrPct+'% to '+f.lastTraining.ovrNext+' OVR, ~'+f.lastTraining.corePtsToNext+' core pts to go':', maxed'})`:''}.</p>`:''}
   <label>Attribute to train<select name="attribute" required><optgroup label="⚖️ Weight (2 lb a session — strength/cardio per pound)"><option value="__cut">⚖️ Weight Cut −${WEIGHT_LB_PER_SESSION} lb — now ${f.weight} lb · cardio +, strength −</option><option value="__bulk">⚖️ Weight Bulk +${WEIGHT_LB_PER_SESSION} lb — now ${f.weight} lb · strength +, cardio −</option></optgroup>${Object.entries(ATTRS).map(([g,list])=>`<optgroup label="${esc(g)}">${list.map(a=>`<option value="${esc(a)}" ${f.attrs[a]>=attrCapOf(f)?'disabled':''}>${ovrWeightOf(a,f.style)===3?'⭐ ':''}${esc(a)} — ${f.attrs[a]}/${attrCapOf(f)}${weightModFor(f,a)?' ('+(weightModFor(f,a)>0?'+':'')+weightModFor(f,a)+' weight)':''}${ovrWeightOf(a,f.style)===3?' · core x3 OVR':ovrWeightOf(a,f.style)===1.5?' · support x1.5 OVR':''}${f.attrs[a]>=attrCapOf(f)?' (at '+phaseInfoOf(f).name+' cap)':''}</option>`).join('')}</optgroup>`).join('')}</select></label>
   <button class="btn" ${trainLeft<=0&&!(f.credits>0)?'disabled':''}>${trainLeft>0?'🏋️ Train it (free session)':f.credits>0?'🎟️ Train extra session (1 credit)':'✓ Training done — resets tomorrow'}</button></form></details>
   <details class="dash-fold"><summary>🎯 Fight setup</summary><form method="post" action="/approach" class="card" id="approach"><h3>🎯 Fight approach</h3>
   <label>Pace<select name="pace">${['Patient','Balanced','Pressure'].map(o=>`<option ${f.approach?.pace===o?'selected':''}>${o}</option>`).join('')}</select></label>
   <label>Range<select name="range">${['Outside','Mixed','Clinch'].map(o=>`<option ${f.approach?.range===o?'selected':''}>${o}</option>`).join('')}</select></label>
   <label>Grappling<select name="grappling">${['Avoid','Opportunistic','Wrestle-heavy'].map(o=>`<option ${f.approach?.grappling===o?'selected':''}>${o}</option>`).join('')}</select></label>
   <label>🎤 Promo stake — Rep on your post-fight mic (set BEFORE the match)<select name="promoStake">${[0,1,2,3,5].map(v=>`<option value="${v}"${promoStakeOf(f)===v?' selected':''}>${v} Rep${v===2?' (default)':''}</option>`).join('')}</select></label>
   <label>🎤 Callout if you win (octagon interview)<input name="promoCallout" maxlength="60" value="${esc(f.promoCallout||'')}" placeholder="e.g. Dylan Woods — you're next"></label>
   <p class="muted">🎤 Win: mic + stake. Lose: no promo, stake gone. Draw: nobody moves.</p>
   <button class="btn small ghost" ${christmasApproachLocked()?'disabled':''}>${christmasApproachLocked()?'🔒 Approaches locked':'Save approach + promo stake (locks 6 PM CT fight night)'}</button></form>
   <form method="post" action="/camp" class="card"><h3>⛺ Camp focus (weekly)</h3>
   <label>Focus<select name="campFocus">${CAMP_FOCI.map(o=>`<option ${f.campFocus===o?'selected':''}>${o}</option>`).join('')}</select></label>
   <p class="muted">Striking/Grappling/Conditioning boost that training group. Media grows Fans/Rep. Energy only regens hourly: +5%/hr, faster with a gym Recovery Suite.</p>
   <button class="btn small ghost">Save camp focus</button></form>
   <form method="post" action="/gameplan" class="card"><h3>🧠 Gameplan</h3>
   <label>Plan<select name="gameplan">${GAMEPLANS.map(o=>`<option ${f.gameplan===o?'selected':''}>${o}</option>`).join('')}</select></label>
   <p class="muted">Weakness peek is gym-only: gym owners/members scout on profiles and the <a href="/gyms#scouting">Gym Scouting board</a> — hidden from public. Pick a plan; it bends the card sim.</p>
   <button class="btn small ghost">Save gameplan</button></form>
   <form method="post" action="/walkout-song" class="card"><h3>🎵 Walkout song</h3>
   <label>Song vibe<select name="song">${WALKOUT_SONGS.map(o=>`<option ${f.walkoutSong===o?'selected':''}>${o}</option>`).join('')}</select></label>
   <label>Or your own title<input name="custom" maxlength="60" placeholder="Optional custom walkout title"></label>
   <p class="muted">Plays at faceoff and on your walkout. <a href="/fight-week">Fight Week</a></p>
   <button class="btn small ghost">Save walkout</button></form></details>
   </div></section>
   <section class="grid"><div class="card" id="attributes"><h2>📊 Attributes</h2>
   ${Object.entries(ATTRS).map(([g,list])=>`<details class="dash-fold"><summary>${g} · ${Math.round(attrAvg(f,g))}</summary><div class="card">${list.map(a=>`<div class="slotrow"><span>${a}</span><b>${f.attrs[a]}/${attrCapOf(f)}</b><div class="bar"><i data-w="${f.attrs[a]}"></i></div></div>`).join('')}</div></details>`).join('')}</div>
   <div><details class="dash-fold"><summary>🥊 Fight history</summary><div class="card" id="history"><h2>🥊 Fight History</h2><p class="muted">Every result saved. Relive any fight with its full replay.</p>${fightHistoryHtml(f.id,20)}</div></details>
   <details class="dash-fold"><summary>🎲 Showdown + invite</summary>${syncPanel(user,f)}<div class="card"><h2>🎲 Showdown</h2><p>Drafts 11:30 AM &amp; 6:00 PM CST in Discord. You're in the pool as @${esc(user.discord)}.</p><a class="btn small" href="${DISCORD_INVITE}">Open Discord</a></div>
   <div class="card"><h3>🎟️ Invite 1-3 people</h3><p class="muted">Share your link. Signups through it credit you here and on the League Wire.</p>
   <p><input readonly value="${esc((req.headers['x-forwarded-proto']||'https').split(',')[0]+'://'+req.headers.host+'/?ref='+encodeURIComponent(user.discord||''))}" style="width:100%"></p>
   <p>Invites credited: <b>${user.invites||f.invites||0}</b>${user.referredBy?' · You were invited by @'+esc(user.referredBy):''}</p>
   </div></details>
   <details class="dash-fold"><summary>🎨 Studio + style</summary><form method="post" action="/style-reset" class="card"><h3>🔄 Free Style Reset (1 per career)</h3><p class="muted">${f.styleResetUsed?'Already used this career.':'Change archetype once free. Attributes rebalanced to new style, record/purse/Fans kept.'}</p><label>New style<select name="style">${Object.keys(ARCH).map(a=>`<option ${a===f.style?'selected':''}>${a}</option>`).join('')}</select></label><button class="btn" ${f.styleResetUsed?'disabled':''}>Use free reset</button></form><form method="post" action="/edit-look" class="card" id="studio"><h3>🎨 Fighter Studio — edit look</h3><p class="muted">Current: ${esc(LOOK_LABELS.tattoo[f.look?.tattoo]||'None')} tattoo, ${esc(LOOK_LABELS.hairStyle[f.look?.hairStyle]||'Textured crop')} hair, ${esc((KIT_SCHEMES[f.look?.kit]||{}).name||'kit')} kit. Changes save to your fighter everywhere.</p>
   <label>Skin tone</label>${lookSwatches('skin',f.look?.skin||LOOK.skin[0])}
   <label>Hair style<select name="hairStyle">${LOOK.hairStyle.map(v=>`<option value="${v}" ${f.look?.hairStyle===v?'selected':''}>${LOOK_LABELS.hairStyle[v]||v}</option>`).join('')}</select></label>
   <label>Hair color</label>${lookSwatches('hairColor',f.look?.hairColor||LOOK.hairColor[0])}
   <label>Kit color</label>${lookSwatches('kit',f.look?.kit||LOOK.kit[0])}
   <label>Gloves</label>${lookSwatches('gloves',f.look?.gloves||LOOK.gloves[0])}
   <label>Tattoo<select name="tattoo">${LOOK.tattoo.map(v=>`<option value="${v}" ${f.look?.tattoo===v?'selected':''}>${LOOK_LABELS.tattoo[v]||v}</option>`).join('')}</select></label>
   <label>Build<select name="build">${BUILDS.map(v=>`<option ${normalizeBuild(f.build)===v?'selected':''}>${v}</option>`).join('')}</select></label>
   <button class="btn small">Save look</button></form></details>
   <details class="dash-fold"><summary>⚠️ Retirement</summary><div class="card danger"><h3>Retirement</h3><p class="muted">Retire this fighter, preserve legacy, remake next-gen on same Discord. Gym ownership protected unless delegated.</p>
   <form method="post" action="/retire" onsubmit="return confirm('Retire '+${JSON.stringify(f.name)}+'?')"><button class="btn ghost small">Retire fighter</button></form></div></details></div></section>`));
  }
  if(p==='/style-reset'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   if(f.styleResetUsed)return errPage(res,user,'Free style reset already used this career.','/dashboard');
   const b=await body(req);const style=ARCH[b.style]?b.style:f.style;
   const oldOvrReset=ovrOf(f.attrs,f.style);f.style=style;f.styleResetUsed=true;recalcOvr(f);if(f.ovr!==oldOvrReset)discordEvent('ovr_raise',f,`${f.name} OVR ${oldOvrReset} -> ${f.ovr} (style reset to ${style})`,[],{oldOvr:oldOvrReset,newOvr:f.ovr,attribute:'style reset',nickname:nicknameFor(f)});wire(`🔄 ${f.name} used their free style reset — now ${style}.`);await saveCritical();return redirect(res,'/dashboard');}
  if(p==='/edit-look'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');const b=await body(req);
   f.look={skin:LOOK.skin.includes(b.skin)?b.skin:f.look?.skin,hairStyle:LOOK.hairStyle.includes(b.hairStyle)?b.hairStyle:'short',hairColor:LOOK.hairColor.includes(b.hairColor)?b.hairColor:'#14141c',kit:LOOK.kit.includes(b.kit)?b.kit:'#c8102e',gloves:LOOK.gloves.includes(b.gloves)?b.gloves:'#111318',tattoo:LOOK.tattoo.includes(b.tattoo)?b.tattoo:'none'};
   f.build=normalizeBuild(b.build);await saveCritical();return redirect(res,'/dashboard');}

  if(p==='/fxp-shop'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   const b=await body(req),item=FXP_SHOP[b.item]?b.item:(b.item==='dev-credit'?'training-credit':null); /* legacy dev-credit key still accepted */
   if(!item)return errPage(res,user,'Pick an FXP shop item: training credit, training boost, scout report, merch drop, gym fund or sponsor spotlight.','/dashboard#fxp-shop');
   const it=FXP_SHOP[item];
   if(!gymScoutAccess(user))return errPage(res,user,'🔒 Lock until Own/Signed: the whole FXP Shop unlocks when you own a gym or sign with one. Your FXP keeps banking — no FXP charged.','/dashboard#fxp-shop');
   if((f.fxp||0)<it.cost)return errPage(res,user,`Not enough FXP: ${it.name} costs ${it.cost}, you have ${f.fxp||0}. Earn more in Showdown (11:30 AM & 6 PM CST), fights and practice.`,'/dashboard#fxp-shop');
   let detail='';
   if(item==='training-credit'){if((f.credits||0)>=10)return errPage(res,user,'Training credits already full at 10 — train first, then buy. No FXP charged.','/dashboard#fxp-shop');
     f.credits=(f.credits||0)+1;detail='Training credits now '+f.credits+'. Your first 3 sessions today are free — this credit buys one EXTRA attribute-boosting session past those 3, as long as your energy covers it. Go build.';}
   else if(item==='training-boost'){f.fxpTrainingBoosts=(f.fxpTrainingBoosts||0)+1;detail='Banked boosts: '+f.fxpTrainingBoosts+'. Next credited training gains +1 extra.';}
   else if(item==='scout-report'){const access=gymScoutAccess(user);
     if(!access)return errPage(res,user,'🔒 Lock until Own/Signed: scouting weakness is a gym feature. Own a gym or sign with one first — no FXP charged.','/gyms#scouting');
     const target=db.fighters.find(x=>x.id===Number(b.targetId)&&!x.retired&&x.id!==f.id);
     if(!target)return errPage(res,user,'Pick a scout target. No FXP charged.','/dashboard#fxp-shop');
     f.fxpScoutReports=f.fxpScoutReports||{};f.fxpScoutReports[target.id]={at:new Date().toISOString(),gymId:access.gym.id};
     detail='Deep report on '+target.name+': your gym peek is +1 Film Room level on their profile.';}
   else if(item==='merch-drop'){const branding=gymUpgradeLevel(gymOf(f),'branding');
     const sales=1+Math.min(2,Math.floor((f.fans||0)/500)); /* audience size = merch demand */
     const fans=25+branding*10+Math.round(repTier(f).purseBonus/2);
     f.merchSales=(f.merchSales||0)+sales;addFans(f,fans,{activity:true});
     detail='Merch sales +'+sales+' (Fans demand), +'+fans+' Fans (now '+f.fans+'). Poster price '+money(merchPriceFor(f))+' at '+repTier(f).name+' tier.';}
   else if(item==='gym-fund'){const access=gymScoutAccess(user);
     if(!access)return errPage(res,user,'🔒 Lock until Own/Signed: Gym Upgrade Fund needs a gym. Own one or sign with one first — no FXP charged.','/gyms');
     access.gym.treasury=(access.gym.treasury||0)+1000;detail=access.gym.name+' treasury +$1,000 (now '+money(access.gym.treasury)+') toward facility upgrades.';}
   else if(item==='sponsor-spotlight'){const access=gymScoutAccess(user);
     if(!access)return errPage(res,user,'🔒 Lock until Own/Signed: Sponsor Spotlight is gym-tied. Own a gym or sign with one first — no FXP charged.','/gyms');
     f.sponsorAttention=(f.sponsorAttention||0)+25;addFans(f,15,{activity:true});
     detail='+25 Sponsor Wars score banked for your gym (total '+f.sponsorAttention+'), +15 Fans now. Consumed when a sponsor claims your gym.';}
   f.fxp-=it.cost;f.fxpSpent=(f.fxpSpent||0)+it.cost;
   f.lastFxpPurchase={item,label:it.name,cost:it.cost,detail,at:new Date().toISOString()};
   f.fxpLedger=[{item,label:it.name,cost:it.cost,detail,at:new Date().toISOString()},...(f.fxpLedger||[])].slice(0,20);
   audit(user.email,'fxp shop '+item+' -'+it.cost+' '+f.name);await saveCritical();return redirect(res,'/dashboard#fxp-shop');}
  if(p==='/practice'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   /* Signed Pro / Owner with a gym partner: daily practice IS gym
      sparring now — solo practice only fills in for an empty room. */
   if(gymSparAccess(f)?.partners.length)return redirect(res,'/dashboard#gym-sparring');
   const today=chicagoDay();if(f.lastPracticeDay!==today){f.lastPracticeDay=today;f.streak=(f.streak||0)+1;f.fxp=(f.fxp||0)+2;touchActivity(f);saveDB();}
   return redirect(res,'/dashboard');}
  if(p==='/spar'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   const b=await body(req);
   const partner=db.fighters.find(x=>x.id===Number(b.partnerId)&&!x.retired);
   const out=runGymSpar(f,partner,b.attribute);
   if(out.error)return errPage(res,user,out.error,'/dashboard#gym-sparring');
   await saveCritical();return redirect(res,'/spar/'+out.session.id);}
  if(p.startsWith('/spar/')&&req.method==='GET'){
   if(!user)return redirect(res,'/login');
   const t=(db.sparSessions||[]).find(x=>x.id===+p.split('/')[2]);
   if(!t)return errPage(res,user,'That sparring session was not found. Sessions keep the last 120 — it may have rolled off.','/dashboard#gym-sparring');
   const me=fighterOf(user),access=me?gymSparAccess(me):null;
   const allowed=me&&(me.id===t.aId||me.id===t.bId||access?.gym.id===t.gymId);
   if(!allowed)return send(res,403,layout('Gym sparring',user,'<div class="card narrow"><h1>🥊 Gym-only replay</h1><p class="muted">Sparring replays stay inside the gym. Only members of '+esc(t.gymName||'that gym')+' (and the two fighters who sparred) can watch this session.</p><p><a class="btn" href="/gyms">🏟️ Gyms</a> <a class="btn ghost" href="/dashboard">My fighter</a></p></div>'));
   const r={rounds:t.rounds||[],total:t.total||[0,0],scorecards:t.scorecards||null,decision:t.decision||null,deductions:t.deductions||[],finish:t.finish||null,stats:t.stats||null,events:t.events||[],winner:t.winner,method:t.method,boutId:null};
   return send(res,200,boutPage(user,'🥊 Gym sparring · '+esc(t.gymName||'')+(t.at?' · '+new Date(t.at).toLocaleDateString():''),
    t.summary||'Gym sparring session',r,t.aSnapshot||{name:t.aName},t.bSnapshot||{name:t.bName},
    {spar:true,sparNote:'Worked '+(t.attribute||'')+': '+t.aName+' '+sparGainText(t.gains?.a)+(t.gains?.b?' · '+t.bName+' '+sparGainText(t.gains.b):'')+' · '+t.energyCost+' energy · session '+(t.sessionNumber||1)+' of '+SPAR_SESSIONS_PER_DAY+(t.practiceCredit?' · daily practice banked (streak + 2 FXP)':'')+'. Gym eyes only.'}));
  }
  if(p==='/train'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   const b=await body(req),today=chicagoDay();
   if(f.trainDay!==today){f.trainDay=today;f.trainCount=0;}
   /* Training Credit = EXTRA session (Jay, Dec 25 night): first 3
      daily sessions gain free; past 3, each session spends 1 credit
      and runs as long as energy covers the cost. */
   const extraSession=(f.trainCount||0)>=3;
   if(extraSession&&!(f.credits>0))return errPage(res,user,'Free training done for today: your 3 free sessions are used and you have no Training Credits left. Credits refill free +1 every 6 hours (or 6 FXP in the shop) — each one buys an extra session if your energy allows. Practice and Showdown still count.','/dashboard');
   const trainEnergyCost=gymUpgradeLevel(gymOf(f),'equipment')>=3?8:gymUpgradeLevel(gymOf(f),'equipment')>=1?10:12;
   refreshEnergy(f);
   if((f.energy??100)<trainEnergyCost)return errPage(res,user,'Not enough energy to train: a session costs '+trainEnergyCost+' energy, you have '+(f.energy??100)+'%. '+energyText(f)+'. Session not used'+(extraSession?' and no Training Credit burned':'')+'.','/dashboard#training');
   if(b.attribute==='__cut'||b.attribute==='__bulk'){
    const dir=b.attribute==='__bulk'?1:-1,bounds=walkingWeightBounds(f);
    ensureWeightBase(f);
    const next=clampW((f.weight||bounds.min)+dir*WEIGHT_LB_PER_SESSION,bounds.min,bounds.max);
    if(next===f.weight)return errPage(res,user,'You are at the '+(dir>0?'top':'bottom')+' of the walking-weight range for your gender ('+bounds.min+'–'+bounds.max+' lb). Session not used.','/dashboard#weight');
    const gymW=gymOf(f),equipW=gymUpgradeLevel(gymW,'equipment');
    const oldOvrW=f.ovr,oldRawW=f.ovrRaw||0,beforeW=f.weight;
    f.trainCount++;spendEnergy(f,trainEnergyCost);
    if(extraSession)f.credits--;
    f.weight=next;const moved=next-beforeW;
    const mods=weightMods(f);
    f.lastTraining={attribute:dir>0?'Weight Bulk':'Weight Cut',weightBefore:beforeW,
     weightAfter:f.weight,moved,strengthMod:mods.strength,cardioMod:mods.cardio,
     deltaLb:mods.delta,extraSession,creditSpent:extraSession?1:0,at:new Date().toISOString()};
    touchActivity(f);recalcOvr(f);
    const prW=ovrProgress(effectiveAttrs(f),f.style);
    Object.assign(f.lastTraining,{ovrBefore:oldOvrW,ovrAfter:f.ovr,
     ovrRawBefore:Math.round(oldRawW*100)/100,ovrRawAfter:prW.raw,
     ovrPct:prW.pct,ovrNext:prW.next,corePtsToNext:prW.corePts});
    if(f.ovr!==oldOvrW)discordEvent('ovr_raise',f,`${f.name} OVR ${oldOvrW} -> ${f.ovr} (${f.lastTraining.attribute} to ${f.weight} lb)`,[],{oldOvr:oldOvrW,newOvr:f.ovr,attribute:f.lastTraining.attribute,nickname:nicknameFor(f)});
    saveDB();return redirect(res,'/dashboard#weight');}
   const target=ALL_ATTRS.includes(b.attribute)?b.attribute:null;
   if(!target)return errPage(res,user,'Pick a specific attribute to train — all 25 are listed by group, plus Weight Cut / Weight Bulk.','/dashboard');
   const group=attrGroupOf(target),cap=attrCapOf(f),ph=phaseInfoOf(f);
   if((f.attrs[target]??30)>=cap)return errPage(res,user,target+' is at your '+ph.name+' phase cap of '+cap+' ('+f.style+' max '+styleCapOf(f)+'). '+(phaseIndexOf(f)<3?'The cap rises next season — train something else meanwhile.':'That is the full career cap.')+' Session not used.','/dashboard');
   const gym=gymOf(f),sponsorBoost=SPONSORS.some(sp=>sp.name===gym.sponsor&&sp.tendency===group)?1:0,equipLvl=gymUpgradeLevel(gym,'equipment'),specialtyBonus=(gymSpecialtyMatches(gym,group,target)?1+(equipLvl>=2?1:0):0)+(f.campFocus===group?1:0)+sponsorBoost;
   const oldOvr=ovrOf(f.attrs,f.style),oldRaw=ovrRawOf(f.attrs,f.style); /* capture BEFORE gain */
   f.trainCount++;spendEnergy(f,trainEnergyCost);
   if(extraSession)f.credits--;
   let gain=0,progress=null;
   let fxpBoost=0,trainMult=1;
   {const before=f.attrs[target]??30;
     if((f.fxpTrainingBoosts||0)>0){f.fxpTrainingBoosts--;fxpBoost=1;}
     /* Phase gain rate: raw points scaled, fractional remainder banks
        in attrProgress so slow phases still move every session. */
     const rate=phaseGainRate(f,group);
     trainMult=trainingMultiplierFor(f);
     f.attrProgress=f.attrProgress||{};
     const banked=(f.attrProgress[target]||0)+(1+specialtyBonus+fxpBoost)*rate*trainMult;
     const whole=Math.floor(banked+1e-9);
     f.attrs[target]=Math.min(cap,before+whole);gain=f.attrs[target]-before;
     progress=f.attrs[target]>=cap?0:Math.round((banked-whole)*100)/100;
     f.attrProgress[target]=progress;}
   f.lastTraining={attribute:target,group,gain,progress,extraSession,creditSpent:extraSession?1:0,phase:ph.name,rate:phaseGainRate(f,group),mult:trainMult,basePoints:1+specialtyBonus+fxpBoost,value:f.attrs[target],cap,fxpBoost,core:ovrWeightOf(target,f.style)===3,at:new Date().toISOString()};touchActivity(f);
   f.trainingHistory=[...(f.trainingHistory||[]),{attribute:target,group,basePoints:1+specialtyBonus+fxpBoost,rate:phaseGainRate(f,group),mult:trainMult,gain,progress,extraSession,at:f.lastTraining.at}].slice(-200);
   recalcOvr(f);const prAfter=ovrProgress(f.attrs,f.style);
   Object.assign(f.lastTraining,{ovrBefore:oldOvr,ovrAfter:f.ovr,ovrRawBefore:Math.round(oldRaw*100)/100,ovrRawAfter:prAfter.raw,ovrPct:prAfter.pct,ovrNext:prAfter.next,corePtsToNext:prAfter.corePts});
   /* OVR raise -> Discord nickname sync only (Jay: names, not announcements).
      Bot PATCHes nick to "Fighter Name OVR"; no League Wire post. */
   if(f.ovr>oldOvr)discordEvent('ovr_raise',f,`${f.name} OVR ${oldOvr} -> ${f.ovr} (${target})`,[],{oldOvr,newOvr:f.ovr,attribute:target,nickname:nicknameFor(f)});
   saveDB();return redirect(res,'/dashboard');}
  if(p==='/division-change'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   const b=await body(req),out=requestDivisionChange(f,String(b.target||''));
   if(out.error)return errPage(res,user,out.error,'/dashboard#weight');
   wire(`⚖️ DIVISION CHANGE QUEUED — ${f.name} will move ${out.pending.from} → ${out.pending.target} after Season ${out.pending.season} wraps, if the weight qualifies then. Currently ${f.weight} lb (${weightQualifiesFor(f,out.pending.target)?'on weight':'not there yet — cut or bulk to make it'}). One change per season.`);
   await saveCritical();return redirect(res,'/dashboard#weight');}
  if(p==='/approach'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   if(christmasApproachLocked())return errPage(res,user,'Approaches locked at 11:15 AM CT for the Christmas Card (bell 12:30 PM EST / 11:30 AM CT). Your saved approach rides into the fight.','/dashboard');
   if(db.card?.scheduledAt&&(db.card.bouts||[]).some(bt=>!bt.result&&(bt.aId===f.id||bt.bId===f.id))&&Date.now()>=Date.parse(db.card.scheduledAt)-2*3600e3)
    return errPage(res,user,'Approaches locked 2 hours before first bell ('+fmtCT(Date.parse(db.card.scheduledAt)-2*3600e3)+'). Your saved approach rides into the fight.','/dashboard');
   const b=await body(req);f.approach={pace:b.pace,range:b.range,grappling:b.grappling};f.promoStake=[0,1,2,3,5].includes(parseInt(b.promoStake,10))?parseInt(b.promoStake,10):2;f.promoCallout=String(b.promoCallout||'').trim().slice(0,60);saveDB();return redirect(res,'/dashboard');}
  if(p==='/camp'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');const b=await body(req);
   if(CAMP_FOCI.includes(b.campFocus)){f.campFocus=b.campFocus;f.campWeek=db.settings.week;
     if(b.campFocus==='Media'){addFans(f,25,{activity:true});addRep(f,1);}}
   await saveCritical();return redirect(res,'/dashboard');}
  if(p==='/gameplan'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');const b=await body(req);
   if(GAMEPLANS.includes(b.gameplan))f.gameplan=b.gameplan;await saveCritical();return redirect(res,'/dashboard');}

  if((p==='/predict'||p==='/react')&&req.method==='POST'){
   if(!user)return redirect(res,'/login');
   const b=await body(req);
   const back=typeof b.back==='string'&&b.back.startsWith('/')&&!b.back.startsWith('//')?b.back:'/card';
   const key=String(b.key||'').slice(0,90);
   if(p==='/predict'){
    const stake=parseInt(b.stake,10);
    if(!/^c:[a-z]+-\d+:f:\d+v\d+$/.test(key)||!['a','b'].includes(b.pick)||!FXP_BET_STAKES.includes(stake))
     return errPage(res,user,'Pick a fighter and stake 1, 2, 5 or 10 FXP.','/card');
    const found=findBetBout(key);
    if(!found)return errPage(res,user,'That bout is not on an open card anymore. No FXP charged.','/card');
    if(found.bt.result)return errPage(res,user,'That fight already wrapped. Bets are closed. No FXP charged.','/card');
    const me=fighterOf(user);
    if(!me)return errPage(res,user,'Create your fighter first — bets come out of your FXP balance.','/dashboard');
    db.predictions=db.predictions||{};db.predictions[key]=db.predictions[key]||{};
    const old=betEntry(db.predictions[key][user.id]),oldStake=old&&!old.settled?(old.stake||0):0;
    if((me.fxp||0)+oldStake<stake)
     return errPage(res,user,`Not enough FXP: that bet needs ${stake}, you have ${me.fxp||0}${oldStake?' plus your '+oldStake+' already staked here':''}. No FXP charged.`,'/card');
    me.fxp=(me.fxp||0)+oldStake-stake;
    betLedger(me,'Bet '+(oldStake?'moved':'placed')+' — '+(found.bt.slot||'bout'),oldStake-stake);
    db.predictions[key][user.id]={pick:b.pick,stake,fighterId:me.id,at:new Date().toISOString(),settled:false};
    audit(user.email,'fxp bet '+stake+' on '+b.pick+' '+key+' balance '+me.fxp);
   }else{
    if(!/^[a-z0-9:_-]{1,90}$/i.test(key)||!REACTION_EMOJI.includes(b.emoji))
     return errPage(res,user,'That reaction did not parse. Tap a crowd reaction and try again.','/card');
    db.reactions=db.reactions||{};db.reactions[key]=db.reactions[key]||{};
    db.reactions[key][b.emoji]=(db.reactions[key][b.emoji]||0)+1;
   }
   saveDB();return redirect(res,back);}
  if(p==='/walkout-song'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');const b=await body(req);
   f.walkoutSong=String(b.custom||'').trim().slice(0,60)||(WALKOUT_SONGS.includes(b.song)?b.song:WALKOUT_SONGS[0]);
   await saveCritical();return redirect(res,'/dashboard');}
  if(p==='/apply-pro'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   if(f.pro)return errPage(res,user,'You are already a professional fighter ('+proStatusLabel(f)+').','/dashboard');
   const journey=regionalJourney(f);
   if(!journey.complete)return errPage(res,user,`Regional journey first: ${REGIONAL_JOURNEY_BOUTS} Regional bouts and ${REGIONAL_JOURNEY_WINS} Regional win. You are at ${journey.bouts} bouts, ${journey.wins} wins.`,'/dashboard');
   db.proApplications=db.proApplications||[];
   if(db.proApplications.some(a=>a.fighterId===f.id&&a.status==='pending'))return errPage(res,user,'Pro application already pending founder review.','/dashboard');
   db.proApplications.push({id:nid(),fighterId:f.id,status:'pending',regionalBouts:journey.bouts,regionalWins:journey.wins,at:new Date().toISOString()});
   wire(`⬆️ PRO APPLICATION — ${f.name} completed the Regional journey (${journey.bouts} bouts, ${journey.wins} wins) and applied to become Pro. Founder review next.`);
   audit(user.email,'pro application '+f.name);await saveCritical();return redirect(res,'/dashboard');}
  if(p==='/walkon'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   if(f.pro)return errPage(res,user,'You are Pro now — Regional walk-ons are for newcomers completing their journey. Your money is show/win purse on the Pro card.','/dashboard');
   const regWin=regionalWindow();
   if(f.lastRegionalDay===regWin.key&&process.env.UVC_TEST_BYPASS_REGIONAL!=='1')
     return errPage(res,user,`Regional fighters get ONE walk-on fight per day. You already fought this window — next reset ${regionalResetText()} (5:00 PM CT). Train, practice and Showdown still count.`,'/dashboard');
   refreshEnergy(f);if((f.energy??100)<20)return errPage(res,user,'Energy too low ('+f.energy+'%). '+energyText(f)+'. Energy regens hourly only — no instant refill.','/dashboard');
   /* No catchweight at the gate either: same gender/division
      walk-on only (every division has a gatekeeper now). */
   const gatePool=WALKONS.filter((w,i)=>WALKON_DIVISIONS[i]===f.division);
   const opp=JSON.parse(JSON.stringify((gatePool.length?gatePool:WALKONS)[Math.floor(Math.random()*(gatePool.length||WALKONS.length))]));
   const r=simBout(f,opp);spendEnergy(f,25);f.fxp=(f.fxp||0)+3;
   f.lastRegionalDay=regWin.key;const summary=recordBout(f,opp.name+' (walk-on)',r,'regional',0,{opponent:opp});await saveCritical();
   return send(res,200,boutPage(user,'Regional walk-on · dynamic simulation · 3 x 5:00',summary,r,f,opp));}
  if(p==='/gym-specialty'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   const g=db.gyms.find(x=>!x.local&&x.ownerFighterId===f.id);
   if(!g)return errPage(res,user,'Only a gym owner can elect a gym specialty — win or earn your keys first.','/gyms');
   const b=await body(req);
   if(!GYM_SPECIALTIES.includes(b.specialty))return errPage(res,user,'Elect a specialty: Striking, Grappling, Clinch, Defense & Movement, Conditioning, Counter Fighting or Submission.','/dashboard');
   const from=g.specialty;g.specialty=b.specialty;g.facilities=gymFacilitiesList(g);
   g.specialtyElectedAt=new Date().toISOString();g.specialtyChanges=(g.specialtyChanges||0)+1;
   const tpl=ensureGymTemplates().find(t=>t.key===g.templateKey);if(tpl)tpl.electedSpecialty=b.specialty;
   wire(`🔑 ${g.name} direction change — owner ${f.name} elected ${b.specialty} specialty${from&&from!==b.specialty?' (was '+from+')':''}. The keys are theirs; facilities and training bonus follow the election.`);
   audit(user.email,'gym specialty elected '+g.name+' '+b.specialty);await saveCritical();return redirect(res,'/dashboard');}
  if(p==='/gym-upgrade'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   const g=db.gyms.find(x=>!x.local&&x.ownerFighterId===f.id);
   if(!g)return errPage(res,user,'Only a gym owner can buy gym upgrades — win or earn your keys first.','/gyms');
   const b=await body(req),track=GYM_UPGRADES[b.track]?b.track:null;
   if(!track)return errPage(res,user,'Pick an upgrade track: Training Equipment, Recovery Suite, Film Room or Branding.','/dashboard');
   ensureGymUpgrades(g);assessGymUpkeep(g,'upgrade check');
   const lvl=g.upgrades[track]||0;
   if(lvl>=3)return errPage(res,user,GYM_UPGRADES[track].name+' is already max level 3.','/dashboard');
   const cost=gymUpgradeCost(g,track),list=GYM_UPGRADE_COSTS[lvl];
   if((g.treasury||0)<cost)return errPage(res,user,`${g.name} treasury ${money(g.treasury)} cannot cover ${GYM_UPGRADES[track].name} Lv${lvl+1} (${money(cost)}${cost<list?' after '+gymBrand(g).equipmentDiscount+'% brand equipment discount, list '+money(list):''}). Earn purse cuts, sponsor support and gate first.`,'/dashboard');
   g.treasury-=cost;g.upgrades[track]=lvl+1;g.facilities=gymFacilitiesList(g);recomputeGymRep(g);
   wire(`🏗️ GYM UPGRADE — ${g.name} built ${GYM_UPGRADES[track].icon} ${GYM_UPGRADES[track].name} Lv${lvl+1} for ${money(cost)} treasury${cost<list?' ('+gymBrand(g).equipmentDiscount+'% Gym Rep equipment discount, list '+money(list)+')':''}. Boost: ${GYM_UPGRADES[track].boosts[lvl]}. Weekly upkeep now ${money(gymUpkeepPerWeek(g))}. Treasury ${money(g.treasury)}.`);
   audit(user.email,'gym upgrade '+g.name+' '+track+' Lv'+(lvl+1));await saveCritical();return redirect(res,'/dashboard');}
  if(p==='/gym-upkeep'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   const g=db.gyms.find(x=>!x.local&&x.ownerFighterId===f.id);
   if(!g)return errPage(res,user,'Only a gym owner can pay gym upkeep arrears.','/gyms');
   ensureGymUpgrades(g);assessGymUpkeep(g,'arrears check');
   const r=payGymArrears(g);
   if(!r.paid&&r.remaining)return errPage(res,user,`Treasury ${money(g.treasury)} cannot pay arrears ${money(r.remaining)} yet. Boosts stay suspended until cleared.`,'/dashboard');
   audit(user.email,'gym arrears paid '+g.name+' '+r.paid);await saveCritical();return redirect(res,'/dashboard');}
  if(p==='/apply-gym'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/create-fighter');
   if(ownsGym(f))return errPage(res,user,'You already own a gym. One set of keys per fighter.','/gyms');
   if(!f.giftedGym&&!f.earlyGymAdoption&&(!f.gymEligible||(f.purse||0)<75000))return errPage(res,user,'Gym ownership gate is $75,000 earned purse money. Keep grinding.','/dashboard');
   const b=await body(req);
   const gymName=String(b.gymName||'').trim().slice(0,50);
   if(!gymName)return errPage(res,user,'Your gym needs a name — Name, Logo, Color and your elected Specialty get you the keys.','/dashboard');
   if(!GYM_SPECIALTIES.includes(b.specialty))return errPage(res,user,'Elect your gym specialty yourself — the template is only a shell and forces no category. Pick Striking, Grappling, Clinch, Defense & Movement, Conditioning, Counter Fighting or Submission.','/dashboard');
   const templates=ensureGymTemplates();
   const tpl=templates.find(t=>t.key===b.templateKey)||null;
   if(tpl&&tpl.status!=='standby')return errPage(res,user,tpl.templateName+' was just claimed. Pick another template — keys are first come.','/dashboard');
   const branding={name:gymName,logo:String(b.logo||tpl?.logo||'🏟️').slice(0,8),
     color:/^#[0-9a-fA-F]{6}$/.test(b.color||'')?b.color:(tpl?.color||'#f5c542'),
     specialty:b.specialty, /* owner-elected, validated above */
     templateKey:tpl?.key||null};
   if(f.giftedGym&&!f.giftedGymClaimed){
     const g=launchGymFromTemplate(f,{...branding,gifted:true});
     audit(user.email,'keys handover '+g.name);await saveCritical();
     return redirect(res,'/celebration/'+g.celebrationId);}
   if(db.applications.some(a=>a.fighterId===f.id&&a.status==='pending'))return errPage(res,user,'Application already pending founder review. Funds reserved.','/dashboard');
   if(tpl){tpl.status='reserved';tpl.reservedForFighterId=f.id;}
   db.applications.push({id:nid(),fighterId:f.id,gymName,logo:branding.logo,color:branding.color,templateKey:branding.templateKey,specialty:branding.specialty,status:'pending',reserved:75000,gifted:false,at:new Date().toISOString()});
   audit(user.email,'gym application '+gymName);await saveCritical();
   return send(res,200,layout('Application sent',user,`<div class="card narrow" style="border-top:6px solid ${esc(branding.color)}"><h1>🏟️ ${esc(branding.logo)} ${esc(gymName)}</h1><p>${tpl?esc(tpl.templateName)+' is <b>reserved for you</b> while founder review runs. ':''}${money(75000)} reserved during founder review: $50,000 founding stake + $25,000 league fee on approval, then the keys hand over.</p><a class="btn" href="/dashboard">Back</a></div>`));}
  if(p==='/retire'&&req.method==='POST'){const f=fighterOf(user);if(!f)return redirect(res,'/dashboard');
   f.retired=true;f.retiredAt=new Date().toISOString();
   /* Signed roster spot ends with retirement; gym ownership does not. */
   const owns=(db.gyms||[]).some(g=>!g.local&&g.ownerFighterId===f.id);
   if(!owns&&f.contract&&!['expired','completed','owner'].includes(f.contract.status))
    f.contract={...f.contract,status:'retired',retiredAt:f.retiredAt};
   if(!owns)removeFromGymRosters(f); /* signed spot opens; next-gen starts Regional */
   f.auctionPool=false;
   wire(`🏛️ ${f.name} retired at ${f.wins}-${f.losses}-${f.draws}. Legacy preserved.`);
   discordEvent('retirement',f,`🏛️ ${f.name} retired — Retired / Legacy role on, active roles off. Legacy preserved.`);
   audit(user.email,'retired '+f.name);saveDB();return redirect(res,'/dashboard');}

  /* admin Control Room */
  if(p==='/admin'){
   if(!user.isAdmin)return send(res,403,layout('Control Room',user,'<div class="card narrow"><h1>Admin/Founder only</h1></div>'));
   const active=db.fighters.filter(f=>!f.retired);
   return send(res,200,layout('Control Room',user,`<h1 class="page-title">👑 Founder Control Room</h1><p class="lead">Admin/Founder · Commissioner. Everywhere else, your account plays like every member's.</p>
   <div class="statgrid"><div class="mini"><b>${db.users.length}</b><span>Accounts</span></div><div class="mini"><b>${active.length}</b><span>Active fighters</span></div>
   <div class="mini"><b>${db.gyms.length-1}/8</b><span>Pro gyms</span></div><div class="mini"><b>${db.bouts.length}</b><span>Bouts</span></div>
   <div class="mini"><b>${dbKind()}</b><span>Database</span></div><div class="mini"><b>S${db.settings.season} W${db.settings.week}</b><span>Season/week</span></div></div>
   <section class="grid">
   <div class="card"><h3>🏟️ Gym applications</h3>
   ${db.applications.filter(a=>a.status==='pending').map(a=>{const f=db.fighters.find(x=>x.id===a.fighterId);
     return `<p><span style="border-bottom:3px solid ${esc(a.color||'#f5c542')}">${esc(a.logo||'🏟️')} <b>${esc(a.gymName)}</b></span> (${esc(a.specialty)}${a.templateKey?', '+esc(ensureGymTemplates().find(t=>t.key===a.templateKey)?.templateName||a.templateKey):''}) by ${esc(f?.name||'')} — ${money(a.reserved)} reserved</p>
     <form method="post" action="/admin/approve-gym" class="inline"><input type="hidden" name="id" value="${a.id}"><button class="btn small">Approve &amp; launch gym</button></form>`;}).join('')||empty('🏟️','No applications','Gym applications appear here for founder review.')}</div>
   <div class="card"><h3>⬆️ Pro applications (Regional journey complete)</h3>
   ${(db.proApplications||[]).filter(a=>a.status==='pending').map(a=>{const f=db.fighters.find(x=>x.id===a.fighterId);
     return `<p><b>${esc(f?.name||'Fighter')}</b> · ${esc(f?.division||'')} · Regional ${a.regionalBouts} bouts, ${a.regionalWins} wins</p>
     <form method="post" action="/admin/approve-pro" class="inline"><input type="hidden" name="id" value="${a.id}"><button class="btn small">Approve Pro (free agent)</button></form>
     <form method="post" action="/admin/decline-pro" class="inline"><input type="hidden" name="id" value="${a.id}"><button class="btn small ghost">Decline</button></form>`;}).join('')||empty('⬆️','No Pro applications','Newcomers apply after '+REGIONAL_JOURNEY_BOUTS+' Regional bouts and '+REGIONAL_JOURNEY_WINS+' Regional win.')}</div>
   <div class="card"><h3>🏆 Invitational</h3><p class="muted">Runs same-division brackets from active fighters (no catchweight), $20k show/$20k win, top 4 per division earn gyms.</p>
   <form method="post" action="/admin/invitational"><button class="btn">Run invitational</button></form>
   <p class="muted">⚔️ Sponsor Wars: <b>${sponsorWarsActive()?'ACTIVE':'⏸️ STANDBY — auto-activates when Christmas winners are announced'}</b></p><form method="post" action="/admin/sponsors" style="margin-top:.6rem"><button class="btn ghost">⚔️📈 Start Sponsor Wars market (5 min)</button></form></div>
   <div class="card"><h3>📝 Draft auction</h3><form method="post" action="/admin/draft-lot" class="form">
   <label>Fighter<select name="fighterId">${active.map(f=>`<option value="${f.id}">${esc(f.name)} · ${esc(f.division)}</option>`).join('')}</select></label>
   <button class="btn small">Open lot (2 pts/spot, +1 bids)</button></form>
   ${db.draftLots.slice(-6).map(l=>`<div class="slotrow"><span>${esc(l.fighterName)}</span><b>${l.currentBid} pts · ${esc(l.status)}</b></div>${l.status==='open'?`<form method="post" action="/admin/draft-bid" class="inline"><input type="hidden" name="lotId" value="${l.id}"><select name="gymId">${db.gyms.filter(g=>!g.local).map(g=>`<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select><button class="btn small ghost">Bid +1</button></form><form method="post" action="/admin/draft-close" class="inline"><input type="hidden" name="lotId" value="${l.id}"><button class="btn small">Close lot</button></form>`:''}`).join('')}</div>
   <div class="card"><h3>⬆️ Promote to pro / major fight</h3><form method="post" action="/admin/promote" class="form">
   <label>Fighter<select name="fighterId">${active.map(f=>`<option value="${f.id}">${esc(f.name)} · ${esc(f.division)}${f.pro?' · PRO':''}</option>`).join('')}</select></label>
   <button class="btn small">Promote to pro (Discord announce + roles)</button></form>
   <form method="post" action="/admin/major-fight" class="form" style="margin-top:.7rem">
   <label>Fighter<select name="fighterId">${active.map(f=>`<option value="${f.id}">${esc(f.name)}</option>`).join('')}</select></label>
   <label>Announcement<input name="text" placeholder="Christmas Card MAIN EVENT: ..."></label>
   <button class="btn small ghost">Announce major fight</button></form></div>
   ${[['saturday','🔥 Saturday Beef — Owners',db.card,'next Sat 8 PM'],['wednesday','⚙️ Wednesday Grind — Draftees',db.wednesdayCard,'Wed 8 PM']].map(([day,title,c,blank])=>`
   <div class="card"><h3>${title} — ${esc(leagueScheduleInfo().label)}</h3><p class="muted">Status: <b>${esc(c?.status||'forming')}</b> · ${c?.bouts?.length||0} bouts${c?.scheduledAt?' · scheduled <b>'+esc(fmtCT(Date.parse(c.scheduledAt)))+'</b> (auto-run, 2 min between fights)':''}. Build = Regional undercard + ${day==='wednesday'?'Draftee':'Owner'} Pro meat (<b>no catchweight — same gender/division only</b>; lowest-ranked Pro left without a Pro opponent fights a same-division Regional for stated purse/rank; one card bout per fighter per week). <b>Submit = final approve</b> — then it schedules and auto-runs itself.</p>
   <form method="post" action="/admin/card-build" class="inline"><input type="hidden" name="day" value="${day}"><button class="btn small">Build ${day} card</button></form>
   <form method="post" action="/admin/card-publish" class="inline"><input type="hidden" name="day" value="${day}"><button class="btn small ghost">Publish</button></form>
   <form method="post" action="/admin/card-submit" class="inline"><input type="hidden" name="day" value="${day}"><label class="muted">First bell (CT, blank = ${blank}) <input type="datetime-local" name="startsAt"></label> <button class="btn small red">✅ Submit + schedule (final approve)</button></form>
   ${c?.scheduledAt?`<form method="post" action="/admin/card-unschedule" class="inline"><input type="hidden" name="day" value="${day}"><button class="btn small ghost">Unschedule</button></form>`:''}
   <form method="post" action="/admin/card-announce-next" class="inline"><input type="hidden" name="day" value="${day}"><button class="btn small ghost">📣 Announce next fight</button></form>
   <form method="post" action="/admin/card-run-next" class="inline"><input type="hidden" name="day" value="${day}"><button class="btn small ghost">▶ Run ONE fight manually</button></form>
   ${manualCardEditorHtml(day,c)}</div>`).join('')}
   <div class="card"><p class="muted">🎤 Presser callouts target the <b>next unbooked card (${esc(calloutTargetCard().label)})</b> and cannot jump a booked card · <b>${queuedNextCardCallouts().length} accepted pair${queuedNextCardCallouts().length===1?'':'s'} queued</b> to seed first when that card is built. Legacy midweek smoke: <b>${db.midweekCard?(db.midweekCard.bouts||[]).filter(bt=>!bt.result).length+' booked':'none booked'}</b>. Fight by fight only — no run-all.</p>
   ${cardSuggestionHtml()}</div>
   <div class="card"><h3>🏟️ Gym structure — max 2 per gym</h3><p class="muted">Owner + ONE signed fighter. No abolishing gyms, no walking out, no member transfers — contracts run ${PRO_CONTRACT_FIGHTS} fights, then re-sign or market. Retire/remake = next-gen Regional. <b>Admin trade Mason → Steve / Steve's signed → Tee:</b> ${db.settings.masonSteveTeeTradeAt?'✅ done '+esc(db.settings.masonSteveTeeTradeAt.slice(0,16).replace('T',' '))+(db.settings.masonSteveTeeTrade?' — '+esc(db.settings.masonSteveTeeTrade.masonName)+' → '+esc(db.settings.masonSteveTeeTrade.steveGymName)+', '+esc(db.settings.masonSteveTeeTrade.tradedFighterName)+' → '+esc(db.settings.masonSteveTeeTrade.teeGymName):''):'⏳ pending — executes automatically once Mason next-gen exists, Steve has a signed fighter, and Tee has an open spot (checked on boot + every 15s).'}</p><p class="muted">${db.gyms.filter(g=>!g.local).map(g=>esc(g.name)+' '+gymActiveRoster(g).length+'/'+GYM_ROSTER_MAX).join(' · ')||'No pro gyms yet'}</p></div>
   <div class="card"><h3>🔨 Silent Auction</h3><p class="muted">${db.auction?`Status <b>${esc(db.auction.status)}${db.auction.bidsPaused?' · ⏸️ BIDS PAUSED (reset + resume 12:30 PM CT / 1:30 PM ET, bids wiped + escrow refunded)':''}</b> · pool ${(db.auction.poolIds||[]).length} · gyms ${(db.auction.ownerIds||[]).length} · sealed bids ${(db.auction.bids||[]).length} · closes ${esc(auctionClosesText(db.auction))}`:'Opens when Christmas winners are announced; reset + resumed 12:30 PM CT / 1:30 PM ET Dec 25 for a fresh 12 hours. Official owners only (keys claimed); $500 minimum, first $5,000 max bid wins outright, one fighter at a time, beaten escrow back immediately, one fighter per gym.'}</p><p><a class="btn small" href="/auction">Open auction</a></p>${auctionOpen()?'<form method="post" action="/auction/close" onsubmit="return confirm(\'Close silent auction early?\')"><button class="btn small red">Close auction early</button></form>':''}</div>
   <div class="card"><h3>🎄 Christmas Card — ${christmasCardSummary().winnerCount} winners, ${christmasCardSummary().gymCount} gyms · Fri Dec 25, 12:30 PM EST / 11:30 AM CT · approaches lock 11:15 AM CT</h3><p class="muted">Status: <b>${esc(db.bracket?.status||'not seeded')}</b>${db.bracket?` · ${db.bracket.matchCount??db.bracket.matches?.length??0} matches${db.bracket.bye?' + bye ('+esc(db.bracket.bye.name)+')':''} · gifted gyms: ${(db.bracket.giftedGymIds||[]).length}/${db.bracket.gymCount||christmasCardSummary().gymCount} · ${db.bracket.substitution?esc(db.bracket.substitution.inName)+' in for '+esc(db.bracket.substitution.outName):db.bracket.jayIn?'Jay IN':'Jay out'}${db.bracket.proTransitionAt?' · ⬆️ Pro transition done ('+(db.bracket.proParticipantIds||[]).length+' Pro, '+(db.bracket.auctionPoolIds||[]).length+' silent auction pool)':''}`:' · '+christmasCardSummary().totalSigned+' signed; '+(christmasCardSummary().jayIn?'Jay IN (even field)':'Jay out (odd total, field stays even)')+'; accepted callouts first, then ranking + weight class; every winner gifted a gym.'}</p>
   <p><a class="btn small" href="/bracket">Open card</a></p>
   <form method="post" action="/admin/bracket-build" class="inline"><button class="btn small ghost">Seed / build</button></form>
   ${substitutionFormHtml()}
   ${db.bracket&&nextBracketMatch(db.bracket)?`<form method="post" action="/admin/bracket-announce-next" class="inline"><button class="btn small ghost">📣 Announce next</button></form><form method="post" action="/admin/bracket-run-next" class="inline"><button class="btn small red">▶ Run ONE fight: ${esc(nextBracketMatch(db.bracket).slot)}</button></form>`:''}
   ${db.bracket?.status==='complete'&&!db.bracket.proTransitionAt?'<form method="post" action="/admin/christmas-pro-transition" class="inline"><button class="btn small red">⬆️ Run Pro transition</button></form>':''}</div>
   <div class="card"><h3>🏆 Gym Wars Final Four</h3><p class="muted">Seed the top 4 gyms on standings into Gym Wars Final Four; semis one Saturday, bronze + final next. Prizes $250k Championship Gym / $100k / $50k split 60% treasury / 20% owner / 20% signed.</p><p><a class="btn small" href="/standings">Open standings</a></p>${!db.gymTournament||db.gymTournament.status==='complete'?'<form method="post" action="/admin/gym-tournament-seed" class="inline"><button class="btn small">Seed Final Four</button></form>':'<form method="post" action="/admin/gym-tournament-run-next" class="inline"><button class="btn small red">▶ Run ONE Gym Wars bout</button></form> <form method="post" action="/admin/gym-tournament-reset" class="inline" onsubmit="return confirm(\'Reset Gym Wars Final Four? Recorded bouts and paid prizes stay recorded.\')"><button class="btn small ghost">Reset playoffs</button></form>'}</div>
   <div class="card"><h3>🛠️ Commissioner tools</h3><p class="muted">Member pages play the same for your account — league tools live here only.</p>
   <p class="muted"><b>Auction bids (${(db.auction?.bids||[]).length}):</b> ${(db.auction?.bids||[]).map(b=>esc(db.fighters.find(x=>x.id===b.ownerFighterId)?.name||'Owner')+' → '+esc(db.fighters.find(x=>x.id===b.fighterId)?.name||'Fighter')+' '+money(b.amount)+' ('+esc(b.status)+')').join(' · ')||'none'}</p>
   <form method="post" action="/free-agency/offer" class="form"><h3>Free-agency offer (for a gym)</h3>
   <label>Gym<select name="gymId">${db.gyms.filter(g=>!g.local).map(g=>`<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></label>
   <label>Fighter<select name="fighterId">${active.filter(f=>f.freeAgent||!hasActiveContract(f)).map(f=>`<option value="${f.id}">${esc(f.name)} · ${esc(f.division)}${f.pro?' · PRO':''}</option>`).join('')}</select></label>
   <p class="muted">Terms fixed: ${PRO_CONTRACT_FIGHTS} fights · ${PRO_GYM_CUT}% gym cut.</p>
   <label>Signing bonus $<input name="signing" type="number" value="0" min="0"></label>
   <button class="btn small">Send offer</button></form>
   ${db.auction?.status==='open'&&db.auction?.bidsPaused?'<form method="post" action="/auction/resume" class="inline" onsubmit="return confirm(\'Reset ALL bids, refund escrow, and resume auction for a fresh 12 hours?\')"><button class="btn small">▶️ Reset bids + resume auction</button></form>':''}
   ${db.auction?.status==='open'&&!db.auction?.bidsPaused?'<form method="post" action="/auction/pause" class="inline" onsubmit="return confirm(\'Pause auction bids? Resume resets all bids and refunds escrow.\')"><button class="btn small ghost">⏸️ Pause auction bids</button></form>':''}
   ${db.auction?.status==='open'?'<form method="post" action="/auction/close" class="inline" onsubmit="return confirm(\'Close the silent auction early and reveal results?\')"><button class="btn small red">🔨 Close auction early</button></form>':''}</div>
   ${betaTestCardHtml()}
   ${revise1010CardHtml()}
   <div class="card"><h3>📣 League Wire</h3><form method="post" action="/admin/wire" class="form">
   <label>Announcement<input name="text" required></label><button class="btn small">Post to League Wire</button></form>
   <h3 style="margin-top:1rem">🔧 Callout correction</h3><p class="muted">${db.settings.jamesDevonCalloutRestoredAt?'✅ James Carpenter vs Devon callout already restored to accepted ('+esc(db.settings.jamesDevonCalloutRestoredAt.slice(0,16).replace('T',' '))+'). One-time only.':'James Carpenter clicked Accept on Devon\'s callout but it recorded Decline (-2 Rep). Restore to accepted: +4 Rep swing, wire correction. One-time, idempotent.'}</p>
   ${db.settings.jamesDevonCalloutRestoredAt?'':'<form method="post" action="/admin/restore-james-devon-callout"><button type="submit" class="btn small">Restore James vs Devon callout</button></form>'}</div>
   <div class="card"><h3>💰 Award purse (testing/admin)</h3><form method="post" action="/admin/purse" class="form">
   <label>Fighter<select name="fighterId">${active.map(f=>`<option value="${f.id}">${esc(f.name)} · bank ${money(f.purse)}</option>`).join('')}</select></label>
   <label>Amount<input name="amount" type="number" value="20000"></label><button class="btn small ghost">Award</button></form></div>
   <div class="card"><h3>☁️ Google Drive persistence</h3><p class="muted">${driveConfigured()?`Configured · space ${esc(driveSync.space||'pending')} · last sync ${esc(driveSync.lastOk||'not yet')}${driveSync.error?` · error: ${esc(driveSync.error)}`:''}`:'Not configured. Free workaround for Render resets: store uvc-state.json in your Google Drive app folder.'}</p><a class="btn small" href="/admin/drive-connect">Drive connect / setup</a></div>
   <div class="card"><h3>💾 Backup</h3><p class="muted">Download full JSON export${pgPool?' + snapshot to Postgres uvc_backups':''}. Do this before deploys/wipes.</p><a class="btn small" href="/admin/backup">Export backup</a></div>
   <div class="card danger"><h3>🧹 Beta wipe</h3><p class="muted">Clears fighters, bouts, applications, lots. Keeps accounts. Type WIPE BETA.</p>
   <form method="post" action="/admin/wipe" class="form"><label>Confirm<input name="confirm" placeholder="WIPE BETA"></label>
   <button class="btn red small">Wipe beta data</button></form></div>
   </section>
   <div class="card"><h2>Fighters</h2><div class="tablewrap"><table><tr><th>Fighter</th><th>Division</th><th>Style</th><th>OVR</th><th>Record</th><th>Purse</th><th>Gym</th><th>Discord</th><th>Phase</th></tr>
   ${db.fighters.map(f=>{const u=db.users.find(x=>x.id===f.userId);return `<tr><td>${esc(f.name)}${f.founding?' 👑':''}${f.retired?' (retired)':''}</td><td>${esc(f.division)}</td><td>${esc(f.style)}</td><td>${f.ovr}</td><td>${splitRecordText(f)}</td><td>${money(f.purse)}</td><td>${esc(gymOf(f).name)}</td><td>@${esc(u?.discord||'')}</td><td>${phaseOf(f)}</td></tr>`;}).join('')}</table></div></div>
   <div class="card"><h2>Audit log</h2>${db.audit.slice(-12).reverse().map(a=>`<p class="wire">${esc(a.at.slice(0,16).replace('T',' '))} · ${esc(a.actor)} · ${esc(a.action)}</p>`).join('')||'<p class="muted">Empty.</p>'}</div>`));
  }
  if(p.startsWith('/admin/')&&req.method==='POST'){
   if(!user?.isAdmin)return send(res,403,layout('Admin',user,'<h1>Admin only</h1>'));
   const b=await body(req);
   if(p==='/admin/beta-test'){
     const out=runBetaTest(b.a,b.b,user.email,{stakeA:b.stakeA,stakeB:b.stakeB,calloutA:b.calloutA,calloutB:b.calloutB});
     if(out.error)return errPage(res,user,out.error,'/admin');
     await saveCritical();return redirect(res,'/admin/beta-test/'+out.test.id);}
   if(p==='/admin/beta-test-delete'){
     const before=(db.betaTests||[]).length;
     db.betaTests=(db.betaTests||[]).filter(x=>x.id!==+b.id);
     if(db.betaTests.length!==before)audit(user.email,'deleted beta fight test '+b.id);
     await saveCritical();return redirect(res,'/admin');}
   if(p==='/admin/beta-test-clear'){
     const n=(db.betaTests||[]).length;db.betaTests=[];
     if(n)audit(user.email,'deleted all beta fight tests ('+n+')');
     await saveCritical();return redirect(res,'/admin');}
   if(p==='/admin/gym-tournament-seed'){
     const out=seedGymTournament();
     if(out.error)return errPage(res,user,out.error,'/standings');
     audit(user.email,'seeded Gym Wars Final Four top 4');
     await saveCritical();return redirect(res,'/standings');}
   if(p==='/admin/gym-tournament-run-next'){
     const out=runNextGymTournamentBout();
     if(out.error)return errPage(res,user,out.error,'/standings');
     audit(user.email,'ran Gym Wars bout '+out.tie.label+' '+out.bout.label);
     await saveCritical();return redirect(res,'/standings');}
   if(p==='/admin/gym-tournament-reset'){
     db.gymTournament=null;audit(user.email,'reset Gym Wars Final Four');
     await saveCritical();return redirect(res,'/standings');}
   if(p==='/admin/restore-james-devon-callout'){
     if(!isAdminUser(user))return send(res,403,layout('Admin',user,'<h1>Admin/Founder only</h1>'));
     if(db.settings.jamesDevonCalloutRestoredAt)return errPage(res,user,'Already restored — James Carpenter vs Devon callout was corrected once. Nothing changed.','/callouts');
     const james=fighterByName('James Carpenter'),devon=fighterByName('Devon');
     if(!james||!devon)return errPage(res,user,'Fighter not found: '+[!james&&'James Carpenter',!devon&&'Devon'].filter(Boolean).join(', ')+'. Nothing changed.','/admin');
     db.callouts=db.callouts||[];backfillCalloutsFromWire();
     const orig=[...db.callouts].reverse().find(c=>(c.kind||'callout')==='callout'&&c.fromId===devon.id&&c.toId===james.id&&c.status==='declined');
     const declined=[...db.callouts].reverse().find(c=>c.kind==='declined'&&c.fromId===james.id&&c.toId===devon.id);
     if(!orig&&!declined)return errPage(res,user,'No declined Devon to James Carpenter callout found. Nothing changed.','/admin');
     db.settings.jamesDevonCalloutRestoredAt=new Date().toISOString();
     if(orig)orig.status='accepted';
     if(declined){declined.kind='accepted';declined.status='accepted';declined.message='Accepted the callout — rivalry is on.';declined.detail='Corrected by Admin/Founder: James clicked Accept, decline was a misclick. +4 Rep swing.';declined.corrected=true;delete declined.wireId;}
     addRep(james,4);addFans(james,25);addFans(devon,25);
     wire(`🔥 RIVALRY ACCEPTED — James Carpenter accepted Devon's callout. Correction: James clicked Accept, the decline was a misclick. +4 Rep restored. Book it for the Christmas Card Dec 25!`);
     discordEvent('major_fight',james,`🔥 RIVALRY ACCEPTED — Devon vs James Carpenter is ON for the Christmas Card Dec 25! Correction: James clicked Accept, decline was a misclick.`,[]);
     audit(user.email,'restored James Carpenter vs Devon callout to accepted (+4 Rep)');
     await saveCritical();return redirect(res,'/callouts');
   }
   if(p==='/admin/revise-1010'){
     if(!isAdminUser(user))return send(res,403,layout('Admin',user,'<h1>Admin/Founder only</h1>'));
     if(String(b.confirm||'').trim().toUpperCase()!=='REVISE')
      return errPage(res,user,'Type REVISE to apply a 10-10 scorecard revision. Nothing changed.','/admin');
     const bout=(db.bouts||[]).find(x=>x.id===+b.id);
     if(!bout)return errPage(res,user,'Bout not found. Nothing changed.','/admin');
     const out=applyRevise1010(bout,user.email||user.discord||'admin');
     if(out.error)return errPage(res,user,out.error,'/admin');
     await saveCritical();return redirect(res,'/admin');
   }
   if(p==='/admin/christmas-pro-transition'){
     if(!db.bracket||db.bracket.status!=='complete')return errPage(res,user,'Christmas Card is not complete yet — Pro transition runs when the last match finishes.','/bracket');
     if(db.bracket.proTransitionAt)return errPage(res,user,'Pro transition already ran. Nothing changed.','/bracket');
     const transition=completeChristmasProTransition(db.bracket);
     if(!transition)return errPage(res,user,'No completed Christmas matches found for the Pro transition. Nothing changed.','/bracket');
     audit(user.email,'christmas pro transition ('+transition.participants.length+' Pro, '+transition.freeAgents.length+' free agents)');
     await saveCritical();return redirect(res,'/bracket');
   }
   if(p==='/admin/approve-pro'||p==='/admin/decline-pro'){
     const a=(db.proApplications||[]).find(x=>x.id===+b.id&&x.status==='pending');
     if(!a)return errPage(res,user,'Pro application not found.','/admin');
     const f=db.fighters.find(x=>x.id===a.fighterId);
     if(!f)return errPage(res,user,'Fighter not found.','/admin');
     if(p==='/admin/approve-pro'){a.status='approved';a.decidedAt=new Date().toISOString();
       f.pro=true;f.freeAgent=true;f.freeAgentAt=new Date().toISOString();f.proSince=f.proSince||new Date().toISOString();f.proSource=f.proSource||'Regional journey';
       wire(`⬆️ PRO — ${f.name} completed the Regional journey and is approved as a professional fighter, now a Pro free agent. Gyms: ${PRO_CONTRACT_FIGHTS}-fight offers in Free Agency.`);
       discordEvent('pro_promotion',f,`⬆️ PRO — ${f.name} completed the Regional journey and is a professional fighter, now a Pro free agent!`,['Pro Fighter']);
       audit(user.email,'approved pro '+f.name);
     }else{a.status='declined';a.decidedAt=new Date().toISOString();audit(user.email,'declined pro '+f.name);}
   }
   if(p==='/admin/approve-gym'){
     const a=db.applications.find(x=>x.id===+b.id&&x.status==='pending');if(!a)return errPage(res,user,'Application not found.','/admin');
     const f=db.fighters.find(x=>x.id===a.fighterId);
     const gifted=!!(a.gifted||f?.giftedGym);
     if(!f||(!gifted&&(f.purse||0)<75000))return errPage(res,user,'Fighter no longer meets $75k gate.','/admin');
     if(!gifted)f.purse-=75000;a.status='approved';
     const g=launchGymFromTemplate(f,{name:a.gymName,logo:a.logo,color:a.color,specialty:a.specialty,templateKey:a.templateKey,gifted});
     audit(user.email,'approved gym, keys handed over: '+g.name);
   }
   if(p==='/admin/invitational'){
     const results=[];
     /* No catchweight: invitational brackets run per division. */
     for(const gender of DIVISIONS){
       let bracket=db.fighters.filter(f=>!f.retired&&f.division===gender).sort((a,b2)=>b2.ovr-a.ovr).slice(0,16);
       let round=1;
       while(bracket.length>1){const next=[];
         for(let i=0;i+1<bracket.length;i+=2){const A=bracket[i],B=bracket[i+1],r=simBout(A,B);
           const fightKey='inv-'+A.id+'-'+B.id+'-'+Date.now();
           recordBout(A,B.name,r,'invitational',20000+(r.winner==='me'?20000:0),{opponent:B,announce:false,fightKey});
           const r2=mirroredResult(r);
           recordBout(B,A.name,r2,'invitational',20000+(r.winner==='opp'?20000:0),{opponent:A,announce:false,fightKey});
           settleCalloutStake(A,B,r.winner==='me'?A:r.winner==='opp'?B:null,fightKey);
           announceFightResult(A,B,r,'invitational');
           next.push(r.winner==='opp'?B:A);}
         if(bracket.length%2)next.push(bracket[bracket.length-1]);
         bracket=next;round++;if(round>5)break;}
       const top4=db.fighters.filter(f=>!f.retired&&f.division===gender).sort((a,b2)=>(b2.careerEarnings||0)-(a.careerEarnings||0)).slice(0,4);
       top4.forEach(f=>{if(!f.gymEarned){f.gymEarned=true;f.pro=true;f.freeAgent=false;discordEvent('pro_promotion',f,`⬆️ PRO PROMOTION — ${f.name} finished top 4 in the ${gender} invitational and earned a professional gym!`,['Pro Fighter','Invitational Semifinalist']);}results.push(`${f.name} (${gender})`);});
     }
     db.settings.invitationalRun=true;wire(`🏆 Invitational complete. Gym-earned: ${results.join(', ')||'not enough fighters yet'}.`);
     audit(user.email,'ran invitational');
   }
   if(p==='/admin/sponsors'){
     if(!db.gyms.some(g=>!g.local))return errPage(res,user,'Sponsor Wars is on standby — it activates automatically when the Christmas winners are announced and the first template gym keys hand over.','/sponsors');
     activateSponsorWars('pro gyms live');
     const m=startSponsorMarket('founder started the market',true);
     if(!m)return errPage(res,user,'No open partnerships right now — every club already holds its one sponsor, or no sponsor is open. Terms run 3 fights; when one ends the market reopens itself.','/sponsors');
     audit(user.email,'started sponsor wars market');
   }
   if(p==='/admin/draft-lot'){
     const f=db.fighters.find(x=>x.id===+b.fighterId);
     if(!f||!isProFreeAgent(f))return errPage(res,user,'Draft lots are for Pro free agents only. Regional newcomers complete their journey and apply Pro first.','/admin');
     db.draftLots.push({id:nid(),fighterId:f.id,fighterName:f.name,currentBid:1,status:'open',bids:[],at:new Date().toISOString()});audit(user.email,'draft lot '+f.name);
   }
   if(p==='/admin/promote'){const f=db.fighters.find(x=>x.id===+b.fighterId);
     if(f&&!f.pro){f.pro=true;f.proSince=f.proSince||new Date().toISOString();f.proSource=f.proSource||'Founder promotion';if(!ownsGym(f)&&!hasActiveContract(f))f.freeAgent=true;discordEvent('pro_promotion',f,`⬆️ PRO PROMOTION — ${f.name} (${f.division}, ${f.style}) has been promoted to the professional ranks!`,['Pro Fighter']);wire(`⬆️ ${f.name} promoted to pro.`);}audit(user.email,'promote '+(f?.name||''));}
   if(p==='/admin/major-fight'){const f=db.fighters.find(x=>x.id===+b.fighterId);
     if(f){const text=(b.text||`🥊 MAJOR FIGHT — ${f.name} headlines the Christmas Card Dec 25!`).slice(0,280);
      discordEvent('major_fight',f,text,[]);wire(text);}audit(user.email,'major fight announce');}
   if(p==='/admin/wire'){if(b.text)wire(b.text.slice(0,280));audit(user.email,'wire post');}
   if(p==='/admin/purse'){const f=db.fighters.find(x=>x.id===+b.fighterId);
     if(f){const amt=Math.max(0,+b.amount||0);f.purse=(f.purse||0)+amt;f.careerEarnings=(f.careerEarnings||0)+amt;
       if(f.purse>=75000)f.gymEligible=true;audit(user.email,`purse ${amt} to ${f.name}`);}}
   if(p.startsWith('/admin/card-')){
    /* Wed/Sat builder: day=wednesday (Draftee grind) or saturday
       (Owner beef). Regional undercard every card, Pro meat last.
       One official card bout per fighter per week across both. */
    const day=b.day==='wednesday'?'wednesday':'saturday';
    const kind=day,dayName=day==='wednesday'?'Wednesday Grind':'Saturday Beef';
    if(day==='wednesday'){db.wednesdayCard=db.wednesdayCard||{status:'forming',kind,bouts:[]};}
    else db.card=db.card||{status:'forming',bouts:[]};
    const cardObj=day==='wednesday'?db.wednesdayCard:db.card;
    if(p==='/admin/card-manual'){
      if((cardObj.bouts||[]).some(bt=>bt.result))
       return errPage(res,user,'This card already has results — manual editing is locked. Past cards live in the Archive.','/admin');
      const info=leagueScheduleInfo();
      const rows=Array.from({length:12},(_,i)=>[b['a'+i]||'',b['b'+i]||'']);
      const built=buildManualBouts(rows,day,info.overall);
      if(built.error)return errPage(res,user,built.error,'/admin');
      try{if(cardObj&&(cardObj.bouts||[]).some(bt=>bt.result))archiveCompletedCard(cardObj,kind);}catch(e){console.error('archive before manual',e.message);}
      const manual={status:'built',kind,day,season:info.season,week:info.week,
       overallWeek:info.overall,bouts:built.bouts,at:new Date().toISOString(),
       manual:true,manualEditedAt:new Date().toISOString(),manualEditedBy:user.email,
       noCatchweight:true,protectedMoneyMatch:PROTECTED_MONEY_MATCH.join(' vs '),
       autoRun:false,scheduledAt:null,nextFightAt:null,announceAt:null,
       announcedAt:null,submittedAt:null,submittedBy:null};
      pruneCardEngagement(cardObj?.cardInstanceId);resetCardEngagement(manual,kind);
      if(day==='wednesday')db.wednesdayCard=manual;else db.card=manual;
      const lines=built.bouts.map(bt=>bt.slot+': '+bt.aName+' vs '+bt.bName).join(' · ');
      wire(`✏️ ${dayName.toUpperCase()} HAND-SET — Season ${info.season} Week ${info.week}: ${lines}. Regional undercard first, Pro meat last, main event last. Not submitted yet — Submit is the final approve.`);
      audit(user.email,day+' card manual edit ('+built.bouts.length+' bouts)');}
    if(p==='/admin/card-build'){ensureRealCallouts();ensureMidweekCalloutCard();
      const info=leagueScheduleInfo();
      const active=db.fighters.filter(f=>!f.retired&&!f.auctionPool);
      const booked=new Set();
      /* Already booked/fought on either card this week = out. */
      for(const c of[db.card,db.wednesdayCard,db.midweekCard]){
       if(c===cardObj)continue; /* rebuilding this card frees its own fighters */
       (c?.bouts||[]).filter(bt=>!bt.result).forEach(bt=>{booked.add(bt.aId);booked.add(bt.bId);});}
      for(const bout of db.bouts||[])
       if(bout.overallWeek===info.overall&&(bout.kind==='saturday'||bout.kind==='wednesday')&&bout.fighterId)
        booked.add(bout.fighterId);
      /* NO catchweight builder: candidate pairs only inside the
         same gender/division. An odd division leaves its
         LOWEST-ranked fighter unpaired; a leftover Pro is the
         lonely Pro and fights a same-division Regional instead. */
      const queuedLater=queuedNextCardCallouts().filter(c=>(c.targetOverallWeek||0)>info.overall
       ||((c.targetOverallWeek||0)===info.overall&&(c.targetDay||'saturday')!==day));
      const boutFromPair=(A,B,level,focus,extra={})=>{
       const heat=pairHeat(A.id,B.id);
       booked.add(A.id);booked.add(B.id);
       const bt={aId:A.id,bId:B.id,result:null,callout:false,level,focus,
        repOnLine:heat.bookedRepOnLine||0,
        repScore:(A.reputation||0)+(B.reputation||0),
        starScore:starPower(A)+starPower(B),
        mainEligible:(repTier(A).mainEvent||repTier(B).mainEvent)?1:0,
        eloScore:(A.elo||1000)+(B.elo||1000),...extra};
       return annotateBoutDivision(bt,A,B);};
      const candidatePairs=pool=>{
       const groups=new Map();
       for(const f of pool.filter(f=>!booked.has(f.id))){
        if(!groups.has(f.division))groups.set(f.division,[]);
        groups.get(f.division).push(f);}
       const pairs=[],leftovers=[];
       for(const list0 of groups.values()){
        const list=[...list0].sort((a,b)=>(b.elo||1000)-(a.elo||1000));
        const usable=list.length%2?list.slice(0,-1):list;
        if(list.length%2)leftovers.push(list[list.length-1]); /* lowest ranked */
        if(usable.length<2)continue;
        const seeded=usable.map((f,i)=>({fighter:f,seed:i+1,elo:f.elo||1000}));
        const pairCost=(a,b)=>Math.abs(a.elo-b.elo)*2+Math.abs(a.seed-b.seed)
         +(pairFoughtOrBooked(a.fighter.id,b.fighter.id)?100000:0) /* no repeats; accepted callout rematches seed separately, first */
         +(queuedLater.some(c=>(c.fromId===a.fighter.id&&c.toId===b.fighter.id)
           ||(c.fromId===b.fighter.id&&c.toId===a.fighter.id))?100000:0)
         +(protectedMoneyMatchBlocked(a.fighter,b.fighter,info.overall)?100000:0);
        for(const[x,y]of bestPairings(seeded,pairCost)){
         if(protectedMoneyMatchBlocked(x.fighter,y.fighter,info.overall)
          ||pairIsRematchExcluding(x.fighter.id,y.fighter.id,cardObj))
          leftovers.push(x.fighter,y.fighter);
         else pairs.push([x.fighter,y.fighter]);}}
       return{pairs,leftovers};};
      /* Presser callouts queued for THIS card seed first — only if
         still legal: same division, same level. A Pro can never
         seed a presser callout vs a Regional. */
      const calloutPairs=[];
      for(const c of queuedNextCardCallouts(info.overall,day)){
       if(calloutPairs.length>=4)break;
       const A=db.fighters.find(f=>f.id===c.fromId),B=db.fighters.find(f=>f.id===c.toId);
       if(!A||!B||A.retired||B.retired||A.auctionPool||B.auctionPool)continue;
       if(!sameDivision(A,B)||!!A.pro!==!!B.pro)continue;
       if(protectedMoneyMatchBlocked(A,B,info.overall))continue;
       if(pairIsRematch(A.id,B.id)&&(c.stake||0)*2<REMATCH_MIN_TOTAL_REP)continue; /* rematch under 50 total never seeds */
       if(booked.has(A.id)||booked.has(B.id))continue;
       calloutPairs.push(boutFromPair(A,B,A.pro?'pro':'regional','callout',
        {callout:true,calloutId:c.id,repOnLine:(c.stake||0)*2}));}
      const proCallouts=calloutPairs.filter(bt=>bt.level==='pro');
      const regCallouts=calloutPairs.filter(bt=>bt.level!=='pro');
      /* Focus pool first, fillers only to reach a 3-fight Pro meat:
         Wed = signed Draftees, Sat = gym Owners. Fillers are
         independent/free-agent Pros, then the other group. Pairing
         is same-division only, across focus groups if needed. */
      const primary=day==='wednesday'
       ?active.filter(f=>f.pro&&!ownsGym(f)&&hasActiveContract(f))
       :active.filter(f=>f.pro&&ownsGym(f));
      const fillers=active.filter(f=>f.pro&&!primary.includes(f))
       .sort((a,b)=>((ownsGym(a)||hasActiveContract(a)?1:0)-(ownsGym(b)||hasActiveContract(b)?1:0)));
      const focusRank=new Map();
      primary.forEach(f=>focusRank.set(f.id,0));
      fillers.forEach(f=>focusRank.set(f.id,(ownsGym(f)||hasActiveContract(f))?2:1));
      const proPool=[...new Map([...primary,...fillers].map(f=>[f.id,f])).values()];
      const proCand=candidatePairs(proPool);
      const pairStar=pr=>starPower(pr[0])+starPower(pr[1]);
      const pairFocus=pr=>Math.min(...pr.map(f=>focusRank.get(f.id)??2));
      const sortedProCand=[...proCand.pairs]
       .sort((x,y)=>(pairFocus(x)-pairFocus(y))||(pairStar(y)-pairStar(x)));
      const selectedPro=[];
      for(const pr of sortedProCand){
       if(proCallouts.length+selectedPro.length>=4)break;
       if(pairFocus(pr)===0)selectedPro.push(pr);}
      if(proCallouts.length+selectedPro.length<3)
       for(const pr of sortedProCand){
        if(proCallouts.length+selectedPro.length>=3)break;
        if(!selectedPro.includes(pr))selectedPro.push(pr);}
      const proFocus=(A,B)=>day==='wednesday'
       ?(hasActiveContract(A)&&hasActiveContract(B)?'draftees':'pro-fill')
       :(ownsGym(A)&&ownsGym(B)?'owners':'pro-fill');
      let proPairs=[...proCallouts,
       ...selectedPro.map(([A,B])=>boutFromPair(A,B,'pro',proFocus(A,B)))];
      /* Regional pool splits across Wed/Sat (one bout per fighter
         per week): hold pairs back for the other card's undercard
         unless the pool is deep enough for 2 pairs on both. */
      const regPoolCount=active.filter(f=>!f.pro&&!booked.has(f.id)).length;
      const regMax=regPoolCount>=8?2:1;
      /* Lonely Pros: lowest-ranked leftover Pro per odd division
         (or the only Pro in the division) fights a same-division
         Regional — stated purse awards, Elo/rank build, Pro record
         vs Amateur record. No same-division Regional = no bout,
         never a cross-division catchweight. */
      const unmatchedLonely=[];
      const lonelyLeftovers=[...proCand.leftovers]
       .filter(f=>!booked.has(f.id))
       .sort((a,b)=>((focusRank.get(a.id)??2)-(focusRank.get(b.id)??2))
        ||((a.elo||1000)-(b.elo||1000)));
      for(const pro of lonelyLeftovers){
       if(proPairs.length>=4)break;
       if(booked.has(pro.id))continue;
       const reg=active.filter(f=>!f.pro&&!booked.has(f.id)&&f.division===pro.division)
        .sort((a,b)=>Math.abs((a.elo||1000)-(pro.elo||1000))-Math.abs((b.elo||1000)-(pro.elo||1000)))[0];
       if(!reg){unmatchedLonely.push(pro);continue;}
       proPairs.push(boutFromPair(pro,reg,'pro','lonely-pro',
        {lonelyPro:true,proRegional:true}));}
      proPairs.sort((x,y)=>(x.repOnLine-y.repOnLine)||((x.mainEligible||0)-(y.mainEligible||0))||((x.starScore||0)-(y.starScore||0))||(x.eloScore-y.eloScore));
      const proSlots=proPairs.length>=4?['Preliminaries','Undercard','Co-Main Event','Main Event']
       :['Undercard','Co-Main Event','Main Event'].slice(3-proPairs.length);
      proPairs.forEach((pr,i)=>{
       const base=proSlots[i];
       if(pr.lonelyPro){pr.slot=base+' — Lonely Pro vs Regional';return;}
       const fa=db.fighters.find(f=>f.id===pr.aId),fb=db.fighters.find(f=>f.id===pr.bId);
       pr.slot=placementSlotLabel(base,fa,fb);pr.statusLabel=boutStatusLabel(fa,fb);});
      const regCand=candidatePairs(active.filter(f=>!f.pro));
      const regSelected=[...regCand.pairs].sort((x,y)=>pairStar(y)-pairStar(x))
       .slice(0,Math.max(0,regMax-regCallouts.length));
      const regPairs=[...regCallouts,
       ...regSelected.map(([A,B])=>boutFromPair(A,B,'regional','regional'))];
      regPairs.forEach((pr,i)=>pr.slot='Regional Undercard '+(i+1));
      const pairs=[...regPairs,...proPairs];
      /* Past card with results is archived before the rebuild
         replaces it — history lives at /archive, nav stays clean. */
      try{if(cardObj&&(cardObj.bouts||[]).some(bt=>bt.result))archiveCompletedCard(cardObj,kind);}catch(e){console.error('archive before rebuild',e.message);}
      const built={status:'built',kind,day,season:info.season,week:info.week,
       overallWeek:info.overall,bouts:pairs,at:new Date().toISOString(),
       noCatchweight:true,
       unmatchedLonelyPros:unmatchedLonely.map(f=>f.name+' ('+f.division+')')};
      pruneCardEngagement(cardObj?.cardInstanceId);resetCardEngagement(built,kind);
      if(day==='wednesday')db.wednesdayCard=built;else db.card=built;
      const lonelyCount=pairs.filter(pr=>pr.proRegional).length;
      wire(`🥊 ${dayName} card built — Season ${info.season} Week ${info.week}. Submit to schedule it.`);
      audit(user.email,day+' card build');}
    if(p==='/admin/card-submit'){
      if(cardProtectedBout(cardObj))
       return errPage(res,user,protectedMoneyMatchText()+' Rebuild/hand-set the card with Dylan and Tee vs other Heavyweights, then submit.','/admin');
      const cross=(cardObj.bouts||[]).filter(bt=>!bt.result).find(bt=>{
       const a=db.fighters.find(f=>f.id===bt.aId),bb=db.fighters.find(f=>f.id===bt.bId);
       return a&&bb&&!sameDivision(a,bb);});
      if(cross)return errPage(res,user,'No catchweight bouts — this card has a cross-division pairing. Rebuild the card same gender/division; the lowest-ranked Pro left over fights a same-division Regional.','/admin');
      if(!(cardObj.bouts||[]).length||cardObj.bouts.every(bt=>bt.result))
       return errPage(res,user,'Build a card with unrun fights first, then submit.','/admin');
      const info0=leagueScheduleInfo();
      const startsAt=b.startsAt?parseChicagoLocal(b.startsAt)
       :(day==='wednesday'?wednesdayBellAt(info0.overall):nextSaturdayBell());
      if(!startsAt||startsAt<Date.now()-60000)
       return errPage(res,user,'That first-bell time is in the past. Pick a future time or leave blank for the scheduled '+dayName+' bell.','/admin');
      scheduleCard(cardObj,startsAt);
      cardObj.submittedAt=new Date().toISOString();cardObj.submittedBy=user.email;
      for(const bt of cardObj.bouts||[]){if(!bt.calloutId)continue;
       const c=(db.callouts||[]).find(x=>x.id===bt.calloutId);
       if(c&&c.status==='accepted'){c.bookedFor=day+'-card';c.cardSlot=bt.slot;}}
      const info=leagueScheduleInfo(startsAt);
      cardObj.season=info.season;cardObj.week=info.week;cardObj.overallWeek=info.overall;
      const lines=cardObj.bouts.map(bt=>{const a=db.fighters.find(f=>f.id===bt.aId),bb=db.fighters.find(f=>f.id===bt.bId);
       return bt.slot+': '+(a?.name||bt.aName||'TBA')+' vs '+(bb?.name||bt.bName||'TBA')+(bt.proRegional?' (lonely Pro vs Regional, '+esc(a?.division||'')+')':'');}).join(' · ');
      wire(`🗓️ ${dayName.toUpperCase()} SUBMITTED + SCHEDULED — Season ${info.season} Week ${info.week} (${info.type}). ${lines}. Approaches lock ${fmtCT(startsAt-2*3600e3)}, first bell ${fmtCT(startsAt)}. ${cardFocusText(day)} Fight by fight.`);
      const f0=db.fighters.find(f=>f.id===cardObj.bouts[0]?.aId);
      if(f0)discordEvent('major_fight',f0,`🗓️ ${dayName} Season ${info.season} Week ${info.week} scheduled — first bell ${fmtCT(startsAt)}. ${lines}`.slice(0,280),[]);
      audit(user.email,day+' card submit+schedule '+new Date(startsAt).toISOString());}
    if(p==='/admin/card-unschedule'){
      cardObj.autoRun=false;cardObj.status='built';cardObj.scheduledAt=null;
      cardObj.nextFightAt=null;cardObj.announceAt=null;cardObj.announcedAt=null;
      wire(`🗓️ ${dayName} card unscheduled by Admin — auto-run off until it is submitted again.`);
      audit(user.email,day+' card unschedule');}
    if(p==='/admin/card-publish'){
      if(cardProtectedBout(cardObj))
       return errPage(res,user,protectedMoneyMatchText()+' Rebuild/hand-set the card first.','/admin');
      const cross=(cardObj.bouts||[]).filter(bt=>!bt.result).find(bt=>{
       const a=db.fighters.find(f=>f.id===bt.aId),bb=db.fighters.find(f=>f.id===bt.bId);
       return a&&bb&&!sameDivision(a,bb);});
      if(cross)return errPage(res,user,'No catchweight bouts — this card has a cross-division pairing. Rebuild the card same gender/division first.','/admin');
      cardObj.status='published';const txt=`🥊 ${dayName.toUpperCase()} CARD PUBLISHED — Season `+(cardObj.season||leagueScheduleInfo().season)+' Week '+(cardObj.week||leagueScheduleInfo().week)+': '+cardObj.bouts.map(bt=>{const a=db.fighters.find(f=>f.id===bt.aId),b=db.fighters.find(f=>f.id===bt.bId);return bt.slot+': '+(a?.name||bt.aName||'TBA')+' vs '+(b?.name||bt.bName||'TBA')+(bt.proRegional?' (lonely Pro vs Regional)':'');}).join(' · ')+(cardObj.scheduledAt?' · Approaches lock '+fmtCT(Date.parse(cardObj.scheduledAt)-2*3600e3)+', first bell '+fmtCT(Date.parse(cardObj.scheduledAt))+', auto-run fight by fight.':' · Submit the card to schedule the auto-run.');wire(txt);const f0=db.fighters.find(f=>f.id===cardObj.bouts[0]?.aId);if(f0)discordEvent('major_fight',f0,txt.slice(0,280),[]);audit(user.email,day+' card publish');}
    if(p==='/admin/card-lock'){cardObj.status='locked';wire(`🔒 ${dayName} card approaches locked.`);audit(user.email,day+' card lock');}
    if(p==='/admin/card-announce-next'){const nx=cardObj.bouts.find(bt=>!bt.result);
      if(!nx)return errPage(res,user,'No next fight to announce — card complete or not built.','/card');
      cardObj.nextFightAt=new Date(Date.now()+5*60000).toISOString();cardObj.status='live';
      const a=db.fighters.find(f=>f.id===nx.aId),bb=db.fighters.find(f=>f.id===nx.bId);
      const txt=`📣 NEXT FIGHT IN 5 MINUTES — ${dayName} ${nx.slot}: ${a?.name||nx.aName||'TBA'} vs ${bb?.name||nx.bName||'TBA'}! Get to the Card tab, viewers earn fighters PPV FXP win or lose.`;
      wire(txt);if(a)discordEvent('major_fight',a,txt,[]);audit(user.email,day+' card announce next '+nx.slot);}
    if(p==='/admin/card-run'||p==='/admin/card-run-next'){
      const bt=runNextCardFight(cardObj,{kind});
      if(!bt)return errPage(res,user,'No runnable fight left on the card.','/card');
      const nx=cardObj.bouts.find(x=>!x.result);
      if(nx&&cardObj.autoRun)cardObj.nextFightAt=new Date(Date.now()+2*60000).toISOString();
      audit(user.email,day+' card run ONE fight');}
    await saveCritical();return redirect(res,'/card#live-pacing');
   }
   if(p==='/admin/draft-bid'){const lot=db.draftLots.find(l=>l.id===+b.lotId&&l.status==='open');const g=db.gyms.find(x=>x.id===+b.gymId);
     if(lot&&g&&!g.local&&gymRosterFull(g))return errPage(res,user,g.name+' roster is FULL ('+GYM_ROSTER_MAX+' max — owner + one signed fighter).','/admin');
     if(lot&&g&&!g.local){lot.currentBid=(lot.currentBid||1)+1;lot.leaderGymId=g.id;lot.bids.push({gymId:g.id,bid:lot.currentBid,at:new Date().toISOString()});audit(user.email,'draft bid '+lot.fighterName);}}
   if(p==='/admin/draft-close'){const lot=db.draftLots.find(l=>l.id===+b.lotId&&l.status==='open');
     if(lot){const f=db.fighters.find(x=>x.id===lot.fighterId),g=db.gyms.find(x=>x.id===lot.leaderGymId);
       if(f&&g&&gymRosterFull(g,f.id))return errPage(res,user,g.name+' roster is FULL ('+GYM_ROSTER_MAX+' max — owner + one signed fighter). Lot stays open.','/admin');
       lot.status='closed';
       if(f&&g){signFighterToGym(f,g,'draft',{detail:`Drafted for ${lot.currentBid} pts`});}
       audit(user.email,'draft close '+lot.fighterName);}}
   if(p==='/admin/wipe'){
     if(b.confirm!=='WIPE BETA')return errPage(res,user,'Type WIPE BETA exactly to wipe.','/admin');
     db.fighters=[];db.bouts=[];db.applications=[];db.proApplications=[];db.offers=[];db.draftLots=[];db.bracket=null;db.auction=null;db.gyms=db.gyms.filter(g=>g.local);
     db.settings.invitationalRun=false;db.gymTemplates=[];ensureGymTemplates();db.settings.sponsorWarsStatus='standby';db.settings.sponsorWarsActivatedAt=null;db.settings.sponsorWarsReason=null;db.settings.christmasProTransitionAt=null;db.settings.christmasSubstitution=null;wire('🧹 Beta data wiped. Founding class reset. Template gyms back on standby, Sponsor Wars standby, silent auction reset.');audit(user.email,'WIPE BETA');
   }
   if(p.startsWith('/admin/bracket-')){
     if(p==='/admin/bracket-substitution'){
       if(db.bracket&&bracketMatches(db.bracket).some(m=>m.result))
         return errPage(res,user,'Christmas Card already has results — substitution override is locked. It stays as run.','/bracket');
       if(b.action==='clear'){
         db.settings.christmasSubstitution=null;
         wire('🔁 SUBSTITUTION OVERRIDE CLEARED — Christmas Card seeding returns to dynamic even/odd. Re-seed before the first result.');
         audit(user.email,'christmas substitution clear');
       }else{
         const outName=String(b.outName||'').trim(),inName=String(b.inName||'').trim(),opponentName=String(b.opponentName||'').trim();
         const all=db.fighters.filter(f=>!f.retired);
         const find=n=>all.find(f=>normName(f.name)===normName(n));
         const outF=find(outName),inF=find(inName),oppF=opponentName?find(opponentName):null;
         if(!outF||!inF||outF===inF)
           return errPage(res,user,'Substitution needs two different signed fighters — check the OUT and IN names exactly as signed.','/bracket');
         if(opponentName&&(!oppF||oppF===outF||oppF===inF))
           return errPage(res,user,'Opponent must be a signed fighter other than the OUT and IN fighters.','/bracket');
         db.settings.christmasSubstitution={outName:outF.name,inName:inF.name,
          opponentName:oppF?oppF.name:null,setBy:user.email||'Admin/Founder',setAt:new Date().toISOString()};
         wire(`🔁 SUBSTITUTION — ${outF.name} gives his Christmas Card spot to ${inF.name}${oppF?' vs '+oppF.name:''}. ${outF.name} is out, ${inF.name} is in. Re-seed locks it before the first result.`);
         audit(user.email,`christmas substitution ${inF.name} in for ${outF.name}${oppF?' vs '+oppF.name:''}`);
       }
       await saveCritical();return redirect(res,'/bracket');
     }
     if(p==='/admin/bracket-build'){
       if(db.bracket&&bracketMatches(db.bracket).some(m=>m.result))
         return errPage(res,user,'Bracket already has results — re-seeding would wipe recorded bouts. It stays as run.','/bracket');
       const built=buildChristmasBracket();
       if(!built.ok)return errPage(res,user,'Could not seed Christmas Card — need '+built.missing.join(', ')+'. Seed again once they join.','/bracket');
       audit(user.email,'bracket seed/build');
     }
     if(p==='/admin/bracket-run-all')
       return errPage(res,user,'Run-all is disabled. Christmas Card runs fight by fight: announce next, run ONE, replay, repeat.','/bracket');
     if(p==='/admin/bracket-announce-next'){
       if(!db.bracket)return errPage(res,user,'Seed the bracket first.','/bracket');
       const nx=nextBracketMatch(db.bracket);
       if(!nx)return errPage(res,user,'No next match to announce.','/bracket');
       db.bracket.nextFightAt=new Date(Date.now()+5*60000).toISOString();
       const a=db.fighters.find(f=>f.id===nx.aId),bb=db.fighters.find(f=>f.id===nx.bId);
       const txt=`📣 NEXT FIGHT IN 5 MINUTES — Christmas Card ${nx.slot}${nx.cardLabel?' ('+nx.cardLabel+')':''}: ${a?.name||nx.aName||'TBA'} vs ${bb?.name||nx.bName||'TBA'}! ⭐ ${pairHeat(nx.aId,nx.bId,nx.aName,nx.bName).repOnLine} Rep on the line. Winner is gifted a gym. ${db.bracket.winnerCount||db.bracket.gymCount||''} winners, ${db.bracket.gymCount||''} gyms. Get to the Card tab.`;
       wire(txt);if(a)discordEvent('major_fight',a,txt,[]);audit(user.email,'bracket announce next '+nx.slot);
     }
     if(p==='/admin/bracket-run-next'){
       if(!db.bracket)return errPage(res,user,'Seed the bracket first.','/bracket');
       const next=nextBracketMatch(db.bracket);
       if(!next)return errPage(res,user,db.bracket.status==='complete'?'Bracket already complete.':'No runnable match — waiting on fighters to advance.','/bracket');
       runBracketMatch(db.bracket,next);db.bracket.nextFightAt=null;
       const nx2=nextBracketMatch(db.bracket);
       if(nx2)wire(`⏭️ NEXT UP — Christmas Card ${nx2.slot}: ${db.fighters.find(f=>f.id===nx2.aId)?.name||nx2.aName||'TBA'} vs ${db.fighters.find(f=>f.id===nx2.bId)?.name||nx2.bName||'TBA'}. Watch the replay, next bell announced soon.`);
       audit(user.email,'bracket run ONE fight '+next.slot);
     }
     await saveCritical();return redirect(res,'/bracket');
   }
   saveDB();return redirect(res,'/admin');
  }

  return send(res,404,layout('Not found',user,'<div class="card narrow"><h1>404</h1><p>That page tapped out.</p><a class="btn" href="/">Home</a></div>'));
 }catch(e){console.error(e);return send(res,500,layout('Error',user,'<div class="card narrow"><h1>Something broke</h1><p class="muted">Logged server-side. Try again.</p></div>'));}
});
initDB().then(()=>{migrateDB();try{maybeAuctionResetResume();}catch(e){console.error('auction reset resume',e.message);}try{maybeQueueAuctionPauseAnnouncement();}catch(e){console.error('auction pause announce',e.message);}try{maybeQueueAuctionRulesAnnouncement();}catch(e){console.error('auction rules announce',e.message);}try{maybeQueueAuctionOneBidAnnouncement();}catch(e){console.error('auction one-bid announce',e.message);}try{maybeQueueChristmasCardMovedAnnouncement();}catch(e){console.error('christmas card moved announce',e.message);}try{maybeQueueSeasonScheduleAnnouncement();}catch(e){console.error('season schedule announce',e.message);}try{maybeQueuePresserCalloutsAnnouncement();}catch(e){console.error('presser callouts announce',e.message);}try{maybeQueueWedSatAnnouncement();}catch(e){console.error('wed sat announce',e.message);}try{maybeQueueNoCatchweightAnnouncement();}catch(e){console.error('no catchweight announce',e.message);}try{maybeQueueGymSparringAnnouncement();}catch(e){console.error('gym sparring announce',e.message);}try{maybeQueueGymRolesAnnouncement();}catch(e){console.error('gym roles announce',e.message);}try{maybeQueueGymStructureAnnouncement();}catch(e){console.error('gym structure announce',e.message);}try{maybeQueueArchiveRankingsAnnouncement();}catch(e){console.error('archive rankings announce',e.message);}try{maybeQueueSplitRecordsAnnouncement();}catch(e){console.error('split records announce',e.message);}try{maybeQueueWeightCardResetAnnouncement();}catch(e){console.error('weight card reset announce',e.message);}try{maybeQueueChristmasTrainingAnnouncement();}catch(e){console.error('christmas training announce',e.message);}try{maybeCreditJayChristmasTraining();}catch(e){console.error('christmas 2.5x everyone credit',e.message);}try{maybeQueueCalloutResetAnnouncement();}catch(e){console.error('callout reset announce',e.message);}try{maybeQueueActionV8OfficialAnnouncement();}catch(e){console.error('action v8 official announce',e.message);}try{maybeQueueDopamineDeclutterAnnouncement();}catch(e){console.error('dopamine declutter announce',e.message);}try{maybeQueuePixelCardAnnouncement();}catch(e){console.error('pixel card announce',e.message);}try{maybeQueueSwipeFxpBetsAnnouncement();}catch(e){console.error('swipe fxp bets announce',e.message);}try{maybeQueueGymWarsAnnouncement();}catch(e){console.error('gym wars announce',e.message);}try{maybeQueueInfinityAnnouncement();}catch(e){console.error('uvc infinity announce',e.message);}try{maybeQueueWatchLiveAnnouncement();}catch(e){console.error('watch live announce',e.message);}try{maybeQueueGymLogoAnnouncement();}catch(e){console.error('gym logo announce',e.message);}try{maybeQueueSubmissionSpecialtyAnnouncement();}catch(e){console.error('submission specialty announce',e.message);}try{maybeQueueGymNameRolesBackdateAnnouncement();}catch(e){console.error('gym name roles backdate announce',e.message);}try{maybeGiftTrainingCreditConfusion();}catch(e){console.error('training credit gift',e.message);}try{maybeGiftEveryoneTrainingCredits();}catch(e){console.error('training credit everyone gift',e.message);}try{maybeAnnounceTrainingCreditExtraSession();}catch(e){console.error('training credit extra session announce',e.message);}try{maybeApplyDivisionChanges();}catch(e){console.error('division changes',e.message);}try{maybeApplyRevisedSaturdayCard();}catch(e){console.error('revised saturday card',e.message);}try{maybeAddMcBethSaturdayCatchUp();}catch(e){console.error('mcbeth saturday catchup',e.message);}try{maybeAddMasonDevonSaturdayLonelyPros();}catch(e){console.error('mason devon lonely pros',e.message);}try{maybeRestoreSaturdayCardWeek1();}catch(e){console.error('saturday restore',e.message);}try{maybeBookWednesdayGrindWeek1();}catch(e){console.error('wednesday grind booking',e.message);}try{maybeEnforceRematch50();}catch(e){console.error('rematch 50',e.message);}try{maybeRelabelCardPlacements();}catch(e){console.error('card placement labels',e.message);}try{maybeAdminTradeMasonSteveTee();}catch(e){console.error('admin trade mason steve tee',e.message);}try{maybeResetPracticeSparGift();}catch(e){console.error('practice spar reset gift',e.message);}try{settleChristmasViewerFxp();}catch(e){console.error('christmas viewer fxp',e.message);}try{ensureMidweekCalloutCard();maybeAutoRunCards();}catch(e){console.error('auto card boot',e.message);}setInterval(()=>{try{maybeAuctionResetResume();}catch(e){console.error('auction reset resume',e.message);}try{maybeQueueSeasonScheduleAnnouncement();}catch(e){console.error('season schedule announce',e.message);}try{settleChristmasViewerFxp();}catch(e){console.error('christmas viewer fxp',e.message);}try{maybeAdminTradeMasonSteveTee();}catch(e){console.error('admin trade mason steve tee',e.message);}try{maybeApplyDivisionChanges();}catch(e){console.error('division changes',e.message);}try{maybeAddMcBethSaturdayCatchUp();}catch(e){console.error('mcbeth saturday catchup',e.message);}try{maybeAddMasonDevonSaturdayLonelyPros();}catch(e){console.error('mason devon lonely pros',e.message);}try{maybeRestoreSaturdayCardWeek1();}catch(e){console.error('saturday restore',e.message);}try{maybeBookWednesdayGrindWeek1();}catch(e){console.error('wednesday grind booking',e.message);}try{maybeEnforceRematch50();}catch(e){console.error('rematch 50',e.message);}try{maybeRelabelCardPlacements();}catch(e){console.error('card placement labels',e.message);}try{maybeAutoRunCards();}catch(e){console.error('auto card',e.message);}},15000).unref();try{maybeSponsorMarket();}catch(e){console.error('sponsor market boot',e.message);}
setInterval(()=>{try{maybeSponsorMarket();}catch(e){console.error('sponsor market tick',e.message);}},5000).unref();
server.listen(PORT,()=>console.log(`UVC launch candidate listening on :${PORT} db=${dbKind()}`));});
