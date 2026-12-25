// Spectral ocean: a JONSWAP wind sea animated by GPU FFT in three cascades, with crest foam
// from the wave Jacobian, a live wake simulation, planar reflections and depth-tinted shallows.
import * as THREE from 'three';
import { FSQ_VERT, SKY_SAMPLE } from './sky.js';

const G = 9.81, LS = [250, 41, 7], CHOP = 1.15;
export const WAKE_SIZE = 144;

function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

export class Ocean {
  constructor(renderer, scene, sky, world, q) {
    Object.assign(this, { renderer, scene, sky, world, N: q.fft, time: 0 });
    const N = this.N, fl = renderer.extensions.has('EXT_color_buffer_float') ? THREE.FloatType : THREE.HalfFloatType;
    const near = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, type: fl, format: THREE.RGBAFormat, depthBuffer: false, count: 2 };
    this.ping = new THREE.WebGLRenderTarget(N * 3, N, near); this.pong = new THREE.WebGLRenderTarget(N * 3, N, near);
    const out = () => { const t = new THREE.WebGLRenderTarget(N, N, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, count: 2, generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
      t.textures.forEach(x => x.anisotropy = q.aniso); return t; };
    this.casc = LS.map(() => [out(), out()]);
    this.h0 = new THREE.DataTexture(new Float32Array(N * 3 * N * 4), N * 3, N, THREE.RGBAFormat, THREE.FloatType);

    this.qs = new THREE.Scene(); this.qc = new THREE.Camera(); this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); this.quad.frustumCulled = false; this.qs.add(this.quad);
    const pass = (frag, uniforms) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: FSQ_VERT, fragmentShader: 'precision highp float; precision highp sampler2D;\n' + frag, uniforms, depthTest: false, depthWrite: false });
    this.mSpec = pass(`
      layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; uniform sampler2D uH0; uniform float uT, uN; uniform vec3 uL;
      vec2 mul(vec2 a, vec2 b){ return vec2(a.x*b.x-a.y*b.y, a.x*b.y+a.y*b.x); }
      void main(){ ivec2 c = ivec2(gl_FragCoord.xy); int N = int(uN), tile = c.x / N; vec2 n = vec2(c.x - tile*N, c.y); n -= step(uN*.5, n)*uN;
        vec2 k = 6.2831853*n/uL[tile]; float kl = max(length(k), 1e-5); vec4 h = texelFetch(uH0, c, 0); float w = sqrt(${G}*kl)*uT;
        vec2 e = vec2(cos(w), -sin(w)); vec2 H = mul(h.xy, e) + mul(h.zw, vec2(e.x, -e.y)); vec2 iH = vec2(-H.y, H.x);
        vec2 Dx = iH*k.x/kl, Dz = iH*k.y/kl, hx = iH*k.x, hz = iH*k.y, xx = -H*k.x*k.x/kl, zz = -H*k.y*k.y/kl, xz = -H*k.x*k.y/kl;
        #define P(a,b) (a + vec2(-b.y, b.x))
        o0 = vec4(P(Dx,Dz), P(H,xz)); o1 = vec4(P(hx,hz), P(xx,zz)); }`,
      { uH0: { value: this.h0 }, uT: { value: 0 }, uN: { value: N }, uL: { value: new THREE.Vector3(...LS) } });
    this.mFFT = pass(`
      layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; uniform sampler2D a, b; uniform float uN, uS; uniform bool uH;
      vec4 tw(vec4 v, vec2 w){ return vec4(v.x*w.x-v.y*w.y, v.x*w.y+v.y*w.x, v.z*w.x-v.w*w.y, v.z*w.y+v.w*w.x); }
      void main(){ vec2 c = floor(gl_FragCoord.xy); float tile = floor(c.x/uN)*uN; float i = uH ? c.x - tile : c.y;
        float e = floor(i/uS)*(uS*.5) + mod(i, uS*.5), od = e + uN*.5; float ang = 6.2831853*i/uS; vec2 w = vec2(cos(ang), sin(ang));
        ivec2 p = uH ? ivec2(tile+e, c.y) : ivec2(c.x, e), r = uH ? ivec2(tile+od, c.y) : ivec2(c.x, od);
        o0 = texelFetch(a,p,0) + tw(texelFetch(a,r,0), w); o1 = texelFetch(b,p,0) + tw(texelFetch(b,r,0), w); }`,
      { a: { value: null }, b: { value: null }, uN: { value: N }, uS: { value: 2 }, uH: { value: true } });
    this.mOut = pass(`
      layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; uniform sampler2D a, b, uPrev; uniform float uN, uTile, uDt, uFoam;
      void main(){ ivec2 c = ivec2(gl_FragCoord.xy), p = c + ivec2(int(uTile*uN), 0); vec4 A = texelFetch(a,p,0), B = texelFetch(b,p,0); const float L = ${CHOP};
        float J = (1.+L*B.z)*(1.+L*B.w) - L*L*A.w*A.w; float f = clamp((uFoam - J)*2.2, 0., 1.);
        float pr = texelFetch(uPrev, c, 0).a; f = max(f, pr*exp(-uDt*.55) - uDt*.02);
        o0 = vec4(L*A.x, A.z, L*A.y, clamp(f,0.,1.)); o1 = vec4(B.xy, L*B.zw); }`,
      { a: { value: null }, b: { value: null }, uPrev: { value: null }, uN: { value: N }, uTile: { value: 0 }, uDt: { value: 0 }, uFoam: { value: .5 } });

    // wake: small shallow-water solver that follows the player's boat
    const wr = q.wake, wo = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.wr = wr; this.wake = [new THREE.WebGLRenderTarget(wr, wr, wo), new THREE.WebGLRenderTarget(wr, wr, wo)];
    this.wakeO = new THREE.Vector2(); this.hulls = [0, 1, 2, 3].map(() => new THREE.Vector4(1e5, 1e5, 0, 0)); this.hullsP = this.hulls.map(v => v.clone());
    this.mWake = pass(`
      in vec2 vUv; out vec4 o; uniform sampler2D t; uniform vec2 uShift, uO; uniform float uPx, uDt; uniform vec4 uB[4], uP[4]; uniform float uS[4]; 
      float foot(vec2 p, vec4 b){ vec2 d = p - b.xy; float c = cos(b.z), s = sin(b.z); vec2 l = vec2(d.x*c + d.y*s, -d.x*s + d.y*c); // l.y>0 aft
        float z = l.y/6.; float w = 1.75*sqrt(max(0., 1.-pow(max(-z,0.),2.)))*mix(1.,.85,max(z,0.)); return smoothstep(w+.75, w-.75, abs(l.x))*smoothstep(1.12,.80,abs(z)); }
      void main(){ vec2 u = vUv + uShift; vec4 c = texture(t, u); 
        float n = texture(t,u+vec2(uPx,0)).x + texture(t,u-vec2(uPx,0)).x + texture(t,u+vec2(0,uPx)).x + texture(t,u-vec2(0,uPx)).x;
        float fb = (texture(t,u+vec2(uPx,uPx)).z + texture(t,u+vec2(-uPx,uPx)).z + texture(t,u+vec2(uPx,-uPx)).z + texture(t,u-vec2(uPx)).z)*.25;
        float h = c.x, v = c.y; float dx = ${WAKE_SIZE}.*uPx; float k = 14./(dx*dx); 
        v += (n - 4.*h)*k*uDt; v *= exp(-uDt*.9); v += (n - 4.*h)*.9*uDt*uDt*k; h += v*uDt; h *= exp(-uDt*.12);
        float f = mix(c.z, fb, .035)*exp(-uDt*.17) - uDt*.006;
        vec2 p = (vUv-.5)*${WAKE_SIZE}. + uO;
        for (int i=0;i<4;i++){ float z = uS[i]; if (abs(p.x-uB[i].x)>9.*z || abs(p.y-uB[i].y)>9.*z) continue; float a = foot(uB[i].xy+(p-uB[i].xy)/z,uB[i]), b = foot(uP[i].xy+(p-uP[i].xy)/z,uP[i]); float sp = uB[i].w;
          h += (a-b)*.20*clamp(sp/5.,0.,1.2); 
          vec2 d = (p - uB[i].xy)/z; float cc = cos(uB[i].z), s = sin(uB[i].z); vec2 l = vec2(d.x*cc+d.y*s, -d.x*s+d.y*cc);
          float edge = a*(1.-a)*4.; float bow = smoothstep(-3.2,-5.6,l.y); float stern = smoothstep(4.6,5.8,l.y);
          f += (edge*(.12+bow*.9) + a*stern*.9) * smoothstep(1.2,6.5,sp)*uDt*7.; }
        vec2 e = smoothstep(vec2(.5), vec2(.42), abs(vUv-.5)); float ed = e.x*e.y; bool off = any(greaterThan(abs(u-.5), vec2(.5)));
        o = off ? vec4(0.) : vec4(clamp(h,-1.5,1.5)*ed, clamp(v,-9.,9.)*ed, clamp(f,0.,1.)*mix(.9,1.,ed), 1.); }`,
      { t: { value: null }, uShift: { value: new THREE.Vector2() }, uO: { value: this.wakeO }, uPx: { value: 1 / wr }, uDt: { value: 1 / 60 }, uB: { value: this.hulls }, uP: { value: this.hullsP }, uS: { value: this.scales = [1, 1, 1, 1] } });

    this.refl = new THREE.WebGLRenderTarget(8, 8, { type: THREE.HalfFloatType, samples: q.msaa ? 2 : 0, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    this.rcam = new THREE.PerspectiveCamera();
    this.foamTex = foamTexture();
    this.buildMesh(q);
  }

  setSea(U, windFrom) {
    const N = this.N, rnd = rng(77), gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(6.2831853 * rnd());
    const a = windFrom + Math.PI, wx = Math.sin(a), wz = -Math.cos(a), sx = Math.sin(a + .5), sz = -Math.cos(a + .5);
    const F = 45e3, al = .076 * (U * U / (F * G)) ** .22, wp = 22 * (G * G / (U * F)) ** (1 / 3);
    const J = (w, al, wp, g) => al * G * G / w ** 5 * Math.exp(-1.25 * (wp / w) ** 4) * g ** Math.exp(-((w - wp) ** 2) / (2 * (w <= wp ? .07 : .09) ** 2 * wp * wp));
    const S = (kx, kz) => {
      const k = Math.hypot(kx, kz), w = Math.sqrt(G * k), dw = .5 * Math.sqrt(G / k), c = (kx * wx + kz * wz) / k, cs = (kx * sx + kz * sz) / k;
      const d = c > 0 ? 2 / Math.PI * c * c * (.35 + .65 * c * c) / .84 : .012;
      return (J(w, al, wp, 3.3) * d + (cs > 0 ? J(w, .0011, .72, 4) * 2.2 * cs ** 14 : 0)) * dw / k * Math.exp(-k * k * 6e-5);
    };
    const cut = [0, 2 * Math.PI / LS[1] * 6, 2 * Math.PI / LS[2] * 6, 1e9], raw = [], D = this.h0.image.data;
    for (let c = 0; c < 3; c++) {
      const h = new Float32Array(N * N * 2), dk = 2 * Math.PI / LS[c];
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const nx = i < N / 2 ? i : i - N, nz = j < N / 2 ? j : j - N, g1 = gauss(), g2 = gauss(); const k = dk * Math.hypot(nx, nz);
        if (!k || nx === -N / 2 || nz === -N / 2 || k < cut[c] || k >= cut[c + 1]) continue;
        const A = Math.sqrt(S(dk * nx, dk * nz) * dk * dk / 2) / Math.SQRT2; h[(j * N + i) * 2] = g1 * A; h[(j * N + i) * 2 + 1] = g2 * A;
      }
      raw.push(h);
    }
    // the strongest wave trains are also evaluated on the CPU so boats ride the same sea you see
    const modes = [];
    for (let c = 0; c < 3; c++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const p = (j * N + i) * 2, m = (((N - j) % N) * N + (N - i) % N) * 2, o = (j * N * 3 + c * N + i) * 4, h = raw[c];
      D[o] = h[p]; D[o + 1] = h[p + 1]; D[o + 2] = h[m]; D[o + 3] = -h[m + 1];
      const nx = i < N / 2 ? i : i - N, nz = j < N / 2 ? j : j - N;
      if (c < 2 && (nz > 0 || nz === 0 && nx > 0)) { const e = h[p] ** 2 + h[p + 1] ** 2 + h[m] ** 2 + h[m + 1] ** 2; if (e > 1e-7) { const dk = 2 * Math.PI / LS[c], kx = nx * dk, kz = nz * dk, k = Math.hypot(kx, kz); modes.push({ e, kx, kz, k, w: Math.sqrt(G * k), a: h[p], b: h[p + 1], c: h[m], d: -h[m + 1] }); } }
    }
    this.modes = modes.sort((a, b) => b.e - a.e).slice(0, 90); this.h0.needsUpdate = true; this.U = U;
    this.mOut.uniforms.uFoam.value = .38 + Math.min(.32, Math.max(0, (U - 4) * .035));
  }
  prepareCPU() { for (const m of this.modes) { const c = Math.cos(m.w * this.time), s = -Math.sin(m.w * this.time); m.hr = m.a * c - m.b * s + m.c * c + m.d * s; m.hi = m.a * s + m.b * c - m.c * s + m.d * c; } }
  height(x, z) {
    let X = x, Z = z, h = 0; const damp = this.world.damp(x, z);
    for (let it = 0; it < 2; it++) { let dx = 0, dz = 0; h = 0;
      for (const m of this.modes) { const p = m.kx * X + m.kz * Z, c = Math.cos(p), s = Math.sin(p), re = m.hr * c - m.hi * s, im = m.hr * s + m.hi * c; h += re; dx -= im * m.kx / m.k; dz -= im * m.kz / m.k; }
      if (!it) { X = x - 2 * CHOP * dx * damp; Z = z - 2 * CHOP * dz * damp; } }
    return 2 * h * damp;
  }
  _pass(mat, rt) { this.quad.material = mat; this.renderer.setRenderTarget(rt); this.renderer.render(this.qs, this.qc); }

  update(dt, boats, center) {
    this.time += dt; this.prepareCPU();
    const N = this.N; this.mSpec.uniforms.uT.value = this.time; this._pass(this.mSpec, this.ping);
    let a = this.ping, b = this.pong; const f = this.mFFT.uniforms;
    for (const H of [true, false]) for (let s = 2; s <= N; s *= 2) { f.uH.value = H; f.uS.value = s; f.a.value = a.textures[0]; f.b.value = a.textures[1]; this._pass(this.mFFT, b); [a, b] = [b, a]; }
    const o = this.mOut.uniforms; o.a.value = a.textures[0]; o.b.value = a.textures[1]; o.uDt.value = dt;
    this.casc.forEach((c, i) => { o.uTile.value = i; o.uPrev.value = c[0].textures[0]; this._pass(this.mOut, c[1]); c.reverse(); });
    const u = this.mat.uniforms; this.casc.forEach((c, i) => { u['uD' + i].value = c[0].textures[0]; u['uG' + i].value = c[0].textures[1]; });
    boats.forEach((s, i) => u.uBoatY.value[i] = s.solid ? 1e4 : s.y);
    // wake
    this.acc = Math.min((this.acc || 0) + dt, .067); const px = WAKE_SIZE / this.wr, w = this.mWake.uniforms; let n = Math.floor(this.acc * 60 + 1e-6); this.acc -= n / 60;
    const total = n; for (; n > 0; n--) {
      const t = 1 - (n - 1) / total; const nx = Math.round(center.x / px) * px, nz = Math.round(center.z / px) * px;
      w.uShift.value.set((nx - this.wakeO.x) / WAKE_SIZE, (nz - this.wakeO.y) / WAKE_SIZE); this.wakeO.set(nx, nz);
      boats.forEach((s, i) => { if (i > 3) return; this.scales[i] = s.scale || 1; const h = this.hulls[i]; this.hullsP[i].copy(h); const q = s.prev; h.set(q.x + (s.x - q.x) * t, q.z + (s.z - q.z) * t, s.heading, s.v); if (Math.hypot(h.x - this.hullsP[i].x, h.y - this.hullsP[i].y) > 3) this.hullsP[i].copy(h); });
      w.t.value = this.wake[0].texture; this._pass(this.mWake, this.wake[1]); this.wake.reverse();
    }
    u.uWake.value = this.wake[0].texture; this.renderer.setRenderTarget(null);
  }

  buildMesh(q) {
    const A = q.meshA, Rn = q.meshR, pos = new Float32Array(A * Rn * 3), idx = new Uint32Array(A * (Rn - 1) * 6), b = Math.log(9500 / 1.2 + 1) / (Rn - 1);
    let p = 0; for (let j = 0; j < Rn; j++) { const r = 1.2 * (Math.exp(b * j) - 1); for (let i = 0; i < A; i++) { const t = (i + (j & 1) * .5) / A * 6.2831853; pos[p++] = Math.cos(t) * r; pos[p++] = 0; pos[p++] = Math.sin(t) * r; } }
    p = 0; for (let j = 0; j < Rn - 1; j++) for (let i = 0; i < A; i++) { const i1 = (i + 1) % A, a = j * A + i, b1 = j * A + i1, c = a + A, d = b1 + A; if (j & 1) idx.set([a, b1, d, a, d, c], p); else idx.set([a, b1, c, b1, d, c], p); p += 6; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    const W = this.world, U = { uD0: { value: null }, uD1: { value: null }, uD2: { value: null }, uG0: { value: null }, uG1: { value: null }, uG2: { value: null }, uWake: { value: null }, uWakeO: { value: this.wakeO },
      uBed: { value: W.bedTex }, uFoamT: { value: this.foamTex }, uGust: { value: W.gustTex }, uGustO: { value: W.gustO }, uRefl: { value: this.refl.texture }, uRM: { value: new THREE.Matrix4() },
      uSky: this.sky.uniforms.uSky, uSunDir: this.sky.uniforms.uSunDir, uSunE: { value: new THREE.Vector3() }, uAmb: { value: new THREE.Vector3() }, uC: { value: new THREE.Vector3() }, uT: { value: 0 }, uSpace: { value: q.meshA > 300 ? .016 : .026 }, uBoats: { value: this.hulls }, uBoatY: { value: [0, 0, 0, 0] } };
    this.mat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, uniforms: U, side: THREE.DoubleSide,
      vertexShader: `precision highp float; precision highp sampler2D;
      uniform sampler2D uD0,uD1,uD2,uWake,uBed; uniform vec2 uWakeO; uniform vec3 uC; uniform float uSpace; out vec2 vP; out vec3 vW; out float vH;
      float lod(float s, float L){ return max(0., log2(s/(L/${this.N}.))); }
      void main(){ float r = length(position.xz), s = r*uSpace; vec2 p = position.xz + uC.xz; vP = p;
        vec2 bu = p/${W.size}. + .5; float dmp = textureLod(uBed, bu, 0.).y * smoothstep(7000., 2500., r);
        vec3 d = textureLod(uD0, p/${LS[0]}., lod(s,${LS[0]}.)).xyz + textureLod(uD1, p/${LS[1]}., lod(s,${LS[1]}.)).xyz + textureLod(uD2, p/${LS[2]}., lod(s,${LS[2]}.)).xyz;
        d *= dmp; vec2 w = (p - uWakeO)/${WAKE_SIZE}. + .5; if (all(lessThan(abs(w-.5), vec2(.5)))) d.y += textureLod(uWake, w, 0.).x*.8;
        vH = d.y; vec3 P = vec3(p.x, 0., p.y) + d; P.y -= r*r*2.5e-7; vW = P; gl_Position = projectionMatrix*viewMatrix*vec4(P,1.); }`,
      fragmentShader: `precision highp float; precision highp sampler2D; in vec2 vP; in vec3 vW; in float vH; out vec4 o;
      uniform sampler2D uD0,uD1,uD2,uG0,uG1,uG2,uWake,uBed,uFoamT,uRefl,uGust; uniform mat4 uRM; uniform vec2 uWakeO,uGustO; uniform vec3 uSunDir,uSunE,uAmb,uC; uniform float uT; uniform vec4 uBoats[4]; uniform float uBoatY[4]; ${SKY_SAMPLE}
      float foamPat(vec2 p){ return texture(uFoamT, p*.21).r*.6 + texture(uFoamT, p*.083+.37).r*.4; }
      void main(){
        for (int i=0;i<4;i++){ vec2 d = vW.xz - uBoats[i].xy; if (dot(d,d)<36. && vW.y > uBoatY[i]+.32){ float c=cos(uBoats[i].z), s=sin(uBoats[i].z); vec2 l=vec2(d.x*c+d.y*s,-d.x*s+d.y*c); float z=l.y/5.7; if (abs(z)<1. && abs(l.x) < 1.45*sqrt(1.-pow(max(-z,0.),2.))) discard; } }
        vec3 toC = uC - vW; float dist = length(toC); vec3 V = toC/dist;
        float gust = texture(uGust, (vP-uGustO)/900.).r; float gk = .55 + gust*.95;
        vec4 bd = texture(uBed, vP/${W.size}.+.5); float depth = max(-bd.x, 0.); float dmp = bd.y, gulf = bd.z;
        vec4 g0 = texture(uG0, vP/${LS[0]}.), g1 = texture(uG1, vP/${LS[1]}.), g2 = texture(uG2, vP/${LS[2]}.);
        vec4 g = g0*dmp + g1*mix(.35,1.,dmp)*mix(1.,gk,.45) + g2*gk; vec2 sl = g.xy/(1.+max(g.zw, -.7));
        vec2 wu = (vP-uWakeO)/${WAKE_SIZE}.+.5; float wf = 0.; float inW = step(abs(wu.x-.5),.49)*step(abs(wu.y-.5),.49);
        if (inW > 0.) { float e = ${(1 / this.wr).toFixed(6)}; float hx = texture(uWake,wu+vec2(e,0)).x-texture(uWake,wu-vec2(e,0)).x, hz = texture(uWake,wu+vec2(0,e)).x-texture(uWake,wu-vec2(0,e)).x; sl += vec2(hx,hz)/(2.*e*${WAKE_SIZE}.)*1.1; wf = texture(uWake,wu).z; }
        vec3 N = normalize(vec3(-sl.x, 1., -sl.y)); float far = smoothstep(40., 1800., dist);
        N = normalize(mix(N, vec3(0.,1.,0.), far*.55)); float nv = dot(N,V); if (nv < .02) { N = normalize(N + V*(.03-nv)); nv = max(dot(N,V), .02); }
        // slopes too fine to see become roughness instead
        float a = mix(.045, .27, sqrt(smoothstep(6., 1500., dist)))*mix(.8,1.2,gust); 
        vec3 dn1 = dFdx(N), dn2 = dFdy(N); float va = min(dot(dn1,dn1)+dot(dn2,dn2), .5); a = sqrt(sqrt(min(a*a*a*a + va*.035, .02)));
        float F = .02 + .98*pow(1.-nv, 5.*exp(-2.69*a))/(1.+22.7*pow(a,1.5));
        vec3 R = reflect(-V, N); R.y = abs(R.y)*.96 + .02 + a*.18; R = normalize(R); float fw = sqrt(va)*2.; vec3 refl = skyTex(R, max(a*17., log2(fw*float(textureSize(uSky,0).x)/6.28 + 1.)));
        vec4 rc = uRM*vec4(vW.x, vW.y*.3, vW.z, 1.); vec2 ru = rc.xy/rc.w + N.xz*vec2(.9,.55)*min(1., 9./sqrt(dist+20.))*.16; ru.y += .03*far; vec4 rb = textureLod(uRefl, clamp(ru,.001,.999), 1. + 2.2*smoothstep(15.,500.,dist)); rb *= mix(.95,.38,smoothstep(30.,260.,dist)); refl = mix(refl, rb.rgb/max(rb.a,.01), clamp(rb.a,0.,1.));
        // sun glitter
        vec3 H = normalize(uSunDir+V); float nh = max(dot(N,H),0.), nl = max(dot(N,uSunDir),0.), a2 = a*a; a2 *= .55; float dn = nh*nh*(a2-1.)+1.; float D = a2/(3.14159*dn*dn);
        float vis = .25/max(mix(nl,1.,a*.5)*mix(nv,1.,a*.5), .04); float fh = .02+.98*pow(1.-max(dot(V,H),0.),5.); vec3 spec = uSunE*nl*min(D*vis*fh, 60.);
        spec *= mix(1., 0., clamp(rb.a,0.,1.)*.6);
        // light inside the water
        vec3 irr = uSunE*max(uSunDir.y,.0)*.96 + uAmb*3.14159; 
        float crest = max(0., vH*dmp + .35); float thru = pow(max(dot(uSunDir, -V), 0.), 3.)*pow(.5-.5*dot(uSunDir,N), 2.)*crest*3.2;
        vec3 SC = mix(vec3(.007,.044,.046), vec3(.003,.056,.074), gulf); vec3 body = SC*irr*(.5+.55*nv*nv)*.36 + vec3(.004,.062,.058)*uSunE*(thru + .035*crest*max(dot(N,uSunDir),0.));
        // clear shallows over sand and coral
        if (depth < 16.) { vec2 off = -N.xz*min(depth,4.)*.45 - V.xz/max(V.y,.25)*min(depth,3.)*.3; vec2 bp = vP + off; vec4 b2 = texture(uBed, bp/${W.size}.+.5); float dp = max(-b2.x, 0.) + max(vH*dmp,0.)*.4;
          float ca = 1.-abs(texture(uFoamT, bp*.055 + uT*.012).g*2.-1.), cb = 1.-abs(texture(uFoamT, bp*.071 - uT*.014).g*2.-1.); float ca2 = pow(min(ca,cb), 5.)*2.6*exp(-dp*.16);
          float reef = smoothstep(.50,.66, texture(uGust, bp/120.).r)*smoothstep(.7,1.6,dp)*(1.-gulf*.8); vec3 sand = mix(vec3(.62,.55,.40), vec3(.10,.115,.07), reef*.85); 
          float path = dp*(1.+.75/max(V.y+.35,.4)); vec3 ex = exp(-mix(vec3(.62,.21,.26), vec3(.42,.062,.050), gulf)*path*1.1);
          vec3 bot = sand*irr/3.14159*(.62+ca2)*ex*.8; vec3 sc = mix(vec3(.020,.090,.080), vec3(.010,.13,.14), gulf)*irr*.27*(1.-exp(-path*.2)); body = mix(bot + sc, body, smoothstep(3., 13., dp)); }
        vec3 col = mix(body, refl, F) + spec;
        // foam
        float fr = texture(uD0, vP/${LS[0]}.).a*.95 + texture(uD1, vP/${LS[1]}.).a*.6; fr *= mix(.5,1.15,gust)*dmp; float pat = foamPat(vP), fine = texture(uFoamT, vP*.7).r;
        float fc = smoothstep(1.-fr*.85, 1.35-fr*.6, pat+.22*fine)*smoothstep(.02,.25,fr);
        float w1 = smoothstep(.98-wf*1.02, 1.28-wf*.75, pat*.75+fine*.35)*smoothstep(.02,.12,wf);
        float surge = sin(uT*.75 + texture(uGust, vP/60.).r*7. + depth*1.4)*.5+.5; float sh = smoothstep(1.15,.05,depth + pat*.65 - surge*.35)*step(.001,depth) + smoothstep(.12,0.,abs(depth-1.5-surge*.9-pat*.5))*.45*smoothstep(.45,.75,pat);
        float fo = clamp(max(max(fc,w1), sh), 0., 1.)*mix(1.,.55,far); vec3 fcol = vec3(.82,.86,.88)*(uSunE*(nl*.75+.2*uSunDir.y)/3.14159 + uAmb)*(.72+.28*fine);
        // aerated water glows turquoise around the foam
        col += vec3(.01,.11,.11)*irr*.22*clamp(wf*.9+fr*.25,0.,1.)*(1.-F); col = mix(col, fcol, fo*.93);
        float hz = 1.-exp(-pow(dist/5200., 1.6)); col = mix(col, skyTex(normalize(vec3(-V.x, .012, -V.z)), 1.), hz);
        o = vec4(col, 1.); }` });
    this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false; this.scene.add(this.mesh);
  }

  renderReflection(cam, hide, w, h) {
    if (this.refl.width !== w || this.refl.height !== h) this.refl.setSize(w, h);
    const r = this.rcam, R = this.renderer, s = this.scene; cam.updateMatrixWorld();
    const p = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld), d = new THREE.Vector3(0, 0, -1).transformDirection(cam.matrixWorld), up = new THREE.Vector3(0, 1, 0).transformDirection(cam.matrixWorld);
    r.position.set(p.x, -p.y, p.z); r.up.set(up.x, -up.y, up.z); r.lookAt(p.x + d.x, -p.y - d.y, p.z + d.z); r.projectionMatrix.copy(cam.projectionMatrix); r.projectionMatrixInverse.copy(cam.projectionMatrixInverse); r.updateMatrixWorld();
    this.mat.uniforms.uRM.value.set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1).multiply(r.projectionMatrix).multiply(r.matrixWorldInverse);
    hide.forEach(o => o.visible = false); this.mesh.visible = false; R.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, 1, 0), -.05)];
    const su = R.shadowMap.autoUpdate; R.shadowMap.autoUpdate = !this.warm; this.warm = true; R.setClearColor(0, 0); R.setRenderTarget(this.refl); R.clear(); R.render(s, r); R.setRenderTarget(null); R.shadowMap.autoUpdate = su;
    hide.forEach(o => o.visible = true); this.mesh.visible = true; R.clippingPlanes = [];
  }
}

function foamTexture() {
  const n = 512, d = new Uint8Array(n * n * 4), r = rng(5), layer = c => { const pts = []; for (let i = 0; i < c * c; i++) pts.push(r(), r()); return (x, y) => { const X = x * c, Y = y * c, ix = Math.floor(X), iy = Math.floor(Y); let a = 9, b = 9; for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) { const q = ((iy + j + c) % c * c + (ix + i + c) % c) * 2, dx = ix + i + pts[q] - X, dy = iy + j + pts[q + 1] - Y, e = dx * dx + dy * dy; if (e < a) { b = a; a = e; } else if (e < b) b = e; } return [Math.sqrt(a), Math.sqrt(b)]; }; };
  const A = layer(9), B = layer(22), C = layer(56), W = layer(6);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = x / n, v = y / n, w = W(u, v)[0] * .05, U = (u + w) % 1, V = (v + w) % 1, a = A(U, V), b = B(U, V), c = C(u, v), o = (y * n + x) * 4;
    const web = Math.max(0, 1 - (a[1] - a[0]) * 2.6) * .5 + Math.max(0, 1 - (b[1] - b[0]) * 2.4) * .34 + Math.max(0, 1 - (c[1] - c[0]) * 2) * .22;
    d[o] = Math.min(255, web * 255); d[o + 1] = Math.min(255, a[0] * .62 * 255); d[o + 3] = 255;
  }
  const t = new THREE.DataTexture(d, n, n); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true; return t;
}
