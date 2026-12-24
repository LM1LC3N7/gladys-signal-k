// -----------------------------------------------------------------------------
// The persisted state (src/store.js) kept in memory. /data may be slow, or
// unreadable for a while: it is read on its own timer, one reading at a time,
// and nobody waits for it. What happened meanwhile wins over the file.
// -----------------------------------------------------------------------------

import { randomUUID } from 'node:crypto';
import { INTERVALS } from './constants.js';
import { normalizeBoats } from './identity.js';
import { isRefused, normalizeMemory, refusalOf } from './store.js';

export class Memory {
  constructor({ store, timers, logger, onReady }) {
    this.store = store;
    this.timers = timers;
    this.logger = logger;
    this.onReady = onReady;
    this.ready = false;
    this.busy = false;
    this.dirty = false;
    this.stopped = true;
    this.timer = null;
    this.id = null;
    this.refused = null;
    /** The boats already met; known once ready. */
    this.boats = [];
    /** Pending write, for stop(). */
    this.writing = Promise.resolve();
  }

  start() {
    this.stopped = false;
    this.work();
  }

  stop() {
    this.stopped = true;
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
    return this.writing;
  }

  /** The identifier of this integration in access requests. */
  get clientId() {
    if (this.id === null) {
      this.id = randomUUID();
      this.dirty = true;
      if (this.ready) this.work();
    }
    return this.id;
  }

  isRefused(address, token) {
    return isRefused(this.refused, address, token);
  }

  refuse(address, token) {
    this.refused = refusalOf(address, token);
    this.dirty = true;
    if (this.ready) this.work();
  }

  /** Only once ready: the boats of the file come first. */
  keepBoats(boats) {
    if (!this.ready || JSON.stringify(boats) === JSON.stringify(this.boats)) return;
    this.boats = boats;
    this.dirty = true;
    this.work();
  }

  /** Reads the file now, not at its next try. -> is it known? */
  async tryNow() {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
    if (!this.ready) await this.work();
    return this.ready;
  }

  /** Reads the file until it can, then writes what changed. */
  async work() {
    // A retry waits for its timer.
    if (this.busy || this.stopped || this.timer !== null) return;
    this.busy = true;
    let failed = false;
    try {
      if (!this.ready) await this.load();
      else if (this.dirty) await this.save();
    } catch (err) {
      failed = true;
      this.logger.warn(`Storage: ${err?.message ?? err}`);
    }
    this.busy = false;
    if (this.stopped) return;
    if (failed) {
      this.timer = this.timers.setTimeout(() => {
        this.timer = null;
        this.work();
      }, INTERVALS.MEMORY_RETRY_MS);
    } else if (this.dirty) {
      this.work();
    }
  }

  async load() {
    const raw = await this.store.load();
    if (raw?.corrupt) this.logger.warn('Storage: unreadable content, started again from nothing');
    const read = normalizeMemory(raw);
    if (this.id === null) this.id = read.clientId;
    if (this.refused === null) this.refused = read.refused;
    this.boats = normalizeBoats(raw?.boats);
    this.ready = true;
    if (raw?.clientId !== this.id || this.refused !== read.refused) this.dirty = true;
    if (!this.stopped) this.onReady();
  }

  async save() {
    this.dirty = false;
    const write = this.store.save({
      clientId: this.id,
      refused: this.refused,
      boats: this.boats,
    });
    this.writing = write.catch(() => {});
    try {
      await write;
    } catch {
      this.dirty = true;
      throw new Error('state file not written');
    }
  }
}
