// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Satellites page — polar zenith chart (ECharts) of the satellites from
 * GET /api/satellites/visible: azimuth = angle (north up, clockwise),
 * elevation = radius (zenith at the centre, horizon at the rim).
 *
 * Layout after DishyWarden's satellite zenith chart: four fixed series —
 * visible satellites, candidates close to the serving one, the serving
 * satellite (pulsing) and the dish boresight (cross).
 */

/** Satellites within this angle of the serving one count as candidates. */
const RUNNER_SEPARATION_DEG = 25;

/** Angle between two sky directions given as azimuth / elevation (degrees). */
function skySeparationDeg(a, b) {
  const rad = Math.PI / 180;
  const cos =
    Math.sin(a.el * rad) * Math.sin(b.el * rad) +
    Math.cos(a.el * rad) * Math.cos(b.el * rad) * Math.cos((a.az - b.az) * rad);
  return Math.acos(Math.max(-1, Math.min(1, cos))) / rad;
}

/** Azimuth into the axis range: the polar angle axis is fixed at 0..360 and
 *  silently drops anything outside it. */
function normalizeAzimuth(az) {
  return (((az || 0) % 360) + 360) % 360;
}

function polarPoint(s, name) {
  const el = Math.max(0, Math.min(90, s.el || 0));
  // ECharts polar data is [radius, angle]: elevation first, azimuth second.
  return {
    value: [el, normalizeAzimuth(s.az)],
    name: name || s.name || s.noradId || '?',
    el: el.toFixed(1),
    az: normalizeAzimuth(s.az).toFixed(1),
    range: s.rangeKm != null ? s.rangeKm.toFixed(0) + ' km' : null,
  };
}

function initPolarRadar() {
  const dom = document.getElementById('polar-radar');
  if (!dom || typeof echarts === 'undefined') return;
  if (SL._charts.polar) SL._charts.polar.dispose();
  SL._charts.polar = echarts.init(dom);
  // The radar fills its card, whose height follows the readings column beside
  // it; that column grows when data arrives, which fires no window resize.
  if (!dom._slResize && typeof ResizeObserver !== 'undefined') {
    dom._slResize = new ResizeObserver(() => {
      const c = SL._charts.polar;
      if (c && !c.isDisposed()) c.resize();
    });
    dom._slResize.observe(dom);
  }
  renderPolarRadar();
}

function renderPolarRadar() {
  const chart = SL._charts.polar;
  if (!chart || chart.isDisposed()) return initPolarRadar();
  const c = dashChartColors();
  const sats = SL.satData.sats || [];
  const serving = sats.find((s) => s.isBest) || null;

  const visible = [],
    runners = [];
  for (const s of sats) {
    if (s.isBest) continue;
    // Sats that cannot serve a dish (low orbit, Direct-to-Cell, outside its view
    // or behind an obstruction on its map) are never candidates.
    const near =
      serving &&
      !s.nonServing &&
      (s.view || 'ok') === 'ok' &&
      skySeparationDeg(s, serving) < RUNNER_SEPARATION_DEG;
    (near ? runners : visible).push(polarPoint(s));
  }
  const bs = SL.satData.boresight;
  // Legend names must equal the series names.
  const names = {
    visible: t('r_visible'),
    runners: t('r_runner'),
    serving: t('r_serving'),
    boresight: t('r_boresight'),
  };

  chart.setOption(
    {
      backgroundColor: 'transparent',
      polar: { center: ['50%', '46%'], radius: '78%' },
      legend: {
        bottom: 0,
        textStyle: { color: c.dim, fontSize: 11 },
        itemWidth: 9,
        itemHeight: 9,
        data: [names.serving, names.runners, names.visible, names.boresight],
      },
      angleAxis: {
        min: 0,
        max: 360,
        interval: 30,
        startAngle: 90, // north at the top
        clockwise: true,
        axisLine: { lineStyle: { color: c.border } },
        axisTick: { show: false },
        axisLabel: {
          color: c.muted,
          fontSize: 10,
          formatter: (v) => ({ 0: 'N', 90: 'E', 180: 'S', 270: 'W' })[v] || v + '°',
        },
        splitLine: { lineStyle: { color: c.border, opacity: 0.6 } },
      },
      radiusAxis: {
        min: 0,
        max: 90,
        interval: 30,
        // Larger elevation = smaller radius: 90° (zenith) at the centre.
        inverse: true,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: c.muted,
          fontSize: 9,
          formatter: (v) => (v === 30 || v === 60 ? v + '°' : ''),
        },
        splitLine: { lineStyle: { color: c.border, type: 'dashed' } },
      },
      tooltip: {
        trigger: 'item',
        backgroundColor: 'rgba(0,0,0,.8)',
        borderColor: c.border,
        textStyle: { color: '#e2e8f0', fontSize: 12 },
        formatter: (p) => {
          const d = p.data;
          return (
            '<b>' +
            d.name +
            '</b><br/>' +
            t('el') +
            ' ' +
            d.el +
            '° · ' +
            t('az') +
            ' ' +
            d.az +
            '°' +
            (d.range ? '<br/>' + d.range : '')
          );
        },
      },
      // Always the same four series, empty ones with empty data: the chart's
      // structure does not change as data comes and goes. Later series draw on top.
      series: [
        {
          name: names.visible,
          type: 'scatter',
          coordinateSystem: 'polar',
          data: visible,
          symbolSize: 6,
          itemStyle: { color: '#38bdf8', opacity: 0.6 },
          emphasis: { scale: 1.6 },
        },
        {
          name: names.runners,
          type: 'scatter',
          coordinateSystem: 'polar',
          data: runners,
          symbolSize: 10,
          itemStyle: { color: '#f59e0b', shadowBlur: 8, shadowColor: '#f59e0b' },
          emphasis: { scale: 1.5 },
        },
        {
          name: names.serving,
          type: 'effectScatter',
          coordinateSystem: 'polar',
          data: serving ? [polarPoint(serving)] : [],
          symbolSize: 15,
          rippleEffect: { scale: 3, brushType: 'stroke' },
          itemStyle: { color: '#22c55e', shadowBlur: 14, shadowColor: '#22c55e' },
        },
        {
          name: names.boresight,
          type: 'scatter',
          coordinateSystem: 'polar',
          data: bs && bs.az != null && bs.el != null ? [polarPoint(bs, names.boresight)] : [],
          symbolSize: 14,
          // A plus sign: where the dish itself points.
          symbol:
            'path://M-1,-7 L1,-7 L1,-1 L7,-1 L7,1 L1,1 L1,7 L-1,7 L-1,1 L-7,1 L-7,-1 L-1,-1 Z',
          itemStyle: { color: '#a78bfa', opacity: 0.95 },
        },
      ],
    },
    { notMerge: true },
  );
}

/** Called by _onPageEnter() once the page is laid out — no extra delay here. */
function initSatellitesPage() {
  initPolarRadar();
}
