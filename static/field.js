"use strict";
/* The dotted background. It is still until something happens: a wave crosses it when
   a scan runs or an intruder is detected, and the dots react to the mouse.
   When nothing moves, nothing is drawn, so it does not use the battery. */

const Field = {
  GAP: 25,
  COLORS: { calm: "#7df0b0", bad: "#ff8279" },
  waves: [],
  pointer: null,
  frame: 0,

  start(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.still = matchMedia("(prefers-reduced-motion: reduce)");
    const host = canvas.parentElement;
    new ResizeObserver(() => this.resize()).observe(host);
    host.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse") return;
      const box = canvas.getBoundingClientRect();
      this.pointer = { x: e.clientX - box.left, y: e.clientY - box.top };
      this.wake();
    });
    host.addEventListener("pointerleave", () => { this.pointer = null; this.wake(); });
    this.resize();
  },

  resize() {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    this.width = width;
    this.height = height;
    this.canvas.width = width * ratio;
    this.canvas.height = height * ratio;
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.draw(performance.now());
  },

  // Start a wave at the centre of an element.
  waveFrom(element, kind = "calm", strength = 1) {
    if (this.still.matches || document.hidden) return;
    const from = element.getBoundingClientRect(), box = this.canvas.getBoundingClientRect();
    this.waves.push({
      x: from.left + from.width / 2 - box.left,
      y: from.top + from.height / 2 - box.top,
      start: performance.now(), kind, strength,
    });
    if (this.waves.length > 8) this.waves.shift();
    this.wake();
  },

  wake() {
    if (this.frame || this.still.matches) return;
    this.frame = requestAnimationFrame((now) => {
      this.frame = 0;
      this.draw(now);
      if (this.waves.length) this.wake();
    });
  },

  draw(now) {
    const { context, width, height, GAP } = this;
    const reach = Math.hypot(width, height);
    this.waves = this.waves.filter((w) => (now - w.start) * 0.46 < reach);
    const waves = this.waves.map((w) => {
      const radius = Math.max(0, now - w.start) * 0.46;
      return { ...w, radius, power: w.strength * (1 - radius / reach) ** 1.4 };
    });
    context.clearRect(0, 0, width, height);
    for (let gridY = GAP / 2; gridY < height; gridY += GAP) {
      for (let gridX = GAP / 2; gridX < width; gridX += GAP) {
        let x = gridX, y = gridY, light = 0, kind = null;
        for (const w of waves) {
          const dx = gridX - w.x, dy = gridY - w.y, distance = Math.hypot(dx, dy) || 1;
          const off = (distance - w.radius) / 52;
          if (off > 2.5 || off < -2.5) continue;
          const lift = Math.exp(-off * off) * w.power;
          x += (dx / distance) * lift * 13;
          y += (dy / distance) * lift * 13;
          if (lift > light) { light = lift; kind = w.kind; }
        }
        if (this.pointer) {
          const near = 1 - Math.hypot(gridX - this.pointer.x, gridY - this.pointer.y) / 150;
          if (near > light) { light = near * 0.75; kind = null; }
        }
        const size = 1.5 + light * 2.6;
        context.globalAlpha = Math.min(1, 0.24 + light * 0.76);
        context.fillStyle = kind && light > 0.06 ? this.COLORS[kind] : "#d5eef3";
        context.fillRect(x - size / 2, y - size / 2, size, size);
      }
    }
    context.globalAlpha = 1;
  },
};
