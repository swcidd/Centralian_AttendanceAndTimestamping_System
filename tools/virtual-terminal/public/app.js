// CATS Virtual Terminal — browser side.
//
// Two views: encode a virtual card (three fields -> UID-0000, UID-0001, …)
// and scan that card (enrol it, or record attendance). Everything that
// touches the backend goes through this app's own server, which holds
// DEVICE_PSK and produces the same HMAC the firmware does.

const MAC_STORAGE_KEY = "cats.virtualTerminal.mac";
const FALLBACK_MAC = "AA:BB:CC:DD:EE:01";

const state = {
  config: null,
  cards: [],
  nextUid: "UID-0000",
  selectedUid: null,
  mac: FALLBACK_MAC,
  sessionLog: [],
  busy: false,
};

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- utilities
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setHidden(node, hidden) {
  node.classList.toggle("is-hidden", hidden);
}

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.classList.add("is-visible");
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => {
    node.classList.remove("is-visible");
  }, 2400);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  let body;
  try {
    body = await res.json();
  } catch {
    body = { error: `Server returned ${res.status} with no JSON body.` };
  }
  return { status: res.status, body };
}

function timeLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function normalizeUid(uid) {
  return String(uid).replace(/[^0-9a-fA-F]/g, "").toUpperCase();
}

function cardName(card) {
  return `${card.firstName} ${card.lastName}`.trim();
}

// ---------------------------------------------------------------- config
function applyConfig(config) {
  state.config = config;

  state.mac =
    localStorage.getItem(MAC_STORAGE_KEY)?.trim() ||
    config.defaultDeviceMac ||
    FALLBACK_MAC;
  $("deviceMacInput").value = state.mac;
  $("deviceMacLabel").textContent = state.mac;

  const badge = $("modeBadge");
  badge.classList.remove("is-loading", "is-live", "is-mock");
  badge.classList.add(config.mode === "live" ? "is-live" : "is-mock");
  $("modeText").textContent =
    config.mode === "live"
      ? `Live · ${config.targetHost || "supabase"}`
      : "Mock mode";

  if (config.mode === "mock") {
    setHidden($("mockNote"), false);
    $("mockNoteText").textContent = `${config.mockReason}. Responses are simulated locally.`;
  } else {
    setHidden($("mockNote"), true);
  }

  $("modeDetail").textContent =
    config.mode === "live"
      ? `Live — signing for ${config.targetHost}`
      : `Mock — ${config.mockReason}`;
}

// ---------------------------------------------------------------- view swap
function showView(name, updateHash = true) {
  const encode = name === "encode";
  $("encodeView").classList.toggle("is-hidden", !encode);
  $("scanView").classList.toggle("is-hidden", encode);
  $("tabEncode").classList.toggle("is-active", encode);
  $("tabScan").classList.toggle("is-active", !encode);
  if (encode) {
    $("tabEncode").setAttribute("aria-current", "page");
    $("tabScan").removeAttribute("aria-current");
  } else {
    $("tabScan").setAttribute("aria-current", "page");
    $("tabEncode").removeAttribute("aria-current");
    renderScanList();
  }
  // replaceState (not location.hash) so this never fires hashchange.
  if (updateHash) {
    window.history.replaceState(null, "", encode ? "#encode" : "#scan");
  }
}

// Deep links: #scan, #scan?uid=UID-0000, #encode — handy for demos and
// for opening the reader straight on a card.
function applyHash() {
  const raw = window.location.hash.replace(/^#/, "");
  if (!raw) return;

  const [view, query] = raw.split("?");
  if (view === "scan") {
    // Keep the deep-link hash intact (showView would rewrite it to "#scan").
    showView("scan", false);
    const uid = new URLSearchParams(query || "").get("uid");
    if (uid) selectCard(uid);
  } else if (view === "encode") {
    showView("encode", false);
  }
}

// ---------------------------------------------------------------- view 1
function updateNextUid(uid, normalized) {
  state.nextUid = uid;
  $("nextUid").textContent = uid;
  $("nextUidNormalized").textContent = `sent as ${normalized} (backend drops non-hex)`;
}

function renderWallet() {
  const list = $("cardList");
  list.replaceChildren();

  const count = state.cards.length;
  $("cardCount").textContent = `${count} card${count === 1 ? "" : "s"}`;
  setHidden($("emptyCards"), count > 0);

  for (const card of state.cards) {
    const row = el("li", "card-row");

    row.append(el("span", "card-uid", card.uid));

    const meta = el("div", "card-meta");
    meta.append(el("p", "card-name", cardName(card) || "(no name)"));
    meta.append(el("p", "card-sub", card.schoolId));
    row.append(meta);

    row.append(el("span", "card-time", timeLabel(card.createdAt)));
    list.append(row);
  }
}

function encodeError(message) {
  const node = $("encodeError");
  node.textContent = message;
  setHidden(node, !message);
}

function readEncodeForm() {
  return {
    schoolId: $("schoolId").value.trim(),
    firstName: $("firstName").value.trim(),
    lastName: $("lastName").value.trim(),
  };
}

function formBytes(input) {
  return new TextEncoder().encode(
    JSON.stringify({
      school_id: input.schoolId,
      first_name: input.firstName,
      last_name: input.lastName,
    })
  ).length;
}

function updateByteHint() {
  const input = readEncodeForm();
  const bytes = formBytes(input);
  const hint = $("byteHint");
  hint.textContent = `${bytes} / 336 bytes of card payload`;
  hint.classList.toggle("is-over", bytes > 336);
}

async function submitEncode(event) {
  event.preventDefault();
  if (state.busy) return;

  const input = readEncodeForm();
  if (!input.schoolId || !input.firstName || !input.lastName) {
    encodeError("School ID, first name and last name are all required.");
    return;
  }
  if (formBytes(input) > 336) {
    encodeError("That payload exceeds 336 bytes and would not fit a MIFARE card.");
    return;
  }

  encodeError("");
  state.busy = true;
  $("encodeBtn").disabled = true;

  try {
    const { status, body } = await api("/api/cards", {
      method: "POST",
      body: JSON.stringify(input),
    });

    if (status !== 201 || !body.ok) {
      encodeError(body.error || `Encoding failed (HTTP ${status}).`);
      return;
    }

    state.cards.push(body.card);
    updateNextUid(body.nextUid, body.nextUidNormalized);
    renderWallet();

    $("successUid").textContent = body.card.uid;
    $("successName").textContent = `${cardName(body.card)} · ${body.card.schoolId}`;
    setHidden($("encodeSuccess"), false);
    $("encodeSuccess").dataset.uid = body.card.uid;

    // Clear the form but keep it focused for the next student.
    $("schoolId").value = "";
    $("firstName").value = "";
    $("lastName").value = "";
    updateByteHint();
    $("schoolId").focus();

    toast(`${body.card.uid} encoded`);
    renderScanList();
  } catch (err) {
    encodeError(`Could not reach the terminal server: ${err.message}`);
  } finally {
    state.busy = false;
    $("encodeBtn").disabled = false;
  }
}

// ---------------------------------------------------------------- view 2
function cardByUid(uid) {
  const normalized = normalizeUid(uid);
  return state.cards.find((c) => c.normalized === normalized) ?? null;
}

function selectCard(uid) {
  state.selectedUid = uid;
  const card = cardByUid(uid);

  renderScanList();

  if (!card) {
    setHidden($("selectedCard"), true);
    $("enrollBtn").disabled = true;
    $("attendBtn").disabled = true;
    $("terminalState").textContent = "Unregistered UID";
    $("terminalSub").textContent = "This card is not in the virtual wallet";
    $("terminalMode").textContent = "ready";
    return;
  }

  setHidden($("selectedCard"), false);
  $("selectedUid").textContent = card.uid;
  $("selectedName").textContent = cardName(card);
  $("selectedSchool").textContent = card.schoolId;

  $("enrollBtn").disabled = false;
  $("attendBtn").disabled = false;
  $("terminalState").textContent = "Card presented";
  $("terminalSub").textContent = `${card.uid} · ${normalizeUid(card.uid)}`;
  $("terminalMode").textContent = "ready";

  $("resultStatus").className = "status-pill";
  $("resultStatus").textContent = "Card selected";
  $("resultTime").textContent = "";
  $("resultTitle").textContent = cardName(card);
  $("resultDetail").textContent =
    "Choose “Encode to student masterlist” or “Check attendance”.";
  setHidden($("resultRawWrap"), true);
  $("resultPanel").classList.add("is-empty");
}

function renderScanList() {
  const list = $("scanCardList");
  list.replaceChildren();

  const count = state.cards.length;
  $("scanCount").textContent = `${count} card${count === 1 ? "" : "s"}`;
  setHidden($("scanEmpty"), count > 0);

  if (!state.cards.some((c) => normalizeUid(c.uid) === normalizeUid(state.selectedUid ?? ""))) {
    state.selectedUid = null;
  }

  for (const card of state.cards) {
    const selected = card.uid === state.selectedUid;
    const item = el("button", `scan-item${selected ? " is-selected" : ""}`);
    item.type = "button";
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(selected));
    item.dataset.uid = card.uid;

    item.append(el("span", "scan-radio"));
    const copy = el("span", "scan-copy");
    copy.append(el("strong", null, cardName(card) || "(no name)"));
    copy.append(el("small", null, card.schoolId));
    item.append(copy);
    item.append(el("span", "scan-uid", card.uid));

    item.addEventListener("click", () => selectCard(card.uid));
    list.append(item);
  }
}

function actionLabel(intent) {
  return intent === "enroll" ? "Encode to masterlist" : "Check attendance";
}

const OUTCOMES = {
  ok: {
    tone: "ok",
    title(intent) {
      return intent === "enroll"
        ? "Student encoded to the masterlist"
        : "Attendance recorded";
    },
    detail(intent, body) {
      if (intent === "enroll") {
        return body.body?.created
          ? "A new student record, card and enrollment were created."
          : "The student was enrolled in the room's course.";
      }
      const when = body.body?.attendance_status;
      return when === "late"
        ? "Recorded as Late — this tap is past the slot's late threshold."
        : when === "present"
          ? "Recorded as Present."
          : "Attendance accepted.";
    },
  },
  duplicate: {
    tone: "warn",
    title: () => "Already recorded",
    detail: () =>
      "This card is already enrolled (or already marked for this session). The second tap is ignored.",
  },
  unknown_card: {
    tone: "warn",
    title: () => "Unknown card",
    detail: () =>
      "The card has no student behind it. Encode it first, or pick a card from the wallet.",
  },
  not_enrolled: {
    tone: "warn",
    title: () => "Not enrolled",
    detail: () =>
      "The student exists but has no active enrollment in this room's course.",
  },
  no_active_mode: {
    tone: "error",
    title: () => "Room is not in a mode",
    detail: () =>
      "Start Registration or Scanning in the CATS dashboard first — the terminal cannot open a session.",
  },
  invalid_signature: {
    tone: "error",
    title: () => "Signature rejected",
    detail: () => "DEVICE_PSK on this server does not match the deployed function.",
  },
};

function describeFailure(status, body, intent, uid) {
  const result = typeof body?.result === "string" ? body.result : null;
  const known = result ? OUTCOMES[result] : null;

  if (known) {
    return {
      statusLabel: result,
      tone: known.tone,
      title: known.title(intent),
      detail: known.detail(intent, { body }),
    };
  }

  if (status >= 400) {
    const message =
      body?.error ||
      body?.message ||
      (typeof body?.raw === "string" ? body.raw.slice(0, 160) : null) ||
      `The backend answered HTTP ${status}.`;
    return {
      statusLabel: `HTTP ${status}`,
      tone: "error",
      title: status === 502 ? "Terminal could not reach the backend" : "Scan rejected",
      detail: message,
      raw: body,
    };
  }

  return {
    statusLabel: result || `HTTP ${status}`,
    tone: "warn",
    title: "Unrecognised response",
    detail: `The terminal got back ${JSON.stringify(body).slice(0, 160)} for ${uid}.`,
    raw: body,
  };
}

function renderResult({ statusLabel, tone, title, detail, raw, elapsedMs }) {
  const pill = $("resultStatus");
  pill.className = `status-pill${tone === "ok" ? " is-ok" : tone === "warn" ? " is-warn" : " is-error"}`;
  pill.textContent = statusLabel;

  $("resultTime").textContent =
    (elapsedMs === undefined ? "" : `${elapsedMs} ms · `) +
    new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  $("resultTitle").textContent = title;
  $("resultDetail").textContent = detail;
  $("resultPanel").classList.remove("is-empty");

  const wrap = $("resultRawWrap");
  if (raw === undefined) {
    setHidden(wrap, true);
  } else {
    setHidden(wrap, false);
    $("resultRaw").textContent = JSON.stringify(raw, null, 2);
  }
}

function pushLog({ intent, uid, statusLabel, tone }) {
  state.sessionLog.unshift({
    time: new Date(),
    intent: intent === "custom" ? "Custom UID" : actionLabel(intent),
    uid,
    statusLabel,
    tone,
  });

  const list = $("sessionLog");
  list.replaceChildren();
  setHidden($("emptyLog"), state.sessionLog.length > 0);

  for (const row of state.sessionLog) {
    const item = el("li", "log-row");
    item.append(
      el(
        "span",
        "log-time",
        row.time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
      )
    );
    item.append(el("span", "log-action", row.intent));
    item.append(el("span", "log-uid", row.uid));
    item.append(
      el(
        "span",
        `log-result${row.tone === "ok" ? " is-ok" : row.tone === "warn" ? " is-warn" : " is-error"}`,
        row.statusLabel
      )
    );
    list.append(item);
  }

  $("logCount").textContent = `${state.sessionLog.length} scan${
    state.sessionLog.length === 1 ? "" : "s"
  }`;
}

async function scan(intent, uidOverride, deviceMacOverride) {
  if (state.busy) return;

  const uid = uidOverride || state.selectedUid;
  if (!uid) {
    toast("Choose a virtual ID first");
    return;
  }

  const deviceMac = deviceMacOverride || state.mac;

  state.busy = true;
  $("enrollBtn").disabled = true;
  $("attendBtn").disabled = true;
  $("terminalPanel").classList.add("is-scanning");
  $("terminalMode").textContent = "scanning";
  $("terminalState").textContent = "Reading card…";
  $("terminalSub").textContent = uid;

  const started = Date.now();
  let outcome;
  try {
    const { status, body } = await api("/api/tap", {
      method: "POST",
      body: JSON.stringify({ uid, intent, deviceMac }),
    });

    if (status >= 400 && body?.error && !body?.result) {
      const failure = describeFailure(status, body, intent, uid);
      outcome = {
        statusLabel: failure.statusLabel,
        tone: failure.tone,
        title: failure.title,
        detail: failure.detail,
        raw: body,
        elapsedMs: Date.now() - started,
      };
    } else {
      const shape = describeFailure(status, body?.body ?? body, intent, uid);
      outcome = {
        ...shape,
        raw: body,
        elapsedMs: body?.elapsedMs ?? Date.now() - started,
      };
    }
  } catch (err) {
    outcome = {
      statusLabel: "Network error",
      tone: "error",
      title: "Terminal server is not answering",
      detail: `Start the terminal with “node server.mjs”. (${err.message})`,
      raw: { error: err.message },
      elapsedMs: Date.now() - started,
    };
  } finally {
    window.setTimeout(() => {
      $("terminalPanel").classList.remove("is-scanning");
    }, 550);
    state.busy = false;
  }

  renderResult(outcome);
  pushLog({
    intent: uidOverride ? "custom" : intent,
    uid,
    statusLabel: outcome.statusLabel,
    tone: outcome.tone,
  });

  if (intent === "enroll" && outcome.tone === "ok") {
    $("terminalState").textContent = "Enrolled";
    $("terminalSub").textContent = `${uid} is on the masterlist`;
  } else if (outcome.tone === "ok") {
    $("terminalState").textContent = "Present";
    $("terminalSub").textContent = uid;
  } else {
    $("terminalState").textContent = outcome.title;
    $("terminalSub").textContent = uid;
  }
  $("terminalMode").textContent = "ready";

  const presented = state.selectedUid ? cardByUid(state.selectedUid) : null;
  $("enrollBtn").disabled = !presented;
  $("attendBtn").disabled = !presented;
}

// ---------------------------------------------------------------- settings
function openSettings() {
  $("deviceMacInput").value = state.mac;
  $("pingResult").textContent = "";
  $("settingsDialog").showModal();
}

function saveMac() {
  const value = $("deviceMacInput").value.trim();
  if (!value) {
    toast("Device MAC cannot be empty");
    return;
  }
  state.mac = value;
  localStorage.setItem(MAC_STORAGE_KEY, value);
  $("deviceMacLabel").textContent = value;
  toast("Device MAC saved");
}

async function ping() {
  $("pingResult").textContent = "Testing…";
  try {
    const { body } = await api("/api/ping");
    if (body.mode === "mock") {
      $("pingResult").textContent = "Mock mode — no network call is made.";
    } else if (body.ok) {
      $("pingResult").textContent = `Backend reachable (${body.host}).`;
    } else {
      $("pingResult").textContent = `Backend not reachable at ${body.host}: ${body.error || body.status}`;
    }
  } catch (err) {
    $("pingResult").textContent = `Terminal server error: ${err.message}`;
  }
}

async function resetTerminal() {
  const confirmed = window.confirm(
    "Reset the virtual terminal?\n\nThis clears the virtual wallet and restarts at UID-0000. Dashboard sessions and database rows are not touched."
  );
  if (!confirmed) return;

  const { status, body } = await api("/api/reset", { method: "POST" });
  if (status !== 200) {
    toast("Reset failed");
    return;
  }

  state.cards = [];
  state.selectedUid = null;
  state.sessionLog = [];

  updateNextUid(body.nextUid, body.nextUidNormalized);
  renderWallet();
  renderScanList();
  setHidden($("encodeSuccess"), true);
  setHidden($("selectedCard"), true);
  $("enrollBtn").disabled = true;
  $("attendBtn").disabled = true;
  $("sessionLog").replaceChildren();
  $("logCount").textContent = "0 scans";
  setHidden($("emptyLog"), false);
  $("terminalState").textContent = "Ready to scan";
  $("terminalSub").textContent = "Choose a virtual ID to begin";
  $("resultPanel").classList.add("is-empty");
  $("resultStatus").className = "status-pill";
  $("resultStatus").textContent = "No scan yet";
  $("resultTitle").textContent = "Results appear here";
  $("resultDetail").textContent =
    "Pick a virtual ID, then choose an action. The request is signed with DEVICE_PSK on the server.";
  $("resultTime").textContent = "";
  setHidden($("resultRawWrap"), true);

  toast("Terminal reset to UID-0000");
  $("settingsDialog").close();
}

// ---------------------------------------------------------------- wiring
function wire() {
  $("tabEncode").addEventListener("click", () => showView("encode"));
  $("tabScan").addEventListener("click", () => showView("scan"));

  $("encodeForm").addEventListener("submit", submitEncode);
  for (const id of ["schoolId", "firstName", "lastName"]) {
    $(id).addEventListener("input", () => {
      encodeError("");
      updateByteHint();
    });
  }

  $("scanNowBtn").addEventListener("click", () => {
    const uid = $("encodeSuccess").dataset.uid;
    showView("scan");
    if (uid) selectCard(uid);
  });

  $("goEncodeBtn").addEventListener("click", () => showView("encode"));

  $("enrollBtn").addEventListener("click", () => scan("enroll"));
  $("attendBtn").addEventListener("click", () => scan("attend"));

  $("editMacBtn").addEventListener("click", openSettings);
  $("settingsBtn").addEventListener("click", openSettings);
  $("saveMacBtn").addEventListener("click", saveMac);
  $("pingBtn").addEventListener("click", ping);
  $("resetTerminalBtn").addEventListener("click", resetTerminal);

  $("settingsDialog").addEventListener("close", () => {
    // Discard an unsaved MAC edit; the label already shows the saved value.
    $("deviceMacInput").value = state.mac;
  });

  // Custom UID: the negative-test path (unknown card, unregistered tag).
  $("customUidForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const uid = $("customUid").value.trim();
    if (!uid) {
      toast("Type a UID to send");
      return;
    }
    const intent = $("customIntent").value === "enroll" ? "enroll" : "attend";
    scan(intent, uid);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && $("settingsDialog").open) {
      $("settingsDialog").close();
    }
  });
}

async function boot() {
  wire();
  updateByteHint();

  // Apply the view from the hash before the first paint so a deep link does
  // not flash the encode view (and screenshots settle instantly).
  if (window.location.hash.startsWith("#scan")) {
    showView("scan", false);
  } else {
    showView("encode", false);
  }

  try {
    const [config, wallet] = await Promise.all([api("/api/config"), api("/api/cards")]);
    applyConfig(config.body);
    state.cards = wallet.body.cards ?? [];
    updateNextUid(wallet.body.nextUid, wallet.body.nextUidNormalized);
    renderWallet();
    renderScanList();
    applyHash();
  } catch (err) {
    $("modeText").textContent = "Offline";
    $("modeBadge").classList.remove("is-loading");
    $("modeBadge").classList.add("is-mock");
    $("mockNoteText").textContent =
      "The terminal server is not answering. Start it with “node server.mjs”.";
    setHidden($("mockNote"), false);
    console.error(err);
  }
}

void boot();
