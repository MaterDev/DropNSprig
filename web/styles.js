// Looks for the droplet and its robot helper. To add a style, copy an entry and change its colours
// (red, green, blue, each 0 to 1); the menu-bar menu lists every style here by its name.
// The scene reads the style when it starts and again whenever window.setStyle(kind, key) is called.
window.STYLES = {
  droplet: {
    ocean:  { name: 'Ocean',  color: [0.5, 0.78, 0.98],  deep: [0.18, 0.47, 0.84], wings: [1.0, 0.93, 0.62] },
    mint:   { name: 'Mint',   color: [0.6, 0.95, 0.8],   deep: [0.2, 0.66, 0.52],  wings: [0.85, 1.0, 0.9] },
    berry:  { name: 'Berry',  color: [0.88, 0.62, 0.98], deep: [0.55, 0.28, 0.8],  wings: [1.0, 0.82, 0.95] },
    sunny:  { name: 'Sunny',  color: [1.0, 0.86, 0.45],  deep: [0.92, 0.55, 0.16], wings: [1.0, 0.97, 0.8] },
  },
  helper: {
    // body and head shell, trim (belly band, hat band), metal (arms, hands), visor, eyes and lights (they glow),
    // hat and the bulb on its tip.
    elf:    { name: 'Elf',    body: [0.22, 0.62, 0.3],  trim: [0.86, 0.2, 0.22], metal: [0.8, 0.82, 0.84], visor: [0.06, 0.09, 0.1],
              eyes: [0.45, 1.0, 0.8],  hat: [0.16, 0.5, 0.24], hatBand: [0.95, 0.94, 0.9], bulb: [1.0, 0.84, 0.3] },
    snowy:  { name: 'Snowy',  body: [0.92, 0.94, 0.97], trim: [0.3, 0.55, 0.9], metal: [0.7, 0.74, 0.8],  visor: [0.08, 0.1, 0.16],
              eyes: [0.55, 0.85, 1.0], hat: [0.85, 0.15, 0.2], hatBand: [1.0, 1.0, 1.0], bulb: [1.0, 1.0, 1.0] },
    gold:   { name: 'Gold',   body: [0.95, 0.72, 0.25], trim: [0.55, 0.15, 0.35], metal: [0.9, 0.85, 0.7], visor: [0.12, 0.06, 0.04],
              eyes: [1.0, 0.6, 0.35],  hat: [0.45, 0.12, 0.3], hatBand: [1.0, 0.88, 0.55], bulb: [1.0, 0.5, 0.6] },
    night:  { name: 'Night',  body: [0.16, 0.2, 0.3],   trim: [0.6, 0.85, 1.0], metal: [0.45, 0.5, 0.58], visor: [0.02, 0.03, 0.05],
              eyes: [0.65, 0.55, 1.0], hat: [0.1, 0.12, 0.2], hatBand: [0.6, 0.85, 1.0], bulb: [0.7, 0.9, 1.0] },
  },
};
