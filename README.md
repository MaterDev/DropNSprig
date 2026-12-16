# Checker Water

**Default scene: the 3D ocean** (`web/ocean.js`). A checker plaza floats in a GPU ocean of 48 Gerstner
waves. Their amplitudes are equal-slope across wavelengths from 70 m to 0.6 m, and their speeds
follow deep-water dispersion, ω² = gk. The shading uses Schlick Fresnel sky reflection,
subsurface-lit crests, sun glitter, foam where the waves fold (the Jacobian) and along the plaza,
and distance fog. A jelly droplet lives on the plaza. It moves by ballistic hops with a
squash-and-stretch spring, and its animation library is: idle, wander, lookAround, dance, spin, nap
(always at night), swim (dives in and bobs on the waves), surprised (at heavy pours) and curious
(visits a resting pointer, and watches it while it moves). Rain runs down the glass in front.

**Time of day.** The look follows the Mac's clock, blending between four looks:
- **Morning** (about 6:30 to 9) is dreamlike: a pastel sky, a low gold sun, soft haze and glow,
  sparkling motes, and frost that creeps in from the screen's edges and melts on a minute-long cycle.
- **Day** (10:30 to 4:30) is the normal look.
- **Evening** (6 to 7) is a golden dusk.
- **Night** (8:30 to 5) is eerie: a sickly moon over a dark, foggy sea, storm cloud, lightning
  with a forked bolt, glowing eyes that open and blink out in the dark, and film grain. The droplet
  is nervous: it shivers and looks around, jumps at lightning, and glows faintly in a pool of
  light on the plaza.

**Sun and moon.** The sun rises low on the left at the real sunrise for the date (worked out
for about 40 degrees north), climbs quickly, stays high as it crosses the view, and sets red on the right. The moon is
small and sits in the top right corner from a little after sunset until a little before dawn,
fading in and out there, and shows its real phase. Hover over either one for
a caption (rise and set times, or the phase and how much is lit); click it and it glows, and the
droplet looks up at it. The light on everything comes from whichever is up.

**Freezing.** The droplet starts the morning clear and liquid, frosts over in patches through
the day, is frozen solid by night and thaws at dawn. Frozen, it wobbles less.

**Nest.** A twig nest in the back right corner is the only place it sleeps. It walks there, settles
in facing you, and sleeps for 30 seconds to 2 minutes with little z's floating up. Click a spot while
it sleeps and it wakes with a startled "!", bounces, and hurries over, happily. Food and poop never
land in the nest. When it eats, it hops right onto the peppermint and stays there until it is gone.

**Tree.** A little decorated tree with presents, lights and a star stands behind the droplet,
inside a candy-cane fence. Nothing goes inside the fence: the droplet stops at it, and food and
poop never land there.

The looks and hours are `LOOKS` and `SCHEDULE` in `web/ocean.js`. `?tod=night` (or morning, day,
evening) fixes a look in a preview. `?capture` stops the render loop so that `captureFrame(dt)`
renders frame by frame for video. The clips in `media/` were made that way and are not committed. In a browser preview, `droplet.do('dance')` plays any animation, and
`droplet.list` lists them. `petFeed()`, `petPet()`, `petClean()` and `droplet.poop()` try the pet, and a click previews click-to-go. Swap the 3D model in `web/models/` and `web/config.js`. Set
`scene: 'pool'` there for the flat pool scene below.

## The pet

A small frosted panel on the middle left of the droplet's screen holds Feed, Pet and Clean Up,
with dots for food and mood. When the pointer is over it, it opens out to show meters and words.
A droplet icon in the menu bar also shows the droplet's hunger, mood and any mess, with Feed, Pet
and Clean Up. Feeding drops a peppermint that it hops over to eat. Some 12 to 35 minutes later
it poops, and the mess sours its mood until you clean it up. Petting makes hearts. It gets
hungry over about 8 hours. When it's hungry or unhappy it mopes with a sad face, or pouts. A
click on the bare desktop of its screen sends it hopping to that spot on the plaza, and a click
on the droplet itself pats it. Its state is saved in the app's preferences (key `pet`), and time
away is counted when it starts again.

## The pool scene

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

## Sharing it

`./package.sh 1.0` builds `dist/CheckerWater-1.0.zip`, a package anyone can install. It holds a
universal `CheckerWater.app` (Apple silicon and Intel, ad-hoc signed, with the page inside its
Resources), `Install.command`, `Uninstall.command` and a README. The installer puts the app in
`~/Applications`, clears the download quarantine, and adds a login item. It logs to
`~/Library/Logs/CheckerWater.log`. It needs macOS 26 or later for WebGPU. The app isn't notarized,
so the recipient runs the installer from Terminal or with right-click Open. `dist/` is not committed.
