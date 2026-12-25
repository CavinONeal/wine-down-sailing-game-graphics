// Physically based sky: Rayleigh/Mie/ozone scattering plus ray-marched cumulus,
// baked once into an HDR panorama and reused by the backdrop, the water and the lighting.
import * as THREE from 'three';

export const FSQ_VERT = `out vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`;

export const SKY_SAMPLE = `
uniform sampler2D uSky;
vec3 skyTex(vec3 d, float lod){
  float el = asin(clamp(d.y, 0., 1.));
  return textureLod(uSky, vec2(atan(d.x, -d.z) / 6.2831853 + .5, sqrt(el / 1.5707963)), lod).rgb;
}`;

const BAKE = `
precision highp float;
in vec2 vUv; out vec4 o;
uniform vec3 uSun; uniform vec3 uSunE; uniform float uCover, uSeed, uSteps;
const float R0 = 6371e3, R1 = 6451e3, PI = 3.14159265;
const vec3 BR = vec3(5.8e-6, 13.5e-6, 33.1e-6);
const vec3 BO = vec3(.65e-6, 1.88e-6, .085e-6);
const float BM = 5e-6;
float hash(vec3 p){ uvec3 q = uvec3(ivec3(p) + 32768) * uvec3(1597334673u, 3812015801u, 2798796415u);
  uint n = (q.x ^ q.y ^ q.z) * 1597334673u; n ^= n >> 15; n *= 2246822519u; n ^= n >> 13; return float(n) / 4294967295.; }
float noise(vec3 p){ vec3 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(mix(hash(i), hash(i+vec3(1,0,0)), f.x), mix(hash(i+vec3(0,1,0)), hash(i+vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i+vec3(0,0,1)), hash(i+vec3(1,0,1)), f.x), mix(hash(i+vec3(0,1,1)), hash(i+vec3(1,1,1)), f.x), f.y), f.z); }
float shell(vec3 ro, vec3 rd, float R){ float b = dot(ro, rd), c = dot(ro, ro) - R*R; return -b + sqrt(max(b*b - c, 0.)); }
vec3 ext(float h){ return BR * exp(-h/8e3) + BM*1.1*exp(-h/1200.) + BO * max(0., 1. - abs(h-25e3)/15e3); }
vec3 sunT(vec3 p){
  float b = dot(p, uSun), c = dot(p,p) - R0*R0;
  if (b < 0. && b*b - c > 0.) return vec3(0.);
  float L = shell(p, uSun, R1), ds = L/10.; vec3 od = vec3(0.);
  for (int i=0;i<10;i++) od += ext(length(p + uSun*(float(i)+.5)*ds) - R0) * ds;
  return exp(-od);
}
float phaseM(float m, float g){ float g2=g*g; return (1.-g2)/(4.*PI*pow(1.+g2-2.*g*m, 1.5)); }
vec3 atmosphere(vec3 rd, float tMax, out vec3 T){
  vec3 ro = vec3(0., R0+15., 0.); float L = min(shell(ro, rd, R1), tMax); float mu = dot(rd, uSun);
  vec3 S = vec3(0.); T = vec3(1.); float t = 0.;
  for (int i=0;i<32;i++){
    float a = float(i+1)/32.; float t1 = L*a*a; float ds = t1 - t; vec3 p = ro + rd*(t+ds*.5); t = t1;
    float h = max(length(p) - R0, 0.); vec3 e = ext(h); vec3 dT = exp(-e*ds);
    vec3 sr = BR*exp(-h/8e3), sm = vec3(BM*exp(-h/1200.));
    vec3 sc = sr*(3./(16.*PI))*(1.+mu*mu) + sm*phaseM(mu,.78);
    vec3 ms = (sr+sm) * .055 * smoothstep(-.12,.25,uSun.y);
    vec3 j = (sc*sunT(p) + ms) * uSunE;
    S += T * j * (1.-dT)/max(e, vec3(1e-9)); T *= dT;
  }
  return S;
}
const float C0 = 1100., C1 = 2900.;
float cloud(vec3 p, bool fine){
  float h = (length(p + vec3(0.,R0,0.)) - R0 - C0) / (C1 - C0); if (h<0. || h>1.) return 0.;
  vec3 q = p*vec3(1.,1.,1.)/1000. + vec3(uSeed, 0., uSeed*1.7);
  float cov = noise(vec3(q.xz*.16, 3.1))*.62 + noise(vec3(q.xz*.47, 7.7))*.38;
  float top = mix(.25, 1., smoothstep(.45,.8,cov));
  float prof = smoothstep(0.,.07,h) * smoothstep(top, top*.25, h);
  float d = (cov - (1.-uCover)) * 2.6 * prof; if (d <= 0.) return 0.;
  float n = noise(q*1.9)*.5 + noise(q*4.1)*.27;
  if (fine) n += noise(q*8.7)*.14 + noise(q*18.3)*.08 + noise(q*39.)*.04; else n += .13;
  return clamp((d - n*.62) * 3.2, 0., 1.) ;
}
void main(){
  float az = (vUv.x-.5)*2.*PI, el = vUv.y*vUv.y*PI*.5;
  vec3 rd = vec3(sin(az)*cos(el), sin(el), -cos(az)*cos(el));
  vec3 T; vec3 col = atmosphere(rd, 1e9, T);
  // high cirrus
  { float t = 8000./max(rd.y+.03,.03); vec2 c = rd.xz*t/9000. + uSeed; 
    float w = noise(vec3(c*vec2(1.,2.6),1.))*.5+noise(vec3(c*vec2(2.3,7.),2.))*.3+noise(vec3(c*vec2(5.,19.),3.))*.2;
    float a = smoothstep(.5,.85,w)*.28*smoothstep(.03,.25,rd.y);
    vec3 st = sunT(vec3(0.,R0+8000.,0.)); float mu = dot(rd,uSun);
    col = mix(col, uSunE*st*(.045+.12*phaseM(mu,.6)*2.)+col*.6, a); }
  if (rd.y > .002) {
    vec3 ro = vec3(0., R0+15., 0.); float t0 = shell(ro, rd, R0+C0), t1 = shell(ro, rd, R0+C1);
    t1 = min(t1, t0 + 14e3); float ds = (t1-t0)/uSteps; float mu = dot(rd, uSun);
    float ph = mix(phaseM(mu,.75), phaseM(mu,-.15), .55) + .02;
    vec3 sT = sunT(vec3(0.,R0+2200.,0.)); vec3 amb = atmosphereAmb();
    float tr = 1., tm = 0., wsum = 0.; vec3 S = vec3(0.);
    float t = t0 + ds*hash(vec3(gl_FragCoord.xy, 1.));
    if (t0 < 90e3) for (float i=0.; i<uSteps; i++){
      vec3 p = rd*t; float d = cloud(p, true);
      if (d > .002) {
        float od = 0., sl = 60.; vec3 lp = p;
        for (int k=0;k<6;k++){ lp += uSun*sl; od += cloud(lp, k<2)*sl; sl *= 1.55; }
        float hh = clamp((length(p+vec3(0.,R0,0.))-R0-C0)/(C1-C0),0.,1.);
        float e = d*.022; float beer = exp(-od*.018)*.75 + exp(-od*.0035)*.25;
        float powder = 1. - .6*exp(-od*.03 - d*3.);
        vec3 L = uSunE*sT*beer*powder*ph*2.4 + amb*(.45+.75*hh);
        float a = 1.-exp(-e*ds); S += tr*a*L; wsum += tr*a; tm += tr*a*t; tr *= 1.-a; if (tr<.01) break;
      }
      t += ds;
    }
    if (wsum > 0.) { tm /= wsum; vec3 Tc; vec3 air = atmosphere(rd, tm, Tc); 
      vec3 cl = S*Tc + air*wsum; float f = exp(-tm/52e3); cl = mix(col*wsum, cl, f); col = col*(1.-wsum) + cl; }
  }
  o = vec4(min(col, vec3(300.)), 1.);
}`.replace('void main(){', `vec3 atmosphereAmb(){ vec3 a, b; return (atmosphere(normalize(vec3(.3,.9,.2)), 1e9, a) + atmosphere(normalize(vec3(-.6,.35,.5)), 1e9, b)) * .5; }
void main(){`);

// Same extinction model on the CPU, for the colour of the sun light itself.
export function sunTransmittance(dir) {
  const R0 = 6371e3, R1 = 6451e3, p = [0, R0 + 15, 0], d = [dir.x, dir.y, dir.z];
  const b = p[1] * d[1], L = -b + Math.sqrt(b * b - (p[1] ** 2 - R1 * R1)), od = [0, 0, 0], n = 60;
  const BR = [5.8e-6, 13.5e-6, 33.1e-6], BO = [.65e-6, 1.88e-6, .085e-6];
  for (let i = 0; i < n; i++) {
    const t = L * (i + .5) / n, h = Math.hypot(d[0] * t, p[1] + d[1] * t, d[2] * t) - R0;
    for (let c = 0; c < 3; c++) od[c] += L / n * (BR[c] * Math.exp(-h / 8e3) + 5.5e-6 * Math.exp(-h / 1200) + BO[c] * Math.max(0, 1 - Math.abs(h - 25e3) / 15e3));
  }
  return new THREE.Color(...od.map(v => Math.exp(-v)));
}

export class Sky {
  constructor(renderer, width) {
    this.renderer = renderer;
    const o = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, wrapS: THREE.RepeatWrapping };
    const h = width / 4;
    this.raw = new THREE.WebGLRenderTarget(width, h, { ...o, minFilter: THREE.LinearFilter });
    this.map = new THREE.WebGLRenderTarget(width, h, { ...o, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true });
    this.bakeMat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: FSQ_VERT, fragmentShader: BAKE, depthTest: false, depthWrite: false,
      uniforms: { uSun: { value: new THREE.Vector3() }, uSunE: { value: new THREE.Vector3() }, uCover: { value: .5 }, uSeed: { value: 3 }, uSteps: { value: 72 } } });
    this.copyMat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: FSQ_VERT, depthTest: false, depthWrite: false,
      fragmentShader: `in vec2 vUv; out vec4 o; uniform sampler2D t; void main(){ o = texture(t, vUv); }`, uniforms: { t: { value: this.raw.texture } } });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.bakeMat); this.quad.frustumCulled = false;
    this.qs = new THREE.Scene(); this.qs.add(this.quad); this.qc = new THREE.Camera();

    this.uniforms = { uSky: { value: this.map.texture }, uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uDisc: { value: new THREE.Vector3() }, uNight: { value: 0 } };
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(8000, 48, 32), new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, side: THREE.BackSide, depthWrite: false, uniforms: this.uniforms,
      vertexShader: `out vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.); gl_Position = p.xyww; }`,
      fragmentShader: `in vec3 vD; out vec4 o; uniform vec3 uSunDir, uDisc; uniform float uNight; ${SKY_SAMPLE}
      float h3(vec3 p){ p = fract(p*.3183+.1); p *= 17.; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
      void main(){ vec3 d = normalize(vD); vec3 c = skyTex(d, 0.);
        float m = dot(d, uSunDir); float r = uNight > .5 ? .99988 : .99994;
        float lum = dot(c, vec3(.33));
        vec3 disc = uDisc * smoothstep(r, r + .00003, m);
        if (uNight > .5) { vec3 g = floor(d*210.); vec3 f = fract(d*210.)-.5; float s = h3(g); 
          float st = smoothstep(.9965,1.,s)*smoothstep(.45,.05,length(f)); c += st*vec3(.9,.95,1.1)*.16*smoothstep(.09,.0,lum)*smoothstep(0.,.25,d.y); }
        o = vec4(c + disc, 1.); }` }));
    this.dome.frustumCulled = false; this.dome.renderOrder = -10;
    this.envScene = new THREE.Scene(); this.pmrem = new THREE.PMREMGenerator(renderer);
  }
  *bake(preset, strips = 32) {
    const u = this.bakeMat.uniforms, r = this.renderer, az = preset.az * Math.PI / 180, el = preset.el * Math.PI / 180;
    const sun = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    u.uSun.value.copy(sun); u.uSunE.value.set(...preset.sun); u.uCover.value = preset.cover; u.uSeed.value = preset.seed;
    this.quad.material = this.bakeMat; const ac = r.autoClear; 
    for (let i = 0; i < strips; i++) {
      const x = Math.floor(i * this.raw.width / strips), w = Math.floor((i + 1) * this.raw.width / strips) - x; this.raw.scissorTest = true; this.raw.scissor.set(x, 0, w, this.raw.height);
      r.autoClear = false; r.setRenderTarget(this.raw); r.render(this.qs, this.qc); r.setRenderTarget(null); r.autoClear = ac;
      yield (i + 1) / strips;
    }
    this.quad.material = this.copyMat; r.setRenderTarget(this.map); r.render(this.qs, this.qc); r.setRenderTarget(null);
    const T = sunTransmittance(sun);
    this.sunDir = sun; this.sunColor = new THREE.Color(T.r * preset.sun[0], T.g * preset.sun[1], T.b * preset.sun[2]);
    this.uniforms.uSunDir.value.copy(sun); this.uniforms.uNight.value = preset.night ? 1 : 0;
    const k = preset.night ? 90 : 60; this.uniforms.uDisc.value.set(this.sunColor.r * k, this.sunColor.g * k, this.sunColor.b * k);
    // image-based light for every solid object
    const disc = this.uniforms.uDisc.value.clone(); this.uniforms.uDisc.value.set(0, 0, 0);
    const parent = this.dome.parent; this.envScene.add(this.dome);
    if (this.env) this.env.dispose(); this.env = this.pmrem.fromScene(this.envScene, 0, 1, 9000);
    if (parent) parent.add(this.dome); this.uniforms.uDisc.value.copy(disc);
    // average colour of the horizon, for haze
    const buf = new Uint16Array(4), H = this.raw.height, c = [0, 0, 0];
    for (let i = 0; i < 12; i++) { r.readRenderTargetPixels(this.raw, (i + .5) / 12 * this.raw.width | 0, H * .14 | 0, 1, 1, buf); for (let k = 0; k < 3; k++) c[k] += THREE.DataUtils.fromHalfFloat(buf[k]) / 12; }
    this.haze = new THREE.Color(...c);
  }
}
