
/* UVC V27 official account bridge + full preload (Jay Jan 1: no lazy load). */
(function(){
 var me=window.__UVC_V27_ME__||null;
 var assets=['Classic_Balanced','Lean','Power','Tank','Freak','W_Athletic','W_Muscular','W_Powerhouse','UVC_BaseFighter'].map(function(n){return '/studio-v27/assets/'+n+'.glb?v=2027-01-01-v27-studio-full-rollout'});
 assets.push('/studio-v27/assets/animators/BoxingCounterStrikerHybridAnimator.js','/studio-v27/assets/animators/MuayThaiKickboxingAnimator.js','/studio-v27/assets/animators/JiuJitsuSamboGrapplingAnimator.js','/studio-v27/assets/flash.png','/studio-v27/assets/sleeves.png');
 window.__UVC_V27_PRELOAD__=assets.map(function(u){return fetch(u,{credentials:'same-origin',cache:'force-cache'}).then(function(r){return r.arrayBuffer()}).catch(function(){return null})});
 if(me&&me.v27&&me.v27.storage){try{Object.keys(me.v27.storage).forEach(function(k){if(/^uvc\.studio8\./.test(k))localStorage.setItem(k,String(me.v27.storage[k]))})}catch(e){}}
 var timer=null,statusEl=null,btn=null,saving=false,dirty=false;
 function setStatus(t){if(statusEl)statusEl.textContent=t}
 function collect(){var storage={};try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k&&k.indexOf('uvc.studio8.')===0)storage[k]=localStorage.getItem(k)}}catch(e){}
  return {version:27,editor:me?me.editor:'',fighterId:me?me.fighterId:null,storage:storage,savedAt:new Date().toISOString()};}
 function save(){if(!me||saving){dirty=true;return} saving=true;dirty=false;setStatus('Saving…');if(btn)btn.disabled=true;
  fetch('/api/studio-v27/save',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(collect())})
  .then(function(r){if(!r.ok)throw new Error('save '+r.status);return r.json()})
  .then(function(){setStatus('Saved to your fighter')})
  .catch(function(){setStatus('Save failed — tap Save to my fighter to retry')})
  .finally(function(){saving=false;if(btn)btn.disabled=false;if(dirty)save()});}
 function queue(){setStatus('Saving…');clearTimeout(timer);timer=setTimeout(save,900)}
 try{var origSet=localStorage.setItem.bind(localStorage),origRemove=localStorage.removeItem.bind(localStorage);
  localStorage.setItem=function(k,v){origSet(k,v);if(String(k).indexOf('uvc.studio8.')===0)queue()};
  localStorage.removeItem=function(k){origRemove(k);if(String(k).indexOf('uvc.studio8.')===0)queue()};}catch(e){}
 document.addEventListener('DOMContentLoaded',function(){
  var bar=document.createElement('div');
  bar.style.cssText='position:sticky;bottom:0;z-index:20;display:flex;gap:10px;align-items:center;justify-content:space-between;background:#0b0d0f;border-top:2px solid #c8102e;padding:12px 16px;color:#f4f6f7;font:600 14px Arial,sans-serif';
  var left=document.createElement('span');left.textContent=me?('Fighter Studio · '+me.name+' · '+me.division):'Fighter Studio';
  statusEl=document.createElement('span');statusEl.setAttribute('role','status');statusEl.textContent=me&&me.v27?'Saved to your fighter':'Pick your look — it saves to your fighter';
  btn=document.createElement('button');btn.type='button';btn.textContent='Save to my fighter';
  btn.style.cssText='background:#e8edf2;color:#0b0d0f;border:1px solid #fff;border-radius:9px;padding:12px 16px;font:800 15px Arial,sans-serif;cursor:pointer';
  btn.onclick=save;
  var mid=document.createElement('span');mid.style.cssText='display:flex;flex-direction:column;gap:2px';mid.append(left,statusEl);
  bar.append(mid,btn);document.body.append(bar);
 });
 window.__UVC_V27_SAVE__=save;
})();
