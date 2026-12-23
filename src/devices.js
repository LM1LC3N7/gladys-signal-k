// -----------------------------------------------------------------------------
// The things of src/catalog.js -> Gladys devices and states (pure).
//
//   `ext:<selector>:<kind>:<vessel>-<id>`: the vessel is a digest of the
//   first identifier known of the boat (12 hexadecimal digits, src/identity.js),
//   so another address or identifier keeps the same devices; the id is the name of the thing in the
//   Signal K tree (`house`, `fuel.0`, `bank.10.1`). Fixed forever.
//
// A device published again never loses a feature: the features of the device
// created in Gladys (`gladys.devices`) are added back when it lacks them.
// -----------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
  DEVICE_FEATURE_UNITS as U,
} from '@gladysassistant/integration-sdk';
import { SWITCH_OPTIONS } from './constants.js';

/** The key of a boat. */
export const vesselKey = (id) =>
  createHash('sha256').update(`gladys-signal-k:vessel:${id}`).digest('hex').slice(0, 12);

export const thingIds = (gladys, vessel, { kind, id }) =>
  gladys.externalIds(kind, `${vessel}-${id}`);

const SENSOR = T.SENSOR;

// `as` of a feature -> its place in Gladys. Without `unit`: Gladys has none
// for it (angles in degrees, rpm). `history: false`: none by default.
const PLACES = {
  speed: { category: C.SPEED_SENSOR, type: SENSOR.DECIMAL, unit: U.KILOMETER_PER_HOUR },
  angle: { category: C.ANGLE_SENSOR, type: SENSOR.INTEGER },
  depth: { category: C.DISTANCE_SENSOR, type: SENSOR.DECIMAL, unit: U.M },
  distance: { category: C.DISTANCE_SENSOR, type: SENSOR.DECIMAL, unit: U.M },
  temperature: { category: C.TEMPERATURE_SENSOR, type: SENSOR.DECIMAL, unit: U.CELSIUS },
  device_temperature: {
    category: C.DEVICE_TEMPERATURE_SENSOR,
    type: SENSOR.DECIMAL,
    unit: U.CELSIUS,
  },
  humidity: { category: C.HUMIDITY_SENSOR, type: SENSOR.DECIMAL, unit: U.PERCENT },
  hectopascal: { category: C.PRESSURE_SENSOR, type: SENSOR.DECIMAL, unit: U.HECTO_PASCAL },
  bar: { category: C.PRESSURE_SENSOR, type: SENSOR.DECIMAL, unit: U.BAR },
  voltage: { category: C.ENERGY_SENSOR, type: T.ENERGY_SENSOR.VOLTAGE, unit: U.VOLT },
  current: { category: C.ENERGY_SENSOR, type: T.ENERGY_SENSOR.CURRENT, unit: U.AMPERE },
  battery_level: {
    category: C.BATTERY_STORAGE,
    type: T.BATTERY_STORAGE.BATTERY_LEVEL,
    unit: U.PERCENT,
  },
  minutes: { category: C.DURATION, type: T.DURATION.DECIMAL, unit: U.MINUTES },
  production_power: {
    category: C.ENERGY_PRODUCTION_SENSOR,
    type: T.ENERGY_PRODUCTION_SENSOR.POWER,
    unit: U.WATT,
  },
  production_today: {
    category: C.ENERGY_PRODUCTION_SENSOR,
    type: T.ENERGY_PRODUCTION_SENSOR.DAILY_PRODUCTION,
    unit: U.KILOWATT_HOUR,
  },
  tank_level: {
    category: C.LEVEL_SENSOR,
    type: T.LEVEL_SENSOR.LIQUID_LEVEL_PERCENT,
    unit: U.PERCENT,
  },
  number: { category: C.UNKNOWN, type: T.UNKNOWN.UNKNOWN },
  coordinate: { category: C.UNKNOWN, type: T.UNKNOWN.UNKNOWN, history: false },
  text: { category: C.TEXT, type: T.TEXT.TEXT, min: 0, max: 0 },
  // A switch of a boat may drive a pump: a list, never a Gladys switch that
  // "turn everything off" scenes and voice commands would find.
  switch: {
    category: C.TEXT,
    type: T.TEXT.SELECT,
    min: 0,
    max: 0,
    read_only: false,
    has_feedback: true,
    supported_options: SWITCH_OPTIONS,
  },
};

function buildFeature(ids, { key, name, as, quantity }) {
  const { history = true, supported_options: options, ...place } = PLACES[as];
  return {
    name,
    external_id: ids.feature(key),
    read_only: true,
    has_feedback: false,
    keep_history: history,
    min: quantity?.min,
    max: quantity?.max,
    ...place,
    ...(options ? { supported_options: options.map((o) => ({ ...o })) } : {}),
  };
}

/** `device`, plus the features only `before` has, appended (never fewer). */
export function mergeDevice(before, device) {
  const known = new Set(device.features.map((x) => x.external_id));
  const extra = (before?.features ?? []).filter(
    (x) => typeof x?.external_id === 'string' && !known.has(x.external_id),
  );
  return extra.length === 0 ? device : { ...device, features: [...device.features, ...extra] };
}

export function buildDevice(gladys, vessel, thing) {
  const ids = thingIds(gladys, vessel, thing);
  const created = (gladys.devices ?? []).find((d) => d?.external_id === ids.device);
  return mergeDevice(created, {
    name: thing.name,
    external_id: ids.device,
    model: 'Signal K',
    should_poll: false,
    features: [...thing.features.values()].map(({ spec }) => buildFeature(ids, spec)),
  });
}

/** The state of a feature: a text or a number. */
const stateOf = (externalId, reading) =>
  typeof reading === 'string'
    ? { device_feature_external_id: externalId, text: reading }
    : { device_feature_external_id: externalId, state: reading };

/** The states of the known readings of a thing, for the features Gladys has. */
export function buildStates(gladys, vessel, thing) {
  const ids = thingIds(gladys, vessel, thing);
  const created = (gladys.devices ?? []).find((d) => d?.external_id === ids.device);
  const known = new Set((created?.features ?? []).map((x) => x?.external_id));
  const states = [];
  for (const [key, { reading }] of thing.features) {
    const externalId = ids.feature(key);
    if (reading !== null && known.has(externalId)) states.push(stateOf(externalId, reading));
  }
  return states;
}
