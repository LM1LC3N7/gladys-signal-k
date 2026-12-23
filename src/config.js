// -----------------------------------------------------------------------------
// The configuration the user fills (manifest `config_schema`), normalized.
// -----------------------------------------------------------------------------

import { isIP } from 'node:net';
import { DEFAULT_PORT, LIMITS, POSITIONS, READ_INTERVALS } from './constants.js';

// Defaults: they MUST match the `default` values of the manifest.
export const DEFAULTS = Object.freeze({
  read_interval: '60',
  position: 'off',
  switches: false,
});

const text = (value) => (typeof value === 'string' ? value.trim() : '');

const HOSTNAME =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9])?)*\.?$/;

/** Addresses that are never one machine: any, broadcast, multicast. */
function isNeverAHost(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const first = Number(ip.split('.')[0]);
    return first === 0 || first >= 224;
  }
  if (v === 6) return ip === '::' || ip.startsWith('ff');
  return false;
}

/**
 * The server address: `host`, `host:port` (http, port 3000 without one),
 * `http://…` or `https://…` (the port of the scheme without one, as in a
 * browser). A path is refused, except `/` and the `/admin` and `/signalk`
 * pages one may copy from the browser.
 * -> { scheme, host, port } | { error: 'missing' | 'invalid' }.
 */
export function parseAddress(value) {
  const raw = text(value);
  if (!raw) return { error: 'missing' };
  if (raw.length > 300 || /[^\x21-\x7e]/.test(raw)) return { error: 'invalid' };
  const parts =
    /^(?:(https?):\/\/)?(\[[^\]]+\]|[^:/?#@[\]]+)(?::(\d{1,5}))?(\/(?:(?:admin|signalk)(?:\/.*)?)?)?$/i.exec(
      raw,
    );
  let scheme;
  let host;
  let portText;
  if (parts) {
    scheme = parts[1]?.toLowerCase();
    host = parts[2].toLowerCase();
    portText = parts[3];
    if (host.startsWith('[')) {
      host = host.slice(1, -1);
      if (isIP(host) !== 6) return { error: 'invalid' };
    }
  } else if (isIP(raw) === 6) {
    host = raw.toLowerCase();
  } else {
    return { error: 'invalid' };
  }
  if (isIP(host) === 0) {
    // Four numbers that are not an IPv4 address (999.1.1.1): a typing error.
    if (!HOSTNAME.test(host) || /^[0-9.]+$/.test(host)) return { error: 'invalid' };
  }
  if (isNeverAHost(host)) return { error: 'invalid' };
  const standard = scheme === 'https' ? 443 : scheme === 'http' ? 80 : DEFAULT_PORT;
  const port = portText === undefined ? standard : Number(portText);
  if (port < 1 || port > 65535) return { error: 'invalid' };
  return { scheme: scheme ?? 'http', host, port };
}

/** The address as text: the key of a refused token, and what the status shows. */
export const addressText = ({ scheme, host, port }) =>
  `${scheme}://${host.includes(':') ? `[${host}]` : host}:${port}`;

/** The token, without the `Bearer ` one may copy with it. */
export function parseToken(value) {
  const raw = text(value).replace(/^(?:bearer|jwt)\s+/i, '');
  if (!raw) return { token: null };
  if (raw.length > LIMITS.TOKEN_CHARS || !/^[\x21-\x7e]+$/.test(raw)) return { error: 'invalid' };
  return { token: raw };
}

/** A SHA-256 certificate fingerprint, with or without colons -> `AB:CD:…`. */
export function parseFingerprint(value) {
  const raw = text(value);
  if (!raw) return { fingerprint: null };
  const hex = raw.replace(/^sha-?256[:=\s]*/i, '').replace(/[:\s]/g, '');
  if (!/^[0-9a-f]{64}$/i.test(hex)) return { error: 'invalid' };
  return { fingerprint: hex.toUpperCase().match(/../g).join(':') };
}

export function normalizeConfig(raw) {
  raw = raw ?? {};
  const pick = (key, list) => (list.includes(String(raw[key])) ? String(raw[key]) : DEFAULTS[key]);
  const address = parseAddress(raw.address);
  const token = parseToken(raw.token);
  const certificate = parseFingerprint(raw.certificate);
  const position = pick('position', POSITIONS);
  return {
    address: address.error ? null : address,
    error: address.error
      ? `address_${address.error}`
      : token.error
        ? 'token_invalid'
        : certificate.error
          ? 'certificate_invalid'
          : null,
    token: token.token ?? null,
    fingerprint: certificate.fingerprint ?? null,
    intervalMs: Number(pick('read_interval', READ_INTERVALS)) * 1000,
    /** null: the position is never read; else the decimals kept. */
    positionDecimals: position === 'off' ? null : Number(position),
    switches: raw.switches === true,
  };
}

const sameAddress = (a, b) =>
  Boolean(a?.address && b?.address) && addressText(a.address) === addressText(b.address);

/** Same server, same credentials: a saved form does not read the server again. */
export const sameTarget = (a, b) =>
  sameAddress(a, b) && a.token === b.token && a.fingerprint === b.fingerprint;
