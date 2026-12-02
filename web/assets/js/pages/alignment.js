// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Alignment page — SVG compass rendering showing target vs current boresight.
 * Data from GET /api/status (boresight_azimuth/elevation) and
 * GET /api/dish/calibration (target_azimuth/elevation + recommendations).
 */

function renderCompass(tgtAz, curAz) {
  const svg = document.getElementById('svg-compass');
  if (!svg) return;

  svg.innerHTML = '';

  // Compass face
  const face = makeEl('circle', {
    cx: 0,
    cy: 0,
    r: 100,
    fill: 'var(--sl-card-alt)',
    stroke: 'var(--sl-border)',
    'stroke-width': 2,
  });
  svg.appendChild(face);

  // Tick marks every 15°
  for (let deg = 0; deg < 360; deg += 15) {
    const a = ((deg - 90) * Math.PI) / 180;
    const inner = deg % 45 === 0 ? 82 : deg % 15 === 0 ? 88 : 92;
    const x1 = Math.cos(a) * inner,
      y1 = Math.sin(a) * inner;
    const x2 = Math.cos(a) * 95,
      y2 = Math.sin(a) * 95;
    const tick = makeEl('line', {
      x1,
      y1,
      x2,
      y2,
      stroke: 'var(--sl-text-muted)',
      'stroke-width': deg % 45 === 0 ? 2 : 1,
    });
    svg.appendChild(tick);

    if (deg % 45 === 0) {
      const labels = {
        0: 'N',
        45: 'NE',
        90: 'E',
        135: 'SE',
        180: 'S',
        225: 'SW',
        270: 'W',
        315: 'NW',
      };
      const lx = Math.cos(a) * 72,
        ly = Math.sin(a) * 72;
      const txt = makeEl('text', {
        x: lx,
        y: ly,
        fill: 'var(--sl-text-dim)',
        'font-size': 11,
        'font-weight': 'bold',
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
      });
      txt.textContent = labels[deg];
      svg.appendChild(txt);
    }
  }

  // Target wedge (acceptable range ±15°)
  if (tgtAz != null) {
    const tgt = parseFloat(tgtAz);
    const startAngle = ((tgt - 15 - 90) * Math.PI) / 180;
    const endAngle = ((tgt + 15 - 90) * Math.PI) / 180;
    const wedgePath = describeArc(0, 0, 80, startAngle, endAngle);
    const wedge = makeEl('path', {
      d: wedgePath,
      fill: 'rgba(34,197,94,.08)',
      stroke: 'rgba(34,197,94,.3)',
      'stroke-width': 1.5,
      'stroke-dasharray': '4,3',
    });
    svg.appendChild(wedge);

    // Target marker
    const ta = ((tgt - 90) * Math.PI) / 180;
    const tmx = Math.cos(ta) * 78,
      tmy = Math.sin(ta) * 78;
    const tDot = makeEl('circle', { cx: tmx, cy: tmy, r: 4, fill: '#22c55e' });
    svg.appendChild(tDot);
  }

  // Current boresight needle
  if (curAz != null) {
    const ca = ((parseFloat(curAz) - 90) * Math.PI) / 180;
    const nx = Math.cos(ca) * 70,
      ny = Math.sin(ca) * 70;
    // Needle line
    const needle = makeEl('line', {
      x1: 0,
      y1: 0,
      x2: nx,
      y2: ny,
      stroke: '#f59e0b',
      'stroke-width': 2.5,
      'stroke-linecap': 'round',
    });
    svg.appendChild(needle);
    // Arrowhead
    const head = makeEl('circle', { cx: nx, cy: ny, r: 5, fill: '#f59e0b' });
    svg.appendChild(head);
  }

  // Center dot
  const center = makeEl('circle', { cx: 0, cy: 0, r: 3, fill: 'var(--sl-text)' });
  svg.appendChild(center);
}

function makeEl(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function describeArc(cx, cy, r, startAngle, endAngle) {
  const x1 = cx + r * Math.cos(startAngle),
    y1 = cy + r * Math.sin(startAngle);
  const x2 = cx + r * Math.cos(endAngle),
    y2 = cy + r * Math.sin(endAngle);
  const large = endAngle - startAngle > Math.PI ? 1 : 0;
  return `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`;
}

function initAlignmentPage() {
  // The Alpine _loadAlignment calls renderCompass after data arrives
}
