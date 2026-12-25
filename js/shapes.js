// Small modelling kit: parts are collected per material and merged into single meshes.
import * as THREE from 'three';
import { mergeGeometries } from 'utils';
export const V = (x, y, z) => new THREE.Vector3(x, y, z);
export const hash = (x, y = 0) => { let h = Math.imul(Math.round(x * 91), 374761393) + Math.imul(Math.round(y * 77), 668265263) | 0; h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967295; };
const ih = (x, y) => { let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) | 0; h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967295; };
export const noise = (x, y) => { const i = Math.floor(x), j = Math.floor(y); let f = x - i, g = y - j; f = f * f * (3 - 2 * f); g = g * g * (3 - 2 * g); const a = ih(i, j), b = ih(i + 1, j), c = ih(i, j + 1), d = ih(i + 1, j + 1); return a + (b - a) * f + (c - a) * g + (a - b - c + d) * f * g; };
export const fbm = (x, y, o = 4) => { let s = 0, a = .5; for (let i = 0; i < o; i++) { s += a * noise(x, y); x = x * 2.03 + 17; y = y * 2.03 + 9; a *= .5; } return s; };
export const ss = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
export function paint(g, c, f) { const p = g.attributes.position, a = new Float32Array(p.count * 3); for (let i = 0; i < p.count; i++) { const k = f ? f(p.getX(i), p.getY(i), p.getZ(i)) : 1; a.set([c[0] * k, c[1] * k, c[2] * k], i * 3); } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; }
export class Kit {
  constructor() { this.bag = new Map(); this.m = new THREE.Matrix4(); }
  at(x, y, z, ry = 0, s = 1) { this.m.compose(V(x, y, z), new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), ry), V(s, s, s)); return this; }
  add(g, mat) { g = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k); g.applyMatrix4(this.m); if (!this.bag.has(mat)) this.bag.set(mat, []); this.bag.get(mat).push(g); return this; }
  box(w, h, d, x, y, z, m, ry = 0) { return this.add(new THREE.BoxGeometry(w, h, d).rotateY(ry).translate(x, y + h / 2, z), m); }
  cyl(r1, r2, h, x, y, z, m, n = 12) { return this.add(new THREE.CylinderGeometry(r2, r1, h, n).translate(x, y + h / 2, z), m); }
  ball(r, x, y, z, m, sx = 1, sy = 1, sz = 1) { return this.add(new THREE.SphereGeometry(r, 16, 12).scale(sx, sy, sz).translate(x, y, z), m); }
  tube(a, b, r, m, n = 6) { const d = b.clone().sub(a), g = new THREE.CylinderGeometry(r, r, d.length(), n); g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), d.clone().normalize())); const c = a.clone().add(b).multiplyScalar(.5); return this.add(g.translate(c.x, c.y, c.z), m); }
  gable(w, h, d, x, y, z, m, ry = 0) { const s = new THREE.Shape([new THREE.Vector2(-w / 2, 0), new THREE.Vector2(w / 2, 0), new THREE.Vector2(0, h)]); return this.add(new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false }).translate(0, 0, -d / 2).rotateY(ry).translate(x, y, z), m); }
  build(parent, shadow = false) { const out = []; for (const [m, l] of this.bag) { const o = new THREE.Mesh(mergeGeometries(l), m); o.castShadow = shadow; o.receiveShadow = shadow; parent.add(o); out.push(o); } this.bag.clear(); return out; }
}
// generic hull, bow toward -z, waterline at y = 0
export function hullGeo(L, B, H, D, full = .5, rise = .25) { const n = 28, m = 8, p = [], ix = []; const b = t => B / 2 * (t < .5 ? .82 + .18 * Math.sin(t * Math.PI) : Math.pow(Math.max(0, 1 - ((t - .5) / .5) ** (2 + full * 6)), .8)); for (const s of [-1, 1]) for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) { const t = i / n, u = j / m, top = H * (1 + rise * Math.max(0, t - .4) ** 2 * 2.7); p.push(s * b(t) * Math.pow(Math.sin(u * Math.PI / 2), .28 + (1 - full) * .5 + .4 * ss(.6, 1, t)), -D + (top + D) * (1 - Math.cos(u * Math.PI / 2)), L / 2 - L * t - (u - .4) * B * .22 * ss(.75, 1, t)); }
  const w = m + 1, h = (n + 1) * w; for (let s = 0; s < 2; s++) for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { const a = s * h + i * w + j, q = a + w; s ? ix.push(a, a + 1, q, a + 1, q + 1, q) : ix.push(a, q, a + 1, a + 1, q, q + 1); } for (let i = 0; i < n; i++) { const a = i * w + m, c = h + a; ix.push(a, a + w, c, c, a + w, c + w); } for (let j = 0; j < m; j++) ix.push(j, j + 1, h + j, h + j, j + 1, h + j + 1);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(p.length / 3 * 2), 2)); g.setIndex(ix); const f = g.toNonIndexed(); f.computeVertexNormals(); return f; }
export function label(text, { w = 256, h = 128, bg = '#ff6b4a', fg = '#fff', font = '700 92px "Barlow Condensed",sans-serif', round = 24 } = {}) { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); if (bg) { x.fillStyle = bg; x.beginPath(); x.roundRect(4, 4, w - 8, h - 8, round); x.fill(); } x.fillStyle = fg; x.font = font; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, w / 2, h / 2 + 6); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; }
