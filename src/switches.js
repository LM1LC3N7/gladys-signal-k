// -----------------------------------------------------------------------------
// One command on a switch: a single PUT, then the switch is read back until it
// shows the wanted state. Only a reading back is a success. A command without
// an answer is never sent again: it is said to be uncertain, and its switch is
// read once more a little later.
// -----------------------------------------------------------------------------

import { INTERVALS, TIMEOUTS } from './constants.js';
import { readSwitch } from './catalog.js';
import { T } from './i18n.js';

const fail = (text) => new Error(text.en);

/** The clear refusals: the server answered that it did not do it. */
const REFUSALS = {
  400: T.command.refused,
  401: T.command.noRight,
  403: T.command.noRight,
  404: T.command.refused,
  405: T.command.refused,
  501: T.command.refused,
};

export class SwitchCommands {
  /** `onRead(path, leaf)`: a reading of one switch, made after its command. */
  constructor({ monotonic, timers, logger, onRead }) {
    this.monotonic = monotonic;
    this.timers = timers;
    this.logger = logger;
    this.onRead = onRead;
    this.running = new Set();
    this.endedAt = new Map();
    this.followUps = new Map();
    this.waits = new Set();
    this.generation = 0;
  }

  /** Another server, or stop(): nothing of the past commands goes on. */
  reset() {
    this.generation += 1;
    for (const timer of this.followUps.values()) this.timers.clearTimeout(timer);
    this.followUps.clear();
    for (const wait of [...this.waits]) wait();
    this.running.clear();
    this.endedAt.clear();
  }

  /** Is a reading of the server started at `since` older than a command on `path`? */
  outdated(path, since) {
    return this.running.has(path) || (this.endedAt.get(path) ?? -Infinity) >= since;
  }

  /** Every path a command touched. */
  touched() {
    return new Set([...this.running, ...this.endedAt.keys()]);
  }

  /** Waits, cut short by reset(). */
  pause(ms) {
    return new Promise((resolve) => {
      const done = () => {
        this.timers.clearTimeout(timer);
        this.waits.delete(done);
        resolve();
      };
      const timer = this.timers.setTimeout(done, ms);
      this.waits.add(done);
    });
  }

  /** `item`: a switch of src/catalog.js; `wanted`: 'on' | 'off'. */
  async run(client, item, wanted) {
    const { path } = item;
    if (this.running.has(path)) throw fail(T.command.busy);
    const generation = this.generation;
    const deadline = this.monotonic() + TIMEOUTS.COMMAND;
    this.running.add(path);
    if (this.followUps.has(path)) this.timers.clearTimeout(this.followUps.get(path));
    this.followUps.delete(path);
    let outcome;
    try {
      outcome = await this.send(client, item, wanted, deadline);
    } finally {
      if (generation === this.generation) {
        this.running.delete(path);
        this.endedAt.set(path, this.monotonic());
      }
    }
    if (outcome.text === undefined) return;
    this.logger.warn(`Switch command: ${outcome.text.en}`);
    if (outcome.uncertain && generation === this.generation) this.followUp(client, path);
    throw fail(outcome.text);
  }

  /** -> {} (done) | { text, uncertain } */
  async send(client, { path, boolean }, wanted, deadline) {
    const generation = this.generation;
    const on = wanted === 'on';
    try {
      await client.put(path, boolean ? on : Number(on), deadline - this.monotonic());
    } catch (err) {
      if (err?.maySent === false) return { text: T.command.notSent };
      if (REFUSALS[err?.status]) return { text: REFUSALS[err.status] };
      // A delay, a cut, a 429, a 5xx, an unknown code: it may have been done.
    }
    while (generation === this.generation && this.monotonic() < deadline) {
      const leaf = await this.readBack(client, path, deadline - this.monotonic());
      if (generation !== this.generation) break;
      if (leaf?.state === wanted) return {};
      const left = deadline - this.monotonic();
      if (left <= TIMEOUTS.READ_BACK) break;
      await this.pause(TIMEOUTS.READ_BACK);
    }
    return { text: T.command.unconfirmed, uncertain: true };
  }

  /** Reads one switch and passes it on. -> { state } or null */
  async readBack(client, path, timeout) {
    const generation = this.generation;
    try {
      const { tree, serverNow } = await client.readPath(path, timeout);
      if (generation !== this.generation) return null;
      this.onRead(path, tree);
      return { state: readSwitch(tree, serverNow) };
    } catch {
      return null;
    }
  }

  followUp(client, path) {
    this.followUps.set(
      path,
      this.timers.setTimeout(async () => {
        this.followUps.delete(path);
        const started = this.monotonic();
        try {
          const generation = this.generation;
          const { tree } = await client.readPath(path, TIMEOUTS.DISCOVERY);
          if (generation === this.generation && !this.outdated(path, started)) {
            this.onRead(path, tree);
          }
        } catch {
          // The next reading of the whole boat tells.
        }
      }, INTERVALS.FOLLOW_UP_MS),
    );
  }
}
