// -----------------------------------------------------------------------------
// The Signal K HTTP API (specification 1.x), one method per request. Fixed
// paths only: an address given by the server is never called, except the path
// of an access request, checked first.
// -----------------------------------------------------------------------------

import { LIMITS, PATHS, TIMEOUTS } from './constants.js';
import { cleanText } from './convert.js';
import { SignalKError, exchange, parseDate, parseJson, statusError } from './http.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The path of an access request: ours, plus one identifier. */
const ACCESS_HREF = /^\/signalk\/v1\/(?:access\/)?requests\/[A-Za-z0-9-]{1,100}$/;

/** `a.b.c` -> `/signalk/v1/api/vessels/self/a/b/c`. */
const pathUrl = (path) => `${PATHS.SELF}/${path.split('.').map(encodeURIComponent).join('/')}`;

export class SignalKClient {
  constructor({
    address,
    token = null,
    fingerprint = null,
    signal,
    now = Date.now,
    send = exchange,
  }) {
    this.address = address;
    this.token = token;
    this.fingerprint = fingerprint;
    this.signal = signal;
    this.now = now;
    this.send = send;
  }

  async request(path, { auth = true, signal, ...options }) {
    const signals = [this.signal, signal].filter(Boolean);
    const headers = auth && this.token ? { Authorization: `Bearer ${this.token}` } : {};
    return this.send(this.address, path, {
      timeout: TIMEOUTS.DISCOVERY,
      maxBytes: LIMITS.SMALL_BYTES,
      signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
      fingerprint: this.fingerprint,
      ...options,
      headers,
    });
  }

  /** Is it a Signal K server? Asked without the token. -> { version } */
  async discover() {
    const answer = await this.request(PATHS.DISCOVERY, { auth: false });
    const error = statusError(answer, this.now());
    if (error && ['redirect', 'rate_limited', 'unavailable'].includes(error.kind)) throw error;
    if (error?.kind === 'unauthorized') {
      // Signal K itself never protects this page, and it got no token to refuse.
      throw new SignalKError('proxy', `access refused on ${PATHS.DISCOVERY}`, {
        status: error.status,
      });
    }
    const data = parseJson(answer.body);
    if (error || !isObject(data) || !isObject(data.endpoints?.v1)) {
      throw new SignalKError('not_signalk', 'not a Signal K server');
    }
    return { version: cleanText(data.server?.version, 20) };
  }

  /**
   * The whole vessel of the server. -> { tree, serverNow }: the clock of the
   * server (its Date header), the only one its timestamps are compared to.
   */
  async readSelf() {
    const answer = await this.request(PATHS.SELF, {
      timeout: TIMEOUTS.SELF,
      maxBytes: LIMITS.SELF_BYTES,
    });
    return this.readTree(answer);
  }

  /**
   * Does the server refuse to show the vessel without a token? Then a token it
   * accepts is really one of its own. Throws when it cannot tell now.
   */
  async refusesAnonymous(timeout = TIMEOUTS.DISCOVERY) {
    try {
      const answer = await this.request(PATHS.SELF, { auth: false, timeout });
      const error = statusError(answer, this.now());
      if (error) throw error;
    } catch (err) {
      if (err?.kind === 'unauthorized') return true;
      if (!['size', 'redirect', 'http'].includes(err?.kind)) throw err;
    }
    return false;
  }

  /** One value of the vessel. -> { tree (the leaf), serverNow } */
  async readPath(path, timeout, signal) {
    return this.readTree(await this.request(pathUrl(path), { timeout, signal }));
  }

  readTree(answer) {
    const now = this.now();
    const error = statusError(answer, now);
    if (error) throw error;
    const tree = answer.status === 200 ? parseJson(answer.body) : undefined;
    if (!isObject(tree)) throw new SignalKError('bad_response', 'unreadable answer');
    return { tree, serverNow: parseDate(answer.headers.date) ?? now };
  }

  /**
   * Asks the server to write a value. Resolves when it took the request:
   * { done } is true when it says it is completed (not only pending). Only a
   * reading back tells the result.
   */
  async put(path, value, timeout, signal) {
    const answer = await this.request(pathUrl(path), {
      method: 'PUT',
      body: { value },
      timeout,
      signal,
    });
    const error = statusError(answer, this.now());
    if (error) throw error;
    // A plain handler answers 200 with the real code inside.
    const data = parseJson(answer.body);
    const code = data?.statusCode;
    const inner = Number.isInteger(code)
      ? statusError({ status: code, headers: {} }, 0)
      : undefined;
    if (inner) throw inner;
    return { done: answer.status === 200 && data?.state === 'COMPLETED' };
  }

  /** Asks for an access, without any token. -> { href } */
  async requestAccess({ clientId, description, permissions }) {
    const answer = await this.request(PATHS.ACCESS_REQUESTS, {
      auth: false,
      method: 'POST',
      body: { clientId, description, permissions },
      timeout: TIMEOUTS.ACCESS,
    });
    const error = statusError(answer, this.now());
    if (error) throw error;
    const href = parseJson(answer.body)?.href;
    if (typeof href !== 'string' || !ACCESS_HREF.test(href)) {
      throw new SignalKError('bad_response', 'unreadable answer');
    }
    return { href };
  }

  /** -> { state: 'pending' | 'approved' | 'denied', token? } */
  async pollAccess(href) {
    const answer = await this.request(href, { auth: false, timeout: TIMEOUTS.ACCESS });
    const error = statusError(answer, this.now());
    if (error) throw error;
    const data = parseJson(answer.body);
    if (data?.state === 'PENDING') return { state: 'pending' };
    if (data?.state !== 'COMPLETED') {
      throw new SignalKError('bad_response', 'unreadable answer');
    }
    const { permission, token } = data.accessRequest ?? {};
    if (
      permission === 'APPROVED' &&
      typeof token === 'string' &&
      token.length <= LIMITS.TOKEN_CHARS &&
      /^[\x21-\x7e]+$/.test(token)
    ) {
      return { state: 'approved', token };
    }
    return { state: 'denied' };
  }
}
