// Seasonal home-page visual effects (date-gated, kept for future reuse).
// To reuse an effect on another date, add a YYYY-MM-DD entry to `dates` below.

export const SEASONAL_FX = Object.freeze([
  Object.freeze({
    id: 'new-year-2027',
    effect: 'fireworks',
    dates: Object.freeze(['2027-01-01']),
    durationMs: 3000,
  }),
]);

// High-contrast festive palettes designed for the light (#f8fafc) Family Suite background.
const PALETTES = [
  ['#d97706', '#f59e0b', '#b45309'],
  ['#dc2626', '#ef4444', '#f97316'],
  ['#e11d48', '#f43f5e', '#fb7185'],
  ['#0284c7', '#0ea5e9', '#6366f1'],
  ['#059669', '#10b981', '#d97706'],
];

let activeStop = null;
let playedForLoad = false;

function localDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function pickPalette() {
  return PALETTES[Math.floor(Math.random() * PALETTES.length)];
}

export function stopSeasonalFx() {
  if (activeStop) {
    activeStop();
    activeStop = null;
  }
}

export function playFireworks({ durationMs = 3000 } = {}) {
  if (typeof document === 'undefined' || prefersReducedMotion()) return () => {};
  stopSeasonalFx();

  const canvas = document.createElement('canvas');
  canvas.className = 'seasonal-fx-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return () => {};
  }

  let width = 0;
  let height = 0;
  let dpr = 1;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  resize();
  window.addEventListener('resize', resize, { passive: true });

  const particles = [];
  const rockets = [];

  function spawnBurst(cx, cy, palette, scale = 1) {
    const outerCount = Math.round((width < 540 ? 34 : 46) * scale);
    const innerCount = Math.round(outerCount * 0.45);
    const baseSpeed = Math.min(width, height) * (width < 540 ? 0.0046 : 0.0038) * scale;

    for (let i = 0; i < outerCount; i += 1) {
      const angle = (Math.PI * 2 * i) / outerCount + rand(-0.08, 0.08);
      const speed = baseSpeed * rand(0.75, 1.35) * (width < 540 ? 1.15 : 1);
      particles.push({
        x: cx,
        y: cy,
        px: cx,
        py: cy,
        vx: Math.cos(angle) * speed * 1.9,
        vy: Math.sin(angle) * speed * 1.9,
        size: rand(1.9, 3.1),
        color: palette[i % palette.length],
        alpha: 1,
        decay: rand(0.014, 0.024),
        gravity: 0.055,
        drag: 0.962,
      });
    }

    for (let i = 0; i < innerCount; i += 1) {
      const angle = (Math.PI * 2 * i) / innerCount + rand(-0.15, 0.15);
      const speed = baseSpeed * rand(0.35, 0.72);
      particles.push({
        x: cx,
        y: cy,
        px: cx,
        py: cy,
        vx: Math.cos(angle) * speed * 1.8,
        vy: Math.sin(angle) * speed * 1.8,
        size: rand(1.4, 2.3),
        color: palette[(i + 1) % palette.length],
        alpha: 0.95,
        decay: rand(0.018, 0.03),
        gravity: 0.04,
        drag: 0.955,
      });
    }
  }

  function launchRocket(xRatio, targetYRatio, palette) {
    const startX = width * xRatio;
    const startY = height * 0.94;
    const targetY = height * targetYRatio;
    rockets.push({
      x: startX,
      y: startY,
      px: startX,
      py: startY,
      vx: rand(-0.4, 0.4),
      vy: -(startY - targetY) / rand(18, 24),
      targetY,
      color: palette[0],
      palette,
    });
  }

  // Schedule opening bursts immediately plus staggered launches across the viewport.
  const isNarrow = width < 600;
  const schedule = isNarrow
    ? [
        { at: 40, type: 'burst', x: 0.5, y: 0.24, scale: 1.05 },
        { at: 260, type: 'burst', x: 0.22, y: 0.36, scale: 0.85 },
        { at: 460, type: 'burst', x: 0.78, y: 0.32, scale: 0.9 },
        { at: 720, type: 'rocket', x: 0.35, y: 0.2 },
        { at: 980, type: 'rocket', x: 0.68, y: 0.27 },
        { at: 1320, type: 'rocket', x: 0.5, y: 0.18 },
        { at: 1620, type: 'burst', x: 0.28, y: 0.42, scale: 0.85 },
        { at: 1850, type: 'burst', x: 0.72, y: 0.4, scale: 0.9 },
      ]
    : [
        { at: 40, type: 'burst', x: 0.3, y: 0.26, scale: 1.05 },
        { at: 180, type: 'burst', x: 0.7, y: 0.24, scale: 1.05 },
        { at: 420, type: 'burst', x: 0.5, y: 0.18, scale: 1.15 },
        { at: 640, type: 'rocket', x: 0.18, y: 0.32 },
        { at: 820, type: 'rocket', x: 0.82, y: 0.28 },
        { at: 1120, type: 'rocket', x: 0.4, y: 0.25 },
        { at: 1360, type: 'rocket', x: 0.62, y: 0.22 },
        { at: 1660, type: 'burst', x: 0.24, y: 0.38, scale: 0.92 },
        { at: 1840, type: 'burst', x: 0.76, y: 0.36, scale: 0.92 },
        { at: 2040, type: 'burst', x: 0.5, y: 0.3, scale: 1.0 },
      ];

  let scheduleIndex = 0;
  let rafId = 0;
  let stopped = false;
  let startTime = 0;
  let lastTime = 0;
  const fadeStartMs = Math.max(0, durationMs - 650);

  function stop() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', resize);
    canvas.remove();
    if (activeStop === stop) activeStop = null;
  }

  function frame(now) {
    if (stopped) return;
    if (!startTime) {
      startTime = now;
      lastTime = now;
    }
    const elapsed = now - startTime;
    const dt = Math.min((now - lastTime) / 16.6667, 2.2);
    lastTime = now;

    if (elapsed >= durationMs) {
      stop();
      return;
    }

    while (scheduleIndex < schedule.length && elapsed >= schedule[scheduleIndex].at) {
      const cue = schedule[scheduleIndex];
      scheduleIndex += 1;
      const palette = pickPalette();
      if (cue.type === 'burst') {
        spawnBurst(width * cue.x, height * cue.y, palette, cue.scale || 1);
      } else {
        launchRocket(cue.x, cue.y, palette);
      }
    }

    ctx.clearRect(0, 0, width, height);

    const globalAlpha = elapsed > fadeStartMs
      ? Math.max(0, 1 - (elapsed - fadeStartMs) / Math.max(1, durationMs - fadeStartMs))
      : 1;

    ctx.lineCap = 'round';

    for (let i = rockets.length - 1; i >= 0; i -= 1) {
      const r = rockets[i];
      r.px = r.x;
      r.py = r.y;
      r.x += r.vx * dt;
      r.y += r.vy * dt;

      ctx.globalAlpha = globalAlpha * 0.9;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(r.px, r.py);
      ctx.lineTo(r.x, r.y);
      ctx.stroke();

      if (r.y <= r.targetY) {
        spawnBurst(r.x, r.y, r.palette, rand(0.9, 1.15));
        rockets.splice(i, 1);
      }
    }

    for (let i = particles.length - 1; i >= 0; i -= 1) {
      const p = particles[i];
      p.px = p.x;
      p.py = p.y;
      const drag = Math.pow(p.drag, dt);
      p.vx *= drag;
      p.vy = p.vy * drag + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.alpha -= p.decay * dt;

      if (p.alpha <= 0.02) {
        particles.splice(i, 1);
        continue;
      }

      ctx.globalAlpha = p.alpha * globalAlpha;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = p.size;
      ctx.beginPath();
      ctx.moveTo(p.px, p.py);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();

      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * 0.52, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalAlpha = 1;
    rafId = requestAnimationFrame(frame);
  }

  activeStop = stop;
  rafId = requestAnimationFrame(frame);
  return stop;
}

export function maybePlaySeasonalFx(date = new Date()) {
  if (playedForLoad || prefersReducedMotion()) return false;
  const key = localDateKey(date);
  const match = SEASONAL_FX.find((item) => item.dates.includes(key));
  if (!match) return false;
  playedForLoad = true;
  if (match.effect === 'fireworks') {
    playFireworks({ durationMs: match.durationMs });
    return true;
  }
  return false;
}
