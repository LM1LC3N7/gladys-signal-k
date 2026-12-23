// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { DEFAULTS } from '../src/config.js';
import { ACTIONS, POSITIONS, READ_INTERVALS } from '../src/constants.js';
import { readVessel } from '../src/catalog.js';
import { buildDevice } from '../src/devices.js';
import { boat } from './helpers/boat.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const handlers = read('src/handlers.js');
const dockerfile = read('Dockerfile');

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, item] of node.entries()) yield* texts(item, `${path}[${i}]`);
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) yield* texts(value, `${path}.${key}`);
  }
}

const keys = (list) => (list ?? []).map((item) => item.key);
const fields = Object.fromEntries(manifest.config_schema.map((f) => [f.key, f]));
const SEMVER = /^\d+\.\d+\.\d+$/;

test('the store basics; version set by hand everywhere, never pinned', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.equal(manifest.gladys_version, '>=5.1.0', 'a range, never a pinned version');
  assert.match(manifest.version, SEMVER);
  for (const version of [pkg.version, lock.version, lock.packages[''].version]) {
    assert.equal(version, manifest.version);
  }
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.docker_image, `ghcr.io/lm1lc3n7/gladys-signal-k:${manifest.version}`);
  assert.equal(pkg.name, 'gladys-signal-k');
  assert.equal(lock.name, 'gladys-signal-k');
  assert.deepEqual(Object.keys(pkg.dependencies), ['@gladysassistant/integration-sdk']);
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
  assert.deepEqual(manifest.transports, ['local']);
  assert.equal(manifest.location, undefined, 'the houses of Gladys are never read');
  assert.equal(manifest.countries, undefined, 'any country');
  assert.equal(manifest.keywords, undefined);
  assert.deepEqual(manifest.categories, ['vehicles', 'energy', 'environment']);
  assert.ok(manifest.name.length >= 3 && manifest.name.length <= 30);
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    assert.ok(read(`docs/${lang}.md`).length >= 300, `docs/${lang}.md is too short for the store`);
  }
  assert.match(fields.intro.description.en, /Unofficial integration, not affiliated/);
  assert.match(fields.intro.description.fr, /non officielle, sans lien/);
  assert.match(read('docs/en.md'), /never been tested on a real boat/i);
  assert.match(read('docs/fr.md'), /jamais été testée sur un vrai bateau/i);
});

test('the license (no personal name) and the notices ship in the image', () => {
  const license = read('LICENSE');
  assert.match(license, /Apache License\s+Version 2\.0/);
  assert.match(license, /Copyright \[yyyy\] \[name of copyright owner\]/, 'the standard text');
  const notices = read('THIRD_PARTY_NOTICES.md');
  assert.match(notices, /Signal K/);
  assert.match(notices, /CC BY-SA/);
  assert.match(dockerfile, /COPY[^\n]*LICENSE[^\n]*THIRD_PARTY_NOTICES\.md/);
});

test('every text is bilingual', () => {
  for (const [path, text] of texts(manifest)) {
    assert.ok(text.en?.trim() && text.fr?.trim(), `${path} needs en and fr`);
  }
});

test('the configuration matches the code; one secret without default, no gladys_ key, never "encrypted"', () => {
  assert.deepEqual(keys(manifest.config_schema), [
    'intro',
    'address',
    'token',
    'certificate',
    'read_interval',
    'position',
    'switches',
  ]);
  for (const [key, value] of Object.entries(DEFAULTS)) {
    assert.equal(fields[key].default, value, key);
  }
  assert.deepEqual(
    fields.read_interval.options.map((o) => o.value),
    READ_INTERVALS,
  );
  assert.deepEqual(
    fields.position.options.map((o) => o.value),
    POSITIONS,
  );
  for (const field of manifest.config_schema) {
    assert.doesNotMatch(field.key, /^gladys_/i, field.key);
    assert.equal(field.type === 'secret', field.key === 'token', field.key);
    if (field.options) {
      const values = field.options.map((o) => o.value);
      assert.equal(new Set(values).size, values.length, `${field.key}: unique values`);
      for (const option of field.options) {
        assert.equal(typeof option.value, 'string');
        assert.ok(option.label.en && option.label.fr);
      }
    }
  }
  for (const key of ['address', 'token', 'certificate']) {
    assert.equal(fields[key].default, undefined, key);
    assert.ok(!(key in DEFAULTS), key);
  }
  assert.equal(fields.position.default, 'off');
  assert.equal(fields.switches.default, false);
  for (const [name, text] of [
    ['manifest', JSON.stringify(manifest)],
    ['docs/en.md', read('docs/en.md')],
    ['docs/fr.md', read('docs/fr.md')],
    ['README.md', read('README.md')],
  ]) {
    assert.doesNotMatch(text, /chiffr|encrypt/i, name);
  }
});

test('sections store nothing; links https', () => {
  for (const section of manifest.config_schema.filter((f) => f.type === 'section')) {
    assert.equal(section.required, undefined, section.key);
    assert.equal(section.default, undefined, section.key);
    assert.equal(section.placeholder, undefined, section.key);
    assert.ok(!(section.key in DEFAULTS), section.key);
    for (const link of section.links ?? []) assert.match(link.url, /^https:\/\//);
    for (const text of Object.values(section.description)) {
      assert.ok(text.length <= 1000, `${section.key}: ${text.length} characters`);
    }
  }
});

test('placeholders are multi-language objects', () => {
  for (const field of manifest.config_schema.filter((f) => f.placeholder !== undefined)) {
    assert.equal(typeof field.placeholder, 'object', field.key);
    assert.ok(field.placeholder.en && field.placeholder.fr, field.key);
  }
});

test('the keys of the manifest are the keys of the code, all registered', () => {
  assert.deepEqual(keys(manifest.actions).sort(), Object.values(ACTIONS).sort());
  for (const name of Object.keys(ACTIONS)) {
    assert.ok(handlers.includes(`onAction(ACTIONS.${name}`), name);
  }
  assert.ok(manifest.actions.every((a) => a.timeout_seconds >= 5 && a.timeout_seconds <= 120));
  assert.equal(manifest.scene_actions, undefined, 'no scene action');
  assert.equal(manifest.scene_triggers, undefined);
  assert.equal(manifest.widgets, undefined);
  for (const handler of ['onScanRequest(', 'onSetValue(', 'onConfigUpdated(']) {
    assert.ok(handlers.includes(handler), handler);
  }
});

/** Every feature of a boat that has them all. */
function everyFeature() {
  const gladys = createFakeGladys({ selector: 'signal-k' });
  const now = Date.now();
  const tree = boat(now);
  const { house } = tree.electrical.batteries;
  house.temperature = house.voltage;
  tree.electrical.alternators = tree.electrical.chargers;
  tree.propulsion.main.oilPressure = tree.propulsion.main.revolutions;
  tree.navigation.anchor = { currentRadius: tree.environment.depth.belowKeel };
  const things = readVessel(tree, { serverNow: now, positionDecimals: 4, switches: true });
  return things.flatMap((thing) =>
    buildDevice(gladys, 'vessel', thing).features.map((feature) => ({ thing, feature })),
  );
}

test('features: pairs and units of the core, never a Gladys switch', () => {
  // DEVICE_FEATURE_UNITS_BY_CATEGORY (server/utils/constants.js of the core).
  const allowed = {
    'speed-sensor/decimal': 'kilometer-per-hour',
    'angle-sensor/integer': undefined,
    'distance-sensor/decimal': 'm',
    'temperature-sensor/decimal': 'celsius',
    'device-temperature-sensor/decimal': 'celsius',
    'humidity-sensor/decimal': 'percent',
    'pressure-sensor/decimal': ['hPa', 'bar'],
    'energy-sensor/voltage': 'volt',
    'energy-sensor/current': 'ampere',
    'battery-storage/battery-level': 'percent',
    'duration/decimal': 'minutes',
    'energy-production-sensor/power': 'watt',
    'energy-production-sensor/daily-production': 'kilowatt-hour',
    'level-sensor/liquid-level-percent': 'percent',
    'unknown/unknown': undefined,
    'text/text': undefined,
    'text/select': undefined,
  };
  const core = new URL('../../../Gladys/server/utils/constants.js', import.meta.url);
  const byCategory = existsSync(core)
    ? createRequire(import.meta.url)(core.pathname).DEVICE_FEATURE_UNITS_BY_CATEGORY
    : null;
  const seen = new Set();
  for (const { thing, feature } of everyFeature()) {
    const pair = `${feature.category}/${feature.type}`;
    const label = `${thing.kind} ${feature.name}: ${pair} ${feature.unit}`;
    assert.ok(pair in allowed, label);
    assert.ok([allowed[pair]].flat().includes(feature.unit), label);
    if (byCategory && feature.unit) {
      assert.ok(byCategory[feature.category]?.includes(feature.unit), `${label} (core)`);
    }
    assert.ok(Number.isFinite(feature.min) && Number.isFinite(feature.max), label);
    const command = thing.kind === 'switch';
    assert.equal(feature.read_only, !command, label);
    assert.equal(feature.has_feedback, command, label);
    assert.equal(feature.keep_history, thing.kind !== 'position', label);
    assert.notEqual(feature.category, 'switch');
    assert.notEqual(feature.type, 'binary');
    seen.add(pair);
  }
  assert.deepEqual([...seen].sort(), Object.keys(allowed).sort(), 'every pair was tested');
});

test('supported_options: the rules of the core', () => {
  const core = new URL(
    '../../../Gladys/server/utils/normalizeSupportedOptions.js',
    import.meta.url,
  );
  const mod = existsSync(core) ? createRequire(import.meta.url)(core.pathname) : null;
  const normalize = typeof mod === 'function' ? mod : mod?.normalizeSupportedOptions;
  const lists = everyFeature()
    .map(({ feature }) => feature.supported_options)
    .filter(Boolean);
  assert.equal(lists.length, 2);
  for (const options of lists) {
    assert.deepEqual(
      options.map((o) => o.value),
      ['off', 'on'],
    );
    for (const option of options) {
      assert.deepEqual(Object.keys(option).sort(), ['label', 'value']);
      assert.equal(typeof option.label, 'string');
      assert.ok(option.label.length > 0 && option.label === option.label.trim());
    }
    if (typeof normalize === 'function') normalize(options, { allowStringValues: true });
  }
});
