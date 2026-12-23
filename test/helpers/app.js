// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys, a scripted Signal K client and the
// virtual clock of the kit (it moves at every read). Every timer the app asks
// for is checked: a finite delay, never negative, never above 6 hours.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { SignalKApp } from '../../src/app.js';
import { registerHandlers } from '../../src/handlers.js';
import { vesselKey } from '../../src/devices.js';
import { settle, testClock } from '../kit/clock.mjs';
import { FakeServer, UUID } from './boat.js';

export const SELECTOR = 'signal-k';
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const CONFIG = { address: '192.168.1.50', read_interval: '60', position: 'off' };
export const KEY = vesselKey(UUID);
export const D = (kind, id) => `ext:${SELECTOR}:${kind}:${KEY}-${id}`;
/** Built at runtime: no key in a real format in the sources. */
export const TOKEN = ['test', 'token', 'one'].join('-');
export const OTHER_TOKEN = ['test', 'token', 'two'].join('-');

/** A logger that keeps every line (to look for a leak). */
export function memoryLogger() {
  const lines = [];
  const text = (a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a));
  const keep =
    (level) =>
    (...args) =>
      lines.push(`${level} ${args.map(text).join(' ')}`);
  return {
    lines,
    info: keep('info'),
    warn: keep('warn'),
    error: keep('error'),
    debug: keep('debug'),
  };
}

/** /data in memory. */
export const memoryStore = (data = null) => ({
  data,
  loads: 0,
  saves: 0,
  async load() {
    this.loads += 1;
    return this.data;
  },
  async save(value) {
    this.saves += 1;
    this.data = structuredClone(value);
  },
});

export async function setup({
  config = CONFIG,
  devices = [],
  store = memoryStore(),
  prepare = () => {},
} = {}) {
  const clock = testClock();
  const badTimers = [];
  const timers = {
    setTimeout: (fn, ms) => {
      if (!Number.isFinite(ms) || ms < 0 || ms > 6 * 3600_000) badTimers.push(ms);
      return clock.timers.setTimeout(fn, ms);
    },
    clearTimeout: (h) => clock.timers.clearTimeout(h),
  };
  const server = new FakeServer(clock);
  const gladys = createFakeGladys({ selector: SELECTOR, config: { ...config }, devices });
  const logger = memoryLogger();
  const app = new SignalKApp({
    gladys,
    logger,
    monotonic: clock.monotonic,
    timers,
    store,
    createClient: server.createClient,
  });
  registerHandlers(gladys, app, logger);
  await prepare({ server, gladys, app, clock });
  await gladys.connect();
  await tick();
  return { clock, server, gladys, app, logger, store, badTimers };
}

/** Lets the app react. */
export const tick = () => settle(15);

/** Adds discovered devices (all, or those whose external id is given). */
export async function create(gladys, ...ids) {
  const devices = gladys.fake.discoveredDevices.filter(
    (d) => ids.length === 0 || ids.includes(d.external_id),
  );
  for (const device of devices) await gladys.fake.deviceCreated(device);
  await tick();
  return devices;
}

export const lastStatus = (gladys) => gladys.fake.connectionStatus;
export const badge = (gladys, id) =>
  gladys.fake.transports.filter((t) => (t.device_external_id ?? t.external_id) === id).at(-1);
