// -----------------------------------------------------------------------------
// Which boat is it? (pure) The key of a boat is in the external ids of its
// devices: it never changes, while the identifiers a server gives do. Saving an
// MMSI in a Signal K server removes its `uuid`, for example.
//
// So the boats already met are kept in /data, one entry each:
//   { key, address, salt, uuid, mmsi, token, maybe }
// `uuid`, `mmsi`: salted marks of the identifiers seen (null: never seen);
// `token`: truncated salted mark of the token that read it last;
// `maybe`: the key of the boat it may be under a new identifier (the user tells).
//
// Same boat: the same uuid, or the same MMSI when one side has no uuid. Being at
// the same address is not enough: two boats are never merged on a guess.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import { LIMITS } from './constants.js';
import { vesselKey } from './devices.js';
import { markOf } from './store.js';

const KINDS = ['uuid', 'mmsi'];

const idMark = (salt, kind, id) =>
  createHash('sha256').update(`${salt}\n${kind}:${id}`).digest('hex').slice(0, 16);

/** The key of a boat never met: from its uuid, else its MMSI. */
export const newKey = (ids) => vesselKey(ids.uuid ?? ids.mmsi);

/** The boats of the devices created in Gladys. */
export function createdKeys(devices) {
  const keys = (devices ?? []).map((d) => /:([0-9a-f]{12})-/.exec(d?.external_id ?? '')?.[1]);
  return new Set(keys.filter(Boolean));
}

/** The same uuid; when one side has none, the same MMSI. */
function agrees(entry, ids) {
  const kind = KINDS.find((k) => entry[k] !== null && ids[k] !== null);
  return kind !== undefined && entry[kind] === idMark(entry.salt, kind, ids[kind]);
}

/** The key of a boat already met, or null. `created`: see createdKeys(). */
export function knownKey(entries, ids, { address, created }) {
  const rank = (e) => (e.address === address ? 2 : 0) + (created.has(e.key) ? 1 : 0);
  const [met] = entries.filter((e) => agrees(e, ids)).sort((a, b) => rank(b) - rank(a));
  if (met) return met.key;
  // /data was lost: the devices in Gladys still tell. A key held by an entry
  // that does not agree is the one of another boat.
  const own = KINDS.filter((kind) => ids[kind] !== null).map((kind) => vesselKey(ids[kind]));
  return own.find((key) => created.has(key) && !entries.some((e) => e.key === key)) ?? null;
}

/**
 * The last boat met at this address, when it may be this one: { entry, silent }
 * or null. Two different uuids are two boats. `silent`: no identifier of one side
 * contradicts the other (one gave a uuid only, the other an MMSI only); else the
 * MMSI differs (corrected, or another boat): only the user can tell.
 */
export function suspectOf(entries, ids, address) {
  const entry = entries.find((e) => e.address === address);
  if (!entry || (entry.uuid !== null && ids.uuid !== null)) return null;
  return { entry, silent: entry.mmsi === null || ids.mmsi === null };
}

/** Was the boat of this entry read last with this token? */
export const readWith = (entry, token) =>
  token !== null && entry.token !== null && entry.token === markOf(entry.salt, token);

/** The entries once a boat is read: its identifiers learnt, first of the list. */
export function learn(entries, key, ids, { address, token, maybe = null }) {
  const before = entries.find((e) => e.key === key);
  const salt = before?.salt ?? randomBytes(8).toString('hex');
  const markOfId = (kind) =>
    ids[kind] === null ? (before?.[kind] ?? null) : idMark(salt, kind, ids[kind]);
  const entry = {
    key,
    address,
    salt,
    uuid: markOfId('uuid'),
    mmsi: markOfId('mmsi'),
    token: token === null ? null : markOf(salt, token),
    maybe: before ? before.maybe : maybe,
  };
  return [entry, ...entries.filter((e) => e.key !== key)].slice(0, LIMITS.BOATS);
}

const HEX = (length) => new RegExp(`^[0-9a-f]{${length}}$`);
const [KEY, MARK] = [HEX(12), HEX(16)];

/** The entries of the file; an unexpected one is dropped. */
export function normalizeBoats(raw) {
  if (!Array.isArray(raw)) return [];
  const markOrNull = (v) => v === null || MARK.test(v);
  return raw
    .filter(
      (e) =>
        KEY.test(e?.key) &&
        typeof e.address === 'string' &&
        e.address.length <= 300 &&
        MARK.test(e.salt) &&
        markOrNull(e.uuid) &&
        markOrNull(e.mmsi) &&
        (e.token === null || (Number.isInteger(e.token) && e.token >= 0 && e.token < 65536)) &&
        (e.maybe === null || KEY.test(e.maybe)),
    )
    .slice(0, LIMITS.BOATS)
    .map(({ key, address, salt, uuid, mmsi, token, maybe }) => ({
      key,
      address,
      salt,
      uuid,
      mmsi,
      token,
      maybe,
    }));
}
