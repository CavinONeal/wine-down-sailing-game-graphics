import * as THREE from 'three';
import { Sky, FSQ_VERT } from './sky.js';
import { Ocean } from './ocean.js';
import { World } from './world.js';
import { Game, RAD, KT, UT, REACH, compass, clock, PENALTY, diff } from './game.js';
import { S, STOPS, BUOYS, LAND, CHANNEL, BRIDGE, CHART, NAMES, X0, X1, Y0, Y1 } from './bay.js';
import { BoatModel, setNightLights } from './boat.js';
import { Sound } from './audio.js';

const DEG = RAD, KN = .5144;
const $ = id => document.getElementById(id), Q = new URLSearchParams(location.search), clamp = (x, a, b) => Math.min(b, Math.max(a, x)), mix = (a, b, t) => a + (b - a) * t;
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem('bay3d.' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('bay3d.' + k, JSON.stringify(v)); } catch {} } };
const touch = matchMedia('(pointer:coarse)').matches; document.body.classList.toggle('touch', touch);

const TIMES = {
  noon: { az: 215, el: 52, sun: [20, 20, 20], cover: .56, seed: 4.2, exposure: .155 },
  gold: { az: 262, el: 7.5, sun: [22, 21, 20], cover: .53, seed: 11.3, exposure: .30 },
  moon: { az: 238, el: 24, sun: [.034, .042, .058], cover: .54, seed: 23.1, exposure: 46, night: true } };
const WINDS = { light: 8, trade: 12, fresh: 17 };
const TIERS = {
  low: { fft: 128, meshA: 230, meshR: 220, wake: 384, sky: 2048, steps: 40, bed: 512, terrain: 24, trees: 2600, houses: 70, msaa: 0, aniso: 4, refl: .35, shadow: 1024, px: 1 },
  mid: { fft: 256, meshA: 320, meshR: 330, wake: 512, sky: 4096, steps: 64, bed: 1024, terrain: 40, trees: 5200, houses: 130, msaa: 4, aniso: 8, refl: .5, shadow: 2048, px: 1.25 },
  high: { fft: 256, meshA: 460, meshR: 500, wake: 768, sky: 6144, steps: 96, bed: 1024, terrain: 56, trees: 8500, houses: 190, msaa: 4, aniso: 16, refl: .6, shadow: 2048, px: 2 } };

let tier = Q.get('q') || store.get('tier', touch ? 'low' : 'mid'); if (!TIERS[tier]) tier = 'mid';
const cfg = { ...TIERS[tier] }; if (Q.get('sky')) cfg.sky = +Q.get('sky');
const opts = { time: Q.get('time') || store.get('time', 'gold'), wind: Q.get('wind') || store.get('wind', 'trade'), muted: store.get('muted', false) };
if (!TIMES[opts.time]) opts.time = 'gold'; if (!WINDS[opts.wind]) opts.wind = 'trade';

let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: false, powerPreference: 'high-performance' }); if (!renderer.extensions.has('EXT_color_buffer_float') && !renderer.extensions.has('EXT_color_buffer_half_float')) throw 0; }
catch { $('load').textContent = 'This game needs WebGL 2. Turn on hardware acceleration in your browser settings, then reload.'; throw new Error('WebGL 2 unavailable'); }
renderer.extensions.has('OES_texture_float_linear');
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.toneMapping = THREE.NoToneMapping; renderer.info.autoReset = false;

const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(50, 1, .4, 14000); scene.fog = new THREE.FogExp2(0xffffff, .00032);
const sun = new THREE.DirectionalLight(0xffffff, 1); sun.castShadow = true; sun.shadow.mapSize.set(cfg.shadow, cfg.shadow); Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 1, far: 90 }); sun.shadow.bias = -.0006; sun.shadow.normalBias = .03; sun.shadow.radius = 2; scene.add(sun, sun.target);
const sky = new Sky(renderer, cfg.sky); sky.bakeMat.uniforms.uSteps.value = cfg.steps; scene.add(sky.dome);
const wind = { from: Math.PI, kn: 12, vx: 0, vz: 0, to: 0 }, sound = new Sound(); sound.muted = opts.muted;

// ---------- post: HDR scene, soft bloom, filmic grade ----------
const HF = { type: THREE.HalfFloatType, format: THREE.RGBAFormat }, main = new THREE.WebGLRenderTarget(4, 4, { ...HF, samples: cfg.msaa }), chain = [0, 1, 2, 3, 4, 5].map(() => new THREE.WebGLRenderTarget(4, 4, { ...HF, depthBuffer: false }));
const post = (f, u, extra) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: FSQ_VERT, fragmentShader: 'in vec2 vUv; out vec4 o;\n' + f, uniforms: u, depthTest: false, depthWrite: false, ...extra });
const mDown = post(`uniform sampler2D t; uniform vec2 px; uniform float first; void main(){ vec3 c = vec3(0.); for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){ vec3 s = texture(t, vUv+vec2(i,j)*px).rgb; s = min(s, vec3(1e4)); if (first>0.) { float l = max(s.r,max(s.g,s.b))*first; s *= smoothstep(.75,2.2,l); s /= 1.+max(s.r,max(s.g,s.b))*first*.05; } float w = (2.-abs(float(i)))*(2.-abs(float(j)))/16.; c += s*w; } o = vec4(c,1.); }`, { t: { value: null }, px: { value: new THREE.Vector2() }, first: { value: 0 } });
const mUp = post(`uniform sampler2D t; uniform vec2 px; void main(){ vec3 c = vec3(0.); for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++) c += texture(t, vUv+vec2(i,j)*px).rgb*(2.-abs(float(i)))*(2.-abs(float(j)))/16.; o = vec4(c*.82,1.); }`, { t: { value: null }, px: { value: new THREE.Vector2() } }, { blending: THREE.AdditiveBlending, transparent: true });
const mOut = post(`uniform sampler2D t, b; uniform float ex, uT, sat; uniform vec2 res;
  vec3 aces(vec3 v){ v = mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777)*v; vec3 a = v*(v+.0245786)-.000090537, c = v*(.983729*v+.4329510)+.238081; return clamp(mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602)*(a/c),0.,1.); }
  void main(){ vec3 c = texture(t,vUv).rgb + texture(b,vUv).rgb*.11; vec2 q = vUv-.5; c *= 1.-dot(q,q)*.42; c = aces(c*ex*1.7); float l = dot(c,vec3(.2126,.7152,.0722)); c = max(mix(vec3(l),c,sat),0.); c = mix(c*12.92, 1.055*pow(c,vec3(1./2.4))-.055, step(.0031308,c)); c += (fract(sin(dot(gl_FragCoord.xy+uT,vec2(12.9898,78.233)))*43758.5453)-.5)/160.; o = vec4(c,1.); }`,
  { t: { value: main.texture }, b: { value: chain[0].texture }, ex: { value: 1 }, uT: { value: 0 }, sat: { value: 1.1 }, res: { value: new THREE.Vector2() } });
const pq = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mOut), ps = new THREE.Scene(), pc = new THREE.Camera(); pq.frustumCulled = false; ps.add(pq);
const blit = (m, rt, clear = true) => { pq.material = m; renderer.autoClear = clear; renderer.setRenderTarget(rt); renderer.render(ps, pc); renderer.autoClear = true; };
let scale = +Q.get('scale') || store.get('scale.' + tier, 1), W = 0, H = 0;
function resize() {
  const w = innerWidth, h = innerHeight, pr = Math.min(devicePixelRatio || 1, cfg.px); renderer.setPixelRatio(pr); renderer.setSize(w, h, false); W = Math.max(2, Math.round(w * pr * scale)); H = Math.max(2, Math.round(h * pr * scale));
  main.setSize(W, H); let a = W, b = H; chain.forEach(c => { a = Math.max(1, a >> 1); b = Math.max(1, b >> 1); c.setSize(a, b); }); cam.aspect = w / h; cam.fov = w < h ? 66 : 50; cam.updateProjectionMatrix();
}
addEventListener('resize', resize);

// ---------- spray ----------
const NS = 700, sp = { p: new Float32Array(NS * 3), v: new Float32Array(NS * 3), a: new Float32Array(NS * 2), l: new Float32Array(NS), i: 0 }; const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(sp.p, 3)); sg.setAttribute('s', new THREE.BufferAttribute(sp.a, 2));
const sprayMat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, transparent: true, depthWrite: false, uniforms: { h: { value: 1 }, c: { value: new THREE.Vector3() } }, vertexShader: `in vec2 s; out float a; uniform float h; void main(){ vec4 p = modelViewMatrix*vec4(position,1.); a = s.y*smoothstep(2.,8.,-p.z); gl_Position = projectionMatrix*p; gl_PointSize = clamp(s.x*h/-p.z, 1., 120.); }`, fragmentShader: `in float a; out vec4 o; uniform vec3 c; void main(){ vec2 q = gl_PointCoord-.5; float r = length(q)*2.; float d = pow(max(0.,1.-r),1.7); o = vec4(c, d*a); }` });
const spray = new THREE.Points(sg, sprayMat); spray.frustumCulled = false; scene.add(spray);
function emit(x, y, z, vx, vy, vz, s) { const i = sp.i = (sp.i + 1) % NS; sp.p.set([x, y, z], i * 3); sp.v.set([vx, vy, vz], i * 3); sp.a[i * 2] = s; sp.l[i] = 1; }
function stepSpray(dt) { for (let i = 0; i < NS; i++) { if (sp.l[i] <= 0) { sp.a[i * 2 + 1] = 0; continue; } sp.l[i] -= dt * 1.15; const j = i * 3; sp.v[j + 1] -= 8.5 * dt; const k = Math.exp(-dt * 1.1); sp.v[j] = mix(wind.vx * .5, sp.v[j], k); sp.v[j + 2] = mix(wind.vz * .5, sp.v[j + 2], k); for (let c = 0; c < 3; c++) sp.p[j + c] += sp.v[j + c] * dt; sp.a[i * 2] *= 1 + dt * 1.6; sp.a[i * 2 + 1] = Math.max(0, sp.l[i]) * .34; if (sp.p[j + 1] < -.4) sp.l[i] = 0; } sg.attributes.position.needsUpdate = sg.attributes.s.needsUpdate = true; }

// ---------- game ----------
let world, ocean, player, helpers = [], models = [], mode = 'load', msgT = 0, camMode = 0, autoCam = 0, paused = false, ready = false, simT = 0, logOpen = false, cardT = 0;
const orbit = { yaw: 0, pitch: 0, zoom: 1, idle: 9 }, camPos = new THREE.Vector3(), camAt = new THREE.Vector3();
const toast = $('msg'); function say(t, s = 4) { if (mode === 'menu') return; toast.textContent = t; toast.classList.add('on'); msgT = s; }
const G = new Game({ say, sound: k => mode !== 'menu' && sound.play(k), points: p => { if (mode === 'menu') return; const e = document.createElement('b'); e.textContent = (p > 0 ? '+' : '−') + Math.abs(p); e.className = p > 0 ? 'up' : 'dn'; $('pops').append(e); setTimeout(() => e.remove(), 1700); },
  arrive(g, all) { if (mode === 'menu') { if (all) G.n.visited = []; G.pick(); return; } $('cardN').textContent = `Stop ${g.i + 1} of 21`; $('cardH').textContent = all ? 'Tour complete' : g.n; $('cardP').textContent = all ? `You reached all 21 stops in ${clock(G.n.t)}${G.n.jibes ? `, with ${G.n.jibes} accidental jibe${G.n.jibes > 1 ? 's' : ''}` : ''}. Welcome home.` : g.d; $('card').classList.add('on'); cardT = G.race?.on ? 5 : 11; list(); if (g.i === 15) world.nextShow = simT + 1.5; if (!G.race) store.set('tour', all ? null : { x: G.n.x, y: G.n.y, h: G.n.h, visited: G.n.visited, target: G.n.target, t: G.n.t, jibes: G.n.jibes, order: G.n.order }); ui(); },
  finish(r) { const t = Math.round(r.score), key = 'best' + r.min, old = store.get(key, 0), pct = r.moveT ? Math.round(r.trimT / r.moveT * 100) : 0; if (t > old) store.set(key, t); mode = 'done'; $('place').textContent = `${t} points`; $('bestT').textContent = `${r.min}-minute race. ${t > old ? 'New best score.' : `Your best is ${old}.`}${G.n.auto ? ' Easy trim was on, so no trim bonus.' : ''}`;
    $('sum').replaceChildren(...[[`Stops reached (${r.stops})`, r.stops * 100], [`Sail trim, good ${pct}% of the time`, Math.round(r.trim)], ...Object.entries(r.pen).map(([k, v]) => [`${PENALTY[k][1]} (${v})`, v * PENALTY[k][0]])].map(([a, b]) => { const e = document.createElement('tr'); e.innerHTML = '<td></td><td></td>'; e.cells[0].textContent = a; e.cells[1].textContent = b; return e; })); $('again').dataset.min = r.min; sound.play('bell'); ui(); } });
G.showTarget = false; G.n.auto = store.get('auto', true); G.n.draft = store.get('draft', 5.8);

function setWind() { G.wind.base = WINDS[opts.wind]; wind.kn = WINDS[opts.wind]; ocean.setSea(wind.kn * .5 + 1.1, G.wind.dir * RAD); }
async function setTime(show) {
  const P = TIMES[opts.time]; for (const f of sky.bake(P, tier === 'low' ? 12 : 40)) { if (show) bar(.45 + f * .5); await new Promise(r => setTimeout(r)); }
  scene.environment = sky.env.texture; const c = sky.sunColor; sun.color.copy(c); sun.intensity = 1; scene.fog.color.copy(sky.haze); mOut.uniforms.ex.value = P.exposure; mOut.uniforms.sat.value = P.night ? .92 : 1.12;
  const u = ocean.mat.uniforms, z = sky.haze, L = (c.r + c.g + c.b) / 3; u.uSunE.value.set(c.r, c.g, c.b); u.uAmb.value.set(z.r * .34 + L * .010, z.g * .42 + L * .017, z.b * .55 + L * .032); sprayMat.uniforms.c.value.set(c.r, c.g, c.b).multiplyScalar(.16).add(u.uAmb.value); setNightLights(P.night);
}
const bar = f => $('bar').style.transform = `scaleX(${f})`, breathe = () => new Promise(r => setTimeout(r, 15));
const mkBoat = () => ({ x: 0, z: 0, heading: 0, v: 0, vv: 0, heel: 0, rudder: 0, boom: 0, luff: 0, fill: 1, aws: 0, y: 0, pitch: 0, roll: 0, vy: 0, slam: 0, prev: { x: 0, z: 0 } });

async function boot() {
  resize(); await breathe(); try { await Promise.race([Promise.all(['700 104px Cinzel', '118px "Great Vibes"', '700 78px "Barlow Condensed"'].map(f => document.fonts.load(f, 'WINEDOWN Sailing 21'))), new Promise(r => setTimeout(r, 4000))]); } catch {} bar(.05); await breathe();
  world = new World(scene, cfg); world.smoke.material = sprayMat; bar(.28); await breathe(); ocean = new Ocean(renderer, scene, sky, world, cfg); setWind(); bar(.4); await breathe();
  player = mkBoat(); helpers = [mkBoat(), mkBoat()]; models = [new BoatModel(scene, { hull: '#f6f5f0', accent: '#14163f', name: 'WINEDOWN' }), new BoatModel(scene, { hull: '#16324f', accent: '#ecd9a2', crew: false, logo: '' }), new BoatModel(scene, { hull: '#7b2d26', accent: '#7b2d26', crew: false, logo: '' })]; bar(.45); await breathe();
  await setTime(true); drawChart(); toMenu(); ready = true; bar(1); $('load').classList.add('gone'); requestAnimationFrame(loop); window.__ready = true;
}
function sync(snap) { const n = G.n; player.prev.x = snap ? n.x / S : player.x; player.prev.z = snap ? n.y / S : player.z; player.x = n.x / S; player.z = n.y / S; player.heading = n.h * RAD; G.traffic.slice(4).forEach((o, i) => { const b = helpers[i]; b.prev.x = snap ? o.x / S : b.x; b.prev.z = snap ? o.y / S : b.z; b.x = o.x / S; b.z = o.y / S; b.heading = o.h * RAD; }); }
function snapCam() { orbit.yaw = orbit.pitch = 0; orbit.zoom = 1; camPos.set(1e6, 0, 0); }
function toMenu() { paused = false; closeLog(); mode = 'menu'; G.fresh(); Object.assign(G.n, { x: -900, y: 420, h: 250, v: 4.5 * KT, pilot: true, target: 13, order: false, visited: [0, 1, 2, 3, 20, 10, 9] }); G.showTarget = false; sync(true); snapCam(); $('cont').hidden = !store.get('tour', null); const a = store.get('best5', 0), b = store.get('best10', 0); $('best').textContent = a || b ? `Best scores: 5 minutes ${a || 'none yet'}, 10 minutes ${b || 'none yet'}` : ''; ui(); }
function start(kind, arg) {
  sound.start(); paused = false; closeLog(); mode = 'play'; if (kind === 'race') G.startRace(arg || 5); else if (kind === 'ride') G.startRide(); else G.startFree(kind === 'cont' ? store.get('tour', null) : null); G.b.path = []; G.b.aim = null; if (kind === 'race') setWind();
  G.showTarget = true; sync(true); snapCam(); camMode = 0; autoCam = kind === 'ride' ? 12 : 0; list(); $('card').classList.remove('on'); ui();
}
function ui() { document.body.dataset.mode = mode; $('pause').hidden = !paused; $('auto').checked = $('auto2').checked = G.n.auto; $('order').checked = G.n.order; $('draft').value = String(G.n.draft); $('pilot').hidden = !(mode === 'play' && G.n.pilot); $('ff').textContent = `Speed ${G.n.ff}×`; $('home').inert = mode !== 'menu'; }
function list() { $('stops').replaceChildren(...STOPS.map(s => { const li = document.createElement('li'), b = document.createElement('button'), n = document.createElement('b'), t = document.createElement('span'); n.textContent = s.i + 1; t.textContent = s.n; b.append(n, t); li.className = G.n.target === s.i ? 'tgt' : G.n.visited.includes(s.i) ? 'done' : ''; b.onclick = () => { G.n.target = s.i; G.n.order = false; closeLog(); list(); ui(); say(`Course set for ${s.n}`); }; li.append(b); return li; })); }
const closeLog = () => { logOpen = false; $('log').classList.remove('open'); $('bLog').setAttribute('aria-expanded', false); $('log').inert = true; };

function sim(dt) { simT += dt; const T = G.n.target; const f = G.n.pilot ? G.n.ff : 1; for (let i = 0; i < f; i++) { const ff = G.n.ff; G.n.ff = 1; G.step(dt); G.n.ff = ff; } if (T !== G.n.target) list(); }
function pose(dt) {
  sync(); const n = G.n, c = G.cond, b = player, w = G.wind, k = r => 1 - Math.exp(-dt * r), kn = G.kn; wind.from = w.dir * RAD; wind.to = wind.from + Math.PI; wind.vx = Math.sin(wind.to) * w.kn * KN; wind.vz = -Math.cos(wind.to) * w.kn * KN;
  b.kn = kn; b.v = kn * KN * 1.75; b.vv = n.v / S * (n.pilot ? n.ff : 1); b.rudder = mix(b.rudder, G.steer || 0, k(6)); b.boom = (G.boom ?? 0) * RAD; const motor = n.pilot && G.b.motor > 0, lf = c.a < 40 ? 1 : c.e > 8 ? Math.min(1, (c.e - 8) / 26) : 0; b.luff = mix(b.luff, lf, k(5)); b.fill = 1 - b.luff * .85;
  const ax = Math.sin(c.rel * RAD) * w.kn, ay = Math.cos(c.rel * RAD) * w.kn + kn; b.aws = Math.hypot(ax, ay); const g = world.gust(b.x, b.z); const press = (b.aws / 16) ** 2 * Math.sin(Math.min(c.a, 110) * RAD) * (1 - lf * .9) * (c.e < -8 ? 1.15 : 1) * (.75 + g * .5) * (motor ? .4 : 1); b.heel = mix(b.heel, -Math.sign(c.rel || 1) * clamp(press * .27, 0, .46), k(1.5));
  helpers.forEach((h, i) => { const o = G.traffic[4 + i], r = diff(w.dir - o.h), a = Math.abs(r); h.v = o.kn * KN * 1.45; h.vv = o.kn * KT / S; h.boom = mix(h.boom, -Math.sign(r) * clamp(a * .5 - 8, 8, 80) * RAD, k(3)); h.heel = mix(h.heel, -Math.sign(r) * .22 * Math.sin(a * RAD), k(1.5)); h.luff = a < 35 ? .5 : 0; h.fill = 1 - h.luff * .6; });
}
function bowSpray(b, dt) {
  if (b.v < 2 || Math.hypot(b.x - player.x, b.z - player.z) > 90) return; const s = Math.sin(b.heading), c = Math.cos(b.heading), k = Math.max(0, b.slam) * 9 + Math.max(0, b.v - 3.4) * .2, n = Math.min(12, (k * 34 + (b.v - 2) * 6) * dt); let q = Math.floor(n) + (Math.random() < n % 1 ? 1 : 0);
  while (q-- > 0) { const d = Math.random() < .5 ? -1 : 1, f = 5.3 - Math.random() * 1.6, r = (5.9 - f) * .55 * d, x = b.x + s * f + c * r, z = b.z - c * f + s * r, o = .7 + Math.random() * 1.5; emit(x, b.y + .22, z, s * b.vv * .8 + c * d * o * 1.3, .7 + Math.random() * (1 + Math.min(k, 1.5) * 1.9), -c * b.vv * .8 + s * d * o * 1.3, .16 + Math.random() * .32); }
}

// ---------- camera ----------
const CAMS = ['Chase', 'Helm', 'High', 'Leeward', 'Bow']; let camD = 1;
function camera(dt) {
  orbit.idle += dt; const b = player, t = simT; if (G.n.pilot && mode === 'play' && autoCam && !paused && (autoCam -= dt) <= 0) { autoCam = 13; camMode = [3, 0, 4, 2][CAMI++ % 4]; }
  let r, h, k = 3.4, pos; const at = new THREE.Vector3(b.x, b.y + 4.2, b.z), side = Math.sign(b.boom) || 1;
  if (mode === 'menu') { const az = TIMES[opts.time].az * DEG, a = az + Math.PI + .40 + Math.sin(t * .05) * .25 + orbit.yaw, wide = innerWidth > 800; r = wide ? 23 : 30; pos = new THREE.Vector3(b.x + Math.sin(a) * r, b.y * .3 + 3 + orbit.pitch * 14, b.z - Math.cos(a) * r); at.y = b.y * .3 + (wide ? 6.6 : 1.5); const w = wide ? 6.5 : 0; at.x += Math.cos(a) * w; at.z += Math.sin(a) * w; }
  else if (camMode === 1 || camMode === 4) { const a = b.heading, s = Math.sin(a), c = Math.cos(a), bow = camMode === 4, f = bow ? 8.5 : -6.3, w = bow ? side * 3.6 : -side * .75; pos = new THREE.Vector3(b.x + s * f + c * w, b.y + (bow ? 1.9 : 3.05), b.z - c * f + s * w); const v = a + orbit.yaw * 1.2 + (bow ? Math.PI + side * -.12 : 0); at.set(pos.x + Math.sin(v) * 20, pos.y + (bow ? 3 : -.4) - orbit.pitch * 16, pos.z - Math.cos(v) * 20); k = 14; }
  else { if (orbit.idle > 3 && camMode !== 2) { orbit.yaw *= Math.exp(-dt * .9); orbit.pitch *= Math.exp(-dt * .9); } r = [19, 0, 52, 15][camMode] * orbit.zoom; h = [6.2, 0, 40, 2.4][camMode] * orbit.zoom; const yaw = b.heading + Math.PI + orbit.yaw + (camMode === 3 ? side * 1.9 : -side * .2), e = clamp(Math.atan2(h, r) + orbit.pitch, .04, 1.4), R = Math.hypot(r, h); pos = new THREE.Vector3(b.x + Math.sin(yaw) * Math.cos(e) * R, b.y * .4 + Math.sin(e) * R, b.z - Math.cos(yaw) * Math.cos(e) * R); if (camMode === 0) { at.x += Math.sin(b.heading) * 5; at.z -= Math.cos(b.heading) * 5; at.y = b.y * .4 + 4; } if (camMode === 3) at.y = b.y + 5.6; }
  // follow in the boat's own frame so quick time never leaves the camera behind
  const mv = new THREE.Vector3(b.x - b.prev.x, 0, b.z - b.prev.z); if (dt) { camPos.add(mv); camAt.add(mv); } const jump = camPos.distanceTo(pos) > 160; camPos.lerp(pos, jump ? 1 : dt ? 1 - Math.exp(-dt * k) : 0); camAt.lerp(at, jump ? 1 : dt ? 1 - Math.exp(-dt * Math.max(k, 5)) : 0);
  const g = Math.max(ocean.height(camPos.x, camPos.z) + .9, world.bedAt(camPos.x, camPos.z) + 2.5); if (camPos.y < g) camPos.y = g; cam.position.copy(camPos); cam.up.set(0, 1, 0); cam.lookAt(camAt); if (camMode === 1 && mode !== 'menu') cam.rotateZ(b.heel * .35);
}
let CAMI = 0;

// ---------- chart ----------
let chart; function drawChart() {
  const c = chart = document.createElement('canvas'); c.width = 900; c.height = Math.round(900 * (Y1 - Y0) / (X1 - X0)); const g = c.getContext('2d'), k = 900 / (X1 - X0), T = (x, y) => [(x - X0) * k, (y - Y0) * k], d = document.createElement('canvas'); d.width = CHART.NX; d.height = CHART.NY; const q = d.getContext('2d'), im = q.createImageData(CHART.NX, CHART.NY), col = [[3, [214, 236, 226]], [6, [172, 216, 212]], [12, [112, 178, 188]], [20, [62, 138, 160]], [30, [38, 108, 136]], [99, [24, 82, 112]]]; CHART.grid.forEach((v, i) => im.data.set([...(v <= 0 ? [172, 216, 212] : col.find(e => v < e[0])[1]), 255], i * 4)); q.putImageData(im, 0, 0); g.imageSmoothingEnabled = true; g.drawImage(d, 0, 0, c.width, c.height);
  for (const p of LAND) { g.beginPath(); p.forEach((v, i) => g[i ? 'lineTo' : 'moveTo'](...T(...v))); g.closePath(); g.fillStyle = '#efe0b4'; g.fill(); g.strokeStyle = '#8d7a4c'; g.lineWidth = 2; g.stroke(); }
  g.strokeStyle = '#ffffff90'; g.setLineDash([8, 7]); g.lineWidth = 3; g.beginPath(); CHANNEL.forEach((v, i) => g[i ? 'lineTo' : 'moveTo'](...T(...v))); g.stroke(); g.setLineDash([]); g.strokeStyle = '#14163f'; g.lineWidth = 5; const B = BRIDGE, at = s => T(B.A[0] + B.ux * s, B.A[1] + B.uy * s); g.beginPath(); g.moveTo(...at(0)); g.lineTo(...at(B.mid - 260)); g.moveTo(...at(B.mid + 260)); g.lineTo(...at(B.L)); g.stroke();
  for (const b of BUOYS) { g.fillStyle = b.red ? '#c02a22' : '#12823c'; g.beginPath(); g.arc(...T(b.x, b.y), 5, 0, 7); g.fill(); } g.fillStyle = '#4b431fc0'; g.font = '600 25px "Barlow Condensed",sans-serif'; g.textAlign = 'center'; for (const [n, x, y] of NAMES) { g.fillStyle = /Bay$|Gulf$/.test(n) ? '#ffffffb8' : '#4b431fd0'; g.fillText(n, ...T(x, y)); }
}
function map() { const m = $('map'), pr = Math.min(2, devicePixelRatio || 1), w = m.clientWidth * pr | 0, h = m.clientHeight * pr | 0; if (!w) return; if (m.width !== w || m.height !== h) { m.width = w; m.height = h; } const g = m.getContext('2d'), k = w / (X1 - X0), T = (x, y) => [(x - X0) * k, (y - Y0) * k], big = w / pr > 400; g.drawImage(chart, 0, 0, w, h);
  for (const s of STOPS) { const [x, y] = T(s.x, s.y), t = G.n.target === s.i, v = G.n.visited.includes(s.i), r = (big ? t ? 12 : 9 : t ? 5 : 2.8) * pr; g.fillStyle = t ? '#ff6b4a' : v ? '#2f9e62' : '#ffd166'; g.strokeStyle = '#14163f'; g.lineWidth = pr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); if (big || t) g.stroke(); if (big) { g.fillStyle = v || t ? '#fff' : '#14163f'; g.font = `700 ${11 * pr}px Barlow,sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s.i + 1, x, y + pr * .5); } }
  for (const o of G.traffic) { const [x, y] = T(o.x, o.y), r = (o.k === 'ship' ? 3.4 : 2) * pr; g.fillStyle = o.k === 'ship' ? '#7a1f1f' : '#fff'; g.fillRect(x - r, y - r, r * 2, r * 2); } g.save(); g.translate(...T(G.n.x, G.n.y)); g.rotate(G.n.h * RAD); const q = (big ? 1.7 : 1.15) * pr; g.scale(q, q); g.fillStyle = '#fff'; g.strokeStyle = '#14163f'; g.lineWidth = 1.6; g.beginPath(); g.moveTo(0, -8); g.lineTo(5, 6); g.lineTo(0, 3.4); g.lineTo(-5, 6); g.closePath(); g.fill(); g.stroke(); g.restore(); }

// ---------- instruments ----------
let hudT = 0; const P3 = new THREE.Vector3();
function hud(dt) {
  if (msgT > 0 && (msgT -= dt) <= 0) toast.classList.remove('on'); if (cardT > 0 && (cardT -= dt) <= 0) $('card').classList.remove('on'); if (mode === 'menu') return; const n = G.n, c = G.cond, tag = $('tag'), s = STOPS[n.target];
  if (s && mode === 'play') { const d = Math.hypot(s.x - n.x, s.y - n.y); P3.set(s.x / S, 10, s.y / S).project(cam); const back = P3.z > 1; let x = (P3.x * .5 + .5) * innerWidth, y = (-P3.y * .5 + .5) * innerHeight; const pad = 74; if (back) x = innerWidth - x; const off = back || x < pad || x > innerWidth - pad; if (off) { x = back ? (x < innerWidth / 2 ? pad : innerWidth - pad) : clamp(x, pad, innerWidth - pad); y = innerHeight * .42; } tag.style.transform = `translate(${x}px,${clamp(y - 60, 130, innerHeight - 290)}px)`; tag.className = off ? (x < innerWidth / 2 ? 'left' : 'right') : ''; if (hudT <= 0) { $('tagN').textContent = `${s.i + 1} ${s.n}`; $('tagD').textContent = `${(d / 1852).toFixed(1)} nm`; } tag.hidden = false; } else tag.hidden = true;
  $('dialRose').setAttribute('transform', `rotate(${-n.h})`); $('dialWind').setAttribute('transform', `rotate(${c.rel})`); $('dialBoom').setAttribute('transform', `rotate(${-(G.boom ?? 0)})`); if (s) $('dialGo').setAttribute('transform', `rotate(${Math.atan2(s.x - n.x, -(s.y - n.y)) / RAD - n.h})`); $('dialGo').style.display = s ? '' : 'none';
  $('trimNow').style.left = n.s / 90 * 100 + '%'; $('trimBest').style.left = Math.max(0, c.id - 9) / 90 * 100 + '%'; $('trimBest').style.display = c.a < 40 ? 'none' : '';
  if ((hudT -= dt) > 0) return; hudT = .12; $('kn').textContent = G.kn.toFixed(1); $('tw').textContent = `${Math.round(G.wind.kn)} ${compass(G.wind.dir)}`; const ft = G.depth ?? 11; $('ft').textContent = Math.round(ft); $('ft').classList.toggle('warn', ft < n.draft + 3); $('point').textContent = n.pilot && G.b.motor > 0 ? 'Under power' : G.lee > 4 ? 'By the lee' : G.point(c.a);
  const st = $('status'), set = (t, w) => { st.textContent = t; st.className = w || ''; }; n.pilot ? set(`Captain: ${G.b.mode.toLowerCase()}`) : c.a < 40 ? set('In irons. Steer away from the wind.', 'warn') : G.recover > 0 ? set('Accidental jibe. Recovering.', 'warn') : G.lee > 4 ? set('Jibe danger. Steer up, or trim in first.', 'warn') : c.e > 10 ? set('Sails flapping. Trim in.', 'hint') : c.e < -10 ? set('Sails stalled. Ease out.', 'hint') : set(n.auto ? 'Sails trimmed for you' : 'Sails drawing well', 'good');
  const r = G.race; $('clock').textContent = r ? clock(Math.ceil(r.left)) : `${n.visited.length} of 21`; $('clock').classList.toggle('warn', !!r && r.left < 30); $('pts').textContent = r ? `${Math.round(r.score)} points` : `stops, ${clock(n.t)}`; map();
}

// ---------- frame ----------
let last = 0, slow = 0, fast = 0;
function frame(dt) {
  const d = paused || logOpen ? 0 : dt; if (d && mode !== 'done') { const k = Math.max(1, Math.ceil(d / .025)); for (let i = 0; i < k; i++) sim(d / k); } pose(d); if (!d || mode === 'done') { player.prev.x = player.x; player.prev.z = player.z; }
  const near = G.traffic.map((o, i) => ({ o, i, d: Math.hypot(o.x / S - player.x, o.y / S - player.z) })).filter(e => e.i < 4 && e.d < 110).sort((a, b) => a.d - b.d)[0], bs = [player, ...helpers]; if (near) { const o = near.o, w = ghost; w.prev.x = w.id === near.i ? w.x : o.x / S; w.prev.z = w.id === near.i ? w.z : o.y / S; w.id = near.i; w.x = o.x / S; w.z = o.y / S; w.heading = o.h * RAD; w.v = o.k === 'ship' ? 4 : 7.5; w.scale = o.k === 'ship' ? 5.4 : 1.05; bs.push(w); } else { ghost.x = ghost.z = 1e5; bs.push(ghost); }
  ocean.update(d, bs, player); [player, ...helpers].forEach((b, i) => { const far = Math.hypot(b.x - player.x, b.z - player.z) > 900; models[i].root.visible = !far; if (!far) models[i].float(b, ocean, d, simT); bowSpray(b, d); });
  const nas = STOPS[15], dn = Math.hypot(nas.x - G.n.x, nas.y - G.n.y) / S; if (mode !== 'menu' && !TIMES[opts.time].night && world.nextShow && simT > world.nextShow || mode === 'play' && dn < 210 && !world.nextShow) { if (!TIMES[opts.time].night) world.flyby(player); world.nextShow = simT + 90; }
  world.update(d, simT, wind, G, player, ocean, !!TIMES[opts.time].night, emit, cam.position); stepSpray(d); camera(d || (paused ? 0 : dt)); if (paused || logOpen || mode === 'done') sound.quiet(); else if (mode === 'play') { let e = 0; G.traffic.forEach(o => { if (o.k !== 'sail') e = Math.max(e, .16 * (1 - Math.hypot(o.x - G.n.x, o.y - G.n.y) / (o.k === 'ship' ? 1500 : 800))); }); const j = world.show ? clamp(1.1 - Math.abs(world.show.t - 5.2) / 4.5, 0, 1) * .9 : 0; sound.update(player, simT, d, G.n.pilot && G.b.motor > 0 ? .15 : e, j); }
  draw(); hud(dt);
}
const ghost = { x: 1e5, z: 1e5, heading: 0, v: 0, y: 0, solid: true, prev: { x: 1e5, z: 1e5 } };
function draw() { if (window.__nodraw) return;
  renderer.info.reset(); sun.target.position.set(player.x, player.y + 7, player.z); sun.position.copy(sun.target.position).addScaledVector(sky.sunDir, 45); ocean.mat.uniforms.uC.value.copy(cam.position); ocean.mat.uniforms.uT.value = simT; sprayMat.uniforms.h.value = H / (2 * Math.tan(cam.fov * DEG / 2));
  renderer.setClearColor(0, 1); ocean.renderReflection(cam, [sky.dome, spray, ...world.noReflect], Math.round(W * cfg.refl), Math.round(H * cfg.refl)); renderer.setClearColor(0, 1);
  renderer.setRenderTarget(main); renderer.clear(); renderer.render(scene, cam);
  let src = main; chain.forEach((c, i) => { mDown.uniforms.t.value = src.texture; mDown.uniforms.px.value.set(1 / src.width, 1 / src.height); mDown.uniforms.first.value = i ? 0 : mOut.uniforms.ex.value; blit(mDown, c); src = c; });
  for (let i = chain.length - 1; i > 0; i--) { mUp.uniforms.t.value = chain[i].texture; mUp.uniforms.px.value.set(1 / chain[i].width, 1 / chain[i].height); blit(mUp, chain[i - 1], false); } mOut.uniforms.uT.value = simT % 7; blit(mOut, null);
}
function loop(now) {
  requestAnimationFrame(loop); if (window.__hold) return; const raw = (now - last) / 1000; last = now; const dt = clamp(raw, 0, .1); if (dt <= 0) return; frame(dt);
  // keep it smooth: trade resolution for frame rate
  if (!Q.get('scale') && raw < .5) { if (raw > 1 / 42) { slow += raw; fast = 0; } else { fast += raw; slow = Math.max(0, slow - raw * 2); } if (slow > 1.4 && scale > .5) { scale = Math.max(.5, scale - .12); slow = 0; resize(); store.set('scale.' + tier, scale); } if (fast > 12 && scale < 1 && raw < 1 / 55) { scale = Math.min(1, scale + .06); fast = 0; resize(); store.set('scale.' + tier, scale); } }
}

// ---------- input ----------
const keymap = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down' };
const setAuto = v => { G.n.auto = v; store.set('auto', v); if (mode === 'play') say(v ? 'Easy trim on. The sails trim themselves.' : 'You have the sheets. Up trims in, Down eases out.'); ui(); }, nextCam = () => { camMode = (camMode + 1) % CAMS.length; autoCam = 0; orbit.yaw = orbit.pitch = 0; orbit.zoom = 1; say(CAMS[camMode] + ' view', 1.2); }, setPause = v => { if (mode !== 'play') return; paused = v; closeLog(); $('pinfo').textContent = G.race ? `${clock(G.race.left)} left, ${Math.round(G.race.score)} points.` : `${G.n.visited.length} of 21 stops reached.`; ui(); if (v) $('resume').focus(); }, setMute = () => { opts.muted = !opts.muted; store.set('muted', opts.muted); if (!opts.muted) sound.start(); sound.mute(opts.muted); $('mute').classList.toggle('off', opts.muted); }, big = v => { $('map').classList.toggle('big', v ?? !$('map').classList.contains('big')); map(); };
const helm = () => { G.n.pilot = false; G.n.ff = 1; autoCam = 0; camMode = 0; ui(); say('You have the helm.'); }, openLog = () => { if (logOpen) return closeLog(); logOpen = true; $('log').inert = false; $('log').classList.add('open'); $('bLog').setAttribute('aria-expanded', true); list(); };
addEventListener('keydown', e => { if (/^(SELECT|INPUT)$/.test(e.target.tagName) && e.code !== 'Escape') return; if (keymap[e.code] && mode === 'play' && !paused && !logOpen) { G.keys[keymap[e.code]] = true; if (G.n.pilot && !e.repeat) say('The captain is steering. Choose "Take the helm" to steer yourself.', 2); else if (G.n.auto && /up|down/.test(keymap[e.code])) setAuto(false); e.preventDefault(); return; } if (e.repeat || !ready) return; const k = e.code; if (k === 'KeyM') setMute(); if (mode !== 'play') return; if (k === 'KeyC') nextCam(); if (k === 'KeyT') setAuto(!G.n.auto); if (k === 'KeyL') openLog(); if (k === 'KeyN') big(); if (k === 'Escape' && logOpen) closeLog(); else if (k === 'Escape' && $('map').classList.contains('big')) big(false); else if (k === 'Escape' || k === 'KeyP') setPause(!paused); });
addEventListener('keyup', e => { if (keymap[e.code]) G.keys[keymap[e.code]] = false; }); const drop = () => { for (const k in G.keys) G.keys[k] = false; }; addEventListener('blur', drop); document.addEventListener('visibilitychange', () => { if (document.hidden) { drop(); setPause(true); sound.ctx?.suspend(); } else sound.ctx?.resume(); });
let drag = null; const view = $('view'), touches = new Map(); let pinch = 0; view.addEventListener('pointerdown', e => { touches.set(e.pointerId, [e.clientX, e.clientY]); drag = [e.clientX, e.clientY]; big(false); try { view.setPointerCapture(e.pointerId); } catch {} }); view.addEventListener('pointermove', e => { if (!touches.has(e.pointerId)) return; touches.set(e.pointerId, [e.clientX, e.clientY]); if (touches.size === 2) { const [a, b] = [...touches.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) orbit.zoom = clamp(orbit.zoom * pinch / d, .45, 3); pinch = d; return; } orbit.yaw += (e.clientX - drag[0]) * .005; orbit.pitch = clamp(orbit.pitch + (e.clientY - drag[1]) * .004, -.35, 1); drag = [e.clientX, e.clientY]; orbit.idle = 0; }); for (const k of ['pointerup', 'pointercancel']) view.addEventListener(k, e => { touches.delete(e.pointerId); pinch = 0; drag = [...touches.values()][0] || null; }); view.addEventListener('wheel', e => { e.preventDefault(); orbit.zoom = clamp(orbit.zoom * Math.exp(e.deltaY * .001), .45, 3); }, { passive: false });
for (const [id, k] of [['pl', 'left'], ['pr', 'right'], ['pu', 'up'], ['pd', 'down']]) { const el = $(id); el.addEventListener('pointerdown', e => { e.preventDefault(); G.keys[k] = true; if (G.n.auto && /up|down/.test(k)) setAuto(false); try { el.setPointerCapture(e.pointerId); } catch {} }); for (const n of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(n, () => G.keys[k] = false); el.addEventListener('contextmenu', e => e.preventDefault()); }
$('go5').onclick = () => start('race', 5); $('go10').onclick = () => start('race', 10); $('goRide').onclick = () => start('ride'); $('goFree').onclick = () => start('free'); $('cont').onclick = () => start('cont'); $('again').onclick = e => start('race', +e.target.dataset.min); $('menu1').onclick = $('menu2').onclick = toMenu; $('resume').onclick = () => setPause(false); $('restart').onclick = () => start(G.n.pilot ? 'ride' : G.race ? 'race' : 'free', G.race?.min); $('bCam').onclick = nextCam; $('mute').onclick = setMute; $('bPause').onclick = () => setPause(true); $('bLog').onclick = openLog; $('logX').onclick = closeLog; $('map').onclick = () => big(); $('ff').onclick = () => { G.n.ff = G.n.ff >= 4 ? 1 : G.n.ff * 2; ui(); }; $('helm').onclick = helm; $('cardX').onclick = () => $('card').classList.remove('on');
$('auto').onchange = $('auto2').onchange = e => setAuto(e.target.checked); $('order').onchange = e => { G.n.order = e.target.checked; G.pick(); list(); }; $('draft').onchange = e => { G.n.draft = +e.target.value; store.set('draft', G.n.draft); }; $('mute').classList.toggle('off', opts.muted);
let busy = false; for (const r of document.querySelectorAll('input[type=radio]')) { const k = r.name; r.checked = (k === 'tier' ? tier : opts[k]) === r.value; r.onchange = async () => { if (k === 'tier') { store.set('tier', r.value); location.reload(); return; } opts[k] = r.value; store.set(k, r.value); if (k === 'wind') setWind(); else { if (busy) return; busy = true; let was; do { was = opts.time; document.body.classList.add('busy'); await new Promise(r => setTimeout(r, 260)); await setTime(); } while (was !== opts.time); document.body.classList.remove('busy'); busy = false; } }; }
window.__game = { G, start, frame, sim, sync, cam, orbit, renderer, snapCam, setPause, openLog, big, get world() { return world; }, get ocean() { return ocean; }, get player() { return player; }, get mode() { return mode; }, set camMode(v) { camMode = v; autoCam = 0; }, camPos, camAt };
boot().catch(e => { console.error(e); $('load').textContent = 'The game could not start on this device: ' + e.message; });
