// بصمة الحضور — service worker: makes the page installable and opens fast; data always comes live from Firebase.
const C='bassma-v4',SHELL=['me.html','fb.js','chime.js','assist.js','bassma-192.png','bassma-512.png','me.webmanifest'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith('bassma-')&&x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin)return;
  // network first (always the latest version), cache only when offline
  e.respondWith(fetch(e.request).then(r=>{if(r.ok){const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp))}return r}).catch(()=>caches.match(e.request,{ignoreSearch:true})))});
// تأكيد التواجد + التنبيهات: الإشعار بيوصل حتى والأبلكيشن مقفول
self.addEventListener('push',e=>{let m={};try{m=e.data?e.data.json():{}}catch(_){m={title:'بصمة الشرقاوي',body:e.data&&e.data.text()}}
  e.waitUntil((m.chat?clients.matchAll({type:'window',includeUncontrolled:true}):Promise.resolve([])).then(L=>{if(L.some(c=>c.visibilityState==='visible'&&c.focused))return;return self.registration.showNotification(m.title||'بصمة الشرقاوي',{body:m.body||'',tag:m.tag||'msg',renotify:true,requireInteraction:!!m.need,
    icon:'bassma-192.png',badge:'bassma-192.png',dir:'rtl',lang:'ar',vibrate:[200,100,200],data:{url:m.url||'me.html'}})}))});
self.addEventListener('notificationclick',e=>{e.notification.close();const url=new URL(e.notification.data&&e.notification.data.url||'me.html',self.registration.scope).href;
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(L=>{for(const c of L)if(c.url.includes('me.html')&&'focus' in c){c.navigate(url).catch(()=>{});return c.focus()}return clients.openWindow(url)}))});
