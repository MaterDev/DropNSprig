// Ocean scene: a 3D wallpaper. A checker plaza floats in a Gerstner-wave ocean under a sunny sky;
// a jelly droplet lives on it, hopping, dancing, napping and swimming. Rain runs down the glass in
// front, and night mode inverts the frame. Rendered live with WebGPU at the screen's own rate.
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
  plazaTop: 0.55,        // plaza surface height above still water
  tile: 0.55,            // checker size, metres
  sun: norm([-0.22, 0.30, -1.0]),
  g: 9.81,
  waves: 48,             // Gerstner waves: 0..31 displace the mesh, 32..47 add per-pixel detail
  windDir: -1.35,        // radians; waves travel toward the camera-left
  steep: 0.021,          // slope k*A of each wave (sum ~1 keeps crests sharp but unbroken)
  // camera
  camTarget: [2.6, 1.4, -2.5], camRadius: 15.5, camHeight: 4.6, fovY: 44,
  // droplet
  blobSize: 1.55, hopTime: 0.46, maxHop: 1.7,
  // glass
  glassBeadsPerMpx: 1.5, glassMaxBeads: 1100, glassPourEvery: [5, 8], glassPourDrops: [3, 40],
  glassRunR: 8, glassLens: 2.8, glassAberration: 0.07,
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
    const L = 70 * Math.pow(0.6 / 70, t) * (0.85 + 0.3 * r());   // wavelength, 70 m down to 0.6 m
    const k = 2 * Math.PI / L, w = Math.sqrt(CFG.g * k);           // deep-water dispersion
    const a = CFG.windDir + (r() - 0.5) * 2 * (0.3 + 0.9 * t);   // short waves spread wider
    const A = CFG.steep / k * (i < 4 ? 1.3 : 1);                   // equal slope per wave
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
};
struct Waves { a : array<vec4f, ${CFG.waves}>, b : array<vec4f, ${CFG.waves}> };
@group(0) @binding(0) var<uniform> S : Scene;
@group(0) @binding(1) var<uniform> WV : Waves;

fn hash2(p : vec2f) -> f32 { let q = fract(p * vec2f(0.1031, 0.1030)); let r = q + dot(q, q.yx + 33.33); return fract((r.x + r.y) * r.x); }
fn vnoise(p : vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2f(1, 0)), u.x), mix(hash2(i + vec2f(0, 1)), hash2(i + vec2f(1, 1)), u.x), u.y);
}
fn fbm(p0 : vec2f) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0;
  for (var i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec2f(17.1, 9.2); a *= 0.5; }
  return s;
}

const HORIZON = vec3f(0.86, 0.92, 0.97);
fn sky(d0 : vec3f) -> vec3f {
  let d = normalize(d0);
  let y = max(d.y, 0.0);
  var c = mix(HORIZON, vec3f(0.36, 0.61, 0.9), pow(y, 0.5));
  let sd = max(dot(d, S.sun.xyz), 0.0);
  c += vec3f(1.0, 0.94, 0.82) * (pow(sd, 8.0) * 0.16 + pow(sd, 90.0) * 0.35);
  c += vec3f(1.6, 1.5, 1.3) * smoothstep(0.99955, 0.9998, sd);
  if (d.y > 0.004) {
    let p = d.xz / (d.y + 0.08) * 0.55 + vec2f(S.cam.w * 0.006, S.cam.w * 0.002);
    let cl = smoothstep(0.5, 0.82, fbm(p * 1.1));
    let lit = 0.9 + 0.1 * sd;
    c = mix(c, vec3f(lit, lit, min(1.0, lit + 0.02)), cl * 0.8 * smoothstep(0.0, 0.12, d.y));
  }
  return c;
}
fn fogged(col : vec3f, wp : vec3f) -> vec3f {
  let dist = length(wp - S.cam.xyz);
  return mix(col, HORIZON, 1.0 - exp(-dist * 0.0042));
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

const OCEAN_N = 300;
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
  let t = S.cam.w;
  let dist = length(xz - S.cam.xz);
  var p = vec3f(xz.x, 0.0, xz.y);
  var nx = 0.0; var ny = 1.0; var nz = 0.0; var jxx = 0.0; var jzz = 0.0; var jxz = 0.0;
  for (var i = 0; i < 32; i++) {
    let a = WV.a[i]; let b = WV.b[i];
    let k = a.z; let A = b.x; let Q = b.y;
    let att = clamp(1.6 - dist * k * 0.0035, 0.0, 1.0);   // fade waves too fine for their distance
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
  for (var k = 32; k < ${CFG.waves}; k++) {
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
  let refl = sky(R);
  // Water body: deep blue-green, lit through thin crests (subsurface scattering) toward the sun.
  let deep = vec3f(0.1, 0.36, 0.52);
  let scatterCol = vec3f(0.25, 0.72, 0.78);
  let crest = clamp(i.h * 0.9 + 0.35, 0.0, 1.0);
  let back = pow(clamp(dot(V, -vec3f(L.x, -0.2, L.z)), 0.0, 1.0), 3.0);
  var water = deep * (0.55 + 0.45 * max(dot(n, L), 0.0)) + scatterCol * crest * (0.18 + 0.7 * back);
  var col = mix(water, refl, F);
  // Sun glitter.
  let Hh = normalize(L + V);
  col += vec3f(1.0, 0.95, 0.85) * (pow(max(dot(n, Hh), 0.0), 900.0) * 2.5 + pow(max(dot(n, Hh), 0.0), 60.0) * 0.06);
  // Foam where the waves fold (the Gerstner Jacobian shrinks) and along the plaza's edges.
  let fn0 = fbm(i.wp.xz * 1.3 + vec2f(t * 0.15, -t * 0.1));
  var foam = clamp((0.78 - i.jac) * 3.0, 0.0, 1.0) * smoothstep(0.35, 0.7, fn0);
  let e = max(abs(i.wp.x), abs(i.wp.z)) - S.sun.w;
  foam = max(foam, exp(-max(e, 0.0) * 2.6) * smoothstep(0.3, 0.75, fbm(i.wp.xz * 2.5 + t * 0.4)) * 0.9);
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
  // Droplet's soft shadow: wider and lighter the higher it is.
  let bd = i.wp.xz - S.blob.xz;
  let sr = 0.32 * S.faceB.w * 1.6 + S.blob.w * 0.25;
  let shadow = 0.32 * exp(-dot(bd, bd) / (sr * sr)) / (1.0 + S.blob.w * 1.2);
  // Sides: pale stone, darker and wet near the waterline.
  let side = mix(vec3f(0.72, 0.76, 0.8), vec3f(0.5, 0.58, 0.64), smoothstep(0.2, -0.4, i.wp.y));
  var col = select(side * (0.75 + 0.25 * max(dot(n, L), 0.0) + 0.15), base * lit * (1.0 - shadow), top);
  return vec4f(fogged(col, i.wp), 1.0);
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
fn face(lp : vec3f) -> vec4f {
  let u = atan2(lp.x, lp.z);
  let v = lp.y;
  let blink = S.face.x; let expr = S.face.y; let ev = S.face.z; let mv = S.face.w; let eu = S.faceB.x;
  var col = vec3f(0.0); var a = 0.0;
  for (var side = -1.0; side < 1.5; side += 2.0) {
    let e = vec2f((u - side * eu) / 0.15, (v - ev) / 0.095);
    if (expr < 0.5 || expr > 2.5) {          // open eyes (bigger when surprised)
      let sc = select(1.0, 1.25, expr > 2.5);
      let d = length(vec2f(e.x / sc, e.y / (sc * max(blink, 0.07))));
      if (d < 1.0) {
        col = INK; a = 1.0;
        if (blink > 0.6) {
          if (length((e - vec2f(-0.3 * side, 0.38) * sc) / (vec2f(0.38, 0.3) * sc)) < 1.0) { col = vec3f(1.0); }
          if (length((e - vec2f(0.32 * side, -0.42) * sc) / (vec2f(0.16, 0.13) * sc)) < 1.0) { col = vec3f(1.0); }
        }
      }
    } else if (expr < 1.5) {                 // happy: ^ ^
      let d = length(e * vec2f(1.0, 1.25));
      if (abs(d - 0.72) < 0.2 && e.y > -0.15) { col = INK; a = 1.0; }
    } else {                                 // asleep: closed arcs
      let yy = e.y - 0.3 * (1.0 - e.x * e.x) + 0.3;
      if (abs(yy) < 0.15 && abs(e.x) < 1.0) { col = INK; a = 1.0; }
    }
    let ck = length(vec2f((u - side * (eu + 0.33)) / 0.16, (v - (ev - 0.1)) / 0.045));
    if (ck < 1.0 && a < 0.5) { col = vec3f(1.0, 0.52, 0.66); a = 0.5 * (1.0 - ck * ck); }
  }
  if (expr > 2.5) {
    if (length(vec2f(u / 0.075, (v - mv + 0.02) / 0.055)) < 1.0) { col = MOUTH; a = 1.0; }
  } else if (expr > 1.5) {
    if (length(vec2f(u / 0.05, (v - mv) / 0.018)) < 1.0) { col = MOUTH; a = 1.0; }
  } else {
    let mu = u / 0.17;
    if (abs(mu) < 1.0) {
      let topv = mv + 0.008; let bot = mv - 0.08 * (1.0 - mu * mu);
      if (v < topv && v > bot) { col = MOUTH; a = 1.0; if (v < bot + 0.032 * (1.0 - mu * mu)) { col = vec3f(1.0, 0.55, 0.66); } }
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
  col = mix(col, sky(reflect(-V, n)), F * 0.7);
  let Hh = normalize(L + V);
  col += vec3f(1.0) * (pow(max(dot(n, Hh), 0.0), 220.0) * 1.2 + pow(max(dot(n, Hh), 0.0), 24.0) * 0.08);
  // A soft studio highlight up-left, as in the 2D drawing.
  let hl = normalize(vec3f(-0.6, 0.7, 0.5));
  col += vec3f(1.0) * pow(max(dot(reflect(-V, n), hl), 0.0), 40.0) * 0.45;
  let f = face(i.lp);
  col = mix(col, f.rgb, f.a);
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
  let shade = (glint * 0.7 - rim * 0.35 + d.y * 0.08 * f32(!streak)) * i.prm.z;
  o.lens = vec4f(off, 1.0, shade);
  o.tint = vec4f(mix(vec3f(1.0), hue(i.prm.y), 0.25), select(0.4, 0.1, streak));
  return o;
}
`;

const WGSL_COMPOSITE = /* wgsl */`
struct CU { viewport : vec2f, night : f32, glassAb : f32, lensAb : f32, _a : f32, _b : f32, _c : f32 };
@group(0) @binding(0) var<uniform> U : CU;
@group(0) @binding(1) var sceneTex : texture_2d<f32>;
@group(0) @binding(2) var lensTex : texture_2d<f32>;
@group(0) @binding(3) var tintTex : texture_2d<f32>;
@group(0) @binding(4) var samp : sampler;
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
  col *= 1.0 - 0.18 * dot(c, c);   // gentle vignette
  col = clamp(col, vec3f(0.0), vec3f(1.0));
  col = mix(col, vec3f(1.0) - col, U.night);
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
  const sceneU = device.createBuffer({ size: 384, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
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
  const skyPipe = mk(WGSL_SKY, false, { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' });
  const oceanPipe = mk(WGSL_OCEAN, false);
  const plazaPipe = mk(WGSL_PLAZA, true, ds, 'back');
  const blobPipe = mk(WGSL_BLOB, true, ds, 'back');

  const upload = (arr, usage) => { const b = device.createBuffer({ size: arr.byteLength, usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, arr); return b; };
  const plaza = plazaMesh(CFG.plaza, CFG.plazaTop, -4);
  const plazaV = upload(plaza.v, GPUBufferUsage.VERTEX), plazaI = upload(plaza.i, GPUBufferUsage.INDEX);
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
  const compU = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  let dpr = 1, msaaTex, depthTex, sceneTex, lensTex, tintTex, compBg;
  function build() {
    dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(innerWidth * dpr)), chh = Math.max(1, Math.round(innerHeight * dpr));
    if (canvas.width === cw && canvas.height === chh && sceneTex) return;
    canvas.width = cw; canvas.height = chh;
    for (const t of [msaaTex, depthTex, sceneTex, lensTex, tintTex]) t?.destroy();
    msaaTex = device.createTexture({ size: [cw, chh], format: SC_FMT, sampleCount: MSAA, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    depthTex = device.createTexture({ size: [cw, chh], format: 'depth24plus', sampleCount: MSAA, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    sceneTex = device.createTexture({ size: [cw, chh], format: SC_FMT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const hw = Math.ceil(cw / 2), hh = Math.ceil(chh / 2);
    lensTex = device.createTexture({ size: [hw, hh], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    tintTex = device.createTexture({ size: [hw, hh], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    compBg = device.createBindGroup({ layout: compPipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: compU } }, { binding: 1, resource: sceneTex.createView() },
      { binding: 2, resource: lensTex.createView() }, { binding: 3, resource: tintTex.createView() }, { binding: 4, resource: sampler }] });
    log(`ocean scene ${cw}x${chh} (dpr ${dpr}), msaa ${MSAA}, ocean ${OCEAN_N}x${OCEAN_N}`);
  }
  build();
  let resizeTimer;
  addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(build, 150); });

  // ---------------- host hooks
  const ptr = { x: innerWidth / 2, y: innerHeight / 2, inside: false, movedAt: -99, world: null };
  window.setPointer = (x, y, inside) => {
    if (Math.abs(x - ptr.x) + Math.abs(y - ptr.y) > 2) ptr.movedAt = clock;
    ptr.x = x; ptr.y = y; ptr.inside = !!inside;
  };
  addEventListener('pointermove', (e) => window.setPointer(e.clientX, e.clientY, true));
  document.addEventListener('pointerleave', () => { ptr.inside = false; });
  const mq = matchMedia('(prefers-color-scheme: dark)');
  let nightTarget = q.get('theme') === 'night' ? 1 : q.get('theme') === 'day' ? 0 : (mq.matches ? 1 : 0), night = nightTarget;
  mq.addEventListener('change', (e) => { if (!q.has('theme')) nightTarget = e.matches ? 1 : 0; });
  window.setNight = (on) => { nightTarget = on ? 1 : 0; };
  let paused = false;
  window.setPaused = (p) => { paused = !!p; if (!paused) last = performance.now(); };

  // ---------------- camera
  const cam = { pos: [0, 0, 0], fwd: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], tan: 0, asp: 1, vp: null };
  let parX = 0, parY = 0;
  function updateCamera(t, dt) {
    const px = ptr.inside ? ptr.x / innerWidth - 0.5 : 0, py = ptr.inside ? ptr.y / innerHeight - 0.5 : 0;
    parX += (px - parX) * (1 - Math.exp(-dt * 1.5)); parY += (py - parY) * (1 - Math.exp(-dt * 1.5));
    const yaw = -0.32 + 0.1 * Math.sin(t * 0.021) + parX * 0.05;
    const T = CFG.camTarget;
    const h = CFG.camHeight + 0.25 * Math.sin(t * 0.13) + parY * 0.4;
    cam.pos = [T[0] + Math.sin(yaw) * CFG.camRadius, h, T[2] + Math.cos(yaw) * CFG.camRadius];
    const at = [T[0], T[1] + 0.1 * Math.sin(t * 0.11), T[2]];
    cam.asp = canvas.width / canvas.height;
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
  const b = { x: -2.6, z: 0.8, y: CFG.plazaTop, vx: 0, vy: 0, vz: 0, air: false, crouch: 0, yaw: 0.4, yawT: 0.4, spin: 0,
    sy: 1, svy: 0, syT: 1, leanX: 0, leanZ: 0, expr: 0, blink: 1, blinkAt: 2, act: null, swim: false };
  const ripples = [{ x: 0, z: 0, t0: -99, a: 0 }, { x: 0, z: 0, t0: -99, a: 0 }];
  let ripIdx = 0;
  function splash(x, z, a) { ripples[ripIdx] = { x, z, t0: clock, a }; ripIdx = 1 - ripIdx; }
  function faceCamera() { return Math.atan2(cam.pos[0] - b.x, cam.pos[2] - b.z); }
  function hop(tx, tz, big = false) {   // start a hop toward (tx, tz); returns false if airborne
    if (b.air || b.crouch > 0) return false;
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
      b.syT = 1 + clamp(b.vy * 0.025, -0.12, 0.2);
      const gy = groundAt(b.x, b.z, clock);
      if (b.y <= gy && b.vy < 0) {   // landing: the squash spring takes the impact
        const water = !onPlaza(b.x, b.z, 0.15);
        b.svy -= Math.min(9, -b.vy * 0.45);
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
    // Blinks
    if (clock > b.blinkAt) { b.blinkPhase = 0; b.blinkAt = clock + rnd(2, 5.5); }
    if (b.blinkPhase !== undefined) { b.blinkPhase += dt / 0.16; b.blink = Math.abs(Math.cos(Math.min(1, b.blinkPhase) * Math.PI)); if (b.blinkPhase >= 1) { b.blinkPhase = undefined; b.blink = 1; } }
  }
  // Each animation: start() then update(dt) -> true when finished.
  const LIB = {
    idle: { start(a) { a.dur = rnd(1.5, 4); b.expr = 0; b.yawT = faceCamera() + rnd(-0.5, 0.5); },
      update(a) { b.syT = 1 + 0.035 * Math.sin(a.t * 3.2); b.leanZ = 0.03 * Math.sin(a.t * 1.3); return a.t > a.dur; } },
    wander: { start(a) { a.target = [rnd(-P + 1, P - 1), rnd(-P + 1, P - 1)]; b.expr = 0; },
      update(a) { if (b.air || b.crouch > 0) return false; if (Math.hypot(a.target[0] - b.x, a.target[1] - b.z) < 0.2) return true; a.wait = (a.wait || 0) - 1 / 60; if (a.wait <= 0) { hop(...a.target); a.wait = rnd(0.1, 0.35); } return a.t > 12; } },
    lookAround: { start(a) { a.dur = rnd(2.5, 4); a.base = b.yaw; b.expr = 0; },
      update(a) { b.yawT = a.base + 1.1 * Math.sin(a.t * 1.6); b.leanX = -0.08 * Math.abs(Math.sin(a.t * 1.6)); return a.t > a.dur; } },
    dance: { start(a) { a.dur = rnd(3, 5); b.expr = 1; b.yawT = faceCamera(); },
      update(a) { b.leanZ = 0.22 * Math.sin(a.t * 7); b.syT = 1 + 0.12 * Math.sin(a.t * 14); if (!b.air && Math.sin(a.t * 3.5) > 0.97) { hop(b.x, b.z); } if (a.t > a.dur) { b.leanZ = 0; return true; } return false; } },
    spin: { start(a) { b.expr = 1; a.phase = 0; b.yawT = faceCamera(); },
      update(a) { if (a.phase === 0 && !b.air && b.crouch <= 0) { hop(b.x + rnd(-0.3, 0.3), b.z + rnd(-0.3, 0.3), true); b.pending.dx *= 0.3; a.phase = 1; }
        if (b.air) b.spin += 13 * (1 / 60); if (a.phase === 1 && !b.air && b.crouch <= 0 && a.t > 0.5) { b.spin = 0; return true; } return a.t > 4; } },
    nap: { start(a) { a.dur = rnd(6, 11); b.expr = 2; b.yawT = faceCamera(); },
      update(a) { b.syT = 0.86 + 0.04 * Math.sin(a.t * 1.6); b.leanX = 0.06; if (a.t > a.dur && night < 0.5) { b.leanX = 0; b.expr = 0; return true; } return a.t > a.dur * 3; } },
    swim: { start(a) { const ang = rnd(0, Math.PI * 2); a.out = [Math.cos(ang) * (P + 2.2), Math.sin(ang) * (P + 2.2)]; a.back = [Math.cos(ang) * (P - 1.4), Math.sin(ang) * (P - 1.4)]; a.phase = 0; b.expr = 1; },
      update(a) {
        if (b.air || b.crouch > 0) return false;
        if (a.phase === 0) { if (b.swim) { a.phase = 1; a.t0 = a.t; a.dur = rnd(6, 10); } else { a.wait = (a.wait || 0) - 1 / 60; if (a.wait <= 0) { hop(...a.out, Math.hypot(a.out[0] - b.x, a.out[1] - b.z) < 3.4 && !onPlaza(b.x, b.z, 2)); a.wait = rnd(0.1, 0.3); } } }
        else if (a.phase === 1) { b.leanZ = 0.15 * Math.sin(a.t * 4); b.x += Math.sin(a.t * 0.7) * 0.004; b.yawT = faceCamera() + 0.6 * Math.sin(a.t * 0.5); if (a.t - a.t0 > a.dur) { b.leanZ = 0; hop(...a.back, true); a.phase = 2; } }
        else if (!b.swim) return true;
        return a.t > 30;
      } },
    surprised: { start(a) { b.expr = 3; b.yawT = faceCamera(); hop(b.x, b.z); b.leanX = -0.25; },
      update(a) { if (a.t > 1.4) { b.leanX = 0; b.expr = 0; return true; } return false; } },
    curious: { start(a) { a.target = ptr.world; b.expr = 0; },
      update(a) { if (!a.target || b.air || b.crouch > 0) return false; const d = Math.hypot(a.target[0] - b.x, a.target[1] - b.z); if (d < 0.9) { b.expr = 1; b.yawT = faceCamera(); return true; } a.wait = (a.wait || 0) - 1 / 60; if (a.wait <= 0) { hop(...a.target); a.wait = rnd(0.05, 0.2); } return a.t > 10; } },
  };
  function startAct(name) { b.act = { name, t: 0 }; LIB[name].start(b.act); }
  function chooseAct() {
    if (night > 0.5) return startAct('nap');
    if (b.swim) return startAct('swim');
    const r = Math.random();
    startAct(r < 0.34 ? 'wander' : r < 0.52 ? 'idle' : r < 0.64 ? 'lookAround' : r < 0.75 ? 'dance' : r < 0.84 ? 'spin' : r < 0.94 ? 'swim' : 'nap');
  }
  startAct('idle');
  function brain(dt) {
    ptr.world = pointerOnPlaza();
    const a = b.act; a.t += dt;
    // The pointer: watched while it moves, visited when it rests on the plaza.
    if (ptr.world && onPlaza(ptr.world[0], ptr.world[1], 0.4) && !b.swim && (a.name === 'idle' || a.name === 'lookAround')) {
      if (clock - ptr.movedAt < 3) b.yawT = Math.atan2(ptr.world[0] - b.x, ptr.world[1] - b.z);
      else if (clock - ptr.movedAt > 2.5 && clock - ptr.movedAt < 3.2 && Math.hypot(ptr.world[0] - b.x, ptr.world[1] - b.z) > 1.6) return startAct('curious');
    }
    if (LIB[a.name].update(a, dt)) chooseAct();
  }
  window.droplet = { do: (n) => LIB[n] && startAct(n), list: Object.keys(LIB) };   // for trying animations

  // ---------------- glass physics (as in the pool scene)
  const beads = [], runners = [], streaks = [], pending = [];
  let nextPour = rnd(1, 3);
  function glassStep(dt, t) {
    const Wc = innerWidth, Hc = innerHeight;
    if (beads.length < CFG.glassMaxBeads && Math.random() < CFG.glassBeadsPerMpx * Wc * Hc / 1e6 * dt)
      beads.push({ hue: Math.random(), x: rnd(0, Wc), y: rnd(0, Hc), r: 0, target: Math.random() < 0.75 ? rnd(2.2, 4.5) : rnd(5, 11), life: rnd(90, 240) });
    if (t >= nextPour) {
      const I = Math.random() ** 1.4;
      const n = Math.round(CFG.glassPourDrops[0] + I * (CFG.glassPourDrops[1] - CFG.glassPourDrops[0]));
      const span = rnd(0.6, 1.4) + I * 1.2;
      for (let k = 0; k < n; k++) pending.push({ at: t + rnd(0, span), x: rnd(0.02, 0.98) * Wc, r: CFG.glassRunR * rnd(1.0, 1.3 + 1.7 * I), vy: rnd(60, 140 + 140 * I) });
      if (I > 0.6 && b.act && ['idle', 'wander', 'lookAround'].includes(b.act.name) && !b.swim) startAct('surprised');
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
  const su = new Float32Array(96);
  let last = performance.now(), clock = 0;
  let fCount = 0, fSum = 0, fSum2 = 0, fMax = 0, reportAt = performance.now() + 10000;
  function frame(now) {
    requestAnimationFrame(frame);
    const raw = now - last; last = now;
    if (paused) return;
    if (raw > 0 && raw < 200) { fCount++; fSum += raw; fSum2 += raw * raw; fMax = Math.max(fMax, raw); }
    if (now > reportAt) { const m = fSum / Math.max(1, fCount), sd = Math.sqrt(Math.max(0, fSum2 / Math.max(1, fCount) - m * m));
      log(`fps ${(1000 / m).toFixed(1)} frame ms mean ${m.toFixed(2)} sd ${sd.toFixed(2)} max ${fMax.toFixed(1)} act ${b.act.name}`);
      fCount = fSum = fSum2 = fMax = 0; reportAt = now + 10000; }
    const dt = Math.min(raw, 100) / 1000;
    clock += dt;
    night += (nightTarget - night) * (1 - Math.exp(-dt * 2.5));

    updateCamera(clock, dt);
    brain(dt);
    physics(dt);

    // Droplet transform: base at (x, y, z); yaw, lean, squash-stretch, size.
    const sx = 1 / Math.sqrt(Math.max(b.sy, 0.3));
    const R = M4.mul(M4.RY(b.yaw + b.spin), M4.mul(M4.RZ(b.leanZ), M4.RX(b.leanX)));
    const model = M4.mul(M4.T(b.x, b.y, b.z), M4.mul(R, M4.S(SZ * sx, SZ * b.sy, SZ * sx)));
    const nrm = M4.mul(R, M4.S(1 / sx, 1 / b.sy, 1 / sx));
    su.set(cam.vp, 0); su.set(model, 16); su.set(nrm, 32);
    su.set([...cam.pos, clock], 48);
    su.set([...CFG.sun, CFG.plaza], 52);
    su.set([...cam.right, cam.tan], 56);
    su.set([...cam.up, cam.asp], 60);
    su.set([...cam.fwd, CFG.plazaTop], 64);
    su.set([b.x, b.y, b.z, Math.max(0, b.y - groundAt(b.x, b.z, clock))], 68);
    su.set([b.blink, b.expr, MODEL.face.eyeV * MODEL.height, MODEL.face.mouthV * MODEL.height], 72);
    su.set([MODEL.face.eyeU, MODEL.tipCurl, MODEL.height, MODEL.radius], 76);
    su.set([...MODEL.color, 1], 80); su.set([...MODEL.deep, 1], 84);
    su.set([ripples[0].x, ripples[0].z, clock - ripples[0].t0, ripples[0].a], 88);
    su.set([ripples[1].x, ripples[1].z, clock - ripples[1].t0, ripples[1].a], 92);
    device.queue.writeBuffer(sceneU, 0, su);

    const enc = device.createCommandEncoder();
    const sp = enc.beginRenderPass({
      colorAttachments: [{ view: msaaTex.createView(), resolveTarget: sceneTex.createView(), loadOp: 'clear', storeOp: 'discard', clearValue: [0.8, 0.9, 1, 1] }],
      depthStencilAttachment: { view: depthTex.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard' } });
    sp.setBindGroup(0, sceneBg);
    sp.setPipeline(skyPipe); sp.draw(3);
    sp.setPipeline(plazaPipe); sp.setVertexBuffer(0, plazaV); sp.setIndexBuffer(plazaI, 'uint32'); sp.drawIndexed(plaza.i.length);
    sp.setPipeline(blobPipe); sp.setVertexBuffer(0, blobV); sp.setIndexBuffer(blobI, 'uint32'); sp.drawIndexed(blobM.i.length);
    sp.setPipeline(oceanPipe); sp.setIndexBuffer(oceanI, 'uint32'); sp.drawIndexed(oi.length);
    sp.end();

    const nGlass = glassStep(dt, clock);
    device.queue.writeBuffer(lensU, 0, new Float32Array([canvas.width, canvas.height, CFG.glassLens, 0]));
    const lp = enc.beginRenderPass({ colorAttachments: [
      { view: lensTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
      { view: tintTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [1, 1, 1, 0] }] });
    if (nGlass) { lp.setPipeline(lensPipe); lp.setBindGroup(0, lensBg); lp.setVertexBuffer(0, glassBuf); lp.draw(6, nGlass); }
    lp.end();

    device.queue.writeBuffer(compU, 0, new Float32Array([canvas.width, canvas.height, night, CFG.glassAberration, CFG.lensAberration, 0, 0, 0]));
    const cp = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
    cp.setPipeline(compPipe); cp.setBindGroup(0, compBg); cp.draw(3); cp.end();
    device.queue.submit([enc.finish()]);
    if (DEBUG) hudEl.textContent = `act ${b.act.name}  swim ${b.swim}  t ${clock.toFixed(1)}`;
  }
  requestAnimationFrame(frame);
  log('ocean started, model ' + (MODEL ? 'ok' : 'missing'));
}
main().catch((e) => log('ERROR ' + (e && e.stack || e)));
})();
