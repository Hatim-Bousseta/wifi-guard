"use strict";

const REFRESH_MS = 5000;
const $ = (id) => document.getElementById(id);
const csrf = document.querySelector("meta[name=csrf]").content;
let data = null;          // last answer from /api/overview
let settingsDirty = false; // do not overwrite the form while the user edits it
let changes = 0;          // goes up when an action starts and ends, to spot outdated refreshes
let lastAction = Promise.resolve(); // actions are sent one after another

/* ---------- server ---------- */

async function api(path, body) {
  const before = changes;
  const options = body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
    body: JSON.stringify(body),
  };
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error("Cannot reach the Raspberry Pi. The information below may be out of date.");
  }
  if (response.status === 401) {
    location.href = "/login";
    throw new Error("Please log in again.");
  }
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error || "Something went wrong on the server.");
  // A refresh that overlapped an action may hold the old state: skip it.
  if (body === undefined && before !== changes) return;
  data = answer;
  render();
}

function act(path, body) {
  const result = lastAction.then(async () => {
    changes++;
    try {
      await api(path, body);
    } finally {
      changes++;
    }
  });
  lastAction = result.catch(() => {});
  return result;
}

function showError(error) {
  $("error").textContent = error ? error.message : "";
  $("error").hidden = !error;
}

function toast(message, kind = "") {
  const node = el("div", `toast ${kind}`, message);
  $("toasts").append(node);
  setTimeout(() => node.classList.add("leaving"), 4200);
  setTimeout(() => node.remove(), 4600);
}

async function run(path, body, button, message) {
  if (button) button.disabled = true;
  try {
    await act(path, body);
    showError(null);
    if (message) toast(message);
    return true;
  } catch (error) {
    showError(error);
    return false;
  } finally {
    if (button) button.disabled = false;
  }
}

/* ---------- small helpers ---------- */

// Device names come from the network, so text is only ever set with textContent.
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function svg(tag, attributes, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

const ICONS = {
  ok: "M3 8.5l3.2 3.2L13 4.8",
  bad: "M8 2.5v7M8 12.4v.6",
  neutral: "M3.5 8h9",
};

function state(kind, text) {
  const icon = svg("svg", { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor",
    "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" });
  icon.append(svg("path", { d: ICONS[kind] }));
  return el("span", `state ${kind}`, icon, text);
}

function ago(timestamp) {
  if (!timestamp) return "Never";
  const s = Math.max(0, data.now - timestamp);
  if (s < 60) return s < 10 ? "Just now" : `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(timestamp * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

const dateTime = (t) => new Date(t * 1000).toLocaleString("en-GB",
  { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const deviceName = (d) => d.name || d.hostname || "Unnamed device";
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function button(text, key, onClick) {
  const node = el("button", "", text);
  node.dataset.key = key;
  node.addEventListener("click", () => onClick(node));
  return node;
}

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const EASE = "cubic-bezier(.2, .8, .2, 1)";

// Replace the rows but keep keyboard focus on the same button.
// Rows that moved slide to their new place, and new rows fade in.
function setRows(tbody, rows) {
  const before = new Map([...tbody.rows].map((r) => [r.dataset.row, r.getBoundingClientRect().top]));
  const key = tbody.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  tbody.replaceChildren(...rows);
  if (key) [...tbody.querySelectorAll("button")].find((b) => b.dataset.key === key)?.focus({ preventScroll: true });
  if (calm.matches) return;
  rows.forEach((row, i) => {
    const old = before.get(row.dataset.row);
    if (old === undefined) {
      row.animate([{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }],
        { duration: 450, delay: before.size ? 0 : Math.min(i, 10) * 45, easing: EASE, fill: "backwards" });
      return;
    }
    const distance = old - row.getBoundingClientRect().top;
    if (Math.abs(distance) > 1) {
      row.animate([{ transform: `translateY(${distance}px)` }, { transform: "none" }],
        { duration: 550, easing: EASE });
    }
  });
}

function tableRow(key, ...cells) {
  const row = el("tr", "", ...cells);
  row.dataset.row = key;
  return row;
}

// Count up or down to a new value.
function setNumber(id, value) {
  const node = $(id);
  const from = Number(node.dataset.value || 0);
  if (node.dataset.value === String(value)) return;
  node.dataset.value = value;
  const done = () => { if (node.dataset.value === String(value)) node.textContent = value; };
  if (calm.matches || document.hidden) return done();
  const start = performance.now(), length = 700;
  const step = (now) => {
    if (node.dataset.value !== String(value)) return;
    const part = Math.min(1, Math.max(0, (now - start) / length));
    node.textContent = Math.round(from + (value - from) * (1 - (1 - part) ** 3));
    if (part < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  setTimeout(done, length + 50); // in case the browser paused the animation
}

/* ---------- rendering ---------- */

let knownAlerts = null; // ids already seen, to announce only new ones

function announceAlerts() {
  const fresh = knownAlerts
    ? data.alerts.filter((a) => a.status === "open" && !knownAlerts.has(a.id)) : [];
  knownAlerts = new Set(data.alerts.map((a) => a.id));
  if (!fresh.length) return;
  for (const a of fresh) toast(`Unknown device connected: ${deviceName(a)}`, "bad");
  Field.waveFrom($("map"), "bad", 1.6);
  $("status").classList.add("impact");
  setTimeout(() => $("status").classList.remove("impact"), 1100);
}

// While the buzzer sounds, each intruder sends out red waves. Silencing it calms the screen.
setInterval(() => {
  if (!data?.alarm.buzzer || document.hidden) return;
  for (const node of NetworkMap.nodes.values()) {
    if (!node.device.trusted) Field.waveFrom(node.dot, "bad", 0.8);
  }
}, 2300);

// Write the headline letter by letter. Screen readers get the plain sentence.
function setHeadline(text) {
  const node = $("headline");
  if (node.dataset.text === text) return;
  node.dataset.text = text;
  if (calm.matches) { node.textContent = text; return; }
  let i = 0;
  const words = text.split(" ").map((word) => el("span", "word", ...[...word].map((letter) => {
    const span = el("span", "letter", letter);
    span.style.animationDelay = `${i++ * 22}ms`;
    return span;
  })));
  const visual = el("span", "", ...words.flatMap((word, n) => (n ? [" ", word] : [word])));
  visual.setAttribute("aria-hidden", "true");
  node.replaceChildren(el("span", "sr", text), visual);
}

function render() {
  renderStatus();
  NetworkMap.update(data);
  announceAlerts();
  renderDevices();
  renderAlerts();
  renderDetails();
  renderChart();
  if (!settingsDirty) {
    $("interval").value = data.settings.scan_interval;
    $("buzzer").checked = data.settings.buzzer_enabled;
  }
}

function setText(id, text) { // only touch the page on change, so screen readers stay quiet
  if ($(id).textContent !== text) $(id).textContent = text;
}

function renderStatus() {
  const open = data.alerts.filter((a) => a.status === "open");
  const { alarm, monitor } = data;
  let headline, subline;
  if (open.length) {
    headline = open.length === 1 ? "An unknown device connected" : `${open.length} unknown devices connected`;
    subline = alarm.buzzer ? "The buzzer is on. Trust the device or dismiss the alert below."
      : "The buzzer is silent. Trust the device or dismiss the alert below.";
  } else if (alarm.red) {
    headline = "Testing the alarm";
    subline = "The red LED and buzzer stay on for a few seconds.";
  } else if (!monitor.running) {
    headline = "Monitoring is not running";
    subline = "No recent scan, so new devices will not be detected. Check the scanner on the Raspberry Pi.";
  } else {
    headline = "No open alerts";
    subline = "Your network is being monitored.";
  }
  if (open.length && !monitor.running) subline += " Warning: the scanner has stopped.";
  setHeadline(headline);
  setText("subline", subline);
  $("status").classList.toggle("alarm", alarm.red);
  $("led-red").classList.toggle("on", alarm.red);
  $("led-green").classList.toggle("on", alarm.green);
  $("silence").hidden = !(alarm.buzzer && open.length);
  document.title = open.length ? `(${open.length}) Wi-Fi Guard` : "Wi-Fi Guard";

  setNumber("stat-online", data.stats.online);
  setNumber("stat-trusted", data.stats.trusted);
  setNumber("stat-unknown", data.stats.unknown);
  setText("stat-scan", ago(monitor.last_scan));
}

function deviceCell(d, kind) {
  const open = button(deviceName(d), `open-${d.id || d.mac}`, () => openDetails(d.mac));
  open.className = "main link";
  const names = el("div", "", open);
  if (d.name && d.hostname && d.name !== d.hostname) names.append(el("span", "sub", d.hostname));
  const icon = svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
  icon.append(svg("path", { d: deviceIconPath(d) }));
  return el("td", "", el("div", `device ${kind}`, icon, names));
}

function addressCell(d) {
  const cell = el("td", "", el("span", "nowrap", d.ip || "–"), el("span", "sub mac", d.mac));
  if (d.random_mac) {
    const note = el("span", "sub", "Private address");
    note.title = "This device made up its address. Phones do this for privacy, and it can change.";
    cell.append(note);
  }
  return cell;
}

function renderDevices() {
  const text = $("search").value.trim().toLowerCase();
  const show = $("filter").querySelector(":checked").value;
  const shown = data.devices.filter((d) =>
    (show === "all" || (show === "online" && d.online) || (show === "trusted" && d.trusted)
      || (show === "unknown" && !d.trusted))
    && `${d.name} ${d.hostname} ${d.ip} ${d.mac}`.toLowerCase().includes(text));
  setRows($("devices"), shown.map((d) => tableRow(d.mac,
    deviceCell(d, d.trusted ? "" : "untrusted"),
    addressCell(d),
    el("td", "nowrap", d.online ? "Online" : ago(d.last_seen)),
    el("td", "", d.trusted ? state("ok", "Trusted") : state("bad", "Unknown")),
    el("td", "", d.trusted
      ? button("Remove trust", `untrust-${d.mac}`, (b) => run(`/api/devices/${d.mac}/untrust`, {}, b, `${deviceName(d)} is no longer trusted.`))
      : button("Trust", `trust-${d.mac}`, () => askTrust(d))),
  )));
  $("no-devices").hidden = shown.length > 0;
  setText("no-devices", data.devices.length ? "No device matches this search."
    : "No devices yet. They appear here after the first scan.");
}

for (const id of ["search", "filter"]) $(id).addEventListener("input", () => { if (data) renderDevices(); });

function renderAlerts() {
  const states = {
    open: () => state("bad", "Open"),
    trusted: () => state("ok", "Trusted"),
    dismissed: () => state("neutral", "Dismissed"),
  };
  setRows($("alerts"), data.alerts.map((a) => tableRow(a.id,
    deviceCell(a, { open: "untrusted", dismissed: "neutral", trusted: "" }[a.status]),
    addressCell(a),
    el("td", "nowrap", dateTime(a.created_at)),
    el("td", "", states[a.status]()),
    a.status === "open"
      ? el("td", "", button("Dismiss", `dismiss-${a.id}`, (b) => run(`/api/alerts/${a.id}/dismiss`, {}, b, "Alert dismissed.")))
      : el("td"),
  )));
  $("no-alerts").hidden = data.alerts.length > 0;
}

/* ---------- chart ---------- */

let drawn = "";

function renderChart() {
  const box = $("chart");
  const days = data.alerts_per_day;
  const width = box.clientWidth, height = box.clientHeight;
  const signature = JSON.stringify([days, width]);
  if (!width || signature === drawn) return;
  const first = !drawn;
  drawn = signature;

  const label = (day) => new Date(`${day}T12:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const left = 24, right = 4, top = 26, bottom = 24;
  const max = Math.max(...days.map((d) => d.count));
  // Whole-number ticks: 0, half and top, always even above 1.
  const step = Math.max(1, Math.ceil(max / 2));
  const topValue = step * 2;
  const y = (v) => height - bottom - (v / topValue) * (height - top - bottom);
  const slot = (width - left - right) / days.length;
  const barWidth = Math.min(24, slot - 4);

  const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "group",
    "aria-label": `Alerts per day, last ${days.length} days` });
  for (const v of [0, step, topValue]) {
    root.append(svg("line", { x1: left, x2: width - right, y1: y(v), y2: y(v), class: v ? "grid" : "axis" }));
    root.append(svg("text", { x: left - 8, y: y(v) + 4, "text-anchor": "end" }, v));
  }
  const tip = el("div", "tip");
  tip.hidden = true;
  days.forEach((d, i) => {
    const x = left + i * slot, center = x + slot / 2;
    if (d.count) {
      const x0 = center - barWidth / 2, x1 = center + barWidth / 2, y0 = y(0), y1 = y(d.count);
      const r = Math.min(4, barWidth / 2);
      const bar = svg("path", { class: first ? "bar grow" : "bar",
        d: `M${x0} ${y0}V${y1 + r}Q${x0} ${y1} ${x0 + r} ${y1}H${x1 - r}Q${x1} ${y1} ${x1} ${y1 + r}V${y0}Z` });
      bar.style.animationDelay = `${i * 35}ms`;
      root.append(bar);
    }
    const text = `${label(d.day)}: ${plural(d.count, "alert")}`;
    const hit = svg("rect", { class: "hit", x, y: top, width: slot, height: height - top - bottom,
      tabindex: 0, role: "img", "aria-label": text });
    const show = () => {
      tip.textContent = text;
      tip.hidden = false;
      const half = tip.offsetWidth / 2;
      tip.style.left = `${Math.min(Math.max(center - half, 0), width - 2 * half)}px`;
    };
    const hide = () => { tip.hidden = true; };
    hit.addEventListener("pointerenter", show);
    hit.addEventListener("pointerleave", hide);
    hit.addEventListener("focus", show);
    hit.addEventListener("blur", hide);
    root.append(hit);
  });
  root.append(svg("text", { x: left, y: height - 6 }, label(days[0].day)));
  root.append(svg("text", { x: width - right, y: height - 6, "text-anchor": "end" }, "Today"));
  box.replaceChildren(root, tip);

  $("chart-table").replaceChildren(...[...days].reverse().map((d) =>
    el("tr", "", el("td", "", label(d.day)), el("td", "num", String(d.count)))));
}

/* ---------- actions ---------- */

let trusting = null;

Field.start($("field"));
NetworkMap.start($("map"), (device) => openDetails(device.mac));

/* ---------- device details ---------- */

let detailsMac = null;

function openDetails(mac) {
  detailsMac = mac;
  renderDetails();
  if (!$("device-dialog").open) $("device-dialog").showModal();
}

function renderDetails() {
  const d = data.devices.find((device) => device.mac === detailsMac);
  if (!d) return;
  const icon = svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
  icon.append(svg("path", { d: deviceIconPath(d) }));
  $("device-icon").replaceChildren(icon);
  $("device-icon").className = d.trusted ? "big-icon" : "big-icon untrusted";
  setText("device-title", deviceName(d));
  $("device-state").replaceChildren(d.trusted ? state("ok", "Trusted") : state("bad", "Unknown"));
  const facts = [
    ["Now", d.online ? "Online" : "Offline"],
    ["IP address", d.ip || "–"],
    ["MAC address", d.mac],
    ["Network name", d.hostname || "Not given"],
    ["First seen", dateTime(d.first_seen)],
    [d.online ? "Connected since" : "Last seen", dateTime(d.online ? d.connected_at : d.last_seen)],
  ];
  if (d.random_mac) facts.push(["Address type", "Private: it may change"]);
  $("device-facts").replaceChildren(...facts.map(([name, value]) => el("div", "", el("dt", "", name), el("dd", "", value))));
  setText("device-action", d.trusted ? "Remove trust" : "Trust this device");
  $("device-action").className = d.trusted ? "" : "primary";
  const alerts = data.alerts.filter((a) => a.mac === d.mac);
  const words = { open: "Open", trusted: "Closed: trusted", dismissed: "Dismissed" };
  $("device-alerts").replaceChildren(...(alerts.length
    ? alerts.map((a) => el("li", a.status, el("span", "", dateTime(a.created_at)), el("span", "muted", words[a.status])))
    : [el("li", "none", "No recent alerts.")]));
}

$("device-action").addEventListener("click", (e) => {
  const d = data.devices.find((device) => device.mac === detailsMac);
  if (d.trusted) return run(`/api/devices/${d.mac}/untrust`, {}, e.currentTarget, `${deviceName(d)} is no longer trusted.`);
  $("device-dialog").close();
  askTrust(d);
});
$("device-close").addEventListener("click", () => $("device-dialog").close());
$("device-dialog").addEventListener("click", (e) => { // a click beside the panel closes it
  if (e.target === e.currentTarget && e.clientX < e.currentTarget.getBoundingClientRect().left) e.currentTarget.close();
});

/* ---------- live view: the map in full screen ---------- */

function setLive(on) {
  document.body.classList.toggle("live", on);
  $("live").textContent = on ? "Exit live view" : "Live view";
  if (on) scrollTo(0, 0);
}

$("live").addEventListener("click", async () => {
  const on = !document.body.classList.contains("live");
  setLive(on);
  try {
    if (on) await document.documentElement.requestFullscreen();
    else if (document.fullscreenElement) await document.exitFullscreen();
  } catch { /* full screen refused: the large view still works in the window */ }
});
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) setLive(false); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !document.querySelector("dialog[open]") && !document.fullscreenElement) setLive(false);
});

/* ---------- panels rise the first time they come into view ---------- */

const entrance = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    entrance.unobserve(target);
    target.animate([{ opacity: 0, transform: "translateY(46px)" }, { opacity: 1, transform: "none" }],
      { duration: 700, easing: EASE });
  }
});
if (!calm.matches) document.querySelectorAll(".panel").forEach((panel) => entrance.observe(panel));

/* ---------- mouse effects ---------- */

if (matchMedia("(hover: hover)").matches && !calm.matches) {
  const tilt = document.querySelector(".tilt");
  $("status").addEventListener("pointermove", (e) => {
    const box = tilt.getBoundingClientRect();
    const x = (e.clientX - box.left - box.width / 2) / innerWidth, y = (e.clientY - box.top - box.height / 2) / innerHeight;
    tilt.style.transform = `perspective(900px) rotateY(${x * 24}deg) rotateX(${-y * 24}deg)`;
  });
  $("status").addEventListener("pointerleave", () => { tilt.style.transform = ""; });
  for (const panel of document.querySelectorAll(".panel")) {
    panel.addEventListener("pointermove", (e) => {
      const box = panel.getBoundingClientRect();
      panel.style.setProperty("--x", `${e.clientX - box.left}px`);
      panel.style.setProperty("--y", `${e.clientY - box.top}px`);
    });
  }
}

function askTrust(device) {
  trusting = device.mac;
  $("trust-device").textContent = `${deviceName(device)}, ${device.ip || "no IP"}, ${device.mac}`;
  $("trust-name").value = device.name || device.hostname.slice(0, 40);
  $("trust-dialog").showModal();
  $("trust-name").select();
}

$("trust-dialog").addEventListener("submit", (e) => {
  if (e.submitter?.value === "trust") {
    run(`/api/devices/${trusting}/trust`, { name: $("trust-name").value }, null, "Device trusted.");
  }
});

$("silence").addEventListener("click", (e) => run("/api/alarm/silence", {}, e.currentTarget, "Buzzer silenced."));

$("test").addEventListener("click", async (e) => {
  if (await run("/api/alarm/test", {}, e.currentTarget)) setTimeout(refresh, 5500);
});

$("settings").addEventListener("input", () => {
  settingsDirty = true;
});

$("settings").addEventListener("submit", async (e) => {
  e.preventDefault();
  const saved = await run("/api/settings", {
    scan_interval: Number($("interval").value),
    buzzer_enabled: $("buzzer").checked,
  }, e.submitter, "Settings saved.");
  if (saved) settingsDirty = false;
});

/* ---------- live refresh ---------- */

let refreshFailed = false;

async function refresh() {
  try {
    await api("/api/overview");
    if (refreshFailed) showError(null); // keep errors from user actions on screen
    refreshFailed = false;
  } catch (error) {
    refreshFailed = true;
    showError(error);
  }
}

async function loop() {
  if (!document.hidden) await refresh();
  setTimeout(loop, REFRESH_MS);
}

document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
new ResizeObserver(() => { if (data) renderChart(); }).observe($("chart"));
loop();
