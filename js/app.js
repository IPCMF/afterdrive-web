import { takeKeyFromUrl, loadKey, forgetKey, fetchDecrypted, unlockWithCode, tidyCode } from './store.js';
import { TripMap } from './map.js';
import {
  Data, PERIODS, Fmt, dayLabel, dayStart, dayEnd, parsePreview, toSamples, rolling, idleReference, isClutchCoast,
  coastingShare, clutchShare, bestWorstSegments, mpgOf, MI_PER_KM, tripMiles, tripMpg, tripCost, tripLitres, tripDuration,
  CAR,
} from './stats.js';

const C = {
  bg: '#141415', surface: '#19191B', surface2: '#232325', chip: '#232325', chipText: '#EDEDED', text: '#EDEDED',
  dim: '#A1A1A6', off: '#34343A', green: '#4CC38A', amber: '#F0A43A', red: '#E5484D', blue: '#5B9BE6',
};
const CLUTCH = '#9FD4FF';
const mpgColor = v => (v <= 0 ? C.dim : v < CAR.goodMpg * 0.55 ? C.red : v < CAR.goodMpg * 0.82 ? C.amber : C.green);
const scoreColor = v => (v >= 80 ? C.green : v >= 60 ? C.amber : C.red);
const grade = v => (v >= 90 ? 'Excellent' : v >= 80 ? 'Great' : v >= 70 ? 'Good' : v >= 60 ? 'Fair' : 'Needs work');

const $app = document.getElementById('app');
let key = null, data = null, syncedAt = null, loadedAt = 0;
const tripCache = new Map();
let period = PERIODS.find(p => p.id === localStorage.getItem('period')) || PERIODS[0];
let cleanup = [];

// ---------------- helpers ----------------

function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
const svgNS = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}) { const e = document.createElementNS(svgNS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; }

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}

function lerpHex(a, b, f) {
  f = Math.max(0, Math.min(1, f));
  const pa = [1, 3, 5].map(i => parseInt(a.slice(i, i + 2), 16)), pb = [1, 3, 5].map(i => parseInt(b.slice(i, i + 2), 16));
  return pa.map((v, i) => Math.round(v + (pb[i] - v) * f));
}
const rgb = a => `rgb(${a[0]},${a[1]},${a[2]})`;
const hexRgb = x => [1, 3, 5].map(i => parseInt(x.slice(i, i + 2), 16));
function pointColor(p) { return p.stopped ? C.dim : p.coasting ? C.blue : p.clutch ? CLUTCH : mpgColor(p.mpg); }
function smoothRgb(p) {
  if (p.stopped) return hexRgb(C.dim);
  if (p.coasting) return hexRgb(C.blue);
  if (p.clutch) return hexRgb(CLUTCH);
  const lo = CAR.goodMpg * 0.455, mid = CAR.goodMpg * 0.636, hi = CAR.goodMpg * 0.82;
  return p.mpg < mid ? lerpHex(C.red, C.amber, (p.mpg - lo) / (mid - lo)) : lerpHex(C.amber, C.green, (p.mpg - mid) / (hi - mid));
}

// ---------------- data ----------------

async function loadIndex(fresh = true) {
  const meta = {};
  const idx = await fetchDecrypted(key, 'data/index.bin', { fresh, meta });
  data = new Data(idx);
  syncedAt = meta.lastModified ? new Date(meta.lastModified).getTime() : null;
  loadedAt = Date.now();
}

async function tripSamples(t) {
  if (!tripCache.has(t.file)) tripCache.set(t.file, fetchDecrypted(key, t.file).then(toSamples).catch(e => { tripCache.delete(t.file); throw e; }));
  return tripCache.get(t.file);
}

// ---------------- page & sheet ----------------
// One page: overview + insights + trips. A trip or day opens in a sheet over it (#/trip/<id>, #/day/<ms>).

const $sheet = document.getElementById('sheet');
const $sheetBody = document.getElementById('sheet-body');
const $sheetTitle = document.getElementById('sheet-title');
let pageCleanup = [];
let openedFromPage = false;

function route() {
  const hsh = location.hash;
  let m;
  if ((m = hsh.match(/^#\/trip\/(\d+)/))) return openSheet(() => tripView(+m[1]));
  if ((m = hsh.match(/^#\/day\/(\d+)/))) return openSheet(() => dayView(+m[1]));
  closeSheet();
}

function openSheet(render) {
  cleanup.forEach(f => f()); cleanup = [];
  if ($sheet.hidden) { $sheet.hidden = false; document.body.classList.add('sheet-open'); }
  $sheet.querySelector('.sheet-panel').scrollTop = 0;
  render();
}
function closeSheet() {
  if ($sheet.hidden) return;
  cleanup.forEach(f => f()); cleanup = [];
  $sheet.hidden = true; document.body.classList.remove('sheet-open');
  $sheetBody.replaceChildren();
}
function leaveSheet() {
  if (openedFromPage) { openedFromPage = false; history.back(); } else location.hash = '#/';
}

function renderPage() {
  pageCleanup.forEach(f => f()); pageCleanup = [];
  document.getElementById('top').hidden = false;
  document.getElementById('synced').textContent = syncedAt ? 'Synced ' + Fmt.date(syncedAt) : '';
  const ov = h('section', { class: 'ov' });
  renderOverview(ov);
  $app.replaceChildren(h('div', { class: 'layout' }, ov, tripsPanel(), insightsSection()));
}

// ---------------- overview ----------------

let dialId = 0;
function dial(value, color, big) {
  const d = 100, st = d * (big ? 0.045 : 0.075), r = d / 2 - st / 2, c = d / 2;
  const start = 135, sweep = 270, frac = Math.max(0, Math.min(1, value / 100));
  const pt = (ang, rad) => [c + rad * Math.cos((ang * Math.PI) / 180), c + rad * Math.sin((ang * Math.PI) / 180)];
  const arc = (a0, a1) => { const [x0, y0] = pt(a0, r), [x1, y1] = pt(a1, r); return `M${x0} ${y0} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1} ${y1}`; };
  const svg = s('svg', { viewBox: `0 0 ${d} ${d}`, class: 'dial' });
  const id = 'g' + (dialId++), stop = (o, c, a = 1) => s('stop', { offset: o, 'stop-color': c, 'stop-opacity': a });
  const grad = (n, kids, a = {}) => { const g = s('linearGradient', { id: id + n, x1: 0, y1: 0, x2: 1, y2: 1, ...a }); g.append(...kids); return g; };
  const defs = s('defs', {}), sh = s('radialGradient', { id: id + 's' });
  sh.append(stop(0.78, '#000', 0.55), stop(1, '#000', 0));
  defs.append(sh, grad('f', [stop(0, '#29292D'), stop(1, '#17171A')]), grad('v', [stop(0, rgb(lerpHex(color, '#000000', 0.22))), stop(0.5, color), stop(1, rgb(lerpHex(color, '#FFFFFF', 0.22)))], { y1: 1, y2: 0 }));
  svg.append(defs);
  if (big) {
    const face = r - st * 3.4;
    svg.append(s('circle', { cx: c, cy: c + face * 0.07, r: face * 1.24, fill: `url(#${id}s)` }), s('circle', { cx: c, cy: c, r: face, fill: `url(#${id}f)`, stroke: '#fff', 'stroke-opacity': 0.06 }));
  }
  svg.append(s('path', { d: arc(start, start + sweep), stroke: '#2A2A2E', 'stroke-width': st * 1.25, fill: 'none', 'stroke-linecap': 'round' }));
  svg.append(s('path', { d: arc(start, start + sweep), stroke: '#0E0E0F', 'stroke-width': st * 1.05, fill: 'none', 'stroke-linecap': 'round' }));
  svg.append(s('path', { d: arc(start, start + Math.max(sweep * frac, 0.5)), stroke: `url(#${id}v)`, 'stroke-width': st * 0.85, fill: 'none', 'stroke-linecap': 'round' }));
  const steps = big ? 20 : 10;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps, major = big ? i % 2 === 0 : i % 5 === 0, ang = start + sweep * f;
    const r1 = r - st * 1.4, r2 = r1 - d * (major ? (big ? 0.06 : 0.09) : big ? 0.03 : 0.05);
    const lit = f <= frac + 0.001;
    const [x1, y1] = pt(ang, r1), [x2, y2] = pt(ang, r2);
    svg.append(s('line', { x1, y1, x2, y2, stroke: lit ? color : C.dim, 'stroke-opacity': lit ? (major ? 0.95 : 0.6) : major ? 0.55 : 0.25,
      'stroke-width': d * (major ? 0.012 : 0.007), 'stroke-linecap': 'round' }));
  }
  const [px, py] = pt(start + sweep * frac, r);
  svg.append(s('circle', { cx: px, cy: py, r: st * 0.95, fill: C.bg }), s('circle', { cx: px, cy: py, r: st * 0.75, fill: C.text }));
  return svg;
}

function categories(o) {
  return [
    ['MPG', (o.mpgPts / 55) * 100], ['Idling', (o.idlePts / 5) * 100], ['Warm-up', (o.coldPts / 15) * 100],
    ['Revs', (o.rpmPts / 10) * 100], ['Coasting', (o.coastPts / 15) * 100],
  ];
}

function periodChips(el) {
  return h('div', { class: 'periods', role: 'tablist' }, PERIODS.map(p =>
    h('button', { class: 'pchip' + (p === period ? ' on' : ''), role: 'tab', 'aria-selected': String(p === period),
      onclick: () => { period = p; localStorage.setItem('period', p.id); renderOverview(el); } }, p.label)));
}

function renderOverview(el) {
  const label = data.displayLabel(period);
  const sum = data.scoreSummary(period);
  const tot = data.totalsSince(data.sinceMs(period));
  const fuel = data.fuelSummary(period);

  const hero = h('div', { class: 'card hero' });
  if (!sum.overall) hero.append(h('div', { class: 'empty' }, `No drives in “${label}” yet.`));
  else {
    const o = sum.overall, col = scoreColor(o.total);
    hero.append(
      h('div', { class: 'hero-dial' }, dial(o.total, col, true),
        h('div', { class: 'big-dial-text' }, h('div', { class: 'big-num' }, o.total.toFixed(0)),
          h('div', { style: { color: col }, class: 'grade' }, grade(o.total)), h('div', { class: 'dial-cap' }, 'driving score'))),
      h('div', { class: 'hero-side' },
        h('div', { class: 'facts' },
          fact(sum.mpg != null ? sum.mpg.toFixed(1) : '--', 'mpg', sum.mpg != null ? mpgColor(sum.mpg) : C.text),
          fact(Fmt.miles(sum.miles), 'miles', C.text),
          fact(String(sum.trips), sum.trips === 1 ? 'drive' : 'drives', C.text)),
        h('div', { class: 'bars' }, categories(o).map(([n, v]) => h('div', { class: 'bar' },
          h('span', { class: 'bar-name' }, n),
          h('span', { class: 'bar-track' }, h('i', { style: { width: Math.max(2, Math.min(100, v)) + '%', background: scoreColor(v) } })),
          h('span', { class: 'bar-val' }, v.toFixed(0)))))));
  }

  const rangeAccent = (fuel.rangeMiles ?? 999) < 40 ? C.red : fuel.trusted ? C.green : C.text;
  const meter = fuel.fuelLeftL != null ? Math.max(0, Math.min(1, fuel.fuelLeftL / fuel.tank)) : null;
  const tiles = h('div', { class: 'tiles' },
    tile('Miles to empty', fuel.rangeMiles != null ? Fmt.miles(fuel.rangeMiles) : '--', 'mi',
      fuel.rangeMiles == null ? 'Fill up once to start' : `at ${fuel.basisMpg.toFixed(0)} mpg`, rangeAccent, null, meter),
    tile('Fuel cost', Fmt.money(tot.cost), '', label, C.text),
    tile('Miles driven', Fmt.miles(tot.miles), 'mi', label, C.text),
    tile('Since fill-up', fuel.daysSinceFill != null ? String(fuel.daysSinceFill) : '--', fuel.daysSinceFill === 1 ? 'day' : 'days',
      fuel.costPerMilePence != null ? fuel.costPerMilePence.toFixed(1) + 'p per mile' : 'No fill-up logged yet'));

  el.replaceChildren(periodChips(el), hero, tiles);
}

function fact(v, unit, color) { return h('div', { class: 'fact' }, h('span', { style: { color } }, v), h('small', {}, unit)); }

function tile(title, value, unit, sub, accent = C.text, onclick, meter) {
  const t = h('div', { class: 'card tile' + (onclick ? ' click' : ''), onclick },
    h('div', { class: 'tile-title' }, title),
    h('div', { class: 'tile-val' }, h('span', { style: { color: accent } }, value), unit ? h('small', {}, ' ' + unit) : null),
    h('div', { class: 'grow' }));
  if (meter != null) {
    const lit = accent === C.text ? C.green : accent;
    t.append(h('div', { class: 'meter' }, h('b', {}, 'E'),
      h('div', { class: 'segs' }, [...Array(10)].map((_, i) => h('i', { style: { background: meter * 10 > i + 0.25 ? lit : C.surface2 } }))), h('b', {}, 'F')));
  }
  if (sub) t.append(h('div', { class: 'tile-sub' }, sub));
  return t;
}

// ---------------- trips panel ----------------

function thumb(pts) {
  const svg = s('svg', { viewBox: '0 0 84 84', class: 'thumb' });
  if (pts.length >= 2) {
    const lat = pts.map(p => p[0]), lon = pts.map(p => p[1]);
    const minLat = Math.min(...lat), maxLat = Math.max(...lat), minLon = Math.min(...lon), maxLon = Math.max(...lon);
    const k = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
    const w = Math.max((maxLon - minLon) * k, 1e-6), hh = Math.max(maxLat - minLat, 1e-6), pad = 84 * 0.12;
    const sc = Math.min((84 - pad * 2) / w, (84 - pad * 2) / hh);
    const ox = (84 - w * sc) / 2, oy = (84 - hh * sc) / 2;
    const P = ([la, lo]) => [ox + (lo - minLon) * k * sc, oy + (maxLat - la) * sc];
    svg.append(s('polyline', { points: pts.map(p => P(p).join(',')).join(' '), fill: 'none', stroke: C.green, 'stroke-width': 84 * 0.035, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    const [ex, ey] = P(pts[pts.length - 1]);
    svg.append(s('circle', { cx: ex, cy: ey, r: 84 * 0.04, fill: C.text }));
  }
  return svg;
}

function tripCard(t, estimate) {
  const mpg = tripMpg(t, data.f);
  return h('a', { class: 'trip', href: '#/trip/' + t.id, onclick: () => { openedFromPage = $sheet.hidden || openedFromPage; } },
    thumb(parsePreview(t.preview)),
    h('div', { class: 'trip-body' },
      h('div', { class: 'trip-date' }, Fmt.date(t.start_ms)),
      h('div', { class: 'dim' }, `${Fmt.dur(tripDuration(t))} · ${Fmt.miles(tripMiles(t))} mi`)),
    h('div', { class: 'trip-figs' }, h('span', { style: { color: mpgColor(mpg) } }, Fmt.mpg(mpg), h('small', {}, ' mpg')),
      h('span', { class: 'dim' }, Fmt.money(tripCost(t, data.f)) + (estimate ? ' est.' : ''))));
}

const SHOW_TRIPS = 8;
function tripsPanel() {
  const list = data.trips;
  const panel = h('section', { class: 'card trips-panel' }, h('div', { class: 'sec-head' }, h('h2', {}, 'Trips'), h('span', { class: 'dim small' }, `${list.length} synced`)));
  if (!list.length) { panel.append(h('p', { class: 'dim pad' }, 'No trips yet.')); return panel; }
  const lastFill = data.lastRefuel()?.t ?? 0;
  const days = new Map();
  for (const t of list) { const d = dayStart(t.start_ms); if (!days.has(d)) days.set(d, []); days.get(d).push(t); }
  panel.append(h('div', { class: 'days' }, [...days.entries()].sort((a, b) => b[0] - a[0]).map(([d, ts]) => {
    const km = ts.reduce((a, t) => a + t.dist_km, 0), l = ts.reduce((a, t) => a + tripLitres(t, data.f), 0), mpg = mpgOf(km, l);
    return h('a', { class: 'day', href: '#/day/' + d, onclick: () => { openedFromPage = true; } },
      h('div', { class: 'day-name' }, dayLabel(d)),
      h('div', { class: 'dim small' }, `${ts.length} trip${ts.length === 1 ? '' : 's'} · ${Fmt.miles(km * MI_PER_KM)} mi`),
      h('div', { class: 'day-mpg', style: { color: mpgColor(mpg) } }, Fmt.mpg(mpg) + ' mpg'));
  })));
  const ul = h('div', { class: 'list' });
  let shown = Math.min(list.length, SHOW_TRIPS);
  const more = h('button', { class: 'more' });
  const draw = () => {
    ul.replaceChildren(...list.slice(0, shown).map(t => tripCard(t, t.start_ms >= lastFill)));
    more.hidden = shown >= list.length; more.textContent = `Show all ${list.length} trips`;
  };
  more.onclick = () => { shown = list.length; draw(); };
  draw();
  panel.append(ul, more);
  return panel;
}

// ---------------- insights ----------------

const LEVEL = { GOOD: C.green, WATCH: C.amber, CHECK: C.red, UNKNOWN: C.off };

function infoCard(title, trailing, ...kids) {
  return h('div', { class: 'card info' }, h('div', { class: 'info-head' }, h('h3', {}, title), trailing ? h('span', { class: 'chip' }, trailing) : null), ...kids);
}

function insightsSection() {
  const ins = data.index.ins || {};
  return h('section', { class: 'ins' },
    h('div', { class: 'sec-head' }, h('h2', {}, 'Insights')),
    h('div', { class: 'ins-grid' }, monthCard(), healthTrendCard(), tempCard(ins.temps || []), idleCard(ins.hotspots || [])));
}

function monthTotals(from, to) {
  const ts = data.trips.filter(t => t.start_ms >= from && t.start_ms < to);
  const km = ts.reduce((a, t) => a + t.dist_km, 0), l = ts.reduce((a, t) => a + tripLitres(t, data.f), 0);
  return { n: ts.length, miles: km * MI_PER_KM, mpg: mpgOf(km, l), cost: ts.reduce((a, t) => a + tripCost(t, data.f), 0) };
}

function monthCard() {
  const now = new Date(), m0 = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const p0 = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
  const cur = monthTotals(m0, Infinity), prev = monthTotals(p0, m0);
  const name = ms => new Date(ms).toLocaleString('en-GB', { month: 'long' });
  const delta = (a, b, fmt, goodUp) => {
    if (!prev.n || !cur.n) return null;
    const d = a - b; if (Math.abs(d) < 0.05) return h('small', { class: 'dim' }, ' same');
    return h('small', { style: { color: (d > 0) === goodUp ? C.green : C.amber } }, ` ${d > 0 ? '▲' : '▼'} ${fmt(Math.abs(d))}`);
  };
  const cell = (k, v, d) => h('div', { class: 'mcell' }, h('div', { class: 'stat-k' }, k), h('div', { class: 'stat-v' }, v, d));
  return infoCard(name(m0), cur.n ? `${cur.n} drive${cur.n === 1 ? '' : 's'}` : null,
    cur.n ? h('div', { class: 'mgrid' },
      cell('Miles', Fmt.miles(cur.miles), delta(cur.miles, prev.miles, Fmt.miles, true)),
      cell('Average', Fmt.mpg(cur.mpg) + ' mpg', delta(cur.mpg, prev.mpg, v => v.toFixed(1), true)),
      cell('Fuel cost', Fmt.money(cur.cost), delta(cur.cost, prev.cost, Fmt.money, false)))
      : h('p', { class: 'dim small' }, 'No drives this month yet.'),
    h('p', { class: 'dim small' }, prev.n ? `Compared with ${name(p0)}: ${Fmt.miles(prev.miles)} mi, ${Fmt.mpg(prev.mpg)} mpg, ${Fmt.money(prev.cost)}.`
      : `No drives in ${name(p0)} to compare with.`));
}

// ---------------- charts (same rules as ui/AxisChart.kt) ----------------

/** Round axis marks (steps of 1, 2 or 5) that cover lo..hi. */
function axisTicks(lo, hi, target = 4) {
  const raw = Math.max(hi - lo, 1e-6) / target, mag = 10 ** Math.floor(Math.log10(raw)), q = raw / mag;
  const step = mag * (q <= 1 ? 1 : q <= 2 ? 2 : q <= 5 ? 5 : 10);
  const first = Math.floor(lo / step + 1e-6), last = Math.max(Math.ceil(hi / step - 1e-6), first + 1);
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

/** Weighted least squares over {x, y, w}; null when the points don't spread along x. */
function trendOf(p) {
  const sw = p.reduce((a, d) => a + d.w, 0);
  if (p.length < 2 || !sw) return null;
  const mx = p.reduce((a, d) => a + d.w * d.x, 0) / sw, my = p.reduce((a, d) => a + d.w * d.y, 0) / sw;
  const sxx = p.reduce((a, d) => a + d.w * (d.x - mx) ** 2, 0);
  if (sxx < 1e-9) return null;
  const b = p.reduce((a, d) => a + d.w * (d.x - mx) * (d.y - my), 0) / sxx;
  return { b, at: x => my + b * (x - mx) };
}

/** Numbered axes, optional green normal band, dashed ideal line and trend line. Redrawn to fit, so text stays readable. */
function axisChart({ dots, yTicks, yLabel, x0, x1, xLabels, desc, H = 140, band, ideal, trend, rough }) {
  const box = h('div', { class: 'chart', role: 'img', 'aria-label': desc, style: { height: H + 'px' } });
  const draw = () => {
    const W = box.clientWidth; if (!W) return;
    const L = 8 + 6.4 * Math.max(...yTicks.map(t => yLabel(t).length)), R = W - 6, T = 8, B = H - 22;
    const px = x => L + ((x - x0) / (x1 - x0 || 1)) * (R - L), y0 = yTicks[0], y1 = yTicks[yTicks.length - 1];
    const py = y => B - ((y - y0) / (y1 - y0)) * (B - T);
    const svg = s('svg', { width: W, height: H });
    const line = (a, b, c, d, st, w = 1, o = 1, dash) => svg.append(s('line', { x1: a, y1: b, x2: c, y2: d, stroke: st, 'stroke-width': w, 'stroke-opacity': o, ...(dash ? { 'stroke-dasharray': dash } : {}) }));
    const text = (t, x, y, anchor) => { const e = s('text', { x, y, 'text-anchor': anchor, fill: C.dim, 'font-size': 11 }); e.textContent = t; svg.append(e); };
    if (band) svg.append(s('rect', { x: L, y: py(band[1]), width: R - L, height: py(band[0]) - py(band[1]), fill: C.green, 'fill-opacity': 0.13 }));
    yTicks.forEach((v, i) => { line(L, py(v), R, py(v), '#fff', 1, i ? 0.08 : 0.25); text(yLabel(v), L - 6, py(v) + 4, 'end'); });
    line(L, T, L, B, '#fff', 1, 0.25);
    for (const [x, t] of xLabels) {
      line(px(x), B, px(x), B + 3, '#fff', 1, 0.25);
      const half = t.length * 3.1, at = px(x);
      text(t, at + half > W ? W : Math.max(at, L + half), H - 5, at + half > W ? 'end' : 'middle');
    }
    if (ideal != null) line(L, py(ideal), R, py(ideal), C.green, 1.5, 1, '6 5');
    for (const d of dots) svg.append(s('circle', { cx: px(d.x), cy: py(d.y), r: d.r ?? 4, fill: d.color, 'fill-opacity': 0.9 }));
    if (trend) line(px(x0), py(trend.at(x0)), px(x1), py(trend.at(x1)), C.text, 2, rough ? 0.55 : 0.9);
    box.replaceChildren(svg);
  };
  const ro = new ResizeObserver(draw); ro.observe(box); pageCleanup.push(() => ro.disconnect());
  return box;
}

const chartKey = items => h('div', { class: 'key' }, items.filter(i => i[1]).map(([k, t]) => h('span', {}, h('i', { class: 'k-' + k }), t)));

function healthChart(name, rows, o) {
  const pts = rows.slice(-40), last = pts[pts.length - 1]?.v;
  const row = h('div', { class: 'spark' }, h('div', { class: 'spark-head' }, h('span', {}, name),
    h('b', { style: { color: last == null ? C.dim : o.color(last) } }, last == null ? '--' : o.fmt(last))));
  if (last == null) { row.append(h('div', { class: 'dim small' }, 'Recorded from your next drives.')); return row; }
  const note = o.meaning(last) + (pts.length === 1 ? ' This is the only reading so far.' : '');
  const dots = pts.map((p, i) => ({ x: i, y: p.v, w: 1, color: o.color(p.v) }));
  const trend = pts.length >= 5 ? trendOf(dots) : null, n = pts.length - 1, vs = pts.map(p => p.v);
  const days = [];
  pts.forEach((p, i) => { const d = new Date(p.t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); if (!days.some(x => x[1] === d)) days.push([i, d]); });
  const every = Math.ceil(days.length / 4);
  row.append(h('div', { class: 'dim small' }, note),
    axisChart({ dots, yTicks: axisTicks(Math.min(...vs, o.band[0]), Math.max(...vs, o.band[1]), 3), yLabel: o.axis, x0: n ? -0.3 : -1, x1: n ? n + 0.3 : 1,
      xLabels: days.filter((_, i) => i % every === 0), desc: `${name}. ${note}`, band: o.band, ideal: o.ideal, trend, rough: pts.length < 8 }),
    chartKey([['dot', 'One drive'], ['band', o.bandName], ['ideal', o.ideal != null && 'Ideal'], ['trend', trend && 'Trend']]));
  return row;
}

function healthTrendCard() {
  const trips = data.trips.slice().reverse().filter(t => t.ins?.health);
  const pick = k => trips.map(t => ({ t: t.start_ms, v: t.ins.health[k] })).filter(p => p.v != null && isFinite(p.v));
  const last = data.trips.find(t => t.ins?.levels)?.ins.levels;
  const worst = last ? ['CHECK', 'WATCH', 'GOOD'].find(l => Object.values(last).includes(l)) : null;
  const tri = (bad, warn) => v => bad(v) ? C.red : warn(v) ? C.amber : C.green;
  return infoCard('Car health over time', worst === 'GOOD' ? 'All normal' : worst === 'WATCH' ? 'Keep an eye' : worst === 'CHECK' ? 'Worth checking' : null,
    healthChart('Battery after parking', pick('restV'), { fmt: v => v.toFixed(2) + ' V', axis: v => v.toFixed(1) + ' V', band: [12.35, 13.2], ideal: 12.7,
      bandName: 'Normal, 12.35 to 13.2 V', color: tri(v => v < 12, v => v < 12.35),
      meaning: v => (v < 12 ? 'Low.' : v < 12.35 ? 'A little low.' : 'Normal.') + ' A healthy battery rests at about 12.7 V.' }),
    healthChart('Fuel trim', pick('trimAvg'), { fmt: v => (v >= 0 ? '+' : '') + v.toFixed(1) + '%', axis: v => (v > 0 ? '+' : '') + v.toFixed(0) + '%', band: [-8, 8], ideal: 0,
      bandName: 'Normal, within 8%', color: tri(v => Math.abs(v) >= 15, v => Math.abs(v) >= 8),
      meaning: v => `${Math.abs(v) < 8 ? 'Normal' : 'Outside normal'}. The engine is ${v < 0 ? 'taking away' : 'adding'} ${Math.abs(v).toFixed(0)}% fuel to keep the mix right. 0% is ideal.` }),
    healthChart('Warm-up to 80°C', pick('warmUpMin'), { fmt: v => v.toFixed(1) + ' min', axis: v => v.toFixed(0) + ' min', band: [0, 15],
      bandName: 'Normal, under 15 min', color: tri(v => v > 20, v => v > 15),
      meaning: v => v <= 15 ? 'Normal. Cold weather and gentle driving make it longer.' : 'Slower than usual. If it stays this way in mild weather, the thermostat may be stuck open.' }));
}

function tempCard(pts) {
  const title = 'MPG and outside temperature';
  if (pts.length < 3) return infoCard(title, null, h('p', { class: 'dim small' }, 'Needs a few more drives (1 mile or longer).'));
  const good = data.prefs.goodMpg || 50, ts = pts.map(p => p.outsideC), ms = pts.map(p => p.mpg);
  const dots = pts.map(p => ({ x: p.outsideC, y: p.mpg, w: p.miles, r: Math.min(2.5 + Math.sqrt(p.miles), 7), color: mpgColor(p.mpg) }));
  const spread = Math.max(...ts) - Math.min(...ts), enough = pts.length >= 8 && spread >= 4;
  const trend = pts.length >= 5 && spread >= 3 ? trendOf(dots) : null;
  const meaning = !trend ? "There aren't enough drives at different temperatures for a trend yet."
    : trend.b > 0.05 ? `${enough ? 'Every' : `Early estimate from ${pts.length} drives: every`} 5°C colder costs you about ${(trend.b * 5).toFixed(1)} mpg.`
    : enough ? "Temperature isn't making much difference to your mpg."
    : `No sign yet that cold weather costs you mpg. With only ${pts.length} drives, that can still change.`;
  const xt = axisTicks(Math.min(...ts), Math.max(...ts), 5);
  return infoCard(title, null, h('p', { class: 'small' }, meaning), h('div', { class: 'dim small' }, 'Average mpg of each drive'),
    axisChart({ dots, yTicks: axisTicks(Math.max(0, Math.min(...ms, good) - 2), Math.max(...ms, good) + 2), yLabel: v => v.toFixed(0), x0: xt[0], x1: xt[xt.length - 1],
      xLabels: xt.map(v => [v, v.toFixed(0) + '°C']), desc: meaning, H: 200, ideal: good, trend, rough: !enough }),
    chartKey([['dot', 'One drive (bigger = longer)'], ['ideal', `Good for your car, ${good} mpg`], ['trend', trend && (enough ? 'Trend' : 'Rough trend')]]));
}

function idleCard(spots) {
  if (!spots.length) return infoCard('Where you idle most', null, h('p', { class: 'dim small' }, 'No idling spots yet.'));
  const total = spots.reduce((a, s) => a + s.minutes, 0);
  const mapEl = h('div', { class: 'map-box idle-map' });
  const map = new TripMap(mapEl);
  pageCleanup.push(() => map.destroy());
  map.setSpots(spots.map(s => ({ lat: s.lat, lon: s.lon, w: s.minutes })));
  let focus = null;
  const rows = spots.slice(0, 5).map((s, i) => h('button', { class: 'spot', onclick: () => {
    focus = focus === i ? null : i; map.focusSpot(focus); rows.forEach((r, j) => r.classList.toggle('on', j === focus));
  } }, h('b', {}, String(i + 1)), h('span', { class: 'grow' }, `${s.minutes.toFixed(1)} min idling`),
    h('span', { class: 'dim small' }, `on ${s.visits} trip${s.visits === 1 ? '' : 's'}`)));
  return infoCard('Where you idle most', `${total.toFixed(0)} min in total`, mapEl,
    h('p', { class: 'dim small' }, 'Engine running while stopped, grouped by place. Bigger circles mean more minutes. Tap a row to zoom in.'), ...rows);
}

// ---------------- trip / day detail ----------------

function statTiles(items, clicks = {}, active = null) {
  return h('div', { class: 'stats' }, items.map(([k, v]) => {
    const click = clicks[k];
    return h('div', { class: 'stat' + (click ? ' click' : '') + (k === active ? ' on' : ''), onclick: click },
      h('div', { class: 'stat-k' }, k + (click ? (k === active ? '  ●' : '  ›') : '')), h('div', { class: 'stat-v' }, v));
  }));
}

function detailShell(title) {
  $sheetTitle.textContent = title;
  const body = h('div', { class: 'detail' });
  $sheetBody.replaceChildren(body);
  return body;
}

function loadingInto(el) { el.replaceChildren(h('div', { class: 'dim pad' }, 'Loading…')); }

async function tripView(id) {
  const t = data.trips.find(x => x.id === id);
  const body = detailShell(t ? Fmt.date(t.start_ms) : 'Trip');
  if (!t) { body.replaceChildren(h('p', { class: 'dim pad' }, 'This trip is not in the synced data.')); return; }
  loadingInto(body);
  let samples;
  try { samples = await tripSamples(t); } catch (e) { body.replaceChildren(h('p', { class: 'dim pad' }, 'Could not load this trip: ' + e.message)); return; }
  const f = data.f;
  const segs = bestWorstSegments(samples, f);
  let highlight = null;
  const rv = routeView(body, samples, new Set());
  const coast = coastingShare(rv.points);
  const clutch = clutchShare(samples);
  const tilesEl = h('div');
  rv.stats.append(tilesEl, ...tripExtras(t));
  const renderStats = () => {
    const active = highlight === segs[0] ? 'Best ½ mile' : highlight === segs[1] && highlight ? 'Worst ½ mile' : null;
    const clicks = {};
    if (segs[0]) clicks['Best ½ mile'] = () => { highlight = highlight === segs[0] ? null : segs[0]; rv.setHighlight(highlight); renderStats(); };
    if (segs[1]) clicks['Worst ½ mile'] = () => { highlight = highlight === segs[1] ? null : segs[1]; rv.setHighlight(highlight); renderStats(); };
    tilesEl.replaceChildren(statTiles([
      ['Distance', Fmt.miles(tripMiles(t)) + ' mi'], ['Time', Fmt.dur(tripDuration(t))],
      ['Average', Fmt.mpg(tripMpg(t, f)) + ' mpg'], ['Cost', Fmt.money(tripCost(t, f))],
      ['Best ½ mile', Fmt.mpg(t.best_mpg) + ' mpg'], ['Worst ½ mile', Fmt.mpg(t.worst_mpg) + ' mpg'],
      ['Fuel used', tripLitres(t, f).toFixed(2) + ' L'], ['Price used', t.price_ppl.toFixed(1) + 'p/L'],
      ['Max coolant', t.max_coolant > -50 ? t.max_coolant.toFixed(0) + '°C' : '--'], ['Max RPM', t.max_rpm.toFixed(0)],
      ['Idling', Fmt.dur(t.idle_s * 1000)], ['Coasting in gear', (coast * 100).toFixed(0) + '% (zero fuel)'],
      ['Clutch-in coasting', (clutch * 100).toFixed(0) + '% (idle fuel)'],
      ['Economy score', t.score >= 0 ? t.score.toFixed(0) + ' / 100' : '--'], ['Cold revving', (t.cold_hard_s ?? 0).toFixed(0) + ' s'],
    ], clicks, active));
  };
  renderStats();
}

async function dayView(day) {
  const lbl = dayLabel(day);
  const body = detailShell(lbl + (lbl.length < 10 ? ' · ' + Fmt.dateShort(day) : ''));
  const end = dayEnd(day);
  const trips = data.trips.filter(t => t.start_ms >= day && t.start_ms < end).sort((a, b) => a.start_ms - b.start_ms);
  if (!trips.length) { body.replaceChildren(h('p', { class: 'dim pad' }, 'No trips on this day.')); return; }
  loadingInto(body);
  let all;
  try { all = await Promise.all(trips.map(tripSamples)); } catch (e) { body.replaceChildren(h('p', { class: 'dim pad' }, 'Could not load: ' + e.message)); return; }
  // Join the day's trips end to end: distance and fuel keep counting up across trips.
  const out = [], breaks = new Set();
  let km = 0, raw = 0;
  for (const smp of all) {
    if (!smp.length) continue;
    if (out.length) breaks.add(out.length);
    for (const x of smp) out.push({ ...x, distKm: x.distKm + km, rawFuelL: x.rawFuelL + raw });
    km += smp[smp.length - 1].distKm; raw += smp[smp.length - 1].rawFuelL;
  }
  const rv = routeView(body, out, breaks);
  const f = data.f;
  const tkm = trips.reduce((a, t) => a + t.dist_km, 0), l = trips.reduce((a, t) => a + tripLitres(t, f), 0);
  const scored = trips.filter(t => t.score >= 0 && t.dist_km > 0);
  const score = scored.length ? scored.reduce((a, t) => a + t.score * t.dist_km, 0) / scored.reduce((a, t) => a + t.dist_km, 0) : -1;
  rv.stats.replaceChildren(
    statTiles([
      ['Trips', String(trips.length)], ['Distance', Fmt.miles(tkm * MI_PER_KM) + ' mi'],
      ['Driving time', Fmt.dur(trips.reduce((a, t) => a + tripDuration(t), 0))], ['Average', Fmt.mpg(mpgOf(tkm, l)) + ' mpg'],
      ['Cost', Fmt.money(trips.reduce((a, t) => a + tripCost(t, f), 0))], ['Fuel used', l.toFixed(2) + ' L'],
      ['Idling', Fmt.dur(trips.reduce((a, t) => a + t.idle_s, 0) * 1000)], ['Economy score', score >= 0 ? score.toFixed(0) + ' / 100' : '--'],
    ]),
    h('div', { class: 'sub-head' }, 'Trips'),
    h('div', { class: 'list' }, trips.map(t => tripCard(t, false))));
}

/** Map + scrub graph + stats container, like the app's RouteView. */
function routeView(body, smp, breaks) {
  const f = data.f;
  const points = rolling(smp, f);
  const idleRef = idleReference(smp);
  const valid = smp.map(x => x.lat !== 0 || x.lon !== 0);
  const mapEl = h('div', { class: 'map-box' });
  const graphCanvas = h('canvas', { class: 'graph' });
  const scrub = h('div', { class: 'scrub' }, 'Drag the graph');
  const stats = h('div', { class: 'stats-col' });
  const legend = h('div', { class: 'legend' }, [[C.green, (CAR.goodMpg * 0.82).toFixed(0) + '+'], [C.amber, (CAR.goodMpg * 0.636).toFixed(0)], [C.red, (CAR.goodMpg * 0.455).toFixed(0) + '-'], [C.blue, 'CFC'], [CLUTCH, 'C'], [C.dim, 'slow']]
    .map(([c, l]) => h('span', {}, h('span', { class: 'dot', style: { background: c } }), ' ' + l)));
  body.replaceChildren(
    h('div', { class: 'detail-map' }, mapEl),
    h('div', { class: 'detail-side' },
      h('div', { class: 'graph-wrap' }, legend, h('div', { class: 'graph-box' }, graphCanvas, scrub),
        h('div', { class: 'caption' }, 'Line: mpg · Shaded: speed · C = clutch-in coasting · CFC = coasting, fuel cut')),
      stats));

  let map = null;
  if (valid.filter(Boolean).length >= 2) {
    map = new TripMap(mapEl);
    cleanup.push(() => map.destroy());
    const raw = points.map(smoothRgb);
    const colors = smp.map((_, i) => {
      let r = 0, g = 0, b = 0, n = 0;
      for (let j = Math.max(0, i - 4); j <= Math.min(smp.length - 1, i + 4); j++) {
        if (breaks.has(j) && j > i) break;
        r += raw[j][0]; g += raw[j][1]; b += raw[j][2]; n++;
      }
      return rgb([Math.round(r / n), Math.round(g / n), Math.round(b / n)]);
    });
    const joined = smp.map((x, i) => i > 0 && valid[i] && valid[i - 1] && !breaks.has(i) && x.t - smp[i - 1].t < 60000);
    map.setRoute(smp.map((x, i) => (valid[i] ? [x.lat, x.lon] : null)), colors, joined);
  } else mapEl.append(h('div', { class: 'no-gps' }, 'No GPS for this trip'));

  let sel = null, highlight = null;
  const maxSpeed = Math.max(30, ...smp.map(x => x.speedKmh));
  const GUT = 30;
  function drawGraph() {
    const dpr = window.devicePixelRatio || 1, r = graphCanvas.getBoundingClientRect();
    const w = r.width - GUT, hgt = r.height - 18, L = GUT;
    graphCanvas.width = Math.round(r.width * dpr); graphCanvas.height = Math.round(r.height * dpr);
    const c = graphCanvas.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, r.width, r.height);
    const n = smp.length; if (n < 2) return;
    const x = i => L + (i / (n - 1)) * (w - L);
    c.beginPath(); c.moveTo(L, hgt);
    for (let i = 0; i < n; i++) c.lineTo(x(i), hgt - (smp[i].speedKmh / maxSpeed) * hgt * 0.9);
    c.lineTo(w, hgt); c.closePath(); c.fillStyle = 'rgba(237,237,237,.06)'; c.fill();
    c.strokeStyle = C.off; c.lineWidth = 0.5;
    for (const g of [25, 50, 75]) { const y = hgt - (g / 100) * hgt; c.beginPath(); c.moveTo(L, y); c.lineTo(w, y); c.stroke(); }
    // Numbers: mpg on the left, speed on the right, clock times below.
    const label = (t, lx, ly, align) => { c.textAlign = align; c.fillText(t, lx, ly); };
    c.fillStyle = C.dim; c.font = '10px system-ui, sans-serif'; c.textBaseline = 'middle';
    label('mpg', L - 5, 9, 'right'); label('mph', w + 5, 9, 'left');
    for (const g of [25, 50, 75]) label(String(g), L - 5, hgt - (g / 100) * hgt, 'right');
    const maxMph = maxSpeed * MI_PER_KM, mphStep = maxMph > 45 ? 20 : 10;
    for (let v = mphStep; v <= maxMph; v += mphStep) { const y = hgt - (v / maxMph) * hgt * 0.9; if (y > 20) label(String(v), w + 5, y, 'left'); }
    const hm = i => Fmt.clock(smp[i].t).slice(0, 5);
    label(hm(0), L, hgt + 10, 'left'); label(hm(n >> 1), x(n >> 1), hgt + 10, 'center'); label(hm(n - 1), w, hgt + 10, 'right');
    c.strokeStyle = 'rgba(139,151,166,.5)'; c.lineWidth = 1;
    for (const b of breaks) { c.beginPath(); c.moveTo(x(b), 0); c.lineTo(x(b), hgt); c.stroke(); }
    if (highlight) { c.fillStyle = 'rgba(230,237,243,.07)'; c.fillRect(x(highlight[0]), 0, x(highlight[1]) - x(highlight[0]), hgt); }
    c.lineWidth = 2; c.lineCap = 'round';
    for (let i = 1; i < n; i++) {
      if (breaks.has(i)) continue;
      const a = points[i - 1], b = points[i];
      if (a.stopped || b.stopped) continue;
      const faded = highlight && (i < highlight[0] || i > highlight[1]);
      c.strokeStyle = pointColor(b); c.globalAlpha = faded ? 0.2 : 1;
      c.beginPath(); c.moveTo(x(i - 1), hgt - (a.mpg / 100) * hgt); c.lineTo(x(i), hgt - (b.mpg / 100) * hgt); c.stroke();
    }
    c.globalAlpha = 1;
    if (sel != null) { c.strokeStyle = C.text; c.lineWidth = 1; c.beginPath(); c.moveTo(x(sel), 0); c.lineTo(x(sel), hgt); c.stroke(); }
  }
  function updateScrub() {
    if (sel == null) { scrub.textContent = 'Drag the graph'; return; }
    const i = sel, x = smp[i], pt = points[i];
    let mt, mc;
    if (pt.stopped) { mt = x.speedKmh >= 2 ? 'slow' : x.rpm > 300 ? 'idle' : 'off'; mc = C.dim; }
    else if (pt.coasting) { mt = 'CFC'; mc = C.blue; }
    else if (pt.clutch || isClutchCoast(x, idleRef[i])) { mt = 'C'; mc = CLUTCH; }
    else { mt = pt.mpg.toFixed(1) + ' mpg'; mc = mpgColor(pt.mpg); }
    scrub.replaceChildren(h('div', {}, Fmt.clock(x.t)), h('div', {}, (x.distKm * MI_PER_KM).toFixed(2) + ' mi'),
      h('div', {}, (x.speedKmh * MI_PER_KM).toFixed(0) + ' mph'), h('div', { style: { color: mc } }, mt));
    scrub.classList.toggle('left', i >= smp.length * 0.62);
  }
  const pick = e => {
    const r = graphCanvas.getBoundingClientRect();
    sel = Math.max(0, Math.min(smp.length - 1, Math.floor(((e.clientX - r.left - GUT) / (r.width - 2 * GUT)) * (smp.length - 1))));
    drawGraph(); updateScrub();
    if (map && valid[sel]) { map.setFocus(overlapFocus(smp, sel) ?? highlight); map.setSelected(sel); }
  };
  graphCanvas.addEventListener('pointerdown', e => { graphCanvas.setPointerCapture(e.pointerId); pick(e); });
  graphCanvas.addEventListener('pointermove', e => { if (e.buttons || e.pointerType === 'touch') pick(e); });
  const ro = new ResizeObserver(drawGraph); ro.observe(graphCanvas); cleanup.push(() => ro.disconnect());

  return {
    points, stats,
    setHighlight(r) {
      highlight = r; drawGraph();
      if (map) { map.setFocus(r); map.fitRange(r); }
    },
  };
}

function metres(a, b) {
  const k = Math.cos((a.lat * Math.PI) / 180);
  const dy = (a.lat - b.lat) * 111320, dx = (a.lon - b.lon) * 111320 * k;
  return Math.sqrt(dx * dx + dy * dy);
}
/** If the route passes the cursor's spot more than once, the indices ~300 m either side of the cursor. */
function overlapFocus(s, i) {
  const here = s[i];
  if (here.lat === 0) return null;
  const overlapped = s.some(x => Math.abs(x.distKm - here.distKm) > 0.5 && x.lat !== 0 && metres(x, here) < 35);
  if (!overlapped) return null;
  let a = i; while (a > 0 && here.distKm - s[a - 1].distKm <= 0.3) a--;
  let b = i; while (b < s.length - 1 && s[b + 1].distKm - here.distKm <= 0.3) b++;
  return [a, b];
}

// ---------------- trip extras (from the phone's Insights) ----------------

const GEAR_STEPS = ['#3A3A3F', '#4A4A50', '#5D5D64', '#74747B', '#8E8E95', '#A3A3AA', '#B8B8BE'];
const ordinal = g => ['1st', '2nd', '3rd', '4th', '5th'][g - 1] || g + 'th';

function healthRow(name, value, note, level) {
  return h('div', { class: 'hrow' }, h('i', { class: 'lvl', style: { background: LEVEL[level] || C.off } }),
    h('div', { class: 'grow' }, h('div', { class: 'hrow-top' }, h('span', { class: 'dim' }, name), h('b', {}, value)),
      note ? h('div', { class: 'dim small' }, note) : null));
}

function tripExtras(t) {
  const ins = t.ins;
  if (!ins) return [];
  const out = [];
  const hl = ins.health, lv = ins.levels;
  if (hl && lv) {
    const v = x => (x != null ? x.toFixed(1) + ' V' : null);
    const parts = [hl.restV != null ? 'Parked ' + v(hl.restV) : null, hl.chargeAvgV != null ? 'Charging ' + v(hl.chargeAvgV) : null].filter(Boolean);
    const batNote = {
      CHECK: hl.restV != null && hl.restV < 12 ? 'Low after parking: the battery may be failing.' : 'Charging voltage out of range: the alternator should be checked.',
      WATCH: 'A bit low. Short trips in winter drain it; watch the trend.', GOOD: 'Normal.', UNKNOWN: 'Not read on this drive.',
    }[lv.battery];
    const worst = ['CHECK', 'WATCH', 'GOOD'].find(l => Object.values(lv).includes(l));
    const warmVal = hl.startedWarm ? 'Warm start' : hl.neverWarmed ? 'Never warm' : hl.warmUpMin != null ? hl.warmUpMin.toFixed(1) + ' min' : '--';
    const warmNote = hl.startedWarm ? `Engine was already at ${hl.startCoolant.toFixed(0)}°C.`
      : hl.neverWarmed ? `Stayed below 80°C (max ${hl.maxCoolant.toFixed(0)}°C). If this keeps happening the thermostat may be stuck open, which costs mpg.`
      : hl.warmUpMin != null ? `To 80°C from ${hl.startCoolant.toFixed(0)}°C` + (ins.typicalWarm != null ? ` · usually ${ins.typicalWarm.toFixed(1)} min from a similar start` : '')
        + (lv.warm === 'WATCH' ? '. Slower than usual: worth watching.' : '') : null;
    const trimNote = { GOOD: 'How much the engine corrects its fuelling. Normal is within ±8%.',
      WATCH: 'Higher than ideal. If it stays there, an air leak or sensor fault is possible.',
      CHECK: (hl.trimAvg ?? 0) > 0 ? 'Running lean: commonly an air leak or a weak fuel pump. Worth a garage check.' : 'Running rich: often a leaking injector or a sensor fault. Worth a garage check.',
      UNKNOWN: 'Not read on this drive.' }[lv.trim];
    const mc = hl.maxCoolant;
    out.push(infoCard('Car health', worst === 'GOOD' ? 'All normal' : worst === 'WATCH' ? 'Keep an eye' : worst === 'CHECK' ? 'Worth checking' : null,
      healthRow('Battery', parts.join(' · ') || '--', batNote, lv.battery),
      healthRow('Warm-up', warmVal, warmNote, lv.warm),
      healthRow('Fuel trim', hl.trimAvg != null ? (hl.trimAvg >= 0 ? '+' : '') + hl.trimAvg.toFixed(1) + '%' : '--', trimNote, lv.trim),
      healthRow('Hottest coolant', mc != null ? mc.toFixed(0) + '°C' : '--', null, mc == null ? 'UNKNOWN' : mc >= 110 ? 'CHECK' : mc >= 104 ? 'WATCH' : 'GOOD'),
      hl.outsideC != null ? healthRow('Outside (approx.)', hl.outsideC.toFixed(0) + '°C', null, 'UNKNOWN') : null));
  }
  const g = ins.gears;
  const total = g ? g.secs.reduce((a, b) => a + b, 0) : 0;
  const topG = g ? g.secs.indexOf(Math.max(...g.secs)) : -1;
  if (g && total > 30) {
    const top = g.secs.indexOf(Math.max(...g.secs)) + 1;
    out.push(infoCard('Gears', 'Mostly ' + ordinal(top),
      h('div', { class: 'gearbar' }, g.secs.map((x, i) => x > 0 ? h('i', { style: { flex: x, background: i === topG ? C.green : GEAR_STEPS[i] }, title: ordinal(i + 1) }) : null)),
      h('div', { class: 'gears' }, g.secs.map((x, i) => h('div', {}, h('b', { style: { color: i === topG ? C.green : C.dim } }, ordinal(i + 1)), h('span', {}, ((x / total) * 100).toFixed(0) + '%')))),
      g.avgUpshiftRpm != null ? h('p', { class: 'dim small' }, `Changed up at about ${Math.round(g.avgUpshiftRpm).toLocaleString('en-GB')} rpm on average (${g.upshifts} changes).`) : null));
  }
  const others = (ins.sameRoute || []).map(id => data.trips.find(x => x.id === id)).filter(Boolean);
  if (others.length) {
    const f = data.f, all = [t, ...others].sort((a, b) => tripMpg(b, f) - tripMpg(a, f));
    const rank = all.indexOf(t) + 1, avg = all.reduce((a, x) => a + tripMpg(x, f), 0) / all.length, me = tripMpg(t, f);
    out.push(infoCard('Same route', `${ordinal(rank)} of ${all.length}`,
      h('p', { class: 'dim small' }, `You've driven this route ${all.length} times. Average ${avg.toFixed(1)} mpg; this run ${me >= avg ? 'beat it by ' + (me - avg).toFixed(1) : 'was ' + (avg - me).toFixed(1) + ' below'}.`),
      ...all.slice(0, 6).map(o => h(o === t ? 'div' : 'a', { class: 'rrow' + (o === t ? ' on' : ''), href: o === t ? null : '#/trip/' + o.id },
        h('span', { class: 'grow' }, Fmt.date(o.start_ms) + (o === t ? '  (this)' : '')), h('span', { class: 'dim small' }, Fmt.dur(tripDuration(o))),
        h('b', { style: { color: mpgColor(tripMpg(o, f)) } }, Fmt.mpg(tripMpg(o, f)) + ' mpg')))));
  }
  return out;
}

// ---------------- setup & start ----------------

function setupView(msg) {
  document.getElementById('top').hidden = true; closeSheet();
  const err = h('p', { class: 'setup-err', role: 'alert' });
  const input = h('input', { type: 'text', id: 'code', class: 'code', placeholder: 'XXXX-XXXX-XXXX-XXXX', maxlength: 40, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' });
  const go = h('button', { class: 'primary' }, 'Open my trips');
  const submit = async () => {
    const n = tidyCode(input.value).length;
    if (n !== 16) { err.textContent = `The code has 16 letters and numbers. You've typed ${n}.`; input.focus(); return; }
    err.textContent = ''; go.disabled = true; go.textContent = 'Checking…';
    try { await unlockWithCode(input.value); start(true); return; }
    catch (e) {
      err.textContent = e.message === 'wrong-code' ? "That code doesn't match. Check it against the phone and try again."
        : e.message === 'not-found' ? 'The phone has not uploaded anything yet. Tap Sync now on the phone, wait about a minute, then try again.'
        : 'Could not check the code: ' + e.message;
    }
    go.disabled = false; go.textContent = 'Open my trips';
  };
  // Capitals and dashes appear by themselves; deleting still works because only the end of the text is formatted.
  input.addEventListener('input', () => {
    if (input.selectionStart !== input.value.length) return;
    input.value = (tidyCode(input.value).slice(0, 16).match(/.{1,4}/g) || []).join('-');
  });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
  go.addEventListener('click', submit);
  $app.replaceChildren(h('div', { class: 'page setup' },
    h('div', { class: 'setup-head' }, h('img', { src: 'icon.svg', alt: '', class: 'logo' }), h('h1', {}, 'Afterdrive')),
    h('div', { class: 'card pad' },
      h('p', {}, msg || 'Set up this device once and it remembers.'),
      h('label', { for: 'code', class: 'dim' }, 'On the phone, open Settings → Web app → Set up a device, and type the code it shows.'),
      input, err, go,
      h('p', { class: 'dim small' }, 'Has this device got a camera? You can scan the QR code on the same screen instead. Your trips stay encrypted, and the key is kept only on this device.'))));
  if (matchMedia('(hover: hover)').matches) input.focus();
}

async function refresh(manual) {
  try {
    await loadIndex(true);
    if (manual) toast('Up to date');
    renderPage(); route();
  } catch (e) {
    if (e.message === 'wrong-key') setupView('This device has an old key. Type the code from the phone again.');
    else if (e.message === 'not-found') setupView('No synced data yet. On the phone, open Settings → Web app → Sync now.');
    else toast('Could not reload: ' + e.message);
  }
}

async function start(unlocked) {
  if (!window.isSecureContext || !crypto.subtle || typeof DecompressionStream === 'undefined')
    return setupView('This browser is too old for Afterdrive (needs iOS 16.4 or newer).');
  const fresh = (await takeKeyFromUrl()) || unlocked;
  key = await loadKey();
  if (!key) return setupView();
  try { await loadIndex(true); }
  catch (e) {
    if (e.message === 'wrong-key') return setupView('This device has an old key. Type the code from the phone again.');
    if (e.message === 'not-found') return setupView('No synced data yet. On the phone, open Settings → Web app → Sync now.');
    return setupView('Could not load your data: ' + e.message);
  }
  if (fresh) toast('This device is set up');
  renderPage(); route();
}

window.addEventListener('hashchange', () => { if (location.hash.startsWith('#k=')) { start(); return; } if (data) route(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && data && Date.now() - loadedAt > 5 * 60000) refresh(false); });
document.getElementById('forget').addEventListener('click', async e => {
  e.preventDefault();
  if (!confirm('Remove the key from this device? You will need the code from the phone to set it up again.')) return;
  await forgetKey(); key = null; data = null; setupView('Key removed from this device.');
});
document.getElementById('reload').addEventListener('click', () => refresh(true));
document.getElementById('sheet-close').addEventListener('click', leaveSheet);
$sheet.querySelector('.sheet-bg').addEventListener('click', leaveSheet);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$sheet.hidden) leaveSheet(); });
start();
