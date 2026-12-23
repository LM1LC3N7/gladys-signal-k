// -----------------------------------------------------------------------------
// The integration: the whole vessel of one Signal K server is read at a fixed
// pace, one reading at a time, and turned into Gladys devices.
//
// - A failed reading is tried again more and more slowly (5 min at most, never
//   sooner than the chosen interval); a Retry-After is obeyed.
// - A token refused on that reading is not sent again by itself, even after a
//   restart (src/memory.js); a new one is tried at once.
// - Only current values are published (src/catalog.js); a device without any
//   shows it on its transport badge.
// - The last answer is kept: an option, a device just created or Gladys coming
//   back publish from it, never with a new reading.
//
// Time: `monotonic` paces everything; the wall clock is only the fallback for a
// server without a Date header. One timer per flow, all cleared by stop().
// -----------------------------------------------------------------------------

import { AccessRequest } from './access.js';
import { at, readVessel, vesselId } from './catalog.js';
import { SignalKClient } from './client.js';
import { addressText, normalizeConfig, sameTarget } from './config.js';
import { INTERVALS, LIMITS, TIMEOUTS } from './constants.js';
import { buildDevice, buildStates, mergeDevice, thingIds, vesselKey } from './devices.js';
import { SignalKError } from './http.js';
import { T } from './i18n.js';
import { Memory } from './memory.js';
import { fileStore } from './store.js';
import { SwitchCommands } from './switches.js';

const quietLogger = { info() {}, warn() {}, error() {}, debug() {} };

const defaultTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h),
};

const backoff = (failures, min, max) => Math.min(max, min * 2 ** Math.min(20, failures - 1));

/** The things shown only while their option is on. */
const OPTIONAL_KINDS = { position: 'positionDecimals', switch: 'switches' };

export class SignalKApp {
  constructor({
    gladys,
    logger = quietLogger,
    monotonic = () => performance.now(),
    timers = defaultTimers,
    store = fileStore(),
    createClient = (options) => new SignalKClient(options),
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.monotonic = monotonic;
    this.timers = timers;
    this.createClient = createClient;
    this.memory = new Memory({ store, timers, logger, onReady: () => this.onMemoryReady() });
    this.access = new AccessRequest({
      timers,
      monotonic,
      logger,
      onApproved: (token) => this.adoptToken(token),
      onEnd: (text) => this.setStatus('access:end', this.status.connected, text),
    });
    this.switches = new SwitchCommands({
      monotonic,
      timers,
      logger,
      onRead: (path, leaf) => this.onSwitchRead(path, leaf),
    });
    this.stopped = false;
    this.gen = 0;
    this.raw = {};
    this.config = null;
    /** The server read now: { client, controller, version, trusted }, or null. */
    this.target = null;
    this.reading = null;
    this.lastReadAt = null;
    this.pausedUntil = null;
    this.failures = 0;
    this.configFailures = 0;
    this.configTimer = null;
    this.readTimer = null;
    this.tokenTimer = null;
    /** A granted token Gladys has not stored yet. */
    this.unsavedToken = null;
    this.sent = [];
    this.offset = 0;
    this.status = {
      key: null,
      connected: false,
      message: null,
      resend: false,
      chain: Promise.resolve(),
    };
    this.transports = new Map();
    this.forgetVessel();
  }

  // --- Lifecycle -------------------------------------------------------------------

  /** On every connection to Gladys: read the configuration (retried without end). */
  async startFromGladys() {
    this.stopped = false;
    const gen = ++this.gen;
    this.clearTimer('configTimer');
    this.memory.start();
    // Gladys may have lost what was published while away.
    this.gladys.forgetPublishedStates?.();
    this.transports.clear();
    this.discovered = null;
    this.status.resend = true;
    let raw;
    try {
      raw = await this.gladys.getConfig();
    } catch (err) {
      if (gen !== this.gen || this.stopped) return;
      this.configFailures += 1;
      const delay = backoff(
        this.configFailures,
        INTERVALS.CONFIG_RETRY_MIN_MS,
        INTERVALS.CONFIG_RETRY_MAX_MS,
      );
      this.logger.warn(`Configuration unreadable (${err?.message ?? err})`);
      // A server already read goes on: its status says more.
      if (!this.target) this.setStatus('config', false, T.configUnreadable(delay));
      this.configTimer = this.timers.setTimeout(() => {
        this.configTimer = null;
        if (gen === this.gen && !this.stopped) this.startFromGladys();
      }, delay);
      return;
    }
    if (gen !== this.gen || this.stopped) return;
    this.configFailures = 0;
    await this.apply(raw);
  }

  /** The configuration saved by the user. */
  async configUpdated(raw) {
    this.stopped = false;
    this.gen += 1;
    this.clearTimer('configTimer');
    this.configFailures = 0;
    this.memory.start();
    await this.apply(raw);
  }

  async apply(raw) {
    this.raw = this.withUnsavedToken(raw ?? {});
    const previous = this.config;
    const config = normalizeConfig(this.raw);
    this.config = config;
    if (config.error) {
      this.closeTarget();
      this.setStatus(`config:${config.error}`, false, T.config[config.error]);
      await this.publishDiscovery();
      await this.publishTransports([]);
      return;
    }
    if (!this.target || !sameTarget(previous, config)) {
      this.openTarget(previous);
      return;
    }
    // Same server: no new reading before its time, the last answer is shown again.
    if (this.readTimer !== null && this.failures === 0 && !this.needsAccess) {
      this.scheduleRead(this.lastReadAt + config.intervalMs - this.monotonic());
    }
    if (this.snapshot) await this.show();
    else this.showStatusAgain();
  }

  async stop() {
    this.stopped = true;
    this.gen += 1;
    this.clearTimer('configTimer');
    this.clearTimer('tokenTimer');
    this.closeTarget();
    const written = this.memory.stop();
    let timer;
    const limit = new Promise((resolve) => {
      timer = this.timers.setTimeout(resolve, TIMEOUTS.STOP);
    });
    await Promise.race([Promise.all([this.status.chain, written]), limit]);
    this.timers.clearTimeout(timer);
  }

  clearTimer(name) {
    if (this[name] !== null) this.timers.clearTimeout(this[name]);
    this[name] = null;
  }

  // --- The server ------------------------------------------------------------------

  forgetVessel() {
    /** The last answer: { tree, serverNow, at (monotonic) }. */
    this.snapshot = null;
    this.vessel = null;
    /** Every device seen since the start: external id -> { device, kind }. */
    this.known = new Map();
    this.discovered = null;
  }

  newClient(controller, token = this.config.token) {
    const { address, fingerprint } = this.config;
    return this.createClient({ address, token, fingerprint, signal: controller.signal });
  }

  openTarget(previous) {
    this.closeTarget();
    const { config } = this;
    // A new token or certificate for the same server: same boat, kept as is.
    if (!previous?.address || addressText(previous.address) !== addressText(config.address)) {
      this.forgetVessel();
    }
    const controller = new AbortController();
    this.target = {
      controller,
      client: this.newClient(controller),
      version: undefined,
      trusted: false,
    };
    this.setStatus('connecting', false, T.connecting);
    this.read();
  }

  closeTarget() {
    this.target?.controller.abort();
    this.target = null;
    this.reading = null;
    this.failures = 0;
    this.pausedUntil = null;
    this.needsAccess = false;
    this.reachable = false;
    this.access.cancel();
    this.switches.reset();
    this.clearTimer('readTimer');
  }

  scheduleRead(delay) {
    this.clearTimer('readTimer');
    if (this.stopped || !this.target) return;
    this.readTimer = this.timers.setTimeout(
      () => {
        this.readTimer = null;
        this.read();
      },
      Math.max(0, delay),
    );
  }

  onMemoryReady() {
    if (this.target && !this.reading && this.readTimer === null) this.read();
  }

  /**
   * Reads the server, one reading at a time. `asked`: by the test button, which
   * may send a refused token once more.
   */
  read({ asked = false } = {}) {
    const { target, config } = this;
    if (this.stopped || !target) return Promise.resolve();
    if (this.reading) return this.reading;
    if (config.token && !asked && !target.trusted) {
      if (!this.memory.ready) {
        this.setStatus('memory', false, T.memoryWaiting);
        return Promise.resolve();
      }
      if (this.memory.isRefused(addressText(config.address), config.token)) {
        this.showRefused();
        return Promise.resolve();
      }
    }
    this.clearTimer('readTimer');
    const reading = this.readRound(target).finally(() => {
      if (this.reading === reading) this.reading = null;
    });
    this.reading = reading;
    return reading;
  }

  async readRound(target) {
    const startedAt = this.monotonic();
    this.lastReadAt = startedAt;
    try {
      if (target.version === undefined) {
        // Without the token: is it a Signal K server at all?
        target.version = (await target.client.discover()).version;
      }
      const answer = await target.client.readSelf();
      if (target !== this.target) return;
      const id = vesselId(answer.tree);
      if (id === null) throw new SignalKError('no_identity', 'no identifier of the boat');
      this.onAnswer(target, answer, vesselKey(id), startedAt);
    } catch (err) {
      if (target !== this.target) return;
      await this.onReadError(target, err);
      return;
    }
    await this.show();
  }

  onAnswer(target, { tree, serverNow }, vessel, startedAt) {
    if (this.vessel !== null && this.vessel !== vessel) this.forgetVessel();
    // A command ended after this reading started: its switch keeps what was read then.
    for (const path of this.switches.touched()) {
      if (this.switches.outdated(path, startedAt)) this.keepLeaf(tree, path);
    }
    this.vessel = vessel;
    this.snapshot = { tree, serverNow, at: this.monotonic() };
    target.trusted = true;
    this.failures = 0;
    this.pausedUntil = null;
    this.needsAccess = false;
    this.reachable = true;
    this.scheduleRead(startedAt + this.config.intervalMs - this.monotonic());
  }

  async onReadError(target, err) {
    const kind = err instanceof SignalKError ? err.kind : 'bad_response';
    target.version = undefined;
    this.reachable = false;
    this.failures += 1;
    this.logger.warn(`Reading failed (${kind}): ${err?.message ?? err}`);
    let delay = Math.max(
      this.config.intervalMs,
      backoff(this.failures, INTERVALS.RETRY_MIN_MS, INTERVALS.RETRY_MAX_MS),
    );
    if (kind === 'unauthorized' && this.config.token) {
      target.trusted = false;
      this.memory.refuse(addressText(this.config.address), this.config.token);
      this.showRefused();
    } else {
      this.needsAccess = kind === 'unauthorized';
      if (this.needsAccess) {
        delay = INTERVALS.NO_ACCESS_MS;
        // The text of a request being approved or denied stays.
        if (!this.access.waiting && this.status.key !== 'access:end') {
          this.setStatus('access', false, T.needsAccess);
        }
      } else if (kind === 'certificate') {
        this.setStatus(`cert:${err.fingerprint}`, false, T.certificate(err.fingerprint));
      } else {
        if (err?.retryAfter > 0) {
          const pause = Math.min(err.retryAfter, INTERVALS.PAUSE_MAX_MS);
          this.pausedUntil = this.monotonic() + pause;
          delay = Math.max(delay, pause);
        }
        this.setStatus(`failed:${kind}:${delay}`, false, T.failed(kind, delay));
      }
      this.scheduleRead(delay);
    }
    await this.publishTransports([]);
  }

  showRefused() {
    this.setStatus('refused', false, T.refused);
  }

  /** The current status, sent again after a reconnection. */
  showStatusAgain() {
    const { key, connected, message, resend } = this.status;
    if (resend && message) this.setStatus(key, connected, message);
  }

  // --- What Gladys shows -----------------------------------------------------------

  /** The clock of the server now, from the last answer. */
  serverNow() {
    return this.snapshot.serverNow + (this.monotonic() - this.snapshot.at);
  }

  things() {
    if (!this.snapshot) return [];
    return readVessel(this.snapshot.tree, {
      serverNow: this.serverNow(),
      positionDecimals: this.config.positionDecimals,
      switches: this.config.switches,
    });
  }

  /** The last answer -> devices, states, badges and status. */
  async show() {
    const things = this.things();
    for (const thing of things) {
      const device = buildDevice(this.gladys, this.vessel, thing);
      const before = this.known.get(device.external_id);
      if (before || this.known.size < LIMITS.DEVICES) {
        this.known.set(device.external_id, {
          kind: thing.kind,
          device: mergeDevice(before?.device, device),
        });
      }
    }
    if (this.reachable) {
      const current = things.some((x) => [...x.features.values()].some((r) => r.reading !== null));
      const { version } = this.target;
      const count = this.shownDevices().length;
      if (current) this.setStatus(`ok:${version}:${count}`, true, T.ok(version, count));
      else this.setStatus(`empty:${version}`, false, T.nothingCurrent(version));
    } else {
      this.showStatusAgain();
    }
    await this.publishDiscovery();
    await this.publishStates(things);
    await this.publishTransports(things);
  }

  /** The devices seen, without those of an option turned off. */
  shownDevices() {
    if (!this.config || this.config.error) return [];
    return [...this.known.values()]
      .filter(({ kind }) => {
        const option = OPTIONAL_KINDS[kind];
        return !option || (this.config[option] !== null && this.config[option] !== false);
      })
      .map(({ device }) => device);
  }

  async publishDiscovery({ always = false } = {}) {
    const devices = this.shownDevices();
    const signature = JSON.stringify(devices);
    if (!always && signature === this.discovered) return;
    this.discovered = signature;
    try {
      await this.gladys.publishDiscoveredDevices(devices);
    } catch (err) {
      this.discovered = null;
      this.logger.warn(`Discovery not published: ${err?.message ?? err}`);
    }
  }

  /** How many states may still leave this minute. */
  statesLeft() {
    const since = this.monotonic() - 60_000;
    this.sent = this.sent.filter((x) => x.at > since);
    const used = this.sent.reduce((sum, x) => sum + x.count, 0);
    return Math.min(LIMITS.STATES_PER_ROUND, LIMITS.STATES_PER_MINUTE - used);
  }

  /** The known readings of the created devices; a large boat takes turns. */
  async publishStates(things) {
    const all = things.flatMap((thing) => buildStates(this.gladys, this.vessel, thing));
    const room = this.statesLeft();
    if (all.length === 0 || room <= 0) return;
    let states = all;
    if (all.length > room) {
      const from = this.offset % all.length;
      states = [...all.slice(from), ...all.slice(0, from)].slice(0, room);
      this.offset = from + room;
    }
    const entry = { at: this.monotonic(), count: states.length };
    this.sent.push(entry);
    try {
      const { count } = await this.gladys.publishChangedStates(states, {
        heartbeat: INTERVALS.HEARTBEAT_MS,
      });
      entry.count = count;
    } catch (err) {
      this.logger.warn(`${states.length} states not published: ${err?.message ?? err}`);
    }
  }

  /** The badge of every created device: old values never look current. */
  async publishTransports(things) {
    const current = new Set(
      things
        .filter((thing) => [...thing.features.values()].some((r) => r.reading !== null))
        .map((thing) => thingIds(this.gladys, this.vessel, thing).device),
    );
    const entries = [];
    for (const { external_id: id } of this.gladys.devices ?? []) {
      const state = !this.reachable ? 'unreachable' : current.has(id) ? 'local' : 'noValue';
      if (this.transports.get(id) === state) continue;
      this.transports.set(id, state);
      entries.push(
        state === 'local'
          ? { external_id: id, transport: 'local' }
          : { external_id: id, transport: 'unreachable', degraded: true, message: T.device[state] },
      );
    }
    for (let i = 0; i < entries.length; i += 100) {
      const batch = entries.slice(i, i + 100);
      try {
        await this.gladys.publishTransports(batch);
      } catch (err) {
        for (const entry of batch) this.transports.delete(entry.external_id);
        this.logger.warn(`Badges not published: ${err?.message ?? err}`);
      }
    }
  }

  /** A device just added: its current values, from the last answer. */
  async deviceCreated(device) {
    this.transports.delete(device?.external_id);
    if (!this.snapshot || !this.reachable) {
      await this.publishTransports([]);
      return;
    }
    const things = this.things();
    await this.publishStates(
      things.filter((x) => thingIds(this.gladys, this.vessel, x).device === device?.external_id),
    );
    await this.publishTransports(things);
  }

  // --- Commands --------------------------------------------------------------------

  async setValue(feature, value) {
    const refuse = (text) => {
      throw new Error(text.en);
    };
    const id = feature?.external_id;
    const switchPrefix = this.gladys.externalId('switch:');
    if (typeof id !== 'string' || !id.startsWith(switchPrefix)) refuse(T.command.readOnly);
    if (!this.config?.switches) refuse(T.command.disabled);
    if (value !== 'on' && value !== 'off') refuse(T.command.badValue);
    if (!this.target?.trusted || !this.reachable) refuse(T.command.notConnected);
    const item = this.things().find(
      (x) => x.kind === 'switch' && thingIds(this.gladys, this.vessel, x).feature('state') === id,
    );
    if (!item) refuse(T.command.unknown);
    await this.switches.run(this.target.client, item, value);
  }

  /** Puts a leaf in a tree, in place of the one it holds. */
  putLeaf(tree, path, leaf) {
    const parent = at(tree, path.slice(0, path.lastIndexOf('.')));
    if (parent && Object.hasOwn(parent, 'state')) parent.state = leaf;
  }

  keepLeaf(tree, path) {
    const leaf = this.snapshot && at(this.snapshot.tree, path);
    if (leaf) this.putLeaf(tree, path, leaf);
  }

  /** A switch read after its command: shown at once. */
  onSwitchRead(path, leaf) {
    if (!this.snapshot || !Object.hasOwn(leaf, 'value')) return;
    const before = at(this.snapshot.tree, path);
    this.putLeaf(this.snapshot.tree, path, { ...leaf, meta: leaf.meta ?? before?.meta });
    this.publishStates(this.things().filter((x) => x.path === path));
  }

  // --- Buttons ---------------------------------------------------------------------

  /** A reading now, unless one is recent or the server asked to wait. */
  async testConnection() {
    if (!this.config || this.config.error) {
      return T.config[this.config?.error ?? 'address_missing'];
    }
    const mono = this.monotonic();
    const paused = this.pausedUntil !== null && mono < this.pausedUntil;
    const recent = this.lastReadAt !== null && mono - this.lastReadAt < INTERVALS.TEST_GAP_MS;
    const skipped = this.status.key === 'memory' || this.status.key === 'refused';
    if (this.reading) await this.reading;
    else if (!paused && (!recent || skipped)) await this.read({ asked: true });
    return this.status.message ?? T.connecting;
  }

  /** One access request per click. */
  requestAccess() {
    if (!this.config || this.config.error) {
      return T.config[this.config?.error ?? 'address_missing'];
    }
    if (!this.target) return T.connecting;
    // Its own client: the token (refused, maybe) has nothing to do here.
    return this.access.start(this.newClient(this.target.controller, null), {
      clientId: this.memory.clientId,
      permissions: this.config.switches ? 'readwrite' : 'readonly',
    });
  }

  /** The token granted: used at once, and stored in the configuration of Gladys. */
  adoptToken(token) {
    this.unsavedToken = { token, address: this.raw.address, replaces: this.raw.token };
    this.gen += 1;
    this.saveToken();
    return this.apply(this.raw);
  }

  /** A token not stored yet goes on being used, until the user types another. */
  withUnsavedToken(raw) {
    const unsaved = this.unsavedToken;
    if (!unsaved) return raw;
    const same = (a, b) => (a ?? '') === (b ?? '');
    if (same(raw.address, unsaved.address) && same(raw.token, unsaved.replaces)) {
      return { ...raw, token: unsaved.token };
    }
    this.unsavedToken = null;
    this.clearTimer('tokenTimer');
    return raw;
  }

  async saveToken() {
    this.clearTimer('tokenTimer');
    const unsaved = this.unsavedToken;
    if (!unsaved || this.stopped) return;
    try {
      await this.gladys.setConfig({ token: unsaved.token });
      if (this.unsavedToken === unsaved) this.unsavedToken = null;
    } catch {
      // Never the error itself: it might quote the request.
      this.logger.warn('The access token could not be stored in Gladys, tried again soon');
      if (this.stopped || this.unsavedToken !== unsaved) return;
      this.tokenTimer = this.timers.setTimeout(() => {
        this.tokenTimer = null;
        this.saveToken();
      }, INTERVALS.TOKEN_SAVE_RETRY_MS);
    }
  }

  // --- Status ----------------------------------------------------------------------

  /** One setConnectionStatus per state, in order; a failure is only logged. */
  setStatus(key, connected, message) {
    if (this.status.key === key && !this.status.resend) return;
    this.status.key = key;
    this.status.connected = connected;
    this.status.resend = false;
    this.status.message = message;
    this.status.chain = this.status.chain
      .then(() => this.gladys.setConnectionStatus(connected, message))
      .catch((err) => this.logger.warn(`Status not sent: ${err?.message ?? err}`));
  }
}
