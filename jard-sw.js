// برنامج الجرد — service worker للإشعارات بس (الرسايل توصل حتى والبرنامج مقفول). مفيش كاش.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => { let m = {}; try { m = e.data ? e.data.json() : {}; } catch (_) { m = { title: 'الشرقاوي', body: e.data && e.data.text() }; }
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(L => { L.forEach(c => { try { c.postMessage({ ring: 1 }); } catch (_) {} });
    if (m.chat && L.some(c => c.visibilityState === 'visible')) return; // الصفحة المفتوحة بتطلّع الإشعار بنفسها
    return self.registration.showNotification(m.title || 'الشرقاوي', { body: m.body || '', tag: m.tag || 'msg', renotify: true, silent: false,
      icon: 'icon-192.png', badge: 'icon-192.png', dir: 'rtl', lang: 'ar', vibrate: [500, 150, 500, 150, 500], data: { url: /^https:\/\/maps\./.test(m.url || '') || /^(vc|report|hr)\.html/.test(m.url || '') ? m.url : 'index.html#chat' } }); })); });
self.addEventListener('notificationclick', e => { e.notification.close(); const ext = (e.notification.data && e.notification.data.url) || ''; if (/^https:\/\/maps\./.test(ext)) { e.waitUntil(clients.openWindow(ext)); return; } if (/^(vc|report|hr)\.html/.test(ext)) { e.waitUntil(clients.openWindow(new URL(ext, self.registration.scope).href)); return; } const url = new URL('index.html#chat', self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(L => { for (const c of L) if (c.url.includes('index.html') && 'focus' in c) { c.navigate(url).catch(() => {}); return c.focus(); } return clients.openWindow(url); })); });
