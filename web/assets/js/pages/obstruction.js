// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Obstruction page — sky-view canvas + direction bars + trend chart.
 * The sky-view renders a 2D projected hemisphere from the 123×123 obstruction
 * matrix returned by GET /api/obstruction.
 */

/* ---- Sky View Canvas ---- */
let _skyCtx = null,
  _skyCanvas = null;
// Default view: north at the top of the screen, south at the bottom, east on the
// right (yaw 0), tilted so the dome reads in 3D. Double-click returns here.
const SKY_YAW0 = 0,
  SKY_PITCH0 = 0.5;
let _skyYaw = SKY_YAW0,
  _skyPitch = SKY_PITCH0; // orbit params
let _skyDragging = false,
  _skyLastX = 0,
  _skyLastY = 0;
let _skyRO = null,
  _skyAbort = null; // torn down on re-init so listeners don't stack
let _skyPts = []; // latest projected obstruction particles, for the hover tooltip

const AZ_STEP = 3.5; // azimuth sample step (deg) -> ~103 samples per ring
const EL_STEP = 3.5; // elevation sample step (deg) -> 0..90

/**
 * Read the obstruction value at (azimuth, elevation) out of the fisheye matrix.
 *
 * The 123x123 grid is a fisheye sky hemisphere: centre = zenith (el 90°), rim =
 * horizon (el 0°), azimuth measured clockwise from N (grid -y). Returns -1 for
 * unmapped / out-of-disc cells so callers can skip them rather than count them
 * as clear sky.
 *
 * Ported from web.zip's obstruction-canvas.js — keep in lockstep with the
 * server's computeObstructionStats() (server/src/grpc/obstruction-stats.ts).
 */
function sampleMatrix(m, az, el) {
  const rows = m.length;
  const cols = m[0] ? m[0].length : rows;
  const cy = (rows - 1) / 2;
  const cx = (cols - 1) / 2;
  const maxR = Math.min(cx, cy);

  const dist = maxR * (1 - el / 90); // zenith at centre, horizon at the rim
  const azR = (az * Math.PI) / 180;
  const r = Math.round(cy - dist * Math.cos(azR));
  const c = Math.round(cx + dist * Math.sin(azR));
  if (r < 0 || r >= rows || c < 0 || c >= cols) return -1;
  const v = m[r] ? m[r][c] : undefined;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : -1;
}

/**
 * The geostationary arc as seen from latitude `latDeg`: the sky positions of
 * satellites on the equator at 35 786 km, from 90° west to 90° east of the
 * site, kept where they are above the horizon. Starlink does not point near
 * this arc (to protect geostationary links), so the dish never measures the
 * band around it and the obstruction map has no data there. Only latitude
 * matters: the arc looks the same from every longitude. Returns [] without a
 * latitude, or where the arc never rises (beyond about ±81°).
 */
function geoArc(latDeg) {
  // The settings field is bound to a text input: '' or a numeric string.
  const lat = latDeg === '' || latDeg == null ? NaN : Number(latDeg);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return [];
  const RE = 6371,
    RG = 42164; // Earth radius, geostationary orbit radius (km)
  const p = (lat * Math.PI) / 180;
  const sp = Math.sin(p),
    cp = Math.cos(p);
  const pts = [];
  for (let d = -90; d <= 90; d += 1) {
    const dl = (d * Math.PI) / 180;
    // Satellite minus site, in Earth-centred axes with the site at longitude 0.
    const x = RG * Math.cos(dl) - RE * cp,
      y = RG * Math.sin(dl),
      z = -RE * sp;
    // Into the site's east / north / up axes.
    const e = y,
      n = -sp * x + cp * z,
      u = cp * x + sp * z;
    const el = (Math.atan2(u, Math.hypot(e, n)) * 180) / Math.PI;
    if (el <= 0) continue;
    pts.push({ az: ((Math.atan2(e, n) * 180) / Math.PI + 360) % 360, el });
  }
  return pts;
}

/**
 * True when a /api/obstruction payload is still in the dish's own frame
 * (FRAME_UT): the server could not read the dish's azimuth and tilt, so it
 * could not turn the map north-up. The centre is then the boresight, not the
 * zenith, and the top is the boresight azimuth, not north, so compass labels,
 * the geostationary arc, the boresight markers and per-direction figures would
 * all be drawn against the wrong axes; callers leave them out.
 */
function obsInDishFrame(d) {
  return !!d && d.referenceFrame === 'FRAME_UT';
}

/** Stroke style shared by the dome and the dashboard preview. */
const GEO_ARC_COLOR = 'rgba(167,139,250,.85)';

/**
 * Sky disc fill shared by the dome and the dashboard preview: slate grey rather
 * than black, so the disc does not stand out so harshly from the card. White
 * (clear) and red (obstructed) dots still read clearly on it.
 */
function obsDiscFill() {
  return document.documentElement.getAttribute('data-theme') === 'light' ? '#64748b' : '#334155';
}

/**
 * Project a sky (azimuth, elevation) onto the orbit-rotated 2D canvas.
 * Shared by the particle shell and the graticule so the grid always lies ON the
 * dome surface instead of drifting out of alignment with it.
 * Returns screen coords plus a depth key for back-to-front painting.
 */
function projectSky(az, el, cx, cy, R) {
  const elR = (el * Math.PI) / 180;
  const azR = (az * Math.PI) / 180;
  // Unit hemisphere: +y = zenith, az clockwise from -z (north).
  const horiz = Math.cos(elR);
  const x3 = horiz * Math.sin(azR);
  const y3 = Math.sin(elR);
  const z3 = -horiz * Math.cos(azR);
  return projectSkyXYZ(x3, y3, z3, cx, cy, R);
}

/**
 * Orbit-project a raw unit-sphere point (X=East, Y=Up, Z where North = -Z),
 * applying the current yaw/pitch. The antenna panel and boresight markers reuse
 * this so they share the dome's EXACT transform — a naive copy of the backup's
 * projectXYZ would misalign them, because this renderer pitches in the opposite
 * sign from web.zip's version. `z` is the depth key: smaller = farther (painted
 * first), matching how renderSkyView sorts the particle shell.
 */
function projectSkyXYZ(X, Y, Z, cx, cy, R) {
  const cosY = Math.cos(_skyYaw),
    sinY = Math.sin(_skyYaw);
  const cosP = Math.cos(_skyPitch),
    sinP = Math.sin(_skyPitch);
  const rx = X * cosY - Z * sinY;
  const rz = X * sinY + Z * cosY;
  const ry = Y * cosP - rz * sinP;
  const rz2 = Y * sinP + rz * cosP;
  return { sx: cx + rx * R, sy: cy - ry * R, z: rz2 };
}

/** Sky direction (az/el) -> unit vector in the renderer's frame (X=East, Y=Up,
 *  North = -Z). Used to orient the antenna panel along the physical boresight. */
function skyDir(az, el) {
  const elR = (el * Math.PI) / 180,
    azR = (az * Math.PI) / 180;
  const h = Math.cos(elR);
  return { X: h * Math.sin(azR), Y: Math.sin(elR), Z: -h * Math.cos(azR) };
}

/**
 * Antenna dish-face panel: a flat rectangular particle grid perpendicular to the
 * boresight, floating just inside the dome base. Ported from web.zip's
 * buildPanelPoints — the in-plane basis math is convention-independent, only the
 * projector differs (we pass projectSkyXYZ so it tracks this dome). Returns
 * projected {sx,sy,z,color,panel} points to merge into the depth sort.
 */
const PANEL_DIST = 0.08,
  PANEL_HW = 0.15,
  PANEL_HH = 0.09,
  PANEL_SU = 0.022,
  PANEL_SV = 0.02;
function buildAntennaPanel(boresight, cx, cy, R) {
  if (!boresight || boresight.az == null || boresight.el == null) return [];
  const D = skyDir(boresight.az, boresight.el);
  // right = D × worldUp (Y), normalized; falls back to East if D ~ vertical.
  let rx = -D.Z,
    rz = D.X;
  let rlen = Math.hypot(rx, rz);
  if (rlen < 1e-3) {
    rx = 1;
    rz = 0;
    rlen = 1;
  }
  const ux = rx / rlen,
    uz = rz / rlen;
  // up-in-plane = right × D
  const vx = -uz * D.Y,
    vy = uz * D.X - ux * D.Z,
    vz = ux * D.Y;
  const vlen = Math.hypot(vx, vy, vz) || 1;
  const uvx = vx / vlen,
    uvy = vy / vlen,
    uvz = vz / vlen;
  const Cx = D.X * PANEL_DIST,
    Cy = D.Y * PANEL_DIST,
    Cz = D.Z * PANEL_DIST;
  const out = [];
  const push = (u, v, color) => {
    const X = Cx + u * ux + v * uvx;
    const Y = Cy + v * uvy;
    const Z = Cz + u * uz + v * uvz;
    const p = projectSkyXYZ(X, Y, Z, cx, cy, R);
    out.push({ sx: p.sx, sy: p.sy, z: p.z, color, panel: true });
  };
  for (let u = -PANEL_HW + PANEL_SU; u < PANEL_HW - 1e-9; u += PANEL_SU)
    for (let v = -PANEL_HH + PANEL_SV; v < PANEL_HH - 1e-9; v += PANEL_SV) push(u, v, '#22d3ee');
  for (let u = -PANEL_HW; u <= PANEL_HW + 1e-9; u += PANEL_SU) {
    push(u, -PANEL_HH, '#67e8f9');
    push(u, PANEL_HH, '#67e8f9');
  }
  for (let v = -PANEL_HH; v <= PANEL_HH + 1e-9; v += PANEL_SV) {
    push(-PANEL_HW, v, '#67e8f9');
    push(PANEL_HW, v, '#67e8f9');
  }
  return out;
}

function initSkyView() {
  const wrap = document.getElementById('sky-view');
  const canvas = document.getElementById('canvas-sky');
  if (!wrap || !canvas) return;

  // Tear down the previous generation first — this runs on every page enter and
  // observers/listeners would otherwise stack up for the life of the session.
  if (_skyRO) {
    _skyRO.disconnect();
    _skyRO = null;
  }
  if (_skyAbort) _skyAbort.abort();
  _skyAbort = new AbortController();
  const sig = { signal: _skyAbort.signal };

  _skyCanvas = canvas;
  _skyCtx = canvas.getContext('2d');

  // Resize observer
  const ro = new ResizeObserver(() => {
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    // Obstruction and calibration share one page, switched by x-show tabs, so the
    // hidden container is 0×0. Sizing the canvas to 0 then means ResizeObserver may
    // not fire when switching back (no size change), leaving a blank chart.
    if (w === 0 || h === 0) return;
    canvas.width = w * devicePixelRatio;
    canvas.height = h * devicePixelRatio;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    if (SL.obsData.matrix) renderSkyView();
  });
  ro.observe(wrap);
  _skyRO = ro;

  // Mouse orbit
  canvas.addEventListener(
    'mousedown',
    (e) => {
      _skyDragging = true;
      _skyLastX = e.clientX;
      _skyLastY = e.clientY;
    },
    sig,
  );
  canvas.addEventListener(
    'mousemove',
    (e) => {
      if (!_skyDragging) {
        showSkyTip(e);
        return;
      }
      const dx = (e.clientX - _skyLastX) * 0.005;
      const dy = (e.clientY - _skyLastY) * 0.005;
      _skyYaw += dx;
      _skyPitch = Math.max(0.1, Math.min(1.5, _skyPitch + dy));
      _skyLastX = e.clientX;
      _skyLastY = e.clientY;
      if (SL.obsData.matrix) renderSkyView();
    },
    sig,
  );
  canvas.addEventListener('mouseleave', hideSkyTip, sig);
  window.addEventListener(
    'mouseup',
    () => {
      _skyDragging = false;
    },
    sig,
  );
  canvas.addEventListener(
    'dblclick',
    () => {
      _skyYaw = SKY_YAW0;
      _skyPitch = SKY_PITCH0;
      if (SL.obsData.matrix) renderSkyView();
    },
    sig,
  );

  // Touch
  canvas.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 1) {
        _skyDragging = true;
        _skyLastX = e.touches[0].clientX;
        _skyLastY = e.touches[0].clientY;
      }
    },
    sig,
  );
  canvas.addEventListener(
    'touchmove',
    (e) => {
      if (!_skyDragging || e.touches.length !== 1) return;
      const dx = (e.touches[0].clientX - _skyLastX) * 0.005;
      const dy = (e.touches[0].clientY - _skyLastY) * 0.005;
      _skyYaw += dx;
      _skyPitch = Math.max(0.1, Math.min(1.5, _skyPitch + dy));
      _skyLastX = e.touches[0].clientX;
      _skyLastY = e.touches[0].clientY;
      if (SL.obsData.matrix) renderSkyView();
    },
    sig,
  );
  canvas.addEventListener(
    'touchend',
    () => {
      _skyDragging = false;
    },
    sig,
  );

  if (SL.obsData.matrix) renderSkyView();
}

function renderSkyView() {
  const canvas = _skyCanvas;
  const ctx = _skyCtx;
  if (!canvas || !ctx) return initSkyView();
  const m = SL.obsData.matrix;
  if (!m || !m.length) return;

  const w = canvas.width,
    h = canvas.height;
  const cx = w / 2,
    cy = h / 2;
  const R = Math.min(cx, cy) * 0.85;

  ctx.clearRect(0, 0, w, h);

  // Background
  ctx.fillStyle = obsDiscFill();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.fill();

  // Build particles by sampling an (azimuth, elevation) grid and reverse-looking
  // each sample up in the matrix. The matrix is NOT a regular (el, az) grid — it
  // is a FISHEYE projection of the sky hemisphere: centre = zenith (el 90°), rim
  // = horizon (el 0°). Walking it row-major and treating row as elevation warps
  // the dome and scrambles every direction.
  const particles = [];

  for (let el = 0; el <= 90; el += EL_STEP) {
    for (let az = 0; az < 360; az += AZ_STEP) {
      const v = sampleMatrix(m, az, el);
      if (v < 0) continue; // outside the disc, or unmapped
      const pt = projectSky(az, el, cx, cy, R);
      particles.push({ sx: pt.sx, sy: pt.sy, z: pt.z, v, az, el });
    }
  }

  // Merge the antenna dish-face panel into the same depth-sorted list so it
  // occludes correctly against the shell as the dome orbits.
  // Earth-referenced overlays (antenna panel, geostationary arc, compass
  // labels, boresight markers) only make sense on a north-up map.
  const earth = !SL.obsData.dishFrame;
  if (earth) {
    for (const pp of buildAntennaPanel(SL.obsData.boresight, cx, cy, R)) particles.push(pp);
  }

  // Paint back-to-front (smaller z = farther = first).
  particles.sort((a, b) => a.z - b.z);

  const sz = 2.5 * devicePixelRatio;
  for (const p of particles) {
    if (p.panel) {
      // Square particles for the antenna panel — reads as a flat dish face.
      ctx.fillStyle = p.color;
      const s = 2.4 * devicePixelRatio;
      ctx.fillRect(p.sx - s / 2, p.sy - s / 2, s, s);
    } else {
      ctx.fillStyle = colorForObs(p.v);
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, sz, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // Cache obstruction particles (not the panel) for the hover tooltip.
  _skyPts = particles.filter((p) => !p.panel);

  // Graticule: elevation rings traced through the SAME projection as the
  // particles, so the grid reads as lying on the dome instead of floating in
  // front of a flat circle.
  for (const el of [0, 15, 30, 45, 60, 75]) {
    ctx.strokeStyle = el === 0 ? 'rgba(203,213,225,.4)' : 'rgba(203,213,225,.14)';
    ctx.lineWidth = (el === 0 ? 1.6 : 1) * devicePixelRatio;
    ctx.beginPath();
    for (let az = 0; az <= 360; az += 3) {
      const p = projectSky(az, el, cx, cy, R);
      if (az === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    }
    ctx.stroke();
  }

  // The geostationary arc, dashed: the empty band around it is sky Starlink
  // never points into, not missing data.
  const arc = earth ? geoArc(SL.obsLat) : [];
  if (arc.length > 1) {
    ctx.save();
    ctx.strokeStyle = GEO_ARC_COLOR;
    ctx.lineWidth = 1.5 * devicePixelRatio;
    ctx.setLineDash([6 * devicePixelRatio, 4 * devicePixelRatio]);
    ctx.beginPath();
    arc.forEach((a, i) => {
      const p = projectSky(a.az, a.el, cx, cy, R);
      if (i === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    });
    ctx.stroke();
    ctx.restore();
  }

  // Cardinal labels, placed at their true azimuth just outside the horizon ring.
  ctx.fillStyle = '#64748b';
  ctx.font = 'bold ' + 11 * devicePixelRatio + 'px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const d of earth
    ? [
        { az: 0, label: 'N' },
        { az: 90, label: 'E' },
        { az: 180, label: 'S' },
        { az: 270, label: 'W' },
      ]
    : []) {
    const p = projectSky(d.az, 0, cx, cy, R * 1.07);
    ctx.fillText(d.label, p.sx, p.sy);
  }
  ctx.textBaseline = 'alphabetic';

  // Green receiver dot at the dome base centre.
  ctx.fillStyle = '#4ade80';
  ctx.beginPath();
  ctx.arc(cx, cy, 3.6 * devicePixelRatio, 0, Math.PI * 2);
  ctx.fill();

  // Boresight markers: physical facing (cyan) + desired beam target (magenta).
  // These sit on the dome surface at the dish's actual/desired (az, el), tying
  // the antenna panel to a point on the sky it is aimed at.
  const bs = earth ? SL.obsData.boresight : null;
  if (bs && bs.az != null && bs.el != null) {
    const p = projectSky(bs.az, bs.el, cx, cy, R);
    ctx.strokeStyle = 'rgba(34,211,238,.55)';
    ctx.lineWidth = 2 * devicePixelRatio;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(p.sx, p.sy);
    ctx.stroke();
    ctx.fillStyle = 'rgba(34,211,238,.22)';
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, 9 * devicePixelRatio, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#22d3ee';
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, 4.5 * devicePixelRatio, 0, Math.PI * 2);
    ctx.fill();
    if (bs.desiredAz != null && bs.desiredEl != null) {
      const dp = projectSky(bs.desiredAz, bs.desiredEl, cx, cy, R);
      ctx.fillStyle = 'rgba(217,70,239,.2)';
      ctx.beginPath();
      ctx.arc(dp.sx, dp.sy, 6.5 * devicePixelRatio, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#d946ef';
      ctx.beginPath();
      ctx.arc(dp.sx, dp.sy, 3.2 * devicePixelRatio, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // No stats box on the dome: the same two figures sit in the statistics card
  // beside it, and the box covered the southern sky.
}

function colorForObs(v) {
  if (v == null) return 'rgba(100,116,139,.3)';
  if (v < 0.02) return 'rgba(226,232,240,.6)'; // clear
  if (v < 0.1) return '#f59e0b'; // mild
  return '#ef4444'; // severe
}

/**
 * Small top-down preview of the obstruction map for the dashboard, in the style
 * of the Starlink app's obstruction view: a grey disc inside a bold ring,
 * filled with a sunflower (golden-angle) pattern of dots — white where the sky
 * is clear, red where it is obstructed — that shrink towards the horizon.
 * Centre = zenith, rim = horizon, north up. The outlined triangle on top marks
 * north; the filled one marks the direction the dish faces (`boresightAz`,
 * degrees clockwise from north; omitted when unknown). Sky the dish has not
 * mapped yet gets no dot. With the site latitude (`latDeg`) the geostationary
 * arc is drawn dashed, which explains the empty band around it. With
 * `dishFrame` (map not north-up, see obsInDishFrame) only the dots are drawn.
 */
function renderObsMini(m, boresightAz, latDeg, dishFrame) {
  const canvas = document.getElementById('canvas-obs-mini');
  if (!canvas || !m || !m.length) return;
  const css = canvas.clientWidth || 132;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.height = Math.round(css * dpr);
  const ctx = canvas.getContext('2d');
  const size = canvas.width;
  const c = size / 2;
  const light = document.documentElement.getAttribute('data-theme') === 'light';
  const ink = light ? '#0f172a' : '#ffffff'; // ring + dish marker, against the card
  const ringW = size * 0.022;
  const mark = size * 0.05; // triangle size; the ring leaves this much margin
  const R = c - mark * 1.5 - ringW / 2; // ring centre-line radius
  const inner = R - ringW; // dots stay inside this

  ctx.clearRect(0, 0, size, size);
  ctx.beginPath();
  ctx.arc(c, c, R, 0, Math.PI * 2);
  ctx.fillStyle = obsDiscFill();
  ctx.fill();

  // Sunflower pattern: point i at radius sqrt(i/N), turned by the golden angle
  // each step, which spreads the dots evenly over the disc.
  // More dots on a bigger canvas rather than bigger dots: about 520 at the
  // original 148 px, the same dot size in pixels when it is drawn larger.
  const N = Math.round(520 * Math.max(1, (css / 148) ** 2));
  const GOLDEN = Math.PI * (3 - Math.sqrt(5));
  const maxDot = inner * 0.034 * Math.sqrt(520 / N);
  for (let i = 0; i < N; i++) {
    const f = Math.sqrt((i + 0.5) / N); // 0 = zenith, 1 = horizon
    const th = i * GOLDEN;
    const v = sampleMatrix(m, (th * 180) / Math.PI, 90 * (1 - f));
    if (v < 0) continue; // unmapped
    const blocked = v >= 0.02;
    // Dots shrink towards the rim.
    const rad = maxDot * (1 - 0.72 * f * f);
    ctx.beginPath();
    ctx.arc(c + inner * f * Math.sin(th), c - inner * f * Math.cos(th), rad, 0, Math.PI * 2);
    ctx.fillStyle = blocked ? '#ff4d3a' : '#ffffff';
    ctx.fill();
  }

  // The geostationary arc, dashed, as on the obstruction page's dome.
  const arc = dishFrame ? [] : geoArc(latDeg);
  if (arc.length > 1) {
    ctx.save();
    ctx.strokeStyle = GEO_ARC_COLOR;
    ctx.lineWidth = Math.max(1, size * 0.008);
    ctx.setLineDash([size * 0.025, size * 0.018]);
    ctx.beginPath();
    arc.forEach((a, i) => {
      const f = 1 - a.el / 90;
      const th = (a.az * Math.PI) / 180;
      const x = c + inner * f * Math.sin(th),
        y = c - inner * f * Math.cos(th);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  }

  ctx.beginPath();
  ctx.arc(c, c, R, 0, Math.PI * 2);
  ctx.strokeStyle = ink;
  ctx.lineWidth = ringW;
  ctx.stroke();

  // A triangle just outside the ring at azimuth `az`, pointing at the centre
  // when `inward`, away from it otherwise.
  const triangle = (az, inward, filled) => {
    const a = (az * Math.PI) / 180;
    ctx.save();
    ctx.translate(c + (R + mark * 0.95) * Math.sin(a), c - (R + mark * 0.95) * Math.cos(a));
    ctx.rotate(a + (inward ? Math.PI : 0));
    ctx.beginPath();
    ctx.moveTo(0, -mark * 0.55);
    ctx.lineTo(mark * 0.6, mark * 0.5);
    ctx.lineTo(-mark * 0.6, mark * 0.5);
    ctx.closePath();
    if (filled) {
      ctx.fillStyle = ink;
      ctx.fill();
    } else {
      ctx.strokeStyle = light ? '#64748b' : '#8b95a5';
      ctx.lineWidth = Math.max(1, dpr);
      ctx.stroke();
    }
    ctx.restore();
  };
  if (dishFrame) return;
  triangle(0, false, false); // north
  if (typeof boresightAz === 'number' && Number.isFinite(boresightAz)) {
    triangle(boresightAz, true, true); // where the dish faces
  }
}

const _SKY_DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
/** Hover tooltip: nearest obstruction particle's direction / az / el / value.
 *  Ported from web.zip's attachTip — finds the closest cached _skyPts point in
 *  device-pixel space and shows it in the fixed #sky-tip element. */
function showSkyTip(e) {
  const tip = document.getElementById('sky-tip');
  const canvas = _skyCanvas;
  if (!tip || !canvas || !_skyPts.length) return;
  const rect = canvas.getBoundingClientRect();
  const sx = ((e.clientX - rect.left) / rect.width) * canvas.width;
  const sy = ((e.clientY - rect.top) / rect.height) * canvas.height;
  let best = null,
    bd = 1e9;
  for (const p of _skyPts) {
    const d = (p.sx - sx) ** 2 + (p.sy - sy) ** 2;
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  const hitR = 22 * devicePixelRatio;
  if (!best || bd > hitR * hitR) {
    tip.style.display = 'none';
    return;
  }
  const dir = _SKY_DIRS[Math.round(best.az / 45) % 8];
  tip.style.display = 'block';
  tip.style.left = e.clientX + 14 + 'px';
  tip.style.top = e.clientY + 14 + 'px';
  // Direction and elevation are meaningless on a map that is not north-up.
  const where = SL.obsData.dishFrame
    ? ''
    : '<b>' +
      dir +
      '</b> · az ' +
      Math.round(best.az) +
      '° · ' +
      t('sky_el') +
      ' ' +
      Math.round(best.el) +
      '°<br>';
  tip.innerHTML =
    where +
    t('obstruction_rate') +
    ': <b>' +
    (best.v < 0 ? '—' : (best.v * 100).toFixed(1) + '%') +
    '</b>';
}
function hideSkyTip() {
  const tip = document.getElementById('sky-tip');
  if (tip) tip.style.display = 'none';
}

/**
 * Status tone for an obstruction share (0..1): '' while it is negligible,
 * 'warn' once it costs some connectivity, 'danger' when outages are likely.
 * Shared by the dashboard and obstruction pages so the same figure is never
 * green in one place and amber in another.
 */
function obsTone(fraction) {
  if (fraction == null || !Number.isFinite(fraction)) return '';
  if (fraction >= 0.1) return 'danger';
  if (fraction >= 0.02) return 'warn';
  return '';
}

/* ---- Direction Bars ---- */
function renderDirBars() {
  const container = document.getElementById('dir-bars');
  if (!container) return;
  const dirs = SL.obsData.dirs || {};
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  let html = '';
  for (const d of names) {
    // null = the dish has not measured that sector: an empty bar and "—".
    const known = dirs[d] != null && Number.isFinite(dirs[d]);
    const pct = known ? dirs[d] * 100 : 0;
    html += '<div class="dir-bar-row">';
    html += '<span class="dir-label">' + d + '</span>';
    html +=
      '<span class="dir-track"><span class="dir-fill ' +
      (known ? obsTone(pct / 100) : '') +
      '" style="width:' +
      pct +
      '%;display:block"></span></span>';
    html += '<span class="text-xs text-muted">' + (known ? pct.toFixed(1) + '%' : '—') + '</span>';
    html += '</div>';
  }
  container.innerHTML = html;
}

/* ---- Obstruction Trend Chart ---- */
function initObsTrendChart() {
  const dom = document.getElementById('chart-obs-trend');
  if (!dom) return;
  if (SL._charts.obsTrend) SL._charts.obsTrend.dispose();

  const chart = echarts.init(dom, SL.$store?.theme?.mode === 'light' ? null : 'dark');
  SL._charts.obsTrend = chart;

  chart.setOption({
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(0,0,0,.8)',
      borderColor: '#1e3348',
      textStyle: { fontSize: 12 },
      // Values are 0..1 fractions: show them as a percentage with 2 decimals.
      valueFormatter: (v) => (v == null || !Number.isFinite(v) ? '--' : (v * 100).toFixed(2) + '%'),
    },
    grid: { left: 58, right: 20, top: 16, bottom: 24 },
    xAxis: {
      type: 'time',
      axisLabel: { color: '#64748b', fontSize: 10 },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      name: '%',
      axisLabel: { color: '#94a3b8', fontSize: 10, formatter: (v) => (v * 100).toFixed(2) + '%' },
      splitLine: { lineStyle: { color: '#1e3348', type: 'dashed' } },
      min: 0,
      // Up to the next 10 %, at least 10 %: on a fixed 0–100 % scale a few
      // percent of obstruction was a flat line on the floor.
      max: (v) => Math.min(1, Math.max(0.1, Math.ceil(v.max * 10) / 10)),
    },
    series: [
      {
        type: 'line',
        smooth: true,
        showSymbol: false,
        data: [],
        lineStyle: { color: '#f59e0b', width: 2 },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(245,158,11,.3)' },
            { offset: 1, color: 'rgba(245,158,11,0)' },
          ]),
        },
        itemStyle: { color: '#f59e0b' },
      },
    ],
  });

  loadObsTrend();
  return chart;
}

async function loadObsTrend() {
  if (!SL._charts.obsTrend) return;
  try {
    // /api/obstruction/history — {ts, overall, clear_pct} rows, the same
    // matrix-derived quantity the dome overlay shows (server/src/grpc/
    // obstruction-stats.ts), so the curve and the live stats agree by
    // construction. NOT /api/history: that one aggregates metric_raw, whose
    // bucket rows carry no obstruction column at all (and returns a bare
    // array, so the old `data.rows` guard never passed).
    // The obstruction trend follows the top time-range filter (SL._range comes from the Alpine component in index.html).
    const { from, to } = SL._range();
    const rows = await API.get(
      '/api/obstruction/history?from=' + from + '&to=' + to + '&limit=5000',
    );
    if (!Array.isArray(rows)) return;
    const pts = [];
    for (const r of rows) {
      if (r.overall != null) pts.push([r.ts, r.overall]);
    }
    if (!pts.length) return;
    SL._charts.obsTrend.setOption({ series: [{ data: pts }] });
  } catch (e) {
    console.error('obs trend load error', e);
  }
}

/** Called from Alpine page enter */
/** Called by _onPageEnter() once the page is laid out — no extra delay here. */
function initObstructionPage() {
  initSkyView();
  if (SL.obsData.dirs) renderDirBars();
  initObsTrendChart();
}
