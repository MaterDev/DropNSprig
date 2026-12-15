// Droplet Hero: an original droplet character in the spirit of classic JRPG slimes, themed to the
// wallpaper's water: glossy sky-blue, a curled tip, and a cute face.
// draw(ctx, aspect) paints in unit space: height 1, width = aspect (the canvas is pre-scaled).
(window.CHARACTERS = window.CHARACTERS || {})['droplet-hero'] = {
  aspect: 0.92,
  draw(ctx, aspect) {
    const W = aspect, cx = W / 2;
    const ell = (x, y, rx, ry, rot = 0) => { ctx.beginPath(); ctx.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2); };

    // Soft contact shadow where it rests in the water.
    ell(cx, 0.955, 0.36, 0.03); ctx.fillStyle = 'rgba(40, 80, 120, 0.22)'; ctx.fill();

    // Body: a teardrop with a curled tip.
    const body = new Path2D();
    body.moveTo(cx + 0.02, 0.055);
    body.bezierCurveTo(cx + 0.08, 0.2, cx + 0.42, 0.4, cx + 0.42, 0.67);
    body.bezierCurveTo(cx + 0.43, 0.9, cx + 0.24, 0.955, cx, 0.955);
    body.bezierCurveTo(cx - 0.24, 0.955, cx - 0.43, 0.9, cx - 0.42, 0.67);
    body.bezierCurveTo(cx - 0.41, 0.42, cx - 0.06, 0.24, cx - 0.03, 0.09);
    body.bezierCurveTo(cx - 0.05, 0.04, cx - 0.12, 0.03, cx - 0.13, 0.0);
    body.bezierCurveTo(cx - 0.06, 0.0, cx, 0.02, cx + 0.02, 0.055);
    body.closePath();

    const g = ctx.createRadialGradient(cx - 0.1, 0.45, 0.03, cx, 0.6, 0.55);
    g.addColorStop(0, '#d6f0ff');
    g.addColorStop(0.45, '#8ccbf2');
    g.addColorStop(1, '#3f86c8');
    ctx.fillStyle = g; ctx.fill(body);

    // Light through the water body: a brighter glow near the bottom.
    ctx.save(); ctx.clip(body);
    const glow = ctx.createRadialGradient(cx + 0.05, 0.9, 0.0, cx + 0.05, 0.9, 0.35);
    glow.addColorStop(0, 'rgba(225, 248, 255, 0.7)'); glow.addColorStop(1, 'rgba(225, 248, 255, 0)');
    ctx.fillStyle = glow; ctx.fillRect(0, 0, W, 1);
    // Little bubbles inside.
    for (const [x, y, r] of [[0.68, 0.5, 0.018], [0.72, 0.58, 0.011], [0.3, 0.83, 0.014], [0.62, 0.85, 0.009]]) {
      ell(x * W / 0.92, y, r, r); ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fill();
    }
    ctx.restore();

    ctx.lineWidth = 0.012; ctx.strokeStyle = '#2f6fae'; ctx.stroke(body);

    // Glossy highlights.
    ell(cx - 0.2, 0.42, 0.055, 0.11, 0.45); ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fill();
    ell(cx - 0.27, 0.58, 0.02, 0.025); ctx.fillStyle = 'rgba(255,255,255,0.7)'; ctx.fill();
    ell(cx + 0.02, 0.12, 0.012, 0.03, -0.3); ctx.fillStyle = 'rgba(255,255,255,0.7)'; ctx.fill();

    // Eyes with sparkles.
    for (const ex of [cx - 0.12, cx + 0.12]) {
      ell(ex, 0.6, 0.052, 0.078); ctx.fillStyle = '#1c2838'; ctx.fill();
      ell(ex - 0.016, 0.57, 0.02, 0.024); ctx.fillStyle = '#fff'; ctx.fill();
      ell(ex + 0.018, 0.63, 0.009, 0.01); ctx.fillStyle = '#fff'; ctx.fill();
    }
    // Blushing cheeks.
    for (const bx of [cx - 0.23, cx + 0.23]) { ell(bx, 0.7, 0.05, 0.026); ctx.fillStyle = 'rgba(255, 130, 165, 0.45)'; ctx.fill(); }

    // A wide happy smile with a little tongue.
    const mouth = new Path2D();
    mouth.moveTo(cx - 0.085, 0.705);
    mouth.quadraticCurveTo(cx, 0.72, cx + 0.085, 0.705);
    mouth.quadraticCurveTo(cx + 0.07, 0.8, cx, 0.805);
    mouth.quadraticCurveTo(cx - 0.07, 0.8, cx - 0.085, 0.705);
    ctx.fillStyle = '#5e2236'; ctx.fill(mouth);
    ctx.save(); ctx.clip(mouth);
    ell(cx, 0.8, 0.045, 0.03); ctx.fillStyle = '#ff8aa6'; ctx.fill();
    ctx.restore();
    ctx.lineWidth = 0.008; ctx.strokeStyle = '#3d1424'; ctx.stroke(mouth);
  },
};
