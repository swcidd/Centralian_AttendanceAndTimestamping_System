import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";

import { createTerminalServer } from "../server.mjs";

const PSK = "test-psk-not-a-real-secret";
const tmp = mkdtempSync(path.join(tmpdir(), "cats-virtual-terminal-"));

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

// fetch keeps sockets alive; without this, server.close() waits for them and
// the test run hangs at teardown.
function stop(server) {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(resolve));
}

async function startTerminal(overrides = {}) {
  const app = createTerminalServer({
    dataFile: path.join(tmp, `${Math.random().toString(36).slice(2)}.json`),
    mock: true,
    ...overrides,
  });
  const base = await listen(app.server);
  return { ...app, base };
}

function post(base, route, body) {
  return fetch(`${base}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

let terminal;

before(async () => {
  terminal = await startTerminal();
});

after(async () => {
  await stop(terminal.server);
  rmSync(tmp, { recursive: true, force: true });
});

// ------------------------------------------------------------------ wallet
test("starts empty at UID-0000", async () => {
  const res = await fetch(`${terminal.base}/api/cards`);
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.nextUid, "UID-0000");
  assert.equal(body.nextUidNormalized, "D0000");
  assert.deepEqual(body.cards, []);
});

test("encodes UID-0000 then increments to UID-0001", async () => {
  const first = await post(terminal.base, "/api/cards", {
    schoolId: "25-1809-52",
    firstName: "Sherwin Sid",
    lastName: "Sañol",
  });
  const firstBody = await first.json();

  assert.equal(first.status, 201);
  assert.equal(firstBody.ok, true);
  assert.equal(firstBody.card.uid, "UID-0000");
  assert.equal(firstBody.card.normalized, "D0000");
  assert.equal(firstBody.nextUid, "UID-0001");

  const second = await post(terminal.base, "/api/cards", {
    schoolId: "25-1809-53",
    firstName: "Maria",
    lastName: "Santos",
  });
  const secondBody = await second.json();

  assert.equal(secondBody.card.uid, "UID-0001");
  assert.equal(secondBody.nextUid, "UID-0002");
  assert.equal(secondBody.card.bytes > 0, true);
});

test("rejects an encode with missing fields", async () => {
  const res = await post(terminal.base, "/api/cards", {
    schoolId: "25-1809-54",
    firstName: "",
    lastName: "Cruz",
  });
  const body = await res.json();

  assert.equal(res.status, 400);
  assert.equal(body.ok, false);
  assert.match(body.error, /first_name/);

  const wallet = await (await fetch(`${terminal.base}/api/cards`)).json();
  assert.equal(wallet.cards.length, 2, "a rejected encode must not consume a UID");
  assert.equal(wallet.nextUid, "UID-0002");
});

test("rejects a payload over the 336-byte card budget", async () => {
  const res = await post(terminal.base, "/api/cards", {
    schoolId: "25-1809-55",
    firstName: "A".repeat(200),
    lastName: "B".repeat(200),
  });
  const body = await res.json();

  assert.equal(res.status, 400);
  assert.match(body.error, /336 bytes/);
});

test("rejects an over-long field instead of truncating it", async () => {
  const res = await post(terminal.base, "/api/cards", {
    schoolId: "25-1809-56",
    firstName: "A".repeat(121),
    lastName: "Cruz",
  });
  const body = await res.json();

  assert.equal(res.status, 400);
  assert.match(body.error, /first_name \(max 120\)/);
});

// ------------------------------------------------------------------ scanning
test("attendance before enrollment returns not_enrolled", async () => {
  const res = await post(terminal.base, "/api/tap", {
    uid: "UID-0000",
    intent: "attend",
  });
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.body.result, "not_enrolled");
  assert.equal(body.normalizedUid, "D0000");
});

test("enroll -> duplicate -> attend -> duplicate", async () => {
  const enroll = await (
    await post(terminal.base, "/api/tap", { uid: "UID-0000", intent: "enroll" })
  ).json();
  assert.equal(enroll.body.result, "ok");
  assert.equal(enroll.body.enrolled, true);

  const again = await (
    await post(terminal.base, "/api/tap", { uid: "UID-0000", intent: "enroll" })
  ).json();
  assert.equal(again.body.result, "duplicate");

  const attend = await (
    await post(terminal.base, "/api/tap", { uid: "UID-0000", intent: "attend" })
  ).json();
  assert.equal(attend.body.result, "ok");
  assert.equal(attend.body.attendance_status, "present");

  const repeat = await (
    await post(terminal.base, "/api/tap", { uid: "UID-0000", intent: "attend" })
  ).json();
  assert.equal(repeat.body.result, "duplicate");
});

test("an unregistered UID is unknown on enroll and not_enrolled on attend", async () => {
  const enroll = await (
    await post(terminal.base, "/api/tap", { uid: "DEADBEEF", intent: "enroll" })
  ).json();
  assert.equal(enroll.body.result, "unknown_card");

  const attend = await (
    await post(terminal.base, "/api/tap", { uid: "DEADBEEF", intent: "attend" })
  ).json();
  assert.equal(attend.body.result, "not_enrolled");
});

test("a missing uid is a 400, not a signed request", async () => {
  const res = await post(terminal.base, "/api/tap", { intent: "attend" });
  assert.equal(res.status, 400);
});

// ------------------------------------------------------------------ bridge
test("implements the encoder-bridge contract used by the dashboard", async () => {
  const health = await (await fetch(`${terminal.base}/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.reader, true);

  const res = await post(terminal.base, "/encode", {
    school_id: "25-1809-60",
    first_name: "Ana",
    last_name: "Reyes",
  });
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.uid, "UID-0002");
  assert.equal(body.school_id, "25-1809-60");
  assert.equal(typeof body.bytes_json, "number");

  const wallet = await (await fetch(`${terminal.base}/api/cards`)).json();
  assert.equal(wallet.cards.at(-1).source, "bridge");
});

test("bridge rejects a malformed encode body", async () => {
  const res = await fetch(`${terminal.base}/encode`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{ not json",
  });
  const body = await res.json();

  assert.equal(res.status, 400);
  assert.equal(body.ok, false);
});

test("answers a CORS preflight for the dashboard origin", async () => {
  const res = await fetch(`${terminal.base}/encode`, {
    method: "OPTIONS",
    headers: { Origin: "http://localhost:5173" },
  });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
});

// ------------------------------------------------------------------ reset
test("reset clears the wallet and restarts at UID-0000", async () => {
  const res = await post(terminal.base, "/api/reset", {});
  const body = await res.json();

  assert.equal(body.nextUid, "UID-0000");
  assert.deepEqual(body.cards, []);

  const wallet = await (await fetch(`${terminal.base}/api/cards`)).json();
  assert.equal(wallet.cards.length, 0);
});

// ------------------------------------------------------------------ static
test("serves the terminal page and blocks path traversal", async () => {
  const page = await fetch(`${terminal.base}/`);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /Detail encoding/);
  assert.match(html, /Detail scanning/);

  const traversal = await fetch(`${terminal.base}/..%2fserver.mjs`);
  assert.equal(traversal.status, 403);
});

// ------------------------------------------------------------------ persistence
test("the UID counter survives a restart", async () => {
  const dataFile = path.join(tmp, "persist.json");

  const one = await startTerminal({ dataFile, mock: true });
  await post(one.base, "/api/cards", {
    schoolId: "25-1809-70",
    firstName: "First",
    lastName: "Card",
  });
  const second = await post(one.base, "/api/cards", {
    schoolId: "25-1809-71",
    firstName: "Second",
    lastName: "Card",
  });
  assert.equal((await second.json()).card.uid, "UID-0001");
  await stop(one.server);

  const two = await startTerminal({ dataFile, mock: true });
  const wallet = await (await fetch(`${two.base}/api/cards`)).json();
  assert.equal(wallet.nextUid, "UID-0002");
  assert.equal(wallet.cards.length, 2);
  await stop(two.server);
});

// ------------------------------------------------------------------ live signing
test("live mode signs exactly what the firmware signs", async () => {
  const seen = [];

  // Stand-in for the deployed ingest-tap function.
  const upstream = createHttpServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = JSON.parse(raw);
      const expected = createHmac("sha256", PSK)
        .update(`${body.device_mac}${body.timestamp}${body.nfc_uid}`)
        .digest("hex");

      seen.push({
        path: req.url,
        body,
        signatureValid: body.signature === expected,
        timestamp: body.timestamp,
      });

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(
          body.student_info
            ? { result: "ok", enrolled: true, created: false }
            : { result: "ok", attendance_status: "late" }
        )
      );
    });
  });
  const upstreamBase = await listen(upstream);

  const live = await startTerminal({
    mock: false,
    supabaseUrl: upstreamBase,
    devicePsk: PSK,
    defaultDeviceMac: "AA:BB:CC:DD:EE:01",
  });

  await post(live.base, "/api/cards", {
    schoolId: "25-1809-80",
    firstName: "Live",
    lastName: "Tap",
  });

  const enroll = await (
    await post(live.base, "/api/tap", {
      uid: "UID-0000",
      intent: "enroll",
      deviceMac: "AA:BB:CC:DD:EE:01",
    })
  ).json();

  const attend = await (
    await post(live.base, "/api/tap", {
      uid: "UID-0000",
      intent: "attend",
      deviceMac: "AA:BB:CC:DD:EE:02",
    })
  ).json();

  assert.equal(seen.length, 2);
  assert.equal(seen[0].path, "/functions/v1/ingest-tap");
  assert.equal(seen[0].signatureValid, true);
  assert.equal(seen[0].body.device_mac, "AA:BB:CC:DD:EE:01");
  assert.equal(seen[0].body.nfc_uid, "UID-0000");
  assert.deepEqual(seen[0].body.student_info, {
    school_id: "25-1809-80",
    first_name: "Live",
    last_name: "Tap",
  });
  assert.match(seen[0].body.signature, /^[0-9a-f]{64}$/);

  assert.equal(seen[1].signatureValid, true);
  assert.equal(seen[1].body.device_mac, "AA:BB:CC:DD:EE:02");
  assert.equal(seen[1].body.student_info, undefined, "attendance taps carry no student_info");

  const now = Math.floor(Date.now() / 1000);
  assert.ok(Math.abs(seen[0].timestamp - now) <= 5, "timestamp is Unix seconds");

  assert.equal(enroll.body.result, "ok");
  assert.equal(enroll.body.enrolled, true);
  assert.equal(enroll.body.attendance_status, undefined);
  assert.equal(attend.body.attendance_status, "late");
  assert.equal(attend.mode, "live");

  await stop(live.server);
  await stop(upstream);
});
