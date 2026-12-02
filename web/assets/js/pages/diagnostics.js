// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Diagnostics & Reports page — topology chain, root-cause tree,
 * traceroute result display, and report export charts.
 */

/* ---- Topology Chain ---- */
function renderTopo() {
  const container = document.getElementById('topo-chain');
  if (!container) return;

  // NOTE: layers.local is TRUE when the local link is FAULTY (it is set from
  // link_failure events), unlike the other layers where true = healthy.
  const L = SL.diag.layers || {};
  // Icons follow common ops symbols from network topology / rack diagrams: a
  // workstation rather than a laptop for the terminal (this is a fixed site, not a
  // mobile device) and a cloud for the internet (the standard topology symbol). The
  // router and dish icons were already accurate.
  // Each layer is a { status, value } object, not a boolean. This used to read
  // `L.local ? 'bad' : 'ok'`, and since an object is always truthy the local router
  // always showed offline and Dishy/internet never changed. Use each layer's real
  // .status instead (falling back to dim when missing).
  const nodes = [
    { icon: 'fa-solid fa-desktop', label: t('tp_user'), status: 'ok' },
    { icon: 'fa-solid fa-network-wired', label: t('tp_router'), status: L.local?.status || 'dim' },
    { icon: 'fa-solid fa-satellite-dish', label: t('tp_dishy'), status: L.device?.status || 'dim' },
    { icon: 'fa-solid fa-cloud', label: t('tp_internet'), status: L.starlink?.status || 'dim' },
  ];

  const statusText = {
    ok: t('healthy'),
    warn: t('tp_degraded'),
    bad: t('tp_down'),
    dim: t('tp_unknown'),
  };

  let html = '';
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    html += '<div class="topo-node">';
    html += '<span class="node-icon st-' + n.status + '"><i class="' + n.icon + '"></i></span>';
    html += '<span class="node-label">' + n.label + '</span>';
    html += '<span class="node-status st-' + n.status + '">' + statusText[n.status] + '</span>';
    html += '</div>';
    if (i < nodes.length - 1) {
      // Draw the link after a failed hop as a red dashed line, pinpointing which
      // segment is broken instead of the whole chain looking the same with only an
      // icon changing colour.
      const broken = n.status === 'bad';
      html += '<span class="topo-link' + (broken ? ' st-bad' : '') + '"></span>';
    }
  }
  container.innerHTML = html;
}

/* ---- Availability by time slot ---- */
// The window (the range picked at the top) is cut into equal slots of a round
// length, one block each. Blocks and percentage come from the same source as
// the dashboard's connection strip (/api/dashboard/timeline), so the two pages
// use one definition: a block is offline when a sample in it had no traffic
// flowing, degraded on high latency / loss (the alert thresholds) or a reboot,
// unknown when collection was not running.

/** Slot lengths to choose from, in minutes: the shortest that gives at most 96 blocks. */
const AVAIL_SLOT_MIN = [1, 5, 10, 15, 30, 60, 120, 240, 480, 1440];

async function loadAvailabilityData() {
  if (typeof SL === 'undefined' || !SL.availStrip) return;
  try {
    const { from, to, hours } = SL._range();
    const slotMin =
      AVAIL_SLOT_MIN.find((m) => (hours * 60) / m <= 96) ||
      AVAIL_SLOT_MIN[AVAIL_SLOT_MIN.length - 1];
    const count = Math.max(1, Math.round((hours * 60) / slotMin));
    const tl = await API.get(
      '/api/dashboard/timeline?from=' + from + '&to=' + to + '&points=720&slots=' + count,
    );
    if (!tl || !Array.isArray(tl.strip)) return;
    // Share of samples with traffic flowing — the dashboard's "availability".
    let samples = 0;
    let online = 0;
    for (const p of tl.points || []) {
      samples += p.n || 0;
      online += p.online || 0;
    }
    const n = (status) => tl.strip.filter((s) => s.status === status).length;
    SL.availStrip = {
      slots: tl.strip,
      // The server may give fewer, wider blocks than asked for (never narrower
      // than one sample bucket): label what was actually drawn.
      slotMin: tl.strip.length ? (tl.to - tl.from) / tl.strip.length / 60_000 : slotMin,
      from: tl.from,
      pct: samples > 0 ? (online / samples) * 100 : null,
      offline: n('offline'),
      degraded: n('degraded'),
      unknown: n('unknown'),
    };
  } catch (e) {
    console.error('availability load error', e);
  }
}

/* ---- Root-Cause Tree ---- */
// Renders the diagnosis SL._loadDiagnostics() computed into SL.diag: a coloured
// conclusion box (verdict + located sentence) over four evidence rows, each
// showing the LAYER, its real measured value, and a status badge. Pure DOM so a
// language/theme switch just re-invokes it (via initDiagnosticsPage). It reads
// SL.diag.layers[k].{status,value,valueKey,valueParams}; text is translated here,
// at render time, so a cached diagnosis always shows in the current language.
// No fetching or thresholds live here.
function renderRootTree() {
  const host = document.getElementById('root-tree');
  if (!host || typeof SL === 'undefined') return;
  const layers = SL.diag.layers || {};
  const verdict = SL.diag.verdict || 'ok';

  const ICON = {
    ok: 'fa-circle-check',
    warn: 'fa-triangle-exclamation',
    bad: 'fa-circle-xmark',
    dim: 'fa-circle-question',
  };
  const BADGE = {
    ok: t('healthy'),
    warn: t('tp_degraded'),
    bad: t('tp_down'),
    dim: t('tp_unknown'),
  };

  // Conclusion box: border/tint by verdict, headline = SL.diag.rootCauseKey.
  let html = '<div class="rt-verdict st-' + verdict + '">';
  html +=
    '<div class="rt-verdict-title"><i class="fa-solid ' +
    ICON[verdict] +
    '"></i>' +
    '<span>' +
    SL.diagConclusion() +
    '</span></div>';
  html += '</div>';

  // Evidence rows, top (device) to bottom (local egress) — the physical path.
  const ROWS = [
    { key: 'device', label: t('rt_layer_device') },
    { key: 'obstruction', label: t('rt_layer_obstruction') },
    { key: 'starlink', label: t('rt_layer_starlink') },
    { key: 'mesh', label: t('rt_layer_mesh') },
    { key: 'local', label: t('rt_layer_local') },
  ];
  html += '<div class="rt-rows">';
  for (const r of ROWS) {
    const L = layers[r.key] || { status: 'dim', value: null };
    const st = L.status || 'dim';
    html += '<div class="rt-row st-' + st + '">';
    html += '<span class="rt-ico"><i class="fa-solid ' + ICON[st] + '"></i></span>';
    html += '<span class="rt-label">' + r.label + '</span>';
    // A layer carries either a language-neutral measurement (value: "3d 4h", "1.2%")
    // or an i18n key for a sentence (valueKey + valueParams).
    const val = L.valueKey ? tf(L.valueKey, L.valueParams) : L.value;
    html += '<span class="rt-value">' + (val != null && val !== '' ? val : '--') + '</span>';
    html += '<span class="rt-badge st-' + st + '">' + BADGE[st] + '</span>';
    html += '</div>';
  }
  html += '</div>';
  host.innerHTML = html;
}

/** Called by _onPageEnter() once the page is laid out — no extra delay here. */
function initDiagnosticsPage() {
  renderTopo();
  renderRootTree();
  loadAvailabilityData();
  initFaultCorrChart();
}

/* ---- Fault Correlation Chart ---- */
async function initFaultCorrChart() {
  const dom = document.getElementById('chart-fault-corr');
  if (!dom) return;
  if (SL._charts.faultCorr) SL._charts.faultCorr.dispose();

  const chart = echarts.init(dom, SL.$store?.theme?.mode === 'light' ? null : 'dark');
  SL._charts.faultCorr = chart;

  const sevNames = ['critical', 'warning', 'info'];
  const sevColors = { critical: '#ef4444', warning: '#f59e0b', info: '#38bdf8' };

  // i18n labels for the 4 fault modules
  const modLabels = {
    system: t('fmod_system'),
    antenna: t('fmod_antenna'),
    router: t('fmod_router'),
    internet: t('fmod_internet'),
  };

  chart.setOption({
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      backgroundColor: 'rgba(0,0,0,.8)',
      borderColor: '#1e3348',
    },
    legend: {
      data: sevNames.map((s) => t('severity_' + s) || s),
      bottom: 0,
      textStyle: { color: '#94a3b8', fontSize: 11 },
    },
    grid: { left: 80, right: 50, top: 16, bottom: 52 },
    xAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#64748b' },
    },
    yAxis: {
      type: 'category',
      data: ['system', 'antenna', 'router', 'internet'].map((m) => modLabels[m] || m),
      axisLine: { lineStyle: { color: '#334155' } },
      axisLabel: { color: '#cbd5e1', fontSize: 12 },
    },
    series: sevNames.map((s) => ({
      name: t('severity_' + s) || s,
      type: 'bar',
      stack: 'total',
      barWidth: 18,
      itemStyle: { color: sevColors[s], borderRadius: s === 'info' ? [0, 4, 4, 0] : 0 },
      label: { show: false },
      data: [0, 0, 0, 0],
    })),
  });

  // Load data — last 30 days aggregated by module
  try {
    // Fault frequency is rolled up per module and follows the top time range with a
    // 30-day floor (same reasoning as the availability trend: per-module frequency
    // over too short a window has no statistical meaning).
    const { from, to } = SL._range(30 * 24);
    const rows = await API.get('/api/alerts/agg?from=' + from + '&to=' + to + '&buckets=50');
    if (!Array.isArray(rows)) return;

    // Aggregate per-module severity counts over the full range
    const counts = { system: {}, antenna: {}, router: {}, internet: {} };
    for (const m of Object.keys(counts)) {
      for (const s of sevNames) counts[m][s] = 0;
    }
    for (const r of rows) {
      const mod = r.module;
      const sev = r.severity;
      if (counts[mod] != null && counts[mod][sev] != null) counts[mod][sev] += r.n || 0;
    }

    const modOrder = ['system', 'antenna', 'router', 'internet'];
    chart.setOption({
      series: sevNames.map((s) => ({
        data: modOrder.map((m) => (counts[m] ? counts[m][s] : 0)),
      })),
    });
  } catch (e) {
    console.error('fault corr chart load error', e);
  }
}
