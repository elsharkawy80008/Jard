/*
 * مستقبل بصمات ZKTeco (ADMS / PUSH) — شؤون العاملين، مجموعة الشرقاوي
 * الجهاز بيبعت كل بصمة هنا أول ما الموظف يبصم، والكود ده يحطها في Firebase
 * (hr_punches/{اليوم}) وصفحة شؤون العاملين بتحسب الحضور منها لوحدها.
 *
 * محتاج Secret واحد في Cloudflare اسمه FIREBASE_KEY = محتوى ملف مفتاح Firebase (.json) كله.
 * اختياري: ALLOWED_SN = الرقم التسلسلي للجهاز، عشان يقبل البصمات من جهازك بس.
 */
const DB = "(default)";

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "");
    const sn = url.searchParams.get("SN") || "";
    const text = (body, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/plain" } });

    if (path === "" || path === "/") return text("ZK ADMS receiver — OK");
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
const val = v => typeof v === "boolean" ? { booleanValue: v } : typeof v === "number" ? { integerValue: String(Math.round(v)) } : { stringValue: String(v) };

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
