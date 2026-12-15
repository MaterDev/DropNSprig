// Checker Water: shallow water on a gently rocking tray, rendered over a soft checker floor.
// Everything that moves comes from the simulation: the tray tilts slowly (like a boat), the water
// sloshes by the virtual-pipe shallow-water model, and the checkers bend and change size only
// because light refracts through the moving surface. The pointer presses on the water like a breath
// of air. Night mode inverts every colour in the final buffer.

(() => {
const q = new URLSearchParams(location.search);
if ((q.get('scene') || (window.WALLPAPER && window.WALLPAPER.scene) || 'ocean') !== 'pool') return;   // the 3D ocean scene is in ocean.js
const hudEl = document.querySelector('[data-testid="checker-water-hud"]');
const DEBUG = q.has('debug');
if (DEBUG) hudEl.style.display = 'block';

function log(msg) {
  try { window.webkit.messageHandlers.log.postMessage(String(msg)); } catch { console.log(msg); }
}

// ---- Tunables (all in simulation units: one cell = one length unit) ----
const CFG = {
  cssPerCell: 6,          // simulation resolution: one water cell per 6 CSS px
  cssPerChecker: 13,      // checker square size at the centre, CSS px (small grid)
  curve: 0.34,            // curvilinear perspective toward a vanishing point at the screen's centre
  waterCells: 40,         // water depth in cells (sets the optics' scale: 40 cells = 240 CSS px)
  glassAberration: 0.07,  // colour split through the drops on the glass
  aberration: 0.35,       // dispersion, exaggerated: red bends this much less and blue this much more than green
  depth: 1.0,             // mean water depth
  g: 600,                 // gravity, chosen so waves cross a screen in a few seconds (c = sqrt(g*h) ~ 32 cells/s)
  dt: 1 / 240,            // fixed physics step
  damp: 0.9998,           // flux damping per step (water viscosity / wall friction)
  tiltRise: 0.08,         // how far the tray's edge rises or falls, as a fraction of the water depth
  tiltEase: 20,           // seconds to ease the rocking in at start-up
  windDrift: [3, -1.2],   // wind gusts drift, cells/s
  windScale: 48,          // gust size, cells
  windAmp: 0.05,          // gust pressure, as water height
  refract: 1,             // apparent floor shift in px per unit (slope * depth)
  pressR: 16,             // pointer pressure radius in cells
  pressAmp: 0.055,
  bodyPress: 0.05,        // how hard the floating character presses on the water
  viscosity: 1.6,         // kinematic viscosity: thin-film drag 3*nu/h^2 (honey-like when large)        // pointer pressure, as an equivalent water height
  dropEvery: [4, 11],     // seconds between droplets (random in this range)
  dropR: 4.5,             // main droplet impact radius, cells
  dropAmp: 0.06,          // main droplet impact pressure
  dropDur: 0.16,          // impact duration, seconds
  splatter: 0.45,         // chance a droplet throws satellite splashes
  // Drops on the glass in front of the water (CSS px)
  glassBeadsPerMpx: 1.5,  // new small beads per second per million CSS px
  glassMaxBeads: 1100,
  glassPourEvery: [5, 8],  // seconds between pours of water down the glass
  glassPourDrops: [3, 40], // drops in the lightest and heaviest pour // seconds between drops that gather enough water to run
  glassRunR: 8,           // radius at which a drop overcomes surface friction and slides
  glassLens: 2.8,         // lens strength (inverted, shrunk view through each drop)
};

if (q.has('rain')) CFG.dropEvery = [0.4, 0.9];   // preview aid: frequent drops

const WGSL_COMMON = /* wgsl */`
struct Sim {
  size : vec2u,
  dt   : f32,
  g    : f32,
  tilt : vec2f,
  damp : f32,
  time : f32,     // simulation seconds (drives the wind)
  press: vec4f,   // x, y (cells), radius (cells), amplitude
  wind : vec4f,   // drift x, y (cells/s), scale (cells), pressure amplitude
  drops: array<vec4f, 8>,   // active droplet impacts: x, y, radius, current pressure
  body : vec4f,   // a floating body (the character): x, y (cells), radius, pressure
  visc : vec4f,   // viscosity, unused x3
};
@group(0) @binding(0) var<uniform> P : Sim;

fn idx(c : vec2i) -> u32 { return u32(c.y) * P.size.x + u32(c.x); }

// Floor height: the tray tilts as a plane through its centre.
fn bed(c : vec2i) -> f32 {
  let p = vec2f(c) - vec2f(P.size) * 0.5;
  return dot(P.tilt, p);
}
fn hash2(p : vec2f) -> f32 {
  let q = fract(p * vec2f(0.1031, 0.1030));
  let r = q + dot(q, q.yx + 33.33);
  return fract((r.x + r.y) * r.x);
}
fn vnoise(p : vec2f) -> f32 {
  let i = floor(p); let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2f(1, 0)), u.x),
             mix(hash2(i + vec2f(0, 1)), hash2(i + vec2f(1, 1)), u.x), u.y);
}
// Air pressure on the water: drifting gusts of wind, plus the pointer pressing down.
// Both are expressed as an equivalent height of water.
fn press(c : vec2i) -> f32 {
  let d = vec2f(c) - P.press.xy;
  let pointer = P.press.w * exp(-dot(d, d) / (P.press.z * P.press.z));
  let p = vec2f(c) / P.wind.z;
  let t = P.time;
  let w1 = vnoise(p - P.wind.xy / P.wind.z * t + vec2f(0.0, 0.3 * t));
  let w2 = vnoise(p * 2.13 + vec2f(-0.31, 0.47) * t + 17.0);
  let gust = 0.6 + 0.4 * sin(t * 0.23) * sin(t * 0.071 + 1.0);
  var drops = 0.0;
  for (var k = 0; k < 8; k++) {
    let dr = P.drops[k];
    if (dr.w > 0.0) {
      let e = vec2f(c) - dr.xy;
      drops += dr.w * exp(-dot(e, e) / (dr.z * dr.z));
    }
  }
  let eb = vec2f(c) - P.body.xy;
  let body = P.body.w * exp(-dot(eb, eb) / (P.body.z * P.body.z));
  return pointer + drops + body + P.wind.w * gust * (w1 * 0.65 + w2 * 0.35);
}
`;

const WGSL_SIM = WGSL_COMMON + /* wgsl */`
@group(0) @binding(1) var<storage, read_write> h : array<f32>;
@group(0) @binding(2) var<storage, read_write> F : array<vec4f>;   // outflow L, R, D, U

fn headAt(c : vec2i) -> f32 { return h[idx(c)] + bed(c) + press(c); }

@compute @workgroup_size(8, 8)
fn flux(@builtin(global_invocation_id) id : vec3u) {
  if (id.x >= P.size.x || id.y >= P.size.y) { return; }
  let c = vec2i(id.xy);
  let i = idx(c);
  let hc = h[i];
  let H = hc + bed(c) + press(c);
  let k = P.dt * P.g;
  var f = F[i] * P.damp;
  let n = vec2i(P.size) - 1;
  f.x = select(0.0, max(0.0, f.x + k * (H - headAt(c + vec2i(-1, 0)))), c.x > 0);
  f.y = select(0.0, max(0.0, f.y + k * (H - headAt(c + vec2i( 1, 0)))), c.x < n.x);
  f.z = select(0.0, max(0.0, f.z + k * (H - headAt(c + vec2i( 0,-1)))), c.y > 0);
  f.w = select(0.0, max(0.0, f.w + k * (H - headAt(c + vec2i( 0, 1)))), c.y < n.y);
  // Viscous drag of a thin layer on its floor (laminar, depth-averaged): rate = 3 nu / h^2.
  // Applied implicitly so it stays stable however thick the liquid is.
  let hm = max(hc, 0.05);
  f /= 1.0 + P.dt * 3.0 * P.visc.x / (hm * hm);
  let s = f.x + f.y + f.z + f.w;
  if (s > 0.0) { f *= min(1.0, hc / (s * P.dt)); }   // never drain more water than the cell holds
  F[i] = f;
}

@compute @workgroup_size(8, 8)
fn depth(@builtin(global_invocation_id) id : vec3u) {
  if (id.x >= P.size.x || id.y >= P.size.y) { return; }
  let c = vec2i(id.xy);
  let i = idx(c);
  let n = vec2i(P.size) - 1;
  var inflow = 0.0;
  if (c.x > 0)   { inflow += F[idx(c + vec2i(-1, 0))].y; }
  if (c.x < n.x) { inflow += F[idx(c + vec2i( 1, 0))].x; }
  if (c.y > 0)   { inflow += F[idx(c + vec2i( 0,-1))].w; }
  if (c.y < n.y) { inflow += F[idx(c + vec2i( 0, 1))].z; }
  let f = F[i];
  h[i] = max(0.0, h[i] + P.dt * (inflow - (f.x + f.y + f.z + f.w)));
}
`;

// Optics, computed per water cell (after Evan Wallace's WebGL Water):
// - a straight-down ray refracts at the surface by Snell's law (water n = 1.333) and lands on the
//   floor displaced by depth * t.xy / -t.z;
// - caustics: light from above takes the same paths, so the floor's brightness is the ratio of a
//   patch's area before and after refraction, 1 / det(Jacobian of that displacement).
// fieldA: depth, displacement x, y (cells), caustic brightness. fieldB: surface slope x, y.
const WGSL_FIELD = WGSL_COMMON + /* wgsl */`
@group(0) @binding(1) var<storage, read> h : array<f32>;
@group(0) @binding(2) var fieldA : texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var fieldB : texture_storage_2d<rgba16float, write>;
const DEPTH_CELLS : f32 = ${CFG.waterCells.toFixed(3)};
const ETA : f32 = 1.0 / 1.333;

fn depthAt(c0 : vec2i) -> f32 { let c = clamp(c0, vec2i(0), vec2i(P.size) - 1); return h[idx(c)]; }
fn surf(c0 : vec2i) -> f32 { let c = clamp(c0, vec2i(0), vec2i(P.size) - 1); return (h[idx(c)] + bed(c)) * DEPTH_CELLS; }
fn slope(c : vec2i) -> vec2f {
  return vec2f(surf(c + vec2i(1, 0)) - surf(c - vec2i(1, 0)), surf(c + vec2i(0, 1)) - surf(c - vec2i(0, 1))) * 0.5;
}
fn disp(c : vec2i) -> vec2f {
  let n = normalize(vec3f(-slope(c), 1.0));
  let t = refract(vec3f(0.0, 0.0, -1.0), n, ETA);
  return depthAt(c) * DEPTH_CELLS * t.xy / max(-t.z, 0.2);
}

@compute @workgroup_size(8, 8)
fn build(@builtin(global_invocation_id) id : vec3u) {
  if (id.x >= P.size.x || id.y >= P.size.y) { return; }
  let c = vec2i(id.xy);
  let d = disp(c);
  let dx = (disp(c + vec2i(1, 0)) - disp(c - vec2i(1, 0))) * 0.5;
  let dy = (disp(c + vec2i(0, 1)) - disp(c - vec2i(0, 1))) * 0.5;
  let J = (1.0 + dx.x) * (1.0 + dy.y) - dx.y * dy.x;
  let caustic = clamp(1.0 / max(J, 0.05), 0.25, 4.0);
  textureStore(fieldA, c, vec4f(depthAt(c), d, caustic));
  textureStore(fieldB, c, vec4f(slope(c), 0.0, 0.0));
}
`;

// Drops on the glass: each instance is one drop, drawn as a little lens into an offset texture.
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
  o.d = c * 1.15;
  o.r = drop.zw;
  o.prm = prm;
  return o;
}
fn hue(hh : f32) -> vec3f {
  let k = vec3f(0.0, 2.0 / 3.0, 1.0 / 3.0);
  return clamp(abs(fract(hh + k) * 6.0 - 3.0) - 1.0, vec3f(0.0), vec3f(1.0));
}
// prm: x = lens strength, y = hue, z = shading strength, w = 1 for a wet streak (a trail film)
@fragment
fn fs(i : VOut) -> FOut {
  var d = i.d;
  var o : FOut;
  let streak = i.prm.w > 0.5;
  if (!streak) { d.y = select(d.y * 1.1, d.y * 0.92, d.y > 0.0); }   // gravity: flatter top, fuller bottom
  let l = select(length(d), abs(d.x), streak);
  if (l > 1.0 || (streak && abs(d.y) > 1.0)) { discard; }
  // Spherical-cap lens (a streak is a cylinder: it bends only sideways).
  var off = -d * i.r * U.lens * i.prm.x;
  if (streak) { off = vec2f(-d.x * i.r.x * U.lens * i.prm.x, 0.0); }
  let rim = smoothstep(0.62, 1.0, l);
  let glint = select(smoothstep(0.34, 0.0, length(d - vec2f(-0.32, -0.42))), smoothstep(0.5, 0.0, abs(d.x + 0.35)) * 0.5, streak);
  let shade = (glint * 0.7 - rim * 0.35 + d.y * 0.08 * f32(!streak)) * i.prm.z;
  o.lens = vec4f(off, 1.0, shade);
  // Each drop carries a slightly different tint.
  o.tint = vec4f(mix(vec3f(1.0), hue(i.prm.y), 0.25), select(0.4, 0.1, streak));
  return o;
}
`;

const WGSL_RENDER = /* wgsl */`
struct R {
  viewport : vec2f,   // device px
  cellPx   : f32,     // device px per water cell
  checkPx  : f32,     // device px per checker square
  night    : f32,     // 0 day .. 1 night (inverted)
  refract  : f32,
  curve    : f32,
  aberr    : f32,
  charRect : vec4f,   // device px: x, y, width, height (0 width = none)
};
@group(0) @binding(0) var<uniform> U : R;
@group(0) @binding(1) var field : texture_2d<f32>;
@group(0) @binding(2) var samp : sampler;
@group(0) @binding(3) var lensTex : texture_2d<f32>;
@group(0) @binding(4) var fieldB : texture_2d<f32>;
@group(0) @binding(5) var tintTex : texture_2d<f32>;
@group(0) @binding(6) var charTex : texture_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) i : u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

// Box-filtered checker (Inigo Quilez): no shimmer however the refraction stretches it.
fn checker(p : vec2f, dx : vec2f, dy : vec2f) -> f32 {
  let w = abs(dx) + abs(dy) + 0.001;
  let i = 2.0 * (abs(fract((p - 0.5 * w) * 0.5) - 0.5) - abs(fract((p + 0.5 * w) * 0.5) - 0.5)) / w;
  return 0.5 - 0.5 * i.x * i.y;
}

// The floor in curvilinear perspective with a vanishing point at the screen's centre:
// radial distance r maps to r + curve * ln(1 + r / e), so squares are full size at the edges
// and crowd smaller and smaller toward the centre, their lines bending as they converge.
fn floorChecker(p : vec2f) -> f32 {
  let centre = U.viewport * 0.5;
  let R = length(centre);
  let v = (p - centre) / R;
  let r = max(length(v), 1e-5);
  let e = 0.05;
  let s = r + U.curve * log(1.0 + r / e);
  let fp = (centre + v / r * s * R) / U.checkPx;
  return checker(fp, dpdx(fp), dpdy(fp));
}

@fragment
fn fs(@builtin(position) pos : vec4f) -> @location(0) vec4f {
  // Drops on the glass come first: through a drop we see another (inverted) part of the scene,
  // and each colour is bent a little differently.
  let glass = textureSampleLevel(lensTex, samp, pos.xy / U.viewport, 0.0);
  let ga = ${CFG.glassAberration.toFixed(3)};
  let vmax = U.viewport - 1.0;
  let spR = clamp(pos.xy + glass.xy * (1.0 - ga), vec2f(0.0), vmax);
  let spG = clamp(pos.xy + glass.xy,              vec2f(0.0), vmax);
  let spB = clamp(pos.xy + glass.xy * (1.0 + ga), vec2f(0.0), vmax);

  let A = textureSampleLevel(field, samp, spG / U.viewport, 0.0);
  let B = textureSampleLevel(fieldB, samp, spG / U.viewport, 0.0);
  let depth = max(A.r, 0.0);
  let shift = A.gb * U.cellPx;        // Snell displacement of the floor, device px
  let caustic = A.a;
  let slope = B.rg;

  // Dispersion: red bends less than green, blue more (exaggerated for effect).
  let chR = floorChecker(spR + shift * (1.0 - U.aberr));
  let chG = floorChecker(spG + shift);
  let chB = floorChecker(spB + shift * (1.0 + U.aberr));
  let gray = vec3f(0.80, 0.815, 0.83);
  let white = vec3f(0.925, 0.93, 0.935);
  var col = mix(gray, white, vec3f(chR, chG, chB));

  // Light on the floor: diffuse skylight plus sunlight focused or spread by the surface.
  let wet = step(0.002, depth);
  col *= mix(1.0, 0.78 + 0.22 * caustic, wet);

  // Beer-Lambert absorption along the light's path (down and back up): red is absorbed most.
  let n = normalize(vec3f(-slope, 1.0));
  let pathLen = depth * ${(CFG.waterCells).toFixed(3)} * 2.0 / max(n.z, 0.3);
  col *= exp(-pathLen * vec3f(0.0021, 0.0009, 0.0004));

  // Surface reflection: Schlick's Fresnel with water's F0 = 0.02, reflecting a sky gradient.
  let cosT = clamp(n.z, 0.0, 1.0);
  let F = 0.02 + 0.98 * pow(1.0 - cosT, 5.0);
  let rdir = reflect(vec3f(0.0, 0.0, -1.0), n);
  let sky = mix(vec3f(0.93, 0.96, 1.0), vec3f(0.55, 0.74, 0.96), clamp(rdir.z, 0.0, 1.0));
  col = mix(col, sky, F * wet + 0.035 * wet);
  // Sun glint (Blinn-Phong on the reflected sun).
  let L = normalize(vec3f(-0.45, -0.55, 1.0));
  let Hv = normalize(L + vec3f(0.0, 0.0, 1.0));
  col += vec3f(0.35) * pow(max(dot(n, Hv), 0.0), 1200.0) * wet;

  // The character floats on the water, above it (so not refracted by it), under the glass.
  let cuv = (spG - U.charRect.xy) / max(U.charRect.zw, vec2f(1.0));
  let inChar = U.charRect.z > 0.0 && all(cuv >= vec2f(0.0)) && all(cuv <= vec2f(1.0));
  let cc = textureSampleLevel(charTex, samp, clamp(cuv, vec2f(0.0), vec2f(1.0)), 0.0);
  col = mix(col, cc.rgb, select(0.0, cc.a, inChar));

  // Each glass drop's own slight tint.
  let tint = textureSampleLevel(tintTex, samp, pos.xy / U.viewport, 0.0);
  col *= mix(vec3f(1.0), tint.rgb, tint.a);

  // The glass drop itself: a bright glint and a soft darker rim.
  col += vec3f(max(glass.w, 0.0)) - vec3f(max(-glass.w, 0.0)) * col;

  // Night: invert the whole frame.
  col = mix(col, vec3f(1.0) - col, U.night);
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

async function main() {
  if (!navigator.gpu) { log('ERROR no navigator.gpu'); return; }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'low-power' });
  if (!adapter) { log('ERROR no adapter'); return; }
  const device = await adapter.requestDevice();
  device.lost.then((i) => { log('ERROR device lost: ' + i.message); setTimeout(() => location.reload(), 1000); });
  device.addEventListener?.('uncapturederror', (e) => log('ERROR gpu: ' + e.error.message));

  const canvas = document.querySelector('[data-testid="checker-water-canvas"]');
  const ctx = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });

  const simMod = device.createShaderModule({ code: WGSL_SIM });
  const fieldMod = device.createShaderModule({ code: WGSL_FIELD });
  const renderMod = device.createShaderModule({ code: WGSL_RENDER });
  const fluxPipe = device.createComputePipeline({ layout: 'auto', compute: { module: simMod, entryPoint: 'flux' } });
  const depthPipe = device.createComputePipeline({ layout: 'auto', compute: { module: simMod, entryPoint: 'depth' } });
  const fieldPipe = device.createComputePipeline({ layout: 'auto', compute: { module: fieldMod, entryPoint: 'build' } });
  const renderPipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: renderMod, entryPoint: 'vs' },
    fragment: { module: renderMod, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  });

  const MAX_STEPS = 10;   // one small uniform buffer per physics step in a frame
  const lensMod = device.createShaderModule({ code: WGSL_LENS });
  const lensPipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: lensMod, entryPoint: 'vs', buffers: [{ arrayStride: 32, stepMode: 'instance', attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x4' }, { shaderLocation: 1, offset: 16, format: 'float32x4' }] }] },
    fragment: { module: lensMod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }, { format: 'rgba8unorm' }] },
    primitive: { topology: 'triangle-list' },
  });
  const lensU = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const lensBg = device.createBindGroup({ layout: lensPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: lensU } }] });
  const MAX_GLASS = 7000;
  const glassBuf = device.createBuffer({ size: MAX_GLASS * 32, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const glassData = new Float32Array(MAX_GLASS * 8);
  let lensTex, tintTex;

  const simUs = Array.from({ length: MAX_STEPS }, () => device.createBuffer({ size: 224, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
  const renU = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  let W = 0, H = 0, dpr = 1, hBuf, fBuf, fieldTex, fieldTexB, bgFlux, bgDepth, bgField, bgRender;

  function build() {
    dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(innerWidth * dpr)), chh = Math.max(1, Math.round(innerHeight * dpr));
    const sizeChanged = canvas.width !== cw || canvas.height !== chh || !lensTex;
    canvas.width = cw; canvas.height = chh;
    if (sizeChanged) {
      placeCharacter();
      lensTex?.destroy(); tintTex?.destroy();
      // Half resolution is plenty: drops are smooth lenses, and the sampler interpolates.
      lensTex = device.createTexture({ size: [Math.ceil(cw / 2), Math.ceil(chh / 2)], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      tintTex = device.createTexture({ size: [Math.ceil(cw / 2), Math.ceil(chh / 2)], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      if (fieldTex) makeRenderBg();
    }
    const nW = Math.max(16, Math.round(innerWidth / CFG.cssPerCell));
    const nH = Math.max(16, Math.round(innerHeight / CFG.cssPerCell));
    if (nW === W && nH === H) return;
    W = nW; H = nH;
    hBuf?.destroy(); fBuf?.destroy(); fieldTex?.destroy(); fieldTexB?.destroy();
    hBuf = device.createBuffer({ size: W * H * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    fBuf = device.createBuffer({ size: W * H * 16, usage: GPUBufferUsage.STORAGE });
    // Start level relative to the current tilt, so the first seconds are calm.
    device.queue.writeBuffer(hBuf, 0, new Float32Array(W * H).fill(CFG.depth));
    fieldTex = device.createTexture({ size: [W, H], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
    fieldTexB = device.createTexture({ size: [W, H], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
    const view = fieldTex.createView(), viewB = fieldTexB.createView();
    bgFlux = simUs.map((u) => device.createBindGroup({ layout: fluxPipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: u } }, { binding: 1, resource: { buffer: hBuf } }, { binding: 2, resource: { buffer: fBuf } }] }));
    bgDepth = simUs.map((u) => device.createBindGroup({ layout: depthPipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: u } }, { binding: 1, resource: { buffer: hBuf } }, { binding: 2, resource: { buffer: fBuf } }] }));
    bgField = simUs.map((u) => device.createBindGroup({ layout: fieldPipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: u } }, { binding: 1, resource: { buffer: hBuf } }, { binding: 2, resource: view }, { binding: 3, resource: viewB }] }));
    makeRenderBg();
    log(`grid ${W}x${H} cells, canvas ${cw}x${chh} (dpr ${dpr})`);
  }
  // ---- The character: an interchangeable drawing from web/characters, chosen in character-config.js ----
  const charState = { on: false, x: 0, y: 0, w: 1, h: 1, cx: 0, cy: 0, r: 1 };
  let charTex = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
  function placeCharacter() {
    const cfg = Object.assign({ name: 'none', x: 0.2, y: 0.52, height: 0.28 }, window.CHARACTER_CONFIG || {});
    const name = q.get('character') || cfg.name;
    const ch = (window.CHARACTERS || {})[name];
    if (!ch) { charState.on = false; if (name !== 'none') log('character not found: ' + name); return; }
    const hCss = innerHeight * cfg.height, wCss = hCss * (ch.aspect || 1);
    Object.assign(charState, { on: true, w: wCss, h: hCss, x: innerWidth * cfg.x - wCss / 2, y: innerHeight * cfg.y - hCss / 2 });
    // Where it sits in the water: its base presses down a little and makes the liquid flow around it.
    charState.cx = innerWidth * cfg.x; charState.cy = charState.y + hCss * 0.9; charState.r = wCss * 0.38;
    const cvs = document.createElement('canvas');
    cvs.width = Math.max(1, Math.round(wCss * dpr)); cvs.height = Math.max(1, Math.round(hCss * dpr));
    const c2 = cvs.getContext('2d');
    c2.scale(cvs.height, cvs.height);
    ch.draw(c2, ch.aspect || 1);
    charTex.destroy();
    charTex = device.createTexture({ size: [cvs.width, cvs.height], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
    device.queue.copyExternalImageToTexture({ source: cvs }, { texture: charTex, premultipliedAlpha: false }, [cvs.width, cvs.height]);
    log(`character ${name}: ${Math.round(wCss)}x${Math.round(hCss)} css px at ${cfg.x}, ${cfg.y}`);
  }

  function makeRenderBg() {
    bgRender = device.createBindGroup({ layout: renderPipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: renU } }, { binding: 1, resource: fieldTex.createView() }, { binding: 2, resource: sampler },
      { binding: 3, resource: lensTex.createView() }, { binding: 4, resource: fieldTexB.createView() },
      { binding: 5, resource: tintTex.createView() }, { binding: 6, resource: charTex.createView() }] });
  }
  build();
  let resizeTimer;
  addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(build, 150); });

  // ---- Pointer (from the native host, or the browser when previewing) ----
  const ptr = { tx: 0, ty: 0, x: 0, y: 0, inside: false, amp: 0 };
  window.setPointer = (x, y, inside) => {
    if (inside && !ptr.inside && ptr.amp < 0.01) { ptr.x = x; ptr.y = y; }   // enter without a jump
    ptr.tx = x; ptr.ty = y; ptr.inside = !!inside;
  };
  addEventListener('pointermove', (e) => window.setPointer(e.clientX, e.clientY, true));
  document.addEventListener('pointerleave', () => { ptr.inside = false; });

  // ---- Night mode: follows the system appearance, unless the host overrides it ----
  const mq = matchMedia('(prefers-color-scheme: dark)');
  let nightTarget = q.get('theme') === 'night' ? 1 : q.get('theme') === 'day' ? 0 : (mq.matches ? 1 : 0);
  let night = nightTarget;
  mq.addEventListener('change', (e) => { if (!q.has('theme')) nightTarget = e.matches ? 1 : 0; });
  window.setNight = (on) => { nightTarget = on ? 1 : 0; };

  let paused = false;
  window.setPaused = (p) => { paused = !!p; if (!paused) last = performance.now(); };

  // ---- Frame loop: fixed-step physics, render at the display's own rate ----
  const simData = new ArrayBuffer(224), simU32 = new Uint32Array(simData), simF32 = new Float32Array(simData);
  const renData = new Float32Array(12);
  let last = performance.now(), acc = 0, simTime = 0, lastStep = 0;
  // Frame timing, reported every 10 s so pacing can be checked in the log.
  let fCount = 0, fMin = 1e9, fMax = 0, fSum = 0, fSum2 = 0, reportAt = performance.now() + 10000;

  // ---- Droplets: a drop lands as a short pressure pulse (a crater that rings outward).
  // Some throw a few smaller satellite drops that land nearby a moment later.
  const drops = [];
  let nextDrop = 3 + Math.random() * 4;
  const rnd = (a, b) => a + Math.random() * (b - a);
  function spawnDrops(t) {
    while (t >= nextDrop) {
      const x = rnd(0.05, 0.95) * W, y = rnd(0.05, 0.95) * H, size = rnd(0.6, 1.2);
      drops.push({ x, y, r: CFG.dropR * size, a: CFG.dropAmp * size, t0: nextDrop });
      if (Math.random() < CFG.splatter) {
        const n = 2 + Math.floor(Math.random() * 3);
        for (let i = 0; i < n; i++) {
          const ang = rnd(0, Math.PI * 2), dist = rnd(6, 18) * size;
          drops.push({ x: x + Math.cos(ang) * dist, y: y + Math.sin(ang) * dist,
            r: CFG.dropR * rnd(0.5, 0.7), a: CFG.dropAmp * rnd(0.3, 0.55), t0: nextDrop + rnd(0.12, 0.4) });
        }
      }
      nextDrop += rnd(CFG.dropEvery[0], CFG.dropEvery[1]);
    }
    for (let i = drops.length - 1; i >= 0; i--) if (t > drops[i].t0 + CFG.dropDur) drops.splice(i, 1);
  }
  function writeDrops(t) {
    spawnDrops(t);
    let k = 0;
    for (const d of drops) {
      if (k >= 8) break;
      const age = t - d.t0;
      if (age < 0) continue;
      const o = 16 + k * 4;
      simF32[o] = d.x; simF32[o + 1] = d.y; simF32[o + 2] = d.r;
      simF32[o + 3] = d.a * Math.sin(Math.PI * Math.min(1, age / CFG.dropDur));
      k++;
    }
    for (; k < 8; k++) simF32[16 + k * 4 + 3] = 0;
  }

  // ---- Drops on the glass ----
  // Beads condense and sit still, held by surface friction. Every so often one gathers enough
  // water to overcome that friction; it runs down in stick-slip jerks, swallowing beads in its
  // path (area is conserved when drops merge) and leaving a trail of tiny beads behind it.
  const beads = [];   // { x, y, r, target, life }
  const runners = []; // { x, y, r, vy, wander, trailAt, stick, feeding, hue }
  const streaks = []; // wet film left behind a running drop: { x, y, w, life, max, hue }
  let nextPour = rnd(1, 3);
  const pending = [];   // drops of the current pour, each with its own arrival time
  function glassStep(dt, t) {
    const Wc = innerWidth, Hc = innerHeight;
    const rate = CFG.glassBeadsPerMpx * Wc * Hc / 1e6;
    if (beads.length < CFG.glassMaxBeads && Math.random() < rate * dt) {
      beads.push({ hue: Math.random(), x: rnd(0, Wc), y: rnd(0, Hc), r: 0, target: Math.random() < 0.75 ? rnd(2.2, 4.5) : rnd(5, 11), life: rnd(90, 240) });
    }
    if (t >= nextPour) {
      // A pour of random strength: drops arrive from above the top edge over a second or two.
      const I = Math.random() ** 1.4;   // more light pours than heavy ones
      const n = Math.round(CFG.glassPourDrops[0] + I * (CFG.glassPourDrops[1] - CFG.glassPourDrops[0]));
      const span = rnd(0.6, 1.4) + I * 1.2;
      for (let k = 0; k < n; k++) {
        pending.push({ at: t + rnd(0, span), x: rnd(0.02, 0.98) * Wc,
          r: CFG.glassRunR * rnd(1.0, 1.3 + 1.7 * I), vy: rnd(60, 140 + 140 * I) });
      }
      nextPour = t + rnd(CFG.glassPourEvery[0], CFG.glassPourEvery[1]);
    }
    for (let k = pending.length - 1; k >= 0; k--) {
      const p = pending[k];
      if (t < p.at) continue;
      runners.push({ hue: Math.random(), x: p.x, y: -p.r * 2 - rnd(0, 30), r: p.r, vy: p.vy, wander: rnd(0, 6.28), trailAt: 0, stick: 0, feeding: 0, streakAt: 0, streakLife: rnd(3, 6) });
      pending.splice(k, 1);
    }
    for (let i = beads.length - 1; i >= 0; i--) {
      const b = beads[i];
      b.life -= dt;
      b.r += ((b.life > 0 ? b.target : 0) - b.r) * (1 - Math.exp(-dt * (b.life > 0 ? 2 : 0.3)));   // grow, then slowly evaporate
      if (b.life <= 0 && b.r < 0.3) beads.splice(i, 1);
    }
    for (let i = streaks.length - 1; i >= 0; i--) { streaks[i].life -= dt; if (streaks[i].life <= 0) streaks.splice(i, 1); }
    for (let i = runners.length - 1; i >= 0; i--) {
      const d = runners[i];
      if (d.feeding > 0) {   // still gathering water
        d.feeding -= dt;
        d.r = Math.min(CFG.glassRunR * rnd(1.05, 1.5), d.r + dt * 9);
        if (d.feeding > 0) continue;
      }
      if (d.r > CFG.glassRunR * 0.85) {
        // Weight beyond what friction holds accelerates the drop; drag limits its speed.
        // Stick-slip: it catches briefly now and then, as real drops do on dry glass.
        if (d.stick > 0) { d.stick -= dt; d.vy *= Math.exp(-dt * 12); }
        else if (Math.random() < dt * 0.35) d.stick = rnd(0.05, 0.25);
        else d.vy += (900 * (d.r - CFG.glassRunR * 0.85) / d.r - 2.2 * d.vy) * dt;
        d.vy = Math.min(d.vy, 320);
      } else { d.vy *= Math.exp(-dt * 6); }
      d.wander += dt * rnd(0.5, 1.5);
      d.x += Math.sin(d.wander) * d.vy * 0.05 * dt;
      const dy = d.vy * dt;
      d.y += dy;
      d.trailAt += dy;
      // The wet streak: a thin film the drop leaves on the glass, which thins and evaporates.
      d.streakAt += dy;
      while (d.streakAt > 4) {
        d.streakAt -= 4;
        if (streaks.length < 5200) { const life = d.streakLife; streaks.push({ x: d.x, y: d.y - d.r * 0.6 - d.streakAt, w: d.r * 0.42, life, max: life, hue: d.hue }); }
      }
      if (d.trailAt > rnd(5, 10) && d.vy > 5) {   // leave a tiny bead, losing that much water
        d.trailAt = 0;
        const rb = rnd(1.4, 2.8);
        if (d.r > rb * 1.5 && beads.length < CFG.glassMaxBeads) {
          beads.push({ hue: d.hue + rnd(-0.05, 0.05), x: d.x + rnd(-1, 1), y: d.y - d.r * 0.9, r: rb, target: rb, life: rnd(30, 80) });
          d.r = Math.sqrt(d.r * d.r - rb * rb * 0.5);
        }
      }
      for (let j = beads.length - 1; j >= 0; j--) {   // merge with beads it touches
        const b = beads[j], ex = b.x - d.x, ey = b.y - d.y;
        if (ex * ex + ey * ey < (d.r + b.r * 0.7) ** 2 && ey > -d.r * 0.5) {
          d.r = Math.sqrt(d.r * d.r + b.r * b.r);
          beads.splice(j, 1);
        }
      }
      if (d.y - d.r > Hc || (d.vy < 1 && d.r < CFG.glassRunR * 0.6 && d.feeding <= 0)) {
        if (d.y - d.r <= Hc) beads.push({ hue: d.hue, x: d.x, y: d.y, r: d.r, target: d.r, life: rnd(30, 60) });
        runners.splice(i, 1);
      }
    }
    // Upload: x, y, rx, ry in device px; running drops stretch a little with speed.
    let n = 0;
    const put = (x, y, rx, ry, hue = 0, strength = 1, shade = 1, streak = 0) => { if (n < MAX_GLASS) { const o = n * 8;
      glassData[o] = x * dpr; glassData[o + 1] = y * dpr; glassData[o + 2] = rx * dpr; glassData[o + 3] = ry * dpr;
      glassData[o + 4] = strength; glassData[o + 5] = hue; glassData[o + 6] = shade; glassData[o + 7] = streak; n++; } };
    for (const st of streaks) { const k = st.life / st.max; put(st.x, st.y, st.w * (0.5 + 0.5 * k), 4.5, st.hue, 0.3 * k, 0.3 * k, 1); }
    for (const b of beads) if (b.r > 0.4) put(b.x, b.y, b.r, b.r, b.hue);
    for (const d of runners) put(d.x, d.y, d.r * (1 - Math.min(d.vy, 320) / 1400), d.r * (1 + Math.min(d.vy, 320) / 450), d.hue);
    if (n) device.queue.writeBuffer(glassBuf, 0, glassData, 0, n * 8);
    return n;
  }

  function tilt(t) {
    // A slowly rocking tray: two incommensurate rolls near the water's sloshing periods,
    // with a slow swell in strength, so the motion never repeats and never stops.
    const swell = 0.65 + 0.35 * Math.sin(t * 2 * Math.PI / 71);
    const px = 2 * W / Math.sqrt(CFG.g * CFG.depth);   // fundamental slosh period across the width
    const py = 2 * H / Math.sqrt(CFG.g * CFG.depth);
    const e = Math.min(1, t / CFG.tiltEase), ease = e * e * (3 - 2 * e);
    // Slope that lifts the edge by tiltRise * depth, whatever the screen's size.
    const ax = CFG.tiltRise * CFG.depth / (W / 2) * swell * ease / 1.35;
    const ay = CFG.tiltRise * CFG.depth / (H / 2) * swell * ease / 1.3;
    return [
      ax * (Math.sin(t * 2 * Math.PI / (px * 1.17)) + 0.35 * Math.sin(t * 2 * Math.PI / 5.3 + 1.1)),
      ay * (Math.sin(t * 2 * Math.PI / (py * 1.23) + 0.7) + 0.3 * Math.sin(t * 2 * Math.PI / 4.1 + 2.0)),
    ];
  }

  function frame(now) {
    requestAnimationFrame(frame);
    const raw = now - last; last = now;
    if (paused) return;
    if (raw > 0 && raw < 200) {
      fCount++; fMin = Math.min(fMin, raw); fMax = Math.max(fMax, raw); fSum += raw; fSum2 += raw * raw;
    }
    if (now > reportAt) {
      const mean = fSum / Math.max(1, fCount), sd = Math.sqrt(Math.max(0, fSum2 / Math.max(1, fCount) - mean * mean));
      log(`fps ${(1000 / mean).toFixed(1)}  frame ms mean ${mean.toFixed(2)} sd ${sd.toFixed(2)} min ${fMin.toFixed(2)} max ${fMax.toFixed(2)}  night ${night.toFixed(2)}`);
      fCount = 0; fMin = 1e9; fMax = 0; fSum = 0; fSum2 = 0; reportAt = now + 10000;
    }
    const dt = Math.min(raw, 100) / 1000;
    acc += dt;

    // Pointer follows smoothly; its pressure fades in and out.
    const kf = 1 - Math.exp(-dt * 25);
    ptr.x += (ptr.tx - ptr.x) * kf; ptr.y += (ptr.ty - ptr.y) * kf;
    ptr.amp += ((ptr.inside ? 1 : 0) - ptr.amp) * (1 - Math.exp(-dt * 4));
    night += (nightTarget - night) * (1 - Math.exp(-dt * 2.5));

    const enc = device.createCommandEncoder();
    let steps = 0;
    while (acc >= CFG.dt && steps < MAX_STEPS) {
      acc -= CFG.dt; simTime += CFG.dt;
      const [tx, ty] = tilt(simTime);
      simU32[0] = W; simU32[1] = H;
      simF32[2] = CFG.dt; simF32[3] = CFG.g; simF32[4] = tx; simF32[5] = ty; simF32[6] = CFG.damp; simF32[7] = simTime;
      simF32[8] = ptr.x / CFG.cssPerCell; simF32[9] = ptr.y / CFG.cssPerCell; simF32[10] = CFG.pressR; simF32[11] = CFG.pressAmp * ptr.amp;
      simF32[12] = CFG.windDrift[0]; simF32[13] = CFG.windDrift[1]; simF32[14] = CFG.windScale; simF32[15] = CFG.windAmp;
      writeDrops(simTime);
      simF32[48] = charState.cx / CFG.cssPerCell; simF32[49] = charState.cy / CFG.cssPerCell;
      simF32[50] = charState.r / CFG.cssPerCell; simF32[51] = charState.on ? CFG.bodyPress : 0;
      simF32[52] = CFG.viscosity;
      device.queue.writeBuffer(simUs[steps], 0, simData);   // lands before this frame's submit
      const pass = enc.beginComputePass();
      const gx = Math.ceil(W / 8), gy = Math.ceil(H / 8);
      pass.setPipeline(fluxPipe); pass.setBindGroup(0, bgFlux[steps]); pass.dispatchWorkgroups(gx, gy);
      pass.setPipeline(depthPipe); pass.setBindGroup(0, bgDepth[steps]); pass.dispatchWorkgroups(gx, gy);
      pass.end();
      lastStep = steps;
      steps++;
    }
    if (acc >= CFG.dt) acc = 0;   // fell behind (e.g. after sleep): drop time rather than burst

    const fp = enc.beginComputePass();
    fp.setPipeline(fieldPipe); fp.setBindGroup(0, bgField[lastStep]); fp.dispatchWorkgroups(Math.ceil(W / 8), Math.ceil(H / 8));
    fp.end();

    const nGlass = glassStep(dt, simTime);
    device.queue.writeBuffer(lensU, 0, new Float32Array([canvas.width, canvas.height, CFG.glassLens, 0]));
    const lp = enc.beginRenderPass({ colorAttachments: [
      { view: lensTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
      { view: tintTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [1, 1, 1, 0] }] });
    if (nGlass) { lp.setPipeline(lensPipe); lp.setBindGroup(0, lensBg); lp.setVertexBuffer(0, glassBuf); lp.draw(6, nGlass); }
    lp.end();

    renData[0] = canvas.width; renData[1] = canvas.height;
    renData[2] = CFG.cssPerCell * dpr; renData[3] = CFG.cssPerChecker * dpr;
    renData[4] = night; renData[5] = CFG.refract * dpr; renData[6] = CFG.curve; renData[7] = CFG.aberration;
    renData[8] = charState.x * dpr; renData[9] = charState.y * dpr; renData[10] = charState.on ? charState.w * dpr : 0; renData[11] = charState.h * dpr;
    device.queue.writeBuffer(renU, 0, renData);
    const rp = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
    rp.setPipeline(renderPipe); rp.setBindGroup(0, bgRender); rp.draw(3); rp.end();
    device.queue.submit([enc.finish()]);

    if (DEBUG) hudEl.textContent = `grid ${W}x${H}  steps ${steps}  night ${night.toFixed(2)}  t ${simTime.toFixed(1)}s`;
  }
  requestAnimationFrame(frame);
  log('started');
}

main().catch((e) => log('ERROR ' + (e && e.stack || e)));
})();
