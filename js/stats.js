// Ports of the Android app's TripStats, Period, totals and fuel summary, so the numbers match.

export const MI_PER_KM = 0.621371;
export const L_PER_UK_GAL = 4.54609;
export const mpgOf = (km, litres) => (litres <= 0.0001 ? 0 : (km * MI_PER_KM) / (litres / L_PER_UK_GAL));

export const SEGMENT_MILES = 0.5;
export const CAP = 99.9;
const COLD_C = 70;
/** Per-car limits, sent by the phone with the trips. */
export const CAR = { goodMpg: 50, coldRpm: 3000, highRpm: 3500, minRpmPerKmh: 0, manual: true };

/** Samples file (column arrays) -> array of sample objects with the app's field names. */
export function toSamples(cols) {
  const n = cols.t ? cols.t.length : 0;
  const g = (k, i, d) => (cols[k] && cols[k][i] != null ? cols[k][i] : d);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = {
      t: cols.t[i], lat: g('lat', i, 0), lon: g('lon', i, 0), speedKmh: g('speed', i, 0), rpm: g('rpm', i, 0),
      coolant: g('coolant', i, -100), rawFuelL: g('raw_fuel', i, 0), distKm: g('dist_km', i, 0), instMpg: g('inst_mpg', i, 0),
      coasting: g('coasting', i, 0) === 1, rawLps: g('raw_lps', i, -1),
    };
  }
  return out;
}

export function idleReference(s) {
  const out = new Float64Array(s.length);
  const recent = [];
  let ref = 850;
  for (let i = 0; i < s.length; i++) {
    const x = s[i];
    if (x.speedKmh < 1 && x.rpm > 450) {
      recent.push(x.rpm); if (recent.length > 30) recent.shift();
      const sorted = [...recent].sort((a, b) => a - b);
      ref = sorted[Math.floor(sorted.length / 2)];
    }
    out[i] = ref;
  }
  return out;
}

export function isClutchCoast(x, idleRpm) {
  if (!CAR.manual || x.coasting || x.speedKmh < 20 || x.rpm < 450) return false;
  if (x.rpm < x.speedKmh * CAR.minRpmPerKmh && x.rpm < 1300) return true;
  return x.speedKmh >= 25 && x.rpm <= idleRpm + 120;
}

/** Smoothed mpg at each sample over a rolling window (10 s). */
export function rolling(s, factor, windowMs = 10000) {
  const out = new Array(s.length);
  const idleRef = idleReference(s);
  let j = 0;
  for (let i = 0; i < s.length; i++) {
    while (j < i && s[i].t - s[j].t > windowMs) j++;
    const km = s[i].distKm - s[j].distKm;
    const l = (s[i].rawFuelL - s[j].rawFuelL) * factor;
    const stepFuel = i > 0 ? s[i].rawFuelL - s[i - 1].rawFuelL : 1;
    const rollingInGearNoFuel = i > 0 && stepFuel <= 1e-9 && s[i].speedKmh >= 8 && s[i].rpm >= 1000;
    if (s[i].speedKmh < 10) out[i] = { mpg: 0, coasting: false, stopped: true, clutch: false };
    else if (s[i].coasting || rollingInGearNoFuel || (l <= 1e-6 && km > 0)) out[i] = { mpg: CAP, coasting: true, stopped: false, clutch: false };
    else if (isClutchCoast(s[i], idleRef[i])) {
      const lps = s[i].rawLps >= 0 ? s[i].rawLps : 0.0004;
      out[i] = { mpg: Math.min(mpgOf(s[i].speedKmh / 3600, lps * factor), CAP), coasting: false, stopped: false, clutch: true };
    } else out[i] = { mpg: Math.min(mpgOf(km, l), CAP), coasting: false, stopped: false, clutch: false };
  }
  return out;
}

export function coastingShare(points) {
  const moving = points.filter(p => !p.stopped).length;
  return moving === 0 ? 0 : points.filter(p => p.coasting).length / moving;
}

export function clutchShare(s) {
  let moving = 0, clutch = 0;
  const idleRef = idleReference(s);
  for (let i = 1; i < s.length; i++) {
    const dt = Math.min(Math.max((s[i].t - s[i - 1].t) / 1000, 0), 5);
    if (s[i].speedKmh >= 3) moving += dt;
    if (isClutchCoast(s[i], idleRef[i])) clutch += dt;
  }
  return moving > 0 ? clutch / moving : 0;
}

/** Sample index ranges [a, b] of the best and worst half-mile segments. */
export function bestWorstSegments(s, factor) {
  let best = null, worst = null, bestV = -1, worstV = Infinity, a = 0;
  for (let i = 0; i < s.length; i++) {
    const km = s[i].distKm - s[a].distKm;
    if (km * MI_PER_KM >= SEGMENT_MILES) {
      const l = (s[i].rawFuelL - s[a].rawFuelL) * factor;
      const mpg = l <= 1e-6 ? CAP : Math.min(mpgOf(km, l), CAP);
      if (mpg > bestV) { bestV = mpg; best = [a, i]; }
      if (mpg < worstV) { worstV = mpg; worst = [a, i]; }
      a = i;
    }
  }
  return [best, worst];
}

// ---------------- Trips, totals, periods ----------------

export const tripMiles = t => t.dist_km * MI_PER_KM;
export const tripLitres = (t, f) => t.raw_fuel_l * f;
export const tripMpg = (t, f) => mpgOf(t.dist_km, tripLitres(t, f));
export const tripCost = (t, f) => (tripLitres(t, f) * t.price_ppl) / 100;
export const tripDuration = t => Math.max(t.end_ms - t.start_ms, 0);

export function dayStart(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
export function dayEnd(start) { const d = new Date(start); d.setDate(d.getDate() + 1); return d.getTime(); }

export const PERIODS = [
  { id: 'SINCE_FILL', label: 'Since fill-up' },
  { id: 'LAST_DRIVE', label: 'Last drive' },
  { id: 'LAST_DAY', label: 'Today' },
  { id: 'TWO_WEEKS', label: 'Last 2 weeks', days: 14 },
  { id: 'YEAR', label: 'Last year', days: 365 },
  { id: 'ALL', label: 'Lifetime' },
];

/** Everything the dashboard reads, wrapped around the decrypted index. */
export class Data {
  constructor(index) {
    this.index = index;
    this.prefs = index.prefs || {};
    for (const k of Object.keys(CAR)) if (this.prefs[k] != null) CAR[k] = this.prefs[k];
    this.f = this.prefs.fuelFactor || 1;
    this.trips = (index.trips || []).slice().sort((a, b) => b.start_ms - a.start_ms); // newest first, closed only
    this.refuels = (index.refuels || []).slice().sort((a, b) => b.t - a.t);
  }
  lastRefuel() { return this.refuels[0] || null; }

  sinceMs(p, now = Date.now()) {
    switch (p.id) {
      case 'LAST_DRIVE': return this.trips.length ? this.trips.slice().sort((a, b) => b.end_ms - a.end_ms)[0].start_ms : 0;
      case 'LAST_DAY': return dayStart(this.trips.length ? this.trips[0].start_ms : now);
      case 'SINCE_FILL': return this.lastRefuel() ? this.lastRefuel().t : 0;
      case 'ALL': return 0;
      default: return now - p.days * 86400000;
    }
  }
  displayLabel(p) {
    if (p.id !== 'LAST_DAY') return p.label;
    const l = dayLabel(this.sinceMs(p));
    return l === 'Today' ? l : `Last day driven (${l})`;
  }
  totalsSince(since) {
    let km = 0, raw = 0, rawPrice = 0, count = 0;
    for (const t of this.trips) if (t.start_ms >= since) { km += t.dist_km; raw += t.raw_fuel_l; rawPrice += t.raw_fuel_l * t.price_ppl; count++; }
    const f = this.f;
    return { km, raw, count, miles: km * MI_PER_KM, cost: (rawPrice * f) / 100, mpg: mpgOf(km, raw * f) };
  }

  fuelSummary(p) {
    const P = this.prefs, f = this.f;
    const last = this.lastRefuel();
    const rawSince = last ? P.totalRawFuelL - last.total_raw_at : null;
    const kmSince = last ? P.totalKm - last.total_km_at : null;
    const milesSince = kmSince != null ? kmSince * MI_PER_KM : null;
    const all = this.totalsSince(0);
    const sinceFill = milesSince != null && milesSince >= 10 && rawSince != null ? mpgOf(kmSince, rawSince * f) : null;
    let periodMpg = null;
    if (p.id !== 'SINCE_FILL') { const pt = this.totalsSince(this.sinceMs(p)); if (pt.miles >= 0.5) periodMpg = pt.mpg; }
    const basis = [p.id === 'SINCE_FILL' ? sinceFill : periodMpg, sinceFill, all.miles >= 10 ? all.mpg : null]
      .find(v => v != null && v > 5) ?? CAR.goodMpg * 0.9;
    const tank = P.tankLitres || 35;
    const pct = P.lastFuelPct >= 0 ? P.lastFuelPct : null;
    const lastFull = this.refuels.find(r => r.full === 1 && r.pending !== 1);
    const usedSinceFull = lastFull ? (P.totalRawFuelL - lastFull.total_raw_at) * f : null;
    const left = usedSinceFull != null ? Math.max(tank - usedSinceFull, 0) : pct != null ? (pct / 100) * tank : null;
    const range = left != null ? (left / L_PER_UK_GAL) * basis : null;
    const days = last ? Math.floor((Date.now() - last.t) / 86400000) : null;
    const cpm = milesSince != null && milesSince > 1 && rawSince != null ? (rawSince * f * P.effectivePricePpl) / milesSince : null;
    return { rangeMiles: range, fuelLeftL: left, fuelPct: pct, basisMpg: basis, daysSinceFill: days, milesSinceFill: milesSince,
      costPerMilePence: cpm, trusted: p.id === 'SINCE_FILL', tank };
  }

  scoreSummary(p) {
    let trips = this.trips.filter(t => t.start_ms >= this.sinceMs(p) && tripMiles(t) >= 0.2 && t.sc);
    if (p.id === 'LAST_DRIVE') trips = trips.slice(0, 1);
    if (!trips.length) return { overall: null, trips: 0, miles: 0 };
    const miles = trips.reduce((a, t) => a + tripMiles(t), 0);
    const w = Math.max(miles, 0.01);
    const avg = k => trips.reduce((a, t) => a + (t.sc[k] || 0) * tripMiles(t), 0) / w;
    const keys = ['total', 'mpgPts', 'idlePts', 'rpmPts', 'coastPts', 'coldPts', 'idleShare', 'highRpmShare', 'coastShare', 'coldHardSec', 'clutchShare'];
    const overall = Object.fromEntries(keys.map(k => [k, avg(k)]));
    const km = trips.reduce((a, t) => a + t.dist_km, 0);
    const mpg = km > 0.3 ? mpgOf(km, trips.reduce((a, t) => a + t.raw_fuel_l, 0) * this.f) : null;
    return { overall, trips: trips.length, miles, mpg };
  }
}

// ---------------- Formatting (same as the app's Fmt) ----------------

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = n => String(n).padStart(2, '0');
export const Fmt = {
  miles: v => (v < 10 ? v.toFixed(1) : v.toFixed(0)),
  money: p => '£' + p.toFixed(2),
  mpg: v => (v <= 0 || !isFinite(v) ? '--' : v.toFixed(1)),
  dur(ms) { const m = Math.floor(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${p2(m % 60)}m`; },
  date(ms) { const d = new Date(ms); return `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}, ${p2(d.getHours())}:${p2(d.getMinutes())}`; },
  dateShort(ms) { const d = new Date(ms); return `${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`; },
  clock(ms) { const d = new Date(ms); return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; },
};
export function dayLabel(start) {
  const today = dayStart(Date.now());
  if (start === today) return 'Today';
  if (start === dayStart(today - 3600000)) return 'Yesterday';
  const d = new Date(start);
  return `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}`;
}
export function parsePreview(p) {
  if (!p) return [];
  return p.split(';').map(x => x.split(',').map(Number)).filter(a => a.length === 2 && a.every(isFinite));
}
