// CATS Virtual Terminal — a protocol-equivalent stand-in for the ESP32/PN532
// reader. It serves the three-view UI (encode, scan, test cases), assigns
// virtual card IDs (UID-0000, UID-0001, …), and signs taps with DEVICE_PSK on
// the server so the key never reaches the browser.
//
// It also implements the encoder-bridge contract (`GET /health`,
// `POST /encode`) used by the dashboard's Encode Card page, so that page can
// run against this terminal with no hardware.
//
// Run:   node server.mjs
// Open:  http://127.0.0.1:8787

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHmac } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- env
function loadEnv(file) {
  if (!existsSync(file)) return;
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const key = line.slice(0, i).trim();
    let value = line.slice(i + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

// ---------------------------------------------------------------- helpers
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

// Same normalisation the edge function applies before it looks a card up.
function normalizeUid(uid) {
  return String(uid).replace(/[^0-9a-fA-F]/g, "").toUpperCase();
}

function cleanText(value, max = 120) {
  return String(value ?? "").trim().slice(0, max);
}

function formatUid(seq) {
  return `UID-${String(seq).padStart(4, "0")}`;
}

function payloadBytes(schoolId, firstName, lastName) {
  return Buffer.byteLength(
    JSON.stringify({
      school_id: schoolId,
      first_name: firstName,
      last_name: lastName,
    }),
    "utf8"
  );
}

// Mirrors src/pages/EncodeCardPage.tsx — the MIFARE payload budget.
export const MAX_PAYLOAD_BYTES = 336;

// ---------------------------------------------------------------- store
// Cards live in a JSON file so the counter survives a restart: encode,
// restart, encode again, and you get the next ID rather than a reused one.
function createStore(file) {
  const empty = { nextSeq: 0, cards: [] };
  let data = empty;

  if (file && existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (parsed && Array.isArray(parsed.cards)) {
        data = {
          nextSeq: Number.isInteger(parsed.nextSeq) ? parsed.nextSeq : 0,
          cards: parsed.cards,
        };
      }
    } catch {
      // A corrupt file should not stop the terminal; start clean.
      data = empty;
    }
  }

  function save() {
    if (!file) return;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
  }

  return {
    list() {
      return data.cards;
    },
    nextUid() {
      return formatUid(data.nextSeq);
    },
    add({ schoolId, firstName, lastName, source = "terminal" }) {
      const uid = formatUid(data.nextSeq);
      const card = {
        uid,
        normalized: normalizeUid(uid),
        schoolId,
        firstName,
        lastName,
        bytes: payloadBytes(schoolId, firstName, lastName),
        source,
        createdAt: new Date().toISOString(),
      };
      data.nextSeq += 1;
      data.cards.push(card);
      save();
      return card;
    },
    find(uid) {
      const normalized = normalizeUid(uid);
      return data.cards.find((c) => c.normalized === normalized) ?? null;
    },
    reset() {
      data = { nextSeq: 0, cards: [] };
      save();
    },
  };
}

// ---------------------------------------------------------------- results
// Per-case outcomes for the Formative 1 manual suite. Kept in their own file
// so clearing the virtual wallet never erases a recorded test result.
export const RESULT_STATUSES = ["pending", "pass", "fail", "blocked"];

function createResults(file) {
  const empty = () => ({ updatedAt: null, results: {} });
  let data = empty();

  if (file && existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (parsed && parsed.results && typeof parsed.results === "object") {
        const results = {};
        for (const [id, record] of Object.entries(parsed.results)) {
          if (!record || !RESULT_STATUSES.includes(record.status)) continue;
          results[id] = {
            status: record.status,
            actual: cleanText(record.actual, 2000),
            notes: cleanText(record.notes, 2000),
            updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : null,
          };
        }
        data = { updatedAt: parsed.updatedAt ?? null, results };
      }
    } catch {
      // A corrupt results file must not stop the terminal.
      data = empty();
    }
  }

  function save() {
    if (!file) return;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
  }

  return {
    all() {
      return JSON.parse(JSON.stringify(data.results));
    },
    updatedAt() {
      return data.updatedAt;
    },
    set(id, { status, actual, notes }) {
      if (!RESULT_STATUSES.includes(status)) {
        return { error: `Unknown status "${status}". Use ${RESULT_STATUSES.join(", ")}.` };
      }
      const stamp = new Date().toISOString();
      data.results[id] = {
        status,
        actual: cleanText(actual, 2000),
        notes: cleanText(notes, 2000),
        updatedAt: stamp,
      };
      data.updatedAt = stamp;
      save();
      return { record: data.results[id] };
    },
    reset() {
      data = empty();
      data.updatedAt = new Date().toISOString();
      save();
    },
  };
}

// The case list is the same JSON the browser reads, so the server can reject
// an id that is not part of the suite instead of storing a typo forever.
function loadTestcases(root) {
  try {
    const parsed = JSON.parse(readFileSync(path.join(root, "public", "testcases.json"), "utf8"));
    return Array.isArray(parsed.cases) ? parsed.cases : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- mock backend
// Only used when SUPABASE_URL / DEVICE_PSK are absent, or MOCK=1. It mirrors
// the real function's result vocabulary so the UI can be rehearsed offline.
function createMock() {
  const enrolled = new Map(); // normalized uid -> student info
  const attended = new Set();

  return {
    tap({ card, intent }) {
      const uid = card ? card.normalized : null;

      if (intent === "enroll") {
        if (uid && enrolled.has(uid)) {
          return { status: 200, body: { result: "duplicate" } };
        }
        if (!card) {
          return { status: 200, body: { result: "unknown_card" } };
        }
        enrolled.set(uid, {
          school_id: card.schoolId,
          first_name: card.firstName,
          last_name: card.lastName,
        });
        return {
          status: 200,
          body: { result: "ok", enrolled: true, created: true },
        };
      }

      if (!uid || !enrolled.has(uid)) {
        return { status: 200, body: { result: "not_enrolled" } };
      }
      if (attended.has(uid)) {
        return {
          status: 200,
          body: { result: "duplicate", attendance_status: "present" },
        };
      }
      attended.add(uid);
      return {
        status: 200,
        body: { result: "ok", attendance_status: "present" },
      };
    },
    reset() {
      enrolled.clear();
      attended.clear();
    },
  };
}

// ---------------------------------------------------------------- server
export async function createTerminalServer(options = {}) {
  const root = options.root ?? HERE;
  const publicDir = path.join(root, "public");
  const dataFile = options.dataFile ?? path.join(root, "data", "cards.json");
  const resultsFile = options.resultsFile ?? path.join(root, "data", "results.json");
  const cases = Array.isArray(options.cases) ? options.cases : loadTestcases(root);
  const caseIds = new Set(cases.map((c) => c?.id).filter(Boolean));
  const supabaseUrl = String(
    options.supabaseUrl ?? process.env.SUPABASE_URL ?? ""
  ).replace(/\/+$/, "");
  const devicePsk = String(options.devicePsk ?? process.env.DEVICE_PSK ?? "");
  const defaultDeviceMac =
    options.defaultDeviceMac ??
    process.env.DEFAULT_DEVICE_MAC ??
    "AA:BB:CC:DD:EE:01";
  const databaseUrl = String(
    options.databaseUrl ?? process.env.DATABASE_URL ?? ""
  ).replace(/\/+$/, "");

  // Three modes: mock (no backend), local (local Postgres), live (Supabase Edge Functions)
  const forcedMock = /^(1|true|yes)$/i.test(String(options.mock ?? process.env.MOCK ?? ""));
  const forcedLocal = /^(1|true|yes)$/i.test(String(options.local ?? process.env.LOCAL_DB ?? ""));
  const hasCloud = supabaseUrl && devicePsk;
  const hasLocal = databaseUrl;

  let mode, modeReason;
  if (forcedMock || (!hasCloud && !hasLocal)) {
    mode = "mock";
    modeReason = forcedMock ? "MOCK=1 is set" : "No SUPABASE_URL/DEVICE_PSK and no DATABASE_URL";
  } else if (forcedLocal || (!hasCloud && hasLocal)) {
    mode = "local";
    modeReason = forcedLocal ? "LOCAL_DB=1 is set" : "DATABASE_URL set, no cloud credentials";
  } else {
    mode = "live";
    modeReason = "SUPABASE_URL and DEVICE_PSK present";
  }

  const store = createStore(dataFile);
  const results = createResults(resultsFile);
  const mockBackend = createMock();

  // Initialize local backend if needed
  let localBackend = null;
  if (mode === "local") {
    const { createLocalBackend } = await import("./local-db.mjs");
    localBackend = await createLocalBackend({ databaseUrl, psk: devicePsk });
  }

  function resultsSummary() {
    const all = results.all();
    const summary = { total: 0, pass: 0, fail: 0, blocked: 0, pending: 0, recorded: 0 };
    for (const id of caseIds) {
      const status = all[id]?.status;
      summary.total += 1;
      if (status === "pass" || status === "fail" || status === "blocked") {
        summary[status] += 1;
        summary.recorded += 1;
      } else {
        summary.pending += 1;
      }
    }
    return summary;
  }

  function cors() {
    return {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Private-Network": "true",
    };
  }

  function sendJson(res, status, body) {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      ...cors(),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(text);
  }

  async function readJson(req, limit = 32 * 1024) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new Error("request body too large");
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (!text.trim()) return {};
    return JSON.parse(text);
  }

  // Validates the three fields shared by the terminal and the bridge. Order
  // matters: the card-capacity check runs on the untruncated values, so an
  // oversized payload reports the real reason instead of a clipped one.
  function readStudent(body) {
    const schoolId = String(body?.school_id ?? body?.schoolId ?? "").trim();
    const firstName = String(body?.first_name ?? body?.firstName ?? "").trim();
    const lastName = String(body?.last_name ?? body?.lastName ?? "").trim();

    const missing = [];
    if (!schoolId) missing.push("school_id");
    if (!firstName) missing.push("first_name");
    if (!lastName) missing.push("last_name");
    if (missing.length) {
      return { error: `Missing field(s): ${missing.join(", ")}` };
    }
    if (payloadBytes(schoolId, firstName, lastName) > MAX_PAYLOAD_BYTES) {
      return {
        error: `Student payload exceeds ${MAX_PAYLOAD_BYTES} bytes and would not fit a MIFARE card.`,
      };
    }

    // Column-sized caps, reported instead of silently truncated.
    const tooLong = [];
    if (schoolId.length > 40) tooLong.push("school_id (max 40)");
    if (firstName.length > 120) tooLong.push("first_name (max 120)");
    if (lastName.length > 120) tooLong.push("last_name (max 120)");
    if (tooLong.length) {
      return { error: `Field too long: ${tooLong.join(", ")}.` };
    }

    return { schoolId, firstName, lastName };
  }

  function publicCard(card) {
    return {
      uid: card.uid,
      normalized: card.normalized,
      schoolId: card.schoolId,
      firstName: card.firstName,
      lastName: card.lastName,
      bytes: card.bytes,
      source: card.source,
      createdAt: card.createdAt,
    };
  }

  // Signs exactly what the firmware signs: MAC + timestamp + UID, seconds.
  async function liveTap({ uid, deviceMac, intent }) {
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", devicePsk)
      .update(`${deviceMac}${timestamp}${uid}`)
      .digest("hex");

    const payload = {
      device_mac: deviceMac,
      nfc_uid: uid,
      timestamp,
      signature,
    };

    if (intent === "enroll") {
      const card = store.find(uid);
      if (card) {
        payload.student_info = {
          school_id: card.schoolId,
          first_name: card.firstName,
          last_name: card.lastName,
        };
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    let upstream;
    try {
      upstream = await fetch(`${supabaseUrl}/functions/v1/ingest-tap`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      return {
        status: 502,
        body: {
          error:
            err?.name === "AbortError"
              ? "The tap request timed out after 12 s."
              : "Could not reach the Supabase Edge Function.",
          detail: String(err?.message || err),
        },
      };
    } finally {
      clearTimeout(timer);
    }

    const text = await upstream.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text.slice(0, 600) };
    }

    // A paused project answers with an HTML 526 page.
    if (upstream.status === 526 || /<html[\s>]/i.test(text)) {
      body = {
        error:
          "The Supabase project returned HTTP 526. Unpause it, or run this terminal in mock mode.",
        upstream_status: upstream.status,
      };
    }

    return { status: upstream.status, body };
  }

  async function handleTap(incoming) {
    const uid = cleanText(incoming?.uid, 64);
    const deviceMac = cleanText(incoming?.deviceMac, 32) || defaultDeviceMac;
    const intent = incoming?.intent === "enroll" ? "enroll" : "attend";

    if (!uid) return { status: 400, body: { error: "uid is required." } };

    const card = store.find(uid);
    const started = Date.now();
    let outcome;
    if (mode === "mock") {
      outcome = mockBackend.tap({ card, intent });
    } else if (mode === "local" && localBackend) {
      outcome = await localBackend.tap({
        device_mac: deviceMac,
        nfc_uid: uid,
        timestamp: Math.floor(Date.now() / 1000),
        signature: createHmac("sha256", devicePsk).update(`${deviceMac}${Math.floor(Date.now() / 1000)}${uid}`).digest("hex"),
        student_info: intent === "enroll" && card ? {
          school_id: card.schoolId,
          first_name: card.firstName,
          last_name: card.lastName,
        } : undefined,
      });
    } else {
      outcome = await liveTap({ uid, deviceMac, intent });
    }

    return {
      status: outcome.status,
      body: {
        mode,
        intent,
        uid,
        normalizedUid: normalizeUid(uid),
        deviceMac,
        elapsedMs: Date.now() - started,
        status: outcome.status,
        body: outcome.body,
      },
    };
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "local"}`);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, { error: "Malformed path." });
    }

    try {
      // ---- CORS preflight (dashboard on any origin hitting the bridge) ----
      if (req.method === "OPTIONS") {
        res.writeHead(204, cors());
        return res.end();
      }

      // ---- config / status ------------------------------------------------
      if (pathname === "/api/config" && req.method === "GET") {
        return sendJson(res, 200, {
          mode: mode,
          modeReason,
          defaultDeviceMac,
          targetHost: supabaseUrl ? new URL(supabaseUrl).host : null,
          nextUid: store.nextUid(),
        });
      }

      if (pathname === "/api/ping" && req.method === "GET") {
        if (mode === "mock") return sendJson(res, 200, { ok: true, mode: "mock" });
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6_000);
        try {
          const health = await fetch(`${supabaseUrl}/auth/v1/health`, {
            signal: controller.signal,
          });
          return sendJson(res, 200, {
            ok: health.ok,
            status: health.status,
            mode: "live",
            host: new URL(supabaseUrl).host,
          });
        } catch (err) {
          return sendJson(res, 200, {
            ok: false,
            status: 0,
            mode: "live",
            host: new URL(supabaseUrl).host,
            error:
              err?.name === "AbortError"
                ? "Timed out after 6 s."
                : String(err?.message || err),
          });
        } finally {
          clearTimeout(timer);
        }
      }

      // ---- virtual wallet -------------------------------------------------
      if (pathname === "/api/cards" && req.method === "GET") {
        return sendJson(res, 200, {
          nextUid: store.nextUid(),
          nextUidNormalized: normalizeUid(store.nextUid()),
          cards: store.list().map(publicCard),
        });
      }

      if (pathname === "/api/cards" && req.method === "POST") {
        const body = await readJson(req);
        const student = readStudent(body);
        if (student.error) {
          return sendJson(res, 400, { ok: false, error: student.error });
        }
        const card = store.add({ ...student, source: "terminal" });
        return sendJson(res, 201, {
          ok: true,
          card: publicCard(card),
          nextUid: store.nextUid(),
          nextUidNormalized: normalizeUid(store.nextUid()),
        });
      }

      // ---- the scan itself -------------------------------------------------
      if (pathname === "/api/tap" && req.method === "POST") {
        const incoming = await readJson(req);
        const result = await handleTap(incoming);
        return sendJson(res, result.status === 200 ? 200 : result.status, result.body);
      }

      if (pathname === "/api/reset" && req.method === "POST") {
        store.reset();
        mockBackend.reset();
        return sendJson(res, 200, {
          ok: true,
          nextUid: store.nextUid(),
          nextUidNormalized: normalizeUid(store.nextUid()),
          cards: [],
        });
      }

      // ---- test-case results ----------------------------------------------
      // Saving a result never touches the wallet, and resetting the wallet
      // never touches a result.
      if (pathname === "/api/results" && req.method === "GET") {
        return sendJson(res, 200, {
          ok: true,
          updatedAt: results.updatedAt(),
          summary: resultsSummary(),
          results: results.all(),
        });
      }

      if (pathname === "/api/results" && req.method === "POST") {
        const body = await readJson(req);
        const id = cleanText(body?.id, 20);
        const status = cleanText(body?.status, 12);
        if (!id) return sendJson(res, 400, { ok: false, error: "id is required." });
        if (caseIds.size && !caseIds.has(id)) {
          return sendJson(res, 404, { ok: false, error: `Unknown test case "${id}".` });
        }
        const saved = results.set(id, {
          status,
          actual: body?.actual,
          notes: body?.notes,
        });
        if (saved.error) return sendJson(res, 400, { ok: false, error: saved.error });
        return sendJson(res, 200, {
          ok: true,
          id,
          record: saved.record,
          updatedAt: results.updatedAt(),
          summary: resultsSummary(),
        });
      }

      if (pathname === "/api/results/reset" && req.method === "POST") {
        results.reset();
        return sendJson(res, 200, {
          ok: true,
          updatedAt: results.updatedAt(),
          summary: resultsSummary(),
          results: {},
        });
      }

      // ---- encoder-bridge contract (dashboard Encode Card page) -----------
      if (pathname === "/health" && req.method === "GET") {
        return sendJson(res, 200, {
          ok: true,
          nfcpy: true,
          reader: true,
          virtual: true,
          mode: mode,
        });
      }

      if (pathname === "/encode" && req.method === "POST") {
        let body;
        try {
          body = await readJson(req);
        } catch {
          return sendJson(res, 400, { ok: false, error: "Invalid JSON body." });
        }
        const student = readStudent(body);
        if (student.error) {
          return sendJson(res, 400, { ok: false, error: student.error });
        }
        const card = store.add({ ...student, source: "bridge" });
        return sendJson(res, 200, {
          ok: true,
          uid: card.uid,
          product: "virtual-mifare-1k",
          size: card.bytes,
          school_id: card.schoolId,
          first_name: card.firstName,
          last_name: card.lastName,
          bytes_json: card.bytes,
        });
      }

      // ---- static files ----------------------------------------------------
      if (req.method !== "GET" && req.method !== "HEAD") {
        return sendJson(res, 405, { error: "Method not allowed." });
      }

      const rel = pathname === "/" ? "/index.html" : pathname;
      const file = path.join(publicDir, rel);
      if (!file.startsWith(publicDir + path.sep)) {
        return sendJson(res, 403, { error: "Forbidden." });
      }

      let info;
      try {
        info = statSync(file);
      } catch {
        return sendJson(res, 404, { error: "Not found." });
      }
      if (!info.isFile()) return sendJson(res, 404, { error: "Not found." });

      const ext = path.extname(file).toLowerCase();
      const data = await readFile(file);
      res.writeHead(200, {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Content-Length": data.length,
        "Cache-Control": ".html .js .css .json".includes(ext)
          ? "no-store"
          : "public, max-age=60",
      });
      res.end(req.method === "HEAD" ? undefined : data);
    } catch (err) {
      console.error("request failed:", err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: "Internal server error." });
      } else {
        res.end();
      }
    }
  });

  return {
    server,
    store,
    results,
    mock: mode === "mock",
    modeReason: modeReason,
    mode,
    config: { supabaseUrl, defaultDeviceMac, dataFile, resultsFile, caseCount: caseIds.size },
  };
}

export async function startServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 8787);
  const host = options.host ?? process.env.HOST ?? "127.0.0.1";
  const app = await createTerminalServer(options);

  await new Promise((resolve, reject) => {
    app.server.once("error", reject);
    app.server.listen(port, host, resolve);
  });

  const address = app.server.address();
  const shown = typeof address === "object" && address ? address.port : port;
  return { ...app, port: shown, host };
}

// Only auto-start when executed directly; tests import createTerminalServer.
const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  loadEnv(path.join(HERE, ".env"));

  const { port, host, mock, modeReason, mode, config } = await startServer();

  const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  console.log(`CATS Virtual Terminal → http://${host}:${port}`);
  console.log(
    mock
      ? `Mode: MOCK (${modeReason}) — responses are simulated locally.`
      : mode === "local"
        ? `Mode: LOCAL → local PostgreSQL (${config.supabaseUrl})`
        : `Mode: LIVE → ${config.supabaseUrl}/functions/v1/ingest-tap`
  );
  if (!loopback) {
    console.warn(
      "WARNING: not bound to loopback. Anyone who can reach this port can sign taps with DEVICE_PSK."
    );
  }
  console.log(`Wallet: ${config.dataFile}`);
  console.log(`Results: ${config.resultsFile} (${config.caseCount} cases in public/testcases.json)`);
}
