// The access request: one per click, approved on the server, the token stored
// in the configuration of Gladys and nowhere else.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deferred, failure, status } from './helpers/boat.js';
import {
  CONFIG,
  MINUTE,
  SECOND,
  TOKEN,
  lastStatus,
  memoryStore,
  setup,
  tick,
} from './helpers/app.js';

const click = async (h) => (await h.gladys.fake.action('request_access')).data.message;
/** A server that wants a token: TOKEN is the good one. */
const locked = (options = {}) =>
  setup({
    ...options,
    prepare: (h) => {
      h.server.on.readSelf = () =>
        h.server.calls.at(-1).token === TOKEN ? undefined : status(401);
      options.prepare?.(h);
    },
  });

test('approved: the token is used at once and stored in Gladys only', async () => {
  const h = await locked();
  assert.match((await click(h)).en, /Request sent/);
  const [request] = h.server.calls.find((c) => c.name === 'requestAccess').args;
  assert.equal(request.permissions, 'readonly');
  assert.equal(request.description, 'Gladys Assistant');
  assert.equal(request.clientId, h.store.data.clientId, 'the same client after a restart');
  await h.clock.advance(MINUTE + SECOND);
  assert.equal(h.server.count('pollAccess'), 6);
  h.server.on.pollAccess = { state: 'approved', token: TOKEN };
  await h.clock.advance(11 * SECOND);
  await tick();
  assert.equal(h.gladys.fake.config.token, TOKEN);
  assert.equal(lastStatus(h.gladys).connected, true);
  assert.ok(!JSON.stringify([h.logger.lines, h.store.data, lastStatus(h.gladys)]).includes(TOKEN));
  const polls = h.server.count('pollAccess');
  await h.clock.advance(10 * MINUTE);
  assert.equal(h.server.count('pollAccess'), polls);
  await h.app.stop();
  assert.equal(h.clock.pending, 0);
});

test('Gladys cannot store the token: used meanwhile, offered again', async () => {
  let fail = true;
  const h = await locked({
    prepare: ({ gladys }) => {
      const setConfig = gladys.setConfig.bind(gladys);
      gladys.setConfig = async (c) => {
        if (fail) throw new Error(`refused ${c.token}`);
        return setConfig(c);
      };
    },
  });
  await click(h);
  h.server.on.pollAccess = { state: 'approved', token: TOKEN };
  await h.clock.advance(11 * SECOND);
  await tick();
  assert.equal(lastStatus(h.gladys).connected, true);
  await h.gladys.fake.configUpdated({ ...CONFIG, position: '2' });
  assert.equal(lastStatus(h.gladys).connected, true, 'a save meanwhile keeps the token');
  fail = false;
  await h.clock.advance(31 * SECOND);
  await tick();
  assert.equal(h.gladys.fake.config.token, TOKEN);
  assert.ok(!h.logger.lines.join().includes(TOKEN));
  await h.app.stop();
});

test('one request at a time; write access only with the switches option', async () => {
  const gate = deferred();
  const h = await locked({ config: { ...CONFIG, switches: true } });
  h.server.on.requestAccess = () => gate.promise;
  const first = click(h);
  await tick();
  assert.match((await click(h)).en, /already waits/);
  gate.resolve();
  await first;
  assert.match((await click(h)).en, /already waits/);
  assert.equal(h.server.count('requestAccess'), 1);
  assert.equal(
    h.server.calls.find((c) => c.name === 'requestAccess').args[0].permissions,
    'readwrite',
  );
  await h.app.stop();
});

test('every refusal has its text; nothing is sent again by itself', async () => {
  const h = await locked();
  const errors = [
    [status(400), /already holds a request/],
    [status(403), /does not take access requests/],
    [status(501), /no access requests/],
    [status(503), /too many/],
    [failure('timeout', { maySent: true }), /may have been sent/],
    [status(500), /may have been sent/],
    [failure('network', { maySent: false }), /nothing was sent/],
    [failure('certificate', { maySent: false, fingerprint: 'AA' }), /certificate/],
  ];
  for (const [error, text] of errors) {
    h.server.on.requestAccess = error;
    assert.match((await click(h)).en, text);
  }
  await h.clock.advance(60 * MINUTE);
  assert.equal(h.server.count('requestAccess'), errors.length);
  assert.equal(h.server.count('pollAccess'), 0);
  await h.app.stop();
});

test('denied, forgotten or never answered: said once, no more polling', async () => {
  for (const [answer, text] of [
    [{ state: 'denied' }, /was denied/],
    [status(404), /no longer known/],
    [status(500), /no longer known/],
    [undefined, /within the hour/],
  ]) {
    const h = await locked();
    await click(h);
    h.server.on.pollAccess = answer;
    await h.clock.advance(61 * MINUTE);
    await tick();
    assert.match(lastStatus(h.gladys).message.en, text);
    const polls = h.server.count('pollAccess');
    await h.clock.advance(60 * MINUTE);
    assert.equal(h.server.count('pollAccess'), polls);
    await h.app.stop();
  }
});

test('denied after lost, or lost after denied: each end is shown', async () => {
  const lost = [status(404), /no longer known/];
  const denied = [{ state: 'denied' }, /was denied/];
  for (const ends of [
    [lost, denied],
    [denied, lost],
  ]) {
    const h = await locked();
    for (const [answer, text] of ends) {
      assert.match((await click(h)).en, /Request sent/);
      h.server.on.pollAccess = answer;
      await h.clock.advance(11 * SECOND);
      await tick();
      assert.match(lastStatus(h.gladys).message.en, text);
      // The next reading, still without access, does not hide it.
      await h.clock.advance(6 * MINUTE);
      await tick();
      assert.match(lastStatus(h.gladys).message.en, text);
    }
    await h.app.stop();
  }
});

test('forgotten by a restarted server (500): a click asks again at once', async () => {
  const h = await locked();
  await click(h);
  h.server.on.pollAccess = status(500);
  await h.clock.advance(11 * SECOND);
  assert.equal(h.server.count('pollAccess'), 1);
  assert.match((await click(h)).en, /Request sent/);
  assert.equal(h.server.count('requestAccess'), 2);
  // One error now and then is not a request forgotten.
  let n = 0;
  h.server.on.pollAccess = () => {
    n += 1;
    return n % 3 === 0 ? { state: 'pending' } : status(500);
  };
  await h.clock.advance(5 * MINUTE);
  assert.ok(n > 20, `${n} polls`);
  // Three in a row: forgotten, long before the hour.
  h.server.on.pollAccess = { state: 'pending' };
  await h.clock.advance(10 * SECOND);
  h.server.on.pollAccess = status(500);
  const polls = h.server.count('pollAccess');
  await h.clock.advance(5 * MINUTE);
  assert.equal(h.server.count('pollAccess'), polls + 3);
  assert.match(lastStatus(h.gladys).message.en, /no longer known/);
  await h.app.stop();
});

test('approved while the configuration is read: the new token stays, the rest is read', async () => {
  const h = await locked();
  await click(h);
  const gate = deferred();
  const getConfig = h.gladys.getConfig.bind(h.gladys);
  h.gladys.getConfig = () => gate.promise;
  const old = { ...CONFIG, position: '2' };
  h.app.startFromGladys();
  h.server.on.pollAccess = { state: 'approved', token: TOKEN };
  await h.clock.advance(11 * SECOND);
  await tick();
  assert.equal(lastStatus(h.gladys).connected, true);
  h.gladys.getConfig = async () => ({ ...(await getConfig()), position: '2' });
  gate.resolve(old);
  await h.clock.advance(MINUTE);
  await tick();
  assert.equal(lastStatus(h.gladys).connected, true);
  assert.equal(h.server.calls.at(-1).token, TOKEN);
  assert.ok(JSON.stringify(h.gladys.fake.discoveredDevices).includes(':position:'));
  await h.app.stop();
});

test('a configuration read before the token was stored does not bring the old one back', async () => {
  let fail = true;
  const h = await locked();
  const setConfig = h.gladys.setConfig.bind(h.gladys);
  h.gladys.setConfig = async (c) => {
    if (fail) throw new Error('offline');
    return setConfig(c);
  };
  await click(h);
  h.server.on.pollAccess = { state: 'approved', token: TOKEN };
  await h.clock.advance(11 * SECOND);
  await tick();
  const gate = deferred();
  const getConfig = h.gladys.getConfig.bind(h.gladys);
  h.gladys.getConfig = () => gate.promise;
  h.app.startFromGladys();
  fail = false;
  await h.clock.advance(31 * SECOND);
  await tick();
  h.gladys.getConfig = getConfig;
  gate.resolve({ ...CONFIG });
  await h.clock.advance(2 * MINUTE);
  await tick();
  assert.equal(lastStatus(h.gladys).connected, true);
  assert.equal(h.server.calls.at(-1).token, TOKEN);
  await h.app.stop();
});

test('a poll that fails is tried again, a Retry-After is obeyed', async () => {
  const h = await locked();
  await click(h);
  h.server.on.pollAccess = status(429, { retryAfter: 5 * MINUTE });
  await h.clock.advance(5 * MINUTE);
  assert.equal(h.server.count('pollAccess'), 1);
  h.server.on.pollAccess = failure('network');
  await h.clock.advance(MINUTE);
  assert.ok(h.server.count('pollAccess') > 3);
  h.server.on.pollAccess = { state: 'approved', token: TOKEN };
  await h.clock.advance(11 * SECOND);
  await tick();
  assert.equal(lastStatus(h.gladys).connected, true);
  await h.app.stop();
});

test('without an address, nothing is asked; another address drops the request', async () => {
  const none = await setup({ config: {} });
  assert.match((await click(none)).en, /Type the address/);
  await none.app.stop();
  const h = await locked({ store: memoryStore() });
  await click(h);
  await h.gladys.fake.configUpdated({ ...CONFIG, address: 'other.boat' });
  await h.clock.advance(5 * MINUTE);
  assert.equal(h.server.count('pollAccess'), 0);
  await h.app.stop();
});
