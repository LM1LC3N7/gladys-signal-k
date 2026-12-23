// -----------------------------------------------------------------------------
// One command on a switch: a single PUT, then the switch is read back until it
// shows the wanted state. Only a reading back is a success. A command without
// an answer is never sent again: it is said to be uncertain, and its switch is
// read once more a little later.
//
// One command at a time per switch, except "off": it never waits. It cuts the
// command under way, takes its place and leaves at once; whatever the replaced
// one still receives is dropped. The server may still carry out an "on" it had
// already received: the switch is read once more, to show it.
// -----------------------------------------------------------------------------

import { INTERVALS, TIMEOUTS } from './constants.js';
import { switchState } from './convert.js';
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
    /** path -> the command under way: { path, controller, wake, end }. */
    this.running = new Map();
    this.endedAt = new Map();
    this.followUps = new Map();
    this.generation = 0;
  }

  /** Another server, or stop(): nothing of the past commands goes on. */
  reset() {
    this.generation += 1;
    for (const timer of this.followUps.values()) this.timers.clearTimeout(timer);
    this.followUps.clear();
    for (const command of [...this.running.values()]) this.cut(command, T.command.unconfirmed);
    this.endedAt.clear();
  }

  /** Is a reading of the server started at `since` older than a command on `path`? */
  outdated(path, since) {
    return this.running.has(path) || (this.endedAt.get(path) ?? -Infinity) >= since;
  }

  /** Every path a command touched. */
  touched() {
    return new Set([...this.running.keys(), ...this.endedAt.keys()]);
  }

  /** Ends a command now: its exchange, its wait, and its right to say anything. */
  cut(command, text) {
    this.running.delete(command.path);
    command.end = { text };
    command.controller.abort();
    command.wake?.();
  }

  /** Waits, cut short by cut(). */
  pause(command, ms) {
    return new Promise((resolve) => {
      const timer = this.timers.setTimeout(resolve, ms);
      command.wake = () => {
        this.timers.clearTimeout(timer);
        resolve();
      };
    });
  }

  /** `item`: a switch of src/catalog.js; `wanted`: 'on' | 'off'. */
  async run(client, item, wanted, deadline = this.monotonic() + TIMEOUTS.COMMAND) {
    const { path } = item;
    const before = this.running.get(path);
    if (before && wanted !== 'off') throw fail(T.command.busy);
    // The one replaced, or one just sent without confirmation, may still act.
    const late = before !== undefined || this.followUps.has(path);
    if (before) this.cut(before, T.command.replaced);
    this.timers.clearTimeout(this.followUps.get(path));
    this.followUps.delete(path);
    const command = { path, controller: new AbortController(), wake: null, end: null };
    this.running.set(path, command);
    const outcome = await this.send(client, item, wanted, deadline, command);
    if (command.end === null) {
      this.running.delete(path);
      this.endedAt.set(path, this.monotonic());
      if (outcome.uncertain || late) this.followUp(client, path);
    }
    const { text } = command.end ?? outcome;
    if (text === undefined) return;
    this.logger.warn(`Switch command: ${text.en}`);
    throw fail(text);
  }

  /** -> {} (done) | { text, uncertain } */
  async send(client, { path, boolean }, wanted, deadline, command) {
    const { signal } = command.controller;
    const on = wanted === 'on';
    let done = false;
    try {
      const answer = await client.put(
        path,
        boolean ? on : Number(on),
        deadline - this.monotonic(),
        signal,
      );
      done = answer?.done === true;
    } catch (err) {
      if (err?.maySent === false) return { text: T.command.notSent };
      if (REFUSALS[err?.status]) return { text: REFUSALS[err.status] };
      // A delay, a cut, a 429, a 5xx, an unknown code: it may have been done.
    }
    while (command.end === null && this.monotonic() < deadline) {
      const leaf = await this.readBack(client, path, deadline - this.monotonic(), command);
      if (leaf?.state === wanted) return {};
      // Said done, and the switch was already there: its date may be old.
      if (done && leaf?.value === wanted) return {};
      const left = deadline - this.monotonic();
      if (left <= TIMEOUTS.READ_BACK) break;
      if (command.end === null) await this.pause(command, TIMEOUTS.READ_BACK);
    }
    return { text: T.command.unconfirmed, uncertain: true };
  }

  /** Reads one switch and passes it on. -> { state, value (whatever its date) } or null */
  async readBack(client, path, timeout, command) {
    try {
      const { tree, serverNow } = await client.readPath(path, timeout, command.controller.signal);
      if (command.end !== null) return null;
      this.onRead(path, tree);
      return { state: readSwitch(tree, serverNow), value: switchState(tree.value) };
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
          const { generation } = this;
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
