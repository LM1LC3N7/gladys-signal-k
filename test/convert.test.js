// Each SI unit of Signal K, one by one, against known values.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QUANTITIES as Q, cleanText, switchState } from '../src/convert.js';

const KNOWN = {
  celsius: ['K', [273.15, 0], [293.15, 20], [255.372, -17.8]],
  hotCelsius: ['K', [773.15, 500]],
  direction: ['rad', [0, 0], [Math.PI, 180], [-Math.PI / 2, 270], [2 * Math.PI, 0], [6.28, 0]],
  bowAngle: ['rad', [Math.PI / 4, 45], [-Math.PI / 4, -45], [1.5 * Math.PI, -90], [Math.PI, 180]],
  speed: ['m/s', [0, 0], [1, 3.6], [5.144444, 18.5]],
  waterSpeed: ['m/s', [-0.5, -1.8]],
  depth: ['m', [3.21, 3.2], [-0.4, -0.4]],
  distance: ['m', [25.04, 25]],
  hectopascal: ['Pa', [101325, 1013.3], [98000, 980]],
  bar: ['Pa', [400_000, 4], [101_325, 1.01]],
  percent: ['ratio', [0, 0], [0.625, 62.5], [1, 100], [1.03, 100]],
  volt: ['V', [12.846, 12.85]],
  ampere: ['A', [-3.24, -3.2]],
  watt: ['W', [120.4, 120]],
  kilowattHour: ['J', [3_600_000, 1], [1_800_000, 0.5]],
  minutes: ['s', [5400, 90]],
  rpm: ['Hz', [30, 1800]],
};

test('every quantity: SI unit expected and known conversions', () => {
  assert.deepEqual(Object.keys(KNOWN).sort(), Object.keys(Q).sort(), 'none left untested');
  for (const [name, [si, ...pairs]] of Object.entries(KNOWN)) {
    assert.equal(Q[name].si, si, name);
    for (const [from, to] of pairs) {
      const got = Q[name].convert(from);
      assert.equal(got, to, `${name}(${from})`);
      assert.ok(!Object.is(got, -0), `${name}(${from}) is -0`);
      assert.ok(got >= Q[name].min && got <= Q[name].max, `${name}(${from}) in its range`);
    }
  }
});

test('anything that is not a number is unknown, never 0', () => {
  for (const [name, { convert }] of Object.entries(Q)) {
    for (const value of [
      null,
      undefined,
      '',
      '12',
      'n/a',
      true,
      false,
      [],
      [1],
      {},
      NaN,
      Infinity,
    ]) {
      assert.equal(convert(value), null, `${name}(${JSON.stringify(value)})`);
    }
  }
});

test('a value out of the physical range is unknown', () => {
  for (const [name, value] of [
    ['celsius', 0],
    ['celsius', 1000],
    ['hotCelsius', 2000],
    ['direction', 180],
    ['bowAngle', -90],
    ['speed', -1],
    ['depth', 1e6],
    ['hectopascal', 1013],
    ['percent', 62],
    ['percent', -0.1],
    ['percent', 1.2],
    ['volt', -1],
    ['minutes', -60],
    ['rpm', -1],
  ]) {
    assert.equal(Q[name].convert(value), null, `${name}(${value})`);
  }
});

test('texts are cleaned and bounded; switch states are 0, 1 or a boolean', () => {
  assert.equal(cleanText('  under\u0000 way‮ \n'), 'under way');
  assert.equal(cleanText('é'.repeat(200)).length, 60);
  assert.equal([...cleanText('\u{1F6A2}'.repeat(200))].length, 60, 'no half character');
  for (const value of ['', ' \t', 0, 12, null, undefined, {}]) assert.equal(cleanText(value), null);
  assert.deepEqual([1, true, 0, false].map(switchState), ['on', 'on', 'off', 'off']);
  for (const value of ['1', 'on', 0.5, 2, null, undefined]) assert.equal(switchState(value), null);
});
