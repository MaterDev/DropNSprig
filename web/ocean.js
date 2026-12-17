// Ocean scene: a 3D wallpaper. A checker plaza floats in a Gerstner-wave ocean under a sunny sky;
// a jelly droplet lives on it, hopping, dancing, napping and swimming.
// The look follows the time of day: a dreamy morning, a normal day, a golden dusk and an eerie
// night. Rendered live with WebGPU at the screen's own rate.
(() => {
const q = new URLSearchParams(location.search);
const SCENE = q.get('scene') || (window.WALLPAPER && window.WALLPAPER.scene) || 'ocean';
if (SCENE !== 'ocean') return;
const DEBUG = q.has('debug');
// THE THEME, in two independent layers (?season= and ?holiday= override them for testing):
// - season 'winter': the snowy look and winter play. Falling snow, snow lying on the grass, icebergs, and the
//   snowman, belly-sliding and catching snowflakes. (Still winter-only and not yet switched: the snowy island
//   pines, frost on the glass in the morning, and the droplet freezing over the day.)
// - holiday 'christmas': the decorations, all tied to this one switch. The tree with its lights, baubles,
//   presents and candy-cane fence (and its room on the plaza), the candy canes in the sea, and peppermint
//   treats (Sprig picks them from the tree). Without it, the tree's spot is free and treats are plain gumdrops.
// Winter can be decorated for something other than Christmas, so the two never imply each other.
const THEME = { season: q.get('season') || 'winter', holiday: q.has('holiday') ? q.get('holiday') : 'christmas' };
const WINTER = THEME.season === 'winter', CHRISTMAS = THEME.holiday === 'christmas';
const hudEl = document.querySelector('[data-testid="checker-water-hud"]');
if (DEBUG) hudEl.style.display = 'block';
function log(m) { try { window.webkit.messageHandlers.log.postMessage(String(m)); } catch { console.log(m); } }
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

const MODEL = (window.MODELS || {})[q.get('model') || (window.WALLPAPER && window.WALLPAPER.model) || 'droplet-hero']
  || (window.MODELS || {})['droplet-hero'];

// Patches of snow lying on the grass of the plaza: centre x, z and radius. The shader draws them with
// ragged edges; grass tufts are not planted inside them.
const SNOW_PATCHES = (() => { const r = mulberry32(31), out = [];
  for (let k = 0; k < (WINTER ? 11 : 0); k++) out.push([(r() * 2 - 1) * 5.6, (r() * 2 - 1) * 5.6, 0.7 + r() * 1.3]);
  return out; })();
// The two characters' looks (styles.js); the chosen keys persist with the pet's state.
const STYLE = { d: 'ocean', h: 'elf',
  drop() { const S = window.STYLES && window.STYLES.droplet; return (S && (S[this.d] || S.ocean)) || { color: [0.5, 0.78, 0.98], deep: [0.18, 0.47, 0.84], wings: [1, 0.93, 0.62] }; },
  helper() { const S = window.STYLES && window.STYLES.helper; return (S && (S[this.h] || S.elf)) || { body: [0.22, 0.62, 0.3], trim: [0.86, 0.2, 0.22], metal: [0.8, 0.82, 0.84], visor: [0.06, 0.09, 0.1], eyes: [0.45, 1, 0.8], hat: [0.16, 0.5, 0.24], hatBand: [0.95, 0.94, 0.9], bulb: [1, 0.84, 0.3] }; } };
// A new owner gets a droplet and a helper of random colours; a saved pet's own colours replace these
// when it is restored. (Recordings keep the defaults.)
if (window.STYLES && !location.search.includes('capture')) {
  const pick = (o) => { const k = Object.keys(o || {}); return k.length ? k[Math.floor(Math.random() * k.length)] : null; };
  STYLE.d = pick(window.STYLES.droplet) || STYLE.d;
  STYLE.h = pick(window.STYLES.helper) || STYLE.h;
}
// Battle screen effects: one full-screen effect at a time (mode, start, length, strength, colour),
// cinematic bars, camera shake and a zoom punch. The composite pass draws the full-screen part.
//   modes: 1 colour flash, 2 tidal wave wipe, 3 frost, 4 electric flicker, 5 speed lines, 6 pink charm, 7 battle-start wipe
const SFX = { mode: 0, t0: -99, dur: 1, amt: 0, col: [1, 1, 1], bars: 0, barsT: 0, shake: 0, punch: 0 };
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
  // lens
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
    const k = 2 * Math.PI / L, w = 0.8 * Math.sqrt(CFG.g * k);     // deep-water dispersion, slowed 20% for a calmer sea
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
  orbs     : vec4f,   // moon shown (0..1), sun glow-up, moon glow-up, the droplet's lantern glow (0..1)
  bot      : vec4f,   // the robot helper: base x, y, z; w: 0 absent, 2 present, or 10 + its gaze angle while in guard mode (searchlight)
  twin     : vec4f,   // the droplet's split-off twin: x, y, z, size (0 when there is none)
  drone    : vec4f,   // the rescue drone: x, y, z, on (0 or 1)
  twin2    : vec4f,   // the second and third split-off drops, as twin
  twin3    : vec4f,
  shape    : vec4f,   // the body's shape: thorns (Prickly), jelly cube (Cubey), five points (Starry), fluttering hem (Ghostly)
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
const SNOWP = array<vec3f, ${Math.max(1, SNOW_PATCHES.length)}>(${(SNOW_PATCHES.length ? SNOW_PATCHES : [[0, 0, 0.0001]]).map(([x, z, r]) => `vec3f(${x.toFixed(3)}, ${z.toFixed(3)}, ${r.toFixed(3)})`).join(', ')});
fn snowAt(p : vec2f) -> f32 {
  var s = 0.0;
  for (var k = 0; k < ${SNOW_PATCHES.length}; k++) {
    let c = SNOWP[k];
    let d = length(p - c.xy) / c.z + (vnoise(p * 1.6 + f32(k) * 7.1) - 0.5) * 0.55 + (vnoise(p * 5.0) - 0.5) * 0.15;
    s = max(s, smoothstep(1.0, 0.82, d));
  }
  return s;
}
@fragment fn fs(i : VO) -> @location(0) vec4f {
  let n = normalize(i.n);
  let top = n.y > 0.5;
  let L = S.sun.xyz;
  let skyL = 0.72 + 0.28 * n.y;
  let lit = skyL * 0.8 + 0.35 * max(dot(n, L), 0.0);
  let gp = i.wp.xz;
  // Grass: two greens mottled by noise, dry tips here and there, fine streaks for the blades.
  var grass = mix(vec3f(0.2, 0.4, 0.15), vec3f(0.36, 0.58, 0.22), fbm3(gp * 0.35));
  grass = mix(grass, vec3f(0.55, 0.62, 0.3), smoothstep(0.62, 0.92, vnoise(gp * 2.3)) * 0.35);
  grass *= 0.82 + 0.3 * vnoise(gp * vec2f(31.0, 8.0)) * vnoise(gp * vec2f(9.0, 27.0) + 3.0);
  let e = S.sun.w - max(abs(i.wp.x), abs(i.wp.z));
  // Snow lies in patches, and along the rim.
  let snow = clamp(max(snowAt(gp), (1.0 - smoothstep(0.0, 0.5 + 0.5 * vnoise(gp * 2.0), e)) * 0.85), 0.0, 1.0);
  let snowC = vec3f(0.95, 0.97, 1.0) * (0.9 + 0.1 * vnoise(gp * 7.0)) - vec3f(0.06, 0.04, 0.0) * (1.0 - smoothstep(0.0, 0.25, snow));
  var base = mix(grass, snowC, snow);
  // Soft shadows under the droplet and the helper: wider and lighter the higher they are.
  let bd = i.wp.xz - S.blob.xz;
  let sr = 0.32 * S.faceB.w * 1.6 + S.blob.w * 0.25;
  var shadow = 0.32 * exp(-dot(bd, bd) / (sr * sr)) / (1.0 + S.blob.w * 1.2);
  let rd = i.wp.xz - S.bot.xz;
  let botOn = select(0.0, 1.0, S.bot.w > 1.0);
  shadow += 0.3 * botOn * exp(-dot(rd, rd) / 0.2) / (1.0 + max(S.bot.y - S.camFwd.w, 0.0) * 2.0);
  for (var k = 0; k < 3; k++) {
    let T = select(select(S.twin3, S.twin2, k == 1), S.twin, k == 0);
    if (T.w > 0.0) { let td = i.wp.xz - T.xz; let tr = 0.32 * S.faceB.w * 1.6 * T.w + max(T.y - S.camFwd.w, 0.0) * 0.25;
      shadow += 0.32 * exp(-dot(td, td) / (tr * tr)) / (1.0 + max(T.y - S.camFwd.w, 0.0) * 1.2); }
  }
  if (S.drone.w > 0.0) { let dd = i.wp.xz - S.drone.xz; let dh = max(S.drone.y - S.camFwd.w, 0.0);
    shadow += 0.28 * exp(-dot(dd, dd) / (0.3 + dh * 0.08)) / (1.0 + dh * 0.35); }
  // Sides: a lip of turf, then earth, darker and wet near the waterline.
  var side = mix(vec3f(0.4, 0.28, 0.18), vec3f(0.24, 0.17, 0.12), smoothstep(0.2, -0.6, i.wp.y));
  side *= 0.85 + 0.25 * vnoise(vec2f(i.wp.x + i.wp.z, i.wp.y) * vec2f(3.0, 14.0));
  side = mix(side, mix(grass, snowC, snow * 0.7), smoothstep(S.camFwd.w - 0.16, S.camFwd.w - 0.06, i.wp.y));
  var col = select(side * (0.75 + 0.25 * max(dot(n, L), 0.0) + 0.15), base * lit * (1.0 - min(shadow, 0.6)), top);
  // At night the stage keeps a little light: a warm pool around the droplet and a cool rim on the edges.
  let pool = exp(-dot(i.wp.xz - S.blob.xz, i.wp.xz - S.blob.xz) / 7.0);
  let rim = exp(-max(e, 0.0) * 4.0) * 0.6 + exp(-max(e, 0.0) * 0.6) * 0.08;
  var nightLight = (vec3f(1.0, 0.86, 0.62) * pool * 0.34 + vec3f(0.45, 0.8, 0.9) * rim * 0.22) * S.deepC.w;
  // The helper's own faint glow, and in guard mode a searchlight sweeping the grass where it looks.
  let bd2 = i.wp.xz - S.bot.xz;
  nightLight += vec3f(0.45, 1.0, 0.8) * 0.24 * botOn * exp(-dot(bd2, bd2) / 0.7) * S.deepC.w;
  if (S.bot.w > 5.0) {
    let ga = S.bot.w - 10.0; let gdir = vec2f(sin(ga), cos(ga));
    let along = dot(bd2, gdir); let across = abs(dot(bd2, vec2f(-gdir.y, gdir.x)));
    let beam = smoothstep(0.3, 0.9, along) * smoothstep(5.5, 2.5, along) * smoothstep(0.32 * along + 0.1, 0.22 * along, across);
    nightLight += vec3f(1.0, 0.92, 0.7) * beam * 0.55 * S.deepC.w;
  }
  let gp2 = i.wp.xz - S.blob.xz;   // the lantern's pool of warm light
  nightLight += vec3f(1.0, 0.8, 0.45) * S.orbs.w * exp(-dot(gp2, gp2) / 2.2) * (0.25 + 0.9 * S.deepC.w);
  return vec4f(fogged(col, i.wp) + nightLight * base, 1.0);
}
`;

const WGSL_BLOB = WGSL_SCENE + /* wgsl */`
struct VO { @builtin(position) pos : vec4f, @location(0) wp : vec3f, @location(1) n : vec3f, @location(2) lp : vec3f };
@vertex fn vs(@location(0) p0 : vec3f, @location(1) n0 : vec3f) -> VO {
  var p = p0;
  let H = S.faceB.z;
  // Its forms can reshape it: everything is pushed in or out from the middle (so the face moves with the skin).
  let sh = S.shape;
  if (sh.x + sh.y + sh.z + sh.w > 0.001) {
    let a = atan2(p.x, p.z); let h = clamp(p.y / H, 0.0, 1.0); let R = S.faceB.w; var r = length(p.xz);
    // Starry: five soft points around it.
    r *= 1.0 + sh.z * 0.5 * (pow(max(0.5 + 0.5 * cos(5.0 * a), 1e-5), 3.0) - 0.3);   // (pow of 0 is undefined on GPUs: keep bases above it)
    // Cubey: a rounded jelly cube with a flat top.
    let ca = max(abs(cos(a)), 1e-4); let sa = max(abs(sin(a)), 1e-4);
    let rc = R * 0.8 / pow(pow(ca, 5.0) + pow(sa, 5.0), 0.2) * min(1.0, r / (0.5 * R));
    r = mix(r, rc, sh.y); p.y = mix(p.y, min(p.y, 0.66 * H), sh.y);
    // Ghostly: the bottom flares into a hem that flutters.
    let hem = 1.0 - smoothstep(0.0, 0.32, h);
    r *= 1.0 + sh.w * 0.2 * hem; p.y += sh.w * hem * 0.06 * H * sin(a * 6.0 + S.cam.w * 4.0);
    // Prickly: thorns over all but the very bottom, set in staggered rows.
    let u = a / 6.2832 * 8.0; let v = h * 5.0 + 0.5 * floor(u);
    let cell = vec2f(fract(u), fract(v)) - 0.5;
    var thorn = pow(max(1e-5, 1.0 - length(cell) * 2.6), 2.2) * smoothstep(0.12, 0.3, h);
    // ...but not across its face: a smooth patch round the eyes and mouth, so they are not bent over thorns.
    let faceU = 1.0 - smoothstep(S.faceB.x + 0.2, S.faceB.x + 0.55, abs(a));
    let faceV = smoothstep(S.face.w - 0.2 * H, S.face.w - 0.08 * H, p.y) * (1.0 - smoothstep(S.face.z + 0.1 * H, S.face.z + 0.22 * H, p.y));
    thorn *= 1.0 - faceU * faceV;
    r += sh.x * 0.3 * R * thorn;
    p.x = sin(a) * r; p.z = cos(a) * r;
  }
  // The tip curls over toward the back.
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
  let V = normalize(S.cam.xyz - i.wp);
  var n = normalize(i.n);
  // When a form reshapes it, shade the surface as it now is (the mesh's own normals are for the plain teardrop).
  let reshaped = clamp(S.shape.x + S.shape.y + S.shape.z + S.shape.w, 0.0, 1.0);
  if (reshaped > 0.001) { var ng = normalize(cross(dpdx(i.wp), dpdy(i.wp))); if (dot(ng, V) < 0.0) { ng = -ng; } n = normalize(mix(n, ng, reshaped * 0.85)); }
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
  let lantern = S.orbs.w * (0.75 + 0.25 * sin(S.cam.w * 2.1)) * (0.45 + 0.55 * S.deepC.w);   // Glowing: lit from inside, breathing
  return vec4f(fogged(col, i.wp) * (1.0 + 0.15 * lantern) + S.colorA.xyz * (0.24 * S.deepC.w + 0.45 * lantern), 1.0);   // a faint glow of its own in the dark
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
  if (i.st.x < -3.5) {   // glowing feathers: lit like a soft lamp, warmest at the root, a bright rim
    let nn = normalize(i.n);
    let v = normalize(S.cam.xyz - i.wp);
    let rim = pow(1.0 - abs(dot(nn, v)), 2.0);
    return vec4f(i.col * (0.92 + 0.22 * abs(dot(nn, S.sun.xyz))) + vec3f(1.0, 0.93, 0.75) * (rim * 0.35 + 0.08 * i.st.y), 1.0);
  }
  if (i.st.x < -2.5) { gloss = 0.7; }   // the robot's shell: plain colour, a little shine
  else if (i.st.x < -1.5) {   // fairy lights: they glow, brighter in the dark, and twinkle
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
  // Sprig, at night, glows faintly from inside with a mint rim, as the droplet does, so it is easy to find in the dark.
  if (S.bot.w > 1.0) {
    let bc = i.wp - vec3f(S.bot.x, S.bot.y + 0.45, S.bot.z);
    let inBot = 1.0 - smoothstep(0.5, 0.8, length(bc * vec3f(1.0, 0.7, 1.0)));
    let rim = pow(1.0 - max(dot(n, V), 0.0), 2.5);
    col += (base * 0.75 + vec3f(0.12, 0.2, 0.16) + vec3f(0.45, 1.0, 0.8) * rim * 0.8) * inBot * S.deepC.w;
  }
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

// The robot's parts, the droplet's horns and anything else carried or jointed: props shading, each
// instance placed by its own matrix.
const WGSL_PART = WGSL_PROPS + /* wgsl */`
@vertex fn vsMat(@location(0) p : vec3f, @location(1) n : vec3f, @location(2) c : vec3f, @location(3) st : vec2f,
                 @location(4) m0 : vec4f, @location(5) m1 : vec4f, @location(6) m2 : vec4f, @location(7) m3 : vec4f) -> VO {
  let M = mat4x4f(m0, m1, m2, m3);
  let w = (M * vec4f(p, 1.0)).xyz;
  var o : VO; o.wp = w; o.pos = S.viewProj * vec4f(w, 1.0); o.n = (M * vec4f(n, 0.0)).xyz; o.col = c; o.st = st; return o;
}
`;

// Grass tufts on the plaza: three blades each, swaying in the wind and pressed aside by the droplet and the helper.
const WGSL_GRASS = WGSL_SCENE + /* wgsl */`
struct VO { @builtin(position) pos : vec4f, @location(0) wp : vec3f, @location(1) t : f32, @location(2) tone : f32 };
@vertex fn vs(@builtin(vertex_index) vi : u32, @location(0) g : vec4f) -> VO {
  let blade = f32(vi / 3u); let corner = vi % 3u;
  let ang = g.w * 6.2831 + blade * 2.1;
  let dir = vec2f(cos(ang), sin(ang));
  let h = g.z * (0.8 + 0.2 * fract(g.w * 7.0 + blade * 0.37));
  let side = select(select(0.0, 1.0, corner == 1u), -1.0, corner == 0u);
  let up = select(0.0, 1.0, corner == 2u);
  var p = vec3f(g.x, S.camFwd.w, g.y) + vec3f(-dir.y, 0.0, dir.x) * side * 0.03 + vec3f(dir.x, 0.0, dir.y) * blade * 0.02;
  // Wind sway, plus a push away from the droplet and the helper when they are close.
  let sway = sin(S.cam.w * 1.6 + g.x * 0.4 + g.y * 0.3 + g.w * 6.0) * 0.07 + 0.05;
  var push = vec2f(0.0);
  let db = vec2f(g.x, g.y) - S.blob.xz; push += normalize(db + 1e-4) * 0.3 * exp(-dot(db, db) / 0.35);
  for (var k = 0; k < 3; k++) { let T = select(select(S.twin3, S.twin2, k == 1), S.twin, k == 0);
    if (T.w > 0.0) { let dt2 = vec2f(g.x, g.y) - T.xz; push += normalize(dt2 + 1e-4) * 0.25 * T.w * exp(-dot(dt2, dt2) / (0.25 * T.w)); } }
  if (S.drone.w > 0.0) { let dw = vec2f(g.x, g.y) - S.drone.xz; let lowK = exp(-max(S.drone.y - S.camFwd.w - 1.0, 0.0) * 0.8);
    push += normalize(dw + 1e-4) * (0.35 + 0.1 * sin(S.cam.w * 23.0 + g.w * 30.0)) * lowK * exp(-dot(dw, dw) / 1.2); }
  let dr = vec2f(g.x, g.y) - S.bot.xz; push += normalize(dr + 1e-4) * 0.22 * select(0.0, 1.0, S.bot.w > 1.0) * exp(-dot(dr, dr) / 0.3);
  p += vec3f(dir.x * 0.25 + sway + push.x, 1.0, dir.y * 0.25 + push.y) * h * up;
  var o : VO; o.wp = p; o.pos = S.viewProj * vec4f(p, 1.0); o.t = up; o.tone = fract(g.w * 13.0); return o;
}
@fragment fn fs(i : VO) -> @location(0) vec4f {
  let L = S.sun.xyz;
  var col = mix(vec3f(0.12, 0.28, 0.1), mix(vec3f(0.42, 0.66, 0.26), vec3f(0.62, 0.7, 0.34), i.tone * 0.5), i.t);
  col *= 0.75 + 0.35 * max(L.y, 0.0) + 0.1 * i.t;
  // At night: the warm pool around the droplet, and the helper's glow and searchlight, as on the ground.
  let bd = i.wp.xz - S.blob.xz; let rd = i.wp.xz - S.bot.xz;
  var nl = vec3f(1.0, 0.86, 0.62) * exp(-dot(bd, bd) / 7.0) * 0.34 + vec3f(0.45, 1.0, 0.8) * 0.24 * select(0.0, 1.0, S.bot.w > 1.0) * exp(-dot(rd, rd) / 0.7);
  if (S.bot.w > 5.0) {
    let ga = S.bot.w - 10.0; let gdir = vec2f(sin(ga), cos(ga));
    let along = dot(rd, gdir); let across = abs(dot(rd, vec2f(-gdir.y, gdir.x)));
    nl += vec3f(1.0, 0.92, 0.7) * 0.55 * smoothstep(0.3, 0.9, along) * smoothstep(5.5, 2.5, along) * smoothstep(0.32 * along + 0.1, 0.22 * along, across);
  }
  nl += vec3f(1.0, 0.8, 0.45) * S.orbs.w * exp(-dot(bd, bd) / 2.2) * (0.25 / max(S.deepC.w, 0.05) * 0.3 + 0.9);
  return vec4f(fogged(col, i.wp) + nl * S.deepC.w * col * 2.0, 1.0);
}
`;

// Hearts and sparkles: camera-facing sprites.
const WGSL_FX = WGSL_SCENE + /* wgsl */`
struct VO { @builtin(position) pos : vec4f, @location(0) q : vec2f, @location(1) ka : vec2f, @location(2) kv : vec2f };
@vertex fn vs(@builtin(vertex_index) vi : u32, @location(0) i0 : vec4f, @location(1) i1 : vec4f) -> VO {
  var corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(-1,1), vec2f(-1,1), vec2f(1,-1), vec2f(1,1));
  let c = corners[vi];
  let sx = select(1.0, i1.w, i1.w > 0.0);   // width scale (wings beat by narrowing)
  let w = i0.xyz + (S.camRight.xyz * c.x * sx + S.camUp.xyz * c.y) * i0.w;
  var o : VO; o.pos = S.viewProj * vec4f(w, 1.0); o.q = c; o.ka = i1.xy; o.kv = i1.zw; return o;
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
    col = mix(vec3f(1.0, 0.5, 0.66), vec3f(0.9, 0.2, 0.4), rim);   // pink all through, darker at the edge
    col += vec3f(0.45) * smoothstep(0.22, 0.0, length(p - vec2f(-0.4, 0.42)));   // and a small shine
  } else if (i.ka.x > 11.5) {  // a music note (the helper's beeps)
    let q = i.q;
    let head = length((q - vec2f(-0.25, -0.5)) * vec2f(1.0, 1.4)) - 0.3;
    let stem = max(abs(q.x - 0.03) - 0.07, abs(q.y - 0.1) - 0.62);
    let flag = max(abs(q.y - 0.62 + (q.x - 0.05) * 0.6) - 0.1, max(-(q.x - 0.03), q.x - 0.45));
    let dd = min(head, min(stem, flag));
    a = smoothstep(0.05, 0.0, dd);
    col = mix(vec3f(0.5, 1.0, 0.8), vec3f(1.0, 0.85, 0.4), i.kv.x);
  } else if (i.ka.x > 10.5) {  // a shield bubble: a bright rim
    let r = length(i.q);
    a = (smoothstep(0.72, 0.95, r) * smoothstep(1.0, 0.95, r) + 0.12 * smoothstep(1.0, 0.0, r)) * 1.4;
    col = vec3f(0.55, 0.95, 1.0);
  } else if (i.ka.x > 9.5) {   // a snowball, shaded as a little sphere
    let r = length(i.q);
    a = smoothstep(1.0, 0.85, r);
    col = vec3f(0.97, 0.98, 1.0) * (0.75 + 0.3 * (0.5 - 0.5 * i.q.y + 0.3 * i.q.x));
  } else if (i.ka.x > 8.5) {   // a bubble
    let r = length(i.q);
    a = smoothstep(1.0, 0.88, r) * (0.3 + 0.7 * smoothstep(0.6, 0.95, r)) + 0.8 * smoothstep(0.3, 0.0, length(i.q - vec2f(-0.35, 0.4)));
    col = vec3f(0.7, 0.9, 1.0);
  } else if (i.ka.x > 7.5) {   // an electric zap: a jagged bolt
    let y = i.q.y;
    let xj = 0.35 * (fract(sin(floor(y * 4.0 + i.kv.x * 9.0) * 12.9) * 43758.5) - 0.5) + 0.15 * sin(y * 9.0);
    let dd = abs(i.q.x - xj);
    a = smoothstep(0.12, 0.0, dd) + 0.5 * smoothstep(0.45, 0.0, dd);
    col = mix(vec3f(1.0, 0.95, 0.5), vec3f(1.0), smoothstep(0.08, 0.0, dd));
  } else if (i.ka.x > 6.5) {   // a ring shockwave
    let r = length(i.q);
    a = smoothstep(0.7, 0.9, r) * smoothstep(1.0, 0.9, r) * 1.5;
    col = select(vec3f(0.6, 0.85, 1.0), vec3f(1.0, 0.85, 0.5), i.kv.x > 0.5);
  } else if (i.ka.x > 5.5) {   // a puff: grey smoke, white snow, or blue water (kv.x)
    let r = length(i.q);
    let lump = r + 0.12 * sin(atan2(i.q.y, i.q.x) * 5.0 + i.kv.x * 3.0);
    a = smoothstep(1.0, 0.55, lump) * 0.85;
    col = select(select(vec3f(0.32, 0.3, 0.32), vec3f(0.97, 0.98, 1.0), i.kv.x > 0.5), vec3f(0.55, 0.8, 1.0), i.kv.x > 1.5);
  } else if (i.ka.x > 4.5) {   // a glowing wing (kv.x: -1 left, 1 right)
    var q = i.q * 1.45; q.x *= i.kv.x;   // feathers sweep outward (+x); scaled so the tips stay inside the quad
    let root = vec2f(-0.78, -0.18);
    var dd = 1e3; var seam = 1e3;
    for (var k = 0; k < 5; k++) {   // five long feathers fanning out and up from the root
      let ang = radians(62.0 - f32(k) * 21.0);
      let dir = vec2f(cos(ang), sin(ang));
      let len = 1.62 - f32(k) * 0.2;
      let p = q - root;
      let al = dot(p, dir); let ac = dot(p, vec2f(-dir.y, dir.x));
      let u = clamp(al / len, 0.0, 1.0);
      let wdt = 0.25 * (1.0 - 0.5 * u * u);
      let f = length(vec2f(max(abs(al - len * 0.5) - len * 0.5, 0.0), ac)) - wdt;
      seam = min(seam, abs(ac) + 0.6 * (1.0 - u));
      dd = min(dd, f);
    }
    dd = min(dd, length((q - vec2f(-0.42, 0.12)) * vec2f(1.0, 1.5)) - 0.42);   // the soft coverts at the shoulder
    a = smoothstep(0.04, -0.02, dd) * (0.78 + 0.22 * smoothstep(0.0, 0.08, seam)) + 0.25 * smoothstep(0.3, 0.0, dd);
    col = mix(vec3f(1.0, 0.86, 0.55), vec3f(1.0, 0.98, 0.9), smoothstep(0.0, -0.12, dd));
  } else if (i.ka.x > 3.5) {   // a sleepy "z"
    let q = i.q;
    let bars = max(step(abs(q.y - 0.55), 0.11), step(abs(q.y + 0.55), 0.11)) * step(abs(q.x), 0.5);
    let dg = abs(q.x * 0.9 - q.y * 0.9) / 1.27;
    let diag = step(dg, 0.12) * step(abs(q.y), 0.56);
    a = clamp(max(bars, diag), 0.0, 1.0) * 0.9;
    col = vec3f(0.85, 0.92, 1.0);
  } else if (i.ka.x > 2.5) {   // an excited "!": red with a white outline
    let q = i.q * 1.3;   // the shape spans about 1.15, so it is drawn smaller to fit inside its quad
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

const WGSL_COMPOSITE = /* wgsl */`
struct CU { viewport : vec2f, flash : f32, _pad0 : f32, lensAb : f32, grain : f32, glow : f32, time : f32,
  tint : vec4f,    // colour tint rgb, exposure
  look : vec4f,    // saturation, contrast, vignette, frost on the glass (0 to 1)
  lift : vec4f,    // added haze rgb, unused
  sfxA : vec4f,    // battle screen effect: mode, progress 0..1, strength, time
  sfxB : vec4f };  // its colour rgb, cinematic bars 0..1
@group(0) @binding(0) var<uniform> U : CU;
@group(0) @binding(1) var sceneTex : texture_2d<f32>;
@group(0) @binding(4) var samp : sampler;
fn fh(p : vec2f) -> f32 { let q = fract(p * vec2f(0.1031, 0.103)); let r = q + dot(q, q.yx + 33.33); return fract((r.x + r.y) * r.x); }
fn fn2(p : vec2f) -> f32 { let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(fh(i), fh(i + vec2f(1, 0)), u.x), mix(fh(i + vec2f(0, 1)), fh(i + vec2f(1, 1)), u.x), u.y); }
// Full-screen battle effects, drawn over the graded image.
fn battleFx(c0 : vec3f, uv : vec2f, l : f32) -> vec3f {
  var col = c0;
  let m = U.sfxA.x; let k = U.sfxA.y; let A = U.sfxA.z; let t = U.sfxA.w; let C = U.sfxB.rgb;
  let asp = U.viewport.x / U.viewport.y;
  let cc = (uv - 0.5) * vec2f(asp, 1.0);
  let rad = length(cc); let ang = atan2(cc.y, cc.x);
  let fade = smoothstep(0.0, 0.08, k) * (1.0 - smoothstep(0.7, 1.0, k));
  if (m > 0.5 && m < 1.5) {          // a colour flash that fades out
    col = mix(col, C, A * pow(1.0 - k, 2.0));
  } else if (m < 2.5 && m > 1.5) {   // a tidal wave sweeps across the screen, left to right
    let front = -0.25 + k * 1.6 + 0.04 * sin(uv.y * 18.0 + t * 6.0) + 0.03 * sin(uv.y * 41.0 - t * 9.0);
    let inside = smoothstep(front, front - 0.05, uv.x) * smoothstep(front - 0.9, front - 0.55, uv.x);
    let foam = smoothstep(0.035, 0.0, abs(uv.x - front)) * (0.6 + 0.4 * fn2(uv * vec2f(30.0, 90.0) + t * 4.0));
    let wob = sin(uv.y * 30.0 + t * 8.0 + uv.x * 12.0) * 0.012 * inside;
    let under = textureSampleLevel(sceneTex, samp, clamp(uv + vec2f(wob, wob * 0.6), vec2f(0.0), vec2f(1.0)), 0.0).rgb;
    col = mix(col, mix(under, vec3f(0.15, 0.45, 0.85), 0.55) * vec3f(0.85, 0.95, 1.15), inside * A);
    col = mix(col, vec3f(0.95, 0.98, 1.0), foam * A);
  } else if (m < 3.5 && m > 2.5) {   // frost: an icy blue rim that crystallises in and melts
    let rim = smoothstep(0.35, 0.95, rad + (fn2(cc * 9.0) - 0.5) * 0.25) * fade * A;
    let cr = pow(1.0 - abs(fn2(vec2f(ang * 18.0, rad * 30.0)) * 2.0 - 1.0), 8.0);
    col = mix(col, vec3f(0.82, 0.92, 1.0) + cr * 0.2, rim * 0.85);
    col = mix(col, col * vec3f(0.85, 0.95, 1.2), fade * A * 0.6);
  } else if (m < 4.5 && m > 3.5) {   // electricity: yellow flicker and negative frames
    let beat = fract(k * 7.0);
    let neg = step(beat, 0.16) * (1.0 - k);
    col = mix(col, vec3f(1.0) - col * vec3f(0.6, 0.6, 1.0), neg * A * 0.85);
    col += vec3f(1.0, 0.9, 0.3) * fade * A * 0.25 * (0.5 + 0.5 * sin(t * 90.0));
    let bolt = smoothstep(0.012, 0.0, abs(uv.x - 0.5 - 0.15 * sin(uv.y * 23.0 + floor(t * 20.0) * 3.1) * fn2(vec2f(uv.y * 8.0, floor(t * 20.0)))));
    col = mix(col, vec3f(1.0, 0.97, 0.7), bolt * neg * A);
  } else if (m < 5.5 && m > 4.5) {   // speed lines rushing in from the edges
    let lines = step(0.72, fn2(vec2f(ang * 70.0, t * 22.0))) * smoothstep(0.32, 0.8, rad);
    col = mix(col, C, lines * fade * A * 0.85);
    col = mix(col, col * 0.75, smoothstep(0.4, 1.0, rad) * fade * A * 0.5);
  } else if (m < 6.5 && m > 5.5) {   // charm: a pink haze with soft glints
    let glint = step(0.985, fn2(uv * vec2f(60.0 * asp, 60.0) + floor(t * 6.0) * 7.0));
    col = mix(col, col * vec3f(1.15, 0.85, 1.0) + vec3f(0.2, 0.05, 0.12), fade * A);
    col += glint * fade * A * vec3f(1.0, 0.8, 0.9);
    col = mix(col, vec3f(1.0, 0.75, 0.88), smoothstep(0.45, 1.0, rad) * fade * A * 0.6);
  } else if (m > 6.5) {              // the battle starts: dark diagonal stripes close in, a white flash, and they open again
    let cover = 1.0 - abs(k * 2.0 - 1.0);
    let band = fract((uv.x * asp + uv.y) * 5.0 + (uv.x * 0.0));
    let shut = step(band, cover * 1.15);
    col = mix(col, vec3f(0.04, 0.05, 0.08), shut * A);
    col = mix(col, vec3f(1.0), smoothstep(0.42, 0.5, k) * (1.0 - smoothstep(0.5, 0.62, k)) * A);
  }
  // Cinematic bars while a battle is on.
  let bar = U.sfxB.w * 0.075;
  col = mix(col, vec3f(0.02, 0.02, 0.03), step(uv.y, bar) + step(1.0 - bar, uv.y));
  return col;
}
@vertex fn vs(@builtin(vertex_index) i : u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos : vec4f) -> @location(0) vec4f {
  let uv0 = pos.xy / U.viewport;
  // The camera lens splits colour slightly toward the edges.
  let c = uv0 - 0.5;
  let edge = c * dot(c, c) * U.lensAb * 40.0;
  let r = textureSampleLevel(sceneTex, samp, clamp(uv0 - edge, vec2f(0.0), vec2f(1.0)), 0.0).r;
  let gg = textureSampleLevel(sceneTex, samp, uv0, 0.0).g;
  let b = textureSampleLevel(sceneTex, samp, clamp(uv0 + edge, vec2f(0.0), vec2f(1.0)), 0.0).b;
  var col = vec3f(r, gg, b);
  // The hour's grade. A soft glow (morning) spreads bright areas into their surroundings.
  if (U.glow > 0.001) {
    var acc = vec3f(0.0);
    // The sample pattern turns from pixel to pixel: a fixed pattern would print faint copies of small bright things (a "!").
    let jit = fract(sin(dot(floor(uv0 * U.viewport), vec2f(12.9898, 78.233))) * 43758.5453);
    for (var k = 0; k < 10; k++) {
      let ang = f32(k) * 2.39996 + jit * 6.2832; let rad = 0.006 + 0.0035 * (f32(k) + jit);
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
  col = battleFx(col, uv0, l);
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
    for (const q of [a, b2, c, a, c, d]) out.push(...q[0], ...q[1], ...(CHRISTMAS ? [1, 1, 1, q[2], 0] : [0.95, 0.42, 0.58, -1, 0]));   // peppermint, or a gumdrop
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
// ---- Mesh kit for jointed parts: every vertex is position, normal, colour, and two shading values
// (st.x = -3 a plain shiny shell, -2 a glowing light, -1 plain matt).
function meshKit() {
  const out = [];
  const put = (p, n, c, st) => out.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], st[0], st[1]);
  const kit = {
    out,
    // An ellipsoid centred at c with radii r.
    blob(c, r, col, st = [-3, 0], U = 16, V = 10) {
      const P = (i, j) => { const u = i / U * Math.PI * 2, v = j / V * Math.PI - Math.PI / 2;
        const d = [Math.cos(v) * Math.cos(u), Math.sin(v), Math.cos(v) * Math.sin(u)];
        return [[c[0] + d[0] * r[0], c[1] + d[1] * r[1], c[2] + d[2] * r[2]], norm([d[0] / r[0], d[1] / r[1], d[2] / r[2]])]; };
      for (let i = 0; i < U; i++) for (let j = 0; j < V; j++) { const a = P(i, j), b2 = P(i + 1, j), cc = P(i + 1, j + 1), d = P(i, j + 1); for (const q of [a, b2, cc, a, cc, d]) put(q[0], q[1], col, st); }
    },
    // A solid of revolution around y: profile [[radius, y], ...] from bottom to top; colour by height.
    lathe(prof, colAt, st = [-3, 0], U = 24) {
      for (let k = 0; k < prof.length - 1; k++) {
        const [r0, y0] = prof[k], [r1, y1] = prof[k + 1];
        const dn = norm([y1 - y0, -(r1 - r0)]);   // outward normal in the profile plane
        for (let i = 0; i < U; i++) {
          const a0 = i / U * Math.PI * 2, a1 = (i + 1) / U * Math.PI * 2;
          const P = (r, y, a) => [Math.cos(a) * r, y, Math.sin(a) * r], N = (a) => [Math.cos(a) * dn[0], dn[1], Math.sin(a) * dn[0]];
          const c = colAt((y0 + y1) / 2);
          for (const [r, y, a] of [[r0, y0, a0], [r1, y1, a0], [r1, y1, a1], [r0, y0, a0], [r1, y1, a1], [r0, y0, a1]]) put(P(r, y, a), N(a), c, st);
        }
      }
    },
    // A box centred at c with half-sizes h, flat-shaded.
    box(c, h, col, st = [-3, 0]) {
      for (const [ax, sg] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]]) {
        const n = [0, 0, 0]; n[ax] = sg; const u = (ax + 1) % 3, v = (ax + 2) % 3;
        const P = (a, bb) => { const p = [...c]; p[ax] += sg * h[ax]; p[u] += a * h[u]; p[v] += bb * h[v]; return p; };
        for (const q of [P(-1, -1), P(1, -1), P(1, 1), P(-1, -1), P(1, 1), P(-1, 1)]) put(q, n, col, st);
      }
    },
    // A tapering tube along a list of points with matching radii.
    tube(pts, radii, col, st = [-3, 0], K = 10) {
      for (let k = 0; k < pts.length - 1; k++) {
        const p0 = pts[k], p1 = pts[k + 1];
        const ax = norm([p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]);
        const u = norm(cross(ax, Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), v = cross(ax, u);
        for (let i = 0; i < K; i++) {
          const a0 = i / K * Math.PI * 2, a1 = (i + 1) / K * Math.PI * 2;
          const N = (a) => [u[0] * Math.cos(a) + v[0] * Math.sin(a), u[1] * Math.cos(a) + v[1] * Math.sin(a), u[2] * Math.cos(a) + v[2] * Math.sin(a)];
          const P = (p, r, a) => { const n = N(a); return [p[0] + n[0] * r, p[1] + n[1] * r, p[2] + n[2] * r]; };
          for (const [p, r, a] of [[p0, radii[k], a0], [p1, radii[k + 1], a0], [p1, radii[k + 1], a1], [p0, radii[k], a0], [p1, radii[k + 1], a1], [p0, radii[k], a1]]) put(P(p, r, a), N(a), col, st);
        }
      }
    },
  };
  return kit;
}
// The guard shield is held on the left fist, its face out along the forearm, on a sprung hinge (sw).
const SHIELD = { grip: 0.33, rim: 0.215, gap: 0.015 };
function shieldLocal(p, r, sw) {
  return M4.mul(M4.T(-0.275, 0.44, 0), M4.mul(M4.RZ(-r), M4.mul(M4.RX(-p), M4.mul(M4.T(0, -SHIELD.grip, 0), M4.mul(M4.RX(sw), M4.RX(Math.PI))))));
}
// How deep the shield sinks into the helper's body, helmet or shoulder plates (metres; negative means clear).
const SHIELD_PTS = (() => { const o = []; for (let i = 0; i < 14; i++) for (const rr of [0.11, SHIELD.rim]) for (const y of [-0.03, 0.025]) { const a = i / 14 * Math.PI * 2; o.push([Math.cos(a) * rr, y, Math.sin(a) * rr]); } return o; })();
const BODY_PROF = [[0, 0.1], [0.15, 0.1], [0.23, 0.15], [0.27, 0.26], [0.275, 0.33], [0.26, 0.43], [0.2, 0.52], [0.1, 0.56], [0, 0.565]];
function shieldPen(p, r, sw, headYaw, headPitch, armor) {
  const M = shieldLocal(p, r, sw), g = SHIELD.gap, R = SHIELD.rim * armor + 0.03 + g; let worst = -1;
  {  // broad phase: the shield's bounding sphere against each shape's; if all are apart, it is clear by at least that much
    const cx = M[12], cy0 = M[13], cz = M[14];
    const dB = Math.max(Math.hypot(cx, cz) - 0.28, cy0 - 0.57, 0.1 - cy0) - R;
    const dH = Math.hypot(cx, cy0 - 0.79, cz) - 0.3 - R;
    const dP = Math.hypot(cx + 0.26, cy0 - 0.5, cz) - 0.15 - R;
    const clear = Math.min(dB, dH, dP); if (clear > 0) return -clear;
  }
  const cy = Math.cos(headYaw), sy = Math.sin(headYaw), cp = Math.cos(headPitch), sp = Math.sin(headPitch);
  const hx0 = 1 / (0.27 + g), hy0 = 1 / (0.24 + g), hz0 = 1 / (0.25 + g), pr = 0.14 * armor + g, py = 0.1 * armor + g, usePad = armor > 0.05;
  for (let n = 0; n < SHIELD_PTS.length; n++) {
    const v = SHIELD_PTS[n], vx = v[0] * armor, vy = v[1] * armor, vz = v[2] * armor;   // it shrinks as it folds away
    const qx = M[0] * vx + M[4] * vy + M[8] * vz + M[12], qy = M[1] * vx + M[5] * vy + M[9] * vz + M[13], qz = M[2] * vx + M[6] * vy + M[10] * vz + M[14];
    if (qy >= 0.1 && qy <= 0.565) for (let k = 0; k < BODY_PROF.length - 1; k++) { const r0 = BODY_PROF[k][0], y0 = BODY_PROF[k][1], r1 = BODY_PROF[k + 1][0], y1 = BODY_PROF[k + 1][1];
      if (qy >= y0 && qy <= y1 && y1 > y0) { const d = r0 + (r1 - r0) * (qy - y0) / (y1 - y0) + g - Math.sqrt(qx * qx + qz * qz); if (d > worst) worst = d; break; } }
    // into the head's frame: undo the neck's yaw, then its pitch
    const hy = qy - 0.56, x1 = cy * qx - sy * qz, z1 = sy * qx + cy * qz, y2 = cp * hy + sp * z1, z2 = -sp * hy + cp * z1;
    const dh = (1 - Math.sqrt((x1 * hx0) ** 2 + ((y2 - 0.23) * hy0) ** 2 + (z2 * hz0) ** 2)) * 0.24; if (dh > worst) worst = dh;
    if (usePad) { const dp = (1 - Math.sqrt(((qx + 0.26) / pr) ** 2 + ((qy - 0.5) / py) ** 2 + (qz / pr) ** 2)) * py; if (dp > worst) worst = dp; }
  }
  return worst;
}
// Move the arm the shortest way out of contact: step down the penetration gradient over pitch and roll,
// then let the hinge give if that is not enough. Returns the remaining depth (<= 0 when clear).
function shieldResolve(arm, h, armor) {
  const f = (p, r, sw) => shieldPen(p, r, sw, h.yaw, h.pitch, armor), e = 0.04;
  arm.p = Math.min(arm.p, 1.85 + (1 - armor) * 1.2);   // joint limit: a full-size shield can't be lifted over the helmet
  let pen = f(arm.p, arm.r, h.sw);
  for (let k = 0; k < 14 && pen > 0; k++) {
    const gp = f(arm.p + e, arm.r, h.sw) - f(arm.p - e, arm.r, h.sw), gr = f(arm.p, arm.r + e, h.sw) - f(arm.p, arm.r - e, h.sw), gl = Math.hypot(gp, gr);
    const st = Math.min(0.15, pen * 2.5 + 0.02);
    if (gl < 1e-6) arm.r += st; else { arm.p -= gp / gl * st; arm.r -= gr / gl * st; }
    pen = f(arm.p, arm.r, h.sw);
  }
  for (let k = 0; k < 8 && pen > 0; k++) { h.sw *= 0.6; pen = f(arm.p, arm.r, h.sw); }
  return pen;
}
// The robot helper, in parts, coloured by a style from styles.js. Units are metres; it faces +z.
// body: hover base to shoulders (pivot on the ground); head: pivot at the neck; eye: one eye at its centre;
// arm: pivot at the shoulder, hanging down.
function botMeshes(st) {
  const body = meshKit();
  body.lathe([[0, 0.1], [0.15, 0.1], [0.23, 0.15], [0.27, 0.26], [0.275, 0.33], [0.26, 0.43], [0.2, 0.52], [0.1, 0.56], [0, 0.565]],
    (y) => (y > 0.27 && y < 0.34) ? st.trim : st.body);
  body.tube([[0, 0.095, 0], [0, 0.1, 0]], [0.16, 0.16], st.eyes, [-2, 0], 20);            // thruster glow underneath
  body.blob([0, 0.09, 0], [0.13, 0.025, 0.13], st.eyes, [-2, 0]);
  body.blob([0, 0.41, 0.245], [0.045, 0.045, 0.03], st.bulb, [-2, 1.5]);                   // chest light
  for (const x of [-0.07, 0.07]) body.blob([x, 0.2, 0.235], [0.025, 0.025, 0.02], st.trim); // two buttons
  const head = meshKit();
  head.blob([0, 0.2, 0], [0.25, 0.2, 0.23], st.body, [-3, 0], 20, 12);
  head.blob([0, 0.2, 0.115], [0.2, 0.125, 0.13], st.visor, [-3, 0], 18, 10);              // visor
  for (const sx of [-1, 1]) {                                                               // pointed elf ears
    const ear = [[0.22 * sx, 0.2, -0.01], [0.32 * sx, 0.26, -0.03], [0.41 * sx, 0.34, -0.06], [0.46 * sx, 0.4, -0.08]];
    head.tube(ear, [0.07, 0.055, 0.03, 0.004], st.body);
  }
  const hat = meshKit();   // its own part, so it can fold away under the guard helmet
  hat.tube([[0, 0.335, 0], [0, 0.37, 0]], [0.215, 0.215], st.hatBand, [-1, 0], 22);        // hat band
  hat.blob([0, 0.355, 0], [0.225, 0.035, 0.225], st.hatBand, [-1, 0]);
  const hp = [], hr = [];
  for (let k = 0; k <= 24; k++) { const t = k / 24; hp.push([0, 0.37 + 0.42 * t - 0.12 * t * t, -0.34 * t * t]); hr.push(0.2 * (1 - t) + 0.012); }
  hat.tube(hp, hr, st.hat, [-1, 0], 16);                                                    // a long hat, flopping back
  hat.blob(hp[24], [0.06, 0.06, 0.06], st.bulb, [-2, 0.7]);                                 // its glowing bulb
  for (const sx of [-1, 1]) hat.tube([[0.1 * sx, 0.36, 0.13], [0.2 * sx, 0.355, 0.1]], [0.012, 0.012], st.hatBand, [-1, 0], 6);
  // Guard mode: a helmet with a crest, an amber visor bar, shoulder plates and a round shield.
  const helmet = meshKit();
  helmet.blob([0, 0.24, -0.01], [0.265, 0.2, 0.245], st.metal, [-3, 0], 22, 12);
  helmet.lathe([[0.27, 0.2], [0.275, 0.22], [0.27, 0.24]], () => st.trim, [-3, 0], 24);
  { const cp = [], cr = []; for (let k = 0; k <= 12; k++) { const a = -0.2 + k / 12 * 2.4; cp.push([0, 0.24 + Math.sin(a) * 0.22, Math.cos(a) * 0.24]); cr.push(0.03 + 0.015 * Math.sin(k / 12 * Math.PI)); }
    helmet.tube(cp, cr, st.trim, [-3, 0], 8); }
  helmet.blob([0, 0.47, 0], [0.035, 0.035, 0.035], [1, 0.3, 0.2], [-2, 0.2]);   // a beacon on top
  const visorBar = meshKit();
  visorBar.tube([[-0.16, 0.2, 0.235], [0.16, 0.2, 0.235]], [0.022, 0.022], [1, 0.55, 0.15], [-2, 1.1], 10);
  const pad = meshKit();
  pad.blob([0, 0, 0], [0.12, 0.075, 0.12], st.metal, [-3, 0], 14, 8);
  pad.lathe([[0.115, -0.01], [0.125, 0.0], [0.115, 0.012]], () => st.trim, [-3, 0], 16);
  const shield = meshKit();
  shield.lathe([[0, 0.02], [0.19, 0.0], [0.21, -0.01], [0.2, -0.025], [0, -0.03]], (y) => st.body, [-3, 0], 28);
  shield.lathe([[0.17, 0.012], [0.215, -0.005], [0.215, -0.02], [0.17, -0.02]], () => st.metal, [-3, 0], 28);
  shield.blob([0, 0.025, 0], [0.06, 0.02, 0.06], st.bulb, [-2, 0.4]);
  const eye = meshKit();
  eye.blob([0, 0, 0], [0.045, 0.06, 0.02], st.eyes, [-2, 0.3], 12, 8);
  const arm = meshKit();
  arm.blob([0, 0, 0], [0.055, 0.055, 0.055], st.body);
  arm.tube([[0, 0, 0], [0, -0.12, 0], [0, -0.23, 0]], [0.033, 0.03, 0.03], st.metal);
  arm.blob([0, -0.27, 0], [0.065, 0.06, 0.065], st.metal);
  arm.blob([0, -0.22, 0], [0.045, 0.02, 0.045], st.trim);                                     // a cuff
  const F = (k) => new Float32Array(k.out);
  return { body: F(body), head: F(head), eye: F(eye), arm: F(arm), hat: F(hat), helmet: F(helmet), visorBar: F(visorBar), pad: F(pad), shield: F(shield) };
}
// A feathered wing for the droplet (model units; its height is 1). Root at the origin; it spreads out
// along +x and up, and curls back (-z) toward the tips, so it has depth from every side.
function wingMesh(col) {
  const out = [], tip = col.map((v) => v * 0.5 + 0.5);
  const put = (p, n, c, u) => out.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], -4, u);
  const curl = (x, y) => -0.16 * (x * x + 0.3 * y * y);   // how far back the surface bends
  const feather = (ang, len, wid, lift) => {
    const dir = [Math.cos(ang), Math.sin(ang)], side = [-dir[1], dir[0]], N = 10;
    const P = (u, s) => { const w = wid * (1 - 0.55 * u * u) * (u > 0.85 ? Math.sqrt(Math.max(0, 1 - ((u - 0.85) / 0.15) ** 2)) : 1);
      const x = dir[0] * len * u + side[0] * w * s, y = dir[1] * len * u + side[1] * w * s + lift;
      return [x, y, curl(x, y) - 0.012 * Math.abs(s)]; };
    for (let k = 0; k < N; k++) {
      const u0 = k / N, u1 = (k + 1) / N, c0 = col.map((v, i) => v + (tip[i] - v) * u0), c1 = col.map((v, i) => v + (tip[i] - v) * u1);
      const q = [[P(u0, -1), c0, u0], [P(u1, -1), c1, u1], [P(u1, 1), c1, u1], [P(u0, -1), c0, u0], [P(u1, 1), c1, u1], [P(u0, 1), c0, u0]];
      const a = q[0][0], b2 = q[1][0], c = q[2][0];
      const cr = cross([b2[0] - a[0], b2[1] - a[1], b2[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
      const n = Math.hypot(...cr) > 1e-9 ? norm(cr) : [0, 0, 1];   // the rounded tip closes to a point
      for (const [pp, cc, u] of q) put(pp, n, cc, u);
      for (const [pp, cc, u] of q.slice().reverse()) put([pp[0], pp[1], pp[2] - 0.01], n.map((v) => -v), cc, u);   // the back face
    }
  };
  for (let k = 0; k < 6; k++) feather((70 - k * 19) * Math.PI / 180, 0.78 - k * 0.07, 0.075, 0.02 * k);
  for (let k = 0; k < 4; k++) feather((58 - k * 22) * Math.PI / 180, 0.4 - k * 0.04, 0.085, 0.06);   // coverts over the shoulder
  return new Float32Array(out);
}
// A little AA battery (the droplet keeps one handy for Sprig). Along y, about 0.3 long.
function batteryMesh() {
  const k = meshKit();
  k.lathe([[0, -0.15], [0.065, -0.15], [0.07, -0.14], [0.07, 0.12], [0.06, 0.13], [0, 0.13]], (y) => y > 0.07 ? [0.12, 0.13, 0.15] : y < -0.1 ? [0.75, 0.77, 0.8] : [0.25, 0.8, 0.42], [-3, 0], 18);
  k.lathe([[0, 0.13], [0.03, 0.13], [0.03, 0.16], [0, 0.165]], () => [0.95, 0.8, 0.35], [-3, 0], 12);
  for (const y of [-0.04, 0.02]) k.lathe([[0.071, y - 0.006], [0.071, y + 0.006]], () => [1, 1, 1], [-1, 0], 18);
  return new Float32Array(k.out);
}
// The rescue drone: a white pod with four ducted rotors, a beacon, and a winch with a three-pronged claw.
function droneMeshes() {
  const white = [0.93, 0.94, 0.96], orange = [1.0, 0.5, 0.12], dark = [0.2, 0.22, 0.25], metal = [0.6, 0.63, 0.67];
  const body = meshKit();
  body.blob([0, 0, 0], [0.3, 0.13, 0.3], white, [-3, 0], 24, 12);
  body.lathe([[0.295, -0.025], [0.31, 0.0], [0.295, 0.025]], () => orange, [-3, 0], 28);
  body.blob([0, 0.09, 0.03], [0.16, 0.09, 0.16], [0.35, 0.75, 0.95], [-3, 0], 18, 10);                    // a glass dome
  body.blob([0, 0.19, 0.03], [0.035, 0.035, 0.035], [1, 0.2, 0.15], [-2, 0]);                                // beacon
  body.tube([[0, -0.1, 0], [0, -0.2, 0]], [0.07, 0.06], dark, [-3, 0], 14);                                  // the winch
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const tx = sx * 0.44, tz = sz * 0.44;
    body.tube([[sx * 0.2, 0, sz * 0.2], [tx, 0.02, tz]], [0.035, 0.03], white, [-3, 0], 8);
  }
  // A duct round each rotor at the arm tips (lathe builds round the origin, so its vertices are moved there).
  const out = body.out, duct = meshKit(); duct.lathe([[0.19, -0.035], [0.225, -0.035], [0.225, 0.045], [0.19, 0.045], [0.19, -0.035]], () => orange, [-3, 0], 24);
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) for (let i = 0; i < duct.out.length; i += 11) {
    out.push(duct.out[i] + sx * 0.44, duct.out[i + 1] + 0.02, duct.out[i + 2] + sz * 0.44, ...duct.out.slice(i + 3, i + 11));
  }
  for (const [x, c] of [[-0.31, [0.2, 1, 0.3]], [0.31, [1, 0.25, 0.2]]]) body.blob([x, 0, 0.05], [0.025, 0.025, 0.025], c, [-2, 0]);   // running lights
  const rotor = meshKit();
  rotor.blob([0, 0, 0], [0.19, 0.008, 0.03], [0.82, 0.84, 0.88], [-3, 0], 10, 4); rotor.blob([0, 0, 0], [0.03, 0.008, 0.19], [0.82, 0.84, 0.88], [-3, 0], 10, 4);
  rotor.blob([0, 0.01, 0], [0.03, 0.02, 0.03], dark, [-3, 0], 8, 4);
  const cable = meshKit(); cable.tube([[0, 0, 0], [0, -1, 0]], [0.012, 0.012], dark, [-3, 0], 6);
  const claw = meshKit(); claw.blob([0, -0.03, 0], [0.065, 0.045, 0.065], metal, [-3, 0], 14, 8); claw.lathe([[0.06, -0.07], [0.075, -0.06], [0.06, -0.05]], () => orange, [-3, 0], 16);
  const prong = meshKit(); prong.tube([[0, 0, 0], [0.05, -0.05, 0], [0.065, -0.13, 0], [0.03, -0.19, 0]], [0.016, 0.015, 0.013, 0.01], metal, [-3, 0], 6);
  const F = (k) => new Float32Array(k.out);
  return { droneBody: F(body), rotor: F(rotor), cable: F(cable), claw: F(claw), prong: F(prong) };
}
// The toy box and its toys. Each is centred on its middle (the box and the telescope stand on their base).
const BLOCK_COLS = [[0.86, 0.2, 0.22], [0.98, 0.78, 0.2], [0.25, 0.5, 0.9], [0.3, 0.75, 0.38]];
// The droplet's manifestations: a halo, an ice crown, two springy antennae, a little rainbow, flowers, fireflies.
function formMeshes() {
  const F = (k) => new Float32Array(k.out), o = {}, glow = [-2, 0], ring = (r, y = 0, n = 32) => Array.from({ length: n + 1 }, (_, i) => [Math.cos(i / n * Math.PI * 2) * r, y, Math.sin(i / n * Math.PI * 2) * r]);
  const halo = meshKit(); halo.tube(ring(0.25), new Array(33).fill(0.034), [1.0, 0.86, 0.42], glow, 8); o.halo = F(halo);
  const crown = meshKit(), ice = [0.78, 0.93, 1.0];
  crown.tube(ring(0.11, 0.0, 24), new Array(25).fill(0.018), [0.55, 0.75, 0.95], glow, 6);
  for (let i = 0; i < 7; i++) { const a = i / 7 * Math.PI * 2, h = i % 2 ? 0.11 : 0.19, x = Math.cos(a) * 0.11, z = Math.sin(a) * 0.11;
    crown.tube([[x, 0, z], [x * 1.15, h * 0.55, z * 1.15], [x * 1.25, h, z * 1.25]], [0.03, 0.018, 0.002], i % 2 ? [0.66, 0.86, 1] : ice, glow, 6); }
  crown.blob([0, 0.06, 0.12], [0.025, 0.025, 0.012], [0.55, 0.85, 1], glow);   // a glinting gem at the front
  o.crown = F(crown);
  const ant = meshKit(); ant.tube([[0, 0, 0], [0.01, 0.08, 0], [0.03, 0.16, 0], [0.035, 0.22, 0]], [0.012, 0.01, 0.009, 0.008], [1.0, 0.55, 0.78], [-3, 0], 6);
  ant.blob([0.035, 0.25, 0], [0.04, 0.04, 0.04], [1.0, 0.85, 0.35], glow); o.antenna = F(ant);
  const rb = meshKit(); [[0.95, 0.3, 0.3], [1.0, 0.62, 0.25], [1.0, 0.9, 0.35], [0.4, 0.85, 0.45], [0.35, 0.6, 1.0], [0.62, 0.42, 0.95]].forEach((c, k) => {
    const r = 0.32 - k * 0.022; rb.tube(Array.from({ length: 19 }, (_, i) => [Math.cos(i / 18 * Math.PI) * r, Math.sin(i / 18 * Math.PI) * r, 0]), new Array(19).fill(0.012), c, glow, 6); });
  rb.blob([0.33, 0, 0], [0.06, 0.035, 0.05], [1, 1, 1], [-1, 0]); rb.blob([-0.33, 0, 0], [0.06, 0.035, 0.05], [1, 1, 1], [-1, 0]);   // a cloud puff at each foot
  o.rainbow = F(rb);
  [[1.0, 0.55, 0.72], [1.0, 0.95, 0.75], [0.72, 0.6, 1.0]].forEach((pc, n) => { const f = meshKit();
    f.tube([[0, 0, 0], [0.008, 0.06, 0], [0, 0.12, 0]], [0.008, 0.007, 0.006], [0.25, 0.6, 0.25], [-1, 0], 5);
    f.blob([0.03, 0.05, 0], [0.03, 0.008, 0.014], [0.3, 0.65, 0.3], [-1, 0], 8, 4);
    for (let i = 0; i < 5; i++) { const a = i / 5 * Math.PI * 2; f.blob([Math.cos(a) * 0.032, 0.125, Math.sin(a) * 0.032], [0.026, 0.009, 0.026], pc, [-1, 0], 8, 5); }
    f.blob([0, 0.132, 0], [0.016, 0.012, 0.016], [1.0, 0.82, 0.25], [-1, 0], 8, 5); o['flower' + n] = F(f); });
  // The emote bead: a little bead of water that floats over its head, and the shapes it turns into.
  const bead = meshKit(); bead.blob([0, 0, 0], [0.06, 0.06, 0.06], [0.62, 0.86, 1.0], [-2, 0], 14, 10); bead.blob([-0.018, 0.022, 0.04], [0.016, 0.012, 0.01], [1, 1, 1], [-2, 0], 8, 5); o.bead = F(bead);
  const heart = meshKit(), pink = [1.0, 0.42, 0.6];
  heart.blob([-0.033, 0.02, 0], [0.042, 0.042, 0.03], pink, [-2, 0], 12, 8); heart.blob([0.033, 0.02, 0], [0.042, 0.042, 0.03], pink, [-2, 0], 12, 8);
  heart.tube([[0, 0.02, 0], [0, -0.075, 0]], [0.06, 0.004], pink, [-2, 0], 12); o.beadHeart = F(heart);
  const bang = meshKit(), amber = [1.0, 0.78, 0.25]; bang.tube([[0, 0.09, 0], [0, -0.01, 0]], [0.026, 0.012], amber, [-2, 0], 10); bang.blob([0, -0.055, 0], [0.02, 0.02, 0.02], amber, [-2, 0], 10, 6); o.beadBang = F(bang);
  const qm = meshKit(), qc = [0.6, 0.85, 1.0], qp = Array.from({ length: 14 }, (_, i) => { const a = Math.PI * (1.0 - i / 13 * 1.45); return [Math.cos(a) * 0.04, 0.05 + Math.sin(a) * 0.04, 0]; });
  qp.push([0.0, -0.01, 0]); qm.tube(qp, qp.map(() => 0.013), qc, [-2, 0], 8); qm.blob([0, -0.05, 0], [0.018, 0.018, 0.018], qc, [-2, 0], 10, 6); o.beadQ = F(qm);
  const sw = meshKit(), spts = Array.from({ length: 30 }, (_, i) => { const a = i / 29 * Math.PI * 3.4, r = 0.012 + i / 29 * 0.05; return [Math.cos(a) * r, Math.sin(a) * r, 0]; });
  sw.tube(spts, spts.map((_, i) => 0.006 + i / 29 * 0.008), [0.62, 0.55, 0.85], [-2, 0], 6); o.beadSwirl = F(sw);
  const ff = meshKit(); ff.blob([0, 0, 0], [0.04, 0.04, 0.04], [1.0, 0.92, 0.5], glow, 8, 6); o.firefly = F(ff);
  // Impish: little pointed horns and an arrow-tipped tail (shiny, dark plum).
  const ih = meshKit(), plum = [0.32, 0.08, 0.4];
  ih.tube([[0, -0.02, 0], [0.008, 0.06, 0], [0.03, 0.13, 0]], [0.038, 0.022, 0.002], plum, [-3, 0], 10); o.impHorn = F(ih);
  const tl = meshKit(), tp = [[0, 0, 0], [0, 0.015, -0.1], [0, 0.07, -0.19], [0, 0.16, -0.23], [0, 0.24, -0.2]];
  tl.tube(tp, [0.026, 0.022, 0.018, 0.015, 0.013], [0.42, 0.12, 0.52], [-3, 0], 8);
  tl.tube([[0, 0.225, -0.21], [0, 0.27, -0.185], [0, 0.32, -0.16]], [0.002, 0.055, 0.001], [0.78, 0.14, 0.34], [-3, 0], 4); o.tail = F(tl);
  // Stormy: its own little rain cloud, and a lightning bolt it sometimes throws.
  const cl = meshKit(), cg = [0.4, 0.43, 0.5], cd = [0.3, 0.32, 0.38];
  for (const [x, y, z, r, c] of [[0, 0, 0, 0.16, cg], [-0.15, -0.025, 0.01, 0.12, cd], [0.15, -0.03, 0, 0.12, cd], [0.05, 0.08, 0.02, 0.11, cg], [-0.07, 0.06, -0.05, 0.1, cg], [0.02, -0.05, 0.08, 0.1, cd]])
    cl.blob([x, y, z], [r * 1.1, r * 0.8, r], c, [-1, 0], 12, 8);
  o.cloud = F(cl);
  const bl = meshKit(); bl.tube([[0, 0, 0], [0.05, -0.12, 0], [-0.03, -0.21, 0], [0.04, -0.34, 0], [-0.01, -0.46, 0]], [0.022, 0.018, 0.014, 0.01, 0.004], [1.0, 0.95, 0.55], glow, 6); o.bolt = F(bl);
  return o;
}
function toyMeshes() {
  const F = (k) => new Float32Array(k.out), o = {};
  const red = [0.72, 0.13, 0.15], gold = [0.96, 0.76, 0.3], wood = [0.36, 0.22, 0.13], inside = [0.22, 0.13, 0.08];
  // The chest: four walls and a floor, so it is hollow when the lid is up; gold bands; a star on the front.
  const box = meshKit(), W = 0.52, D = 0.34, H = 0.44, t = 0.035;
  box.box([0, 0.03, 0], [W + 0.02, 0.03, D + 0.02], wood);
  box.box([0, H / 2, D - t], [W, H / 2, t], red); box.box([0, H / 2, -D + t], [W, H / 2, t], red);
  box.box([W - t, H / 2, 0], [t, H / 2, D], red); box.box([-W + t, H / 2, 0], [t, H / 2, D], red);
  box.box([0, 0.07, 0], [W - t, 0.01, D - t], inside);
  for (const x of [-0.33, 0.33]) box.box([x, H / 2, 0], [0.035, H / 2 + 0.004, D + 0.006], gold);
  box.blob([0, 0.24, D + 0.006], [0.075, 0.075, 0.012], gold, [-2, 0.3]);
  o.toyBox = F(box);
  // The lid, hinged at its back edge (its origin), lying along +z.
  const lid = meshKit();
  lid.box([0, 0.04, D], [W + 0.015, 0.04, D + 0.015], red);
  lid.blob([0, 0.08, D], [W, 0.06, D], red, [-3, 0], 20, 8);
  for (const x of [-0.33, 0.33]) lid.box([x, 0.06, D], [0.035, 0.065, D + 0.02], gold);
  lid.blob([0, 0.14, D], [0.09, 0.05, 0.06], [0.2, 0.62, 0.3]); for (const sx of [-1, 1]) lid.blob([0.11 * sx, 0.14, D], [0.08, 0.035, 0.05], [0.2, 0.62, 0.3]);   // a green bow
  o.boxLid = F(lid);
  // A beach ball: coloured bands, so you can see it roll.
  const ball = meshKit(), bandC = [[0.95, 0.95, 0.95], [0.9, 0.18, 0.2], [0.98, 0.8, 0.2], [0.25, 0.5, 0.9], [0.3, 0.75, 0.4], [0.95, 0.95, 0.95]], R = 0.17, prof = [];
  for (let i = 0; i <= 16; i++) { const a = -Math.PI / 2 + i / 16 * Math.PI; prof.push([Math.cos(a) * R + 1e-4, Math.sin(a) * R]); }
  ball.lathe(prof, (y) => bandC[Math.min(5, Math.floor((y / R + 1) / 2 * 6))], [-3, 0], 20);
  o.ball = F(ball);
  // Wooden blocks: a cube with a lighter raised square on each face.
  BLOCK_COLS.forEach((c, i) => { const k = meshKit(), lt = c.map((v) => v * 0.6 + 0.4);
    k.box([0, 0, 0], [0.12, 0.12, 0.12], c); k.box([0, 0, 0], [0.085, 0.085, 0.125], lt); k.box([0, 0, 0], [0.125, 0.085, 0.085], lt); k.box([0, 0, 0], [0.085, 0.125, 0.085], lt);
    o['block' + i] = F(k); });
  // A spinning top: striped, with a little handle.
  const top = meshKit(), tp = [[0.001, -0.135], [0.03, -0.115], [0.13, -0.035], [0.15, -0.005], [0.13, 0.025], [0.04, 0.045], [0.022, 0.06], [0.022, 0.125], [0.001, 0.135]];
  top.lathe(tp, (y) => y > 0.05 ? gold : Math.floor((y + 0.135) / 0.035) % 2 ? [0.95, 0.95, 0.95] : [0.85, 0.15, 0.2], [-3, 0], 22);
  o.top = F(top);
  // A bubble wand: a stick and a ring.
  const wand = meshKit(); wand.tube([[0, -0.18, 0], [0, 0.1, 0]], [0.012, 0.012], [0.95, 0.5, 0.7], [-3, 0], 8);
  { const pts = [], rr = []; for (let i = 0; i <= 18; i++) { const a = i / 18 * Math.PI * 2; pts.push([Math.sin(a) * 0.065, 0.165 + Math.cos(a) * 0.065, 0]); rr.push(0.012); } wand.tube(pts, rr, [0.6, 0.85, 1], [-3, 0], 6); }
  o.wand = F(wand);
  // A little telescope on a tripod, pointing up and forward (+z).
  const sc = meshKit(), navy = [0.16, 0.22, 0.45];
  for (let i = 0; i < 3; i++) { const a = i / 3 * Math.PI * 2 + 0.5; sc.tube([[0, 0.42, 0], [Math.sin(a) * 0.24, 0, Math.cos(a) * 0.24]], [0.014, 0.012], wood, [-3, 0], 6); }
  sc.tube([[0, 0.34, -0.24], [0, 0.48, 0.0], [0, 0.6, 0.24]], [0.04, 0.05, 0.066], navy, [-3, 0], 14);
  for (const [y, z] of [[0.48, 0.0], [0.585, 0.21]]) sc.tube([[0, y - 0.006, z - 0.012], [0, y + 0.006, z + 0.012]], [0.07, 0.07], gold, [-3, 0], 14);
  sc.blob([0, 0.61, 0.255], [0.055, 0.055, 0.02], [0.6, 0.8, 1], [-2, 0.2]);
  o.scope = F(sc);
  // Snow: a ball (unit radius), and the snowman's face, hat and twig arms, in the head's unit size.
  const snow = meshKit(); snow.blob([0, 0, 0], [1, 1, 1], [0.96, 0.97, 1.0], [-1, 1], 18, 12); o.snowBall = F(snow);
  const face = meshKit(), coal = [0.08, 0.08, 0.1];
  for (const sx of [-1, 1]) face.blob([0.32 * sx, 0.28, 0.88], [0.11, 0.11, 0.07], coal);
  face.tube([[0, 0.04, 0.93], [0, 0.0, 1.25], [0, -0.03, 1.6]], [0.13, 0.08, 0.015], [1, 0.5, 0.1], [-3, 0], 10);
  for (let i = 0; i < 5; i++) { const a = -0.55 + i * 0.275; face.blob([Math.sin(a) * 0.62, -0.34 - Math.cos(a) * 0.12, Math.cos(a) * 0.72], [0.06, 0.06, 0.05], coal); }
  face.lathe([[0.62, 0.78], [0.62, 0.84], [0.42, 0.84], [0.42, 1.5], [0.001, 1.5]], (y) => y < 0.95 ? [0.75, 0.12, 0.15] : [0.1, 0.1, 0.12], [-3, 0], 18);   // a top hat
  o.snowFace = F(face);
  const arm = meshKit(); arm.tube([[0, 0, 0], [0.5, 0.18, 0], [1.0, 0.42, 0]], [0.05, 0.04, 0.025], wood, [-3, 0], 6); arm.tube([[0.62, 0.22, 0], [0.82, 0.48, 0]], [0.03, 0.015], wood, [-3, 0], 5);
  o.twig = F(arm);
  return o;
}
// A devil horn for the droplet: base at the origin, curling out and up (in the droplet's model units).
function hornMesh() {
  const k = meshKit(), pts = [], rad = [];
  for (let i = 0; i <= 8; i++) { const t = i / 8; pts.push([0.05 * t + 0.03 * t * t, 0.2 * t, 0.02 * t]); rad.push(0.055 * (1 - t) + 0.004); }
  k.tube(pts, rad, [0.85, 0.12, 0.14]);
  return new Float32Array(k.out);
}
// Sprig's charging station, in the back left corner of the plaza (the nest has the back right).
// yaw turns it so its post is at the back and the pad faces the camera.
const STATION = { x: -4.2, z: -4.1, r: 0.62, yaw: 0.11 };
function stationMesh(st) {
  const k = meshKit(), dark = [0.28, 0.31, 0.34];
  k.lathe([[0, 0], [0.62, 0], [0.62, 0.05], [0.56, 0.085], [0, 0.085]], () => dark, [-3, 0], 32);              // the pad
  k.lathe([[0.4, 0.086], [0.47, 0.086], [0.47, 0.095], [0.4, 0.095]], () => st.eyes, [-2, 0], 32);              // its glowing ring
  k.lathe([[0, 0.087], [0.14, 0.087], [0.14, 0.092], [0, 0.092]], () => st.body, [-3, 0], 20);                 // the centre spot
  k.tube([[0, 0.05, -0.56], [0, 0.85, -0.56]], [0.07, 0.06], st.body, [-3, 0], 14);                              // the post
  k.blob([0, 0.88, -0.56], [0.11, 0.11, 0.11], st.trim);
  k.blob([0, 0.88, -0.48], [0.055, 0.055, 0.04], st.bulb, [-2, 0]);                                              // its charge light
  k.tube([[0, 0.55, -0.5], [0, 0.55, -0.42]], [0.05, 0.05], st.eyes, [-2, 0], 10);                               // a plug socket
  for (const [x, y] of [[-0.02, 0.33], [0.03, 0.25], [-0.01, 0.25], [0.02, 0.17]]) k.blob([x, y, -0.495], [0.02, 0.035, 0.01], st.bulb, [-2, 0]);   // a bolt
  return new Float32Array(k.out);
}
// Where the tree stands on the plaza, and its fence's radius: nothing goes inside.
const TREE = { x: -0.6, z: -4.6, fence: 1.6, on: CHRISTMAS };   // the Christmas tree's spot (empty without Christmas)
// The droplet's toy box: a chest on the left of the plaza, its front turned toward the camera.
const TOYBOX = { x: -4.7, z: 0.9, r: 0.62, yaw: 0.75 };
// The tree's fence as an obstacle list (empty when there is no tree), grown by m.
const treeOb = (m) => TREE.on ? [{ x: TREE.x, z: TREE.z, r: TREE.fence + m }] : [];
const outsideTree = (x, z, m = 0) => !TREE.on || Math.hypot(x - TREE.x, z - TREE.z) > TREE.fence + m;
function pushOutOfTree(x, z, m) {
  if (!TREE.on) return [x, z];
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
  for (const [x0, z0, H0, yaw] of CHRISTMAS ? CFG.candyCanes : []) {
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
  const sceneU = device.createBuffer({ size: 656, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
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
  // One copy of the scene uniforms per split-off drop (each is written once per frame, so each needs its own).
  const twinBufs = [0, 1, 2].map(() => { const u = device.createBuffer({ size: 656, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    return { u, bg: device.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: { buffer: waveU } }] }) }; });
  const su2 = new Float32Array(164);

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
  const partMod = device.createShaderModule({ code: WGSL_PART });
  const partPipe = device.createRenderPipeline({ layout: sceneLayout,
    vertex: { module: partMod, entryPoint: 'vsMat', buffers: [
      { arrayStride: 44, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x3' }, { shaderLocation: 3, offset: 36, format: 'float32x2' }] },
      { arrayStride: 64, stepMode: 'instance', attributes: [0, 1, 2, 3].map((k) => ({ shaderLocation: 4 + k, offset: k * 16, format: 'float32x4' })) }] },
    fragment: { module: partMod, entryPoint: 'fs', targets: [{ format: SC_FMT }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' }, depthStencil: ds, multisample: ms });
  const grassMod = device.createShaderModule({ code: WGSL_GRASS });
  const grassPipe = device.createRenderPipeline({ layout: sceneLayout,
    vertex: { module: grassMod, entryPoint: 'vs', buffers: [{ arrayStride: 16, stepMode: 'instance', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }] }] },
    fragment: { module: grassMod, entryPoint: 'fs', targets: [{ format: SC_FMT }] },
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
  // Grass tufts: scattered over the plaza, but not in the snow, the tree's fence or the nest.
  const tufts = [];
  { const r = mulberry32(5), m = CFG.plaza - 0.3;
    for (let k = 0; tufts.length < 2600 * 4 && k < 20000; k++) {
      const x = (r() * 2 - 1) * m, z = (r() * 2 - 1) * m;
      if (SNOW_PATCHES.some(([sx, sz, sr]) => Math.hypot(x - sx, z - sz) < sr * 0.98)) continue;
      if (!outsideTree(x, z, 0.12) || Math.hypot(x - NEST.x, z - NEST.z) < NEST.r + 0.05 || Math.hypot(x - STATION.x, z - STATION.z) < STATION.r + 0.05) continue;
      tufts.push(x, z, 0.09 + r() * 0.13, r());
    } }
  const tuftN = tufts.length / 4, tuftV = upload(new Float32Array(tufts), GPUBufferUsage.VERTEX);
  // The helper's parts and the droplet's horns, placed by matrices each frame (up to 12 at once).
  const hornV = upload(hornMesh(), GPUBufferUsage.VERTEX), hornN = hornMesh().length / 11;
  const battV = upload(batteryMesh(), GPUBufferUsage.VERTEX), battN = batteryMesh().length / 11;
  const xtraV = Object.fromEntries(Object.entries({ ...droneMeshes(), ...toyMeshes(), ...formMeshes() }).map(([k, a]) => [k, [upload(a, GPUBufferUsage.VERTEX), a.length / 11]]));
  let wingV, wingN;
  function buildWing() { const m = wingMesh(STYLE.drop().wings.map((v) => v * 0.95)); if (wingV) wingV.destroy(); wingV = upload(m, GPUBufferUsage.VERTEX); wingN = m.length / 11; }
  buildWing();
  let botM, botV;
  function buildBot() {
    botM = botMeshes(STYLE.helper());
    for (const v of Object.values(botV || {})) v.destroy();
    botM.station = stationMesh(STYLE.helper());
    botV = Object.fromEntries(Object.entries(botM).map(([k, a]) => [k, upload(a, GPUBufferUsage.VERTEX)]));
  }
  buildBot();
  const partInst = new Float32Array(96 * 16), partIB = device.createBuffer({ size: partInst.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const MAXP = 8, MAXF = 4, MAXFX = 280;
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

  // Composite: grade, glow, frost and grain onto the screen
  const compMod = device.createShaderModule({ code: WGSL_COMPOSITE });
  const compPipe = device.createRenderPipeline({ layout: 'auto',
    vertex: { module: compMod, entryPoint: 'vs' }, fragment: { module: compMod, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' } });
  const compU = device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  let dpr = 1, msaaTex, depthTex, sceneTex, compBg;
  function build() {
    dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(innerWidth * dpr)), chh = Math.max(1, Math.round(innerHeight * dpr));
    if (canvas.width === cw && canvas.height === chh && sceneTex) return;
    canvas.width = cw; canvas.height = chh;
    for (const t of [msaaTex, depthTex, sceneTex]) t?.destroy();
    const scale = CFG.renderScale || (dpr >= 2 ? 0.62 : 0.8);
    const rw = Math.max(1, Math.round(cw * scale)), rh = Math.max(1, Math.round(chh * scale));
    msaaTex = device.createTexture({ size: [rw, rh], format: SC_FMT, sampleCount: MSAA, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    depthTex = device.createTexture({ size: [rw, rh], format: 'depth24plus', sampleCount: MSAA, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    sceneTex = device.createTexture({ size: [rw, rh], format: SC_FMT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    compBg = device.createBindGroup({ layout: compPipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: compU } }, { binding: 1, resource: sceneTex.createView() },
      { binding: 4, resource: sampler }] });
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
  function skyPointer() {
    const o = ptr.inside ? orbAt(ptr.x, ptr.y) : null;
    sky.hover = o ? o.name : null;
  }
  let onOrb = null;
  function skyClick(x, y) {
    const o = orbAt(x, y); if (!o) return false;
    if (o.name === 'sun') sky.sunGlow = 1.4; else sky.moonGlow = 1.4;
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
    const d = tod.cur.dream; if (d < 0.05 || window.__still) { frostT0 = clock; return 0; }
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
    if (window.__still) { const S = window.__still; yaw = S.yaw; rad = S.rad; h = S.h; T = S.T; }   // the still picture's fixed framing (tools/make-heic)
    if (SFX.bars > 0.01) {   // during a battle the camera leans in on the arena
      const k = SFX.bars;
      T = [T[0] + (0.6 - T[0]) * k * 0.7, T[1], T[2] + (0.3 - T[2]) * k * 0.7]; rad *= 1 - 0.22 * k; h -= 0.5 * k;
    }
    cam.pos = [T[0] + Math.sin(yaw) * rad, h, T[2] + Math.cos(yaw) * rad];
    const sh = SFX.shake * 0.12;   // battle hits shake the camera
    const at = [T[0] + sh * Math.sin(t * 61), T[1] + sh * Math.sin(t * 53 + 1), T[2] + sh * Math.cos(t * 47)];
    cam.asp = innerWidth / innerHeight;
    const fov = CFG.fovY * (1 - 0.07 * SFX.punch) * Math.PI / 180;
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
    sy: 1, svy: 0, syT: 1, leanX: 0, leanZ: 0, expr: 0, gazeU: 0, gazeV: 0, gazeTU: 0, gazeTV: 0, mouth: 0.3, mouthT: 0.3, scale: 1, scaleT: 1, moodAt: 3, blink: 1, blinkAt: 2, act: null, swim: false, exprCur: 0, exprPrev: 0, exprK: 1, lxS: 0, lzS: 0, freeze: -1 };
  const ripples = [{ x: 0, z: 0, t0: -99, a: 0 }, { x: 0, z: 0, t0: -99, a: 0 }];
  let ripIdx = 0;
  function splash(x, z, a) { ripples[ripIdx] = { x, z, t0: clock, a }; ripIdx = 1 - ripIdx; }
  function faceCamera() { return Math.atan2(cam.pos[0] - b.x, cam.pos[2] - b.z); }
  function hop(tx, tz, big = false) {   // start a hop toward (tx, tz); returns false if airborne
    if (b.air || b.crouch > 0) return false;
    b.hopGoal = [tx, tz]; b.lastHopAt = clock;
    const obs = dropNavObs();
    [tx, tz] = settle(tx, tz, obs, BOUND_D);   // stay on the plaza, out of the tree's fence and the toy box
    [tx, tz] = clearOfBot(tx, tz);   // and never onto the helper or its station
    [tx, tz] = settle(tx, tz, obs, BOUND_D);
    [tx, tz] = navStep(b.x, b.z, tx, tz, obs, BOUND_D, navD);   // round anything in the way, never into it
    let dx = tx - b.x, dz = tz - b.z; const d = Math.hypot(dx, dz);
    const lim = (big ? 3.4 : CFG.maxHop) * (1 + 0.35 * b.form.sugar) * (1 - 0.25 * b.form.cube);
    if (d > lim) { dx *= lim / d; dz *= lim / d; }
    [dx, dz] = aroundBot(dx, dz);   // go around the helper, never over or through it
    b.crouch = 0.14; b.syT = 0.72;
    b.pending = { dx, dz, big };
    if (d > 0.05) b.yawT = Math.atan2(dx, dz);
    return true;
  }
  function launch() {
    const { dx, dz, big } = b.pending; b.pending = null;
    b.landAt = [b.x + dx, b.z + dz];
    const T = big ? 0.85 : CFG.hopTime;
    const gy = groundAt(b.x + dx, b.z + dz, clock + T);
    b.vx = dx / T; b.vz = dz / T; b.vy = (gy - b.y) / T + G * T / 2;
    b.air = true; b.syT = 1;
    b.svy += 3.5;   // stretch on take-off
    if (b.swim) splash(b.x, b.z, 0.08);
  }
  function physics(dt) {
    if (!b.carried) {
    if (b.crouch > 0) { b.crouch -= dt; if (b.crouch <= 0 && b.pending) launch(); }
    if (b.air) {
      b.vy -= G * dt;
      b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
      if (!outsideTree(b.x, b.z, 0.72)) {   // the fence stops it: slide around it, never through
        [b.x, b.z] = settle(b.x, b.z, dropObs(), BOUND_D);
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
    // Sprig's corner: eased out at walking pace, never snapped.
    if (inChargeZone(b.x, b.z) && !b.carried) {
      const dx = b.x - STATION.x, dz = b.z - STATION.z, d = Math.hypot(dx, dz) || 1, out = Math.min(CHARGE_ZONE - d, 1.6 * dt);
      b.x += dx / d * out; b.z += dz / d * out;
      const vn = (b.vx * dx + b.vz * dz) / d; if (vn < 0) { b.vx -= vn * dx / d; b.vz -= vn * dz / d; }
    }
    // The invisible fence (and the obstacles): whatever pushed it, it ends up on the plaza and outside them.
    if (!b.allowWater && !b.carried) {
      const [nx, nz] = settle(b.x, b.z, [...dropObs(), ...sleepers(D_RAD * b.scale)], BOUND_D);
      if (nx !== b.x || nz !== b.z) {
        const ex = nx - b.x, ez = nz - b.z, el = Math.hypot(ex, ez) || 1, vn = (b.vx * ex + b.vz * ez) / el;
        if (vn < 0) { b.vx -= vn * ex / el; b.vz -= vn * ez / el; }   // the push stops motion into the fence, not along it
        b.x = nx; b.z = nz;
      }
    }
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
  const pet = { hunger: 0.35, happy: 0.75, health: 1, energy: 0.8, born: Date.now(), poops: [], foods: [], fx: [], nextPoop: 0, saveAt: 0 };
  const spot = (m = 1) => { for (;;) { const s = [rnd(-P + m, P - m), rnd(-P + m, P - m)]; if (outsideTree(s[0], s[1], 0.5) && Math.hypot(s[0] - NEST.x, s[1] - NEST.z) > NEST.r + 0.5 && Math.hypot(s[0] - STATION.x, s[1] - STATION.z) > STATION.r + 0.6) return s; } };
  function addFx(kind, x, y, z, n, spread, size, rise, dur) {
    for (let i = 0; i < n; i++) pet.fx.push({ kind, x: x + rnd(-spread, spread), y: y + rnd(-spread, spread) * 0.5, z: z + rnd(-spread, spread), size: size * rnd(0.7, 1.2), rise: rise * rnd(0.7, 1.3), dur: dur * rnd(0.8, 1.2), t0: clock + rnd(0, 0.25) });
  }
  function addPoop(x, z) {
    if (pet.poops.length >= 6) return;
    // Never where it would be hidden or out of reach: not in the nest, under the tree, the station or the toy box, nor off the edge.
    [x, z] = settle(x, z, [...treeOb(0.35), { x: NEST.x, z: NEST.z, r: NEST.r + 0.3 }, { x: STATION.x, z: STATION.z, r: STATION.r + 0.3 },
      { x: TOYBOX.x, z: TOYBOX.z, r: TOYBOX.r + 0.3 }], P - 0.9);
    pet.poops.push({ x, z, t0: clock, clean: -1, s: rnd(0.85, 1.15), yaw: rnd(0, 6.28) });
  }
  function petTick(dt) {
    const h = dt / 3600;
    const dirty = pet.poops.filter((p) => p.clean < 0).length;
    pet.hunger = clamp(pet.hunger + h / 4, 0, 1);                       // empty to starving in about 4 hours
    pet.happy = clamp(pet.happy - h * (1 / 10 + 0.06 * dirty + (pet.hunger > 0.8 ? 0.15 : 0) + (pet.health < 0.4 ? 0.2 : 0)), 0, 1);
    // Energy: a long day's play drains it, and sleep in the nest fills it again.
    pet.energy = clamp(pet.energy + (asleep() ? dt / 90 : -dt / (25 * 60) * (b.air ? 1.5 : 1)), 0, 1);
    // Health drifts toward what its care deserves: fed, clean and rested.
    const hT = clamp(1 - 0.9 * Math.max(0, pet.hunger - 0.6) / 0.4 - 0.12 * dirty - (pet.energy < 0.12 ? 0.25 : 0), 0.05, 1);
    pet.health = clamp(pet.health + (hT - pet.health) * dt / (hT < pet.health ? 900 : 400), 0, 1);
    if (pet.nextPoop && Date.now() > pet.nextPoop && !battle.on) { pet.nextPoop = 0; if (b.act && !b.air) startAct('poop'); }
    for (const f of pet.foods) {   // food falls and bounces onto the plaza
      if (f.landed) continue;
      f.vy -= G * dt; f.y += f.vy * dt; f.spin += dt * 4;
      const floor = CFG.plazaTop + 0.24 * 0.45;
      if (f.y < floor) { f.y = floor; f.vy = -f.vy * 0.35; if (Math.abs(f.vy) < 1) { f.landed = true; f.vy = 0; } }
    }
    // Food must always be somewhere the droplet can stand. If a candy ends up against the tree's fence, the
    // toy box, Sprig's corner or a snowman (the droplet keeps further from them than the candy does), it rolls clear.
    for (const f of pet.foods) {
      if (!f.landed || f.eaten >= 0) continue;
      const [rx, rz] = dropReach(f.x, f.z), dx = rx - f.x, dz = rz - f.z, d = Math.hypot(dx, dz);
      if (d < 0.01) continue;
      const step = Math.min(d, dt * 1.6); f.x += dx / d * step; f.z += dz / d * step; f.spin += step * 3;
    }
    pet.foods = pet.foods.filter((f) => f.eaten < 0 || clock - f.eaten < 1.2);
    pet.poops = pet.poops.filter((p) => p.clean < 0 || clock - p.clean < 0.5);
    pet.fx = pet.fx.filter((f) => clock - f.t0 < f.dur);
    if (clock > pet.saveAt) { pet.saveAt = clock + 15; savePet(); }
  }
  function savePet() {
    post({ pet: { hunger: pet.hunger, happy: pet.happy, health: pet.health, energy: pet.energy, born: pet.born, style: { droplet: STYLE.d, helper: STYLE.h }, poops: pet.poops.filter((p) => p.clean < 0).map((p) => [p.x, p.z]), nextPoop: pet.nextPoop, aff: pet.aff, home: pet.home, savedAt: Date.now() } });
  }
  window.petRestore = (s) => {
    if (!s) return;
    const hrs = clamp((Date.now() - (s.savedAt || Date.now())) / HOUR, 0, 48);
    pet.hunger = clamp((s.hunger ?? 0.35) + hrs / 4, 0, 1);
    pet.happy = clamp((s.happy ?? 0.75) - hrs / 10 - hrs * 0.06 * (s.poops || []).length, 0, 1);
    pet.health = clamp(s.health ?? 1, 0.3, 1); pet.energy = clamp((s.energy ?? 0.8) + hrs * 0.3, 0, 1);   // it naps while you are away
    pet.born = s.born || pet.born;
    if (s.style) { setStyle('droplet', s.style.droplet, true); setStyle('helper', s.style.helper, true); }
    pet.poops = []; (s.poops || []).forEach(([x, z]) => addPoop(...pushOutOfTree(x, z, 0.5)));   // older saves may sit where the tree now stands
    pet.nextPoop = s.nextPoop || 0;
    if (s.aff) for (const k in pet.aff) pet.aff[k] = clamp(+s.aff[k] || 0, 0, 1);
    if (MANI.includes(s.home)) { pet.home = s.home; pet.homeAt = clock + 2.5; }   // it wakes up in its home form each time
    if (pet.nextPoop && Date.now() > pet.nextPoop) { pet.nextPoop = 0; addPoop(...spot(1.2)); }   // it went while you were away
    savePet();
  };
  window.petFeed = () => {
    if (!b.present || pet.foods.filter((f) => f.eaten < 0).length >= 3) return;
    let x = 0, z = 0;
    for (let k = 0; k < 30; k++) {
      [x, z] = dropReach(...spot(0.9));
      if (Math.hypot(x - b.x, z - b.z) > 1.4 && pet.foods.every((f) => Math.hypot(x - f.x, z - f.z) > 1)) break;
    }
    pet.foods.push({ x, y: 7, z, vy: 0, spin: rnd(0, 6), landed: false, eaten: -1 });
    b.expr = 3; b.mouthT = 1; b.yawT = Math.atan2(x - b.x, z - b.z);
    setTimeout(() => { if (!battle.on) startAct('eat'); }, 500);
  };
  window.petPet = () => { if (!b.present || battle.on || (b.act && b.act.name === 'petted')) return; startAct(asleep() ? 'wakeUp' : 'petted'); };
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
  // ---- The stats bar: always open along the top of the droplet's screen, under the menu bar. The
  // wallpaper gets no mouse events, so the host forwards desktop clicks to petGoto, which checks the bar first.
  const ICON = {
    feed: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="#fff" stroke="#c8202c" stroke-width="1.5"/><path d="M12 12 L12 3 A9 9 0 0 1 18.4 5.6 Z M12 12 L21 12 A9 9 0 0 1 18.4 18.4 Z M12 12 L12 21 A9 9 0 0 1 5.6 18.4 Z M12 12 L3 12 A9 9 0 0 1 5.6 5.6 Z" fill="#d9232f"/></svg>',
    pet: '<svg viewBox="0 0 24 24"><path d="M12 20.5 C5 15.5 2.5 12 2.5 8.6 A4.6 4.6 0 0 1 12 6.4 A4.6 4.6 0 0 1 21.5 8.6 C21.5 12 19 15.5 12 20.5 Z" fill="#ff5277"/></svg>',
    clean: '<svg viewBox="0 0 24 24"><path d="M12 2 L13.6 9.4 L21 11 L13.6 12.6 L12 20 L10.4 12.6 L3 11 L10.4 9.4 Z" fill="#f2b632"/><path d="M19 15 L19.7 17.3 L22 18 L19.7 18.7 L19 21 L18.3 18.7 L16 18 L18.3 17.3 Z" fill="#7cc4f0"/></svg>',
    battle: '<svg viewBox="0 0 24 24"><path d="M4 3 L13 12 L11 14 L2 5 V3 Z M20 3 L11 12 L13 14 L22 5 V3 Z" fill="#7a8a99"/><path d="M5 15 L9 19 L7 21 L3 17 Z M19 15 L15 19 L17 21 L21 17 Z" fill="#c8902c"/></svg>' };
  const STATS = [['mood', 'Mood'], ['food', 'Food'], ['health', 'Health'], ['energy', 'Energy'], ['clean', 'Clean']];
  const bar = document.createElement('div');
  bar.dataset.testid = 'stats-bar';
  bar.innerHTML = `
    <style>
      [data-testid=stats-bar] { position: fixed; left: 18px; top: 40px; display: flex; align-items: center; gap: 14px;
        padding: 8px 10px 8px 16px; border-radius: 22px; font: 600 11.5px/1.2 -apple-system, system-ui, sans-serif; color: #1f3d55;
        background: rgba(240, 249, 255, 0.5); backdrop-filter: blur(16px) saturate(1.4); -webkit-backdrop-filter: blur(16px) saturate(1.4);
        border: 1px solid rgba(255, 255, 255, 0.6); box-shadow: 0 8px 28px rgba(25, 65, 105, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.65);
        user-select: none; transition: background .6s, color .6s, opacity .6s; }
      [data-testid=stats-bar].night { color: #d6e4e8; background: rgba(12, 22, 28, 0.55); border-color: rgba(150, 190, 200, 0.18);
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.08); }
      [data-testid=stats-bar].hidden { opacity: 0; }
      .sb-who { display: grid; gap: 2px; min-width: 118px; }
      .sb-name { font-size: 13px; font-weight: 750; letter-spacing: .01em; display: flex; gap: 6px; align-items: baseline; }
      .sb-age { font-size: 10.5px; font-weight: 600; opacity: .6; }
      .sb-doing { font-size: 11px; font-weight: 600; opacity: .75; white-space: nowrap; }
      .sb-stats { display: flex; gap: 10px; }
      .sb-stat { display: grid; gap: 4px; width: 62px; }
      .sb-lab { font-size: 10px; opacity: .7; display: flex; justify-content: space-between; }
      .sb-track { height: 6px; border-radius: 4px; background: rgba(31, 61, 85, 0.14); overflow: hidden; }
      .night .sb-track { background: rgba(214, 228, 232, 0.14); }
      .sb-fill { display: block; height: 100%; border-radius: 4px; transition: width .8s, background .8s; }
      .sb-sep { width: 1px; align-self: stretch; margin: 2px 0; background: rgba(31, 61, 85, 0.14); }
      .night .sb-sep { background: rgba(214, 228, 232, 0.14); }
      .sb-form { font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 8px; background: rgba(255,255,255,.55); }
      .night .sb-form { background: rgba(255,255,255,.12); }
      .sb-form:empty { display: none; }
      .sb-bot { display: grid; gap: 3px; min-width: 104px; }
      .sb-batt { display: flex; gap: 6px; align-items: center; font-size: 10px; opacity: .8; }
      .sb-batt .sb-track { width: 44px; }
      .sb-acts { display: flex; gap: 6px; }
      .sb-btn { position: relative; width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center;
        background: rgba(255, 255, 255, 0.72); box-shadow: 0 2px 6px rgba(25, 65, 105, 0.16); transition: transform .12s, background .2s, opacity .2s; }
      .night .sb-btn { background: rgba(40, 60, 70, 0.85); }
      .sb-btn svg { width: 18px; height: 18px; }
      .sb-btn.hover { background: #fff; transform: scale(1.1); } .night .sb-btn.hover { background: rgba(70, 95, 105, 0.95); }
      .sb-btn.press { transform: scale(0.86); } .sb-btn.off { opacity: 0.4; }
      .sb-tip { position: absolute; top: 38px; left: 50%; transform: translateX(-50%); font-size: 10px; white-space: nowrap; opacity: 0; transition: opacity .2s; }
      .sb-btn.hover .sb-tip { opacity: .85; }
      .sb-badge { position: absolute; top: -4px; right: -4px; min-width: 15px; height: 15px; border-radius: 8px; padding: 0 4px;
        background: #e2475c; color: #fff; font-size: 9.5px; display: grid; place-items: center; }
      .sb-badge:empty { display: none; }
      .sb-fight { position: absolute; left: 0; top: calc(100% + 8px); display: none; align-items: center; gap: 12px; padding: 7px 14px; border-radius: 16px;
        background: inherit; border: inherit; box-shadow: inherit; backdrop-filter: inherit; -webkit-backdrop-filter: inherit; white-space: nowrap; }
      .sb-fight.on { display: flex; }
      .sb-hp { display: flex; gap: 6px; align-items: center; } .sb-hp .sb-track { width: 80px; height: 7px; }
      .sb-move { font-size: 12px; font-weight: 700; min-width: 280px; }
    </style>
    <div class="sb-who"><div class="sb-name"><span data-testid="stats-bar-name">Droplet</span><span class="sb-age" data-testid="stats-bar-age"></span>
      <span class="sb-form" data-testid="stats-bar-form"></span></div>
      <div class="sb-doing" data-testid="stats-bar-doing"></div></div>
    <div class="sb-stats">${STATS.map(([k, l]) => `<div class="sb-stat" data-testid="stats-bar-${k}"><span class="sb-lab"><span>${l}</span><span data-testid="stats-bar-${k}-value"></span></span>
      <span class="sb-track"><span class="sb-fill" data-testid="stats-bar-${k}-fill"></span></span></div>`).join('')}</div>
    <div class="sb-sep"></div>
    <div class="sb-bot" data-testid="stats-bar-helper"><div class="sb-name" data-testid="stats-bar-helper-name">Sprig</div>
      <div class="sb-doing" data-testid="stats-bar-helper-doing"></div>
      <div class="sb-batt"><span>Battery</span><span class="sb-track"><span class="sb-fill" data-testid="stats-bar-helper-battery"></span></span></div></div>
    <div class="sb-fight" data-testid="stats-bar-battle">
      <span class="sb-hp">Droplet <span class="sb-track"><span class="sb-fill" data-testid="stats-bar-battle-droplet-hp"></span></span></span>
      <span class="sb-move" data-testid="stats-bar-battle-move"></span>
      <span class="sb-hp"><span class="sb-track"><span class="sb-fill" data-testid="stats-bar-battle-helper-hp"></span></span> Sprig</span></div>`;
  if (!SAVER) document.body.appendChild(bar);
  const showPanel = () => { bar.style.display = b.present && !SAVER ? '' : 'none'; };
  showPanel();
  const q1 = (t) => bar.querySelector(`[data-testid=${t}]`);
  const barCol = (v) => v > 0.6 ? '#46b980' : v > 0.3 ? '#f0b43c' : '#e2475c';
  const DOING = { idle: 'Chilling', wander: 'Wandering about', lookAround: 'Looking around', dance: 'Dancing', spin: 'Spinning', wink: 'Being cheeky',
    giggle: 'Giggling', blep: 'Blep', skyGaze: 'Stargazing', swim: 'Swimming', surprised: 'Startled!', curious: 'Curious', goto: 'On the way',
    eat: 'Eating', petted: 'Being petted', poop: 'Busy…', relieved: 'Relieved', shiver: 'Shivering', mope: 'Moping', travel: 'Off travelling',
    wakeUp: 'Awake!', fly: 'Flying for joy', tantrum: 'Throwing a tantrum', stretch: 'Stretching', catchSnow: 'Catching snowflakes',
    snuggle: 'Snuggling Sprig', feelSick: 'Feeling poorly', hide: 'Hiding behind Sprig', chase: 'Playing tag', battle: 'Battling', tossBattery: 'Tossing Sprig a battery',
    carried: 'Wheee! (rescue drone)', lookUp: 'Look, a drone!', kickBall: 'Kicking the ball about', ballWithSprig: 'Playing catch with Sprig',
    buildTower: 'Building a tower', spinTop: 'Spinning a top', bubbles: 'Blowing bubbles', prank: 'Up to mischief', splitAgain: 'Splitting again', regroup: 'Gathering its drops', stargaze: 'Looking for shooting stars',
    bellySlide: 'Belly-sliding on the snow', buildSnowman: 'Building a snowman', twins: 'Split in two, playing tag' };
  const BOT_DOING = { hover: 'Hovering nearby', patrol: 'On patrol (defence mode)', beep: 'Beeping a tune', clean: 'Cleaning up', feed: 'Fetching a snack',
    pet: 'Giving pats', wake: 'Waking it up', guard: 'Guarding (defence mode)', recharge: 'Recharging', dance: 'Dancing along', cheer: 'Cheering',
    tag: 'Playing tag', battle: 'Battling', dead: 'Out of power!', thanks: 'Back on! Thank you!', carried: 'Carried home by the drone', catchBall: 'Playing catch', tidy: 'Tidying the toys away' };
  const ageText = () => { const h = (Date.now() - pet.born) / HOUR; return h < 1 ? 'newborn' : h < 48 ? `${Math.floor(h)} h old` : `${Math.floor(h / 24)} days old`; };
  let panelAt = 0;
  function panelTick() {
    if (clock < panelAt) return; panelAt = clock + 0.1;
    bar.classList.toggle('hidden', !b.present);
    bar.classList.toggle('night', night > 0.5);
    const dirty = pet.poops.filter((p) => p.clean < 0).length;
    const v = { mood: pet.happy, food: 1 - pet.hunger, health: pet.health, energy: pet.energy, clean: clamp(1 - dirty * 0.25, 0, 1) };
    for (const [k] of STATS) { const f = q1(`stats-bar-${k}-fill`); f.style.width = (v[k] * 100).toFixed(0) + '%'; f.style.background = barCol(v[k]);
      q1(`stats-bar-${k}-value`).textContent = Math.round(v[k] * 100); }
    q1('stats-bar-age').textContent = ageText();
    const F = b.form;
    q1('stats-bar-form').textContent = F.wings > 0.4 ? 'Overjoyed' : b.mani && F[b.mani] > 0.4 ? MANI_NAME[b.mani] : F.devil > 0.5 ? 'Upset' : F.sick > 0.5 ? 'Sick' : F.sleepy > 0.5 ? 'Sleepy' : b.freeze > 0.6 ? 'Frozen' : '';
    const an = b.act ? b.act.name : 'idle';
    q1('stats-bar-doing').textContent = an === 'nap' ? (b.act.phase === 1 ? 'Sleeping in its nest' : 'Off to bed') : (DOING[an] || an);
    q1('stats-bar-helper-doing').textContent = BOT_DOING[bot.act.name] || bot.act.name;
    const bf = q1('stats-bar-helper-battery'); bf.style.width = (bot.battery * 100).toFixed(0) + '%'; bf.style.background = barCol(bot.battery);
    q1('stats-bar-battle').classList.toggle('on', battle.on || clock < battle.endAt);
    q1('stats-bar-battle').classList.toggle('off', !battle.on);
    q1('stats-bar-battle').querySelector('.sb-move').textContent = battle.text;
    for (const [w, t] of [['d', 'droplet'], ['b', 'helper']]) { const f = q1(`stats-bar-battle-${t}-hp`), k = battle.hp[w] / battle.max;
      f.style.width = (k * 100).toFixed(0) + '%'; f.style.background = barCol(k); }
    q1('stats-bar-battle').style.opacity = battle.on ? 1 : 0.7;
    const over = ptr.inside ? document.elementFromPoint(ptr.x, ptr.y)?.closest('[data-action]') : null;   // hover, from the polled pointer
    bar.querySelectorAll('[data-action]').forEach((el) => el.classList.toggle('hover', el === over));
  }
  function panelClick(x, y) {
    if (SAVER || !bar.isConnected) return false;
    const el = document.elementFromPoint(x, y);
    if (!el || !bar.contains(el)) return false;
    const btn = el.closest('[data-action]');
    if (btn) {
      btn.classList.add('press'); setTimeout(() => btn.classList.remove('press'), 140);
      ({ feed: window.petFeed, pet: window.petPet, clean: window.petClean, battle: () => window.petBattle() })[btn.dataset.action]();
    }
    return true;   // a click anywhere on the bar never sends the droplet off
  }

  // A click on the desktop (x, y in this view's CSS pixels): on the droplet it is a pat; elsewhere it hops to that spot on the plaza.
  window.petGoto = (x, y) => {
    if (skyClick(x, y)) return;   // the sun or the moon
    if (!b.present || !cam.vp) return;
    if (panelClick(x, y)) return;
    if (battle.on) return;   // no wandering off mid-battle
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
    // For the still picture only (tools: window.__still): stand still, face the camera, smile.
    pose: { start(a) { b.expr = 1; b.mouthT = 0.7; }, update(a) { b.yawT = faceCamera() + 0.12; b.expr = 1; b.mouthT = 0.7; b.leanX = 0; return false; } },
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
    wander: { start(a) { a.target = viewSpot(1); b.expr = 0; },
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
        if (dropCount() > 1) return true;   // no naps while split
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
    wakeUp: { start(a) { b.expr = 3; b.mouthT = 1; b.leanX = 0; b.yawT = faceCamera(); b.svy += 5; addFx(3, b.x, b.y + 1.3 * SZ, b.z, 1, 0, 0.44, 0.35, 1.2); },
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
        if (a.t > a.next && a.t < 1.3) { a.next = a.t + 0.32; addFx(0, b.x + rnd(-0.3, 0.3) * b.scale, b.y + SZ * 1.1 * b.scale, b.z + rnd(-0.2, 0.2) * b.scale, 1, 0.12, 0.13 * (0.6 + 0.4 * b.scale), 1.0, 1.4); }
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
  function startAct(name) { b.allowWater = false;   // both characters always stay on the plaza
    const prev = b.act;
    if (prev && LIB[prev.name] && LIB[prev.name].end) LIB[prev.name].end(prev);
    if (toysReady) actChanged(prev, name);   // (the toys are made later in start-up than the first act)
    b.act = { name, t: 0 }; LIB[name].start(b.act); }
  let chooseAct = function () {
    if (!b.present) return startAct('idle');
    if (pet.foods.some((f) => f.eaten < 0)) return startAct('eat');
    if (night > 0.5) { const r = Math.random(); return startAct(r < 0.4 ? 'shiver' : r < 0.6 ? 'lookAround' : r < 0.78 ? 'nap' : 'wander'); }
    if ((pet.hunger > 0.75 || pet.happy < 0.3) && Math.random() < 0.45) return startAct('mope');
    if (b.swim) { b.gotoTarget = spot(1.2); return startAct('goto'); }
    const r = Math.random();
    startAct(r < 0.32 ? 'wander' : r < 0.5 ? 'idle' : r < 0.6 ? 'lookAround' : r < 0.7 ? 'dance' : r < 0.77 ? 'spin' : r < 0.83 ? 'wink' : r < 0.89 ? 'giggle' : r < 0.94 ? 'blep' : 'nap');   // 'swim' only on request
  };
  startAct('idle');
  onOrb = (which) => { if (b.present && !b.air && b.act && !['eat', 'goto'].includes(b.act.name)) { b.act = { name: 'skyGaze', t: 0, which, dir: which === 'sun' ? sky.sun : sky.moon }; LIB.skyGaze.start(b.act); } };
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
    if (!b.present) { bot.on = false; bot.wasOn = false; return; }
    if (SAVER) saverTick();
    petTick(dt);
    formTick(dt);
    battleTick(dt);
    sfxTick(dt);
    botTick(dt);
    droneTick(dt);
    rescueTick(dt);
    panelTick();
    const a = b.act; a.t += dt;
    // Sprig ran flat: the droplet notices and helps (unless it is asleep, eating or otherwise busy).
    if (inChargeZone(b.x, b.z) && !b.air && !b.carried && !drone.on && clock - (b.leftZoneAt || -99) > 6 && !BUSY.includes(a.name) && !['nap', 'carried', 'lookUp'].includes(a.name)) {
      b.leftZoneAt = clock; b.gotoTarget = viewSpot(1.2); return startAct('goto'); }   // out of Sprig's way
    if (bot.dead && !bot.carried && !drone.on && clock - bot.deadAt > 1.2 && !b.air && !b.carried && !['tossBattery', 'eat', 'poop', 'nap', 'battle', 'wakeUp', 'goto', 'travel'].includes(a.name)) return startAct('tossBattery');
    // The pointer: watched while it moves, visited when it rests on the plaza.
    if (ptr.world && onPlaza(ptr.world[0], ptr.world[1], 0.4) && !b.swim && (a.name === 'idle' || a.name === 'lookAround')) {
      if (clock - ptr.movedAt < 3) b.yawT = Math.atan2(ptr.world[0] - b.x, ptr.world[1] - b.z);
      else if (clock - ptr.movedAt > 2.5 && clock - ptr.movedAt < 3.2 && Math.hypot(ptr.world[0] - b.x, ptr.world[1] - b.z) > 1.6) return startAct('curious');
    }
    if (b.carried && a.name !== 'carried') startAct('carried');
    if (LIB[a.name].update(a, dt)) chooseAct();
  }

  // =====================================================================================
  // Life: the robot helper (Sprig), the droplet's forms and stats, a daily rhythm, games and battles.
  // =====================================================================================
  const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const ease1 = (k, dt) => 1 - Math.exp(-dt * k);
  function period() { const h = skyHour() % 24; return h < 5 ? 'night' : h < 7.5 ? 'dawn' : h < 11 ? 'morning' : h < 16 ? 'day' : h < 20.5 ? 'evening' : 'night'; }
  const today = () => new Date().toDateString();
  const asleep = () => !!(b.act && b.act.name === 'nap' && b.act.phase === 1);
  const BUSY = ['eat', 'poop', 'travel', 'swim', 'battle', 'chase', 'fly', 'goto', 'wakeUp', 'hide'];
  const canInteract = () => b.present && !b.swim && !b.air && !(b.act && BUSY.includes(b.act.name));
  const canPlay = () => canInteract() && !asleep() && pet.energy > 0.3 && b.form.devil < 0.3 && b.form.sick < 0.4 && !(b.act && ['nap', 'petted', 'mope'].includes(b.act.name));
  // An extended effect: a sprite that can fly (vx, vy, vz, falling with g), with a variant (v) and width scale (sx).
  function addFx2(o) { pet.fx.push(Object.assign({ rise: 0, dur: 1, size: 0.15, vx: 0, vy: 0, vz: 0, g: 0, v: 0, sx: 0, t0: clock }, o)); }

  // Restyle either character: setStyle('droplet' | 'helper', key from styles.js).
  function setStyle(kind, key, quiet) {
    const S = window.STYLES && window.STYLES[kind];
    if (!S || !S[key]) return false;
    if (kind === 'droplet') { STYLE.d = key; buildWing(); } else { STYLE.h = key; buildBot(); }
    if (!quiet) { savePet(); addFx(1, kind === 'droplet' ? b.x : bot.x, (kind === 'droplet' ? b.y + 0.6 * SZ : bot.y + 0.41 * BS), kind === 'droplet' ? b.z : bot.z, 10, 0.5, 0.14, 0.6, 1.0); }
    return true;
  }
  window.setStyle = setStyle;
  // ---------------- the droplet's forms: wings when overjoyed, devil when upset, sick, sleepy
  b.form = { wings: 0, devil: 0, sick: 0, sleepy: 0, halo: 0, frost: 0, glow: 0, sugar: 0, rainbow: 0, imp: 0, prickly: 0, stormy: 0, ghost: 0, cube: 0, star: 0 }; b.wingsT = 0; b.hover = 0; b.flyAt = 40;
  // Manifestations: besides its wings, now and then something else comes over it for a minute or so, each with a quality of its own.
  //   halo (Angelic: well cared for; it floats a little off the grass and sheds hearts), frost (Frosty: cold nights; an ice crown,
  //   and snow bursts where it lands), glow (Glowing: evenings and nights; it lights up like a lantern and fireflies gather),
  //   sugar (Sugar rush: just after a treat; springy antennae, and it hops further and dances), rainbow (Rainbow: bright mornings
  //   and days; a little rainbow over its head, and flowers spring up where it lands).
  // And for balance, darker and stranger ones: imp (Impish: when it feels neglected; plum, with little horns and an arrow tail,
  //   and it plays pranks: knocks the tower down, sneaks up on Sprig and the other drops and startles them), prickly
  //   (Prickly: when hungry; thorns all over, so nobody can cuddle it and the others keep their distance), stormy (Stormy: in a
  //   sulk; slate grey under its own rain cloud, which now and then throws a little lightning bolt), ghost (Ghostly: at night;
  //   pale, its hem flutters, it floats, and it says boo), cube (Cubey: a rounded jelly cube that lands with a thud) and star
  //   (Starry: evenings and nights; five golden points, it shines, and leaves a trail of sparkles when it hops).
  const MANI = ['halo', 'frost', 'glow', 'sugar', 'rainbow', 'imp', 'prickly', 'stormy', 'ghost', 'cube', 'star'];
  const MANI_NAME = { halo: 'Angelic', frost: 'Frosty', glow: 'Glowing', sugar: 'Sugar rush', rainbow: 'Rainbow', imp: 'Impish', prickly: 'Prickly', stormy: 'Stormy', ghost: 'Ghostly', cube: 'Cubey', star: 'Starry' };
  const emptyF = () => Object.fromEntries(MANI.map((k) => [k, 0]));
  // How likely each form is just now (0 = not now). The dark ones are always a little possible, and more so when it is unhappy,
  // hungry or neglected; what it has been doing (its affinities) adds to each.
  function formWeights(aff) {
    const per = period(), night = per === 'night' || per === 'dawn', ev = per === 'evening', day = per === 'morning' || per === 'day', hp = pet.happy;
    const w = { halo: pet.health > 0.85 && hp > 0.65 && !night ? 0.2 : 0, frost: night || ev ? 0.2 : 0, glow: night || ev ? 0.2 : 0,
      rainbow: day && hp > 0.5 ? 0.2 : 0, sugar: per !== 'night' && hp > 0.6 ? 0.2 : 0,
      imp: (night ? 0.04 : 0.08) + 0.5 * Math.max(0, 0.7 - hp), prickly: 0.06 + 0.6 * Math.max(0, pet.hunger - 0.55),
      stormy: 0.06 + 0.5 * Math.max(0, 0.6 - hp) + (ev ? 0.04 : 0), ghost: night ? 0.22 : ev ? 0.05 : 0,
      cube: night ? 0.03 : 0.14, star: night || ev ? 0.16 : 0.02 };
    if (aff) for (const k in w) if (w[k] > 0) w[k] += aff[k] || 0;
    // Its favourite form is its default: possible at any hour, and much the likeliest (only for the droplet itself, not split copies).
    if (aff && pet.home) w[pet.home] = Math.max(w[pet.home], 0) + 1.5;
    return w;
  }
  const pickW = (w, not) => { const ks = Object.keys(w).filter((k) => w[k] > 0 && k !== not); let x = Math.random() * ks.reduce((t, k) => t + w[k], 0);
    for (const k of ks) { x -= w[k]; if (x <= 0) return k; } return null; };
  const lanternOf = (F) => Math.min(1, F.glow + 0.75 * F.star + 0.3 * F.ghost);
  b.mani = null; b.maniUntil = 0; b.maniNext = 30; b.maniAt = -99;
  const flowers = [];
  // Like a garden pet, it becomes what it does: each kind of play or care slowly builds an affinity (0..1, saved), the
  // manifestations it shows follow them, and the strongest one gently tints its body over time.
  const AFF_FROM = { petted: 'halo', snuggle: 'halo', relieved: 'halo', buildSnowman: 'frost', bellySlide: 'frost', catchSnow: 'frost', shiver: 'frost',
    stargaze: 'glow', skyGaze: 'glow', lookUp: 'glow', kickBall: 'sugar', ballWithSprig: 'sugar', twins: 'sugar', eat: 'sugar',
    bubbles: 'rainbow', dance: 'rainbow', spinTop: 'rainbow', wander: 'rainbow', fly: 'wings',
    tantrum: 'imp', prank: 'imp', mope: 'stormy', battle: 'stormy', feelSick: 'prickly', hide: 'ghost', lookAround: 'ghost', buildTower: 'cube', stargaze: 'star' };
  const AFF_TINT = { halo: [1.0, 0.97, 0.86], frost: [0.74, 0.92, 1.0], glow: [1.0, 0.9, 0.62], sugar: [1.0, 0.72, 0.86], rainbow: [0.84, 0.76, 1.0], wings: [1.0, 0.95, 0.8],
    imp: [0.8, 0.66, 0.95], prickly: [0.78, 0.92, 0.7], stormy: [0.78, 0.82, 0.9], ghost: [0.96, 0.97, 1.0], cube: [0.75, 1.0, 0.85], star: [1.0, 0.94, 0.7] };
  pet.aff = { ...emptyF(), wings: 0 };
  // Each droplet has a home form, picked at random when it is new: it starts in it, leans toward it, and is tinted by it.
  pet.home = null;
  window.petFresh = () => {
    pet.home = MANI[Math.floor(Math.random() * MANI.length)]; pet.aff[pet.home] = 0.7; log('home form: ' + pet.home);
    pet.homeAt = clock + 2.5;
  };
  // The owner picks the favourite form from the menu: it becomes home, and the droplet shows it straight away.
  window.petHome = (k) => {
    if (!MANI.includes(k)) return;
    pet.home = k; pet.aff[k] = Math.max(pet.aff[k], 0.8); pet.homeAt = 0; log('home form chosen: ' + k);
    if (b.mani !== k && !battle.on) manifest(k);
    savePet();
  };
  function affTick(dt) {
    if (pet.home && pet.aff[pet.home] < 0.35) pet.aff[pet.home] = 0.35;   // it never quite leaves home
    const k = b.act && AFF_FROM[b.act.name];
    if (k) pet.aff[k] = Math.min(1, pet.aff[k] + dt / 900);   // about 15 minutes of something to be fully that
    if (pet.happy > 0.88) pet.aff.wings = Math.min(1, pet.aff.wings + dt / 3600);
    if (pet.happy < 0.45) { pet.aff.imp = Math.min(1, pet.aff.imp + dt / 1800); pet.aff.stormy = Math.min(1, pet.aff.stormy + dt / 2400); }   // neglect leaves a mark
    if (pet.hunger > 0.7) pet.aff.prickly = Math.min(1, pet.aff.prickly + dt / 1800);
    for (const a in pet.aff) pet.aff[a] = Math.max(0, pet.aff[a] - dt / 14400);   // and it drifts back over hours
  }
  const affTop = () => Object.entries(pet.aff).sort((p, q) => q[1] - p[1])[0];
  // The bead over its head: it trails the head on a spring, and pops into a heart, a "!", a "?" or a swirl with its feelings.
  const bead = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, shape: 'bead', pop: 0, init: false };
  function beadTick(dt) {
    const F = b.form, an = b.act ? b.act.name : '';
    let sh = 'bead';
    if (F.devil > 0.4 || F.sick > 0.4 || ['tantrum', 'mope', 'feelSick', 'dizzy'].includes(an) || (battle.on && battle.dizzy === 'd')) sh = 'beadSwirl';
    else if (b.expr === 3 || an === 'surprised' || an === 'hide') sh = 'beadBang';
    else if (['lookAround', 'lookUp', 'curious'].includes(an)) sh = 'beadQ';
    else if (['petted', 'snuggle', 'relieved', 'giggle'].includes(an) || F.wings > 0.4 || (b.mani && clock - b.maniAt < 3)) sh = 'beadHeart';
    if (sh !== bead.shape) { bead.shape = sh; bead.pop = 1; }
    bead.pop = Math.max(0, bead.pop - dt * 1.6);
    const tip = tipTop(), lift = (F.halo > 0.3 ? 0.5 : 0.3) + 0.15 * F.rainbow + 0.1 * F.sugar;
    const tx = tip[0], ty = tip[1] + lift * b.scale + 0.025 * Math.sin(clock * 2.2), tz = tip[2];
    if (!bead.init || b.carried) { Object.assign(bead, { x: tx, y: ty, z: tz, vx: 0, vy: 0, vz: 0, init: true }); return; }
    for (const [p, v, t] of [['x', 'vx', tx], ['y', 'vy', ty], ['z', 'vz', tz]]) { bead[v] += (70 * (t - bead[p]) - 9 * bead[v]) * dt; bead[p] += bead[v] * dt; }
    // It is solid: it bumps off the top of the head instead of sinking into it, and never trails far behind.
    const floor = tip[1] + 0.16 * b.scale; if (bead.y < floor) { bead.y = floor; if (bead.vy < 0) bead.vy = -bead.vy * 0.3; }
    const hx = bead.x - tip[0], hz = bead.z - tip[2], hl = Math.hypot(hx, hz), lim = 0.22 * b.scale; if (hl > lim) { bead.x = tip[0] + hx / hl * lim; bead.z = tip[2] + hz / hl * lim; bead.vx *= 0.5; bead.vz *= 0.5; }
  }
  function beadParts(out) {
    if (asleep() && !(b.act && b.act.name === 'wakeUp')) return;   // it rests too while it sleeps
    const k = 1 + 0.6 * bead.pop * Math.sin(bead.pop * 14), yaw = Math.atan2(cam.pos[0] - bead.x, cam.pos[2] - bead.z), tilt = clamp(bead.vx * 0.15, -0.4, 0.4);
    out.push([bead.shape, M4.mul(M4.T(bead.x, bead.y, bead.z), M4.mul(M4.RY(yaw), M4.mul(M4.RZ(tilt + (bead.shape === 'beadSwirl' ? clock * 3 : 0)), M4.S(1.9 * k * b.scale, 1.9 * k * b.scale, 1.9 * k * b.scale))))]);
  }
  function manifest(k) {
    b.mani = k; b.maniAt = clock; b.maniUntil = clock + rnd(45, 75); b.maniNext = b.maniUntil + rnd(50, 140);
    addFx2({ kind: 7, x: b.x, y: CFG.plazaTop + 0.5, z: b.z, size: 1.2, dur: 0.5, v: 1 }); addFx(1, b.x, b.y + 0.8 * SZ, b.z, 10, 0.4, 0.08, 0.5, 0.9);
    b.svy += 4; log(`manifest: ${k}`);
  }
  function maniTick(dt) {
    const F = b.form, per = period(), night = per === 'night' || per === 'dawn';
    for (const k of MANI) F[k] += ((b.mani === k ? 1 : 0) - F[k]) * ease1(b.mani === k ? 1.8 : 1.2, dt);
    if (b.prevHunger != null && pet.hunger < b.prevHunger - 0.08) b.sugarAt = clock; b.prevHunger = pet.hunger;   // a treat just went down
    if (b.mani && (clock > b.maniUntil || battle.on || F.devil > 0.4 || F.sick > 0.4)) b.mani = null;
    if (pet.homeAt && clock > pet.homeAt) { pet.homeAt = 0; if (pet.home && b.mani !== pet.home && !battle.on) manifest(pet.home); savePet(); }   // back to its favourite form
    const free = b.present && !battle.on && !b.carried && F.devil < 0.3 && F.sick < 0.3 && F.wings < 0.2 && !asleep();
    if (!b.mani && free && clock - (b.sugarAt || -99) < 6 && clock - b.maniAt > 20) manifest('sugar');
    else if (!b.mani && free && clock > b.maniNext) {
      const pick = pickW(formWeights(pet.aff));   // what it has been doing tips the odds
      if (pick) manifest(pick); else b.maniNext = clock + 30;
    }
    // Their qualities.
    const landed = b.wasAir && !b.air; b.wasAir = b.air;
    // Off the ground only while flying (or, a little, when Angelic): anything else eases it straight back down onto the grass.
    if (!(b.act && b.act.name === 'fly') && !b.carried) b.hover += (F.halo * (0.14 + 0.04 * Math.sin(clock * 1.7)) + F.ghost * (0.2 + 0.06 * Math.sin(clock * 1.3)) - b.hover) * ease1(6, dt);
    formQualities(b, F, dt, landed, b.air);
    if (F.halo > 0.5 && Math.random() < dt * 0.5) addFx(0, b.x, b.y + 1.15 * SZ, b.z, 1, 0.25, 0.12, 0.8, 1.3);
    if (F.frost > 0.5 && landed) { for (let i = 0; i < 7; i++) addFx2({ kind: 6, v: 1, x: b.x + rnd(-0.25, 0.25), y: CFG.plazaTop + 0.05, z: b.z + rnd(-0.25, 0.25), vx: rnd(-0.8, 0.8), vy: rnd(0.4, 1.0), vz: rnd(-0.8, 0.8), g: 3, size: 0.12, dur: 0.8 });
      addFx(1, b.x, CFG.plazaTop + 0.15, b.z, 5, 0.35, 0.06, 0.25, 0.7); }
    if (F.glow > 0.5 && Math.random() < dt * 2) addFx(1, b.x + rnd(-0.4, 0.4), b.y + rnd(0.2, 1.0) * SZ, b.z + rnd(-0.4, 0.4), 1, 0.05, 0.06, 0.2, 1.0);
    if (F.sugar > 0.5 && landed) addFx(1, b.x, CFG.plazaTop + 0.2, b.z, 4, 0.3, 0.07, 0.4, 0.5);
    if (F.rainbow > 0.5 && landed && onPlaza(b.x, b.z, 0.4)) {   // a flower where it lands (beside it, so it does not stand in it)
      const an = rnd(0, 6.28), d = D_RAD * b.scale + 0.12, x = b.x + Math.cos(an) * d, z = b.z + Math.sin(an) * d;
      if (dropObs().every((o) => Math.hypot(x - o.x, z - o.z) > o.r - D_RAD + 0.1)) {
        flowers.push({ x, z, t0: clock, life: rnd(50, 80), yaw: rnd(0, 6.28), kind: Math.floor(Math.random() * 3) }); if (flowers.length > 18) flowers.shift();
        addFx(1, x, CFG.plazaTop + 0.15, z, 3, 0.1, 0.06, 0.3, 0.5); }
    }
    for (let i = flowers.length - 1; i >= 0; i--) if (clock - flowers[i].t0 > flowers[i].life) flowers.splice(i, 1);
  }
  // What the newer forms do, for the droplet and for its split-off drops alike (me: b or a drop).
  function formQualities(me, F, dt, landed, air) {
    const isB = me === b, sc = isB ? b.scale : me.scale, x = me.x, z = me.z, y = isB ? b.y + b.hover : me.y + (me.hover || 0), top = y + SZ * MODEL.height * sc;
    if (F.imp > 0.5 && Math.random() < dt * 0.6) addFx2({ kind: 6, v: 0, x: x + rnd(-0.15, 0.15) * sc, y: top - 0.1, z: z + rnd(-0.15, 0.15) * sc, vy: 0.4, size: 0.09 * sc, dur: 1.2 });   // wisps of mischief
    if (F.prickly > 0.5 && landed) addFx(1, x, CFG.plazaTop + 0.12, z, 3, 0.25 * sc, 0.05, 0.2, 0.4);
    if (F.stormy > 0.3) {
      const cy = top + 0.42 * sc;
      if (Math.random() < dt * 16 * F.stormy) addFx2({ kind: 6, v: 2, x: x + rnd(-0.17, 0.17) * sc, y: cy - 0.08 * sc, z: z + rnd(-0.12, 0.12) * sc, vy: -2.6, g: 4, size: 0.045 * Math.max(sc, 0.6), dur: 0.45 });
      if (F.stormy > 0.7 && clock > (me.zapAt || 0)) {   // a little bolt, now and then, into the grass beside it
        me.zapAt = clock + rnd(7, 14); me.boltAt = clock;
        const gx = x + cam.right[0] * 0.38 * sc, gz = z + cam.right[2] * 0.38 * sc;
        addFx2({ kind: 8, x: gx, y: CFG.plazaTop + 0.25, z: gz, size: 0.45 * sc, dur: 0.25 }); addFx2({ kind: 7, x: gx, y: CFG.plazaTop + 0.03, z: gz, size: 0.5 * sc, dur: 0.35, v: 0 });
        addFx(1, gx, CFG.plazaTop + 0.1, gz, 5, 0.15, 0.06, 0.4, 0.5);
        for (const t of toys) if (t.state === 'free' && Math.hypot(t.x - gx, t.z - gz) < 1.0) t.vy = (t.vy || 0) + 2.2;   // a toy nearby jumps
        if (isB) { b.svy += 5; } else { me.svy += 5; me.expr = 3; }
      }
    }
    if (F.cube > 0.5 && landed) { addFx2({ kind: 7, x, y: CFG.plazaTop + 0.03, z, size: 0.75 * sc, dur: 0.35, v: 0 }); if (isB) b.svy -= 2; else me.svy -= 2; }   // thud
    if (F.star > 0.5) { if (air && Math.random() < dt * 22) addFx(1, x, y + 0.45 * SZ * sc, z, 1, 0.08, 0.07, 0.05, 0.8); if (landed) addFx(1, x, CFG.plazaTop + 0.2, z, 5, 0.3 * sc, 0.07, 0.4, 0.6); }
    if (F.ghost > 0.5 && Math.random() < dt * 0.5) addFx(1, x + rnd(-0.2, 0.2), y + 0.2 * sc, z + rnd(-0.2, 0.2), 1, 0.05, 0.05, 0.15, 1.2);
    if (!isB) {   // what the drops share with the droplet's own qualities
      if (F.halo > 0.5 && Math.random() < dt * 0.4) addFx(0, x, top + 0.1, z, 1, 0.15, 0.09, 0.6, 1.1);
      if (F.frost > 0.5 && landed) addFx(1, x, CFG.plazaTop + 0.12, z, 4, 0.25 * sc, 0.05, 0.2, 0.6);
      if (F.sugar > 0.5 && landed) addFx(1, x, CFG.plazaTop + 0.2, z, 3, 0.25, 0.06, 0.4, 0.5);
      if (F.glow > 0.5 && Math.random() < dt * 1.2) addFx(1, x + rnd(-0.3, 0.3), y + rnd(0.2, 0.9) * SZ * sc, z + rnd(-0.3, 0.3), 1, 0.05, 0.05, 0.2, 1.0);
      if (F.rainbow > 0.5 && landed && onPlaza(x, z, 0.4) && Math.random() < 0.6) {
        const an = rnd(0, 6.28), d = D_RAD * sc + 0.1, fx = x + Math.cos(an) * d, fz = z + Math.sin(an) * d;
        if (dropObs().every((o) => Math.hypot(fx - o.x, fz - o.z) > o.r - D_RAD + 0.1)) { flowers.push({ x: fx, z: fz, t0: clock, life: rnd(40, 70), yaw: rnd(0, 6.28), kind: Math.floor(Math.random() * 3) }); if (flowers.length > 18) flowers.shift(); }
      }
    }
  }
  // The droplet's worn things, and each split-off drop's, anchored to its body as drawn this frame.
  const mainD = () => ({ M: bodyModel(), F: b.form, scale: b.scale, svy: b.svy, x: b.x, y: b.y + b.hover, z: b.z, me: b, isB: true });
  function copyModel(t) { const tsy = 1 + (t.sy - 1) * (1 - 0.45 * b.freeze), tsx = 1 / Math.sqrt(Math.max(tsy, 0.3)), k = SZ * t.scale;
    return M4.mul(M4.T(t.x, t.y + (t.hover || 0), t.z), M4.mul(M4.mul(M4.RY(t.yaw), M4.RZ(t.leanZ)), M4.S(k * tsx, k * tsy, k * tsx))); }
  const copyD = (t) => ({ M: copyModel(t), F: t.F, scale: t.scale, svy: t.svy, x: t.x, y: t.y + (t.hover || 0), z: t.z, me: t });
  function maniParts(out) {
    formParts(out, mainD());
    for (const t of liveTws()) formParts(out, copyD(t));
    for (const f of flowers) { const age = clock - f.t0, k = clamp(age / 0.6, 0, 1) * clamp((f.life - age) / 3, 0, 1), sk = k * (1 + 0.15 * Math.sin(Math.min(age, 1.2) * 12) * Math.exp(-age * 3));
      out.push(['flower' + f.kind, M4.mul(M4.T(f.x, CFG.plazaTop, f.z), M4.mul(M4.RY(f.yaw), M4.mul(M4.RZ(0.06 * Math.sin(clock * 1.5 + f.yaw)), M4.S(sk * 1.3, sk * 1.3, sk * 1.3))))]); }
  }
  function formParts(out, D) {
    const F = D.F, M = D.M, H = MODEL.height, tip = axisP(M, H), fwd = [M[8], M[9], M[10]], bob = 0.03 * Math.sin(clock * 2.3 + (D.me.i || 0) * 1.7), isB = !!D.isB;
    const b = { scale: D.scale, svy: D.svy, x: D.x, y: D.y, z: D.z };   // (the lines below were written for the droplet; they read its size and place from here)
    if (F.halo > 0.02) { const k = F.halo * b.scale; out.push(['halo', M4.mul(M4.T(tip[0], tip[1] + 0.2 * b.scale + bob, tip[2]), M4.mul(M4.RX(0.18 * Math.sin(clock * 0.9)), M4.S(k, k, k)))]); }
    if (F.frost > 0.02) {   // the crown rests where the head is just wide enough for it, tilted with the curl of the tip
      const k = 1.4 * F.frost * b.scale, ringR = 0.11 * k, sxw = Math.hypot(M[0], M[1], M[2]);
      let y = H; while (y > 0.5 * H && dropR(y) * sxw < ringR * 0.9) y -= 0.005;
      const o = axisP(M, y), up = sub3(axisP(M, Math.min(H, y + 0.03)), axisP(M, y - 0.03));
      out.push(['crown', M4.mul(frameAt(o, up, fwd), M4.S(k, k, k))]);
    }
    if (F.sugar > 0.02) {   // rooted in its skin a little either side of the top, springing about as it hops
      const k = 1.7 * F.sugar * b.scale, sw = clamp(b.svy * 0.03, -0.5, 0.5), y = 0.8 * H;
      for (const sd of [1, -1]) {
        const a = sd * 0.9, root = surfP(M, a, y, 0.92), n = norm(sub3(surfP(M, a, y, 1.3), surfP(M, a, y, 1.0))), up = norm(sub3(surfP(M, a, y + 0.03), surfP(M, a, y - 0.03)));
        const dir = [up[0] * 0.75 + n[0] * 0.5, up[1] * 0.75 + n[1] * 0.5, up[2] * 0.75 + n[2] * 0.5];
        out.push(['antenna', M4.mul(frameAt(root, dir, fwd), M4.mul(M4.RZ(sd * (0.15 + sw) + 0.12 * Math.sin(clock * 6 + sd)), M4.mul(M4.RX(0.25 * Math.sin(clock * 4.3)), M4.S(sd * k, k, k))))]);
      }
    }
    if (F.rainbow > 0.02) { const k = F.rainbow * b.scale, cy = Math.atan2(cam.pos[0] - tip[0], cam.pos[2] - tip[2]);
      out.push(['rainbow', M4.mul(M4.T(tip[0], tip[1] + 0.1 * b.scale, tip[2]), M4.mul(M4.RY(cy), M4.S(k * 1.2, k * 1.2, k * 1.2)))]); }
    if (F.glow > 0.02) for (let i = 0; i < 7; i++) {
      if (!isB && i > 2) break;
      const a = clock * (0.6 + i * 0.13) + i * 1.3, r = (0.5 + 0.18 * Math.sin(clock * 0.7 + i)) * (0.4 + 0.6 * b.scale), y = b.y + (0.3 + 0.5 * (0.5 + 0.5 * Math.sin(clock * 0.9 + i * 2))) * SZ * b.scale, k = F.glow * (0.7 + 0.3 * Math.sin(clock * 7 + i * 3));
      out.push(['firefly', M4.mul(M4.T(b.x + Math.cos(a) * r, y, b.z + Math.sin(a) * r), M4.S(k, k, k))]);
    }
    if (F.imp > 0.02) {   // little horns either side of the top, and an arrow tail that swishes
      const k = 2.1 * F.imp * b.scale, y = 0.76 * H;
      for (const sd of [1, -1]) {
        const a = sd * 0.62, root = surfP(M, a, y, 0.93), n = norm(sub3(surfP(M, a, y, 1.3), surfP(M, a, y, 1.0))), up = norm(sub3(surfP(M, a, y + 0.03), surfP(M, a, y - 0.03)));
        out.push(['impHorn', M4.mul(frameAt(root, [up[0] * 0.75 + n[0] * 0.55, up[1] * 0.75 + n[1] * 0.55, up[2] * 0.75 + n[2] * 0.55], fwd), M4.mul(M4.RZ(-sd * 0.3), M4.S(sd * k, k, k)))]);
      }
      const kt = 1.25 * F.imp * b.scale, root = surfP(M, Math.PI, 0.2 * H, 0.92), up = norm([M[4], M[5], M[6]]);
      out.push(['tail', M4.mul(frameAt(root, up, fwd), M4.mul(M4.RY(0.45 * Math.sin(clock * 2.6 + (D.me.i || 0))), M4.mul(M4.RX(0.15 * Math.sin(clock * 3.1)), M4.S(kt, kt, kt))))]);
    }
    if (F.stormy > 0.02) {   // its own cloud, drifting over its head
      const k = 1.15 * F.stormy * b.scale, c = [tip[0], tip[1] + 0.42 * b.scale + 0.03 * Math.sin(clock * 1.4), tip[2]];
      out.push(['cloud', M4.mul(M4.T(...c), M4.mul(M4.RY(clock * 0.25), M4.S(k, k, k)))]);
      if (clock - (D.me.boltAt || -9) < 0.2) { const kb = 1.25 * b.scale;
        out.push(['bolt', M4.mul(M4.T(c[0] + cam.right[0] * 0.12 * b.scale, c[1] - 0.06, c[2] + cam.right[2] * 0.12 * b.scale), M4.mul(M4.RY(Math.atan2(cam.pos[0] - c[0], cam.pos[2] - c[2])), M4.mul(M4.RZ(0.5), M4.S(kb, kb, kb))))]); }
    }
  }
  function formTick(dt) {
    const F = b.form;
    const devilT = F.devil > 0.5 ? (pet.happy < 0.4 ? 1 : 0) : (pet.happy < 0.25 ? 1 : 0);
    F.devil += (devilT - F.devil) * ease1(0.6, dt);
    F.sick += ((pet.health < 0.4 ? 1 : 0) - F.sick) * ease1(0.5, dt);
    F.sleepy += ((pet.energy < 0.22 && !asleep() ? 1 : 0) - F.sleepy) * ease1(0.8, dt);
    F.wings += (b.wingsT - F.wings) * ease1(b.wingsT ? 2.2 : 1.6, dt);
    if (F.devil > 0.5 && Math.random() < dt * 0.7) addFx(6, b.x + rnd(-0.2, 0.2), b.y + 1.2 * SZ, b.z, 1, 0.1, 0.16, 0.7, 1.4);   // steam
    if (F.wings > 0.3 && Math.random() < dt * 8) addFx(1, b.x, b.y + 0.6 * SZ, b.z, 1, 0.6, 0.09, 0.4, 1.0);
    maniTick(dt); affTick(dt); beadTick(dt);
  }
  function tintForms(col, deep, F) {
    const mix3 = (a, c, k) => a.map((v, i) => v + (c[i] - v) * k);
    col = mix3(col, [0.82, 0.95, 1.0], F.frost * 0.45); deep = mix3(deep, [0.45, 0.7, 0.95], F.frost * 0.35);   // icy
    col = mix3(col, [1.0, 0.86, 0.5], F.glow * 0.72); deep = mix3(deep, [1.0, 0.66, 0.28], F.glow * 0.7);       // lantern-warm
    col = mix3(col, [1.0, 0.97, 0.85], F.halo * 0.25);
    col = mix3(col, [0.68, 0.38, 0.88], F.imp * 0.78); deep = mix3(deep, [0.26, 0.04, 0.34], F.imp * 0.82);     // plum
    col = mix3(col, [0.62, 0.8, 0.44], F.prickly * 0.72); deep = mix3(deep, [0.15, 0.3, 0.12], F.prickly * 0.78); // bramble
    col = mix3(col, [0.58, 0.62, 0.74], F.stormy * 0.72); deep = mix3(deep, [0.17, 0.2, 0.32], F.stormy * 0.78);  // slate
    col = mix3(col, [0.95, 0.97, 1.0], F.ghost * 0.72); deep = mix3(deep, [0.76, 0.8, 0.98], F.ghost * 0.72);     // pale
    col = mix3(col, [0.55, 1.0, 0.74], F.cube * 0.62); deep = mix3(deep, [0.1, 0.62, 0.45], F.cube * 0.62);      // mint jelly
    col = mix3(col, [1.0, 0.9, 0.42], F.star * 0.78); deep = mix3(deep, [0.98, 0.66, 0.14], F.star * 0.78);      // gold
    return [col, deep];
  }
  const copyColours = (t) => { const st = STYLE.drop(); return tintForms(st.color, st.deep, t.F); };
  function bodyColours() {
    const st = STYLE.drop(), F = b.form, mix3 = (a, c, k) => a.map((v, i) => v + (c[i] - v) * k);
    let col = st.color, deep = st.deep;
    col = mix3(col, [0.72, 0.86, 0.55], F.sick * 0.55); deep = mix3(deep, [0.38, 0.55, 0.22], F.sick * 0.55);
    col = mix3(col, [1.0, 0.42, 0.36], F.devil * 0.8); deep = mix3(deep, [0.68, 0.06, 0.1], F.devil * 0.85);
    col = mix3(col, st.wings, F.wings * 0.3);
    [col, deep] = tintForms(col, deep, F);
    const [ak, av] = affTop(); if (av > 0.3) col = mix3(col, AFF_TINT[ak], (av - 0.3) * 0.25);   // what it has grown into, a little
    return [col, deep];
  }

  // ---------------- new things the droplet does
  Object.assign(LIB, {
    fly: { start(a) { a.dur = rnd(6, 9); b.wingsT = 1; b.expr = 1; b.mouthT = 1; },
      end() { b.wingsT = 0; b.leanZ = 0; },   // cut short: fold the wings, and it floats back down
      update(a) {
        const k = clamp((a.t - 0.6) / 1.2, 0, 1) * clamp((a.dur - a.t) / 1.2, 0, 1);
        b.hover = (0.85 + 0.12 * Math.sin(a.t * 2.2)) * k;
        b.yawT = faceCamera() + 0.5 * Math.sin(a.t * 0.8); b.leanZ = 0.08 * Math.sin(a.t * 1.7);
        if (a.t > a.dur) { b.hover = 0; b.wingsT = 0; b.leanZ = 0; return true; } return false; } },
    tantrum: { start(a) { b.expr = 7; b.mouthT = 0.4; b.yawT = faceCamera(); a.n = 0; a.next = 0.2; },
      update(a) { b.leanX = 0.1 * Math.sin(a.t * 14);
        if (a.t > a.next && a.n < 3 && !b.air) { a.n++; a.next = a.t + 0.7; hop(b.x, b.z); addFx(6, b.x, b.y + 1.15 * SZ, b.z, 2, 0.2, 0.22, 0.6, 1.2); }
        if (a.t > 2.6) { b.leanX = 0; return true; } return false; } },
    stretch: { start(a) { b.yawT = faceCamera(); b.expr = 2; },
      update(a) { b.syT = a.t < 1.4 ? 1.22 : 1;
        if (a.t > 0.5 && a.t < 1.5) { b.expr = 3; b.mouthT = 1; } else if (a.t >= 1.5) { b.expr = 1; b.mouthT = 0.6; }
        return a.t > 2.4; } },
    catchSnow: { start(a) { b.expr = 6; b.mouthT = 0.5; b.yawT = faceCamera() + rnd(-0.6, 0.6); a.next = 0.4; },
      update(a) { b.leanX = -0.2;
        if (a.t > a.next && !b.air) { a.next = a.t + rnd(0.6, 1.1); hop(b.x + rnd(-0.4, 0.4), b.z + rnd(-0.4, 0.4)); b.yawT += rnd(-0.5, 0.5); }
        if (a.t > 4.2) { b.leanX = 0; b.expr = 1; return true; } return false; } },
    snuggle: { start(a) { a.phase = 0; b.expr = 1; },
      update(a) {
        if (!bot.on) return true;
        if (a.phase === 0) { if (toward(a, bot.x, bot.z, TOUCH + 0.12)) { a.phase = 1; a.t1 = a.t; } return a.t > 12; }
        b.yawT = Math.atan2(bot.x - b.x, bot.z - b.z); b.leanX = 0.12; b.mouthT = 0.6;
        if (Math.random() < 0.02) addFx(0, (b.x + bot.x) / 2, b.y + 1.2 * SZ, (b.z + bot.z) / 2, 1, 0.2, 0.14, 1, 1.4);
        if (a.t - a.t1 > 4.5) { b.leanX = 0; return true; } return false; } },
    feelSick: { start(a) { b.expr = 8; b.mouthT = 0.2; b.yawT = faceCamera(); },
      update(a) { b.syT = 0.88 + 0.03 * Math.sin(a.t * 1.3); b.leanZ = 0.06 * Math.sin(a.t * 0.9);
        if (a.t > 4) { b.leanZ = 0; b.syT = 1; return true; } return false; } },
    hide: { start(a) { a.phase = 0; b.expr = 3; b.mouthT = 1; },
      update(a) {
        if (!bot.on) return true;
        const hx = bot.x + cam.fwd[0] * (TOUCH + 0.1), hz = bot.z + cam.fwd[2] * (TOUCH + 0.1);   // behind the helper, as seen from here
        if (a.phase === 0) { if (toward(a, hx, hz, 0.4)) { a.phase = 1; a.t1 = a.t; } return a.t > 6; }
        b.yawT = faceCamera(); b.leanZ = 0.05 * Math.sin(a.t * 30); b.expr = 8;
        if (a.t - a.t1 > 3.5) { b.leanZ = 0; b.expr = 0; return true; } return false; } },
    chase: { start(a) { b.expr = 1; b.mouthT = 1; }, update(a) { if (!game.on) return true; toward(a, bot.x, bot.z, TOUCH + 0.1); return false; } },
    battle: { start(a) { b.expr = 5; }, update() { return !battle.on; } },
  });
  // What the droplet chooses next: shaped by its forms, its needs, and the time of day.
  const DAY_PLAN = {
    dawn:    { nap: 1.5, stretch: 2, lookAround: 1.5, idle: 1.5, skyGaze: 1, stargaze: 1, bubbles: 0.6 },
    morning: { stretch: 1, wander: 1.6, catchSnow: 1, dance: 0.8, idle: 1, lookAround: 0.6, giggle: 0.4, wink: 0.4, blep: 0.3, snuggle: 0.5, spin: 0.3,
               kickBall: 1.2, ballWithSprig: 0.9, twins: 0.9, buildTower: 0.8, bubbles: 0.8, bellySlide: 0.9, buildSnowman: 0.7, spinTop: 0.6 },
    day:     { wander: 1.6, dance: 0.8, spin: 0.4, catchSnow: 0.6, idle: 1, lookAround: 0.5, giggle: 0.4, wink: 0.3, blep: 0.4, nap: 0.2, snuggle: 0.5,
               kickBall: 1.2, ballWithSprig: 1, twins: 1, buildTower: 0.9, bubbles: 0.8, bellySlide: 1, buildSnowman: 0.8, spinTop: 0.7 },
    evening: { skyGaze: 0.8, nap: 0.6, wander: 1.4, idle: 1.4, snuggle: 0.8, lookAround: 0.7, dance: 0.4, catchSnow: 0.6, blep: 0.3,
               stargaze: 1.2, spinTop: 0.7, bubbles: 0.8, buildTower: 0.5, twins: 0.6, kickBall: 0.5, buildSnowman: 0.5, bellySlide: 0.5 },
    night:   { nap: 1.6, shiver: 1, snuggle: 1.5, lookAround: 1, skyGaze: 0.8, wander: 0.7, idle: 1, stargaze: 1.2, spinTop: 0.5, bubbles: 0.5, twins: 0.4 },
  };
  // Whether a game can be played just now (its toy free, its partner about).
  function available(k) {
    const free = (id) => { const t = toy(id); return !(t.state === 'held' && t.holder === 'bot') && !t.intoBox; };
    switch (k) {
      case 'snuggle': return bot.on && !bot.dead && b.form.prickly < 0.4;
      case 'ballWithSprig': return free('ball') && bot.on && !bot.dead && !bot.carried && bot.battery > 0.45 && !battle.on && ['hover', 'patrol', 'beep', 'dance', 'cheer'].includes(bot.act.name);
      case 'kickBall': return free('ball');
      case 'spinTop': return free('top');
      case 'bubbles': return free('wand');
      case 'stargaze': return free('scope');
      case 'buildTower': return tower.n === 0 && [0, 1, 2, 3].every((i) => free('block' + i));
      case 'buildSnowman': return WINTER && (!snowman || snowman.stage < 4);   // a new one, or finishing one it started
      case 'bellySlide': case 'catchSnow': return WINTER;
      case 'twins': return dropCount() === 1;
    }
    return true;
  }

  function gazeSky() {
    const which = sky.moonUp > 0.5 ? 'moon' : sky.sunUp ? 'sun' : null;
    if (!which) return startAct('lookAround');
    b.act = { name: 'skyGaze', t: 0, which, dir: which === 'sun' ? sky.sun : sky.moon }; LIB.skyGaze.start(b.act);
  }
  chooseAct = function () {
    if (!b.present) return startAct('idle');
    if (battle.on) return startAct('battle');
    if (pet.foods.some((f) => f.eaten < 0)) return startAct('eat');
    const F = b.form, per = period(), r = Math.random();
    if (F.devil > 0.6 && r < 0.4) return startAct('tantrum');
    if ((F.imp > 0.6 || F.ghost > 0.6) && clock > (b.prankAt || 0) && r < 0.5) { b.prankAt = clock + rnd(15, 30); return startAct('prank'); }
    if (F.sick > 0.5 && r < 0.4) return startAct('feelSick');
    if ((pet.energy < 0.25 || F.sleepy > 0.5) && r < 0.6) return startAct('nap');
    if (pet.happy > 0.88 - 0.12 * pet.aff.wings && clock > b.flyAt && r < 0.3) { b.flyAt = clock + rnd(70, 160); return startAct('fly'); }
    if ((pet.hunger > 0.75 || pet.happy < 0.3) && r < 0.5) return startAct('mope');
    if (b.mani === 'sugar' && r < 0.55) return startAct(Math.random() < 0.5 ? 'dance' : 'wander');   // too fizzy to sit still
    // A snowman left half-built is not forgotten: it goes back to finish it soon (or it melts, see worldTick).
    if (snowman && snowman.stage < 4 && WINTER && pet.energy > 0.2 && r < 0.45) return startAct('buildSnowman');
    if (b.swim) { b.gotoTarget = viewSpot(1.2); return startAct('goto'); }   // somehow in the water: straight back onto the plaza
    const W = Object.entries(DAY_PLAN[per]).filter(([k]) => available(k) && (!TOY_ACTS.includes(k) || pet.energy > 0.2));
    let x = Math.random() * W.reduce((s, [, w]) => s + w, 0);
    for (const [k, w] of W) { x -= w; if (x <= 0) return k === 'skyGaze' ? gazeSky() : startAct(k); }
    startAct('idle');
  };

  // ---------------- Sprig, the robot helper
  const BS = 0.97;   // the helper's size (everything about it, reach, hands, battles, collision, is scaled from this)
  // Collision: each has a round footprint, and they never overlap (TOUCH is the closest their centres get).
  const D_RAD = 0.47 * SZ * 0.92, B_RAD = 0.3 * BS, TOUCH = D_RAD + B_RAD;
  function collide() {
    if (!bot.on || !b.present || bot.carried || b.carried) return;
    let dx = b.x - bot.x, dz = b.z - bot.z, d = Math.hypot(dx, dz);
    if (d >= TOUCH) return;
    if (d < 1e-4) { dx = 1; dz = 0; d = 1; } else { dx /= d; dz /= d; }
    const over = TOUCH - d, dShare = b.air ? 0.3 : 0;   // a last resort: the helper eases aside; the droplet is never shoved
    b.x += dx * over * dShare; b.z += dz * over * dShare;
    bot.x -= dx * over * (1 - dShare); bot.z -= dz * over * (1 - dShare);
    if (b.air) { const vn = b.vx * dx + b.vz * dz; if (vn < 0) { b.vx -= vn * dx; b.vz -= vn * dz; } }
    const vb = bot.vx * -dx + bot.vz * -dz; if (vb < 0) { bot.vx += vb * dx; bot.vz += vb * dz; }
  }
  // A hop whose path would pass through the helper bends around it (it picks the side it is already on).
  function aroundBot(dx, dz) {
    if (!bot.on || !b.present) return [dx, dz];
    const L = Math.hypot(dx, dz); if (L < 0.05) return [dx, dz];
    const rx = bot.x - b.x, rz = bot.z - b.z, u = clamp((rx * dx + rz * dz) / (L * L), 0, 1);
    const cx = b.x + dx * u - bot.x, cz = b.z + dz * u - bot.z;
    if (Math.hypot(cx, cz) > TOUCH + 0.12) return [dx, dz];
    const side = (dx * rz - dz * rx) > 0 ? -1 : 1;   // turn away from the side the helper is on
    for (const ang of [0.5, 0.85, 1.2, 1.6]) {
      const c = Math.cos(ang * side), sn = Math.sin(ang * side), nx = dx * c - dz * sn, nz = dx * sn + dz * c;
      const k = Math.min(1, Math.hypot(rx, rz) / L) * 0.9, ex = nx * k, ez = nz * k;   // a shorter hop past it
      const w = clamp((rx * ex + rz * ez) / (k * k * L * L || 1), 0, 1), qx = b.x + ex * w - bot.x, qz = b.z + ez * w - bot.z;
      if (Math.hypot(qx, qz) > TOUCH + 0.12 && Math.hypot(b.x + ex - bot.x, b.z + ez - bot.z) > TOUCH + 0.05) return [ex, ez];
    }
    return [0, 0];   // nowhere clear: hop in place and try again
  }
  // Keep a landing spot clear of the helper and its station.
  function clearOfBot(x, z) {
    if (bot.on) { const dx = x - bot.x, dz = z - bot.z, d = Math.hypot(dx, dz) || 1; if (d < TOUCH + 0.05) { x = bot.x + dx / d * (TOUCH + 0.05); z = bot.z + dz / d * (TOUCH + 0.05); } }
    const sx = x - STATION.x, sz = z - STATION.z, sd = Math.hypot(sx, sz) || 1, sr = STATION.r + D_RAD;
    if (sd < sr) { x = STATION.x + sx / sd * sr; z = STATION.z + sz / sd * sr; }
    return [x, z];
  }
  const bot = { on: false, x: 1.8, z: 1.6, y: CFG.plazaTop + 0.22, vx: 0, vz: 0, tx: null, tz: null, goSpeed: 2, yaw: -0.5, yawT: -0.5,
    pitch: 0, bow: 0, roll: 0, spin: 0, headYaw: 0, headPitch: 0, headPitchT: 0, headScan: null, look: null,
    arms: [{ p: 0.1, r: 0.12, pT: 0.1, rT: 0.12 }, { p: 0.1, r: 0.12, pT: 0.1, rT: 0.12 }],
    armor: 0, armorT: 0, shieldSw: 0, shieldSwV: 0, pvx: 0, pvz: 0, eye: { sx: 1, sy: 1, sxT: 1, syT: 1 }, blink: 1, blinkAt: 3, hoverH: 0.22, hoverT: 0.22, carry: null, act: { name: 'hover', t: 0 },
    battery: 1, lastPet: -99, lastBattle: -150, lastGame: -60, wokeDay: '', recoil: 0, near: 1.1, close: false, thinkAt: 0, wasOn: false };
  function botGo(tx, tz, speed = 2) { bot.tx = tx; bot.tz = tz; bot.goSpeed = speed; return Math.hypot(tx - bot.x, tz - bot.z) < 0.2; }
  function restPose() {
    for (const a of bot.arms) { a.pT = 0.1; a.rT = 0.12; }
    bot.eye.sxT = 1; bot.eye.syT = 1; bot.hoverT = 0.22; bot.armorT = 0; bot.headPitchT = 0; bot.headScan = null; bot.bow = 0; bot.close = false;
  }
  const happyEyes = () => { bot.eye.sxT = 1.15; bot.eye.syT = 0.45; };
  function beep(v = 0) { addFx2({ kind: 12, x: bot.x + rnd(-0.15, 0.15), y: bot.y + 1.2 * BS, z: bot.z, v, size: 0.12, rise: 0.7, dur: 1.5 }); }
  // Is a spot on the plaza comfortably inside the frame? (The plaza is bigger than the view.)
  function inView(x, z, m = 0.82) { if (!cam.vp) return true; const [nx, ny] = project(x, CFG.plazaTop + 0.4, z); return Math.abs(nx) < m && ny > -0.85 && ny < 0.6; }
  function spotNearDroplet(r) {
    let best = null;
    for (let k = 0; k < 12; k++) {
      const toCam = Math.atan2(cam.pos[0] - b.x, cam.pos[2] - b.z), a = toCam + (Math.random() < 0.5 ? -1 : 1) * rnd(0.8, 1.6);
      let x = clamp(b.x + Math.sin(a) * r, -P + 0.6, P - 0.6), z = clamp(b.z + Math.cos(a) * r, -P + 0.6, P - 0.6);
      [x, z] = pushOutOfTree(x, z, 0.5);
      best = [x, z]; if (inView(x, z)) break;
    }
    return best;
  }
  const viewSpot = (m) => { let s; for (let k = 0; k < 30; k++) { s = spot(m); if (inView(...s, 0.75) && !inChargeZone(s[0], s[1], 0.3)) break; } return s; };
  // Walk a list of waypoints in guard mode: go, stop, sweep the head across the dark, go on.
  function patrolStep(a, speed, pause, dt) {
    bot.armorT = 1; bot.eye.sxT = 1.2; bot.eye.syT = 0.6; bot.hoverT = 0.3;
    for (const m of bot.arms) { m.pT = 0.25; m.rT = 0.1; } bot.arms[1].pT = 1.3; bot.arms[1].rT = 0.22;   // shield up, held clear of the body
    if (a.i >= a.spots.length) return true;
    if (a.wait > 0) { a.wait -= dt; bot.headScan = 1.1 * Math.sin((a.t - a.t1) * 1.3); bot.look = a.face; return false; }
    bot.headScan = 0.25 * Math.sin(a.t * 2); bot.look = null;
    if (botGo(...a.spots[a.i], speed)) {
      const [x, z] = a.spots[a.i]; a.i++; a.t1 = a.t; a.wait = pause * rnd(0.8, 1.3);
      a.face = [x + (x - (a.centre ? a.centre[0] : 0)), z + (z - (a.centre ? a.centre[1] : 0))];   // look outward, away from what it guards
    }
    return false;
  }
  function botStart(name) { bot.act = { name, t: 0 }; restPose(); BOT[name].start(bot.act); }
  const BOT = {
    // For the still picture only: hover in place facing the camera, waving.
    pose: { start(a) {}, update(a) { bot.yawT = Math.atan2(cam.pos[0] - bot.x, cam.pos[2] - bot.z) - 0.15; bot.look = [cam.pos[0], cam.pos[2]]; happyEyes();
        bot.arms[0].pT = 0.2; bot.arms[0].rT = 0.1; bot.arms[1].pT = 2.7; bot.arms[1].rT = 0.35 + 0.1 * Math.sin(a.t * 2); bot.hoverT = 0.24; bot.armorT = 0; return false; } },
    hover: { start(a) { a.dur = rnd(6, 14);
        // Its own spot, well away from the droplet; it goes over only for a reason (care, guard, play).
        a.spot = Math.hypot(bot.x - b.x, bot.z - b.z) > 2.8 && Math.random() < 0.6 ? [bot.x, bot.z] : viewSpot(1.2);
        for (let k = 0; k < 10 && Math.hypot(a.spot[0] - b.x, a.spot[1] - b.z) < 3; k++) a.spot = viewSpot(1.2); },
      update(a) { botGo(...a.spot, 0.9); bot.look = Math.random() < 0.01 ? null : bot.look || [b.x, b.z]; return a.t > a.dur; } },
    patrol: { start(a) {   // a loop around the plaza's edge, starting from the nearest corner
        const m = P - 1.3, ring = [[-m, m * 0.6], [-m * 0.3, m * 0.95], [m * 0.5, m * 0.9], [m, m * 0.2], [m * 0.7, -m * 0.35], [m * 0.1, -m * 0.55], [-m, -m * 0.35]];
        let i0 = 0; ring.forEach((p, i) => { if (Math.hypot(p[0] - bot.x, p[1] - bot.z) < Math.hypot(ring[i0][0] - bot.x, ring[i0][1] - bot.z)) i0 = i; });
        const dir = Math.random() < 0.5 ? 1 : -1;
        a.spots = []; for (let k = 0; k < 4; k++) { let [x, z] = ring[(i0 + dir * k + ring.length * 4) % ring.length]; [x, z] = pushOutOfTree(x, z, 0.6); a.spots.push([x, z]); }
        a.i = 0; a.wait = 0; },
      update(a, dt) { return patrolStep(a, 1.3, 1.4, dt) || a.t > 40; } },
    beep: { start(a) { a.next = 0.2; }, update(a) { bot.look = [b.x, b.z]; happyEyes(); bot.hoverT = 0.26 + 0.06 * Math.sin(a.t * 6);
      if (a.t > a.next) { a.next = a.t + rnd(0.35, 0.6); beep(Math.random()); } return a.t > 2.4; } },
    clean: { start(a) { a.p = pet.poops.find((p) => p.clean < 0); a.phase = 0; },
      update(a) {
        const p = a.p; if (!p || (p.clean >= 0 && a.phase === 0)) return true;
        bot.look = [p.x, p.z];
        if (a.phase === 0) { const dx = bot.x - p.x, dz = bot.z - p.z, d = Math.hypot(dx, dz) || 1;
          const [gx, gz] = settle(p.x + dx / d * 0.45, p.z + dz / d * 0.45, botObs(), BOUND_B);   // the nearest spot it can actually stand on
          if (botGo(gx, gz, 2.2) || d < 0.75) { a.phase = 1; a.t1 = a.t; }
          if (a.t > 20) { [p.x, p.z] = settle(p.x, p.z, botObs(), BOUND_B); } return a.t > 25; }
        bot.headPitchT = 0.5; bot.hoverT = 0.14; for (const m of bot.arms) { m.pT = 0.9; m.rT = 0.05; }
        if (Math.random() < 0.6) addFx2({ kind: 1, x: p.x + rnd(-0.15, 0.15), y: CFG.plazaTop + 0.12, z: p.z + rnd(-0.15, 0.15), vx: (bot.x - p.x) * 1.5, vy: 0.55, vz: (bot.z - p.z) * 1.5, size: 0.07, dur: 0.6 });
        if (a.t - a.t1 > 1.6 && p.clean < 0) { p.clean = clock; pet.happy = clamp(pet.happy + 0.05, 0, 1); savePet(); beep(1);
          if (canInteract() && !asleep() && b.act && ['idle', 'wander', 'lookAround', 'mope'].includes(b.act.name)) startAct('relieved'); }
        return a.t - a.t1 > 2.1; } },
    feed: { start(a) { a.phase = 0;   // it fetches a treat: a peppermint off the tree at Christmas, otherwise one from the toy box
        a.src = TREE.on ? [TREE.x, TREE.z, TREE.fence + 0.5] : [TOYBOX.x, TOYBOX.z, TOYBOX.r + 0.55];
        const [sx, sz, sr] = a.src, d = Math.hypot(bot.x - sx, bot.z - sz) || 1;
        a.pick = [sx + (bot.x - sx) / d * sr, sz + (bot.z - sz) / d * sr]; },
      update(a) {
        if (a.phase === 0) { bot.look = [a.src[0], a.src[1]]; if (botGo(...a.pick, 2.4)) { a.phase = 1; a.t1 = a.t; } return a.t > 15; }
        if (a.phase === 1) { bot.look = [a.src[0], a.src[1]]; bot.bow = 0.45; for (const m of bot.arms) m.pT = 1.0;
          if (a.t - a.t1 > 0.8) { bot.carry = 'mint'; beep(1); a.phase = 2; bot.bow = 0; } return false; }
        for (const m of bot.arms) { m.pT = 1.25; m.rT = 0.02; }
        if (a.phase === 2) {
          let ux = bot.x - b.x, uz = bot.z - b.z; const d = Math.hypot(ux, uz) || 1; ux /= d; uz /= d;
          let fx = clamp(b.x + ux * 1.35, -P + 0.8, P - 0.8), fz = clamp(b.z + uz * 1.35, -P + 0.8, P - 0.8);
          [fx, fz] = dropReach(fx, fz);
          if (Math.hypot(fx - NEST.x, fz - NEST.z) < NEST.r + 0.4) [fx, fz] = dropReach(...spot(1));
          a.drop = [fx, fz]; bot.look = [b.x, b.z];
          if (botGo(fx + ux * 0.5, fz + uz * 0.5, 1.8)) { a.phase = 3; a.t1 = a.t; } return a.t > 30; }
        if (a.phase === 3) { bot.hoverT = 0.12; for (const m of bot.arms) m.pT = 0.85;
          if (a.t - a.t1 > 0.5) { pet.foods.push({ x: a.drop[0], y: CFG.plazaTop + 0.35, z: a.drop[1], vy: 0, spin: rnd(0, 6), landed: false, eaten: -1 });
            bot.carry = null; beep(1); a.phase = 4; a.t1 = a.t;
            if (canInteract() && !asleep() && b.act.name !== 'eat') startAct('eat'); } return false; }
        const ux = bot.x - a.drop[0], uz = bot.z - a.drop[1], d = Math.hypot(ux, uz) || 1;
        botGo(a.drop[0] + ux / d * 1.7, a.drop[1] + uz / d * 1.7, 1.2); happyEyes();
        return a.t - a.t1 > 1.4; } },
    pet: { start(a) { a.phase = 0; a.comfort = pet.happy < 0.45 || b.form.devil > 0.3 || b.form.sick > 0.3; a.wake = false; },
      update(a) {
        if (!b.present || b.swim || b.air && a.phase === 0 && a.t > 6) return true;
        const dx = bot.x - b.x, dz = bot.z - b.z, d = Math.hypot(dx, dz) || 1, ux = dx / d, uz = dz / d;
        bot.close = true; bot.look = [b.x, b.z];
        if (a.phase === 0) {
          if (botGo(b.x + ux * (TOUCH + 0.04), b.z + uz * (TOUCH + 0.04), 1.8) || a.t > 10) { a.phase = 1; a.t1 = a.t;
            if (a.wake && asleep()) { /* a gentle pat wakes it */ }
            else if (canInteract() && !asleep()) { startAct('petted'); b.yawT = Math.atan2(bot.x - b.x, bot.z - b.z); } }
          return a.t > 14; }
        botGo(b.x + ux * (TOUCH + 0.04), b.z + uz * (TOUCH + 0.04), 1);
        const k = a.t - a.t1; bot.hoverT = 0.5; bot.arms[0].pT = 1.95 + 0.22 * Math.sin(k * 12); bot.arms[0].rT = -0.15; happyEyes();
        if (k > 2.4) {
          bot.lastPet = clock; if (a.comfort) pet.happy = clamp(pet.happy + 0.15, 0, 1);
          if (a.wake && asleep()) { bot.wokeDay = today(); pet.energy = Math.max(pet.energy, 0.75); startAct('stretch'); beep(1); }
          return true; }
        return false; } },
    wake: { start(a) { BOT.pet.start(a); a.wake = true; }, update(a, dt) { return BOT.pet.update(a, dt); } },
    guard: { start(a) { a.dur = rnd(20, 32); },
      update(a, dt) {
        const sleeping = asleep();
        // The loop goes round whatever it is protecting: the nest while the droplet sleeps, otherwise the droplet itself.
        const c = sleeping ? [NEST.x, NEST.z] : [b.x, b.z], r = sleeping ? NEST.r + 1.0 : TOUCH + 1.4;
        if (!a.spots || a.i >= a.spots.length || Math.hypot(c[0] - a.centre[0], c[1] - a.centre[1]) > 1.5) {
          a.centre = c; a.spots = []; a.i = 0; a.wait = 0;
          const a0 = Math.atan2(bot.z - c[1], bot.x - c[0]), dir = a.dir || (a.dir = Math.random() < 0.5 ? 1 : -1), m = P - 0.6;
          for (let k = 1; k <= 6; k++) { const an = a0 + dir * k * Math.PI / 3; let x = clamp(c[0] + Math.cos(an) * r, -m, m), z = clamp(c[1] + Math.sin(an) * r, -m, m);
            [x, z] = pushOutOfTree(x, z, 0.6); if (Math.hypot(x - c[0], z - c[1]) > r * 0.7) a.spots.push([x, z]); }
        }
        patrolStep(a, 1.1, 2.2, dt);
        // Whatever watches from the dark slinks away when the helper's gaze sweeps over it.
        const lookDir = bot.yaw + bot.headYaw;
        for (const e of EYES) {
          if (e.open < 0.3) continue;
          if (Math.abs(wrapA(Math.atan2(e.x - bot.x, e.z - bot.z) - lookDir)) < 0.32) {
            e.want = 0; e.next = clock + rnd(5, 9);
            if (!a.spotted || a.t > a.spotted) { a.spotted = a.t + 3; addFx(3, bot.x, bot.y + 1.45 * BS, bot.z, 1, 0, 0.29, 0.3, 1.0); }
          }
        }
        return (!sleeping && night < 0.5) || a.t > a.dur; } },
    recharge: { start(a) { a.phase = 0; },
      update(a, dt) {
        if (a.phase === 0) { bot.look = [STATION.x, STATION.z]; bot.close = true;
          if (botGo(STATION.x, STATION.z, 1.6)) { a.phase = 1; a.t1 = a.t; beep(1); } return a.t > 20; }
        bot.close = true; botGo(STATION.x, STATION.z, 0.5);
        bot.yawT = STATION.yaw; bot.look = null;   // back to the post, facing out
        bot.hoverT = 0.06; bot.eye.syT = 0.25; for (const m of bot.arms) { m.pT = 0.05; m.rT = 0.05; }
        if (a.thankDrone && a.t - (a.t1 || 0) < 3) {   // it blinks on and waves up at the drone that brought it
          bot.headScan = 0; bot.headPitchT = -0.6; bot.eye.syT = 1; happyEyes(); bot.arms[0].pT = 2.6 + 0.35 * Math.sin(a.t * 12); bot.arms[0].rT = 0.3;
          if (Math.random() < 0.03) beep(1);
        } else { bot.headPitchT = 0; bot.headScan = null; }
        bot.battery = Math.min(1, bot.battery + dt / 50);
        if (Math.random() < dt * 14) { const an = rnd(0, 6.28), r = rnd(0.4, 0.47);
          addFx2({ kind: 1, x: STATION.x + Math.cos(an) * r, y: CFG.plazaTop + 0.1, z: STATION.z + Math.sin(an) * r, vy: 0.9, size: 0.06, dur: 0.8 }); }
        if (bot.battery >= 1) { beep(1); return true; }
        return a.t > 120; } },   // it rests until it is full
    dance: { start(a) { a.spot = spotNearDroplet(2.1); },
      update(a) { botGo(...a.spot, 1.4); bot.look = [b.x, b.z]; happyEyes();
        bot.spin = Math.sin(a.t * 1.4) * 2.5; bot.hoverT = 0.28 + 0.14 * Math.abs(Math.sin(a.t * 3.5));
        bot.arms[0].pT = 2.3 + 0.5 * Math.sin(a.t * 7); bot.arms[1].pT = 2.3 + 0.5 * Math.sin(a.t * 7 + Math.PI);
        if (a.t > 1.5 && !(b.act && b.act.name === 'dance')) { bot.spin = 0; return true; } return a.t > 12; } },
    cheer: { start(a) { a.dur = 3; },
      update(a) { bot.look = [b.x, b.z]; happyEyes(); for (const m of bot.arms) m.pT = 2.6;
        bot.arms[0].rT = 0.15 + 0.35 * Math.abs(Math.sin(a.t * 11)); bot.arms[1].rT = bot.arms[0].rT;
        bot.hoverT = 0.25 + 0.2 * Math.abs(Math.sin(a.t * 6)); if (Math.random() < 0.05) beep(1);
        return a.t > a.dur; } },
    tag: { start(a) { game.on = true; a.dur = rnd(9, 13); a.ang = Math.atan2(bot.z, bot.x - 0.6); startAct('chase'); beep(1); },
      update(a, dt) {
        a.ang += dt * (a.t < a.dur ? 0.75 : 0.2);
        botGo(0.6 + Math.cos(a.ang) * 3.2, Math.sin(a.ang) * 3.2, a.t < a.dur ? 2.6 : 0.6); bot.look = null; happyEyes();
        if ((a.t > a.dur && Math.hypot(bot.x - b.x, bot.z - b.z) < TOUCH + 0.25) || a.t > a.dur + 5 || !b.act || b.act.name !== 'chase') {
          game.on = false; bot.near = 1.1; bot.lastGame = clock; pet.happy = clamp(pet.happy + 0.1, 0, 1);
          addFx(0, (b.x + bot.x) / 2, b.y + 1.2 * SZ, (b.z + bot.z) / 2, 4, 0.4, 0.15, 1.2, 1.6);
          startAct('giggle'); botStart('cheer'); return false; }
        return false; } },
    battle: { start() {}, update() { return !battle.on; } },
  };
  const game = { on: false };
  let toss = null;   // a thrown battery: from a to b over T seconds
  // Out of power before it reached the station: it sinks to the grass, eyes off, until someone helps.
  BOT.dead = { start(a) { bot.dead = true; bot.deadAt = clock; addFx(6, bot.x, bot.y + 0.9 * BS, bot.z, 2, 0.1, 0.16, 0.5, 1.2); },
    update(a) { botGo(bot.x, bot.z, 0); bot.look = null; bot.hoverT = -0.05; bot.headPitchT = 0.55; bot.headScan = 0.25;
      bot.eye.syT = 0.03; bot.eye.sxT = 0.6; for (const m of bot.arms) { m.pT = -0.15; m.rT = 0.35; }
      if (Math.random() < 0.004) addFx(6, bot.x, bot.y + 0.9 * BS, bot.z, 1, 0.05, 0.12, 0.4, 1);
      if (a.t > 90) { bot.battery = 0.12; bot.dead = false; addFx(1, bot.x, bot.y + 1.0 * BS, bot.z, 4, 0.2, 0.08, 0.4, 0.8); return true; }   // its reserve cell, if nobody comes
      return !bot.dead; } };
  // Hanging from the rescue drone: arms dangle, and if it is flat, its eyes stay off.
  BOT.carried = { start(a) { a.wasDead = bot.dead; bot.spin = 0; },
    update(a) { for (const m of bot.arms) { m.pT = -0.05; m.rT = 0.45; } bot.headPitchT = 0.2; bot.headScan = 0;
      if (a.wasDead) { bot.eye.syT = 0.03; bot.eye.sxT = 0.6; } else { bot.eye.syT = 1.15; bot.eye.sxT = 1.1; if (Math.random() < 0.01) beep(Math.random()); }
      return !bot.carried; } };
  // Back on! A bonk on the head and it blinks awake, bounces, spins and says thank you.
  BOT.thanks = { start(a) { bot.dead = false; bot.battery = 0.29; a.notes = 0; },
    update(a) { bot.look = [b.x, b.z]; bot.headScan = null;
      bot.eye.syT = a.t < 0.5 ? (Math.floor(a.t * 12) % 2 ? 1.1 : 0.05) : 1.2; bot.eye.sxT = 1.1;
      bot.hoverT = a.t < 0.6 ? 0.05 : 0.3 + 0.25 * Math.abs(Math.sin((a.t - 0.6) * 5)) * Math.max(0, 1 - (a.t - 0.6) / 1.6);
      bot.spin = a.t > 0.7 && a.t < 1.5 ? (a.t - 0.7) / 0.8 * Math.PI * 2 : 0;
      if (a.t > 1.5) { happyEyes(); for (const m of bot.arms) m.pT = 2.4; }
      if (a.t > 0.6 + a.notes * 0.3 && a.notes < 5) { a.notes++; beep(Math.random()); }
      if (a.t > 1.6 && a.t < 1.65) addFx(0, (b.x + bot.x) / 2, bot.y + 1.2 * BS, (b.z + bot.z) / 2, 4, 0.3, 0.15, 0.9, 1.5);
      return a.t > 2.8; } };
  LIB.tossBattery = { start(a) { a.phase = 0; b.expr = 3; b.mouthT = 1; b.yawT = Math.atan2(bot.x - b.x, bot.z - b.z); addFx(3, b.x, b.y + 1.3 * SZ, b.z, 1, 0, 0.44, 0.35, 1.0); },
    update(a) {
      if (!bot.dead && a.phase < 3) return true;
      if (a.phase === 0) { b.yawT = Math.atan2(bot.x - b.x, bot.z - b.z); if (a.t > 0.9) a.phase = 1; return false; }
      if (a.phase === 1) {   // over to a throwing spot, a couple of metres off
        const dx = b.x - bot.x, dz = b.z - bot.z, d = Math.hypot(dx, dz) || 1;
        if (d < 2.6 && d > 1.6 || toward(a, bot.x + dx / d * 2.1, bot.z + dz / d * 2.1, 0.35) || a.t > 10) { a.phase = 2; a.t1 = a.t; }
        return false; }
      b.yawT = Math.atan2(bot.x - b.x, bot.z - b.z);
      if (a.phase === 2) {   // wind up...
        const k = a.t - a.t1; b.expr = 5; b.syT = 0.82; b.leanX = -0.22;
        if (k > 0.55) { b.syT = 1.1; b.leanX = 0.25; b.expr = 1; b.svy += 3;
          toss = { a: [b.x, b.y + 0.75 * SZ, b.z], b: [bot.x, bot.y + 1.05 * BS, bot.z], t0: clock, T: 0.75 }; a.phase = 3; a.t1 = a.t; }
        return false; }
      const k = a.t - a.t1;
      if (a.phase === 3 && k > 0.75) {   // ...bonk!
        toss = null; a.phase = 4; a.t1 = a.t;
        const h = [bot.x, bot.y + 1.05 * BS, bot.z];
        addFx2({ kind: 7, x: h[0], y: h[1], z: h[2], size: 0.8, dur: 0.35, v: 1 });
        for (let i = 0; i < 4; i++) addFx2({ kind: 8, x: h[0] + rnd(-0.25, 0.25), y: h[1] + rnd(-0.2, 0.2), z: h[2], size: 0.22, dur: 0.18, v: Math.random() });
        addFx(1, h[0], h[1], h[2], 8, 0.3, 0.1, 0.5, 0.8);
        bot.recoil = 0.6; botStart('thanks');
      }
      if (a.phase === 4) { b.leanX = 0; b.syT = 1; b.expr = 1; b.mouthT = 1;
        if (k > 0.6 && k < 0.65 && !b.air) hop(b.x, b.z);
        return k > 2.2; }
      return false; } };
  function botThink() {
    if (b.mani && clock - b.maniAt < 5 && bot.battery > 0.3 && bot.lastManiCheer !== b.maniAt) { bot.lastManiCheer = b.maniAt; return botStart('cheer'); }
    if (battle.on) return botStart('battle');
    if (bot.battery < Math.max(0.3, 0.12 + Math.hypot(bot.x - STATION.x, bot.z - STATION.z) * 1.6 / (1.4 * 150))) return botStart('recharge');
    const per = period(), sleeping = asleep(), dn = b.act ? b.act.name : '';
    if (sleeping && (per === 'morning' || per === 'day') && bot.wokeDay !== today() && b.act.t - (b.act.t0 || 0) > 20) return botStart('wake');
    if (pet.poops.some((p) => p.clean < 0 && clock - p.t0 > 6)) return botStart('clean');
    if (pet.hunger > 0.55 && !pet.foods.some((f) => f.eaten < 0) && dn !== 'eat' && !sleeping) return botStart('feed');
    if (toysToTidy().length && !playing() && clock - (b.lastToyAt || -99) > 20 && bot.battery > 0.45 && Math.random() < 0.6) return botStart('tidy');
    if (sleeping || night > 0.55) return botStart('guard');
    if ((b.form.devil > 0.3 || b.form.sick > 0.4 || pet.happy < 0.4) && b.form.prickly < 0.4 && clock - bot.lastPet > 20 && canInteract()) return botStart('pet');
    if (dn === 'dance') return botStart('dance');
    if (b.form.wings > 0.3) return botStart('cheer');
    const r = Math.random();
    if (r < 0.06 && per !== 'night' && per !== 'dawn' && clock - bot.lastBattle > 240 && canPlay()) return startBattle();
    if (r < 0.13 && (per === 'morning' || per === 'day') && clock - bot.lastGame > 120 && canPlay()) return botStart('tag');
    if (r < 0.24 && clock - bot.lastPet > 50 && canInteract() && !sleeping && b.form.prickly < 0.4) return botStart('pet');
    if (r < 0.36) return botStart('patrol');
    if (r < 0.44) return botStart('beep');
    botStart('hover');
  }
  function botTick(dt) {
    bot.on = b.present;
    if (!bot.on) { bot.wasOn = false; return; }
    if (!bot.wasOn) { bot.wasOn = true; [bot.x, bot.z] = spotNearDroplet(2.2); bot.vx = bot.vz = 0; botStart('hover'); }
    const a = bot.act; a.t += dt;
    // Something more pressing can cut short an idle errand.
    if (clock > bot.thinkAt && ['hover', 'patrol', 'beep'].includes(a.name) && bot.battery >= 0.3) {
      bot.thinkAt = clock + 0.5;
      if (asleep() || night > 0.55 || pet.poops.some((p) => p.clean < 0 && clock - p.t0 > 6) || (pet.hunger > 0.55 && !pet.foods.some((f) => f.eaten < 0))
        || (b.act && b.act.name === 'dance') || b.form.wings > 0.3 || battle.on) return botThink();
    }
    if (BOT[a.name].update(a, dt)) botThink();
    if (bot.carried) return;
    if (!bot.dead && a.name !== 'thanks' && (a.name !== 'recharge' || a.phase === 0)) bot.battery = Math.max(0, bot.battery - dt / 150);   // about two and a half minutes of work
    // Running flat: whatever it is doing (short of a battle), it goes to charge.
    if (bot.battery <= 0 && !bot.dead && !['battle', 'dead', 'thanks'].includes(a.name) && !(a.name === 'recharge' && a.phase === 1)) { botStart('dead'); return; }
    // It heads home in time: what the trip back will cost, with plenty to spare.
    const need = 0.1 + Math.hypot(bot.x - STATION.x, bot.z - STATION.z) * 1.6 / (1.4 * 150);
    if (bot.battery < need && !['recharge', 'battle', 'dead', 'thanks', 'carried'].includes(a.name)) botStart('recharge');
    if (bot.battery < 0.25 && !bot.dead && a.name !== 'thanks') { bot.eye.syT = Math.min(bot.eye.syT, 0.55); bot.hoverT = Math.min(bot.hoverT, 0.12); bot.goSpeed = Math.min(bot.goSpeed, 1.1); }   // tired
  }
  function botPhysics(dt) {
    if (!bot.on) return;
    // Make way: if the droplet is about to land near it, it floats aside for a moment.
    const land = b.pending ? [b.x + b.pending.dx, b.z + b.pending.dz] : b.air ? b.landAt : null;
    if (land && !bot.close && !bot.dead && Math.hypot(land[0] - bot.x, land[1] - bot.z) < TOUCH + 0.45) {
      const ax = bot.x - land[0], az = bot.z - land[1], ad = Math.hypot(ax, az) || 1;
      bot.dodge = [bot.x + ax / ad * 0.9, bot.z + az / ad * 0.9]; bot.dodgeT = clock + 0.9;
    }
    if (bot.carried) { bot.hoverH = bot.y - CFG.plazaTop; return armsAndFace(dt); }
    const obs = botObs();
    let tx = bot.tx ?? bot.x, tz = bot.tz ?? bot.z;
    if (bot.dodge && clock < bot.dodgeT) [tx, tz] = bot.dodge;
    if (Math.hypot(tx - bot.x, tz - bot.z) > 0.3) [tx, tz] = navStep(bot.x, bot.z, tx, tz, obs, BOUND_B, navB);   // round the tree, the nest and the rest
    const dx = tx - bot.x, dz = tz - bot.z, d = Math.hypot(dx, dz);
    const want = d > 0.04 ? Math.min(bot.goSpeed * (bot.dodge && clock < bot.dodgeT ? 1.4 : 1), d * 2.2) : 0;
    let wx = d > 0.04 ? dx / d * want : 0, wz = d > 0.04 ? dz / d * want : 0;
    // Steer around the droplet rather than into it: a sideways bend when its path runs near.
    { const rx = bot.x - b.x, rz = bot.z - b.z, rd = Math.hypot(rx, rz) || 1, R = TOUCH + 0.7;
      const toward = -(wx * rx + wz * rz) / rd;   // speed toward the droplet
      if (rd < R && toward > 0 && (!bot.close || d > 0.5)) {
        const w = clamp(1 - (rd - TOUCH) / 0.7, 0, 1), sd = (wx * rz - wz * rx) > 0 ? 1 : -1;
        const tnx = rz / rd * sd, tnz = -rx / rd * sd;
        wx += (rx / rd * toward + tnx * want * 0.9) * w; wz += (rz / rd * toward + tnz * want * 0.9) * w;
      } }
    bot.vx += (wx - bot.vx) * ease1(4, dt); bot.vz += (wz - bot.vz) * ease1(4, dt);
    bot.x += bot.vx * dt; bot.z += bot.vz * dt;
    { const [nx, nz] = settle(bot.x, bot.z, obs, BOUND_B);
      if (nx !== bot.x || nz !== bot.z) { const ex = nx - bot.x, ez = nz - bot.z, el = Math.hypot(ex, ez) || 1, vn = (bot.vx * ex + bot.vz * ez) / el;
        if (vn < 0) { bot.vx -= vn * ex / el; bot.vz -= vn * ez / el; } bot.x = nx; bot.z = nz; } }
    if (!bot.close) {
      const ex = bot.x - b.x, ez = bot.z - b.z, ed = Math.hypot(ex, ez) || 1;
      if (ed < Math.max(bot.near, TOUCH) && !b.air) { bot.x = b.x + ex / ed * Math.max(bot.near, TOUCH); bot.z = b.z + ez / ed * Math.max(bot.near, TOUCH); }
    }
    const sp = Math.hypot(bot.vx, bot.vz);
    if (sp > 0.35) bot.yawT = Math.atan2(bot.vx, bot.vz); else if (bot.look) bot.yawT = Math.atan2(bot.look[0] - bot.x, bot.look[1] - bot.z);
    if (window.__botFace) bot.yawT = Math.atan2(cam.pos[0] - bot.x, cam.pos[2] - bot.z) + window.__botFace - 1;   // for close-up captures
    bot.yaw += wrapA(bot.yawT - bot.yaw) * ease1(5, dt);
    bot.recoil *= Math.exp(-dt * 3);
    bot.pitch += ((sp * 0.12 + bot.bow - bot.recoil * 0.5) - bot.pitch) * ease1(6, dt);
    bot.roll = 0.04 * Math.sin(clock * 1.3) + clamp(wrapA(bot.yawT - bot.yaw) * -0.15, -0.2, 0.2);
    bot.hoverH += (bot.hoverT - bot.hoverH) * ease1(3, dt);
    bot.y = CFG.plazaTop + bot.hoverH + (bot.hoverT > 0.1 ? 0.035 * Math.sin(clock * 2.4) : 0);
    armsAndFace(dt);
  }
  function armsAndFace(dt) {
    // Head: scans when told to, otherwise watches the droplet's face.
    let hyT = 0, hpT = bot.headPitchT;
    if (bot.headScan != null) hyT = bot.headScan;
    else { const hx = b.x - bot.x, hz = b.z - bot.z; hyT = clamp(wrapA(Math.atan2(hx, hz) - bot.yaw - bot.spin), -1.1, 1.1); if (bot.headPitchT === 0) hpT = -0.25; }
    bot.headYaw += (hyT - bot.headYaw) * ease1(5, dt); bot.headPitch += (hpT - bot.headPitch) * ease1(5, dt);
    for (const a of bot.arms) { a.p += (a.pT - a.p) * ease1(9, dt); a.r += (a.rT - a.r) * ease1(9, dt); }
    if ((bot.armorT > 0.5) !== (bot.armor > 0.5) && Math.abs(bot.armorT - bot.armor) > 0.9) {   // the moment it changes: a clank and a flash
      addFx2({ kind: 7, x: bot.x, y: bot.y + 0.6 * BS, z: bot.z, size: 1.0, dur: 0.4, v: 1 }); addFx(1, bot.x, bot.y + 0.7 * BS, bot.z, 8, 0.35, 0.09, 0.5, 0.7); beep(0.2);
    }
    bot.armor += (bot.armorT - bot.armor) * ease1(5, dt);
    if (bot.armor > 0.01 && dt > 0) {
      // The shield hangs on a sprung hinge: speeding up swings it back, stopping swings it forward, then it settles.
      const ax = (bot.vx - bot.pvx) / dt, az = (bot.vz - bot.pvz) / dt, fwd = ax * Math.sin(bot.yaw) + az * Math.cos(bot.yaw);
      const ddt = Math.min(dt, 1 / 30);
      bot.shieldSwV += (-fwd * 0.35 - 70 * bot.shieldSw - 7 * bot.shieldSwV) * ddt;
      bot.shieldSw = clamp(bot.shieldSw + bot.shieldSwV * ddt, -0.45, 0.45);
      // Contact: if the pose would put the shield into the body, helmet or plates, the arm is pushed outward
      // (and, failing that, the shield hinge gives) until it rests against them instead of passing through.
      const h = { yaw: bot.headYaw, pitch: bot.headPitch, sw: bot.shieldSw };
      shieldResolve(bot.arms[1], h, bot.armor);
      if (h.sw !== bot.shieldSw) { bot.shieldSw = h.sw; bot.shieldSwV = 0; }
    } else { bot.shieldSw = bot.shieldSwV = 0; }
    bot.pvx = bot.vx; bot.pvz = bot.vz;
    const E = bot.eye; E.sx += (E.sxT - E.sx) * ease1(10, dt); E.sy += (E.syT - E.sy) * ease1(10, dt);
    if (clock > bot.blinkAt) { bot.blinkT0 = clock; bot.blinkAt = clock + rnd(2.5, 6); }
    bot.blink = bot.blinkT0 && clock - bot.blinkT0 < 0.14 ? 0.1 : 1;
  }
  // The matrices of every jointed part this frame: the helper's, its carried peppermint, and the droplet's horns.
  function partsThisFrame(model) {
    const out = [];
    if (b.present) out.push(['station', M4.mul(M4.T(STATION.x, CFG.plazaTop, STATION.z), M4.RY(STATION.yaw))]);
    if (bot.on && !flickering('b')) {
      const base = M4.mul(M4.T(bot.x, bot.y, bot.z), M4.mul(M4.RY(bot.yaw + bot.spin), M4.mul(M4.RX(bot.pitch), M4.mul(M4.RZ(bot.roll), M4.S(BS, BS, BS)))));
      const head = M4.mul(base, M4.mul(M4.T(0, 0.56, 0), M4.mul(M4.RY(bot.headYaw), M4.RX(bot.headPitch))));
      const ar = bot.armor, hatK = Math.max(0.001, 1 - ar), pivot = (k) => M4.mul(head, M4.mul(M4.T(0, 0.33, 0), M4.mul(M4.S(k, k, k), M4.T(0, -0.33, 0))));
      out.push(['body', base], ['head', head]);
      if (ar < 0.999) out.push(['hat', pivot(hatK)]);
      if (ar > 0.001) out.push(['helmet', pivot(ar)], ['visorBar', M4.mul(head, M4.S(ar, 1, 1))]);
      if (ar < 0.6) for (const sx of [1, -1]) out.push(['eye', M4.mul(head, M4.mul(M4.T(0.085 * sx, 0.21, 0.25), M4.S(bot.eye.sx, bot.eye.sy * bot.blink * (1 - ar / 0.6), 1)))]);
      if (ar > 0.001) for (const sx of [1, -1]) out.push(['pad', M4.mul(base, M4.mul(M4.T(0.26 * sx, 0.5, 0), M4.mul(M4.RZ(-0.5 * sx), M4.S(ar, ar, ar))))]);
      out.push(['arm', M4.mul(base, M4.mul(M4.T(0.275, 0.44, 0), M4.mul(M4.RZ(bot.arms[0].r), M4.RX(-bot.arms[0].p))))]);
      const armL = M4.mul(base, M4.mul(M4.T(-0.275, 0.44, 0), M4.mul(M4.RZ(-bot.arms[1].r), M4.RX(-bot.arms[1].p))));
      out.push(['arm', armL]);
      if (bot.armor > 0.001) out.push(['shield', M4.mul(base, M4.mul(shieldLocal(bot.arms[1].p, bot.arms[1].r, bot.shieldSw), M4.S(bot.armor, bot.armor, bot.armor)))]);
      if (bot.carry) out.push(['mint', M4.mul(base, M4.mul(M4.T(0, 0.3, 0.36), M4.mul(M4.RX(1.3), M4.S(0.15, 0.15, 0.15))))]);
    }
    if (toss) {   // a battery on its way to Sprig, tumbling
      const u = clamp((clock - toss.t0) / toss.T, 0, 1), x = toss.a[0] + (toss.b[0] - toss.a[0]) * u, z = toss.a[2] + (toss.b[2] - toss.a[2]) * u;
      const y = toss.a[1] + (toss.b[1] - toss.a[1]) * u + Math.sin(u * Math.PI) * 1.3;
      out.push(['battery', M4.mul(M4.T(x, y, z), M4.mul(M4.RZ(clock * 11), M4.mul(M4.RX(clock * 7), M4.S(1.6, 1.6, 1.6))))]);
    }
    if (battle.proj) { const p = battle.proj; out.push(['mint', M4.mul(M4.T(p.x, p.y, p.z), M4.mul(M4.RY(clock * 12), M4.mul(M4.RX(1.3), M4.S(0.22, 0.22, 0.22))))]); }
    const W = b.form.wings;
    maniParts(out); beadParts(out);
    if (W > 0.02) {
      const fast = b.hover > 0.1, beat = Math.sin(clock * (fast ? 9 : 3.2));
      for (const sd of [1, -1]) out.push(['wing', M4.mul(model, M4.mul(M4.T(0.16 * sd, 0.56, -0.2),
        M4.mul(M4.RY(sd * (0.55 - 0.15 * beat)), M4.mul(M4.RZ(sd * (fast ? 0.5 : 0.18) * beat), M4.S(sd * W, W, W)))))]);
    }
    if (drone.on && !window.__still) droneParts(out);   // the still picture leaves the drone out
    worldParts(out);
    const g = b.form.devil;
    if (g > 0.03) for (const sx of [1, -1]) out.push(['horn', M4.mul(model, M4.mul(M4.T(0.16 * sx, 0.72, 0.05), M4.mul(M4.RZ(-0.3 * sx), M4.S(g * sx, g, g))))]);
    return out;
  }

  let snowman = null, twinU = () => [0, 0, 0, 0]; const tower = { n: 0, x: 0, z: 0 };

  // =====================================================================================
  // The world they share: obstacles, paths around them, the invisible fence, and the rescue drone.
  // =====================================================================================
  // PLACEMENT RULE (keep it when the scenery changes for a holiday, season or event): every fixed piece of
  // scenery is listed in dropObs, botObs and toyObs below (and in addPoop's list), and anything that is picked
  // up or eaten is placed with dropReach, so it can never rest closer to scenery than the droplet itself may
  // stand. New scenery goes in those lists, never only in the mesh, or things land where no one can reach them.
  // Round obstacles, each radius already grown by the mover's own footprint.
  function dropObs() {
    const o = [...treeOb(0.72), { x: STATION.x, z: STATION.z, r: STATION.r + D_RAD }, { x: TOYBOX.x, z: TOYBOX.z, r: TOYBOX.r + D_RAD }];
    if (snowman && snowman.stage > 0) o.push({ x: snowman.x, z: snowman.z, r: snowman.foot + D_RAD });
    if (tower.n > 0 && !(b.act && (b.act.name === 'buildTower' || (b.act.name === 'prank' && b.act.target === 'tower')))) o.push({ x: tower.x, z: tower.z, r: 0.22 + D_RAD });
    return o;
  }
  // The corner round Sprig's station is Sprig's: the droplet always keeps out of it, behind a soft invisible fence
  // (only to throw Sprig a battery does it go near).
  const CHARGE_ZONE = 2.3;
  function chargeZoneOn() {
    return !(battle.on || b.carried || (b.act && ['tossBattery', 'carried'].includes(b.act.name)));
  }
  // A spot the droplet can really stand on: out of every obstacle and Sprig's corner, inside its fence.
  function dropReach(x, z) { return settle(x, z, [...dropObs(), { x: STATION.x, z: STATION.z, r: CHARGE_ZONE + 0.15 }], BOUND_D); }
  const inChargeZone = (x, z, m = 0) => chargeZoneOn() && Math.hypot(x - STATION.x, z - STATION.z) < CHARGE_ZONE + m;
  // What the droplet plans its hops around: the obstacles, Sprig itself, and the charging corner when it is busy.
  function dropNavObs() {
    const o = dropObs();
    if (bot.on && !bot.carried && !(b.act && ['snuggle', 'tossBattery', 'battle'].includes(b.act.name))) o.push({ x: bot.x, z: bot.z, r: TOUCH + 0.05 });
    if (chargeZoneOn() && !inChargeZone(b.x, b.z)) o.push({ x: STATION.x, z: STATION.z, r: CHARGE_ZONE });
    if (!split.gather) for (const t of liveTws()) o.push({ x: t.x, z: t.z, r: D_RAD * (b.scale + t.scale) });   // and round its other halves
    return o;
  }
  function botObs() {
    const o = [...treeOb(0.42), { x: TOYBOX.x, z: TOYBOX.z, r: TOYBOX.r + B_RAD }];
    if (!bot.close) o.push({ x: NEST.x, z: NEST.z, r: NEST.r + 0.3 });
    if (snowman && snowman.stage > 0) o.push({ x: snowman.x, z: snowman.z, r: snowman.foot + B_RAD });
    if (tower.n > 0) o.push({ x: tower.x, z: tower.z, r: 0.22 + B_RAD });
    o.push(...sleepers(B_RAD));
    return o;
  }
  const BOUND_D = P - 0.6, BOUND_B = P - 0.45, BOUND_T = P - 0.25;   // the invisible fence for the droplet, the helper and toys
  // Push a point out of every obstacle and back inside the fence. If an obstacle pins it against the
  // fence (the gap behind the tree is too narrow), it slides along the fence and out the nearer side.
  function settle(x, z, obs, m) {
    for (let k = 0; k < 4; k++) {
      x = clamp(x, -m, m); z = clamp(z, -m, m);
      for (const o of obs) { const dx = x - o.x, dz = z - o.z, d = Math.hypot(dx, dz);
        if (d < o.r) { const ux = d > 1e-4 ? dx / d : 1, uz = d > 1e-4 ? dz / d : 0; x = o.x + ux * o.r; z = o.z + uz * o.r; } }
    }
    x = clamp(x, -m, m); z = clamp(z, -m, m);
    for (const o of obs) { const dx = x - o.x, dz = z - o.z;
      if (Math.hypot(dx, dz) < o.r - 1e-3) {
        if (Math.abs(z) >= m - 1e-3) x = clamp(o.x + (dx >= 0 ? 1 : -1) * Math.sqrt(Math.max(0, o.r * o.r - dz * dz)), -m, m);
        else if (Math.abs(x) >= m - 1e-3) z = clamp(o.z + (dz >= 0 ? 1 : -1) * Math.sqrt(Math.max(0, o.r * o.r - dx * dx)), -m, m);
      } }
    return [x, z];
  }
  const segHits = (x, z, tx, tz, o, pad = 0) => { const dx = tx - x, dz = tz - z, L2 = dx * dx + dz * dz || 1e-9, u = clamp(((o.x - x) * dx + (o.z - z) * dz) / L2, 0, 1);
    return Math.hypot(x + dx * u - o.x, z + dz * u - o.z) < o.r + pad - 1e-3; };
  // The next waypoint toward (tx, tz): the target itself if the way is clear, otherwise a point around
  // the first obstacle in the way, on whichever side makes the shorter trip (kept for a while, so it does not dither).
  function navStep(x, z, tx, tz, obs, m, memo) {
    let hit = null, best = 1e9;
    for (const o of obs) {
      if (Math.hypot(tx - o.x, tz - o.z) < o.r || Math.hypot(x - o.x, z - o.z) < o.r - 0.02) continue;
      if (segHits(x, z, tx, tz, o)) { const d = Math.hypot(o.x - x, o.z - z); if (d < best) { best = d; hit = o; } }
    }
    if (!hit) { if (memo) memo.o = null; return [tx, tz]; }
    const R = hit.r + 0.28, a0 = Math.atan2(z - hit.z, x - hit.x);
    let pick = null, cost = 1e9, side = 0;
    for (let k = 1; k <= 12; k++) for (const sg of [1, -1]) {
      const a = a0 + sg * k * Math.PI / 12, wx = hit.x + Math.cos(a) * R, wz = hit.z + Math.sin(a) * R;
      if (Math.abs(wx) > m || Math.abs(wz) > m) continue;
      if (obs.some((o) => Math.hypot(wx - o.x, wz - o.z) < o.r || segHits(x, z, wx, wz, o))) continue;
      let c = Math.hypot(wx - x, wz - z) + Math.hypot(tx - wx, tz - wz);
      if (memo && memo.o && memo.o.x === hit.x && memo.o.z === hit.z && clock < memo.until && memo.side !== sg) c += 3;   // stick to the side chosen
      if (c < cost) { cost = c; pick = [wx, wz]; side = sg; }
    }
    if (!pick) return [tx, tz];
    if (memo && (!memo.o || memo.o.x !== hit.x || memo.o.z !== hit.z || clock > memo.until)) { memo.o = hit; memo.side = side; memo.until = clock + 4; }
    return pick;
  }
  const navD = {}, navB = {};

  // ---------------- the rescue drone
  // A little winch drone that flies in when one of them is stuck, out of power, or off the plaza with nobody
  // to help: it hovers over them, lowers a claw, lifts them on its cable (they swing like a pendulum),
  // carries them round the tree to safety, sets them down and flies away.
  const drone = { on: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ax: 0, az: 0, yaw: 0, cable: 0.2, claw: 0, phase: 0, who: null, dest: null, t: 0, ox: 0, oz: 0, ovx: 0, ovz: 0, lastAt: -99, nav: {} };
  const DRONE_HOME = [P + 7, 9, -P - 5], CLAW = 0.2;
  const payloadTop = (who) => who === 'bot' ? 1.03 * BS : SZ * MODEL.height * 1.0;
  const payloadPos = (who) => who === 'bot' ? [bot.x, bot.y, bot.z] : [b.x, b.y + b.hover, b.z];
  function startRescue(who, dest) {
    if (drone.on || clock - drone.lastAt < 8) return false;
    Object.assign(drone, { on: true, who, dest, phase: 0, t: 0, cable: 0.2, claw: 0, ox: 0, oz: 0, ovx: 0, ovz: 0, vx: 0, vy: 0, vz: 0, nav: {} });
    [drone.x, drone.y, drone.z] = DRONE_HOME; drone.y += CFG.plazaTop;
    if (who === 'bot') bot.rescueAt = clock; else b.rescueAt = clock;
    log(`rescue: ${who} -> ${dest.map((v) => v.toFixed(1))}`);
    return true;
  }
  // Fly toward a point: a spring with a speed limit, so it speeds up, slows down and tilts like a real one.
  function droneFly(gx, gy, gz, dt, vmax = 3) {
    if (Math.hypot(gx - drone.x, gz - drone.z) > 0.4) [gx, gz] = navStep(drone.x, drone.z, gx, gz, treeOb(0.75), 99, drone.nav);
    const kp = 3.2, kd = 3.0;
    let ax = kp * (gx - drone.x) - kd * drone.vx, ay = kp * (gy - drone.y) - kd * drone.vy, az = kp * (gz - drone.z) - kd * drone.vz;
    const al = Math.hypot(ax, ay, az), amax = 5; if (al > amax) { ax *= amax / al; ay *= amax / al; az *= amax / al; }
    drone.vx += ax * dt; drone.vy += ay * dt; drone.vz += az * dt;
    const sp = Math.hypot(drone.vx, drone.vz); if (sp > vmax) { drone.vx *= vmax / sp; drone.vz *= vmax / sp; }
    drone.x += drone.vx * dt; drone.y += drone.vy * dt; drone.z += drone.vz * dt;
    drone.ax += (ax - drone.ax) * ease1(8, dt); drone.az += (az - drone.az) * ease1(8, dt);
    if (sp > 0.4) drone.yaw += wrapA(Math.atan2(drone.vx, drone.vz) - drone.yaw) * ease1(2, dt);
    return Math.hypot(gx - drone.x, gy - drone.y, gz - drone.z) < 0.12 && Math.hypot(drone.vx, drone.vy, drone.vz) < 0.25;
  }
  // The load swings under the drone: a damped pendulum driven by the drone's own acceleration.
  function swing(dt, L) {
    const g = 9.8, c = 1.1;
    drone.ovx += (-(g / L) * drone.ox - c * drone.ovx - drone.ax) * dt; drone.ovz += (-(g / L) * drone.oz - c * drone.ovz - drone.az) * dt;
    drone.ox += drone.ovx * dt; drone.oz += drone.ovz * dt;
    const o = Math.hypot(drone.ox, drone.oz), lim = 0.55 * L; if (o > lim) { drone.ox *= lim / o; drone.oz *= lim / o; }
  }
  // Where the claw is, and the direction the cable runs up from it.
  function clawPoint() {
    const L = drone.cable + CLAW, h = Math.sqrt(Math.max(1e-4, L * L - drone.ox * drone.ox - drone.oz * drone.oz));
    return { x: drone.x + drone.ox, y: drone.y - 0.2 - h, z: drone.z + drone.oz, ux: -drone.ox / L, uy: h / L, uz: -drone.oz / L };
  }
  // Hang the load from the claw: its top at the claw, its body along the cable.
  function hangLoad() {
    const c = clawPoint(), H = payloadTop(drone.who);
    const bx = c.x - c.ux * H, by = c.y - c.uy * H, bz = c.z - c.uz * H;
    if (drone.who === 'bot') {
      const Y = bot.yaw + bot.spin, f = c.ux * Math.sin(Y) + c.uz * Math.cos(Y), s = c.ux * Math.cos(Y) - c.uz * Math.sin(Y);
      bot.x = bx; bot.y = by; bot.z = bz; bot.pitch = Math.asin(clamp(f, -0.8, 0.8)); bot.roll = -Math.asin(clamp(s, -0.8, 0.8));
    } else {
      const Y = b.yaw + b.spin, f = c.ux * Math.sin(Y) + c.uz * Math.cos(Y), s = c.ux * Math.cos(Y) - c.uz * Math.sin(Y);
      b.x = bx; b.y = by; b.hover = 0; b.z = bz; b.leanX = f; b.leanZ = -s;
    }
  }
  // A matrix whose y axis points along (x, y, z) and is that long: for cables.
  function alignY(x, y, z) {
    const n = Math.hypot(x, y, z) || 1, Y = [x / n, y / n, z / n];
    let X = cross(Y, Math.abs(Y[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]); X = norm(X); const Z = cross(X, Y);
    return new Float32Array([X[0], X[1], X[2], 0, Y[0] * n, Y[1] * n, Y[2] * n, 0, Z[0], Z[1], Z[2], 0, 0, 0, 0, 1]);
  }
  function droneParts(out) {
    const d = drone, k = 1.15, Y = d.yaw, f = d.ax * Math.sin(Y) + d.az * Math.cos(Y), sd = d.ax * Math.cos(Y) - d.az * Math.sin(Y);
    const base = M4.mul(M4.T(d.x, d.y, d.z), M4.mul(M4.RY(Y), M4.mul(M4.RX(clamp(f * 0.06, -0.4, 0.4)), M4.mul(M4.RZ(clamp(-sd * 0.06, -0.4, 0.4)), M4.S(k, k, k)))));
    out.push(['droneBody', base]);
    [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([sx, sz], i) => out.push(['rotor', M4.mul(base, M4.mul(M4.T(sx * 0.44, 0.03, sz * 0.44), M4.RY(clock * 47 * (i % 2 ? 1 : -1) + i)))]));
    const c = clawPoint(), wx = d.x, wy = d.y - 0.2 * k, wz = d.z;
    out.push(['cable', M4.mul(M4.T(wx, wy, wz), alignY(wx - c.x, wy - c.y - CLAW, wz - c.z))]);   // the cable mesh runs from 0 down to -1 along y
    const claw = M4.mul(M4.T(c.x, c.y + CLAW, c.z), M4.mul(alignY(c.ux, c.uy, c.uz), M4.S(k, k, k)));
    out.push(['claw', claw]);
    for (let i = 0; i < 3; i++) out.push(['prong', M4.mul(claw, M4.mul(M4.RY(i * 2.094), M4.mul(M4.T(0.045, -0.06, 0), M4.RZ(0.45 - 0.75 * d.claw))))]);
  }
  function droneTick(dt) {
    if (!drone.on) return;
    const d = drone, who = d.who; d.t += dt;
    const top = CFG.plazaTop, H = payloadTop(who), cruise = top + 3.25;
    // Rotor wash: a little snow kicked up when it flies low.
    if (d.y - top < 3.2 && Math.random() < dt * 10) addFx(6, d.x + rnd(-0.5, 0.5), top + 0.05, d.z + rnd(-0.5, 0.5), 1, 0.1, 0.18, 0.4, 0.9);
    if (d.phase === 0) {   // fly in and hover over them, a little above their head
      const [px, py, pz] = payloadPos(who), above = py + H + 1.0;
      if (droneFly(px, Math.max(above, d.t < 2 ? cruise : above), pz, dt) || (d.t > 9 && Math.hypot(px - d.x, pz - d.z) < 0.3)) { d.phase = 1; d.t1 = d.t; }
      if (who === 'drop' && d.t > 1 && !b.carried && b.act && b.act.name !== 'carried' && Math.hypot(px - d.x, pz - d.z) < 3) startAct('lookUp');
    } else if (d.phase === 1) {   // lower the claw onto them
      const [px, py, pz] = payloadPos(who); droneFly(px, py + H + 1.0, pz, dt);
      const want = d.y - 0.2 - CLAW - (py + H); d.cable = Math.min(want, d.cable + dt * 0.9);
      if (d.cable >= want - 0.02) { d.phase = 2; d.t1 = d.t; d.cable = want; }
    } else if (d.phase === 2) {   // close the claw: clunk
      const [px, py, pz] = payloadPos(who); droneFly(px, py + H + 1.0, pz, dt);
      d.claw = Math.min(1, (d.t - d.t1) / 0.35);
      if (d.claw >= 1) { d.phase = 3; d.t1 = d.t;
        const c = clawPoint(); addFx2({ kind: 7, x: c.x, y: c.y, z: c.z, size: 0.5, dur: 0.3, v: 1 });
        if (who === 'bot') { bot.carried = true; botStart('carried'); } else { b.carried = true; b.air = false; b.crouch = 0; b.pending = null; startAct('carried'); }
        d.ox = d.oz = d.ovx = d.ovz = 0; }
    } else if (d.phase === 3) {   // reel in a little and climb
      droneFly(d.x, cruise, d.z, dt, 1.5); d.cable = Math.max(0.35, d.cable - dt * 0.8);
      swing(dt, d.cable + CLAW + H * 0.5); hangLoad();
      if (d.y > cruise - 0.15 && d.cable <= 0.36) { d.phase = 4; d.t1 = d.t; }
    } else if (d.phase === 4) {   // carry them across, round the tree
      const arrived = droneFly(d.dest[0], cruise, d.dest[1], dt, 2.2);
      swing(dt, d.cable + CLAW + H * 0.5); hangLoad();
      if ((arrived && Math.hypot(d.ox, d.oz) < 0.06) || d.t - d.t1 > 25) { d.phase = 5; d.t1 = d.t; }
    } else if (d.phase === 5) {   // lower them gently to the ground
      droneFly(d.dest[0], cruise, d.dest[1], dt, 0.6);
      const want = d.y - 0.2 - CLAW - (top + H);
      d.cable = Math.min(want, d.cable + dt * 0.8); swing(dt, d.cable + CLAW + H * 0.5); hangLoad();
      if (d.cable >= want - 0.01) { d.phase = 6; d.t1 = d.t; release(); }
    } else if (d.phase === 6) {   // claw open, reel in, and off it goes
      d.claw = Math.max(0, 1 - (d.t - d.t1) / 0.3);
      if (d.t - d.t1 > 0.5) d.cable = Math.max(0.2, d.cable - dt * 1.2);
      if (d.t - d.t1 > 1.0) droneFly(DRONE_HOME[0], DRONE_HOME[1] + top, DRONE_HOME[2], dt, 3.5); else droneFly(d.x, d.y, d.z, dt);
      if (d.t - d.t1 > 1.0 && d.y > top + 7.5) { d.on = false; d.lastAt = clock; }
    }
    if (d.t > 70) {   // something went wrong: let go wherever it is, safely
      if (bot.carried || b.carried) release(); d.on = false; d.lastAt = clock;
    }
  }
  function release() {
    const who = drone.who, top = CFG.plazaTop;
    if (who === 'bot' && bot.carried) {
      bot.carried = false; [bot.x, bot.z] = settle(bot.x, bot.z, botObs(), BOUND_B); bot.y = top + 0.02; bot.hoverH = 0.02; bot.pitch = bot.roll = 0;
      bot.vx = bot.vz = 0; bot.dead = false; bot.stuck = {};
      const onPad = Math.hypot(bot.x - STATION.x, bot.z - STATION.z) < STATION.r;
      if (onPad) { botStart('recharge'); bot.act.phase = 1; bot.act.t1 = 0; bot.act.thankDrone = true; bot.battery = Math.max(bot.battery, 0.02); }
      else { botStart('thanks'); bot.battery = Math.max(bot.battery, 0.3); }
      addFx(1, bot.x, top + 0.2, bot.z, 8, 0.4, 0.09, 0.4, 0.8);
    } else if (who === 'drop' && b.carried) {
      b.carried = false; [b.x, b.z] = settle(b.x, b.z, dropObs(), BOUND_D); b.y = top; b.swim = false; b.air = false; b.leanX = b.leanZ = 0;
      b.svy -= 4; b.stuck = {}; startAct('giggle'); addFx(0, b.x, b.y + 1.2 * SZ, b.z, 3, 0.3, 0.14, 0.9, 1.4);
    }
  }
  LIB.carried = { start(a) { b.expr = 3; b.mouthT = 1; },
    update(a) { b.expr = a.t < 1.2 ? 3 : 1; b.mouthT = 1; b.syT = 1.08 + 0.04 * Math.sin(a.t * 5);
      if (a.t > 1.5 && Math.random() < 0.02) addFx(0, b.x, b.y + 1.2 * SZ, b.z, 1, 0.2, 0.12, 0.8, 1.2);
      return !b.carried; } };
  LIB.lookUp = { start(a) { b.expr = 3; b.mouthT = 1; },
    update(a) { b.leanX = -0.2; b.gazeTV = 0.9; if (drone.on) b.yawT = Math.atan2(drone.x - b.x, drone.z - b.z);
      return b.carried || !drone.on || a.t > 8; } };
  // Watching for trouble. Moving at all counts as progress; going nowhere while trying does not.
  function stuckCheck(s, x, z, trying, limit) {
    if (!trying) { s.x0 = x; s.z0 = z; s.t0 = clock; return false; }
    if (s.x0 == null || Math.hypot(x - s.x0, z - s.z0) > 0.6) { s.x0 = x; s.z0 = z; s.t0 = clock; return false; }
    return clock - s.t0 > limit;
  }
  function rescueTick(dt) {
    if (drone.on || !b.present) return;
    bot.stuck = bot.stuck || {}; b.stuck = b.stuck || {};
    // Sprig: out of power and nobody has come, or trying to get somewhere and going nowhere.
    if (bot.on && !bot.carried) {
      const trying = !bot.dead && bot.tx != null && Math.hypot(bot.tx - bot.x, bot.tz - bot.z) > 0.8 && bot.goSpeed > 0.3 && !battle.on;
      const deadLong = bot.dead && clock - bot.deadAt > 18 && !(b.act && b.act.name === 'tossBattery');
      if (deadLong || stuckCheck(bot.stuck, bot.x, bot.z, trying, 9)) {
        const home = bot.dead || bot.battery < 0.4;
        const dest = home ? [STATION.x, STATION.z] : settle(bot.tx, bot.tz, botObs(), BOUND_B);
        if (startRescue('bot', dest)) return;
      }
    }
    // The droplet: off the plaza, or hopping and hopping and getting nowhere.
    if (!b.carried && !battle.on) {
      b.offT = !onPlaza(b.x, b.z, 0.2) || b.swim ? (b.offT || 0) + dt : 0;
      const trying = clock - (b.lastHopAt || -99) < 1.5 && b.hopGoal && Math.hypot(b.hopGoal[0] - b.x, b.hopGoal[1] - b.z) > 1.0;
      if (b.offT > 1.5 || stuckCheck(b.stuck, b.x, b.z, trying, 10)) {
        const s = viewSpot(1.5); startRescue('drop', settle(s[0], s[1], dropObs(), BOUND_D));
      }
    }
  }

  // =====================================================================================
  // Toys, the twin, and the droplet's games.
  // =====================================================================================
  function rotAxis(ax, a) {
    const l = Math.hypot(...ax) || 1, x = ax[0] / l, y = ax[1] / l, z = ax[2] / l, c = Math.cos(a), s = Math.sin(a), t = 1 - c;
    return new Float32Array([t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0, t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0, 0, 0, 0, 1]);
  }
  function ortho(R) {   // keep a rotation a rotation as it is integrated
    const x = norm([R[0], R[1], R[2]]); let y = [R[4], R[5], R[6]]; const d = dot(x, y); y = norm([y[0] - d * x[0], y[1] - d * x[1], y[2] - d * x[2]]); const z = cross(x, y);
    R.set([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, 0, 0, 0, 1]);
  }
  const I4 = () => M4.T(0, 0, 0);
  const ballistic = (from, to, T, g = 9.8) => [(to[0] - from[0]) / T, (to[1] - from[1]) / T + 0.5 * g * T, (to[2] - from[2]) / T];
  // r: footprint radius; rest: bounce; fr: how fast it stops on the grass.
  const TOYDEF = { ball: { r: 0.17, rest: 0.6, fr: 1.1 }, block: { r: 0.15, rest: 0.2, fr: 5 }, top: { r: 0.15, rest: 0.25, fr: 2.5 }, wand: { r: 0.1, rest: 0.15, fr: 6 }, scope: { r: 0.28, rest: 0, fr: 9 } };
  const toys = [{ id: 'ball', kind: 'ball', mesh: 'ball' }, ...BLOCK_COLS.map((c, i) => ({ id: 'block' + i, kind: 'block', mesh: 'block' + i })),
    { id: 'top', kind: 'top', mesh: 'top' }, { id: 'wand', kind: 'wand', mesh: 'wand' }, { id: 'scope', kind: 'scope', mesh: 'scope' }]
    .map((t) => Object.assign(t, { state: 'box', x: TOYBOX.x, y: CFG.plazaTop, z: TOYBOX.z, vx: 0, vy: 0, vz: 0, R: I4(), w: [0, 0, 0], r: TOYDEF[t.kind].r, lastUsed: -99, holder: null }));
  const toy = (id) => toys.find((t) => t.id === id);
  var toysReady = true;
  function actChanged(prev, name) {   // a game over: note when, and put down anything still on its head
    if (prev && TOY_ACTS.includes(prev.name)) b.lastToyAt = clock;
    for (const t of toys) if (t.state === 'held' && t.holder === 'b' && name !== 'carried') dropToy(t);
  }
  const TOY_ACTS = ['kickBall', 'ballWithSprig', 'buildTower', 'spinTop', 'bubbles', 'stargaze', 'buildSnowman', 'bellySlide', 'twins'];
  BUSY.push(...TOY_ACTS);
  const playing = () => !!(b.act && TOY_ACTS.includes(b.act.name));
  const boxFwd = () => [Math.sin(TOYBOX.yaw), Math.cos(TOYBOX.yaw)];
  const boxFront = (rad) => { const [fx, fz] = boxFwd(); return [TOYBOX.x + fx * (TOYBOX.r + rad + 0.15), TOYBOX.z + fz * (TOYBOX.r + rad + 0.15)]; };
  const boxOpen = () => { TOYBOX.openUntil = clock + 0.5; };
  const headTop = () => b.y + b.hover + SZ * MODEL.height * b.sy * b.scale * 0.97;
  const catchHands = () => { const Y = Math.atan2(b.x - bot.x, b.z - bot.z); return [bot.x + Math.sin(Y) * 0.38 * BS, bot.y + 0.45 * BS, bot.z + Math.cos(Y) * 0.38 * BS]; };   // where its hands will be, facing the droplet
  const handsPos = () => { const Y = bot.yaw + bot.spin; return [bot.x + Math.sin(Y) * 0.38 * BS, bot.y + 0.45 * BS, bot.z + Math.cos(Y) * 0.38 * BS]; };
  const upright = { ball: 0.17, block: 0.12, top: 0.135, wand: 0.2, scope: 0 };
  // How high a lying toy's centre sits: from its shape and which way up it is.
  function support(t) {
    const R = t.R, u = (c) => Math.abs(R[c * 4 + 1]);
    if (t.kind === 'ball') return t.r;
    if (t.kind === 'block') return 0.12 * (u(0) + u(1) + u(2));
    if (t.kind === 'top') { const c = u(1); return 0.135 * c + 0.145 * Math.sqrt(Math.max(0, 1 - c * c)); }
    if (t.kind === 'wand') { const c = u(2); return 0.013 + 0.2 * Math.sqrt(Math.max(0, 1 - c * c)); }   // flat (ring and stick on the grass) when its z axis points up
    return 0;
  }
  // Lying still, a toy settles: a block onto a face, a top or wand onto its side, the telescope upright.
  function align(t, dt) {
    const R = t.R, f = Math.min(1, dt * 9);
    if (t.kind === 'wand') {   // it settles flat on its side: the ring's face (its z axis) turns to the sky
      const a = [R[8], R[9], R[10]], s2 = Math.sign(a[1]) || 1, ax = cross(a, [0, s2, 0]), an = Math.acos(clamp(Math.abs(a[1]), -1, 1));
      if (an > 1e-3 && Math.hypot(...ax) > 1e-6) t.R = M4.mul(rotAxis(ax, an * f), R);
    } else if (t.kind === 'block') {
      let j = 0, best = -1; for (let c = 0; c < 3; c++) if (Math.abs(R[c * 4 + 1]) > best) { best = Math.abs(R[c * 4 + 1]); j = c; }
      const a = [R[j * 4], R[j * 4 + 1], R[j * 4 + 2]], s = Math.sign(a[1]) || 1, ax = cross(a, [0, s, 0]), an = Math.acos(clamp(Math.abs(a[1]), -1, 1));
      if (an > 1e-3 && Math.hypot(...ax) > 1e-6) t.R = M4.mul(rotAxis(ax, an * f), R);
    } else if (t.kind !== 'ball') {
      const want = t.kind === 'scope' ? 1 : t.kind === 'top' ? 0.3 : 0;
      let a = [R[4], R[5], R[6]]; if (a[1] < 0 && t.kind !== 'scope') a = a.map((v) => -v);
      const cur = Math.asin(clamp(a[1], -1, 1)), tgt = Math.asin(want), ax = cross(a, [0, 1, 0]);
      if (Math.abs(cur - tgt) > 1e-3 && Math.hypot(...ax) > 1e-6) t.R = M4.mul(rotAxis(ax, (tgt - cur) * f), R);
    }
    ortho(t.R);
  }
  function toyObs(t) {
    const o = [...treeOb(t.r), { x: NEST.x, z: NEST.z, r: NEST.r * 0.9 + t.r }, { x: STATION.x, z: STATION.z, r: STATION.r * 0.85 + t.r }];
    if (!t.intoBox && !t.fromBox && !t.flyTo) o.push({ x: TOYBOX.x, z: TOYBOX.z, r: TOYBOX.r + t.r });
    if (snowman && snowman.balls.length) o.push({ x: snowman.x, z: snowman.z, r: snowman.foot + t.r });
    return o;
  }
  // Where a held toy is: on the droplet's head (or the wand at its mouth), or in Sprig's hands.
  function heldPos(t) {
    if (t.holder === 'bot') return handsPos();
    if (t.pose === 'mouth') {   // held at its lips, in the body's own frame, so it leans and squashes with it
      const M = bodyModel(), y = MODEL.face.mouthV * MODEL.height, sk = surfP(M, 0, y), n = norm(sub3(surfP(M, 0, y, 1.3), sk));   // its lips, and straight out from them
      return [sk[0] + n[0] * 0.12, sk[1] + n[1] * 0.12, sk[2] + n[2] * 0.12];
    }
    return [b.x, headTop() + upright[t.kind], b.z];
  }
  const mouthFrame = () => M4.mul(M4.RY(b.yaw + b.spin), M4.mul(M4.RZ(b.lzS), M4.RX(b.lxS)));
  // The droplet's real surface, as the GPU draws it: the same teardrop profile, the same curl at the tip, and the body's
  // squash, stretch, lean, turn and size this frame. Anything worn or carried is anchored to it, so it moves with the body.
  const DROP_PROF = (() => {
    const m = MODEL, N = 96, prof = [];
    for (let i = 0; i <= N; i++) { const t = Math.PI * i / N; let x = Math.sin(t) * Math.pow(Math.sin(t / 2), m.pointiness), y = Math.cos(t);
      if (y < -0.55) y = -0.55 + (y + 0.55) * (1 - m.baseFlatten); prof.push([x, y]); }
    const minY = Math.min(...prof.map((q) => q[1])), maxY = Math.max(...prof.map((q) => q[1])), maxX = Math.max(...prof.map((q) => q[0]));
    return prof.map(([x, y]) => [x / maxX * m.radius, (y - minY) / (maxY - minY) * m.height]).sort((p2, q2) => p2[1] - q2[1]);
  })();
  function dropR(y) {   // the body's radius at height y (model units); the upper side of the profile where it doubles back
    let best = 0; for (let i = 0; i < DROP_PROF.length - 1; i++) { const [r0, y0] = DROP_PROF[i], [r1, y1] = DROP_PROF[i + 1];
      if ((y >= y0 && y <= y1) || (y >= y1 && y <= y0)) best = Math.max(best, y1 === y0 ? Math.max(r0, r1) : r0 + (r1 - r0) * (y - y0) / (y1 - y0)); }
    return best;
  }
  function bodyModel() {
    const syR = 1 + (b.sy - 1) * (1 - 0.45 * b.freeze), sx = 1 / Math.sqrt(Math.max(syR, 0.3)), k = SZ * b.scale;
    return M4.mul(M4.T(b.x, b.y + b.hover, b.z), M4.mul(mouthFrame(), M4.S(k * sx, k * syR, k * sx)));
  }
  const xf = (M, q) => [M[0] * q[0] + M[4] * q[1] + M[8] * q[2] + M[12], M[1] * q[0] + M[5] * q[1] + M[9] * q[2] + M[13], M[2] * q[0] + M[6] * q[1] + M[10] * q[2] + M[14]];
  function curlP(q) { const H = MODEL.height, bend = Math.max(0, q[1] - 0.7 * H) / (0.3 * H); return [q[0], q[1] - 0.04 * bend * bend, q[2] - MODEL.tipCurl * bend * bend]; }
  const surfP = (M, a, y, rk = 1) => { const r = dropR(y) * rk; return xf(M, curlP([r * Math.sin(a), y, r * Math.cos(a)])); };   // a point on (or off) its skin
  const axisP = (M, y) => xf(M, curlP([0, y, 0]));   // the body's spine, which bends with the tip
  const sub3 = (p2, q2) => [p2[0] - q2[0], p2[1] - q2[1], p2[2] - q2[2]];
  // A placement matrix: origin o, its y axis along up, facing as near fwd as it can.
  function frameAt(o, up, fwd) { const y = norm(up); let x = cross(y, fwd); if (Math.hypot(...x) < 1e-5) x = cross(y, [0, 0, 1]); x = norm(x); const z = cross(x, y);
    return new Float32Array([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, o[0], o[1], o[2], 1]); }
  const tipTop = () => axisP(bodyModel(), MODEL.height);
  function dropToy(t) {
    if (t.state !== 'held') return;
    const p = heldPos(t);
    Object.assign(t, { state: 'free', holder: null, pose: null, x: p[0], y: p[1], z: p[2], vx: rnd(-0.3, 0.3), vy: 0.6, vz: rnd(-0.3, 0.3), w: t.kind === 'scope' ? [0, 0, 0] : [rnd(-3, 3), 0, rnd(-3, 3)], R: M4.RY(b.yaw) });
  }
  // Get a toy onto the droplet's head: from the box (the lid swings up and it pops out in an arc, caught on its head),
  // or off the grass (a nudge, and up it goes). Returns 1 once held, 0 while getting it, -1 if it cannot.
  function fetchToy(a, t) {
    if (t.state === 'held') return t.holder === 'b' ? 1 : -1;
    if (t.flyTo === 'b') return a.t - (a.tf || a.t) > 2.5 ? -1 : 0;
    if (t.state === 'box') {
      const [fx, fz] = boxFront(D_RAD);
      if (!a.atBox) { if (toward(a, fx, fz, 0.3)) { a.atBox = true; a.tb = a.t; } return a.t > 20 ? -1 : 0; }
      b.yawT = Math.atan2(TOYBOX.x - b.x, TOYBOX.z - b.z); boxOpen();
      if (a.t - a.tb > 0.6 && !b.air && b.crouch <= 0) {   // out it pops, onto its head
        const from = [TOYBOX.x, CFG.plazaTop + 0.5, TOYBOX.z], to = [b.x, headTop() + upright[t.kind], b.z];
        Object.assign(t, { state: 'free', x: from[0], y: from[1], z: from[2], R: M4.RY(rnd(0, 6)), w: t.kind === 'scope' ? [0, 2, 0] : [rnd(-3, 3), rnd(-2, 2), rnd(-3, 3)], flyTo: 'b', fromBox: true, flyAt: clock });
        [t.vx, t.vy, t.vz] = ballistic(from, to, 0.65); b.expr = 3; b.mouthT = 1; a.tf = a.t; a.atBox = false;
      }
      return 0;
    }
    if (t.state !== 'free' || Math.hypot(t.vx, t.vz) > 0.4) return a.t > 25 ? -1 : 0;
    if (toward(a, t.x, t.z, D_RAD + t.r + 0.14)) {   // lying on the grass: a nudge with its nose, and up onto its head
      b.yawT = Math.atan2(t.x - b.x, t.z - b.z);
      if (!b.air && b.crouch <= 0) { t.flyTo = 'b'; t.flyAt = clock; [t.vx, t.vy, t.vz] = ballistic([t.x, t.y, t.z], [b.x, headTop() + upright[t.kind], b.z], 0.5); t.w = t.kind === 'scope' ? [0, 0, 0] : [rnd(-4, 4), 0, rnd(-4, 4)]; b.svy -= 2; b.expr = 1; a.tf = a.t; }
    }
    return a.t > 25 ? -1 : 0;
  }
  // The box flings a toy onto the grass beside the droplet (for the ball, which it plays with on the ground).
  function boxPop(a, t) {
    const [fx, fz] = boxFront(D_RAD);
    if (!a.atBox) { if (toward(a, fx, fz, 0.3)) { a.atBox = true; a.tb = a.t; } return a.t > 20 ? -1 : 0; }
    b.yawT = Math.atan2(TOYBOX.x - b.x, TOYBOX.z - b.z); boxOpen();
    if (a.t - a.tb < 0.6) return 0;
    const [ux, uz] = boxFwd(), side = Math.random() < 0.5 ? 1 : -1;
    let to = [b.x - uz * side * 1.0 + ux * 0.3, b.z + ux * side * 1.0 + uz * 0.3]; to = settle(to[0], to[1], toyObs(t), BOUND_T);
    const from = [TOYBOX.x, CFG.plazaTop + 0.5, TOYBOX.z];
    Object.assign(t, { state: 'free', x: from[0], y: from[1], z: from[2], w: [rnd(-3, 3), 0, rnd(-3, 3)], fromBox: true });
    [t.vx, t.vy, t.vz] = ballistic(from, [to[0], CFG.plazaTop + t.r, to[1]], 0.7); a.atBox = false;
    return 1;
  }
  const pickSpot = (clear = 0.9) => {
    let s = viewSpot(1.4);
    for (let k = 0; k < 30; k++) { const c = viewSpot(1.4);
      if (dropObs().every((o) => Math.hypot(c[0] - o.x, c[1] - o.z) > o.r + clear) && Math.hypot(c[0] - bot.x, c[1] - bot.z) > TOUCH + 0.8) { s = c; break; } }
    return s;
  };

  // ---------------- the tower
  function stackBlock(t) {
    const p = heldPos(t);
    Object.assign(t, { state: 'stacked', holder: null, level: tower.n, x: tower.x, z: tower.z, y: CFG.plazaTop + 0.12 + 0.24 * tower.n, fromY: p[1], st0: clock, yaw: rnd(-0.3, 0.3), vx: 0, vy: 0, vz: 0, w: [0, 0, 0] });
    tower.n++;
  }
  function topple(dx, dz, k) {
    const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
    for (const t of toys) if (t.state === 'stacked') {
      const L = t.level, sp = k * (0.7 + 0.45 * L);
      Object.assign(t, { state: 'free', R: M4.RY(t.yaw), vx: dx * sp + rnd(-0.3, 0.3), vy: 0.6 + 0.35 * L, vz: dz * sp + rnd(-0.3, 0.3), w: [dz * (4 + 2 * L) + rnd(-1, 1), rnd(-2, 2), -dx * (4 + 2 * L) + rnd(-1, 1)] });
    }
    tower.n = 0; tower.boop = false;
    addFx(6, tower.x, CFG.plazaTop + 0.3, tower.z, 3, 0.25, 0.2, 0.4, 0.9);
  }

  // ---------------- splitting: the droplet pops into smaller drops, and each one then lives on its own.
  // Every split halves the drop that splits, so each generation is smaller than the last. Two minutes after the first
  // split, each of the two halves has its own one-in-three chance of splitting again (so two, three or four drops).
  // If neither does, they join up then; if either does, they all join up a minute and a half after that.
  const MAX_DROPS = 4, SPLIT_LIFE = 120, FULL_LIFE = 90;
  const mkTw = (i) => ({ i, on: false, vol: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, air: false, sy: 1, svy: 0, syT: 1, yaw: 0, yawT: 0, leanZ: 0,
    expr: 1, mouth: 0.6, mouthT: 0.6, scale: 0, scaleT: 0, crouch: 0, pending: null, nav: {}, merging: false, noSep: 0, mind: null, blink: 1, blinkAt: 2, blinkEnd: 0,
    F: emptyF(), fk: null, fUntil: 0, hover: 0 });
  const TWS = [mkTw(0), mkTw(1), mkTw(2)], tw = TWS[0];
  const split = { until: 0, gather: false, gatherAt: 0, round: 0 };
  b.vol = 1;
  const liveTws = () => TWS.filter((t) => t.on);
  const dropCount = () => 1 + liveTws().length;
  const twH = (t) => SZ * MODEL.height * t.scale;
  twinU = (k) => { const t = TWS[k]; return [t.x, t.y, t.z, t.on && b.present ? t.scale : 0]; };
  function twinHop(t, tx, tz, far = 1) {
    if (t.air || t.crouch > 0) return false;
    const obs = dropObs(); if (chargeZoneOn() && !inChargeZone(t.x, t.z)) obs.push({ x: STATION.x, z: STATION.z, r: CHARGE_ZONE });
    [tx, tz] = settle(tx, tz, obs, BOUND_D); [tx, tz] = navStep(t.x, t.z, tx, tz, obs, BOUND_D, t.nav);
    let dx = tx - t.x, dz = tz - t.z; const d = Math.hypot(dx, dz), lim = CFG.maxHop * (0.55 + 0.45 * t.scale) * far; if (d > lim) { dx *= lim / d; dz *= lim / d; }
    t.crouch = 0.11; t.syT = 0.72; t.pending = { dx, dz }; if (d > 0.05) t.yawT = Math.atan2(dx, dz);
    return true;
  }
  // The drops around a point, the droplet itself included: [{x, z, s, who}]
  // A drop asleep on the floor stays put: the others, Sprig and the droplet go round it, and nobody tags it.
  const twAsleep = (t) => !!(t.on && t.mind && t.mind.k === 'nap' && !t.air && !split.gather);
  const sleepers = (r) => liveTws().filter(twAsleep).map((t) => ({ x: t.x, z: t.z, r: D_RAD * t.scale + r }));
  const allDrops = () => [{ x: b.x, z: b.z, s: b.scale, who: b }, ...liveTws().map((t) => ({ x: t.x, z: t.z, s: t.scale, who: t }))];
  function twinPhysics(dt) {
    for (const t of TWS) {
      if (!t.on) continue;
      t.scale += (t.scaleT - t.scale) * ease1(10, dt);
      if (t.crouch > 0) { t.crouch -= dt; if (t.crouch <= 0 && t.pending) { const { dx, dz } = t.pending, T = CFG.hopTime * (0.75 + 0.15 * t.scale); t.pending = null; t.vx = dx / T; t.vz = dz / T; t.vy = G * T / 2; t.air = true; t.syT = 1; t.svy += 3; } }
      if (t.air) {
        t.vy -= G * dt; t.x += t.vx * dt; t.y += t.vy * dt; t.z += t.vz * dt; t.syT = 1 + clamp(t.vy * 0.025, -0.12, 0.2);
        if (t.y <= CFG.plazaTop && t.vy < 0) { t.y = CFG.plazaTop; t.air = false; t.svy -= Math.min(7, -t.vy * 0.45); t.vx = t.vz = t.vy = 0; t.syT = t.mind && t.mind.k === 'nap' ? 0.86 : 1; }
      } else t.y = CFG.plazaTop;
      // Its form: it eases in and out, and changes now and then.
      if (clock > t.fUntil) { t.fUntil = clock + rnd(40, 80); t.fk = Math.random() < 0.45 ? null : pickW(formWeights(null), t.fk); if (t.fk) { popFx(t.x, t.z, 0.5 * t.scale + 0.3); log('split form: ' + t.fk); } }
      for (const k of MANI) t.F[k] += ((t.fk === k ? 1 : 0) - t.F[k]) * ease1(1.6, dt);
      t.hover += (t.F.halo * 0.1 + t.F.ghost * (0.16 + 0.05 * Math.sin(clock * 1.3 + t.i)) - t.hover) * ease1(5, dt);
      const tLanded = t.wasAir && !t.air; t.wasAir = t.air;
      formQualities(t, t.F, dt, tLanded, t.air);
      t.svy += (-160 * (t.sy - t.syT) - 9 * t.svy) * dt; t.sy += t.svy * dt;
      t.yaw += wrapA(t.yawT - t.yaw) * ease1(7, dt);
      t.mouth += ((t.mouthT ?? 0.6) - t.mouth) * ease1(12, dt);
      if (clock > t.blinkAt) { t.blinkEnd = clock + 0.14; t.blinkAt = clock + rnd(2, 5.5); }
      t.blink = clock < t.blinkEnd ? Math.abs(Math.cos((1 - (t.blinkEnd - clock) / 0.14) * Math.PI)) : 1;
      // The fence and the obstacles, and room for the other drops and for Sprig.
      let [nx, nz] = settle(t.x, t.z, dropObs(), BOUND_D);
      const sep = (ox, oz, R) => { const dx = nx - ox, dz = nz - oz, d = Math.hypot(dx, dz);
        if (d < R) { const ux = d > 1e-4 ? dx / d : 1, uz = d > 1e-4 ? dz / d : 0; nx = ox + ux * R; nz = oz + uz * R; const vn = t.vx * ux + t.vz * uz; if (vn < 0) { t.vx -= vn * ux; t.vz -= vn * uz; } } };
      if (twAsleep(t)) { [t.x, t.z] = settle(t.x, t.z, dropObs(), BOUND_D); twMind(t, dt); continue; }
      if (!t.merging && clock > t.noSep && !b.carried) sep(b.x, b.z, D_RAD * (b.scale + t.scale) + 0.3 * (b.form.prickly + t.F.prickly));
      for (const o of TWS) if (o !== t && o.on && clock > t.noSep && clock > o.noSep) sep(o.x, o.z, D_RAD * (o.scale + t.scale) + 0.3 * (o.F.prickly + t.F.prickly));
      if (bot.on && !bot.carried) sep(bot.x, bot.z, D_RAD * t.scale + B_RAD);
      [t.x, t.z] = settle(nx, nz, dropObs(), BOUND_D);
      twMind(t, dt);
    }
    splitTick();
  }
  // Each drop's own little mind: it wanders, chases the others, bounces about, looks around, and naps at night.
  function twMind(t, dt) {
    const m = t.mind || (t.mind = { k: 'rest', until: clock + rnd(0.6, 1.6) });
    if (split.gather && m.k !== 'pop') {   // home time: back to the droplet, and into it
      t.merging = true; t.expr = 1; t.mouthT = 1; t.syT = 1;
      if (b.carried || t.air || t.crouch > 0) return;
      if (Math.hypot(t.x - b.x, t.z - b.z) < D_RAD * (b.scale + t.scale) * 0.8) return mergeOne(t);
      twinHop(t, b.x, b.z); return;
    }
    if (t.air || t.crouch > 0) return;
    const per = period(), night = per === 'night';
    if (m.k === 'pop') {   // it squashes wide, wobbles... and pops in two
      t.syT = 0.66; t.leanZ = 0.07 * Math.sin(clock * 32); t.expr = 5; t.mouthT = 0.3;
      if (clock > m.until) { t.leanZ = 0; t.syT = 1; popApart(t); }
      return;
    }
    if (m.k === 'nap') {
      t.expr = 2; t.mouthT = 0.2; t.syT = 0.86 + 0.02 * Math.sin(clock * 1.6);
      if (Math.random() < dt / 3) addFx2({ kind: 12, x: t.x, y: t.y + twH(t) * 1.1, z: t.z, v: 3, size: 0.09, rise: 0.4, dur: 1.6 });
      if (clock > m.until) { t.syT = 1; t.svy += 3; t.expr = 0; t.mind = { k: 'rest', until: clock + rnd(1, 2) }; }
      return;
    }
    if (m.k === 'chase') {
      const tg = m.target;
      const tx = tg === b ? b.x : tg.x, tz = tg === b ? b.z : tg.z, ts = tg === b ? b.scale : tg.scale;
      if ((tg !== b && (!tg.on || twAsleep(tg))) || (tg === b && asleep()) || clock > m.until || (tg === b && (b.carried || b.air && b.y > CFG.plazaTop + 1))) { t.mind = { k: 'rest', until: clock + rnd(1, 2) }; return; }
      t.expr = 6; t.mouthT = 1;
      const tagOk = clock - ((tg === b ? b : tg).taggedAt || -99) > 4 && m.from !== tg;   // no tag-backs: it has to catch someone else, or wait
      if (tagOk && Math.hypot(tx - t.x, tz - t.z) < D_RAD * (t.scale + ts) + 0.3) {   // tag!
        addFx(1, (t.x + tx) / 2, CFG.plazaTop + 0.45, (t.z + tz) / 2, 6, 0.2, 0.07, 0.4, 0.6); addFx(0, tx, CFG.plazaTop + SZ * ts + 0.2, tz, 1, 0.1, 0.12, 0.8, 1.2);
        (tg === b ? b : tg).taggedAt = clock;
        { const ax = t.x - tx, az = t.z - tz, al = Math.hypot(ax, az) || 1, lim = BOUND_D - 0.5;   // and runs off, giggling
          t.mind = { k: 'wander', to: [clamp(t.x + ax / al * 2.2, -lim, lim), clamp(t.z + az / al * 2.2, -lim, lim)], n: 3, until: clock + 5 }; }
        t.expr = m.boo ? 5 : 1; t.yawT = Math.atan2(tx - t.x, tz - t.z);
        if (m.boo) { t.svy += 5; addFx(3, tx, CFG.plazaTop + SZ * ts * 1.3, tz, 1, 0, 0.22, 0.3, 0.9); if (tg === b && !b.carried) b.expr = 3; }   // boo!
        if (tg !== b) { tg.expr = 3; tg.mouthT = 1; tg.mind = { k: 'chase', target: t, from: t, until: clock + rnd(5, 9), wait: clock + 1.2 }; }   // now it's it (but can't tag straight back)
        return;
      }
      if (clock < (m.wait || 0)) { t.yawT = Math.atan2(tx - t.x, tz - t.z); return; }
      const ux = t.x - tx, uz = t.z - tz, ul = Math.hypot(ux, uz) || 1;
      twinHop(t, tx + ux / ul * D_RAD * (t.scale + ts), tz + uz / ul * D_RAD * (t.scale + ts)); m.wait = clock + rnd(0.05, 0.2);
      return;
    }
    if (m.k === 'wander') {
      if (m.n <= 0 || clock > m.until) { t.mind = { k: 'rest', until: clock + rnd(0.8, 3) }; return; }
      if (clock < (m.wait || 0)) return;
      t.expr = m.n % 2 ? 1 : 0; t.mouthT = 0.5; twinHop(t, m.to[0], m.to[1]); m.wait = clock + rnd(0.1, 0.5);
      if (Math.hypot(m.to[0] - t.x, m.to[1] - t.z) < 0.3) m.n = 0;
      return;
    }
    if (m.k === 'bounce') {
      if (m.n <= 0) { t.mind = { k: 'rest', until: clock + rnd(1, 2.5) }; return; }
      if (clock < (m.wait || 0)) return;
      t.expr = 6; t.mouthT = 1; t.yawT = Math.atan2(cam.pos[0] - t.x, cam.pos[2] - t.z); twinHop(t, t.x + rnd(-0.1, 0.1), t.z + rnd(-0.1, 0.1), 0.3); m.n--; m.wait = clock + 0.15;
      if (m.n === 0) addFx(0, t.x, t.y + twH(t) + 0.2, t.z, 2, 0.15, 0.12, 0.8, 1.2);
      return;
    }
    if (m.k === 'look') {
      if (clock > m.next) { m.next = clock + rnd(0.7, 1.6); m.at = Math.random() < 0.4 ? Math.atan2(cam.pos[0] - t.x, cam.pos[2] - t.z) : t.yaw + rnd(-1.4, 1.4); }
      t.yawT = m.at ?? t.yaw; t.expr = t.F.stormy > 0.5 || t.F.prickly > 0.5 ? 7 : t.F.imp > 0.5 ? 5 : 0; t.mouthT = 0.3;
      if (clock > m.until) t.mind = { k: 'rest', until: clock + rnd(0.5, 1.5) };
      return;
    }
    // rest: stand a moment, then choose something
    t.syT = 1; t.mouthT = 0.4;
    if (clock < m.until) return;
    const others = allDrops().filter((o) => o.who !== t && !(o.who !== b && twAsleep(o.who)) && !(o.who === b && asleep())), r = Math.random();
    // (no naps while split: they nap once they are one again)
    if (r < 0.42) {
      let to; for (let k = 0; k < 20; k++) { const an = rnd(0, Math.PI * 2), d = rnd(1, 3); to = [t.x + Math.cos(an) * d, t.z + Math.sin(an) * d];
        if (Math.max(Math.abs(to[0]), Math.abs(to[1])) < BOUND_D - 0.4 && inView(to[0], to[1], 0.75) && !inChargeZone(to[0], to[1], 0.3)) break; }
      t.mind = { k: 'wander', to, n: 6, until: clock + 8 }; return;
    }
    const sneaky = t.F.imp > 0.5 || t.F.ghost > 0.5, sulky = t.F.stormy > 0.5 || t.F.prickly > 0.5;
    if (sulky && r < 0.75) { t.mind = { k: 'look', until: clock + rnd(3, 6), next: 0 }; return; }   // in a sulk, it mostly sits and glowers
    if ((r < 0.68 || (sneaky && r < 0.85)) && others.length) { const o = others[Math.floor(Math.random() * others.length)]; t.mind = { k: 'chase', target: o.who, until: clock + rnd(5, 9), wait: clock + 0.6, boo: sneaky }; return; }
    if (r < 0.82) { t.mind = { k: 'bounce', n: 3 + Math.floor(rnd(0, 3)) }; return; }
    t.mind = { k: 'look', until: clock + rnd(2, 4), next: 0 };
  }
  const popFx = (x, z, s) => {
    addFx2({ kind: 7, x, y: CFG.plazaTop + 0.4 * s, z, size: 1.1 * s, dur: 0.4, v: 0 });
    for (let i = 0; i < 6; i++) addFx2({ kind: 6, v: 2, x: x + rnd(-0.2, 0.2) * s, y: CFG.plazaTop + 0.4 * s, z: z + rnd(-0.2, 0.2) * s, vx: rnd(-1, 1), vy: rnd(1, 2), vz: rnd(-1, 1), g: 5, size: 0.12 * s, dur: 0.6 });
    addFx(1, x, CFG.plazaTop + 0.6 * s, z, 8, 0.4 * s, 0.08, 0.4, 0.8);
  };
  // The drop `src` (the droplet itself, or one of the others) gives half its water to a new drop beside it.
  function popApart(src) {
    const t = TWS.find((o) => !o.on); if (!t) { if (src !== b) src.mind = null; return false; }
    const isB = src === b, half = (isB ? b.vol : src.vol) / 2, k = Math.cbrt(half);
    if (isB) { b.vol = half; b.scaleT = k; b.scale *= 0.9; b.svy += 4; } else { src.vol = half; src.scaleT = k; src.scale *= 0.9; src.svy += 4; src.mind = { k: 'rest', until: clock + rnd(0.8, 1.5) }; src.expr = 1; }
    const sx = isB ? b.x : src.x, sz = isB ? b.z : src.z;
    Object.assign(t, { on: true, vol: half, x: sx, y: CFG.plazaTop, z: sz, vx: 0, vy: 0, vz: 0, air: false, sy: 1, svy: 4, syT: 1, yaw: isB ? b.yaw : src.yaw, yawT: isB ? b.yaw : src.yaw, leanZ: 0,
      scale: k * 0.55, scaleT: k, crouch: 0, pending: null, nav: {}, merging: false, noSep: clock + 0.5, expr: 1, mouthT: 1, mind: { k: 'rest', until: clock + rnd(0.8, 1.6) }, blinkAt: clock + rnd(1, 3),
      F: emptyF(), hover: 0, zapAt: clock + rnd(3, 8) });
    // Each new drop may take on a form of its own: sometimes its parent's, more often its own.
    const parentK = isB ? b.mani : src.fk;
    t.fk = Math.random() < 0.7 ? (parentK && Math.random() < 0.3 ? parentK : pickW(formWeights(null))) : null; t.fUntil = clock + rnd(40, 80);
    if (t.fk) log('split form: ' + t.fk);
    const rx = cam.right[0], rz = cam.right[2], d = 0.6 + 0.5 * k;
    twinHop(t, sx + rx * d, sz + rz * d);
    if (isB) hop(sx - rx * d, sz - rz * d); else twinHop(src, sx - rx * d, sz - rz * d);
    popFx(sx, sz, 0.5 + 0.5 * k * 1.26);
    split.gather = false;
    log('split: ' + dropCount() + ' drops');
    return true;
  }
  function splitTwins() { popApart(b); split.round = 1; split.until = clock + SPLIT_LIFE; }
  // One drop hops back into the droplet.
  function mergeOne(t) {
    if (!t.on) return;
    t.on = false; t.merging = false; t.mind = null; b.vol = Math.min(1, b.vol + t.vol); b.scaleT = Math.cbrt(b.vol); b.svy += 3 + 3 * t.scale;
    addFx2({ kind: 7, x: b.x, y: CFG.plazaTop + 0.5, z: b.z, size: 0.7 + 0.5 * t.scale, dur: 0.4, v: 1 });
    addFx(1, b.x, CFG.plazaTop + 0.7, b.z, 6, 0.4, 0.08, 0.5, 0.8);
    if (dropCount() === 1) { b.vol = 1; b.scaleT = 1; split.gather = false; if (pet.home) pet.homeAt = clock + 1.2;   // whole again: back to its favourite form
      addFx(0, b.x, b.y + 1.2 * SZ, b.z, 3, 0.3, 0.14, 0.9, 1.4); log('split: whole again'); }
  }
  function mergeTwins() { for (const t of TWS) mergeOne(t); }
  function gatherUp() {
    split.gather = true; split.gatherAt = clock;
    if (!b.carried && !b.air && !(b.act && (BUSY.includes(b.act.name) || ['nap', 'carried', 'eat'].includes(b.act.name)))) startAct('regroup');
  }
  const bFree = () => !b.carried && !b.air && !(b.act && (BUSY.includes(b.act.name) || ['nap', 'carried', 'eat', 'regroup'].includes(b.act.name)));
  function splitTick() {
    const n = dropCount();
    if (n === 1) { split.gather = false; split.round = 0; b.vol = 1; return; }
    if (!split.gather && clock > split.until) {
      if (split.round === 1) {   // two minutes on: each half rolls its own one-in-three chance to split again
        split.round = 2; let any = false;
        for (const t of liveTws()) if (n < MAX_DROPS && Math.random() < 0.33) { any = true; t.mind = { k: 'pop', until: clock + 1.0 }; t.yawT = Math.atan2(cam.pos[0] - t.x, cam.pos[2] - t.z); }
        if (Math.random() < 0.33) { any = true; if (bFree()) startAct('splitAgain'); else popApart(b); }
        log('split: second roll, ' + (any ? 'splitting again' : 'none split'));
        if (any) split.until = clock + 1.5 + FULL_LIFE; else gatherUp();
      } else gatherUp();
    }
    if (split.gather && clock - split.gatherAt > 30) for (const t of liveTws()) if (!t.air) mergeOne(t);   // whoever can't reach it in time is drawn in
  }

  // Somewhere to run to: a hop away from the chaser, on the plaza, in view, clear of everything.
  function fleeSpot(rx, rz, cx, cz) {
    let best = [rx, rz], sc = -1e9; const obs = dropObs();
    for (let k = 0; k < 12; k++) {
      const an = k / 12 * Math.PI * 2, x = rx + Math.cos(an) * 1.1, z = rz + Math.sin(an) * 1.1;
      if (Math.abs(x) > BOUND_D || Math.abs(z) > BOUND_D || inChargeZone(x, z, 0.2) || obs.some((o) => Math.hypot(x - o.x, z - o.z) < o.r)) continue;
      const s = Math.hypot(x - cx, z - cz) + (inView(x, z, 0.8) ? 1.5 : 0) - (bot.on ? Math.max(0, 2 - Math.hypot(x - bot.x, z - bot.z)) : 0);
      if (s > sc) { sc = s; best = [x, z]; }
    }
    return best;
  }

  // ---------------- the snowman
  const SNOW_SIZES = [0.42, 0.31, 0.21];
  function snowStack() {   // each ball's centre height, from the bottom, as it is now (melting)
    const S = snowman, mk = 1 - 0.3 * S.melt, out = []; let y = CFG.plazaTop;
    S.balls.forEach((bb, i) => { const r = bb.r * mk; y += i === 0 ? r * 0.88 : S.balls[i - 1].r * mk * 0.8 + r * 0.85; out.push(y); });
    return out;
  }
  const shootingStar = () => {
    const fx = cam.fwd[0], fz = cam.fwd[2], fl = Math.hypot(fx, fz) || 1, rx = cam.right[0], rz = cam.right[2], sd = Math.random() < 0.5 ? 1 : -1;
    const c = [cam.pos[0] + fx / fl * 55 + rx * rnd(-18, 18), cam.pos[1] + rnd(16, 26), cam.pos[2] + fz / fl * 55 + rz * rnd(-18, 18)];
    const v = [rx * 28 * sd, -9, rz * 28 * sd];
    for (let i = 0; i < 16; i++) addFx2({ kind: 1, x: c[0], y: c[1], z: c[2], vx: v[0], vy: v[1], vz: v[2], size: 0.9 * (1 - i / 18), dur: 0.75, t0: clock + i * 0.014 });
  };
  const nearestBubble = () => {
    let best = null, bd = 1e9;
    for (const f of pet.fx) { if (f.kind !== 9) continue; const age = clock - f.t0; if (age < 0.4 || age > f.dur - 0.1) continue;
      const p = { f, x: f.x + f.vx * age, y: f.y + f.vy * age - 0.5 * f.g * age * age, z: f.z + f.vz * age, size: f.size };
      if (p.y > headTop() + 0.7 || Math.abs(p.x) > BOUND_D || Math.abs(p.z) > BOUND_D) continue;
      const d = Math.hypot(p.x - b.x, p.z - b.z); if (d < bd) { bd = d; best = p; } }
    return best;
  };

  // ---------------- the droplet's games
  // A ball that has come to rest where nothing can get behind it (the fence, a corner, the tree): scoop it out toward (gx, gz).
  function scoopBall(a, t, gx, gz) {
    const R = D_RAD + t.r + 0.3, gl = Math.hypot(gx - t.x, gz - t.z) || 1, bx = t.x - (gx - t.x) / gl * R, bz = t.z - (gz - t.z) / gl * R;
    const [sx, sz] = settle(bx, bz, dropObs(), BOUND_D);
    if (Math.hypot(sx - bx, sz - bz) < 0.05) return false;   // there is room behind it: kick it normally
    if (!toward(a, t.x, t.z, D_RAD + t.r + 0.14)) return true;
    b.yawT = Math.atan2(t.x - b.x, t.z - b.z);
    if (!b.air && b.crouch <= 0) {
      const to = settle(t.x + (gx - t.x) / gl * 2.4, t.z + (gz - t.z) / gl * 2.4, toyObs(t), BOUND_T - 0.4);   // up and over its head
      [t.vx, t.vy, t.vz] = ballistic([t.x, t.y, t.z], [to[0], CFG.plazaTop + t.r, to[1]], 0.95); t.w = [t.vz / t.r, 0, -t.vx / t.r]; t.passB = clock + 1.0;
      b.svy -= 2.5; b.expr = 1; b.mouthT = 1; t.lastUsed = clock;
    }
    return true;
  }
  const resetGet = (a) => { a.atBox = false; a.tf = null; };
  Object.assign(LIB, {
    kickBall: { start(a) { a.phase = 0; a.kicks = 0; a.want = 5 + Math.floor(rnd(0, 4)); b.expr = 1; b.mouthT = 1; },
      update(a) {
        const t = toy('ball'); t.lastUsed = clock;
        if (a.phase === 0) {
          if (t.state === 'box') { const r = boxPop(a, t); if (r < 0) return true; if (r === 0) return false; }
          else if (t.state === 'held') { if (t.holder !== 'b') return true; dropToy(t); }
          a.phase = 1; return false;
        }
        if (t.lastHitBy === 'b' && t.lastHitAt > (a.lastKick || 0) + 0.6) { a.lastKick = t.lastHitAt; a.kicks++; }   // every touch counts
        if (a.kicks >= a.want || a.t > 40) { b.leanX = 0; b.expr = 1; return true; }
        const sp = Math.hypot(t.vx, t.vz);
        if (sp > 0.5 || t.y > CFG.plazaTop + t.r + 0.2) {   // let it roll, and follow it
          b.yawT = Math.atan2(t.x - b.x, t.z - b.z); b.expr = 1; b.mouthT = 1;
          if (Math.hypot(t.x - b.x, t.z - b.z) > 2.6) toward(a, t.x, t.z, 2.0); return false; }
        if (!a.goal) a.goal = pickSpot(0.6);
        const gx = a.goal[0] - t.x, gz = a.goal[1] - t.z, gl = Math.hypot(gx, gz) || 1;
        if (gl < 1.2) { a.goal = null; return false; }
        if (scoopBall(a, t, a.goal[0], a.goal[1])) { a.lined = false; return false; }
        const R = D_RAD + t.r + 0.3, bx = t.x - gx / gl * R, bz = t.z - gz / gl * R;
        if (!a.lined) { if (toward(a, bx, bz, 0.25)) { a.lined = true; a.tl = a.t; } return false; }
        b.yawT = Math.atan2(gx, gz); b.leanX = 0.15; b.expr = 6;
        if (a.t - a.tl > 0.3 && !b.air && b.crouch <= 0) { hop(t.x + gx / gl * 0.25, t.z + gz / gl * 0.25); a.lined = false; a.goal = null; b.leanX = 0; }   // the hop runs into it: a kick
        return false; } },
    ballWithSprig: { start(a) { a.phase = 0; pass.on = false; pass.n = 0; b.expr = 1; b.mouthT = 1; },
      end() { pass.on = false; },
      update(a) {
        const t = toy('ball'); t.lastUsed = clock;
        if (!bot.on || bot.dead || bot.carried || battle.on) { pass.on = false; return true; }
        if (a.phase === 0) {   // the ball onto its head, and Sprig to a spot a few metres off
          const r = fetchToy(a, t); if (r < 0) return true; if (r === 0) return a.t > 30;
          let s = null; for (let k = 0; k < 40 && !s; k++) { const c = pickSpot(0.5), d = Math.hypot(c[0] - b.x, c[1] - b.z); if (d > 2.6 && d < 4.0) s = c; }
          if (!s) return true;
          pass.on = true; pass.spot = s; pass.n = 0; botStart('catchBall'); a.phase = 0.5; a.t1 = a.t; return false;
        }
        if (a.phase === 0.5) {   // once Sprig is there: a nod, and the ball is headed over to its hands
          b.yawT = Math.atan2(bot.x - b.x, bot.z - b.z); b.mouthT = 1;
          if (Math.hypot(bot.x - pass.spot[0], bot.z - pass.spot[1]) > 0.5 && a.t - a.t1 < 12) return false;
          if (b.air || b.crouch > 0) return false;
          if (!a.nod) { a.nod = a.t; b.syT = 0.8; return false; }
          if (a.t - a.nod < 0.3) return false;
          const p = heldPos(t); b.syT = 1; b.svy += 5;
          Object.assign(t, { state: 'free', holder: null, pose: null, x: p[0], y: p[1], z: p[2], w: [rnd(-3, 3), 0, rnd(-3, 3)], R: I4(), thrownAt: clock });
          [t.vx, t.vy, t.vz] = ballistic(p, catchHands(), 1.0); pass.n++; a.phase = 1; return false;
        }
        if (pass.n >= 8 || a.t > 45 || !pass.on) { pass.on = false; b.expr = 1; return true; }
        b.yawT = Math.atan2(bot.x - b.x, bot.z - b.z); b.mouthT = 1;
        if (t.state === 'held') { a.headed = false; return false; }   // Sprig has it: ready for the throw
        const top = headTop(), dx = t.x - b.x, dz = t.z - b.z, dh = Math.hypot(dx, dz);
        if (t.y > CFG.plazaTop + 0.45) {   // coming through the air: jump to meet it, and head it back
          if (t.vy < 0 && dh < 1.1 && t.y - top < 1.2 && !b.air && b.crouch <= 0 && !a.headed) hop(b.x + dx * 0.6, b.z + dz * 0.6);
          if (!a.headed && dh < D_RAD + t.r + 0.15 && Math.abs(t.y - t.r - top) < 0.3) {
            [t.vx, t.vy, t.vz] = ballistic([t.x, t.y, t.z], catchHands(), 1.05); t.lastHitBy = 'b'; t.lastHitAt = clock; t.thrownAt = clock; a.headed = true; pass.n++;
            addFx(1, t.x, t.y, t.z, 4, 0.1, 0.07, 0.3, 0.5); b.expr = 1; b.svy -= 2; }
          return false;
        }
        a.headed = false;
        const sp = Math.hypot(t.vx, t.vz);
        if (nearSpot(t) || sp > 0.5) return false;   // rolling, or Sprig's to pick up
        // on the grass near it: a kick along the ground to Sprig
        if (scoopBall(a, t, bot.x, bot.z)) { a.lined = false; return false; }
        const gx = bot.x - t.x, gz = bot.z - t.z, gl = Math.hypot(gx, gz) || 1, R = D_RAD + t.r + 0.3;
        if (!a.lined) { if (toward(a, t.x - gx / gl * R, t.z - gz / gl * R, 0.25)) { a.lined = true; a.tl = a.t; } return false; }
        b.yawT = Math.atan2(gx, gz);
        if (a.t - a.tl > 0.3 && !b.air && b.crouch <= 0) { hop(t.x + gx / gl * 0.25, t.z + gz / gl * 0.25); a.lined = false; pass.n++; }
        return false; } },
    buildTower: { start(a) { a.phase = 0; a.i = 0; const s = pickSpot(1.0); tower.x = s[0]; tower.z = s[1]; tower.n = 0; tower.boop = false; b.expr = 1;
        for (const t of toys) if (t.kind === 'block' && t.state === 'stacked') { t.state = 'free'; t.R = M4.RY(t.yaw); } },
      end() { tower.boop = false; },
      update(a) {
        for (const t of toys) if (t.kind === 'block') t.lastUsed = clock;
        if (a.phase === 0) {
          if (a.i >= 4) { a.phase = 2; a.t1 = a.t; return false; }
          const t = toy('block' + a.i);
          const r = fetchToy(a, t);
          if (r < 0) { a.i++; resetGet(a); return false; }
          if (r === 0) return a.t > 90;
          const ax = b.x - tower.x, az = b.z - tower.z, al = Math.hypot(ax, az) || 1;
          if (!toward(a, tower.x + ax / al * (D_RAD + 0.42), tower.z + az / al * (D_RAD + 0.42), 0.22)) return false;
          b.yawT = Math.atan2(tower.x - b.x, tower.z - b.z);
          if (b.air || b.crouch > 0) return false;
          b.svy += 2.5; stackBlock(t); a.i++; resetGet(a);   // up on its tiptoes, and on it goes
          addFx(1, tower.x, CFG.plazaTop + 0.24 * tower.n, tower.z, 3, 0.1, 0.06, 0.3, 0.5);
          return false;
        }
        if (a.phase === 2) {   // admire it
          b.expr = 1; b.mouthT = 1; b.yawT = faceCamera();
          if (a.t - a.t1 > 0.3 && a.t - a.t1 < 0.32) addFx(0, tower.x, CFG.plazaTop + 1.1, tower.z, 3, 0.2, 0.14, 0.8, 1.4);
          if (a.t - a.t1 > 2.2) { a.phase = 3; a.t1 = a.t; } return false;
        }
        if (a.phase === 3) {   // back up a little...
          if (!a.back) { const ax = b.x - tower.x, az = b.z - tower.z, al = Math.hypot(ax, az) || 1; a.back = settle(tower.x + ax / al * 1.6, tower.z + az / al * 1.6, dropObs(), BOUND_D); }
          if (toward(a, a.back[0], a.back[1], 0.3) || a.t - a.t1 > 6) { a.phase = 4; a.t1 = a.t; } return false;
        }
        if (a.phase === 4) {   // ...and boop!
          tower.boop = true; b.expr = 6; b.leanX = 0.2; b.yawT = Math.atan2(tower.x - b.x, tower.z - b.z);
          if (tower.n > 0 && !b.air && b.crouch <= 0 && a.t - a.t1 > 0.6) hop(tower.x, tower.z);
          if (tower.n === 0) { a.phase = 5; a.t1 = a.t; b.leanX = 0; b.expr = 1; b.mouthT = 1; }
          return a.t - a.t1 > 6;
        }
        if (a.t - a.t1 < 0.05) addFx(0, b.x, b.y + 1.2 * SZ, b.z, 2, 0.2, 0.13, 0.9, 1.3);
        return a.t - a.t1 > 1.8; } },
    spinTop: { start(a) { a.phase = 0; b.expr = 1; },
      update(a, dt) {
        const t = toy('top'); t.lastUsed = clock;
        if (a.phase === 0) { const r = fetchToy(a, t); if (r < 0) return true; if (r === 0) return a.t > 30; a.phase = 1; a.spot = pickSpot(1.0); return false; }
        if (a.phase === 1) {
          if (!toward(a, a.spot[0], a.spot[1], 0.35) && a.t < 40) return false;
          if (b.air || b.crouch > 0) return false;
          const Y = b.yaw, fx = Math.sin(Y), fz = Math.cos(Y);   // down it goes, spinning, a little in front
          let [x, z] = settle(b.x + fx * (D_RAD + 0.4), b.z + fz * (D_RAD + 0.4), toyObs(t), BOUND_T);
          Object.assign(t, { state: 'spin', holder: null, x, z, y: CFG.plazaTop, spin: 50, ang: 0, prec: 0, tilt: 0.04, dir: rnd(0, 6.28), vx: 0, vy: 0, vz: 0 });
          b.svy += 2; a.phase = 2; a.t1 = a.t; return false;
        }
        if (a.phase === 2) {   // spin along with it, then watch it wobble
          b.expr = 1; b.mouthT = 1;
          if (a.t - a.t1 < 1.4) b.spin += dt * 11; else { b.spin -= wrapA(b.spin) * ease1(5, dt); b.yawT = Math.atan2(t.x - b.x, t.z - b.z); b.leanZ = t.tilt * 0.5 * Math.sin(t.prec); }
          if (t.state !== 'spin') { a.phase = 3; a.t1 = a.t; b.expr = 3; b.leanZ = 0; }
          return a.t > 60;
        }
        b.spin -= wrapA(b.spin) * ease1(5, dt);
        if (a.t - a.t1 > 0.6) { b.expr = 1; b.mouthT = 1; if (a.t - a.t1 < 0.65) addFx(0, b.x, b.y + 1.2 * SZ, b.z, 2, 0.2, 0.13, 0.9, 1.3); }
        return a.t - a.t1 > 2.0; } },
    bubbles: { start(a) { a.phase = 0; },
      end() { const t = toy('wand'); if (t.state === 'held' && t.holder === 'b') dropToy(t); },
      update(a, dt) {
        const t = toy('wand'); t.lastUsed = clock;
        if (a.phase === 0) { const r = fetchToy(a, t); if (r < 0) return true; if (r === 0) return a.t > 30;
          t.pose = 'mouth'; a.phase = 1; a.t1 = a.t; b.yawT = faceCamera() + rnd(-0.8, 0.8); return false; }
        if (a.phase === 1) {   // a big breath in... and blow
          const k = (a.t - a.t1) % 1.7;
          if (k < 0.75) { b.syT = 1.12; b.expr = 0; b.mouthT = 0.15; }
          else { b.syT = 0.92; b.mouthT = 0.7; b.expr = 1;
            if (Math.random() < dt * 10) { const Y = b.yaw + b.spin, fx = Math.sin(Y), fz = Math.cos(Y), p = heldPos(t);
              addFx2({ kind: 9, x: p[0] + fx * 0.06, y: p[1], z: p[2] + fz * 0.06, vx: fx * rnd(0.5, 1.0) + rnd(-0.25, 0.25) + 0.12, vy: rnd(0.25, 0.5), vz: fz * rnd(0.5, 1.0) + rnd(-0.25, 0.25), g: 0.16, size: rnd(0.07, 0.13), dur: rnd(4.5, 6.5) }); } }
          if (a.t - a.t1 > 1.7 * 4) { a.phase = 2; a.t1 = a.t; b.syT = 1; dropToy(t); }
          return false;
        }
        // chase the bubbles and pop them
        const bb = nearestBubble();
        if (!bb || a.t - a.t1 > 10) { b.expr = 1; return true; }
        b.expr = 6; b.mouthT = 0.8;
        if (Math.hypot(bb.x - b.x, bb.z - b.z) > 0.3) toward(a, bb.x, bb.z, 0.25); else if (!b.air && b.crouch <= 0) hop(b.x, b.z);
        if (Math.hypot(bb.x - b.x, bb.z - b.z) < D_RAD + bb.size && Math.abs(bb.y - headTop()) < 0.25 + bb.size) {
          bb.f.dur = clock - bb.f.t0; addFx(1, bb.x, bb.y, bb.z, 4, 0.05, 0.06, 0.2, 0.4); }
        return false; } },
    stargaze: { start(a) { a.phase = 0; a.stars = 0; },
      update(a, dt) {
        const t = toy('scope'); t.lastUsed = clock;
        if (a.phase === 0) { const r = fetchToy(a, t); if (r < 0) return true; if (r === 0) return a.t > 30; a.phase = 1; a.spot = pickSpot(1.0); return false; }
        const md = sky.moonUp > 0.3 ? sky.moon : cam.fwd, aim = Math.atan2(md[0], md[2]);
        if (a.phase === 1) {
          if (!toward(a, a.spot[0], a.spot[1], 0.35) && a.t < 40) return false;
          if (b.air || b.crouch > 0) return false;
          const fx = Math.sin(aim), fz = Math.cos(aim);   // set it up pointing at the sky, and stand behind it
          const [x, z] = settle(b.x + fx * (D_RAD + 0.2), b.z + fz * (D_RAD + 0.2), toyObs(t), BOUND_T);
          Object.assign(t, { state: 'free', holder: null, x, z, y: CFG.plazaTop, vx: 0, vy: 0, vz: 0, w: [0, 0, 0], R: M4.RY(aim) });
          a.phase = 2; a.t1 = a.t; a.next = a.t + 2.5; return false;
        }
        b.yawT = aim; b.leanX = -0.14; b.gazeTV = 0.85; b.mouthT = 0.6; b.expr = a.t < (a.wow || 0) ? 1 : 3;
        if (a.t > a.next && a.stars < 3) { shootingStar(); a.stars++; a.next = a.t + rnd(3, 4.5); a.wow = a.t + 1.8;
          addFx(3, b.x, b.y + 1.3 * SZ, b.z, 1, 0, 0.4, 0.35, 1.0); addFx(0, b.x, b.y + 1.2 * SZ, b.z, 2, 0.2, 0.13, 0.9, 1.3); }
        if (a.stars >= 3 && a.t > a.next - 1.5) { b.leanX = 0; return true; }
        return false; } },
    bellySlide: { start(a) {
        a.phase = 0; const obs = dropObs();
        const pats = SNOW_PATCHES.filter(([x, z, r]) => r > 0.9 && inView(x, z, 0.7) && !inChargeZone(x, z, r + 1.4));
        for (let k = 0; k < 40 && !a.p && pats.length; k++) {
          const [x, z, r] = pats[Math.floor(Math.random() * pats.length)], an = rnd(0, 6.28), dx = Math.cos(an), dz = Math.sin(an);
          const s = [x - dx * (r + 1.3), z - dz * (r + 1.3)], e = [x + dx * (r + 0.6), z + dz * (r + 0.6)];
          if (Math.max(Math.abs(s[0]), Math.abs(s[1]), Math.abs(e[0]), Math.abs(e[1])) < BOUND_D && !obs.some((o) => segHits(s[0], s[1], e[0], e[1], o)) && obs.every((o) => Math.hypot(s[0] - o.x, s[1] - o.z) > o.r)) a.p = { s, dx, dz };
        } },
      update(a, dt) {
        if (!a.p) return true;
        const p = a.p;
        if (a.phase === 0) { if (toward(a, p.s[0], p.s[1], 0.3)) { a.phase = 1; a.t1 = a.t; a.runs = 0; } return a.t > 15; }
        if (a.phase === 1) {   // a wiggle, a run-up...
          b.yawT = Math.atan2(p.dx, p.dz); b.expr = 6; b.mouthT = 1;
          if (a.t - a.t1 > 0.6 && !b.air && b.crouch <= 0) { if (a.runs < 2) { a.runs++; hop(b.x + p.dx * 0.8, b.z + p.dz * 0.8); } else { a.phase = 2; a.v = 3.4; b.expr = 1; } }
          return false;
        }
        if (a.phase === 2) {   // ...flop! and away it slides on its tummy
          b.syT = 0.62; b.leanX = 0.42; b.yawT = Math.atan2(p.dx, p.dz);
          const onSnow = SNOW_PATCHES.some(([x, z, r]) => Math.hypot(b.x - x, b.z - z) < r * 0.95);
          a.v *= Math.exp(-dt * (onSnow ? 0.5 : 3.5));
          const wx = b.x + p.dx * a.v * dt, wz = b.z + p.dz * a.v * dt, [nx, nz] = settle(wx, wz, dropObs(), BOUND_D);
          if (Math.hypot(nx - wx, nz - wz) > 1e-3) a.v *= 0.2;   // bumped into something: it stops
          if (bot.on && Math.hypot(nx - bot.x, nz - bot.z) < TOUCH + 0.1) a.v = 0;   // never into Sprig
          else { b.x = nx; b.z = nz; }
          if (onSnow && Math.random() < dt * 16) addFx2({ kind: 6, v: 1, x: b.x - p.dx * 0.3 + rnd(-0.15, 0.15), y: CFG.plazaTop + 0.06, z: b.z - p.dz * 0.3 + rnd(-0.15, 0.15), vy: 0.4, size: 0.15, dur: 0.7 });
          if (a.v < 0.35) { a.phase = 3; a.t1 = a.t; b.syT = 1; b.leanX = 0; b.svy += 5; }
          return false;
        }
        b.expr = 1; b.mouthT = 1; b.yawT = faceCamera();
        if (a.t - a.t1 > 0.3 && a.t - a.t1 < 0.32) addFx(0, b.x, b.y + 1.2 * SZ, b.z, 2, 0.2, 0.13, 0.9, 1.3);
        return a.t - a.t1 > 1.6; } },
    buildSnowman: { start(a) {
        a.phase = 0; a.k = 0; const obs = dropObs();
        const pats = SNOW_PATCHES.filter(([x, z, r]) => r > 0.95 && inView(x, z, 0.7) && !inChargeZone(x, z, 2.2) && Math.max(Math.abs(x), Math.abs(z)) < BOUND_D - 2.0
          && obs.every((o) => Math.hypot(x - o.x, z - o.z) > o.r + 2.0) && Math.hypot(x - NEST.x, z - NEST.z) > NEST.r + 2.2);
        if (snowman && snowman.stage < 4) {   // pick up where it left off: the next ball, or the face and hat
          const S = snowman; S.rolling = null; S.flying = null; a.k = S.balls.length; a.there0 = false;
          if (a.k >= 3) { a.phase = 2; a.t1 = 0; a.pops = 0; }
          log('snowman: back to finish it'); return;
        }
        if (snowman || !pats.length || !WINTER) { a.none = true; return; }
        const [x, z] = pats[Math.floor(Math.random() * pats.length)];
        snowman = { x, z, foot: 0.1, stage: 0, balls: [], melt: 0, rolling: null, flying: null, faceK: 0, yaw: Math.atan2(cam.pos[0] - x, cam.pos[2] - z) }; },
      end() { if (snowman) { snowman.rolling = null; snowman.flying = null; if (!snowman.balls.length) snowman = null; } },
      update(a, dt) {
        if (a.none || !snowman) return true;
        const S = snowman, top = CFG.plazaTop;
        if (a.phase === 0) {   // roll a snowball round and round; it grows as it picks up snow
          if (!S.rolling && !a.there0) { const ax = b.x - S.x, az = b.z - S.z, al = Math.hypot(ax, az) || 1, L = a.k === 0 ? 1.0 : S.balls[0].r + D_RAD + 0.55;
            if (!toward(a, S.x + ax / al * L, S.z + az / al * L, 0.3)) return a.t > 60; a.there0 = true; }
          if (!S.rolling) { const f = [Math.sin(b.yaw), Math.cos(b.yaw)]; S.rolling = { r: 0.1, x: b.x + f[0] * (D_RAD + 0.1), z: b.z + f[1] * (D_RAD + 0.1), R: I4() }; a.ang = Math.atan2(b.z - S.z, b.x - S.x); }
          const rb = S.rolling, Y = b.yaw, f = [Math.sin(Y), Math.cos(Y)];
          const px = b.x + f[0] * (D_RAD + rb.r), pz = b.z + f[1] * (D_RAD + rb.r), mx = px - rb.x, mz = pz - rb.z, mv = Math.hypot(mx, mz);
          if (mv > 1e-4) { rb.R = M4.mul(rotAxis([mz, 0, -mx], mv / rb.r), rb.R); ortho(rb.R); }   // it rolls where it is pushed
          const snowy = SNOW_PATCHES.some(([x, z, r]) => Math.hypot(px - x, pz - z) < r);
          rb.x = px; rb.z = pz; rb.r = Math.min(SNOW_SIZES[a.k], rb.r + Math.min(mv, 0.2) * (snowy ? 0.03 : 0.015));
          if (rb.r < SNOW_SIZES[a.k] - 0.004) {
            const L = a.k === 0 ? 1.0 : S.balls[0].r + D_RAD + 0.55;
            if (!b.air && b.crouch <= 0) { a.ang += 0.5; hop(S.x + Math.cos(a.ang) * L, S.z + Math.sin(a.ang) * L); }
            if (mv > 0.002 && Math.random() < 0.4) addFx2({ kind: 6, v: 1, x: rb.x, y: top + 0.05, z: rb.z, vy: 0.3, size: 0.12, dur: 0.6 });
            b.expr = 5; b.mouthT = 0.3; return a.t > 120;
          }
          a.phase = 1; a.t1 = a.t; return false;
        }
        if (a.phase === 1) {
          const rb = S.rolling;
          if (a.k === 0) {   // the base: right where it stopped
            S.balls.push({ r: rb.r, R: rb.R }); S.x = rb.x; S.z = rb.z; S.foot = rb.r; S.stage = 1; S.rolling = null;
            S.yaw = Math.atan2(cam.pos[0] - S.x, cam.pos[2] - S.z);
            addFx(6, S.x, top + 0.1, S.z, 3, 0.3, 0.2, 0.3, 0.8); a.k = 1; a.phase = 0; a.there0 = false; return false;
          }
          // a squash, a jump... and up it goes, onto the stack
          b.yawT = Math.atan2(S.x - b.x, S.z - b.z);
          if (a.t - a.t1 < 0.45) { b.syT = 0.72; b.expr = 5; return false; }
          if (!S.flying) {
            b.syT = 1; b.svy += 6; if (!b.air && b.crouch <= 0) hop(b.x, b.z);
            const ys = snowStack(), yTop = ys[ys.length - 1] + S.balls[S.balls.length - 1].r * (1 - 0.3 * S.melt) * 0.8 + rb.r * 0.85;
            S.flying = { r: rb.r, R: rb.R, from: [rb.x, top + rb.r, rb.z], to: [S.x, yTop, S.z], t0: clock, T: 0.75 }; S.rolling = null; return false;
          }
          if (clock - S.flying.t0 >= S.flying.T) {
            S.balls.push({ r: S.flying.r, R: S.flying.R }); S.flying = null; S.stage = S.balls.length; S.wob = clock;
            addFx(6, S.x, snowStack()[S.balls.length - 1], S.z, 2, 0.15, 0.15, 0.2, 0.6); b.expr = 1;
            if (S.balls.length < 3) { a.k++; a.phase = 0; a.there0 = false; } else { a.phase = 2; a.t1 = a.t; a.pops = 0; }
          }
          return false;
        }
        if (a.phase === 2) {   // a face, a hat and twig arms: three boops
          const fx = Math.sin(S.yaw), fz = Math.cos(S.yaw), ex = S.x + fx * (S.foot + D_RAD + 0.35), ez = S.z + fz * (S.foot + D_RAD + 0.35);
          if (!a.there) { if (toward(a, ex, ez, 0.3) || a.t - a.t1 > 8) { a.there = true; a.t2 = a.t; } return false; }
          b.yawT = Math.atan2(S.x - b.x, S.z - b.z); b.expr = 6;
          if (a.t - a.t2 > 0.5 * (a.pops + 1) && !b.air && b.crouch <= 0) { a.pops++; hop(b.x, b.z); const ys = snowStack();
            addFx(1, S.x + fx * 0.2, ys[Math.min(2, a.pops - 1)] + 0.1, S.z + fz * 0.2, 6, 0.2, 0.08, 0.3, 0.6); }
          S.faceK = Math.min(1, a.pops / 3);
          if (a.pops >= 3 && a.t - a.t2 > 2.0) { S.stage = 4; a.phase = 3; a.t1 = a.t; b.yawT = faceCamera(); }
          return false;
        }
        b.expr = 1; b.mouthT = 1;
        if (a.t - a.t1 < 0.03) addFx(0, b.x, b.y + 1.2 * SZ, b.z, 3, 0.3, 0.14, 0.9, 1.4);
        return a.t - a.t1 > 2.2; } },
    twins: { start(a) { a.phase = 0; b.expr = 5; b.mouthT = 0.3; b.yawT = faceCamera(); },
      update(a) {
        if (a.phase === 0) {   // it squashes wide, wobbles... and pops in two; then each half goes its own way
          b.syT = 0.68; b.leanZ = 0.07 * Math.sin(a.t * 32);
          if (a.t > 1.0) { b.leanZ = 0; b.syT = 1; splitTwins(); a.phase = 1; a.t1 = a.t; }
          return false;
        }
        b.expr = 1; b.mouthT = 1; return a.t - a.t1 > 1.2; } },
    splitAgain: { start(a) { b.expr = 5; b.mouthT = 0.3; b.yawT = faceCamera(); },
      update(a) { b.syT = 0.68; b.leanZ = 0.07 * Math.sin(a.t * 32);
        if (a.t > 1.0) { b.leanZ = 0; b.syT = 1; popApart(b); return true; }
        return false; } },
    // Impish or Ghostly: it sneaks up on Sprig or one of its drops and startles them, or knocks the block tower down.
    prank: { start(a) { a.phase = 0; b.expr = 5; b.mouthT = 0.4; const tws = liveTws().filter((t) => !twAsleep(t)), botOk = bot.on && !bot.dead && !bot.carried && !battle.on && ['hover', 'patrol', 'beep', 'dance', 'cheer'].includes(bot.act.name);
        a.target = b.form.imp > 0.5 && tower.n > 0 && inView(tower.x, tower.z, 0.7) && Math.random() < 0.5 ? 'tower' : botOk && (Math.random() < 0.6 || !tws.length) ? 'bot' : tws.length ? tws[Math.floor(Math.random() * tws.length)] : null; },
      update(a) {
        const tg = a.target; if (!tg) return true;
        if (tg === 'tower' && tower.n === 0 && a.phase === 0) { a.phase = 1; a.t1 = a.t; b.svy += 5; b.expr = 5; b.mouthT = 1; }   // down it went
        if (tg !== 'tower' && tg !== 'bot' && !tg.on) return true;
        if (tg === 'bot' && (!bot.on || bot.dead || bot.carried)) return true;
        const tx = tg === 'tower' ? tower.x : tg === 'bot' ? bot.x : tg.x, tz = tg === 'tower' ? tower.z : tg === 'bot' ? bot.z : tg.z;
        if (a.phase === 0) {
          const reach = tg === 'tower' ? 0.05 : tg === 'bot' ? TOUCH + 0.75 : D_RAD * (b.scale + tg.scale) + 0.45;   // close enough to say boo
          if (toward(a, tx, tz, reach)) {
            a.phase = 1; a.t1 = a.t; b.yawT = Math.atan2(tx - b.x, tz - b.z); b.svy += 6; b.expr = 5; b.mouthT = 1;
            addFx(6, b.x, b.y + 0.8 * SZ * b.scale, b.z, 3, 0.2, 0.15, 0.5, 1);   // boo!
            if (tg === 'bot') { addFx(3, bot.x, bot.y + 1.2 * BS, bot.z, 1, 0, 0.29, 0.3, 1.0); botStart('startled'); }
            else if (tg !== 'tower') { tg.expr = 3; tg.mouthT = 1; tg.svy += 5; addFx(3, tg.x, CFG.plazaTop + SZ * tg.scale * 1.3, tg.z, 1, 0, 0.22, 0.3, 0.9);
              const ux = tg.x - b.x, uz = tg.z - b.z, ul = Math.hypot(ux, uz) || 1; tg.mind = { k: 'wander', to: [tg.x + ux / ul * 2, tg.z + uz / ul * 2], n: 3, until: clock + 4 }; }
          }
          return a.t > 14;
        }
        if (a.t - a.t1 > 0.5) { b.expr = 4; b.mouthT = 0.8; }   // a wink: that was it
        return a.t - a.t1 > 1.8; } },
    regroup: { start(a) { b.expr = 1; b.mouthT = 1; },   // it waits, smiling, while the others hop home
      update(a) {
        const o = liveTws(); if (!o.length) { b.expr = 1; return a.t > 0.3; }
        let near = o[0]; for (const t of o) if (Math.hypot(t.x - b.x, t.z - b.z) < Math.hypot(near.x - b.x, near.z - b.z)) near = t;
        b.yawT = Math.atan2(near.x - b.x, near.z - b.z); b.mouthT = 0.8 + 0.2 * Math.sin(a.t * 3);
        return a.t > 35; } },
  });

  // ---------------- Sprig: playing catch, and tidying up
  const pass = { on: false, n: 0, spot: null };
  const nearSpot = (t) => pass.spot && Math.hypot(t.x - pass.spot[0], t.z - pass.spot[1]) < 3.0;   // Sprig's to fetch
  BOT.startled = { start(a) { beep(1); bot.eye.sxT = 1.35; bot.eye.syT = 1.35; },
    update(a) { bot.hoverT = a.t < 0.35 ? 0.6 : 0.22; bot.spin = 0.3 * Math.sin(a.t * 22) * Math.max(0, 1 - a.t);
      if (a.t > 1.6) { bot.eye.sxT = 1; bot.eye.syT = 1; bot.spin = 0; return true; } return false; } };
  BOT.catchBall = { start(a) { a.hold = -9; },
    update(a) {
      if (!pass.on) return true;
      const t = toy('ball'), H = handsPos();
      happyEyes();
      if (t.state === 'held' && t.holder === 'bot') {   // back to its spot, then throw
        bot.look = [b.x, b.z];
        if (!botGo(pass.spot[0], pass.spot[1], 1.4)) { for (const m of bot.arms) { m.pT = 0.75; m.rT = 0.08; } a.hold = a.t; return false; }
        if (a.t - a.hold > 0.9) {   // and throw! arms up
          Object.assign(t, { state: 'free', holder: null, x: H[0], y: H[1], z: H[2], w: [rnd(-3, 3), 0, rnd(-3, 3)], thrownAt: clock });
          [t.vx, t.vy, t.vz] = ballistic(H, [b.x, headTop() + t.r + 0.05, b.z], 1.05); pass.n++; beep(Math.random());
          for (const m of bot.arms) { m.pT = 2.3; m.rT = 0.1; }
        } else for (const m of bot.arms) { m.pT = 0.75; m.rT = 0.08; }   // a little hug of the ball
        return false;
      }
      if (t.state !== 'free') { botGo(pass.spot[0], pass.spot[1], 1.4); bot.look = [b.x, b.z]; return false; }
      if (clock - (t.thrownAt || -9) > 0.5 && Math.hypot(t.x - H[0], t.y - H[1], t.z - H[2]) < 0.5) { t.state = 'held'; t.holder = 'bot'; t.vx = t.vy = t.vz = 0; a.hold = a.t; beep(1); bot.bow = 0; return false; }   // caught
      const low = t.y < CFG.plazaTop + 0.35, slow = Math.hypot(t.vx, t.vz) < 1.0;
      if (low && slow && nearSpot(t)) {   // it stopped nearby: go and get it
        bot.look = [t.x, t.z];
        const dx = bot.x - t.x, dz = bot.z - t.z, dl = Math.hypot(dx, dz) || 1, R = B_RAD + t.r + 0.12;
        const [gx, gz] = settle(t.x + dx / dl * R, t.z + dz / dl * R, botObs(), BOUND_B);
        botGo(gx, gz, 1.6);
        if (dl < R + 0.25) { bot.bow = 0.4; for (const m of bot.arms) { m.pT = 0.5; m.rT = 0.1; }
          if (a.t - (a.bend || (a.bend = a.t)) > 0.35) { t.state = 'held'; t.holder = 'bot'; t.vx = t.vy = t.vz = 0; a.hold = a.t; a.bend = 0; beep(1); bot.bow = 0; } }
        return false;
      }
      a.bend = 0; bot.bow = 0;
      botGo(pass.spot[0], pass.spot[1], 1.4); bot.look = [t.x, t.z];
      if (a.t - a.hold > 1.4) for (const m of bot.arms) { m.pT = 1.0; m.rT = 0.28; }   // ready to catch
      return false; } };
  const tidyable = (t) => clock - t.lastUsed > 20 && !t.flyTo && !t.intoBox && ((t.state === 'free' && Math.hypot(t.vx, t.vz) < 0.1 && t.y < CFG.plazaTop + 0.5) || (t.state === 'stacked' && t.level === tower.n - 1));
  const toysToTidy = () => toys.filter(tidyable);
  BOT.tidy = { start(a) { a.phase = 0; },
    end() {},
    update(a) {
      if (a.phase === 0) {
        const list = toysToTidy(); if (!list.length || playing()) return true;
        list.sort((p, q) => (p.state === 'stacked' ? -1 : 0) - (q.state === 'stacked' ? -1 : 0) || Math.hypot(p.x - bot.x, p.z - bot.z) - Math.hypot(q.x - bot.x, q.z - bot.z));
        a.toy = list[0]; a.phase = 1; a.t1 = a.t; return false;
      }
      const t = a.toy;
      if (a.phase === 1) {   // over to it
        if (!tidyable(t)) { a.phase = 0; return false; }
        const dx = bot.x - t.x, dz = bot.z - t.z, dl = Math.hypot(dx, dz) || 1, R = B_RAD + t.r + 0.15;
        bot.look = [t.x, t.z];
        const [gx, gz] = settle(t.x + dx / dl * R, t.z + dz / dl * R, botObs(), BOUND_B);
        if (botGo(gx, gz, 1.5) || dl < R + 0.1) { a.phase = 2; a.t1 = a.t; }
        return a.t - a.t1 > 20;
      }
      if (a.phase === 2) {   // bend, and pick it up
        bot.look = [t.x, t.z]; bot.bow = 0.35; for (const m of bot.arms) { m.pT = 1.1; m.rT = 0.15; }
        if (a.t - a.t1 > 0.5) {
          if (!tidyable(t) && t.state !== 'stacked') { a.phase = 0; bot.bow = 0; return false; }
          if (t.state === 'stacked') tower.n = Math.max(0, tower.n - 1);
          Object.assign(t, { state: 'held', holder: 'bot', pose: null, vx: 0, vy: 0, vz: 0, w: [0, 0, 0], R: I4() }); beep(1); a.phase = 3; a.t1 = a.t; bot.bow = 0;
        }
        return false;
      }
      if (a.phase === 3) {   // carry it to the box
        for (const m of bot.arms) { m.pT = 0.95; m.rT = 0.1; }
        const [fx, fz] = boxFront(B_RAD); bot.look = [TOYBOX.x, TOYBOX.z];
        if (Math.hypot(bot.x - TOYBOX.x, bot.z - TOYBOX.z) < 2.2) boxOpen();
        if (botGo(fx, fz, 1.3)) { a.phase = 4; a.t1 = a.t; }
        return a.t - a.t1 > 25;
      }
      boxOpen(); bot.look = [TOYBOX.x, TOYBOX.z];   // and in it goes
      if (a.t - a.t1 > 0.4 && t.state === 'held') { const H = handsPos();
        Object.assign(t, { state: 'free', holder: null, x: H[0], y: H[1], z: H[2], intoBox: true, w: [rnd(-3, 3), rnd(-3, 3), rnd(-3, 3)] });
        [t.vx, t.vy, t.vz] = ballistic(H, [TOYBOX.x, CFG.plazaTop + 0.3, TOYBOX.z], 0.5); for (const m of bot.arms) m.pT = 1.7; }
      if (t.state === 'box') { a.phase = 0; beep(0.5); }
      return a.t - a.t1 > 3; } };

  // ---------------- toy physics, each frame
  function toyStep(t, dt) {
    const D = TOYDEF[t.kind], top = CFG.plazaTop;
    if (t.state === 'spin') {   // a spinning top: slows, wobbles wider, wanders in loops, and falls
      t.spin *= Math.exp(-0.1 * dt); t.ang += t.spin * dt;
      const k = clamp(1 - (t.spin - 9) / 38, 0, 1); t.tilt = 0.04 + 0.55 * k * k; t.prec += dt * (1.5 + 7 * k);
      t.dir += dt * 0.8; const sp = 0.15 + 0.3 * k;
      t.vx += (Math.cos(t.dir) * sp - t.vx) * ease1(2, dt); t.vz += (Math.sin(t.dir) * sp - t.vz) * ease1(2, dt);
      t.x += t.vx * dt; t.z += t.vz * dt; t.y = top;
      const [nx, nz] = settle(t.x, t.z, toyObs(t), BOUND_T); if (nx !== t.x || nz !== t.z) { t.dir += Math.PI * 0.8; t.x = nx; t.z = nz; }
      if (t.spin < 9) {   // over it goes: from here on it is a falling body
        const R = M4.mul(M4.RY(t.prec), M4.mul(M4.RZ(t.tilt), M4.RY(t.ang)));
        t.R = R; t.x += R[4] * 0.135; t.y = top + R[5] * 0.135; t.z += R[6] * 0.135;
        const hx = Math.cos(t.prec), hz = -Math.sin(t.prec);   // the axis it tips about
        t.w = [hx * -3.5 + R[4] * t.spin * 0.3, R[5] * t.spin * 0.3, hz * -3.5 + R[6] * t.spin * 0.3]; t.vy = 0; t.state = 'free';
      }
      return;
    }
    t.vy -= 9.8 * dt; t.x += t.vx * dt; t.y += t.vy * dt; t.z += t.vz * dt;
    if (t.flyTo === 'b') {   // caught on its head
      const tgt = [b.x, headTop() + upright[t.kind], b.z];
      if (t.vy < 0 && Math.hypot(t.x - tgt[0], t.y - tgt[1], t.z - tgt[2]) < 0.32) { Object.assign(t, { state: 'held', holder: 'b', flyTo: null, fromBox: false, vx: 0, vy: 0, vz: 0, w: [0, 0, 0], R: I4() }); b.svy -= 2.5; return; }
      if (clock - t.flyAt > 1.6) t.flyTo = null;
    }
    if (t.intoBox && t.vy < 0 && t.y < top + 0.4 && Math.hypot(t.x - TOYBOX.x, t.z - TOYBOX.z) < TOYBOX.r) {   // into the box
      Object.assign(t, { state: 'box', intoBox: false, x: TOYBOX.x, z: TOYBOX.z, vx: 0, vy: 0, vz: 0, w: [0, 0, 0], R: I4() });
      addFx(1, TOYBOX.x, top + 0.5, TOYBOX.z, 3, 0.15, 0.06, 0.3, 0.5); return;
    }
    const floor = top + support(t);
    let ground = false;
    if (t.y <= floor) {
      t.y = floor;
      if (t.vy < -0.9) { t.vy = -t.vy * D.rest; if (t.kind !== 'ball') t.w = t.w.map((v) => v * 0.5 + rnd(-1.5, 1.5)); }
      else { t.vy = 0; ground = true; }
    }
    if (ground) {
      const k = Math.exp(-D.fr * dt); t.vx *= k; t.vz *= k;
      if (t.kind === 'ball') t.w = [t.vz / t.r, 0, -t.vx / t.r];   // rolling, not sliding
      else { t.w = t.w.map((v) => v * Math.exp(-dt * 7)); align(t, dt); }
      const lip = BOUND_T - 0.45;   // the plaza's edge has a slight lip: nothing comes to rest against the fence
      if (Math.abs(t.x) > lip) t.vx -= Math.sign(t.x) * 2.2 * dt; if (Math.abs(t.z) > lip) t.vz -= Math.sign(t.z) * 2.2 * dt;
      // Like food, a toy never comes to rest where the droplet cannot get near enough to pick it up
      // (tight against the tree's fence, in Sprig's corner): it rolls gently clear instead.
      const [rx, rz] = dropReach(t.x, t.z), rd = Math.hypot(rx - t.x, rz - t.z);
      if (rd > D_RAD + t.r) { t.vx += (rx - t.x) / rd * 1.6 * dt; t.vz += (rz - t.z) / rd * 1.6 * dt; }
      else if (Math.hypot(t.vx, t.vz) < 0.03) t.vx = t.vz = 0;
    }
    const wl = Math.hypot(...t.w); if (wl > 1e-4) { t.R = M4.mul(rotAxis(t.w, wl * dt), t.R); ortho(t.R); }
    if (t.fromBox && Math.hypot(t.x - TOYBOX.x, t.z - TOYBOX.z) > TOYBOX.r + t.r + 0.05) t.fromBox = false;
    const [nx, nz] = settle(t.x, t.z, toyObs(t), BOUND_T);   // the fence and the obstacles: it bounces off them
    if (nx !== t.x || nz !== t.z) {
      const ex = nx - t.x, ez = nz - t.z, el = Math.hypot(ex, ez) || 1, vn = (t.vx * ex + t.vz * ez) / el;
      if (vn < 0) { const e = 1 + Math.max(D.rest, 0.3) * 0.8; t.vx -= e * vn * ex / el; t.vz -= e * vn * ez / el; }
      t.x = nx; t.z = nz;
    }
  }
  // The droplet, its twin and Sprig shove toys they bump into (they are much heavier), and toys knock each other.
  function pushToys() {
    const movers = [];
    if (b.present && !b.carried) movers.push({ who: 'b', x: b.x, z: b.z, y0: b.y, y1: headTop(), r: D_RAD * b.scale, vx: b.air ? b.vx : 0, vz: b.air ? b.vz : 0, vy: b.air ? b.vy : 0 });
    for (const t of liveTws()) movers.push({ who: 'tw', x: t.x, z: t.z, y0: t.y, y1: t.y + twH(t), r: D_RAD * t.scale, vx: t.air ? t.vx : 0, vz: t.air ? t.vz : 0, vy: t.air ? t.vy : 0 });
    if (bot.on && !bot.carried) movers.push({ who: 'bot', x: bot.x, z: bot.z, y0: bot.y, y1: bot.y + 1.0 * BS, r: B_RAD, vx: bot.vx, vz: bot.vz, vy: 0 });
    const loose = toys.filter((t) => t.state === 'free' || t.state === 'spin');
    for (const t of loose) for (const m of movers) {
      if (t.flyTo === m.who || t.intoBox || (m.who === 'bot' && pass.on && t.id === 'ball') || (m.who === 'b' && clock < (t.passB || 0))) continue;
      if (t.y - t.r > m.y1 || t.y + t.r < m.y0) continue;
      const dx = t.x - m.x, dz = t.z - m.z, d = Math.hypot(dx, dz), R = m.r + t.r;
      if (d >= R) continue;
      const nx = d > 1e-4 ? dx / d : 1, nz = d > 1e-4 ? dz / d : 0;
      [t.x, t.z] = settle(m.x + nx * R, m.z + nz * R, toyObs(t), BOUND_T);
      const mvn = m.vx * nx + m.vz * nz, tvn = t.vx * nx + t.vz * nz, want = Math.min(Math.max(mvn * (t.kind === 'ball' ? 1.0 : 0.6), 0), 2.6) + 0.3;
      if (tvn < want) { t.vx += (want - tvn) * nx; t.vz += (want - tvn) * nz; if (t.kind === 'ball' && mvn > 0.5) t.vy = Math.max(t.vy, 0.8); }
      if (m.vy > 1 && t.y > m.y1 - 0.15) t.vy = Math.max(t.vy, m.vy * 0.8 + 1);   // bumped from below: up it goes
      t.lastHitBy = m.who; t.lastHitAt = clock;
    }
    for (let i = 0; i < loose.length; i++) for (let j = i + 1; j < loose.length; j++) {
      const p = loose[i], q = loose[j], flat = p.y < CFG.plazaTop + support(p) + 0.05 && q.y < CFG.plazaTop + support(q) + 0.05;   // two on the grass push sideways only
      const dx = q.x - p.x, dy = flat ? 0 : q.y - p.y, dz = q.z - p.z, d = Math.hypot(dx, dy, dz), R = p.r + q.r;
      if (d >= R || d < 1e-5) continue;
      const nx = dx / d, ny = dy / d, nz = dz / d, ov = (R - d) / 2;
      p.x -= nx * ov; p.y -= ny * ov * 0.5; p.z -= nz * ov; q.x += nx * ov; q.y += ny * ov * 0.5; q.z += nz * ov;
      [p.x, p.z] = settle(p.x, p.z, toyObs(p), BOUND_T); [q.x, q.z] = settle(q.x, q.z, toyObs(q), BOUND_T);
      const rv = (q.vx - p.vx) * nx + (q.vy - p.vy) * ny + (q.vz - p.vz) * nz;
      if (rv < 0) { const j2 = -(1.5) * rv / 2; p.vx -= j2 * nx; p.vy -= j2 * ny; p.vz -= j2 * nz; q.vx += j2 * nx; q.vy += j2 * ny; q.vz += j2 * nz; }
    }
    // The tower falls if anything bumps it hard enough (or the droplet boops it).
    if (tower.n > 0) {
      for (const m of movers) { const d = Math.hypot(m.x - tower.x, m.z - tower.z);
        if (d < m.r + 0.17 && (m.who !== 'b' || b.air || tower.boop)) { topple(tower.x - m.x, tower.z - m.z, m.who === 'bot' ? 0.6 : 1.0); if (m.who === 'b') { b.expr = 1; b.mouthT = 1; } break; } }
      for (const t of loose) if (tower.n > 0 && Math.hypot(t.x - tower.x, t.z - tower.z) < t.r + 0.17 && t.y < CFG.plazaTop + 0.24 * tower.n && Math.hypot(t.vx, t.vz) > 1.2) topple(t.vx, t.vz, 0.8);
    }
  }
  function worldPhysics(dt) {
    if (!b.present) return;
    for (const t of toys) if (t.state === 'free' || t.state === 'spin') toyStep(t, dt);
    pushToys();
    twinPhysics(dt);
    // The toy box's lid: a sprung hinge, with a little bounce when it shuts.
    const want = clock < (TOYBOX.openUntil || 0) ? 1.9 : 0;
    TOYBOX.lidV = (TOYBOX.lidV || 0) + (60 * (want - (TOYBOX.lid || 0)) - 7 * TOYBOX.lidV) * dt; TOYBOX.lid = (TOYBOX.lid || 0) + TOYBOX.lidV * dt;
    if (TOYBOX.lid < 0) { TOYBOX.lid = 0; TOYBOX.lidV = -TOYBOX.lidV * 0.3; }
    // The snowman melts in the sun (not at night), and is gone when it has.
    if (snowman && !(b.act && b.act.name === 'buildSnowman')) {
      const per = period(); snowman.melt += dt * (per === 'day' ? 1 / 1500 : per === 'morning' || per === 'evening' ? 1 / 3000 : 0);
      // Left unfinished, it always resolves: unless it is finished, it slumps away within about five minutes, day or night.
      if (snowman.stage < 4) snowman.melt += dt / 300;
      if (snowman.melt >= 1) { addFx(6, snowman.x, CFG.plazaTop + 0.3, snowman.z, 4, 0.3, 0.25, 0.3, 1.0); snowman = null; }
      else snowman.foot = snowman.balls.length ? snowman.balls[0].r * (1 - 0.3 * snowman.melt) : 0.1;
    }
    b.scale += (b.scaleT - b.scale) * ease1(10, dt);
    if (TOYBOX.aimed !== true && cam.pos) { TOYBOX.yaw = Math.atan2(cam.pos[0] - TOYBOX.x, cam.pos[2] - TOYBOX.z); TOYBOX.aimed = true; }
  }
  // Everything here that is drawn as a part: the box and lid, loose and held toys, the snowman.
  function worldParts(out) {
    if (!b.present) return;
    const top = CFG.plazaTop, base = M4.mul(M4.T(TOYBOX.x, top, TOYBOX.z), M4.RY(TOYBOX.yaw));
    out.push(['toyBox', base], ['boxLid', M4.mul(base, M4.mul(M4.T(0, 0.44, -0.34), M4.RX(-(TOYBOX.lid || 0))))]);
    for (const t of toys) {
      if (t.state === 'box') continue;
      let M;
      if (t.state === 'held') {
        const p = heldPos(t);
        if (t.holder === 'bot') M = M4.mul(M4.T(...p), M4.RY(bot.yaw + bot.spin));
        else if (t.pose === 'mouth') M = M4.mul(M4.T(...p), M4.mul(mouthFrame(), M4.mul(M4.RY(-0.75), M4.mul(M4.RZ(Math.PI / 2 - 0.35 + 0.12 * Math.sin(clock * 1.3)), M4.T(0, -0.165, 0)))));   // held sideways, ring centred on its lips, the stick angled out and away from its cheek
        else M = M4.mul(M4.T(...p), M4.mul(M4.RY(b.yaw + b.spin), M4.mul(M4.RZ(b.lzS * 0.8), M4.RX(b.lxS * 0.8))));
      } else if (t.state === 'stacked') {
        const k = clamp((clock - t.st0) / 0.25, 0, 1), y = t.fromY + (t.y - t.fromY) * (1 - (1 - k) * (1 - k)), wob = 0.07 * Math.sin((clock - t.st0) * 13) * Math.exp(-(clock - t.st0) * 3);
        M = M4.mul(M4.T(t.x, y, t.z), M4.mul(M4.RY(t.yaw), M4.RZ(wob)));
      } else if (t.state === 'spin') {
        M = M4.mul(M4.T(t.x, top, t.z), M4.mul(M4.RY(t.prec), M4.mul(M4.RZ(t.tilt), M4.mul(M4.RY(t.ang), M4.T(0, 0.135, 0)))));
      } else M = M4.mul(M4.T(t.x, t.y, t.z), t.R);
      out.push([t.mesh, M]);
    }
    const S = snowman;
    if (S) {
      const mk = 1 - 0.3 * S.melt, ys = snowStack(), wob = S.wob ? 0.06 * Math.sin((clock - S.wob) * 14) * Math.exp(-(clock - S.wob) * 4) : 0;
      S.balls.forEach((bb, i) => { const r = bb.r * mk; out.push(['snowBall', M4.mul(M4.T(S.x, ys[i], S.z), M4.mul(M4.RZ(i ? wob : 0), M4.mul(bb.R, M4.S(r, r * (1 - 0.15 * S.melt), r))))]); });
      if (S.rolling) { const rb = S.rolling; out.push(['snowBall', M4.mul(M4.T(rb.x, top + rb.r * 0.95, rb.z), M4.mul(rb.R, M4.S(rb.r, rb.r, rb.r)))]); }
      if (S.flying) { const f = S.flying, u = clamp((clock - f.t0) / f.T, 0, 1), x = f.from[0] + (f.to[0] - f.from[0]) * u, z = f.from[2] + (f.to[2] - f.from[2]) * u;
        const y = f.from[1] + (f.to[1] - f.from[1]) * u + Math.sin(u * Math.PI) * 1.0; out.push(['snowBall', M4.mul(M4.T(x, y, z), M4.mul(M4.RX(u * 4), M4.S(f.r, f.r, f.r)))]); }
      if (S.balls.length === 3 && S.faceK > 0) {
        const k = S.faceK, rH = S.balls[2].r * mk, rM = S.balls[1].r * mk;
        out.push(['snowFace', M4.mul(M4.T(S.x, ys[2], S.z), M4.mul(M4.RY(S.yaw), M4.mul(M4.RZ(wob), M4.S(rH * k, rH * k, rH * k))))]);
        for (const sd of [1, -1]) out.push(['twig', M4.mul(M4.T(S.x, ys[1], S.z), M4.mul(M4.RY(S.yaw + (sd < 0 ? Math.PI : 0)), M4.mul(M4.T(rM * 0.85, 0.06, 0), M4.S(0.55 * k, 0.55 * k, 0.55 * k))))]);
      }
    }
  }

  // ---------------- battles: a friendly sparring match, five moves each, one turn at a time
  // Battle overlay: a big banner (VS, K.O.!) and floating damage numbers, over the canvas.
  const bfx = document.createElement('div');
  bfx.dataset.testid = 'battle-overlay';
  bfx.innerHTML = `<style>
    [data-testid=battle-overlay] { position: fixed; inset: 0; pointer-events: none; font-family: -apple-system, system-ui, sans-serif; }
    .bo-banner { position: absolute; left: 50%; top: 40%; transform: translate(-50%, -50%) scale(.6) skewX(-8deg); opacity: 0;
      font-size: 84px; font-weight: 900; font-style: italic; letter-spacing: .02em; color: #fff; white-space: nowrap;
      -webkit-text-stroke: 3px #18304a; text-shadow: 0 6px 0 #18304a, 0 0 30px rgba(255, 210, 90, .8); transition: transform .35s cubic-bezier(.2,1.6,.4,1), opacity .25s; }
    .bo-banner.on { opacity: 1; transform: translate(-50%, -50%) scale(1) skewX(-8deg); }
    .bo-banner small { display: block; font-size: 30px; text-align: center; -webkit-text-stroke: 1.5px #18304a; }
    .bo-pop { position: absolute; transform: translate(-50%, -50%); font-size: 40px; font-weight: 900; color: #fff; -webkit-text-stroke: 2px #b3122a;
      text-shadow: 0 3px 0 #b3122a; animation: bo-up 1.1s ease-out forwards; }
    .bo-pop.crit { font-size: 54px; color: #ffe066; -webkit-text-stroke: 2.5px #a0421a; text-shadow: 0 4px 0 #a0421a; }
    .bo-pop.miss { color: #e6eef5; -webkit-text-stroke: 2px #4a5a6a; text-shadow: 0 3px 0 #4a5a6a; font-size: 32px; }
    @keyframes bo-up { 0% { opacity: 0; margin-top: 10px; transform: translate(-50%, -50%) scale(.5); } 15% { opacity: 1; transform: translate(-50%, -50%) scale(1.25); }
      30% { transform: translate(-50%, -50%) scale(1); } 100% { opacity: 0; margin-top: -70px; } }
  </style><div class="bo-banner" data-testid="battle-overlay-banner"></div>`;
  if (!SAVER) document.body.appendChild(bfx);
  const boBanner = bfx.querySelector('.bo-banner');
  let bannerOff = 0;
  function banner(html, secs) { boBanner.innerHTML = html; boBanner.classList.add('on'); bannerOff = clock + secs; }
  function popAt(who, text, cls) {
    if (!cam.vp || SAVER) return;
    const [x, y, z] = who === 'd' ? [b.x, b.y + 1.15 * SZ, b.z] : [bot.x, bot.y + 1.3 * BS, bot.z];
    const [nx, ny] = project(x, y, z);
    const el = document.createElement('div'); el.className = 'bo-pop ' + (cls || ''); el.textContent = text;
    el.dataset.testid = 'battle-overlay-damage';
    el.style.left = ((nx + 1) / 2 * innerWidth + rnd(-20, 20)) + 'px'; el.style.top = ((1 - ny) / 2 * innerHeight) + 'px';
    bfx.appendChild(el); setTimeout(() => el.remove(), 1150);
  }
  function screenFx(mode, dur, amt, col = [1, 1, 1]) { Object.assign(SFX, { mode, t0: clock, dur, amt, col }); }
  const sfxBusy = () => clock - SFX.t0 < SFX.dur && SFX.mode !== 1;
  const flick = { d: 0, b: 0 };   // until when each one flickers after a hit
  function sfxTick(dt) {
    SFX.shake *= Math.exp(-dt * 7); SFX.punch *= Math.exp(-dt * 4);
    SFX.bars += ((battle.on ? 1 : 0) - SFX.bars) * ease1(3, dt);
    if (bannerOff && clock > bannerOff) { bannerOff = 0; boBanner.classList.remove('on'); }
  }
  const flickering = (w) => clock < flick[w] && Math.floor(clock * 24) % 2 === 0;
  const battle = { on: false, phase: '', t: 0, turn: 'd', hp: { d: 30, b: 30 }, max: 30, text: '', last: { d: -1, b: -1 }, mv: null, st: null,
    skip: { d: false, b: false }, shield: false, proj: null, winner: null, dPos: null, bPos: null, endAt: 0 };
  const dirDB = () => { const dx = bot.x - b.x, dz = bot.z - b.z, d = Math.hypot(dx, dz) || 1; return [dx / d, dz / d, d]; };
  const headOf = (who) => who === 'd' ? [b.x, b.y + 0.6 * SZ, b.z] : [bot.x, bot.y + 0.75 * BS, bot.z];
  function shoot(kind, from, to, T, o = {}) { addFx2(Object.assign({ kind, x: from[0], y: from[1], z: from[2], vx: (to[0] - from[0]) / T, vy: (to[1] - from[1]) / T, vz: (to[2] - from[2]) / T, dur: T }, o)); }
  const D_MOVES = [
    { name: 'Splash Tackle', acc: 0.95, dmg: [5, 8], dur: 1.8, hitAt: 0.62,
      sfx: [[0.3, 5, 0.6, 1, [1, 1, 1]]], 
      run(t, s) { const [ux, uz] = dirDB(); if (!s.go && !b.air) { s.go = true; b.expr = 3; hop(bot.x - ux * (TOUCH + 0.05), bot.z - uz * (TOUCH + 0.05), true); }
        if (t > 0.95 && !s.back && !b.air) { s.back = true; b.expr = 1; hop(...battle.dPos, true); } } },
    { name: 'Bubble Barrage', acc: 0.9, dmg: [4, 7], dur: 1.6, hitAt: 0.9,
      sfx: [[0.85, 1, 0.4, 0.4, [0.6, 0.85, 1]]], 
      run(t, s) { b.expr = 3; b.mouthT = 1; b.leanX = -0.12; s.n = s.n || 0;
        if (t > 0.15 + s.n * 0.1 && s.n < 6) { s.n++; const [ux, uz] = dirDB(); const f = [b.x + ux * 0.5, b.y + 0.45 * SZ, b.z + uz * 0.5], to = headOf('b');
          shoot(9, f, [to[0] + rnd(-0.2, 0.2), to[1] + rnd(-0.2, 0.2), to[2]], 0.55, { size: 0.11 }); } } },
    { name: 'Frost Breath', acc: 0.85, dmg: [3, 6], dur: 1.7, hitAt: 1.0,
      sfx: [[0.15, 3, 1.6, 1, [1, 1, 1]]], 
      effect() { if (Math.random() < 0.35) { battle.skip.b = true; battle.text += ' Sprig is frozen stiff!'; } },
      run(t) { b.expr = 3; b.mouthT = 1;
        if (t > 0.2 && t < 1.0 && Math.random() < 0.5) { const [ux, uz] = dirDB(); const f = [b.x + ux * 0.5, b.y + 0.45 * SZ, b.z + uz * 0.5], to = headOf('b');
          shoot(Math.random() < 0.6 ? 6 : 1, f, [to[0] + rnd(-0.3, 0.3), to[1] + rnd(-0.3, 0.3), to[2]], 0.6, { v: 1, size: 0.14 }); } } },
    { name: 'Cute Charm', acc: 0.7, dmg: null, dur: 1.9, hitAt: 1.05,
      sfx: [[0.2, 6, 1.7, 0.9, [1, 1, 1]]], 
      effect() { battle.skip.b = true; battle.text += ' Sprig is charmed and blushing!'; addFx(0, bot.x, bot.y + 0.9 * BS, bot.z, 4, 0.3, 0.14, 0.8, 1.4); },
      miss: ' Sprig is immune to cuteness. Mostly.',
      run(t, s) { b.expr = t < 0.9 ? 4 : 1; b.mouthT = 0.8; b.yawT = faceCamera();
        s.n = s.n || 0; if (t > 0.3 + s.n * 0.12 && s.n < 4) { s.n++; shoot(0, headOf('d'), headOf('b'), 0.7, { size: 0.13 }); } } },
    { name: 'Tidal Wave', acc: 0.75, dmg: [7, 11], dur: 2.1, hitAt: 1.3,
      big: true, sfx: [[0.9, 2, 1.1, 1, [1, 1, 1]]], 
      run(t, s) { if (!s.go && !b.air) { s.go = true; b.expr = 5; hop(b.x, b.z, true); }
        if (t > 0.95 && !s.ring) { s.ring = true; b.expr = 3;
          addFx2({ kind: 7, x: b.x, y: CFG.plazaTop + 0.1, z: b.z, size: 2.6, dur: 0.7 });
          const [ux, uz] = dirDB(); for (let k = 0; k < 8; k++) shoot(6, [b.x + rnd(-0.4, 0.4), CFG.plazaTop + 0.2, b.z + rnd(-0.4, 0.4)], [bot.x + rnd(-0.4, 0.4), CFG.plazaTop + 0.4, bot.z + rnd(-0.4, 0.4)], 0.4, { v: 2, size: 0.22 }); } } },
  ];
  const B_MOVES = [
    { name: 'Zap Spark', acc: 0.9, dmg: [5, 8], dur: 1.5, hitAt: 0.62,
      sfx: [[0.4, 4, 0.75, 1, [1, 1, 1]]], 
      run(t) { for (const m of bot.arms) m.pT = t < 0.9 ? 2.8 : 0.1; bot.eye.syT = 1.25;
        if (t > 0.45 && t < 0.85 && Math.random() < 0.6) { const f = [bot.x, bot.y + 0.9 * BS, bot.z], to = headOf('d');
          for (let k = 0; k < 4; k++) { const u = (k + Math.random()) / 4; addFx2({ kind: 8, x: f[0] + (to[0] - f[0]) * u, y: f[1] + (to[1] - f[1]) * u, z: f[2] + (to[2] - f[2]) * u, size: 0.32, dur: 0.12, v: Math.random() }); } } } },
    { name: 'Snowball Toss', acc: 0.85, dmg: [4, 7], dur: 1.6, hitAt: 1.0,
      sfx: [[1.0, 1, 0.35, 0.55, [1, 1, 1]]], 
      run(t, s) { bot.arms[1].pT = t < 0.38 ? -0.7 : 2.4;
        if (t > 0.42 && !s.thrown) { s.thrown = true; const f = [bot.x, bot.y + 0.52 * BS, bot.z], to = headOf('d'), T = 0.58, g = 9;
          addFx2({ kind: 10, x: f[0], y: f[1], z: f[2], vx: (to[0] - f[0]) / T, vz: (to[2] - f[2]) / T, vy: (to[1] - f[1] + 0.5 * g * T * T) / T, g, size: 0.13, dur: T }); }
        if (t > 1.0 && !s.puff) { s.puff = true; const to = headOf('d'); addFx2({ kind: 6, x: to[0], y: to[1], z: to[2], v: 1, size: 0.4, dur: 0.6, rise: 0.2 }); } } },
    { name: 'Jingle Shield', acc: 1, dmg: null, dur: 1.7, hitAt: 0.5, self: true,
      sfx: [[0.4, 1, 0.8, 0.45, [1, 0.88, 0.45]]], 
      effect() { battle.shield = true; battle.hp.b = Math.min(battle.max, battle.hp.b + 3); battle.text += ' A shield of bells! Sprig recovers a little.'; },
      run(t, s) { happyEyes(); for (const m of bot.arms) m.pT = 2.4; s.n = s.n || 0;
        if (t > 0.1 + s.n * 0.2 && s.n < 4) { s.n++; beep(Math.random()); }
        if (t > 0.4 && !s.ring) { s.ring = true; addFx2({ kind: 11, x: bot.x, y: bot.y + 0.41 * BS, z: bot.z, size: 0.59 * BS, dur: 1.3 }); } } },
    { name: 'Spin Sweep', acc: 0.85, dmg: [6, 9], dur: 1.7, hitAt: 0.62,
      sfx: [[0.05, 5, 0.9, 1, [0.85, 1, 0.9]]], 
      run(t, s, dt) { bot.spin += dt * 16; bot.close = true; const [ux, uz] = dirDB();
        if (t < 0.62) botGo(b.x + ux * (TOUCH + 0.02), b.z + uz * (TOUCH + 0.02), 6); else botGo(...battle.bPos, 4);
        if (t > 1.4) { bot.spin = 0; bot.close = false; } } },
    { name: 'Candy Cannon', acc: 0.8, dmg: [7, 10], dur: 1.6, hitAt: 0.85,
      big: true, sfx: [[0.3, 5, 0.55, 0.8, [1, 0.85, 0.85]], [0.86, 1, 0.45, 0.6, [1, 0.3, 0.35]]], 
      run(t, s) { for (const m of bot.arms) m.pT = t < 1.1 ? 1.5 : 0.1;
        if (t > 0.3 && t < 0.85) { const f = [bot.x, bot.y + 0.4, bot.z], to = headOf('d'), u = (t - 0.3) / 0.55;
          battle.proj = { x: f[0] + (to[0] - f[0]) * u, y: f[1] + (to[1] - f[1]) * u + Math.sin(u * Math.PI) * 0.3, z: f[2] + (to[2] - f[2]) * u }; }
        else battle.proj = null;
        if (t > 0.85 && !s.boom) { s.boom = true; const to = headOf('d'); addFx(1, to[0], to[1], to[2], 8, 0.4, 0.12, 0.3, 0.7); addFx2({ kind: 7, x: to[0], y: to[1], z: to[2], size: 0.8, dur: 0.4, v: 1 }); } } },
  ];
  const NAMES = { d: 'Droplet', b: 'Sprig' };
  function startBattle() {
    if (battle.on || !bot.on) return;
    if (dropCount() > 1) {   // split: they all come back together first, then the battle starts
      battle.pending = clock + 40; if (!split.gather) gatherUp(); log('battle: gathering first'); return; }
    battle.pending = 0;
    const rr = norm([cam.right[0], 0, cam.right[2]]), C = [0.9, 0.3];
    battle.dPos = [C[0] - rr[0] * 1.7, C[1] - rr[2] * 1.7]; battle.bPos = [C[0] + rr[0] * 1.7, C[1] + rr[2] * 1.7];
    Object.assign(battle, { on: true, phase: 'setup', t: 0, turn: Math.random() < 0.5 ? 'd' : 'b', hp: { d: 30, b: 30 }, text: 'A friendly battle!', last: { d: -1, b: -1 },
      skip: { d: false, b: false }, shield: false, proj: null, winner: null });
    startAct('battle'); botStart('battle'); beep(1);
    screenFx(7, 1.4, 1); SFX.punch = 1;
    setTimeout(() => banner('Droplet <span style="color:#ffd34d">VS</span> Sprig<small>A friendly battle!</small>', 2.2), 600);
  }
  window.petBattle = () => { if (b.present && !asleep()) startBattle(); };
  function react(who, dmg, crit, big) {
    flick[who] = clock + 0.5; SFX.shake = big || crit ? 1.6 : 1; if (big || crit) SFX.punch = 1;
    if (!sfxBusy()) screenFx(1, 0.22, 0.4, [1, 1, 1]);
    popAt(who, '-' + dmg, crit ? 'crit' : '');
    addFx2({ kind: 7, ...Object.fromEntries(['x', 'y', 'z'].map((k, i) => [k, headOf(who)[i]])), size: big ? 1.6 : 1.1, dur: 0.35, v: who === 'b' ? 1 : 0 });
    { const [hx, hy, hz] = headOf(who); for (let k = 0; k < 10; k++) { const a = rnd(0, 6.28), sp = rnd(1.5, 3.5);
      addFx2({ kind: 1, x: hx, y: hy, z: hz, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.8 + 1, vz: rnd(-1, 1), g: 4, size: 0.12, dur: 0.5 }); } }
    if (who === 'd') { b.expr = 3; b.svy -= 4; const [ux, uz] = dirDB(); if (!b.air) hop(b.x - ux * 0.3, b.z - uz * 0.3);
      addFx2({ kind: 6, x: b.x, y: b.y + 0.6 * SZ, z: b.z, v: 2, size: 0.35, dur: 0.5, rise: 0.3 }); }
    else { bot.recoil = 1; bot.eye.syT = 1.3; addFx(1, bot.x, bot.y + 0.7, bot.z, 5, 0.3, 0.1, 0.4, 0.6); }
  }
  function battleTick(dt) {
    if (!battle.on && battle.pending) {
      if (clock > battle.pending) battle.pending = 0;   // gave up waiting
      else if (dropCount() === 1 && !b.air && !b.carried && !(b.act && b.act.name === 'regroup')) startBattle();
    }
    if (!battle.on) return;
    if (!b.present) { battle.on = false; return; }
    battle.t += dt; const B = battle;
    if (B.phase === 'setup') {
      if (b.act.name !== 'battle') startAct('battle');
      const okD = toward(b.act, ...B.dPos, 0.3), okB = botGo(...B.bPos, 2.2);
      bot.look = B.dPos;
      if ((okD && okB) || B.t > 9) { B.phase = 'intro'; B.t = 0; }
      return;
    }
    // Facing each other.
    if (!b.air) b.yawT = Math.atan2(bot.x - b.x, bot.z - b.z);
    bot.look = [b.x, b.z];
    if (B.phase === 'intro') { b.expr = 5; bot.bow = B.t < 0.8 ? 0.45 : 0; bot.eye.syT = 1.2;
      if (B.t > 1.8) { B.phase = 'choose'; B.t = 0; } return; }
    if (B.phase === 'choose') {
      const who = B.turn;
      if (B.skip[who]) { B.skip[who] = false; B.text = who === 'b' ? 'Sprig can’t move!' : 'Droplet can’t move!'; B.phase = 'pause'; B.t = -0.4; return; }
      const list = who === 'd' ? D_MOVES : B_MOVES;
      let k; do { k = Math.floor(Math.random() * list.length); } while (k === B.last[who] || (list[k].self && B.shield));
      B.last[who] = k; B.mv = list[k]; B.st = {}; B.hit = false; B.who = who;
      B.text = `${NAMES[who]} used ${B.mv.name}!`; B.phase = 'charge'; B.t = 0;
      addFx2({ kind: 7, ...Object.fromEntries(['x', 'y', 'z'].map((k, i) => [k, headOf(who)[i]])), size: 1.4, dur: 0.5, v: who === 'b' ? 1 : 0 });
      return;
    }
    if (B.phase === 'charge') {   // power gathers around the attacker before the move
      const [hx, hy, hz] = headOf(B.who);
      for (let k = 0; k < 2; k++) { const a = rnd(0, 6.28), r = rnd(0.7, 1.1), ox = Math.cos(a) * r, oy = rnd(-0.6, 0.6), oz = Math.sin(a) * r;
        addFx2({ kind: 1, x: hx + ox, y: hy + oy, z: hz + oz, vx: -ox / 0.4, vy: -oy / 0.4, vz: -oz / 0.4, size: 0.1, dur: 0.4 }); }
      if (B.who === 'b') bot.eye.syT = 1.3; else b.expr = 5;
      if (B.t > 0.5) { B.phase = 'move'; B.t = 0; }
      return;
    }
    if (B.phase === 'move') {
      B.mv.run(B.t, B.st, dt);
      (B.mv.sfx || []).forEach(([at, mode, dur, amt, col], k) => { if (B.t > at && !B.st['sfx' + k]) { B.st['sfx' + k] = true; screenFx(mode, dur, amt, col); if (mode === 2 || mode === 5) SFX.shake = Math.max(SFX.shake, 0.6); } });
      if (!B.hit && B.t > B.mv.hitAt) {
        B.hit = true; const tgt = B.who === 'd' ? 'b' : 'd';
        if (Math.random() > B.mv.acc) { B.text += B.mv.miss || ' It missed!'; popAt(tgt, B.mv.dmg ? 'Miss!' : 'No effect', 'miss'); }
        else {
          if (B.mv.effect) B.mv.effect();
          if (B.mv.dmg) {
            let dmg = Math.floor(rnd(B.mv.dmg[0], B.mv.dmg[1] + 0.99));
            const crit = Math.random() < 0.12, eff = !crit && Math.random() < 0.18;
            if (crit) { dmg = Math.ceil(dmg * 1.5); B.text += ' A critical hit!'; }
            if (eff) { dmg = Math.ceil(dmg * 1.3); B.text += ' It’s super effective!'; }
            if (tgt === 'b' && B.shield) { dmg = Math.ceil(dmg / 2); B.shield = false; B.text += ' The bells soften the blow.'; }
            B.hp[tgt] = Math.max(0, B.hp[tgt] - dmg); B.text += ` ${dmg} damage!`; react(tgt, dmg, crit || eff, B.mv.big);
          }
        }
      }
      if (B.t > B.mv.dur) { B.proj = null; bot.spin = 0; bot.close = false; restPose(); b.leanX = 0; b.expr = 5; B.phase = 'pause'; B.t = 0; }
      return;
    }
    if (B.phase === 'pause') {
      if (B.t < 0.9) return;
      if (B.hp.d <= 0 || B.hp.b <= 0) { B.winner = B.hp.d > 0 ? 'd' : 'b'; B.phase = 'end'; B.t = 0;
        B.text = B.winner === 'd' ? 'Sprig is out of steam! Droplet wins!' : 'Droplet is all dizzy! Sprig wins!';
        screenFx(1, 0.6, 0.85, [1, 1, 1]); SFX.shake = 2; SFX.punch = 1.4;
        banner(`K.O.!<small>${B.winner === 'd' ? 'Droplet' : 'Sprig'} wins!</small>`, 2.6); return; }
      B.turn = B.turn === 'd' ? 'b' : 'd'; B.phase = 'choose'; B.t = 0; return;
    }
    if (B.phase === 'end') {
      if (B.winner === 'd') { b.expr = 1; b.mouthT = 1; b.wingsT = B.t < 3 ? 1 : 0; if (!b.air && B.t < 2.4 && Math.random() < 0.05) hop(b.x, b.z);
        bot.hoverT = 0.04; bot.eye.syT = 0.12; bot.bow = 0.5; if (Math.random() < 0.05) addFx(6, bot.x, bot.y + 0.62 * BS, bot.z, 1, 0.1, 0.2, 0.6, 1.2); }
      else { b.expr = 2; b.syT = 0.72; if (Math.random() < 0.25) { const an = clock * 5; addFx(1, b.x + Math.cos(an) * 0.4, b.y + 1.1 * SZ, b.z + Math.sin(an) * 0.4, 1, 0, 0.09, 0, 0.4); }
        bot.spin = B.t * 6; happyEyes(); if (Math.random() < 0.06) beep(1); }
      if (B.t > 3.2) { B.on = false; B.phase = ''; B.text = 'Good game! They make up.'; B.endAt = clock + 5;
        b.syT = 1; b.wingsT = 0; bot.spin = 0; restPose(); bot.lastBattle = clock; pet.happy = clamp(pet.happy + 0.12, 0, 1); savePet();
        chooseAct(); botStart('pet'); }
    }
  }
  // A lightning strike: the droplet hides behind the helper, who turns to face it.
  onStrike = () => {
    if (!b.present || b.air || battle.on || !b.act || ['eat', 'petted', 'goto', 'nap', 'wakeUp', 'hide', 'chase', 'carried', 'lookUp'].includes(b.act.name) || b.carried) return;
    if (bot.on && Math.random() < 0.6) { startAct('hide'); bot.eye.syT = 1.3; }
    else setTimeout(() => startAct('surprised'), 120);
  };
  window.droplet = { do: (n) => LIB[n] && startAct(n), list: Object.keys(LIB), pet, bot, battle, b, botDo: (n) => BOT[n] && botStart(n), poop: () => startAct('poop'), toys, tw, TWS, split, drone, tower, pass, world: () => ({ snowman, TOYBOX }), rescue: startRescue, manifest, style: STYLE, at: (x, y, z) => project(x, y, z) };   // for trying animations (at: a point on screen, -1..1)

  // ---------------- frame
  const su = new Float32Array(164);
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
    botPhysics(dt);
    collide();
    worldPhysics(dt);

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
    const model = M4.mul(M4.T(b.x, b.y + b.hover, b.z), M4.mul(R, M4.S(SZ * sx * b.scale, SZ * syR * b.scale, SZ * sx * b.scale)));
    const nrm = M4.mul(R, M4.S(1 / sx, 1 / syR, 1 / sx));
    su.set(cam.vp, 0); su.set(model, 16); su.set(nrm, 32);
    su.set([...cam.pos, clock], 48);
    su.set([...tod.sun, b.present ? CFG.plaza : -1e4], 52);   // no plaza (and no foam around it) on screens without the droplet
    su.set([...cam.right, cam.tan], 56);
    su.set([...cam.up, cam.asp], 60);
    su.set([...cam.fwd, CFG.plazaTop], 64);
    su.set([b.x, b.y + b.hover, b.z, Math.max(0, b.y + b.hover - groundAt(b.x, b.z, clock))], 68);
    su.set([Math.min(b.blink, 1 - 0.45 * b.form.sleepy), b.exprCur, MODEL.face.eyeV * MODEL.height, MODEL.face.mouthV * MODEL.height], 72);
    su.set([MODEL.face.eyeU, MODEL.tipCurl, MODEL.height, MODEL.radius], 76);
    { const [bc, bd] = bodyColours(); su.set([...bc, b.exprPrev], 80); su.set([...bd, b.exprK], 84); }
    su.set([ripples[0].x, ripples[0].z, clock - ripples[0].t0, ripples[0].a], 88);
    su.set([ripples[1].x, ripples[1].z, clock - ripples[1].t0, ripples[1].a], 92);
    su.set([b.gazeU, b.gazeV, b.mouth, b.freeze], 96);
    { const T = tod.cur;
      su.set([...T.zen, T.cloud], 100); su.set([...T.hor, T.fog], 104); su.set([...T.sunCol, T.light], 108);
      su.set([...T.deep, T.scary], 112); su.set([...T.scatter, tod.flash], 116); su.set([tod.boltAz, tod.boltSeed, tod.bolt, T.dream], 120);
      su.set([...sky.sun, sky.sunUp], 124); su.set([...sky.moon, sky.phase], 128); su.set([sky.moonUp, sky.sunGlow, sky.moonGlow, lanternOf(b.form)], 132); }
    su.set([bot.x, bot.y, bot.z, !bot.on ? 0 : bot.armor > 0.5 && !bot.dead ? 10 + wrapA(bot.yaw + bot.spin + bot.headYaw) : 2], 136);
    su.set(twinU(0), 140); su.set(twinU(1), 148); su.set(twinU(2), 152); su.set([b.form.prickly, b.form.cube, b.form.star, b.form.ghost], 156);
    su.set([drone.x, drone.y, drone.z, drone.on && b.present ? 1 : 0], 144);
    device.queue.writeBuffer(sceneU, 0, su);

    const enc = device.createCommandEncoder();
    const sp = enc.beginRenderPass({
      colorAttachments: [{ view: msaaTex.createView(), resolveTarget: sceneTex.createView(), loadOp: 'clear', storeOp: 'discard', clearValue: [0.8, 0.9, 1, 1] }],
      depthStencilAttachment: { view: depthTex.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard' } });
    sp.setBindGroup(0, sceneBg);
    sp.setPipeline(skyPipe); sp.draw(3);
    if (b.present) { sp.setPipeline(plazaPipe); sp.setVertexBuffer(0, plazaV); sp.setIndexBuffer(plazaI, 'uint32'); sp.drawIndexed(plaza.i.length);
      sp.setPipeline(grassPipe); sp.setVertexBuffer(0, tuftV); sp.draw(9, tuftN); }
    if (b.present && !flickering('d')) { sp.setPipeline(blobPipe); sp.setVertexBuffer(0, blobV); sp.setIndexBuffer(blobI, 'uint32'); sp.drawIndexed(blobM.i.length); }
    if (b.present) for (const t of TWS) if (t.on) {   // each split-off drop: the same droplet, drawn again with its own place, size and face
      const tsy = 1 + (t.sy - 1) * (1 - 0.45 * b.freeze), tsx = 1 / Math.sqrt(Math.max(tsy, 0.3)), R2 = M4.mul(M4.RY(t.yaw), M4.RZ(t.leanZ));
      su2.set(su);
      su2.set(copyModel(t), 16); su2.set(M4.mul(R2, M4.S(1 / tsx, 1 / tsy, 1 / tsx)), 32);
      su2.set([t.x, t.y + (t.hover || 0), t.z, Math.max(0, t.y + (t.hover || 0) - CFG.plazaTop)], 68);
      su2[72] = t.blink; su2[73] = t.expr; su2[83] = t.expr; su2[87] = 1; su2[98] = t.mouth;
      { const [cc, cd] = copyColours(t); su2.set(cc, 80); su2.set(cd, 84); su2[87] = 1; }
      su2[135] = lanternOf(t.F); su2.set([t.F.prickly, t.F.cube, t.F.star, t.F.ghost], 156);
      device.queue.writeBuffer(twinBufs[t.i].u, 0, su2);
      sp.setBindGroup(0, twinBufs[t.i].bg); sp.setPipeline(blobPipe); sp.setVertexBuffer(0, blobV); sp.setIndexBuffer(blobI, 'uint32'); sp.drawIndexed(blobM.i.length); sp.setBindGroup(0, sceneBg);
    }
    // Icebergs ride the swell at their centres.
    CFG.icebergs.forEach(([x, z, size, yaw], k) => iceInst.set([x, z, size, yaw, waveHeight(x, z, clock) * 0.6 - size * 0.08, 0, 0, 0], k * 8));
    device.queue.writeBuffer(iceInstBuf, 0, iceInst);
    sp.setPipeline(propPipe); sp.setVertexBuffer(0, propV); sp.draw(propM.length / 11);
    sp.setPipeline(icePipe); sp.setVertexBuffer(0, iceV); sp.setVertexBuffer(1, iceInstBuf); if (WINTER) sp.draw(iceM.length / 6, CFG.icebergs.length);
    sp.setPipeline(oceanPipe); sp.setIndexBuffer(oceanI, 'uint32'); sp.drawIndexed(oi.length);
    if (b.present) {   // the pet's things
      sp.setPipeline(petPipe); if (TREE.on) { sp.setVertexBuffer(0, treeV); sp.setVertexBuffer(1, treeIB); sp.draw(treeM.length / 11, 1); }
      sp.setVertexBuffer(0, nestV); sp.setVertexBuffer(1, nestIB); sp.draw(nestM.length / 11, 1);
      let n = 0;
      for (const p of pet.poops) { if (n >= MAXP) break; const k = p.clean >= 0 ? Math.max(0, 1 - (clock - p.clean) / 0.45) : Math.min(1, (clock - p.t0) / 0.35);
        poopInst.set([p.x, CFG.plazaTop, p.z, 0.34 * k * p.s, p.yaw, 1 + 0.06 * Math.sin(clock * 2 + p.yaw * 5), 0, 0], n++ * 8); }
      if (n) { device.queue.writeBuffer(poopIB, 0, poopInst, 0, n * 8); sp.setPipeline(petPipe); sp.setVertexBuffer(0, poopV); sp.setVertexBuffer(1, poopIB); sp.draw(poopM.length / 11, n); }
      let m = 0;
      for (const f of pet.foods) { if (m >= MAXF) break; const k = f.eaten >= 0 ? Math.max(0, 1 - (clock - f.eaten) / 1.1) : 1;
        foodInst.set([f.x, f.y, f.z, 0.24 * k, f.spin, 1, 0, 0], m++ * 8); }
      if (m) { device.queue.writeBuffer(foodIB, 0, foodInst, 0, m * 8); sp.setPipeline(petPipe); sp.setVertexBuffer(0, foodV); sp.setVertexBuffer(1, foodIB); sp.draw(foodM.length / 11, m); }
      // The helper, a carried or fired peppermint, and the droplet's horns: one matrix each.
      const parts = partsThisFrame(model).slice(0, 96);
      if (parts.length) {
        parts.forEach(([, M], k) => partInst.set(M, k * 16));
        device.queue.writeBuffer(partIB, 0, partInst, 0, parts.length * 16);
        sp.setPipeline(partPipe); sp.setVertexBuffer(1, partIB);
        parts.forEach(([kind], k) => {
          const [vb, n] = kind === 'battery' ? [battV, battN] : kind === 'wing' ? [wingV, wingN] : kind === 'horn' ? [hornV, hornN] : kind === 'mint' ? [foodV, foodM.length / 11] : xtraV[kind] || [botV[kind], botM[kind].length / 11];
          sp.setVertexBuffer(0, vb); sp.draw(n, 1, 0, k);
        });
      }
    }
    if (WINTER && !window.__still) { sp.setPipeline(snowPipe); sp.draw(6, CFG.snowFlakes); }   // the still picture has no falling snow
    {
      let n = 0;
      if (b.present) for (const f of pet.fx) { if (n >= MAXFX) break; const age = clock - f.t0, life = age / f.dur, solid = f.kind === 9 || f.kind === 10;
        fxInst.set([f.x + (f.vx || 0) * age, f.y + (f.vy || 0) * age - 0.5 * (f.g || 0) * age * age + f.rise * life, f.z + (f.vz || 0) * age,
          f.size * (life < 0.15 && !solid ? life / 0.15 : 1), f.kind, solid ? (life < 0 ? 0 : 1) : Math.min(1, (1 - life) * 2.5), f.v || 0, f.sx || 0], n++ * 8); }
      n = ambientFx(n);
      if (n) { device.queue.writeBuffer(fxIB, 0, fxInst, 0, n * 8); sp.setPipeline(fxPipe); sp.setVertexBuffer(0, fxIB); sp.draw(6, n); }
    }
    sp.end();

    const G2 = tod.cur;
    device.queue.writeBuffer(compU, 0, new Float32Array([canvas.width, canvas.height, tod.flash, 0, CFG.lensAberration, G2.grain, G2.glow, clock,
      ...G2.tint, G2.exposure, G2.sat, G2.contrast, G2.vignette + 0.35 * SFX.bars, frostNow(), ...G2.lift, 0,
      SFX.mode, clamp((clock - SFX.t0) / SFX.dur, 0, 1), clock - SFX.t0 < SFX.dur ? SFX.amt : 0, clock, ...SFX.col, SFX.bars]));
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
