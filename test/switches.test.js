// Commands on the switches of the boat: one PUT, a reading back, no guess.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SwitchCommands } from '../src/switches.js';
import { settle, testClock } from './kit/clock.mjs';
import { SWITCH_PATH, deferred, failure, status } from './helpers/boat.js';
import { CONFIG, D, MINUTE, SECOND, create, setup, tick } from './helpers/app.js';

const ON = { ...CONFIG, switches: true };
const LIGHT = D('switch', 'bank.10.1');
const states = (h, id = LIGHT) =>
  h.gladys.fake.states
    .filter((s) => s.device_feature_external_id === `${id}:state`)
    .map((s) => s.text);

async function ready(config = ON) {
  const h = await setup({ config });
  await create(h.gladys);
  h.find = (id, key = 'state') => {
    const device = h.gladys.devices.find((d) => d.external_id === id);
    return [device, device.features.find((f) => f.external_id === `${id}:${key}`)];
  };
  /** Settles to { ok } or { error }, the virtual clock moving meanwhile. */
  h.command = async (value, [device, feature] = h.find(LIGHT)) => {
    const start = h.clock.elapsed;
    const result = Promise.resolve(h.app.setValue(feature, value, device)).then(
      () => ({ ok: true, took: h.clock.elapsed - start }),
      (err) => ({ error: err.message, took: h.clock.elapsed - start }),
    );
    for (let i = 0; i < 50; i += 1) await h.clock.advance(100);
    return result;
  };
  return h;
}

test('on: one PUT typed like the leaf, done once read back', async () => {
  const h = await ready();
  assert.equal((await h.command('on')).ok, true);
  assert.deepEqual(
    h.server.calls.filter((c) => c.name === 'put').map((c) => c.args.slice(0, 2)),
    [[SWITCH_PATH, 1]],
  );
  assert.deepEqual(states(h), ['off', 'on']);
  assert.equal((await h.command('on', h.find(D('switch', 'anchor')))).ok, true);
  assert.equal(h.server.calls.filter((c) => c.name === 'put').at(-1).args[1], true);
  await h.app.stop();
  assert.equal(h.clock.pending, 0);
});

test('refused before sending: nothing leaves', async () => {
  const h = await ready();
  for (const value of ['toggle', 1, true, '', null]) {
    assert.match((await h.command(value)).error, /nothing was sent/);
  }
  assert.match(
    (await h.command('on', h.find(D('battery', 'house'), 'voltage'))).error,
    /read only/,
  );
  const light = h.find(LIGHT);
  await h.gladys.fake.configUpdated(CONFIG);
  assert.match((await h.command('on', light)).error, /turned off/);
  await h.gladys.fake.configUpdated(ON);
  h.server.on.readSelf = failure('network');
  await h.clock.advance(MINUTE + SECOND);
  assert.match((await h.command('on')).error, /Not connected/);
  assert.equal(h.server.count('put'), 0);
  await h.app.stop();
});

test('a clear refusal is said as such; the access is kept', async () => {
  const h = await ready();
  for (const [error, text] of [
    [status(400), /refused the command/],
    [status(401), /allow writing/],
    [status(403), /allow writing/],
    [status(405), /refused the command/],
    [failure('network', { maySent: false }), /cannot be reached: nothing was sent/],
  ]) {
    h.server.on.put = error;
    const { error: message } = await h.command('on');
    assert.match(message, text);
  }
  assert.equal(h.server.count('put'), 5, 'one PUT each');
  assert.equal(h.server.count('readPath'), 0);
  await h.clock.advance(MINUTE);
  assert.equal(h.gladys.fake.connectionStatus.connected, true);
  assert.deepEqual(states(h), ['off']);
  await h.app.stop();
});

test('uncertain: within 3.5 s, never sent again, read once more later', async () => {
  for (const error of [
    failure('timeout', { maySent: true }),
    status(429),
    status(504),
    status(418),
  ]) {
    const h = await ready();
    h.server.on.put = error;
    const { error: message, took } = await h.command('on');
    assert.match(message, /without confirmation/);
    assert.ok(took <= 3_600, `${took} ms`);
    assert.deepEqual(states(h), ['off'], 'the state shown is the one read');
    h.server.values[SWITCH_PATH] = 1;
    await h.clock.advance(5 * SECOND);
    await tick();
    assert.deepEqual(states(h), ['off', 'on'], 'done late: seen by the reading after');
    assert.equal(h.server.count('put'), 1);
    await h.app.stop();
    assert.equal(h.clock.pending, 0);
  }
});

test('done although the answer was lost: a success', async () => {
  const h = await ready();
  h.server.on.put = () => {
    h.server.values[SWITCH_PATH] = 1;
    throw failure('network', { maySent: true });
  };
  assert.equal((await h.command('on')).ok, true);
  await h.app.stop();
});

test('two commands on one switch: a second "on" is refused, not queued', async () => {
  const h = await ready();
  const gate = deferred();
  h.server.on.put = () => gate.promise;
  const [, feature] = h.find(LIGHT);
  const first = h.app.setValue(feature, 'on');
  await assert.rejects(h.app.setValue(feature, 'on'), /already running/);
  h.server.values[SWITCH_PATH] = 1;
  gate.resolve({ done: false });
  await first;
  assert.equal(h.server.count('put'), 1);
  await h.app.stop();
});

const puts = (h) => h.server.calls.filter((c) => c.name === 'put').map((c) => c.args[1]);

test('"off" while an "on" waits: sent at once, the "on" says nothing more', async () => {
  for (const phase of ['put', 'readPath']) {
    const h = await ready();
    const gate = deferred();
    h.server.on[phase] = () => gate.promise;
    const [, feature] = h.find(LIGHT);
    const on = h.app.setValue(feature, 'on');
    on.catch(() => {});
    await tick();
    const before = h.clock.elapsed;
    h.server.on = {};
    const off = h.app.setValue(feature, 'off');
    await assert.rejects(on, /Replaced by a later/);
    await off;
    assert.ok(h.clock.elapsed - before < 100, 'no wait');
    assert.deepEqual(puts(h), [1, 0]);
    // The late answer of the "on": it said the switch was on.
    gate.resolve({ tree: { value: 1, timestamp: new Date(h.server.wall()).toISOString() } });
    await tick();
    assert.equal(states(h).at(-1), 'off');
    // Another command is accepted again.
    assert.equal((await h.command('on')).ok, true);
    await h.app.stop();
    assert.equal(h.clock.pending, 0);
  }
});

test('"off" cuts the wait between two readings of an "on"', async () => {
  const h = await ready();
  h.server.on.put = () => ({ done: false });
  const [, feature] = h.find(LIGHT);
  const on = assert.rejects(h.app.setValue(feature, 'on'), /Replaced by a later/);
  await tick();
  await h.app.setValue(feature, 'off');
  await on;
  assert.deepEqual(puts(h), [1, 0]);
  await h.app.stop();
  assert.equal(h.clock.pending, 0);
});

test('an "on" the server carries out after the "off": shown 5 s later', async () => {
  const h = await ready();
  h.server.on.put = failure('timeout', { maySent: true });
  assert.match((await h.command('on')).error, /without confirmation/);
  h.server.on = {};
  const [, feature] = h.find(LIGHT);
  await h.app.setValue(feature, 'off');
  h.server.values[SWITCH_PATH] = 1;
  await h.clock.advance(6 * SECOND);
  await tick();
  assert.equal(states(h).at(-1), 'on');
  assert.deepEqual(puts(h), [1, 0], 'nothing sent again');
  await h.app.stop();
});

test('server lost: "off" is tried and its failure seen, never sent later', async () => {
  const h = await ready();
  h.server.on.readSelf = failure('network');
  h.server.on.discover = failure('network');
  h.server.on.put = failure('network', { maySent: false });
  await h.clock.advance(MINUTE + SECOND);
  assert.match((await h.command('off')).error, /cannot be reached: nothing was sent/);
  assert.match((await h.command('on')).error, /Not connected/);
  assert.deepEqual(puts(h), [0]);
  h.server.on = {};
  await h.clock.advance(10 * MINUTE);
  assert.deepEqual(puts(h), [0], 'not kept for later');
  await h.app.stop();
});

test('last reading failed, server back: "off" goes through and the boat is read soon', async () => {
  const h = await ready();
  h.server.values[SWITCH_PATH] = 1;
  h.server.on.readSelf = status(503);
  // Later and later: 5 minutes between two tries.
  await h.clock.advance(20 * MINUTE);
  h.server.on = {};
  const { error, ok } = await h.command('off');
  assert.equal(ok, true, error);
  await h.clock.advance(11 * SECOND);
  await tick();
  assert.equal(h.gladys.fake.connectionStatus.connected, true);
  await h.app.stop();
});

test('"off" during a pause asked by the server: sent, but no reading before its end', async () => {
  const h = await ready();
  h.server.on.readSelf = status(429, { retryAfter: 20 * MINUTE });
  await h.clock.advance(MINUTE + SECOND);
  h.server.on = {};
  const reads = h.server.count('readSelf');
  assert.equal((await h.command('off')).ok, true);
  await h.clock.advance(15 * MINUTE);
  assert.equal(h.server.count('readSelf'), reads);
  await h.app.stop();
});

test('token refused: "off" is still tried, "on" is not', async () => {
  const h = await ready({ ...ON, token: 'test-token-one' });
  h.server.on.readSelf = status(401);
  h.server.on.put = status(401);
  await h.clock.advance(MINUTE + SECOND);
  assert.match((await h.command('on')).error, /Not connected/);
  assert.match((await h.command('off')).error, /allow writing/);
  assert.deepEqual(puts(h), [0]);
  await h.app.stop();
});

test('just restarted, first reading failed: "off" reads the boat, then goes', async () => {
  const first = await ready();
  const { devices } = first.gladys;
  await first.app.stop();
  const start = async (answer) => {
    const h = await setup({
      config: ON,
      devices: structuredClone(devices),
      prepare: ({ server }) => (server.on.readSelf = answer),
    });
    const feature = { external_id: `${LIGHT}:state` };
    return { h, run: (value) => h.app.setValue(feature, value) };
  };
  let { h, run } = await start(status(503));
  await assert.rejects(run('on'), /Not connected/);
  await assert.rejects(run('off'), /Not connected/);
  assert.equal(h.server.count('put'), 0);
  h.server.on = {};
  await run('off');
  assert.deepEqual(puts(h), [0]);
  await h.app.stop();

  ({ h, run } = await start(() => new Promise(() => {})));
  const waiting = assert.rejects(run('off'), /Not connected/);
  await h.clock.advance(2 * SECOND);
  await waiting;
  await h.app.stop();
  assert.equal(h.clock.pending, 0);
});

test('completed on a switch already there, its date old: a success; pending: not', async () => {
  for (const [done, expected] of [
    [true, true],
    [false, undefined],
  ]) {
    const h = await ready();
    h.server.on.put = () => ({ done });
    h.server.on.readPath = () => ({
      tree: { value: 1, timestamp: new Date(h.server.wall() - 120 * MINUTE).toISOString() },
      serverNow: h.server.wall(),
    });
    assert.equal((await h.command('on')).ok, expected);
    assert.equal((await h.command('off')).ok, undefined, 'the other state is never a success');
    await h.app.stop();
  }
});

test('a reading of the boat older than a command does not undo it', async () => {
  const h = await ready();
  const gate = deferred();
  const old = { tree: h.server.tree(), serverNow: h.server.wall() };
  h.server.on.readSelf = () => gate.promise;
  await h.clock.advance(MINUTE + SECOND);
  assert.equal((await h.command('on')).ok, true);
  gate.resolve(old);
  await tick();
  assert.deepEqual(states(h), ['off', 'on']);
  await h.app.stop();
});

test('stop() or another server during a command: it ends, nothing goes on', async () => {
  const h = await ready();
  h.server.on.put = () => new Promise(() => {});
  const [, feature] = h.find(LIGHT);
  const running = assert.rejects(h.app.setValue(feature, 'on'), /without confirmation/);
  await tick();
  await h.app.stop();
  await running;
  assert.equal(h.clock.pending, 0);
});

test('a reading that ends after its command was replaced is not passed on', async () => {
  const clock = testClock();
  const gate = deferred();
  const seen = [];
  const commands = new SwitchCommands({
    monotonic: clock.monotonic,
    timers: clock.timers,
    logger: { warn() {} },
    onRead: (path, tree) => seen.push(tree.value),
  });
  const read = (value) => ({
    tree: { value, timestamp: new Date(clock.now()).toISOString() },
    serverNow: clock.now(),
  });
  // This client ignores the abort.
  const client = { put: async () => ({ done: true }), readPath: () => gate.promise };
  const item = { path: 'a.state', boolean: true };
  const on = assert.rejects(commands.run(client, item, 'on'), /Replaced/);
  await settle();
  const off = commands.run({ ...client, readPath: async () => read(false) }, item, 'off');
  await off;
  gate.resolve(read(true));
  await on;
  assert.deepEqual(seen, [false]);
  commands.reset();
  assert.equal(clock.pending, 0);
});
