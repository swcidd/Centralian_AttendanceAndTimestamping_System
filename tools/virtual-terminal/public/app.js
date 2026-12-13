// CATS Virtual Terminal — browser side.
//
// Three views: encode a virtual card (three fields -> UID-0000, UID-0001, …),
// scan that card (enrol it, or record attendance), and work through the
// Formative 1 manual cases, recording each result against the case. Everything
// that touches the backend goes through this app's own server, which holds
// DEVICE_PSK and produces the same HMAC the firmware does.

const MAC_STORAGE_KEY = "cats.virtualTerminal.mac";
const FALLBACK_MAC = "AA:BB:CC:DD:EE:01";
const TEAM_LABELS = {
  "3A": "CATS Team A (Subteam 3A)",
  "3B": "CATS Team B (Subteam 3B)",
};
const GROUP_LABELS = {
  "Sessions and room modes": "Sessions & modes",
  "Live attendance": "Live attendance",
  "Tap function": "Tap function",
  "Login & roles": "Login & roles",
  "Courses": "Courses",
  "Students & enrollment": "Students & enroll",
  "Attendance history": "Attendance hist.",
};

const state = {
  config: null,
  cards: [],
  nextUid: "UID-0000",
  selectedUid: null,
  mac: FALLBACK_MAC,
  sessionLog: [],
  busy: false,
  cases: [],
  results: {},
  filters: { team: "all", group: "all", status: "all", search: "" },
  activeCase: null,
  lastOutcome: null,
  stepProgress: {},
  manualPayload: { uid: "", intent: "attend", deviceMac: "" },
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
const VIEWS = ["encode", "scan", "cases"];

function showView(name, updateHash = true) {
  for (const view of VIEWS) {
    const active = view === name;
    setHidden($(`${view}View`), !active);
    const tab = $(`tab${view[0].toUpperCase()}${view.slice(1)}`);
    tab.classList.toggle("is-active", active);
    if (active) {
      tab.setAttribute("aria-current", "page");
    } else {
      tab.removeAttribute("aria-current");
    }
  }

  if (name === "scan") {
    renderScanList();
    if (state.activeCase) renderTestCaseRunner();
  }
  if (name === "cases") renderCases();

  // replaceState (not location.hash) so this never fires hashchange.
  if (updateHash) {
    window.history.replaceState(null, "", `#${name}`);
  }
}

// Deep links: #scan, #scan?uid=UID-0000, #encode, #cases — handy for demos,
// for opening the reader straight on a card, and for linking a case.
function applyHash() {
  const raw = window.location.hash.replace(/^#/, "");
  if (!raw) return;

  const [view, query] = raw.split("?");
  if (view === "scan") {
    // Keep the deep-link hash intact (showView would rewrite it to "#scan").
    showView("scan", false);
    const uid = new URLSearchParams(query || "").get("uid");
    if (uid) selectCard(uid);
  } else if (view === "cases") {
    showView("cases", false);
    const caseId = new URLSearchParams(query || "").get("case");
    if (caseId) scrollToCase(caseId);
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
  state.lastOutcome = outcome;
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

// ---------------------------------------------------------------- view 3
function caseStatus(id) {
  return state.results[id]?.status || "pending";
}

function summarizeCases() {
  const filtered = state.cases.filter((tc) => {
    if (state.filters.team !== "all" && tc.team !== state.filters.team) return false;
    return true;
  });
  const summary = {
    total: filtered.length,
    pass: 0,
    fail: 0,
    blocked: 0,
    pending: 0,
    recorded: 0,
  };
  for (const tc of filtered) {
    const status = caseStatus(tc.id);
    if (status === "pass" || status === "fail" || status === "blocked") {
      summary[status] += 1;
      summary.recorded += 1;
    } else {
      summary.pending += 1;
    }
  }
  return summary;
}

function shortTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function caseSection(label, values, ordered = false) {
  const section = el("div", "case-section");
  section.append(el("p", "case-label", label));

  const items = (Array.isArray(values) ? values : [values]).filter(Boolean);
  if (!items.length) {
    section.append(el("p", "case-none", "—"));
    return section;
  }
  if (items.length === 1 && !ordered) {
    section.append(el("p", "case-value", items[0]));
    return section;
  }

  const list = el(ordered ? "ol" : "ul", "case-values");
  for (const item of items) list.append(el("li", null, item));
  section.append(list);
  return section;
}

function filterChip(label, active, onClick) {
  const chip = el("button", `chip${active ? " is-active" : ""}`, label);
  chip.type = "button";
  chip.setAttribute("aria-pressed", String(active));
  chip.addEventListener("click", onClick);
  return chip;
}

function renderCaseFilters() {
  // Team filter (3A / 3B / All)
  const teamBox = $("teamFilter");
  if (teamBox) {
    teamBox.replaceChildren();
    const teams = ["all", "3A", "3B"];
    for (const team of teams) {
      let count, label;
      if (team === "all") {
        count = state.cases.length;
        label = "All teams";
      } else {
        count = state.cases.filter((tc) => tc.team === team).length;
        label = TEAM_LABELS[team] || team;
      }
      teamBox.append(
        filterChip(`${label} · ${count}`, state.filters.team === team, () => {
          state.filters.team = team;
          state.filters.group = "all";
          state.filters.status = "all";
          renderCases();
        })
      );
    }
  }

  // Group filter (module) - filtered by selected team
  const groupBox = $("groupFilter");
  groupBox.replaceChildren();
  const filteredByTeam = state.cases.filter((tc) => {
    if (state.filters.team !== "all" && tc.team !== state.filters.team) return false;
    return true;
  });
  groupBox.append(
    filterChip(`All modules · ${filteredByTeam.length}`, state.filters.group === "all", () => {
      state.filters.group = "all";
      renderCases();
    })
  );
  for (const group of [...new Set(filteredByTeam.map((tc) => tc.group))]) {
    const count = filteredByTeam.filter((tc) => tc.group === group).length;
    groupBox.append(
      filterChip(`${GROUP_LABELS[group] || group} · ${count}`, state.filters.group === group, () => {
        state.filters.group = group;
        renderCases();
      })
    );
  }

  const statusBox = $("statusFilter");
  statusBox.replaceChildren();
  const summary = summarizeCases();
  const options = [
    ["all", "All", summary.total],
    ["pending", "Pending", summary.pending],
    ["pass", "Pass", summary.pass],
    ["fail", "Fail", summary.fail],
    ["blocked", "Blocked", summary.blocked],
  ];
  for (const [value, label, count] of options) {
    statusBox.append(
      filterChip(`${label} · ${count}`, state.filters.status === value, () => {
        state.filters.status = value;
        renderCases();
      })
    );
  }
}

function renderProgress() {
  const summary = summarizeCases();
  const percent = summary.total ? Math.round((summary.recorded / summary.total) * 100) : 0;
  $("progressFill").style.width = `${percent}%`;
  $("progressText").textContent =
    `${summary.recorded} / ${summary.total} recorded · ${summary.pass} pass · ` +
    `${summary.fail} fail · ${summary.blocked} blocked`;

  const bar = $("progressBar");
  bar.setAttribute("aria-valuemax", String(summary.total));
  bar.setAttribute("aria-valuenow", String(summary.recorded));
}

function currentNoteFields(id) {
  const card = document.getElementById(`case-${id}`);
  if (!card) return null;
  const actual = card.querySelector('[data-field="actual"]');
  const notes = card.querySelector('[data-field="notes"]');
  return actual && notes ? { actual: actual.value, notes: notes.value } : null;
}

// Which tap a case is about, inferred from its own text. Cases that exercise
// the dashboard's Start/Stop controls have no tap to prefill.
function prefillIntent(tc) {
  if (tc.group === "Sessions and room modes") return null;
  const text = [tc.title, ...(tc.steps || []), ...(tc.expected || [])].join(" ").toLowerCase();
  return /enrol|enroll|masterlist|student_info|registration mode/.test(text) ? "enroll" : "attend";
}

function caseUid(tc) {
  const text = [
    ...(tc.data || []),
    ...(tc.expected || []),
    ...(tc.preconditions || []),
    ...(tc.steps || []),
  ].join(" ");
  const match = text.match(/UID-\d{4}|\b(?:[0-9A-F]{6,})\b/);
  return match ? match[0] : null;
}

function showCaseBanner() {
  const tc = state.cases.find((c) => c.id === state.activeCase);
  if (!tc) {
    setHidden($("caseBanner"), true);
    return;
  }
  $("caseBannerId").textContent = tc.id;
  $("caseBannerTitle").textContent = tc.title;
  setHidden($("caseBanner"), false);
}

function scrollToCase(id) {
  const target = document.getElementById(`case-${id}`);
  if (target) target.scrollIntoView({ block: "center", behavior: "smooth" });
}

function prefillCase(id) {
  const tc = state.cases.find((c) => c.id === id);
  if (!tc) return;

  const intent = prefillIntent(tc) || "attend";
  const uid = caseUid(tc);
  const walletMatch = uid ? state.cards.find((card) => card.uid === uid) : null;

  showView("scan");
  $("customIntent").value = intent;

  if (walletMatch) {
    $("customUid").value = "";
    selectCard(walletMatch.uid);
  } else if (uid && !uid.startsWith("UID-")) {
    // A literal hex UID (DEADBEEF, …) belongs in the custom field, not a wallet card.
    $("customUid").value = uid;
    state.selectedUid = null;
    renderScanList();
    setHidden($("selectedCard"), true);
    $("enrollBtn").disabled = true;
    $("attendBtn").disabled = true;
    $("terminalState").textContent = "Custom UID staged";
    $("terminalSub").textContent = uid;
    $("terminalMode").textContent = "ready";
  } else if (state.cards.length) {
    $("customUid").value = "";
    selectCard(state.cards[0].uid);
  } else {
    $("customUid").value = uid || "DEADBEEF";
    state.selectedUid = null;
    renderScanList();
    $("terminalState").textContent = "No card encoded";
    $("terminalSub").textContent = "Encode a card, or send the custom UID";
  }

  state.activeCase = id;
  showCaseBanner();
  renderTestCaseRunner();
  toast(`${id} · ${intent === "enroll" ? "encode" : "attendance"} — tap when ready`);
}

async function saveResult(id, patch) {
  const current = state.results[id] || { status: "pending", actual: "", notes: "" };
  const payload = {
    id,
    status: patch.status ?? current.status ?? "pending",
    actual: patch.actual ?? current.actual ?? "",
    notes: patch.notes ?? current.notes ?? "",
  };

  let response;
  try {
    response = await api("/api/results", { method: "POST", body: JSON.stringify(payload) });
  } catch (err) {
    toast(`Could not save ${id}: ${err.message}`);
    return false;
  }

  if (response.status !== 200 || !response.body?.ok) {
    toast(response.body?.error || `Could not save ${id} (HTTP ${response.status}).`);
    return false;
  }

  state.results[id] = response.body.record ?? { ...payload, updatedAt: new Date().toISOString() };
  refreshCase(id);
  return true;
}

async function setCaseStatus(id, status) {
  const fields = status === "pending" ? { actual: "", notes: "" } : currentNoteFields(id) || {};
  const ok = await saveResult(id, { status, ...fields });
  if (ok) toast(`${id} → ${status}`);
}

async function recordFromBanner(status) {
  const id = state.activeCase;
  const tc = state.cases.find((c) => c.id === id);
  if (!tc) return;

  const when = new Date().toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const outcome = state.lastOutcome;
  const actual = outcome
    ? `${when} · ${outcome.statusLabel} — ${outcome.title}. ${outcome.detail}`
    : `${when} · recorded manually, no scan in this view.`;
  const fields = currentNoteFields(id) || {};

  const ok = await saveResult(id, { status, actual, notes: fields.notes ?? "" });
  if (!ok) return;

  toast(`${id} → ${status}`);
  state.activeCase = null;
  setHidden($("caseBanner"), true);
  setHidden($("testCaseRunner"), true);
  showView("cases");
  scrollToCase(id);
}

function renderCaseCard(tc) {
  const record = state.results[tc.id] || null;
  const status = record?.status || "pending";
  const card = el("article", `case-card status-${status}`);
  card.id = `case-${tc.id}`;

  const head = el("header", "case-head");
  const ident = el("div", "case-ident");
  ident.append(el("span", "case-code", tc.id));
  ident.append(el("span", "tag", tc.technique));
  ident.append(el("span", "case-req", tc.req));
  head.append(ident);

  const statusGroup = el("div", "case-status");
  statusGroup.setAttribute("role", "group");
  statusGroup.setAttribute("aria-label", `Result for ${tc.id}`);
  for (const [value, label] of [
    ["pass", "Pass"],
    ["fail", "Fail"],
    ["blocked", "Blocked"],
    ["pending", "Clear"],
  ]) {
    const button = el("button", `status-btn ${value}${status === value ? " is-active" : ""}`, label);
    button.type = "button";
    button.setAttribute("aria-pressed", String(status === value));
    button.addEventListener("click", () => setCaseStatus(tc.id, value));
    statusGroup.append(button);
  }
  head.append(statusGroup);
  card.append(head);

  card.append(el("h4", "case-title", tc.title));

  const body = el("div", "case-body");
  body.append(caseSection("Preconditions", tc.preconditions));
  body.append(caseSection("Steps", tc.steps, true));
  body.append(caseSection("Test data", tc.data));
  body.append(caseSection("Expected", tc.expected));
  card.append(body);

  const hasNote = Boolean(record?.actual || record?.notes);
  const notes = el("details", "case-notes");
  if (hasNote) notes.open = true;
  notes.append(el("summary", null, hasNote ? "Actual result & notes" : "Add actual result"));

  const actual = el("textarea");
  actual.rows = 2;
  actual.placeholder = "What actually happened";
  actual.dataset.field = "actual";
  actual.value = record?.actual || "";
  actual.setAttribute("aria-label", `Actual result for ${tc.id}`);

  const noteField = el("textarea");
  noteField.rows = 2;
  noteField.placeholder = "Notes, screenshot name, bug id";
  noteField.dataset.field = "notes";
  noteField.value = record?.notes || "";
  noteField.setAttribute("aria-label", `Notes for ${tc.id}`);

  const actions = el("div", "case-note-actions");
  const save = el("button", "button ghost small", "Save note");
  save.type = "button";
  save.addEventListener("click", () => saveResult(tc.id, { actual: actual.value, notes: noteField.value }));
  actions.append(save);

  notes.append(actual, noteField, actions);
  card.append(notes);

  const foot = el("footer", "case-foot");
  const intent = prefillIntent(tc);
  if (intent) {
    const prefill = el("button", "button ghost small", `Prefill tap · ${intent}`);
    prefill.type = "button";
    prefill.addEventListener("click", () => prefillCase(tc.id));
    foot.append(prefill);
  } else {
    foot.append(el("span", "case-hint", "Dashboard action — run it in CATS, then record the result here."));
  }
  const recorded = record && record.status !== "pending";
  foot.append(el("span", "case-updated", recorded ? `Updated ${shortTime(record.updatedAt)}` : "Not run"));
  card.append(foot);

  return card;
}

function renderCases() {
  renderCaseFilters();
  renderProgress();

  const list = $("caseList");
  list.replaceChildren();

  const search = state.filters.search.trim().toLowerCase();
  const visible = state.cases.filter((tc) => {
    if (state.filters.team !== "all" && tc.team !== state.filters.team) return false;
    if (state.filters.group !== "all" && tc.group !== state.filters.group) return false;
    if (state.filters.status !== "all" && caseStatus(tc.id) !== state.filters.status) return false;
    if (search) {
      const haystack = [
        tc.id,
        tc.title,
        tc.group,
        tc.req,
        tc.technique,
        ...(tc.steps || []),
        ...(tc.expected || []),
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });

  setHidden($("casesEmpty"), state.cases.length > 0);
  setHidden($("casesFilteredOut"), state.cases.length === 0 || visible.length > 0);

  for (const tc of visible) list.append(renderCaseCard(tc));
}

// Re-render one card in place so notes typed in other cards are not lost.
function refreshCase(id) {
  const tc = state.cases.find((c) => c.id === id);
  const current = document.getElementById(`case-${id}`);
  const search = state.filters.search.trim().toLowerCase();
  let matchesSearch = true;
  if (search) {
    const haystack = [
      tc?.id,
      tc?.title,
      tc?.group,
      tc?.req,
      tc?.technique,
      ...(tc?.steps || []),
      ...(tc?.expected || []),
    ]
      .join(" ")
      .toLowerCase();
    matchesSearch = haystack.includes(search);
  }
  const filteredOut =
    (state.filters.team !== "all" && tc?.team !== state.filters.team) ||
    (state.filters.status !== "all" && caseStatus(id) !== state.filters.status) ||
    (state.filters.group !== "all" && tc?.group !== state.filters.group) ||
    !matchesSearch;

  if (!tc || !current || filteredOut) {
    renderCases();
    return;
  }

  current.replaceWith(renderCaseCard(tc));
  renderCaseFilters();
  renderProgress();
}

// ---------------------------------------------------------------- test case runner

// Build the default manual payload from a case's test data / UID hints.
function defaultPayloadForCase(tc) {
  // Some cases are about the device or the mode, not the card, so their test
  // data carries no UID. Fall back to the encoded wallet card, then to the
  // seed card, so the send buttons stay usable without hand-editing.
  const uid =
    caseUid(tc) ||
    (state.cards.length ? state.cards[0].uid : "") ||
    "A1B2C3D4";
  const intent = prefillIntent(tc) || "attend";
  return { uid, intent, deviceMac: state.mac };
}

function initManualPayload(tc) {
  state.manualPayload = defaultPayloadForCase(tc);
  $("manualPayload").value = JSON.stringify(state.manualPayload, null, 2);
  $("payloadError").textContent = "";
  setHidden($("payloadError"), true);
}

function renderTestCaseRunner() {
  const runner = $("testCaseRunner");
  const tc = state.cases.find((c) => c.id === state.activeCase);
  if (!tc) {
    setHidden(runner, true);
    return;
  }
  setHidden(runner, false);

  // Meta
  $("runnerCaseId").textContent = tc.id;
  $("runnerCaseReq").textContent = tc.req;
  $("runnerCaseTechnique").textContent = tc.technique;
  $("runnerCaseTitle").textContent = tc.title;

  const record = state.results[tc.id] || null;
  const status = record ? record.status : "pending";
  const statusPill = $("runnerCaseStatus");
  statusPill.textContent =
    status.charAt(0).toUpperCase() + status.slice(1);
  statusPill.className = `status-pill${
    status === "pass" ? " is-ok" : status === "fail" ? " is-warn" : status === "blocked" ? " is-error" : ""
  }`;

  // Preconditions
  const preList = $("runnerPreconditions");
  preList.replaceChildren();
  for (const p of tc.preconditions) preList.append(el("li", null, p));

  // Steps with checkboxes
  const stepList = $("runnerSteps");
  stepList.replaceChildren();
  const done = new Set(state.stepProgress[tc.id] || []);
  tc.steps.forEach((step, i) => {
    const item = el("li", "runner-step-item");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = done.has(i);
    cb.id = `runner-step-${tc.id}-${i}`;
    cb.addEventListener("change", () => toggleStep(tc.id, i, cb.checked));
    item.append(cb);
    const label = el("label", null, step);
    label.htmlFor = cb.id;
    item.append(label);
    stepList.append(item);
  });

  // Test data
  const dataList = $("runnerTestData");
  dataList.replaceChildren();
  for (const d of tc.data) dataList.append(el("li", null, d));

  // Expected result
  const expList = $("runnerExpected");
  expList.replaceChildren();
  for (const e of tc.expected) expList.append(el("li", null, e));

  // Payload editor
  initManualPayload(tc);
}

function toggleStep(caseId, stepIndex, checked) {
  if (!state.stepProgress[caseId]) state.stepProgress[caseId] = [];
  const steps = state.stepProgress[caseId];
  if (checked && !steps.includes(stepIndex)) steps.push(stepIndex);
  if (!checked) {
    const pos = steps.indexOf(stepIndex);
    if (pos >= 0) steps.splice(pos, 1);
  }
  renderTestCaseRunner();
}

async function sendManualTap(intent) {
  const input = $("manualPayload").value.trim();
  let payload;
  try {
    payload = JSON.parse(input);
  } catch (err) {
    $("payloadError").textContent = `Invalid JSON: ${err.message}`;
    setHidden($("payloadError"), false);
    return;
  }
  payload.intent = intent;
  if (!payload.uid) {
    $("payloadError").textContent = "uid is required.";
    setHidden($("payloadError"), false);
    return;
  }
  if (!payload.deviceMac) payload.deviceMac = state.mac;

  state.manualPayload = payload;
  $("payloadError").textContent = "";
  setHidden($("payloadError"), true);

  // Reuse the existing scan() flow with the manual payload values.
  await scan(intent, payload.uid, payload.deviceMac);
}

function resetManualPayload() {
  const tc = state.cases.find((c) => c.id === state.activeCase);
  if (!tc) return;
  initManualPayload(tc);
}

function closeRunner() {
  state.activeCase = null;
  setHidden($("testCaseRunner"), true);
  setHidden($("caseBanner"), true);
  renderCases();
}

// ---------------------------------------------------------------- settings
function csvCell(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function downloadText(name, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = el("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportResults(format) {
  if (!state.cases.length) {
    toast("No cases to export");
    return;
  }

  const summary = summarizeCases();
  const rows = state.cases.map((tc) => {
    const record = state.results[tc.id] || {};
    return {
      id: tc.id,
      team: tc.team,
      req: tc.req,
      technique: tc.technique,
      group: tc.group,
      title: tc.title,
      status: record.status || "pending",
      actual: record.actual || "",
      notes: record.notes || "",
      updatedAt: record.updatedAt || "",
    };
  });

  if (format === "json") {
    downloadText(
      "cats-f1-results.json",
      JSON.stringify(
        { generated: new Date().toISOString(), source: "CATS virtual terminal", summary, cases: rows },
        null,
        2
      ) + "\n",
      "application/json"
    );
    toast(`${rows.length} cases exported`);
    return;
  }

  const columns = ["id", "team", "req", "technique", "group", "title", "status", "actual", "notes", "updatedAt"];
  const csv = [columns, ...rows.map((row) => columns.map((column) => row[column]))]
    .map((cells) => cells.map(csvCell).join(","))
    .join("\r\n");
  downloadText("cats-f1-results.csv", `\uFEFF${csv}\r\n`, "text/csv;charset=utf-8");
  toast(`${rows.length} cases exported`);
}

async function resetResults() {
  const confirmed = window.confirm(
    "Clear every recorded test result?\n\nThe 44 cases stay, but all statuses, actual results and notes are deleted."
  );
  if (!confirmed) return;

  const { status } = await api("/api/results/reset", { method: "POST" });
  if (status !== 200) {
    toast("Could not clear the results");
    return;
  }
  state.results = {};
  renderCases();
  toast("Test results cleared");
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
  $("tabCases").addEventListener("click", () => showView("cases"));

  $("exportJsonBtn").addEventListener("click", () => exportResults("json"));
  $("exportCsvBtn").addEventListener("click", () => exportResults("csv"));
  $("resetResultsBtn").addEventListener("click", resetResults);

  const searchInput = $("caseSearch");
  const searchClear = $("caseSearchClear");
  function toggleSearchClear() {
    searchClear.classList.toggle("is-hidden", !searchInput.value.trim());
  }
  searchInput.addEventListener("input", () => {
    state.filters.search = searchInput.value;
    toggleSearchClear();
    renderCases();
  });
  searchClear.addEventListener("click", () => {
    searchInput.value = "";
    state.filters.search = "";
    toggleSearchClear();
    renderCases();
    searchInput.focus();
  });
  toggleSearchClear();

  $("casePassBtn").addEventListener("click", () => recordFromBanner("pass"));
  $("caseFailBtn").addEventListener("click", () => recordFromBanner("fail"));
  $("caseBlockedBtn").addEventListener("click", () => recordFromBanner("blocked"));
  $("caseClearBtn").addEventListener("click", () => {
    state.activeCase = null;
    setHidden($("caseBanner"), true);
    setHidden($("testCaseRunner"), true);
  });

  $("closeRunnerBtn").addEventListener("click", closeRunner);
  $("sendEnrollBtn").addEventListener("click", () => sendManualTap("enroll"));
  $("sendAttendBtn").addEventListener("click", () => sendManualTap("attend"));
  $("resetPayloadBtn").addEventListener("click", resetManualPayload);
  $("copyDataBtn").addEventListener("click", () => {
    const tc = state.cases.find((c) => c.id === state.activeCase);
    if (!tc) return;
    const payload = { ...defaultPayloadForCase(tc) };
    // Merge test data values that look like key=value into the payload.
    for (const d of tc.data) {
      const m = d.match(/^(\w+)\s*[:=]\s*(.+)$/);
      if (m) payload[m[1].trim()] = m[2].trim();
    }
    state.manualPayload = payload;
    $("manualPayload").value = JSON.stringify(state.manualPayload, null, 2);
    $("payloadError").textContent = "";
    setHidden($("payloadError"), true);
  });
  $("manualPayload").addEventListener("input", () => {
    $("payloadError").textContent = "";
    setHidden($("payloadError"), true);
  });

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
  } else if (window.location.hash.startsWith("#cases")) {
    showView("cases", false);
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
  } catch (err) {
    $("modeText").textContent = "Offline";
    $("modeBadge").classList.remove("is-loading");
    $("modeBadge").classList.add("is-mock");
    $("mockNoteText").textContent =
      "The terminal server is not answering. Start it with “node server.mjs”.";
    setHidden($("mockNote"), false);
    console.error(err);
  }

  try {
    const [caseFile, resultFile] = await Promise.all([api("/testcases.json"), api("/api/results")]);
    state.cases = Array.isArray(caseFile.body?.cases) ? caseFile.body.cases : [];
    state.results = resultFile.body?.results ?? {};
  } catch (err) {
    console.error(err);
    toast("Test cases could not load");
  }

  renderCases();
  applyHash();
}

void boot();
