// Ocean scene: a 3D wallpaper. A checker plaza floats in a Gerstner-wave ocean under a sunny sky;
// a jelly droplet lives on it, hopping, dancing, napping and swimming. Rain runs down the glass in
// front. The look follows the time of day: a dreamy morning, a normal day, a golden dusk and an eerie
// night. Rendered live with WebGPU at the screen's own rate.
(() => {
const q = new URLSearchParams(location.search);
const SCENE = q.get('scene') || (window.WALLPAPER && window.WALLPAPER.scene) || 'ocean';
if (SCENE !== 'ocean') return;
const DEBUG = q.has('debug');
const hudEl = document.querySelector('[data-testid="checker-water-hud"]');
if (DEBUG) hudEl.style.display = 'block';
function log(m) { try { window.webkit.messageHandlers.log.postMessage(String(m)); } catch { console.log(m); } }
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

const MODEL = (window.MODELS || {})[q.get('model') || (window.WALLPAPER && window.WALLPAPER.model) || 'droplet-hero']
  || (window.MODELS || {})['droplet-hero'];

const CFG = {
  // world
  plaza: 6.5,            // plaza half-size, metres
  plazaTop: 0.55, 
  // Background: candy canes standing in the sea at layered distances (x, z, height, yaw), and a
  // far island with snowy pines (x, z, radius, height, trees).
  candyCanes: [[-30, -48, 3.2, 0.5], [26, -62, 4.6, 2.6], [-6, -90, 6.5, 1.2], [52, -105, 8, 3.4], [-58, -125, 9.5, 0.2],
               [14, -150, 12, 2.0], [84, -170, 11, 0.9], [-28, -195, 15, 2.9], [60, -225, 17, 1.6], [-100, -235, 14, 0.7]],
  island: [-20, -330, 75, 11, 40],
  snowFlakes: 6000,      // falling snow (Christmas)
  icebergs: [[-38, -60, 4, 0.3], [34, -80, 6, 1.4], [40, -32, 2.5, 2.2], [-75, -140, 9, 0.9], [100, -190, 12, 2.8], [-20, -26, 1.6, 1.9]],   // x, z, size, yaw
  glass: true,           // rain running down the glass in front (subtle)
  renderScale: null,     // 3D resolution relative to the screen; null = automatic (0.6 on Retina)
  targetFps: 60,         // the screen with the droplet
  idleFps: 30,           // screens without it
  targetFpsDoc: 0,        // draw every Nth refresh so the rate is a whole divisor of the screen's (120Hz -> 60)       // plaza surface height above still water
  tile: 0.55,            // checker size, metres
  sun: norm([-0.22, 0.30, -1.0]),
  g: 9.81,
  waves: 48,             // Gerstner waves: 0..31 displace the mesh, 32..47 add per-pixel detail
  windDir: -1.35,        // radians; waves travel toward the camera-left
  steep: 0.017,          // slope k*A of each wave (sum ~1 keeps crests sharp but unbroken)
  // camera
  camTarget: [2.6, 1.4, -2.5], camRadius: 15.5, camHeight: 4.6, fovY: 44,
  // droplet
  blobSize: 1.55, hopTime: 0.46, maxHop: 1.7,
  // glass
  glassBeadsPerMpx: 0.5, glassMaxBeads: 400, glassPourEvery: [9, 16], glassPourDrops: [2, 12],
  glassRunR: 6.5, glassLens: 1.7, glassAberration: 0.07,
  lensAberration: 0.0005,   // the camera's own slight colour fringe toward the edges
};
function norm(v) { const l = Math.hypot(...v); return v.map((x) => x / l); }

// ------------------------------------------------------------------ Waves (shared with JS physics)
function mulberry32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const WAVES = [];
{
  const r = mulberry32(20261215);
  for (let i = 0; i < CFG.waves; i++) {
    const t = i / (CFG.waves - 1);
    const L = 12 * Math.pow(0.5 / 12, t) * (0.85 + 0.3 * r());   // wavelength, 70 m down to 0.6 m
    const k = 2 * Math.PI / L, w = Math.sqrt(CFG.g * k);           // deep-water dispersion
    const a = CFG.windDir + (r() - 0.5) * 2 * (0.3 + 0.9 * t);   // short waves spread wider
    const A = CFG.steep / k;                   // equal slope per wave
    const Q = 0.55 / (k * A * 32);                                  // Gerstner choppiness
    WAVES.push({ dx: Math.cos(a), dz: Math.sin(a), k, w, A, Q, ph: r() * Math.PI * 2 });
  }
}
function waveHeight(x, z, t) {
  let y = 0;
  for (let i = 0; i < 32; i++) { const W = WAVES[i]; y += W.A * Math.sin(W.k * (W.dx * x + W.dz * z) - W.w * t + W.ph); }
  return y;
}

// ------------------------------------------------------------------ WGSL
const WGSL_SCENE = /* wgsl */`
struct Scene {
  viewProj : mat4x4f,
  model    : mat4x4f,
  normalM  : mat4x4f,
  cam      : vec4f,   // xyz, time
  sun      : vec4f,   // xyz, plaza half-size
  camRight : vec4f,   // xyz, tan(fovY/2)
  camUp    : vec4f,   // xyz, aspect
  camFwd   : vec4f,   // xyz, plaza top
  blob     : vec4f,   // world base xyz, height above its ground
  face     : vec4f,   // blink, expression, eyeV, mouthV
  faceB    : vec4f,   // eyeU, tip curl, model height, model radius
  colorA   : vec4f,
  colorB   : vec4f,
  rip0     : vec4f,   // splash ripple: x, z, age, amplitude
  rip1     : vec4f,
  faceC    : vec4f,   // gaze u, gaze v, mouth open, unused
  zen      : vec4f,   // time of day: sky zenith rgb, cloud cover
  hor      : vec4f,   // horizon and fog rgb, fog density
  sunC     : vec4f,   // sun (or moon) rgb, light level on objects
  deepC    : vec4f,   // water body rgb, scariness
  scatC    : vec4f,   // water crest glow rgb, lightning flash
  bolt     : vec4f,   // lightning bolt azimuth, seed, strength; dreaminess
  sunD     : vec4f,   // the sun's disc: direction, how much is above the horizon
  moonD    : vec4f,   // the moon's disc: direction, phase (0 new, 0.5 full)
  orbs     : vec4f,   // moon shown (0..1), sun glow-up, moon glow-up, unused
};
struct Waves { a : array<vec4f, ${CFG.waves}>, b : array<vec4f, ${CFG.waves}> };
@group(0) @binding(0) var<uniform> S : Scene;
@group(0) @binding(1) var<uniform> WV : Waves;

fn hash2(p : vec2f) -> f32 { let q = fract(p * vec2f(0.1031, 0.1030)); let r = q + dot(q, q.yx + 33.33); return fract((r.x + r.y) * r.x); }
fn vnoise(p : vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2f(1, 0)), u.x), mix(hash2(i + vec2f(0, 1)), hash2(i + vec2f(1, 1)), u.x), u.y);
}
fn fbm(p0 : vec2f) -> f32 { return fbmN(p0, 5); }
fn fbm3(p0 : vec2f) -> f32 { return fbmN(p0, 3); }
fn fbmN(p0 : vec2f, oct : i32) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0;
  for (var i = 0; i < oct; i++) { s += a * vnoise(p); p = p * 2.03 + vec2f(17.1, 9.2); a *= 0.5; }
  return s;
}

fn sky(d0 : vec3f) -> vec3f { return skyQ(d0, true); }
fn skyQ(d0 : vec3f, clouds : bool) -> vec3f {
  let d = normalize(d0);
  let y = max(d.y, 0.0);
  var c = mix(S.hor.xyz, S.zen.xyz, pow(y, 0.5));
  let sd = max(dot(d, S.sun.xyz), 0.0);
  c += S.sunC.xyz * (pow(sd, 8.0) * 0.16 + pow(sd, 90.0) * 0.35);
  c += S.sunC.xyz * pow(sd, 90.0) * 0.6 * (S.orbs.y + S.orbs.z);   // glows up when hovered or clicked
  let above = smoothstep(-0.002, 0.004, d.y);   // discs sink behind the horizon
  // The sun: a bright disc, redder near the horizon.
  if (S.sunD.w > 0.0) {
    let sdd = dot(d, S.sunD.xyz);
    let low = 1.0 - smoothstep(0.0, 0.12, S.sunD.y);
    let sc = mix(vec3f(1.0, 0.96, 0.86), vec3f(1.0, 0.5, 0.22), low);
    let disc = smoothstep(cos(0.03), cos(0.027), sdd);
    c = mix(c, sc * (1.6 + 0.8 * S.orbs.y), disc * above);
    c += sc * (pow(max(sdd, 0.0), 400.0) * (0.5 + 0.6 * S.orbs.y) + pow(max(sdd, 0.0), 40.0) * 0.12 * low) * above;
  }
  // The moon: a sphere lit from the side by its phase, with seas and a faint earthshine.
  if (S.orbs.x > 0.0) {
    let m = S.moonD.xyz;
    let R = 0.017;
    let rt = normalize(cross(m, vec3f(0.0, 1.0, 0.0))); let up = cross(rt, m);
    let off = d - m * dot(d, m);
    let uv = vec2f(dot(off, rt), dot(off, up)) / R;
    let r2 = dot(uv, uv);
    let illum = 0.5 - 0.5 * cos(S.moonD.w * 6.2831853);
    let dark = 1.0 - smoothstep(0.05, 0.4, dot(c, vec3f(0.3, 0.5, 0.2)));   // how dark the sky behind it is
    if (dot(d, m) > 0.0) {
      // A soft glow around it, only worth seeing in a dark sky.
      let halo = exp(-max(sqrt(r2) - 1.0, 0.0) * 3.0) * (0.05 + 0.12 * S.orbs.z) * illum * dark;
      c += vec3f(0.8, 0.86, 0.92) * halo * S.orbs.x * above;
      if (r2 < 1.0) {
        let n = vec3f(uv, sqrt(1.0 - r2));
        let th = S.moonD.w * 6.2831853;
        let L = vec3f(sin(th), 0.0, -cos(th));
        let lit = smoothstep(-0.1, 0.16, dot(n, L));
        // Grey seas, a little speckle, and one bright rayed crater low on the face.
        let mare = smoothstep(0.48, 0.66, vnoise(uv * 1.7 + 11.0) * 0.65 + vnoise(uv * 3.4 + 2.0) * 0.35);
        let alb = 1.0 - 0.32 * mare - 0.08 * vnoise(uv * 13.0) + 0.18 * smoothstep(0.13, 0.0, length(uv - vec2f(-0.22, -0.58)));
        let mc = vec3f(1.0, 0.98, 0.93) * alb;
        let edge = smoothstep(1.0, 0.9, r2) * S.orbs.x * above;
        // The lit part brightens the sky behind it; the unlit side is only a faint earthshine on a dark sky.
        c = mix(c, c * 0.3 + mc * (1.05 + 0.4 * S.orbs.z), lit * edge);
        c = mix(c, mc * 0.05, (1.0 - lit) * edge * 0.7 * dark);
      }
    }
  }
  if (clouds && d.y > 0.004) {
    let cover = S.zen.w;
    let p = d.xz / (d.y + 0.08) * 0.55 + vec2f(S.cam.w * 0.006, S.cam.w * 0.002);
    let cl = smoothstep(0.75 - 0.5 * cover, 1.07 - 0.5 * cover, fbm(p * 1.1));
    let lit = 0.9 + 0.1 * sd;
    // Clouds take the light of the hour: white by day, tinted at dawn and dusk, dark at night.
    var cc = mix(S.hor.xyz * 0.85, mix(vec3f(lit), S.sunC.xyz * lit, 0.35), clamp(S.sunC.w * 1.1, 0.0, 1.0));
    cc += vec3f(0.75, 0.8, 1.0) * S.scatC.w * 1.4 * fbm(p * 2.3 + 4.0);   // lightning lights the clouds from inside
    c = mix(c, cc, cl * mix(0.8, 0.95, S.deepC.w) * smoothstep(0.0, 0.12, d.y));
  }
  if (S.bolt.z > 0.0 && d.y > 0.0 && d.y < 0.4) {   // a forked lightning bolt
    let az = atan2(d.x, -d.z);
    let el = d.y;
    let x = S.bolt.x + 0.05 * (vnoise(vec2f(el * 30.0, S.bolt.y)) - 0.5) + 0.02 * (vnoise(vec2f(el * 110.0, S.bolt.y + 7.0)) - 0.5);
    let fork = S.bolt.x + 0.03 + (0.28 - el) * 0.25 + 0.015 * (vnoise(vec2f(el * 90.0, S.bolt.y + 3.0)) - 0.5);
    var bl = exp(-abs(az - x) / 0.0016) + 0.6 * exp(-abs(az - x) / 0.01);
    if (el < 0.24) { bl += 0.6 * exp(-abs(az - fork) / 0.0014); }
    c += vec3f(0.85, 0.9, 1.0) * bl * S.bolt.z * smoothstep(0.38, 0.3, el);
  }
  return c;
}
fn fogged(col : vec3f, wp : vec3f) -> vec3f {
  let dist = length(wp - S.cam.xyz);
  return mix(col * S.sunC.w, S.hor.xyz, 1.0 - exp(-dist * S.hor.w));   // objects take the light of the hour, then fog
}
`;

const WGSL_SKY = WGSL_SCENE + /* wgsl */`
struct VO { @builtin(position) pos : vec4f, @location(0) ndc : vec2f };
@vertex fn vs(@builtin(vertex_index) i : u32) -> VO {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var o : VO; o.pos = vec4f(p, 1.0, 1.0); o.ndc = p; return o;
}
@fragment fn fs(i : VO) -> @location(0) vec4f {
  let t = S.camRight.w;
  let d = S.camFwd.xyz + S.camRight.xyz * i.ndc.x * t * S.camUp.w + S.camUp.xyz * i.ndc.y * t;
  return vec4f(sky(d), 1.0);
}
`;

const OCEAN_N = 220;
const WGSL_OCEAN = WGSL_SCENE + /* wgsl */`
struct VO {
  @builtin(position) pos : vec4f,
  @location(0) wp : vec3f, @location(1) n : vec3f, @location(2) jac : f32, @location(3) h : f32,
};
fn ripple(r : vec4f, xz : vec2f) -> vec3f {   // height, d/dx, d/dz of a splash ring
  let d = xz - r.xy; let rr = max(length(d), 0.001);
  let front = r.z * 2.2;
  let env = r.w * exp(-r.z * 0.7) * exp(-rr * 0.35) * smoothstep(front + 0.4, front - 0.4, rr);
  let ph = 5.5 * rr - 12.0 * r.z;
  let y = env * sin(ph);
  let dy = env * 5.5 * cos(ph);
  return vec3f(y, dy * d.x / rr, dy * d.y / rr);
}
@vertex fn vs(@builtin(vertex_index) vi : u32) -> VO {
  let gx = vi % ${OCEAN_N + 1}u; let gy = vi / ${OCEAN_N + 1}u;
  let uv = vec2f(f32(gx), f32(gy)) / ${OCEAN_N}.0 * 2.0 - 1.0;
  let xz = sign(uv) * pow(abs(uv), vec2f(2.7)) * 900.0;   // dense near the plaza, sparse far away
  // Vertex spacing here (from the mapping's derivative): a wave is only drawn where the mesh has
  // enough vertices per wavelength to show it smoothly; otherwise it would render faceted.
  let sp = 2.7 * 900.0 * pow(max(abs(uv.x), abs(uv.y)), 1.7) * (2.0 / ${OCEAN_N}.0) + 0.02;
  let t = S.cam.w;
  let dist = length(xz - S.cam.xz);
  var p = vec3f(xz.x, 0.0, xz.y);
  var nx = 0.0; var ny = 1.0; var nz = 0.0; var jxx = 0.0; var jzz = 0.0; var jxz = 0.0;
  for (var i = 0; i < 32; i++) {
    let a = WV.a[i]; let b = WV.b[i];
    let k = a.z; let A = b.x; let Q = b.y;
    let att = clamp(2.0 - k * sp * 1.6, 0.0, 1.0) * clamp(1.6 - dist * k * 0.0035, 0.0, 1.0);
    let th = k * dot(a.xy, xz) - a.w * t + b.z;
    let c = cos(th); let s = sin(th);
    let QA = Q * A * att; let WA = k * A * att;
    p.x += QA * a.x * c; p.z += QA * a.y * c; p.y += A * att * s;
    nx -= a.x * WA * c; nz -= a.y * WA * c; ny -= Q * WA * s;
    jxx -= Q * WA * a.x * a.x * s; jzz -= Q * WA * a.y * a.y * s; jxz -= Q * WA * a.x * a.y * s;
  }
  let r0 = ripple(S.rip0, xz); let r1 = ripple(S.rip1, xz);
  p.y += r0.x + r1.x; nx -= r0.y + r1.y; nz -= r0.z + r1.z;
  var o : VO;
  o.pos = S.viewProj * vec4f(p, 1.0);
  o.wp = p; o.n = vec3f(nx, ny, nz);
  o.jac = (1.0 + jxx) * (1.0 + jzz) - jxz * jxz;
  o.h = p.y;
  return o;
}
@fragment fn fs(i : VO) -> @location(0) vec4f {
  let t = S.cam.w;
  let V = normalize(S.cam.xyz - i.wp);
  let dist = length(S.cam.xyz - i.wp);
  // Fine ripples per pixel (the shortest waves), faded with distance.
  var n = i.n;
  for (var k = 32; k < 40; k++) {
    let a = WV.a[k]; let b = WV.b[k];
    let att = clamp(1.4 - dist * a.z * 0.006, 0.0, 1.0);
    let th = a.z * dot(a.xy, i.wp.xz) - a.w * t + b.z;
    let WA = a.z * b.x * att * cos(th);
    n.x -= a.x * WA; n.z -= a.y * WA;
  }
  n = normalize(n);
  let L = S.sun.xyz;
  // Fresnel (Schlick, water F0 = 0.02) mixes the sky's reflection over the water's own colour.
  let cosV = max(dot(n, V), 0.0);
  let F = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
  var R = reflect(-V, n); R.y = abs(R.y);
  let refl = skyQ(R, false);
  // Water body: deep blue-green, lit through thin crests (subsurface scattering) toward the sun.
  let deep = S.deepC.xyz;
  let scatterCol = S.scatC.xyz;
  let crest = clamp(i.h * 0.9 + 0.35, 0.0, 1.0);
  let back = pow(clamp(dot(V, -vec3f(L.x, -0.2, L.z)), 0.0, 1.0), 3.0);
  var water = deep * (0.55 + 0.45 * max(dot(n, L), 0.0)) + scatterCol * crest * (0.18 + 0.7 * back);
  var col = mix(water, refl, F);
  // Sun glitter.
  let Hh = normalize(L + V);
  col += S.sunC.xyz * (pow(max(dot(n, Hh), 0.0), 900.0) * 2.5 + pow(max(dot(n, Hh), 0.0), 60.0) * 0.06);
  // Foam where the waves fold (the Gerstner Jacobian shrinks) and along the plaza's edges.
  let e = max(abs(i.wp.x), abs(i.wp.z)) - S.sun.w;
  let fold = clamp((0.78 - i.jac) * 3.0, 0.0, 1.0);
  let shore = exp(-max(e, 0.0) * 2.6);
  var foam = 0.0;
  if (fold + shore > 0.02) {   // only spend noise where there can be foam
    let fn0 = fbm3(i.wp.xz * 1.3 + vec2f(t * 0.15, -t * 0.1));
    foam = max(fold * smoothstep(0.35, 0.7, fn0), shore * smoothstep(0.3, 0.75, fbm3(i.wp.xz * 2.5 + t * 0.4)) * 0.9);
  }
  col = mix(col, vec3f(0.96, 0.98, 1.0), foam * 0.85);
  return vec4f(fogged(col, i.wp), 1.0);
}
`;

const WGSL_PLAZA = WGSL_SCENE + /* wgsl */`
struct VO { @builtin(position) pos : vec4f, @location(0) wp : vec3f, @location(1) n : vec3f };
@vertex fn vs(@location(0) p : vec3f, @location(1) n : vec3f) -> VO {
  var o : VO; o.pos = S.viewProj * vec4f(p, 1.0); o.wp = p; o.n = n; return o;
}
fn checker(p : vec2f, dx : vec2f, dy : vec2f) -> f32 {
  let w = abs(dx) + abs(dy) + 0.001;
  let i = 2.0 * (abs(fract((p - 0.5 * w) * 0.5) - 0.5) - abs(fract((p + 0.5 * w) * 0.5) - 0.5)) / w;
  return 0.5 - 0.5 * i.x * i.y;
}
@fragment fn fs(i : VO) -> @location(0) vec4f {
  let n = normalize(i.n);
  let cp = i.wp.xz / ${CFG.tile.toFixed(3)};
  let ch = checker(cp, dpdx(cp), dpdy(cp));
  let top = n.y > 0.5;
  let L = S.sun.xyz;
  let skyL = 0.72 + 0.28 * n.y;
  let lit = skyL * 0.8 + 0.35 * max(dot(n, L), 0.0);
  var base = mix(vec3f(0.79, 0.805, 0.82), vec3f(0.93, 0.935, 0.94), ch);
  // Edge: a slightly brighter rim, softer light toward the middle of the plaza.
  let e = S.sun.w - max(abs(i.wp.x), abs(i.wp.z));
  base *= 0.92 + 0.08 * smoothstep(0.0, 1.2, e);
  base += vec3f(0.05) * (1.0 - smoothstep(0.0, 0.06, e));
  // A dusting of settled snow, thicker toward the edges and in drifts.
  let drift = smoothstep(0.42, 0.75, fbm3(i.wp.xz * 0.5)) * 0.6 + (1.0 - smoothstep(0.0, 1.6, e)) * 0.45;
  base = mix(base, vec3f(0.97, 0.98, 1.0), clamp(drift, 0.0, 0.8));
  // Droplet's soft shadow: wider and lighter the higher it is.
  let bd = i.wp.xz - S.blob.xz;
  let sr = 0.32 * S.faceB.w * 1.6 + S.blob.w * 0.25;
  let shadow = 0.32 * exp(-dot(bd, bd) / (sr * sr)) / (1.0 + S.blob.w * 1.2);
  // Sides: pale stone, darker and wet near the waterline.
  let side = mix(vec3f(0.72, 0.76, 0.8), vec3f(0.5, 0.58, 0.64), smoothstep(0.2, -0.4, i.wp.y));
  var col = select(side * (0.75 + 0.25 * max(dot(n, L), 0.0) + 0.15), base * lit * (1.0 - shadow), top);
  // At night the stage keeps a little light: a warm pool around the droplet and a cool rim on the edges.
  let pool = exp(-dot(i.wp.xz - S.blob.xz, i.wp.xz - S.blob.xz) / 7.0);
  let rim = exp(-max(e, 0.0) * 4.0) * 0.6 + exp(-max(e, 0.0) * 0.6) * 0.08;
  let nightLight = (vec3f(1.0, 0.86, 0.62) * pool * 0.34 + vec3f(0.45, 0.8, 0.9) * rim * 0.22) * S.deepC.w;
  return vec4f(fogged(col, i.wp) + nightLight * base, 1.0);
}
`;

const WGSL_BLOB = WGSL_SCENE + /* wgsl */`
struct VO { @builtin(position) pos : vec4f, @location(0) wp : vec3f, @location(1) n : vec3f, @location(2) lp : vec3f };
@vertex fn vs(@location(0) p0 : vec3f, @location(1) n0 : vec3f) -> VO {
  var p = p0;
  // The tip curls over toward the back.
  let H = S.faceB.z;
  let bend = max(0.0, p.y - 0.7 * H) / (0.3 * H);
  p.z -= S.faceB.y * bend * bend;
  p.y -= 0.04 * bend * bend;
  var o : VO;
  let w = S.model * vec4f(p, 1.0);
  o.pos = S.viewProj * w; o.wp = w.xyz;
  o.n = (S.normalM * vec4f(n0, 0.0)).xyz;
  o.lp = p;
  return o;
}
const INK = vec3f(0.1, 0.13, 0.19);
const MOUTH = vec3f(0.38, 0.13, 0.22);
// Expressions: 0 normal, 1 happy ^^, 2 asleep, 3 surprised, 4 wink, 5 smirk, 6 blep (tongue out), 7 pout "o"
fn eyeOpen(e : vec2f, sc : f32, blink : f32, side : f32, gaze : vec2f) -> vec4f {
  let d = length(vec2f(e.x / sc, e.y / (sc * max(blink, 0.07))));
  if (d >= 1.0) { return vec4f(0.0); }
  var col = INK;
  if (blink > 0.6) {
    let g = e - gaze * 0.35;   // the sparkles move with the gaze, so the eyes seem to look around
    if (length((g - vec2f(-0.3, 0.38) * sc) / (vec2f(0.38, 0.3) * sc)) < 1.0) { col = vec3f(1.0); }
    if (length((g - vec2f(0.32, -0.42) * sc) / (vec2f(0.16, 0.13) * sc)) < 1.0) { col = vec3f(1.0); }
  }
  return vec4f(col, 1.0);
}
fn eyeArc(e : vec2f) -> f32 { let d = length(e * vec2f(1.0, 1.25)); return select(0.0, 1.0, abs(d - 0.72) < 0.2 && e.y > -0.15); }
// Expression changes crossfade: the last face (colorA.w) fades into the new one (face.y) as colorB.w goes 0 to 1.
fn face(lp : vec3f) -> vec4f {
  let a = faceE(lp, S.colorA.w); let b = faceE(lp, S.face.y); let k = S.colorB.w;
  let al = mix(a.a, b.a, k);
  if (al < 0.001) { return vec4f(0.0); }
  return vec4f((a.rgb * a.a * (1.0 - k) + b.rgb * b.a * k) / al, al);
}
fn faceE(lp : vec3f, expr : f32) -> vec4f {
  let u = atan2(lp.x, lp.z);
  let v = lp.y;
  let blink = S.face.x; let ev = S.face.z; let mv = S.face.w; let eu = S.faceB.x;
  let gaze = S.faceC.xy; let open = S.faceC.z;
  var col = vec3f(0.0); var a = 0.0;
  for (var side = -1.0; side < 1.5; side += 2.0) {
    // The eyes shift a little toward where it is looking.
    let e = vec2f((u - side * eu - gaze.x * 0.05) / 0.15, (v - ev - gaze.y * 0.03) / 0.095);
    var eyeA = 0.0;
    if (expr > 0.5 && expr < 1.5) { eyeA = eyeArc(e); }
    else if (expr > 1.5 && expr < 2.5) { let yy = e.y - 0.3 * (1.0 - e.x * e.x) + 0.3; eyeA = select(0.0, 1.0, abs(yy) < 0.15 && abs(e.x) < 1.0); }
    else if (expr > 3.5 && expr < 4.5 && side > 0.0) { eyeA = eyeArc(e); }                       // wink: right eye closed
    else if (expr > 4.5 && expr < 5.5) {                                                          // smirk: half-lidded
      let o = eyeOpen(e, 1.0, min(blink, 0.55), side, gaze); eyeA = o.a;
      if (e.y > 0.25 && abs(e.x) < 1.05 && abs(e.y - 0.35 - 0.1 * e.x * side) < 0.12) { eyeA = 1.0; }
    }
    else {
      let o = eyeOpen(e, select(1.0, 1.25, expr > 2.5 && expr < 3.5), blink, side, gaze);
      if (o.a > 0.0) { col = o.rgb; a = 1.0; }
    }
    if (eyeA > 0.5) { col = INK; a = 1.0; }
    if (expr > 7.5 && side > 0.0) {   // sad: a tear under one eye
      let tq = (e - vec2f(0.35, -1.75)) / vec2f(0.32, 0.5);
      if (length(vec2f(tq.x / max(0.35, 1.0 - max(tq.y, 0.0) * 0.6), tq.y)) < 1.0) { col = vec3f(0.72, 0.9, 1.0); a = 1.0; }
    }
    let ck = length(vec2f((u - side * (eu + 0.33)) / 0.16, (v - (ev - 0.1)) / 0.045));
    if (ck < 1.0 && a < 0.5) { col = vec3f(1.0, 0.52, 0.66); a = 0.5 * (1.0 - ck * ck); }
  }
  // Mouths
  if ((expr > 2.5 && expr < 3.5) || (expr > 6.5 && expr < 7.5)) {               // surprised / pout: a small "o"
    let r = select(vec2f(0.075, 0.055), vec2f(0.045, 0.04), expr > 6.5);
    if (length(vec2f((u - select(0.0, 0.05, expr > 6.5)) / r.x, (v - mv + 0.02) / r.y)) < 1.0) { col = MOUTH; a = 1.0; }
  } else if (expr > 1.5 && expr < 2.5) {
    if (length(vec2f(u / 0.05, (v - mv) / 0.018)) < 1.0) { col = MOUTH; a = 1.0; }
  } else if (expr > 7.5) {                                         // sad: a small frown
    let mu = u / 0.11;
    if (abs(mu) < 1.0 && abs(v - (mv - 0.035 + 0.035 * (1.0 - mu * mu))) < 0.011) { col = MOUTH; a = 1.0; }
  } else if (expr > 4.5 && expr < 5.5) {                           // smirk: a lopsided line
    let yy = v - mv + 0.02 - 0.12 * u;
    if (abs(u) < 0.13 && abs(yy + 0.04 * (1.0 - (u / 0.13) * (u / 0.13))) < 0.012) { col = MOUTH; a = 1.0; }
  } else {
    let mu = u / 0.17;
    let depth = 0.08 * (0.35 + 0.65 * open);
    if (abs(mu) < 1.0) {
      let topv = mv + 0.008; let bot = mv - depth * (1.0 - mu * mu);
      if (v < topv && v > bot) { col = MOUTH; a = 1.0; if (v < bot + 0.4 * depth * (1.0 - mu * mu)) { col = vec3f(1.0, 0.55, 0.66); } }
    }
    if (expr > 5.5 && expr < 6.5) {                                // blep: tongue out below the smile
      // A rounded tongue hanging from the mouth: its tip sways and it stretches a little, with a rim, a groove and a shine.
      let tt = S.cam.w;
      let w = 0.044;
      let len = 0.085 * (1.0 + 0.1 * sin(tt * 6.0));
      let p0 = vec2f(0.035, mv - depth * 0.45);
      let p1 = vec2f(0.035 + 0.022 * sin(tt * 8.5) + 0.008 * sin(tt * 13.0), p0.y - len + w);
      let pq = vec2f(u, v) - p0; let ba = p1 - p0;
      let h = clamp(dot(pq, ba) / dot(ba, ba), 0.0, 1.0);
      let wd = w * (1.0 + 0.12 * h);                       // a touch wider toward the tip
      let dd = length(pq - ba * h) - wd;
      if (dd < 0.0 && v < p0.y + 0.004) {
        let across = (u - mix(p0.x, p1.x, h)) / wd;        // -1..1 across the tongue
        var tc = mix(vec3f(0.86, 0.3, 0.42), vec3f(1.0, 0.52, 0.62), smoothstep(0.0, -0.012, dd));
        tc *= 1.0 - 0.22 * smoothstep(0.16, 0.0, abs(across)) * smoothstep(0.0, 0.25, h) * (1.0 - smoothstep(0.75, 1.0, h));   // the groove
        tc += vec3f(0.22) * smoothstep(0.35, 0.0, length(vec2f(across + 0.4, (h - 0.7) * 2.2)));                         // a wet shine
        tc *= 0.75 + 0.25 * smoothstep(0.0, 0.3, h);       // shadowed where it leaves the mouth
        col = tc; a = 1.0;
      }
    }
  }
  return vec4f(col, a * step(0.0, lp.z));
}
@fragment fn fs(i : VO) -> @location(0) vec4f {
  let n = normalize(i.n);
  let V = normalize(S.cam.xyz - i.wp);
  let L = S.sun.xyz;
  // Jelly: wrapped diffuse, light glowing through thin parts, a glassy rim and two highlights.
  let wrap = (dot(n, L) + 0.6) / 1.6;
  let thick = clamp(i.lp.y / S.faceB.z, 0.0, 1.0);
  var col = mix(S.colorB.rgb, S.colorA.rgb, clamp(wrap, 0.0, 1.0) * 0.8 + 0.2 * thick);
  let through = pow(clamp(dot(V, -L), 0.0, 1.0), 4.0) * 0.35 + pow(1.0 - max(dot(n, V), 0.0), 2.0) * 0.18;
  col += vec3f(0.55, 0.85, 1.0) * through;
  let F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  col = mix(col, skyQ(reflect(-V, n), false), F * 0.7);
  let Hh = normalize(L + V);
  // Highlights fade out toward the outline: a low sun would otherwise leave hard dots on the edge.
  let front = smoothstep(0.2, 0.55, max(dot(n, V), 0.0));
  col += mix(vec3f(1.0), S.sunC.xyz, 0.5) * (pow(max(dot(n, Hh), 0.0), 70.0) * 0.55 + pow(max(dot(n, Hh), 0.0), 18.0) * 0.06) * front * S.sunC.w;
  // A soft studio highlight up-left, as in the 2D drawing.
  let hl = normalize(vec3f(-0.6, 0.7, 0.5));
  col += vec3f(1.0) * pow(max(dot(reflect(-V, n), hl), 0.0), 30.0) * 0.38 * front;
  // Freezing over the day: frost spreads in patches, then the whole body turns to pale, glinting ice.
  let fz = S.faceC.w;
  if (fz > 0.001) {
    let ang = atan2(i.lp.x, i.lp.z);
    let fp = vec2f(ang * 2.2, i.lp.y * 5.0);
    let cover = smoothstep(1.05 - fz * 1.3, 1.25 - fz * 1.3, fbm3(fp * 1.3 + 2.0) + 0.25);
    let grain = fbm3(fp * 9.0);
    let w1 = clamp(wrap, 0.0, 1.0);
    var ice = mix(vec3f(0.6, 0.8, 0.94), vec3f(0.9, 0.96, 1.0), grain * 0.75 + 0.25 * w1) * (0.72 + 0.38 * w1);
    ice += vec3f(0.5, 0.8, 1.0) * through * 0.6;
    ice = mix(ice, skyQ(reflect(-V, n), false), F * 0.5);
    // Glints: tiny crystal facets that twinkle.
    let gp = fp * 26.0; let cell = floor(gp);
    let h = fract(sin(dot(cell, vec2f(12.9898, 78.233))) * 43758.5453);
    let tw = 0.4 + 0.6 * sin(S.cam.w * 2.5 + h * 40.0);
    ice += vec3f(1.0) * select(0.0, 1.0, h > 0.94) * smoothstep(0.32, 0.05, length(fract(gp) - 0.5)) * max(tw, 0.0) * front;
    col = mix(col, ice, cover * (0.55 + 0.35 * fz));
  }
  let f = face(i.lp);
  col = mix(col, f.rgb, f.a);
  return vec4f(fogged(col, i.wp) + S.colorA.xyz * 0.24 * S.deepC.w, 1.0);   // a faint glow of its own in the dark
}
`;

const WGSL_SNOW = WGSL_SCENE + /* wgsl */`
struct VO { @builtin(position) pos : vec4f, @location(0) q : vec2f, @location(1) fade : f32 };
fn h1(n : f32) -> f32 { return fract(sin(n) * 43758.5453); }
@vertex fn vs(@builtin(vertex_index) vi : u32, @builtin(instance_index) ii : u32) -> VO {
  var corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(-1,1), vec2f(-1,1), vec2f(1,-1), vec2f(1,1));
  let c = corners[vi];
  let id = f32(ii) + 1.0;
  let t = S.cam.w;
  // Each flake's path is a function of its number and the time: it falls, drifts on the wind,
  // and flutters, wrapping around a box that follows the camera's view.
  let box = vec3f(70.0, 26.0, 70.0);
  let centre = S.cam.xyz + S.camFwd.xyz * 30.0;
  var p = vec3f(h1(id * 1.17), h1(id * 2.31), h1(id * 3.73)) * box;
  let fall = 0.8 + 0.7 * h1(id * 5.1);
  p += vec3f(0.9 * t + 0.5 * sin(t * 0.8 + id), -fall * t, 0.3 * t + 0.5 * sin(t * 0.6 + id * 1.3));
  p = (fract((p - centre) / box + 0.5) - 0.5) * box + centre;
  let size = 0.03 + 0.04 * h1(id * 7.7);
  let w = p + (S.camRight.xyz * c.x + S.camUp.xyz * c.y) * size;
  var o : VO;
  o.pos = S.viewProj * vec4f(w, 1.0);
  o.q = c;
  let d = length(p - S.cam.xyz);
  o.fade = smoothstep(3.0, 7.0, d) * (1.0 - smoothstep(30.0, 60.0, d));
  return o;
}
@fragment fn fs(i : VO) -> @location(0) vec4f {
  let a = (1.0 - smoothstep(0.35, 1.0, length(i.q))) * i.fade * 0.9;
  if (a < 0.01) { discard; }
  let lum = clamp(S.sunC.w * 1.3 + 0.15, 0.0, 1.0);
  return vec4f(vec3f(0.97, 0.98, 1.0) * a * lum, a * lum);   // premultiplied
}
`;

const WGSL_PROPS = WGSL_SCENE + /* wgsl */`
struct VO { @builtin(position) pos : vec4f, @location(0) wp : vec3f, @location(1) n : vec3f, @location(2) col : vec3f, @location(3) st : vec2f };
@vertex fn vs(@location(0) p : vec3f, @location(1) n : vec3f, @location(2) c : vec3f, @location(3) st : vec2f) -> VO {
  var o : VO; o.wp = p; o.pos = S.viewProj * vec4f(p, 1.0); o.n = n; o.col = c; o.st = st; return o;
}
@fragment fn fs(i : VO) -> @location(0) vec4f {
  let n = normalize(i.n);
  let V = normalize(S.cam.xyz - i.wp);
  let L = S.sun.xyz;
  var base = i.col;
  var gloss = 0.0;
  if (i.st.x < -1.5) {   // fairy lights: they glow, brighter in the dark, and twinkle
    let tw = 0.65 + 0.35 * sin(S.cam.w * 2.2 + i.st.y);
    return vec4f(fogged(i.col * (0.9 + 0.5 * S.sunC.w), i.wp) + i.col * tw * (0.25 + 1.1 * S.deepC.w), 1.0);
  }
  if (i.st.x >= 0.0) {   // candy cane: a red spiral stripe with a thin second stripe, glossy
    let f = fract(i.st.x + i.st.y);
    base = select(vec3f(0.97, 0.95, 0.93), vec3f(0.78, 0.05, 0.08), f < 0.36);
    if (f > 0.5 && f < 0.56) { base = vec3f(0.85, 0.2, 0.22); }
    gloss = 1.0;
  } else {
    base = mix(base, vec3f(0.95, 0.97, 1.0), smoothstep(0.55, 0.85, n.y) * i.st.y);   // snow settles on flat tops
  }
  var col = base * (0.45 + 0.55 * max(dot(n, L), 0.0) + 0.15 * n.y);
  let Hh = normalize(L + V);
  col += vec3f(1.0, 0.97, 0.9) * pow(max(dot(n, Hh), 0.0), 80.0) * 0.6 * gloss;
  let F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  col = mix(col, skyQ(reflect(-V, n), false), F * 0.35 * gloss);
  // Extra haze so the far layers read as soft silhouettes.
  let dist = length(i.wp - S.cam.xyz);
  col = mix(col, S.hor.xyz / max(S.sunC.w, 0.05), (1.0 - exp(-dist * 0.006)) * 0.55);
  return vec4f(fogged(col, i.wp), 1.0);
}
`;

// Pet things (food, poop) share the props shading, placed per instance.
const WGSL_PET = WGSL_PROPS + /* wgsl */`
@vertex fn vsInst(@location(0) p : vec3f, @location(1) n : vec3f, @location(2) c : vec3f, @location(3) st : vec2f,
                  @location(4) i0 : vec4f, @location(5) i1 : vec4f) -> VO {
  let cy = cos(i1.x); let sy = sin(i1.x);
  let q = vec3f(p.x, p.y * i1.y, p.z) * i0.w;
  let w = vec3f(cy * q.x + sy * q.z, q.y, -sy * q.x + cy * q.z) + i0.xyz;
  let nn = vec3f(cy * n.x + sy * n.z, n.y / max(i1.y, 0.2), -sy * n.x + cy * n.z);
  var o : VO; o.wp = w; o.pos = S.viewProj * vec4f(w, 1.0); o.n = nn; o.col = c; o.st = st; return o;
}
`;

// Hearts and sparkles: camera-facing sprites.
const WGSL_FX = WGSL_SCENE + /* wgsl */`
struct VO { @builtin(position) pos : vec4f, @location(0) q : vec2f, @location(1) ka : vec2f };
@vertex fn vs(@builtin(vertex_index) vi : u32, @location(0) i0 : vec4f, @location(1) i1 : vec4f) -> VO {
  var corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(-1,1), vec2f(-1,1), vec2f(1,-1), vec2f(1,1));
  let c = corners[vi];
  let w = i0.xyz + (S.camRight.xyz * c.x + S.camUp.xyz * c.y) * i0.w;
  var o : VO; o.pos = S.viewProj * vec4f(w, 1.0); o.q = c; o.ka = i1.xy; return o;
}
@fragment fn fs(i : VO) -> @location(0) vec4f {
  var col = vec3f(1.0); var a = 0.0;
  // heart: (x^2 + y^2 - 1)^3 - x^2 y^3 <= 0, with a white rim (fwidth must run outside any branch)
  let p = vec2f(i.q.x * 1.3, i.q.y * 1.3 + 0.15);
  let k = p.x * p.x + p.y * p.y - 1.0;
  let f = k * k * k - p.x * p.x * p.y * p.y * p.y;
  let e = max(fwidth(f), 1e-4);
  if (i.ka.x < 0.5) {
    a = clamp(0.5 - f / e * 0.5, 0.0, 1.0);
    let rim = clamp(0.5 - (f + 0.12) / e * 0.5, 0.0, 1.0);
    col = mix(vec3f(1.0), vec3f(1.0, 0.32, 0.5), rim);
    col += vec3f(0.4) * smoothstep(0.5, 0.0, length(p - vec2f(-0.45, 0.45)));
  } else if (i.ka.x > 3.5) {   // a sleepy "z"
    let q = i.q;
    let bars = max(step(abs(q.y - 0.55), 0.11), step(abs(q.y + 0.55), 0.11)) * step(abs(q.x), 0.5);
    let dg = abs(q.x * 0.9 - q.y * 0.9) / 1.27;
    let diag = step(dg, 0.12) * step(abs(q.y), 0.56);
    a = clamp(max(bars, diag), 0.0, 1.0) * 0.9;
    col = vec3f(0.85, 0.92, 1.0);
  } else if (i.ka.x > 2.5) {   // an excited "!": red with a white outline
    let q = i.q;
    let t = clamp((q.y + 0.05) / 0.85, 0.0, 1.0);
    let bar = length(vec2f(q.x, q.y - clamp(q.y, -0.05, 0.8))) - mix(0.11, 0.2, t);
    let dot2 = length(q - vec2f(0.0, -0.55)) - 0.15;
    let dd = min(bar, dot2);
    a = smoothstep(0.15, 0.11, dd);
    col = mix(vec3f(1.0), vec3f(0.95, 0.15, 0.2), smoothstep(0.06, 0.02, dd));
  } else if (i.ka.x > 1.5) {   // eyes in the dark: a glowing slit with a soft halo
    let e = length(i.q * vec2f(1.0, 2.4));
    let core = smoothstep(0.42, 0.18, e);
    let halo = exp(-dot(i.q, i.q) * 3.0) * 0.45;
    a = max(core, halo);
    col = mix(vec3f(1.0, 0.18, 0.08), vec3f(1.0, 0.85, 0.45), core) * (1.0 + core);
  } else {              // sparkle: a four-pointed star
    let q = abs(i.q);
    let s = exp(-q.x * 14.0) * exp(-q.y * 2.2) + exp(-q.y * 14.0) * exp(-q.x * 2.2);
    a = clamp(s * (1.0 - length(i.q)) * 2.0, 0.0, 1.0);
    col = vec3f(1.0, 0.97, 0.8);
  }
  a *= i.ka.y;
  if (a < 0.01) { discard; }
  return vec4f(col * a, a);
}
`;

const WGSL_ICE = WGSL_SCENE + /* wgsl */`
struct VO { @builtin(position) pos : vec4f, @location(0) wp : vec3f, @location(1) n : vec3f, @location(2) ly : f32 };
@vertex fn vs(@location(0) p : vec3f, @location(1) n : vec3f, @location(2) inst : vec4f, @location(3) inst2 : vec4f) -> VO {
  let c = cos(inst.w); let s = sin(inst.w);
  let rp = vec3f(c * p.x + s * p.z, p.y, -s * p.x + c * p.z) * inst.z;
  let rn = vec3f(c * n.x + s * n.z, n.y, -s * n.x + c * n.z);
  var o : VO;
  o.wp = rp + vec3f(inst.x, inst2.x, inst.y);
  o.pos = S.viewProj * vec4f(o.wp, 1.0);
  o.n = rn; o.ly = p.y;
  return o;
}
@fragment fn fs(i : VO) -> @location(0) vec4f {
  let n = normalize(i.n);
  let V = normalize(S.cam.xyz - i.wp);
  let L = S.sun.xyz;
  // Ice: bright snowy tops, blue where light passes through the thinner, lower ice.
  let snowTop = smoothstep(0.55, 0.85, n.y);
  var col = mix(vec3f(0.62, 0.84, 0.95), vec3f(0.95, 0.97, 1.0), clamp(i.ly * 1.4 + 0.25, 0.0, 1.0));
  col = mix(col, vec3f(0.98, 0.99, 1.0), snowTop);
  col *= 0.62 + 0.38 * max(dot(n, L), 0.0) + 0.12 * n.y;
  col += vec3f(0.2, 0.55, 0.7) * pow(clamp(dot(V, -L), 0.0, 1.0), 3.0) * 0.35 * (1.0 - snowTop);
  let F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  col = mix(col, skyQ(reflect(-V, n), false), F * 0.4);
  col = mix(col, vec3f(0.3, 0.72, 0.8), smoothstep(0.15, -0.05, i.wp.y - S.camFwd.w * 0.0) * 0.35);   // waterline glow
  return vec4f(fogged(col, i.wp), 1.0);
}
`;

// Drops on the glass, drawn as lenses into an offset texture plus a tint texture.
const WGSL_LENS = /* wgsl */`
struct LU { viewport : vec2f, lens : f32, _pad : f32 };
@group(0) @binding(0) var<uniform> U : LU;
struct VOut { @builtin(position) pos : vec4f, @location(0) d : vec2f, @location(1) r : vec2f, @location(2) prm : vec4f };
struct FOut { @location(0) lens : vec4f, @location(1) tint : vec4f };
@vertex
fn vs(@builtin(vertex_index) vi : u32, @location(0) drop : vec4f, @location(1) prm : vec4f) -> VOut {
  var corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(-1,1), vec2f(-1,1), vec2f(1,-1), vec2f(1,1));
  let c = corners[vi];
  let p = drop.xy + c * drop.zw * 1.15;
  var o : VOut;
  o.pos = vec4f(p.x / U.viewport.x * 2.0 - 1.0, 1.0 - p.y / U.viewport.y * 2.0, 0.0, 1.0);
  o.d = c * 1.15; o.r = drop.zw; o.prm = prm;
  return o;
}
fn hue(hh : f32) -> vec3f {
  let k = vec3f(0.0, 2.0 / 3.0, 1.0 / 3.0);
  return clamp(abs(fract(hh + k) * 6.0 - 3.0) - 1.0, vec3f(0.0), vec3f(1.0));
}
@fragment
fn fs(i : VOut) -> FOut {
  var d = i.d;
  var o : FOut;
  let streak = i.prm.w > 0.5;
  if (!streak) { d.y = select(d.y * 1.1, d.y * 0.92, d.y > 0.0); }
  let l = select(length(d), abs(d.x), streak);
  if (l > 1.0 || (streak && abs(d.y) > 1.0)) { discard; }
  var off = -d * i.r * U.lens * i.prm.x;
  if (streak) { off = vec2f(-d.x * i.r.x * U.lens * i.prm.x, 0.0); }
  let rim = smoothstep(0.62, 1.0, l);
  let glint = select(smoothstep(0.34, 0.0, length(d - vec2f(-0.32, -0.42))), smoothstep(0.5, 0.0, abs(d.x + 0.35)) * 0.5, streak);
  let shade = (glint * 0.45 - rim * 0.22 + d.y * 0.08 * f32(!streak)) * i.prm.z;
  o.lens = vec4f(off, 1.0, shade);
  o.tint = vec4f(mix(vec3f(1.0), hue(i.prm.y), 0.2), select(0.25, 0.06, streak));
  return o;
}
`;

const WGSL_COMPOSITE = /* wgsl */`
struct CU { viewport : vec2f, flash : f32, glassAb : f32, lensAb : f32, grain : f32, glow : f32, time : f32,
  tint : vec4f,    // colour tint rgb, exposure
  look : vec4f,    // saturation, contrast, vignette, frost on the glass (0 to 1)
  lift : vec4f };  // added haze rgb, unused
@group(0) @binding(0) var<uniform> U : CU;
@group(0) @binding(1) var sceneTex : texture_2d<f32>;
@group(0) @binding(2) var lensTex : texture_2d<f32>;
@group(0) @binding(3) var tintTex : texture_2d<f32>;
@group(0) @binding(4) var samp : sampler;
fn fh(p : vec2f) -> f32 { let q = fract(p * vec2f(0.1031, 0.103)); let r = q + dot(q, q.yx + 33.33); return fract((r.x + r.y) * r.x); }
fn fn2(p : vec2f) -> f32 { let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(fh(i), fh(i + vec2f(1, 0)), u.x), mix(fh(i + vec2f(0, 1)), fh(i + vec2f(1, 1)), u.x), u.y); }
@vertex fn vs(@builtin(vertex_index) i : u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos : vec4f) -> @location(0) vec4f {
  let uv0 = pos.xy / U.viewport;
  let glass = textureSampleLevel(lensTex, samp, uv0, 0.0);
  // The camera lens splits colour slightly toward the edges; drops on the glass split it more.
  let c = uv0 - 0.5;
  let edge = c * dot(c, c) * U.lensAb * 40.0;
  let g = glass.xy / U.viewport;
  let r = textureSampleLevel(sceneTex, samp, clamp(uv0 + g * (1.0 - U.glassAb) - edge, vec2f(0.0), vec2f(1.0)), 0.0).r;
  let gg = textureSampleLevel(sceneTex, samp, clamp(uv0 + g, vec2f(0.0), vec2f(1.0)), 0.0).g;
  let b = textureSampleLevel(sceneTex, samp, clamp(uv0 + g * (1.0 + U.glassAb) + edge, vec2f(0.0), vec2f(1.0)), 0.0).b;
  var col = vec3f(r, gg, b);
  let tint = textureSampleLevel(tintTex, samp, uv0, 0.0);
  col *= mix(vec3f(1.0), tint.rgb, tint.a);
  col += vec3f(max(glass.w, 0.0)) - vec3f(max(-glass.w, 0.0)) * col;
  // The hour's grade. A soft glow (morning) spreads bright areas into their surroundings.
  if (U.glow > 0.001) {
    var acc = vec3f(0.0);
    for (var k = 0; k < 10; k++) {
      let ang = f32(k) * 2.39996; let rad = 0.006 + 0.0035 * f32(k);
      let s = textureSampleLevel(sceneTex, samp, clamp(uv0 + vec2f(cos(ang), sin(ang) * U.viewport.x / U.viewport.y) * rad, vec2f(0.0), vec2f(1.0)), 0.0).rgb;
      acc += max(s - vec3f(0.72), vec3f(0.0));
    }
    col += acc / 10.0 * U.glow * 2.2;
  }
  // Morning frost on the glass: icy patches that grow in from the edges, then melt away.
  if (U.look.w > 0.001) {
    let asp = U.viewport.x / U.viewport.y;
    let pp = vec2f(uv0.x * asp, uv0.y);
    let edge = min(min(uv0.x * asp, (1.0 - uv0.x) * asp), min(uv0.y, 1.0 - uv0.y));
    let big = fn2(pp * 3.0) * 0.6 + fn2(pp * 7.0) * 0.3 + fn2(pp * 19.0) * 0.1;
    // Patchy: how far it reaches varies slowly along the edges, and it gathers in the corners.
    let cx = min(uv0.x, 1.0 - uv0.x) * asp; let cy = min(uv0.y, 1.0 - uv0.y);
    let corner = 1.0 - smoothstep(0.0, 0.45, length(vec2f(cx, cy * 1.2)));
    let reach = U.look.w * (0.05 + 0.2 * smoothstep(0.25, 0.8, fn2(pp * 1.7 + 3.0)) + 0.17 * corner);
    let m = smoothstep(0.0, 0.06, reach + (big - 0.5) * 0.2 - edge) * smoothstep(0.0, 0.02, reach);
    if (m > 0.0) {
      // Feathery crystals: ridged noise in a few directions.
      var cr = 0.0;
      for (var k = 0; k < 3; k++) {
        let a = f32(k) * 2.1 + 0.4; let dir = vec2f(cos(a), sin(a));
        let r = 1.0 - abs(fn2(vec2f(dot(pp, dir) * 140.0, dot(pp, vec2f(-dir.y, dir.x)) * 14.0) + f32(k) * 13.0) * 2.0 - 1.0);
        cr = max(cr, pow(r, 10.0) * fn2(pp * 25.0 + f32(k) * 5.0));
      }
      let off = (vec2f(fn2(pp * 40.0), fn2(pp * 40.0 + 9.0)) - 0.5) * 0.012;
      let behind = textureSampleLevel(sceneTex, samp, clamp(uv0 + off, vec2f(0.0), vec2f(1.0)), 0.0).rgb;
      let ice = mix(behind, vec3f(0.88, 0.93, 1.0), 0.32 + 0.2 * m) + vec3f(0.9, 0.96, 1.0) * cr * 0.25;
      col = mix(col, ice, m * 0.8);
    }
  }
  col *= U.tint.rgb * U.tint.w;
  let l = dot(col, vec3f(0.299, 0.587, 0.114));
  col = mix(vec3f(l), col, U.look.x);
  col = (col - 0.5) * U.look.y + 0.5;
  col += U.lift.rgb;
  col *= 1.0 - U.look.z * dot(c, c) * 1.6;
  col += U.flash * vec3f(0.5, 0.55, 0.68) * (0.35 + 0.65 * l);
  let n = fract(sin(dot(pos.xy + vec2f(U.time * 61.0, U.time * 37.0), vec2f(12.9898, 78.233))) * 43758.5453);
  col += (n - 0.5) * U.grain;
  col = clamp(col, vec3f(0.0), vec3f(1.0));
  return vec4f(col, 1.0);
}
`;

// ------------------------------------------------------------------ math
const M4 = {
  mul(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; },
  persp(fovy, asp, n, f) { const t = 1 / Math.tan(fovy / 2); return new Float32Array([t / asp, 0, 0, 0, 0, t, 0, 0, 0, 0, f / (n - f), -1, 0, 0, f * n / (n - f), 0]); },
  look(eye, at, up) {
    const z = norm([eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]]);
    const x = norm(cross(up, z)), y = cross(z, x);
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
  },
  T(x, y, z) { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]); },
  S(x, y, z) { return new Float32Array([x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]); },
  RY(a) { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]); },
  RX(a) { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]); },
  RZ(a) { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); },
};
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

// ------------------------------------------------------------------ meshes
function plazaMesh(s, top, bottom) {
  const v = [], idx = [];
  const quad = (a, b, c, d, n) => { const i0 = v.length / 6; for (const p of [a, b, c, d]) v.push(...p, ...n); idx.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3); };
  quad([-s, top, -s], [-s, top, s], [s, top, s], [s, top, -s], [0, 1, 0]);
  quad([-s, bottom, s], [s, bottom, s], [s, top, s], [-s, top, s], [0, 0, 1]);
  quad([s, bottom, -s], [-s, bottom, -s], [-s, top, -s], [s, top, -s], [0, 0, -1]);
  quad([s, bottom, s], [s, bottom, -s], [s, top, -s], [s, top, s], [1, 0, 0]);
  quad([-s, bottom, -s], [-s, bottom, s], [-s, top, s], [-s, top, -s], [-1, 0, 0]);
  return { v: new Float32Array(v), i: new Uint32Array(idx) };
}
function blobMesh(m) {
  // Teardrop profile: x = sin(t) * sin(t/2)^m, y = cos(t), from the tip (t = 0) to the base (t = pi).
  const RINGS = 72, SEG = 72, prof = [];
  for (let i = 0; i <= RINGS; i++) {
    const t = Math.PI * i / RINGS;
    let x = Math.sin(t) * Math.pow(Math.sin(t / 2), m.pointiness);
    let y = Math.cos(t);
    if (y < -0.55) y = -0.55 + (y + 0.55) * (1 - m.baseFlatten);
    prof.push([x, y]);
  }
  const minY = Math.min(...prof.map((p) => p[1])), maxY = Math.max(...prof.map((p) => p[1]));
  const maxX = Math.max(...prof.map((p) => p[0]));
  const P = prof.map(([x, y]) => [x / maxX * m.radius, (y - minY) / (maxY - minY) * m.height]);
  const pos = [], nrm = [], idx = [];
  for (let i = 0; i <= RINGS; i++) for (let j = 0; j <= SEG; j++) {
    const a = 2 * Math.PI * j / SEG, [r, y] = P[i];
    pos.push([r * Math.sin(a), y, r * Math.cos(a)]); nrm.push([0, 0, 0]);
  }
  for (let i = 0; i < RINGS; i++) for (let j = 0; j < SEG; j++) {
    const a = i * (SEG + 1) + j, b = a + SEG + 1;
    for (const [p, q2, r] of [[a, b, a + 1], [a + 1, b, b + 1]]) {
      idx.push(p, q2, r);
      const u = pos[q2].map((x, k) => x - pos[p][k]), w = pos[r].map((x, k) => x - pos[p][k]);
      const n = cross(u, w);
      for (const id of [p, q2, r]) for (let k = 0; k < 3; k++) nrm[id][k] += n[k];
    }
  }
  const v = [];
  for (let i = 0; i < pos.length; i++) { const n = norm(nrm[i].map((x) => x || 1e-6)); v.push(...pos[i], ...n); }
  return { v: new Float32Array(v), i: new Uint32Array(idx) };
}

function poopMesh() {
  // A soft-serve swirl: three stacked rings and a curled tip.
  const out = [], col = [0.5, 0.33, 0.21];
  const put = (p, n) => out.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], -1, 0);
  const torus = (R, r, y, U = 20, V = 10) => {
    const P = (i, j) => { const u = i / U * Math.PI * 2, v = j / V * Math.PI * 2;
      return [[(R + r * Math.cos(v)) * Math.cos(u), y + r * Math.sin(v), (R + r * Math.cos(v)) * Math.sin(u)], [Math.cos(v) * Math.cos(u), Math.sin(v), Math.cos(v) * Math.sin(u)]]; };
    for (let i = 0; i < U; i++) for (let j = 0; j < V; j++) { const a = P(i, j), b2 = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1); for (const q of [a, b2, c, a, c, d]) put(...q); }
  };
  torus(0.5, 0.24, 0.24); torus(0.34, 0.2, 0.58); torus(0.19, 0.15, 0.86);
  const S2 = 12;   // tip: a little cone, leaning
  for (let k = 0; k < S2; k++) {
    const a0 = k / S2 * Math.PI * 2, a1 = (k + 1) / S2 * Math.PI * 2, r = 0.16;
    const n0 = norm([Math.cos(a0), 0.5, Math.sin(a0)]), n1 = norm([Math.cos(a1), 0.5, Math.sin(a1)]);
    put([Math.cos(a0) * r, 0.92, Math.sin(a0) * r], n0); put([Math.cos(a1) * r, 0.92, Math.sin(a1) * r], n1); put([0.12, 1.28, 0.02], [0.3, 1, 0]);
  }
  return new Float32Array(out);
}
function foodMesh() {
  // A peppermint candy: a flattened sphere with eight red wedges (stripe shading in the props shader).
  const out = [], U = 32, V = 14, fl = 0.45;
  const P = (i, j) => { const u = i / U * Math.PI * 2, v = j / V * Math.PI - Math.PI / 2;
    const x = Math.cos(v) * Math.cos(u), y = Math.sin(v), z = Math.cos(v) * Math.sin(u);
    return [[x, y * fl, z], norm([x, y / (fl * fl), z]), i / U * 8]; };
  for (let i = 0; i < U; i++) for (let j = 0; j < V; j++) {
    const a = P(i, j), b2 = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1);
    for (const q of [a, b2, c, a, c, d]) out.push(...q[0], ...q[1], 1, 1, 1, q[2], 0);
  }
  return new Float32Array(out);
}
function treeMesh() {
  // A little Christmas tree with lights, baubles, a star and presents, inside a candy-cane fence.
  // Local coordinates: the trunk stands at the origin on the plaza's top. st.x = -2 marks lights (they glow), st.y their twinkle phase.
  const out = [], rand = mulberry32(25);
  const put = (p, n, c, st = [-1, 0]) => out.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], st[0], st[1]);
  const quad = (a, b2, c, d, n, col, st) => { for (const p of [a, b2, c, a, c, d]) put(p, n, col, st); };
  const box = (cx, cy, cz, sx, sy, sz, col, yaw = 0, st) => {
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const R = ([x, y, z]) => [cx + cs * x + sn * z, cy + y, cz - sn * x + cs * z], RN = ([x, y, z]) => [cs * x + sn * z, y, -sn * x + cs * z];
    const hx = sx / 2, hz = sz / 2;
    const f = [[[0, 1, 0], [[-hx, sy, -hz], [-hx, sy, hz], [hx, sy, hz], [hx, sy, -hz]]], [[0, 0, 1], [[-hx, 0, hz], [hx, 0, hz], [hx, sy, hz], [-hx, sy, hz]]],
      [[0, 0, -1], [[hx, 0, -hz], [-hx, 0, -hz], [-hx, sy, -hz], [hx, sy, -hz]]], [[1, 0, 0], [[hx, 0, hz], [hx, 0, -hz], [hx, sy, -hz], [hx, sy, hz]]],
      [[-1, 0, 0], [[-hx, 0, -hz], [-hx, 0, hz], [-hx, sy, hz], [-hx, sy, -hz]]]];
    for (const [n, q] of f) quad(...q.map(R), RN(n), col, st);
  };
  const sphere = (cx, cy, cz, r, col, st, U = 10, V = 6) => {
    const P = (i, j) => { const u = i / U * Math.PI * 2, v = j / V * Math.PI - Math.PI / 2; const n = [Math.cos(v) * Math.cos(u), Math.sin(v), Math.cos(v) * Math.sin(u)]; return [[cx + n[0] * r, cy + n[1] * r, cz + n[2] * r], n]; };
    for (let i = 0; i < U; i++) for (let j = 0; j < V; j++) { const a = P(i, j), b2 = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1); for (const q of [a, b2, c, a, c, d]) put(q[0], q[1], col, st); }
  };
  const cone = (y0, h, r, col, U = 28, snow = 0.7) => {
    for (let k = 0; k < U; k++) {
      const a0 = k / U * Math.PI * 2, a1 = (k + 1) / U * Math.PI * 2, wob = (a) => r * (1 + 0.06 * Math.sin(a * 7));
      const n0 = norm([Math.cos(a0) * h, r, Math.sin(a0) * h]), n1 = norm([Math.cos(a1) * h, r, Math.sin(a1) * h]);
      put([Math.cos(a0) * wob(a0), y0, Math.sin(a0) * wob(a0)], n0, col, [-1, snow]); put([0, y0 + h, 0], norm([Math.cos((a0 + a1) / 2) * h, r, Math.sin((a0 + a1) / 2) * h]), col, [-1, snow]);
      put([Math.cos(a1) * wob(a1), y0, Math.sin(a1) * wob(a1)], n1, col, [-1, snow]);
      put([0, y0, 0], [0, -1, 0], col, [-1, 0]); put([Math.cos(a0) * r, y0, Math.sin(a0) * r], [0, -1, 0], col, [-1, 0]); put([Math.cos(a1) * r, y0, Math.sin(a1) * r], [0, -1, 0], col, [-1, 0]);
    }
  };
  const cyl = (cx, cz, y0, h, r, col, stFn, U = 10) => {
    for (let k = 0; k < U; k++) {
      const a0 = k / U * Math.PI * 2, a1 = (k + 1) / U * Math.PI * 2, P = (a, y) => [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r], N = (a) => [Math.cos(a), 0, Math.sin(a)];
      const st = (a, y) => stFn ? stFn(a, y) : [-1, 0];
      for (const [a, y] of [[a0, y0], [a1, y0], [a1, y0 + h], [a0, y0], [a1, y0 + h], [a0, y0 + h]]) put(P(a, y), N(a), col, st(a, y));
      put([cx, y0 + h, cz], [0, 1, 0], col, st(0, y0 + h)); put(P(a1, y0 + h), [0, 1, 0], col, st(a1, y0 + h)); put(P(a0, y0 + h), [0, 1, 0], col, st(a0, y0 + h));
    }
  };
  // trunk and tiers
  cyl(0, 0, 0, 0.5, 0.17, [0.36, 0.22, 0.12]);
  const tiers = [[0.38, 1.05, 1.2], [0.95, 0.95, 0.96], [1.5, 0.85, 0.72], [2.0, 0.8, 0.46]];
  tiers.forEach(([y, h, r], i) => cone(y, h, r, [0.07, 0.3 + 0.03 * i, 0.15]));
  // lights and baubles sit just outside each tier's surface
  const onTree = (y, a, out2) => { for (const [y0, h, r] of tiers) if (y >= y0 && y <= y0 + h * 0.75) { const rr = r * (1 - (y - y0) / h) + out2; return [Math.cos(a) * rr, y, Math.sin(a) * rr]; } return null; };
  const lightCols = [[1, 0.78, 0.35], [1, 0.3, 0.3], [0.4, 0.7, 1], [0.5, 1, 0.55]];
  for (let k = 0; k < 46; k++) {   // a spiral string of lights
    const t = k / 46, y = 0.45 + t * 2.15, a = t * Math.PI * 2 * 4.2;
    const p = onTree(y, a, 0.03); if (p) sphere(...p, 0.045, lightCols[k % 4], [-2, k * 1.7], 6, 4);
  }
  const baubleCols = [[0.8, 0.08, 0.1], [0.95, 0.75, 0.25], [0.2, 0.35, 0.85], [0.85, 0.85, 0.9]];
  for (let k = 0; k < 16; k++) {
    const y = 0.55 + rand() * 1.9, a = rand() * Math.PI * 2;
    const p = onTree(y, a, 0.06); if (p) sphere(...p, 0.085 + rand() * 0.03, baubleCols[k % 4]);
  }
  // star: two crossed five-point stars, glowing gold
  for (const yaw of [0, Math.PI / 2]) {
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    for (let k = 0; k < 10; k++) {
      const a0 = k / 10 * Math.PI * 2, a1 = (k + 1) / 10 * Math.PI * 2, r0 = k % 2 ? 0.11 : 0.26, r1 = k % 2 ? 0.26 : 0.11;
      const P = (a, r) => { const x = Math.sin(a) * r; return [cs * x, 2.95 + Math.cos(a) * r, -sn * x]; };
      for (const p of [[cs * 0, 2.95, 0], P(a0, r0), P(a1, r1)]) put(p, [sn, 0, cs], [1, 0.82, 0.35], [-2, 0.5]);
      for (const p of [[0, 2.95, 0], P(a1, r1), P(a0, r0)]) put(p, [-sn, 0, -cs], [1, 0.82, 0.35], [-2, 0.5]);
    }
  }
  // presents with ribbons and bows
  const gifts = [[0.75, 0.4, 0.42, 0.36, 0.38, [0.75, 0.1, 0.14], [0.98, 0.85, 0.4]], [1.0, 1.7, 0.32, 0.3, 0.3, [0.15, 0.45, 0.3], [0.95, 0.2, 0.2]],
    [0.85, 3.0, 0.5, 0.28, 0.34, [0.25, 0.4, 0.85], [0.97, 0.97, 0.97]], [0.7, 4.2, 0.3, 0.42, 0.3, [0.95, 0.9, 0.85], [0.8, 0.12, 0.15]],
    [1.05, 5.3, 0.36, 0.26, 0.4, [0.85, 0.6, 0.15], [0.3, 0.2, 0.6]], [0.45, 2.3, 0.26, 0.22, 0.26, [0.6, 0.15, 0.5], [0.95, 0.85, 0.4]]];
  for (const [r, a, sx, sy, sz, col, rib] of gifts) {
    const x = Math.cos(a) * r, z = Math.sin(a) * r, yaw = a * 1.3;
    box(x, 0, z, sx, sy, sz, col, yaw);
    box(x, 0, z, sx + 0.012, sy + 0.008, 0.06, rib, yaw); box(x, 0, z, 0.06, sy + 0.008, sz + 0.012, rib, yaw);
    box(x, sy, z, 0.12, 0.07, 0.05, rib, yaw + 0.7); box(x, sy, z, 0.12, 0.07, 0.05, rib, yaw - 0.7);
  }
  // the fence: candy-cane posts joined by a red rail
  const FR = TREE.fence, NP = 16;
  for (let k = 0; k < NP; k++) {
    const a = k / NP * Math.PI * 2, x = Math.cos(a) * FR, z = Math.sin(a) * FR;
    cyl(x, z, 0, 0.52, 0.05, [1, 1, 1], (aa, y) => [y * 2.2, aa / (Math.PI * 2)], 8);
    sphere(x, 0.54, z, 0.065, [0.95, 0.95, 0.95]);
  }
  for (const [y, rr] of [[0.44, 0.035], [0.22, 0.03]]) {
    const U = 64, V = 6;
    const P = (i, j) => { const u = i / U * Math.PI * 2, v = j / V * Math.PI * 2; return [[(FR + rr * Math.cos(v)) * Math.cos(u), y + rr * Math.sin(v), (FR + rr * Math.cos(v)) * Math.sin(u)], [Math.cos(v) * Math.cos(u), Math.sin(v), Math.cos(v) * Math.sin(u)]]; };
    for (let i = 0; i < U; i++) for (let j = 0; j < V; j++) { const a = P(i, j), b2 = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1); for (const q of [a, b2, c, a, c, d]) put(q[0], q[1], [0.78, 0.07, 0.1]); }
  }
  return new Float32Array(out);
}
function nestMesh() {
  // A round nest of woven twigs with a straw floor, a dusting of snow on the rim. Local: centre on the plaza top.
  const out = [], rand = mulberry32(7);
  const put = (p, n, c, st = [-1, 0]) => out.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], st[0], st[1]);
  const tube = (p0, p1, r, col, snow = 0) => {
    const ax = norm([p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]);
    const u = norm(cross(ax, Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), v = cross(ax, u), K = 6;
    for (let k = 0; k < K; k++) {
      const a0 = k / K * Math.PI * 2, a1 = (k + 1) / K * Math.PI * 2;
      const N = (a) => [u[0] * Math.cos(a) + v[0] * Math.sin(a), u[1] * Math.cos(a) + v[1] * Math.sin(a), u[2] * Math.cos(a) + v[2] * Math.sin(a)];
      const P = (p, a) => { const n = N(a); return [p[0] + n[0] * r, p[1] + n[1] * r, p[2] + n[2] * r]; };
      for (const [p, a] of [[p0, a0], [p1, a0], [p1, a1], [p0, a0], [p1, a1], [p0, a1]]) put(P(p, a), N(a), col, [-1, snow]);
    }
  };
  const browns = [[0.42, 0.28, 0.16], [0.52, 0.36, 0.2], [0.34, 0.22, 0.13], [0.6, 0.45, 0.28]];
  for (let k = 0; k < 170; k++) {   // twigs wound round the rim, stacked into a low bowl
    const a = rand() * Math.PI * 2, y = 0.04 + Math.pow(rand(), 0.8) * 0.4, R = 0.92 + 0.22 * rand() - (0.44 - y) * 0.15;
    const len = 0.45 + rand() * 0.4, tilt = (rand() - 0.5) * 0.5, lean = (rand() - 0.5) * 0.3;
    const c = [Math.cos(a) * R, y, Math.sin(a) * R], t = [-Math.sin(a), tilt, Math.cos(a)], rr = [Math.cos(a) * lean, 0, Math.sin(a) * lean];
    const dir = norm([t[0] + rr[0], t[1], t[2] + rr[2]]);
    tube([c[0] - dir[0] * len / 2, c[1] - dir[1] * len / 2, c[2] - dir[2] * len / 2], [c[0] + dir[0] * len / 2, c[1] + dir[1] * len / 2, c[2] + dir[2] * len / 2], 0.022 + rand() * 0.016, browns[k % 4], y > 0.3 ? 0.8 : 0);
  }
  for (let k = 0; k < 60; k++) {   // straw on the floor
    const a = rand() * Math.PI * 2, R = Math.sqrt(rand()) * 0.85, len = 0.3 + rand() * 0.3, b2 = rand() * Math.PI;
    const c = [Math.cos(a) * R, 0.05, Math.sin(a) * R], dir = [Math.cos(b2), 0.05, Math.sin(b2)];
    tube([c[0] - dir[0] * len / 2, c[1], c[2] - dir[2] * len / 2], [c[0] + dir[0] * len / 2, c[1] + 0.02, c[2] + dir[2] * len / 2], 0.012, [0.86, 0.72, 0.42]);
  }
  for (let k = 0; k < 24; k++) {   // the floor itself
    const a0 = k / 24 * Math.PI * 2, a1 = (k + 1) / 24 * Math.PI * 2;
    put([0, 0.035, 0], [0, 1, 0], [0.72, 0.58, 0.34]); put([Math.cos(a1) * 0.95, 0.035, Math.sin(a1) * 0.95], [0, 1, 0], [0.72, 0.58, 0.34]); put([Math.cos(a0) * 0.95, 0.035, Math.sin(a0) * 0.95], [0, 1, 0], [0.72, 0.58, 0.34]);
  }
  return new Float32Array(out);
}
// The nest in the back right corner: the droplet sleeps there, and food and poop never land in it.
const NEST = { x: 4.3, z: -4.3, r: 1.15 };
// Where the tree stands on the plaza, and its fence's radius: nothing goes inside.
const TREE = { x: -0.6, z: -4.6, fence: 1.6 };
const outsideTree = (x, z, m = 0) => Math.hypot(x - TREE.x, z - TREE.z) > TREE.fence + m;
function pushOutOfTree(x, z, m) {
  const dx = x - TREE.x, dz = z - TREE.z, d = Math.hypot(dx, dz), R = TREE.fence + m;
  if (d >= R) return [x, z];
  const ux = d > 1e-4 ? dx / d : 1, uz = d > 1e-4 ? dz / d : 0;
  return [TREE.x + ux * R, TREE.z + uz * R];
}
function propsMesh() {
  const out = [];
  const push = (p, n, c, st) => out.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], st[0], st[1]);
  const quad = (a, b, c2, d) => { for (const v of [a, b, c2, a, c2, d]) push(...v); };
  // ---- Candy canes: a tube swept along a J (a straight shaft and a hook over the top) ----
  for (const [x0, z0, H0, yaw] of CFG.candyCanes) {
    const H = H0 * 1.45;
    const r = H * 0.045, R = H * 0.16, pitch = r * 7;
    const path = [];   // [x, y, nx, ny] in the cane's plane; the binormal is +z
    const NS = 40;
    for (let i = 0; i <= NS; i++) { const y = -2 + (H + 2) * i / NS; path.push([0, y, -1, 0]); }
    const NH = 36;
    for (let i = 1; i <= NH; i++) {
      const th = Math.PI - (Math.PI + 0.55) * i / NH;
      path.push([R + R * Math.cos(th), H + R * Math.sin(th), -Math.cos(th), -Math.sin(th)]);
    }
    let sAcc = 0; const sv = [0];
    for (let i = 1; i < path.length; i++) { sAcc += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]); sv.push(sAcc); }
    const cy = Math.cos(yaw), syw = Math.sin(yaw);
    const W = (lx, ly, lz) => [x0 + cy * lx + syw * lz, ly, z0 - syw * lx + cy * lz];
    const WN = (lx, ly, lz) => [cy * lx + syw * lz, ly, -syw * lx + cy * lz];
    const SIDES = 14;
    const ring = (k) => {
      const [px, py, nx, ny] = path[k], pts = [];
      for (let j = 0; j <= SIDES; j++) {
        const ph = j / SIDES * Math.PI * 2, c = Math.cos(ph), s2 = Math.sin(ph);
        const n = [nx * c, ny * c, s2];
        pts.push([W(px + r * n[0], py + r * n[1], r * n[2]), WN(...n), [1, 1, 1], [sv[k] / pitch, j / SIDES]]);
      }
      return pts;
    };
    let prev = ring(0);
    for (let k = 1; k < path.length; k++) {
      const cur = ring(k);
      for (let j = 0; j < SIDES; j++) quad(prev[j], cur[j], cur[j + 1], prev[j + 1]);
      prev = cur;
    }
  }
  // ---- The island: a low noisy dome with snow on top, sand at the waterline ----
  const [ix, iz, IR, IH, nTrees] = CFG.island;
  const hgt = (u, v) => {
    const rr = Math.hypot(u, v / 0.55);
    const nse = 0.18 * Math.sin(u * 0.11 + 1.2) * Math.sin(v * 0.17 + 0.4) + 0.1 * Math.sin(u * 0.31 + v * 0.23);
    return IH * Math.pow(Math.max(0, 1 - rr / IR), 1.4) * (1 + nse) - 1.5;
  };
  const G = 48, pt = (i, j) => [(i / G * 2 - 1) * IR * 1.05, (j / G * 2 - 1) * IR * 0.6];
  const vtx = (i, j) => {
    const [u, v] = pt(i, j), y = hgt(u, v), e = 0.5;
    const n = norm([hgt(u - e, v) - hgt(u + e, v), 2 * e, hgt(u, v - e) - hgt(u, v + e)]);
    const sand = y < 0.8;
    return [[ix + u, y, iz + v], n, sand ? [0.82, 0.78, 0.66] : [0.36, 0.44, 0.38], [-1, sand ? 0.2 : 1]];
  };
  for (let i = 0; i < G; i++) for (let j = 0; j < G; j++) quad(vtx(i, j), vtx(i, j + 1), vtx(i + 1, j + 1), vtx(i + 1, j));
  // ---- Pines: stacked cones on the island ----
  let seed = 7; const rr = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let t = 0; t < nTrees; t++) {
    const a = rr() * Math.PI * 2, d = Math.sqrt(rr()) * IR * 0.62;
    const u = Math.cos(a) * d, v = Math.sin(a) * d * 0.55, y0 = hgt(u, v);
    if (y0 < 1.5) continue;
    const th = 7 + rr() * 9, w = th * 0.32;
    const green = [0.1 + rr() * 0.05, 0.3 + rr() * 0.08, 0.2 + rr() * 0.05];
    for (let tier = 0; tier < 3; tier++) {
      const base = y0 + th * (0.12 + tier * 0.25), top = base + th * 0.45, rad = w * (1 - tier * 0.25), SEG = 10;
      for (let k = 0; k < SEG; k++) {
        const a0 = k / SEG * Math.PI * 2, a1 = (k + 1) / SEG * Math.PI * 2;
        const slope = rad / (top - base);
        const n0 = norm([Math.cos(a0), slope, Math.sin(a0)]), n1 = norm([Math.cos(a1), slope, Math.sin(a1)]);
        const P0 = [ix + u + Math.cos(a0) * rad, base, iz + v + Math.sin(a0) * rad], P1 = [ix + u + Math.cos(a1) * rad, base, iz + v + Math.sin(a1) * rad];
        push(P0, n0, green, [-1, 0.6]); push(P1, n1, green, [-1, 0.6]); push([ix + u, top, iz + v], norm([n0[0] + n1[0], 2, n0[2] + n1[2]]), [0.9, 0.93, 0.96], [-1, 0.6]);
      }
    }
  }
  return new Float32Array(out);
}

function icebergMesh() {
  // An icosphere, roughened with noise, flattened into a plateau on top and deepened below the
  // waterline, then flat-shaded so each facet catches the light.
  const t = (1 + Math.sqrt(5)) / 2;
  let V = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(norm);
  let F = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < 2; s++) {
    const cache = new Map(), NF = [];
    const mid = (a, b) => { const key = a < b ? a + ',' + b : b + ',' + a; if (!cache.has(key)) { cache.set(key, V.length); V.push(norm(V[a].map((x, i) => (x + V[b][i]) / 2))); } return cache.get(key); };
    for (const [a, b, c] of F) { const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a); NF.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    F = NF;
  }
  const P = V.map(([x, y, z]) => {
    const nse = Math.sin(x * 3.1 + 1.3) * Math.sin(y * 2.7 + 0.4) * Math.sin(z * 3.3 + 2.1) + 0.5 * Math.sin(x * 6.1 + z * 5.3);
    const r = 1 + 0.32 * nse;
    let px = x * r * 1.15, py = y * r * 0.8, pz = z * r;
    if (py > 0.42) py = 0.42 + (py - 0.42) * 0.2;   // plateau
    if (py < 0) py *= 1.6;                           // bulk below the water
    return [px, py, pz];
  });
  const out = [];
  for (const [a, b, c] of F) {
    const u = P[b].map((x, i) => x - P[a][i]), w = P[c].map((x, i) => x - P[a][i]);
    let n = norm(cross(u, w));
    const ctr = [0, 1, 2].map((i) => (P[a][i] + P[b][i] + P[c][i]) / 3);
    if (dot(n, ctr) < 0) n = n.map((x) => -x);
    const tri = dot(cross(u, w), ctr) < 0 ? [a, c, b] : [a, b, c];
    for (const id of tri) out.push(...P[id], ...n);
  }
  return new Float32Array(out);
}

// ------------------------------------------------------------------ main
async function main() {
  if (!navigator.gpu) { log('ERROR no navigator.gpu'); return; }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter.requestDevice();
  device.lost.then((i) => { log('ERROR device lost: ' + i.message); setTimeout(() => location.reload(), 1000); });
  device.addEventListener?.('uncapturederror', (e) => log('ERROR gpu: ' + e.error.message));

  const canvas = document.querySelector('[data-testid="checker-water-canvas"]');
  const ctx = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });
  const SC_FMT = 'rgba16float', MSAA = 4;

  // Uniforms
  const sceneU = device.createBuffer({ size: 544, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const waveU = device.createBuffer({ size: CFG.waves * 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  {
    const wd = new Float32Array(CFG.waves * 8);
    WAVES.forEach((W, i) => { wd.set([W.dx, W.dz, W.k, W.w], i * 4); wd.set([W.A, W.Q, W.ph, 0], (CFG.waves + i) * 4); });
    device.queue.writeBuffer(waveU, 0, wd);
  }
  const bgl = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
    { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
  const sceneLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
  const sceneBg = device.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: { buffer: sceneU } }, { binding: 1, resource: { buffer: waveU } }] });

  const ds = { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' };
  const ms = { count: MSAA };
  const mk = (code, vbuf, depth = ds, cull = 'none') => {
    const mod = device.createShaderModule({ code });
    return device.createRenderPipeline({ layout: sceneLayout,
      vertex: { module: mod, entryPoint: 'vs', buffers: vbuf ? [{ arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }] }] : [] },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SC_FMT }] },
      primitive: { topology: 'triangle-list', cullMode: cull }, depthStencil: depth, multisample: ms });
  };
  const snowMod = device.createShaderModule({ code: WGSL_SNOW });
  const snowPipe = device.createRenderPipeline({ layout: sceneLayout,
    vertex: { module: snowMod, entryPoint: 'vs' },
    fragment: { module: snowMod, entryPoint: 'fs', targets: [{ format: SC_FMT, blend: {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } }] },
    primitive: { topology: 'triangle-list' }, depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' }, multisample: ms });
  const iceMod = device.createShaderModule({ code: WGSL_ICE });
  const icePipe = device.createRenderPipeline({ layout: sceneLayout,
    vertex: { module: iceMod, entryPoint: 'vs', buffers: [
      { arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }] },
      { arrayStride: 32, stepMode: 'instance', attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x4' }, { shaderLocation: 3, offset: 16, format: 'float32x4' }] }] },
    fragment: { module: iceMod, entryPoint: 'fs', targets: [{ format: SC_FMT }] },
    primitive: { topology: 'triangle-list', cullMode: 'back' }, depthStencil: ds, multisample: ms });
  const propMod = device.createShaderModule({ code: WGSL_PROPS });
  const propPipe = device.createRenderPipeline({ layout: sceneLayout,
    vertex: { module: propMod, entryPoint: 'vs', buffers: [{ arrayStride: 44, attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' },
      { shaderLocation: 2, offset: 24, format: 'float32x3' }, { shaderLocation: 3, offset: 36, format: 'float32x2' }] }] },
    fragment: { module: propMod, entryPoint: 'fs', targets: [{ format: SC_FMT }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' }, depthStencil: ds, multisample: ms });
  const petMod = device.createShaderModule({ code: WGSL_PET });
  const petPipe = device.createRenderPipeline({ layout: sceneLayout,
    vertex: { module: petMod, entryPoint: 'vsInst', buffers: [
      { arrayStride: 44, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x3' }, { shaderLocation: 3, offset: 36, format: 'float32x2' }] },
      { arrayStride: 32, stepMode: 'instance', attributes: [{ shaderLocation: 4, offset: 0, format: 'float32x4' }, { shaderLocation: 5, offset: 16, format: 'float32x4' }] }] },
    fragment: { module: petMod, entryPoint: 'fs', targets: [{ format: SC_FMT }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' }, depthStencil: ds, multisample: ms });
  const fxMod = device.createShaderModule({ code: WGSL_FX });
  const fxPipe = device.createRenderPipeline({ layout: sceneLayout,
    vertex: { module: fxMod, entryPoint: 'vs', buffers: [
      { arrayStride: 32, stepMode: 'instance', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }, { shaderLocation: 1, offset: 16, format: 'float32x4' }] }] },
    fragment: { module: fxMod, entryPoint: 'fs', targets: [{ format: SC_FMT, blend: {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } }] },
    primitive: { topology: 'triangle-list' }, depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' }, multisample: ms });
  const skyPipe = mk(WGSL_SKY, false, { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' });
  const oceanPipe = mk(WGSL_OCEAN, false);
  const plazaPipe = mk(WGSL_PLAZA, true, ds, 'back');
  const blobPipe = mk(WGSL_BLOB, true, ds, 'back');

  const upload = (arr, usage) => { const b = device.createBuffer({ size: arr.byteLength, usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, arr); return b; };
  const plaza = plazaMesh(CFG.plaza, CFG.plazaTop, -4);
  const plazaV = upload(plaza.v, GPUBufferUsage.VERTEX), plazaI = upload(plaza.i, GPUBufferUsage.INDEX);
  const poopM = poopMesh(), foodM = foodMesh(), treeM = treeMesh();
  const nestM = nestMesh(), nestV = upload(nestM, GPUBufferUsage.VERTEX), nestIB = upload(new Float32Array([NEST.x, CFG.plazaTop, NEST.z, 1, 0.4, 1, 0, 0]), GPUBufferUsage.VERTEX);
  const treeV = upload(treeM, GPUBufferUsage.VERTEX), treeIB = upload(new Float32Array([TREE.x, CFG.plazaTop, TREE.z, 1, 0, 1, 0, 0]), GPUBufferUsage.VERTEX);
  const poopV = upload(poopM, GPUBufferUsage.VERTEX), foodV = upload(foodM, GPUBufferUsage.VERTEX);
  const MAXP = 8, MAXF = 4, MAXFX = 160;
  const poopInst = new Float32Array(MAXP * 8), foodInst = new Float32Array(MAXF * 8), fxInst = new Float32Array(MAXFX * 8);
  const mkInst = (a) => device.createBuffer({ size: a.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const poopIB = mkInst(poopInst), foodIB = mkInst(foodInst), fxIB = mkInst(fxInst);
  const propM = propsMesh();
  // Eyes that watch from the dark at night (pairs near the water, the ice and the island), and
  // slow sparkling motes that drift through a dreamy morning.
  const EYES = [[-14, -24, 0.55], [9, -31, 0.6], [26, -44, 0.7], [-32, -58, 0.8], [-45, -138, 2.2], [98, -186, 3.2], [-18, -300, 2.6], [4, -290, 2.4], [40, -70, 0.7], [-60, -90, 0.8]]
    .map(([x, z, y], k) => ({ x, z, y, k, gap: 0.5 + 0.034 * Math.hypot(x, z), open: 0, want: 0, next: rnd(0.3, 3) }));
  const motes = [];
  function ambientFx(n) {
    const scary = tod.cur.scary, dream = tod.cur.dream;
    for (const e of EYES) {
      if (clock > e.next) { e.want = scary > 0.6 && Math.random() < 0.7 ? 1 : 0; e.next = clock + rnd(e.want ? 4 : 1.5, e.want ? 11 : 6); }
      const blink = (clock + e.k * 1.7) % 4.3 < 0.13 ? 0.1 : 1;
      e.open += ((e.want ? 1 : 0) * blink - e.open) * (1 - Math.exp(-1 / 60 * (e.want ? 2 : 6)));
      const a = e.open * scary;
      if (a < 0.02 || n + 2 > MAXFX) continue;
      const d = Math.hypot(e.x - cam.pos[0], e.z - cam.pos[2]), sz = 0.011 * d;
      for (const side of [-1, 1]) {
        fxInst.set([e.x + cam.right[0] * side * e.gap * 0.5, e.y + waveHeight(e.x, e.z, clock) * 0.5, e.z + cam.right[2] * side * e.gap * 0.5, sz, 2, Math.min(1, a), 0, 0], n++ * 8);
      }
    }
    if (dream > 0.05) {
      while (motes.length < 46) motes.push({ x: rnd(-11, 11), y: rnd(0.4, 5), z: rnd(-11, 7), vx: rnd(-0.15, 0.15), vy: rnd(0.04, 0.2), t0: clock, dur: rnd(6, 11), s: rnd(0.05, 0.11), ph: rnd(0, 6) });
    }
    for (let i = motes.length - 1; i >= 0; i--) {
      const m = motes[i], life = (clock - m.t0) / m.dur;
      if (life > 1) { motes.splice(i, 1); continue; }
      if (n >= MAXFX) continue;
      const tw = 0.6 + 0.4 * Math.sin(clock * 3 + m.ph);
      fxInst.set([m.x + m.vx * (clock - m.t0) + 0.3 * Math.sin(clock * 0.5 + m.ph), m.y + m.vy * (clock - m.t0), m.z, m.s * tw, 1, dream * Math.sin(Math.PI * life) * 0.9, 0, 0], n++ * 8);
    }
    return n;
  }
  const propV = upload(propM, GPUBufferUsage.VERTEX);
  log(`props ${propM.length / 11 / 3 | 0} triangles`);
  const iceM = icebergMesh();
  const iceV = upload(iceM, GPUBufferUsage.VERTEX);
  const iceInst = new Float32Array(CFG.icebergs.length * 8);
  const iceInstBuf = device.createBuffer({ size: Math.max(32, iceInst.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const blobM = blobMesh(MODEL);
  const blobV = upload(blobM.v, GPUBufferUsage.VERTEX), blobI = upload(blobM.i, GPUBufferUsage.INDEX);
  const oi = [];
  for (let y = 0; y < OCEAN_N; y++) for (let x = 0; x < OCEAN_N; x++) {
    const a = y * (OCEAN_N + 1) + x, b = a + OCEAN_N + 1;
    oi.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const oceanI = upload(new Uint32Array(oi), GPUBufferUsage.INDEX);

  // Glass lens pipeline and composite
  const lensMod = device.createShaderModule({ code: WGSL_LENS });
  const lensPipe = device.createRenderPipeline({ layout: 'auto',
    vertex: { module: lensMod, entryPoint: 'vs', buffers: [{ arrayStride: 32, stepMode: 'instance', attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x4' }, { shaderLocation: 1, offset: 16, format: 'float32x4' }] }] },
    fragment: { module: lensMod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }, { format: 'rgba8unorm' }] },
    primitive: { topology: 'triangle-list' } });
  const lensU = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const lensBg = device.createBindGroup({ layout: lensPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: lensU } }] });
  const MAX_GLASS = 7000;
  const glassBuf = device.createBuffer({ size: MAX_GLASS * 32, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const glassData = new Float32Array(MAX_GLASS * 8);
  const compMod = device.createShaderModule({ code: WGSL_COMPOSITE });
  const compPipe = device.createRenderPipeline({ layout: 'auto',
    vertex: { module: compMod, entryPoint: 'vs' }, fragment: { module: compMod, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' } });
  const compU = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  let lensCleared = false, dpr = 1, msaaTex, depthTex, sceneTex, lensTex, tintTex, compBg;
  function build() {
    dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(innerWidth * dpr)), chh = Math.max(1, Math.round(innerHeight * dpr));
    if (canvas.width === cw && canvas.height === chh && sceneTex) return;
    canvas.width = cw; canvas.height = chh;
    for (const t of [msaaTex, depthTex, sceneTex, lensTex, tintTex]) t?.destroy();
    const scale = CFG.renderScale || (dpr >= 2 ? 0.62 : 0.8);
    const rw = Math.max(1, Math.round(cw * scale)), rh = Math.max(1, Math.round(chh * scale));
    lensCleared = false;
    msaaTex = device.createTexture({ size: [rw, rh], format: SC_FMT, sampleCount: MSAA, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    depthTex = device.createTexture({ size: [rw, rh], format: 'depth24plus', sampleCount: MSAA, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    sceneTex = device.createTexture({ size: [rw, rh], format: SC_FMT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const hw = Math.ceil(cw / 2), hh = Math.ceil(chh / 2);
    lensTex = device.createTexture({ size: [hw, hh], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    tintTex = device.createTexture({ size: [hw, hh], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    compBg = device.createBindGroup({ layout: compPipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: compU } }, { binding: 1, resource: sceneTex.createView() },
      { binding: 2, resource: lensTex.createView() }, { binding: 3, resource: tintTex.createView() }, { binding: 4, resource: sampler }] });
    log(`ocean scene ${rw}x${rh} drawn for ${cw}x${chh} (dpr ${dpr}), msaa ${MSAA}, ocean ${OCEAN_N}x${OCEAN_N}`);
  }
  build();
  let resizeTimer;
  addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(build, 150); });

  // Screen saver mode: no pointer, a slowly drifting camera, and the droplet runs its own routine.
  const SAVER = q.get('saver') === '1' || !!window.__SAVER || !!(window.WALLPAPER && window.WALLPAPER.saver);
  // ---------------- host hooks
  const ptr = { x: innerWidth / 2, y: innerHeight / 2, inside: false, movedAt: -99, world: null };
  window.setPointer = (x, y, inside) => {
    if (Math.abs(x - ptr.x) + Math.abs(y - ptr.y) > 2) ptr.movedAt = clock;
    ptr.x = x; ptr.y = y; ptr.inside = !!inside;
  };
  addEventListener('pointermove', (e) => window.setPointer(e.clientX, e.clientY, true));
  document.addEventListener('pointerleave', () => { ptr.inside = false; });
  // ---- Time of day. Each look is a palette and a grade; the scene blends between them by the
  // local clock (or a fixed look from ?tod= or setTimeOfDay). `night` is how scary it is, 0 to 1.
  const LOOKS = {
    morning: { // dreamlike: pastel sky, a low gold sun, soft haze and glow
      zen: [0.5, 0.55, 0.85], hor: [0.98, 0.8, 0.8], sunCol: [0.85, 0.68, 0.52], cloud: 0.55, fog: 0.0055, light: 0.95,
      deep: [0.3, 0.36, 0.6], scatter: [0.75, 0.62, 0.82], sun: [0.75, 0.1, -1],
      tint: [1.03, 0.97, 1.02], exposure: 0.98, sat: 0.85, contrast: 0.92, vignette: 0.08, lift: [0.025, 0.012, 0.03], glow: 0.35, grain: 0, scary: 0, dream: 1 },
    day: {
      zen: [0.36, 0.61, 0.9], hor: [0.86, 0.92, 0.97], sunCol: [1.0, 0.94, 0.82], cloud: 0.5, fog: 0.0042, light: 1.0,
      deep: [0.1, 0.36, 0.52], scatter: [0.25, 0.72, 0.78], sun: [-0.22, 0.3, -1],
      tint: [1, 1, 1], exposure: 1, sat: 1, contrast: 1, vignette: 0.18, lift: [0, 0, 0], glow: 0, grain: 0, scary: 0, dream: 0 },
    evening: { // golden dusk
      zen: [0.22, 0.26, 0.5], hor: [1.0, 0.6, 0.38], sunCol: [1.0, 0.6, 0.3], cloud: 0.55, fog: 0.005, light: 0.8,
      deep: [0.1, 0.17, 0.3], scatter: [0.55, 0.42, 0.38], sun: [-0.8, 0.06, -1],
      tint: [1.06, 0.97, 0.9], exposure: 0.98, sat: 1.05, contrast: 1.04, vignette: 0.35, lift: [0.01, 0, 0], glow: 0.25, grain: 0, scary: 0, dream: 0 },
    night: {   // eerie: a sickly moon, heavy dark fog, storm cloud, lightning, eyes in the dark
      zen: [0.02, 0.035, 0.06], hor: [0.075, 0.1, 0.11], sunCol: [0.62, 0.78, 0.66], cloud: 0.8, fog: 0.015, light: 0.38,
      deep: [0.02, 0.06, 0.07], scatter: [0.05, 0.16, 0.14], sun: [0.42, 0.13, -1],
      tint: [0.86, 1.02, 0.96], exposure: 1.0, sat: 0.5, contrast: 1.18, vignette: 1.0, lift: [0, 0.005, 0.005], glow: 0, grain: 0.07, scary: 1, dream: 0 },
  };
  // Hours where each look is fully in place; between them it blends.
  const SCHEDULE = [[0, 'night'], [5, 'night'], [6.5, 'morning'], [9, 'morning'], [10.5, 'day'], [16.5, 'day'], [18, 'evening'], [19.2, 'evening'], [20.5, 'night'], [24, 'night']];
  const mixLook = (A, B, t) => { const o = {}; for (const k in A) o[k] = Array.isArray(A[k]) ? A[k].map((v, i) => v + (B[k][i] - v) * t) : A[k] + (B[k] - A[k]) * t; return o; };
  function lookAt(hour) {
    for (let i = 0; i < SCHEDULE.length - 1; i++) {
      const [h0, a] = SCHEDULE[i], [h1, bb] = SCHEDULE[i + 1];
      if (hour >= h0 && hour <= h1) { const t = h1 > h0 ? (hour - h0) / (h1 - h0) : 0; return mixLook(LOOKS[a], LOOKS[bb], t * t * (3 - 2 * t)); }
    }
    return LOOKS.day;
  }
  let todFixed = LOOKS[q.get('tod')] ? q.get('tod') : (window.WALLPAPER && LOOKS[window.WALLPAPER.tod] ? window.WALLPAPER.tod : null);
  const nowHour = () => { const d = new Date(); return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600; };
  const tod = { cur: todFixed ? LOOKS[todFixed] : lookAt(nowHour()), sun: [0, 1, 0], flash: 0, bolt: 0, boltAz: 0, boltSeed: 0, nextStrike: 6, strikeT: -9 };
  window.setTimeOfDay = (name) => { todFixed = LOOKS[name] ? name : null; };
  let night = tod.cur.scary;
  window.setNight = () => {};   // the old dark-mode switch: the clock decides now
  function todTick(dt) {
    const target = todFixed ? LOOKS[todFixed] : lookAt(window.__hour != null ? window.__hour % 24 : nowHour());
    tod.cur = mixLook(tod.cur, target, 1 - Math.exp(-dt * 1.5));
    skyTick(dt);
    night = tod.cur.scary;
    // Lightning, at night: a bright first stroke, a flicker, and the bolt in the sky.
    if (night > 0.6 && clock > tod.nextStrike) {
      tod.nextStrike = clock + rnd(7, 18); tod.strikeT = clock;
      tod.boltAz = rnd(-0.9, 0.6); tod.boltSeed = rnd(0, 100);
      if (onStrike) onStrike();
    }
    const st = clock - tod.strikeT;
    const pulse = (t0, w) => Math.exp(-Math.max(0, st - t0) / w) * (st >= t0 ? 1 : 0);
    tod.flash = night * (0.75 * pulse(0, 0.07) + 0.5 * pulse(0.16, 0.06) + 0.35 * pulse(0.32, 0.12));
    tod.bolt = night * (st < 0.45 ? (st < 0.06 || (st > 0.16 && st < 0.24) || st > 0.32 ? 1.6 : 0.3) : 0);
  }
  let onStrike = null;
  // ---------------- the sun and the moon, by the clock and the date
  // Both cross the visible band of sky: rising on the left, setting on the right, low as a winter sun.
  const sky = { sun: [0, 0.1, -1], sunUp: 0, moon: [0, 0.1, -1], moonUp: 0, phase: 0.5, sunGlow: 0, moonGlow: 0, hover: null, sunT: 0, rise: 7, set: 17 };
  const REP_HOUR = { morning: null, day: 12.4, evening: null, night: 23.2 };
  const D2R = Math.PI / 180;
  const dirAt = (az, el) => [Math.cos(el * D2R) * Math.sin(az * D2R), Math.sin(el * D2R), -Math.cos(el * D2R) * Math.cos(az * D2R)];
  function skyHour() {
    if (window.__hour != null) return window.__hour;
    if (!todFixed) return nowHour();
    if (todFixed === 'morning') return sky.rise + 0.8;
    if (todFixed === 'evening') return sky.set - 0.25;
    return REP_HOUR[todFixed];
  }
  function skyTick(dt) {
    const now = new Date(), doy = (now - new Date(now.getFullYear(), 0, 0)) / 864e5;
    const len = 12 + 2.9 * Math.cos(2 * Math.PI * (doy - 172) / 365.25), noon = 12.3;   // day length at about 40 degrees north
    sky.rise = noon - len / 2; sky.set = noon + len / 2;
    const h = skyHour();
    const t = (h - sky.rise) / (sky.set - sky.rise);
    sky.sunT = t;
    sky.sun = dirAt(-14 + 70 * clamp(t, -0.4, 1.4), (() => { const e = Math.sin(Math.PI * clamp(t, -0.5, 1.5)); return 6.9 * Math.sign(e) * Math.pow(Math.abs(e), 0.4); })());   // climbs quickly, then stays high across the view
    sky.sunUp = t > -0.1 && t < 1.1 ? 1 : 0;
    // The moon is up from a little after sunset until a little before dawn.
    const mr = sky.set + 0.75, ms = sky.rise + 24 - 0.75;
    const tm = (((h - mr) % 24) + 24) % 24 / (ms - mr);
    sky.moonUp = tm < 1.08 ? clamp(Math.min(tm + 0.08, 1.08 - tm) * 12, 0, 1) : 0;
    // It keeps to the top right corner, drifting a little through the night, and fades in and out there.
    sky.moon = dirAt(38 + 12 * Math.min(tm, 1.1), 6.3 + 0.5 * Math.sin(Math.PI * Math.min(tm, 1.1)));
    sky.phase = ((Date.now() - Date.UTC(2000, 0, 6, 18, 14)) / 864e5 / 29.530588853 % 1 + 1) % 1;
    if (q.has('phase')) sky.phase = +q.get('phase');
    // The light falls from the sun by day and from the moon at night.
    const w = clamp((sky.sun[1] + 0.03) / 0.07, 0, 1);
    const sunL = [sky.sun[0], Math.max(sky.sun[1], 0.06), sky.sun[2]], moonL = [sky.moon[0], Math.max(sky.moon[1], 0.12), sky.moon[2]];
    tod.sun = norm(sunL.map((v, k) => v * w + moonL[k] * (1 - w)));
    // Hover and click glow
    const hv = sky.hover;
    sky.sunGlow = Math.max(sky.sunGlow * Math.exp(-dt * 1.8), hv === 'sun' ? 0.45 : 0);
    sky.moonGlow = Math.max(sky.moonGlow * Math.exp(-dt * 1.8), hv === 'moon' ? 0.45 : 0);
  }
  // Which of them (if any) sits under a point on the screen, in CSS pixels.
  function orbAt(x, y) {
    if (!cam.vp) return null;
    for (const [name, dir, up, ang] of [['sun', sky.sun, sky.sunUp && sky.sun[1] > -0.01, 0.03], ['moon', sky.moon, sky.moonUp > 0.3 && sky.moon[1] > -0.01, 0.017]]) {
      if (!up) continue;
      const far = (k) => cam.pos[k] + dir[k] * 1000;
      const w = cam.vp[3] * far(0) + cam.vp[7] * far(1) + cam.vp[11] * far(2) + cam.vp[15];
      if (w <= 0) continue;
      const [px, py] = project(far(0), far(1), far(2));
      const sx = (px + 1) / 2 * innerWidth, sy = (1 - py) / 2 * innerHeight;
      const r = Math.max(26, ang / cam.tan / 2 * innerHeight * 1.6);
      if (Math.hypot(x - sx, y - sy) < r) return { name, sx, sy, r };
    }
    return null;
  }
  const fmtTime = (h) => { h = ((h % 24) + 24) % 24; const H = Math.floor(h), M = Math.round((h - H) * 60) % 60; return `${(H + 11) % 12 + 1}:${String(M).padStart(2, '0')} ${H < 12 ? 'am' : 'pm'}`; };
  function phaseName(p) {
    const lit = 0.5 - 0.5 * Math.cos(p * 2 * Math.PI), wax = p < 0.5;
    if (lit < 0.03) return 'New moon'; if (lit > 0.97) return 'Full moon';
    if (Math.abs(lit - 0.5) < 0.06) return wax ? 'First quarter' : 'Last quarter';
    return (wax ? 'Waxing ' : 'Waning ') + (lit < 0.5 ? 'crescent' : 'gibbous');
  }
  const skyCap = document.createElement('div');
  skyCap.dataset.testid = 'sky-caption';
  skyCap.style.cssText = 'position:fixed;pointer-events:none;padding:6px 11px;border-radius:12px;font:500 12px/1.35 -apple-system,system-ui,sans-serif;color:#fff;background:rgba(30,34,48,.38);backdrop-filter:blur(14px) saturate(1.4);-webkit-backdrop-filter:blur(14px) saturate(1.4);border:1px solid rgba(255,255,255,.22);opacity:0;transition:opacity .35s;white-space:nowrap;transform:translate(-50%,0);z-index:5';
  document.body.appendChild(skyCap);
  let capUntil = 0;
  function showSkyCaption(o) {
    const illum = Math.round((0.5 - 0.5 * Math.cos(sky.phase * 2 * Math.PI)) * 100);
    skyCap.innerHTML = o.name === 'sun'
      ? `<b data-testid="sky-caption-title">Sun</b><br><span data-testid="sky-caption-detail">rose ${fmtTime(sky.rise)} · sets ${fmtTime(sky.set)}</span>`
      : `<b data-testid="sky-caption-title">${phaseName(sky.phase)}</b><br><span data-testid="sky-caption-detail">${illum}% lit · sets ${fmtTime(sky.rise - 0.75)}</span>`;
    skyCap.style.left = `${o.sx}px`; skyCap.style.top = `${o.sy + o.r + 6}px`; skyCap.style.opacity = '1';
    capUntil = clock + 3.5;
  }
  function skyPointer() {
    const o = ptr.inside ? orbAt(ptr.x, ptr.y) : null;
    sky.hover = o ? o.name : null;
    if (o) showSkyCaption(o);
    if (clock > capUntil) skyCap.style.opacity = '0';
  }
  let onOrb = null;
  function skyClick(x, y) {
    const o = orbAt(x, y); if (!o) return false;
    if (o.name === 'sun') sky.sunGlow = 1.4; else sky.moonGlow = 1.4;
    showSkyCaption(o);
    if (onOrb) onOrb(o.name);
    return true;
  }
  // How frozen the droplet is: clear at dawn, frosting over through the day, solid at night.
  function freezeTarget() {
    if (window.__freeze != null) return window.__freeze;   // set by a capture script
    if (q.has('freeze')) return clamp(+q.get('freeze'), 0, 1);
    if (todFixed) return { morning: 0.08, day: 0.42, evening: 0.75, night: 1 }[todFixed];
    const h = window.__hour != null ? window.__hour % 24 : nowHour(), ease = (x) => x * x * (3 - 2 * x);
    if (h >= 5 && h < 7) return 1 - ease((h - 5) / 2);   // thaws at dawn
    if (h >= 7 && h < 21) return ease((h - 7) / 14);
    return 1;
  }
  // Frost comes and goes in a slow cycle while it is dreamy: about 22 s creeping in, a pause, then melting.
  let frostT0 = 0;
  function frostNow() {
    const d = tod.cur.dream; if (d < 0.05) { frostT0 = clock; return 0; }
    const t = (clock - frostT0 + 6) % 62, ease = (x) => x * x * (3 - 2 * x);
    const f = t < 24 ? ease(t / 24) : t < 38 ? 1 : t < 56 ? 1 - ease((t - 38) / 18) : 0;
    return f * d;
  }
  let paused = false;
  window.setPaused = (p) => { paused = !!p; if (!paused) last = performance.now(); };
  // Saver (Low Power Mode or a hot Mac): half the frame rate.
  let saver = false;
  window.setSaver = (on) => { if (saver !== !!on) { saver = !!on; divisor = 0; } };

  // ---------------- camera
  const cam = { pos: [0, 0, 0], fwd: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], tan: 0, asp: 1, vp: null };
  let parX = 0, parY = 0, saverCam = null;
  function updateCamera(t, dt) {
    const px = ptr.inside ? ptr.x / innerWidth - 0.5 : 0, py = ptr.inside ? ptr.y / innerHeight - 0.5 : 0;
    parX += (px - parX) * (1 - Math.exp(-dt * 1.5)); parY += (py - parY) * (1 - Math.exp(-dt * 1.5));
    let yaw = -0.32 + 0.1 * Math.sin(t * 0.021) + parX * 0.05, T = CFG.camTarget, h = CFG.camHeight + parY * 0.4, rad = CFG.camRadius;
    if (SAVER) {   // a slow drift around the plaza that keeps the droplet in view
      yaw = -0.3 + 0.75 * Math.sin(t * 0.017) + 0.2 * Math.sin(t * 0.041 + 1);
      rad = 14 + 3.5 * Math.sin(t * 0.023 + 2);
      h = 4.6 + 1.6 * Math.sin(t * 0.031 + 0.5);
      if (!saverCam) saverCam = [b.x, b.z];
      saverCam[0] += (b.x - saverCam[0]) * (1 - Math.exp(-dt * 0.4)); saverCam[1] += (b.z - saverCam[1]) * (1 - Math.exp(-dt * 0.4));
      T = [CFG.camTarget[0] * 0.5 + saverCam[0] * 0.5, CFG.camTarget[1], CFG.camTarget[2] * 0.5 + saverCam[1] * 0.5];
    }
    cam.pos = [T[0] + Math.sin(yaw) * rad, h, T[2] + Math.cos(yaw) * rad];
    const at = [T[0], T[1], T[2]];
    cam.asp = innerWidth / innerHeight;
    const fov = CFG.fovY * Math.PI / 180;
    cam.tan = Math.tan(fov / 2);
    const view = M4.look(cam.pos, at, [0, 1, 0]);
    cam.vp = M4.mul(M4.persp(fov, cam.asp, 0.1, 3000), view);
    cam.fwd = norm([at[0] - cam.pos[0], at[1] - cam.pos[1], at[2] - cam.pos[2]]);
    cam.right = norm(cross(cam.fwd, [0, 1, 0]));
    cam.up = cross(cam.right, cam.fwd);
  }
  function pointerOnPlaza() {
    if (!ptr.inside) return null;
    const nx = ptr.x / innerWidth * 2 - 1, ny = 1 - ptr.y / innerHeight * 2;
    const d = [0, 1, 2].map((k) => cam.fwd[k] + cam.right[k] * nx * cam.tan * cam.asp + cam.up[k] * ny * cam.tan);
    if (d[1] > -1e-3) return null;
    const t = (CFG.plazaTop - cam.pos[1]) / d[1];
    return [cam.pos[0] + d[0] * t, cam.pos[2] + d[2] * t];
  }

  // ---------------- the droplet: physics and an animation library
  const P = CFG.plaza, SZ = CFG.blobSize, G = 18;
  const onPlaza = (x, z, m = 0) => Math.abs(x) < P - m && Math.abs(z) < P - m;
  const groundAt = (x, z, t) => onPlaza(x, z, 0.15) ? CFG.plazaTop : waveHeight(x, z, t) - 0.42 * SZ;
  const hosted = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.droplet);
  const b = { present: !hosted, nb: { left: false, right: false }, x: -2.6, z: 0.8, y: CFG.plazaTop, vx: 0, vy: 0, vz: 0, air: false, crouch: 0, yaw: 0.4, yawT: 0.4, spin: 0,
    sy: 1, svy: 0, syT: 1, leanX: 0, leanZ: 0, expr: 0, gazeU: 0, gazeV: 0, gazeTU: 0, gazeTV: 0, mouth: 0.3, mouthT: 0.3, moodAt: 3, blink: 1, blinkAt: 2, act: null, swim: false, exprCur: 0, exprPrev: 0, exprK: 1, lxS: 0, lzS: 0, freeze: -1 };
  const ripples = [{ x: 0, z: 0, t0: -99, a: 0 }, { x: 0, z: 0, t0: -99, a: 0 }];
  let ripIdx = 0;
  function splash(x, z, a) { ripples[ripIdx] = { x, z, t0: clock, a }; ripIdx = 1 - ripIdx; }
  function faceCamera() { return Math.atan2(cam.pos[0] - b.x, cam.pos[2] - b.z); }
  function hop(tx, tz, big = false) {   // start a hop toward (tx, tz); returns false if airborne
    if (b.air || b.crouch > 0) return false;
    if (!b.allowWater) { const m = P - 0.7; tx = clamp(tx, -m, m); tz = clamp(tz, -m, m); }   // stay on the plaza
    [tx, tz] = pushOutOfTree(tx, tz, 0.75);   // and out of the tree's fence
    let dx = tx - b.x, dz = tz - b.z; const d = Math.hypot(dx, dz);
    const lim = big ? 3.4 : CFG.maxHop;
    if (d > lim) { dx *= lim / d; dz *= lim / d; }
    b.crouch = 0.14; b.syT = 0.72;
    b.pending = { dx, dz, big };
    if (d > 0.05) b.yawT = Math.atan2(dx, dz);
    return true;
  }
  function launch() {
    const { dx, dz, big } = b.pending; b.pending = null;
    const T = big ? 0.85 : CFG.hopTime;
    const gy = groundAt(b.x + dx, b.z + dz, clock + T);
    b.vx = dx / T; b.vz = dz / T; b.vy = (gy - b.y) / T + G * T / 2;
    b.air = true; b.syT = 1;
    b.svy += 3.5;   // stretch on take-off
    if (b.swim) splash(b.x, b.z, 0.08);
  }
  function physics(dt) {
    if (b.crouch > 0) { b.crouch -= dt; if (b.crouch <= 0 && b.pending) launch(); }
    if (b.air) {
      b.vy -= G * dt;
      b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
      if (!outsideTree(b.x, b.z, 0.72)) {   // the fence stops it: slide around it, never through
        [b.x, b.z] = pushOutOfTree(b.x, b.z, 0.72);
        const nx = b.x - TREE.x, nz = b.z - TREE.z, nl = Math.hypot(nx, nz), vn = (b.vx * nx + b.vz * nz) / nl;
        if (vn < 0) { b.vx -= vn * nx / nl; b.vz -= vn * nz / nl; }
      }
      b.syT = 1 + clamp(b.vy * 0.025, -0.12, 0.2);
      const gy = groundAt(b.x, b.z, clock);
      if (b.y <= gy && b.vy < 0) {   // landing: the squash spring takes the impact
        const water = !onPlaza(b.x, b.z, 0.15);
        b.svy -= Math.min(9, -b.vy * 0.45);
        if (-b.vy > 9 && b.expr === 0) { b.expr = 1; b.mouthT = 1; setTimeout(() => { if (b.expr === 1 && b.act && b.act.name !== 'dance') { b.expr = 0; b.mouthT = 0.3; } }, 700); }
        if (water && !b.swim) splash(b.x, b.z, 0.22);
        b.swim = water; b.air = false; b.y = gy; b.vx = b.vz = b.vy = 0; b.syT = 1;
      }
    } else {
      const gy = groundAt(b.x, b.z, clock);
      b.y += (gy - b.y) * (1 - Math.exp(-dt * (b.swim ? 6 : 30)));   // buoyant bob when swimming
    }
    // Squash and stretch: a damped spring on vertical scale (volume kept: width = 1/sqrt(height)).
    const k = 160, c = 9;
    b.svy += (-k * (b.sy - b.syT) - c * b.svy) * dt;
    b.sy += b.svy * dt;
    let dy = b.yawT - b.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    b.yaw += dy * (1 - Math.exp(-dt * 7));
    // Gaze: toward the pointer when it is near, otherwise toward the camera, with small glances.
    const look = ptr.world && clock - ptr.movedAt < 4 ? ptr.world : (Math.random() < dt * 0.5 ? null : undefined);
    if (look) {
      let a = Math.atan2(look[0] - b.x, look[1] - b.z) - (b.yaw + b.spin); a = Math.atan2(Math.sin(a), Math.cos(a));
      b.gazeTU = clamp(a * 1.5, -1, 1); b.gazeTV = -0.3;
    } else if (look === null) { b.gazeTU = rnd(-0.8, 0.8); b.gazeTV = rnd(-0.4, 0.6); }
    b.gazeU += (b.gazeTU - b.gazeU) * (1 - Math.exp(-dt * 10)); b.gazeV += (b.gazeTV - b.gazeV) * (1 - Math.exp(-dt * 10));
    b.mouth += (b.mouthT - b.mouth) * (1 - Math.exp(-dt * 12));
    // Blinks
    if (clock > b.blinkAt) { b.blinkPhase = 0; b.blinkAt = clock + rnd(2, 5.5); }
    if (b.blinkPhase !== undefined) { b.blinkPhase += dt / 0.16; b.blink = Math.abs(Math.cos(Math.min(1, b.blinkPhase) * Math.PI)); if (b.blinkPhase >= 1) { b.blinkPhase = undefined; b.blink = 1; } }
  }
  // Each animation: start() then update(dt) -> true when finished.
  // ---------------- pet care: hunger, mood, food, poop
  const HOUR = 3600 * 1000;
  const pet = { hunger: 0.35, happy: 0.75, poops: [], foods: [], fx: [], nextPoop: 0, saveAt: 0 };
  const spot = (m = 1) => { for (;;) { const s = [rnd(-P + m, P - m), rnd(-P + m, P - m)]; if (outsideTree(s[0], s[1], 0.5) && Math.hypot(s[0] - NEST.x, s[1] - NEST.z) > NEST.r + 0.5) return s; } };
  function addFx(kind, x, y, z, n, spread, size, rise, dur) {
    for (let i = 0; i < n; i++) pet.fx.push({ kind, x: x + rnd(-spread, spread), y: y + rnd(-spread, spread) * 0.5, z: z + rnd(-spread, spread), size: size * rnd(0.7, 1.2), rise: rise * rnd(0.7, 1.3), dur: dur * rnd(0.8, 1.2), t0: clock + rnd(0, 0.25) });
  }
  function addPoop(x, z) {
    if (pet.poops.length >= 6) return;
    pet.poops.push({ x, z, t0: clock, clean: -1, s: rnd(0.85, 1.15), yaw: rnd(0, 6.28) });
  }
  function petTick(dt) {
    const h = dt / 3600;
    pet.hunger = clamp(pet.hunger + h / 8, 0, 1);                       // empty to starving in about 8 hours
    pet.happy = clamp(pet.happy - h * (1 / 14 + 0.06 * pet.poops.filter((p) => p.clean < 0).length + (pet.hunger > 0.8 ? 0.15 : 0)), 0, 1);
    if (pet.nextPoop && Date.now() > pet.nextPoop) { pet.nextPoop = 0; if (b.act && !b.air) startAct('poop'); }
    for (const f of pet.foods) {   // food falls and bounces onto the plaza
      if (f.landed) continue;
      f.vy -= G * dt; f.y += f.vy * dt; f.spin += dt * 4;
      const floor = CFG.plazaTop + 0.24 * 0.45;
      if (f.y < floor) { f.y = floor; f.vy = -f.vy * 0.35; if (Math.abs(f.vy) < 1) { f.landed = true; f.vy = 0; } }
    }
    pet.foods = pet.foods.filter((f) => f.eaten < 0 || clock - f.eaten < 1.2);
    pet.poops = pet.poops.filter((p) => p.clean < 0 || clock - p.clean < 0.5);
    pet.fx = pet.fx.filter((f) => clock - f.t0 < f.dur);
    if (clock > pet.saveAt) { pet.saveAt = clock + 15; savePet(); }
  }
  function savePet() {
    post({ pet: { hunger: pet.hunger, happy: pet.happy, poops: pet.poops.filter((p) => p.clean < 0).map((p) => [p.x, p.z]), nextPoop: pet.nextPoop, savedAt: Date.now() } });
  }
  window.petRestore = (s) => {
    if (!s) return;
    const hrs = clamp((Date.now() - (s.savedAt || Date.now())) / HOUR, 0, 48);
    pet.hunger = clamp((s.hunger ?? 0.35) + hrs / 8, 0, 1);
    pet.happy = clamp((s.happy ?? 0.75) - hrs / 14 - hrs * 0.06 * (s.poops || []).length, 0, 1);
    pet.poops = []; (s.poops || []).forEach(([x, z]) => addPoop(...pushOutOfTree(x, z, 0.5)));   // older saves may sit where the tree now stands
    pet.nextPoop = s.nextPoop || 0;
    if (pet.nextPoop && Date.now() > pet.nextPoop) { pet.nextPoop = 0; addPoop(...spot(1.2)); }   // it went while you were away
    savePet();
  };
  window.petFeed = () => {
    if (!b.present || pet.foods.filter((f) => f.eaten < 0).length >= 3) return;
    let x = 0, z = 0;
    for (let k = 0; k < 30; k++) {
      [x, z] = spot(0.9);
      if (Math.hypot(x - b.x, z - b.z) > 1.4 && pet.foods.every((f) => Math.hypot(x - f.x, z - f.z) > 1)) break;
    }
    pet.foods.push({ x, y: 7, z, vy: 0, spin: rnd(0, 6), landed: false, eaten: -1 });
    b.expr = 3; b.mouthT = 1; b.yawT = Math.atan2(x - b.x, z - b.z);
    setTimeout(() => startAct('eat'), 500);
  };
  window.petPet = () => { if (b.present) startAct('petted'); };
  // The saver's routine: every so often it is fed, petted, or poops and is cleaned up after.
  let autoAt = 8, cleanAt = 0;
  function saverTick() {
    pet.hunger = 0.3; pet.happy = 0.85;   // it never mopes in the saver
    if (cleanAt && clock > cleanAt) { cleanAt = 0; window.petClean(); }
    if (clock < autoAt || b.air || (b.act && ['eat', 'petted', 'poop', 'relieved', 'goto'].includes(b.act.name))) return;
    autoAt = clock + rnd(14, 26);
    const r = Math.random();
    if (r < 0.32) window.petFeed();
    else if (r < 0.58) window.petPet();
    else if (r < 0.75 && !pet.poops.length) { startAct('poop'); cleanAt = clock + rnd(6, 10); }
    else { b.gotoTarget = spot(1.2); startAct('goto'); }
  }
  window.petClean = () => {
    const dirty = pet.poops.filter((p) => p.clean < 0);
    if (!b.present || !dirty.length) return;
    for (const p of dirty) { p.clean = clock; addFx(1, p.x, CFG.plazaTop + 0.25, p.z, 6, 0.35, 0.16, 0.6, 0.9); }
    pet.happy = clamp(pet.happy + 0.08 * dirty.length, 0, 1);
    startAct('relieved'); savePet();
  };
  // ---- The on-screen pet panel (bottom left of the droplet's screen). The wallpaper gets no mouse
  // events, so the host forwards desktop clicks to petGoto, which checks the panel first.
  const panel = document.createElement('div');
  panel.dataset.testid = 'pet-panel';
  panel.innerHTML = `
    <style>
      [data-testid=pet-panel] { position: fixed; left: 22px; top: 50%; transform: translateY(-50%);
        display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: 26px;
        font: 600 12px/1.2 -apple-system, system-ui, sans-serif; color: #1f3d55;
        background: rgba(235, 246, 255, 0.38); backdrop-filter: blur(16px) saturate(1.4);
        -webkit-backdrop-filter: blur(16px) saturate(1.4);
        border: 1px solid rgba(255, 255, 255, 0.55);
        box-shadow: 0 8px 28px rgba(25, 65, 105, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.65);
        user-select: none; transition: opacity .6s, background .3s, padding .3s; }
      [data-testid=pet-panel].open { background: rgba(240, 249, 255, 0.62); padding: 12px 16px 12px 10px; }
      [data-testid=pet-panel].night { color: #d6e4e8; background: rgba(12, 22, 28, 0.5); border-color: rgba(150, 190, 200, 0.18);
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.08); }
      .night .pp-btn { background: rgba(40, 60, 70, 0.8); } .night .pp-act.hover .pp-btn { background: rgba(70, 95, 105, 0.95); }
      .night .pp-bar { background: rgba(214, 228, 232, 0.14); }
      [data-testid=pet-panel].hidden { opacity: 0; }
      .pp-row { display: flex; align-items: center; gap: 0; transition: gap .3s; }
      .open .pp-row { gap: 10px; }
      .pp-more { max-width: 0; opacity: 0; overflow: hidden; white-space: nowrap; transition: max-width .35s ease, opacity .25s; }
      .open .pp-more { max-width: 170px; opacity: 1; }
      .pp-stat .pp-ic { width: 34px; display: grid; place-items: center; }
      .pp-dot { width: 10px; height: 10px; border-radius: 50%; box-shadow: 0 0 0 3px rgba(255,255,255,.55); transition: background .8s; }
      .pp-stat .pp-more { display: grid; gap: 4px; }
      .pp-name { font-size: 11px; opacity: .8; } .pp-word { font-weight: 700; }
      .pp-bar { width: 120px; height: 6px; border-radius: 4px; background: rgba(31, 61, 85, 0.14); overflow: hidden; }
      .pp-fill { height: 100%; border-radius: 4px; transition: width .8s, background .8s; }
      .pp-sep { height: 1px; margin: 2px 4px; background: rgba(31, 61, 85, 0.12); }
      .pp-btn { position: relative; width: 34px; height: 34px; flex: none; border-radius: 50%; display: grid; place-items: center;
        background: rgba(255, 255, 255, 0.7); box-shadow: 0 2px 6px rgba(25, 65, 105, 0.16); transition: transform .12s, background .2s, opacity .2s; }
      .pp-btn svg { width: 19px; height: 19px; }
      .pp-act.hover .pp-btn { background: #fff; transform: scale(1.08); }
      .pp-act.press .pp-btn { transform: scale(0.86); }
      .pp-act.off { opacity: 0.45; }
      .pp-badge { position: absolute; top: -4px; right: -4px; min-width: 16px; height: 16px; border-radius: 8px; padding: 0 4px;
        background: #e2475c; color: #fff; font-size: 10px; display: grid; place-items: center; }
      .pp-badge:empty { display: none; }
    </style>
    <div class="pp-row pp-stat"><span class="pp-ic"><span class="pp-dot" data-testid="pet-panel-food-dot"></span></span>
      <span class="pp-more"><span><span class="pp-name">Food</span> · <span class="pp-word" data-testid="pet-panel-food-word"></span></span>
        <span class="pp-bar"><span class="pp-fill" style="display:block" data-testid="pet-panel-food"></span></span></span></div>
    <div class="pp-row pp-stat"><span class="pp-ic"><span class="pp-dot" data-testid="pet-panel-mood-dot"></span></span>
      <span class="pp-more"><span><span class="pp-name">Mood</span> · <span class="pp-word" data-testid="pet-panel-mood-word"></span></span>
        <span class="pp-bar"><span class="pp-fill" style="display:block" data-testid="pet-panel-mood"></span></span></span></div>
    <div class="pp-sep"></div>
    <div class="pp-row pp-act" data-action="feed" data-testid="pet-panel-feed">
      <span class="pp-btn"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="#fff" stroke="#c8202c" stroke-width="1.5"/>
        <path d="M12 12 L12 3 A9 9 0 0 1 18.4 5.6 Z M12 12 L21 12 A9 9 0 0 1 18.4 18.4 Z M12 12 L12 21 A9 9 0 0 1 5.6 18.4 Z M12 12 L3 12 A9 9 0 0 1 5.6 5.6 Z" fill="#d9232f"/></svg></span>
      <span class="pp-more">Feed</span></div>
    <div class="pp-row pp-act" data-action="pet" data-testid="pet-panel-pet">
      <span class="pp-btn"><svg viewBox="0 0 24 24"><path d="M12 20.5 C5 15.5 2.5 12 2.5 8.6 A4.6 4.6 0 0 1 12 6.4 A4.6 4.6 0 0 1 21.5 8.6 C21.5 12 19 15.5 12 20.5 Z" fill="#ff5277"/></svg></span>
      <span class="pp-more">Pet</span></div>
    <div class="pp-row pp-act" data-action="clean" data-testid="pet-panel-clean">
      <span class="pp-btn"><svg viewBox="0 0 24 24"><path d="M12 2 L13.6 9.4 L21 11 L13.6 12.6 L12 20 L10.4 12.6 L3 11 L10.4 9.4 Z" fill="#f2b632"/>
        <path d="M19 15 L19.7 17.3 L22 18 L19.7 18.7 L19 21 L18.3 18.7 L16 18 L18.3 17.3 Z" fill="#7cc4f0"/></svg>
        <span class="pp-badge" data-testid="pet-panel-clean-count"></span></span>
      <span class="pp-more" data-testid="pet-panel-clean-label">Clean up</span></div>`;
  if (!SAVER) document.body.appendChild(panel);
  const showPanel = () => { panel.style.display = b.present && !SAVER ? '' : 'none'; };
  showPanel();
  const pfFood = panel.querySelector('[data-testid=pet-panel-food]'), pfMood = panel.querySelector('[data-testid=pet-panel-mood]');
  const pfBadge = panel.querySelector('[data-testid=pet-panel-clean-count]'), pfClean = panel.querySelector('[data-action=clean]');
  const q1 = (t) => panel.querySelector(`[data-testid=${t}]`);
  const pfFoodDot = q1('pet-panel-food-dot'), pfMoodDot = q1('pet-panel-mood-dot'), pfFoodWord = q1('pet-panel-food-word'), pfMoodWord = q1('pet-panel-mood-word'), pfCleanLabel = q1('pet-panel-clean-label');
  let openUntil = 0;
  const barCol = (v) => v > 0.6 ? '#46b980' : v > 0.3 ? '#f0b43c' : '#e2475c';
  let panelAt = 0;
  function panelTick() {
    if (clock < panelAt) return; panelAt = clock + 0.08;
    panel.classList.toggle('hidden', !b.present);
    panel.classList.toggle('night', night > 0.5);
    const food = 1 - pet.hunger, mood = pet.happy, n = pet.poops.filter((p) => p.clean < 0).length;
    pfFood.style.width = (food * 100).toFixed(0) + '%'; pfFood.style.background = barCol(food);
    pfMood.style.width = (mood * 100).toFixed(0) + '%'; pfMood.style.background = barCol(mood);
    pfBadge.textContent = n ? String(n) : ''; pfClean.classList.toggle('off', !n);
    pfFoodDot.style.background = barCol(food); pfMoodDot.style.background = barCol(mood);
    pfFoodWord.textContent = pet.hunger < 0.3 ? 'Full' : pet.hunger < 0.6 ? 'Peckish' : pet.hunger < 0.8 ? 'Hungry' : 'Starving';
    pfMoodWord.textContent = mood > 0.7 ? 'Happy' : mood > 0.45 ? 'Content' : mood > 0.25 ? 'Grumpy' : 'Sad';
    pfCleanLabel.textContent = n ? `Clean up (${n})` : 'All clean';
    // Opens while the pointer is over it (or near), and closes a moment after it leaves.
    const r = panel.getBoundingClientRect();
    if (ptr.inside && ptr.x > r.left - 16 && ptr.x < r.right + 16 && ptr.y > r.top - 16 && ptr.y < r.bottom + 16) openUntil = clock + 0.8;
    panel.classList.toggle('open', clock < openUntil);
    const over = ptr.inside ? document.elementFromPoint(ptr.x, ptr.y)?.closest('[data-action]') : null;   // hover, from the polled pointer
    panel.querySelectorAll('[data-action]').forEach((el) => el.classList.toggle('hover', el === over));
  }
  function panelClick(x, y) {
    if (SAVER || !panel.isConnected) return false;
    const el = document.elementFromPoint(x, y);
    if (!el || !panel.contains(el)) return false;
    const btn = el.closest('[data-action]');
    if (btn) {
      btn.classList.add('press'); setTimeout(() => btn.classList.remove('press'), 140);
      ({ feed: window.petFeed, pet: window.petPet, clean: window.petClean })[btn.dataset.action]();
    }
    return true;   // a click anywhere on the panel never sends the droplet off
  }

  // A click on the desktop (x, y in this view's CSS pixels): on the droplet it is a pat; elsewhere it hops to that spot on the plaza.
  window.petGoto = (x, y) => {
    if (skyClick(x, y)) return;   // the sun or the moon
    if (!b.present || !cam.vp) return;
    if (panelClick(x, y)) return;
    const [hx, hy] = project(b.x, b.y + 0.7 * SZ * b.sy, b.z);
    const [ex] = project(b.x + cam.right[0] * 0.7 * SZ, b.y + 0.7 * SZ * b.sy, b.z + cam.right[2] * 0.7 * SZ);
    const sx = (hx + 1) / 2 * innerWidth, sy = (1 - hy) / 2 * innerHeight, r = Math.abs(ex - hx) / 2 * innerWidth;
    if (Math.hypot(x - sx, y - sy) < r * 1.1) return window.petPet();
    const nx = x / innerWidth * 2 - 1, ny = 1 - y / innerHeight * 2;
    const d = [0, 1, 2].map((k) => cam.fwd[k] + cam.right[k] * nx * cam.tan * cam.asp + cam.up[k] * ny * cam.tan);
    if (d[1] > -1e-3) return;   // clicked the sky
    const t = (CFG.plazaTop - cam.pos[1]) / d[1], m = P - 0.7;
    b.gotoTarget = pushOutOfTree(clamp(cam.pos[0] + d[0] * t, -m, m), clamp(cam.pos[2] + d[2] * t, -m, m), 0.75);
    addFx(1, b.gotoTarget[0], CFG.plazaTop + 0.1, b.gotoTarget[1], 3, 0.15, 0.12, 0.3, 0.6);
    startAct(b.act && b.act.name === 'nap' && b.act.phase === 1 ? 'wakeUp' : 'goto');
  };
  if (!hosted) addEventListener('click', (e) => window.petGoto(e.clientX, e.clientY));   // browser preview

  const LIB = {
    idle: { start(a) { a.dur = rnd(2, 5); b.expr = 0; b.mouthT = 0.3; b.yawT = faceCamera() + rnd(-0.5, 0.5); a.moodAt = rnd(0.6, 1.8); },
      update(a) {
        b.syT = 1 + 0.035 * Math.sin(a.t * 3.2); b.leanZ = 0.03 * Math.sin(a.t * 1.3);
        if (a.t > a.moodAt) {   // its mood drifts while it idles
          const r = Math.random();
          b.expr = r < 0.35 ? 0 : r < 0.55 ? 1 : r < 0.66 ? 5 : r < 0.76 ? 7 : r < 0.86 ? 6 : r < 0.93 ? 4 : 0;
          b.mouthT = b.expr === 1 ? rnd(0.5, 1) : rnd(0.1, 0.5);
          if (pet.hunger > 0.75 && Math.random() < 0.6) { b.expr = 8; b.mouthT = 0.1; }
          else if (pet.happy < 0.3 && Math.random() < 0.5) b.expr = 7;
          a.moodAt = a.t + rnd(1.2, 3);
        }
        return a.t > a.dur; } },
    skyGaze: { start(a) { const d = a.dir; b.yawT = Math.atan2(d[0], d[2]); b.expr = a.which === 'sun' ? 1 : 3; b.mouthT = a.which === 'sun' ? 1 : 0.8; b.gazeTV = 0.9; },
      update(a) { b.leanX = -0.16 * Math.min(1, a.t * 4); b.gazeTV = 0.9; if (a.t > 0.5 && a.t < 0.6 && !b.air && a.which === 'sun') hop(b.x, b.z);
        if (a.t > 2.4) { b.leanX = 0; b.expr = 0; b.yawT = faceCamera(); return true; } return false; } },
    wink: { start(a) { b.yawT = faceCamera(); b.expr = 0; b.leanZ = 0; },
      update(a) { if (a.t > 0.4 && a.t < 1.3) { b.expr = 4; b.leanZ = -0.12; b.mouthT = 0.7; } else { b.leanZ = 0; } if (a.t > 1.8) { b.expr = 0; return true; } return false; } },
    giggle: { start(a) { b.yawT = faceCamera(); b.expr = 1; b.mouthT = 1; },
      update(a) { b.leanZ = 0.11 * Math.sin(a.t * 30); b.syT = 1 + 0.05 * Math.abs(Math.sin(a.t * 15)); b.mouthT = 0.6 + 0.4 * Math.abs(Math.sin(a.t * 15)); if (a.t > 1.6) { b.leanZ = 0; b.expr = 0; return true; } return false; } },
    blep: { start(a) { b.yawT = faceCamera(); b.expr = 6; b.mouthT = 0.4; b.leanX = -0.08; },
      update(a) { if (a.t > 2.2) { b.leanX = 0; b.expr = 0; return true; } return false; } },
    wander: { start(a) { a.target = spot(1); b.expr = 0; },
      update(a) { if (b.air || b.crouch > 0) return false; if (Math.hypot(a.target[0] - b.x, a.target[1] - b.z) < 0.2) return true; a.wait = (a.wait || 0) - 1 / 60; if (a.wait <= 0) { hop(...a.target); a.wait = rnd(0.1, 0.35); } return a.t > 12; } },
    lookAround: { start(a) { a.dur = rnd(2.5, 4); a.base = b.yaw; b.expr = 0; },
      update(a) { b.yawT = a.base + 1.1 * Math.sin(a.t * 1.6); b.leanX = -0.08 * Math.abs(Math.sin(a.t * 1.6)); return a.t > a.dur; } },
    dance: { start(a) { a.dur = rnd(3, 5); b.expr = 1; b.mouthT = 1; b.yawT = faceCamera(); },
      update(a) { b.leanZ = 0.22 * Math.sin(a.t * 7); b.syT = 1 + 0.12 * Math.sin(a.t * 14); if (!b.air && Math.sin(a.t * 3.5) > 0.97) { hop(b.x, b.z); } if (a.t > a.dur) { b.leanZ = 0; return true; } return false; } },
    spin: { start(a) { b.expr = 1; a.phase = 0; b.yawT = faceCamera(); },
      update(a) { if (a.phase === 0 && !b.air && b.crouch <= 0) { hop(b.x + rnd(-0.3, 0.3), b.z + rnd(-0.3, 0.3), true); b.pending.dx *= 0.3; a.phase = 1; }
        if (b.air) b.spin += 13 * (1 / 60); if (a.phase === 1 && !b.air && b.crouch <= 0 && a.t > 0.5) { b.spin = 0; return true; } return a.t > 4; } },
    // Sleep: walk to the nest, settle facing you, and sleep 30 s to 2 min.
    nap: { start(a) { a.dur = rnd(30, 120); a.phase = 0; a.wait = 0; b.expr = 0; },
      update(a, dt) {
        if (a.phase === 0) {
          if (b.air || b.crouch > 0) return false;
          if (Math.hypot(NEST.x - b.x, NEST.z - b.z) < 0.2) { a.phase = 1; a.t0 = a.t; a.zAt = a.t + 2; b.expr = 2; b.mouthT = 0.2; return false; }
          a.wait -= dt; if (a.wait <= 0) { hop(NEST.x, NEST.z); a.wait = rnd(0.12, 0.35); }
          return a.t > 25;   // could not get there
        }
        b.yawT = faceCamera(); b.expr = 2;
        b.syT = 0.84 + 0.04 * Math.sin((a.t - a.t0) * 1.6); b.leanX = 0.05;
        if (a.t > a.zAt) { a.zAt = a.t + rnd(1.4, 2.2); addFx(4, b.x + cam.right[0] * 0.5, b.y + 1.15 * SZ, b.z + cam.right[2] * 0.5, 1, 0.05, 0.16, 0.9, 2.4); }
        if (a.t - a.t0 > a.dur) { b.leanX = 0; b.expr = 0; b.svy += 2.5; return true; }
        return false;
      } },
    // Woken by a click: a startled "!", a bounce, then off to the spot, happily.
    wakeUp: { start(a) { b.expr = 3; b.mouthT = 1; b.leanX = 0; b.yawT = faceCamera(); b.svy += 5; addFx(3, b.x, b.y + 1.3 * SZ, b.z, 1, 0, 0.34, 0.35, 1.2); },
      update(a) { if (a.t > 0.35 && !a.hopped && !b.air) { a.hopped = true; hop(b.x, b.z); } if (a.t > 0.6) b.expr = 1; if (a.t > 1.0 && !b.air) { startAct('goto'); } return false; } },
    swim: { start(a) { const ang = rnd(0, Math.PI * 2); a.out = [Math.cos(ang) * (P + 2.2), Math.sin(ang) * (P + 2.2)]; a.back = [Math.cos(ang) * (P - 1.4), Math.sin(ang) * (P - 1.4)]; a.phase = 0; b.expr = 1; },
      update(a) {
        if (b.air || b.crouch > 0) return false;
        if (a.phase === 0) { if (b.swim) { a.phase = 1; a.t0 = a.t; a.dur = rnd(6, 10); } else { a.wait = (a.wait || 0) - 1 / 60; if (a.wait <= 0) { hop(...a.out, Math.hypot(a.out[0] - b.x, a.out[1] - b.z) < 3.4 && !onPlaza(b.x, b.z, 2)); a.wait = rnd(0.1, 0.3); } } }
        else if (a.phase === 1) { b.leanZ = 0.15 * Math.sin(a.t * 4); b.x += Math.sin(a.t * 0.7) * 0.004; b.yawT = faceCamera() + 0.6 * Math.sin(a.t * 0.5); if (a.t - a.t0 > a.dur) { b.leanZ = 0; hop(...a.back, true); a.phase = 2; } }
        else if (!b.swim) return true;
        return a.t > 30;
      } },
    surprised: { start(a) { b.expr = 3; b.mouthT = 1; b.yawT = faceCamera(); hop(b.x, b.z); b.leanX = -0.25; },
      update(a) { if (a.t > 1.4) { b.leanX = 0; b.expr = 0; return true; } return false; } },
    curious: { start(a) { a.target = ptr.world; b.expr = 7; },
      update(a) { if (!a.target || b.air || b.crouch > 0) return false; const d = Math.hypot(a.target[0] - b.x, a.target[1] - b.z); if (d < 0.9) { b.expr = 1; b.yawT = faceCamera(); return true; } a.wait = (a.wait || 0) - 1 / 60; if (a.wait <= 0) { hop(...a.target); a.wait = rnd(0.05, 0.2); } return a.t > 10; } },
  };
  const toward = (a, tx, tz, near) => {   // hop toward a spot; true once within `near`
    if (b.air || b.crouch > 0) return false;
    if (Math.hypot(tx - b.x, tz - b.z) < near) return true;
    a.wait = (a.wait || 0) - 1 / 60; if (a.wait <= 0) { hop(tx, tz); a.wait = rnd(0.04, 0.15); }
    return false;
  };
  Object.assign(LIB, {
    goto: { start(a) { a.target = b.gotoTarget; b.expr = 0; b.mouthT = 0.5; },
      update(a) { if (!a.target) return true; if (toward(a, a.target[0], a.target[1], 0.35)) { b.expr = 1; b.mouthT = 1; b.yawT = faceCamera(); a.done = a.done || a.t; }
        return (a.done && a.t - a.done > 0.8) || a.t > 15; } },
    eat: { start(a) { a.food = null; a.chew = -1; b.expr = 3; },
      update(a) {
        if (a.food && a.food.eaten >= 0 && clock - a.food.eaten < 1.15) {   // stay on it, chewing, until it is all gone
          b.syT = 0.9 + 0.08 * Math.abs(Math.sin(a.t * 9)); b.mouthT = 0.4 + 0.6 * Math.abs(Math.sin(a.t * 9)); b.expr = 1;
          return false;
        }
        if (!a.food || a.food.eaten >= 0) {
          const left = pet.foods.filter((f) => f.eaten < 0);
          if (!left.length) { b.expr = 1; b.mouthT = 1; return a.chew >= 0 && a.t - a.chew > 1.6; }
          a.food = left.sort((p, q) => Math.hypot(p.x - b.x, p.z - b.z) - Math.hypot(q.x - b.x, q.z - b.z))[0];
        }
        const f = a.food;
        if (!f.landed) { b.yawT = Math.atan2(f.x - b.x, f.z - b.z); return false; }
        if (toward(a, f.x, f.z, 0.75)) {
          if (b.air || b.crouch > 0) return false;
          if (Math.hypot(f.x - b.x, f.z - b.z) > 0.12) { hop(f.x, f.z); return false; }   // the last little hop lands right on it
          // chomp
          b.yawT = Math.atan2(f.x - b.x, f.z - b.z); f.eaten = clock; a.chew = a.t;
          pet.hunger = clamp(pet.hunger - 0.4, 0, 1); pet.happy = clamp(pet.happy + 0.1, 0, 1);
          if (!pet.nextPoop) pet.nextPoop = Date.now() + rnd(12, 35) * 60 * 1000;   // what goes in...
          savePet();
        }
        if (a.chew >= 0 && a.t - a.chew < 1.1) { b.expr = 1; b.mouthT = 0.5 + 0.5 * Math.sin((a.t - a.chew) * 22); b.syT = 1 + 0.06 * Math.sin((a.t - a.chew) * 22); }
        return a.t > 25;
      } },
    petted: { start(a) { b.yawT = faceCamera(); b.expr = 1; b.mouthT = 1; a.next = 0; pet.happy = clamp(pet.happy + 0.2, 0, 1); savePet(); },
      update(a) {
        b.syT = 1 + 0.09 * Math.sin(a.t * 9); b.leanZ = 0.08 * Math.sin(a.t * 4.5);
        if (a.t > a.next && a.t < 1.8) { a.next = a.t + 0.22; addFx(0, b.x, b.y + SZ * 1.1, b.z, 1, 0.35, 0.17, 1.4, 1.5); }
        if (a.t > 2.4) { b.leanZ = 0; b.syT = 1; return true; } return false; } },
    poop: { start(a) { b.expr = 5; b.mouthT = 0.2; b.yawT = faceCamera(); a.done = false; },
      update(a) {
        b.syT = a.t < 0.9 ? 1 - 0.12 * Math.sin(a.t / 0.9 * Math.PI) : 1; b.leanX = a.t < 0.9 ? 0.06 * Math.sin(a.t * 30) : 0;
        if (!a.done && a.t > 0.9) { a.done = true; const bx = b.x - Math.sin(b.yaw) * 0.85, bz = b.z - Math.cos(b.yaw) * 0.85, m = P - 0.5;
          addPoop(clamp(bx, -m, m), clamp(bz, -m, m)); b.expr = 1; b.mouthT = 0.6; savePet();
          setTimeout(() => { if (b.act && b.act.name === 'poop') hop(b.x + Math.sin(b.yaw) * 1.2, b.z + Math.cos(b.yaw) * 1.2); }, 400); }
        return a.t > 2.2; } },
    relieved: { start(a) { b.expr = 1; b.mouthT = 1; b.yawT = faceCamera(); },
      update(a) { if (a.t > 0.3 && a.t < 0.4 && !b.air) hop(b.x, b.z, false); return a.t > 1.6; } },
    shiver: { start(a) { a.dur = rnd(3, 6); a.lookAt = 0; b.expr = Math.random() < 0.5 ? 3 : 8; b.mouthT = 0.2; },
      update(a) {
        b.leanZ = 0.08 * Math.sin(a.t * 47); b.syT = 0.9 + 0.015 * Math.sin(a.t * 31);
        if (a.t > a.lookAt) { a.lookAt = a.t + rnd(0.4, 1.1); b.yawT = faceCamera() + rnd(-1.4, 1.4); b.gazeTU = rnd(-1, 1); }
        if (a.t > a.dur) { b.leanZ = 0; b.syT = 1; b.expr = 0; return true; } return false; } },
    mope: { start(a) { a.dur = rnd(3, 6); b.expr = 8; b.mouthT = 0.1; b.yawT = faceCamera() + rnd(-0.6, 0.6); },
      update(a) { b.syT = 0.93 + 0.02 * Math.sin(a.t * 1.6); b.leanX = 0.06; if (a.t > a.dur) { b.leanX = 0; b.syT = 1; return true; } return false; } },
  });
  function startAct(name) { b.allowWater = name === 'swim' || name === 'travel'; b.act = { name, t: 0 }; LIB[name].start(b.act); }
  function chooseAct() {
    if (!b.present) return startAct('idle');
    if (pet.foods.some((f) => f.eaten < 0)) return startAct('eat');
    if (night > 0.5) { const r = Math.random(); return startAct(r < 0.4 ? 'shiver' : r < 0.6 ? 'lookAround' : r < 0.78 ? 'nap' : 'wander'); }
    if ((pet.hunger > 0.75 || pet.happy < 0.3) && Math.random() < 0.45) return startAct('mope');
    if ((b.nb.left || b.nb.right) && Math.random() < 0.09) return startAct('travel');
    if (b.swim) return startAct('swim');
    const r = Math.random();
    startAct(r < 0.32 ? 'wander' : r < 0.5 ? 'idle' : r < 0.6 ? 'lookAround' : r < 0.7 ? 'dance' : r < 0.77 ? 'spin' : r < 0.83 ? 'wink' : r < 0.89 ? 'giggle' : r < 0.94 ? 'blep' : 'nap');   // 'swim' only on request
  }
  startAct('idle');
  onOrb = (which) => { if (b.present && !b.air && b.act && !['eat', 'goto'].includes(b.act.name)) { b.act = { name: 'skyGaze', t: 0, which, dir: which === 'sun' ? sky.sun : sky.moon }; LIB.skyGaze.start(b.act); } };
  onStrike = () => { if (b.present && !b.air && b.act && !['eat', 'petted', 'goto', 'nap', 'wakeUp'].includes(b.act.name)) setTimeout(() => startAct('surprised'), 120); };
  // ---- Travelling between screens (the native host tells each page where the droplet is) ----
  function post(msg) { try { window.webkit.messageHandlers.droplet.postMessage(msg); } catch {} }
  function project(x, y, z) { const m = cam.vp; const w = m[3] * x + m[7] * y + m[11] * z + m[15]; return [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w, (m[1] * x + m[5] * y + m[9] * z + m[13]) / w]; }
  window.setNeighbors = (left, right) => { b.nb = { left: !!left, right: !!right }; };
  window.dropletHome = (here) => { b.present = !!here; showPanel(); if (here) { b.x = -2.6; b.z = 0.8; b.y = CFG.plazaTop; b.air = false; startAct('idle'); } divisor = 0; };
  window.dropletArrive = (fromSide) => {   // fly in from that side of this screen and land on the plaza
    const sgn = fromSide === 'left' ? -1 : 1;
    const land = [clamp(sgn * 2.5 + rnd(-1, 1), -P + 1, P - 1), rnd(-2, 2)];
    const T = 1.1;
    b.x = land[0] + cam.right[0] * sgn * 13; b.z = land[1] + cam.right[2] * sgn * 13; b.y = 5;
    b.vx = (land[0] - b.x) / T; b.vz = (land[1] - b.z) / T; b.vy = (CFG.plazaTop - b.y) / T + G * T / 2;
    b.air = true; b.swim = false; b.present = true; showPanel(); b.expr = 1; b.mouthT = 1; b.yawT = Math.atan2(b.vx, b.vz);
    b.act = { name: 'idle', t: 0 }; LIB.idle.start(b.act); divisor = 0;
  };
  LIB.travel = { start(a) { a.sgn = b.nb.left && b.nb.right ? (Math.random() < 0.5 ? -1 : 1) : b.nb.left ? -1 : 1; a.phase = 0; b.expr = 1; b.mouthT = 1; b.allowWater = true; },
    update(a) {
      if (a.phase === 0) {   // a little run-up, then a big leap out of the side of the screen
        if (b.air || b.crouch > 0) return false;
        b.yawT = Math.atan2(cam.right[0] * a.sgn, cam.right[2] * a.sgn);
        b.vx = cam.right[0] * a.sgn * 11; b.vz = cam.right[2] * a.sgn * 11; b.vy = 10;
        b.air = true; b.svy += 3.5; a.phase = 1;
      } else if (a.phase === 1) {
        const [nx, ny] = project(b.x, b.y + 0.5, b.z);
        if (Math.abs(nx) > 1.2 || ny < -1.3) { b.present = false; showPanel(); post({ leave: a.sgn < 0 ? 'left' : 'right' }); a.phase = 2; }
      }
      return a.phase === 2;
    } };
  function brain(dt) {
    ptr.world = pointerOnPlaza();
    if (!b.present) return;
    if (SAVER) saverTick();
    petTick(dt);
    panelTick();
    const a = b.act; a.t += dt;
    // The pointer: watched while it moves, visited when it rests on the plaza.
    if (ptr.world && onPlaza(ptr.world[0], ptr.world[1], 0.4) && !b.swim && (a.name === 'idle' || a.name === 'lookAround')) {
      if (clock - ptr.movedAt < 3) b.yawT = Math.atan2(ptr.world[0] - b.x, ptr.world[1] - b.z);
      else if (clock - ptr.movedAt > 2.5 && clock - ptr.movedAt < 3.2 && Math.hypot(ptr.world[0] - b.x, ptr.world[1] - b.z) > 1.6) return startAct('curious');
    }
    if (LIB[a.name].update(a, dt)) chooseAct();
  }
  window.droplet = { do: (n) => LIB[n] && startAct(n), list: Object.keys(LIB), pet, poop: () => startAct('poop') };   // for trying animations

  // ---------------- glass physics (as in the pool scene)
  const beads = [], runners = [], streaks = [], pending = [];
  let nextPour = rnd(1, 3);
  function glassStep(dt, t) {
    const Wc = innerWidth, Hc = innerHeight;
    if (beads.length < CFG.glassMaxBeads && Math.random() < CFG.glassBeadsPerMpx * Wc * Hc / 1e6 * dt)
      beads.push({ hue: Math.random(), x: rnd(0, Wc), y: rnd(0, Hc), r: 0, target: Math.random() < 0.8 ? rnd(1.5, 3.5) : rnd(4, 7), life: rnd(90, 240) });
    if (t >= nextPour) {
      const I = Math.random() ** 1.4;
      const n = Math.round(CFG.glassPourDrops[0] + I * (CFG.glassPourDrops[1] - CFG.glassPourDrops[0]));
      const span = rnd(0.6, 1.4) + I * 1.2;
      for (let k = 0; k < n; k++) pending.push({ at: t + rnd(0, span), x: rnd(0.02, 0.98) * Wc, r: CFG.glassRunR * rnd(1.0, 1.2 + 0.8 * I), vy: rnd(60, 140 + 140 * I) });
      if (CFG.glass && I > 0.6 && b.act && ['idle', 'wander', 'lookAround'].includes(b.act.name) && !b.swim) startAct('surprised');
      nextPour = t + rnd(CFG.glassPourEvery[0], CFG.glassPourEvery[1]);
    }
    for (let k = pending.length - 1; k >= 0; k--) { const p = pending[k]; if (t < p.at) continue;
      runners.push({ hue: Math.random(), x: p.x, y: -p.r * 2 - rnd(0, 30), r: p.r, vy: p.vy, wander: rnd(0, 6.28), trailAt: 0, stick: 0, streakAt: 0, streakLife: rnd(3, 6) }); pending.splice(k, 1); }
    for (let i = beads.length - 1; i >= 0; i--) { const bd = beads[i]; bd.life -= dt;
      bd.r += ((bd.life > 0 ? bd.target : 0) - bd.r) * (1 - Math.exp(-dt * (bd.life > 0 ? 2 : 0.3))); if (bd.life <= 0 && bd.r < 0.3) beads.splice(i, 1); }
    for (let i = streaks.length - 1; i >= 0; i--) { streaks[i].life -= dt; if (streaks[i].life <= 0) streaks.splice(i, 1); }
    for (let i = runners.length - 1; i >= 0; i--) {
      const d = runners[i];
      if (d.r > CFG.glassRunR * 0.85) {
        if (d.stick > 0) { d.stick -= dt; d.vy *= Math.exp(-dt * 12); }
        else if (Math.random() < dt * 0.35) d.stick = rnd(0.05, 0.25);
        else d.vy += (900 * (d.r - CFG.glassRunR * 0.85) / d.r - 2.2 * d.vy) * dt;
        d.vy = Math.min(d.vy, 320);
      } else d.vy *= Math.exp(-dt * 6);
      d.wander += dt * rnd(0.5, 1.5);
      d.x += Math.sin(d.wander) * d.vy * 0.05 * dt;
      const dy = d.vy * dt; d.y += dy; d.trailAt += dy; d.streakAt += dy;
      while (d.streakAt > 4) { d.streakAt -= 4; if (streaks.length < 5200) streaks.push({ x: d.x, y: d.y - d.r * 0.6 - d.streakAt, w: d.r * 0.42, life: d.streakLife, max: d.streakLife, hue: d.hue }); }
      if (d.trailAt > rnd(5, 10) && d.vy > 5) { d.trailAt = 0; const rb = rnd(1.4, 2.8);
        if (d.r > rb * 1.5 && beads.length < CFG.glassMaxBeads) { beads.push({ hue: d.hue + rnd(-0.05, 0.05), x: d.x + rnd(-1, 1), y: d.y - d.r * 0.9, r: rb, target: rb, life: rnd(30, 80) }); d.r = Math.sqrt(d.r * d.r - rb * rb * 0.5); } }
      for (let j = beads.length - 1; j >= 0; j--) { const bd = beads[j], ex = bd.x - d.x, ey = bd.y - d.y;
        if (ex * ex + ey * ey < (d.r + bd.r * 0.7) ** 2 && ey > -d.r * 0.5) { d.r = Math.sqrt(d.r * d.r + bd.r * bd.r); beads.splice(j, 1); } }
      if (d.y - d.r > Hc || (d.vy < 1 && d.r < CFG.glassRunR * 0.6)) { if (d.y - d.r <= Hc) beads.push({ hue: d.hue, x: d.x, y: d.y, r: d.r, target: d.r, life: rnd(30, 60) }); runners.splice(i, 1); }
    }
    let n = 0;
    const put = (x, y, rx, ry, hue = 0, strength = 1, shade = 1, streak = 0) => { if (n < MAX_GLASS) { const o = n * 8;
      glassData.set([x * dpr, y * dpr, rx * dpr, ry * dpr, strength, hue, shade, streak], o); n++; } };
    for (const st of streaks) { const k = st.life / st.max; put(st.x, st.y, st.w * (0.5 + 0.5 * k), 4.5, st.hue, 0.3 * k, 0.3 * k, 1); }
    for (const bd of beads) if (bd.r > 0.4) put(bd.x, bd.y, bd.r, bd.r, bd.hue);
    for (const d of runners) put(d.x, d.y, d.r * (1 - Math.min(d.vy, 320) / 1400), d.r * (1 + Math.min(d.vy, 320) / 450), d.hue);
    if (n) device.queue.writeBuffer(glassBuf, 0, glassData, 0, n * 8);
    return n;
  }

  // ---------------- frame
  const su = new Float32Array(136);
  let last = performance.now(), clock = 0;
  let fCount = 0, fSum = 0, fSum2 = 0, fMax = 0, reportAt = performance.now() + 10000;
  // Measure the screen's refresh, then draw every Nth refresh so the drawn rate divides it evenly.
  let tick = 0, divisor = 1, probeN = 0, probeT0 = 0, screenHz = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    if (paused) { last = now; return; }
    if (probeN === 0) probeT0 = now;
    if (probeN <= 60) { probeN++; if (probeN === 61) { screenHz = 60000 / (now - probeT0); divisor = 0; } }
    if (divisor === 0 && screenHz) {   // recomputed whenever the droplet arrives or leaves
      divisor = Math.max(1, Math.round(screenHz / ((b.present ? CFG.targetFps : CFG.idleFps) / (saver ? 2 : 1))));
      log(`refresh ~${screenHz.toFixed(0)}Hz, drawing every ${divisor} -> ${(screenHz / divisor).toFixed(0)}fps (droplet ${b.present ? 'here' : 'away'})`);
    }
    if (divisor === 0) divisor = 1;
    if ((tick++ % divisor) !== 0) return;
    const raw = now - last; last = now;
    if (raw > 0 && raw < 200) { fCount++; fSum += raw; fSum2 += raw * raw; fMax = Math.max(fMax, raw); }
    if (now > reportAt) { const m = fSum / Math.max(1, fCount), sd = Math.sqrt(Math.max(0, fSum2 / Math.max(1, fCount) - m * m));
      log(`fps ${(1000 / m).toFixed(1)} frame ms mean ${m.toFixed(2)} sd ${sd.toFixed(2)} max ${fMax.toFixed(1)} act ${b.act.name}`);
      fCount = fSum = fSum2 = fMax = 0; reportAt = now + 10000; }
    step(Math.min(raw, 100) / 1000);
  }
  // One frame of simulation and drawing. Called by the loop, or by captureFrame() for videos.
  function step(dt) {
    clock += dt;
    todTick(dt); skyPointer();

    updateCamera(clock, dt);
    brain(dt);
    physics(dt);

    // Droplet transform: base at (x, y, z); yaw, lean, squash-stretch, size.
    // Freeze slowly toward the hour's level; frozen, it wobbles less.
    const fzT = freezeTarget(); b.freeze = b.freeze < 0 ? fzT : b.freeze + (fzT - b.freeze) * (1 - Math.exp(-dt * (window.__freeze != null ? 8 : 0.4)));
    const syR = 1 + (b.sy - 1) * (1 - 0.45 * b.freeze);
    // Leans ease toward what the action asks for, so a pose never snaps in one frame.
    b.lxS += (b.leanX - b.lxS) * (1 - Math.exp(-dt * 20)); b.lzS += (b.leanZ - b.lzS) * (1 - Math.exp(-dt * 20));
    // Expressions crossfade over about a sixth of a second.
    if (b.expr !== b.exprCur) { if (b.exprK > 0.5) b.exprPrev = b.exprCur; b.exprCur = b.expr; b.exprK = 0; }
    b.exprK = Math.min(1, b.exprK + dt / 0.16);
    const sx = 1 / Math.sqrt(Math.max(syR, 0.3));
    const R = M4.mul(M4.RY(b.yaw + b.spin), M4.mul(M4.RZ(b.lzS), M4.RX(b.lxS)));
    const model = M4.mul(M4.T(b.x, b.y, b.z), M4.mul(R, M4.S(SZ * sx, SZ * syR, SZ * sx)));
    const nrm = M4.mul(R, M4.S(1 / sx, 1 / syR, 1 / sx));
    su.set(cam.vp, 0); su.set(model, 16); su.set(nrm, 32);
    su.set([...cam.pos, clock], 48);
    su.set([...tod.sun, b.present ? CFG.plaza : -1e4], 52);   // no plaza (and no foam around it) on screens without the droplet
    su.set([...cam.right, cam.tan], 56);
    su.set([...cam.up, cam.asp], 60);
    su.set([...cam.fwd, CFG.plazaTop], 64);
    su.set([b.x, b.y, b.z, Math.max(0, b.y - groundAt(b.x, b.z, clock))], 68);
    su.set([b.blink, b.exprCur, MODEL.face.eyeV * MODEL.height, MODEL.face.mouthV * MODEL.height], 72);
    su.set([MODEL.face.eyeU, MODEL.tipCurl, MODEL.height, MODEL.radius], 76);
    su.set([...MODEL.color, b.exprPrev], 80); su.set([...MODEL.deep, b.exprK], 84);
    su.set([ripples[0].x, ripples[0].z, clock - ripples[0].t0, ripples[0].a], 88);
    su.set([ripples[1].x, ripples[1].z, clock - ripples[1].t0, ripples[1].a], 92);
    su.set([b.gazeU, b.gazeV, b.mouth, b.freeze], 96);
    { const T = tod.cur;
      su.set([...T.zen, T.cloud], 100); su.set([...T.hor, T.fog], 104); su.set([...T.sunCol, T.light], 108);
      su.set([...T.deep, T.scary], 112); su.set([...T.scatter, tod.flash], 116); su.set([tod.boltAz, tod.boltSeed, tod.bolt, T.dream], 120);
      su.set([...sky.sun, sky.sunUp], 124); su.set([...sky.moon, sky.phase], 128); su.set([sky.moonUp, sky.sunGlow, sky.moonGlow, 0], 132); }
    device.queue.writeBuffer(sceneU, 0, su);

    const enc = device.createCommandEncoder();
    const sp = enc.beginRenderPass({
      colorAttachments: [{ view: msaaTex.createView(), resolveTarget: sceneTex.createView(), loadOp: 'clear', storeOp: 'discard', clearValue: [0.8, 0.9, 1, 1] }],
      depthStencilAttachment: { view: depthTex.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard' } });
    sp.setBindGroup(0, sceneBg);
    sp.setPipeline(skyPipe); sp.draw(3);
    if (b.present) { sp.setPipeline(plazaPipe); sp.setVertexBuffer(0, plazaV); sp.setIndexBuffer(plazaI, 'uint32'); sp.drawIndexed(plaza.i.length); }
    if (b.present) { sp.setPipeline(blobPipe); sp.setVertexBuffer(0, blobV); sp.setIndexBuffer(blobI, 'uint32'); sp.drawIndexed(blobM.i.length); }
    // Icebergs ride the swell at their centres.
    CFG.icebergs.forEach(([x, z, size, yaw], k) => iceInst.set([x, z, size, yaw, waveHeight(x, z, clock) * 0.6 - size * 0.08, 0, 0, 0], k * 8));
    device.queue.writeBuffer(iceInstBuf, 0, iceInst);
    sp.setPipeline(propPipe); sp.setVertexBuffer(0, propV); sp.draw(propM.length / 11);
    sp.setPipeline(icePipe); sp.setVertexBuffer(0, iceV); sp.setVertexBuffer(1, iceInstBuf); sp.draw(iceM.length / 6, CFG.icebergs.length);
    sp.setPipeline(oceanPipe); sp.setIndexBuffer(oceanI, 'uint32'); sp.drawIndexed(oi.length);
    if (b.present) {   // the pet's things
      sp.setPipeline(petPipe); sp.setVertexBuffer(0, treeV); sp.setVertexBuffer(1, treeIB); sp.draw(treeM.length / 11, 1);
      sp.setVertexBuffer(0, nestV); sp.setVertexBuffer(1, nestIB); sp.draw(nestM.length / 11, 1);
      let n = 0;
      for (const p of pet.poops) { if (n >= MAXP) break; const k = p.clean >= 0 ? Math.max(0, 1 - (clock - p.clean) / 0.45) : Math.min(1, (clock - p.t0) / 0.35);
        poopInst.set([p.x, CFG.plazaTop, p.z, 0.34 * k * p.s, p.yaw, 1 + 0.06 * Math.sin(clock * 2 + p.yaw * 5), 0, 0], n++ * 8); }
      if (n) { device.queue.writeBuffer(poopIB, 0, poopInst, 0, n * 8); sp.setPipeline(petPipe); sp.setVertexBuffer(0, poopV); sp.setVertexBuffer(1, poopIB); sp.draw(poopM.length / 11, n); }
      let m = 0;
      for (const f of pet.foods) { if (m >= MAXF) break; const k = f.eaten >= 0 ? Math.max(0, 1 - (clock - f.eaten) / 1.1) : 1;
        foodInst.set([f.x, f.y, f.z, 0.24 * k, f.spin, 1, 0, 0], m++ * 8); }
      if (m) { device.queue.writeBuffer(foodIB, 0, foodInst, 0, m * 8); sp.setPipeline(petPipe); sp.setVertexBuffer(0, foodV); sp.setVertexBuffer(1, foodIB); sp.draw(foodM.length / 11, m); }
    }
    sp.setPipeline(snowPipe); sp.draw(6, CFG.snowFlakes);
    {
      let n = 0;
      if (b.present) for (const f of pet.fx) { if (n >= MAXFX) break; const life = (clock - f.t0) / f.dur;
        fxInst.set([f.x, f.y + f.rise * life, f.z, f.size * (life < 0.15 ? life / 0.15 : 1), f.kind, Math.min(1, (1 - life) * 2.5), 0, 0], n++ * 8); }
      n = ambientFx(n);
      if (n) { device.queue.writeBuffer(fxIB, 0, fxInst, 0, n * 8); sp.setPipeline(fxPipe); sp.setVertexBuffer(0, fxIB); sp.draw(6, n); }
    }
    sp.end();

    const nGlass = CFG.glass ? glassStep(dt, clock) : 0;
    if (CFG.glass || !lensCleared) { lensCleared = true;
    device.queue.writeBuffer(lensU, 0, new Float32Array([canvas.width, canvas.height, CFG.glassLens, 0]));
    const lp = enc.beginRenderPass({ colorAttachments: [
      { view: lensTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
      { view: tintTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [1, 1, 1, 0] }] });
    if (nGlass) { lp.setPipeline(lensPipe); lp.setBindGroup(0, lensBg); lp.setVertexBuffer(0, glassBuf); lp.draw(6, nGlass); }
    lp.end(); }

    const G2 = tod.cur;
    device.queue.writeBuffer(compU, 0, new Float32Array([canvas.width, canvas.height, tod.flash, CFG.glassAberration, CFG.lensAberration, G2.grain, G2.glow, clock,
      ...G2.tint, G2.exposure, G2.sat, G2.contrast, G2.vignette, frostNow(), ...G2.lift, 0]));
    const cp = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
    cp.setPipeline(compPipe); cp.setBindGroup(0, compBg); cp.draw(3); cp.end();
    device.queue.submit([enc.finish()]);
    if (DEBUG) hudEl.textContent = `act ${b.act.name}  swim ${b.swim}  t ${clock.toFixed(1)}`;
  }
  // Video capture (?capture): the loop stops, and each captureFrame(dt) draws one frame and returns
  // it as a JPEG blob, so a clip renders at an even frame rate however slow the browser is.
  const CAPTURE = q.has('capture');
  window.captureFrame = (dt) => new Promise((res) => { step(dt); canvas.toBlob(res, 'image/jpeg', 0.9); });
  window.droplet && 0;
  if (!CAPTURE) requestAnimationFrame(frame);
  log('ocean started, model ' + (MODEL ? 'ok' : 'missing'));
  if (hosted) post({ ready: true });
}
main().catch((e) => log('ERROR ' + (e && e.stack || e)));
})();
