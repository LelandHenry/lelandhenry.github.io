/**
 * UpDog Spatial Lab — a small, dependency-free 3D audio stage.
 * World coordinates match Web Audio: x right, y up, z behind the listener.
 * The perspective projection and its inverse use the same camera equations,
 * so dragging a source changes its actual world position, not a screen proxy.
 */

const TAU = Math.PI * 2;
const FLOOR = -1.5;
const RADIUS = 4.8;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const rgba = (hex, alpha) => {
  const clean = /^#[0-9a-f]{6}$/i.test(hex || '') ? hex.slice(1) : 'd3ff85';
  return `rgba(${parseInt(clean.slice(0, 2), 16)},${parseInt(clean.slice(2, 4), 16)},${parseInt(clean.slice(4, 6), 16)},${alpha})`;
};

export class SpatialScene {
  constructor(canvas, { onSelect = () => {}, onMove = () => {}, onCameraChange = () => {} } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    if (!this.ctx) throw new Error('This browser could not create the spatial canvas.');
    this.onSelect = onSelect;
    this.onMove = onMove;
    this.onCameraChange = onCameraChange;
    this.sources = [];
    this.selected = null;
    this.view = 'perspective';
    this.yaw = -0.42;
    this.pitch = 0.53;
    this.zoom = 1;
    this.cameraDistance = 18;
    this.listenerYaw = 0;
    this.activity = 0;
    this.motionEnabled = true;
    this.motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.reducedMotion = this.motionQuery.matches;
    this.ambientTime = 0;
    this.lastFrameTime = 0;
    this.lastDrawTime = 0;
    this.dirty = true;
    this.hitNodes = [];
    this.drag = null;
    this.frame = 0;
    this.disposed = false;
    this.width = 1;
    this.height = 1;
    this.scale = 1;
    this.canvas.style.touchAction = 'none';
    this.canvas.style.cursor = 'grab';
    if (!canvas.hasAttribute('tabindex')) canvas.tabIndex = 0;
    if (!canvas.hasAttribute('aria-label')) canvas.setAttribute('aria-label', '3D sound stage. Drag a sound to move it. Shift-drag changes height. Drag empty space to rotate. Arrow keys move the selected sound; Shift and up or down change its height.');
    this.handlers = {
      pointerdown: (event) => this.pointerDown(event),
      pointermove: (event) => this.pointerMove(event),
      pointerup: (event) => this.pointerUp(event),
      pointercancel: (event) => this.pointerUp(event),
      lostpointercapture: () => { this.drag = null; this.canvas.style.cursor = 'grab'; },
      keydown: (event) => this.keyDown(event),
    };
    for (const [name, handler] of Object.entries(this.handlers)) canvas.addEventListener(name, handler);
    this.onMotionPreferenceChange = (event) => {
      this.reducedMotion = event.matches;
      this.restartDrawing();
    };
    this.onVisibilityChange = () => this.restartDrawing();
    this.motionQuery.addEventListener('change', this.onMotionPreferenceChange);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    this.resize();
  }

  setSources(sources) {
    this.sources = sources.map((source) => ({
      ...source,
      // Stable per-source phases keep the light organic without moving audio objects.
      breathPhase: [...String(source.id)].reduce((hash, letter) => ((hash * 31 + letter.charCodeAt(0)) >>> 0), 0) % 628 / 100,
      position: {
        x: clamp(finite(source.position?.x), -4, 4),
        y: clamp(finite(source.position?.y), FLOOR, 3),
        z: clamp(finite(source.position?.z), -4, 4),
      },
    }));
    if (!this.sources.some((source) => source.id === this.selected)) this.selected = this.sources[0]?.id ?? null;
    this.requestDraw();
  }

  setSelected(id) { this.selected = id; this.requestDraw(); }
  setView(view) {
    this.view = view === 'top' ? 'top' : 'perspective';
    this.requestDraw();
    this.onCameraChange({ view: this.view, yaw: this.yaw, pitch: this.pitch });
  }
  setListenerYaw(degrees) { this.listenerYaw = finite(degrees); this.requestDraw(); }
  setMotionEnabled(enabled) {
    const next = Boolean(enabled);
    if (next === this.motionEnabled) return;
    this.motionEnabled = next;
    this.restartDrawing();
  }
  motionAllowed() { return this.motionEnabled && !this.reducedMotion && !document.hidden; }
  setActivity(level) {
    const next = clamp(finite(level), 0, 1);
    if (Math.abs(this.activity - next) > 0.004 || (next === 0 && this.activity !== 0)) {
      this.activity = next;
      if (this.motionAllowed()) this.requestDraw();
    }
  }
  resetCamera() {
    this.yaw = -0.42;
    this.pitch = 0.53;
    this.zoom = 1;
    this.requestDraw();
    this.onCameraChange({ view: this.view, yaw: this.yaw, pitch: this.pitch });
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    this.width = rect.width;
    this.height = rect.height;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.scale = Math.min(this.width / 12.6, this.height / 10.7);
    this.requestDraw();
  }

  project({ x, y, z }) {
    const scale = this.scale * this.zoom;
    const ox = this.width / 2;
    const oy = this.height * (this.view === 'top' ? 0.5 : 0.47);
    if (this.view === 'top') return { x: ox + x * scale, y: oy + z * scale, depth: y, factor: 1 };
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const side = x * cy - z * sy;
    const depth = x * sy + z * cy;
    const vertical = y * cp - depth * sp;
    const toward = y * sp + depth * cp;
    const factor = this.cameraDistance / (this.cameraDistance - toward);
    return { x: ox + side * scale * factor, y: oy - vertical * scale * factor, depth: toward, factor };
  }

  unprojectOnHeight(px, py, y) {
    const scale = this.scale * this.zoom;
    const sx = (px - this.width / 2) / scale;
    const sy = (py - this.height * (this.view === 'top' ? 0.5 : 0.47)) / scale;
    if (this.view === 'top') return { x: sx, y, z: sy };
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch), dist = this.cameraDistance;
    const base = dist - sp * y;
    const denominator = dist * sp + sy * cp;
    if (Math.abs(denominator) < 0.001) return { x: 0, y, z: 0 };
    const depth = (sy * base + dist * cp * y) / denominator;
    const side = sx * (base - cp * depth) / dist;
    const cy = Math.cos(this.yaw), yawSin = Math.sin(this.yaw);
    return { x: side * cy + depth * yawSin, y, z: -side * yawSin + depth * cy };
  }

  requestDraw() {
    this.dirty = true;
    this.scheduleDraw();
  }

  restartDrawing() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.lastFrameTime = 0;
    this.requestDraw();
  }

  scheduleDraw() {
    if (this.disposed || this.frame || document.hidden) return;
    this.frame = requestAnimationFrame((time) => {
      this.frame = 0;
      if (this.disposed || document.hidden) return;
      const animate = this.motionAllowed() && this.sources.length > 0;
      if (animate && this.lastFrameTime) this.ambientTime += Math.min((time - this.lastFrameTime) / 1000, 0.1);
      this.lastFrameTime = time;
      // Slow ambient light needs only 30 fps; direct edits still redraw immediately.
      if (this.dirty || (animate && time - this.lastDrawTime >= 1000 / 30)) {
        this.draw();
        this.lastDrawTime = time;
        this.dirty = false;
      }
      if (animate) this.scheduleDraw();
    });
  }

  path(points, { color = '#ffffff', width = 1, dash = [], close = false, fill = null } = {}) {
    const ctx = this.ctx;
    ctx.beginPath();
    points.forEach((point, index) => {
      const p = this.project(point);
      if (index === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    });
    if (close) ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (color) { ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash); ctx.stroke(); ctx.setLineDash([]); }
  }

  ring(radius, y, options) {
    const points = [];
    for (let i = 0; i <= 96; i++) {
      const a = TAU * i / 96;
      points.push({ x: Math.cos(a) * radius, y, z: Math.sin(a) * radius });
    }
    this.path(points, { close: true, ...options });
  }

  roundedRect(x, y, w, h, r) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  drawAtmosphere() {
    const ctx = this.ctx;
    // Broad, low-opacity light adds depth to the matte room, never to hit targets.
    const lights = [
      { position: { x: -2.3, y: 0.3, z: -1.4 }, color: '#d3ff85', alpha: 0.045, radius: 6.2 },
      { position: { x: 2.4, y: 0.6, z: -0.8 }, color: '#c2a1ff', alpha: 0.055, radius: 5.8 },
    ];
    for (const light of lights) {
      const p = this.project(light.position);
      const radius = Math.max(1, this.scale * light.radius);
      const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius);
      glow.addColorStop(0, rgba(light.color, light.alpha));
      glow.addColorStop(0.45, rgba(light.color, light.alpha * 0.5));
      glow.addColorStop(1, rgba(light.color, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, this.width, this.height);
    }
  }

  drawFloor() {
    const ctx = this.ctx;
    const center = this.project({ x: 0, y: FLOOR, z: 0 });
    const gradient = ctx.createRadialGradient(center.x, center.y, 5, center.x, center.y, this.scale * 5.5);
    gradient.addColorStop(0, 'rgba(75,91,75,0.17)');
    gradient.addColorStop(1, 'rgba(35,39,43,0.04)');
    this.ring(RADIUS, FLOOR, { color: 'rgba(166,190,174,0.18)', fill: gradient });
    for (let coordinate = -4; coordinate <= 4; coordinate++) {
      const end = Math.sqrt(RADIUS * RADIUS - coordinate * coordinate);
      const color = coordinate === 0 ? 'rgba(161,186,175,0.19)' : 'rgba(161,186,175,0.08)';
      this.path([{ x: coordinate, y: FLOOR, z: -end }, { x: coordinate, y: FLOOR, z: end }], { color, dash: coordinate === 0 ? [3, 5] : [] });
      this.path([{ x: -end, y: FLOOR, z: coordinate }, { x: end, y: FLOOR, z: coordinate }], { color, dash: coordinate === 0 ? [3, 5] : [] });
    }
    this.ring(2.4, FLOOR, { color: 'rgba(161,186,175,0.13)', dash: [3, 6] });
    if (this.view !== 'top') {
      // Faint vertical guides make elevation legible without resembling a box UI.
      for (const [x, z] of [[-3.4, -3.4], [3.4, -3.4]]) {
        this.path([{ x, y: FLOOR, z }, { x, y: 2.8, z }], { color: 'rgba(161,186,175,0.09)', dash: [2, 6] });
      }
      this.path([{ x: -3.4, y: 2.8, z: -3.4 }, { x: 3.4, y: 2.8, z: -3.4 }], { color: 'rgba(161,186,175,0.05)', dash: [2, 6] });
    }
    ctx.font = '500 9px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#66756e';
    for (const [text, x, z] of [['FRONT', 0, -5.3], ['BACK', 0, 5.2], ['LEFT', -5.25, 0], ['RIGHT', 5.25, 0]]) {
      const p = this.project({ x, y: FLOOR, z });
      ctx.fillText(text, clamp(p.x, 28, this.width - 28), clamp(p.y, 16, this.height - 16));
    }
  }

  drawListener() {
    const ctx = this.ctx;
    const p = this.project({ x: 0, y: 0, z: 0 });
    const floor = this.project({ x: 0, y: FLOOR, z: 0 });
    if (this.view !== 'top') this.path([{ x: 0, y: FLOOR, z: 0 }, { x: 0, y: 0, z: 0 }], { color: 'rgba(215,230,218,0.20)', dash: [2, 4] });
    this.ring(0.55, FLOOR, { color: 'rgba(215,230,218,0.22)', fill: 'rgba(215,230,218,0.025)' });
    const heading = this.listenerYaw * Math.PI / 180;
    const direction = this.project({ x: Math.sin(heading) * 1.08, y: 0, z: -Math.cos(heading) * 1.08 });
    const a = Math.atan2(direction.y - p.y, direction.x - p.x);
    ctx.strokeStyle = '#a7b5ac';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(p.x + Math.cos(a) * 18, p.y + Math.sin(a) * 18);
    ctx.lineTo(direction.x, direction.y);
    ctx.lineTo(direction.x - Math.cos(a - 0.55) * 6, direction.y - Math.sin(a - 0.55) * 6);
    ctx.moveTo(direction.x, direction.y);
    ctx.lineTo(direction.x - Math.cos(a + 0.55) * 6, direction.y - Math.sin(a + 0.55) * 6);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.x, p.y, 16, 0, TAU);
    ctx.fillStyle = '#1e2924';
    ctx.fill();
    ctx.strokeStyle = 'rgba(206,227,210,0.44)';
    ctx.stroke();
    // Headphone glyph, drawn locally so the stage has no font/icon dependency.
    ctx.strokeStyle = '#d8e3db';
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 7, Math.PI, 0);
    ctx.moveTo(p.x - 7, p.y);
    ctx.lineTo(p.x - 7, p.y + 6);
    ctx.moveTo(p.x + 7, p.y);
    ctx.lineTo(p.x + 7, p.y + 6);
    ctx.stroke();
    ctx.fillStyle = '#d8e3db';
    this.roundedRect(p.x - 9, p.y - 1, 4, 8, 1.5); ctx.fill();
    this.roundedRect(p.x + 5, p.y - 1, 4, 8, 1.5); ctx.fill();
    ctx.font = '500 9px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#93a397';
    ctx.fillText('YOU', p.x, p.y + 23);
    return { x: p.x - 25, y: p.y - 20, width: 50, height: 58, floor };
  }

  drawSource(source, hasSolo) {
    const ctx = this.ctx;
    const p = this.project(source.position);
    const foot = this.project({ ...source.position, y: FLOOR });
    const color = source.color || '#d3ff85';
    const selected = source.id === this.selected;
    const quiet = source.muted || (hasSolo && !source.solo);
    const opacity = quiet ? 0.34 : 1;
    const radius = (selected ? 11 : 8.5) * Math.min(p.factor, 1.25);
    const animated = this.motionAllowed();
    const breath = animated ? 0.5 + Math.sin(this.ambientTime * TAU / 6 + source.breathPhase) * 0.5 : 0.5;
    const activity = animated && !quiet ? this.activity : 0;
    ctx.save();
    ctx.globalAlpha = opacity;
    if (this.view !== 'top') {
      ctx.strokeStyle = rgba(color, selected ? 0.5 : 0.27);
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(foot.x, foot.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.ellipse(foot.x, foot.y, 5.5, 2.5, 0, 0, TAU);
      ctx.fillStyle = rgba(color, 0.17); ctx.fill();
      ctx.strokeStyle = rgba(color, 0.42); ctx.stroke();
    }
    const glowSize = radius * (4.2 + breath * 0.5 + activity * 1.8);
    const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glowSize);
    glow.addColorStop(0, rgba(color, (selected ? 0.19 : 0.10) + breath * 0.045 + activity * 0.08));
    glow.addColorStop(0.4, rgba(color, (selected ? 0.075 : 0.04) + breath * 0.02));
    glow.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(p.x, p.y, glowSize, 0, TAU); ctx.fill();
    if (selected) {
      ctx.beginPath(); ctx.arc(p.x, p.y, radius + 6 + activity * 2, 0, TAU);
      ctx.strokeStyle = rgba(color, 0.24 + breath * 0.07); ctx.lineWidth = 1; ctx.stroke();
      const listener = this.project({ x: 0, y: 0, z: 0 });
      ctx.strokeStyle = rgba(color, 0.16); ctx.setLineDash([2, 5]);
      ctx.beginPath(); ctx.moveTo(listener.x, listener.y); ctx.lineTo(p.x, p.y); ctx.stroke(); ctx.setLineDash([]);
    }
    const sphere = ctx.createRadialGradient(p.x - radius * 0.3, p.y - radius * 0.35, 0, p.x, p.y, radius * 1.15);
    sphere.addColorStop(0, rgba(color, 0.98)); sphere.addColorStop(0.5, rgba(color, 0.83)); sphere.addColorStop(1, rgba(color, 0.48));
    ctx.fillStyle = sphere;
    ctx.beginPath(); ctx.arc(p.x, p.y, radius, 0, TAU); ctx.fill();
    ctx.strokeStyle = rgba(color, 0.85); ctx.lineWidth = 0.7; ctx.stroke();
    ctx.restore();
    return { id: source.id, x: p.x, y: p.y, radius: radius + 10, depth: p.depth, source, selected, color, opacity };
  }

  drawLabels(nodes, listenerRect) {
    const ctx = this.ctx;
    const occupied = [listenerRect];
    const ordered = [...nodes].sort((a, b) => Number(b.selected) - Number(a.selected));
    const overlaps = (a, b) => a.x < b.x + b.width + 5 && a.x + a.width + 5 > b.x && a.y < b.y + b.height + 5 && a.y + a.height + 5 > b.y;
    for (const node of ordered) {
      ctx.font = `${node.selected ? '600' : '500'} 11px system-ui, -apple-system, sans-serif`;
      const name = String(node.source.name || 'Source');
      const distance = Math.hypot(node.source.position.x, node.source.position.y, node.source.position.z);
      const width = Math.min(this.width - 16, Math.max(62, ctx.measureText(name).width + 26));
      const height = node.selected ? 40 : 27;
      const candidates = [
        { x: node.x - width / 2, y: node.y - height - 22, width, height },
        { x: node.x + 22, y: node.y - height / 2, width, height },
        { x: node.x - width - 22, y: node.y - height / 2, width, height },
        { x: node.x - width / 2, y: node.y + 24, width, height },
      ].map((box) => ({ ...box, x: clamp(box.x, 8, this.width - width - 8), y: clamp(box.y, 8, this.height - height - 8) }));
      const box = candidates.find((candidate) => !occupied.some((other) => overlaps(candidate, other))) || candidates[0];
      occupied.push(box);
      ctx.save();
      ctx.globalAlpha = node.opacity;
      this.roundedRect(box.x, box.y, box.width, box.height, 7);
      ctx.fillStyle = node.selected ? '#252e28' : 'rgba(26,32,29,0.94)'; ctx.fill();
      ctx.strokeStyle = rgba(node.color, node.selected ? 0.7 : 0.22); ctx.lineWidth = 1; ctx.stroke();
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = node.selected ? '#eef4e8' : '#c8d3c9';
      ctx.fillText(name, box.x + box.width / 2, box.y + 13.5, box.width - 12);
      if (node.selected) {
        ctx.fillStyle = rgba(node.color, 0.85);
        ctx.font = '500 9px ui-monospace, SFMono-Regular, monospace';
        ctx.fillText(`${distance.toFixed(1)} m away`, box.x + box.width / 2, box.y + 29);
      }
      ctx.restore();
      node.label = box;
    }
  }

  draw() {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    this.drawAtmosphere();
    this.drawFloor();
    const ordered = [...this.sources].sort((a, b) => this.project(a.position).depth - this.project(b.position).depth);
    const hasSolo = this.sources.some((source) => source.solo);
    const nodes = [];
    const far = ordered.filter((source) => this.project(source.position).depth < 0);
    const near = ordered.filter((source) => this.project(source.position).depth >= 0);
    for (const source of far) nodes.push(this.drawSource(source, hasSolo));
    const listenerRect = this.drawListener();
    for (const source of near) nodes.push(this.drawSource(source, hasSolo));
    this.drawLabels(nodes, listenerRect);
    this.hitNodes = nodes;
  }

  pointerPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  hitTest(point) {
    for (const node of [...this.hitNodes].reverse()) {
      const box = node.label;
      if (Math.hypot(point.x - node.x, point.y - node.y) <= node.radius ||
        (box && point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height)) return node;
    }
    return null;
  }

  pointerDown(event) {
    if (event.button !== 0 || this.drag) return;
    const point = this.pointerPoint(event);
    const hit = event.altKey ? null : this.hitTest(point);
    this.canvas.focus({ preventScroll: true });
    this.canvas.setPointerCapture(event.pointerId);
    this.canvas.style.cursor = 'grabbing';
    if (hit) {
      this.selected = hit.id;
      this.onSelect(hit.id);
      const position = { ...hit.source.position };
      const world = this.unprojectOnHeight(point.x, point.y, position.y);
      this.drag = { type: 'source', id: hit.id, pointerId: event.pointerId, start: point, position, vertical: event.shiftKey, offset: { x: position.x - world.x, z: position.z - world.z } };
    } else {
      this.drag = { type: 'camera', pointerId: event.pointerId, start: point, yaw: this.yaw, pitch: this.pitch };
    }
    event.preventDefault();
    this.requestDraw();
  }

  pointerMove(event) {
    const point = this.pointerPoint(event);
    if (!this.drag) {
      this.canvas.style.cursor = this.hitTest(point) ? 'move' : (this.view === 'top' ? 'default' : 'grab');
      return;
    }
    if (this.drag.pointerId !== event.pointerId) return;
    const drag = this.drag;
    if (drag.type === 'camera') {
      if (this.view === 'perspective') {
        this.yaw = drag.yaw + (point.x - drag.start.x) * 0.007;
        this.pitch = clamp(drag.pitch + (point.y - drag.start.y) * 0.004, 0.24, 1.05);
        this.onCameraChange({ view: this.view, yaw: this.yaw, pitch: this.pitch });
      }
    } else {
      const source = this.sources.find((item) => item.id === drag.id);
      if (!source) return;
      let position;
      if (drag.vertical || event.shiftKey) {
        position = { ...drag.position, y: clamp(drag.position.y - (point.y - drag.start.y) / (this.scale * this.zoom * Math.max(0.65, Math.cos(this.pitch))), FLOOR, 3) };
      } else {
        const world = this.unprojectOnHeight(point.x, point.y, drag.position.y);
        position = { x: clamp(world.x + drag.offset.x, -4, 4), y: drag.position.y, z: clamp(world.z + drag.offset.z, -4, 4) };
      }
      source.position = position;
      this.onMove(source.id, { ...position });
    }
    event.preventDefault();
    this.requestDraw();
  }

  pointerUp(event) {
    if (!this.drag || this.drag.pointerId !== event.pointerId) return;
    this.drag = null;
    if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
    this.canvas.style.cursor = 'grab';
    this.requestDraw();
  }

  keyDown(event) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const source = this.sources.find((item) => item.id === this.selected);
    if (!source) return;
    const position = { ...source.position };
    const step = event.altKey ? 0.5 : 0.1;
    if (event.key === 'ArrowLeft') position.x -= step;
    if (event.key === 'ArrowRight') position.x += step;
    if (event.key === 'ArrowUp') { if (event.shiftKey) position.y += step; else position.z -= step; }
    if (event.key === 'ArrowDown') { if (event.shiftKey) position.y -= step; else position.z += step; }
    position.x = clamp(position.x, -4, 4);
    position.y = clamp(position.y, FLOOR, 3);
    position.z = clamp(position.z, -4, 4);
    source.position = position;
    this.onMove(source.id, { ...position });
    event.preventDefault();
    this.requestDraw();
  }

  dispose() {
    this.disposed = true;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.motionQuery.removeEventListener('change', this.onMotionPreferenceChange);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    for (const [name, handler] of Object.entries(this.handlers)) this.canvas.removeEventListener(name, handler);
    this.drag = null;
  }
}
