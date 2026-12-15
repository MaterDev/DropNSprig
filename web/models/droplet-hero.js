// 3D model: Droplet Hero. A lathed teardrop with a curled tip and a painted-on face.
// Swap models by adding a file like this one, listing it in index.html, and naming it in config.js.
// Units: metres. The body is built around the vertical axis, base at y = 0, facing +z.
(window.MODELS = window.MODELS || {})['droplet-hero'] = {
  height: 1.0,          // before the scene's blobSize scale
  radius: 0.47,
  pointiness: 1.1,      // teardrop exponent: larger = longer, sharper tip
  baseFlatten: 0.45,    // how much the bottom is squashed flat where it sits
  tipCurl: 0.2,         // the tip bends over by this much
  color: [0.5, 0.78, 0.98],     // body, lit side
  deep: [0.18, 0.47, 0.84],     // body, shadowed / thick parts
  face: { eyeV: 0.43, eyeU: 0.34, mouthV: 0.29 },
};
