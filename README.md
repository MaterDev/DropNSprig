# Checker Water

A live macOS wallpaper: honey-thick water on a soft checker floor, under a pane of glass with rain
running down it, and a little droplet character floating middle-left. Everything that moves is
simulated, and it renders live with WebGPU at each screen's own refresh rate, so there is no video
and no frame-rate mismatch.

## What is simulated
- **The liquid:** shallow water by the virtual-pipe method (O'Brien & Hodgins; Mei et al. 2007),
  with laminar thin-film viscous drag 3ν/h² for a honey-like feel. It sits on a gently rocking tray
  and is stirred by drifting wind pressure, occasional droplets with splatters, the pointer
  (pressing like a breath of air), and the floating character.
- **The light:** Snell refraction at n = 1.333 with exaggerated dispersion (chromatic aberration);
  caustics from the area ratio of refracted light (after Evan Wallace's WebGL Water); Schlick
  Fresnel reflection of a sky gradient; Beer–Lambert absorption, a slight sky blue.
- **The floor:** low-contrast checkers in curvilinear perspective converging to the centre.
- **The glass:** beads condense and evaporate. Every 5–8 s a pour of random strength sends drops in
  from above the top edge. They run down in stick-slip jerks, merge with beads they touch, and leave
  bead trails and a thinning wet streak. Each drop is a lens with its own slight tint and colour split.
- **Night:** follows the system appearance and inverts the whole frame.

## Use
- `./install.sh` builds the host and installs the login item `local.checker-water`.
- `./uninstall.sh` removes it.
- Log: `player.log` (frame timing per screen every 10 s).
- Tuning: `CFG` at the top of `web/water.js`.
- Preview in a browser: serve `web/` (for example `python3 -m http.server -d web`). Add `?debug`
  for a HUD, `?rain` for frequent droplets, `?theme=night` or `?theme=day`, and
  `?character=none`.

## Swapping the character
Characters are drawings in `web/characters/`. Copy `droplet-hero.js`, change its name and drawing,
add a `<script>` line for it in `web/index.html`, and name it in `web/character-config.js`, which
also sets its position and size.

## Files
- `CheckerWater.swift`: the native host. It puts one borderless window per screen just below the
  desktop icons, each with a WKWebView. It feeds the pointer position to the page, pauses while
  screens sleep or the session is locked, and rebuilds when displays change.
- `web/`: the page, the simulation and the shaders.
