/* صوت وإشعار رسايل الدردشة — مشترك بين برنامج الجرد وأبلكيشن البصمة */
(() => {
  let ctx = null;
  const unlock = () => { try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume(); } catch (e) {} };
  ['pointerdown', 'keydown', 'touchstart'].forEach(ev => addEventListener(ev, unlock, { passive: true }));
  const on = () => { try { return localStorage.chatSound !== '0'; } catch (e) { return true; } };
  window.chatAlert = {
    get on() { return on(); },
    set(v) { try { localStorage.chatSound = v ? '1' : '0'; } catch (e) {} if (v) { unlock(); this.ding(); if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } },
    /* two soft notes, like a message tone */
    ding() {
      if (!on()) return; unlock(); if (!ctx) return;
      try {
      const t = ctx.currentTime;
      for (const [f, d] of [[880, 0], [1320, 0.13]]) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.35, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.32);
        o.connect(g).connect(ctx.destination); o.start(t + d); o.stop(t + d + 0.35);
      }
      } catch (e) {}
    },
    /* desktop pop-up when the window isn't in front */
    notify(title, body, icon, click) {
      if (!on() || !('Notification' in window) || Notification.permission !== 'granted') return;
      if (document.visibilityState === 'visible' && document.hasFocus()) return;
      try { const n = new Notification(title, { body, icon, tag: 'chat', renotify: true, silent: true }); n.onclick = () => { window.focus(); click && click(); n.close(); }; } catch (e) {}
    },
    /* the 🔔 button in the chat screen */
    button(el) {
      const paint = () => { el.textContent = on() ? '🔔 الصوت شغال' : '🔕 الصوت مقفول'; el.setAttribute('aria-pressed', on()); };
      el.onclick = () => { this.set(!on()); paint(); }; paint();
    },
  };
})();
