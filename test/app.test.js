// The app, from a reading to what Gladys shows (scripted server, virtual clock).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusalOf } from '../src/store.js';
import { SWITCH_PATH, UUID, boat, deferred, failure, leaf, status } from './helpers/boat.js';
import {
  CONFIG,
  D,
  KEY,
  MINUTE,
  OTHER_TOKEN,
  SECOND,
  TOKEN,
  badge,
  create,
  lastStatus,
  memoryStore,
  setup,
  tick,
} from './helpers/app.js';

const ADDRESS = 'http://192.168.1.50:3000';
const withToken = { ...CONFIG, token: TOKEN };
const stateOf = (gladys, kind, id, key) =>
  gladys.fake.states
    .filter((s) => s.device_feature_external_id === `${D(kind, id)}:${key}`)
    .map((s) => s.text ?? s.state);
const noLeak = (h, ...secrets) => {
  const shown = JSON.stringify([
    h.logger.lines,
    h.gladys.fake.connectionStatus,
    h.gladys.fake.transports,
    h.store.data,
  ]);
  for (const secret of [UUID, 'Secret Boat', '47.1', '3.98', ...secrets]) {
    assert.ok(!shown.includes(secret), `${secret} leaked`);
  }
};

test('a boat: discovered, created, its values in Gladys units, badges local', async () => {
  const h = await setup();
  assert.equal(lastStatus(h.gladys).connected, true);
  assert.equal(h.gladys.fake.states.length, 0, 'nothing for devices not created');
  await create(h.gladys);
  for (const [kind, id, key, value] of [
    ['navigation', 'main', 'speed_over_ground', 18],
    ['navigation', 'main', 'heading_true', 90],
    ['navigation', 'main', 'state', 'moored'],
    ['weather', 'main', 'pressure', 1013.3],
    ['weather', 'main', 'wind_angle_apparent', -45],
    ['battery', 'house', 'charge', 87],
    ['tank', 'freshWater.0', 'level', 62.5],
    ['engine', 'main', 'revolutions', 1800],
  ]) {
    assert.deepEqual(stateOf(h.gladys, kind, id, key), [value], `${kind} ${key}`);
  }
  assert.deepEqual(
    stateOf(h.gladys, 'battery', 'house', 'time_remaining'),
    [],
    'null stays unknown',
  );
  assert.equal(badge(h.gladys, D('battery', 'house')).transport, 'local');
  assert.ok(!JSON.stringify(h.gladys.fake.discoveredDevices).includes('position'));
  assert.equal(h.server.count('readSelf'), 1, 'no reading for a device added');
  noLeak(h);
  await h.app.stop();
  assert.equal(h.clock.pending, 0);
  assert.deepEqual(h.badTimers, []);
});

test('the pace: one reading per interval, none for a scan, a save or a reconnection', async () => {
  const h = await setup();
  await create(h.gladys);
  await h.gladys.fake.scanRequest();
  await h.gladys.fake.configUpdated({ ...CONFIG, position: '2' });
  await h.gladys.connect();
  await tick();
  assert.equal(h.server.count('readSelf'), 1);
  assert.ok(JSON.stringify(h.gladys.fake.discoveredDevices).includes(':position:'));
  await h.clock.advance(5 * MINUTE + SECOND);
  await tick();
  assert.equal(h.server.count('readSelf'), 6);
  const at = h.server.calls.filter((c) => c.name === 'readSelf').map((c) => c.at);
  for (let i = 1; i < at.length; i += 1) assert.ok(at[i] - at[i - 1] >= MINUTE - 1);
  await h.gladys.fake.configUpdated({ ...CONFIG, read_interval: '900' });
  await h.clock.advance(14 * MINUTE);
  assert.equal(h.server.count('readSelf'), 6, 'a longer interval applies at once');
  assert.equal(h.server.count('discover'), 1);
  await h.app.stop();
});

test('a slow answer: one reading at a time', async () => {
  const gate = deferred();
  const h = await setup({ prepare: ({ server }) => (server.on.readSelf = () => gate.promise) });
  await h.clock.advance(10 * MINUTE);
  const button = h.gladys.fake.action('test_connection');
  await tick();
  assert.equal(h.server.count('readSelf'), 1);
  gate.resolve();
  await button;
  assert.equal(h.server.count('readSelf'), 1);
  assert.equal(lastStatus(h.gladys).connected, true);
  await h.app.stop();
});

test('old values: never published, the badge and the status say it', async () => {
  const h = await setup();
  await create(h.gladys);
  const before = h.gladys.fake.states.length;
  h.server.build = () => {
    const tree = boat(h.server.wall());
    tree.electrical.batteries.house = { voltage: leaf(h.server.wall(), 9.9, { age: 11 * MINUTE }) };
    return tree;
  };
  await h.clock.advance(MINUTE + SECOND);
  await tick();
  assert.equal(h.gladys.fake.states.length, before);
  assert.equal(badge(h.gladys, D('battery', 'house')).transport, 'unreachable');
  assert.equal(badge(h.gladys, D('navigation', 'main')).transport, 'local');
  assert.equal(lastStatus(h.gladys).connected, true);
  const features = h.gladys.fake.discoveredDevices.find(
    (d) => d.external_id === D('battery', 'house'),
  ).features;
  assert.ok(features.length > 1, 'no feature lost');

  const frozen = boat(h.server.wall());
  h.server.build = () => structuredClone(frozen);
  await h.clock.advance(15 * MINUTE);
  await tick();
  assert.equal(lastStatus(h.gladys).connected, false, 'connected with a current value only');
  assert.match(lastStatus(h.gladys).message.en, /no current value/);
  assert.equal(badge(h.gladys, D('navigation', 'main')).transport, 'unreachable');
  await h.app.stop();
});

test('an unreachable server: badges, slower retries, then back', async () => {
  const h = await setup();
  await create(h.gladys);
  h.server.on.discover = failure('network');
  h.server.on.readSelf = failure('network');
  await h.clock.advance(MINUTE + SECOND);
  await tick();
  assert.equal(lastStatus(h.gladys).connected, false);
  assert.match(lastStatus(h.gladys).message.en, /cannot be reached. Next try in 60 s/);
  assert.equal(badge(h.gladys, D('battery', 'house')).transport, 'unreachable');
  assert.match(badge(h.gladys, D('battery', 'house')).message.en, /gives no answer/);
  await h.gladys.fake.configUpdated({ ...CONFIG, position: '2' });
  assert.equal(lastStatus(h.gladys).connected, false, 'a save does not make it connected');
  assert.equal(badge(h.gladys, D('battery', 'house')).transport, 'unreachable');
  h.server.calls.length = 0;
  await h.clock.advance(60 * MINUTE);
  const tries = h.server.count('discover');
  assert.ok(tries >= 11 && tries <= 15, `${tries} tries in an hour`);
  h.server.on = {};
  await h.clock.advance(5 * MINUTE + SECOND);
  await tick();
  assert.equal(lastStatus(h.gladys).connected, true);
  assert.equal(badge(h.gladys, D('battery', 'house')).transport, 'local');
  assert.deepEqual(h.badTimers, []);
  await h.app.stop();
});

test('Retry-After is obeyed, by the button too; never longer than an hour', async () => {
  for (const [asked, waited] of [
    [20 * MINUTE, 20 * MINUTE],
    [1e9, 60 * MINUTE],
  ]) {
    const h = await setup({
      prepare: ({ server }) => (server.on.readSelf = status(429, { retryAfter: asked })),
    });
    h.server.on = {};
    await h.clock.advance(waited - 5 * SECOND);
    await h.gladys.fake.action('test_connection');
    assert.equal(h.server.count('readSelf'), 1);
    await h.clock.advance(6 * SECOND);
    await tick();
    assert.equal(h.server.count('readSelf'), 2);
    await h.app.stop();
  }
});

test('unreadable answers never throw a token away', async () => {
  for (const error of [
    failure('bad_response'),
    failure('timeout'),
    failure('redirect'),
    status(500),
    status(429),
    failure('certificate', { fingerprint: 'AA:BB' }),
    new TypeError('unexpected'),
  ]) {
    const h = await setup({
      config: withToken,
      prepare: ({ server }) => (server.on.readSelf = error),
    });
    assert.equal(lastStatus(h.gladys).connected, false);
    assert.equal(h.store.data?.refused ?? null, null, error.message);
    h.server.on = {};
    await h.clock.advance(6 * MINUTE);
    await tick();
    assert.equal(lastStatus(h.gladys).connected, true, error.message);
    noLeak(h, TOKEN);
    await h.app.stop();
  }
});

test('a boat without identifier: said, no device made', async () => {
  const h = await setup({
    prepare: ({ server }) => (server.build = () => ({ ...boat(server.wall()), uuid: undefined })),
  });
  assert.match(lastStatus(h.gladys).message.en, /no identifier/);
  assert.equal(h.gladys.fake.discoveredDevices?.length ?? 0, 0);
  await h.app.stop();
});

test('a refused token is sent once, not after a restart; a new one at once', async () => {
  const store = memoryStore();
  const refuse = ({ server }) => (server.on.readSelf = status(401));
  let h = await setup({ config: withToken, store, prepare: refuse });
  await h.clock.advance(24 * 60 * MINUTE);
  await h.gladys.connect();
  await h.gladys.fake.configUpdated({ ...withToken, position: '3' });
  await tick();
  assert.equal(h.server.count('readSelf'), 1);
  assert.match(lastStatus(h.gladys).message.en, /refused the access token/);
  noLeak(h, TOKEN);
  await h.app.stop();

  h = await setup({ config: withToken, store, prepare: refuse });
  await h.clock.advance(60 * MINUTE);
  assert.equal(h.server.calls.length, 0, 'the mark in /data survives');
  await h.gladys.fake.action('test_connection');
  assert.equal(h.server.count('readSelf'), 1, 'the button tries it once more');
  h.server.on = {};
  await h.gladys.fake.configUpdated({ ...CONFIG, token: OTHER_TOKEN });
  await tick();
  assert.equal(lastStatus(h.gladys).connected, true);
  assert.equal(h.server.calls.at(-1).token, OTHER_TOKEN);
  noLeak(h, TOKEN, OTHER_TOKEN);
  await h.app.stop();
});

test('no token and the server wants one: asked again slowly', async () => {
  const h = await setup({ prepare: ({ server }) => (server.on.readSelf = status(401)) });
  assert.match(lastStatus(h.gladys).message.en, /asks for an access/);
  assert.equal(h.store.data?.refused ?? null, null);
  await h.clock.advance(20 * MINUTE + SECOND);
  assert.equal(h.server.count('readSelf'), 5);
  await h.app.stop();
});

test('/data hung or unreadable: the token waits, the button and stop() do not', async () => {
  const hung = memoryStore();
  hung.load = () => new Promise(() => {});
  let h = await setup({ config: withToken, store: hung });
  assert.match(lastStatus(h.gladys).message.en, /\/data/);
  assert.equal(h.server.calls.length, 0);
  await h.gladys.fake.action('test_connection');
  assert.equal(lastStatus(h.gladys).connected, true);
  const stopping = h.app.stop();
  await h.clock.advance(2 * SECOND);
  await stopping;
  assert.equal(h.clock.pending, 0);

  const broken = memoryStore({ clientId: null, refused: refusalOf(ADDRESS, TOKEN) });
  const load = broken.load.bind(broken);
  let failures = 2;
  broken.load = async () => {
    if (failures-- > 0) throw new Error('state file unreadable (EIO)');
    return load();
  };
  h = await setup({ config: withToken, store: broken });
  await h.clock.advance(MINUTE);
  await tick();
  assert.equal(h.server.calls.length, 0, 'a mark read late still counts');
  assert.match(lastStatus(h.gladys).message.en, /refused/);
  await h.app.stop();

  const open = memoryStore();
  open.load = () => new Promise(() => {});
  h = await setup({ store: open });
  assert.equal(lastStatus(h.gladys).connected, true, 'without a token, /data is not needed');
  await Promise.all([h.app.stop(), h.clock.advance(2 * SECOND)]);
});

test('getConfig() failing: tried again without end, a server being read goes on', async () => {
  let fail = true;
  let connecting = true;
  let asked = 0;
  const h = await setup({
    prepare: ({ gladys }) => {
      const getConfig = gladys.getConfig.bind(gladys);
      gladys.getConfig = async () => {
        asked += 1;
        // The first call of each connection is the one of the fake Gladys itself.
        if (fail && !connecting) throw new Error('Gladys not ready');
        connecting = false;
        return getConfig();
      };
    },
  });
  assert.match(lastStatus(h.gladys).message.en, /could not be read from Gladys/);
  await h.clock.advance(60 * MINUTE);
  assert.equal(h.server.calls.length, 0);
  assert.ok(asked >= 12 && asked <= 20, `${asked} calls in an hour`);
  fail = false;
  await h.clock.advance(5 * MINUTE + SECOND);
  await tick();
  assert.equal(lastStatus(h.gladys).connected, true);
  fail = true;
  connecting = true;
  await h.gladys.connect();
  await tick();
  assert.equal(lastStatus(h.gladys).connected, true);
  const reads = h.server.count('readSelf');
  await h.clock.advance(3 * MINUTE);
  assert.ok(h.server.count('readSelf') >= reads + 2);
  await h.app.stop();
});

test('a configuration error stops everything, says what to fix', async () => {
  const h = await setup();
  await create(h.gladys);
  await h.gladys.fake.configUpdated({ address: 'a b' });
  assert.match(lastStatus(h.gladys).message.en, /address is not valid/);
  assert.deepEqual(h.gladys.fake.discoveredDevices, []);
  assert.equal(badge(h.gladys, D('battery', 'house')).transport, 'unreachable');
  const { length } = h.server.calls;
  await h.clock.advance(60 * MINUTE);
  assert.equal(h.server.calls.length, length);
  assert.match(
    (await h.gladys.fake.action('test_connection')).data.message.en,
    /address is not valid/,
  );
  await h.app.stop();
});

test('an answer that comes back after another address is chosen is dropped', async () => {
  const gate = deferred();
  const h = await setup({ prepare: ({ server }) => (server.on.readSelf = () => gate.promise) });
  h.server.on = {};
  h.server.build = () => ({
    ...boat(h.server.wall()),
    uuid: 'urn:mrn:signalk:uuid:00000000-0000-4000-8000-000000000009',
  });
  await h.gladys.fake.configUpdated({ ...CONFIG, address: 'other.boat' });
  gate.resolve({ tree: boat(h.server.wall()), serverNow: h.server.wall() });
  await tick();
  assert.ok(h.server.clients[0].signal.aborted);
  const ids = h.gladys.fake.discoveredDevices.map((d) => d.external_id);
  assert.ok(
    ids.length > 0 && ids.every((id) => !id.includes(KEY)),
    'the devices of the other boat',
  );
  await h.app.stop();
});

test('options: the position and the switches appear and disappear', async () => {
  const h = await setup({ config: { ...CONFIG, position: '2', switches: true } });
  await create(h.gladys);
  assert.deepEqual(stateOf(h.gladys, 'position', 'main', 'latitude'), [47.12]);
  assert.deepEqual(stateOf(h.gladys, 'switch', 'bank.10.1', 'state'), ['off']);
  noLeak(h);
  await h.gladys.fake.configUpdated(CONFIG);
  const ids = h.gladys.fake.discoveredDevices.map((d) => d.external_id);
  assert.ok(!ids.some((id) => /:(position|switch):/.test(id)));
  const { length } = h.gladys.fake.states;
  h.server.values[SWITCH_PATH] = 1;
  await h.clock.advance(3 * MINUTE);
  assert.equal(
    h.gladys.fake.states
      .slice(length)
      .filter((s) => /:(position|switch):/.test(s.device_feature_external_id)).length,
    0,
  );
  await h.app.stop();
});

test('a very large boat: devices and states bounded, every value gets its turn', async () => {
  const h = await setup({
    config: { ...CONFIG, read_interval: '30' },
    prepare: ({ server }) => {
      let n = 0;
      server.build = () => {
        const now = server.wall();
        const batteries = {};
        n += 1;
        for (let i = 0; i < 130; i += 1) {
          batteries[`b${i}`] = {
            voltage: leaf(now, 12 + (n % 100) / 100),
            current: leaf(now, n % 50),
            capacity: { stateOfCharge: leaf(now, (n % 100) / 100) },
          };
        }
        return { uuid: UUID, electrical: { batteries } };
      };
    },
  });
  assert.equal(h.gladys.fake.discoveredDevices.length, 100);
  await create(h.gladys);
  await h.clock.advance(MINUTE + SECOND);
  h.gladys.fake.states.length = 0;
  for (let i = 0; i < 5; i += 1) {
    const { length } = h.gladys.fake.states;
    await h.clock.advance(MINUTE);
    await tick();
    assert.ok(h.gladys.fake.states.length - length <= 300, 'below what Gladys takes');
  }
  const seen = new Set(h.gladys.fake.states.map((s) => s.device_feature_external_id));
  assert.equal(seen.size, 300);
  await h.app.stop();
});

test('Gladys refusing a publication: said in the log, offered again', async () => {
  const h = await setup();
  const publish = h.gladys.publishTransports.bind(h.gladys);
  let fail = true;
  h.gladys.publishTransports = async (list) => {
    if (fail) throw new Error('offline');
    return publish(list);
  };
  await create(h.gladys);
  assert.equal(badge(h.gladys, D('battery', 'house')), undefined);
  fail = false;
  await h.clock.advance(MINUTE + SECOND);
  await tick();
  assert.equal(badge(h.gladys, D('battery', 'house')).transport, 'local');
  await h.app.stop();
});
