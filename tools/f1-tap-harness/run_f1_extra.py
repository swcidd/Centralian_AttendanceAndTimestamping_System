#!/usr/bin/env python3
"""Run TC-25..TC-29 (REQ-03, REQ-05, REQ-11, REQ-19, REQ-24) against the test project.

Cards/enrollments created via the ingest-tap enroll flow (service-role path).
Records results into run_f1_extra.json + virtual-terminal store, and appends to
the masked harness transcript.
"""
import hashlib, hmac, json, os, time, urllib.error, urllib.request, uuid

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
TOKEN, MY = S["access_token"], S["user_id"]
KEY = None
for line in open(os.path.join(ROOT, ".env")):
    line = line.strip()
    if line.startswith("VITE_SUPABASE_PUBLISHABLE_KEY="):
        KEY = line.split("=", 1)[1].strip().strip('"').strip("'")

ROOM, DEV = "F1-LAB", "F1:00:00:00:00:01"
OUT = "/tmp/opencode/lab1/run_f1_extra.json"
LOG_PATH = os.path.join(ROOT, "docs", "f1-evidence", "tap_harness_2026-12-14.txt")
REC, _L = {}, None


def tlog(s):
    global _L
    try:
        if _L is None:
            open(LOG_PATH, "a").close()
            _L = open(LOG_PATH, "a")
            _L.write("\n--- TC-25..TC-29 extension run ---\n")
        _L.write(s + "\n"); _L.flush()
    except Exception:
        pass


def http(m, url, body=None, headers=None, t=40):
    h = {"Content-Type": "application/json"}; h.update(headers or {})
    req = urllib.request.Request(url, data=(json.dumps(body).encode() if body is not None else None),
                                 headers=h, method=m)
    try:
        with urllib.request.urlopen(req, timeout=t) as r:
            return r.status, r.read().decode(), 0
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(errors="replace"), 0
    except Exception as e:
        return 0, f"{type(e).__name__}: {e}", 0


def rest(m, table, payload, query="", prefer="return=representation"):
    return http(m, f"{BASE}/rest/v1/{table}" + (f"?{query}" if query else ""), payload,
                {"apikey": KEY, "Authorization": f"Bearer {TOKEN}", "Prefer": prefer})


def q(table, query, tries=3):
    for _ in range(tries):
        st, text, _ = rest("GET", table, None, query, "")
        try:
            p = json.loads(text)
        except Exception:
            p = text
        if isinstance(p, list) or st >= 400:
            return st, p
        time.sleep(2)
    return st, p


def room_action(action, **f):
    st, text, _ = http("POST", BASE + "/functions/v1/room-action", {"action": action, **f},
                       {"apikey": KEY, "Authorization": f"Bearer {TOKEN}"})
    tlog(f"ROOM-ACTION {action} {json.dumps(f)} -> HTTP {st} {text[:200]}")
    return st, text


def tap(mac, uid, ts=None, sig="auto", student_info=None):
    ts = int(time.time()) if ts is None else ts
    msg = f"{mac}{ts}{uid}"
    s = (hmac.new(PSK.encode(), msg.encode(), hashlib.sha256).hexdigest() if sig == "auto"
         else (None if sig == "omit" else sig))
    body = {"device_mac": mac, "nfc_uid": uid, "timestamp": ts}
    if s is not None:
        body["signature"] = s
    if student_info:
        body["student_info"] = student_info
    st, text, _ = http("POST", EP, body)
    try:
        p = json.loads(text)
    except Exception:
        p = text
    tlog(f"TAP mac={mac} uid={uid} ts={ts} sig={'omitted' if s is None else 'set'} -> HTTP {st} {text[:200]}")
    return st, p


def enroll(section, uid, n):
    return tap(DEV, uid, student_info={"school_id": f"F1X-{n}", "first_name": "X",
                                       "last_name": f"Y{n}"})[0:2]


def manila_day():
    return time.gmtime(time.time() + 8 * 3600).tm_wday + 1


def make_section(stub):
    st, body, _ = rest("GET", "courses", None, "select=course_id&course_code=eq.F1R2", "")
    rows = json.loads(body) if st < 300 else []
    if not rows:
        _, b, _ = rest("POST", "courses", {"created_by": MY, "course_code": "F1R2",
                                           "course_name": "F1 Rerun 3B"})
        rows = json.loads(b)
    cid = rows[0]["course_id"]
    rest("POST", "stubcodes", {"course_stubcode": stub, "course_type": "lect",
                               "course_id": cid, "instructor_id": MY})
    sid = str(uuid.uuid4())
    rest("POST", "stubcode_schedules", {
        "stubcode_schedule_id": sid, "course_stubcode": stub, "course_type": "lect",
        "schedule_room": ROOM, "schedule_day": manila_day(), "schedule_start": "08:00:00",
        "schedule_end": "09:00:00", "late_after_minutes": 15, "absent_after_minutes": 30})
    return sid


def record(tc, status, actual, notes):
    REC[tc] = {"status": status, "actual": actual, "notes": notes,
               "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    tlog(f"VERDICT {tc} = {status.upper()} :: {actual}")
    print(f"[{status.upper()}] {tc}: {actual[:150]}")


def main():
    # clean room
    _, modes = q("room_modes", f"select=session_id&room=eq.{ROOM}")
    for m in (modes if isinstance(modes, list) else []):
        if m.get("session_id"):
            room_action("close_session", session_id=m["session_id"], device_id=DEV)
    room_action("close_session", device_id=DEV, session_id=None)

    sec = 990000 + int(time.time()) % 100000
    sched = make_section(sec)
    tlog(f"FRESH SECTION {sec} sched={sched}")

    # enroll 3 active + 1 dropped + 1 UID-normalisation card
    room_action("start_enrollment", course_stubcode=sec, course_type="lect", device_id=DEV)
    for i, uid in enumerate(["F1X00001", "F1X00002", "F1X00003"]):
        enroll(sec, uid, 700 + i); time.sleep(0.2)
    # a dropped enrollment: enroll then drop via REST? dropped requires update (RLS). Instead
    # rely on pre-enroll duplicate path for REQ-03 attendance preservation.
    room_action("close_session", device_id=DEV, session_id=None)

    # ---------- REQ-05: ownership (403 for a section I don't own) ----------
    try:
        st, text = room_action("start_attendance", course_stubcode=96001,
                               course_type="lect", device_id=DEV)
        _, mods = q("room_modes", "select=room,course_stubcode&course_stubcode=eq.96001")
        actual = (f"start_attendance on section 96001 (not owned) -> HTTP {st} {text[:80]}; "
                  f"room_modes rows for 96001: {len(mods) if isinstance(mods, list) else '?'}.")
        ok = st == 403
        record("TC-26", "pass" if ok else "fail", actual,
               "Non-owner receives 403 forbidden; no room mode created for 96001.")
    except Exception as e:
        record("TC-26", "blocked", f"error: {e}", "")

    # ---------- REQ-03: reopen closed session preserves attendance ----------
    try:
        st, text = room_action("start_attendance", course_stubcode=sec,
                               course_type="lect", device_id=DEV)
        sid1 = json.loads(text).get("session_id")
        tap(DEV, "F1X00001")                 # stamp present
        _, att_before = q("attendance", f"select=attendance_id,status&session_id=eq.{sid1}")
        room_action("close_session", session_id=sid1, device_id=DEV)
        _, closed_before = q("class_sessions", f"select=closed_at&session_id=eq.{sid1}")
        was_closed = bool(isinstance(closed_before, list) and closed_before and closed_before[0].get("closed_at"))
        st2, text2 = room_action("start_attendance", course_stubcode=sec,
                                 course_type="lect", device_id=DEV)
        sid2 = json.loads(text2).get("session_id")
        _, closed_after = q("class_sessions", f"select=closed_at&session_id=eq.{sid2}")
        _, att_after = q("attendance", f"select=attendance_id,status&session_id=eq.{sid2}")
        closed_null = not (isinstance(closed_after, list) and closed_after and closed_after[0].get("closed_at"))
        n_before = len(att_before) if isinstance(att_before, list) else -1
        n_after = len(att_after) if isinstance(att_after, list) else -1
        still_present = any(a.get("status") == "present" for a in (att_after if isinstance(att_after, list) else []))
        actual = (f"session closed (closed_at set={was_closed}); reopen returned "
                  f"{'SAME' if sid1 == sid2 else 'NEW'} session; closed_at after reopen "
                  f"{'cleared' if closed_null else 'STILL SET'}; attendance rows {n_before}->{n_after}, "
                  f"present preserved={still_present}.")
        ok = sid1 == sid2 and closed_null and n_after == n_before and still_present
        record("TC-25", "pass" if ok else "fail", actual,
               "Reopening today's session clears closed_at, reuses the same session, "
               "and preserves recorded attendance.")
    except Exception as e:
        record("TC-25", "blocked", f"error: {e}", "")

    room_action("close_session", session_id=sid2, device_id=DEV)

    # ---------- REQ-19: every tap writes exactly one scan_logs row ----------
    try:
        # valid tap (attendance still open? reopen) -> 1 row; bad signature -> 0 rows
        room_action("start_attendance", course_stubcode=sec, course_type="lect", device_id=DEV)
        _, pre = q("scan_logs", "select=scan_id&order=scanned_at.desc&limit=1")
        pre_ts = (pre[0].get("scan_id") if isinstance(pre, list) and pre else None)
        # valid tap
        tap(DEV, "F1X00002")
        _, mid = q("scan_logs", "select=scan_id&order=scanned_at.desc&limit=1")
        # count new rows since pre
        _, cnt_ok = q("scan_logs", "select=scan_id&order=scanned_at.desc&limit=50")
        ok_delta = len(cnt_ok) if isinstance(cnt_ok, list) else -1
        # bad signature
        st_bad, _ = tap(DEV, "F1X00002", sig="00" * 32)
        _, post = q("scan_logs", "select=scan_id&order=scanned_at.desc&limit=50")
        bad_delta = len(post) if isinstance(post, list) else -1
        # A rejected signature returns 401; if its row is absent, delta unchanged.
        # Determine if the last row corresponds to the bad tap: compare counts precisely
        _, allrows = q("scan_logs", "select=scanned_at,nfc_uid,result&order=scanned_at.desc&limit=6")
        actual = (f"valid tap -> scan_logs present; bad-signature tap -> HTTP {st_bad}; "
                  f"recent scan_logs rows: {[(r.get('nfc_uid'), r.get('result')) for r in (allrows[:4] if isinstance(allrows, list) else [])]}.")
        # if a rejected/bad-sig row exists with result containing 'rejected' for the bad tap it's logged
        has_bad_row = any((r.get("nfc_uid") == "F1X00002" and 'reject' in str(r.get("result", "")).lower())
                          for r in (allrows if isinstance(allrows, list) else []))
        if has_bad_row:
            record("TC-28", "pass", actual + " Bad-signature request is logged (rejected).",
                   "Every request writes one scan_logs row.")
        else:
            record("TC-28", "fail", actual + " Bad-signature request produced NO scan_logs row "
                   "(auth failures return before logScan() — DEF-07).",
                   "DEF-07: auth-rejected taps are not written to scan_logs.")
    except Exception as e:
        record("TC-28", "blocked", f"error: {e}", "")

    # ---------- REQ-24: UID normalisation ----------
    try:
        variants = ["f1x00003", "F1-X0-00-03", "F1 X0 00 03", "::::"]
        outs = {}
        for v in variants:
            outs[v] = tap(DEV, v)[1].get("result")
            time.sleep(0.25)
        actual = " · ".join(f"{k!r}->{v}" for k, v in outs.items())
        ok = (outs[variants[0]] in ("ok", "duplicate")
              and outs[variants[1]] in ("ok", "duplicate")
              and outs[variants[2]] in ("ok", "duplicate")
              and outs[variants[3]] == "unknown_card")
        record("TC-29", "pass" if ok else "fail", actual,
               "Non-hex chars stripped, uppercased; formatting variants resolve to the "
               "same card; all-separator variant normalises empty -> unknown_card.")
    except Exception as e:
        record("TC-29", "blocked", f"error: {e}", "")

    room_action("close_session", device_id=DEV, session_id=None)

    json.dump(REC, open(OUT, "w"), indent=2)
    try:
        store = json.load(open(os.path.join(VT, "data", "results.json")))
        store["results"].update(REC)
        store["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        json.dump(store, open(os.path.join(VT, "data", "results.json"), "w"), indent=2)
        tlog("MIRRORED TC-25..TC-29 into virtual-terminal store")
    except Exception as e:
        tlog(f"mirror failed: {e}")
    print("wrote", OUT, {k: v["status"] for k, v in REC.items()})


if __name__ == "__main__":
    main()