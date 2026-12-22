/* 🤖 المساعد الذكي — زرار عايم للمدير العام في كل البرامج (الجرد، شؤون العاملين، البصمة)
 * بيبعت السؤال لسيرفر Cloudflare (/ask) بتوكن تسجيل الدخول، والسيرفر بيقرا البيانات ويرد بالمصري. */
(() => {
  const API = 'https://zk.zk80008.workers.dev/ask';
  const $ = s => document.querySelector(s);
  const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /* numbers the Egyptian way for the spoken reply: 340 → «تلتمية وأربعين» */
  const EU = ['', 'واحد', 'اتنين', 'تلاتة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'تمانية', 'تسعة', 'عشرة', 'حداشر', 'اتناشر', 'تلتاشر', 'أربعتاشر', 'خمستاشر', 'ستاشر', 'سبعتاشر', 'تمنتاشر', 'تسعتاشر'];
  const ET = ['', '', 'عشرين', 'تلاتين', 'أربعين', 'خمسين', 'ستين', 'سبعين', 'تمانين', 'تسعين'], EH = ['', 'مية', 'ميتين', 'تلتمية', 'ربعمية', 'خمسمية', 'ستمية', 'سبعمية', 'تمنمية', 'تسعمية'];
  const EK = ['', 'ألف', 'ألفين', 'تلات تلاف', 'أربع تلاف', 'خمس تلاف', 'ست تلاف', 'سبع تلاف', 'تمن تلاف', 'تسع تلاف', 'عشر تلاف'];
  const e99 = n => n < 20 ? EU[n] : (n % 10 ? EU[n % 10] + ' و' : '') + ET[Math.floor(n / 10)];
  const e999 = n => [EH[Math.floor(n / 100)], n % 100 ? e99(n % 100) : ''].filter(Boolean).join(' و');
  const eg = n => { n = Math.round(n); if (!n) return 'صفر'; if (n >= 1e6) return String(n); const k = Math.floor(n / 1000), r = n % 1000; return [!k ? '' : k <= 10 ? EK[k] : e999(k) + ' ألف', r ? e999(r) : ''].filter(Boolean).join(' و'); };
  const spoken = t => String(t).replace(/(\d),(\d{3})/g, '$1$2').replace(/\d+(\.\d+)?/g, m => m.includes('.') ? m : eg(+m)).replace(/[*_#`]/g, '');
  let voice = null;
  const pickV = () => { try { const v = speechSynthesis.getVoices().filter(x => /^ar/i.test(x.lang)); const want = localStorage.voiceName;
    const sc = x => (/^ar[-_]EG/i.test(x.lang) ? 100 : 0) + (/natural|neural|online/i.test(x.name) ? 50 : 0) + (/google/i.test(x.name) ? 10 : 0);
    voice = v.find(x => x.name === want) || v.sort((a, b) => sc(b) - sc(a))[0] || null; } catch (e) {} };
  try { pickV(); speechSynthesis.addEventListener('voiceschanged', pickV); } catch (e) {}
  const speakOn = () => { try { return localStorage.aiVoice !== '0'; } catch (e) { return true; } };
  function say(t) { try { const u = new SpeechSynthesisUtterance(spoken(t)); u.lang = voice ? voice.lang : 'ar-EG'; try { if (voice) u.voice = voice; } catch (e) {} u.rate = +(localStorage.voiceRate || 1.05); speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) {} }

  const css = `#aiFab{position:fixed;inset-inline-start:16px;bottom:18px;z-index:70;width:58px;height:58px;border-radius:50%;border:0;background:#6B1D2A;color:#fff;font-size:28px;box-shadow:0 6px 18px rgba(0,0,0,.25);cursor:pointer}
  #aiBox{position:fixed;inset-inline-start:12px;bottom:84px;z-index:71;width:min(420px,calc(100vw - 24px));max-height:72vh;display:flex;flex-direction:column;background:#F5F1E6;border:1px solid #D9D6B9;border-radius:18px;box-shadow:0 10px 30px rgba(0,0,0,.25);font:15px/1.6 Cairo,Tahoma,sans-serif;color:#173537;direction:rtl}
  #aiBox[hidden]{display:none}#aiBox header{display:flex;align-items:center;justify-content:space-between;gap:8px;background:#173537;color:#F5F1E6;border-radius:18px 18px 0 0;padding:10px 14px}
  #aiBox header b{font-size:16px}#aiBox header button{background:none;border:0;color:#D6A869;font-size:20px;cursor:pointer}
  #aiLog{flex:1;overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:8px;min-height:120px}
  .aiq,.aia{max-width:88%;border-radius:14px;padding:7px 12px;white-space:pre-wrap;word-break:break-word}.aiq{align-self:flex-end;background:#173537;color:#F5F1E6}.aia{align-self:flex-start;background:#fff;border:1px solid #E3DCC8}.aia.err{background:#F6E3E6;color:#6B1D2A}
  .aih{color:#4A5B5C;font-size:13px;text-align:center}.aich{display:flex;flex-wrap:wrap;gap:6px;justify-content:center}.aich button{border:1px solid #BF935B;background:#fff;color:#173537;border-radius:14px;padding:4px 10px;font:600 13px Cairo;cursor:pointer}
  #aiForm{display:flex;gap:6px;padding:10px;border-top:1px solid #E3DCC8}#aiIn{flex:1;min-width:0;border:1px solid #D5CCB4;border-radius:12px;padding:9px 12px;font:600 15px Cairo;background:#fff;color:#173537}
  #aiForm button{width:44px;height:44px;flex:none;border-radius:12px;border:1px solid #BF935B;background:#fff;font-size:20px;cursor:pointer}#aiForm button.go{background:#173537;color:#fff;border-color:#173537}#aiMic.on{background:#6B1D2A;color:#fff}
  @media print{#aiFab,#aiBox{display:none!important}}`;
  const HINTS = ['مين اتأخر النهارده؟', 'مين غايب النهارده؟', 'عندنا كام بطانية العلياء؟', 'السلف الباقية كام؟', 'المندوبين عملوا إيه النهارده؟', 'كاش الشهر ده كام؟'];
  let hist = [], busy = false, listening = false;

  function mount() {
    if ($('#aiFab')) return;
    const st = document.createElement('style'); st.textContent = css; document.head.append(st);
    const fab = document.createElement('button'); fab.id = 'aiFab'; fab.type = 'button'; fab.title = 'المساعد الذكي'; fab.setAttribute('aria-label', 'المساعد الذكي'); fab.textContent = '🤖';
    const box = document.createElement('section'); box.id = 'aiBox'; box.hidden = true; box.setAttribute('aria-label', 'المساعد الذكي');
    box.innerHTML = `<header><b>🤖 المساعد</b><span><button type="button" id="aiSnd" aria-label="الصوت"></button><button type="button" id="aiX" aria-label="قفل">✕</button></span></header>
      <div id="aiLog" aria-live="polite"><div class="aih">اسألني عن الحضور، السلف، الجرد، الكاش، المندوبين…</div><div class="aich">${HINTS.map(h => `<button type="button">${esc(h)}</button>`).join('')}</div></div>
      <form id="aiForm" autocomplete="off"><button type="button" id="aiMic" aria-label="اسأل بصوتك">🎤</button><input id="aiIn" placeholder="اكتب سؤالك…" aria-label="سؤالك" maxlength="500"><button class="go" type="submit" aria-label="اسأل">➤</button></form>`;
    document.body.append(fab, box);
    const paintSnd = () => { $('#aiSnd').textContent = speakOn() ? '🔊' : '🔇'; };
    paintSnd();
    fab.onclick = () => { box.hidden = !box.hidden; if (!box.hidden) $('#aiIn').focus(); };
    $('#aiX').onclick = () => { box.hidden = true; try { speechSynthesis.cancel(); } catch (e) {} };
    $('#aiSnd').onclick = () => { try { localStorage.aiVoice = speakOn() ? '0' : '1'; } catch (e) {} paintSnd(); if (!speakOn()) try { speechSynthesis.cancel(); } catch (e) {} };
    $('#aiLog').addEventListener('click', e => { const b = e.target.closest('.aich button'); if (b) ask(b.textContent, false); });
    $('#aiForm').onsubmit = e => { e.preventDefault(); const q = $('#aiIn').value.trim(); if (q) ask(q, false); };
    $('#aiMic').onclick = mic;
  }
  function add(cls, text) { const d = document.createElement('div'); d.className = cls; d.textContent = text; $('#aiLog').append(d); $('#aiLog').scrollTop = 1e9; return d; }
  async function ask(q, byVoice) {
    if (busy) return; busy = true; $('#aiIn').value = ''; add('aiq', q); const w = add('aia', '⏳ بدوّر…');
    try {
      const u = window.fbAuth && fbAuth.user; if (!u) throw new Error('ادخل بحسابك الأول.');
      const r = await fetch(API, { method: 'POST', headers: { authorization: 'Bearer ' + await u.getIdToken(), 'content-type': 'application/json' }, body: JSON.stringify({ q, history: hist }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.text) throw new Error(j.error || (r.status === 404 ? 'المساعد لسه متركّبش على السيرفر.' : 'السيرفر مردّش.'));
      w.textContent = j.text; hist.push({ role: 'user', text: q }, { role: 'assistant', text: j.text }); hist = hist.slice(-8);
      if (speakOn()) say(j.text);
    } catch (e) { w.className = 'aia err'; w.textContent = /Failed to fetch|NetworkError/.test(String(e.message)) ? 'مش قادر أوصل للسيرفر. اتأكد من النت، أو إن المساعد اتركّب على Cloudflare.' : String(e.message || e); }
    finally { busy = false; $('#aiLog').scrollTop = 1e9; }
  }
  /* its own recogniser, so it never takes over the inventory app's mic */
  let rec = null;
  function mic() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { add('aia err', 'المايك مش متاح هنا — استخدم مايك الكيبورد.'); return; }
    if (listening && rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = 'ar-EG'; rec.interimResults = true; rec.continuous = false;
    let got = '';
    rec.onresult = e => { let t = ''; for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript; $('#aiIn').value = t; if (e.results[e.results.length - 1].isFinal) got = t.trim(); };
    rec.onerror = e => { if (e.error === 'not-allowed') add('aia err', 'المايك مش مسموح للصفحة دي.'); };
    rec.onend = () => { listening = false; $('#aiMic').classList.remove('on'); if (got) ask(got, true); };
    try { rec.start(); listening = true; $('#aiMic').classList.add('on'); try { speechSynthesis.cancel(); } catch (e) {} } catch (e) {}
  }
  /* show the button only to the general manager */
  const boot = () => { if (!window.fbAuth) return setTimeout(boot, 300);
    fbAuth.onUser(u => { const ok = u && (fbAuth.owners || []).map(x => x.toLowerCase()).includes((u.email || '').toLowerCase());
      if (ok) mount(); else { const f = $('#aiFab'), b = $('#aiBox'); f && f.remove(); b && b.remove(); } }); };
  window.__fbReady ? window.__fbReady.then(boot) : boot();
})();
