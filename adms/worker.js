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

    if (ctx && Date.now() - lastTick > 600000) { lastTick = Date.now(); ctx.waitUntil(tick(env).catch(() => {})); }
    if (ctx && Date.now() - lastChat > 25000) { lastChat = Date.now(); ctx.waitUntil(chatTick(env).catch(() => {})); }
    if (path.startsWith("/__/auth") || path.startsWith("/__/firebase")) return fetch("https://jard-elsharkawy-b494b.firebaseapp.com" + url.pathname + url.search, req);
    if (/\.(html|js|png|webmanifest|css|json|ico)$/.test(path)) { const r = await fetch("https://elsharkawy80008.github.io/Jard" + url.pathname + url.search, { cf: { cacheTtl: 60 } }); const hd = new Headers(r.headers); ["content-encoding", "content-length", "x-frame-options"].forEach(k => hd.delete(k)); return new Response(await r.arrayBuffer(), { status: r.status, headers: hd }); }
    if (path === "/ask") return handleAsk(req, env);
    if (path === "/mail") return handleMail(req, env);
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
          try { await mirrorPunches(env, rows); } catch (e) {}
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
        // every hour ask the device for its user list (names + fingerprint codes)
        // أمر من صاحب التطبيق للجهاز (مسموح بس: مسح موظف بالكود)
        if (Date.now() - (globalThis.lc || 0) > 600000) { globalThis.lc = Date.now(); const c = await getDoc(env, "hr_device/cmd"); if (c && !c.sent && /^DATA DELETE USERINFO PIN=\d+$/.test(c.cmd || "")) { await patch(env, "hr_device/cmd", { sent: Date.now() }); return text("C:" + (c.n || 7) + ":" + c.cmd + "\n"); } }
        // كل 3 ساعات: اطلب من الجهاز يبعت تاني كل بصمات امبارح والنهارده (لو حاجة ضاعت تترجع لوحدها)
        if (Date.now() - (globalThis.lb || 0) > 3 * 3600000) { globalThis.lb = Date.now(); const c = cairo(Date.now()); return text("C:102:DATA QUERY ATTLOG StartTime=" + addDays(c.date, -1) + " 00:00:00\tEndTime=" + c.date + " 23:59:59\n"); }
        if (Date.now() - lastQ > 3600000) { lastQ = Date.now(); return text("C:101:DATA QUERY USERINFO\n"); }
        await status(env, { ok: true, err: "", model: sn, pc: "ADMS (من الجهاز مباشرة)" });
        return text("OK");
      }
      if (path === "/iclock/devicecmd") { const b = await req.text(); if (/CMD=DATA/.test(b)) await patch(env, "hr_device/cmd", { result: b.slice(0, 200), done: Date.now() }); return text("OK"); }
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
/* copy each employee's device punches to hr_devp/{email}__{date}, so their phone app knows them (only their own) */
let codeMap = null;
async function mirrorPunches(env, rows) {
  if (!codeMap || Date.now() - codeMap.t > 600000) {
    const [staff, emps] = await Promise.all([listCol(env, "hr_staff"), listCol(env, "hr_employees")]); const m = {};
    for (const [mail, st] of Object.entries(staff)) { const e = emps[st.emp]; if (!e || e.active === false) continue; for (const c of [e.code, ...(e.pins || [])]) if (c) m[String(c).trim()] = mail; }
    codeMap = { t: Date.now(), m };
  }
  const by = {};
  for (const r of rows) { const [u, ts] = String(r).split("\t"); const mail = codeMap.m[String(u).trim()]; if (!mail || !ts) continue; const d = ts.slice(0, 10); (by[mail + "__" + d] ||= { mail, d, t: [] }).t.push(localMs(d, ts.slice(11, 16))); }
  const writes = Object.entries(by).map(([id, x]) => ({ update: { name: docName(env, "hr_devp/" + id), fields: { email: val(x.mail), date: val(x.d) } }, updateMask: { fieldPaths: ["email", "date"] }, updateTransforms: [{ fieldPath: "t", appendMissingElements: { values: x.t.map(val) } }] }));
  if (writes.length) await commit(env, writes);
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
const PRESENCE = false;   // صاحب التطبيق لغى تأكيد التواجد — خليها true عشان ترجع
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
/* when this 3-hour window's check is due for this employee (null = none in this window) */
export function checkTime(empId, sh, first, now) {
  const W = 3 * 3600000, i = Math.floor((now - sh.s) / W), slot = sh.s + i * W;   // مرة كل 3 ساعات
  const at = Math.max(slot + (10 + hashN(empId + sh.date + "q" + i) % 160) * 60000, first + 30 * 60000);
  if (at >= slot + W || at > sh.e - 10 * 60000) return null;
  return { k: "q" + i, at };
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
    const mail = PRESENCE ? emailOf[id] : null;   // تأكيد التواجد متوقف (PRESENCE = false)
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
  const pend = PRESENCE ? await query(env, "hr_check", "status", "EQUAL", "pending") : {};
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
  /* 3) Friday 10 AM: remind the general manager to send the weekly report + backup (one tap) */
  const cn = cairo(now);
  if (weekday(cn.date) === 5 && cn.h >= 10 && owners.length && (await createOnce(env, "hr_secret/week_" + cn.date, { t: now }))) {
    await sendTo(env, vapid, owners, { title: "📊 التقرير الأسبوعي", body: "دوس هنا يتعمل التقرير PDF والنسخة الاحتياطية ويتبعتوا على إيميلك", url: "report.html?auto=1", tag: "weekly", need: true });
    run.weekly = true;
  }
  /* 4) every night at 10 PM: the Vodafone Cash statement to the general manager */
  if (cn.h >= 22 && owners.length && (await createOnce(env, "hr_secret/vc_" + cn.date, { t: now }))) {
    try { await pushOwners(env, vapid, owners, { title: "💰 بيان فودافون كاش " + cn.date, body: await vcBrief(env, cn.date), url: "vc.html", tag: "vc-" + cn.date, need: true }); run.vc = true; } catch (e) { run.vcErr = String(e.message || e); }
  }
  try { run.stops = await stopTick(env, C, owners, vapid, now); } catch (e) { run.stopErr = String(e.message || e); }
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

/* ---- rep car stopped > 5 min in shift → push with the map link to the general manager (phone + desktop) ---- */
async function stopTick(env, C, owners, v, now) {
  const L = await query(env, "hr_stops", "t", "GREATER_THAN", now - 15 * 60000); let n = 0, cp = null;
  for (const [id, s] of Object.entries(L)) {
    if (!s.email || (s.t || 0) - (s.from || 0) < 5 * 60000) continue;
    const st = C.staff[s.email], e = st && C.emps[st.emp]; if (!e || !shiftNow(e, s.from, C.cfg, C.hol)) continue;
    if (!(await createOnce(env, "hr_secret/st_" + id, { t: now }))) continue;
    const msg = { title: "🚚 " + (s.name || "المندوب") + " واقف من " + hm12(s.from), body: "العربية واقفة أكتر من 5 دقايق. دوس تشوف المكان على الخريطة.", url: "https://maps.google.com/?q=" + s.lat + "," + s.lng, tag: "stop-" + id, need: true };
    await sendTo(env, v, owners, msg);
    if (!cp) cp = await listCol(env, "chat_push");
    for (const sub of Object.values(cp)) {
      if (!sub.endpoint || !owners.includes(String(sub.email || "").toLowerCase())) continue;
      try { await fetch(sub.endpoint, { method: "POST", body: await encrypt(JSON.stringify(msg), sub.p256dh, sub.auth), headers: { Authorization: await vapidAuth(sub.endpoint, v), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "900", Urgency: "high" } }); } catch (e) {}
    }
    n++;
  }
  return n;
}

/* ---- chat → push to every phone that turned notifications on (except the sender) ---- */
let lastChat = 0, pushCache = null, lastChatT = 0;
const seenChat = new Set();
async function chatTick(env) {
  const now = Date.now();
  const msgs = await query(env, "chat", "t", "GREATER_THAN", Math.max(now - 3 * 60000, lastChatT)); for (const m of Object.values(msgs)) lastChatT = Math.max(lastChatT, (m.t || 0) - 60000);
  const fresh = Object.entries(msgs).filter(([id]) => !seenChat.has(id));
  if (!fresh.length) return 0;
  if (!pushCache || now - pushCache.t > 15 * 60000) pushCache = { t: now, subs: { ...(await listCol(env, "hr_push")), ...(await listCol(env, "chat_push")) } };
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
          Authorization: await vapidAuth(sub.endpoint, v), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "3600", Urgency: "high" } });
        if (r.status === 404 || r.status === 410) { await removeDoc(env, (mail.includes("~") ? "chat_push/" : "hr_push/") + mail); delete pushCache.subs[mail]; }
      } catch (e) {}
    }
    n++;
  }
  return n;
}

/* =====================================================================
 * المساعد الذكي: POST /ask  { q, history? }  — للمدير العام بس
 * بيقرا البيانات من Firebase ويرد بالمصري.
 * المخ: Claude لو فيه Secret اسمه ANTHROPIC_KEY، وإلا Cloudflare AI لو فيه Binding اسمه AI.
 * ===================================================================== */
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const jres = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });

/* ---- Firebase ID token check (RS256, Google's public keys) ---- */
let gkeys = null;
async function verifyIdToken(env, tokenStr) {
  const [h, p, s] = String(tokenStr || "").split(".");
  if (!s) throw new Error("no token");
  const head = JSON.parse(new TextDecoder().decode(ub64(h))), pay = JSON.parse(new TextDecoder().decode(ub64(p)));
  const pid = proj(env), now = Date.now() / 1000;
  if (pay.aud !== pid || pay.iss !== "https://securetoken.google.com/" + pid || !(pay.exp > now) || !(pay.iat < now + 300)) throw new Error("bad token");
  if (!gkeys || gkeys.exp < Date.now()) {
    const r = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
    gkeys = { keys: (await r.json()).keys, exp: Date.now() + 3600000 };
  }
  const jwk = gkeys.keys.find(k => k.kid === head.kid); if (!jwk) throw new Error("unknown key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, ub64(s), te.encode(h + "." + p)))) throw new Error("bad signature");
  return pay;
}

/* ---- data helpers (cached ~3 min per worker) ---- */
const dcache = {};
async function cached(key, fn, ms = 180000) { const c = dcache[key]; if (c && Date.now() - c.t < ms) return c.v; const v = await fn(); dcache[key] = { t: Date.now(), v }; return v; }
const norm = s => String(s || "").replace(/[\u064B-\u0652\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").toLowerCase();
const tmin = s => { const [h, m] = String(s || "0:0").split(":").map(Number); return h * 60 + (m || 0); };
const hhmm = m => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const ymNow = () => cairo(Date.now()).date.slice(0, 7);
const HR = env => cached("hr", async () => {
  const [emps, sites, staff, cfg, loans] = await Promise.all([listCol(env, "hr_employees"), listCol(env, "hr_sites"), listCol(env, "hr_staff"), getDoc(env, "hr_config/main"), listCol(env, "hr_loans")]);
  return { emps, sites, staff, cfg: cfg || {}, loans };
});
const siteOf = (H, id) => { const s = Object.values(H.staff).find(x => x.emp === id); return s && s.site ? (H.sites[s.site] || {}).name || "" : ""; };
function loanState(l, ym) {
  const amt = +l.amount || 0, mon = +l.monthly || 0, skip = new Set(l.skip || []); let paid = 0, cur = 0;
  if (!l.start || !mon || ym < l.start) return { paid: 0, cur: 0, left: amt };
  const add = (m, n) => { let [y, mm] = m.split("-").map(Number); mm += n; y += Math.floor((mm - 1) / 12); mm = ((mm - 1) % 12 + 12) % 12 + 1; return `${y}-${String(mm).padStart(2, "0")}`; };
  for (let m = l.start; m <= ym && paid < amt; m = add(m, 1)) { if (skip.has(m)) continue; const q = Math.min(mon, amt - paid); if (m === ym) cur = q; else paid += q; }
  return { paid, cur, left: Math.max(0, amt - paid - cur) };
}

/* ---- Vodafone Cash data (read only) ---- */
async function vcData(env) {
  const [st, days] = await Promise.all([getDoc(env, "vc_settings/main"), listCol(env, "vc_days")]);
  const items = []; for (const d of Object.values(days)) for (const it of d.items || []) items.push({ ...it, date: it.date || d.date });
  return { W: (st && st.wallets) || [], op: (st && st.opening) || {}, key: w => String(w || "").slice(0, 11), items };
}
function vcBalances(V, upTo) {
  const b = {};
  for (const w of V.W) { let o = 0; for (const k in V.op) if (V.key(k) === V.key(w)) o = +V.op[k] || 0; b[V.key(w)] = { wallet: w, opening: o, in: 0, out: 0, fees: 0, balance: 0 }; }
  for (const it of V.items) { if (upTo && it.date > upTo) continue; const x = b[V.key(it.wallet)]; if (!x) continue; if (it.type === "وارد") x.in += +it.amount || 0; else x.out += +it.amount || 0; x.fees += +it.fee || 0; }
  for (const x of Object.values(b)) x.balance = x.opening + x.in - x.out - x.fees;
  return Object.values(b);
}
const egp = n => Math.round(n).toLocaleString("en-US");
async function vcBrief(env, D) {
  const V = await vcData(env), ops = V.items.filter(it => it.date === D); let i = 0, o = 0, f = 0;
  for (const it of ops) { if (it.type === "وارد") i += +it.amount || 0; else o += +it.amount || 0; f += +it.fee || 0; }
  const head = ops.length ? `${ops.length} عملية · وارد ${egp(i)} · صادر ${egp(o)} · رسوم ${egp(f)} ج` : "مفيش عمليات النهارده";
  const bal = vcBalances(V).map(b => `…${String(b.wallet).slice(7, 11)}: ${egp(b.balance)}`).join(" | ");
  return head + (bal ? "\nالرصيد: " + bal : "");
}
/* push to the general manager's phones (hr_push) and desktops (chat_push) */
async function pushOwners(env, v, owners, msg) {
  await sendTo(env, v, owners, msg);
  const cp = await listCol(env, "chat_push");
  for (const sub of Object.values(cp)) {
    if (!sub.endpoint || !owners.includes(String(sub.email || "").toLowerCase())) continue;
    try { await fetch(sub.endpoint, { method: "POST", body: await encrypt(JSON.stringify(msg), sub.p256dh, sub.auth), headers: { Authorization: await vapidAuth(sub.endpoint, v), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "3600", Urgency: "high" } }); } catch (e) {}
  }
}

/* ---- tools the assistant can use ---- */
const TOOLS = [
  { name: "employees", description: "قايمة الموظفين: الاسم، الكود، الوظيفة، المرتب الأساسي، البدلات، المواعيد، أيام الراحة، الفرع، شغال ولا لأ.", input_schema: { type: "object", properties: {} } },
  { name: "attendance_day", description: "حضور يوم معيّن (افتراضي النهارده): مين حضر وإمتى، مين اتأخر وبكام دقيقة، مين لسه مجاش، مين راحة. من جهاز البصمة وبصمة الموبايل.", input_schema: { type: "object", properties: { date: { type: "string", description: "YYYY-MM-DD" } } } },
  { name: "attendance_month", description: "ملخص حضور شهر لكل موظف: أيام حضور، غياب، إجازات، أيام تأخير ومجموع دقايق التأخير.", input_schema: { type: "object", properties: { month: { type: "string", description: "YYYY-MM" } } } },
  { name: "loans", description: "السلف: لكل موظف المبلغ، القسط الشهري، اتدفع كام، الباقي كام، قسط الشهر ده.", input_schema: { type: "object", properties: {} } },
  { name: "adjustments", description: "الحوافز والجزاءات والخصومات في شهر.", input_schema: { type: "object", properties: { month: { type: "string", description: "YYYY-MM" } } } },
  { name: "presence_alerts", description: "تنبيهات تأكيد التواجد (مين مردّش أو كان برّه الفرع) في آخر كام يوم.", input_schema: { type: "object", properties: { days: { type: "integer" } } } },
  { name: "trips", description: "مشاوير المندوبين (زيارات وتسليمات) في يوم.", input_schema: { type: "object", properties: { date: { type: "string", description: "YYYY-MM-DD" } } } },
  { name: "inventory_search", description: "ابحث عن صنف في الجرد بالاسم أو الكود أو اللون أو النوع، ويرجّع الكمية في كل مخزن.", input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "inventory_overview", description: "ملخص المخازن: كل مخزن فيه كام صنف وكام قطعة، وآخر جرد إمتى.", input_schema: { type: "object", properties: {} } },
  { name: "cash_day", description: "فودافون كاش: كل عمليات يوم معيّن (افتراضي النهارده) بالساعة والمحفظة والنوع (وارد/صادر) والمبلغ والرسوم والرقم التاني والاسم، وإجمالي كل محفظة، ورصيد كل محفظة آخر اليوم.", input_schema: { type: "object", properties: { date: { type: "string", description: "YYYY-MM-DD" } } } },
  { name: "cash_balances", description: "فودافون كاش: رصيد كل محفظة دلوقتي (رصيد البداية + الوارد − الصادر − الرسوم).", input_schema: { type: "object", properties: {} } },
  { name: "cash_summary", description: "فودافون كاش: الوارد والصادر والعمولات لكل محفظة من تاريخ لتاريخ (افتراضي الشهر ده).", input_schema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } } } },
];
const INV = env => cached("inv", async () => {
  const counts = await listCol(env, "counts"); const rows = [];
  await Promise.all(Object.entries(counts).map(async ([cid, c]) => {
    const its = await listCol(env, `counts/${cid}/items`);
    for (const it of Object.values(its)) rows.push({ store: c.store || "", date: c.date || "", name: it.name || "", color: it.color || "", cat: it.cat || "", code: it.code || "", bc: it.bc || "", qty: (+it.pcs || 0) + (+it.ctn || 0) * (+it.per || 0) });
  }));
  return rows;
}, 300000);

async function runTool(env, name, a = {}) {
  const today = cairo(Date.now()).date;
  if (name === "employees") {
    const H = await HR(env);
    return Object.entries(H.emps).map(([id, e]) => ({ name: e.name, code: e.code, job: e.job || "", salary: +e.salary || 0, allow: +e.allow || 0, fixed: +e.fixed || 0, start: e.start, end: e.end, off: (e.off || []).map(d => ["الحد", "الاتنين", "التلات", "الأربع", "الخميس", "الجمعة", "السبت"][d]), branch: siteOf(H, id), active: e.active !== false }));
  }
  if (name === "attendance_day") {
    const D = a.date || today, H = await HR(env), grace = +H.cfg.grace || 15;
    const [p0, p1, mob, hol] = await Promise.all([getDoc(env, "hr_punches/" + D), getDoc(env, "hr_punches/" + addDays(D, 1)), query(env, "hr_mpunch", "t", "GREATER_THAN", localMs(D, "00:00") - 6 * 3600000), getDoc(env, "hr_holidays/" + D)]);
    const out = [];
    for (const [id, e] of Object.entries(H.emps)) {
      if (e.active === false) continue;
      const ids = new Set([String(e.code || ""), ...(e.pins || []).map(String)].filter(Boolean)), s = tmin(e.start || "09:00"); let en = tmin(e.end || "17:00"); const night = en <= s; if (night) en += 1440;
      const t = [];
      for (const pd of [p0, p1]) for (const r of (pd && pd.rows) || []) { const [u, ts] = String(r).split("\t"); if (!ts || !ids.has(u.trim())) continue; let m = tmin(ts.slice(11, 16)) + (ts.slice(0, 10) === D ? 0 : 1440); if (m >= s - 240 && m <= en + 240) t.push(m); }
      for (const m of Object.values(mob)) if (m.emp === id) { const c = cairo(m.t); let mm = tmin(c.hm) + (c.date === D ? 0 : c.date > D ? 1440 : -1440); if (mm >= s - 240 && mm <= en + 240) t.push(mm); }
      t.sort((x, y) => x - y);
      const off = (e.off || []).map(Number).includes(weekday(D)) || !!hol;
      const row = { name: e.name, branch: siteOf(H, id), shift: `${e.start}-${e.end}` };
      if (!t.length) row.status = off ? "راحة/إجازة" : (D === today && localMs(D, e.start || "09:00") > Date.now() ? "لسه ميعاده مجاش" : "مبصمش (غايب لحد دلوقتي)");
      else { row.status = "حاضر"; row.in = hhmm(t[0]); if (t.length > 1) row.out = hhmm(t[t.length - 1]); const late = t[0] - s; if (late > grace) row.late_min = late; }
      out.push(row);
    }
    return { date: D, holiday: hol ? (hol.name || true) : false, grace_min: grace, rows: out };
  }
  if (name === "attendance_month") {
    const ym = a.month || ymNow(), H = await HR(env), grace = +H.cfg.grace || 15;
    const att = await query(env, "hr_att", "ym", "EQUAL", ym);
    return Object.values(att).map(d => {
      const e = H.emps[d.emp] || {}, s = tmin(e.start || "09:00"), r = { name: e.name || d.emp, present: 0, absent: 0, leave: 0, unpaid: 0, late_days: 0, late_min: 0 };
      for (const v of Object.values(d.days || {})) {
        const st = v.s || (v.i ? "present" : "absent");
        if (st === "present") { r.present++; if (v.i) { const l = tmin(v.i) - s; if (l > grace && l < 600) { r.late_days++; r.late_min += l; } } }
        else if (st === "absent") r.absent++; else if (st === "unpaid") r.unpaid++; else r.leave++;
      }
      return r;
    });
  }
  if (name === "loans") {
    const H = await HR(env), ym = ymNow();
    return Object.values(H.loans).map(l => ({ name: (H.emps[l.emp] || {}).name || l.emp, amount: +l.amount || 0, monthly: +l.monthly || 0, start: l.start, date: l.date, note: l.note || "", ...loanState(l, ym) }));
  }
  if (name === "adjustments") {
    const ym = a.month || ymNow(), H = await HR(env), adj = await listCol(env, "hr_adj");
    const T = { bonus: "حافز", overtime_hours: "ساعات إضافي", penalty: "جزاء مبلغ", penalty_days: "جزاء أيام", advance: "سلفة/خصم" };
    return Object.values(adj).filter(x => String(x.date || "").startsWith(ym)).map(x => ({ name: (H.emps[x.emp] || {}).name || x.emp, type: T[x.type] || x.type, amount: +x.amount || 0, date: x.date, note: x.note || "" }));
  }
  if (name === "presence_alerts") {
    const days = Math.min(+a.days || 3, 30), H = await HR(env);
    const al = await query(env, "hr_alerts", "t", "GREATER_THAN", Date.now() - days * 864e5);
    return Object.values(al).sort((x, y) => x.t - y.t).map(x => ({ name: x.name, kind: x.kind === "none" ? "مردّش" : "برّه الفرع", dist_m: x.dist > 0 ? x.dist : undefined, branch: (H.sites[x.site] || {}).name || "", at: cairo(x.at || x.t).date + " " + cairo(x.at || x.t).hm }));
  }
  if (name === "trips") {
    const D = a.date || today, tr = await query(env, "hr_trips", "t", "GREATER_THAN", localMs(D, "00:00"));
    return Object.values(tr).filter(x => cairo(x.t).date === D).sort((x, y) => x.t - y.t).map(x => ({ rep: x.name, time: cairo(x.t).hm, kind: x.kind === "delivery" ? "تسليم" : "زيارة", client: x.client, note: x.note, receiver: x.signer || undefined, photos: (x.imgs || []).length }));
  }
  if (name === "inventory_search") {
    const rows = await INV(env), qt = norm(a.query).split(/\s+/).filter(w => w.length > 1);
    const hit = rows.filter(r => { const hay = norm([r.name, r.color, r.cat, r.code, r.bc].join(" ")); return qt.every(w => hay.includes(w)); });
    const by = {};
    for (const r of hit) { const k = norm(r.name) + "|" + norm(r.color); const g = (by[k] ||= { name: r.name, color: r.color, cat: r.cat, code: r.code, total: 0, stores: {} }); g.total += r.qty; g.stores[r.store] = (g.stores[r.store] || 0) + r.qty; }
    const list = Object.values(by).sort((x, y) => y.total - x.total);
    return { matches: list.length, items: list.slice(0, 40) };
  }
  if (name === "inventory_overview") {
    const rows = await INV(env), st = {};
    for (const r of rows) { const s = (st[r.store] ||= { store: r.store, items: 0, pieces: 0, last_count: "" }); s.items++; s.pieces += r.qty; if (r.date > s.last_count) s.last_count = r.date; }
    return Object.values(st);
  }
  if (name === "cash_day") {
    const D = a.date || today, V = await vcData(env), ops = V.items.filter(it => it.date === D).sort((x, y) => (x.t || 0) - (y.t || 0)), w = {};
    for (const it of ops) { const x = (w[V.key(it.wallet)] ||= { wallet: it.wallet, in: 0, out: 0, fees: 0, n: 0 }); x.n++; if (it.type === "وارد") x.in += +it.amount || 0; else x.out += +it.amount || 0; x.fees += +it.fee || 0; }
    return { date: D, operations: ops.length, per_wallet: Object.values(w), balances_end_of_day: vcBalances(V, D).map(b => ({ wallet: b.wallet, balance: b.balance })),
      list: ops.slice(0, 80).map(it => ({ time: it.t ? cairo(it.t).hm : "", type: it.type, wallet: it.wallet, amount: +it.amount || 0, fee: +it.fee || 0, other: it.other || undefined, name: it.name || undefined, note: it.note || undefined })) };
  }
  if (name === "cash_balances") { const V = await vcData(env); return { as_of: cairo(Date.now()).date + " " + cairo(Date.now()).hm, wallets: vcBalances(V) }; }
  if (name === "cash_summary") {
    const from = a.from || ymNow() + "-01", to = a.to || today;
    const days = await query(env, "vc_days", "date", "GREATER_THAN_OR_EQUAL", from);
    const w = {}; let n = 0;
    for (const d of Object.values(days)) { if (d.date > to) continue; for (const it of d.items || []) { n++; const x = (w[it.wallet || "?"] ||= { wallet: it.wallet || "?", in: 0, out: 0, fees: 0 }); if (it.type === "وارد") x.in += +it.amount || 0; else x.out += +it.amount || 0; x.fees += +it.fee || 0; } }
    return { from, to, operations: n, wallets: Object.values(w) };
  }
  return { error: "unknown tool" };
}

const SYS = () => `إنت المساعد الإداري لمجموعة الشرقاوي للمفروشات (مخازن: البدروم، المول، الهانجر، محل السوق، أمين فهمي). بتكلّم المدير العام.
النهارده ${cairo(Date.now()).date} والساعة ${cairo(Date.now()).hm} بتوقيت القاهرة.
- رد بالعامية المصرية، قصير ومباشر (جملتين لـ 4 جمل)، لأن الرد بيتقري بصوت عالي على الموبايل.
- استخدم الأدوات عشان تجيب الأرقام الحقيقية، ومتألّفش أي رقم. لو الداتا مش موجودة قول كده بصراحة.
- اكتب الأرقام أرقام (مثلًا 340) والفلوس بالجنيه.
- لو السؤال محتاج قايمة طويلة، قول أهم 3–5 حاجات والإجمالي.
- إنت بتقرا بس، مش بتعدّل أي حاجة.`;

async function askClaude(env, q, history) {
  const msgs = [...(history || []).slice(-6).map(m => ({ role: m.role === "user" ? "user" : "assistant", content: String(m.text || "").slice(0, 2000) })), { role: "user", content: q }];
  for (let i = 0; i < 6; i++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": env.ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: env.AI_MODEL || "claude-sonnet-5-5", max_tokens: 700, system: SYS(), tools: TOOLS, messages: msgs }) });
    const j = await r.json();
    if (!r.ok) throw new Error("Claude " + r.status + ": " + JSON.stringify(j).slice(0, 200));
    msgs.push({ role: "assistant", content: j.content });
    if (j.stop_reason !== "tool_use") return j.content.filter(c => c.type === "text").map(c => c.text).join("\n").trim();
    const results = [];
    for (const c of j.content) if (c.type === "tool_use") {
      let out; try { out = await runTool(env, c.name, c.input || {}); } catch (e) { out = { error: String(e.message || e) }; }
      results.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify(out).slice(0, 60000) });
    }
    msgs.push({ role: "user", content: results });
  }
  return "معلش، السؤال ده محتاج بحث كتير. جرّب تسأله بشكل أبسط.";
}
/* free fallback: Cloudflare AI with the main facts pasted in (no tools) */
async function askCF(env, q) {
  const [day, loans, alerts, inv, over] = await Promise.all([runTool(env, "attendance_day", {}), runTool(env, "loans"), runTool(env, "presence_alerts", { days: 2 }), runTool(env, "inventory_search", { query: q.replace(/[؟?]/g, "").split(/\s+/).filter(w => w.length > 2).slice(-2).join(" ") }), runTool(env, "inventory_overview")]);
  let cash;
  if (/كاش|فودافون|محفظ|تحويل|حو[ّ]?ل|رصيد|وارد|صادر|رسوم|عمول/.test(q)) {
    const t = cairo(Date.now()).date, y = addDays(t, -1);
    cash = { today: await runTool(env, "cash_day", { date: t }), balances_now: await runTool(env, "cash_balances") };
    if (/امبارح|أمس|امس/.test(q)) cash.yesterday = await runTool(env, "cash_day", { date: y });
    if (/شهر|الشهر/.test(q)) cash.month = await runTool(env, "cash_summary", {});
  }
  const ctx = JSON.stringify(cash ? { vodafone_cash: cash, stores: over } : { attendance_today: day, loans, alerts, inventory_matches: inv, stores: over }).slice(0, 24000);
  const r = await env.AI.run(env.AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast", { max_tokens: 500, messages: [{ role: "system", content: SYS() + "\nالبيانات:\n" + ctx }, { role: "user", content: q }] });
  return String(r.response || "").trim();
}
/* ---- assistant actions on Vodafone Cash: the AI only reads the request; the owner's page does the write after he confirms ---- */
const ACT_RE = /(ضيف|اضيف|أضيف|اضف|أضف|زود|زوّد|سجل|سجّل|اعمل|غير|غيّر|عدل|عدّل|امسح|احذف|شيل|خلي|خلّي)/;
const VC_RE = /(محفظ|كاش|فودافون|وارد|صادر|تحويل|حو[ّ]?ل|استلم|رصيد)/;
const en = x => String(x ?? "").replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
const num = x => { const n = +en(x).replace(/[^\d.]/g, ""); return isFinite(n) && en(x).replace(/[^\d.]/g, "") !== "" ? n : null; };
async function vcAction(env, q) {
  const st = (await getDoc(env, "vc_settings/main")) || {}, W = Array.isArray(st.wallets) ? st.wallets : [];
  const sys = `حوّل طلب المدير لعملية واحدة على محافظ فودافون كاش. رد بـ JSON بس من غير أي كلام تاني، بالشكل ده:
{"action":"add_wallet|rename_wallet|set_opening|remove_wallet|add_txn|none","wallet":"رقم المحفظة 11 رقم","name":"اسم المحفظة","amount":0,"type":"وارد|صادر","fee":0,"other":"رقم الطرف التاني","person":"اسم الطرف التاني","note":"ملاحظة"}
- add_wallet: محفظة جديدة (wallet + name، و amount = رصيد البداية لو اتقال).
- rename_wallet: تغيير اسم محفظة موجودة. set_opening: تغيير رصيد البداية (amount). remove_wallet: شيل محفظة.
- add_txn: تسجيل عملية النهارده: type وارد لو فلوس دخلت المحفظة، صادر لو طلعت/اتحولت منها. amount المبلغ، fee الرسوم.
- لو قال اسم المحفظة بدل رقمها، حط رقمها من القايمة. لو الطلب مش عملية على المحافظ، action = none.
المحافظ الموجودة:
${W.join("\n") || "(مفيش)"}`;
  const r = await env.AI.run(env.AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast", { messages: [{ role: "system", content: sys }, { role: "user", content: q }], max_tokens: 300, temperature: 0 });
  let j; try { j = JSON.parse(String(r.response || "").match(/\{[\s\S]*\}/)[0]); } catch (e) { return null; }
  const act = String(j.action || "none"); if (!/^(add_wallet|rename_wallet|set_opening|remove_wallet|add_txn)$/.test(act)) return null;
  const k11 = x => en(x).replace(/\D/g, "").slice(0, 11), find = w => W.find(x => x.slice(0, 11) === k11(w)) || (j.name ? W.find(x => x.includes(String(j.name).trim())) : null);
  const money = n => Math.round(n).toLocaleString("en-US") + " ج";
  const a = { action: act };
  if (act === "add_wallet") {
    a.wallet = k11(j.wallet); a.name = String(j.name || "").trim().slice(0, 40); a.amount = num(j.amount);
    if (!/^01\d{9}$/.test(a.wallet)) return { text: "رقم المحفظة لازم يبقى 11 رقم ويبدأ بـ 01. قولّي الرقم تاني." };
    if (!a.name) return { text: "المحفظة دي اسمها إيه؟ قولّي: ضيف محفظة 010… باسم …" };
    if (W.some(x => x.slice(0, 11) === a.wallet)) return { text: `المحفظة ${a.wallet} موجودة أصلًا.` };
    return { a, text: `هضيف محفظة ${a.wallet} باسم «${a.name}»${a.amount != null ? ` ورصيد بدايتها ${money(a.amount)}` : ""}. أأكد؟` };
  }
  const w = find(j.wallet); if (!w) return { text: "مش لاقي المحفظة دي. قولّي رقمها أو اسمها زي ما هو في الصفحة." };
  a.wallet = w;
  if (act === "rename_wallet") { a.name = String(j.name || "").trim().slice(0, 40); if (!a.name || w.includes(a.name)) return { text: "قولّي الاسم الجديد للمحفظة." }; return { a, text: `هغيّر اسم المحفظة ${w.slice(0, 11)} لـ «${a.name}». أأكد؟` }; }
  if (act === "set_opening") { a.amount = num(j.amount); if (a.amount == null) return { text: "رصيد البداية كام؟" }; return { a, text: `هخلي رصيد بداية «${w}» ${money(a.amount)}. أأكد؟` }; }
  if (act === "remove_wallet") return { a, text: `هشيل محفظة «${w}» من القايمة (عملياتها القديمة هتفضل). أأكد؟` };
  a.type = /صادر/.test(j.type) ? "صادر" : "وارد"; a.amount = num(j.amount); a.fee = num(j.fee) || 0;
  a.other = /^01\d{9}$/.test(k11(j.other)) ? k11(j.other) : null; a.person = String(j.person || "").trim().slice(0, 40) || null; a.note = String(j.note || "").trim().slice(0, 80) || null;
  if (!a.amount || a.amount <= 0) return { text: "المبلغ كام؟" };
  return { a, text: `هسجّل ${a.type} ${money(a.amount)}${a.fee ? ` ورسوم ${money(a.fee)}` : ""} على «${w}»${a.person ? ` من/لـ ${a.person}` : ""}${a.other ? ` (${a.other})` : ""} النهارده. أأكد؟` };
}

async function handleAsk(req, env) {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  try {
    const pay = await verifyIdToken(env, (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, ""));
    const H = await HR(env), owners = (H.cfg.owners || []).map(x => String(x).toLowerCase());
    if (!pay.email_verified || !owners.includes(String(pay.email || "").toLowerCase())) return jres({ error: "المساعد للمدير العام بس." }, 403);
    const { q, history } = await req.json();
    if (!q || String(q).length > 500) return jres({ error: "السؤال فاضي أو طويل قوي." }, 400);
    let text;
    if (env.AI && ACT_RE.test(q) && VC_RE.test(q)) { const x = await vcAction(env, String(q)); if (x) return jres({ text: x.text, action: x.a || null }); }
    if (env.ANTHROPIC_KEY) text = await askClaude(env, String(q), history);
    else if (env.AI) text = await askCF(env, String(q));
    else return jres({ error: "المساعد لسه متوصلش بمخ: محتاج ANTHROPIC_KEY أو Cloudflare AI." }, 503);
    return jres({ text });
  } catch (e) { return jres({ error: String(e && e.message || e).slice(0, 300) }, /token|signature|key/.test(String(e && e.message)) ? 401 : 500); }
}

/* ---- email (Resend) for the weekly report: owner only, body passed through untouched ---- */
async function handleMail(req, env) {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  try {
    const pay = await verifyIdToken(env, (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, ""));
    const H = await HR(env), owners = (H.cfg.owners || []).map(x => String(x).toLowerCase());
    if (!pay.email_verified || !owners.includes(String(pay.email || "").toLowerCase())) return jres({ error: "للمدير العام بس." }, 403);
    if (!env.RESEND_KEY) return jres({ error: "مفتاح الإيميل (RESEND_KEY) لسه متحطش في Cloudflare" }, 503);
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: "Bearer " + env.RESEND_KEY, "Content-Type": "application/json" }, body: req.body });
    const t = await r.text();
    return new Response(t, { status: r.status, headers: { ...CORS, "Content-Type": "application/json" } });
  } catch (e) { return jres({ error: String(e && e.message || e).slice(0, 300) }, /token|signature|key/.test(String(e && e.message)) ? 401 : 500); }
}
