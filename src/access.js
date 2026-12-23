// -----------------------------------------------------------------------------
// The access request of Signal K: one request per click, approved by the user
// on the server, then the token is fetched once. The request and the token live
// in memory only (the token then goes to the configuration of Gladys).
// -----------------------------------------------------------------------------

import { INTERVALS, LIMITS } from './constants.js';
import { T } from './i18n.js';

export const DESCRIPTION = 'Gladys Assistant';

/** The answer to a refused or lost request. */
function requestFailure(err) {
  if (err?.kind === 'certificate') return T.certificate(err.fingerprint);
  if (err?.maySent === false) return T.access.notSent;
  switch (err?.status) {
    case 400:
      return T.access.already;
    case 401:
    case 403:
      return T.access.disabled;
    case 404:
    case 405:
    case 501:
      return T.access.unsupported;
    case 429:
    case 503:
      return T.access.busy;
    default:
      return T.access.uncertain;
  }
}

export class AccessRequest {
  constructor({ timers, monotonic, logger, onApproved, onEnd }) {
    this.timers = timers;
    this.monotonic = monotonic;
    this.logger = logger;
    this.onApproved = onApproved;
    /** Denied or lost: the text to show. */
    this.onEnd = onEnd;
    this.timer = null;
    this.current = null;
  }

  get waiting() {
    return this.current !== null;
  }

  /** The click. -> the text shown under the button. */
  async start(client, { clientId, permissions }) {
    // Unless the server may have forgotten it: a new click asks again.
    if (this.current && this.current.errors === 0) return T.access.waiting;
    this.cancel();
    const request = { client, href: null, deadline: 0, errors: 0 };
    this.current = request;
    try {
      const { href } = await client.requestAccess({
        clientId,
        description: DESCRIPTION,
        permissions,
      });
      request.href = href;
    } catch (err) {
      if (this.current === request) this.current = null;
      this.logger.warn(`Access request failed: ${err?.message ?? err}`);
      return requestFailure(err);
    }
    if (this.current !== request) return T.access.uncertain;
    this.logger.info('Access request sent, waiting for the approval on the server');
    request.deadline = this.monotonic() + INTERVALS.ACCESS_MAX_MS;
    this.schedule(request, INTERVALS.ACCESS_POLL_MS);
    return T.access.sent;
  }

  cancel() {
    this.current = null;
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  schedule(request, delay) {
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      this.poll(request);
    }, delay);
  }

  async poll(request) {
    let answer;
    let delay = INTERVALS.ACCESS_POLL_MS;
    try {
      answer = await request.client.pollAccess(request.href);
      request.errors = 0;
    } catch (err) {
      // Forgotten by the server (restarted): it says 500, not 404, for a request
      // it does not know. Anything else is asked again.
      request.errors = err?.status === 500 ? request.errors + 1 : 0;
      const lost = err?.status === 404 || request.errors >= LIMITS.ACCESS_ERRORS;
      answer = { state: lost ? 'lost' : 'pending' };
      if (err?.retryAfter > delay) delay = Math.min(err.retryAfter, INTERVALS.PAUSE_MAX_MS);
    }
    if (this.current !== request) return;
    if (answer.state === 'pending') {
      if (this.monotonic() < request.deadline) {
        this.schedule(request, delay);
        return;
      }
      answer = { state: 'lost' };
    }
    this.current = null;
    this.logger.info(`Access request: ${answer.state}`);
    if (answer.state === 'approved') this.onApproved(answer.token);
    else this.onEnd(answer.state === 'denied' ? T.access.denied : T.access.lost);
  }
}
