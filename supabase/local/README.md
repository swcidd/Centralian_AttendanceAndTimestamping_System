# Local PostgreSQL mirror

Rebuilds the CATS schema on a plain PostgreSQL server (no Docker, no cloud) by
applying `supabase/migrations/0001..0018` in order behind a small Supabase
compatibility shim.

## Why a shim is needed

The migrations assume objects the Supabase platform creates for you:

| Assumed object | Provided by |
|---|---|
| `anon`, `authenticated`, `service_role` roles | `bootstrap_supabase_compat.sql` |
| `auth.users`, `auth.uid()`, `auth.role()`, `auth.jwt()` | `bootstrap_supabase_compat.sql` |
| `supabase_realtime` publication | `bootstrap_supabase_compat.sql` |
| `pg_cron` | **not available** — its statements are skipped |
| `handle_new_user()` trigger on `auth.users` | migration `0001` |

`pg_cron` only schedules `public.finalize_absences()`. Without it, run that
function yourself when a session's absence window closes.

## Rebuild from scratch

```bash
createdb cats_local
psql -d cats_local -f supabase/local/bootstrap_supabase_compat.sql
./supabase/local/apply_migrations_local.sh cats_local
psql -d cats_local -f supabase/local/seed_local_fixtures.sql
```

Result: 13 tables — `attendance`, `class_sessions`, `courses`, `devices`,
`enrollments`, `instructors`, `room_modes`, `scan_logs`, `stubcode_instructors`,
`stubcode_schedules`, `stubcodes`, `student_cards`, `students`.

## Fixtures

`seed_local_fixtures.sql` creates the preconditions the Formative 1 test plan
assumes:

| Table | Rows |
|---|---|
| `devices` | `AA:BB:CC:DD:EE:01` → Room 301, `AA:BB:CC:DD:EE:02` → Room 302, `AA:BB:CC:DD:EE:03` → NULL |
| `students` | `25-1809-52` … `25-1809-55` |
| `student_cards` | `A1B2C3D4`, `B2C3D4E5`, `C3D4E5F6` active, `D4E5F6A7` revoked |
| `enrollments` | three students in stubcode 101 (`lect`) |
| `stubcode_schedules` | 101 / `lect` / Room 301 / 08:00–09:00 / late 15 / absent 30 |

These are **fixtures, not a copy of the hosted rows**: the publishable key
cannot read them (every anon read returns `401` / `42501 permission denied`).

## Copying the real rows instead

The service key is server-side only, so this needs the database password
(Supabase dashboard → Project Settings → Database):

```bash
supabase link --project-ref tbmkhwfzstkakbuurinw      # prompts for the DB password
supabase db dump --data-only -s public -f /tmp/remote_rows.sql
psql -d cats_local -f /tmp/remote_rows.sql
```

## What this does *not* give you

A bare PostgreSQL database speaks SQL, not the Supabase stack. The dashboard
(supabase-js → PostgREST/GoTrue) and `ingest-tap` both need a local Supabase
stack, which requires Docker:

```bash
supabase start        # needs Docker; then: supabase db reset, supabase functions serve
```

Without Docker the local database is a SQL-side mirror: useful for verifying
and seeding state, not for serving the app.
