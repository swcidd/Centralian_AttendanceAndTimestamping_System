-- Room-mode controls for the tap test cases (TC-35 … TC-43).
-- Fixture: stubcode 101 / lect, schedule in Room 301.
--
-- The active statements open ATTEND mode. Enrollment and close variants are
-- commented out below — uncomment the one you need. (Running them in the same
-- pass would immediately contradict each other.)
--
-- Constraint: mode = 'enroll' requires session_id IS NULL,
--             mode = 'attend' requires session_id IS NOT NULL.

-- ------------------------------------------------------------- open: attend
INSERT INTO class_sessions (stubcode_schedule_id, course_stubcode, session_date, course_type)
VALUES ('33333333-3333-3333-3333-333333333333', 101, CURRENT_DATE, 'lect')
ON CONFLICT (stubcode_schedule_id, session_date) DO NOTHING;

INSERT INTO room_modes (room, mode, course_stubcode, session_id, course_type)
SELECT 'Room 301', 'attend', 101, cs.session_id, 'lect'
FROM class_sessions cs
WHERE cs.stubcode_schedule_id = '33333333-3333-3333-3333-333333333333'
  AND cs.session_date = CURRENT_DATE
ON CONFLICT (room) DO UPDATE
SET mode = 'attend', course_stubcode = 101, course_type = 'lect',
    session_id = EXCLUDED.session_id, opened_at = now();

-- ------------------------------------------------------- open: enroll (alt)
-- Enrollment is not tied to a session, so session_id must be NULL. No
-- class_sessions row is needed.
--
-- INSERT INTO room_modes (room, mode, course_stubcode, session_id, course_type)
-- VALUES ('Room 301', 'enroll', 101, NULL, 'lect')
-- ON CONFLICT (room) DO UPDATE
-- SET mode = 'enroll', course_stubcode = 101, course_type = 'lect',
--     session_id = NULL, opened_at = now();

-- ---------------------------------------------------------- close (alt)
-- Restores the no_active_mode state used by TC-35.
--
-- DELETE FROM room_modes WHERE room = 'Room 301';

-- --------------------------------------------- shift the slot for BVA (alt)
-- TC-42 / TC-43 compare the tap against schedule_start. Move the slot so the
-- boundary can be hit without waiting for the clock:
--
-- UPDATE stubcode_schedules
--    SET schedule_start = (now() AT TIME ZONE 'Asia/Manila')::time - interval '15 minutes',
--        schedule_end   = (now() AT TIME ZONE 'Asia/Manila')::time + interval '45 minutes'
--  WHERE stubcode_schedule_id = '33333333-3333-3333-3333-333333333333';
