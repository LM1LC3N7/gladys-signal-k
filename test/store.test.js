// /data: missing, broken, unreadable, slow. Failures are injected (no chmod:
// the container of the CI may run as root).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Memory } from '../src/memory.js';
import { fileStore, isRefused, normalizeMemory, refusalOf } from '../src/store.js';
import { settle, testClock } from './kit/clock.mjs';
import { deferred } from './helpers/boat.js';
import { TOKEN, OTHER_TOKEN, memoryLogger, memoryStore } from './helpers/app.js';

const ADDRESS = 'http://boat.local:3000';
const ID = '00000000-0000-4000-8000-000000000002';

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'signal-k-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('the file: absent, saved, read again, private, no token inside', async (t) => {
  const dir = await folder(t);
  const path = join(dir, 'state.json');
  const store = fileStore(path);
  assert.equal(await store.load(), null);
  const data = { clientId: ID, refused: refusalOf(ADDRESS, TOKEN) };
  await Promise.all([store.save({ clientId: 'x' }), store.save(data)]);
  assert.deepEqual(await store.load(), data);
  assert.deepEqual(await readdir(dir), ['state.json']);
  assert.equal((await stat(path)).mode & 0o077, 0);
  assert.ok(!(await readFile(path, 'utf8')).includes(TOKEN));
});

test('the file: truncated, too large, a directory', async (t) => {
  const dir = await folder(t);
  const path = join(dir, 'state.json');
  await writeFile(path, '{"clientId":"');
  assert.deepEqual(await fileStore(path).load(), { corrupt: true });
  await writeFile(path, ' '.repeat(1024 * 1024 + 1));
  assert.deepEqual(await fileStore(path).load(), { corrupt: true });
  await rm(path);
  await mkdir(path);
  await assert.rejects(fileStore(path).load(), /unreadable/);
});

test('the file: EACCES, EIO, EISDIR are "unreadable now", never "empty"', async () => {
  const error = (code) => Object.assign(new Error('secret path'), { code });
  const info = { isFile: () => true, size: 10 };
  for (const code of ['EACCES', 'EIO', 'EISDIR']) {
    const early = fileStore('/x', { lstat: () => Promise.reject(error(code)) });
    const late = fileStore('/x', {
      lstat: async () => info,
      readFile: () => Promise.reject(error(code)),
    });
    for (const store of [early, late]) {
      await assert.rejects(store.load(), { message: `state file unreadable (${code})` });
    }
  }
});

test('the mark of a refused token: this address and token only', () => {
  const refused = refusalOf(ADDRESS, TOKEN);
  assert.ok(isRefused(refused, ADDRESS, TOKEN));
  assert.ok(!isRefused(refused, 'http://other:3000', TOKEN));
  assert.ok(!isRefused(null, ADDRESS, TOKEN));
  assert.ok(!JSON.stringify(refused).includes(TOKEN));
  assert.notEqual(refusalOf(ADDRESS, TOKEN).salt, refused.salt);
});

test('unexpected content is dropped, a valid one kept', () => {
  const refused = refusalOf(ADDRESS, TOKEN);
  assert.deepEqual(normalizeMemory({ clientId: ID, refused, more: 1 }), { clientId: ID, refused });
  for (const raw of [
    null,
    { corrupt: true },
    [],
    'x',
    { clientId: 'x', refused: { address: 1 } },
  ]) {
    const { clientId, refused: none } = normalizeMemory(raw);
    assert.match(clientId, /^[0-9a-f-]{36}$/);
    assert.equal(none, null);
  }
  for (const mark of [-1, 65536, 1.5, '1']) {
    assert.equal(normalizeMemory({ refused: { ...refused, mark } }).refused, null);
  }
});

function memory(store) {
  const clock = testClock();
  const logger = memoryLogger();
  const m = new Memory({ store, timers: clock.timers, logger, onReady: () => (m.readies += 1) });
  m.readies = 0;
  return { m, clock, logger };
}

test('memory: read again every 10 s until it can, then ready once', async () => {
  const store = memoryStore({ clientId: ID, refused: refusalOf(ADDRESS, TOKEN) });
  const load = store.load.bind(store);
  let failures = 2;
  store.load = async () => {
    const data = await load();
    if (failures-- > 0) throw new Error('state file unreadable (EIO)');
    return data;
  };
  const { m, clock } = memory(store);
  m.start();
  m.start();
  await settle();
  assert.equal(m.ready, false);
  await clock.advance(9_000);
  assert.equal(store.loads, 1, 'not sooner');
  await clock.advance(12_000);
  await settle();
  assert.equal(m.ready, true);
  assert.equal(m.readies, 1);
  assert.equal(m.clientId, ID);
  assert.deepEqual(m.boats, []);
  assert.ok(m.isRefused(ADDRESS, TOKEN));
  assert.equal(store.saves, 0, 'nothing changed, nothing written');
  assert.equal(clock.pending, 0);
});

test('memory: a load that hangs is alone, and what happened meanwhile wins', async () => {
  const gate = deferred();
  const store = memoryStore();
  store.load = () => {
    store.loads += 1;
    return gate.promise;
  };
  const { m, clock } = memory(store);
  m.start();
  const id = m.clientId;
  m.refuse(ADDRESS, OTHER_TOKEN);
  m.start();
  await clock.advance(60_000);
  assert.equal(store.loads, 1);
  assert.ok(m.isRefused(ADDRESS, OTHER_TOKEN), 'known at once');
  gate.resolve({ clientId: ID, refused: refusalOf(ADDRESS, TOKEN) });
  await settle();
  assert.equal(m.clientId, id);
  assert.ok(m.isRefused(ADDRESS, OTHER_TOKEN));
  assert.equal(store.data.clientId, id);
  assert.deepEqual(store.data.refused, m.refused);
});

test('memory: a failed write is tried again, nothing is forgotten', async () => {
  const store = memoryStore({ clientId: ID, refused: null });
  const save = store.save.bind(store);
  let failures = 1;
  store.save = async (data) => {
    if (failures-- > 0) throw new Error('ENOSPC');
    return save(data);
  };
  const { m, clock, logger } = memory(store);
  m.start();
  await settle();
  m.refuse(ADDRESS, TOKEN);
  await settle();
  assert.equal(store.saves, 0);
  assert.ok(logger.lines.some((l) => l.includes('not written')));
  await clock.advance(11_000);
  await settle();
  assert.equal(store.saves, 1);
  assert.equal(store.data.clientId, ID);
  await m.stop();
  assert.equal(clock.pending, 0);
});
