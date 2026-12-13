-- Local fixture set for CATS manual testing.
-- Mirrors the preconditions in the Formative 1 test plan (Subteam 3B):
--   * two registered terminals, one registered terminal with no room
--   * one lecture stubcode with one schedule slot in Room 301
--   * three enrolled students with active cards, one revoked card
-- Row-level data cannot be copied from the hosted project with the publishable
-- key (every anon read returns 401 / 42501), so this file is a fixture, not an
-- import. See README section "Copying the real rows" for the dump commands.

BEGIN;

-- Instructors are 1:1 with auth.users; the handle_new_user() trigger fills
-- the instructors row from raw_user_meta_data, so it must be supplied here.
INSERT INTO auth.users (id, email, raw_user_meta_data)
VALUES ('11111111-1111-1111-1111-111111111111', 'instructor@cats.local',
        '{"first_name":"Test","last_name":"Instructor","school_id":"INST-0001"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO courses (course_id, course_code, course_name, created_by)
VALUES ('22222222-2222-2222-2222-222222222222', 'SE2240', 'Software Engineering 2',
        '11111111-1111-1111-1111-111111111111')
ON CONFLICT (course_code) DO NOTHING;

INSERT INTO stubcodes (course_stubcode, course_id, instructor_id, course_type)
VALUES (101, '22222222-2222-2222-2222-222222222222',
        '11111111-1111-1111-1111-111111111111', 'lect')
ON CONFLICT (course_stubcode, course_type) DO NOTHING;

INSERT INTO stubcode_instructors (course_stubcode, instructor_id, role, course_type)
VALUES (101, '11111111-1111-1111-1111-111111111111', 'co', 'lect')
ON CONFLICT DO NOTHING;

-- schedule_room is what the dashboard's Start button reads, so it must be set.
INSERT INTO stubcode_schedules
    (stubcode_schedule_id, course_stubcode, schedule_room, schedule_day,
     schedule_start, schedule_end, late_after_minutes, absent_after_minutes, course_type)
VALUES ('33333333-3333-3333-3333-333333333333', 101, 'Room 301', 1,
        '08:00', '09:00', 15, 30, 'lect')
ON CONFLICT (course_stubcode, course_type, schedule_day, schedule_start) DO NOTHING;

INSERT INTO devices (device_id, room, status) VALUES
    ('AA:BB:CC:DD:EE:01', 'Room 301', 'ACTIVE'),
    ('AA:BB:CC:DD:EE:02', 'Room 302', 'ACTIVE'),
    ('AA:BB:CC:DD:EE:03', NULL,       'ACTIVE')
ON CONFLICT (device_id) DO NOTHING;

INSERT INTO students (student_id, student_firstname, student_lastname, student_program) VALUES
    ('25-1809-52', 'Sherwin Sid', 'Sanol',    'BSCS'),
    ('25-1809-53', 'Maria',       'Santos',   'BSCS'),
    ('25-1809-54', 'Juan',        'Dela Cruz','BSCS'),
    ('25-1809-55', 'Ana',         'Reyes',    'BSCS')
ON CONFLICT (student_id) DO NOTHING;

INSERT INTO student_cards (student_id, nfc_uid, revoked_at) VALUES
    ('25-1809-52', 'A1B2C3D4', NULL),
    ('25-1809-53', 'B2C3D4E5', NULL),
    ('25-1809-54', 'C3D4E5F6', NULL),
    ('25-1809-55', 'D4E5F6A7', now())      -- revoked: TC-40
ON CONFLICT (nfc_uid) DO NOTHING;

INSERT INTO enrollments (course_stubcode, student_id, course_type) VALUES
    (101, '25-1809-52', 'lect'),
    (101, '25-1809-53', 'lect'),
    (101, '25-1809-54', 'lect')
ON CONFLICT (course_stubcode, course_type, student_id) DO NOTHING;

COMMIT;
