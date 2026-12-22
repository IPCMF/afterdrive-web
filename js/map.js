// A small slippy map (OpenStreetMap tiles, dark-inverted like the app) with the route drawn on top.
// No map library: tiles on one canvas, route and marker on another.

const TILE = 256, MAXZ = 19;
const TILE_URL = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
const tileCache = new Map();

const mx = lon => (lon + 180) / 360;
const my = lat => { const s = Math.sin((lat * Math.PI) / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };

export class TripMap {
  constructor(el) {
    this.el = el;
    el.classList.add('map');
    this.tiles = document.createElement('canvas'); this.tiles.className = 'map-tiles';
    this.over = document.createElement('canvas'); this.over.className = 'map-over';
    const attr = document.createElement('div'); attr.className = 'map-attr';
    attr.innerHTML = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
    el.append(this.tiles, this.over, attr);
    this.z = 12; this.cx = 0.5; this.cy = 0.5;
    this.pts = []; this.colors = []; this.joined = []; this.focus = null; this.sel = null;
    this.spots = []; this.spotFocus = null;
    this.pointers = new Map();
    this._bind();
    this.ro = new ResizeObserver(() => this._resize()); this.ro.observe(el);
    this._resize();
  }

  destroy() { this.ro.disconnect(); }

  /** pts: [lat, lon] or null per sample; colors: CSS colour per sample; joined[i]: draw segment i-1 -> i. */
  setRoute(pts, colors, joined) {
    this.pts = pts.map(p => (p ? [mx(p[1]), my(p[0])] : null));
    this.colors = colors; this.joined = joined;
    this.fit(this.pts.filter(Boolean), 40, false);
  }
  setFocus(range) { this.focus = range; this.draw(); }

  /** Circles sized by weight (e.g. idling minutes): [{lat, lon, w}]. */
  setSpots(spots) {
    this.spots = spots.map(s => ({ x: mx(s.lon), y: my(s.lat), w: s.w }));
    this._fitSpots();
  }
  focusSpot(i) {
    this.spotFocus = i;
    if (i == null) { this._fitSpots(); return; }
    const s = this.spots[i]; this.cx = s.x; this.cy = s.y; this.z = Math.max(this.z, 15.5); this.touched = true; this.draw();
  }
  _fitSpots() {
    const p = this.spots.slice(0, 12).map(s => [s.x, s.y]);
    if (p.length === 1) { this.cx = p[0][0]; this.cy = p[0][1]; this.z = 15; this.draw(); }
    else this.fit(p, 50);
  }
  setSelected(i) { this.sel = i; this.draw(); }

  /** Zooms to the given sample range (or the whole route). */
  fitRange(range) {
    const p = range ? this.pts.slice(range[0], range[1] + 1).filter(Boolean) : this.pts.filter(Boolean);
    this.fit(p, range ? 60 : 40);
  }

  fit(p, pad) {
    if (p.length < 1 || !this.w) return;
    let x0 = 1, x1 = 0, y0 = 1, y1 = 0;
    for (const [x, y] of p) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    this.cx = (x0 + x1) / 2; this.cy = (y0 + y1) / 2;
    const zx = Math.log2((this.w - pad * 2) / Math.max((x1 - x0) * TILE, 1e-9));
    const zy = Math.log2((this.h - pad * 2) / Math.max((y1 - y0) * TILE, 1e-9));
    this.z = Math.max(3, Math.min(17, zx, zy));
    this.draw();
  }

  _resize() {
    const r = this.el.getBoundingClientRect();
    this.w = r.width; this.h = r.height; this.dpr = window.devicePixelRatio || 1;
    for (const c of [this.tiles, this.over]) { c.width = Math.round(this.w * this.dpr); c.height = Math.round(this.h * this.dpr); }
    if (!this.touched && this.pts.length) this.fit(this.pts.filter(Boolean), 40, false);
    else if (!this.touched && this.spots.length) this._fitSpots();
    this.draw();
  }

  _screen(x, y) { const W = TILE * 2 ** this.z; return [(x - this.cx) * W + this.w / 2, (y - this.cy) * W + this.h / 2]; }

  _zoomAt(dz, sx, sy) {
    const nz = Math.max(3, Math.min(MAXZ, this.z + dz));
    const W0 = TILE * 2 ** this.z, W1 = TILE * 2 ** nz;
    const wx = this.cx + (sx - this.w / 2) / W0, wy = this.cy + (sy - this.h / 2) / W0;
    this.cx = wx - (sx - this.w / 2) / W1; this.cy = wy - (sy - this.h / 2) / W1;
    this.z = nz; this.draw();
  }

  _bind() {
    const el = this.el;
    const pos = e => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    el.addEventListener('pointerdown', e => { this.touched = true; el.setPointerCapture(e.pointerId); this.pointers.set(e.pointerId, pos(e)); this._pinch = null; });
    el.addEventListener('pointermove', e => {
      if (!this.pointers.has(e.pointerId)) return;
      const prev = this.pointers.get(e.pointerId), now = pos(e);
      this.pointers.set(e.pointerId, now);
      if (this.pointers.size === 1) {
        const W = TILE * 2 ** this.z;
        this.cx -= (now[0] - prev[0]) / W; this.cy -= (now[1] - prev[1]) / W; this.draw();
      } else if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]), m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        if (this._pinch) {
          const W = TILE * 2 ** this.z;
          this.cx -= (m[0] - this._pinch.m[0]) / W; this.cy -= (m[1] - this._pinch.m[1]) / W;
          this._zoomAt(Math.log2(d / this._pinch.d), m[0], m[1]);
        }
        this._pinch = { d, m };
      }
    });
    const up = e => { this.pointers.delete(e.pointerId); this._pinch = null; };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', e => { this.touched = true; e.preventDefault(); const [x, y] = pos(e); this._zoomAt(-e.deltaY / 300, x, y); }, { passive: false });
    el.addEventListener('dblclick', e => { const [x, y] = pos(e); this._zoomAt(1, x, y); });
  }

  draw() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this._drawTiles(); this._drawRoute(); });
  }

  _tile(z, x, y) {
    const k = `${z}/${x}/${y}`;
    let im = tileCache.get(k);
    if (!im) {
      im = new Image(); im.decoding = 'async';
      im.onload = () => this.draw();
      im.src = TILE_URL(z, x, y);
      tileCache.set(k, im);
      if (tileCache.size > 600) tileCache.delete(tileCache.keys().next().value);
    }
    return im.complete && im.naturalWidth ? im : null;
  }

  _drawTiles() {
    const c = this.tiles.getContext('2d'), dpr = this.dpr;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#d8dde3'; c.fillRect(0, 0, this.w, this.h); // inverted by CSS to the dark map colour
    const L = Math.max(0, Math.min(MAXZ, Math.round(this.z + (dpr >= 2 ? 0.6 : 0))));
    const n = 2 ** L, size = TILE * 2 ** (this.z - L);
    const [ox, oy] = this._screen(0, 0);
    const x0 = Math.floor(-ox / size), x1 = Math.floor((this.w - ox) / size);
    const y0 = Math.max(0, Math.floor(-oy / size)), y1 = Math.min(n - 1, Math.floor((this.h - oy) / size));
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
      const wx = ((tx % n) + n) % n;
      const px = ox + tx * size, py = oy + ty * size;
      const im = this._tile(L, wx, ty);
      if (im) { c.drawImage(im, px, py, size + 0.5, size + 0.5); continue; }
      // While loading, stretch a cached parent tile.
      for (let up = 1; up <= 4 && L - up >= 0; up++) {
        const pz = L - up, f = 2 ** up;
        const pim = tileCache.get(`${pz}/${Math.floor(wx / f)}/${Math.floor(ty / f)}`);
        if (pim && pim.complete && pim.naturalWidth) {
          const sx = ((wx % f) * TILE) / f, sy = ((ty % f) * TILE) / f;
          c.drawImage(pim, sx, sy, TILE / f, TILE / f, px, py, size + 0.5, size + 0.5); break;
        }
      }
    }
  }

  _drawRoute() {
    const c = this.over.getContext('2d'), dpr = this.dpr;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, this.w, this.h);
    if (this.spots.length) {
      const max = Math.max(...this.spots.map(s => s.w));
      for (let i = this.spots.length - 1; i >= 0; i--) {
        const s = this.spots[i], [x, y] = this._screen(s.x, s.y), on = this.spotFocus === i;
        const r = 6 + 18 * Math.sqrt(s.w / max);
        c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2);
        c.fillStyle = on ? 'rgba(237,237,237,.75)' : 'rgba(240,164,58,.42)'; c.fill();
        c.lineWidth = 1.5; c.strokeStyle = on ? '#EDEDED' : '#F0A43A'; c.stroke();
      }
    }
    const P = this.pts; if (P.length < 2) return;
    const xy = P.map(p => (p ? this._screen(p[0], p[1]) : null));
    const f = this.focus;
    c.lineCap = 'round'; c.lineJoin = 'round';
    for (let pass = 0; pass < 2; pass++) for (let i = 1; i < P.length; i++) {
      if (!this.joined[i]) continue;
      const dim = f && (i < f[0] || i > f[1]);
      c.beginPath(); c.moveTo(xy[i - 1][0], xy[i - 1][1]); c.lineTo(xy[i][0], xy[i][1]);
      if (pass === 0) { if (dim) continue; c.strokeStyle = 'rgba(0,0,0,.8)'; c.lineWidth = 5.6; }
      else { c.strokeStyle = this.colors[i]; c.globalAlpha = dim ? 0.24 : 1; c.lineWidth = 3.2; }
      c.stroke(); c.globalAlpha = 1;
    }
    const s = this.sel;
    if (s != null && xy[s]) {
      c.beginPath(); c.arc(xy[s][0], xy[s][1], 8, 0, Math.PI * 2); c.fillStyle = '#141415'; c.fill();
      c.beginPath(); c.arc(xy[s][0], xy[s][1], 5.5, 0, Math.PI * 2); c.fillStyle = '#EDEDED'; c.fill();
    }
  }
}
