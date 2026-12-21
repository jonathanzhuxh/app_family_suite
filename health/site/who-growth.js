// WHO Child Growth Standards (0-60m) & WHO 2007 Reference (61-72m) for Boys.
// Pure zero-dependency inline SVG chart (DESIGN.md minimalist grid + tap-friendly readout).
import { escapeHtml } from '/shared/family-ui.js?v=10';

export const WHO_BOYS_HEIGHT = [
  { m: 0, p15: 47.9, p50: 49.9, p85: 51.8 },
  { m: 3, p15: 59.4, p50: 61.4, p85: 63.5 },
  { m: 6, p15: 65.4, p50: 67.6, p85: 69.8 },
  { m: 9, p15: 69.6, p50: 72.0, p85: 74.3 },
  { m: 12, p15: 73.3, p50: 75.7, p85: 78.2 },
  { m: 18, p15: 79.6, p50: 82.3, p85: 85.1 },
  { m: 24, p15: 84.6, p50: 87.8, p85: 91.0 },
  { m: 30, p15: 88.5, p50: 91.9, p85: 95.3 },
  { m: 36, p15: 92.2, p50: 96.1, p85: 99.9 },
  { m: 42, p15: 95.8, p50: 99.9, p85: 104.0 },
  { m: 48, p15: 99.1, p50: 103.3, p85: 107.6 },
  { m: 54, p15: 102.2, p50: 106.7, p85: 111.2 },
  { m: 60, p15: 105.2, p50: 110.0, p85: 114.8 },
  { m: 66, p15: 108.1, p50: 113.0, p85: 118.0 },
  { m: 72, p15: 110.9, p50: 116.0, p85: 121.1 },
];

export const WHO_BOYS_WEIGHT = [
  { m: 0, p15: 2.9, p50: 3.3, p85: 3.9 },
  { m: 3, p15: 5.6, p50: 6.4, p85: 7.2 },
  { m: 6, p15: 7.1, p50: 7.9, p85: 8.9 },
  { m: 9, p15: 8.0, p50: 8.9, p85: 10.0 },
  { m: 12, p15: 8.6, p50: 9.6, p85: 10.8 },
  { m: 18, p15: 9.8, p50: 10.9, p85: 12.3 },
  { m: 24, p15: 10.8, p50: 12.2, p85: 13.7 },
  { m: 30, p15: 11.8, p50: 13.3, p85: 15.0 },
  { m: 36, p15: 12.7, p50: 14.3, p85: 16.3 },
  { m: 42, p15: 13.5, p50: 15.3, p85: 17.5 },
  { m: 48, p15: 14.4, p50: 16.3, p85: 18.7 },
  { m: 54, p15: 15.2, p50: 17.3, p85: 19.9 },
  { m: 60, p15: 16.0, p50: 18.3, p85: 21.1 },
  { m: 66, p15: 16.9, p50: 19.4, p85: 22.4 },
  { m: 72, p15: 17.7, p50: 20.5, p85: 23.8 },
];

export function ageInMonths(birthdayIso, targetIso) {
  if (!birthdayIso || !targetIso) return null;
  const b = new Date(`${birthdayIso}T00:00:00`);
  const t = new Date(`${targetIso}T00:00:00`);
  if (Number.isNaN(b.getTime()) || Number.isNaN(t.getTime())) return null;
  const diffDays = (t.getTime() - b.getTime()) / 86400000;
  if (diffDays < 0) return null;
  return Math.round((diffDays / 30.4375) * 10) / 10;
}

export function interpolateWho(table, months) {
  if (months == null || months < 0 || months > table[table.length - 1].m) return null;
  for (let i = 0; i < table.length; i += 1) {
    if (table[i].m === months) return { ...table[i] };
    if (i < table.length - 1 && months > table[i].m && months < table[i + 1].m) {
      const a = table[i];
      const b = table[i + 1];
      const ratio = (months - a.m) / (b.m - a.m);
      return {
        m: months,
        p15: a.p15 + (b.p15 - a.p15) * ratio,
        p50: a.p50 + (b.p50 - a.p50) * ratio,
        p85: a.p85 + (b.p85 - a.p85) * ratio,
      };
    }
  }
  return null;
}

export function describePercentile(metric, months, value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0 || months == null) return '';
  const table = metric === 'weight' ? WHO_BOYS_WEIGHT : WHO_BOYS_HEIGHT;
  const ref = interpolateWho(table, months);
  if (!ref) return '超出 0–6 岁 WHO 曲线范围';
  if (num > ref.p85) return `高于 WHO P85（${ref.p85.toFixed(1)}）`;
  if (num >= ref.p50) return `WHO P50–P85（中位 ${ref.p50.toFixed(1)}）`;
  if (num >= ref.p15) return `WHO P15–P50（中位 ${ref.p50.toFixed(1)}）`;
  return `低于 WHO P15（${ref.p15.toFixed(1)}）`;
}

export function renderGrowthChartSvg({ metric = 'height', birthday = '', measurements = [] }) {
  const isWeight = metric === 'weight';
  const table = isWeight ? WHO_BOYS_WEIGHT : WHO_BOYS_HEIGHT;
  const unit = isWeight ? 'kg' : 'cm';

  const allPoints = measurements
    .map((row) => {
      const recordDate = row.record_date || row.date;
      const m = ageInMonths(birthday, recordDate);
      const raw = isWeight ? (row.weight_kg ?? row.weightKg) : (row.height_cm ?? row.heightCm);
      if (m == null || raw == null || raw === '') return null;
      const v = Number(raw);
      if (!Number.isFinite(v) || v <= 0) return null;
      const displayVal = isWeight ? Number(v.toFixed(2)) : Number(v.toFixed(1));
      return { m, v: displayVal, date: recordDate, note: row.note || '' };
    })
    .filter(Boolean)
    .sort((a, b) => a.m - b.m);

  // Exclude points outside WHO 0–72m domain rather than silently clamping them to the border.
  const points = allPoints.filter((p) => p.m >= 0 && p.m <= 72);
  const dataMaxV = points.reduce((mx, p) => Math.max(mx, p.v), 0);
  const dataMinV = points.reduce((mn, p) => Math.min(mn, p.v), Infinity);
  const minVal = Math.min(isWeight ? 2 : 45, Number.isFinite(dataMinV) ? Math.floor(dataMinV - 1) : Infinity);
  const maxVal = Math.max(isWeight ? 26 : 126, Math.ceil(dataMaxV + 2));

  const width = 720;
  const height = 290;
  const pad = { top: 28, right: 32, bottom: 38, left: 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const sx = (m) => pad.left + (m / 72) * plotW;
  const sy = (v) => pad.top + (1 - (v - minVal) / (maxVal - minVal)) * plotH;

  const toPath = (arr, fnX, fnY) =>
    arr.map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${fnX(pt).toFixed(1)},${fnY(pt).toFixed(1)}`).join(' ');

  const upperCoords = table.map((r) => `${sx(r.m).toFixed(1)},${sy(r.p85).toFixed(1)}`);
  const lowerCoords = [...table].reverse().map((r) => `${sx(r.m).toFixed(1)},${sy(r.p15).toFixed(1)}`);
  const bandPath = `M${upperCoords.join(' L')} L${lowerCoords.join(' L')} Z`;
  const p85Path = toPath(table, (r) => sx(r.m), (r) => sy(r.p85));
  const p50Path = toPath(table, (r) => sx(r.m), (r) => sy(r.p50));
  const p15Path = toPath(table, (r) => sx(r.m), (r) => sy(r.p15));

  // Minimal horizontal hairlines only (3 lines, zero vertical gridlines per DESIGN.md)
  const yTicks = isWeight ? [6, 14, 22] : [55, 85, 115];
  const xTicks = [0, 12, 24, 36, 48, 60, 72];

  const gridSvg = [
    ...yTicks.map((val) => {
      const y = sy(val).toFixed(1);
      return `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" class="chart-grid" />
        <text x="${pad.left - 8}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end" class="chart-axis-text">${val}</text>`;
    }),
    ...xTicks.map((m) => {
      const x = sx(m).toFixed(1);
      const label = m === 0 ? '出生' : `${m / 12} 岁`;
      return `<text x="${x}" y="${height - pad.bottom + 20}" text-anchor="middle" class="chart-axis-text">${label}</text>`;
    }),
  ].join('');

  const childPath = points.length >= 2 ? `<path d="${toPath(points, (p) => sx(p.m), (p) => sy(p.v))}" class="chart-child-line" />` : '';
  const childDots = points
    .map((p, idx) => {
      const cx = sx(p.m).toFixed(1);
      const cy = sy(p.v).toFixed(1);
      const isLast = idx === points.length - 1;
      const labelY = (Number(cy) < pad.top + 22 ? Number(cy) + 18 : Number(cy) - 10).toFixed(1);
      const labelAnchor = Number(cx) > width - 90 ? 'end' : (Number(cx) < pad.left + 32 ? 'start' : 'middle');
      const tip = `${p.date}（${Math.round(p.m)} 月龄）：${p.v} ${unit}${p.note ? ` · ${p.note}` : ''}`;
      return `<g class="chart-point">
        <circle cx="${cx}" cy="${cy}" r="${isLast ? 6 : 4.5}" class="chart-dot${isLast ? ' is-latest' : ''}" data-tip="${escapeHtml(tip)}" tabindex="0" role="button" aria-label="${escapeHtml(tip)}" />
        ${isLast ? `<text x="${cx}" y="${labelY}" text-anchor="${labelAnchor}" class="chart-point-label">${escapeHtml(`${p.v} ${unit}`)}</text>` : ''}
      </g>`;
    })
    .join('');

  const lastRef = table[table.length - 1];
  const refLabels = `
    <text x="${(sx(lastRef.m) - 4).toFixed(1)}" y="${(sy(lastRef.p85) - 5).toFixed(1)}" text-anchor="end" class="chart-ref-tag">P85</text>
    <text x="${(sx(lastRef.m) - 4).toFixed(1)}" y="${(sy(lastRef.p50) - 5).toFixed(1)}" text-anchor="end" class="chart-ref-tag is-p50">P50</text>
    <text x="${(sx(lastRef.m) - 4).toFixed(1)}" y="${(sy(lastRef.p15) + 14).toFixed(1)}" text-anchor="end" class="chart-ref-tag">P15</text>
  `;

  return `<svg viewBox="0 0 ${width} ${height}" class="growth-svg" role="img" aria-label="WHO 男童 0 至 6 岁${isWeight ? '体重' : '身高'}生长曲线">
    ${gridSvg}
    <path d="${bandPath}" class="chart-who-band" />
    <path d="${p85Path}" class="chart-who-edge" />
    <path d="${p15Path}" class="chart-who-edge" />
    <path d="${p50Path}" class="chart-who-p50" />
    ${refLabels}
    ${childPath}
    ${childDots}
    <text x="${pad.left}" y="14" class="chart-unit-label">单位：${unit}（阴影带为 WHO 男童 P15–P85）</text>
  </svg>`;
}
