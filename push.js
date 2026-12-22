/* إشعارات الدردشة على أي جهاز (كمبيوتر أو موبايل) حتى والبرنامج مقفول — الاشتراك بيتحفظ في chat_push */
(() => {
  const ub64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
  const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); };
  const key = (uid, endpoint) => uid + '~' + hash(endpoint);
  async function enable(db, uid, ask, sw, scope) {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'nosupport';
    const kd = await db.doc('hr_pub/push').get().catch(() => null), k = kd && kd.exists ? kd.data().key : ''; if (!k) return 'nokey';
    if (Notification.permission === 'denied') return 'denied';
    if (Notification.permission !== 'granted') { if (!ask) return 'ask'; const p = await Notification.requestPermission(); if (p !== 'granted') return p === 'denied' ? 'denied' : 'ask'; }
    const reg = await navigator.serviceWorker.register(sw, { scope }); await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && sub.options && sub.options.applicationServerKey && b64u(sub.options.applicationServerKey) !== k) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: ub64(k) });
    const j = sub.toJSON(), id = key(uid, j.endpoint), sig = 'cp|' + id;
    if (localStorage.chatPushSig !== sig || Date.now() - (+localStorage.chatPushT || 0) > 7 * 864e5) {
      await db.doc('chat_push/' + id).save({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, uid, email: ((window.fbAuth && fbAuth.user && fbAuth.user.email) || '').toLowerCase(), t: Date.now() });
      localStorage.chatPushSig = sig; localStorage.chatPushT = Date.now();
    }
    return 'ok';
  }
  /* شريط تحت الشاشة لحد ما الإشعارات تتفعّل */
  function bar(db, uid, sw, scope) {
    let el = document.getElementById('cpBar');
    const run = async ask => {
      let r; try { r = await enable(db, uid, ask, sw, scope); } catch (e) { r = 'err'; }
      if (r === 'ok' || r === 'nokey' || r === 'nosupport') { el && el.remove(); el = null; if (r === 'ok' && ask && window.chatAlert) chatAlert.set(); return; }
      if (!el) {
        el = document.createElement('div'); el.id = 'cpBar'; el.dir = 'rtl';
        el.style.cssText = 'position:fixed;inset:auto 10px 10px 10px;z-index:9998;background:#1F2A2B;color:#fff;border:2px solid #C9A34E;border-radius:14px;padding:12px 14px;display:flex;gap:10px;align-items:center;justify-content:space-between;box-shadow:0 6px 24px #0005;font:600 15px/1.5 inherit';
        el.innerHTML = '<span id="cpTx"></span><button type="button" id="cpGo" style="flex:none;background:#C9A34E;color:#1F2A2B;border:0;border-radius:10px;padding:10px 16px;font:700 15px inherit;cursor:pointer">تفعيل</button>';
        document.body.appendChild(el); el.querySelector('#cpGo').onclick = () => run(true);
      }
      el.querySelector('#cpTx').textContent = r === 'denied'
        ? '🔕 إشعارات الدردشة مقفولة. افتح القفل 🔒 جنب العنوان ← الإشعارات ← سماح (أو من إعدادات الموبايل)، وبعدين دوس «تفعيل».'
        : r === 'err' ? 'التفعيل مكملش. اتأكد من النت ودوس تاني.' : '🔔 فعّل إشعارات الدردشة عشان الرسايل توصلك بالرنة حتى والبرنامج مقفول.';
    };
    run(false);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && el) run(false); });
  }
  window.chatPush = { enable, bar, key };
})();
