# DropNSprig

**A live 3D wallpaper for macOS: Drop, a little jelly droplet, and Sprig, its robot-elf friend.**

A checker plaza floats on a calm sea, with snow, a decorated tree, candy canes and icebergs. The
droplet hops about, plays, naps, gets hungry, battles its robot-elf friend Sprig, splits into copies
of itself, and changes into a dozen forms, some sweet and some a little wicked. The light follows
your Mac's clock, from a pastel morning to an eerie night.

<p align="center"><img src="docs/teaser.gif" width="480" alt="The droplet changing forms on the plaza"></p>

▶ **[Watch every transformation (64 s video)](https://github.com/jclarkfolklore/DropNSprig/releases/latest/download/DropNSprig-every-form.mp4)**

| Day | Night |
|---|---|
| ![Day](docs/day.jpg) | ![Night](docs/night.jpg) |

## Install

DropNSprig needs **macOS 26 (Tahoe) or later** on Apple silicon or Intel. It's free.

### Download (recommended)

1. Download **[DropNSprig.dmg](https://github.com/jclarkfolklore/DropNSprig/releases/latest/download/DropNSprig.dmg)**
   from the [latest release](https://github.com/jclarkfolklore/DropNSprig/releases/latest).
2. Open it and drag **DropNSprig** onto **Applications**.
3. Open DropNSprig from Applications. It's a hobby app without an Apple developer signature, so
   the first time, macOS says it can't check it:
   - Click **Done**.
   - Open **System Settings → Privacy & Security**, scroll down to *"DropNSprig was blocked"*
     and click **Open Anyway**.
   - Click **Open Anyway** again and enter your password.

   You only do this once. After that it opens normally, and it starts by itself when you log in.

### Or in Terminal (one line, no security prompt)

```bash
curl -fsSL https://raw.githubusercontent.com/jclarkfolklore/DropNSprig/main/install.sh | zsh
```

This downloads the latest release, puts it in Applications and opens it.

## Using it

Everything lives under the **droplet in the menu bar**:

| Menu item | What it does |
|---|---|
| **Live Wallpaper** | Turns the live wallpaper on or off. Off, your normal desktop picture shows. |
| **Use Still DropNSprig Picture** | Sets an ordinary desktop picture of the plaza that follows the time of day, and turns the live one off. |
| **Choose Another Wallpaper…** | Turns the live one off and opens Wallpaper settings so you can pick anything else. |
| **Feed, Pet, Clean Up, Battle!** | Look after the droplet. Click the bare desktop to send it somewhere. |
| **Droplet Style, Helper Style** | Recolour Drop and Sprig. Every new install starts them in random colours. |
| **Open at Login** | Start with your Mac, or not. |
| **Uninstall DropNSprig…** | Removes it completely. |
| **Quit DropNSprig** | Stops it until you open it again. |

**Switching back to a normal wallpaper.** Just pick one in **System Settings → Wallpaper** as
usual. DropNSprig notices and steps aside, so your picture shows. Turn it back on any time with
**Live Wallpaper**.

**Why it isn't in the Wallpaper list.** macOS gives apps no public way to add a live wallpaper to
System Settings → Wallpaper, so DropNSprig runs from the menu bar instead. The still DropNSprig
picture does appear there, under Your Photos, once you've used it.

**Uninstalling.** Choose **Uninstall DropNSprig…** in the menu, or drag the app to the Trash,
or run `./uninstall.sh` from this repo.

**Power.** It pauses on covered or sleeping screens and while the Mac is locked, draws less on
screens without the droplet, and halves its work in Low Power Mode or when the Mac runs hot. Its log
is `~/Library/Logs/DropNSprig.log`.

## Every form

![Every form, by day, by night and mid-hop](docs/forms-matrix.jpg)

## The world

**The 3D ocean** (`web/ocean.js`). A checker plaza floats in a GPU ocean of 48 Gerstner
waves. Their amplitudes are equal-slope across wavelengths from 70 m to 0.6 m, and their speeds
follow deep-water dispersion, ω² = gk, slowed to 80% for a calmer sea. The shading uses Schlick Fresnel sky reflection,
subsurface-lit crests, sun glitter, foam where the waves fold (the Jacobian) and along the plaza,
and distance fog. A jelly droplet lives on the plaza. It moves by ballistic hops with a
squash-and-stretch spring, and its animation library is: idle, wander, lookAround, dance, spin, nap
(always at night), swim (dives in and bobs on the waves), surprised (at heavy pours) and curious
(visits a resting pointer, and watches it while it moves).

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
fading in and out there, and shows its real phase. Click either one and it glows, and the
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

**Plaza.** The plaza is a lawn of swaying grass tufts with patches of snow. The grass bends away
from the droplet and its helper as they pass.

**Stats bar.** A frosted bar along the top of the droplet's screen, under the menu bar, is always
open. It shows the droplet's age and what it is doing; meters for Mood, Food, Health, Energy and
Clean; and what Sprig is doing and its battery. It has no buttons: the simulation runs on its
own. During a battle a second line shows both sides' HP and each move as it is used. It turns dark
at night. The menu-bar droplet icon still shows hunger, mood and mess, with Feed, Pet, Clean Up and
Battle!, and has Droplet Style and Helper Style submenus, for when you do want to step in.

**Care.** Feeding drops a peppermint that it hops onto and eats. Some 12 to 35 minutes later it
poops, and the mess sours its mood until it is cleaned up. A poop always lands somewhere Sprig can
reach and you can see: never in the nest, under the tree, on the charging pad or by the toy box. It empties from full to starving in
about 4 hours. Energy drains over about 25 minutes awake and fills again with sleep in the nest.
Health drifts toward how well it is cared for: fed, clean and rested. Age counts from when it
first hatched. A click on the bare desktop of its screen sends it hopping to that spot, and a click
on the droplet pats it. Its state, its age and both characters' styles are saved in the app's
preferences (key `pet`), and time away is counted when it starts again.

**Sprig, the helper.** A small green robot elf hovers about the plaza. At night it glows faintly, with a
mint rim and a pool of light beneath it, so it is as easy to find as the droplet. It cleans up poop, fetches a
peppermint from the presents under the tree and sets it down in front of the droplet when it gets
hungry, and pats it when it is down, sick or upset. When the droplet sleeps, and all night, it
stands guard beside the nest and sweeps its gaze across the dark; the eyes watching from the sea
slink away when it looks at them. When lightning strikes, the droplet hides behind it. In the
afternoon it recharges by the tree. It also patrols, beeps little tunes, dances along when the
droplet dances, cheers, plays tag, and wakes the droplet with a pat on a morning nap. Its battery runs down over
about two and a half minutes of work; it then docks at its charging station in the back left corner of the
plaza (across from the nest) and rests for about half a minute until it is full. Low on charge it
droops and slows down. It keeps to itself between jobs, and comes over
only when there is a reason: care, play, or guarding. Neither character ever goes into the water,
and they never pass through each other or push each other about: each has a round footprint, Sprig
steers around the droplet and floats aside when the droplet is about to land near it, and the
droplet hops around Sprig. If Sprig's battery dies before it reaches the station, it slumps on the
grass with its eyes off; the droplet notices, hops over, and lobs it a little battery that bonks
it awake, and Sprig thanks it with a spin, beeps and hearts before going to charge. Sprig budgets
its battery for the walk home, so it sets off to charge earlier when it is far from the station,
and it plans its route around the tree, the nest, the toy box and anything else in the way.

**Rescue drone.** If Sprig has lain flat for about 18 seconds with nobody to help (the droplet
asleep, say), or either character has been trying to get somewhere for 9 to 10 seconds and gone
nowhere, a little white rescue drone flies in from over the sea. It hovers overhead, lowers a cable
with a three-pronged claw, grabs the character, climbs, carries it across (swinging gently on the
cable, with a shadow beneath it) and sets it down: Sprig on its charging pad, where it looks up and
waves thanks, or the droplet back in view. The droplet stops to watch it go by.

**The fence.** The corner round Sprig's station is Sprig's: a soft invisible fence keeps the droplet
(and its other drops, and its games) out of it, except to throw Sprig a battery, and it plans its hops around Sprig. An invisible fence keeps both characters and all the toys on the plaza. Hops,
slides and knocks stop at it, and the plaza's edge has a slight lip, so a rolling toy never comes to
rest against it.

**Toys and games.** A red toy chest stands at the left of the plaza, holding a ball, four
building blocks, a spinning top, a bubble wand and a little telescope. The lid swings up when a toy
is taken out, and a toy pops out in an arc and lands on the droplet's head. Toys are proper little
bodies: they fall, bounce, roll, tumble onto a face or a side, knock into each other, and get shoved
by whoever bumps them. Between naps the droplet plays:

- **Kick the ball**, chasing it round the plaza; it scoops it out of corners with its nose.
- **Catch with Sprig**: it heads the ball over to Sprig, who catches it, hugs it, and lobs it back
  onto the droplet's head; Sprig walks over to pick up a ball that stops near it.
- **Build a tower** of the four blocks, admire it, back up, and boop it over.
- **Spin the top**, spinning along with it, then watching it wobble wider and fall.
- **Blow bubbles** from the wand, then chase and pop them.
- **Stargaze** at dusk and at night: it sets up the telescope toward the moon and watches for
  shooting stars.
- **Belly slide** across a snow patch after a run-up.
- **Build a snowman**: it rolls three snowballs that grow as they pick up snow, heaves the middle
  and the head up onto the stack, and boops on a face, a hat and twig arms. The snowman stands for
  hours and melts slowly in the sun.
- **Splitting**: it squashes, wobbles, and pops into two smaller drops, each with half the water. Each
  drop then lives on its own: it wanders, chases and tags the others, bounces about, looks around, and
  naps at night. Two minutes later each half has its own one-in-three chance of splitting again, halving
  once more, so there may be two, three or four drops, each generation smaller than the last. If neither
  splits they hop back together then; if either does, they all rejoin a minute and a half later.

Sprig tidies up afterwards, carrying each toy left lying about back to the chest once nobody has
played with it for a while. It also knocks a tower over if it bumps it.

**Defence mode.** On patrol and on guard Sprig transforms: its elf hat folds away under a helmet
with a crest, an amber visor bar lights up, shoulder plates and a round shield come out. The shield is solid: it swings on its grip as Sprig
speeds up and stops, and if a pose would push it into Sprig's body, helmet or plates, the arm gives
way and rests against them instead. By day it
patrols a loop round the plaza's edge, stopping to scan at each corner. At night it walks a loop
round the nest while the droplet sleeps, or round the droplet while it is up, with a searchlight
that sweeps the grass where it looks.

**Moods and forms.** When it is overjoyed the droplet sometimes sprouts glowing wings and flies
for a few seconds. When it is upset it turns red, grows little devil horns, steams and throws
tantrums, until it is cheered up. Sick, it turns a little green and droops; low on energy, its
eyelids hang heavy. It also stretches, catches snowflakes and snuggles up to Sprig. What it
chooses depends on the time of day: dawn is for waking slowly, mornings and afternoons for play,
evenings for winding down, and nights for sleep.

**Manifestations.** Besides its wings, now and then something comes over it for a minute or so, each
with a quality of its own: **Angelic** (a halo; it floats a little off the grass and sheds hearts),
**Frosty** (an ice crown; snow bursts up where it lands), **Glowing** (it lights up like a lantern,
throws a warm pool of light on the grass and fireflies gather), **Sugar rush** (springy antennae,
just after a treat; it hops further and can't sit still) and **Rainbow** (a little rainbow over its
head; flowers spring up where it lands). Garden-pet style, it becomes what it does: snow play builds
toward Frosty, stargazing toward Glowing, pats and snuggles toward Angelic, ball games and treats
toward Sugar rush, bubbles, dancing and wandering toward Rainbow, and joy toward its wings. These
affinities are saved, tip the odds of which form appears, and the strongest gently tints its body.
For balance there are darker and stranger forms too: **Impish** (plum, with little horns and an
arrow tail; it plays pranks, knocking the block tower down or sneaking up on Sprig and the other
drops to say boo), **Prickly** (thorns all over when it is hungry; nobody can cuddle it and the
others keep their distance), **Stormy** (slate grey under its own rain cloud, which now and then
throws a little lightning bolt that makes nearby toys jump), **Ghostly** (at night: pale, floating,
its hem fluttering, and it says boo too), **Cubey** (a rounded jelly cube that lands with a thud) and
**Starry** (five golden points; it shines at night and trails sparkles when it hops). Unhappiness,
hunger and neglect make the dark ones likelier, and tantrums, moping, battles, hiding, tower building
and stargazing build toward them as affinities. Split-off drops take on forms of their own, sometimes
their parent's, and change now and then.
A little bead of water floats over its head on a spring, and turns into a heart, a "!", a "?" or a
swirl with its feelings.

**Battles.** Every so often in the day, or from Battle! in the menu, the two have a friendly
battle, turn by turn, 30 HP each. The droplet's moves are Splash Tackle, Bubble Barrage, Frost
Breath (which may freeze Sprig for a turn), Cute Charm (Sprig may be too charmed to move) and Tidal
Wave. Sprig's are Zap Spark, Snowball Toss, Jingle Shield (halves the next hit and heals a
little), Spin Sweep and Candy Cannon. The loser gets dizzy, the winner celebrates, and then they
make up, which cheers them both. It is staged like a monster-battle game: a striped wipe and a
VS banner open it, cinematic bars close in and the camera leans in, each move charges up first,
hits shake the camera, flash the screen and make the target flicker, damage numbers pop up, and
some hits are critical or super effective. Several moves have full-screen effects: a wave sweeps
across for Tidal Wave, frost creeps in for Frost Breath, the screen flickers for Zap Spark, speed
lines rush in for Splash Tackle, Spin Sweep and Candy Cannon, and a pink haze rises for Cute Charm.
A K.O. banner ends it. The wings are a 3D mesh on the droplet's back, so they turn with it.

**Styles.** Both characters can be restyled: the droplet as Ocean, Mint, Berry or Sunny, and Sprig
as Elf, Snowy, Gold or Night. The presets are in `web/styles.js`; add one there (and to the host's
menu list) for a new look. In a preview, `setStyle('droplet', 'berry')` or
`setStyle('helper', 'gold')` switches them, and `petBattle()` starts a battle.

## Swapping the character
Characters are drawings in `web/characters/`. Copy `droplet-hero.js`, change its name and drawing,
add a `<script>` line for it in `web/index.html`, and name it in `web/character-config.js`, which
also sets its position and size.

## Building it yourself

- `DropNSprig.swift` is the native host. It puts one borderless window per screen just below the
  desktop icons, each with a WKWebView. It feeds the pointer position to the page, pauses while
  screens sleep or the session is locked, rebuilds when displays change, and holds the menu-bar
  controls, the login item and the step-aside logic.
- `web/` is the page, the simulation and the shaders (WebGPU).
- `packaging/` holds the app icon, the time-of-day still picture and the DMG's read-me.
- `tools/make-heic.swift` packs still renders into the time-of-day HEIC picture.

`./package.sh 2.0` builds `dist/DropNSprig.app` (universal, ad-hoc signed), `dist/DropNSprig.dmg`
and `dist/DropNSprig.zip`, which is what `install.sh` downloads from the release.
