// -----------------------------------------------------------------------------
// One bounded HTTP exchange with the Signal K server: whole duration, size of
// the body, abort. No redirect is followed. Over HTTPS the certificate is
// checked on the open connection BEFORE anything is sent: the usual check, or
// the exact SHA-256 fingerprint typed by the user. An error never holds a text
// of the answer.
// -----------------------------------------------------------------------------

import http from 'node:http';
import { isIP } from 'node:net';
import tls from 'node:tls';

/**
 * A failed exchange. `kind`:
 * - `network`, `timeout`, `aborted`: no answer, or cut;
 * - `certificate`: not the expected one, nothing sent (`fingerprint` seen);
 * - `size`: the answer is larger than its bound;
 * - `redirect`: 3xx, never followed;
 * - `unauthorized` (401, 403), `rate_limited` (429), `unavailable` (5xx),
 *   `http` (any other status): `status`, `retryAfter` in ms when given;
 * - `proxy`: 401 or 403 where Signal K asks nothing (src/client.js);
 * - `not_signalk`, `bad_response`: not the expected answer.
 * `maySent`: the request may have reached the server.
 */
export class SignalKError extends Error {
  constructor(kind, message, { status, retryAfter, fingerprint, maySent = true } = {}) {
    super(message);
    this.name = 'SignalKError';
    this.kind = kind;
    this.status = status;
    this.retryAfter = retryAfter;
    this.fingerprint = fingerprint;
    this.maySent = maySent;
  }
}

const NETWORK_REASONS = {
  ECONNREFUSED: 'connection refused',
  ECONNRESET: 'connection reset',
  EHOSTUNREACH: 'host unreachable',
  ENETUNREACH: 'network unreachable',
  ENOTFOUND: 'unknown host name',
  EAI_AGAIN: 'host name not resolved',
  ETIMEDOUT: 'connection timed out',
  EPIPE: 'connection closed',
};

/**
 * -> { status, headers, body (text) } whatever the status.
 * `address`: { scheme, host, port }; `path` is ours, never one of the server.
 */
export function exchange(
  address,
  path,
  { method = 'GET', headers = {}, body, timeout, maxBytes, signal, fingerprint = null },
) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let maySent = false;
    let socket = null;
    let req = null;
    let timer;
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      settle(value);
      // A complete answer too: one connection per request, none kept.
      req?.destroy();
      socket?.destroy();
    };
    const fail = (kind, message, extra) =>
      finish(reject, new SignalKError(kind, message, { maySent, ...extra }));
    const onAbort = () => fail('aborted', 'request aborted');
    const onError = (err) => fail('network', NETWORK_REASONS[err?.code] ?? 'network error');

    if (signal?.aborted) {
      fail('aborted', 'request aborted');
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(
      () => fail('timeout', `no answer within ${Math.max(1, Math.round(timeout / 1000))} s`),
      Math.max(1, timeout),
    );

    const send = (options) => {
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
      req = http.request(
        {
          host: address.host,
          port: address.port,
          path,
          method,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'gladys-signal-k',
            Connection: 'close',
            ...(payload ? { 'Content-Type': 'application/json' } : {}),
            ...(payload ? { 'Content-Length': payload.length } : {}),
            ...headers,
          },
          ...options,
        },
        (res) => {
          const chunks = [];
          let size = 0;
          res.on('data', (chunk) => {
            size += chunk.length;
            if (size > maxBytes) fail('size', 'answer too large');
            else chunks.push(chunk);
          });
          res.on('end', () => {
            if (!res.complete) {
              fail('network', 'answer cut');
              return;
            }
            finish(resolve, {
              status: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
          res.on('error', onError);
          res.on('aborted', () => fail('network', 'answer cut'));
        },
      );
      req.on('error', onError);
      if (!options.createConnection) {
        // Plain HTTP: before the TCP connection, nothing went out.
        req.on('socket', (s) => s.once('connect', () => (maySent = true)));
      }
      req.end(payload ?? undefined);
    };

    if (address.scheme !== 'https') {
      send({ agent: false });
      return;
    }
    socket = tls.connect({
      host: address.host,
      port: address.port,
      ...(isIP(address.host) ? {} : { servername: address.host }),
      // Checked just below, before anything is written.
      rejectUnauthorized: false,
    });
    socket.once('error', onError);
    const onClose = () => fail('network', 'connection closed');
    socket.once('close', onClose);
    socket.once('secureConnect', () => {
      if (settled) return;
      const seen = socket.getPeerCertificate()?.fingerprint256 ?? null;
      const trusted = fingerprint === null ? socket.authorized : seen === fingerprint;
      if (!trusted) {
        fail('certificate', 'certificate not trusted', { fingerprint: seen });
        return;
      }
      // From here on, the HTTP client tells a cut answer.
      socket.off('close', onClose);
      maySent = true;
      // No `agent: false` here: it would ignore the socket and open another, in clear.
      send({ defaultPort: 443, createConnection: () => socket });
    });
  });
}

/** Retry-After (seconds or an HTTP date) -> ms; undefined when absent or unreadable. */
export function parseRetryAfter(value, now) {
  if (typeof value !== 'string') return undefined;
  const raw = value.trim();
  if (/^\d{1,9}$/.test(raw)) return Number(raw) * 1000;
  const date = parseDate(raw);
  return date === undefined ? undefined : Math.max(0, date - now);
}

/** An HTTP date -> ms; undefined when absent or unreadable. */
export function parseDate(value) {
  if (typeof value !== 'string' || !/[A-Za-z]/.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** JSON text -> value, or undefined. Prototype keys dropped. */
export function parseJson(body) {
  try {
    return JSON.parse(body, (key, value) =>
      key === '__proto__' || key === 'constructor' || key === 'prototype' ? undefined : value,
    );
  } catch {
    return undefined;
  }
}

/** The error of an answer that is not a success, or undefined. */
export function statusError({ status, headers }, now) {
  if (status >= 200 && status < 300) return undefined;
  const extra = { status, retryAfter: parseRetryAfter(headers['retry-after'], now) };
  if (status >= 300 && status < 400) return new SignalKError('redirect', 'redirected', { status });
  if (status === 401 || status === 403) {
    return new SignalKError('unauthorized', `access refused (HTTP ${status})`, { status });
  }
  if (status === 429) return new SignalKError('rate_limited', 'too many requests', extra);
  if (status >= 500) return new SignalKError('unavailable', `server error (HTTP ${status})`, extra);
  return new SignalKError('http', `unexpected answer (HTTP ${status})`, { status });
}
