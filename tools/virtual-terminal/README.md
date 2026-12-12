# CATS Virtual Terminal

A hardware-free stand-in for the ESP32 + PN532 reader. It reproduces the
firmware's request byte for byte — same body, same HMAC-SHA256 signature, same
`ingest-tap` endpoint — so the scanning flow can be demonstrated and tested on a
laptop.

Two views:

1. **Detail encoding** — type the three fields printed on a student card
   (school ID, first name, last name). The terminal assigns the next virtual ID
   (`UID-0000`, `UID-0001`, …) and keeps the payload.
2. **Detail scanning** — choose a virtual ID, then either **encode it to the
   student masterlist** (sends `student_info`, needs Registration Mode) or
   **check attendance** (sends the UID only, needs Scanning Mode).

The virtual ID increment is persisted in `data/cards.json`, so a restart
continues at `UID-0002` rather than reusing `UID-0000`.

```
UID-0000 → normalised by the backend to D0000
UID-0001 → D0001
```

The backend strips non-hex characters and uppercases, exactly as
`ingest-tap` does. The terminal signs the *unmodified* UID (`UID-0000`), which
is what the signature covers.

## Run

```bash
node server.mjs
# CATS Virtual Terminal → http://127.0.0.1:8787
```

No install step: it uses only Node's standard library (Node 20+).

With no `.env`, it starts in **mock mode**: responses are simulated locally
(`ok`, `duplicate`, `unknown_card`, `not_enrolled`) so the whole UI can be
rehearsed offline.

## Live mode

```bash
cp .env.example .env
# fill SUPABASE_URL and DEVICE_PSK, then:
node server.mjs
```

`DEVICE_PSK` must be the same secret the `ingest-tap` function was deployed
with. It stays on the server; the browser never sees it.

The device MAC must exist in `devices.device_id`. The room is derived from that
row, so the laptop does not have to be in the room:

```sql
insert into devices (device_id, room) values
  ('AA:BB:CC:DD:EE:01', 'Room 301'),
  ('AA:BB:CC:DD:EE:02', 'Room 302');
```

Change the MAC in the terminal settings (top-right gear) to scan as a terminal
in another room.

## Works as the dashboard's encoder bridge

The dashboard's Encode Card page talks to `http://localhost:8787/encode`. This
server implements the same contract, so that page works with no ESP32:

- `GET /health` → `{ "ok": true, "nfcpy": true, "reader": true, "virtual": true }`
- `POST /encode` → assigns the next virtual UID and returns
  `{ ok, uid, school_id, first_name, last_name, bytes_json, … }`

If you also run `tools/encoder_server.py`, give this terminal another port
(`PORT=8788 node server.mjs`) and point `VITE_ENCODER_URL` at it. The page
caches the address in `localStorage`, so it can be overridden from its reader
field.

## What it does not do

- It never opens a session or switches room modes. Those are the instructor's
  Start/Stop controls in the dashboard. A tap with no active mode returns
  `no_active_mode`, exactly like real hardware.
- It does not write card UIDs to MIFARE tags; the virtual wallet is local.
- It always signs correctly. Negative authentication cases (wrong/missing
  signature, ±30 s clock skew) need a raw client — see `test/terminal.test.mjs`
  for the exact payload and HMAC construction.

## Test it

```bash
npm test
```

16 tests run against real HTTP: UID increment and persistence, validation,
enroll/attend/duplicate, the encoder-bridge contract, CORS, reset, static
serving and path-traversal blocking, and a live-mode test with a stand-in
`ingest-tap` that verifies the HMAC matches the firmware's
`MAC + timestamp + UID` scheme (Unix seconds, lowercase hex).

## Layout

```
server.mjs              HTTP server, store, HMAC signer, mock backend
public/index.html       both views
public/app.js           UI state, calls /api/cards and /api/tap
public/app.css          styles (same palette as the main dashboard)
public/fonts/           Outfit + Inter, self-hosted
test/terminal.test.mjs  node:test suite
data/cards.json         generated wallet (gitignored)
```

## Safety

- Binds to `127.0.0.1` by default. Anyone who can reach the port can sign taps
  with `DEVICE_PSK`; do not expose it on a LAN or tunnel.
- Never commit `.env`; it is gitignored.
