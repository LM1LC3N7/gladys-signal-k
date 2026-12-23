// -----------------------------------------------------------------------------
// Signal K gives SI units (K, rad, m/s, Pa, ratio, J, Hz, s): one conversion per
// quantity shown in Gladys. A value that is not a number, or out of a physical
// range, is unknown (null), never 0.
// -----------------------------------------------------------------------------

const round = (value, decimals) => {
  const result = Number(value.toFixed(decimals));
  return result === 0 ? 0 : result; // never -0
};

/** A conversion: SI unit expected, range (once converted), decimals. */
const quantity = (si, min, max, decimals, compute = (v) => v) => ({
  si,
  min,
  max,
  convert(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    const result = round(compute(value), decimals);
    return Number.isFinite(result) && result >= min && result <= max ? result : null;
  },
});

const degrees = (rad) => (rad * 180) / Math.PI;

export const QUANTITIES = Object.freeze({
  celsius: quantity('K', -80, 150, 1, (v) => v - 273.15),
  /** Engines and exhausts. */
  hotCelsius: quantity('K', -80, 1200, 1, (v) => v - 273.15),
  /** A direction or a heading: 0 to 359. */
  direction: {
    si: 'rad',
    min: 0,
    max: 359,
    convert(value) {
      // Two turns at most: more is not an angle in radians.
      if (typeof value !== 'number' || !(Math.abs(value) <= 4 * Math.PI)) return null;
      return ((Math.round(degrees(value)) % 360) + 360) % 360;
    },
  },
  /** An angle from the bow: -180 (port) to 180 (starboard). */
  bowAngle: {
    si: 'rad',
    min: -180,
    max: 180,
    convert(value) {
      if (typeof value !== 'number' || !(Math.abs(value) <= 4 * Math.PI)) return null;
      const angle = ((Math.round(degrees(value)) % 360) + 360) % 360;
      return angle > 180 ? angle - 360 : angle;
    },
  },
  speed: quantity('m/s', 0, 400, 1, (v) => v * 3.6),
  /** A paddle wheel may turn backwards. */
  waterSpeed: quantity('m/s', -100, 400, 1, (v) => v * 3.6),
  depth: quantity('m', -20, 12_000, 1),
  distance: quantity('m', 0, 100_000, 1),
  hectopascal: quantity('Pa', 800, 1100, 1, (v) => v / 100),
  bar: quantity('Pa', 0, 50, 2, (v) => v / 100_000),
  /** 0 to 100 %; a sensor slightly over full (up to 105 %) is full. */
  percent: {
    si: 'ratio',
    min: 0,
    max: 100,
    convert(value) {
      if (typeof value !== 'number' || !(value >= 0 && value <= 1.05)) return null;
      return round(Math.min(1, value) * 100, 1);
    },
  },
  volt: quantity('V', 0, 1000, 2),
  ampere: quantity('A', -5000, 5000, 1),
  watt: quantity('W', 0, 100_000, 0),
  kilowattHour: quantity('J', 0, 1000, 2, (v) => v / 3_600_000),
  minutes: quantity('s', 0, 525_600, 0, (v) => v / 60),
  rpm: quantity('Hz', 0, 30_000, 0, (v) => v * 60),
});

// Control characters, invisible direction marks, unassigned characters.
const UNPRINTABLE = /[\p{C}\u2028\u2029\ufffd]/gu;

/** A short printable text, or null. */
export function cleanText(value, max = 60) {
  if (typeof value !== 'string') return null;
  const text = value
    .slice(0, max * 4)
    .replace(UNPRINTABLE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text === '' ? null : [...text].slice(0, max).join('').trim();
}

/** A switch state: 0/1 or a boolean -> 'on' | 'off'; anything else is unknown. */
export const switchState = (value) =>
  value === 1 || value === true ? 'on' : value === 0 || value === false ? 'off' : null;
