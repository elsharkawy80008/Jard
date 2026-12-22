// Firebase layer: gives the page the same small API it used inside Claude
// (db, user, dictation, downloads) on top of Firebase Auth + Firestore + the browser.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, onSnapshot, writeBatch, query, where } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import { firebaseConfig, OWNER_EMAILS } from "./config.js";

/* On our own domain (Cloudflare) the Google sign-in helper is served from the same address,
   so sign-in works in the iPhone home-screen app too. */
const cfg = { ...firebaseConfig };
if (/\.workers\.dev$/.test(location.hostname)) cfg.authDomain = location.hostname;
const app = initializeApp(cfg);
const auth = getAuth(app);
let fs;
try { fs = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); }
catch (e) { fs = initializeFirestore(app, {}); }

const errHook = e => { try { window.__fbErr && window.__fbErr(e); } catch (_) {} };
/* Offline-friendly write: resolves once saved on the phone, uploads when the network is back. */
const quick = p => { p.catch(errHook); return Promise.race([p, new Promise(r => setTimeout(r, 400))]); };
const meta = m => ({ fromCache: m.fromCache, hasPendingWrites: m.hasPendingWrites });
const wrapDoc = s => ({ exists: s.exists(), id: s.id, data: () => s.data(), metadata: meta(s.metadata) });
const wrapCol = s => ({ docs: s.docs.map(d => ({ id: d.id, data: () => d.data() })), metadata: meta(s.metadata) });

const db = {
  doc: path => {
    const r = doc(fs, path);
    return {
      get: async () => wrapDoc(await getDoc(r)),
      set: data => quick(setDoc(r, JSON.parse(JSON.stringify(data)))),
      /* waits for the server to accept (or refuse) the save */
      save: data => setDoc(r, JSON.parse(JSON.stringify(data))),
      update: data => updateDoc(r, JSON.parse(JSON.stringify(data))),
      delete: () => quick(deleteDoc(r)),
      onSnapshot: (cb, err) => onSnapshot(r, { includeMetadataChanges: true }, s => cb(wrapDoc(s)), e => err && err(e)),
    };
  },
  collection: (path, w) => {
    const c = collection(fs, path);
    const r = w ? query(c, where(w[0], w[1], w[2])) : c;
    return {
      get: async () => wrapCol(await getDocs(r)),
      onSnapshot: (cb, err) => onSnapshot(r, { includeMetadataChanges: true }, s => cb(wrapCol(s)), e => err && err(e)),
    };
  },
  /* several saves that must happen together (all or nothing): [{path, data}] or [{path, del:true}] */
  batch: ops => {
    const b = writeBatch(fs);
    for (const o of ops) { const r = doc(fs, o.path); if (o.del) b.delete(r); else b.set(r, JSON.parse(JSON.stringify(o.data))); }
    return quick(b.commit());
  },
};

const names = {};
const user = {
  id: async () => auth.currentUser ? auth.currentUser.uid : "",
  canEdit: async () => !!(auth.currentUser && OWNER_EMAILS.includes((auth.currentUser.email || "").toLowerCase())),
  profiles: async ids => Object.fromEntries(ids.map(i => [i, { name: names[i] || "" }])),
  _setName: (id, n) => { if (n) names[id] = n; },
};

/* Speech to text with the browser's own recogniser (Chrome on Android/PC, Safari on iPhone). */
function makeDictation() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  let rec = null, want = false, onP = () => {}, onF = () => {}, onS = () => {};
  const build = () => {
    const r = new SR();
    r.lang = "ar-EG"; r.continuous = true; r.interimResults = true; r.maxAlternatives = 4;
    r.onresult = e => {
      let part = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript.trim();
        if (e.results[i].isFinal) { const alts = []; for (let k = 1; k < e.results[i].length; k++) alts.push(e.results[i][k].transcript.trim()); if (t) onF({ text: t, alts }); } else part += t + " ";
      }
      if (part.trim()) onP({ text: part.trim() });
    };
    r.onend = () => { if (want) { try { r.start(); return; } catch (_) {} } onS({ state: "idle", reason: "stopped" }); };
    r.onerror = e => { if (e.error === "not-allowed" || e.error === "service-not-allowed") { want = false; onS({ state: "idle", reason: "not_granted" }); } };
    return r;
  };
  return {
    start: () => new Promise((res, rej) => {
      try { want = true; rec = rec || build(); rec.start(); onS({ state: "listening" }); res(); }
      catch (e) { if (String(e).includes("already")) { res(); return; } want = false; rej({ code: "dismissed" }); }
    }),
    stop: async () => { want = false; try { rec && rec.stop(); } catch (_) {} },
    onPartial: f => { onP = f; }, onFinal: f => { onF = f; }, onState: f => { onS = f; },
  };
}

const downloads = {
  save: async ({ filename, data }) => {
    const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
    const a = document.createElement("a"); a.href = url; a.download = filename; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 2000);
  },
};

const dict = makeDictation();
window.fbAuth = {
  owners: OWNER_EMAILS,
  get user() { return auth.currentUser; },
  onUser: cb => onAuthStateChanged(auth, cb),
  signIn: async () => {
    const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: "select_account" });
    try { await signInWithPopup(auth, p); }
    catch (e) { if (/popup|cancelled|blocked/.test(e.code || "")) await signInWithRedirect(auth, p); else throw e; }
  },
  signOut: () => signOut(auth),
  /* Single-use secret code: the rules only accept this if the code exists and was never used. */
  redeem: async (code, name) => {
    const u = auth.currentUser; const b = writeBatch(fs);
    b.set(doc(fs, "users/" + u.uid), { status: "ok", code, name, email: u.email || "", t: Date.now(), via: "code" });
    b.set(doc(fs, "used/" + code), { uid: u.uid, t: Date.now() });
    await b.commit();
  },
};
getRedirectResult(auth).catch(errHook);

window.__fbResolve(name => ({ db, user, dictation: dict, downloads }[name] || null));
