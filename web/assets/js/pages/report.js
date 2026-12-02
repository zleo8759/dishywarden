// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Weekly report preview — slowdown heatmap + obstruction timeline.
 *
 * Pure render helpers (same shape as diagnostics.js): they read the global SL
 * Alpine component and draw into DOM nodes inside the report drawer. All data
 * fetching lives in SL.openReport(); these functions only paint what they are
 * handed, so a re-theme / re-language just re-invokes them with cached rows.
 *
 * No new backend: the heatmap derives a per-bucket slowdown% from the existing
 * /api/history aggregation (latency vs the window's own baseline), and the
 * timeline folds /api/export?type=obstruction rows into contiguous segments.
 */

/* ---- Weekly slowdown heatmap (7 days × 12 two-hour buckets) ---- */
// ECharts heatmap. x = 12 two-hour buckets (00–24), y = 7 weekday rows. Cell
// value = slowdown% (0 = baseline latency, higher = slower). Colours mirror the
// prototype's heatColor ramp: deep green → amber → red.
function renderWeekHeatmap(rows) {
  const dom = document.getElementById('chart-week-heatmap');
  if (!dom) return;
  if (SL._charts.weekHeatmap) SL._charts.weekHeatmap.dispose();
  const chart = echarts.init(dom, SL.$store?.theme?.mode === 'light' ? null : 'dark');
  SL._charts.weekHeatmap = chart;

  // Baseline = median latency across all buckets that carry a reading. Slowdown%
  // is each bucket's latency rise over that baseline, floored at 0 (a faster-
  // than-baseline bucket is not a slowdown). Empty buckets stay null (no cell).
  const lats = (rows || [])
    .map((r) => r.pop_ping_latency_ms)
    .filter((v) => v != null && isFinite(v))
    .sort((a, b) => a - b);
  const baseline = lats.length ? lats[Math.floor(lats.length / 2)] : 0;

  // Bucket key = (weekday 0..6, two-hour slot 0..11). Rows are 2h-aggregated
  // (buckets=84 over 7d), but we re-bin by wall-clock so DST / gaps can't shift
  // the grid. Multiple rows in one cell average.
  const acc = {}; // "day,slot" -> {sum,n}
  for (const r of rows || []) {
    if (r.pop_ping_latency_ms == null || !isFinite(r.pop_ping_latency_ms)) continue;
    const d = new Date(r.ts);
    const day = (d.getDay() + 6) % 7; // Mon=0 … Sun=6
    const slot = Math.floor(d.getHours() / 2); // 0..11
    const k = day + ',' + slot;
    const slow =
      baseline > 0 ? Math.max(0, ((r.pop_ping_latency_ms - baseline) / baseline) * 100) : 0;
    (acc[k] || (acc[k] = { sum: 0, n: 0 })).sum += slow;
    acc[k].n += 1;
  }

  const data = [];
  let maxVal = 10; // floor so an all-quiet week still has a sane colour scale
  for (const k of Object.keys(acc)) {
    const [day, slot] = k.split(',').map(Number);
    const v = acc[k].sum / acc[k].n;
    data.push([slot, day, Math.round(v * 10) / 10]);
    if (v > maxVal) maxVal = v;
  }

  const dayNames = [
    t('dow_mon'),
    t('dow_tue'),
    t('dow_wed'),
    t('dow_thu'),
    t('dow_fri'),
    t('dow_sat'),
    t('dow_sun'),
  ];
  const slotNames = [];
  for (let h = 0; h < 24; h += 2) slotNames.push(String(h).padStart(2, '0'));

  chart.setOption({
    tooltip: {
      position: 'top',
      backgroundColor: 'rgba(0,0,0,.8)',
      borderColor: '#1e3348',
      formatter: (p) =>
        dayNames[p.value[1]] +
        ' ' +
        slotNames[p.value[0]] +
        ':00 · ' +
        t('rep_slowdown') +
        ' ' +
        p.value[2] +
        '%',
    },
    grid: { left: 44, right: 16, top: 10, bottom: 48 },
    xAxis: {
      type: 'category',
      data: slotNames,
      splitArea: { show: true },
      axisLabel: { color: '#64748b', fontSize: 10 },
      axisLine: { lineStyle: { color: '#334155' } },
    },
    yAxis: {
      type: 'category',
      data: dayNames,
      splitArea: { show: true },
      axisLabel: { color: '#94a3b8', fontSize: 11 },
      axisLine: { lineStyle: { color: '#334155' } },
    },
    visualMap: {
      min: 0,
      max: Math.ceil(maxVal),
      calculable: true,
      orient: 'horizontal',
      left: 'center',
      bottom: 6,
      itemWidth: 12,
      itemHeight: 90,
      textStyle: { color: '#94a3b8', fontSize: 10 },
      inRange: { color: ['#0e3b2e', '#15803d', '#22c55e', '#f59e0b', '#f97316', '#ef4444'] },
    },
    series: [
      {
        type: 'heatmap',
        data,
        label: { show: false },
        itemStyle: { borderColor: 'rgba(15,23,42,.6)', borderWidth: 1 },
        emphasis: { itemStyle: { shadowBlur: 8, shadowColor: 'rgba(0,0,0,.5)' } },
      },
    ],
  });
}

/* ---- Obstruction timeline (coloured DOM segments over the 7-day span) ---- */
// Not an ECharts view — the prototype renders plain absolute-positioned bars,
// which is lighter and gives crisp hover tooltips without a chart instance.
// Folds obstruction_stats rows into contiguous segments where overall exceeds
// OBS_THRESHOLD, positioned as a % of the 7-day window.
const OBS_THRESHOLD = 0.02; // 2% in-circle obstruction — matches clear-cell cutoff
function renderObsTimeline(rows, fromMs, toMs) {
  const host = document.getElementById('obs-timeline');
  if (!host) return;
  const span = Math.max(1, toMs - fromMs);

  // Merge consecutive over-threshold rows into segments. A gap larger than
  // GAP_MS (rows are ~sparse) closes the current segment.
  const GAP_MS = 3 * 3600_000;
  const segs = [];
  let cur = null;
  for (const r of (rows || []).slice().sort((a, b) => a.ts - b.ts)) {
    const bad = r.overall != null && r.overall >= OBS_THRESHOLD;
    if (bad) {
      if (cur && r.ts - cur.end <= GAP_MS) {
        cur.end = r.ts;
        cur.peak = Math.max(cur.peak, r.overall);
      } else {
        if (cur) segs.push(cur);
        cur = { start: r.ts, end: r.ts, peak: r.overall };
      }
    }
  }
  if (cur) segs.push(cur);

  if (segs.length === 0) {
    host.innerHTML = '<div class="empty-sub" style="padding:12px 0">' + t('rep_no_obs') + '</div>';
    return;
  }

  const color = (p) => (p >= 0.05 ? '#ef4444' : p >= 0.03 ? '#f97316' : '#f59e0b');
  let html = '<div class="obs-tl-track">';
  for (const s of segs) {
    const left = ((s.start - fromMs) / span) * 100;
    const width = Math.max(0.8, ((s.end - s.start) / span) * 100);
    const durMin = Math.round((s.end - s.start) / 60000);
    const label = SL.fmtTime(s.start) + ' · ' + (s.peak * 100).toFixed(1) + '% · ' + durMin + 'min';
    html +=
      '<div class="obs-tl-seg" style="left:' +
      left.toFixed(2) +
      '%;width:' +
      width.toFixed(2) +
      '%;background:' +
      color(s.peak) +
      '" title="' +
      label.replace(/"/g, '&quot;') +
      '"></div>';
  }
  html += '</div>';
  // Day ticks (7 evenly-spaced day boundaries).
  html += '<div class="obs-tl-axis">';
  for (let i = 0; i < 7; i++) {
    const d = new Date(fromMs + (span * i) / 7);
    html += '<span>' + (d.getMonth() + 1) + '/' + d.getDate() + '</span>';
  }
  html += '</div>';
  host.innerHTML = html;
}
