"use strict";
/* The live network map. The Raspberry Pi is in the middle, trusted devices sit on
   the inner ring and unknown ones on the outer ring. The arc around the Pi fills up
   until the next scan, and a wave goes out each time a scan really happens. */

const MAP_CENTER = 230;
const RING = { trusted: 108, unknown: 176 };
const MAX_PER_RING = 14;

// 24 x 24 line icons, chosen from the device's name.
const DEVICE_ICONS = [
  [/router|gateway|livebox|freebox|box$/i, "M4 14h16v5H4zM8 16.5h.01M12 16.5h.01M8 14V7M16 14V7M10.5 9.5a2 2 0 0 1 3 0"],
  [/phone|android|galaxy|pixel|redmi/i, "M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2"],
  [/laptop|macbook|notebook|desktop|pc\b/i, "M6 5h12a1 1 0 0 1 1 1v9H5V6a1 1 0 0 1 1-1zM3 19h18"],
  [/tv|chromecast|screen/i, "M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM9 20h6"],
  [/raspberry|esp|arduino|lamp|plug|sensor/i, "M7 7h10v10H7zM10 7V4M14 7V4M10 20v-3M14 20v-3M7 10H4M7 14H4M20 10h-3M20 14h-3"],
];
const OTHER_ICON = "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM9.8 9.8a2.3 2.3 0 1 1 3.3 2.1c-.7.4-1.1.8-1.1 1.6M12 16.3v.01";

function deviceIconPath(d) {
  const text = `${d.name} ${d.hostname}`.trim();
  return (DEVICE_ICONS.find(([pattern]) => pattern.test(text)) || [0, OTHER_ICON])[1];
}

const NetworkMap = {
  nodes: new Map(),  // mac -> parts of the drawing
  lastScan: null,

  start(container, onSelect) {
    this.onSelect = onSelect;
    const size = MAP_CENTER * 2;
    this.svg = svg("svg", { viewBox: `0 0 ${size} ${size}`, role: "group", "aria-label": "Map of connected devices" });
    this.stage = svg("g", { transform: `translate(${MAP_CENTER} ${MAP_CENTER})` });
    this.waves = svg("g", {});
    this.layer = svg("g", {});
    const hub = svg("g", { class: "hub" });
    this.progress = svg("circle", { r: 38, class: "hub-progress", pathLength: 1, transform: "rotate(-90)" });
    const icon = svg("path", { d: "M-13 -4a19 19 0 0 1 26 0M-8 2a11.500 11.500 0 0 1 16 0M0 9v.01", class: "hub-icon" });
    hub.append(svg("circle", { r: 38, class: "hub-body" }), this.progress, icon);
    this.stage.append(
      svg("circle", { r: RING.unknown, class: "orbit outer" }),
      svg("circle", { r: RING.trusted, class: "orbit" }),
      this.waves, this.layer, hub);
    this.svg.append(this.stage);
    container.replaceChildren(this.svg);
    setInterval(() => this.tick(), 1000);
  },

  update(data) {
    this.clockOffset = data.now - Date.now() / 1000;
    this.interval = data.settings.scan_interval;
    this.running = data.monitor.running;
    this.svg.classList.toggle("stopped", !this.running);

    const online = data.devices.filter((d) => d.online).sort((a, b) => a.mac.localeCompare(b.mac));
    const visible = new Set();
    for (const trusted of [true, false]) {
      const ring = online.filter((d) => d.trusted === trusted).slice(0, MAX_PER_RING);
      ring.forEach((d, i) => {
        visible.add(d.mac);
        const angle = (trusted ? -90 : -48) + (360 / ring.length) * i;
        this.place(d, angle, trusted ? RING.trusted : RING.unknown, ring.length > 8);
      });
    }
    for (const [mac, node] of this.nodes) {
      if (visible.has(mac)) continue;
      this.nodes.delete(mac);
      node.group.classList.add("leaving");
      setTimeout(() => node.group.remove(), 600);
    }

    if (this.lastScan !== null && data.monitor.last_scan > this.lastScan) this.wave();
    this.lastScan = data.monitor.last_scan;
    this.tick();
  },

  place(d, angle, radius, crowded) {
    let node = this.nodes.get(d.mac);
    const isNew = !node;
    if (isNew) {
      node = this.create(d.mac);
      this.nodes.set(d.mac, node);
      this.layer.append(node.group);
      // Start at the centre, then let the CSS transition carry it to its place.
      this.move(node, angle, 0);
      node.group.getBoundingClientRect();
    }
    this.move(node, angle, radius);
    node.radius = radius;
    const name = deviceName(d);
    node.device = d;
    node.group.classList.toggle("unknown", !d.trusted);
    node.group.classList.toggle("crowded", crowded);
    node.icon.setAttribute("d", deviceIconPath(d));
    node.label.textContent = name.length > 15 ? `${name.slice(0, 14)}…` : name;
    node.dot.setAttribute("aria-label", `${name}, ${d.trusted ? "trusted" : "unknown"}, ${d.ip}`);
  },

  create(mac) {
    const group = svg("g", { class: "node" });
    const spin = svg("g", { class: "spin" });
    const link = svg("line", { x1: 0, y1: 0, x2: 1, y2: 0, class: "link" });
    const out = svg("g", { class: "out" });
    const upright = svg("g", { class: "upright" });
    const dot = svg("g", { class: "dot", tabindex: 0, role: "button" });
    const icon = svg("path", { class: "node-icon", transform: "translate(-12 -12)" });
    const label = svg("text", { y: 39, "text-anchor": "middle" });
    dot.append(svg("circle", { r: 22, class: "halo" }), svg("circle", { r: 22, class: "node-body" }), icon, label);
    upright.append(dot);
    out.append(upright);
    spin.append(link, out);
    group.append(spin);
    const node = { group, spin, link, out, upright, dot, icon, label };
    const select = () => this.onSelect(node.device);
    dot.addEventListener("click", select);
    dot.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(); }
    });
    return node;
  },

  move(node, angle, radius) {
    node.spin.style.transform = `rotate(${angle}deg)`;
    node.upright.style.transform = `rotate(${-angle}deg)`;
    node.out.style.transform = `translateX(${radius}px)`;
    node.link.style.transform = `scaleX(${radius || 0.01})`;
  },

  // A scan: a signal goes to every device and comes back.
  ping(node) {
    const packet = svg("circle", { r: 4.5, class: "packet" });
    node.spin.insertBefore(packet, node.out);
    const near = { transform: "translateX(40px)", opacity: 1 };
    const far = { transform: `translateX(${node.radius - 22}px)`, opacity: 1 };
    packet.animate([near, far, far, near], { duration: 1500, easing: "ease-in-out" });
    node.dot.querySelector(".node-body").animate(
      [{ transform: "scale(1)" }, { transform: "scale(1.22)" }, { transform: "scale(1)" }],
      { duration: 480, delay: 560, easing: "ease-out" });
    setTimeout(() => packet.remove(), 1500);
  },

  wave() {
    if (calm.matches) return;
    Field.waveFrom(this.progress);
    for (const node of this.nodes.values()) this.ping(node);
    for (const delay of [0, 260]) {
      const wave = svg("circle", { r: 38, class: "wave" });
      wave.style.animationDelay = `${delay}ms`;
      this.waves.append(wave);
      setTimeout(() => wave.remove(), 2600 + delay);
    }
  },

  tick() {
    if (this.lastScan === null) return;
    const elapsed = Date.now() / 1000 + this.clockOffset - this.lastScan;
    const part = this.running ? Math.min(1, Math.max(0, elapsed / this.interval)) : 0;
    this.progress.style.strokeDashoffset = 1 - part;
  },
};
