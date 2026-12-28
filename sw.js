/* Ouverture immédiate : la page vient du cache, et le réseau la met à jour derrière (appliqué à l'ouverture, voir index.html).
   Polices et bibliothèques externes : gardées en cache après le premier chargement. */
const C='dash-v39',X='dash-ext-v1',FILES=['./','./index.html','./manifest.webmanifest','./icon-192.png','./icon-512.png','./apple-touch-icon.png','./favicon-64.png'];
const EXT=/^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|accounts\.google\.com\/gsi\/client)/;
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(FILES.map(f=>new Request(f,{cache:'reload'})))).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>(x.startsWith('dash-v')&&x!==C)||(x.startsWith('dash-ext')&&x!==X)).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  const r=e.request;if(r.method!=='GET')return;const u=new URL(r.url);
  if(r.headers.has('range')||/\.mp4$/.test(u.pathname))return; // vidéos : laissées au navigateur (iPhone exige les requêtes partielles)
  if(u.origin===location.origin){
    const page=r.mode==='navigate',home=/\/(index\.html)?$/.test(u.pathname);
    e.respondWith((async()=>{
      const c=await caches.open(C),hit=await c.match(page&&home?'./index.html':r,{ignoreSearch:true});
      if(hit){if(page&&home)e.waitUntil(fetch('./index.html',{cache:'no-cache'}).then(n=>n.ok?c.put('./index.html',n):0).catch(()=>{}));return hit}
      try{const res=await fetch(r);if(res.ok&&!page)c.put(r,res.clone()).catch(()=>{});return res}
      catch(x){return page?(await c.match('./index.html'))||Response.error():Response.error()}
    })());
    return;
  }
  if(EXT.test(r.url))e.respondWith(caches.open(X).then(c=>c.match(r).then(m=>m||fetch(r).then(res=>{if(res.ok||res.type==='opaque')c.put(r,res.clone());return res}))));
});

/* Android (appli installée) : vérifie les médias de temps en temps, même appli fermée */
async function rd(u){const r=await fetch(u);if(!r.ok)throw 0;return r}
async function feed(f){
  const j=await (await rd('https://api.rss2json.com/v1/api.json?rss_url='+encodeURIComponent(f))).json();
  if(j.status!=='ok')throw 0;
  return (j.items||[]).slice(0,15).map(x=>({k:x.guid||x.link,t:x.title,l:x.link,d:Date.parse(String(x.pubDate).replace(' ','T')+'Z')||0,i:x.thumbnail||''}));
}
async function checkMedia(){
  const c=await caches.open('dash-data'),r=await c.match('./__media.json');if(!r)return;
  const cfg=await r.json();if(!cfg.on||!cfg.feeds||!cfg.feeds.length)return;
  const prev=await c.match('./__new.json'),out=prev?(await prev.json()).items||[]:[];const fresh=[];
  for(const m of cfg.feeds){try{const items=await feed(m.f),seen=new Set(m.seen);const nw=items.filter(x=>!seen.has(x.k));nw.forEach(x=>{fresh.push([m,x]);out.push([m.id,x])});m.seen=items.map(x=>x.k).concat(m.seen).slice(0,40)}catch(e){}}
  await c.put('./__media.json',new Response(JSON.stringify(cfg),{headers:{'content-type':'application/json'}}));
  await c.put('./__new.json',new Response(JSON.stringify({items:out.slice(-40)}),{headers:{'content-type':'application/json'}}));
  if(!fresh.length)return;
  const one=fresh.length===1;
  await self.registration.showNotification(one?'Nouvelle publication · '+fresh[0][0].n:fresh.length+' nouvelles publications',{body:one?fresh[0][1].t:[...new Set(fresh.map(x=>x[0].n))].slice(0,4).join(', '),icon:'icon-192.png',badge:'favicon-64.png',tag:'dash-media',data:{url:'./#medias'}});
}
self.addEventListener('periodicsync',e=>{if(e.tag==='dash-media')e.waitUntil(checkMedia())});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(self.clients.matchAll({type:'window'}).then(cs=>{for(const c of cs){if('focus' in c){c.navigate&&c.navigate(e.notification.data&&e.notification.data.url||'./');return c.focus()}}return self.clients.openWindow(e.notification.data&&e.notification.data.url||'./')}))});

/* Notifications envoyées par le serveur (même appli fermée) */
const srv=(f,a)=>fetch('https://pkorsgxkgltncxknkbal.supabase.co/rest/v1/rpc/'+f,{method:'POST',headers:{apikey:'sb_publishable__IZbCy0JsZ0toPQT8j_n5w_0GhSmQnP','content-type':'application/json'},body:JSON.stringify(a)});
self.addEventListener('push',e=>{
  let d={};try{d=e.data?e.data.json():{}}catch(x){d={title:'Dashboard',body:e.data&&e.data.text()}}
  e.waitUntil((async()=>{
    await self.registration.showNotification(d.title||'Dashboard',{body:d.body||'',tag:d.tag||undefined,icon:'icon-192.png',badge:'favicon-64.png',data:{url:d.url||'./'}});
    // affichée : on le confirme au serveur, pour que l'appli sache si une notification s'est perdue
    await Promise.all([caches.open('dash-meta').then(c=>c.put('/lastpush',new Response(String(Date.now())))).catch(()=>{}),d.n?srv('dash_push_ack',{p_n:d.n}).catch(()=>{}):0]);
  })());
});
/* L'iPhone a remplacé l'abonnement : on se réinscrit sans attendre l'ouverture de l'appli */
self.addEventListener('pushsubscriptionchange',e=>{e.waitUntil((async()=>{
  const c=await caches.open('dash-meta'),g=async k=>{const r=await c.match(k);return r?r.text():''},id=await g('/pid'),pub=await g('/vpub');if(!id||!pub)return;
  const b=atob(pub.replace(/-/g,'+').replace(/_/g,'/')),key=Uint8Array.from(b,x=>x.charCodeAt(0));
  const s=e.newSubscription||await self.registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
  await srv('dash_push_set',{p_id:id,p_sub:s.toJSON(),p_cfg:null});
})().catch(()=>{}))});
