// Local-database backend for the Virtual Terminal.
//
// Runs the ingest-tap resolution directly against a PostgreSQL database
// built from supabase/migrations (see supabase/local/README.md), so the
// terminal can be used without a cloud project. The SQL follows
// supabase/functions/ingest-tap/index.ts step by step; the wire contract
// (payload in, JSON + status out) is unchanged.
//
// This is a development backend, not the deployed function: it speaks SQL
// as the table owner, so RLS and the Edge gateway are not exercised.

import { createHmac } from "node:crypto";
import pg from "pg";

const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_SECONDS = 30;

function manilaMinutesOfDay() {
  const now = new Date(Date.now() + MANILA_OFFSET_MS);
  return now.getUTCHours() * 60 + now.getUTCMinutes();
}

function timeToMinutes(value) {
  const [hours, minutes] = String(value).split(":").map(Number);
  return hours * 60 + minutes;
}

function normalizeUid(uid) {
  return String(uid ?? "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
}

function isClockSkewValid(timestamp) {
  return Math.abs(Date.now() / 1000 - Number(timestamp)) <= MAX_CLOCK_SKEW_SECONDS;
}

function verifyDeviceSignature(psk, message, signature) {
  // Keep the real function's failure mode: an absent signature throws.
  const expected = createHmac("sha256", psk).update(message).digest("hex");
  return expected === signature.toLowerCase();
}

function poolOptions(connectionString) {
  const url = new URL(connectionString);
  if (!url.hostname) {
    // postgresql:///cats_local → Unix socket, peer authentication.
    return {
      host: process.env.LOCAL_PGHOST || "/run/postgresql",
      database: decodeURIComponent(url.pathname.replace(/^\//, "")),
      user: process.env.LOCAL_PGUSER || process.env.USER,
    };
  }
  return { connectionString };
}

export async function createLocalBackend({ databaseUrl, psk }) {
  const pool = new pg.Pool({
    ...poolOptions(databaseUrl),
    max: 4,
    idleTimeoutMillis: 10_000,
  });

  // Fail fast at startup rather than on the first tap.
  await pool.query("select 1");

  async function logScan(fields) {
    await pool.query(
      `insert into scan_logs
         (room, nfc_uid, mode, result, student_id, course_stubcode, course_type, session_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        fields.room,
        fields.nfcUid,
        fields.mode ?? null,
        fields.result,
        fields.student_id ?? null,
        fields.course_stubcode ?? null,
        fields.course_type ?? null,
        fields.session_id ?? null,
      ]
    );
  }

  async function tap(payload) {
    if (!isClockSkewValid(payload?.timestamp)) {
      return { status: 401, body: { error: "clock skew too large" } };
    }

    const message = `${payload.device_mac}${payload.timestamp}${payload.nfc_uid}`;
    if (!verifyDeviceSignature(psk, message, payload.signature)) {
      return { status: 401, body: { error: "invalid signature" } };
    }

    const nfcUid = normalizeUid(payload.nfc_uid);

    const device = await pool.query(
      "select room from devices where device_id = $1",
      [payload.device_mac]
    );
    const room = device.rows[0]?.room ?? null;
    if (!room) {
      await logScan({ room: "unknown", nfcUid, result: "rejected" });
      return { status: 403, body: { error: "unregistered device" } };
    }

    const modeResult = await pool.query(
      "select mode, course_stubcode, course_type, session_id from room_modes where room = $1",
      [room]
    );
    if (modeResult.rows.length !== 1) {
      await logScan({ room, nfcUid, result: "no_active_mode" });
      return { status: 200, body: { result: "no_active_mode" } };
    }
    const mode = modeResult.rows[0];

    const card = await pool.query(
      "select student_id from student_cards where nfc_uid = $1 and revoked_at is null",
      [nfcUid]
    );
    let studentId = card.rows[0]?.student_id ?? null;

    if (mode.mode === "enroll") {
      let created = false;

      if (!studentId && payload.student_info) {
        const info = payload.student_info;
        try {
          await pool.query(
            `insert into students (student_id, student_firstname, student_lastname)
             values ($1, $2, $3)
             on conflict (student_id) do update
               set student_firstname = excluded.student_firstname,
                   student_lastname = excluded.student_lastname`,
            [info.school_id, info.first_name, info.last_name]
          );
          studentId = info.school_id;
          try {
            await pool.query(
              "insert into student_cards (student_id, nfc_uid) values ($1, $2)",
              [info.school_id, nfcUid]
            );
          } catch {
            // Mirrors the function: a duplicate card is ignored and the
            // enrollment is still reported as created.
          }
          created = true;
        } catch {
          studentId = null;
        }
      }

      if (!studentId) {
        await logScan({ room, nfcUid, result: "unknown_card", mode: mode.mode });
        return { status: 200, body: { result: "unknown_card" } };
      }

      const existingResult = await pool.query(
        `select enrollment_id, dropped_at from enrollments
          where course_stubcode = $1 and course_type = $2 and student_id = $3`,
        [mode.course_stubcode, mode.course_type, studentId]
      );
      const existing = existingResult.rows[0];

      if (existing && existing.dropped_at === null) {
        await logScan({
          room,
          nfcUid,
          result: "duplicate",
          mode: mode.mode,
          student_id: studentId,
          course_stubcode: mode.course_stubcode,
          course_type: mode.course_type,
        });
        return { status: 200, body: { result: "duplicate" } };
      }

      if (existing) {
        await pool.query(
          "update enrollments set dropped_at = null, enrolled_at = $1 where enrollment_id = $2",
          [new Date().toISOString(), existing.enrollment_id]
        );
      } else {
        await pool.query(
          `insert into enrollments (course_stubcode, course_type, student_id)
           values ($1, $2, $3)`,
          [mode.course_stubcode, mode.course_type, studentId]
        );
      }

      await logScan({
        room,
        nfcUid,
        result: "ok",
        mode: mode.mode,
        student_id: studentId,
        course_stubcode: mode.course_stubcode,
        course_type: mode.course_type,
      });
      return { status: 200, body: { result: "ok", enrolled: true, created } };
    }

    // ---------------------------------------------------------- attend
    if (!studentId) {
      await logScan({ room, nfcUid, result: "unknown_card", mode: mode.mode });
      return { status: 200, body: { result: "unknown_card" } };
    }

    const enrollment = await pool.query(
      `select enrollment_id from enrollments
        where course_stubcode = $1 and course_type = $2 and student_id = $3
          and dropped_at is null`,
      [mode.course_stubcode, mode.course_type, studentId]
    );
    if (enrollment.rows.length === 0) {
      await logScan({
        room,
        nfcUid,
        result: "not_enrolled",
        mode: mode.mode,
        student_id: studentId,
        course_stubcode: mode.course_stubcode,
        course_type: mode.course_type,
      });
      return { status: 200, body: { result: "not_enrolled" } };
    }

    const session = await pool.query(
      `select ss.schedule_start, ss.late_after_minutes
         from class_sessions cs
         join stubcode_schedules ss
           on ss.stubcode_schedule_id = cs.stubcode_schedule_id
        where cs.session_id = $1`,
      [mode.session_id]
    );
    const schedule = session.rows[0] ?? null;
    const delayMinutes = schedule
      ? manilaMinutesOfDay() - timeToMinutes(schedule.schedule_start)
      : 0;
    const attendanceStatus =
      schedule && delayMinutes > schedule.late_after_minutes ? "late" : "present";

    const attendance = await pool.query(
      `select attendance_id, status from attendance
        where session_id = $1 and enrollment_id = $2`,
      [mode.session_id, enrollment.rows[0].enrollment_id]
    );
    const row = attendance.rows[0];

    if (row && (row.status === "present" || row.status === "late")) {
      await logScan({
        room,
        nfcUid,
        result: "duplicate",
        mode: mode.mode,
        student_id: studentId,
        course_stubcode: mode.course_stubcode,
        course_type: mode.course_type,
        session_id: mode.session_id,
      });
      return { status: 200, body: { result: "duplicate", attendance_status: row.status } };
    }

    if (row) {
      await pool.query(
        `update attendance
            set status = $1, attendance_timestamp = $2, source = 'system'
          where attendance_id = $3`,
        [attendanceStatus, new Date().toISOString(), row.attendance_id]
      );
    } else {
      await pool.query(
        `insert into attendance
           (session_id, enrollment_id, course_stubcode, course_type,
            status, attendance_timestamp, source)
         values ($1, $2, $3, $4, $5, $6, 'system')`,
        [
          mode.session_id,
          enrollment.rows[0].enrollment_id,
          mode.course_stubcode,
          mode.course_type,
          attendanceStatus,
          new Date().toISOString(),
        ]
      );
    }

    await logScan({
      room,
      nfcUid,
      result: "ok",
      mode: mode.mode,
      student_id: studentId,
      course_stubcode: mode.course_stubcode,
      course_type: mode.course_type,
      session_id: mode.session_id,
    });
    return { status: 200, body: { result: "ok", attendance_status: attendanceStatus } };
  }

  async function ping() {
    const { rows } = await pool.query("select current_database() as db, now() as now");
    return { ok: true, database: rows[0].db, serverTime: rows[0].now };
  }

  return {
    tap,
    ping,
    close: () => pool.end(),
    describe: () => (pool.options.database ? `${pool.options.database} via local socket` : "local database"),
  };
}
