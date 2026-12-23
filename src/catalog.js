// -----------------------------------------------------------------------------
// The vessel of a Signal K server -> the things shown in Gladys (pure).
//
// A leaf of the tree is `{ value, timestamp, $source, meta }`. A feature exists
// as soon as its leaf does, even without a value; its reading is `null` when
// the value is unknown or not current (see `readingOf`).
//
//   thing = { kind, id, name, features: Map(key -> { spec, reading }) }
//
// Left out on purpose: lifetime counters (engine hours, log), notifications,
// routes, other vessels.
// -----------------------------------------------------------------------------

import { FRESHNESS, LIMITS } from './constants.js';
import { QUANTITIES as Q, cleanText, switchState } from './convert.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isLeaf = (node) => isObject(node) && Object.hasOwn(node, 'value');

/** A path segment used in an external id. */
const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;

/** `a.b.c` in the tree, or undefined. */
export const at = (tree, path) =>
  path
    .split('.')
    .reduce(
      (node, key) => (isObject(node) && Object.hasOwn(node, key) ? node[key] : undefined),
      tree,
    );

/** The children of a group, sorted, without the leaves and the odd names. */
const groups = (node) =>
  isObject(node)
    ? Object.keys(node)
        .filter(
          (id) => SEGMENT.test(id) && id !== 'meta' && isObject(node[id]) && !isLeaf(node[id]),
        )
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    : [];

/** How long the value of a leaf stays the current one (ms). */
export function freshnessOf(leaf, fallback = FRESHNESS.DEFAULT) {
  const seconds = leaf.meta?.timeout;
  if (typeof seconds === 'number' && seconds > 0) {
    return Math.min(FRESHNESS.MAX, Math.max(FRESHNESS.MIN, seconds * 1000));
  }
  return seconds === 0 || leaf.meta?.updateContract === 'event' ? FRESHNESS.EVENT : fallback;
}

/**
 * Is the value of a leaf the current one? Its timestamp is compared to the
 * clock of the server; no timestamp, an old or a future one: no.
 */
export function isCurrent(leaf, serverNow, fallback) {
  const date = typeof leaf.timestamp === 'string' ? Date.parse(leaf.timestamp) : NaN;
  const age = serverNow - date;
  return age <= freshnessOf(leaf, fallback) && age >= -FRESHNESS.FUTURE;
}

/** The converted value of a leaf, null when unknown, not current or in another unit. */
function readingOf(leaf, serverNow, { si, convert }) {
  if (!isCurrent(leaf, serverNow)) return null;
  const units = leaf.meta?.units;
  if (si && typeof units === 'string' && units !== '' && units !== si) return null;
  return convert(leaf.value);
}

const TEXT = { convert: (value) => cleanText(value) };

// What a feature is in Gladys (src/devices.js turns `as` into category, type, unit).
const f = (key, name, path, as, quantity, more = {}) => ({
  key,
  name,
  path,
  as,
  quantity,
  ...more,
});

const NAVIGATION = [
  f('speed_over_ground', 'Speed over ground', 'navigation.speedOverGround', 'speed', Q.speed),
  f(
    'speed_through_water',
    'Speed through water',
    'navigation.speedThroughWater',
    'speed',
    Q.waterSpeed,
  ),
  f(
    'course_over_ground',
    'Course over ground (true)',
    'navigation.courseOverGroundTrue',
    'angle',
    Q.direction,
  ),
  f('heading_true', 'Heading (true)', 'navigation.headingTrue', 'angle', Q.direction),
  f('heading_magnetic', 'Heading (magnetic)', 'navigation.headingMagnetic', 'angle', Q.direction),
  f(
    'depth_below_surface',
    'Depth below surface',
    'environment.depth.belowSurface',
    'depth',
    Q.depth,
  ),
  f(
    'depth_below_transducer',
    'Depth below transducer',
    'environment.depth.belowTransducer',
    'depth',
    Q.depth,
  ),
  f('depth_below_keel', 'Depth below keel', 'environment.depth.belowKeel', 'depth', Q.depth),
  f('state', 'State', 'navigation.state', 'text', TEXT),
  f(
    'anchor_distance',
    'Distance to the anchor',
    'navigation.anchor.currentRadius',
    'distance',
    Q.distance,
  ),
];

const WEATHER = [
  f('temperature', 'Temperature', 'environment.outside.temperature', 'temperature', Q.celsius),
  f('humidity', 'Humidity', 'environment.outside.relativeHumidity', 'humidity', Q.percent, {
    // The name of older servers and plugins.
    fallback: 'environment.outside.humidity',
  }),
  f('pressure', 'Pressure', 'environment.outside.pressure', 'hectopascal', Q.hectopascal),
  f(
    'water_temperature',
    'Water temperature',
    'environment.water.temperature',
    'temperature',
    Q.celsius,
  ),
  f(
    'wind_speed_apparent',
    'Wind speed (apparent)',
    'environment.wind.speedApparent',
    'speed',
    Q.speed,
  ),
  f(
    'wind_angle_apparent',
    'Wind angle (apparent)',
    'environment.wind.angleApparent',
    'angle',
    Q.bowAngle,
  ),
  f('wind_speed_true', 'Wind speed (true)', 'environment.wind.speedTrue', 'speed', Q.speed),
  f(
    'wind_angle_true',
    'Wind angle (true, water)',
    'environment.wind.angleTrueWater',
    'angle',
    Q.bowAngle,
  ),
  f(
    'wind_direction_true',
    'Wind direction (true)',
    'environment.wind.directionTrue',
    'angle',
    Q.direction,
  ),
];

const ROOM = [
  f('temperature', 'Temperature', 'temperature', 'temperature', Q.celsius),
  f('humidity', 'Humidity', 'relativeHumidity', 'humidity', Q.percent, { fallback: 'humidity' }),
];

const VOLTAGE = f('voltage', 'Voltage', 'voltage', 'voltage', Q.volt);
const CURRENT = f('current', 'Current', 'current', 'current', Q.ampere);
const TEMPERATURE = f('temperature', 'Temperature', 'temperature', 'device_temperature', Q.celsius);

const BATTERY = [
  f('charge', 'State of charge', 'capacity.stateOfCharge', 'battery_level', Q.percent),
  VOLTAGE,
  CURRENT,
  TEMPERATURE,
  f('time_remaining', 'Time remaining', 'capacity.timeRemaining', 'minutes', Q.minutes),
];

const SOLAR = [
  f('power', 'Power', 'panelPower', 'production_power', Q.watt),
  f('yield_today', 'Production today', 'yieldToday', 'production_today', Q.kilowattHour),
  VOLTAGE,
  CURRENT,
];

const CHARGER = [
  VOLTAGE,
  CURRENT,
  TEMPERATURE,
  f('mode', 'Charging mode', 'chargingMode', 'text', TEXT),
];

const TANK = [f('level', 'Level', 'currentLevel', 'tank_level', Q.percent)];

const ENGINE = [
  f('state', 'State', 'state', 'text', TEXT),
  f('revolutions', 'Revolutions (rpm)', 'revolutions', 'number', Q.rpm),
  f('temperature', 'Temperature', 'temperature', 'device_temperature', Q.hotCelsius),
  f(
    'coolant_temperature',
    'Coolant temperature',
    'coolantTemperature',
    'device_temperature',
    Q.hotCelsius,
  ),
  f('oil_temperature', 'Oil temperature', 'oilTemperature', 'device_temperature', Q.hotCelsius),
  f(
    'exhaust_temperature',
    'Exhaust temperature',
    'exhaustTemperature',
    'device_temperature',
    Q.hotCelsius,
  ),
  f('oil_pressure', 'Oil pressure', 'oilPressure', 'bar', Q.bar),
  f('alternator_voltage', 'Alternator voltage', 'alternatorVoltage', 'voltage', Q.volt),
];

/** `freshWater` -> `Fresh water`. */
const words = (id) => {
  const text = id
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** The name the boat owner gave (a static leaf: its date says nothing), or null. */
const givenName = (node) =>
  cleanText(isLeaf(node?.name) ? node.name.value : null) ??
  cleanText(node?.meta?.displayName ?? node?.state?.meta?.displayName ?? null);

/** A thing from a list of features read under `node`, or null when none exists. */
function thing(kind, id, name, node, features, serverNow) {
  const found = new Map();
  for (const spec of features) {
    let leaf = at(node, spec.path);
    if (!isLeaf(leaf) && spec.fallback) leaf = at(node, spec.fallback);
    if (isLeaf(leaf)) {
      found.set(spec.key, { spec, reading: readingOf(leaf, serverNow, spec.quantity) });
    }
  }
  return found.size === 0 ? null : { kind, id, name, features: found };
}

const degreesOf = (decimals, max) => ({
  min: -max,
  max,
  convert: (value) =>
    typeof value === 'number' && Math.abs(value) <= max
      ? Number(value.toFixed(decimals)) + 0
      : null,
});

/** The position (an option), rounded before it leaves this function. */
function positionThing(tree, decimals, serverNow) {
  const leaf = at(tree, 'navigation.position');
  if (!isLeaf(leaf)) return null;
  const current = isCurrent(leaf, serverNow);
  const coordinate = (key, name, max) => {
    const quantity = degreesOf(decimals, max);
    return [
      key,
      {
        spec: { key, name, as: 'coordinate', quantity },
        reading: current ? quantity.convert(leaf.value?.[key]) : null,
      },
    ];
  };
  const features = new Map([
    coordinate('latitude', 'Latitude', 90),
    coordinate('longitude', 'Longitude', 180),
  ]);
  // Half a position is none.
  if ([...features.values()].some((x) => x.reading === null)) {
    for (const x of features.values()) x.reading = null;
  }
  return { kind: 'position', id: 'main', name: 'Boat position', features };
}

/** The writable switches: every `state` leaf under `electrical.switches`. */
function switchThings(tree, serverNow) {
  const found = [];
  const walk = (node, segments) => {
    const leaf = node.state;
    if (isLeaf(leaf) && segments.length > 0 && leaf.meta?.supportsPut === true) {
      const units = leaf.meta.units;
      if (units === undefined || units === 'bool' || typeof leaf.value === 'boolean') {
        const id = segments.join('.');
        found.push({
          kind: 'switch',
          id,
          name: `Switch: ${givenName(node) ?? segments.map(words).join(' ')}`,
          path: `electrical.switches.${id}.state`,
          boolean: typeof leaf.value === 'boolean',
          features: new Map([
            [
              'state',
              {
                spec: { key: 'state', name: 'State', as: 'switch' },
                reading: readSwitch(leaf, serverNow),
              },
            ],
          ]),
        });
      }
    }
    if (segments.length >= LIMITS.SWITCH_DEPTH) return;
    for (const id of groups(node)) walk(node[id], [...segments, id]);
  };
  const root = at(tree, 'electrical.switches');
  if (isObject(root)) walk(root, []);
  return found;
}

/**
 * 'on' | 'off' | null: the state of a switch leaf, when it is current. A switch
 * is sent when it changes, not on a rhythm: it stays current as long as an event.
 */
export const readSwitch = (leaf, serverNow) =>
  isLeaf(leaf) && isCurrent(leaf, serverNow, FRESHNESS.EVENT) ? switchState(leaf.value) : null;

/** The identifiers of the vessel (never logged): { uuid, mmsi }, or null without any. */
export function vesselIds(tree) {
  const idOf = (value) => {
    if (typeof value === 'string' && value.length > 0 && value.length <= 200) return value;
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  };
  const ids = { uuid: idOf(tree.uuid), mmsi: idOf(tree.mmsi) };
  return ids.uuid === null && ids.mmsi === null ? null : ids;
}

/** Everything shown in Gladys, in a fixed order, at most LIMITS.DEVICES things. */
export function readVessel(tree, { serverNow, positionDecimals = null, switches = false }) {
  const list = [
    thing('navigation', 'main', 'Boat navigation', tree, NAVIGATION, serverNow),
    thing('weather', 'main', 'Boat weather', tree, WEATHER, serverNow),
  ];
  if (positionDecimals !== null) list.push(positionThing(tree, positionDecimals, serverNow));

  /** One thing per child of a group: `Label: name`. */
  const each = (path, kind, label, features, prefix = '') => {
    const parent = at(tree, path);
    for (const id of groups(parent)) {
      const node = parent[id];
      const name = `${label}: ${givenName(node) ?? words(id)}`;
      list.push(thing(kind, `${prefix}${id}`, name, node, features, serverNow));
    }
  };
  each('electrical.batteries', 'battery', 'Battery', BATTERY);
  each('electrical.solar', 'solar', 'Solar', SOLAR);
  each('electrical.chargers', 'charger', 'Charger', CHARGER);
  each('electrical.alternators', 'alternator', 'Alternator', CHARGER);
  const tanks = at(tree, 'tanks');
  for (const type of groups(tanks)) {
    each(`tanks.${type}`, 'tank', `${words(type)} tank`, TANK, `${type}.`);
  }
  each('propulsion', 'engine', 'Engine', ENGINE);
  const inside = at(tree, 'environment.inside');
  list.push(thing('room', 'inside', 'Room: Inside', inside, ROOM, serverNow));
  each('environment.inside', 'room', 'Room', ROOM, 'inside.');
  if (switches) list.push(...switchThings(tree, serverNow));
  return list.filter(Boolean).slice(0, LIMITS.DEVICES);
}
