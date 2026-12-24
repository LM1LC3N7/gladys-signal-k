// The same boat keeps its devices when the server changes its identifiers; two
// boats are never merged on a guess.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vesselKey } from '../src/devices.js';
import { learn, newKey, normalizeBoats } from '../src/identity.js';
import { SWITCH_PATH, UUID, boat, failure, status } from './helpers/boat.js';
import {
  CONFIG,
  D,
  KEY,
  MINUTE,
  OTHER_TOKEN,
  SECOND,
  TOKEN,
  create,
  memoryStore,
  setup,
  tick,
} from './helpers/app.js';

const MMSI = '230000000';
const OTHER_UUID = UUID.replace(/1$/, '2');
const MMSI_KEY = vesselKey(MMSI);
const withToken = { ...CONFIG, token: TOKEN };
const BATTERY = D('battery', 'house');

/** The boat with these identifiers only. */
const named =
  (server, { uuid, mmsi }) =>
  () => ({ ...boat(server.wall()), uuid, mmsi });
/** The next reading finds these identifiers. */
async function next(h, ids) {
  h.server.build = named(h.server, ids);
  await h.clock.advance(MINUTE + SECOND);
  await tick();
}
const keys = (h) => [
  ...new Set(h.gladys.fake.discoveredDevices.map((d) => d.external_id.split(':')[3].slice(0, 12))),
];
const message = (h) => h.gladys.fake.connectionStatus.message.en;
const same = async (h) => (await h.gladys.fake.action('same_boat')).data.message.en;

/** A boat known by its uuid, one device created. */
async function known(options = {}) {
  const h = await setup(options);
  await create(h.gladys, BATTERY);
  return h;
}
const again = (h, options = {}) =>
  setup({ store: h.store, devices: structuredClone(h.gladys.devices), ...options });

test('an MMSI added, then the uuid removed: the same devices, after a restart too', async () => {
  let h = await known();
  await next(h, { uuid: UUID, mmsi: MMSI });
  assert.deepEqual(keys(h), [KEY]);
  await next(h, { mmsi: MMSI });
  assert.deepEqual(keys(h), [KEY]);
  assert.match(message(h), /^Connected\b(?!, but)/);
  const data = JSON.stringify(h.store.data);
  for (const secret of [UUID, MMSI]) assert.ok(!data.includes(secret));
  await h.app.stop();
  h = await again(h, { prepare: ({ server }) => (server.build = named(server, { mmsi: MMSI })) });
  assert.deepEqual(keys(h), [KEY]);
  // The same boat at another address.
  await h.gladys.fake.configUpdated({ ...CONFIG, address: 'other.boat' });
  await tick();
  assert.deepEqual(keys(h), [KEY]);
  await h.app.stop();
});

test('the uuid replaced by an MMSI: the token read again is the proof', async () => {
  const h = await known({ config: withToken });
  await next(h, { mmsi: MMSI });
  assert.deepEqual(keys(h), [KEY]);
  assert.equal(h.server.count('refusesAnonymous'), 1);
  await next(h, { mmsi: MMSI });
  assert.equal(h.server.count('refusesAnonymous'), 1, 'asked once');
  assert.ok(!JSON.stringify(h.store.data).includes(TOKEN));
  await h.app.stop();
});

test('no proof: never merged alone; the button keeps the devices', async () => {
  for (const [first, second, locked] of [
    [CONFIG, CONFIG, true],
    [withToken, withToken, false],
    [withToken, { ...CONFIG, token: OTHER_TOKEN }, true],
  ]) {
    const h = await known({ config: first });
    h.server.locked = locked;
    h.server.build = named(h.server, { mmsi: MMSI });
    await h.gladys.fake.configUpdated(second);
    await next(h, { mmsi: MMSI });
    assert.deepEqual(keys(h), [MMSI_KEY]);
    assert.match(message(h), /Same boat as before/);
    const { length } = h.gladys.fake.states;
    const reads = h.server.count('readSelf');
    assert.match(await same(h), /are kept/);
    assert.deepEqual(keys(h), [KEY]);
    assert.match(message(h), /^Connected\b(?!, but)/);
    assert.equal(h.server.count('readSelf'), reads, 'no reading for that');
    assert.match(await same(h), /Nothing to confirm/);
    await next(h, { mmsi: MMSI });
    assert.deepEqual(keys(h), [KEY]);
    await next(h, { uuid: UUID });
    assert.deepEqual(keys(h), [KEY]);
    h.server.values['electrical.batteries.house.voltage'] = 13;
    await next(h, { mmsi: MMSI });
    assert.ok(h.gladys.fake.states.length > length, 'its values go to the same devices');
    await h.app.stop();
  }
});

const LIGHT = D('switch', 'bank.10.1');
/** A command -> null (done) or the text of its refusal. */
const command = (h, value, id = LIGHT) =>
  h.app.setValue({ external_id: `${id}:state` }, value).then(
    () => null,
    (err) => err.message,
  );
const puts = (h) => h.server.calls.filter((c) => c.name === 'put').map((c) => c.args[1]);
const SWITCHES = { ...withToken, switches: true };

test('the same boat or not: "off" is refused with the button to click, then goes', async () => {
  const h = await setup({ config: SWITCHES });
  await create(h.gladys, LIGHT);
  h.server.locked = false;
  h.server.values[SWITCH_PATH] = 1;
  await next(h, { mmsi: MMSI });
  assert.match(message(h), /Same boat as before/);
  for (const value of ['off', 'on']) {
    const text = await command(h, value);
    assert.match(text, /does not know whether it is the same boat, and nothing was sent/);
    assert.match(text, /click “Same boat as before”/);
  }
  // Another cause keeps its own text.
  assert.match(
    await command(h, 'off', `ext:signal-k:switch:${MMSI_KEY}-gone`),
    /does not give this switch now/,
  );
  assert.deepEqual(puts(h), []);
  await same(h);
  assert.deepEqual(puts(h), [], 'the refused "off" is not sent later');
  assert.equal(await command(h, 'off'), null);
  assert.deepEqual(puts(h), [0]);
  assert.match(await command(h, 'off', D('switch', 'gone')), /does not give this switch now/);
  await h.app.stop();
});

/** Restarted: the boat known by its uuid now gives its MMSI only. */
async function restarted(prepare) {
  const h = await setup({ config: SWITCHES });
  await create(h.gladys, LIGHT);
  await h.app.stop();
  return again(h, {
    config: SWITCHES,
    prepare: ({ server }) => {
      server.build = named(server, { mmsi: MMSI });
      prepare(server, h.store);
    },
  });
}

test('restarted, the proof fails in passing: asked again at once, "off" goes', async () => {
  for (const error of [failure('timeout'), failure('network'), status(503)]) {
    const h = await restarted((server) => (server.on.readSelf = failure('network')));
    let failures = 1;
    h.server.on = {
      refusesAnonymous: () => {
        if (failures-- > 0) throw error;
      },
    };
    assert.equal(await command(h, 'off'), null);
    assert.deepEqual(puts(h), [0]);
    const tries = h.server.calls.filter((c) => c.name === 'refusesAnonymous').map((c) => c.args[0]);
    assert.equal(tries.length, 2);
    assert.ok(tries[0] <= 1000, 'the first try leaves time for the second one');
    assert.deepEqual(keys(h), [KEY]);
    await h.app.stop();
  }
});

test('restarted, the proof still fails: "off" refused, the doubt said, not kept', async () => {
  for (const [error, tries] of [
    [failure('timeout'), 2],
    [status(503, { retryAfter: 5 * SECOND }), 1],
    [status(429), 1],
  ]) {
    const h = await restarted((server) => (server.on.readSelf = failure('network')));
    h.server.on = { refusesAnonymous: error };
    assert.match(
      await command(h, 'off'),
      /could not check with the server that it is still the same boat: nothing was sent/,
    );
    assert.equal(h.server.count('refusesAnonymous'), tries);
    h.server.on = { readSelf: failure('network') };
    assert.match(await command(h, 'off'), /Not connected/, 'not the doubt of a past reading');
    h.server.on = {};
    await h.clock.advance(20 * MINUTE);
    assert.deepEqual(keys(h), [KEY]);
    assert.deepEqual(puts(h), []);
    await h.app.stop();
    assert.equal(h.clock.pending, 0);
  }
});

test('restarted, /data unreadable: tried again for "off", else the storage is named', async () => {
  let loads = 0;
  let failures;
  const start = (n) => {
    failures = n;
    return restarted((server, store) => {
      const load = store.load.bind(store);
      store.load = async () => {
        loads += 1;
        if (failures-- > 0) throw new Error('state file unreadable (EIO)');
        return load();
      };
    });
  };
  let h = await start(1);
  assert.equal(await command(h, 'off'), null);
  assert.deepEqual(puts(h), [0]);
  assert.deepEqual(keys(h), [KEY]);
  await h.app.stop();

  h = await start(Infinity);
  loads = 0;
  assert.match(await command(h, 'off'), /\(\/data\) cannot be read.*nothing was sent/);
  assert.equal(loads, 1);
  await h.clock.advance(35 * SECOND);
  assert.ok(loads <= 5, `${loads}: one timer only`);
  failures = 0;
  await h.clock.advance(20 * MINUTE);
  assert.deepEqual(keys(h), [KEY]);
  assert.deepEqual(puts(h), []);
  await h.app.stop();
  assert.equal(h.clock.pending, 0);
});

test('nothing to keep: no question', async () => {
  const h = await setup();
  assert.match(await same(h), /Nothing to confirm/);
  await next(h, { mmsi: MMSI });
  assert.match(message(h), /^Connected\b(?!, but)/);
  assert.match(await same(h), /Nothing to confirm/);
  await h.app.stop();
});

test('another boat: its devices added answer the question; each keeps its own', async () => {
  const h = await known();
  await next(h, { mmsi: MMSI });
  await create(h.gladys, `ext:signal-k:battery:${MMSI_KEY}-house`);
  await next(h, { mmsi: MMSI });
  assert.match(message(h), /^Connected\b(?!, but)/);
  assert.match(await same(h), /Nothing to confirm/);
  await next(h, { uuid: UUID });
  assert.deepEqual(keys(h), [KEY]);
  await next(h, { mmsi: MMSI });
  assert.deepEqual(keys(h), [MMSI_KEY]);
  await h.app.stop();
});

test('another uuid: another boat, whatever else they share', async () => {
  const h = await known({ config: withToken });
  await next(h, { uuid: UUID, mmsi: MMSI });
  for (const ids of [{ uuid: OTHER_UUID, mmsi: MMSI }, { uuid: OTHER_UUID }]) {
    await next(h, ids);
    assert.deepEqual(keys(h), [vesselKey(OTHER_UUID)]);
    assert.match(message(h), /^Connected\b(?!, but)/);
  }
  await next(h, { mmsi: '230000001', uuid: UUID });
  assert.deepEqual(keys(h), [KEY], 'the uuid decides, its MMSI was corrected');
  assert.equal(h.server.count('refusesAnonymous'), 0);
  await h.app.stop();
});

test('first met by its MMSI: its key is not taken by another uuid', async () => {
  const h = await setup({
    prepare: ({ server }) => (server.build = named(server, { mmsi: MMSI })),
  });
  await create(h.gladys, `ext:signal-k:battery:${MMSI_KEY}-house`);
  await next(h, { uuid: UUID, mmsi: MMSI });
  assert.deepEqual(keys(h), [MMSI_KEY]);
  await next(h, { uuid: OTHER_UUID, mmsi: MMSI });
  assert.deepEqual(keys(h), [vesselKey(OTHER_UUID)]);
  await h.app.stop();
});

test('an MMSI corrected: asked, even with the same token', async () => {
  const h = await setup({
    config: withToken,
    prepare: ({ server }) => (server.build = named(server, { mmsi: '230000001' })),
  });
  const first = vesselKey('230000001');
  await create(h.gladys, `ext:signal-k:battery:${first}-house`);
  await next(h, { mmsi: MMSI });
  assert.deepEqual(keys(h), [MMSI_KEY]);
  assert.match(message(h), /Same boat as before/);
  assert.match(await same(h), /are kept/);
  await next(h, { mmsi: MMSI });
  assert.deepEqual(keys(h), [first]);
  await h.app.stop();
});

test('/data lost: the devices in Gladys still tell the boat', async () => {
  let h = await setup({
    prepare: ({ server }) => (server.build = named(server, { mmsi: MMSI })),
  });
  await create(h.gladys, `ext:signal-k:battery:${MMSI_KEY}-house`);
  await h.app.stop();
  h = await again(h, {
    store: memoryStore(),
    prepare: ({ server }) => (server.build = named(server, { uuid: UUID, mmsi: MMSI })),
  });
  assert.deepEqual(keys(h), [MMSI_KEY]);
  await h.app.stop();
});

test('/data unreadable: no second identity, the boat is told once it is read', async () => {
  let h = await known();
  await next(h, { uuid: UUID, mmsi: MMSI });
  await h.app.stop();
  const { store } = h;
  const load = store.load.bind(store);
  let failures = 2;
  store.load = async () => {
    if (failures-- > 0) throw new Error('state file unreadable (EIO)');
    return load();
  };
  h = await again(h, {
    config: { ...CONFIG, read_interval: '900' },
    prepare: ({ server }) => (server.build = named(server, { mmsi: MMSI })),
  });
  assert.match(message(h), /storage of the integration/);
  assert.equal(h.gladys.fake.discoveredDevices?.length ?? 0, 0);
  await h.clock.advance(21 * SECOND);
  await tick();
  assert.deepEqual(keys(h), [KEY], 'at once, not at the next reading');
  await h.app.stop();
});

test('/data: ten boats at most, the last met first; unexpected content dropped', () => {
  const where = { address: 'http://a:1', token: TOKEN };
  let boats = [];
  for (let i = 0; i < 12; i += 1) {
    const ids = { uuid: `u${i}`, mmsi: null };
    boats = learn(boats, newKey(ids), ids, where);
  }
  assert.equal(boats.length, 10);
  assert.equal(boats[0].key, vesselKey('u11'));
  assert.deepEqual(normalizeBoats(JSON.parse(JSON.stringify(boats))), boats);
  assert.deepEqual(normalizeBoats([...boats, ...boats]).length, 10);
  for (const raw of [undefined, 'x', {}]) assert.deepEqual(normalizeBoats(raw), []);
  for (const wrong of [
    { key: 'x' },
    { address: 1 },
    { address: 'x'.repeat(301) },
    { salt: '' },
    { uuid: 'clear' },
    { mmsi: 230000000 },
    { token: 65536 },
    { token: 'x' },
    { maybe: 'x' },
  ]) {
    assert.deepEqual(normalizeBoats([null, { ...boats[0], ...wrong }]), [], JSON.stringify(wrong));
  }
});
