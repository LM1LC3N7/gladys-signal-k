// Commands on the switches of the boat: one PUT, a reading back, no guess.

import { test } from 'node:test';
import assert from 'node:assert/strict';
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

test('two commands on one switch: the second is refused, not queued', async () => {
  const h = await ready();
  const gate = deferred();
  h.server.on.put = () => gate.promise;
  const [, feature] = h.find(LIGHT);
  const first = h.app.setValue(feature, 'on');
  await assert.rejects(h.app.setValue(feature, 'off'), /already running/);
  h.server.values[SWITCH_PATH] = 1;
  gate.resolve();
  await first;
  assert.equal(h.server.count('put'), 1);
  await h.app.stop();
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
