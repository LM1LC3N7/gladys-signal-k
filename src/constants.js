// -----------------------------------------------------------------------------
// Keys, limits and timings. The manifest keys and the external id shapes are
// stored in user devices and scenes: never rename them (test/manifest.test.js
// ties them to the manifest).
// -----------------------------------------------------------------------------

export const ACTIONS = Object.freeze({
  TEST: 'test_connection',
  REQUEST_ACCESS: 'request_access',
  SAME_BOAT: 'same_boat',
});

/** The HTTP port of a Signal K server, for an address without scheme nor port. */
export const DEFAULT_PORT = 3000;

/** Seconds between two readings (the manifest choices). */
export const READ_INTERVALS = Object.freeze(['30', '60', '300', '900']);

/** The position option: off, or the decimals kept on the latitude and longitude. */
export const POSITIONS = Object.freeze(['off', '4', '3', '2']);

export const PATHS = Object.freeze({
  DISCOVERY: '/signalk',
  SELF: '/signalk/v1/api/vessels/self',
  ACCESS_REQUESTS: '/signalk/v1/access/requests',
});

export const LIMITS = Object.freeze({
  /** The whole vessel (about 115 KB on the public demo server). */
  SELF_BYTES: 4 * 1024 * 1024,
  /** Any other answer. */
  SMALL_BYTES: 64 * 1024,
  /** Devices made of one vessel. */
  DEVICES: 100,
  /** Answers 500 in a row to an access request: the server no longer knows it. */
  ACCESS_ERRORS: 3,
  /** Boats remembered in /data. */
  BOATS: 10,
  /** States sent per reading, and per minute (Gladys takes 300 per minute). */
  STATES_PER_ROUND: 120,
  STATES_PER_MINUTE: 240,
  /** A text of the server (name, state) shown in Gladys. */
  TEXT_CHARS: 60,
  TOKEN_CHARS: 4096,
  /** Depth of a switch under `electrical.switches`. */
  SWITCH_DEPTH: 5,
});

export const TIMEOUTS = Object.freeze({
  /** Whole exchanges, body included. */
  DISCOVERY: 8_000,
  SELF: 15_000,
  ACCESS: 8_000,
  /** A command, its reading back included: Gladys waits about 5 s. */
  COMMAND: 3_400,
  /** "Off" before any reading: the part of COMMAND the reading of the boat may take. */
  FIRST_READING: 1_800,
  /** The first try of the identity proof, which must leave time for a second one. */
  PROOF: 700,
  /** Between two readings back of a command. */
  READ_BACK: 300,
  /** stop() never waits longer for a pending status or file. */
  STOP: 1_000,
});

export const INTERVALS = Object.freeze({
  /** A failed reading is tried again after this, doubling (never sooner than the interval). */
  RETRY_MIN_MS: 30_000,
  RETRY_MAX_MS: 5 * 60_000,
  /** Longest Retry-After obeyed. */
  PAUSE_MAX_MS: 3600_000,
  /** No token and the server wants one: asked again this slowly. */
  NO_ACCESS_MS: 5 * 60_000,
  /** getConfig() failed: read again after this, doubling. */
  CONFIG_RETRY_MIN_MS: 10_000,
  CONFIG_RETRY_MAX_MS: 5 * 60_000,
  /** /data slow or unreadable: read again after this. */
  MEMORY_RETRY_MS: 10_000,
  /** The answer to an access request: asked this often, this long (the server forgets after 1 h). */
  ACCESS_POLL_MS: 10_000,
  ACCESS_MAX_MS: 3600_000,
  /** A granted token Gladys could not store: offered again after this. */
  TOKEN_SAVE_RETRY_MS: 30_000,
  /** An uncertain command: its switch is read once more after this. */
  FOLLOW_UP_MS: 5_000,
  /** The test button reads the server at most this often. */
  TEST_GAP_MS: 10_000,
  /** An unchanged value is published again once this old. */
  HEARTBEAT_MS: 3600_000,
});

/** How old a value may be and still be the current one (ms). */
export const FRESHNESS = Object.freeze({
  /** Bounds of the `meta.timeout` a server gives. */
  MIN: 60_000,
  MAX: 3600_000,
  /** Without `meta.timeout`. */
  DEFAULT: 10 * 60_000,
  /** `updateContract: event` or `timeout: 0`: the server sends it on change only. */
  EVENT: 3600_000,
  /** A date further in the future than this is not trusted. */
  FUTURE: 2 * 60_000,
});

export const SWITCH_OPTIONS = Object.freeze([
  Object.freeze({ value: 'off', label: 'Off' }),
  Object.freeze({ value: 'on', label: 'On' }),
]);
