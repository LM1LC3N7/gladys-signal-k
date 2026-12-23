// Guards that no other test exercises (found with scripts/mutants.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AccessRequest } from '../src/access.js';
import { SignalKClient } from '../src/client.js';
import { vesselKey } from '../src/devices.js';
import { fileStore } from '../src/store.js';
import { httpServer } from './kit/http.mjs';
import { testClock } from './kit/clock.mjs';
import { UUID, boat, deferred, leaf, status } from './helpers/boat.js';
import {
  CONFIG,
  D,
  KEY,
  MINUTE,
  SECOND,
  TOKEN,
  badge,
  create,
  memoryLogger,
  setup,
  tick,
} from './helpers/app.js';

const OTHER_BOAT = UUID.replace(/1$/, '2');
const shown = (h) => JSON.stringify(h.gladys.fake.discoveredDevices);

test('a large boat (more than 64 KB) is read', async (t) => {
  const notes = 'x'.repeat(200 * 1024);
  const server = await httpServer({
    routes: { 'GET /signalk/v1/api/vessels/self': { uuid: 'u', notes } },
  });
  t.after(() => server.close());
  const client = new SignalKClient({
    address: { scheme: 'http', host: '127.0.0.1', port: server.port },
  });
  assert.equal((await client.readSelf()).tree.notes.length, notes.length);
});

test('access: an approval that comes after a cancel is not used', async () => {
  const gate = deferred();
  const clock = testClock();
  const seen = [];
  const access = new AccessRequest({
    timers: clock.timers,
    monotonic: clock.monotonic,
    logger: memoryLogger(),
    onApproved: () => seen.push('approved'),
    onEnd: () => seen.push('end'),
  });
  await access.start(
    { requestAccess: async () => ({ href: '/x' }), pollAccess: () => gate.promise },
    { clientId: 'c', permissions: 'readonly' },
  );
  await clock.advance(11 * SECOND);
  access.cancel();
  gate.resolve({ state: 'approved', token: TOKEN });
  await tick();
  assert.deepEqual(seen, []);
  assert.equal(clock.pending, 0);
});

test('access: asked by a client that does not hold the token', async () => {
  const h = await setup({
    config: { ...CONFIG, token: TOKEN },
    prepare: ({ server }) => (server.on.readSelf = status(401)),
  });
  await h.gladys.fake.action('request_access');
  assert.equal(h.server.calls.find((c) => c.name === 'requestAccess').token, null);
  await h.app.stop();
});

test('two readings asked together are one', async () => {
  const h = await setup();
  const before = h.server.count('readSelf');
  await Promise.all([h.app.read(), h.app.read()]);
  assert.equal(h.server.count('readSelf'), before + 1);
  await h.app.stop();
});

test('the test button reads the server at most every 10 s', async () => {
  const h = await setup();
  await h.gladys.fake.action('test_connection');
  await h.gladys.fake.action('test_connection');
  assert.equal(h.server.count('readSelf'), 1);
  await h.clock.advance(11 * SECOND);
  await h.gladys.fake.action('test_connection');
  assert.equal(h.server.count('readSelf'), 2);
  await h.app.stop();
});

test('never more than 240 states in a minute', async () => {
  const h = await setup({
    prepare: ({ server }) => {
      server.build = () => {
        const now = server.wall();
        const batteries = {};
        for (let i = 0; i < 100; i += 1) {
          batteries[i] = {
            voltage: leaf(now, 12),
            current: leaf(now, 1),
            temperature: leaf(now, 290),
          };
        }
        return { uuid: UUID, electrical: { batteries } };
      };
    },
  });
  await create(h.gladys);
  assert.equal(h.gladys.fake.states.length, 240);
  await h.clock.advance(5 * MINUTE);
  await tick();
  const sent = new Set(h.gladys.fake.states.map((s) => s.device_feature_external_id));
  assert.equal(sent.size, 300, 'the others come next');
  await h.app.stop();
});

test('another boat at the same address: its devices only', async () => {
  const h = await setup();
  assert.ok(shown(h).includes(KEY));
  h.server.build = () => ({ ...boat(h.server.wall()), uuid: OTHER_BOAT });
  await h.clock.advance(MINUTE + SECOND);
  await tick();
  assert.ok(shown(h).includes(vesselKey(OTHER_BOAT)));
  assert.ok(!shown(h).includes(KEY));
  await h.app.stop();
});

test('a late answer of the previous server is dropped', async () => {
  const gate = deferred();
  const h = await setup({
    prepare: ({ app }) => {
      const normal = app.createClient;
      // This one ignores the abort.
      app.createClient = (options) =>
        options.address.host === '192.168.1.50'
          ? { discover: async () => ({ version: '1' }), readSelf: () => gate.promise }
          : normal(options);
    },
  });
  h.server.build = () => ({ ...boat(h.server.wall()), uuid: OTHER_BOAT });
  await h.gladys.fake.configUpdated({ ...CONFIG, address: '192.168.1.51' });
  await tick();
  gate.resolve({ tree: boat(h.server.wall()), serverNow: h.server.wall() });
  await tick();
  assert.ok(shown(h).includes(vesselKey(OTHER_BOAT)));
  assert.ok(!shown(h).includes(KEY));
  assert.deepEqual(
    h.app.memory.boats.map((b) => b.key),
    [vesselKey(OTHER_BOAT)],
    'not kept as a boat of the new address',
  );
  await h.app.stop();
});

test('a late answer of a boat already met does not move it to the new address', async () => {
  const gate = deferred();
  let reads = 0;
  const h = await setup({
    prepare: ({ app, server }) => {
      const normal = app.createClient;
      const answer = () => ({ tree: boat(server.wall()), serverNow: server.wall() });
      // This one ignores the abort; its second reading is late.
      app.createClient = (options) =>
        options.address.host === '192.168.1.50'
          ? {
              discover: async () => ({ version: '1' }),
              readSelf: async () => ((reads += 1) === 1 ? answer() : gate.promise),
            }
          : normal(options);
    },
  });
  const [before] = h.app.memory.boats;
  assert.equal(before.key, KEY);
  await h.clock.advance(MINUTE + SECOND);
  assert.equal(reads, 2);
  h.server.build = () => ({ ...boat(h.server.wall()), uuid: OTHER_BOAT });
  await h.gladys.fake.configUpdated({ ...CONFIG, address: '192.168.1.51' });
  await tick();
  gate.resolve({ tree: boat(h.server.wall()), serverNow: h.server.wall() });
  await tick();
  const [last, former] = h.app.memory.boats;
  assert.equal(last.key, vesselKey(OTHER_BOAT));
  assert.deepEqual(former, before);
  await h.app.stop();
});

test('stop() does not wait for a status Gladys never answers', async () => {
  const h = await setup({
    prepare: ({ gladys }) => (gladys.setConnectionStatus = () => new Promise(() => {})),
  });
  let stopped = false;
  h.app.stop().then(() => (stopped = true));
  await h.clock.advance(2 * SECOND);
  await tick();
  assert.equal(stopped, true);
});

test('the state file: a special or a large one is not opened', async () => {
  const opened = [];
  const store = (info) =>
    fileStore('/x', {
      lstat: async () => info,
      readFile: async () => {
        opened.push(info);
        return '{}';
      },
    });
  await assert.rejects(store({ isFile: () => false, size: 0 }).load(), /not a regular file/);
  assert.deepEqual(await store({ isFile: () => true, size: 64 * 1024 + 1 }).load(), {
    corrupt: true,
  });
  assert.deepEqual(opened, []);
});

test('the position: no history by default', async () => {
  const h = await setup({ config: { ...CONFIG, position: '2' } });
  const device = h.gladys.fake.discoveredDevices.find((d) => d.external_id.includes(':position:'));
  assert.deepEqual(
    device.features.map((f) => f.keep_history),
    [false, false],
  );
  await h.app.stop();
});

test('the test button obeys the 10 s with a refused token too', async () => {
  const h = await setup({
    config: { ...CONFIG, token: TOKEN },
    prepare: ({ server }) => (server.on.readSelf = status(401)),
  });
  const clicks = async () => {
    for (let i = 0; i < 5; i += 1) await h.gladys.fake.action('test_connection');
  };
  await clicks();
  assert.equal(h.server.count('readSelf'), 1);
  await h.clock.advance(11 * SECOND);
  await clicks();
  assert.equal(h.server.count('readSelf'), 2);
  await h.app.stop();
});

test('read every 15 min: between two readings, badges and status stay, no old value', async () => {
  const h = await setup({ config: { ...CONFIG, read_interval: '900' } });
  const battery = D('battery', 'house');
  await create(h.gladys, battery);
  await h.clock.advance(11 * MINUTE);
  const { length } = h.gladys.fake.states;
  await h.gladys.fake.configUpdated({ ...CONFIG, read_interval: '900', position: '2' });
  await create(h.gladys, D('navigation', 'main'));
  await tick();
  assert.equal(h.server.count('readSelf'), 1);
  assert.equal(h.gladys.fake.connectionStatus.connected, true);
  assert.equal(badge(h.gladys, battery).transport, 'local');
  assert.equal(badge(h.gladys, D('navigation', 'main')).transport, 'local');
  assert.equal(h.gladys.fake.states.length, length, 'values 11 min old');
  await h.app.stop();
});

test('a value that changes goes before those only repeated', async () => {
  let volts = 12;
  const h = await setup({
    prepare: ({ server }) => {
      server.build = () => {
        const now = server.wall();
        const batteries = {};
        for (let i = 100; i < 200; i += 1) {
          batteries[i] = {
            voltage: leaf(now, i === 199 ? volts : 12),
            current: leaf(now, 1),
            temperature: leaf(now, 290),
          };
        }
        return { uuid: UUID, electrical: { batteries } };
      };
    },
  });
  await create(h.gladys);
  await h.clock.advance(5 * MINUTE);
  const id = `${D('battery', '199')}:voltage`;
  for (let i = 0; i < 130; i += 1) {
    volts = 12 + (i % 2) / 2;
    await h.clock.advance(MINUTE);
    await tick();
    const last = h.gladys.fake.states.filter((s) => s.device_feature_external_id === id).at(-1);
    assert.equal(last.state, volts, `minute ${i}`);
  }
  const steady = `${D('battery', '150')}:voltage`;
  const { length } = h.gladys.fake.states.filter((s) => s.device_feature_external_id === steady);
  assert.equal(length, 3, 'an equal value once an hour');
  await h.app.stop();
});

test('a publication Gladys refused is offered again at the next reading', async () => {
  const h = await setup();
  const publish = h.gladys.publishChangedStates.bind(h.gladys);
  h.gladys.publishChangedStates = async () => {
    throw new Error('offline');
  };
  await create(h.gladys);
  h.gladys.publishChangedStates = publish;
  assert.equal(h.gladys.fake.states.length, 0);
  await h.clock.advance(MINUTE + SECOND);
  await tick();
  assert.ok(h.gladys.fake.states.length > 10);
  await h.app.stop();
});

test('Gladys slower than the interval: the readings go on after it', async () => {
  const h = await setup();
  await create(h.gladys);
  const publish = h.gladys.publishTransports.bind(h.gladys);
  const gate = deferred();
  h.gladys.publishTransports = () => gate.promise;
  h.server.build = () => ({ uuid: UUID });
  await h.clock.advance(5 * MINUTE);
  assert.equal(h.server.count('readSelf'), 2, 'one at a time');
  h.gladys.publishTransports = publish;
  gate.resolve();
  await tick();
  await h.clock.advance(3 * MINUTE);
  assert.ok(h.server.count('readSelf') >= 5);
  await h.app.stop();
});
