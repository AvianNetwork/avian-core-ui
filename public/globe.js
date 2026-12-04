'use strict';
// Dotted globe with an arc from this node to each peer. Plain canvas: the land is drawn once to an
// offscreen canvas per size and position, and each frame only draws the arcs over it.
(function () {
  const DEG = Math.PI / 180;
  const canvas = document.getElementById('globe');
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext('2d');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');

  let land = null;
  let home = null;       // {lat, lng}
  let peers = [];        // [{lat, lng, inbound}]
  let view = { lat: 30, lng: 10 };
  let base = null;       // offscreen canvas with the sphere and land
  let geom = null;       // {w, h, dpr, cx, cy, r}
  let running = false;

  fetch('globe-land.json').then((r) => r.json()).then((a) => { land = a; base = null; draw(); }).catch(() => {});

  // Orthographic projection centred on `view`: x right, y up, z towards the viewer
  function project(lat, lng, lift = 1) {
    const phi = lat * DEG, lam = (lng - view.lng) * DEG, p0 = view.lat * DEG;
    const x = Math.cos(phi) * Math.sin(lam);
    const y = Math.sin(phi);
    const z = Math.cos(phi) * Math.cos(lam);
    return { x: x * lift, y: (y * Math.cos(p0) - z * Math.sin(p0)) * lift, z: (y * Math.sin(p0) + z * Math.cos(p0)) * lift };
  }
  const screen = (p) => [geom.cx + p.x * geom.r, geom.cy - p.y * geom.r];

  function layout() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(rect.width), h = Math.round(rect.height);
    if (!w || !h) return false;
    if (geom && geom.w === w && geom.h === h && geom.dpr === dpr) return true;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const narrow = w < 560;
    // On a phone the text sits below this node's dot, not over it
    const r = narrow ? Math.min(h * 0.55, w * 0.62) : Math.min(h * 0.68, w * 0.36);
    geom = { w, h, dpr, r, cx: narrow ? w * 0.62 : w * 0.66, cy: h * (narrow ? 0.4 : 0.6) };
    base = null;
    return true;
  }

  function drawBase() {
    const { w, h, dpr, cx, cy, r } = geom;
    base = document.createElement('canvas');
    base.width = w * dpr;
    base.height = h * dpr;
    const g = base.getContext('2d');
    g.scale(dpr, dpr);
    // Halo and sphere
    const halo = g.createRadialGradient(cx, cy, r * 0.96, cx, cy, r * 1.12);
    halo.addColorStop(0, 'rgba(52, 226, 213, 0.10)');
    halo.addColorStop(1, 'rgba(52, 226, 213, 0)');
    g.fillStyle = halo;
    g.fillRect(0, 0, w, h);
    const sphere = g.createRadialGradient(cx - r * 0.35, cy - r * 0.45, r * 0.1, cx, cy, r);
    sphere.addColorStop(0, '#16313a');
    sphere.addColorStop(1, '#0a161b');
    g.fillStyle = sphere;
    g.beginPath();
    g.arc(cx, cy, r, 0, 2 * Math.PI);
    g.fill();
    if (!land) return;
    const dot = Math.max(0.9, r * 0.0062);
    for (let i = 0; i < land.length; i += 2) {
      const p = project(land[i] / 10, land[i + 1] / 10);
      if (p.z <= 0.02) continue;
      const [sx, sy] = screen(p);
      if (sx < -dot || sy < -dot || sx > w + dot || sy > h + dot) continue;
      g.fillStyle = `rgba(142, 166, 174, ${(0.22 + 0.55 * p.z).toFixed(3)})`;
      g.beginPath();
      // Foreshortened towards the edge, as dots on a sphere would be
      g.ellipse(sx, sy, dot * Math.max(0.35, Math.sqrt(1 - p.x * p.x)), dot * Math.max(0.35, Math.sqrt(1 - p.y * p.y)), 0, 0, 2 * Math.PI);
      g.fill();
    }
  }

  // Points along the great circle from a to b, raised towards the middle
  function arcPoints(a, b) {
    const va = vec(a), vb = vec(b);
    const omega = Math.acos(Math.max(-1, Math.min(1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2])));
    const steps = Math.max(8, Math.round(omega * 40));
    const height = 0.06 + 0.32 * (omega / Math.PI);
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const s = Math.sin(omega) || 1;
      const k1 = omega ? Math.sin((1 - t) * omega) / s : 1 - t, k2 = omega ? Math.sin(t * omega) / s : t;
      const v = [k1 * va[0] + k2 * vb[0], k1 * va[1] + k2 * vb[1], k1 * va[2] + k2 * vb[2]];
      const lat = Math.asin(Math.max(-1, Math.min(1, v[1] / Math.hypot(...v)))) / DEG;
      const lng = Math.atan2(v[0], v[2]) / DEG;
      const p = project(lat, lng, 1 + height * Math.sin(Math.PI * t));
      // Hidden behind the sphere only when it is both on the far side and inside the disc
      const visible = p.z > 0 || p.x * p.x + p.y * p.y > 1;
      pts.push({ s: screen(p), visible });
    }
    return pts;
  }
  const vec = ({ lat, lng }) => [Math.cos(lat * DEG) * Math.sin(lng * DEG), Math.sin(lat * DEG), Math.cos(lat * DEG) * Math.cos(lng * DEG)];

  let arcs = [];
  function buildArcs() {
    arcs = home ? peers.map((p, i) => ({ pts: arcPoints(home, p), phase: (i * 0.37) % 1, inbound: p.inbound })) : [];
  }

  function stroke(pts, from, to) {
    ctx.beginPath();
    let pen = false;
    for (let i = from; i <= to; i++) {
      const p = pts[i];
      if (!p.visible) { pen = false; continue; }
      if (pen) ctx.lineTo(p.s[0], p.s[1]); else { ctx.moveTo(p.s[0], p.s[1]); pen = true; }
    }
    ctx.stroke();
  }

  function marker(lat, lng, radius, color) {
    const p = project(lat, lng);
    if (p.z <= 0) return;
    const [x, y] = screen(p);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
    ctx.fill();
  }

  function draw(now = performance.now()) {
    if (!layout()) return;
    if (!base) { drawBase(); buildArcs(); }
    const { w, h, dpr } = geom;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(base, 0, 0, w, h);
    ctx.lineCap = 'round';
    for (const a of arcs) {
      ctx.strokeStyle = a.inbound ? 'rgba(52, 245, 198, 0.35)' : 'rgba(52, 226, 213, 0.35)';
      ctx.lineWidth = 1;
      stroke(a.pts, 0, a.pts.length - 1);
      if (still.matches) continue;
      // A short bright pulse travelling from this node to the peer
      const t = ((now / 3200 + a.phase) % 1);
      const n = a.pts.length - 1, head = Math.round(t * n), tail = Math.max(0, head - Math.ceil(n * 0.18));
      ctx.strokeStyle = a.inbound ? 'rgba(52, 245, 198, 0.95)' : 'rgba(52, 226, 213, 0.95)';
      ctx.lineWidth = 1.6;
      stroke(a.pts, tail, head);
    }
    for (const p of peers) marker(p.lat, p.lng, 2.6, p.inbound ? '#34f5c6' : '#34e2d5');
    // A ring spreading from this node when it accepts a new block
    const since = now - rippleAt;
    if (home && since < RIPPLE_MS && !still.matches) {
      const p = project(home.lat, home.lng);
      if (p.z > 0) {
        const [x, y] = screen(p);
        const t = since / RIPPLE_MS;
        ctx.strokeStyle = `rgba(52, 245, 198, ${(0.9 * (1 - t)).toFixed(3)})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, 5 + t * geom.r * 0.22, 0, 2 * Math.PI);
        ctx.stroke();
      }
    }
    if (home) {
      marker(home.lat, home.lng, 7, 'rgba(255, 255, 255, 0.18)');
      marker(home.lat, home.lng, 4, '#ffffff');
    }
  }

  const RIPPLE_MS = 1800;
  let rippleAt = -Infinity;
  let rippling = false;

  function loop(now) {
    if (!running) return;
    draw(now);
    requestAnimationFrame(loop);
  }
  // Without arcs nothing else animates, so the ripple runs its own frames
  function rippleLoop(now) {
    draw(now);
    if (!running && now - rippleAt < RIPPLE_MS) requestAnimationFrame(rippleLoop);
    else { rippling = false; if (!running) draw(); }
  }
  function start() {
    const animate = arcs.length > 0 && !still.matches;
    if (animate && !running) { running = true; requestAnimationFrame(loop); }
    if (!animate) { running = false; draw(); }
  }

  window.addEventListener('resize', () => { geom = null; draw(); });
  still.addEventListener?.('change', start);

  // Called by app.js with each status: node.home and the peers that have a place
  window.avianGlobe = {
    block() {
      if (still.matches || !home) return;
      rippleAt = performance.now();
      if (!running && !rippling) { rippling = true; requestAnimationFrame(rippleLoop); }
    },
    update(nextHome, nextPeers) {
      const key = (p) => (p ? `${p.lat},${p.lng}` : '');
      const changed = key(nextHome) !== key(home) || nextPeers.map(key).join() !== peers.map(key).join();
      if (!changed) return;
      home = nextHome;
      peers = nextPeers;
      const centre = home || peers[0];
      // Look at this node from a little south so arcs going north stay on the visible side
      if (centre) view = { lat: Math.max(-60, Math.min(60, centre.lat - 12)), lng: centre.lng };
      base = null;
      draw();
      start();
    },
  };
  draw();
})();
