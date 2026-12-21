/*
 * مستقبل بصمات ZKTeco (ADMS / PUSH) — شؤون العاملين، مجموعة الشرقاوي
 * الجهاز بيبعت كل بصمة هنا أول ما الموظف يبصم، والكود ده يحطها في Firebase
 * (hr_punches/{اليوم}) وصفحة شؤون العاملين بتحسب الحضور منها لوحدها.
 *
 * محتاج Secret واحد في Cloudflare اسمه FIREBASE_KEY = محتوى ملف مفتاح Firebase (.json) كله.
 * اختياري: ALLOWED_SN = الرقم التسلسلي للجهاز، عشان يقبل البصمات من جهازك بس.
 *
 * تأكيد التواجد: كل ساعة في وقت عشوائي بيبعت إشعار للموظف «أكّد إنك في الفرع»،
 * ولو مردّش أو كان برّه النطاق بيبعت تنبيه للمدير العام ولمدير الفرع.
 * بيشتغل لوحده مع اتصالات جهاز البصمة (كل كام ثانية)، ولو ضفت Cron Trigger كل 5 دقايق يبقى أضمن.
 * مفاتيح الإشعارات (VAPID) بتتعمل لوحدها أول مرة وبتتحفظ في Firebase.
 */
const DB = "(default)";

export default {
  async scheduled(ev, env, ctx) { ctx.waitUntil(Promise.all([tick(env, true), chatTick(env)])); },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "");
    const sn = url.searchParams.get("SN") || "";
    const text = (body, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/plain" } });

    if (ctx && Date.now() - lastTick > 180000) { lastTick = Date.now(); ctx.waitUntil(tick(env).catch(() => {})); }
    if (ctx && Date.now() - lastChat > 25000) { lastChat = Date.now(); ctx.waitUntil(chatTick(env).catch(() => {})); }
    if (path === "" || path === "/") return text("ZK ADMS receiver — OK");
    if (path === "/presence") { try { return text("presence OK " + JSON.stringify(await tick(env, true))); } catch (e) { return text("presence ERROR: " + (e && e.message || e), 500); } }
    if (env.ALLOWED_SN && sn && sn !== env.ALLOWED_SN) return text("FORBIDDEN", 403);

    try {
      // 1) الجهاز بيسأل عن الإعدادات أول ما يتوصل
      if (path === "/iclock/cdata" && req.method === "GET") {
        await status(env, { ok: true, err: "", model: sn, pc: "ADMS (من الجهاز مباشرة)" });
        return text(
          `GET OPTION FROM: ${sn}\nATTLOGStamp=None\nOPERLOGStamp=9999\nATTPHOTOStamp=None\nErrorDelay=30\nDelay=10\n` +
          `TransTimes=00:00;14:05\nTransInterval=1\nTransFlag=TransData AttLog\tOpLog\nTimeZone=2\nRealtime=1\nEncrypt=None\n`);
      }
      // 2) الجهاز بيبعت بصمات أو بيانات موظفين
      if (path === "/iclock/cdata" && req.method === "POST") {
        const table = (url.searchParams.get("table") || "").toUpperCase();
        const body = await req.text();
        if (table === "ATTLOG") {
          const rows = parseAttlog(body);
          await savePunches(env, rows);
          await status(env, { ok: true, err: "", model: sn, pc: "ADMS (من الجهاز مباشرة)", punches: rows.length });
          return text("OK: " + rows.length);
        }
        if (table === "OPERLOG" || table === "USERINFO") {
          const users = parseUsers(body);
          if (Object.keys(users).length) await saveUsers(env, users);
          return text("OK: " + body.split("\n").filter(Boolean).length);
        }
        return text("OK");
      }
      // 3) الجهاز بيسأل لو فيه أوامر له
      if (path === "/iclock/getrequest") {
        // every 6 hours ask the device for its user list (names + fingerprint codes)
        if (Date.now() - lastQ > 21600000) { lastQ = Date.now(); return text("C:101:DATA QUERY USERINFO\n"); }
        await status(env, { ok: true, err: "", model: sn, pc: "ADMS (من الجهاز مباشرة)" });
        return text("OK");
      }
      if (path === "/iclock/devicecmd") return text("OK");
      if (path === "/iclock/registry") return text("RegistryCode=elsharkawy");
      if (path === "/iclock/push") return text("ServerVersion=3.0.1\nServerName=ADMS\nPushVersion=3.0.1\nErrorDelay=30\nRequestDelay=10\nTransTimes=00:00;14:00\nTransInterval=1\nTransTables=User Transaction\nRealtime=1\nSessionID=elsharkawy\nTimeoutSec=10\n");
      return text("OK");
    } catch (e) {
      try { await status(env, { ok: false, err: String(e && e.message || e).slice(0, 300) }); } catch (_) {}
      return text("ERROR: " + (e && e.message || e), 500);
    }
  },
};

/* "PIN\tYYYY-MM-DD HH:MM:SS\tstatus\tverify..." → "PIN\tYYYY-MM-DD HH:MM" */
export function parseAttlog(body) {
  const out = [];
  for (const line of body.split(/\r?\n/)) {
    const m = line.match(/^\s*(\S+)\t(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})/);
    if (m) out.push(`${m[1]}\t${m[2]} ${m[3]}:${m[4]}`);
  }
  return out;
}

/* "USER PIN=7\tName=Sayed\t..." → { "7": "Sayed" } */
export function parseUsers(body) {
  const u = {};
  for (const line of body.split(/\r?\n/)) {
    if (!/^USER\s/i.test(line)) continue;
    const pin = (line.match(/PIN=([^\t]*)/) || [])[1];
    const name = (line.match(/Name=([^\t]*)/) || [])[1];
    if (pin) u[pin.trim()] = (name || "").trim();
  }
  return u;
}

/* ---------- Firestore REST (service account) ---------- */
let tok = null;
async function token(env) {
  if (tok && tok.exp > Date.now() + 60000) return tok.v;
  const k = JSON.parse(env.FIREBASE_KEY);
  const now = Math.floor(Date.now() / 1000);
  const b64 = o => btoa(typeof o === "string" ? o : String.fromCharCode(...new Uint8Array(o))).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const head = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64(unescape(encodeURIComponent(JSON.stringify({
    iss: k.client_email, scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }))));
  const pem = k.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head + "." + claim));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + head + "." + claim + "." + b64(sig),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("Firebase key rejected: " + JSON.stringify(j).slice(0, 200));
  tok = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000, project: k.project_id };
  return tok.v;
}
async function commit(env, writes) {
  const t = await token(env);
  const p = JSON.parse(env.FIREBASE_KEY).project_id;
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${p}/databases/${DB}/documents:commit`, {
    method: "POST", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" },
    body: JSON.stringify({ writes }),
  });
  if (!r.ok) throw new Error("Firestore " + r.status + ": " + (await r.text()).slice(0, 200));
}
const docName = (env, path) => `projects/${JSON.parse(env.FIREBASE_KEY).project_id}/databases/${DB}/documents/${path}`;
const val = v => typeof v === "boolean" ? { booleanValue: v } : typeof v === "number" ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : { stringValue: String(v) };

async function savePunches(env, rows) {
  const byDay = {};
  for (const r of rows) (byDay[r.split("\t")[1].slice(0, 10)] ||= []).push(r);
  const writes = Object.entries(byDay).map(([d, list]) => ({
    update: { name: docName(env, "hr_punches/" + d), fields: { date: val(d), t: val(Date.now()) } },
    updateMask: { fieldPaths: ["date", "t"] },
    updateTransforms: [{ fieldPath: "rows", appendMissingElements: { values: list.map(val) } }],
  }));
  for (let i = 0; i < writes.length; i += 400) await commit(env, writes.slice(i, i + 400));
}
async function saveUsers(env, users) {
  const fields = {}, paths = [];
  for (const [pin, name] of Object.entries(users)) {
    const fp = "map.`" + pin.replace(/[`\\]/g, "") + "`";
    paths.push(fp);
    (fields.map ||= { mapValue: { fields: {} } }).mapValue.fields[pin] = val(name);
  }
  await commit(env, [{ update: { name: docName(env, "hr_device/users"), fields }, updateMask: { fieldPaths: paths } }]);
}
let lastStatus = 0;
let lastQ = 0;
async function status(env, o) {
  /* polls come every few seconds: write the heartbeat at most every 2 minutes, but always write news (punches, errors) */
  if (o.ok && o.punches == null && Date.now() - lastStatus < 120000) return;
  lastStatus = Date.now();
  o.t = Date.now();
  const fields = {}; for (const [k, v] of Object.entries(o)) fields[k] = val(v);
  await commit(env, [{ update: { name: docName(env, "hr_device/status"), fields }, updateMask: { fieldPaths: Object.keys(o) } }]);
}


/* =====================================================================
 * تأكيد التواجد (presence checks) + Web Push
 * المدير العام بيتقري من hr_config/main.owners (صفحة شؤون العاملين بتحطه لوحدها)
 * ===================================================================== */
const ANSWER_MIN = 10;            // minutes the employee has to answer
const SITE_URL = "https://elsharkawy80008.github.io/Jard/";
let lastTick = 0, lastRun = {}, cache = null, vapidCache = null;
const proj = env => JSON.parse(env.FIREBASE_KEY).project_id;
const base = env => `https://firestore.googleapis.com/v1/projects/${proj(env)}/databases/${DB}/documents`;

/* ---- Firestore read helpers ---- */
export function fromVal(v) {
  if (!v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromVal);
  if ("mapValue" in v) return fromFields(v.mapValue.fields || {});
  return null;
}
const fromFields = f => { const o = {}; for (const [k, v] of Object.entries(f || {})) o[k] = fromVal(v); return o; };
const idOf = name => decodeURIComponent(name.split("/").pop());
async function api(env, url, opt = {}) {
  const t = await token(env);
  const r = await fetch(url, { ...opt, headers: { Authorization: "Bearer " + t, "Content-Type": "application/json", ...(opt.headers || {}) } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("Firestore " + r.status + ": " + (await r.text()).slice(0, 200));
  return r.json();
}
async function getDoc(env, path) { const j = await api(env, base(env) + "/" + path); return j ? fromFields(j.fields) : null; }
async function listCol(env, col) {
  const out = {}; let pt = "";
  do {
    const j = await api(env, `${base(env)}/${col}?pageSize=300${pt ? "&pageToken=" + encodeURIComponent(pt) : ""}`);
    for (const d of (j && j.documents) || []) out[idOf(d.name)] = fromFields(d.fields);
    pt = j && j.nextPageToken;
  } while (pt);
  return out;
}
async function query(env, col, field, op, value) {
  const j = await api(env, base(env) + ":runQuery", { method: "POST", body: JSON.stringify({ structuredQuery: {
    from: [{ collectionId: col }], where: { fieldFilter: { field: { fieldPath: field }, op, value: val(value) } }, limit: 1000 } }) });
  const out = {};
  for (const r of j || []) if (r.document) out[idOf(r.document.name)] = fromFields(r.document.fields);
  return out;
}
const fieldsOf = o => { const f = {}; for (const [k, v] of Object.entries(o)) if (v != null) f[k] = val(v); return f; };
/* create only if missing → true when this call created it (so two runs never send twice) */
async function createOnce(env, path, o) {
  try { await commit(env, [{ update: { name: docName(env, path), fields: fieldsOf(o) }, currentDocument: { exists: false } }]); return true; }
  catch (e) { if (/ 40[09]|FAILED_PRECONDITION|ALREADY_EXISTS/.test(String(e.message))) return false; throw e; }
}
async function patch(env, path, o) {
  await commit(env, [{ update: { name: docName(env, path), fields: fieldsOf(o) }, updateMask: { fieldPaths: Object.keys(o) } }]);
}
async function removeDoc(env, path) { await commit(env, [{ delete: docName(env, path) }]); }

/* ---- Cairo time ---- */
const TZ = "Africa/Cairo";
const tzFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export function cairo(ms) {
  const p = {}; for (const x of tzFmt.formatToParts(new Date(ms))) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, h: +p.hour, mi: +p.minute };
}
const tzOff = ms => { const c = cairo(ms); const [y, m, d] = c.date.split("-").map(Number); return Date.UTC(y, m - 1, d, c.h, c.mi) - Math.floor(ms / 60000) * 60000; };
export function localMs(date, hm) {
  const [y, m, d] = date.split("-").map(Number), [h, mi] = String(hm || "00:00").split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  return guess - tzOff(guess - tzOff(guess));
}
const addDays = (date, n) => { const [y, m, d] = date.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const weekday = date => { const [y, m, d] = date.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
const hashN = s => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const meters = (a, b, c, d) => { const R = 6371000, r = x => x * Math.PI / 180, dl = r(c - a), dn = r(d - b), h = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dn / 2) ** 2; return Math.round(2 * R * Math.asin(Math.sqrt(h))); };
const hm12 = ms => { const c = cairo(ms); const h = c.h % 12 || 12; return `${h}:${String(c.mi).padStart(2, "0")} ${c.h < 12 ? "ص" : "م"}`; };

/* which shift (if any) is running now for this employee → {date,s,e} */
export function shiftNow(emp, now, cfg, hol) {
  const today = cairo(now).date;
  for (const D of [today, addDays(today, -1)]) {
    const s = localMs(D, emp.start || cfg.start || "09:00"); let e = localMs(D, emp.end || cfg.end || "17:00");
    if (e <= s) e += 86400000;
    if (now < s || now >= e) continue;
    if ((emp.off || []).map(Number).includes(weekday(D)) || hol[D]) return null;
    return { date: D, s, e };
  }
  return null;
}
/* punches (device + phone) of one employee since the shift started, duplicates within 3 min dropped */
export function punchTimes(emp, empId, sh, now, punchDocs, mob) {
  const ids = new Set([String(emp.code || ""), ...(emp.pins || []).map(String)].filter(Boolean)), times = [];
  for (const pd of punchDocs) for (const r of (pd && pd.rows) || []) {
    const [u, ts] = String(r).split("\t"); if (!ts || !ids.has(String(u).trim())) continue;
    const t = localMs(ts.slice(0, 10), ts.slice(11, 16)); if (t >= sh.s - 3 * 3600000 && t <= now) times.push(t);
  }
  for (const m of Object.values(mob || {})) if (m.emp === empId && m.t >= sh.s - 3 * 3600000 && m.t <= now) times.push(m.t);
  times.sort((a, b) => a - b);
  return times.filter((t, i) => i === 0 || t - times[i - 1] > 3 * 60000);
}
/* when this hour's check is due for this employee (null = not this hour) */
export function checkTime(empId, sh, first, now) {
  const k = Math.floor((now - sh.s) / 3600000), slot = sh.s + k * 3600000;
  const at = Math.max(slot + (5 + hashN(empId + sh.date + k) % 50) * 60000, first + 30 * 60000);
  if (at >= slot + 3600000 || at > sh.e - 10 * 60000) return null;
  return { k, at };
}

/* ---- main loop ---- */
async function tick(env, force) {
  const now = Date.now(), run = { t: now, sent: 0, judged: 0, alerts: 0 };
  if (!cache || now - cache.t > 30 * 60000 || force) {
    const [emps, staff, push, sites, mgrs, hol, cfg] = await Promise.all([
      listCol(env, "hr_employees"), listCol(env, "hr_staff"), listCol(env, "hr_push"), listCol(env, "hr_sites"),
      listCol(env, "hr_managers"), listCol(env, "hr_holidays"), getDoc(env, "hr_config/main")]);
    cache = { t: now, emps, staff, push, sites, mgrs, hol, cfg: cfg || {} };
  }
  const C = cache, owners = (C.cfg.owners || []).map(x => String(x).toLowerCase());
  const vapid = await vapidKeys(env);
  const emailOf = {}; for (const [m, x] of Object.entries(C.staff)) if (x.emp) emailOf[x.emp] = m;

  /* 1) this hour's check for everyone who is at work now */
  const today = cairo(now).date;
  let punchDocs = null, mob = null;
  for (const [id, e] of Object.entries(C.emps)) {
    const mail = emailOf[id];
    if (!mail || e.active === false || e.notrack || owners.includes(mail) || !C.push[mail]) continue;
    const sh = shiftNow(e, now, C.cfg, C.hol); if (!sh) continue;
    if (!punchDocs) {
      punchDocs = await Promise.all([addDays(today, -1), today, addDays(today, 1)].map(d => getDoc(env, "hr_punches/" + d)));
      mob = await query(env, "hr_mpunch", "t", "GREATER_THAN", now - 36 * 3600000);
    }
    const ded = punchTimes(e, id, sh, now, punchDocs, mob);
    if (!ded.length || ded.length % 2 === 0) continue;          // didn't come yet, or already left
    const ct = checkTime(id, sh, ded[0], now);
    if (!ct || now < ct.at) continue;
    const cid = `${id}_${sh.date}_${ct.k}`, st = C.staff[mail] || {};
    const made = await createOnce(env, "hr_check/" + cid, { emp: id, email: mail, name: e.name || "", code: String(e.code || ""), site: st.site || "", sent: now, due: now + ANSWER_MIN * 60000, status: "pending" });
    if (!made) continue;
    run.sent++;
    await sendTo(env, vapid, [mail], { title: "⏱ أكّد إنك في الفرع", body: `دوس هنا خلال ${ANSWER_MIN} دقايق`, url: "me.html?chk=1", tag: "chk", need: true });
  }

  /* 2) judge answers / timeouts → alerts to the general manager + the branch manager */
  const pend = await query(env, "hr_check", "status", "EQUAL", "pending");
  for (const [cid, c] of Object.entries(pend)) {
    let status = null, dist = null, site = c.site;
    if (c.ans) {
      const list = Object.entries(C.sites).filter(([sid, x]) => x.lat && x.lng && (!c.site || sid === c.site));
      const best = list.map(([sid, x]) => ({ sid, x, d: meters(c.lat, c.lng, x.lat, x.lng) })).sort((a, b) => a.d - b.d)[0];
      if (best) { dist = best.d; site = best.sid; status = dist <= (best.x.r || 100) + Math.min(c.acc || 0, 150) ? "in" : "out"; }
      else status = "in";
    } else if (now > c.due + 60000) status = "none";
    if (!status) continue;
    await patch(env, "hr_check/" + cid, { status, ...(dist != null ? { dist } : {}), ...(site ? { site } : {}), judged: now });
    run.judged++;
    if (status === "in") continue;
    const sname = (C.sites[site] || {}).name || "الفرع";
    const body = status === "none" ? `${c.name} مردّش على تأكيد التواجد (${hm12(c.sent)})` : `${c.name} برّه ${sname} — بعيد ${dist} متر (${hm12(c.ans)})`;
    if (!(await createOnce(env, "hr_alerts/" + cid, { emp: c.emp, name: c.name, site: site || "", kind: status, dist: dist ?? -1, t: now, at: c.ans || c.sent }))) continue;
    run.alerts++;
    const to = owners.concat(Object.entries(C.mgrs).filter(([, m]) => site && m.site === site).map(([m]) => m));
    await sendTo(env, vapid, [...new Set(to)], { title: "⚠️ تنبيه تواجد", body, url: "me.html#alerts", tag: "alert-" + cid });
  }
  lastRun = run;
  return run;
}

/* ---- Web Push (VAPID + aes128gcm, RFC 8291 / 8292) ---- */
const b64u = buf => { let s = ""; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_"); };
const ub64 = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const te = new TextEncoder();
async function hmac(key, data) { const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return new Uint8Array(await crypto.subtle.sign("HMAC", k, data)); }

/* the VAPID key pair is made once by the worker and kept in hr_secret (no app can read it) */
async function vapidKeys(env) {
  if (vapidCache) return vapidCache;
  let v = await getDoc(env, "hr_secret/vapid");
  if (!v) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey), pub = b64u(await crypto.subtle.exportKey("raw", kp.publicKey));
    await createOnce(env, "hr_secret/vapid", { jwk: JSON.stringify(jwk), pub });
    v = await getDoc(env, "hr_secret/vapid");
  }
  const pubDoc = await getDoc(env, "hr_pub/push");
  if (!pubDoc || pubDoc.key !== v.pub) await patch(env, "hr_pub/push", { key: v.pub, t: Date.now() });
  vapidCache = { pub: v.pub, key: await crypto.subtle.importKey("jwk", JSON.parse(v.jwk), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]) };
  return vapidCache;
}
export async function encrypt(payload, p256dh, auth, asKeys, salt) {
  const ua = ub64(p256dh), secret = ub64(auth);
  const as = asKeys || await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", as.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, as.privateKey, 256));
  const prkKey = await hmac(secret, shared);
  const ikm = await hmac(prkKey, cat(te.encode("WebPush: info\0"), ua, asPub, new Uint8Array([1])));
  salt = salt || crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, cat(te.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, cat(te.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
  const k = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, k, cat(te.encode(payload), new Uint8Array([2]))));
  const head = new Uint8Array(21); head.set(salt, 0); new DataView(head.buffer).setUint32(16, 4096); head[20] = 65;
  return cat(head, asPub, ct);
}
export async function vapidAuth(endpoint, v) {
  const aud = new URL(endpoint).origin, now = Math.floor(Date.now() / 1000);
  const h = b64u(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" }))), c = b64u(te.encode(JSON.stringify({ aud, exp: now + 12 * 3600, sub: SITE_URL })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, v.key, te.encode(h + "." + c));
  return `vapid t=${h}.${c}.${b64u(sig)}, k=${v.pub}`;
}
async function sendTo(env, v, emails, msg) {
  for (const m of emails) {
    const sub = cache.push[m]; if (!sub || !sub.endpoint) continue;
    try {
      const body = await encrypt(JSON.stringify(msg), sub.p256dh, sub.auth);
      const r = await fetch(sub.endpoint, { method: "POST", body, headers: {
        Authorization: await vapidAuth(sub.endpoint, v), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "900", Urgency: "high" } });
      if (r.status === 404 || r.status === 410) { await removeDoc(env, "hr_push/" + m); delete cache.push[m]; }
    } catch (e) { /* one bad phone must not stop the others */ }
  }
}

/* ---- chat → push to every phone that turned notifications on (except the sender) ---- */
let lastChat = 0, pushCache = null;
const seenChat = new Set();
async function chatTick(env) {
  const now = Date.now();
  const msgs = await query(env, "chat", "t", "GREATER_THAN", now - 5 * 60000);
  const fresh = Object.entries(msgs).filter(([id]) => !seenChat.has(id));
  if (!fresh.length) return 0;
  if (!pushCache || now - pushCache.t > 10 * 60000) pushCache = { t: now, subs: await listCol(env, "hr_push") };
  const v = await vapidKeys(env);
  let n = 0;
  for (const [id, m] of fresh.sort((a, b) => a[1].t - b[1].t)) {
    seenChat.add(id);
    if (!(await createOnce(env, "hr_secret/c_" + id, { t: now }))) continue;   // another run already sent it
    const msg = { title: "💬 " + (m.name || "رسالة جديدة"), body: m.text ? String(m.text).slice(0, 120) : "📷 صورة", url: "me.html#chat", tag: "chat", chat: true };
    for (const [mail, sub] of Object.entries(pushCache.subs)) {
      if (!sub.endpoint || sub.chat === false || (sub.uid && sub.uid === m.uid)) continue;
      try {
        const r = await fetch(sub.endpoint, { method: "POST", body: await encrypt(JSON.stringify(msg), sub.p256dh, sub.auth), headers: {
          Authorization: await vapidAuth(sub.endpoint, v), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "3600", Urgency: "normal" } });
        if (r.status === 404 || r.status === 410) { await removeDoc(env, "hr_push/" + mail); delete pushCache.subs[mail]; }
      } catch (e) {}
    }
    n++;
  }
  return n;
}
