// Rules of the original game: the tour, the timed races, wind shifts, trim, jibes, groundings,
// traffic and the captain's autopilot. Distances are real metres, angles compass degrees.
import { STOPS, BUOYS, CHANNEL, BRIDGE, X0, X1, Y0, Y1, isLand, depthAt, hitsBridge, nearBridge, segDist, makeTraffic } from './bay.js';
export const RAD = Math.PI / 180, UT = 24, KT = .5144 * UT, REACH = 170; // UT: the bay is sailed in quick time
export const norm = a => (a % 360 + 360) % 360, diff = a => (a = norm(a)) > 180 ? a - 360 : a;
export const compass = d => ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'][Math.round(norm(d) / 22.5) % 16];
export const clock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
export const PENALTY = { jibe: [-40, 'Accidental jibe'], boat: [-50, 'Hit a boat'], ground: [-30, 'Ran aground'], marker: [-25, 'Hit a marker'], irons: [-10, 'Stuck in irons'] };
const ideal = a => Math.max(8, Math.min(85, a * .5 - 8)), START = STOPS[0];
const curve = a => { const o = [[0, 0], [36, 0], [42, .6], [52, .85], [75, .98], [95, 1], [120, .95], [150, .82], [180, .72]]; for (let i = 1; i < o.length; i++) if (a <= o[i][0]) { const [x, y] = o[i - 1], [u, v] = o[i]; return y + (v - y) * (a - x) / (u - x); } return .72; };
const bearing = (x, y, a, b) => norm(Math.atan2(a - x, -(b - y)) / RAD);

export class Game {
  constructor(on) { this.on = on; this.wind = { dir: 180, tgt: 180, kn: 12, base: 12, next: 60 }; this.keys = {}; this.traffic = makeTraffic(); this.b = {}; this.fresh(); this.moveTraffic(0); }
  fresh() { const p = this.n || {}; this.n = { x: START.x, y: START.y, h: 125, rate: 0, s: 40, v: 0, visited: [], target: 0, auto: p.auto ?? true, order: true, draft: p.draft ?? 5.8, side: -1, jibes: 0, t: 0, pilot: false, ff: 1 }; this.race = null; this.boom = null; this.recover = 0; this.lee = 0; this.irons = 0; this.last = {}; Object.assign(this.b, { path: [], tgt: -1, t: 0, at: 0, aim: null, tack: 0, tackT: -99, best: 1e9, bestT: 0, motor: 0, mode: 'Sailing' }); this.cond = this.sails(); }
  once(k, gap) { if (this.n.t - (this.last[k] ?? -99) < gap) return false; this.last[k] = this.n.t; return true; }
  say(t) { this.on.say(t); }
  pen(k) { const r = this.race; if (!r?.on) return; r.score += PENALTY[k][0]; r.pen[k] = (r.pen[k] || 0) + 1; this.on.points(PENALTY[k][0]); }
  startRace(min) { this.fresh(); const n = this.n; n.order = false; this.wind.dir = this.wind.tgt = 150 + Math.random() * 60; this.wind.next = 50 + Math.random() * 30; this.race = { on: true, min, left: min * 60, score: 0, stops: 0, trim: 0, trimT: 0, moveT: 0, pen: {} }; this.pick(); this.say(`Race on! Wind from the ${compass(this.wind.dir)}. Grab as many stops as you can in ${min} minutes.`); }
  startRide() { this.fresh(); this.n.pilot = true; this.say('Sit back and enjoy. The boat sails itself to all 21 stops.'); }
  startFree(saved) { this.fresh(); if (saved) Object.assign(this.n, saved, { pilot: false, v: 0, rate: 0 }); this.say(saved ? 'Welcome back aboard.' : 'New tour from Bayou Chico. Follow the coral light to each stop.'); }
  pick() { const n = this.n, t = STOPS.filter(o => !n.visited.includes(o.i)); if (!t.length) { n.target = -1; return; } n.target = n.order ? t[0].i : t.reduce((a, b) => Math.hypot(b.x - n.x, b.y - n.y) < Math.hypot(a.x - n.x, a.y - n.y) ? b : a).i; }
  sails() { const n = this.n, w = this.wind, rel = diff(w.dir - n.h), a = Math.abs(rel), id = ideal(a), e = n.s - id; let eff = 1; if (e > 8) eff = Math.max(0, 1 - (e - 8) / 28); else if (e < -8) eff = Math.max(.25, 1 - (-e - 8) / 32); if (a < 40) eff = 0; return { rel, a, id, e, eff, kn: Math.min(8.5, w.kn * .55 * curve(a) * eff) }; }
  point(a) { return a < 40 ? 'In irons' : a < 60 ? 'Close-hauled' : a < 80 ? 'Close reach' : a < 110 ? 'Beam reach' : a < 150 ? 'Broad reach' : 'Running'; }
  get kn() { return this.n.v / KT; }

  step(t) {
    const n = this.n, w = this.wind; if (n.pilot) t *= n.ff; n.t += t; w.next -= t;
    if (w.next <= 0) { const g = (15 + Math.random() * 30) * (Math.random() < .5 ? -1 : 1); w.tgt = norm(w.tgt + g); w.next = 70 + Math.random() * 50; this.say(`Wind shifting ${g > 0 ? 'right' : 'left'}, now from the ${compass(w.tgt)}. Check your trim.`); }
    const wd = diff(w.tgt - w.dir); w.dir = norm(w.dir + Math.sign(wd) * Math.min(Math.abs(wd), 6 * t)); w.kn = w.base * (1 + .25 * Math.sin(n.t * .13) + .125 * Math.sin(n.t * .71 + 1));
    const kn = this.kn, K = this.keys, steer = this.steer = n.pilot ? this.captain(t) : (K.left ? -1 : 0) + (K.right ? 1 : 0);
    n.rate += (steer * (18 + 22 * Math.min(1, kn / 3)) - n.rate) * (1 - Math.exp(-t * 5)); n.h = norm(n.h + n.rate * t); n.s = Math.max(5, Math.min(88, n.s + ((K.up ? -1 : 0) + (K.down ? 1 : 0)) * t * 35));
    let c = this.sails(); if ((n.auto || n.pilot) && c.a >= 40) { n.s += (c.id - n.s) * Math.min(1, t * 2.5); c = this.sails(); }
    // which side the boom is on, and what happens when the wind gets behind it
    const side = c.rel > 0 ? -1 : 1; this.lee = 0; if (n.side !== side) { if (c.a < 90) { n.side = side; this.slam = false; } else { this.lee = 180 - c.a; if (n.s < 26 || n.pilot || n.auto && this.lee > 12) { n.side = side; this.slam = false; if (!n.pilot) this.say('Controlled jibe. Nicely done.' + (n.auto ? '' : ' Now ease the main back out.')); this.on.sound('whoosh'); } else if (this.lee > 12 && this.recover <= 0) { n.side = side; this.slam = true; this.recover = 2.5; n.jibes++; n.v *= .35; n.h = norm(n.h + (c.rel > 0 ? 1 : -1) * 28); this.say('Accidental jibe! The boom slammed across. Trim in before you jibe, or steer back up.'); this.on.sound('bang'); this.pen('jibe'); } } }
    const E = n.s * n.side; this.boom ??= E; const p = E - this.boom; this.boom += Math.sign(p) * Math.min(Math.abs(p), (this.slam ? 520 : 160) * t); if (this.recover > 0) this.recover -= t;
    let s = c.kn * KT * (this.recover > 0 ? .15 : 1); if (n.pilot && this.b.motor > 0) s = Math.max(s, 5.5 * KT); n.v += (s - n.v) * Math.min(1, t * (s < n.v ? .9 : .45));
    this.move(t, c); this.moveTraffic(t); this.irons = !n.pilot && c.a < 40 && kn < .4 ? this.irons + t : 0; if (this.irons > 2 && this.once('irons', 9)) { this.say('In irons! Steer away from the wind until the sails fill.'); this.pen('irons'); }
    for (const g of STOPS) if (!n.visited.includes(g.i) && !(g.i === 20 && n.visited.length < 20 && !this.race?.on) && Math.hypot(g.x - n.x, g.y - n.y) < REACH) this.arrive(g);
    const r = this.race; if (r?.on) { r.left -= t; if (kn > 1.5) { r.moveT += t; if (!n.auto && c.a >= 40 && Math.abs(c.e) <= 10 && this.recover <= 0) { r.trimT += t; r.trim += 2 * t; r.score += 2 * t; } } if (r.left <= 0) { r.left = 0; r.on = false; this.on.finish(r); } }
    this.cond = c;
  }
  move(t, c) {
    const n = this.n, sx = Math.sin(n.h * RAD), sy = -Math.cos(n.h * RAD), x = n.x + sx * n.v * t, y = n.y + sy * n.v * t, bx = x + sx * 40, by = y + sy * 40;
    for (const g of BUOYS) if (Math.hypot(g.x - bx, g.y - by) < 26 || Math.hypot(g.x - x, g.y - y) < 24) { n.v = 0; if (this.once('buoy', 2)) { this.say(`Bonk! You hit ${g.red ? 'red' : 'green'} marker ${g.n}. Steer clear.`); this.on.sound('clank'); this.pen('marker'); } n.h = norm(n.h + (diff(bearing(g.x, g.y, x, y) - n.h) > 0 ? 1 : -1) * 20); const q = bearing(g.x, g.y, n.x, n.y) * RAD; n.x += Math.sin(q) * 60 * t; n.y -= Math.cos(q) * 60 * t; return; }
    let ch = 1e9; for (let i = 1; i < CHANNEL.length; i++) ch = Math.min(ch, segDist(n.x, n.y, CHANNEL[i - 1], CHANNEL[i])); if (ch < 110 && !this.inChannel && !n.pilot && this.once('chan', 60)) this.say('In the ship channel. Red right returning: keep red markers to starboard heading in.'); this.inChannel = ch < 110;
    const ahead = depthAt(bx, by), here = depthAt(n.x + sx * 40, n.y + sy * 40);
    if (hitsBridge(n.x, n.y, bx, by)) { n.v = 0; if (this.once('ground', 3)) { this.say("Your mast won't clear the bridge here. Head for the high span at stop 10."); this.on.sound('thud'); } }
    else if (ahead < n.draft && ahead <= here + .01) { n.v = 0; if (this.once('ground', 3)) { const edge = bx < X0 || bx > X1 || by < Y0 || by > Y1; this.say(edge ? 'Edge of the chart. Turn back toward the bay.' : ahead <= 0 ? 'Aground! Steer away from shore.' : `Aground in ${Math.round(ahead)} ft of water! Turn for deeper water.`); this.on.sound('crunch'); if (!edge) this.pen('ground'); } }
    else { n.x = x; n.y = y; }
    this.depth = depthAt(n.x, n.y); if (!n.pilot && this.depth < n.draft + 3 && n.v > 5 && this.once('shoal', 9)) this.say(`Shoaling: only ${Math.round(this.depth)} ft under you.`);
  }
  arrive(g) { const n = this.n, r = this.race; n.visited.push(g.i); if (r?.on) { r.stops++; r.score += 100; this.on.points(100); } this.on.sound('bell'); if (n.target === g.i || r?.on) this.pick(); const all = n.visited.length === 21; if (all && n.pilot) n.pilot = false; this.on.arrive(g, all); }
  moveTraffic(t) {
    const n = this.n; for (const o of this.traffic) {
      o.d += o.kn * KT * t; const T = o.loop ? o.tot : 2 * o.tot; o.d = (o.d % T + T) % T; let i = o.d, back = false; if (!o.loop && i > o.tot) { i = 2 * o.tot - i; back = true; } let k = 0; while (k < o.seg.length - 1 && i > o.seg[k]) i -= o.seg[k++]; const [a, b] = [o.P[k], o.P[k + 1]], l = Math.min(1, i / o.seg[k]); o.x = a[0] + (b[0] - a[0]) * l; o.y = a[1] + (b[1] - a[1]) * l;
      const f = norm(bearing(...a, ...b) + (back ? 180 : 0)); if (o.h === null) o.h = f; const e = diff(f - o.h); o.h = norm(o.h + Math.sign(e) * Math.min(Math.abs(e), (o.k === 'ship' ? 14 : 45) * t));
      const dx = n.x - o.x, dy = n.y - o.y, r = Math.hypot(dx, dy); if (o.k === 'ship' && r < 800 && Math.abs(diff(bearing(o.x, o.y, n.x, n.y) - o.h)) < 35 && !n.pilot && this.once('horn', 14)) { this.say('Five short blasts from the cargo ship! Get out of the channel.'); this.on.sound('horn'); }
      const s = Math.sin(o.h * RAD), c = -Math.cos(o.h * RAD), h = o.half || 0, q = Math.max(-h, Math.min(h, dx * s + dy * c)), px = dx - s * q, py = dy - c * q, d = Math.hypot(px, py) || 1; if (d < o.hit + 20) { n.v *= .2; const m = o.hit + 24; const x = o.x + s * q + px / d * m, y = o.y + c * q + py / d * m; if (!isLand(x, y)) { n.x = x; n.y = y; } if (!n.pilot && this.once('hit', 3)) { this.say(`Collision with the ${o.name}! Keep a sharp lookout.`); this.on.sound('thud'); this.pen('boat'); } }
    }
  }

  // ---- the captain: chart-aware route finding plus tacking, jibing and giving way ----
  buildNav() { const C = 80, F = Math.ceil((X1 - X0) / C) + 1, N = Math.ceil((Y1 - Y0) / C) + 1, ok = new Uint8Array(F * N), d = this.n.draft + 2.5; for (let j = 0; j < N; j++) for (let i = 0; i < F; i++) { const x = X0 + i * C, y = Y0 + j * C; ok[j * F + i] = !isLand(x, y) && !nearBridge(x, y) && depthAt(x, y) >= d && !BUOYS.some(b => Math.hypot(b.x - x, b.y - y) < 70) ? 1 : 0; } this.nav = { C, F, N, ok, draft: this.n.draft }; }
  route(x, y, tx, ty) {
    if (this.nav?.draft !== this.n.draft) this.buildNav(); const { C, F, N, ok } = this.nav, cell = (x, y) => Math.max(0, Math.min(N - 1, Math.round((y - Y0) / C))) * F + Math.max(0, Math.min(F - 1, Math.round((x - X0) / C))), a = cell(x, y), z = cell(tx, ty), zx = z % F, zy = z / F | 0, g = new Float32Array(F * N).fill(1e9), from = new Int32Array(F * N).fill(-1), shut = new Uint8Array(F * N), est = i => Math.hypot(i % F - zx, (i / F | 0) - zy), q = [[est(a), a]]; g[a] = 0;
    const push = v => { q.push(v); let i = q.length - 1; while (i) { const p = i - 1 >> 1; if (q[p][0] <= q[i][0]) break; [q[p], q[i]] = [q[i], q[p]]; i = p; } }, pop = () => { const v = q[0], e = q.pop(); if (q.length) { q[0] = e; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < q.length && q[l][0] < q[m][0]) m = l; if (r < q.length && q[r][0] < q[m][0]) m = r; if (m === i) break; [q[m], q[i]] = [q[i], q[m]]; i = m; } } return v; };
    while (q.length) { const [, i] = pop(); if (shut[i]) continue; shut[i] = 1; if (i === z) break; const cx = i % F, cy = i / F | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = cx + dx, v = cy + dy; if (!dx && !dy || u < 0 || v < 0 || u >= F || v >= N) continue; const k = v * F + u; if (shut[k] || !ok[k] && k !== z) continue; const w = g[i] + (dx && dy ? 1.414 : 1); if (w < g[k]) { g[k] = w; from[k] = i; push([w + est(k), k]); } } }
    if (from[z] < 0 && z !== a) return []; const p = []; for (let i = z; i >= 0 && i !== a; i = from[i]) p.push([X0 + i % F * C, Y0 + (i / F | 0) * C]); p.reverse(); p.push([tx, ty]); return p;
  }
  clear(x, y, a, b) { if (hitsBridge(x, y, a, b)) return false; const c = Math.ceil(Math.hypot(a - x, b - y) / 40); for (let i = 1; i <= c; i++) { const u = x + (a - x) * i / c, v = y + (b - y) * i / c; if (isLand(u, v) || depthAt(u, v) < this.n.draft + 2) return false; for (const g of BUOYS) if (Math.abs(g.x - u) < 50 && Math.abs(g.y - v) < 50) return false; } return true; }
  captain(t) {
    const n = this.n, b = this.b; if (n.target < 0) { b.mode = 'Tour complete'; return 0; } const o = STOPS[n.target]; b.t -= t; b.at -= t; if (b.tgt !== n.target) { b.tgt = n.target; b.t = 0; b.best = 1e9; b.bestT = n.t; b.tack = 0; }
    if (b.t <= 0) { b.path = this.route(n.x, n.y, o.x, o.y); b.t = 6; b.at = 0; } if (b.at <= 0 || !b.aim) { b.aim = [o.x, o.y]; for (let i = Math.min(b.path.length - 1, 30); i >= 0; i--) if (this.clear(n.x, n.y, ...b.path[i])) { b.aim = b.path[i]; break; } b.at = .4; }
    const want = bearing(n.x, n.y, ...b.aim), w = this.wind.dir, r = diff(want - w); let c = want; b.mode = 'Sailing';
    const blocked = d => { const s = Math.sin(d * RAD), q = -Math.cos(d * RAD); if (hitsBridge(n.x, n.y, n.x + s * 260, n.y + q * 260)) return true; for (let m = 60; m <= 260; m += 50) { const x = n.x + s * m, y = n.y + q * m; if (isLand(x, y) || depthAt(x, y) < n.draft + 1.5) return true; } return false; };
    if (Math.abs(r) < 47 || Math.abs(r) > 158) { const up = Math.abs(r) < 47, m = up ? 48 : 155, y = norm(w + m), z = norm(w - m); b.tack ||= Math.abs(diff(want - y)) < Math.abs(diff(want - z)) ? 1 : -1; let g = b.tack > 0 ? y : z, e = b.tack > 0 ? z : y; const p = blocked(g), u = blocked(e); if (n.t - b.tackT > 8 && (Math.abs(diff(want - e)) + 30 < Math.abs(diff(want - g)) || p && !u)) { b.tack *= -1; b.tackT = n.t; [g, e] = [e, g]; } if (up && p && u && b.motor <= 0) { b.motor = 30; b.bestT = n.t; this.say('Too narrow to tack here. The captain motors through.'); } c = g; b.mode = up ? 'Tacking upwind' : 'Jibing downwind'; } else b.tack = 0;
    for (const d of this.traffic) if (Math.hypot(d.x - n.x, d.y - n.y) < (d.k === 'ship' ? 650 : 260)) { const y = diff(bearing(n.x, n.y, d.x, d.y) - n.h); if (Math.abs(y) < 55) { c = norm(c + (y > 0 ? -1 : 1) * 45); if (blocked(c)) c = want; b.mode = 'Giving way to a ' + d.name; } }
    const l = Math.hypot(o.x - n.x, o.y - n.y); if (l < b.best - 80) { b.best = l; b.bestT = n.t; } if (n.t - b.bestT > 30 && b.motor <= 0) { b.motor = 50; b.bestT = n.t; this.say('Tight spot. The captain fires up the engine for a bit.'); }
    if (b.motor > 0) { b.motor -= t; c = want; b.mode = 'Motoring'; if (b.motor <= 0) { b.best = l; b.bestT = n.t; } } return Math.max(-1, Math.min(1, diff(c - n.h) / 15));
  }
}
