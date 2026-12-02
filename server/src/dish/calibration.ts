// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Antenna azimuth calibration: for a fixed-mount dish (no actuators), turn the
 * dish's reported mount direction vs the install-target aim into a human-actionable
 * calibration plan (manual rotation plan). Pure — no I/O. The input is the alignmentStats
 * object parsed from get_status by grpc/parsers.ts.
 *
 * Semantics (verified on live firmware, active group "US"):
 *   - hasActuators === 'HAS_ACTUATORS_NO'  -> fixed mount; manual aim applies.
 *   - hasActuators === 'HAS_ACTUATORS_YES' -> motorized, self-aiming; N/A.
 *   - boresightAzimuthDeg / boresightElevationDeg          -> physical mount (current).
 *   - desiredBoresightAzimuthDeg / desiredBoresightElevationDeg -> constant install-target
 *     aim (recommended). Sampled rock-stable over 32 s (NOT a moving sat beam).
 *   - attitudeEstimationState / attitudeUncertaintyDeg    -> reading confidence.
 *
 * The feature is gated on HAS_ACTUATORS_NO per the request ("this feature applies only when there is no motor").
 * Angles are degrees; azimuth is clockwise from true north — the dish reports a
 * signed value, so only the normalized delta drives the rotate instruction.
 *
 * The instruction is returned as i18n keys + params (cal.* in the frontend's
 * i18n.js), so the browser renders it in the viewer's language.
 */

// Status thresholds (degrees of magnitude). Below AZ_ALIGNED = within the
// ~0.9° attitude-uncertainty band plus margin => already aligned; past that the
// misalignment is increasingly actionable. Tunable.
const AZ_ALIGNED_DEG = 1.5;
const AZ_MINOR_DEG = 5;
const AZ_MAJOR_DEG = 15;
const EL_ALIGNED_DEG = 1;
const EL_MINOR_DEG = 3;

export type AzimuthStatus = 'aligned' | 'minor' | 'needs-calibration' | 'major';
export type ElevationStatus = 'aligned' | 'minor' | 'needs-calibration';

interface AxisPlan {
  currentDeg: number;
  recommendedDeg: number;
  deltaDeg: number; // recommended - current (elevation); normalized [-180,180] (azimuth)
  magnitudeDeg: number; // |delta|
  status: AzimuthStatus | ElevationStatus;
}

export interface AzimuthPlan extends AxisPlan {
  rotateDir: 'clockwise' | 'counterclockwise';
}

export interface ElevationPlan extends AxisPlan {
  direction: 'lower' | 'raise';
}

/** One instruction sentence as an i18n key plus its placeholder values; the
 *  frontend resolves it with tf() in the viewer's language. */
export interface CalibrationMessage {
  key: string;
  params?: Record<string, string>;
}

export interface CalibrationPlan {
  applicable: boolean;
  hasActuators: string | undefined;
  attitudeState: string | undefined;
  uncertaintyDeg: number | undefined;
  tiltDeg: number | undefined;
  azimuth?: AzimuthPlan;
  elevation?: ElevationPlan;
  instruction: CalibrationMessage[];
}

/** Normalize a degree delta to [-180, 180] — the shortest rotation either direction. */
function normalizeDelta(d: number): number {
  return ((((d + 180) % 360) + 360) % 360) - 180;
}

function azimuthStatus(mag: number): AzimuthStatus {
  if (mag < AZ_ALIGNED_DEG) return 'aligned';
  if (mag < AZ_MINOR_DEG) return 'minor';
  if (mag < AZ_MAJOR_DEG) return 'needs-calibration';
  return 'major';
}

function elevationStatus(mag: number): ElevationStatus {
  if (mag < EL_ALIGNED_DEG) return 'aligned';
  if (mag < EL_MINOR_DEG) return 'minor';
  return 'needs-calibration';
}

function asNum(v: unknown): number | undefined {
  if (v === null || v === undefined) return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function asStr(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  return typeof v === 'string' ? v : String(v);
}

/** Round to 2 decimals (keeps the structured delta precise). */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Format a degree for the instruction params: ~1 decimal (the "about X°" wording hedges the rest). */
function fmtDeg(deg: number): string {
  return (Math.round(deg * 10) / 10).toString();
}

/**
 * Build the calibration plan from an alignmentStats object (DishStatus.extra.alignmentStats).
 * Never throws — missing/unexpected fields yield an honest "no data" / "N/A" plan.
 */
export function computeCalibrationPlan(align: Record<string, unknown>): CalibrationPlan {
  const hasActuators = asStr(align.hasActuators);
  const attitudeState = asStr(align.attitudeEstimationState);
  const uncertaintyDeg = asNum(align.attitudeUncertaintyDeg);
  const tiltDeg = asNum(align.tiltAngleDeg);

  const base: CalibrationPlan = {
    applicable: hasActuators === 'HAS_ACTUATORS_NO',
    hasActuators,
    attitudeState,
    uncertaintyDeg,
    tiltDeg,
    instruction: [],
  };

  // Motorized (self-aiming) or unknown actuator state -> no manual-aim plan.
  if (hasActuators === 'HAS_ACTUATORS_YES') {
    return { ...base, instruction: [{ key: 'cal.motorized' }] };
  }
  if (hasActuators !== 'HAS_ACTUATORS_NO') {
    return { ...base, instruction: [{ key: 'cal.actuatorsUnknown' }] };
  }

  // Fixed mount -> compute the plan from current vs recommended.
  const curAz = asNum(align.boresightAzimuthDeg);
  const recAz = asNum(align.desiredBoresightAzimuthDeg);
  const curEl = asNum(align.boresightElevationDeg);
  const recEl = asNum(align.desiredBoresightElevationDeg);

  if (curAz === undefined || recAz === undefined) {
    return { ...base, instruction: [{ key: 'cal.noAzimuthData' }] };
  }

  const deltaAz = normalizeDelta(recAz - curAz);
  const magAz = Math.abs(deltaAz);
  const clockwise = deltaAz >= 0;
  const azimuth: AzimuthPlan = {
    currentDeg: curAz,
    recommendedDeg: recAz,
    deltaDeg: round2(deltaAz),
    magnitudeDeg: round2(magAz),
    rotateDir: clockwise ? 'clockwise' : 'counterclockwise',
    status: azimuthStatus(magAz),
  };

  // Elevation is secondary: a fixed residential mount sets el via the pole scale,
  // so it's reported as context, not the primary action.
  let elevation: ElevationPlan | undefined;
  let elNote: CalibrationMessage | undefined;
  if (curEl !== undefined && recEl !== undefined) {
    const deltaEl = recEl - curEl; // + => raise, - => lower
    const magEl = Math.abs(deltaEl);
    const lower = deltaEl < 0;
    elevation = {
      currentDeg: curEl,
      recommendedDeg: recEl,
      deltaDeg: round2(deltaEl),
      magnitudeDeg: round2(magEl),
      direction: lower ? 'lower' : 'raise',
      status: elevationStatus(magEl),
    };
    elNote = {
      key: lower ? 'cal.elLower' : 'cal.elRaise',
      params: { cur: fmtDeg(curEl), rec: fmtDeg(recEl), mag: fmtDeg(magEl) },
    };
  }

  // Azimuth leads the instruction; elevation follows as context.
  const azParams = { cur: fmtDeg(curAz), rec: fmtDeg(recAz), mag: fmtDeg(magAz) };
  const azMsg: CalibrationMessage =
    magAz < AZ_ALIGNED_DEG
      ? { key: 'cal.azAligned', params: azParams }
      : { key: clockwise ? 'cal.azRotateCw' : 'cal.azRotateCcw', params: azParams };
  const instruction = elNote ? [azMsg, elNote] : [azMsg];

  return { ...base, azimuth, elevation, instruction };
}
