// Shared constants, balance values and settings schema for WickSumo.
// Used by the browser client, the multiplayer server and the headless simulator.

export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
export const SUBSTEPS = 2;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;
export const BASE_APOTHEM = 11; // "1x" arena, roughly the size of the original Sumo ring
export const GRAVITY = 34;
export const POLY_SIDES = 8;
export const HEX_SIZE = 1.75; // circumradius of a floor hexagon (hex arena)

export const COLORS = [
  { id: 'cyan', name: 'Cyan', hex: '#22e5ff' },
  { id: 'magenta', name: 'Magenta', hex: '#ff3fd8' },
  { id: 'gold', name: 'Gold', hex: '#ffc83d' },
  { id: 'lime', name: 'Lime', hex: '#8cff4a' },
  { id: 'coral', name: 'Coral', hex: '#ff6b5a' },
  { id: 'violet', name: 'Violet', hex: '#9b6bff' },
  { id: 'azure', name: 'Azure', hex: '#3d8bff' },
  { id: 'mint', name: 'Mint', hex: '#3dffb0' },
  { id: 'orange', name: 'Orange', hex: '#ff9a2e' },
  { id: 'rose', name: 'Rose', hex: '#ff4f8b' },
  { id: 'ice', name: 'Ice', hex: '#d6ecff' },
  { id: 'obsidian', name: 'Obsidian', hex: '#5b6185' },
];
export const COLOR_IDS = COLORS.map((c) => c.id);
export function sanitizeColor(value) {
  if (typeof value !== 'string') return null;
  if (COLOR_IDS.includes(value)) return value;
  if (value.length !== 7 || !/^#[0-9a-f]{6}$/i.test(value)) return null;
  const hex = value.toLowerCase();
  const preset = COLORS.find((c) => c.hex === hex);
  return preset ? preset.id : hex;
}

export function colorHex(id) {
  const color = sanitizeColor(id);
  const c = COLORS.find((k) => k.id === color);
  return c ? c.hex : color || '#ffffff';
}

export const WEIGHT_STEPS = 7;
export const WEIGHT_NAMES = ['Feather', 'Swift', 'Nimble', 'Balanced', 'Sturdy', 'Heavy', 'Titan'];
export const DEFAULT_WEIGHT = 3;

// Balance table. Values at the two extremes of the weight scale, interpolated in between.
// Tuned with sim/balance.js (see README "Balance").
export const BAL = {
  massLight: 0.78,
  massHeavy: 1.5,
  radiusLight: 0.9,
  radiusHeavy: 1.24,
  speedLight: 12.6,
  speedHeavy: 9.1,
  dragLight: 2.0,
  dragHeavy: 1.5,
  speedCurve: 1.0, // exponent applied to the weight fraction for speed interpolation
  // Per-class top-speed multipliers found by `node sim/balance.js --mode autobal` (equalises win rates).
  speedAdj: [1.028, 1.004, 0.99, 0.988, 0.985, 0.999, 1.02],
  restitution: 0.88,
  kb0: 0.6, // knockback multiplier at 0% damage
  kb1: 0.8, // added knockback per 100% damage (50% => 1.0x)
  dmgPerSpeed: 1.05, // damage % per unit of impact speed
  dmgMinImpact: 2.2,
  hexDrain: 0.45, // tile integrity drained per second per unit of mass standing on it
  hexRegen: 0.35,
  // Dash boost scale at the light/heavy ends (keeps dash momentum comparable across classes).
  dashAdjLight: 1.15,
  dashAdjHeavy: 0.85,
  dashCdLight: 0.85, // dash cooldown multiplier at the light/heavy ends
  dashCdHeavy: 1.35,
  dashMassBlend: 1, // 0 = dash rams use the normal mass ratio for damage, 1 = ignore mass
};

export const TUNE = {
  maxDamage: 300,
  fixedDamage: 50,
  campDist: 2.4,
  campGrace: 2.5,
  campRate: 6, // % per second while camping
  campMinRoom: 7, // camping only counts while the arena still has room
  botIdleTime: 8, // half-strength attention after this long without combat
  botFocusTime: 10, // pursuit interest fades gradually after engagement
  botIdleDamage: 15,
  botIdleDamageGap: 25,
  // Standing near the middle of the floor slowly lowers damage: full rate dead centre, fading to zero at centerFrac.
  centerHeal: 7.5, // % per second at the very centre
  centerFrac: 0.4, // fraction of the way from the edge to the centre where healing starts
  // Two balls closing on each other within this speed difference clash: neither is the attacker, nobody takes damage.
  clashMargin: 0.5,
  koCreditWindow: 5,
  respawnDelay: 1.6,
  spawnProtect: 1.5,
  spawnProtectKb: 0.35,
  fallTime: 1.1,
  entrySpeedTime: 0.62,
  entryHeight: 2.4,
  aimDrag: 4.5,
  // Baba Yaga
  bySpeedMult: 3,
  byDamage: 30,
  byImpact: 2.5, // a Baba Yaga hit shoves its victim this many times as hard as a fully charged Dash ram
  byMinAim: 0.3,
  byMaxAim: 3,
  byHoldTime: 15,
  byDashMax: 3,
  byFirstSpawn: [14, 24], // seconds; divided by the Baba Yaga frequency setting
  byRespawn: [20, 34], // seconds; divided by the Baba Yaga frequency setting (4x => roughly every 7s)
  byLifetime: 12,
  byPickupRadius: 0.9,
  // Dash (hold to charge, release to launch; speed/damage/charge settings and cooldown are lobby settings)
  dashCharge: 0.2, // minimum charge: a tap still waits this long before launching (counts toward the charge time)
  dashAimTurn: 2.2, // rad/s the dash aim can swing while charging (the Baba Yaga aim is instant)
  dashChargeCurve: 1.72, // exponential steepness of the charge-power curve (a tap is 1x, a full charge is dashChargeMax)
  dashOverhold: 2, // a fully charged dash launches by itself after this long, so a lost button release can't freeze a player
  dashTime: 0.3, // boost duration of an uncharged dash
  dashLongevity: 2.5, // extra boost duration (in dashTime units) per +1x of dash power: 3x power => 6x as long
  dashHold: 0.65, // fraction of the boost at full boost speed before easing back to top speed
  dashMinHit: 1.2, // closing speed needed for a dash to count as a ram
  // Dodge (instant stop + quick momentum-free sidestep)
  dodgeTime: 0.16,
  // Ball-vs-ball contact: minimum separation speed after a hit, scaled by the "bounce" setting.
  bounceSpeed: 2.5,
  // Drop-in respawn: fall from above for dropTime while steering the landing spot.
  dropTime: 1,
  dropHeight: 16,
  dropSteer: 0.4, // steering speed as a fraction of the ball's top speed
  dropRing: 5, // starting radius of the closing landing circle
  shockRadius: 4.5,
  shockSpeed: 8, // outward speed given at the centre of the landing shockwave (1x setting)
  // After a (re)spawn landing, the ball halts at the rim instead of coasting into the void.
  landGuard: 1.5,
  // obstacles
  obstWarn: 1.4,
  obstRise: 0.25,
  obstSink: 0.5,
  // hex
  hexCrackTime: 0.45,
  hexRiseTime: 0.6,
  // match
  hardTimeLimit: 360,
  infiniteTimeLimit: 1800, // safety cap when the arena never shrinks
  overDelay: 1.6,
};

export const SHRINK_INFINITE = 0; // shrinkTime value meaning "the arena never shrinks"

// Collapse timeline for a "time until the arena is fully shrunk" setting: the delay before the first
// collapse, the warning shown before each drop and the pause between full shrink and sudden death.
export function shrinkPlan(shrinkTime) {
  if (!(shrinkTime > 0)) return { grace: Infinity, interval: 1, warn: 0, sdDelay: Infinity, total: Infinity };
  return {
    grace: Math.min(18, Math.max(5, shrinkTime * 0.3)),
    interval: 10, // filled in by the arena once it knows how many collapse steps it has
    warn: 3,
    sdDelay: 20,
    total: shrinkTime,
  };
}

// Longest a match may run before it is ended and ranked.
export function matchTimeLimit(settings) {
  const t = settings.shrinkTime;
  if (!(t > 0)) return TUNE.infiniteTimeLimit;
  return Math.max(TUNE.hardTimeLimit, t + 20 + 140);
}

export const SETTINGS_SCHEMA = {
  arena: { type: 'enum', values: ['classic', 'hole', 'hex'], default: 'classic' },
  shrink: { type: 'enum', values: ['zones', 'continuous'], default: 'zones' },
  size: { type: 'num', min: 0.25, max: 3, step: 0.05, default: 1 },
  lives: { type: 'int', min: 1, max: 9, default: 3 },
  damage: { type: 'bool', default: true },
  damageMult: { type: 'num', min: 0.25, max: 3, step: 0.05, default: 1 },
  // Seconds two balls must stay apart before rolling into each other deals damage again (dashes always do); 0 = off.
  rehitDelay: { type: 'num', min: 0, max: 3, step: 0.05, default: 1 },
  byFreq: { type: 'num', min: 0, max: 4, step: 0.05, default: 1 },
  // Zero frequency disables spawning.
  obstacleFreq: { type: 'num', min: 0, max: 4, step: 0.05, default: 0 },
  obstacleSize: { type: 'num', min: 0.5, max: 3, step: 0.05, default: 1.5 },
  obstacleLife: { type: 'num', min: 3, max: 60, step: 1, default: 8 },
  obstacleBounce: { type: 'num', min: 0, max: 3, step: 0.05, default: 0.5 },
  hexRespawn: { type: 'num', min: 2, max: 30, step: 1, default: 8 },
  // Seconds until the arena has fully shrunk (the last collapse step); 0 = never shrinks.
  shrinkTime: { type: 'num', min: 15, max: 300, step: 5, default: 60, infinite: SHRINK_INFINITE },
  dashSpeed: { type: 'num', min: 1.2, max: 3, step: 0.02, default: 1.6 },
  dashDamage: { type: 'num', min: 1, max: 3, step: 0.02, default: 1.2 },
  dashChargeTime: { type: 'num', min: 0.5, max: 4, step: 0.05, default: 2 },
  dashChargeMax: { type: 'num', min: 1, max: 4, step: 0.05, default: 3 },
  dashCooldown: { type: 'num', min: 0.5, max: 10, step: 0.05, default: 1.75 },
  dodgeSpeed: { type: 'num', min: 1, max: 3, step: 0.05, default: 2 },
  dodgeCooldown: { type: 'num', min: 0.5, max: 10, step: 0.05, default: 1 },
  bounce: { type: 'num', min: 0, max: 3, step: 0.05, default: 1 },
  respawn: { type: 'enum', values: ['roll', 'drop'], default: 'roll' },
  dropShock: { type: 'num', min: 0, max: 3, step: 0.05, default: 1 },
};

// Player-facing scale for multiplier settings: the bonus above 1x is stretched so the
// defaults read as round numbers (dash speed 1.8 -> "2x", dash damage 1.3 -> "1.5x").
export const DISPLAY_SCALE = { dashSpeed: 1.25, dashDamage: 5 / 3 };
export function displayMult(key, v) {
  const k = DISPLAY_SCALE[key];
  return k ? 1 + (v - 1) * k : v;
}

export const DIFFICULTIES = ['easy', 'medium', 'hard'];

export function defaultSettings() {
  const s = {};
  for (const [k, v] of Object.entries(SETTINGS_SCHEMA)) s[k] = v.default;
  return s;
}

export function sanitizeSettings(input) {
  const out = defaultSettings();
  if (!input || typeof input !== 'object') return out;
  for (const [k, spec] of Object.entries(SETTINGS_SCHEMA)) {
    const v = input[k];
    if (v === undefined || v === null) continue;
    if (spec.type === 'enum') {
      if (spec.values.includes(v)) out[k] = v;
    } else if (spec.type === 'bool') {
      out[k] = !!v;
    } else {
      let n = Number(v);
      if (!Number.isFinite(n)) continue;
      if (spec.infinite !== undefined && n <= 0) {
        out[k] = spec.infinite;
        continue;
      }
      n = Math.min(spec.max, Math.max(spec.min, n));
      if (spec.type === 'int') n = Math.round(n);
      else if (spec.step) n = Math.round(n / spec.step) * spec.step;
      out[k] = +n.toFixed(4);
    }
  }
  // Migrate saved settings that still contain spawn toggles.
  if (input.babaYaga !== undefined && input.babaYaga !== null && !input.babaYaga) out.byFreq = 0;
  if (input.obstaclesOn !== undefined && input.obstaclesOn !== null) {
    if (!input.obstaclesOn) out.obstacleFreq = 0;
    else if (input.obstacleFreq === undefined || input.obstacleFreq === null) out.obstacleFreq = 1;
  }
  return out;
}

export function sanitizeName(name, fallback = 'Player') {
  if (typeof name !== 'string') return fallback;
  const cleaned = name.replace(/[\u0000-\u001f<>&"'`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 12);
  return cleaned || fallback;
}

export function sanitizeWeight(w) {
  const n = Math.round(Number(w));
  if (!Number.isFinite(n)) return DEFAULT_WEIGHT;
  return Math.min(WEIGHT_STEPS - 1, Math.max(0, n));
}

const lerp = (a, b, t) => a + (b - a) * t;

export function ballStats(weight) {
  const w = sanitizeWeight(weight);
  const t = w / (WEIGHT_STEPS - 1);
  const ts = Math.pow(t, BAL.speedCurve);
  const mass = lerp(BAL.massLight, BAL.massHeavy, t);
  const radius = lerp(BAL.radiusLight, BAL.radiusHeavy, t);
  const speed = lerp(BAL.speedLight, BAL.speedHeavy, ts) * (BAL.speedAdj[w] || 1);
  const drag = lerp(BAL.dragLight, BAL.dragHeavy, t);
  const dashAdj = lerp(BAL.dashAdjLight, BAL.dashAdjHeavy, t);
  const dashCd = lerp(BAL.dashCdLight, BAL.dashCdHeavy, t);
  return { mass, radius, speed, drag, accel: speed * drag, dashAdj, dashCd };
}

// Normalised 0..1 stat bars for the character select screen.
export function displayStats(weight) {
  const s = ballStats(weight);
  const l = ballStats(0);
  const h = ballStats(WEIGHT_STEPS - 1);
  const n = (v, a, b) => 0.18 + 0.82 * ((v - a) / (b - a));
  return {
    speed: n(s.speed, h.speed, l.speed),
    power: n(s.mass, l.mass, h.mass),
    agility: n(s.accel / s.mass, h.accel / h.mass, l.accel / l.mass),
    grip: n(s.mass * s.radius, l.mass * l.radius, h.mass * h.radius),
  };
}

export function knockback(damage) {
  return BAL.kb0 + (BAL.kb1 * damage) / 100;
}

// Damage/knockback multiplier of a dash released after charging for t seconds. A tap (only the minimum
// delay) is exactly 1x; the power then climbs exponentially to dashChargeMax at a full charge.
export function dashPower(settings, t) {
  const t0 = TUNE.dashCharge;
  const full = Math.max(t0 + 0.05, settings.dashChargeTime ?? SETTINGS_SCHEMA.dashChargeTime.default);
  const top = settings.dashChargeMax ?? SETTINGS_SCHEMA.dashChargeMax.default;
  const s = Math.min(1, Math.max(0, (t - t0) / (full - t0)));
  const k = TUNE.dashChargeCurve;
  return 1 + (top - 1) * (Math.expm1(k * s) / Math.expm1(k));
}

// Fraction (0..1) of a full dash charge reached after t seconds.
export function dashChargeFrac(settings, t) {
  return Math.min(1, Math.max(0, t / (settings.dashChargeTime ?? SETTINGS_SCHEMA.dashChargeTime.default)));
}

// How far along the power curve (0..1) a charge of t seconds is: 0 for a tap, 1 for a full charge. Unlike the
// time fraction, this follows dashPower, so it builds slowly at first and quickly towards the end.
export function dashChargeLevel(settings, t) {
  const top = settings.dashChargeMax ?? SETTINGS_SCHEMA.dashChargeMax.default;
  if (top <= 1) return dashChargeFrac(settings, t);
  return Math.min(1, Math.max(0, (dashPower(settings, t) - 1) / (top - 1)));
}

// Boost duration (seconds) of a dash released at the given power. Each extra 1x of power adds dashLongevity x
// the base duration, so a default full (3x) charge lasts, and travels, 6x as long as a tap.
export function dashDuration(power) {
  return TUNE.dashTime * (1 + (Math.max(1, power) - 1) * TUNE.dashLongevity);
}

// Speed a Baba Yaga hit gives its victim: byImpact x the push a fully charged dash ram from the same ball would
// (closing at the dash boost speed). `kb` is the victim's knockback multiplier.
export function byImpactSpeed(settings, shooter, victim, kb) {
  const rel = shooter.speed * shooter.dashAdj * settings.dashSpeed;
  const dash = (((1 + BAL.restitution) * rel * shooter.mass) / (shooter.mass + victim.mass)) * kb * settings.dashChargeMax;
  return TUNE.byImpact * dash;
}

export const BOT_NAMES = [
  'First Recon', 
  'Rag Ripper', 
  'Big Balls', 
  'Chris Hansen', 
  'DJT', 
  'JD Vance', 
  'Xi', 
  'The State of Israel', 
  'Bibi',
  'CCP Unit', 
  'Putin', 
  'Kash Patel', 
  'Biden', 
  'Dark Brandon',
  'Jared Goff', 
  'Gibbs', 
  'Dan Campbell',
  'Kim Jong Un', 
  'Zlenskyy',
  'NATO Article 5',
  'Jerome Powell',
  'Alex Jones',
  'RFK Jr.',
  'Tucker Carlson',
  'Florida Man',
  'Diddy',
  'Epstein',
  'Kramer',
  'Sam Bankman-Fried',
  'Kanye',
  'Nobody',
  'Elon',
  'Obama',
  'Kamala',
  'Bernie Sanders',
  'Pelosi\'s Portfolio',
  'Hillary\'s Emails',
  'Hunter\'s Laptop',
  'Jeff Bezos',
  'The Zucc',
  'Jim Cramer',
  'Andrew Tate',
  'Joe Rogan',
  'R. Kelly',
  'OJ Simpson',
  'Island Boys',
  'MAGA Hat',
  'Jew Space Laser',
  'The IRS',
  'Project 2025',
  'The Deep State',
  'Hezbollah',
  'QAnon',
  'HAMAS',
  'Al-Qaeda',
  'Taliban',
  'ISIS',
  '2nd Ammendment',
  'FISA Warrant',
  'S&P500',
  'Dow Jones',
  'Nasdaq',
  'Nobody'
];
