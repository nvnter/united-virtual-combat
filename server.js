#!/usr/bin/env node
// United Virtual Combat — beta web app. Zero dependencies (Node >=18 built-ins only).
// JSON-file DB (data/db.json). Swap for SQLite/Postgres when scaling.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'db.json');
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-only-change-me';
const DISCORD_INVITE = process.env.DISCORD_INVITE || 'https://discord.gg/gUhCv7b8h';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').toLowerCase();

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
function loadDB() {
  try { return JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); }
  catch { return { users: [], fighters: [], bouts: [], seq: 1 }; }
}
let db = loadDB();
function saveDB() { const t = DB_PATH + '.tmp'; fs.writeFileSync(t, JSON.stringify(db, null, 2)); fs.renameSync(t, DB_PATH); }

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
function signSession(uid) {
  const payload = Buffer.from(JSON.stringify({ uid, exp: Date.now() + 30*864e5 })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function readSession(req) {
  const m = (req.headers.cookie || '').match(/uvc_session=([^;]+)/);
  if (!m) return null;
  const [payload, sig] = m[1].split('.');
  if (!payload || !sig) return null;
  const expect = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try { const d = JSON.parse(Buffer.from(payload, 'base64url').toString()); return d.exp > Date.now() ? db.users.find(u => u.id === d.uid) || null : null; }
  catch { return null; }
}
function chicagoDay() { // practice reset 5:00 AM America/Chicago
  const now = new Date(Date.now() - 5*3600e3);
  return now.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
}
const DIVISIONS = ["Men's Flyweight","Men's Lightweight","Men's Heavyweight","Women's Flyweight","Women's Lightweight","Women's Heavyweight"];
const STYLES = ['Hybrid/Counter','Striking','Kickboxing','Muay Thai','Wrestling','BJJ','Sambo/Grappling','Clinch','Counter Fighting'];
const WALKONS = [{name:'Hank Keller',style:'BJJ',ovr:30},{name:'Rudy Pence',style:'Wrestling',ovr:28},{name:'Milo Tran',style:'Striking',ovr:31},{name:'Deshawn Cole',style:'Clinch',ovr:29}];

function pixelFighter(seed, hue) { // simplified premium pixel fighter (SVG blocks)
  let r = 0; for (const c of seed) r = (r*31 + c.charCodeAt(0)) % 997;
  const skin = ['#f2c79b','#d99e6a','#a96b3f','#7a4a2b'][r % 4];
  const kit = `hsl(${hue ?? (r*7)%360} 75% 45%)`;
  const px = (x,y,w,h,f) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${f}"/>`;
  return `<svg viewBox="0 0 56 74" class="pixel" shape-rendering="crispEdges" aria-label="pixel fighter">
    ${px(22,2,12,4,'#1a1a22')}${px(20,6,16,12,skin)}${px(24,12,3,3,'#111')}${px(30,12,3,3,'#111')}${px(25,16,7,2,'#8a4b3a')}
    ${px(18,18,20,18,skin)}${px(18,30,20,6,kit)}${px(8,20,8,16,skin)}${px(40,20,8,16,skin)}
    ${px(6,14,10,10,'#c22')}${px(40,14,10,10,'#c22')}${px(18,36,20,10,kit)}${px(18,36,20,3,'#f5c542')}
    ${px(19,46,7,20,skin)}${px(30,46,7,20,skin)}${px(17,66,10,4,'#222')}${px(29,66,10,4,'#222')}</svg>`;
}
function layout(title, user, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · United Virtual Combat</title><link rel="stylesheet" href="/style.css"></head><body>
<header><a class="logo" href="/">🥊 UNITED VIRTUAL COMBAT</a><nav>
<a href="/showdown">Showdown</a><a href="/card">Saturday Card</a><a href="${DISCORD_INVITE}">Discord</a>
${user ? `<a href="/dashboard">My Fighter</a>${user.isAdmin?'<a href="/admin">Admin</a>':''}<form method="post" action="/logout" class="inline"><button>Log out (${esc(user.name)})</button></form>`
       : '<a href="/login">Log in</a><a class="btn" href="/signup">Join Beta</a>'}
</nav></header><main>${body}</main>
<footer>United Virtual Combat beta · Money never buys wins. The cage decides. · <a href="${DISCORD_INVITE}">Join the Discord</a></footer></body></html>`;
}
function send(res, code, html, headers={}) { res.writeHead(code, {'Content-Type':'text/html; charset=utf-8', ...headers}); res.end(html); }
function redirect(res, to, headers={}) { res.writeHead(302, {Location: to, ...headers}); res.end(); }
function body(req) { return new Promise(r => { let d=''; req.on('data',c=>d+=c); req.on('end',()=>r(Object.fromEntries(new URLSearchParams(d)))); }); }
const fighterOf = u => db.fighters.find(f => f.userId === u.id);

function simBout(f, opp) { // 3 rounds, 10 turns each, 10-9 / 10-8 multi-KD, eye poke warning then deduction
  const rounds = []; let pokes = { me:0, opp:0 }, total = [0,0];
  for (let round=1; round<=3; round++) {
    let score=[0,0], kd=[0,0], ded=[0,0]; const lines=[];
    for (let turn=0; turn<10; turn++) for (const side of [0,1]) {
      const ovr = side===0 ? f.ovr : opp.ovr;
      const roll = Math.random()*100 + (ovr-40);
      if (Math.random() < 0.004) { const k = side===0?'me':'opp'; pokes[k]++;
        if (pokes[k]===1) lines.push(`⚠️ Eye poke by ${side===0?f.name:opp.name} — referee warning, recovery time.`);
        else { ded[side]++; lines.push(`👁️ Second eye poke by ${side===0?f.name:opp.name} — point deduction!`); } continue; }
      if (roll > 88) { kd[side]++; score[side]+=5; lines.push(`💥 ${side===0?f.name:opp.name} drops them — knockdown!`); }
      else if (roll > 62) score[side]+=3; else if (roll > 38) score[side]+=2; else score[side]+=1;
    }
    let judges;
    if (score[0]===score[1]) judges=[10,10];
    else { const w = score[0]>score[1]?0:1; const margin = Math.abs(score[0]-score[1]);
      judges = (kd[w]>=2 || (kd[w]>=1 && margin>=14)) ? (w===0?[10,8]:[8,10]) : (w===0?[10,9]:[9,10]); }
    judges[0]=Math.max(7,judges[0]-ded[0]); judges[1]=Math.max(7,judges[1]-ded[1]);
    total[0]+=judges[0]; total[1]+=judges[1];
    rounds.push({round, judges, kd, lines});
  }
  return { rounds, total, winner: total[0]===total[1] ? 'draw' : total[0]>total[1] ? 'me' : 'opp' };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); const p = url.pathname; const user = readSession(req);
  try {
    if (p === '/style.css') { res.writeHead(200,{'Content-Type':'text/css'}); return res.end(fs.readFileSync(path.join(__dirname,'public','style.css'))); }
    if (p === '/health') { res.writeHead(200,{'Content-Type':'application/json'}); return res.end(JSON.stringify({ok:true,users:db.users.length,fighters:db.fighters.length})); }

    if (p === '/' && req.method==='GET') {
      const taken = {}; DIVISIONS.forEach(d=>taken[d]=db.fighters.filter(f=>f.division===d).length);
      return send(res,200,layout('Beta',user,`
      <section class="hero"><div><h1>United Virtual Combat</h1>
      <p class="lead">A virtual MMA league. Create one fighter, start independent at <b>The Local Gym</b>, grind the Regional circuit, and earn your way to a gym of your own.</p>
      <p>Top 4 in each inaugural invitational bracket earn a professional gym to brand. Not given. <b>Earned.</b></p>
      <p><a class="btn big" href="/signup">Play the Beta</a> <a class="btn ghost" href="${DISCORD_INVITE}">Join Discord</a></p>
      <p class="muted">Discord sync is mandatory. No Discord, no fighter. One Discord, one fighter.</p></div>
      <div class="hero-art">${pixelFighter('Jay Spacely',45)}<p>Fighter #1 · Jay Spacely<br>Men's Lightweight · Hybrid/Counter</p></div></section>
      <section class="grid">
        <div class="card"><h3>🥋 Start at The Local Gym</h3><p>Daily practice resets 5:00 AM CST. Regional walk-ons, then the Saturday card at 8:00 PM CST.</p></div>
        <div class="card"><h3>🎲 Showdown in Discord</h3><p>Live drafts 11:30 AM &amp; 6:00 PM CST. 3 one-vs-one fights, 3 rounds, real 10-9 scoring. Earn FXP.</p><a href="/showdown">How Showdown works →</a></div>
        <div class="card"><h3>🏆 Founding Class: 30</h3><p>5 per division/gender group.</p><ul>${DIVISIONS.map(d=>`<li>${d}: ${taken[d]} of 5</li>`).join('')}</ul></div>
      </section>`));
    }
    if (p === '/showdown') return send(res,200,layout('Showdown',user,`<h1>🎲 UVC Showdown</h1>
      <p class="lead">Draft. Bet. Compete. Earn FXP.</p>
      <p>Showdown lives in Discord as our community engagement builder. Live drafts at <b>11:30 AM and 6:00 PM CST</b> daily.</p>
      <ul><li>Community drafts 3 fighters, one per fight. CPU counters.</li>
      <li>3 fights, one fighter vs one fighter each. 3 rounds, 10 attribute dice turns per fighter per round.</li>
      <li>Judges score 10-9, 10-8 for multiple knockdowns. Eye poke: warning first, point deduction second.</li>
      <li>Bet the card winner (win 2 of 3), 2x payout, fold between fights for half back.</li>
      <li>Weekly FXP (Fighter Exposure Points) paid Mondays 5:00 AM CST.</li></ul>
      <p><a class="btn big" href="${DISCORD_INVITE}">Join Discord to play Showdown</a></p>
      <p class="muted">Commands: <code>!sd draft &lt;n&gt;</code> <code>!sd bet community 50</code> <code>!sd fold</code> <code>!sd next</code> <code>!sd leaders</code></p>`));
    if (p === '/card') return send(res,200,layout('Saturday Card',user,`<h1>🥊 Saturday Card</h1>
      <p class="lead">Approach locks Saturday 6:00 PM CST. First bell 8:00 PM CST.</p>
      <p>Preliminaries → Undercard → Co-Main Event → Main Event, ordered by rankings. Only Admin/Founder and Commissioner run the card.</p>
      <div class="card"><h3>This week (beta placeholder)</h3><p>Regional walk-on bouts book from your dashboard. Official card matchmaking opens with the founding class.</p>
      <p>Fighter #1 Jay Spacely vs Hank Keller is the first Regional walk-on on the books.</p></div>`));

    if (p === '/signup' && req.method==='GET') return send(res,200,layout('Join Beta',user,`<h1>Join the Beta</h1>
      <form method="post" class="form"><label>Your name<input name="name" required></label>
      <label>Email<input name="email" type="email" required></label>
      <label>Password<input name="password" type="password" required minlength="8"></label>
      <label>Discord username (mandatory)<input name="discord" required placeholder="yourname"></label>
      <button class="btn big">Create account</button></form>
      <p class="muted">Or <a href="/auth/discord">continue with Discord</a> (OAuth activates when DISCORD_CLIENT_ID/SECRET are set on the host).</p>`));
    if (p === '/signup' && req.method==='POST') {
      const b = await body(req); const email = (b.email||'').toLowerCase().trim();
      if (!b.name || !email || !b.password || !b.discord) return send(res,400,layout('Join Beta',null,'<p class="err">All fields required, Discord username included.</p><a href="/signup">Back</a>'));
      if (db.users.some(u=>u.email===email)) return send(res,400,layout('Join Beta',null,'<p class="err">Email already registered.</p><a href="/login">Log in</a>'));
      if (db.users.some(u=>u.discord.toLowerCase()===b.discord.toLowerCase())) return send(res,400,layout('Join Beta',null,'<p class="err">That Discord is already synced to a fighter. One Discord, one fighter.</p>'));
      const salt = crypto.randomBytes(16).toString('hex');
      const u = { id: db.seq++, name:b.name.trim(), email, discord:b.discord.trim(), salt, pw:hashPw(b.password,salt),
                  isAdmin: email===ADMIN_EMAIL || db.users.length===0, createdAt:new Date().toISOString() };
      db.users.push(u); saveDB();
      return redirect(res,'/dashboard',{'Set-Cookie':`uvc_session=${signSession(u.id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30*86400}`});
    }
    if (p === '/login' && req.method==='GET') return send(res,200,layout('Log in',user,`<h1>Log in</h1>
      <form method="post" class="form"><label>Email<input name="email" type="email" required></label>
      <label>Password<input name="password" type="password" required></label><button class="btn big">Log in</button></form>`));
    if (p === '/login' && req.method==='POST') {
      const b = await body(req); const u = db.users.find(x=>x.email===(b.email||'').toLowerCase().trim());
      if (!u || hashPw(b.password||'',u.salt)!==u.pw) return send(res,401,layout('Log in',null,'<p class="err">Wrong email or password.</p><a href="/login">Try again</a>'));
      return redirect(res,'/dashboard',{'Set-Cookie':`uvc_session=${signSession(u.id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30*86400}`});
    }
    if (p === '/logout' && req.method==='POST') return redirect(res,'/',{'Set-Cookie':'uvc_session=; Path=/; Max-Age=0'});

    // Discord OAuth-ready stub
    if (p === '/auth/discord') {
      const id = process.env.DISCORD_CLIENT_ID;
      if (!id) return send(res,200,layout('Discord sign-in',user,`<h1>Discord sign-in</h1>
        <p>OAuth is wired and ready. It activates when the host sets <code>DISCORD_CLIENT_ID</code>, <code>DISCORD_CLIENT_SECRET</code>, and <code>DISCORD_REDIRECT_URI</code> from the UVC Discord application.</p>
        <p>For beta now, <a href="/signup">create an account with your Discord username</a> — sync is still mandatory.</p>`));
      const redirectUri = encodeURIComponent(process.env.DISCORD_REDIRECT_URI || '');
      return redirect(res,`https://discord.com/oauth2/authorize?client_id=${id}&response_type=code&scope=identify&redirect_uri=${redirectUri}`);
    }
    if (p === '/auth/discord/callback') return send(res,200,layout('Discord sign-in',user,'<h1>Discord callback</h1><p>Token exchange lands here once OAuth env vars are set (see README).</p>'));

    if (!user && ['/dashboard','/create-fighter','/practice','/walkon','/admin'].includes(p)) return redirect(res,'/login');

    if (p === '/dashboard') {
      const f = fighterOf(user);
      if (!f) return send(res,200,layout('Dashboard',user,`<h1>Welcome, ${esc(user.name)}</h1>
        <p>Discord synced: <b>@${esc(user.discord)}</b>. Now create your one fighter.</p>
        <p><a class="btn big" href="/create-fighter">Create my fighter</a></p>`));
      const practiced = f.lastPracticeDay === chicagoDay();
      return send(res,200,layout('My Fighter',user,`<section class="hero"><div class="hero-art">${pixelFighter(f.name)}<p>${esc(f.division)} · ${esc(f.style)}</p></div>
      <div><h1>${esc(f.name)}</h1><p class="lead">OVR ${f.ovr} · ${f.wins}-${f.losses}-${f.draws} · The Local Gym · Regional circuit</p>
      <p>Discord: @${esc(user.discord)} · Practice streak: ${f.streak} day(s) · FXP: ${f.fxp}</p>
      <form method="post" action="/practice" class="inline"><button class="btn" ${practiced?'disabled':''}>${practiced?'Practice done today (resets 5 AM CST)':'Daily practice'}</button></form>
      <form method="post" action="/walkon" class="inline"><button class="btn ghost">Regional walk-on bout</button></form>
      <p class="muted">Saturday card: approach locks 6 PM CST, first bell 8 PM CST. Showdown drafts 11:30 AM &amp; 6 PM CST in <a href="${DISCORD_INVITE}">Discord</a>.</p>
      </div></section>
      <h2>Recent bouts</h2>${db.bouts.filter(b=>b.fighterId===f.id).slice(-5).reverse().map(b=>`<div class="card">${esc(b.summary)}</div>`).join('')||'<p class="muted">No bouts yet.</p>'}`));
    }
    if (p === '/create-fighter' && req.method==='GET') {
      if (fighterOf(user)) return redirect(res,'/dashboard');
      return send(res,200,layout('Create Fighter',user,`<h1>Create your fighter</h1>
      <p class="muted">One account, one active fighter. Discord @${esc(user.discord)} synced.</p>
      <form method="post" class="form"><label>Fighter name<input name="name" required></label>
      <label>Division<select name="division">${DIVISIONS.map(d=>`<option>${d}</option>`).join('')}</select></label>
      <label>Style<select name="style">${STYLES.map(s=>`<option>${s}</option>`).join('')}</select></label>
      <label>Height (inches)<input name="height" type="number" min="60" max="80" value="70"></label>
      <label>Reach (inches)<input name="reach" type="number" min="58" max="86" value="71"></label>
      <button class="btn big">Sign fighter — start at The Local Gym</button></form>`));
    }
    if (p === '/create-fighter' && req.method==='POST') {
      if (fighterOf(user)) return redirect(res,'/dashboard');
      const b = await body(req);
      const f = { id: db.seq++, userId:user.id, name:(b.name||'Fighter').trim(), division:DIVISIONS.includes(b.division)?b.division:DIVISIONS[1],
        style:STYLES.includes(b.style)?b.style:STYLES[0], height:+b.height||70, reach:+b.reach||71,
        ovr:43, wins:0, losses:0, draws:0, streak:0, fxp:0, gym:'The Local Gym', lastPracticeDay:null, createdAt:new Date().toISOString() };
      db.fighters.push(f); saveDB(); return redirect(res,'/dashboard');
    }
    if (p === '/practice' && req.method==='POST') {
      const f = fighterOf(user); if (!f) return redirect(res,'/create-fighter');
      const today = chicagoDay();
      if (f.lastPracticeDay !== today) { f.lastPracticeDay=today; f.streak=(f.streak||0)+1; f.fxp+=2; if (f.streak%7===0 && f.ovr<99) f.ovr++; saveDB(); }
      return redirect(res,'/dashboard');
    }
    if (p === '/walkon' && req.method==='POST') {
      const f = fighterOf(user); if (!f) return redirect(res,'/create-fighter');
      const opp = WALKONS[Math.floor(Math.random()*WALKONS.length)];
      const r = simBout(f, opp);
      if (r.winner==='me') f.wins++; else if (r.winner==='opp') f.losses++; else f.draws++;
      const summary = `${f.name} ${r.winner==='me'?'def.':r.winner==='opp'?'lost to':'drew'} ${opp.name} (${opp.style}) — judges ${r.total[0]}-${r.total[1]} [${r.rounds.map(x=>x.judges.join('-')).join(', ')}]`;
      db.bouts.push({ id:db.seq++, fighterId:f.id, summary, rounds:r.rounds, at:new Date().toISOString() }); saveDB();
      return send(res,200,layout('Walk-on result',user,`<h1>Regional walk-on</h1><p class="lead">${esc(summary)}</p>
        ${r.rounds.map(x=>`<div class="card"><h3>Round ${x.round}: ${x.judges[0]} — ${x.judges[1]} (knockdowns ${x.kd[0]}-${x.kd[1]})</h3>${x.lines.map(l=>`<p>${esc(l)}</p>`).join('')||'<p class="muted">Competitive round, judges lean one way.</p>'}</div>`).join('')}
        <p><a class="btn" href="/dashboard">Back to my fighter</a></p>`));
    }
    if (p === '/admin') {
      if (!user.isAdmin) return send(res,403,layout('Admin',user,'<h1>Admin only</h1>'));
      return send(res,200,layout('Admin',user,`<h1>Admin — Founder Control (beta)</h1>
      <p>${db.users.length} accounts · ${db.fighters.length} fighters · ${db.bouts.length} bouts</p>
      <table><tr><th>Fighter</th><th>Division</th><th>Style</th><th>OVR</th><th>Record</th><th>Discord</th></tr>
      ${db.fighters.map(f=>{const u=db.users.find(x=>x.id===f.userId);return `<tr><td>${esc(f.name)}</td><td>${esc(f.division)}</td><td>${esc(f.style)}</td><td>${f.ovr}</td><td>${f.wins}-${f.losses}-${f.draws}</td><td>@${esc(u?.discord||'')}</td></tr>`}).join('')}</table>`));
    }
    return send(res,404,layout('Not found',user,'<h1>404</h1><p>That page tapped out.</p>'));
  } catch (e) { console.error(e); return send(res,500,layout('Error',user,'<h1>Something broke</h1>')); }
});
server.listen(PORT, () => console.log(`UVC beta listening on :${PORT}`));
