// The app on a REAL moving clock (sped up) and a real local server: readings
// never sooner than the interval, on time, few timers, none after stop().

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { SignalKApp } from '../src/app.js';
import { measurePeriod, realClock, spyOn } from './kit/clock.mjs';
import { httpServer } from './kit/http.mjs';
import { memoryStore } from './helpers/app.js';
import { boat } from './helpers/boat.js';
import { until } from './helpers/until.js';

const SPEED = 60;
const PERIOD = 30_000;

test('real clock: one reading per interval, never sooner; timers bounded', async (t) => {
  const server = await httpServer({
    routes: {
      'GET /signalk': { endpoints: { v1: { version: '1' } }, server: { version: '2.38.0' } },
      'GET /signalk/v1/api/vessels/self': () => boat(Date.now()),
    },
  });
  const clock = realClock({ speed: SPEED });
  const gladys = createFakeGladys({
    selector: 'signal-k',
    config: { address: `127.0.0.1:${server.port}`, read_interval: String(PERIOD / 1000) },
  });
  const app = new SignalKApp({
    gladys,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: memoryStore(),
  });
  t.after(async () => {
    await app.stop();
    clock.close();
    await server.close();
  });
  const spy = spyOn(app, 'readRound', clock);
  app.startFromGladys();
  const gaps = await measurePeriod(spy, { count: 4, period: PERIOD });
  assert.equal(gaps.length, 3);
  await until(() => gladys.fake.connectionStatus?.connected, { what: 'the connected status' });
  assert.ok(clock.timersSet < 40, `${clock.timersSet} timers`);
  await app.stop();
  const set = clock.timersSet;
  await clock.sleep(2 * PERIOD);
  assert.equal(clock.timersSet, set, 'no timer after stop()');
});
