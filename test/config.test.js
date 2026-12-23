import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addressText,
  normalizeConfig,
  parseAddress,
  parseFingerprint,
  parseToken,
  sameTarget,
} from '../src/config.js';

test('addresses: the ways a user writes them', () => {
  for (const [typed, expected] of [
    ['192.168.1.50', 'http://192.168.1.50:3000'],
    [' boat.local ', 'http://boat.local:3000'],
    ['boat.local:3001', 'http://boat.local:3001'],
    ['http://boat.local', 'http://boat.local:80'],
    ['https://Boat.local', 'https://boat.local:443'],
    ['https://boat.local:3443/', 'https://boat.local:3443'],
    ['http://boat.local:3000/admin/#/dashboard', 'http://boat.local:3000'],
    ['http://boat.local:3000/signalk/v1/api/', 'http://boat.local:3000'],
    ['fd00::12', 'http://[fd00::12]:3000'],
    ['[fd00::12]:80', 'http://[fd00::12]:80'],
    ['signalk_server', 'http://signalk_server:3000'],
  ]) {
    const address = parseAddress(typed);
    assert.equal(address.error, undefined, typed);
    assert.equal(addressText(address), expected, typed);
  }
});

test('addresses refused: never guessed', () => {
  for (const typed of [undefined, null, '', '   ', 12]) {
    assert.deepEqual(parseAddress(typed), { error: 'missing' });
  }
  for (const typed of [
    'ftp://boat.local',
    'http://user:pass@boat.local',
    'boat.local/other',
    'boat.local?x=1',
    'boat local',
    'boat.local:0',
    'boat.local:70000',
    '999.1.1.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    'ff02::1',
    '[boat]:80',
    'bâteau.local',
    `${'a'.repeat(301)}`,
    'a\r\nHost: b',
  ]) {
    assert.deepEqual(parseAddress(typed), { error: 'invalid' }, typed);
  }
});

test('token and fingerprint', () => {
  assert.deepEqual(parseToken(' Bearer a.b-c '), { token: 'a.b-c' });
  assert.deepEqual(parseToken(''), { token: null });
  assert.deepEqual(parseToken(undefined), { token: null });
  for (const bad of ['a b', 'a\nb', 'é', 'x'.repeat(4097)]) {
    assert.deepEqual(parseToken(bad), { error: 'invalid' });
  }
  const hex = 'ab'.repeat(32);
  const shown = Array(32).fill('AB').join(':');
  for (const typed of [hex, shown, shown.toLowerCase(), `SHA256:${hex}`, `sha-256 ${shown}`]) {
    assert.deepEqual(parseFingerprint(typed), { fingerprint: shown }, typed);
  }
  assert.deepEqual(parseFingerprint(' '), { fingerprint: null });
  for (const bad of ['ab', `${hex}00`, 'zz'.repeat(32)]) {
    assert.deepEqual(parseFingerprint(bad), { error: 'invalid' });
  }
});

test('the whole configuration: defaults, errors, options', () => {
  const config = normalizeConfig({ address: 'boat.local' });
  assert.equal(config.error, null);
  assert.equal(config.intervalMs, 60_000);
  assert.equal(config.positionDecimals, null, 'the position is off by default');
  assert.equal(config.switches, false, 'the switches are off by default');
  assert.equal(normalizeConfig(undefined).error, 'address_missing');
  assert.equal(normalizeConfig({ address: 'a b' }).error, 'address_invalid');
  assert.equal(normalizeConfig({ address: 'a', token: 'a b' }).error, 'token_invalid');
  assert.equal(normalizeConfig({ address: 'a', certificate: 'x' }).error, 'certificate_invalid');
  assert.equal(normalizeConfig({ address: 'a', read_interval: '1' }).intervalMs, 60_000);
  assert.equal(normalizeConfig({ address: 'a', read_interval: 30 }).intervalMs, 30_000);
  assert.equal(normalizeConfig({ address: 'a', position: '3' }).positionDecimals, 3);
  assert.equal(normalizeConfig({ address: 'a', position: '9' }).positionDecimals, null);
  assert.equal(normalizeConfig({ address: 'a', switches: 'true' }).switches, false);
  assert.equal(normalizeConfig({ address: 'a', switches: true }).switches, true);
});

test('same server: address, token and fingerprint, not the options', () => {
  const c = (raw) => normalizeConfig({ address: 'boat.local', ...raw });
  assert.ok(sameTarget(c({}), c({ position: '3', address: 'http://BOAT.local:3000' })));
  assert.ok(!sameTarget(c({}), c({ token: 'a' })));
  assert.ok(!sameTarget(c({}), c({ address: 'other' })));
  assert.ok(!sameTarget(c({}), c({ certificate: 'ab'.repeat(32) })));
  assert.ok(!sameTarget(null, c({})));
  assert.ok(!sameTarget(c({ address: '' }), c({ address: '' })));
});
