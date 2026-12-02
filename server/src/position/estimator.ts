// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Inverse position solver.
 *
 * For each boresight observation (UTC, az, el) the satellite whose predicted
 * az/el is nearest is matched, then Levenberg-Marquardt minimizes the 3-D
 * line-of-sight unit-vector residual in ECEF over the state
 * [lat, lon, azOff, elOff] (radians). Altitude is fixed (collinear with the
 * normalized LOS scale -> unobservable). azOff/elOff absorb any constant
 * frame error (the dish's signed azimuth, mounting yaw). Re-matching +
 * re-solving converges in a few rounds.
 *
 * Residual (per matched obs i):
 *   u_obs = R(lat,lon) * enuUnit(azObs+azOff, elObs+elOff)   (ECEF unit)
 *   u_pred = (satEcef - obsEcef) / |...|                       (ECEF unit)
 *   r_i = u_obs - u_pred            (3-vec; cost = sum |r_i|^2 = 4 sum sin^2(d/2))
 *
 * LM step:  (JᵀJ + λ diag(JᵀJ)) Δx = −Jᵀr   (Marquardt diagonal scaling,
 * handles ∂/∂lon ∝ cos(lat) polar weakness). λ grows/shrinks on fail/improve.
 */
import {
  buildEcefCache,
  enuBasisEcef,
  enuUnit,
  lookFromObserver,
  observerEcef,
  angularSeparation,
  type SatRec,
} from './geo.js';
import type {
  EstimateOptions,
  EstimateSeed,
  GeoBox,
  MatchedObs,
  Observation,
  PositionEstimate,
  Quality,
  SatEcefCache,
  Vec3,
} from './types.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const MAX_SEP_RAD = (30 * Math.PI) / 180; // accept sat matches within 30 deg
const MATCHED_CAP = 50; // reported matched-sat table cap

interface SolverState {
  lat: number; // rad
  lon: number; // rad
  azOff: number; // rad
  elOff: number; // rad
}

interface SolveResult {
  x: SolverState;
  matched: MatchedObs[];
  rmse: number; // rad, RMS angular residual
  iters: number;
  jacobianRank: number;
  conditionNumber: number | null;
}

export interface EstimateArgs {
  obs: Observation[];
  satrecs: SatRec[];
  names: string[];
  seeds: EstimateSeed[]; // [0] primary; rest are multistart fallbacks
  opts: EstimateOptions;
  tleHash: string;
  tleAgeMs: number | null;
  gps: { valid: boolean; sats: number | null; converged: boolean } | null;
  cache?: SatEcefCache;
  box?: GeoBox; // cold-start search box; grid-searched for a robust seed
}

export interface EstimateOutput {
  estimate: PositionEstimate;
  cache: SatEcefCache;
}

/** Up to n evenly-spaced observation timestamps (for candidate pre-filter). */
function sampleTimesOf(obs: Observation[], n = 5): number[] {
  if (obs.length === 0) return [];
  if (obs.length <= n) return obs.map((o) => o.ts);
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(obs[Math.round((i * (obs.length - 1)) / (n - 1))].ts);
  return out;
}

/** Candidate sat indices above the horizon at any sampled time (state-guess). */
function findCandidates(
  cache: SatEcefCache,
  latDeg: number,
  lonDeg: number,
  altKm: number,
  sampleTimes: number[],
  horizonRad: number,
): number[] {
  const obs = observerEcef(latDeg, lonDeg, altKm);
  const basis = enuBasisEcef(latDeg, lonDeg);
  const set = new Set<number>();
  for (const t of sampleTimes) {
    const arr = cache.byT.get(t);
    if (!arr) continue;
    for (let i = 0; i < arr.length; i++) {
      const s = arr[i];
      if (!s) continue;
      if (lookFromObserver(s, obs, basis).el > horizonRad) set.add(i);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/** Match each observation to its nearest visible satellite at the state guess. */
function matchSats(
  obs: Observation[],
  names: string[],
  cache: SatEcefCache,
  candidates: number[],
  state: SolverState,
  altKm: number,
  horizonRad: number,
): MatchedObs[] {
  const latDeg = state.lat * RAD;
  const lonDeg = state.lon * RAD;
  const obsEcef = observerEcef(latDeg, lonDeg, altKm);
  const basis = enuBasisEcef(latDeg, lonDeg);
  const out: MatchedObs[] = [];
  for (const o of obs) {
    const arr = cache.byT.get(o.ts);
    if (!arr) continue;
    let bestIdx = -1;
    let bestSep = Infinity;
    let bestAz = 0;
    let bestEl = 0;
    let bestRange = 0;
    for (const idx of candidates) {
      const s = arr[idx];
      if (!s) continue;
      const la = lookFromObserver(s, obsEcef, basis);
      if (la.el <= horizonRad) continue;
      const sep = angularSeparation(o.azObs + state.azOff, o.elObs + state.elOff, la.az, la.el);
      if (sep < bestSep) {
        bestSep = sep;
        bestIdx = idx;
        bestAz = la.az;
        bestEl = la.el;
        bestRange = la.range;
      }
    }
    if (bestIdx >= 0 && bestSep <= MAX_SEP_RAD) {
      out.push({
        ts: o.ts,
        azObs: o.azObs,
        elObs: o.elObs,
        satIndex: bestIdx,
        satName: names[bestIdx] ?? String(bestIdx),
        azPred: bestAz,
        elPred: bestEl,
        rangeSat: bestRange,
        angularErr: bestSep,
      });
    }
  }
  return out;
}

/** Observed LOS unit in ECEF: ENU unit rotated by the observer basis. */
function losObsEcef(az: number, el: number, b: { e: Vec3; n: Vec3; u: Vec3 }): Vec3 {
  const u = enuUnit(az, el); // {x:E, y:N, z:U}
  return {
    x: b.e.x * u.x + b.n.x * u.y + b.u.x * u.z,
    y: b.e.y * u.x + b.n.y * u.y + b.u.y * u.z,
    z: b.e.z * u.x + b.n.z * u.y + b.u.z * u.z,
  };
}

/** Predicted LOS unit in ECEF: (sat - observer), normalized. */
function losPredEcef(sat: Vec3, obs: Vec3): Vec3 {
  const dx = sat.x - obs.x;
  const dy = sat.y - obs.y;
  const dz = sat.z - obs.z;
  const inv = 1 / Math.hypot(dx, dy, dz);
  return { x: dx * inv, y: dy * inv, z: dz * inv };
}

/** 3N residual vector at a state; observer ECEF + basis computed once. */
function residualsAt(
  matched: MatchedObs[],
  cache: SatEcefCache,
  state: SolverState,
  altKm: number,
): Float64Array {
  const latDeg = state.lat * RAD;
  const lonDeg = state.lon * RAD;
  const obs = observerEcef(latDeg, lonDeg, altKm);
  const basis = enuBasisEcef(latDeg, lonDeg);
  const azC = state.azOff;
  const elC = state.elOff;
  const r = new Float64Array(matched.length * 3);
  for (let i = 0; i < matched.length; i++) {
    const m = matched[i];
    const arr = cache.byT.get(m.ts);
    const sat = arr ? arr[m.satIndex] : null;
    if (!sat) {
      // stale match -> zero residual (re-matched next round); harmless to cost
      continue;
    }
    const lo = losObsEcef(m.azObs + azC, m.elObs + elC, basis);
    const lp = losPredEcef(sat, obs);
    r[3 * i] = lo.x - lp.x;
    r[3 * i + 1] = lo.y - lp.y;
    r[3 * i + 2] = lo.z - lp.z;
  }
  return r;
}

/** Finite-difference Jacobian (3N x 4); 4 extra residual evals. */
function jacobian(
  matched: MatchedObs[],
  cache: SatEcefCache,
  state: SolverState,
  altKm: number,
  r0: Float64Array,
): Float64Array {
  const n = matched.length * 3;
  const J = new Float64Array(n * 4);
  const d = 1e-7; // rad, uniform
  const keys: (keyof SolverState)[] = ['lat', 'lon', 'azOff', 'elOff'];
  for (let k = 0; k < 4; k++) {
    const s: SolverState = { ...state };
    s[keys[k]] += d;
    const rp = residualsAt(matched, cache, s, altKm);
    for (let i = 0; i < n; i++) J[i * 4 + k] = (rp[i] - r0[i]) / d;
  }
  return J;
}

/** Build JᵀJ (4x4, symmetric) and Jᵀr (4). */
function normalEquations(
  J: Float64Array,
  r: Float64Array,
  m: number,
): { A: Float64Array; b: Float64Array } {
  const A = new Float64Array(16);
  const b = new Float64Array(4);
  for (let i = 0; i < m; i++) {
    const o = i * 4;
    const j0 = J[o];
    const j1 = J[o + 1];
    const j2 = J[o + 2];
    const j3 = J[o + 3];
    const ri = r[i];
    // upper triangle of symmetric A
    A[0] += j0 * j0;
    A[1] += j0 * j1;
    A[2] += j0 * j2;
    A[3] += j0 * j3;
    A[5] += j1 * j1;
    A[6] += j1 * j2;
    A[7] += j1 * j3;
    A[10] += j2 * j2;
    A[11] += j2 * j3;
    A[15] += j3 * j3;
    b[0] += j0 * ri;
    b[1] += j1 * ri;
    b[2] += j2 * ri;
    b[3] += j3 * ri;
  }
  // mirror to lower triangle
  A[4] = A[1];
  A[8] = A[2];
  A[9] = A[6];
  A[12] = A[3];
  A[13] = A[7];
  A[14] = A[11];
  return { A, b };
}

/** Solve a 4x4 system (A x = b) via Gauss-Jordan with partial pivoting. */
function solve4(A: Float64Array, b: Float64Array): Float64Array {
  // augmented 4x5, row-major
  const M = new Float64Array(20);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) M[i * 5 + j] = A[i * 4 + j];
    M[i * 5 + 4] = b[i];
  }
  for (let col = 0; col < 4; col++) {
    let p = col;
    for (let row = col + 1; row < 4; row++) {
      if (Math.abs(M[row * 5 + col]) > Math.abs(M[p * 5 + col])) p = row;
    }
    if (p !== col) {
      for (let k = 0; k < 5; k++) {
        const t = M[col * 5 + k];
        M[col * 5 + k] = M[p * 5 + k];
        M[p * 5 + k] = t;
      }
    }
    const piv = M[col * 5 + col];
    if (Math.abs(piv) < 1e-18) continue; // singular pivot column
    for (let row = 0; row < 4; row++) {
      if (row === col) continue;
      const f = M[row * 5 + col] / piv;
      for (let k = col; k < 5; k++) M[row * 5 + k] -= f * M[col * 5 + k];
    }
  }
  const x = new Float64Array(4);
  for (let i = 0; i < 4; i++) x[i] = M[i * 5 + 4] / M[i * 5 + i];
  return x;
}

/** Eigenvalues of a symmetric 4x4 via Jacobi rotations (for rank + condition). */
function jacobiEigenvalues(Ain: Float64Array): number[] {
  const A = Float64Array.from(Ain);
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    let p = 0;
    let q = 1;
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        if (Math.abs(A[i * 4 + j]) > off) {
          off = Math.abs(A[i * 4 + j]);
          p = i;
          q = j;
        }
      }
    }
    if (off < 1e-15) break;
    const app = A[p * 4 + p];
    const aqq = A[q * 4 + q];
    const apq = A[p * 4 + q];
    const theta = (aqq - app) / (2 * apq);
    const sign = theta >= 0 ? 1 : -1;
    const t = sign / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
    const c = 1 / Math.sqrt(t * t + 1);
    const s = t * c;
    // apply rotation to rows then columns (A stays symmetric)
    for (let r = 0; r < 4; r++) {
      const arp = A[r * 4 + p];
      const arq = A[r * 4 + q];
      A[r * 4 + p] = c * arp - s * arq;
      A[r * 4 + q] = s * arp + c * arq;
    }
    for (let r = 0; r < 4; r++) {
      const apr = A[p * 4 + r];
      const aqr = A[q * 4 + r];
      A[p * 4 + r] = c * apr - s * aqr;
      A[q * 4 + r] = s * apr + c * aqr;
    }
  }
  return [A[0], A[5], A[10], A[15]];
}

/** Rank + 2-norm condition number of a symmetric PSD 4x4 (JᵀJ). */
function rankCond(A: Float64Array): { rank: number; cond: number | null } {
  const eigs = jacobiEigenvalues(A).map(Math.abs);
  const max = Math.max(...eigs);
  const min = Math.min(...eigs);
  const rank = eigs.filter((e) => e > 1e-12 * (max || 1)).length;
  const cond = min > 1e-15 * (max || 1) ? max / min : null;
  return { rank, cond: cond == null ? null : cond };
}

/** Levenberg-Marquardt inner solve on a fixed matched set. */
function lmSolve(
  matched: MatchedObs[],
  cache: SatEcefCache,
  seed: SolverState,
  altKm: number,
  opts: EstimateOptions,
): SolveResult {
  if (matched.length < 4) {
    return { x: seed, matched, rmse: NaN, iters: 0, jacobianRank: 0, conditionNumber: null };
  }
  let x: SolverState = { ...seed };
  let lambda = opts.lambda;
  let r = residualsAt(matched, cache, x, altKm);
  let cost = dot(r, r);
  let iters = 0;
  let rank = 4;
  let cond: number | null = null;

  for (iters = 0; iters < opts.maxIters; iters++) {
    const J = jacobian(matched, cache, x, altKm, r);
    const { A, b } = normalEquations(J, r, matched.length * 3);
    const rc = rankCond(A);
    rank = rc.rank;
    cond = rc.cond;

    // damped normal equations: (A + lambda*diag(A)) dx = -b
    const damped = Float64Array.from(A);
    for (let i = 0; i < 4; i++) damped[i * 4 + i] *= 1 + lambda;
    const negB = new Float64Array(4);
    for (let i = 0; i < 4; i++) negB[i] = -b[i];
    const dx = solve4(damped, negB);
    const stepNorm = Math.hypot(dx[0], dx[1], dx[2], dx[3]);

    const xNew: SolverState = {
      lat: x.lat + dx[0],
      lon: x.lon + dx[1],
      azOff: x.azOff + dx[2],
      elOff: x.elOff + dx[3],
    };
    const rNew = residualsAt(matched, cache, xNew, altKm);
    const costNew = dot(rNew, rNew);

    if (costNew < cost) {
      x = xNew;
      r = rNew;
      cost = costNew;
      lambda = Math.max(lambda / 10, 1e-9);
      if (stepNorm < opts.tol) break; // converged
    } else {
      lambda *= 10;
      if (lambda > 1e12) break; // stuck — give up
    }
  }

  const rmse = Math.sqrt(cost / matched.length);
  return { x, matched, rmse, iters, jacobianRank: rank, conditionNumber: cond };
}

function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** Outer loop: re-match sats + re-solve until the state stops moving. */
function solveFromSeed(
  state: SolverState,
  obs: Observation[],
  names: string[],
  cache: SatEcefCache,
  altKm: number,
  opts: EstimateOptions,
  horizonRad: number,
): SolveResult {
  const sampleTimes = sampleTimesOf(obs);
  let cur: SolverState = { ...state };
  let result: SolveResult = {
    x: cur,
    matched: [],
    rmse: NaN,
    iters: 0,
    jacobianRank: 0,
    conditionNumber: null,
  };
  for (let round = 0; round < opts.maxRounds; round++) {
    const candidates = findCandidates(
      cache,
      cur.lat * RAD,
      cur.lon * RAD,
      altKm,
      sampleTimes,
      horizonRad,
    );
    const matched = matchSats(obs, names, cache, candidates, cur, altKm, horizonRad);
    if (matched.length < 4) break; // not enough to solve
    result = lmSolve(matched, cache, cur, altKm, opts);
    const moved = Math.hypot(
      result.x.lat - cur.lat,
      result.x.lon - cur.lon,
      result.x.azOff - cur.azOff,
      result.x.elOff - cur.elOff,
    );
    cur = { ...result.x };
    if (round > 0 && moved < opts.tol) break; // converged
  }
  return result;
}

/** Quality gate from residual (deg), Jacobian rank, condition, sample count. */
function qualityOf(
  rmseRad: number,
  rank: number,
  cond: number | null,
  nObs: number,
  minObs: number,
): Quality {
  if (!Number.isFinite(rmseRad) || nObs < minObs || rank < 4) return 'no-data';
  const rmseDeg = (rmseRad * 180) / Math.PI;
  if (cond !== null && cond > 1e6) return 'poor';
  if (rmseDeg < 0.5) return 'good';
  if (rmseDeg < 2.0) return 'fair';
  return 'poor';
}

/** Convert an EstimateSeed (lat/lon deg, azOff/elOff rad) to a SolverState. */
function stateFromSeed(s: EstimateSeed): SolverState {
  return {
    lat: s.lat * DEG,
    lon: s.lon * DEG,
    azOff: s.azOff,
    elOff: s.elOff,
  };
}

interface GridResult {
  lat: number;
  lon: number;
  azOff: number; // rad
  elOff: number; // rad
  residual: number; // mean squared angular residual (rad^2)
  n: number;
}

/**
 * Score one grid (lat, lon): match each obs to its nearest candidate sat
 * (azOff = 0 for matching), then solve a single global azOff/elOff via
 * circular mean (absorbs any frame convention) and report the mean squared
 * angular residual. The true location is the global residual minimum because
 * mismatched obs at wrong grid points inflate their residual.
 */
function evalGridPoint(
  obs: Observation[],
  cache: SatEcefCache,
  latDeg: number,
  lonDeg: number,
  altKm: number,
  horizonRad: number,
  candidates: number[],
): GridResult | null {
  const obsEcef = observerEcef(latDeg, lonDeg, altKm);
  const basis = enuBasisEcef(latDeg, lonDeg);
  let sumSin = 0;
  let sumCos = 0;
  let sumEl = 0;
  let n = 0;
  const matches: { oAz: number; oEl: number; pAz: number; pEl: number }[] = [];
  for (const o of obs) {
    const arr = cache.byT.get(o.ts);
    if (!arr) continue;
    let bestIdx = -1;
    let bestSep = Infinity;
    let bestAz = 0;
    let bestEl = 0;
    for (const idx of candidates) {
      const s = arr[idx];
      if (!s) continue;
      const la = lookFromObserver(s, obsEcef, basis);
      if (la.el <= horizonRad) continue;
      const sep = angularSeparation(o.azObs, o.elObs, la.az, la.el);
      if (sep < bestSep) {
        bestSep = sep;
        bestIdx = idx;
        bestAz = la.az;
        bestEl = la.el;
      }
    }
    if (bestIdx >= 0 && bestSep <= MAX_SEP_RAD) {
      let d = bestAz - o.azObs;
      d = Math.atan2(Math.sin(d), Math.cos(d)); // wrap to (-pi, pi]
      sumSin += Math.sin(d);
      sumCos += Math.cos(d);
      sumEl += bestEl - o.elObs;
      matches.push({ oAz: o.azObs, oEl: o.elObs, pAz: bestAz, pEl: bestEl });
      n++;
    }
  }
  if (n < 4) return null;
  const azOff = Math.atan2(sumSin, sumCos);
  const elOff = sumEl / n;
  let res = 0;
  for (const m of matches) {
    const sep = angularSeparation(m.oAz + azOff, m.oEl + elOff, m.pAz, m.pEl);
    res += sep * sep;
  }
  return { lat: latDeg, lon: lonDeg, azOff, elOff, residual: res / n, n };
}

/** Evenly-spaced sub-sample of an observation array (keeps the grid search cheap). */
function subsample(obs: Observation[], max: number): Observation[] {
  if (obs.length <= max) return obs;
  const out: Observation[] = [];
  for (let i = 0; i < max; i++) out.push(obs[Math.round((i * (obs.length - 1)) / (max - 1))]);
  return out;
}

/** Coarse grid search over a country/timezone box for a robust cold-start seed. */
function gridSearchSeed(
  obs: Observation[],
  cache: SatEcefCache,
  box: GeoBox,
  altKm: number,
  horizonRad: number,
  candidates: number[],
  step = 1.0,
): GridResult | null {
  const sub = subsample(obs, 40); // grid search uses <=40 obs; LM refine uses all
  let best: GridResult | null = null;
  for (let lat = box.latMin; lat <= box.latMax + 1e-9; lat += step) {
    for (let lon = box.lonMin; lon <= box.lonMax + 1e-9; lon += step) {
      const r = evalGridPoint(sub, cache, lat, lon, altKm, horizonRad, candidates);
      if (r && (!best || r.residual < best.residual)) best = r;
    }
  }
  return best;
}

/**
 * Estimate the terminal position. Runs a coarse multistart over every seed
 * (2 rounds / 10 iters), picks the lowest-RMSE basin, then refines. The ECEF
 * cache is built once and reused across all seeds + rounds (SGP4 positions are
 * fixed per (sat, t)); pass the returned cache back in next call to extend it.
 */
export function estimatePosition(args: EstimateArgs): EstimateOutput {
  const { obs, satrecs, names, opts, tleHash, tleAgeMs, gps } = args;
  const horizonRad = opts.minHorizonDeg * DEG;
  const times = obs.map((o) => o.ts);
  const cache = buildEcefCache(satrecs, times, tleHash, args.cache);

  // Cold-start grid search over the country/timezone box. The circular-mean
  // azOff absorbs any dish frame convention, and the true location is the
  // global residual minimum (mismatched obs at wrong grid points inflate
  // their residual), so this survives the per-snapshot ambiguity that breaks
  // single-seed LM beyond ~1 deg.
  const seeds: EstimateSeed[] = [...args.seeds];
  if (args.box && obs.length >= Math.max(4, opts.minObs)) {
    const altKm0 = (seeds[0]?.alt ?? 0) / 1000;
    const centerLat = (args.box.latMin + args.box.latMax) / 2;
    const centerLon = (args.box.lonMin + args.box.lonMax) / 2;
    const cand = findCandidates(
      cache,
      centerLat,
      centerLon,
      altKm0,
      sampleTimesOf(obs),
      horizonRad,
    );
    const grid = gridSearchSeed(obs, cache, args.box, altKm0, horizonRad, cand);
    if (grid) {
      seeds.unshift({
        lat: grid.lat,
        lon: grid.lon,
        alt: seeds[0]?.alt ?? 0,
        azOff: grid.azOff,
        elOff: grid.elOff,
        label: 'country',
      });
    }
  }

  const altKm = (seeds[0]?.alt ?? 0) / 1000;
  const start = obs.length ? obs[0].ts : Date.now();
  const end = obs.length ? obs[obs.length - 1].ts : Date.now();
  const nObs = obs.length;

  // Not enough data -> short-circuit with a no-data estimate.
  if (seeds.length === 0 || nObs < Math.max(4, opts.minObs)) {
    return {
      estimate: {
        ts: Date.now(),
        lat: seeds[0]?.lat ?? 0,
        lon: seeds[0]?.lon ?? 0,
        alt: seeds[0]?.alt ?? null,
        azOffset: 0,
        elOffset: 0,
        rmse: NaN,
        quality: 'no-data',
        nObs,
        window: { start, end },
        tleAgeMs,
        seed: seeds[0]?.label ?? 'multistart',
        matched: [],
        jacobianRank: 0,
        conditionNumber: null,
        gps,
      },
      cache,
    };
  }

  // Coarse pass over every seed (multistart), keep the best basin.
  const coarse: EstimateOptions = { ...opts, maxRounds: 2, maxIters: 10 };
  let best: { result: SolveResult; label: EstimateSeed['label'] } | null = null;
  for (const seed of seeds) {
    const result = solveFromSeed(stateFromSeed(seed), obs, names, cache, altKm, coarse, horizonRad);
    if (!Number.isFinite(result.rmse)) continue;
    if (!best || result.rmse < best.result.rmse) best = { result, label: seed.label };
  }

  // Refine from the best basin.
  let final: SolveResult;
  let label: EstimateSeed['label'] = 'multistart';
  if (best) {
    final = solveFromSeed(best.result.x, obs, names, cache, altKm, opts, horizonRad);
    label = best.label;
    if (!Number.isFinite(final.rmse) || best.result.rmse < final.rmse) {
      // refinement diverged -> keep the coarse result
      final = best.result;
    }
  } else {
    final = {
      x: stateFromSeed(seeds[0]),
      matched: [],
      rmse: NaN,
      iters: 0,
      jacobianRank: 0,
      conditionNumber: null,
    };
  }

  const matchedCapped = final.matched
    .slice()
    .sort((a, b) => a.angularErr - b.angularErr)
    .slice(0, MATCHED_CAP);
  const quality = qualityOf(
    final.rmse,
    final.jacobianRank,
    final.conditionNumber,
    final.matched.length,
    opts.minObs,
  );

  const estimate: PositionEstimate = {
    ts: Date.now(),
    lat: final.x.lat * RAD,
    lon: final.x.lon * RAD,
    alt: seeds[0].alt,
    azOffset: (final.x.azOff * 180) / Math.PI,
    elOffset: (final.x.elOff * 180) / Math.PI,
    rmse: Number.isFinite(final.rmse) ? final.rmse : NaN,
    quality,
    nObs: final.matched.length,
    window: { start, end },
    tleAgeMs,
    seed: label,
    matched: matchedCapped,
    jacobianRank: final.jacobianRank,
    conditionNumber: final.conditionNumber,
    gps,
  };
  return { estimate, cache };
}
