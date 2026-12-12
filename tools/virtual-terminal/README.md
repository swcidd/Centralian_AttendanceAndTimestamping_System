# CATS Virtual Terminal

A hardware-free stand-in for the ESP32 + PN532 reader. It runs the full card
flow — encode a virtual card, scan it for enrollment or attendance, and record
each Formative 1 manual test case — from a laptop.

## Purpose

The real terminal is two things: a card reader and an HMAC signer. Nothing in
the request proves a physical card was present — `ingest-tap` verifies the HMAC,
looks up `device_mac` in `devices`, and then applies exactly the same
mode/enrollment rules as a real tap. This tool reproduces that request, so the
scanning flow can be exercised without an ESP32, a PN532 or a MIFARE card.

Use it to:

- **Test the tap path end to end** — enrollment, attendance, duplicates,
  unknown cards, not-enrolled cards, no-active-mode.
- **Demo the system** — open Registration Mode in the dashboard, encode a
  virtual card, tap it, and watch the roster update live.
- **Work on the frontend or backend** away from the hardware bench.
- **Verify the firmware contract** — same body, same signature, same endpoint,
  so a regression in the signing scheme shows up here first.
- **Provision cards from the dashboard** — it implements the encoder-bridge
  endpoints (`GET /health`, `POST /encode`), so the Encode Card page works
  against it with no reader attached.
- **Record the Formative 1 manual run** — the 44 report cases are built in, each
  with pass/fail/blocked, actual result, notes and a JSON/CSV export.

What it does **not** do: open sessions or switch room modes. Those are the
instructor's Start/Stop controls, and the backend still enforces them.

## How it fits

```
Dashboard Encode Card page ──▶ POST /encode   ──▶ virtual card UID-0002
                                      │
View 2 (scan) ──▶ sign MAC+ts+UID ────┴──────▶ ingest-tap ──▶ Postgres
                                                                   │
                                                                   ▼
                                                    dashboard roster (realtime)
```

## Requirements

- Node.js 20 or newer. No `npm install`, no dependencies — it uses only the
  standard library.
- A reachable Supabase project for live mode. Mock mode needs nothing.

## Quick start

```bash
cd tools/virtual-terminal
node server.mjs
```

Open <http://127.0.0.1:8787>.

With no `.env` the terminal starts in **mock mode**: responses are simulated
locally, so all three views work offline. To hit the real backend, see
[Live mode](#live-mode).

## How to use

### View 1 — Detail encoding

This is the software equivalent of writing JSON to a MIFARE card.

1. Type the three fields printed on the student card: **School ID**, **First
   name**, **Last name**.
2. The panel shows the **next virtual ID** — `UID-0000` for the first card,
   then `UID-0001`, `UID-0002`, … The counter is stored server-side, so a
   restart continues where you left off.
3. The hint under the form shows the payload size against the 336-byte MIFARE
   budget. Over-budget or empty fields are rejected with a message.
4. Press **Encode virtual card**. The card appears in the wallet on the right
   and the next ID advances.
5. Press **Scan it** on the success banner to jump to View 2 with that card
   already selected — or switch tabs and pick any card.

Each wallet row shows the virtual ID, student name, school ID and encode time.
The wallet is the only place these cards exist; nothing is written to the
database until a card is tapped.

### View 2 — Detail scanning

This is the reader.

1. **Choose a virtual ID** from the list. The reader panel shows the card as
   *presented*, with its ID and the normalised form the backend will store
   (`UID-0000` → `D0000`).
2. Choose what the room is doing:
   - **Encode to student masterlist** — sends `student_info` (school ID, first
     name, last name) along with the UID. Requires **Registration Mode** in the
     dashboard. The first tap creates Student + Card + Enrollment.
   - **Check attendance** — sends the UID only. Requires **Scanning Mode**. The
     backend resolves the enrollment and stamps Present or Late.
3. Read the result panel. It shows the outcome, the time and round-trip
   duration, a plain-language explanation, and the raw JSON under **Request
   result**.
4. Repeat the tap to see duplicate handling; every scan is listed in the
   **Scan log** for the session.

The reader always signs the request server-side with `DEVICE_PSK` — the key
never reaches the browser.

#### Testing edge cases

Open **Test an unregistered UID** under the card list:

- Type any UID (e.g. `DEADBEEF`) and choose **Check attendance** →
  `not_enrolled`.
- Choose **Encode to masterlist** → `unknown_card` (there is no student payload
  behind an unregistered UID).
- Tap an enrolled card twice → `duplicate`.
- Tap while the room has no active mode → `no_active_mode` (live mode only;
  mock mode assumes the room is open).

The custom UID field sends the string you type (trimmed), signed the same way,
so it is also useful for checking UID normalisation (lowercase, punctuation).

### What the results mean

| Result | Meaning |
|---|---|
| `ok` + `enrolled: true` | Student + card + enrollment created (or re-attached) for the room's course. |
| `ok` + `attendance_status: "present"` | Attendance stamped Present. |
| `ok` + `attendance_status: "late"` | Attendance stamped Late — the tap is past the slot's `late_after_minutes`. |
| `duplicate` | Card already enrolled, or already marked for this session. The second tap is ignored. |
| `unknown_card` | The UID has no student behind it. Encode it first. |
| `not_enrolled` | The student exists but has no active enrollment in the room's course. |
| `no_active_mode` | Nobody started Registration or Scanning for that room. |
| `HTTP 4xx/5xx` | The terminal could not complete the tap; the raw body is shown. |
| `HTTP 526` | The Supabase project is paused (or Cloudflare cannot reach the origin). Unpause it or use mock mode. |

### View 3 — Test cases

The Formative 1 manual suite for both CATS subteams.

- **CATS Team A (Subteam 3A)** — 24 cases across Login & roles, Courses, Students & enrollment, Attendance history.
- **CATS Team B (Subteam 3B)** — 44 cases across Sessions & room modes, Live attendance, Tap function.

1. Open **Test cases**. Use the **Team** filter to switch between 3A, 3B, or All teams.
2. Filter further by module or by result, then run the case.
3. Record what you saw:
   - **Pass / Fail / Blocked** sets the result immediately; **Clear** returns
     the case to Pending.
   - **Add actual result** stores the observed outcome and any notes
     (screenshot name, bug id).
4. **Prefill tap · enroll/attend** jumps to the reader with the case's UID and
   action staged, and pins a banner to the result panel. After the tap, press
   **Pass / Fail / Blocked** in the banner to store the observed outcome against
   that case.

Results live in `data/results.json` on the server, not in the browser, so they
survive a restart and a wallet reset. **Export JSON** or **Export CSV**
downloads the whole suite for the report appendix; the CSV opens in Excel.

Nothing is pre-filled. A case stays **Pending** until someone records it, and
the actual result is free text — the tool never invents one.

### Test-case data and API

`public/testcases.json` is generated from the report content and safe to edit by
hand; the server only uses the `id`s for validation. The result endpoints are:

| Endpoint | Purpose |
|---|---|
| `GET /api/results` | `{ summary, results, updatedAt }` |
| `POST /api/results` | `{ id, status, actual, notes }`; status is `pass`, `fail`, `blocked` or `pending` |
| `POST /api/results/reset` | clear every recorded result |

The server rejects an `id` that is not in `public/testcases.json` and a status
outside that list. `POST /api/reset` clears the wallet only — it never touches
recorded results.

### Viewing virtual IDs on the backend

The edge function strips everything that is not a hex character and uppercases
the rest, so `UID-0000` is stored as `D0000`. The terminal signs the
*unmodified* string (`UID-0000`) because that is what the signature covers, and
the backend normalises only after verification. Both forms are shown in the UI
so there is no confusion when querying:

```sql
select nfc_uid, student_id from student_cards order by nfc_uid;
-- D0000, D0001, D0002, …
```

## Mock mode vs live mode

| | Mock | Live |
|---|---|---|
| Trigger | No `SUPABASE_URL`/`DEVICE_PSK`, or `MOCK=1` | Both set |
| Network | None | `POST /functions/v1/ingest-tap` |
| Results | Simulated locally: `ok`, `duplicate`, `not_enrolled`, `unknown_card` | Whatever the backend returns |
| Roster update | No (nothing is written) | Yes, via realtime |
| Good for | UI work, demos, classroom walkthroughs | Real flow verification |

The badge in the top bar shows which mode is active; the gear icon opens
settings with the device MAC, a connection test, and **Reset terminal**.

## Live mode

```bash
cp .env.example .env
# fill SUPABASE_URL and DEVICE_PSK, then:
node server.mjs
```

`DEVICE_PSK` must match the secret the `ingest-tap` function was deployed with.
The device MAC must exist in `devices.device_id`; the room is derived from that
row, so the laptop does not have to be in the room.

```sql
insert into devices (device_id, room) values
  ('AA:BB:CC:DD:EE:01', 'Room 301'),
  ('AA:BB:CC:DD:EE:02', 'Room 302');
```

Change the MAC under the gear icon to scan as a terminal in another room. The
`room` value links the terminal to the course timetable (`coursesApi` matches
courses to devices by room), so it must match the room names used in the
dashboard.

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `SUPABASE_URL` | — | Project base URL, no trailing slash. Enables live mode. |
| `DEVICE_PSK` | — | HMAC secret shared with the firmware and `ingest-tap`. Enables live mode. |
| `DEFAULT_DEVICE_MAC` | `AA:BB:CC:DD:EE:01` | Starting MAC; the gear icon overrides it per browser. |
| `MOCK` | — | `1` forces mock mode even when credentials exist. |
| `PORT` | `8787` | HTTP port. |
| `HOST` | `127.0.0.1` | Bind address. Keep it loopback. |

## Using it as the dashboard's encoder bridge

The dashboard's **Encode Card** page talks to a reader at
`VITE_ENCODER_URL` (default `http://localhost:8787`) over two endpoints:

- `GET /health` → `{ "ok": true, "nfcpy": true, "reader": true, "virtual": true }`
- `POST /encode` → assigns the next virtual UID and returns
  `{ ok, uid, school_id, first_name, last_name, bytes_json, … }`

Both are implemented here, so:

1. Start the terminal: `node server.mjs`.
2. Open the dashboard's **Encode Card** page and submit a student.
3. The page reports success and the card appears in the terminal's wallet,
   ready to scan in View 2.

If you also run `tools/encoder_server.py` (the real USB-reader bridge), it owns
port 8787. Give the virtual terminal another port and point the page at it:

```bash
PORT=8788 node server.mjs
```

The page caches the reader address in `localStorage`, and its reader field
accepts `http://localhost:8788`.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Badge says **Mock mode** but you set credentials | `.env` is read from the tool's directory; restart the server after editing it. |
| `HTTP 526` from the backend | Supabase project is paused, or the origin is unreachable. Unpause it or use mock mode. |
| `Signature rejected` | `DEVICE_PSK` differs from the deployed secret. |
| `Room is not in a mode` | Start Registration or Scanning for that room in the dashboard. |
| `Not enrolled` | The card belongs to a student who is not enrolled in the room's course (or the card was enrolled in a different course). |
| `Could not reach the Supabase Edge Function` | Wrong `SUPABASE_URL`, or the function is not deployed. |
| Port 8787 already in use | `PORT=8788 node server.mjs`. |
| Browser shows "terminal server is not answering" | The server is not running, or you opened the file directly instead of `http://127.0.0.1:8787`. |
| Reset does not clear the database | It only clears the virtual wallet on the server. Dashboard sessions and SQL rows are untouched. |

## Tests

```bash
cd tools/virtual-terminal
npm test
```

21 tests run against real HTTP:

- UID assignment (`UID-0000` → `UID-0001`), validation and persistence across a
  restart.
- Enrollment → duplicate → attendance → duplicate, and the unknown/unenrolled
  paths.
- Test-case results: empty summary, save, validation, clearing, persistence
  across a restart, and isolation from the wallet reset.
- The encoder-bridge contract, CORS preflight, reset, static serving and
  path-traversal blocking.
- A live-mode test against a stand-in `ingest-tap` that recomputes the HMAC and
  asserts it matches the firmware's `MAC + timestamp + UID` scheme (Unix
  seconds, lowercase hex), and that attendance taps carry no `student_info`.

The test cases view includes **68 Formative 1 manual cases**:
- **CATS Team A (Subteam 3A)** — 24 cases (Login & roles, Courses, Students & enrollment, Attendance history).
- **CATS Team B (Subteam 3B)** — 44 cases (Sessions & room modes, Live attendance, Tap function).

## Security

- Binds to `127.0.0.1` by default. Anyone who can reach the port can sign taps
  with `DEVICE_PSK` — do not expose it on a LAN, tunnel or public host.
- The key is read from `.env` on the server; it is never sent to the browser or
  committed. `.env`, `data/` and logs are gitignored.
- This tool always signs correctly. Negative authentication cases (wrong or
  missing signature, ±30 s clock skew) need a raw client; the exact payload and
  HMAC construction are in `test/terminal.test.mjs`.

## Layout

```
tools/virtual-terminal/
├── server.mjs              HTTP server, stores, HMAC signer, mock backend
├── public/
│   ├── index.html          all three views
│   ├── app.js              UI state; calls /api/cards, /api/tap, /api/results
│   ├── app.css             styles (same palette as the dashboard)
│   ├── testcases.json      the 44 Formative 1 cases (ID, REQ, technique, text)
│   └── fonts/              Outfit + Inter, self-hosted
├── test/terminal.test.mjs  node:test suite
├── .env.example            configuration template
├── data/cards.json         generated wallet (gitignored)
└── data/results.json       recorded case results (gitignored)
```
