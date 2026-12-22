/* رنة «الشرقاوي» للرسايل والتنبيهات — إجبارية، مشتركة بين برنامج الجرد وأبلكيشن البصمة */
(() => {
  const SRC = new URL('sharkawy.mp3', document.currentScript ? document.currentScript.src : location.href).href;
  let ctx = null, buf = null, loading = null, last = 0;
  const el = new Audio(SRC); el.preload = 'auto'; el.volume = 1;
  const load = () => {
    if (buf || loading || !ctx) return;
    loading = fetch(SRC).then(r => r.arrayBuffer()).then(a => new Promise((ok, no) => ctx.decodeAudioData(a, ok, no))).then(b => { buf = b; }).catch(() => { loading = null; });
  };
  const unlock = () => {
    try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume(); load(); } catch (e) {}
  };
  ['pointerdown', 'keydown', 'touchstart'].forEach(ev => addEventListener(ev, unlock, { passive: true }));
  const beep = () => { /* احتياطي لو الملف لسه ما اتحمّلش */
    if (!ctx) return; const t = ctx.currentTime;
    for (const [f, d] of [[880, 0], [1320, 0.13]]) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.9, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.32);
      o.connect(g).connect(ctx.destination); o.start(t + d); o.stop(t + d + 0.35);
    }
  };
  window.chatAlert = {
    on: true,
    set() { unlock(); this.ding(true); if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); },
    /* الرنة: جرس + «الشرقاوي» بأعلى صوت للملف */
    ding(force) {
      if (!force && Date.now() - last < 2500) return; last = Date.now();
      try { navigator.vibrate && navigator.vibrate([400, 150, 400]); } catch (e) {}
      unlock();
      try {
        if (ctx && buf && ctx.state === 'running') { const s = ctx.createBufferSource(), g = ctx.createGain(); g.gain.value = 1; s.buffer = buf; s.connect(g).connect(ctx.destination); s.start(); return; }
      } catch (e) {}
      try { el.currentTime = 0; el.volume = 1; const p = el.play(); if (p && p.catch) p.catch(() => { try { beep(); } catch (e) {} }); } catch (e) { try { beep(); } catch (_) {} }
    },
    /* إشعار على الكمبيوتر لما الشباك مش قدامك (الرنة بتشتغل لوحدها) */
    notify(title, body, icon, click) {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      if (document.visibilityState === 'visible' && document.hasFocus()) return;
      try { const n = new Notification(title, { body, icon, tag: 'chat', renotify: true, silent: true }); n.onclick = () => { window.focus(); click && click(); n.close(); }; } catch (e) {}
    },
    /* زرار تجربة الرنة (الصوت بقى إجباري ومفيش قفل) */
    button(el) { el.textContent = '🔊 جرّب الرنة'; el.removeAttribute('aria-pressed'); el.onclick = () => this.set(); },
  };
  /* الإشعار اللي بيوصل من السيرفر والأبلكيشن مفتوح في الخلفية → نرن */
  try { navigator.serviceWorker && navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.ring) window.chatAlert.ding(); }); } catch (e) {}
})();
