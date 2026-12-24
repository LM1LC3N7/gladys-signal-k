// A small vessel tree, written after the Signal K specification, and a
// scripted client in place of src/client.js (same methods, no network).

import { SignalKError } from '../../src/http.js';

export const UUID = 'urn:mrn:signalk:uuid:00000000-0000-4000-8000-000000000001';

/** A leaf whose value is `age` ms old at `now`. */
export const leaf = (now, value, { age = 0, ...meta } = {}) => ({
  value,
  timestamp: new Date(now - age).toISOString(),
  $source: 'test',
  ...(Object.keys(meta).length > 0 ? { meta } : {}),
});

/** A boat with one thing of each kind. */
export function boat(now) {
  const l = (value, options) => leaf(now, value, options);
  return {
    uuid: UUID,
    name: 'Secret Boat Name',
    navigation: {
      position: l({ latitude: 47.123456, longitude: -3.987654 }),
      speedOverGround: l(5, { units: 'm/s' }),
      headingTrue: l(Math.PI / 2, { units: 'rad' }),
      state: l('moored'),
    },
    environment: {
      depth: { belowKeel: l(3.21) },
      outside: { temperature: l(293.15), pressure: l(101325) },
      wind: { speedApparent: l(10), angleApparent: l(-Math.PI / 4) },
      inside: {
        temperature: l(295.15),
        mainCabin: { temperature: l(294.15), relativeHumidity: l(0.5) },
      },
    },
    electrical: {
      batteries: {
        house: {
          name: l('House bank', { age: 9e9 }),
          voltage: l(12.84),
          current: l(-3.2),
          capacity: { stateOfCharge: l(0.87), timeRemaining: l(null) },
        },
      },
      solar: { roof: { panelPower: l(120), yieldToday: l(1_800_000) } },
      chargers: { shore: { voltage: l(14.2), chargingMode: l('bulk') } },
      switches: {
        bank: {
          10: {
            1: {
              state: l(0, { units: 'bool', supportsPut: true, displayName: 'Navigation lights' }),
            },
          },
        },
        anchor: { state: l(false, { supportsPut: true }) },
        sensor: { state: l(true) },
      },
    },
    tanks: { freshWater: { 0: { currentLevel: l(0.625) } } },
    propulsion: { main: { revolutions: l(30), temperature: l(353.15), state: l('started') } },
  };
}

export const SWITCH_PATH = 'electrical.switches.bank.10.1.state';

/** The scripted server: change its fields between two readings. */
export class FakeServer {
  constructor(clock) {
    this.clock = clock;
    this.calls = [];
    this.clients = [];
    this.build = () => boat(this.wall());
    /** Method name -> function (args) => result, or an error to throw. */
    this.on = {};
    this.values = {};
    /** Does it demand a token to be read? */
    this.locked = true;
  }

  wall() {
    return this.clock.now();
  }

  count(name) {
    return this.calls.filter((c) => c.name === name).length;
  }

  tree() {
    const tree = this.build();
    for (const [path, value] of Object.entries(this.values)) {
      const keys = path.split('.');
      const last = keys.pop();
      const node = keys.reduce((n, k) => n[k], tree);
      node[last] = { ...node[last], value };
    }
    return tree;
  }

  createClient = (options) => {
    this.clients.push(options);
    const call = async (name, args, normal, signal) => {
      this.calls.push({ name, args, token: options.token, at: this.clock.elapsed });
      const scripted = this.on[name];
      const result = typeof scripted === 'function' ? scripted(...args) : scripted;
      if (result instanceof Error) throw result;
      if (result && typeof result.then === 'function') {
        const aborted = new Promise((_, reject) => {
          for (const s of [options.signal, signal].filter(Boolean)) {
            s.addEventListener('abort', () =>
              reject(new SignalKError('aborted', 'request aborted', { maySent: true })),
            );
          }
        });
        const value = await Promise.race([result, aborted]);
        return value ?? normal();
      }
      return result ?? normal();
    };
    return {
      discover: () => call('discover', [], () => ({ version: '2.38.0' })),
      readSelf: () => call('readSelf', [], () => ({ tree: this.tree(), serverNow: this.wall() })),
      refusesAnonymous: (timeout) => call('refusesAnonymous', [timeout], () => this.locked),
      readPath: (path, timeout, signal) =>
        call(
          'readPath',
          [path, timeout],
          () => ({
            tree: path.split('.').reduce((n, k) => n[k], this.tree()),
            serverNow: this.wall(),
          }),
          signal,
        ),
      put: (path, value, timeout, signal) =>
        call(
          'put',
          [path, value, timeout],
          () => {
            this.values[path] = value;
            return { done: false };
          },
          signal,
        ),
      requestAccess: (request) =>
        call('requestAccess', [request], () => ({ href: '/signalk/v1/requests/abc' })),
      pollAccess: (href) => call('pollAccess', [href], () => ({ state: 'pending' })),
    };
  };
}

export const failure = (kind, extra) => new SignalKError(kind, `scripted ${kind}`, extra);
export const status = (code, extra) =>
  failure(
    code === 401 || code === 403
      ? 'unauthorized'
      : code === 429
        ? 'rate_limited'
        : code >= 500
          ? 'unavailable'
          : 'http',
    { status: code, ...extra },
  );

/** A promise to settle by hand. */
export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
