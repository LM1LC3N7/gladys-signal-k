import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshnessOf, isCurrent, readVessel, vesselIds } from '../src/catalog.js';
import { boat, leaf } from './helpers/boat.js';

const NOW = Date.UTC(2026, 5, 1, 12);
const MIN = 60_000;
const read = (tree, options) => readVessel(tree, { serverNow: NOW, ...options });
const find = (things, kind, id = 'main') => things.find((x) => x.kind === kind && x.id === id);
const values = (thing) =>
  Object.fromEntries([...thing.features].map(([key, { reading }]) => [key, reading]));

test('freshness: the timeout of the server within bounds, else 10 min; events 1 h', () => {
  const f = (meta) => freshnessOf({ meta });
  assert.equal(freshnessOf({}), 10 * MIN);
  assert.equal(f({ timeout: 120 }), 2 * MIN);
  assert.equal(f({ timeout: 1 }), MIN);
  assert.equal(f({ timeout: 1e9 }), 60 * MIN);
  assert.equal(f({ timeout: 0 }), 60 * MIN);
  assert.equal(f({ updateContract: 'event' }), 60 * MIN);
  assert.equal(f({ timeout: '5' }), 10 * MIN);
});

test('only a dated, recent value is current', () => {
  assert.ok(isCurrent(leaf(NOW, 1), NOW));
  assert.ok(isCurrent(leaf(NOW, 1, { age: 10 * MIN }), NOW));
  assert.ok(!isCurrent(leaf(NOW, 1, { age: 10 * MIN + 1 }), NOW));
  assert.ok(isCurrent(leaf(NOW, 1, { age: -2 * MIN }), NOW), 'clocks a little apart');
  assert.ok(!isCurrent(leaf(NOW, 1, { age: -3 * MIN }), NOW));
  for (const timestamp of [undefined, null, '', 'yesterday', 0, NOW]) {
    assert.ok(!isCurrent({ value: 1, timestamp }, NOW), String(timestamp));
  }
});

test('an old, foreign or unreadable value is unknown; the feature stays', () => {
  const tree = boat(NOW);
  const house = tree.electrical.batteries.house;
  house.voltage = leaf(NOW, 12.8, { age: 11 * MIN });
  house.current = leaf(NOW, 'n/a');
  house.capacity.stateOfCharge = leaf(NOW, 0.5, { units: '%' });
  tree.navigation.speedOverGround = leaf(NOW, 5, { units: 'kn' });
  const things = read(tree);
  assert.deepEqual(values(find(things, 'battery', 'house')), {
    charge: null,
    voltage: null,
    current: null,
    time_remaining: null,
  });
  assert.equal(values(find(things, 'navigation')).speed_over_ground, null);
});

test('names: the one given on the boat, else the words of the key', () => {
  const things = read(boat(NOW), { switches: true });
  const name = (kind, id) => find(things, kind, id).name;
  assert.equal(name('battery', 'house'), 'Battery: House bank', 'even dated long ago');
  assert.equal(name('tank', 'freshWater.0'), 'Fresh water tank: 0');
  assert.equal(name('room', 'inside.mainCabin'), 'Room: Main cabin');
  assert.equal(name('switch', 'bank.10.1'), 'Switch: Navigation lights');
  assert.ok(!things.some((x) => x.name.includes('Secret Boat')), 'the boat name is not used');
});

test('position: absent unless asked, rounded, whole or nothing', () => {
  assert.equal(find(read(boat(NOW)), 'position'), undefined);
  const at = (tree, positionDecimals) => values(find(read(tree, { positionDecimals }), 'position'));
  assert.deepEqual(at(boat(NOW), 2), { latitude: 47.12, longitude: -3.99 });
  assert.deepEqual(at(boat(NOW), 4), { latitude: 47.1235, longitude: -3.9877 });
  const none = { latitude: null, longitude: null };
  for (const value of [
    null,
    { latitude: 47 },
    { latitude: 47, longitude: '3' },
    { latitude: 97, longitude: 3 },
    'x',
  ]) {
    const tree = boat(NOW);
    tree.navigation.position = leaf(NOW, value);
    assert.deepEqual(at(tree, 4), none, JSON.stringify(value));
  }
  const tree = boat(NOW);
  tree.navigation.position = leaf(NOW, { latitude: 47, longitude: 3 }, { age: 11 * MIN });
  assert.deepEqual(at(tree, 4), none);
});

test('switches: absent unless asked; writable ones only; current for an hour', () => {
  assert.equal(read(boat(NOW)).filter((x) => x.kind === 'switch').length, 0);
  const tree = boat(NOW);
  tree.electrical.switches.dimmer = {
    state: leaf(NOW, 0.4, { supportsPut: true, units: 'ratio' }),
  };
  tree.electrical.switches.anchor.state = leaf(NOW, true, { supportsPut: true, age: 40 * MIN });
  const list = read(tree, { switches: true }).filter((x) => x.kind === 'switch');
  assert.deepEqual(
    list.map((x) => [x.id, x.path, x.boolean, values(x).state]),
    [
      ['anchor', 'electrical.switches.anchor.state', true, 'on'],
      ['bank.10.1', 'electrical.switches.bank.10.1.state', false, 'off'],
    ],
  );
  tree.electrical.switches.anchor.state = leaf(NOW, true, { supportsPut: true, age: 61 * MIN });
  assert.equal(values(find(read(tree, { switches: true }), 'switch', 'anchor')).state, null);
});

test('odd trees: no crash, nothing invented', () => {
  for (const tree of [
    {},
    { navigation: null, electrical: [], tanks: 'x', propulsion: { value: 1 } },
    { electrical: { batteries: { 'a b': { voltage: leaf(NOW, 12) }, '../x': {}, ok: null } } },
    { electrical: { batteries: { house: { voltage: 12.5 } } } },
  ]) {
    assert.deepEqual(read(tree, { switches: true, positionDecimals: 2 }), []);
  }
  const batteries = {};
  for (let i = 0; i < 150; i += 1) batteries[i] = { voltage: leaf(NOW, 12) };
  assert.equal(read({ electrical: { batteries } }).length, 100);
});

test('the older name of the humidity is read too', () => {
  const tree = { environment: { outside: { humidity: leaf(NOW, 0.7) } } };
  assert.deepEqual(values(find(read(tree), 'weather')), { humidity: 70 });
});

test('the identifier of the boat: uuid, else mmsi', () => {
  assert.deepEqual(vesselIds({ uuid: 'u', mmsi: '1' }), { uuid: 'u', mmsi: '1' });
  assert.deepEqual(vesselIds({ mmsi: '230000000' }), { uuid: null, mmsi: '230000000' });
  assert.deepEqual(vesselIds({ mmsi: 230000000 }), { uuid: null, mmsi: '230000000' });
  for (const tree of [{}, { uuid: '' }, { uuid: 'x'.repeat(201) }, { uuid: {} }]) {
    assert.equal(vesselIds(tree), null);
  }
});

test('the documentation lists every feature', () => {
  const doc = readFileSync(new URL('../docs/en.md', import.meta.url), 'utf8').toLowerCase();
  const source = readFileSync(new URL('../src/catalog.js', import.meta.url), 'utf8');
  const paths = [...source.matchAll(/'(?:navigation|environment)\.([A-Za-z.]+)'/g)].map(
    (m) => m[1],
  );
  assert.ok(paths.length > 15);
  for (const path of paths) assert.ok(doc.includes(path.split('.').at(-1).toLowerCase()), path);
});
