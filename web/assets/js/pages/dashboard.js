// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Dashboard page — ECharts chart rendering + real-time data refresh.
 * Called by the Alpine.js slMonitor() component after DOM is ready.
 *
 * Everything time-based on the page (both charts, the metric-card trends, the
 * status strip, the stale-data banner and the 24 h overview) comes from one
 * /api/dashboard/timeline response, so they always describe the same window and
 * the same gaps. Layout and gap handling follow DishyWarden's dashboard.
 */

/** Chart colours from the active theme's CSS variables (charts are rebuilt on a
 *  theme switch), so grid lines and labels fit the light theme too. */
function dashChartColors() {
  const css = getComputedStyle(document.documentElement);
  const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  return {
    border: v('--sl-border', '#1e3348'),
    dim: v('--sl-text-dim', '#94a3b8'),
    muted: v('--sl-text-muted', '#64748b'),
    down: v('--sl-series-down', '#22d3ee'),
    up: v('--sl-series-up', '#a78bfa'),
    font: getComputedStyle(document.body).fontFamily,
  };
}

/* ---- Latency & Loss Trend (dual Y-axis) ---- */
function initLatencyChart() {
  const dom = document.getElementById('chart-latency');
  if (!dom) return;
  if (SL._charts.latency) SL._charts.latency.dispose();

  const chart = echarts.init(dom, SL.$store?.theme?.mode === 'light' ? null : 'dark');
  SL._charts.latency = chart;
  const c = dashChartColors();

  // Two stacked panels on one time axis: latency on top, loss as thin bars in a
  // short strip below. On a shared panel a 3 % loss blip was drawn as tall as
  // the latency curve and drowned it. Between them a thin strip carries a tick
  // per satellite switch: tall and bright when latency confirmed it, short and
  // faint when it is predicted only. Confirmed switches also get a vertical
  // line through the latency panel.
  const x = (gridIndex, labels) => ({
    type: 'time',
    gridIndex,
    axisLine: { lineStyle: { color: c.border } },
    axisTick: { show: labels },
    axisLabel: { show: labels, color: c.muted, fontSize: 10 },
    splitLine: { show: false },
  });
  const option = {
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(0,0,0,.8)',
      borderColor: '#1e3348',
      textStyle: { fontSize: 12, fontFamily: c.font },
      formatter: latencyTooltip,
    },
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    legend: {
      data: [t('latency'), t('loss'), t('sat_switch'), t('sat_switch_predicted')],
      bottom: 0,
      textStyle: { color: c.dim, fontSize: 11 },
    },
    grid: [
      { left: 56, right: 20, top: 16, bottom: 128 },
      { left: 56, right: 20, height: 52, bottom: 52 },
      { left: 56, right: 20, height: 10, bottom: 112 },
    ],
    xAxis: [x(0, false), x(1, true), { ...x(2, false), axisLine: { show: false } }],
    yAxis: [
      {
        type: 'value',
        gridIndex: 0,
        axisLabel: { color: c.dim, fontSize: 10, formatter: '{value} ms' },
        splitLine: { lineStyle: { color: c.border, type: 'dashed' } },
      },
      {
        type: 'value',
        gridIndex: 1,
        min: 0,
        // At least 0–5 %, so a 0.1 % blip stays a blip; labels only at the ends.
        max: (v) => Math.max(5, Math.ceil(v.max)),
        axisLabel: {
          color: c.dim,
          fontSize: 10,
          formatter: '{value}%',
          showMinLabel: true,
          showMaxLabel: true,
        },
        splitNumber: 1,
        splitLine: { show: false },
      },
      { type: 'value', gridIndex: 2, min: 0, max: 1, show: false },
    ],
    series: [
      {
        name: t('latency'),
        type: 'line',
        smooth: true,
        showSymbol: false,
        connectNulls: false,
        data: [],
        lineStyle: { color: '#3b82f6', width: 2 },
        itemStyle: { color: '#3b82f6' },
        areaStyle: { color: '#3b82f6', opacity: 0.12 },
        markLine: {
          silent: true,
          symbol: 'none',
          data: [{ yAxis: 100, lineStyle: { color: '#f59e0b', type: 'dashed', width: 1 } }],
          label: { show: false },
        },
      },
      {
        name: t('loss'),
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: [],
        barMinWidth: 1,
        barMaxWidth: 3,
        itemStyle: { color: '#ef4444' },
      },
      {
        // Carries no points: the switches are its markLine, so the legend
        // entry still shows and hides them.
        name: t('sat_switch'),
        type: 'line',
        data: [],
        itemStyle: { color: c.dim },
        lineStyle: { color: c.dim, type: 'dashed', width: 1 },
        markLine: {
          symbol: 'none',
          lineStyle: { color: c.dim, type: 'dashed', width: 1 },
          label: { show: false },
          tooltip: {
            formatter: (p) =>
              t('sat_switch') +
              (p.name ? ': ' + p.name : '') +
              '<br/>' +
              new Date(p.value).toLocaleTimeString(),
          },
          data: [],
        },
      },
      {
        // The confirmed switches' ticks in the strip. Same name as the line
        // series above, so one legend entry shows and hides both.
        name: t('sat_switch'),
        type: 'scatter',
        xAxisIndex: 2,
        yAxisIndex: 2,
        symbol: 'rect',
        symbolSize: [2, 10],
        itemStyle: { color: c.dim },
        data: [],
      },
      {
        name: t('sat_switch_predicted'),
        type: 'scatter',
        xAxisIndex: 2,
        yAxisIndex: 2,
        symbol: 'rect',
        symbolSize: [1, 5],
        itemStyle: { color: c.muted, opacity: 0.8 },
        data: [],
      },
    ],
  };
  chart.setOption(option);
  return chart;
}

// Width of the latency chart's window (ms), for the tooltip to tell a switch
// under the pointer from the nearest one somewhere else.
let latencySpanMs = 3600_000;

/** Axis tooltip of the latency chart: the time, latency and loss under the
 *  pointer, and a satellite switch if one is within a few pixels. An axis
 *  tooltip lists every series' nearest point, which for the switch strip
 *  could be minutes away. */
function latencyTooltip(params) {
  const ps = Array.isArray(params) ? params : [params];
  if (!ps.length) return '';
  const at = ps[0].axisValue;
  const near = latencySpanMs / 150;
  const lines = [new Date(at).toLocaleTimeString()];
  for (const p of ps) {
    const v = p.value;
    if (!Array.isArray(v) || v[1] == null) continue;
    if (p.seriesType === 'scatter') {
      if (Math.abs(v[0] - at) > near) continue;
      lines.push(
        p.marker +
          p.seriesName +
          (v[2] ? ': ' + v[2] : '') +
          ' · ' +
          new Date(v[0]).toLocaleTimeString(),
      );
    } else if (p.seriesType === 'bar') {
      lines.push(p.marker + p.seriesName + ': ' + Number(v[1]).toFixed(2) + '%');
    } else {
      lines.push(p.marker + p.seriesName + ': ' + Math.round(v[1]) + ' ms');
    }
  }
  return lines.join('<br/>');
}

/* ---- Throughput Chart (dual-area) ---- */
function initThroughputChart() {
  const dom = document.getElementById('chart-throughput');
  if (!dom) return;
  if (SL._charts.throughput) SL._charts.throughput.dispose();

  const chart = echarts.init(dom, SL.$store?.theme?.mode === 'light' ? null : 'dark');
  SL._charts.throughput = chart;
  const c = dashChartColors();

  const option = {
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(0,0,0,.8)',
      borderColor: '#1e3348',
      textStyle: { fontSize: 12, fontFamily: c.font },
      formatter: function (ps) {
        let s = new Date(ps[0].value[0]).toLocaleTimeString();
        for (const p of ps)
          s += '<br/>' + p.marker + ' ' + p.seriesName + ': ' + fmtBpsVal(p.value[1]);
        return s;
      },
    },
    legend: {
      data: [t('download'), t('upload')],
      bottom: 0,
      textStyle: { color: c.dim, fontSize: 11 },
    },
    grid: { left: 78, right: 20, top: 16, bottom: 52 },
    xAxis: {
      type: 'time',
      axisLine: { lineStyle: { color: c.border } },
      axisLabel: { color: c.muted, fontSize: 10 },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      axisLabel: { color: c.dim, fontSize: 10, formatter: fmtBpsVal },
      splitLine: { lineStyle: { color: c.border, type: 'dashed' } },
    },
    series: [
      {
        name: t('download'),
        type: 'line',
        smooth: true,
        showSymbol: false,
        connectNulls: false,
        data: [],
        lineStyle: { color: c.down, width: 2 },
        itemStyle: { color: c.down },
        areaStyle: { color: c.down, opacity: 0.12 },
      },
      {
        name: t('upload'),
        type: 'line',
        smooth: true,
        showSymbol: false,
        connectNulls: false,
        data: [],
        lineStyle: { color: c.up, width: 2 },
        itemStyle: { color: c.up },
        areaStyle: { color: c.up, opacity: 0.1 },
      },
    ],
  };
  chart.setOption(option);
  return chart;
}

function fmtBpsVal(v) {
  if (v == null || !isFinite(v)) return '--';
  if (Math.abs(v) >= 1e9) return (v / 1e9).toFixed(2) + ' Gbps';
  if (Math.abs(v) >= 1e6) return (v / 1e6).toFixed(1) + ' Mbps';
  if (Math.abs(v) >= 1e3) return (v / 1e3).toFixed(0) + ' Kbps';
  return v.toFixed(0) + ' bps';
}

function setDashboardChartState(kind, state) {
  const overlay = document.querySelector('[data-chart-state="' + kind + '"]');
  if (!overlay) return;

  overlay.dataset.state = state;
  overlay.hidden = state === 'ready';

  const icon = overlay.querySelector('i');
  const text = overlay.querySelector('.chart-state-text');
  const retry = overlay.querySelector('.chart-retry');
  if (icon) {
    icon.className =
      'fa-solid ' +
      (state === 'loading'
        ? 'fa-spinner fa-spin'
        : state === 'error'
          ? 'fa-circle-exclamation'
          : 'fa-chart-line');
  }
  if (text) {
    text.textContent =
      state === 'loading'
        ? t('chart_loading')
        : state === 'error'
          ? t('chart_error')
          : t('chart_no_data');
  }
  if (retry) retry.hidden = state !== 'error';
}

/** Points of the metric-card trend lines. */
const SPARK_POINTS = 32;
/** Blocks of the connection status strip. */
const STRIP_SLOTS = 40;

/**
 * State and helpers of the dashboard's overview band, metric cards and status
 * strip; spread into the Alpine component (like alertTools()).
 */
function dashboardTools() {
  return {
    dashTl: { strip: [], stale: null, summary: null, spark: {}, peaks: {} },

    /** 'ok' | 'warn' | 'down' — the one verdict the overview, the dots and the
     *  connection card share. */
    dashStatus() {
      if (!this.online) return 'down';
      const s = this.dash.state;
      if (!s || s === 'ONLINE') return 'ok';
      return s === 'OFFLINE' ? 'down' : 'warn';
    },
    dashStatusTone() {
      return { ok: 'accent', warn: 'warn', down: 'danger' }[this.dashStatus()];
    },
    dashStatusText() {
      const st = this.dashStatus();
      if (st === 'ok') return t('ov_ok');
      if (!this.online) return t('ov_down');
      return t('dstate_' + this.dash.state);
    },
    dashStateShort() {
      const st = this.dashStatus();
      if (st === 'ok') return t('online_short');
      if (!this.online) return t('offline_short');
      return t('dstate_' + this.dash.state);
    },
    dashAlertCritical() {
      return (this.dash.alerts || []).some(
        (a) => a.status === 'active' && a.severity === 'critical',
      );
    },

    dashAvailText() {
      const a = this.dashTl.summary ? this.dashTl.summary.availability : null;
      return a == null ? '--' : this.fmtPctRaw(a * 100);
    },
    dashAvailClass() {
      const a = this.dashTl.summary ? this.dashTl.summary.availability : null;
      if (a == null) return 'text-muted';
      return a >= 0.995 ? 'text-accent' : a >= 0.95 ? 'text-warn' : 'text-danger';
    },
    dashOutageText() {
      const s = this.dashTl.summary;
      if (!s || !s.samples) return '--';
      return s.outages === 0 ? t('ov_no_outage') : String(s.outages);
    },
    dashOutageClass() {
      const s = this.dashTl.summary;
      if (!s || !s.samples) return 'text-muted';
      return s.outages === 0 ? 'text-accent' : 'text-warn';
    },
    dashPeak(kind) {
      const v = this.dashTl.peaks[kind];
      if (v == null) return t('ov_no_samples');
      const text =
        kind === 'latency' ? this.fmtMs(v) : kind === 'loss' ? this.fmtPct(v) : fmtBpsVal(v);
      return tf('mc_peak', { v: text });
    },
    dashSlotTitle(s) {
      const clock = (ts) =>
        new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return clock(s.from) + ' – ' + clock(s.to) + ' · ' + t('strip_' + s.status);
    },

    fmtBytes(v) {
      if (v == null || !isFinite(v)) return '--';
      if (v >= 1e12) return (v / 1e12).toFixed(2) + ' TB';
      if (v >= 1e9) return (v / 1e9).toFixed(2) + ' GB';
      if (v >= 1e6) return (v / 1e6).toFixed(1) + ' MB';
      return (v / 1e3).toFixed(0) + ' KB';
    },
    fmtDur(ms) {
      const m = Math.max(0, Math.round((ms || 0) / 60000));
      if (m < 1) return Math.max(1, Math.round((ms || 0) / 1000)) + 's';
      const d = Math.floor(m / 1440),
        h = Math.floor(m / 60) % 24;
      return (d ? d + 'd ' : '') + (h ? h + 'h ' : '') + (m % 60) + 'm';
    },
  };
}

/** Shrink a series to `length` values by averaging neighbours. Averages, not
 *  every n-th value: striding can skip a loss spike entirely. */
function sparkDownsample(values, length) {
  if (values.length <= length) return values;
  const bucket = values.length / length;
  const out = [];
  for (let i = 0; i < length; i++) {
    const start = Math.floor(i * bucket);
    const end = Math.max(start + 1, Math.floor((i + 1) * bucket));
    let sum = 0;
    for (let j = start; j < end; j++) sum += values[j];
    out.push(sum / (end - start));
  }
  return out;
}

/**
 * SVG paths (viewBox 0 0 100 32) of a trend line and the area under it. Missing
 * values are left out rather than drawn as 0 — "latency fell to zero" is not
 * what a missing sample means. Scaled from 0 so a flat series reads as flat.
 */
function sparkPaths(values) {
  const v = sparkDownsample(
    values.filter((x) => x != null && isFinite(x)),
    SPARK_POINTS,
  );
  if (v.length < 2) return null;
  const max = Math.max(...v);
  const line = v
    .map((y, i) => {
      const px = ((i / (v.length - 1)) * 100).toFixed(1);
      const py = (max > 0 ? 30 - (y / max) * 28 : 30).toFixed(1);
      return (i ? 'L' : 'M') + px + ' ' + py;
    })
    .join(' ');
  return { line, area: line + ' L100 32 L0 32 Z' };
}

function peakOf(values) {
  let max = null;
  for (const x of values) if (x != null && isFinite(x) && (max === null || x > max)) max = x;
  return max;
}

/**
 * [ts, value] pairs of one metric, with a null at the start of every gap: a
 * time axis would otherwise join the samples on both sides of an outage with a
 * straight line, as if nothing had happened.
 */
function seriesWithGaps(points, gaps, read) {
  const data = [];
  for (const p of points) {
    const v = read(p);
    if (v != null) data.push([p.ts, v]);
  }
  for (const g of gaps) data.push([g.from + 1, null]);
  data.sort((a, b) => a[0] - b[0]);
  return data;
}

/** Grey "no data" bands, shared by both charts so they cannot disagree. */
function gapMarkArea(tl) {
  const minLabelMs = (tl.to - tl.from) / 12;
  return {
    silent: true,
    itemStyle: { color: 'rgba(148,163,184,.12)' },
    label: { show: true, position: 'insideTop', color: '#94a3b8', fontSize: 10 },
    data: tl.gaps.map((g) => [
      { xAxis: g.from, name: g.to - g.from >= minLabelMs ? t('chart_gap') : '' },
      { xAxis: g.to },
    ]),
  };
}

/** Feed the overview band, the metric cards and the status strip. */
function applyDashboardTimeline(tl) {
  const pts = tl.points;
  SL.dashTl = {
    strip: tl.strip || [],
    stale: tl.stale || null,
    summary: tl.summary || null,
    spark: {
      latency: sparkPaths(pts.map((p) => p.latencyMs)),
      loss: sparkPaths(pts.map((p) => p.dropRate)),
      down: sparkPaths(pts.map((p) => p.downBps)),
      up: sparkPaths(pts.map((p) => p.upBps)),
      obstruction: sparkPaths(pts.map((p) => p.obstruction)),
    },
    peaks: {
      latency: peakOf(pts.map((p) => p.latencyMaxMs)),
      loss: peakOf(pts.map((p) => p.dropRate)),
      down: peakOf(pts.map((p) => p.downMaxBps)),
      up: peakOf(pts.map((p) => p.upMaxBps)),
    },
  };
}

// The range the charts last showed data for. A periodic refresh of the same
// range keeps the old curves up while it loads instead of flashing a spinner.
let dashShownRange = null;

/**
 * Fetch the timeline and push it into the charts and the cards.
 * Called on page enter, range change and every refresh tick.
 */
async function refreshDashboardCharts() {
  const now = Date.now();
  const from = now - SL.rangeH * 3600_000;
  const fresh = dashShownRange !== SL.rangeH || !SL._charts.latency || !SL._charts.throughput;
  if (fresh) {
    setDashboardChartState('latency', 'loading');
    setDashboardChartState('throughput', 'loading');
  }

  // Ensure chart DOMs exist
  if (document.getElementById('chart-latency') && !SL._charts.latency) initLatencyChart();
  if (document.getElementById('chart-throughput') && !SL._charts.throughput) initThroughputChart();

  try {
    const tl = await API.get(
      '/api/dashboard/timeline?from=' + from + '&to=' + now + '&points=360&slots=' + STRIP_SLOTS,
    );
    if (!tl || !Array.isArray(tl.points)) {
      setDashboardChartState('latency', 'error');
      setDashboardChartState('throughput', 'error');
      return;
    }
    applyDashboardTimeline(tl);

    const latData = seriesWithGaps(tl.points, tl.gaps, (p) => p.latencyMs);
    // fraction → %
    const lossData = seriesWithGaps(tl.points, tl.gaps, (p) =>
      p.dropRate == null ? null : p.dropRate * 100,
    );
    const dlData = seriesWithGaps(tl.points, tl.gaps, (p) => p.downBps);
    const ulData = seriesWithGaps(tl.points, tl.gaps, (p) => p.upBps);

    // Satellite switches: confirmed ones as vertical lines plus a tall tick,
    // predicted ones as a short tick. Its own try/catch: the monitor may have
    // written nothing yet, and missing switches must not cost us the
    // latency/loss curves.
    let swLines = [],
      swConfirmed = [],
      swPredicted = [];
    try {
      const sw = await API.get('/api/satellites/switches/history?from=' + from + '&to=' + now);
      if (sw && Array.isArray(sw.switches)) {
        for (const s of sw.switches) {
          const name = s.name || s.noradId || '';
          if (s.confirmed === false) {
            swPredicted.push([s.t, 0.5, name]);
          } else {
            swConfirmed.push([s.t, 0.5, name]);
            swLines.push({ xAxis: s.t, name });
          }
        }
      }
      // The monitor does nothing without a site: say so beside the chart.
      SL.dash.swNoSite = !!sw && sw.observerSet === false;
    } catch (e) {
      /* no switch history — markers stay empty */
    }

    // Both charts span exactly the requested window, like the status strip, so
    // a grey block there lines up with a break here.
    const xAxis = { min: tl.from, max: tl.to };
    const markArea = gapMarkArea(tl);
    latencySpanMs = Math.max(60_000, tl.to - tl.from);
    if (SL._charts.latency) {
      SL._charts.latency.setOption({
        xAxis: [xAxis, xAxis, xAxis],
        series: [
          { data: latData, markArea },
          { data: lossData, markArea: { ...markArea, label: { show: false } } },
          { markLine: { data: swLines } },
          { data: swConfirmed },
          { data: swPredicted },
        ],
      });
    }
    if (SL._charts.throughput) {
      SL._charts.throughput.setOption({
        xAxis,
        series: [{ data: dlData, markArea }, { data: ulData }],
      });
    }
    const has = (d) => d.some((x) => x[1] != null);
    setDashboardChartState(
      'latency',
      has(latData) || has(lossData) || swLines.length ? 'ready' : 'empty',
    );
    setDashboardChartState('throughput', has(dlData) || has(ulData) ? 'ready' : 'empty');
    dashShownRange = SL.rangeH;
  } catch (e) {
    console.error('[dashboard charts] load error', e);
    setDashboardChartState('latency', 'error');
    setDashboardChartState('throughput', 'error');
  }
}

/** Call once on dashboard page enter to init + load data. */
/** Called by _onPageEnter() once the page is laid out — no extra delay here. */
function initDashboardPage() {
  dashShownRange = null;
  setDashboardChartState('latency', 'loading');
  setDashboardChartState('throughput', 'loading');
  initLatencyChart();
  initThroughputChart();
  refreshDashboardCharts();
}
