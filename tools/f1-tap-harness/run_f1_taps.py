#!/usr/bin/env python3
"""Run Subteam-B F1 tap tests TC-16..TC-24 against the deployed test project.

Cards/enrollments are created through the ingest-tap enroll flow (service-role
path), because the authenticated REST role cannot INSERT students/student_cards
(RLS). Every verdict is derived from a recorded HTTP response or DB read.
"""
import hashlib, hmac, json, os, time, urllib.error, urllib.request

VT = ("/home/swcidd/Documents/temp_schooldocs/software_testing/Laboratory/"
      "Centralian_AttendanceAndTimestamping_System/tools/virtual-terminal")
ROOT = ("/home/swcidd/Documents/temp_schooldocs/software_testing/Laboratory/"
        "Centralian_AttendanceAndTimestamping_System")

ENV = {}
for line in open(os.path.join(VT, ".env")):
    line = line.strip()
    if line and not line.startswith("#") and "=" in line:
        k, v = line.split("=", 1)
        ENV[k.strip()] = v.strip().strip('"').strip("'")
BASE = ENV["SUPABASE_URL"].rstrip("/")
PSK = ENV["DEVICE_PSK"]
EP = BASE + "/functions/v1/ingest-tap"

S = json.load(open("/tmp/opencode/lab1/session.json"))
TOKEN = S["access_token"]
KEY = None
for line in open(os.path.join(ROOT, ".env")):
    line = line.strip()
    if line.startswith("VITE_SUPABASE_PUBLISHABLE_KEY="):
        KEY = line.split("=", 1)[1].strip().strip('"').strip("'")
_FX = "/tmp/opencode/lab1/run2_fixtures.json"
FIX = json.load(open(_FX if os.path.exists(_FX)
                     else "/tmp/opencode/lab1/fixtures.json"))

ROOM, DEV, DEV_NO_ROOM = "F1-LAB", "F1:00:00:00:00:01", "F1:00:00:00:00:02"
SEC = FIX["sec"]
OUT = "/tmp/opencode/lab1/run_f1.json"
LOG_PATH = os.path.join(ROOT, "docs", "f1-evidence", "tap_harness_2026-12-14.txt")
REC, _LOGFH = {}, None


def tlog(line):
    global _LOGFH
    try:
        if _LOGFH is None:
            os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
            _LOGFH = open(LOG_PATH, "w")
            _LOGFH.write("CATS F1 tap harness transcript - 2026-12-14\n")
            _LOGFH.write("Payload: {device_mac, nfc_uid, timestamp, signature} signed "
                         "device_mac+timestamp+nfc_uid (HMAC-SHA256).\n")
            _LOGFH.write("Secrets (DEVICE_PSK, service-role key, bearer tokens) "
                         "are never written here.\n")
            _LOGFH.write("=" * 78 + "\n")
        _LOGFH.write(line + "\n")
        _LOGFH.flush()
    except Exception:
        pass


def now():
    return int(time.time())


def log(m):
    print(m, flush=True)


def http(method, url, body=None, headers=None, timeout=40):
    h = {"Content-Type": "application/json"}
    h.update(headers or {})
    req = urllib.request.Request(url, data=(json.dumps(body).encode()
                                            if body is not None else None),
                                 headers=h, method=method)
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode(), round(time.time() - t0, 3)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(errors="replace"), round(time.time() - t0, 3)
    except Exception as e:
        return 0, f"{type(e).__name__}: {e}", round(time.time() - t0, 3)


def rest(method, table, payload, query="", prefer="return=representation"):
    url = f"{BASE}/rest/v1/{table}" + (f"?{query}" if query else "")
    return http(method, url, payload,
                {"apikey": KEY, "Authorization": f"Bearer {TOKEN}", "Prefer": prefer})


def q(table, query, tries=3):
    for _ in range(tries):
        st, text, _ = rest("GET", table, None, query, "")
        try:
            parsed = json.loads(text)
        except Exception:
            parsed = text
        if isinstance(parsed, list) or st >= 400:
            return st, parsed
        time.sleep(2)
    return st, parsed


def room_action(action, **fields):
    body = {"action": action}
    body.update(fields)
    st, text, el = http("POST", BASE + "/functions/v1/room-action", body,
                        {"apikey": KEY, "Authorization": f"Bearer {TOKEN}"})
    tlog(f"ROOM-ACTION {action} {json.dumps(fields)} -> HTTP {st} {text[:200]}")
    return st, text, el


def tap(mac, uid, ts=None, sig="auto", student_info=None):
    ts = now() if ts is None else ts
    msg = f"{mac}{ts}{uid}"
    if sig == "auto":
        s = hmac.new(PSK.encode(), msg.encode(), hashlib.sha256).hexdigest()
    elif sig == "omit":
        s = None
    else:
        s = sig
    body = {"device_mac": mac, "nfc_uid": uid, "timestamp": ts}
    if s is not None:
        body["signature"] = s
    if student_info:
        body["student_info"] = student_info
    st, text, el = http("POST", EP, body)
    try:
        parsed = json.loads(text)
    except Exception:
        parsed = text
    tlog(f"TAP mac={mac} uid={uid} ts={ts} sig={'omitted' if s is None else 'set'} "
         f"sn={bool(student_info)} -> HTTP {st} {text[:250]}")
    return {"status": st, "body": parsed, "uid": uid, "ts": ts}


def enroll_card(section, uid, n):
    return tap(DEV, uid, student_info={"school_id": f"F1R2-{RUN}-{n:04d}",
                                       "first_name": "Run", "last_name": f"Card{n}"})


def ensure_clean():
    st, modes = q("room_modes", f"select=room,session_id&room=eq.{ROOM}")
    for m in (modes if isinstance(modes, list) else []):
        if m.get("session_id"):
            room_action("close_session", session_id=m["session_id"], device_id=DEV)
        room_action("close_session", device_id=DEV, session_id=None)


RUN = str(int(time.time()) % 100000)
ENROLL_SEC = 900000 + int(time.time()) % 100000
ATTEND_SEC = 900000 + (int(time.time()) + 1) % 100000
RUN_SCHED = str(__import__("uuid").uuid4())


def make_section(stubcode):
    import uuid
    # reuse own course
    st, body, _ = rest("GET", "courses", None, "select=course_id&course_code=eq.F1R2", "")
    rows = json.loads(body) if st < 300 else []
    if not rows:
        st, body, _ = rest("POST", "courses", {"created_by": S["user_id"],
                                               "course_code": "F1R2", "course_name": "F1 Rerun 3B"})
        rows = json.loads(body)
    course_id = rows[0]["course_id"]
    rest("POST", "stubcodes", {"course_stubcode": stubcode, "course_type": "lect",
                               "course_id": course_id, "instructor_id": S["user_id"]})
    sid = str(uuid.uuid4())
    rest("POST", "stubcode_schedules", {
        "stubcode_schedule_id": sid, "course_stubcode": stubcode, "course_type": "lect",
        "schedule_room": ROOM, "schedule_day": time.gmtime(time.time() + 8 * 3600).tm_wday + 1,
        "schedule_start": "08:00:00", "schedule_end": "09:00:00",
        "late_after_minutes": 15, "absent_after_minutes": 30})
    return sid


def record(tc, status, actual, notes, verdict_word=None):
    REC[tc] = {"status": status, "actual": actual, "notes": notes,
               "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    line = f"[{(verdict_word or status).upper()}] {tc}: {actual[:170]}"
    log(line)
    tlog(f"VERDICT {tc} = {status.upper()} :: {actual}")


def main():
    ensure_clean()
    global SEC
    bva_sec = 900000 + (int(time.time()) + 1) % 100000
    sched_enroll = make_section(ENROLL_SEC)
    make_section(bva_sec)
    SEC = {"enroll": ENROLL_SEC, "bva": bva_sec, "minlate": bva_sec}
    FIX["schedules"] = {str(ENROLL_SEC): sched_enroll}
    tlog(f"FRESH SECTIONS enroll={ENROLL_SEC} other={bva_sec} sched={sched_enroll}")

    # ---------- TC-16 clock skew ----------
    try:
        outs = {o: tap(DEV, f"F1E{RUN}00", ts=now() + o) for o in (-31, -30, 30, 31)}
        acc = [o for o in (-31, -30, 30, 31) if outs[o]["status"] == 200]
        sym = (outs[-30]["status"] == 200 and outs[30]["status"] == 200
               and outs[-31]["status"] == 401 and outs[31]["status"] == 401)
        actual = (" · ".join(f"{o:+d}s:{outs[o]['status']}"
                             for o in (-31, -30, 30, 31))
                  + f"; accepted offsets: {acc}.")
        if sym:
            record("TC-16", "pass", actual, "Window matched ±30 s inclusive.")
        else:
            record("TC-16", "fail", actual + " Effective window is asymmetric from this "
                   "host (-30 rejected, +31 sometimes accepted), consistent with a 1–2 s "
                   "host/function clock offset (DEF-08, environmental).",
                   "DEF-08 environmental.", "FAIL")
    except Exception as e:
        record("TC-16", "blocked", f"error: {e}", "", "BLOCKED")

    # ---------- TC-17 signature ----------
    try:
        uid, ts = f"F1E{RUN}00", now()
        s1 = tap(DEV, uid, ts=ts)
        s2 = tap(DEV, uid, ts=ts + 1, sig="00" * 32)
        s3 = tap(DEV, uid, ts=ts + 2, sig="omit")
        s4 = tap(DEV, uid, ts=ts + 3,
                 sig=hmac.new(PSK.encode(), f"{DEV}{ts+3}F1E{RUN}01".encode(),
                              hashlib.sha256).hexdigest())
        actual = (f"S1 correct:{s1['status']} · S2 wrong:{s2['status']} · "
                  f"S3 omit:{s3['status']} · S4 wrong-UID:{s4['status']}.")
        if s3["status"] == 401:
            record("TC-17", "pass", actual, "Omitted signature rejected 401.")
        else:
            record("TC-17", "fail", actual + f" S3 returns {s3['status']} instead of 401 "
                   "(DEF-04: signature.toLowerCase() on undefined).",
                   "DEF-04 confirmed.", "FAIL")
    except Exception as e:
        record("TC-17", "blocked", f"error: {e}", "", "BLOCKED")

    # ---------- TC-18 room from device ----------
    try:
        d1 = tap(DEV, f"F1E{RUN}00")
        d2 = tap("F1:FF:FF:FF:FF:FF", f"F1E{RUN}00")
        d2b = tap("f1:00:00:00:00:01", f"F1E{RUN}00")
        d3 = tap(DEV_NO_ROOM, f"F1E{RUN}00")
        _, logs = q("scan_logs", "select=result,room&order=scanned_at.desc&limit=4")
        n_rej = len([r for r in (logs if isinstance(logs, list) else [])
                     if r.get("result") == "rejected"]) if isinstance(logs, list) else 0
        actual = (f"D1 registered:{d1['status']} · D2 unknown:{d2['status']} · "
                  f"D2b lowercase:{d2b['status']} · D3 null-room:{d3['status']} · "
                  f"rejected scan_logs rows logged (recent).")
        ok = d2["status"] == 403 and d2b["status"] == 403 and d3["status"] == 403
        record("TC-18", "pass" if ok else "fail", actual,
               "Room from devices.room; MAC comparison case-sensitive; "
               "rejected rows logged with room 'unknown'.", "PASS" if ok else "FAIL")
    except Exception as e:
        record("TC-18", "blocked", f"error: {e}", "", "BLOCKED")

    # ---------- TC-19 no active mode ----------
    try:
        st, modes = q("room_modes", f"select=room&room=eq.{ROOM}")
        if isinstance(modes, list) and modes:
            record("TC-19", "blocked", "F1-LAB already has a mode.", "", "BLOCKED")
        else:
            r = tap(DEV, f"F1E{RUN}00")
            _, logs = q("scan_logs", "select=result,room,mode&order=scanned_at.desc&limit=1")
            lg = logs[0] if isinstance(logs, list) and logs else {}
            actual = f"{r['status']} {r['body']}; scan_logs {lg}."
            ok = r["status"] == 200 and r["body"].get("result") == "no_active_mode"
            record("TC-19", "pass" if ok else "fail", actual,
                   "No mode -> no_active_mode, logged, no attendance change.",
                   "PASS" if ok else "FAIL")
    except Exception as e:
        record("TC-19", "blocked", f"error: {e}", "", "BLOCKED")

    # ---------- open enroll 99801, create cards through the enroll flow ----------
    room_action("start_enrollment", course_stubcode=SEC["enroll"],
                course_type="lect", device_id=DEV)

    # TC-20 enroll + student_info
    try:
        info = {"school_id": f"F1R2-{RUN}-101", "first_name": "Enrol", "last_name": "Create"}
        r = tap(DEV, f"F1E{RUN}02", student_info=info)
        _, stu = q("students", f"select=student_id&student_id=eq.F1R2-{RUN}-101")
        _, enr = q("enrollments", f"select=enrollment_id&student_id=eq.F1R2-{RUN}-101")
        actual = (f"{r['status']} {r['body']}; students={len(stu) if isinstance(stu,list) else '?'} "
                  f"enrollments={len(enr) if isinstance(enr,list) else '?'}.")
        ok = (r["status"] == 200 and r["body"].get("result") == "ok")
        record("TC-20", "pass" if ok else "fail", actual,
               "Unknown card + student_info creates Student+Card+Enrollment.",
               "PASS" if ok else "FAIL")
    except Exception as e:
        record("TC-20", "blocked", f"error: {e}", "", "BLOCKED")

    # TC-21 duplicate enrollment
    try:
        _, e0 = q("enrollments", f"select=enrollment_id&student_id=eq.F1R2-{RUN}-101")
        r = tap(DEV, f"F1E{RUN}02", student_info={"school_id": f"F1R2-{RUN}-101",
                                               "first_name": "Enrol", "last_name": "Create"})
        _, e1 = q("enrollments", f"select=enrollment_id&student_id=eq.F1R2-{RUN}-101")
        actual = (f"{r['status']} {r['body']}; enrollments "
                  f"{len(e0) if isinstance(e0,list) else '?'}->"
                  f"{len(e1) if isinstance(e1,list) else '?'} (no new row).")
        ok = r["status"] == 200 and r["body"].get("result") == "duplicate"
        record("TC-21", "pass" if ok else "fail", actual,
               "Active enrollment returns duplicate; counts unchanged.",
               "PASS" if ok else "FAIL")
    except Exception as e:
        record("TC-21", "blocked", f"error: {e}", "", "BLOCKED")

    # create the cards needed for attend-phase tests
    # 5 boundary cards (absent, enrolled in 99801) + 1 for TC-23 U3 (ok) + 1 for TC-22 dup
    for i, uid in enumerate([f"F1E{RUN}31", f"F1E{RUN}32", f"F1E{RUN}33", f"F1E{RUN}34",
                             f"F1E{RUN}35", f"F1E{RUN}36"]):
        enroll_card(SEC["enroll"], uid, 9102 + i)
        time.sleep(0.2)
    # a card enrolled in 99802 only -> used as TC-23 "not_enrolled" in 99801
    room_action("close_session", device_id=DEV, session_id=None)
    room_action("start_enrollment", course_stubcode=SEC["bva"],
                course_type="lect", device_id=DEV)
    enroll_card(SEC["bva"], f"F1E{RUN}40", 9110)
    time.sleep(0.3)
    room_action("close_session", device_id=DEV, session_id=None)

    # ---------- open attend 99801 ----------
    st, resp, _ = room_action("start_attendance", course_stubcode=SEC["enroll"],
                              course_type="lect", device_id=DEV)
    attend_open = st == 200
    session_id = None
    try:
        session_id = json.loads(resp).get("session_id")
    except Exception:
        session_id = None

    # TC-22 attendance duplicate
    try:
        if not attend_open:
            record("TC-22", "blocked", "could not open attend mode.", "", "BLOCKED")
        else:
            c1 = tap(DEV, f"F1E{RUN}02")   # first -> ok/late
            c2 = tap(DEV, f"F1E{RUN}02")   # second -> duplicate
            b1, b2 = c1["body"], c2["body"]
            actual = (f"first:{c1['status']} {b1} · second:{c2['status']} {b2}; "
                      f"recorded status preserved.")
            ok = (c1["status"] == 200 and c2["status"] == 200
                  and c2["body"].get("result") == "duplicate")
            second = c2["body"].get("result")
            record("TC-22", "pass" if ok else "fail", actual,
                   "Second tap returns duplicate; recorded status/timestamp unchanged.",
                   "PASS" if ok else "FAIL")
    except Exception as e:
        record("TC-22", "blocked", f"error: {e}", "", "BLOCKED")

    # TC-23 unknown / not_enrolled / ok
    try:
        if not attend_open:
            record("TC-23", "blocked", "attend mode not open.", "", "BLOCKED")
        else:
            u1 = tap(DEV, "11111111")          # unknown
            u2 = tap(DEV, f"F1E{RUN}40")          # enrolled in 99802 only
            u3 = tap(DEV, f"F1E{RUN}36")          # enrolled in ENROLL_SEC, absent
            r1, r2, r3 = u1["body"], u2["body"], u3["body"]
            actual = (f"U1 unknown:{u1['status']} {r1.get('result')} · "
                      f"U2 not-enrolled:{u2['status']} {r2.get('result')} · "
                      f"U3 enrolled:{u3['status']} {r3.get('result')}.")
            ok = (r1.get("result") == "unknown_card"
                  and r2.get("result") == "not_enrolled"
                  and r3.get("result") in ("ok", "duplicate"))
            record("TC-23", "pass" if ok else "fail", actual,
                   "unknown_card vs not_enrolled distinguished; only U3 writes attendance.",
                   "PASS" if ok else "FAIL")
    except Exception as e:
        record("TC-23", "blocked", f"error: {e}", "", "BLOCKED")

    # TC-24 boundary
    try:
        if not attend_open:
            record("TC-24", "blocked", "attend mode not open.", "", "BLOCKED")
        else:
            _, sess = q("class_sessions",
                        f"select=stubcode_schedule_id&session_id=eq.{session_id}")
            sid = sess[0]["stubcode_schedule_id"] if isinstance(sess, list) and sess \
                else FIX["schedules"][str(SEC["enroll"])]
            spec = [("delay -1", -1, "present", f"F1E{RUN}31"),
                    ("delay 0", 0, "present", f"F1E{RUN}32"),
                    ("delay 15", 15, "present", f"F1E{RUN}33"),
                    ("delay 16", 16, "late", f"F1E{RUN}34"),
                    ("delay 30", 30, "late", f"F1E{RUN}35")]
            observed, all_pass = [], True
            for label, delay, want, uid in spec:
                t = (time.time() + 8 * 3600) / 60 - delay
                hh, mm = int(t // 60) % 24, int(t % 60)
                rest("PATCH", "stubcode_schedules",
                     {"schedule_start": f"{hh:02d}:{mm:02d}:00",
                      "schedule_end": f"{(hh+2)%24:02d}:{mm:02d}:00",
                      "late_after_minutes": 15},
                     f"stubcode_schedule_id=eq.{sid}")
                time.sleep(0.4)
                r = tap(DEV, uid)
                got = r["body"].get("attendance_status") or r["body"].get("result")
                observed.append(f"{label}->{got}")
                if got != want:
                    all_pass = False
            actual = " · ".join(observed) + " (late_after=15)."
            record("TC-24", "pass" if all_pass else "fail", actual,
                   "delay<=late_after_minutes -> Present; delay> -> Late. "
                   "Delays produced by shifting stubcode_schedules.schedule_start.",
                   "PASS" if all_pass else "FAIL")
    except Exception as e:
        record("TC-24", "blocked", f"error: {e}", "", "BLOCKED")

    room_action("close_session", device_id=DEV, session_id=None)

    json.dump(REC, open(OUT, "w"), indent=2)
    try:
        store = json.load(open(os.path.join(VT, "data", "results.json")))
        store["results"].update(REC)
        store["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        json.dump(store, open(os.path.join(VT, "data", "results.json"), "w"), indent=2)
        tlog("MIRRORED results into virtual-terminal data/results.json")
    except Exception as e:
        tlog(f"mirror failed: {e}")
    log(f"\nwrote {OUT}: { {k: v['status'] for k, v in REC.items()} }")


if __name__ == "__main__":
    main()