// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  altitudeKm,
  angularSeparation,
  canServeDish,
  EARTH_RADIUS_KM,
  enuBasisEcef,
  enuUnit,
  lookFromObserver,
  MIN_SERVING_ALT_KM,
  observerEcef,
  siteEcef,
  satNorad,
  buildSatrecs,
} from './geo.js';

const near = (actual: number, expected: number, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < eps, `${actual} is not within ${eps} of ${expected}`);
const deg = (d: number) => (d * Math.PI) / 180;

test('observerEcef places the equator/prime meridian on +X and the pole on +Z', () => {
  const origin = observerEcef(0, 0, 0);
  near(origin.x, EARTH_RADIUS_KM);
  near(origin.y, 0);
  near(origin.z, 0);

  const east = observerEcef(0, 90, 0);
  near(east.x, 0, 1e-6);
  near(east.y, EARTH_RADIUS_KM);

  const pole = observerEcef(90, 0, 10);
  near(pole.z, EARTH_RADIUS_KM + 10);
  near(pole.x, 0, 1e-6);
});

test('enuBasisEcef returns an orthonormal basis', () => {
  const { e, n, u } = enuBasisEcef(35.6, 139.7);
  const dot = (a: typeof e, b: typeof e) => a.x * b.x + a.y * b.y + a.z * b.z;
  near(dot(e, e), 1);
  near(dot(n, n), 1);
  near(dot(u, u), 1);
  near(dot(e, n), 0);
  near(dot(e, u), 0);
  near(dot(n, u), 0);
});

test('a satellite straight overhead is at 90 degrees elevation', () => {
  const lat = 35.6;
  const lon = 139.7;
  const look = lookFromObserver(
    observerEcef(lat, lon, 550),
    observerEcef(lat, lon, 0),
    enuBasisEcef(lat, lon),
  );
  near(look.el, Math.PI / 2, 1e-6);
  near(look.range, 550, 1e-6);
});

test('azimuth is measured clockwise from north', () => {
  const obs = observerEcef(0, 0, 0);
  const basis = enuBasisEcef(0, 0);
  const at = (lat: number, lon: number) =>
    lookFromObserver(observerEcef(lat, lon, 550), obs, basis);
  near(at(5, 0).az, 0, 1e-9); // north
  near(at(0, 5).az, deg(90), 1e-9); // east
  near(Math.abs(at(-5, 0).az), deg(180), 1e-9); // south
  near(at(0, -5).az, deg(-90), 1e-9); // west
  assert.ok(at(5, 0).el > 0);
});

test('enuUnit and angularSeparation agree on simple directions', () => {
  const north = enuUnit(0, 0);
  near(north.x, 0);
  near(north.y, 1);
  const up = enuUnit(deg(123), deg(90));
  near(up.z, 1);

  near(angularSeparation(0, 0, deg(90), 0), deg(90));
  near(angularSeparation(deg(10), deg(20), deg(10), deg(20)), 0, 1e-7);
  near(angularSeparation(0, 0, 0, deg(90)), deg(90));
  // No wraparound artefact across the 0/360 seam.
  near(angularSeparation(deg(359), 0, deg(1), 0), deg(2), 1e-9);
});

test('altitudeKm tells a working-shell satellite from a deorbiting one', () => {
  const working = observerEcef(47.6, -122.3, 550);
  const deorbiting = observerEcef(47.6, -122.3, 210);
  near(altitudeKm(working), 550, 1e-6);
  assert.ok(altitudeKm(working) >= MIN_SERVING_ALT_KM);
  assert.ok(altitudeKm(deorbiting) < MIN_SERVING_ALT_KM);
});

test('canServeDish leaves out low orbits and Direct-to-Cell satellites', () => {
  assert.equal(canServeDish('STARLINK-3571', observerEcef(10, 20, 550)), true);
  assert.equal(canServeDish('STARLINK-2253', observerEcef(10, 20, 210)), false);
  assert.equal(canServeDish('STARLINK-11181 [DTC]', observerEcef(10, 20, 360)), false);
});

test('siteEcef puts the observer on the WGS84 ellipsoid', () => {
  const eq = siteEcef(0, 0, 0);
  near(eq.x, 6378.137, 1e-3);
  const pole = siteEcef(90, 0, 0);
  near(pole.z, 6356.752, 1e-3);
  // 40° N: about 21 km from where the spherical model puts it.
  const a = siteEcef(40, 113, 0);
  const b = observerEcef(40, 113, 0);
  const off = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  assert.ok(off > 15 && off < 25, `offset ${off}`);
});

test('satNorad reads the catalog number from the satrec', () => {
  const [rec] = buildSatrecs([
    {
      n: 'STARLINK-1007',
      l1: '1 44713U 19074A   26336.50000000  .00001000  00000+0  70000-4 0  9990',
      l2: '2 44713  53.0540 100.0000 0001500  90.0000 270.0000 15.06400000 10000',
    },
  ]).satrecs;
  assert.equal(satNorad(rec), '44713');
});
