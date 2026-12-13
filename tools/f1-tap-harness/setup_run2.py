#!/usr/bin/env python3
"""Provision a fresh F1 rerun sandbox owned by the current account."""
import json, os, time, urllib.request, urllib.error, uuid

ROOT = ("/home/swcidd/Documents/temp_schooldocs/software_testing/Laboratory/"
        "Centralian_AttendanceAndTimestamping_System")
VT = ("/home/swcidd/Documents/temp_schooldocs/software_testing/Laboratory/"
      "Centralian_AttendanceAndTimestamping_System/tools/virtual-terminal")
ENV = {}
for line in open(os.path.join(VT, ".env")):
    line = line.strip()
    if line and not line.startswith("#") and "=" in line:
        k, v = line.split("=", 1)
        ENV[k.strip()] = v.strip().strip('"').strip("'")
BASE = ENV["SUPABASE_URL"].rstrip("/")
KEY = None
for line in open(os.path.join(ROOT, ".env")):
    line = line.strip()
    if line.startswith("VITE_SUPABASE_PUBLISHABLE_KEY="):
        KEY = line.split("=", 1)[1].strip().strip('"').strip("'")
S = json.load(open("/tmp/opencode/lab1/session.json"))
TOKEN, MY = S["access_token"], S["user_id"]
OUT = "/tmp/opencode/lab1/run2_fixtures.json"


def rest(method, table, payload, query="", prefer="return=representation"):
    url = f"{BASE}/rest/v1/{table}" + (f"?{query}" if query else "")
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode() if payload is not None else None,
        headers={"apikey": KEY, "Authorization": f"Bearer {TOKEN}",
                 "Content-Type": "application/json", "Prefer": prefer},
        method=method)
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]


def manila_day():
    return time.gmtime(time.time() + 8 * 3600).tm_wday + 1  # 1=Mon..7=Sun


def main():
    # 1) course (reuse own course if present)
    st, body = rest("GET", "courses", None, "select=course_id&course_code=eq.F1R2")
    existing = json.loads(body) if st < 300 else []
    if existing:
        course_id = existing[0]["course_id"]
        st = 200
    else:
        st, body = rest("POST", "courses", {"created_by": MY, "course_code": "F1R2",
                                            "course_name": "F1 Rerun 3B"})
        course_id = json.loads(body)[0]["course_id"] if st < 300 else None
    print("course:", st, course_id)
    if not course_id:
        print("COURSE FAILED:", body)
        return

    # 2) sections + today's schedules
    day = manila_day()
    sections = [99801, 99802, 99803]
    sched = {}
    for sec in sections:
        st, _ = rest("POST", "stubcodes", {"course_stubcode": sec, "course_type": "lect",
                                           "course_id": course_id, "instructor_id": MY},
                     "on_conflict=course_stubcode,course_type", "resolution=merge-duplicates")
        if st >= 300:
            # already present from a prior run; find it
            st2, b2 = rest("GET", "stubcodes", None,
                           f"select=*&course_stubcode=eq.{sec}&course_type=eq.lect")
            if st2 < 300 and json.loads(b2):
                pass
        sid = str(uuid.uuid4())
        sched[sec] = sid
        rest("POST", "stubcode_schedules", {
            "stubcode_schedule_id": sid, "course_stubcode": sec, "course_type": "lect",
            "schedule_room": "F1-LAB", "schedule_day": day,
            "schedule_start": "08:00:00", "schedule_end": "09:00:00",
            "late_after_minutes": 15, "absent_after_minutes": 30})
    print("sections:", sections, "day:", day)

    # 3) students + cards + enrollments
    people = [("F1R2-001", "Enrol", "Alpha", "F1R20001"),
              ("F1R2-002", "Enrol", "Bravo", "F1R20002"),
              ("F1R2-003", "Enrol", "Charlie", "F1R20003")]
    for sid_, fn, ln, uid in people:
        rest("POST", "students", {"student_id": sid_, "student_firstname": fn,
                                  "student_lastname": ln},
             "on_conflict=student_id", "resolution=merge-duplicates")
        rest("POST", "student_cards", {"student_id": sid_, "nfc_uid": uid})
        rest("POST", "enrollments", {"course_stubcode": 99801, "course_type": "lect",
                                     "student_id": sid_},
             "on_conflict=enrollment_id", "resolution=merge-duplicates")
    # not-enrolled / dropped references
    rest("POST", "students", {"student_id": "F1R2-010", "student_firstname": "NotEnr",
                              "student_lastname": "Case"},
         "on_conflict=student_id", "resolution=merge-duplicates")
    rest("POST", "student_cards", {"student_id": "F1R2-010", "nfc_uid": "F1R20010"})

    json.dump({"course_id": course_id,
               "schedules": {str(k): v for k, v in sched.items()},
               "dev": {"room": "F1:00:00:00:00:01", "null": "F1:00:00:00:00:02"},
               "room": "F1-LAB", "sec": {"enroll": 99801, "bva": 99802, "minlate": 99803},
               "cards": {"enrolled": ["F1R20001", "F1R20002", "F1R20003"],
                         "not_enrolled": "F1R20010"}},
              open(OUT, "w"), indent=2)
    print("wrote", OUT)


if __name__ == "__main__":
    main()