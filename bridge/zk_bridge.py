# -*- coding: utf-8 -*-
"""
برنامج ربط جهاز البصمة ZKTeco بشؤون العاملين — مجموعة الشرقاوي
بيسحب البصمات من الجهاز كل كام دقيقة ويرفعها على Firebase،
وصفحة شؤون العاملين بتحسب الحضور منها لوحدها.
"""
import configparser, datetime as dt, hashlib, json, os, sys, time, traceback

HERE = os.path.dirname(os.path.abspath(sys.argv[0] if getattr(sys, "frozen", False) else __file__))
CFG_FILE = os.path.join(HERE, "config.ini")
KEY_FILE = os.path.join(HERE, "firebase-key.json")
CACHE_FILE = os.path.join(HERE, "sent.json")


def log(msg):
    line = f"[{dt.datetime.now():%Y-%m-%d %H:%M:%S}] {msg}"
    print(line, flush=True)
    try:
        with open(os.path.join(HERE, "bridge.log"), "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def load_cfg():
    c = configparser.ConfigParser()
    c.read(CFG_FILE, encoding="utf-8")
    s = c["device"] if c.has_section("device") else {}
    return {
        "ip": s.get("ip", "192.168.1.201").strip(),
        "port": int(s.get("port", "4370")),
        "password": int(s.get("comm_key", "0") or 0),
        "every": max(1, int(s.get("every_minutes", "5"))),
        "days": max(1, int(s.get("days_back", "40"))),
    }


def load_cache():
    try:
        with open(CACHE_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_cache(c):
    with open(CACHE_FILE, "w", encoding="utf-8") as f:
        json.dump(c, f)


def read_device(cfg):
    from zk import ZK
    zk = ZK(cfg["ip"], port=cfg["port"], timeout=15, password=cfg["password"], force_udp=False, ommit_ping=True)
    conn = zk.connect()
    try:
        users = [{"uid": str(u.user_id), "name": (u.name or "").strip()} for u in conn.get_users()]
        att = conn.get_attendance()
        try:
            model = conn.get_device_name() or ""
        except Exception:
            model = ""
    finally:
        try:
            conn.disconnect()
        except Exception:
            pass
    return users, att, model


def group_punches(att, days_back, today=None):
    """{ 'YYYY-MM-DD': ['uid\\tYYYY-MM-DD HH:MM', ...] } for the last days_back days."""
    today = today or dt.date.today()
    since = today - dt.timedelta(days=days_back)
    out = {}
    for a in att:
        ts = a.timestamp
        if ts.date() < since or ts.date() > today + dt.timedelta(days=1):
            continue
        d = ts.strftime("%Y-%m-%d")
        out.setdefault(d, set()).add(f"{a.user_id}\t{ts:%Y-%m-%d %H:%M}")
    return {d: sorted(v) for d, v in out.items()}


def push(db, groups, users, model, cache):
    now_ms = int(time.time() * 1000)
    sent = 0
    for d, rows in sorted(groups.items()):
        h = hashlib.sha1("\n".join(rows).encode()).hexdigest()
        if cache.get(d) == h:
            continue
        db.collection("hr_punches").document(d).set({"date": d, "rows": rows, "t": now_ms})
        cache[d] = h
        sent += 1
    total = sum(len(r) for r in groups.values())
    db.collection("hr_device").document("status").set({
        "ok": True, "t": now_ms, "err": "", "model": model, "punches": total,
        "days": len(groups), "users": users[:2000], "pc": os.environ.get("COMPUTERNAME", ""),
    })
    return sent, total


def report_error(db, err):
    try:
        db.collection("hr_device").document("status").set(
            {"ok": False, "t": int(time.time() * 1000), "err": str(err)[:300]}, merge=True)
    except Exception:
        pass


def main():
    if not os.path.exists(KEY_FILE):
        log("ملف المفتاح firebase-key.json مش موجود جنب البرنامج. شوف ملف اقرأني.")
        input("اضغط Enter للخروج…")
        return
    import firebase_admin
    from firebase_admin import credentials, firestore
    firebase_admin.initialize_app(credentials.Certificate(KEY_FILE))
    db = firestore.client()
    once = "--once" in sys.argv
    while True:
        cfg = load_cfg()
        try:
            users, att, model = read_device(cfg)
            groups = group_punches(att, cfg["days"])
            cache = load_cache()
            sent, total = push(db, groups, users, model, cache)
            save_cache(cache)
            log(f"تمام: {total} بصمة في آخر {cfg['days']} يوم، اترفع {sent} يوم جديد/متغيّر. الموظفين على الجهاز: {len(users)}")
        except Exception as e:
            log(f"مشكلة: {e}")
            traceback.print_exc()
            report_error(db, f"مش قادر أوصل للجهاز {cfg['ip']}:{cfg['port']} — {e}")
        if once:
            break
        time.sleep(cfg["every"] * 60)


if __name__ == "__main__":
    main()
